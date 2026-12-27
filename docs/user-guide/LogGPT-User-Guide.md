# LogGPT for iPhone and iPad

LogGPT 1.5 saves the ChatGPT or Claude conversation you have open in Safari. **LogGPT Basic** saves the conversation as a `.json` file. **LogGPT Plus** is a one-time upgrade that can also save available attachments and, for ChatGPT, web thumbnails in a single `.lgpt` archive with the conversation JSON. Both formats can be saved to Files, including iCloud Drive.

The guide applies to iOS and iPadOS 16 or later. The walkthrough shows a sample conversation on iOS and iPadOS 27.2. Safari and Files controls may look different on other versions.

[Get LogGPT on the App Store](https://apps.apple.com/us/app/loggpt/id6743342693) · [Privacy Policy](https://unixwzrd.ai/Policies/Privacy_LogGPT_for_Safari/) · [Send feedback or get support on GitHub](https://github.com/unixwzrd/LogGPT/issues/new/choose)

- [Enable LogGPT in Safari](#enable-loggpt-in-safari)
- [Export a conversation](#export-a-conversation)
- [Save to Files](#save-to-files)
- [Unlock LogGPT Plus](#unlock-loggpt-plus)
- [Set a default folder](#set-a-default-folder)
- [Move LogGPT higher in Share](#move-loggpt-higher-in-share)
- [Troubleshoot an export](#troubleshoot-an-export)

See the full screenshot sequences for [iPhone](iPhone-Onboarding-Screenshots.md) and [iPad](iPad-Onboarding-Screenshots.md).

## Enable LogGPT in Safari

1. Open the LogGPT app. Its Safari section shows the setup steps.
2. Open Safari’s page menu and tap **Manage Extensions** to enable LogGPT. You can also turn on **Allow Extension** in **Settings › Apps › Safari › Extensions › LogGPT**. On older versions, start at **Settings › Safari › Extensions**.
3. In Safari, open a conversation on `chatgpt.com` or `claude.ai`. Allow LogGPT separately on each site you use, then reload the conversation. For Claude, open a signed-in chat and wait for the reply to finish. If LogGPT cannot verify the history, reload the chat and try again.

![First launch in LogGPT showing Safari setup and the Plus upgrade offer](screenshots/ipad-onboarding/01-first-launch-basic.png)

For more on extension permissions, see [Apple’s Safari extension guide](https://support.apple.com/guide/iphone/get-extensions-iphab0432bf6/ios).

## Export a conversation

### Start the download

Open the conversation or Dot you want to save. Tap the **LogGPT download icon** beside Share in the conversation header. You can also open LogGPT from Safari’s extensions menu and tap **Download current conversation**. Use that route if the button in the conversation header is missing.

![The LogGPT download icon next to Share in the ChatGPT conversation header](screenshots/ipad-onboarding/07-in-page-download.png)

### Choose what goes in the export

Basic prepares a JSON file and goes straight to [Save to Files](#save-to-files). In the **LogGPT Plus Export** dialog, turn on **Download artifacts** and choose what to include in the `.lgpt` archive.

- **Generated Content** includes available images, charts, and files created during the conversation.
- **Uploaded Content** includes available files you attached.
- **Save web thumbnails for offline viewing** (ChatGPT only) keeps copies of available image-search previews in the archive. LogGPT requests the thumbnail URLs recorded in the conversation.

Clear **Download artifacts** for JSON only. Tap **OK** to start. You can select **Don’t ask me again** to reuse your choices. To change them later, open LogGPT’s Safari extension settings. Use **Reset to Defaults** to restore the standard options.

![LogGPT Plus Export with artifact categories, thumbnail options, and OK](screenshots/ipad-onboarding/20-plus-export-options.png)

### Wait for the export to finish

**Collecting artifacts…** shows how many attachments LogGPT has collected and which file it is working on. If you also selected web thumbnails, **Saving web thumbnails…** shows how many thumbnail URLs have been processed. Tap **Cancel** in either panel to stop the export. When the file is ready to save, Safari shows **Export ready**.

![The current artifact filename and progress while collecting artifacts](screenshots/ipad-onboarding/21-collecting-artifacts.png)

![Thumbnail download progress and the Cancel button](screenshots/ipad-onboarding/22-saving-web-thumbnails.png)

For a Dot, the export covers its main timeline. Plus can also include available files attached directly to the Dot. Open any linked conversation separately to export its history.

## Save to Files

### Choose where this copy goes

The **Export ready** dialog shows the filename. With a default folder, it also shows the destination below the filename. Tap **Save** to use that folder. Tap **Change Location** for this copy to go elsewhere, or **Choose Location** if you haven’t set a default.

In the Share menu that opens, tap **Save LogGPT to Files**. Look for the download icon. Depending on your Safari version and Share layout, you may need to tap **View More** or scroll down to find it.

![Save LogGPT to Files in Safari’s Share menu after choosing a location](screenshots/ipad-onboarding/09-share-action.png)

### Confirm the folder and filename

1. In the Files picker, use **Browse** or the back arrow to switch locations. Open a folder in **iCloud Drive** to save it there, or choose **On My iPad** or **On My iPhone** for device storage.
2. Check the destination at the top. To rename your copy, tap the **Save as** field at the bottom and keep the `.json` or `.lgpt` extension.
3. Tap the blue **Save** button in Files. You can find the export in the folder you selected.

![The Files picker on iPad showing On My iPad, the Save as field, and the blue Save button](screenshots/ipad-onboarding/10-basic-files-save.png)

In this example, **Files › File Provider Storage** in LogGPT is the same location that the Files picker calls **On My iPad**.

![The Files save sheet on iPhone showing On My iPhone, the Save as field, and Save](screenshots/iphone-onboarding/11-basic-files-save.png)

## Unlock LogGPT Plus

Open the LogGPT app and tap **Unlock LogGPT Plus** to see the one-time purchase. If you’ve already bought Plus, tap **Restore purchases**. The app shows **Plus is unlocked** when the upgrade is active.

Tap **Use Plus Home Screen Icon** to switch icons. Tap **Use Standard Home Screen Icon** to switch back.

## Set a default folder

Choose a default folder if most of your exports go to the same place. You can do this the first time **Export ready** appears, or change the default during a later export.

1. Tap **Set Default Folder**, then tap **Save LogGPT to Files** in Safari’s Share menu.
2. Open the folder you want in Files and tap **Open**. This remembers the folder. Your current export stays ready in Safari.
3. Check the folder shown below the filename in **Export ready**, then tap **Save**. On later exports, **Save** uses that folder directly from Safari.

Use **Change Location** to send a single export somewhere else. Use **Set Default Folder** again to change the folder used for future saves.

![Export ready before a default is set, with Set Default Folder and Choose Location available](screenshots/ipad-onboarding/23-plus-export-ready.png)

![The Files folder picker showing Open, which confirms the default folder](screenshots/ipad-onboarding/25-default-folder-picker.png)

![Export ready with the remembered destination, Change Location, and Save](screenshots/ipad-onboarding/26-plus-save-to-default.png)

## Move LogGPT higher in Share

1. Open a conversation at `chatgpt.com` or `claude.ai` and tap Safari’s square-with-arrow **Share** button. On iPhone with the compact toolbar, open Safari’s page menu first and tap **Share**. If LogGPT’s Share menu is already open, dismiss it first.
2. Scroll to the bottom of the vertical action list and tap **Edit Actions**. Tap **View More** first if Safari shows it.
3. Under **Other Actions**, tap the green **+** beside **Save LogGPT to Files**. Once it appears in **Favorites**, drag its three-line handle toward the top. If it’s already listed in **Favorites**, start with the handle. Tap **Done** or the checkmark to keep the new order.

If Safari shows only an on/off switch for LogGPT in **Edit Actions**, you can enable it there. Move it higher when Safari offers the **+** or a reorder handle. You can also use [Set a default folder](#set-a-default-folder) to save future exports directly from **Export ready**.

![Safari’s expanded Share actions with Save LogGPT to Files and Edit Actions near the bottom](screenshots/iphone-onboarding/30-share-actions.png)

![Edit Actions with the add button next to Save LogGPT to Files under Other Actions](screenshots/iphone-onboarding/31-edit-share-actions.png)

![Save LogGPT to Files first in Favorites with its reorder handle on the right](screenshots/iphone-onboarding/33-share-reordered.png)

## Troubleshoot an export

| What you see | What to do |
| --- | --- |
| The conversation has no LogGPT button | Open LogGPT from Safari’s extensions menu and tap **Download current conversation**. If the command is unavailable, check site access and reload the tab. |
| **An export is already pending** | Save the waiting file using **Save**, **Choose Location**, or **Change Location**. If you no longer need the waiting copy, use **Discard Export** before starting again. |
| Collection stops making progress | Tap **Cancel**. If **Discard Unfinished Export** appears on the next attempt, use it to clear the unfinished copy and start again. |
| You closed the Files picker | The export remains ready. Tap **Save to Files…** if the save action offers it, or return to Safari and reopen the export dialog to choose a location again. |
| The remembered folder is unavailable | Use **Change Location** for this copy or **Set Default Folder** to pick another folder for future saves. |
| The export is too large for your device | Try fewer attachment categories, choose JSON only, or export the full conversation from Safari on your Mac. |
| A Plus attachment is missing | Check the archive’s artifact manifest for capture results. You can still save the conversation and the files LogGPT was able to collect. |
