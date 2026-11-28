import Foundation

struct MobileExportDestination: Codable, Sendable {
    let id: UUID
    let name: String
    private let bookmark: Data
    private var location: String?

    init(folder: URL) throws {
        guard folder.startAccessingSecurityScopedResource() else { throw ExportStore.Failure.destination }
        defer { folder.stopAccessingSecurityScopedResource() }
        id = UUID()
        name = (try? folder.resourceValues(forKeys: [.localizedNameKey]).localizedName) ?? folder.lastPathComponent
        location = Self.displayPath(for: folder, name: name)
        bookmark = try folder.bookmarkData(options: .minimalBookmark)
    }

    static func load(from store: ExportStore) -> Self? {
        guard let data = try? Data(contentsOf: store.savedFolderURL) else { return nil }
        return try? JSONDecoder().decode(Self.self, from: data)
    }

    var displayLocation: String {
        if let location { return location }
        // Resolve bookmarks created before the location label was stored.
        guard let folder = folderURL, folder.startAccessingSecurityScopedResource() else { return String(localized: "Files › \(name)") }
        defer { folder.stopAccessingSecurityScopedResource() }
        return Self.displayPath(for: folder, name: name)
    }

    var folderURL: URL? {
        var stale = false
        let url = try? URL(resolvingBookmarkData: bookmark, options: [.withoutUI],
                           relativeTo: nil, bookmarkDataIsStale: &stale)
        return stale ? nil : url
    }

    func remember(in store: ExportStore, for job: ExportStore.Job) throws {
        try store.withPreparationLock(for: job) {
            try JSONEncoder().encode(self).write(to: store.savedFolderURL, options: .atomic)
        }
    }

    private static func displayPath(for folder: URL, name: String) -> String {
        let parts = folder.standardizedFileURL.pathComponents
        if let cloudRoot = parts.firstIndex(of: "com~apple~CloudDocs"), cloudRoot >= 2,
           parts[cloudRoot - 1] == "Mobile Documents", parts[cloudRoot - 2] == "Library" {
            return (["iCloud Drive"] + parts.dropFirst(cloudRoot + 1)).joined(separator: " › ")
        }
        if (try? folder.resourceValues(forKeys: [.isUbiquitousItemKey]).isUbiquitousItem) == true {
            return name == "iCloud Drive" ? name : String(localized: "iCloud Drive › \(name)")
        }
        return String(localized: "Files › \(name)")
    }

    struct SavedFile {
        let name: String
        let location: String
        let warning: String?
    }

    func save(_ job: ExportStore.Job, in store: ExportStore) throws -> SavedFile {
        try store.withPreparationLock(for: job) {
            guard Self.load(from: store)?.id == id, let folder = folderURL,
                  folder.startAccessingSecurityScopedResource() else { throw ExportStore.Failure.destination }
            defer { folder.stopAccessingSecurityScopedResource() }
            let savedLocation = location ?? Self.displayPath(for: folder, name: name)
            let files = FileManager.default
            let source = files.fileExists(atPath: job.outputURL.path) ? job.outputURL : try MobileArchiveWriter.prepare(job)
            try Task.checkCancellation()
            let name = try copy(source, into: folder)
            var warnings: [String] = []
            if location == nil {
                var updated = self
                updated.location = savedLocation
                try? JSONEncoder().encode(updated).write(to: store.savedFolderURL, options: .atomic)
            }
            do {
                try store.removePreparedExport()
            } catch {
                warnings.append(String(localized: "LogGPT couldn’t clear its working copy."))
            }
            return SavedFile(name: name, location: savedLocation,
                             warning: warnings.isEmpty ? nil : warnings.joined(separator: " "))
        }
    }

    private func copy(_ source: URL, into folder: URL) throws -> String {
        let files = FileManager.default
        var coordinationError: NSError?
        var result: Result<String, Error>?
        NSFileCoordinator().coordinate(writingItemAt: folder, options: [], error: &coordinationError) { directory in
            result = Result {
                let temporary = directory.appendingPathComponent(".loggpt-\(UUID().uuidString).partial")
                defer { try? files.removeItem(at: temporary) }
                try files.copyItem(at: source, to: temporary)
                try Task.checkCancellation()
                for number in 1...999 {
                    let stem = source.deletingPathExtension().lastPathComponent
                    let filename = (number == 1 ? stem : "\(stem) \(number)") + "." + source.pathExtension
                    do {
                        try files.moveItem(at: temporary, to: directory.appendingPathComponent(filename))
                        return filename
                    } catch let error as CocoaError where error.code == .fileWriteFileExists {
                        continue
                    }
                }
                throw CocoaError(.fileWriteFileExists)
            }
        }
        if let coordinationError { throw coordinationError }
        guard let result else { throw ExportStore.Failure.destination }
        return try result.get()
    }
}
