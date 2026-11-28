import Darwin
import Foundation

/// The Safari extension writes here and the app reads only sealed jobs. A lock
/// also serializes requests arriving from different Safari tabs or processes.
struct ExportStore {
    static let chunkSize = 256 * 1024
    static let attachmentLimit: Int64 = 2 * 1024 * 1024 * 1024
    static let documentLimit: Int64 = 32 * 1024 * 1024
    private static let captureTimeout: TimeInterval = 15 * 60

    struct Job: Sendable {
        let directory: URL
        let stem: String
        let isArchive: Bool
        let id: UUID

        init(directory: URL, stem: String, isArchive: Bool, id: UUID = UUID()) {
            self.directory = directory
            self.stem = stem
            self.isArchive = isArchive
            self.id = id
        }

        var conversationURL: URL { directory.appendingPathComponent("conversation.json") }
        var manifestURL: URL { directory.appendingPathComponent("manifest.json") }
        var outputURL: URL {
            directory.appendingPathComponent("output", isDirectory: true)
                .appendingPathComponent(stem + (isArchive ? ".lgpt" : ".json"))
        }

        func artifactURL(_ index: Int) -> URL {
            directory.appendingPathComponent("artifact-\(index)")
        }
    }

    enum Failure: String, Error, LocalizedError {
        case unavailable, busy, storageBusy, invalid, interrupted, capacity, limit, plusRequired, destination

        var errorDescription: String? {
            switch self {
            case .unavailable: String(localized: "LogGPT’s shared storage is unavailable. Open LogGPT and try again.")
            case .busy: String(localized: "An export is already pending.")
            case .storageBusy: String(localized: "LogGPT’s export storage is busy. Return to Safari and try again.")
            case .invalid: String(localized: "LogGPT received an invalid export request.")
            case .interrupted: String(localized: "The export was interrupted. Start the export again in Safari.")
            case .capacity: String(localized: "There isn’t enough free space. Free up space or export fewer attachments.")
            case .limit: String(localized: "This export exceeds the mobile size limit. Select fewer attachments or export JSON only.")
            case .plusRequired: String(localized: "Open LogGPT to buy or restore LogGPT Plus.")
            case .destination: String(localized: "LogGPT couldn’t access that folder. Choose a location again.")
            }
        }
    }

    private struct Record: Codable {
        let id: UUID
        let stem: String
        let archive: Bool
        var artifactIndex: Int?
        var priorArtifactBytes: Int64 = 0
    }

    private let root: URL
    private let files = FileManager.default
    private var directory: URL { root.appendingPathComponent("pending", isDirectory: true) }
    private var recordURL: URL { directory.appendingPathComponent("capture.json") }
    private var readyURL: URL { directory.appendingPathComponent("ready") }
    var savedFolderURL: URL { root.appendingPathComponent("save-folder.json") }

    init() throws {
        guard let group = FileManager.default.containerURL(
            forSecurityApplicationGroupIdentifier: PlusEntitlement.appGroupIdentifier
        ) else { throw Failure.unavailable }
        self.init(root: group.appendingPathComponent("Library/Application Support/LogGPT Exports", isDirectory: true))
    }

    init(root: URL) {
        self.root = root
    }

    func begin(stem: String, archive: Bool) throws -> UUID {
        guard Self.validStem(stem) else { throw Failure.invalid }
        return try locked {
            try expireInterruptedCapture()
            guard !files.fileExists(atPath: directory.path) else { throw Failure.busy }
            try requireSpace(for: 1)
            let record = Record(id: UUID(), stem: stem, archive: archive)
            do {
                try files.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
                try files.createDirectory(at: job(record).outputURL.deletingLastPathComponent(), withIntermediateDirectories: false)
                try write(record)
            } catch {
                try? files.removeItem(at: directory)
                throw error
            }
            return record.id
        }
    }

    func append(_ id: UUID, entry: String, offset: Int64, data: Data) throws -> Int64 {
        guard offset >= 0, data.count <= Self.chunkSize else { throw Failure.invalid }
        return try locked {
            var record = try capturing(id)
            let target = try entryURL(entry, record: record)
            let length = try size(target)
            guard length == offset else { throw Failure.interrupted }
            let nextOffset = offset + Int64(data.count)
            if let index = artifactIndex(entry) {
                try advanceArtifact(index, record: &record)
                guard nextOffset <= Self.attachmentLimit - record.priorArtifactBytes else { throw Failure.limit }
            } else {
                guard nextOffset <= Self.documentLimit else { throw Failure.limit }
            }
            try requireSpace(for: Int64(data.count))
            if !files.fileExists(atPath: target.path) {
                guard files.createFile(atPath: target.path, contents: nil) else { throw Failure.capacity }
            }
            let handle = try FileHandle(forWritingTo: target)
            defer { try? handle.close() }
            try handle.seek(toOffset: UInt64(offset))
            try handle.write(contentsOf: data)
            try touch()
            return nextOffset
        }
    }

    func resetArtifact(_ id: UUID, index: Int) throws {
        try locked {
            let record = try capturing(id)
            guard record.artifactIndex == index else { throw Failure.invalid }
            let file = job(record).artifactURL(index)
            if files.fileExists(atPath: file.path) { try files.removeItem(at: file) }
            try touch()
        }
    }

    func finish(_ id: UUID) throws {
        try locked {
            let record = try capturing(id)
            let pendingJob = job(record)
            guard try size(pendingJob.conversationURL) > 0,
                  try !record.archive || size(pendingJob.manifestURL) > 0 else { throw Failure.invalid }
            try Data().write(to: readyURL, options: .atomic)
        }
    }

    func cancel(_ id: UUID) throws {
        try locked {
            let record = try capturing(id)
            try files.removeItem(at: job(record).directory)
        }
    }

    func pending() throws -> Job? {
        try locked {
            try expireInterruptedCapture()
            guard files.fileExists(atPath: readyURL.path) else { return nil }
            return job(try read())
        }
    }

    func hasUnfinishedCapture() throws -> Bool {
        try unfinishedCaptureID() != nil
    }

    func unfinishedCaptureID() throws -> UUID? {
        try locked {
            try expireInterruptedCapture()
            guard files.fileExists(atPath: recordURL.path), !files.fileExists(atPath: readyURL.path) else { return nil }
            return try read().id
        }
    }

    func discardUnfinishedCapture() throws {
        try locked {
            guard !files.fileExists(atPath: readyURL.path) else { throw Failure.interrupted }
            if files.fileExists(atPath: directory.path) { try files.removeItem(at: directory) }
        }
    }

    func discard(_ pendingJob: Job) throws {
        try withPreparationLock(for: pendingJob) {
            try removePreparedExport()
        }
    }

    // Called after writing the destination file under the preparation lock.
    func removePreparedExport() throws {
        try locked { try files.removeItem(at: directory) }
    }

    /// The Safari action and companion app can both prepare the same staged
    /// file. Keep assembly and discard mutually exclusive across processes.
    func withPreparationLock<T>(for pendingJob: Job, _ operation: () throws -> T) throws -> T {
        let descriptor = open(root.appendingPathComponent("prepare.lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw Failure.unavailable }
        defer { close(descriptor) }
        while flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            if errno == EINTR { continue }
            if errno == EWOULDBLOCK { throw Failure.busy }
            throw Failure.unavailable
        }
        defer { flock(descriptor, LOCK_UN) }
        try locked {
            guard files.fileExists(atPath: readyURL.path), try read().id == pendingJob.id else {
                throw Failure.interrupted
            }
        }
        return try operation()
    }

    private func job(_ record: Record) -> Job {
        Job(directory: directory, stem: record.stem, isArchive: record.archive, id: record.id)
    }

    private func locked<T>(_ operation: () throws -> T) throws -> T {
        if !files.fileExists(atPath: root.path) {
            try files.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            var directory = root
            var resource = URLResourceValues()
            resource.isExcludedFromBackup = true
            try directory.setResourceValues(resource)
        }
        let descriptor = open(root.appendingPathComponent("lock").path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw Failure.unavailable }
        defer { close(descriptor) }
        let deadline = DispatchTime.now() + .seconds(1)
        while flock(descriptor, LOCK_EX | LOCK_NB) != 0 {
            if errno == EINTR { continue }
            guard errno == EWOULDBLOCK else { throw Failure.unavailable }
            guard DispatchTime.now() < deadline else { throw Failure.storageBusy }
            usleep(20_000)
        }
        defer { flock(descriptor, LOCK_UN) }
        return try operation()
    }

    private func read() throws -> Record {
        try JSONDecoder().decode(Record.self, from: Data(contentsOf: recordURL))
    }

    private func write(_ record: Record) throws {
        try JSONEncoder().encode(record).write(to: recordURL, options: .atomic)
    }

    private func capturing(_ id: UUID) throws -> Record {
        guard files.fileExists(atPath: recordURL.path), !files.fileExists(atPath: readyURL.path) else {
            throw Failure.interrupted
        }
        let record = try read()
        guard record.id == id else { throw Failure.interrupted }
        return record
    }

    private func size(_ file: URL) throws -> Int64 {
        guard files.fileExists(atPath: file.path) else { return 0 }
        let attributes = try files.attributesOfItem(atPath: file.path)
        guard let value = attributes[.size] as? NSNumber else { throw Failure.interrupted }
        return value.int64Value
    }

    private func requireSpace(for bytes: Int64) throws {
        let values = try root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        guard let available = values.volumeAvailableCapacityForImportantUsage,
              available >= bytes + 16 * 1024 * 1024 else { throw Failure.capacity }
    }

    private func touch() throws {
        try files.setAttributes([.modificationDate: Date()], ofItemAtPath: directory.path)
    }

    private func expireInterruptedCapture() throws {
        guard files.fileExists(atPath: directory.path), !files.fileExists(atPath: readyURL.path) else { return }
        let modified = try directory.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        if !files.fileExists(atPath: recordURL.path)
            || Date().timeIntervalSince(modified ?? .distantPast) >= Self.captureTimeout {
            try files.removeItem(at: directory)
        }
    }

    private func advanceArtifact(_ index: Int, record: inout Record) throws {
        guard record.artifactIndex != index else { return }
        if let previous = record.artifactIndex {
            guard index > previous else { throw Failure.invalid }
            record.priorArtifactBytes += try size(job(record).artifactURL(previous))
        }
        record.artifactIndex = index
        try write(record)
    }

    private func artifactIndex(_ entry: String) -> Int? {
        guard let index = Int(entry), (0..<65_533).contains(index), String(index) == entry else { return nil }
        return index
    }

    private func entryURL(_ entry: String, record: Record) throws -> URL {
        let pendingJob = job(record)
        if entry == "conversation" { return pendingJob.conversationURL }
        if entry == "manifest", record.archive { return pendingJob.manifestURL }
        if let index = artifactIndex(entry), record.archive { return pendingJob.artifactURL(index) }
        throw Failure.invalid
    }

    private static func validStem(_ stem: String) -> Bool {
        !stem.isEmpty && !stem.hasPrefix(".") && stem.utf8.count <= 240
            && stem.rangeOfCharacter(from: CharacterSet(charactersIn: "/\\:").union(.controlCharacters)) == nil
    }
}
