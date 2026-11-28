# LogGPT onboarding on iPad

Captured on an iPad (A16) simulator running iPadOS 27.2 with LogGPT 1.3.5, build 28. The sequence starts with the development build at the Home Screen and uses a sample conversation. The Plus payment and confirmation screens show Xcode’s local test environment. Some Safari frames include the simulator’s ChatGPT display name.

## Install and enable in Safari

1. [LogGPT on the Home Screen after installation](screenshots/ipad-onboarding/00-installed-home-screen.png)
2. [First launch with Safari instructions and the Basic upgrade offer](screenshots/ipad-onboarding/01-first-launch-basic.png)
3. [Manage Extensions with LogGPT off](screenshots/ipad-onboarding/02-safari-extensions-menu.png)
4. [LogGPT switched on](screenshots/ipad-onboarding/03-enable-loggpt.png)
5. [LogGPT in Safari’s extensions menu](screenshots/ipad-onboarding/04-safari-toolbar-loggpt.png)
6. [Safari asks for access to chatgpt.com](screenshots/ipad-onboarding/05-chatgpt-site-permission.png)
7. [Basic popup with Download current conversation](screenshots/ipad-onboarding/06-basic-toolbar-popup.png)
8. [LogGPT’s download button in the conversation header after reload](screenshots/ipad-onboarding/07-in-page-download.png)

## Save a Basic export

1. [Export ready with a .json filename and Choose Location](screenshots/ipad-onboarding/08-basic-export.png)
2. [Save LogGPT to Files in Safari’s Share menu](screenshots/ipad-onboarding/09-share-action.png)
3. [Files save picker with the filename field and Save](screenshots/ipad-onboarding/10-basic-files-save.png)
4. [Downloads selected as the current export’s destination](screenshots/ipad-onboarding/11-basic-save-destination.png)
5. [The saved JSON file in Downloads](screenshots/ipad-onboarding/12-basic-export-saved.png)

The Share action was already in Favorites on this simulator. The guide has screenshots of [finding and reordering the action](LogGPT-User-Guide.md#move-loggpt-higher-in-share).

## Upgrade to Plus

1. [Unlock LogGPT Plus in the app](screenshots/ipad-onboarding/13-unlock-plus.png)
2. [Xcode’s simulated purchase sheet](screenshots/ipad-onboarding/14-storekit-test-purchase.png)
3. [Successful test purchase](screenshots/ipad-onboarding/15-plus-test-purchase-confirmed.png)
4. [Plus is unlocked and the optional Home Screen icon control appears](screenshots/ipad-onboarding/16-plus-unlocked.png)
5. [iPadOS confirms the icon change](screenshots/ipad-onboarding/17-plus-home-screen-icon-confirmation.png)
6. [The Plus icon on the Home Screen](screenshots/ipad-onboarding/18-plus-home-screen-icon.png)
7. [Plus settings and artifact categories in Safari’s toolbar popup](screenshots/ipad-onboarding/19-plus-safari-popup.png)

To reproduce the simulated purchase sheet, run the **LogGPT iOS** scheme from Xcode on the simulator with its StoreKit configuration and then tap **Unlock LogGPT Plus**. The sheet is labeled **Xcode** and confirms that the purchase is for testing.

## Save a Plus archive and remember the folder

1. [LogGPT Plus Export with artifact and thumbnail options](screenshots/ipad-onboarding/20-plus-export-options.png)
2. [Collecting artifacts progress](screenshots/ipad-onboarding/21-collecting-artifacts.png)
3. [Saving web thumbnails progress](screenshots/ipad-onboarding/22-saving-web-thumbnails.png)
4. [Export ready with a .lgpt filename and Set Default Folder](screenshots/ipad-onboarding/23-plus-export-ready.png)
5. [Save LogGPT to Files after starting Set Default Folder](screenshots/ipad-onboarding/24-set-default-folder-share.png)
6. [Tap Open to remember the Downloads folder](screenshots/ipad-onboarding/25-default-folder-picker.png)
7. [Export ready with the remembered location and direct Save](screenshots/ipad-onboarding/26-plus-save-to-default.png)
8. [Export saved confirmation](screenshots/ipad-onboarding/27-plus-save-confirmation.png)
9. [The Basic JSON and Plus archive together in Files](screenshots/ipad-onboarding/28-basic-and-plus-in-files.png)

Both test exports went to **On My iPad › Downloads**. A one-time save uses **Choose Location** and the Files picker’s **Save** button. **Set Default Folder** uses **Open** to remember the folder, then **Save** in LogGPT to write the export.
