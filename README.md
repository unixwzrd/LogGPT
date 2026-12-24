# LogGPT and LogGPT Plus

LogGPT saves ChatGPT and Claude conversations as JSON from Safari on Mac, iPhone and iPad. The optional LogGPT Plus upgrade can also archive available attachments in a single `.lgpt` file.

<p align="center">
  <img src="./LogGPT/LogGPT%20Extension/icons/Icon-512.png" alt="LogGPT Icon" />
</p>

## Table of Contents

- [LogGPT and LogGPT Plus](#loggpt-and-loggpt-plus)
  - [Table of Contents](#table-of-contents)
  - [Project Update](#project-update)
  - [Exporting ChatGPT and Claude conversations](#exporting-chatgpt-and-claude-conversations)
  - [Features](#features)
    - [LogGPT and the Plus upgrade](#loggpt-and-the-plus-upgrade)
  - [Safari Extension](#safari-extension)
    - [Why Use It?](#why-use-it)
    - [Using the Extension](#using-the-extension)
    - [Uninstalling the Extension](#uninstalling-the-extension)
  - [Build It Yourself](#build-it-yourself)
    - [Localization](#localization)
  - [Support](#support)
  - [Changelog](#changelog)
    - [2026-12-23 v1.5.0](#2026-12-23-v150)
    - [2026-11-30 v1.4.0](#2026-11-30-v140)
    - [2026-11-18  v1.3.5](#2026-11-18--v135)
    - [2026-11-17  v1.3.4](#2026-11-17--v134)
    - [2026-11-16  v1.3.3](#2026-11-16--v133)
    - [2026-10-03  v1.3.2](#2026-10-03--v132)
    - [2026-10-01  v1.3.1](#2026-10-01--v131)
    - [2026-09-14  v1.3.0](#2026-09-14--v130)
    - [2026-09-13  v1.2.1](#2026-09-13--v121)
    - [2026-08-18  v1.2.0](#2026-08-18--v120)
    - [2025-06-22  v1.0.6](#2025-06-22--v106)
  - [Credits](#credits)
  
## Project Update

**LogGPT 1.5.0 (build 18)** adds Claude support to both Basic and Plus. The Mac and iOS builds have been submitted to Apple. Check the version in the [App Store](https://apps.apple.com/us/app/loggpt/id6743342693) before installing: version 1.4.0 does not include Claude.

[Release history](CHANGELOG.md) · [iPhone and iPad user guide](docs/user-guide/LogGPT-User-Guide.md)

**Recent UI Update:**

- The LogGPT button sits beside Share in the ChatGPT conversation header when the header is visible.
- The LogGPT Plus export dialog lets you choose generated files, uploaded files, and whether to save web thumbnails for offline viewing.
- Export dialogs now show conversation preparation, artifact counts, collection progress, and ZIP creation progress. Long exports can be cancelled without producing a partial download.

## Exporting ChatGPT and Claude conversations

In Safari, allow LogGPT separately on chatgpt.com and claude.ai. Reload the open conversation and wait for any reply to finish. Use the page button or choose **Download current conversation** in the toolbar. On iPhone or iPad, follow **Export ready** to save to Files.

For Claude, use a signed-in private chat. LogGPT checks the conversation history before saving; if it cannot verify the history, reload that chat and retry. Plus includes retrievable uploads and generated files, and preserves embedded widget source as text. ChatGPT web thumbnails are a separate feature. Check the archive manifest for unavailable files.

## Features

- Dots support: export the main conversation timeline as JSON, or include directly attached files in a Plus ZIP. The download button appears before the Dot's conversation actions menu. Linked task histories and nested reply histories are not included.
- Export filenames use `-chat`, `-work`, `-dot`, or `-claude` when the captured JSON contains a recognized origin marker. Unknown origins retain the existing naming; conversation titles and model names are not used to guess the source.
- Source-specific capture adapters preserve ordinary ChatGPT/Work payloads and native Dots messages without forcing different protocols into one parser. See [the Dots export contract](docs/dots-export-v1.md).
- LogGPT will download chat history in JSON format.
- LogGPT Plus will download chat history in JSON format, and optionally generated, uploaded or both in a ZIP-based `.lgpt` archive.
- Full conversation export to JSON format
- Start an export from the ChatGPT or Claude conversation header or the Safari toolbar popup
- Button size is 48x32px with a 32x32px icon, matching the style of other header actions
- Robust injection logic ensures the button remains visible even if the page content changes dynamically
- **NEW**: Consistent download icon display across all page states and navigation
- Supports browser compatibility for Safari
- Preserves chat logs for documentation, import, and analysis
- Prioritizes user privacy: **no tracking or data collection**

### LogGPT and the Plus upgrade

The App Store product remains one app:

- `LogGPT` downloads conversation JSON without an upgrade.
- The permanent `LogGPT Plus` non-consumable unlocks a single JSON-plus-artifacts archive as `<stem>.lgpt`. It remains a standard ZIP container; Extract Chat registers its Finder description as **LogGPT Plus file for Extract Chat**. Standalone JSON remains `.json`, and Extract Chat continues accepting previous `.zip` exports.

The upgrade uses Apple StoreKit entirely on-device. LogGPT has no user accounts, analytics, telemetry, or purchase server. The repo retains the standalone `LogGPT Plus` target as an optional future SKU, but it is not required for the current upgrade model.

The shared export contract with `extract-chat` is:

- `<stem>.json`
- `<stem>/artifact-manifest.json`
- `<stem>/artifacts/generated/`
- `<stem>/artifacts/uploaded/`
- `<stem>/artifacts/derived/`
- `<stem>/artifacts/cached-images/` (optional)

The version-2 manifest records detected and declared MIME types, hashes, sizes, stable file IDs, and sanitized source URLs. Artifact capture is format-agnostic: images, vector graphics, audio, video, documents, tabular files, archives, and unknown binary data are preserved byte-for-byte. `extract-chat` consumes this package offline and prefers local artifact links in rendered Markdown/HTML.

Current status:

- The Xcode project contains the `LogGPT` Mac app and the `LogGPT iOS` app for iPhone and iPad, backed by shared Swift and JavaScript sources. The mobile app embeds Safari and Files Share extensions.
- The Basic and Plus products share extension sources; StoreKit entitlement or the standalone Plus bundle gates artifact capture.
- Partial artifact failures still produce a usable ZIP and are recorded in the artifact manifest.
- Basic and Plus exports provide immediate preparation feedback, while Plus displays artifact collection and ZIP creation progress even when saved preferences skip the selection dialog.
- Plus export choices report total, generated, and uploaded artifact counts, and long exports can be cancelled safely.
- ChatGPT Work generated images, workspace-linked generated files, and uploaded attachments are included when they are available through the conversation session.
- Basic users see one concise upgrade explanation on their first JSON download. It is dismissed by default, can be restored from Reset to Defaults, and never interrupts Plus exports.
- Entitlement-aware toolbar and page icons refresh without a ChatGPT page reload (on focus, hover, download, and a lightweight ten-second visible-page check).

## Safari Extension

Install [LogGPT from the App Store](https://apps.apple.com/us/app/loggpt/id6743342693) or [build from source](#build-it-yourself). Open the containing app once, then enable LogGPT in Safari and allow access separately on `chatgpt.com` and `claude.ai` for the sites you use.

### Why Use It?

- Summarize and analyze past chat sessions
- Convert saved conversations to Markdown, HTML or PDF with the separate [Extract Chat](https://github.com/unixwzrd/extract-chat) Mac app
- Use Extract Chat’s numbered Markdown files and generated instructions to continue the discussion in a fresh ChatGPT or Claude conversation

### Using the Extension

1. Open a ChatGPT or Claude conversation in Safari.
2. Select the LogGPT download button in the conversation header.
3. On Mac, Safari saves Basic exports as JSON in its configured download folder. On iPhone and iPad, **Export ready** lets you choose where to save the file.

If the page button is missing, open LogGPT's browser toolbar popup and choose **Download current conversation**. This uses the same Basic/Plus settings and export flow, with progress, options and cancellation shown in the conversation page. It works without a page-header button, but the extension must still be enabled and allowed on the current site; reload the page after updating or re-enabling it. The Dot button uses the marked header action strip and is restored after header replacement rather than depending on the menu's wording.

On iPhone and iPad, tap **Choose Location** or **Change Location**, then select **Save LogGPT to Files** in Safari’s Share menu. The Files picker lets you pick a folder, edit the filename, and tap **Save**. You can add the action to Favorites in Safari’s **Edit Actions**. To enable one-tap **Save**, use **Set Default Folder** once to grant access for future exports. **Discard Export** clears the staged copy after confirmation.

After purchasing `LogGPT Plus`, click the Safari toolbar extension icon to configure:

- `Generated Content`
- `Uploaded Content`
- `Save web thumbnails for offline viewing`

With **Download Artifacts** off, or with all three options off, the button downloads JSON only. Otherwise it downloads one ZIP-based `.lgpt` file containing the JSON and the selected artifacts. Uploaded classification takes precedence when an item is referenced in both contexts. Double-clicking a `.lgpt` file opens Extract Chat's configuration queue when that app is installed; `.json` also offers Extract Chat under Open With without changing the user's existing JSON default.

Turn on **Download Artifacts** to select generated content, uploaded content, and web thumbnails. Clear any category you want to skip. Turning off **Download Artifacts** clears all three and exports JSON. **Reset to Defaults** enables all categories. LogGPT requests only the existing CDN thumbnail URLs recorded in the export. When a thumbnail can be saved, Extract Chat can display it inline in HTML and Markdown while keeping the original links. Expired or unavailable thumbnails do not prevent the rest of the archive from being saved.

LogGPT reports conversation preparation immediately after the download button is selected. Plus displays the available artifact counts before export and then reports collection and ZIP creation progress. Saved choices can skip the selection dialog without hiding progress, and Cancel stops an unfinished export without creating a partial download.

- While the extension is active, the icon in the Menu Bar will be "on" and when inactive it will be greyed out.

  ![Screenshot of Safari Extension](./LogGPT/LogGPT/Assets.xcassets/AppIcon.appiconset/Icon-128-download.png)

### Uninstalling the Extension

On Mac, open **Safari › Settings › Extensions** and select **LogGPT** to turn off or uninstall the extension. On iPhone or iPad, use Safari’s **Manage Extensions** to turn it off, or delete the LogGPT app to remove its extensions.

## Build It Yourself

You will need Xcode from the Mac App Store. Clone the repository and open the included project:

```bash
git clone https://github.com/unixwzrd/LogGPT.git
cd LogGPT
open LogGPT/LogGPT.xcodeproj
```

Select the **LogGPT** scheme for Mac, or **LogGPT iOS** for an iPhone or iPad simulator or device. For a signed device build, configure the signing team for the app and its embedded extensions. Run the containing app once, then enable the extension in Safari. The shared Run schemes use the local StoreKit catalog for test purchases when launched from Xcode.

### Localization

The app and Safari extension support English, French, Spanish, German, Italian, Japanese, Portuguese, and Simplified Chinese. The native apps follow their selected app or system language. Safari’s toolbar and export dialogs follow Safari’s language.

To add a language, update the WebExtension message catalogs in `_locales` and the Xcode string catalogs for the native UI, Mac window, and Files Share action. Run `node --test tests/*.test.js` to check message coverage and substitutions. For manual testing, set **App Language** in the Xcode scheme’s Run options and use a simulator with the requested system language to check the Safari workflow.

## Support

Use the [GitHub issue forms](https://github.com/unixwzrd/LogGPT/issues/new/choose) for reproducible bugs, feature requests, and usage questions. Include the app version, device, and Safari version if available. Use [private contact](https://unixwzrd.ai/contact/#private-inquiries) for billing, account, or security concerns.

If you find this extension helpful, consider supporting my work on [Patreon](https://patreon.com/unixwzrd) or [Ko-fi](https://ko-fi.com/unixwzrd). My goal with this project and others is to bring awareness to issues like parental alienation and to advocate for a child's right to have both parents involved in their lives.

Visit [Distributed Thinking Systems LLC](https://unixwzrd.ai/) for information about my other projects.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for the full release history.

### 2026-12-23 v1.5.0

- Save a signed-in Claude conversation from Safari on Mac, iPhone or iPad without manually scrolling through its history.
- Choose available Claude uploads and generated files in Plus, including captured widget source. Check the archive manifest for files that could not be saved.
- Added Simplified Chinese and updated localized setup and export messages for both services.

### 2026-11-30 v1.4.0

- Added the iPhone and iPad app with Safari exports, Files saving, and the optional LogGPT Plus upgrade.
- Localized Basic and Plus in English, French, Spanish, German, Italian, Japanese, and Portuguese across the native apps and Safari extension.
- Added offline web thumbnails to Plus archives and improved cancellation and recovery when an artifact is unavailable.
- Added Help & Privacy links in the app, an illustrated mobile guide, and GitHub issue forms for feedback and support.

### 2026-11-18  v1.3.5

- Added Download current conversation to the Safari toolbar popup as a fallback when the in-page button is missing
- Restored the Dots download button after header changes and improved its placement and recovery
- Changed Plus artifact bundles to ZIP-based `.lgpt` files for Extract Chat; JSON-only downloads are unchanged
- Refined the toolbar popup layout so the Plus settings and bottom controls fit without scrolling
- Updated app and extension submission versions to 1.3.5, build 16

### 2026-11-17  v1.3.4

- Added Dots main-timeline JSON export and optional Plus ZIPs containing directly attached files, with the download control before the conversation actions menu
- Added paginated Dots history collection with progress, cancellation, and sender attribution while preserving native message records
- Added source postfixes to export names: `-chat`, `-work`, `-dot`, or `-claude` for recognized origins, always appended after the complete conversation title
- Added manifest validation across Basic and Plus extension variants
- Updated app and extension submission versions to 1.3.4, build 15

### 2026-11-16  v1.3.3

- Restored visible checkboxes in the Plus export dialog and Basic upgrade notice when ChatGPT page styles hide native controls

### 2026-10-03  v1.3.2

- Fixed a button-reconciliation race condition that could freeze Safari when switching ChatGPT conversations
- Restored download button injection during conversation navigation without requiring a page reload
- Ignored hidden conversation headers and prevented repeated self-insertion of the download button

### 2026-10-01  v1.3.1

- Restored the LogGPT download button after ChatGPT changed its conversation title-bar structure
- Kept the button immediately before Share across current and earlier ChatGPT header layouts
- Improved button relocation when ChatGPT replaces the visible title bar during in-page navigation

### 2026-09-14  v1.3.0

- Added artifact discovery for ChatGPT Work generated images, workspace-linked generated files, and uploaded attachments

### 2026-09-13  v1.2.1

- Added immediate conversation preparation feedback for Basic and Plus exports
- Added generated, uploaded, and total artifact counts to Plus export choices
- Added artifact collection and ZIP creation progress for all Plus archive downloads
- Added cancellation without partial downloads and protection against duplicate export requests

### 2026-08-18  v1.2.0

- Added a target-ready `LogGPT Plus` export contract with premium manifests
- Refactored the content script so the base product remains JSON-only while the Plus SKU can prompt for optional media export
- Added a single ZIP containing JSON, categorized artifacts, and `artifact-manifest.json`
- Added generated/uploaded artifact controls in the toolbar popup
- Aligned export naming with `extract-chat` so JSON and media bundles share a deterministic stem
- Added separate base and Plus Xcode app/extension targets with shared sources

### 2025-06-22  v1.0.6

- **FIXED**: Button persistence issue when page refreshes or DOM changes
- **REFACTORED**: Separated button creation from event handler logic for better performance
- Moved download button handler to dedicated function to avoid recreation on each injection
- Simplified button injection function to focus solely on DOM manipulation
- Button now persists through ChatGPT's dynamic UI updates and page refreshes

## Credits

Thanks to [Deskuma](https://github.com/Deskuma) for the original codebase used in the Firefox and Chrome extensions, which inspired this project.
