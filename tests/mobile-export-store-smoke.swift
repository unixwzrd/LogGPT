import Darwin
import Foundation

@main
struct MobileExportStoreSmoke {
    static func main() throws {
        let arguments = CommandLine.arguments
        if arguments.count == 4 || arguments.count == 5,
           arguments[1] == "--seed" {
            try seedSimulator(group: arguments[2], fixture: arguments[3], plus: arguments.last == "--plus")
            return
        }

        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = ExportStore(root: root)
        let json = Data(#"{"title":"Test 🧪"}"#.utf8)
        let job = try store.begin(stem: "test", archive: false)
        try checkLockContention(store: store, root: root)
        let unfinished = try store.unfinishedCaptureID()
        precondition(unfinished == job)
        let busy = try store.hasUnfinishedCapture()
        precondition(busy)
        try expectFailure(.busy) { _ = try store.begin(stem: "second", archive: false) }
        try expectFailure(.invalid) { _ = try store.append(job, entry: "../secret", offset: 0, data: json) }
        try expectFailure(.invalid) { _ = try store.append(job, entry: "conversation", offset: 0, data: Data(count: ExportStore.chunkSize + 1)) }
        let first = try store.append(job, entry: "conversation", offset: 0, data: json.prefix(3))
        precondition(first == 3)
        let reopened = ExportStore(root: root)
        try expectFailure(.interrupted) { _ = try reopened.append(job, entry: "conversation", offset: 0, data: json) }
        let last = try reopened.append(job, entry: "conversation", offset: first, data: json.dropFirst(3))
        precondition(last == json.count)
        let partial = try reopened.pending()
        precondition(partial == nil)
        try reopened.finish(job)
        let finishedCapture = try reopened.unfinishedCaptureID()
        precondition(finishedCapture == nil)
        let pending = try reopened.pending()!
        let staged = try Data(contentsOf: pending.conversationURL)
        precondition(staged == json && pending.id == job)
        try expectFailure(.interrupted) { try reopened.discardUnfinishedCapture() }
        try store.withPreparationLock(for: pending) {
            try expectFailure(.busy) { try reopened.discard(pending) }
            let current = try reopened.pending()
            precondition(current?.id == pending.id)
        }
        try reopened.discard(pending)
        try expectFailure(.interrupted) { try reopened.withPreparationLock(for: pending) {} }

        let archive = try reopened.begin(stem: "archive-test", archive: true)
        _ = try reopened.append(archive, entry: "conversation", offset: 0, data: json)
        _ = try reopened.append(archive, entry: "0", offset: 0, data: Data([1, 2, 3]))
        try reopened.resetArtifact(archive, index: 0)
        _ = try reopened.append(archive, entry: "0", offset: 0, data: Data())
        let stagedArtifact = root.appendingPathComponent("pending/artifact-0")
        let file = try FileHandle(forWritingTo: stagedArtifact)
        try file.truncate(atOffset: UInt64(ExportStore.attachmentLimit))
        try file.close()
        try expectFailure(.limit) { _ = try reopened.append(archive, entry: "1", offset: 0, data: Data([1])) }
        try expectFailure(.invalid) { try reopened.finish(archive) }
        try reopened.discardUnfinishedCapture()
        let remainder = try reopened.pending()
        precondition(remainder == nil)
        print("Mobile export staging checks passed")
    }

    static func checkLockContention(store: ExportStore, root: URL) throws {
        let descriptor = open(root.appendingPathComponent("lock").path, O_RDWR)
        precondition(descriptor >= 0)
        precondition(flock(descriptor, LOCK_EX) == 0)
        let released = DispatchSemaphore(value: 0)
        DispatchQueue.global().asyncAfter(deadline: .now() + 2.5) {
            flock(descriptor, LOCK_UN)
            released.signal()
        }
        defer {
            released.wait()
            close(descriptor)
        }
        try expectFailure(.storageBusy) { _ = try store.unfinishedCaptureID() }
    }

    /// Seeds a fresh simulator without adding test-only behavior to LogGPT.
    static func seedSimulator(group: String, fixture: String, plus: Bool) throws {
        let root = URL(fileURLWithPath: group, isDirectory: true)
            .appendingPathComponent("Library/Application Support/LogGPT Exports", isDirectory: true)
        let store = ExportStore(root: root)
        let stem = plus ? "loggpt-plus-simulator-fixture" : "chatgpt-simulator-fixture"
        let id = try store.begin(stem: stem, archive: plus)
        do {
            let json = try Data(contentsOf: URL(fileURLWithPath: fixture))
            _ = try store.append(id, entry: "conversation", offset: 0, data: json)
            if plus {
                let chunk = Data(repeating: 97, count: ExportStore.chunkSize)
                var offset: Int64 = 0
                for _ in 0..<8 {
                    offset = try store.append(id, entry: "0", offset: offset, data: chunk)
                }
                let manifest: [String: Any] = [
                    "format_version": 2, "source_file": stem + ".json", "item_count": 1,
                    "artifacts": [[
                        "canonical_id": "sample-file", "origin": "uploaded", "download_status": "downloaded",
                        "relative_path": stem + "/artifacts/uploaded/sample.txt", "size": offset,
                        "original_filename": "sample.txt", "saved_filename": "sample.txt",
                    ]],
                ]
                _ = try store.append(id, entry: "manifest", offset: 0, data: JSONSerialization.data(withJSONObject: manifest))
            }
            try store.finish(id)
        } catch {
            try? store.cancel(id)
            throw error
        }
    }

    static func expectFailure(_ expected: ExportStore.Failure, _ operation: () throws -> Void) throws {
        do {
            try operation()
            preconditionFailure("Expected \(expected)")
        } catch let failure as ExportStore.Failure {
            precondition(failure == expected, "Expected \(expected), got \(failure)")
        }
    }
}
