import CryptoKit
import Darwin
import Foundation

/// Builds a ZIP directly from the staged files. The working set is limited to
/// one 256 KiB block regardless of the archive's total size.
enum MobileArchiveWriter {
    static func prepare(_ job: ExportStore.Job, in store: ExportStore) throws -> URL {
        try store.withPreparationLock(for: job) {
            if FileManager.default.fileExists(atPath: job.outputURL.path) { return job.outputURL }
            return try prepare(job)
        }
    }

    static func prepare(_ job: ExportStore.Job) throws -> URL {
        let manager = FileManager.default
        try Task.checkCancellation()
        try manager.createDirectory(at: job.outputURL.deletingLastPathComponent(), withIntermediateDirectories: true)

        let conversationSize = try fileSize(job.conversationURL)
        let manifestSize = job.isArchive ? try fileSize(job.manifestURL) : 0
        let artifactBundle = job.isArchive ? try readArtifacts(job) : ArtifactBundle(manifest: nil, artifacts: [])
        let artifactSources = artifactBundle.artifacts
        let totalSize = try artifactSources.reduce(Int64(conversationSize + manifestSize)) {
            let next = $0.addingReportingOverflow($1.size)
            guard !next.overflow else { throw Failure.capacity }
            return next.partialValue
        }
        let temporary = job.outputURL.appendingPathExtension("partial")
        if manager.fileExists(atPath: temporary.path) {
            try manager.removeItem(at: temporary)
        }
        try ensureCapacity(at: job.outputURL.deletingLastPathComponent(), required: totalSize)
        if !job.isArchive {
            do {
                try manager.copyItem(at: job.conversationURL, to: temporary)
                try Task.checkCancellation()
                try atomicPublish(temporary, to: job.outputURL)
                return job.outputURL
            } catch {
                try? manager.removeItem(at: temporary)
                if isOutOfSpace(error) { throw Failure.capacity }
                throw error
            }
        }

        do {
            let entries = [
                Entry(path: job.stem + ".json", source: job.conversationURL, expectedSize: conversationSize),
            ] + artifactSources.map {
                Entry(path: $0.path, source: $0.url, expectedSize: $0.size,
                      artifactIndex: $0.index, expectedHash: $0.expectedHash)
            }
            try writeArchive(entries, manifest: artifactBundle.manifest, to: temporary)
            try Task.checkCancellation()
            try atomicPublish(temporary, to: job.outputURL)
            return job.outputURL
        } catch {
            try? manager.removeItem(at: temporary)
            if isOutOfSpace(error) { throw Failure.capacity }
            throw error
        }
    }

    private static func isOutOfSpace(_ error: Error) -> Bool {
        let value = error as NSError
        return (value.domain == NSCocoaErrorDomain && value.code == NSFileWriteOutOfSpaceError)
            || (value.domain == NSPOSIXErrorDomain && value.code == Int(ENOSPC))
    }

    private struct Artifact {
        let index: Int
        let path: String
        let url: URL
        let size: Int64
        var expectedHash: String?
    }

    private struct ArtifactBundle {
        let manifest: [String: Any]?
        let artifacts: [Artifact]
    }

    private struct Entry {
        let path: String
        let source: URL
        let expectedSize: Int64
        var artifactIndex: Int?
        var expectedHash: String?
    }

    private struct CentralRecord {
        let name: Data
        let crc: UInt32
        let size: UInt32
        let offset: UInt32
        let modifiedTime: UInt16
        let modifiedDate: UInt16
    }

    private enum Failure: LocalizedError {
        case invalidManifest, capacity, unsupportedArchiveSize

        var errorDescription: String? {
            switch self {
            case .invalidManifest: String(localized: "The staged archive manifest is incomplete or invalid.")
            case .capacity: String(localized: "There is not enough free storage to create this archive.")
            case .unsupportedArchiveSize: String(localized: "This archive exceeds the mobile ZIP format limit.")
            }
        }
    }

    private static let blockSize = 256 * 1024
    private static let maximumClassicZipEntrySize: Int64 = Int64(UInt32.max)

    private static func readArtifacts(_ job: ExportStore.Job) throws -> ArtifactBundle {
        let data = try Data(contentsOf: job.manifestURL)
        guard data.count <= ExportStore.documentLimit,
              var manifest = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              var items = manifest["artifacts"] as? [[String: Any]],
              (manifest["format_version"] as? Int) == 2 else { throw Failure.invalidManifest }
        var artifacts: [Artifact] = []
        var usedPaths = Set<String>()
        for index in items.indices where items[index]["download_status"] as? String == "downloaded" {
            var item = items[index]
            guard let path = item["relative_path"] as? String,
                  safeArchivePath(path),
                  path.hasPrefix(job.stem + "/artifacts/") else { throw Failure.invalidManifest }
            let uniquePath = uniqueArchivePath(path, usedPaths: &usedPaths)
            if uniquePath != path {
                let filename = uniquePath.split(separator: "/").last.map(String.init) ?? uniquePath
                item["relative_path"] = uniquePath
                item["saved_filename"] = filename
                items[index] = item
            }
            let url = job.artifactURL(index)
            let size = try fileSize(url)
            if let declared = item["size"] as? NSNumber, declared.int64Value != size {
                throw Failure.invalidManifest
            }
            guard size <= maximumClassicZipEntrySize else { throw Failure.unsupportedArchiveSize }
            artifacts.append(Artifact(index: index, path: uniquePath, url: url, size: size))
        }
        manifest["artifacts"] = items
        if let rawCache = manifest["cached_images"] {
            guard let cache = rawCache as? [[String: Any]] else { throw Failure.invalidManifest }
            var cachedSizes: [String: Int64] = [:]
            for (offset, item) in cache.enumerated() where item["download_status"] as? String == "downloaded" {
                guard let path = item["relative_path"] as? String, safeArchivePath(path),
                      let hash = item["sha256"] as? String, let size = item["size"] as? Int64,
                      let mime = item["mime_type"] as? String,
                      let ext = ["image/png": "png", "image/jpeg": "jpg", "image/gif": "gif",
                                 "image/webp": "webp", "image/avif": "avif"][mime],
                      hash.utf8.count == 64,
                      hash.utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) }),
                      path == "\(job.stem)/artifacts/cached-images/\(hash).\(ext)",
                      (1...(2 * 1024 * 1024)).contains(size) else { throw Failure.invalidManifest }
                if let previousSize = cachedSizes[path] {
                    guard size == previousSize else { throw Failure.invalidManifest }
                    continue
                }
                let index = items.count + offset
                let url = job.artifactURL(index)
                guard usedPaths.insert(path).inserted, try fileSize(url) == size else {
                    throw Failure.invalidManifest
                }
                cachedSizes[path] = size
                artifacts.append(Artifact(index: index, path: path, url: url, size: size, expectedHash: hash))
            }
        }
        return ArtifactBundle(manifest: manifest, artifacts: artifacts)
    }

    private static func uniqueArchivePath(_ path: String, usedPaths: inout Set<String>) -> String {
        guard !usedPaths.contains(path) else {
            let components = path.split(separator: "/")
            guard let filename = components.last else { return path }
            let directory = components.dropLast().joined(separator: "/")
            let name = String(filename)
            let base = (name as NSString).deletingPathExtension
            let ext = (name as NSString).pathExtension
            var suffix = 2
            var candidate: String
            repeat {
                let numbered = base + "-\(suffix)" + (ext.isEmpty ? "" : "." + ext)
                candidate = directory.isEmpty ? numbered : directory + "/" + numbered
                suffix += 1
            } while usedPaths.contains(candidate)
            usedPaths.insert(candidate)
            return candidate
        }
        usedPaths.insert(path)
        return path
    }

    private static func safeArchivePath(_ path: String) -> Bool {
        guard !path.isEmpty, path.utf8.count <= Int(UInt16.max),
              !path.hasPrefix("/"), !path.contains("\\"),
              path.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
        return path.split(separator: "/", omittingEmptySubsequences: false)
            .allSatisfy { !$0.isEmpty && $0 != "." && $0 != ".." }
    }

    private static func atomicPublish(_ temporary: URL, to destination: URL) throws {
        guard rename(temporary.path, destination.path) == 0 else {
            if errno == ENOSPC { throw Failure.capacity }
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
        }
    }

    private static func fileSize(_ url: URL) throws -> Int64 {
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        guard let value = attributes[.size] as? NSNumber, value.int64Value >= 0 else {
            throw Failure.invalidManifest
        }
        guard value.int64Value <= maximumClassicZipEntrySize else { throw Failure.unsupportedArchiveSize }
        return value.int64Value
    }

    private static func ensureCapacity(at directory: URL, required: Int64) throws {
        let values = try directory.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        guard let available = values.volumeAvailableCapacityForImportantUsage,
              available > required + 16 * 1024 * 1024 else { throw Failure.capacity }
    }

    private static func stream(_ url: URL, expectedSize: Int64, consume: (Data) throws -> Void) throws -> (UInt32, UInt32) {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var crc = UInt32.max
        var size: Int64 = 0
        while true {
            try Task.checkCancellation()
            let readBlock = try autoreleasepool {
                // Foundation can autorelease the NSData backing each FileHandle read.
                guard let data = try handle.read(upToCount: blockSize), !data.isEmpty else { return false }
                size += Int64(data.count)
                guard size <= maximumClassicZipEntrySize else { throw Failure.unsupportedArchiveSize }
                try consume(data)
                for byte in data {
                    crc = (crc >> 8) ^ crcTable[Int((crc ^ UInt32(byte)) & 0xff)]
                }
                return true
            }
            if !readBlock { break }
        }
        guard size == expectedSize else { throw Failure.invalidManifest }
        return (crc ^ UInt32.max, UInt32(size))
    }

    private static let crcTable: [UInt32] = (0..<256).map { index in
        var value = UInt32(index)
        for _ in 0..<8 { value = value & 1 == 1 ? 0xedb88320 ^ (value >> 1) : value >> 1 }
        return value
    }

    private static func writeArchive(_ entries: [Entry], manifest sourceManifest: [String: Any]?, to url: URL) throws {
        let manager = FileManager.default
        guard entries.count < Int(UInt16.max) else { throw Failure.unsupportedArchiveSize }
        guard manager.createFile(atPath: url.path, contents: nil) else { throw Failure.capacity }
        let output = try FileHandle(forWritingTo: url)
        defer { try? output.close() }
        var central: [CentralRecord] = []
        var artifactHashes: [Int: String] = [:]
        var position: UInt64 = 0

        for entry in entries {
            try Task.checkCancellation()
            let expectedSize = entry.expectedSize
            guard safeArchivePath(entry.path), expectedSize >= 0, expectedSize <= maximumClassicZipEntrySize else {
                throw Failure.invalidManifest
            }
            let name = Data(entry.path.utf8)
            let (modifiedTime, modifiedDate) = dosTimestamp((try? entry.source.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? Date())
            let headerOffset = position
            let local = localHeader(name: name, size: UInt32(expectedSize), time: modifiedTime, date: modifiedDate)
            try output.write(contentsOf: local)
            try output.write(contentsOf: name)
            position += UInt64(local.count + name.count)

            var digest = SHA256()
            let (crc, byteCount) = try stream(entry.source, expectedSize: expectedSize) { block in
                if entry.artifactIndex != nil { digest.update(data: block) }
                try output.write(contentsOf: block)
            }
            if let index = entry.artifactIndex {
                let hash = digest.finalize().map { String(format: "%02x", $0) }.joined()
                if let expected = entry.expectedHash, hash != expected { throw Failure.invalidManifest }
                artifactHashes[index] = hash
            }
            guard byteCount == UInt32(expectedSize), headerOffset <= UInt64(UInt32.max),
                  position <= UInt64(UInt32.max) - UInt64(byteCount) else { throw Failure.unsupportedArchiveSize }
            position += UInt64(byteCount)
            try output.seek(toOffset: headerOffset + 14)
            try output.write(contentsOf: littleEndian(crc))
            try output.write(contentsOf: littleEndian(byteCount))
            try output.write(contentsOf: littleEndian(byteCount))
            try output.seek(toOffset: position)
            central.append(CentralRecord(name: name, crc: crc, size: byteCount, offset: UInt32(headerOffset), modifiedTime: modifiedTime, modifiedDate: modifiedDate))
        }

        if var manifest = sourceManifest,
           var items = manifest["artifacts"] as? [[String: Any]] {
            for index in items.indices {
                if let digest = artifactHashes[index] { items[index]["sha256"] = digest }
            }
            manifest["artifacts"] = items
            let data = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys])
            let conversationName = entries.first?.path ?? "LogGPT.json"
            let root = String(conversationName.dropLast(".json".count))
            let name = Data((root + "/artifact-manifest.json").utf8)
            let (time, date) = dosTimestamp(Date())
            let headerOffset = position
            let checksum = crc32(data)
            try output.write(contentsOf: localHeader(name: name, size: UInt32(data.count), crc: checksum, time: time, date: date))
            try output.write(contentsOf: name)
            try output.write(contentsOf: data)
            let record = CentralRecord(name: name, crc: checksum, size: UInt32(data.count), offset: UInt32(headerOffset), modifiedTime: time, modifiedDate: date)
            central.append(record)
            position += UInt64(30 + name.count + data.count)
        }

        let centralOffset = position
        for record in central {
            try Task.checkCancellation()
            let header = centralHeader(record)
            try output.write(contentsOf: header)
            try output.write(contentsOf: record.name)
            position += UInt64(header.count + record.name.count)
        }
        let centralSize = position - centralOffset
        guard centralOffset <= UInt64(UInt32.max), centralSize <= UInt64(UInt32.max) else { throw Failure.unsupportedArchiveSize }
        try output.write(contentsOf: endRecord(count: UInt16(central.count), size: UInt32(centralSize), offset: UInt32(centralOffset)))
        try output.synchronize()
    }

    private static func crc32(_ data: Data) -> UInt32 {
        var crc = UInt32.max
        for byte in data { crc = (crc >> 8) ^ crcTable[Int((crc ^ UInt32(byte)) & 0xff)] }
        return crc ^ UInt32.max
    }

    private static func localHeader(name: Data, size: UInt32, crc: UInt32 = 0, time: UInt16, date: UInt16) -> Data {
        var data = Data()
        data.append(contentsOf: [0x50, 0x4b, 0x03, 0x04])
        data.append(littleEndian(UInt16(20)))
        data.append(littleEndian(UInt16(0x0800)))
        data.append(littleEndian(UInt16(0)))
        data.append(littleEndian(time))
        data.append(littleEndian(date))
        data.append(littleEndian(crc))
        data.append(littleEndian(size))
        data.append(littleEndian(size))
        data.append(littleEndian(UInt16(name.count)))
        data.append(littleEndian(UInt16(0)))
        return data
    }

    private static func centralHeader(_ record: CentralRecord) -> Data {
        var data = Data([0x50, 0x4b, 0x01, 0x02])
        data.append(littleEndian(UInt16(20)))
        data.append(littleEndian(UInt16(20)))
        data.append(littleEndian(UInt16(0x0800)))
        data.append(littleEndian(UInt16(0)))
        data.append(littleEndian(record.modifiedTime))
        data.append(littleEndian(record.modifiedDate))
        data.append(littleEndian(record.crc))
        data.append(littleEndian(record.size))
        data.append(littleEndian(record.size))
        data.append(littleEndian(UInt16(record.name.count)))
        data.append(contentsOf: repeatElement(UInt8(0), count: 12))
        data.append(littleEndian(record.offset))
        return data
    }

    private static func endRecord(count: UInt16, size: UInt32, offset: UInt32) -> Data {
        var data = Data([0x50, 0x4b, 0x05, 0x06])
        data.append(contentsOf: repeatElement(UInt8(0), count: 4))
        data.append(littleEndian(count))
        data.append(littleEndian(count))
        data.append(littleEndian(size))
        data.append(littleEndian(offset))
        data.append(littleEndian(UInt16(0)))
        return data
    }

    private static func littleEndian<T: FixedWidthInteger>(_ value: T) -> Data {
        var little = value.littleEndian
        return withUnsafeBytes(of: &little) { Data($0) }
    }

    private static func dosTimestamp(_ date: Date) -> (UInt16, UInt16) {
        let components = Calendar(identifier: .gregorian).dateComponents(in: TimeZone(secondsFromGMT: 0)!, from: date)
        let year = min(2107, max(1980, components.year ?? 1980))
        let time = UInt16((components.hour ?? 0) << 11 | (components.minute ?? 0) << 5 | (components.second ?? 0) / 2)
        let day = components.day ?? 1
        let month = components.month ?? 1
        let stamp = UInt16((year - 1980) << 9 | month << 5 | day)
        return (time, stamp)
    }
}
