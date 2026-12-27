# LogGPT and LogGPT Plus

**[Get LogGPT on the App Store](https://apps.apple.com/us/app/loggpt/id6743342693)** · [iPhone and iPad guide](docs/user-guide/LogGPT-User-Guide.md) · [Release history](CHANGELOG.md)

Save the ChatGPT or Claude conversation you have open in Safari on **Mac (macOS), iPhone (iOS), or iPad (iPadOS)**. LogGPT gives you a portable JSON file. With LogGPT Plus, you can keep the conversation and its files together in one archive.

<p align="center">
  <img src="./LogGPT/LogGPT%20Extension/icons/Icon-512.png" width="128" height="128" alt="LogGPT icon" />
</p>

## What’s new in 1.5.0

**Claude support** is available in both LogGPT and LogGPT Plus. You can save a long Claude conversation without scrolling back to the beginning. LogGPT checks the history before saving. If it can’t verify the conversation, reload the chat and try again.

Plus lets you choose Claude uploads and generated files separately. It also saves the source of supported interactive widgets as text when available. This release adds Simplified Chinese across the apps and Safari extension.

## Choose what to save

**LogGPT** saves a single conversation as `.json`. It supports ChatGPT, ChatGPT Work, Dots, and signed-in Claude chats. Filenames include conversation dates and the title, followed by `-chat`, `-work`, `-dot`, or `-claude` when LogGPT recognizes the source.

**LogGPT Plus** is an optional, one-time in-app purchase. Say you upload a spreadsheet and get back a chart and a revised workbook. Plus can save all three files and the conversation that explains what changed in a single `.lgpt` archive.

- Review file counts, choose uploads, generated files, or both, and save your preferences for next time.
- Include available ChatGPT web thumbnails for offline viewing.
- Follow progress or cancel an export. If a file is unavailable, the archive manifest records what was saved, skipped, or unavailable.
- Turn off **Download Artifacts** to save just the JSON. You can restore your Plus purchase in the LogGPT app.

For [Dots](docs/dots-export-v1.md), LogGPT saves the main timeline. Plus can include files attached directly to it. Linked task histories and nested replies aren’t included.

## Save a conversation in Safari

1. Open LogGPT once and enable it in Safari’s extension settings. Allow access separately on `chatgpt.com` and `claude.ai` for the sites you use. Reload any conversation that was already open.
2. Wait for the reply to finish. Select the LogGPT download button in the conversation header, or choose **Download current conversation** from LogGPT in Safari’s extensions menu.
3. With Plus, choose what to include if prompted.

**On Mac**, Safari saves the export to your configured download location.

**On iPhone and iPad**, tap **Choose Location** when you see **Export ready**, then **Save LogGPT to Files** in Safari’s Share menu. Save on your device or in iCloud Drive. Use **Set Default Folder** for one-tap saves next time. The [illustrated guide](docs/user-guide/LogGPT-User-Guide.md) covers setup, saving, and troubleshooting.

## Read, print, or continue a chat

Open a `.lgpt` archive with any ZIP-compatible tool to get the conversation JSON and files. For a readable transcript, the separate [Extract Chat app for Mac](https://github.com/unixwzrd/extract-chat) converts supported JSON and `.lgpt` files to HTML, Markdown, or PDF. It can also prepare numbered Markdown files and instructions for continuing a conversation in a new ChatGPT or Claude chat.

<details>
<summary>Inside a LogGPT Plus archive</summary>

- `<stem>.json`
- `<stem>/artifact-manifest.json`
- `<stem>/artifacts/generated/`
- `<stem>/artifacts/uploaded/`
- `<stem>/artifacts/derived/`
- `<stem>/artifacts/cached-images/` (optional)

The version-2 manifest records detected and declared MIME types, hashes, sizes, stable file IDs, and sanitized source URLs. Extract Chat also accepts legacy `.zip` exports.

</details>

## Privacy and languages

LogGPT uses your existing Safari session and prepares exports on your device. You choose where the files go. LogGPT requires no separate account and includes no analytics or tracking. [Privacy policy](https://unixwzrd.ai/Policies/Privacy_LogGPT_for_Safari/)

The app and Safari extension support English, French, Spanish, German, Italian, Japanese, Portuguese, and Simplified Chinese. The app follows your app or system language. The toolbar and export dialogs follow Safari’s language.

## Support

Use the [GitHub issue forms](https://github.com/unixwzrd/LogGPT/issues/new/choose) for reproducible bugs, feature requests, and usage questions. Include the app version, device, and Safari version if available. Please don’t attach private chats, archives, or credentials to public issues. Use [private contact](https://unixwzrd.ai/contact/#private-inquiries) for billing, account, or security concerns.

If you find this extension helpful, consider supporting my work on [Patreon](https://patreon.com/unixwzrd) or [Ko-fi](https://ko-fi.com/unixwzrd). My goal with this project and others is to bring awareness to issues like parental alienation and to advocate for a child's right to have both parents involved in their lives.

Visit [Distributed Thinking Systems LLC](https://unixwzrd.ai/) for information about my other projects.

## Source and credits

LogGPT is open source under the [MIT License](LICENSE). For installation and updates, [get LogGPT from the App Store](https://apps.apple.com/us/app/loggpt/id6743342693).

Thanks to [Deskuma](https://github.com/Deskuma) for the original codebase used in the Firefox and Chrome extensions, which inspired this project.
