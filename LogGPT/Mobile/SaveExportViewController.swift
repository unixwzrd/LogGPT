import UIKit
import UniformTypeIdentifiers

/// Runs in the host's Share sheet and presents Files with a finalized URL.
final class SaveExportViewController: UIViewController, UIDocumentPickerDelegate {
    private let status = UILabel()
    private let activity = UIActivityIndicatorView(style: .medium)
    private let saveButton = UIButton(type: .system)
    private let discardButton = UIButton(type: .system)
    private let closeButton = UIButton(type: .system)
    private var store: ExportStore?
    private var job: ExportStore.Job?
    private var preparation: Task<URL, Error>?
    private weak var folderPicker: UIDocumentPickerViewController?
    private var rememberingFolder = false
    private var started = false

    deinit {
        preparation?.cancel()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        status.numberOfLines = 0
        status.textAlignment = .center
        status.font = .preferredFont(forTextStyle: .body)
        status.adjustsFontForContentSizeCategory = true
        activity.hidesWhenStopped = true
        saveButton.setTitle(String(localized: "filesSavePicker", defaultValue: "Save to Files…"), for: .normal)
        saveButton.addTarget(self, action: #selector(openPicker), for: .touchUpInside)
        saveButton.isHidden = true
        discardButton.setTitle(String(localized: "Discard export"), for: .normal)
        discardButton.tintColor = .systemRed
        discardButton.addTarget(self, action: #selector(confirmDiscard), for: .touchUpInside)
        discardButton.isHidden = true
        closeButton.setTitle(String(localized: "Done"), for: .normal)
        closeButton.addTarget(self, action: #selector(close), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [status, activity, saveButton, discardButton, closeButton])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let safeArea = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor, constant: -24),
            stack.centerYAnchor.constraint(equalTo: safeArea.centerYAnchor),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard !started else { return }
        started = true
        Task {
            guard let url = await conversationLink() else {
                status.text = String(localized: "Open a ChatGPT or Claude conversation in Safari to save a LogGPT export.")
                return
            }
            do {
                let store = try ExportStore()
                self.store = store
                job = try store.pending()
                if job != nil {
                    rememberingFolder = url.fragment == "loggpt-remember-folder"
                    if rememberingFolder {
                        saveButton.setTitle(String(localized: "Choose Default Folder…"), for: .normal)
                    }
                    discardButton.isHidden = false
                    openPicker()
                } else if try store.hasUnfinishedCapture() {
                    status.text = String(localized: "LogGPT is still collecting the export. If the capture was interrupted, you can discard it here.")
                    discardButton.isHidden = false
                } else {
                    status.text = String(localized: "No export is ready. Use LogGPT to download the conversation first.")
                }
            } catch {
                status.text = error.localizedDescription
            }
        }
    }

    private func conversationLink() async -> URL? {
        let items = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
        let urlType = UTType.url.identifier
        guard let provider = items.flatMap({ $0.attachments ?? [] })
            .first(where: { $0.hasItemConformingToTypeIdentifier(urlType) }) else { return nil }
        let item = try? await provider.loadItem(forTypeIdentifier: urlType)
        guard let url = item as? URL,
              url.scheme == "https", let host = url.host, ["chatgpt.com", "claude.ai"].contains(host),
              url.port == nil || url.port == 443, url.user == nil, url.password == nil else { return nil }
        return url
    }

    @objc private func openPicker() {
        guard let store, let job, preparation == nil else { return }
        saveButton.isHidden = true
        if rememberingFolder {
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
            folderPicker = picker
            presentFiles(picker, in: store)
            return
        }
        discardButton.isEnabled = false
        status.text = String(localized: "Preparing \(job.outputURL.lastPathComponent)…")
        activity.startAnimating()
        let worker = Task.detached(priority: .userInitiated) {
            try MobileArchiveWriter.prepare(job, in: store)
        }
        preparation = worker
        Task { [weak self] in
            let result = await worker.result
            guard let self, !worker.isCancelled else { return }
            self.preparation = nil
            self.activity.stopAnimating()
            switch result {
            case .success(let url):
                let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
                self.presentFiles(picker, in: store)
            case .failure(let error):
                self.showRetry(error.localizedDescription)
            }
        }
    }

    private func presentFiles(_ picker: UIDocumentPickerViewController, in store: ExportStore) {
        picker.directoryURL = MobileExportDestination.load(from: store)?.folderURL
        picker.delegate = self
        present(picker, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let url = urls.first, let store, let job else {
            showRetry(String(localized: "The export is still ready to save."))
            return
        }
        do {
            if controller === folderPicker {
                try MobileExportDestination(folder: url).remember(in: store, for: job)
            } else {
                try store.discard(job)
            }
            close()
        } catch {
            if controller === folderPicker {
                showRetry(String(localized: "LogGPT couldn’t remember this folder. \(error.localizedDescription)"))
            } else {
                status.text = String(localized: "The file was saved. LogGPT couldn’t clear its working copy. \(error.localizedDescription)")
                discardButton.isEnabled = true
            }
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        showRetry(String(localized: "The export is still ready to save."))
    }

    private func showRetry(_ message: String) {
        status.text = message
        saveButton.isHidden = false
        discardButton.isEnabled = true
    }

    @objc private func confirmDiscard() {
        let alert = UIAlertController(title: String(localized: "Discard this export?"), message: nil, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: String(localized: "filesKeepExport", defaultValue: "Keep Export"), style: .cancel))
        alert.addAction(UIAlertAction(title: String(localized: "Discard"), style: .destructive) { [weak self] _ in
            guard let self, let store = self.store else { return }
            do {
                if let job = self.job { try store.discard(job) }
                else { try store.discardUnfinishedCapture() }
                self.close()
            } catch {
                self.status.text = error.localizedDescription
            }
        })
        present(alert, animated: true)
    }

    @objc private func close() {
        preparation?.cancel()
        extensionContext?.completeRequest(returningItems: nil)
    }
}
