import SwiftUI
import StoreKit
import UIKit

@main
struct LogGPTMobileApp: App {
    @StateObject private var model = MobileAppModel()

    var body: some Scene {
        WindowGroup {
            MobileAppView(model: model)
                .onAppear { model.start() }
                .onChange(of: scenePhase) { phase in
                    if phase == .active { model.refresh() }
                }
        }
    }

    @Environment(\.scenePhase) private var scenePhase
}

@MainActor
final class MobileAppModel: ObservableObject {
    @Published private(set) var pendingJob: ExportStore.Job?
    @Published private(set) var isPreparing = false
    @Published private(set) var hasUnfinishedCapture = false
    @Published private(set) var errorMessage: String?
    @Published private(set) var storeSnapshot = StoreKitManager.shared.currentSnapshot

    private var store: ExportStore?
    private var preparation: Task<URL, Error>?

    func start() {
        StoreKitManager.shared.onChange = { [weak self] snapshot in
            self?.storeSnapshot = snapshot
        }
        StoreKitManager.shared.start()
        refresh()
    }

    func refresh() {
        do {
            if store == nil { store = try ExportStore() }
            pendingJob = try store?.pending()
            let unfinished = try store?.hasUnfinishedCapture() ?? false
            hasUnfinishedCapture = pendingJob == nil && unfinished
            errorMessage = nil
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func savePending() {
        guard let job = pendingJob, let store, !isPreparing else { return }
        isPreparing = true
        errorMessage = nil
        let worker = Task.detached(priority: .userInitiated) {
            try MobileArchiveWriter.prepare(job, in: store)
        }
        preparation = worker
        Task { [weak self] in
            let result = await worker.result
            guard let self, !worker.isCancelled else { return }
            self.isPreparing = false
            self.preparation = nil
            guard self.pendingJob?.id == job.id else { return }
            switch result {
            case .success(let file):
                self.exportFile = ExportFileItem(url: file, job: job)
            case .failure(let error):
                self.errorMessage = error.localizedDescription
            }
        }
    }

    @Published var exportFile: ExportFileItem?

    func exportFinished(_ job: ExportStore.Job, success: Bool) {
        exportFile = nil
        guard success else { return }
        do {
            try store?.discard(job)
            refresh()
        } catch {
            errorMessage = "The file was saved. LogGPT could not clear its working copy. \(error.localizedDescription)"
        }
    }

    func discardPending() {
        guard let job = pendingJob else { return }
        preparation?.cancel()
        preparation = nil
        isPreparing = false
        do {
            try store?.discard(job)
            pendingJob = nil
            exportFile = nil
            isPreparing = false
            refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func discardUnfinishedCapture() {
        do {
            try store?.discardUnfinishedCapture()
            hasUnfinishedCapture = false
            refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func purchase() {
        Task { await StoreKitManager.shared.purchase() }
    }

    func restore() {
        Task { await StoreKitManager.shared.restore() }
    }
}

private struct MobileAppView: View {
    @ObservedObject var model: MobileAppModel
    @State private var confirmDiscard = false
    @State private var isUsingPlusIcon = UIApplication.shared.alternateIconName == "AppIconPlus"
    @State private var isChangingIcon = false
    @State private var iconChangeFailed = false

    var body: some View {
        NavigationStack {
            List {
                Section("Safari") {
                    Label(String(localized: "Open Safari, tap the page menu, then Extensions and enable LogGPT."), systemImage: "safari")
                    Label(String(localized: "Allow LogGPT on ChatGPT or Claude, then reload the conversation."), systemImage: "checkmark.shield")
                    Label(String(localized: "On a conversation, open Extensions and choose Download current conversation."), systemImage: "arrow.down.doc")
                    Label(String(localized: "Choose a location with Safari’s Save LogGPT to Files action. Set a default folder for future one-tap saves."), systemImage: "folder")
                }

                if model.hasUnfinishedCapture {
                    Section(String(localized: "Capture in progress")) {
                        Text(String(localized: "Return to Safari while the export is still active. If Safari closed or the capture is stuck, discard it to start again."))
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                        Button(String(localized: "Discard unfinished capture"), role: .destructive) {
                            confirmDiscard = true
                        }
                    }
                }

                if let job = model.pendingJob {
                    Section(String(localized: "Ready to save")) {
                        LabeledContent(String(localized: "File"), value: job.stem + (job.isArchive ? ".lgpt" : ".json"))
                        if model.isPreparing {
                            ProgressView(String(localized: "Preparing file for Files…"))
                        } else {
                            Button(String(localized: "Save to Files"), systemImage: "folder") {
                                model.savePending()
                            }
                            .disabled(model.exportFile != nil)
                        }
                        if model.exportFile != nil {
                            Text(String(localized: "Choose a folder in Files, including iCloud Drive. The file remains available here if you cancel."))
                                .font(.subheadline)
                                .foregroundStyle(.secondary)
                        }
                        Button(String(localized: "Discard export"), role: .destructive) {
                            confirmDiscard = true
                        }
                    }
                }

                Section("LogGPT Plus") {
                    Label(
                        model.storeSnapshot.hasPlus ? String(localized: "Plus is unlocked") : String(localized: "Export attachments in a single .lgpt archive"),
                        systemImage: model.storeSnapshot.hasPlus ? "checkmark.seal" : "archivebox"
                    )
                    if !model.storeSnapshot.hasPlus {
                        Button(
                            model.storeSnapshot.displayPrice.map { String(localized: "Unlock LogGPT Plus · \($0)") } ?? String(localized: "Unlock LogGPT Plus"),
                            action: model.purchase
                        )
                        .disabled(model.storeSnapshot.isLoading)
                    }
                    Button(String(localized: "Restore purchases"), action: model.restore)
                        .disabled(model.storeSnapshot.isLoading)
                    if UIApplication.shared.supportsAlternateIcons && (model.storeSnapshot.hasPlus || isUsingPlusIcon) {
                        Button(isUsingPlusIcon ? String(localized: "Use Standard Home Screen Icon") : String(localized: "Use Plus Home Screen Icon")) {
                            changeHomeScreenIcon()
                        }
                        .disabled(isChangingIcon || (model.storeSnapshot.isLoading && !isUsingPlusIcon))
                    }
                    if !model.storeSnapshot.message.isEmpty {
                        Text(model.storeSnapshot.message)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }

                Section(String(localized: "Help & Privacy")) {
                    Link(destination: URL(string: "https://unixwzrd.ai/projects/LogGPT/ios-guide/")!) {
                        Label(String(localized: "iPhone and iPad User Guide"), systemImage: "book")
                    }
                    Link(destination: URL(string: "https://unixwzrd.ai/Policies/Privacy_LogGPT_for_Safari/")!) {
                        Label(String(localized: "Privacy Policy"), systemImage: "hand.raised")
                    }
                }

                if let error = model.errorMessage {
                    Section {
                        Text(error).foregroundStyle(.red)
                    }
                }
            }
            .navigationTitle("LogGPT")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button(String(localized: "Refresh"), systemImage: "arrow.clockwise", action: model.refresh)
                }
            }
            .alert(String(localized: "Couldn’t change the Home Screen icon"), isPresented: $iconChangeFailed) {
                Button(String(localized: "OK"), role: .cancel) {}
            }
            .confirmationDialog(
                String(localized: "Discard this LogGPT export?"),
                isPresented: $confirmDiscard,
                titleVisibility: .visible
            ) {
                Button(String(localized: "Discard export"), role: .destructive) {
                    if model.pendingJob != nil { model.discardPending() }
                    else { model.discardUnfinishedCapture() }
                }
                Button(String(localized: "Keep export"), role: .cancel) {}
            }
            .sheet(item: $model.exportFile) { item in
                DocumentExportPicker(url: item.url) { success in
                    model.exportFinished(item.job, success: success)
                }
                .ignoresSafeArea()
            }
        }
    }

    private func changeHomeScreenIcon() {
        isChangingIcon = true
        Task {
            defer { isChangingIcon = false }
            let icon = isUsingPlusIcon ? nil : "AppIconPlus"
            do {
                try await UIApplication.shared.setAlternateIconName(icon)
                isUsingPlusIcon = UIApplication.shared.alternateIconName == "AppIconPlus"
            } catch {
                iconChangeFailed = true
            }
        }
    }
}

struct ExportFileItem: Identifiable {
    let url: URL
    let job: ExportStore.Job
    var id: UUID { job.id }
}

private struct DocumentExportPicker: UIViewControllerRepresentable {
    let url: URL
    let completion: (Bool) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(completion: completion)
    }

    func makeUIViewController(context: Context) -> UIDocumentPickerViewController {
        let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIDocumentPickerViewController, context: Context) {}

    final class Coordinator: NSObject, UIDocumentPickerDelegate {
        private let completion: (Bool) -> Void
        private var completed = false

        init(completion: @escaping (Bool) -> Void) {
            self.completion = completion
        }

        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            guard !completed else { return }
            completed = true
            completion(!urls.isEmpty)
        }

        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
            guard !completed else { return }
            completed = true
            completion(false)
        }
    }
}
