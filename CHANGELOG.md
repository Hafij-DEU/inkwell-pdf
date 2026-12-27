# Changelog

Newest first. The app's "What's new" is made from this file: run `node tools/make_changelog.mjs` after editing it.

## 0.11.0 - 2026-12-27
- New: In the desktop and Android apps, a pop-up tells you when a new version is out. Update downloads it, checks the file and installs it: on Windows the setup starts, on Android the install screen opens. You can skip a version, or turn the daily check off in Settings.
- New: The Linux desktop app has its own glass settings: strong or soft, calm or colourful, eight colour sets, or off. It works without Reefora Settings.
- Fixed: Count this device in Settings works in the desktop app.

## 0.10.0 - 2026-12-24
- New: The Android and desktop apps count how many devices use them: once a day they send their version, the system and a code that changes every month, no name and no documents. Turn it off with Count this device in Settings.

## 0.9.0 - 2026-12-24
- New: The app has a new name: Inkwell PDF is now Reefora PDF.
- Improved: The icon you know stays, with a small reef detail added.
- Improved: It is still the same app. Your settings, recent PDFs and ink stay as they are, and PDFs you saved before open as usual.
- Improved: In the Linux desktop app, searching the app menu for "Inkwell" still finds it.

## 0.8.12 - 2026-12-22
- New: Share button in the toolbar. It shares the PDF together with your ink.
- New: On Android, Share opens the system share sheet, so you can send the PDF to any app.
- New: In the desktop app, Share can email the PDF (Linux), copy the file to paste anywhere, show it in its folder or save a copy.
- New: In the browser, Share opens the browser's share panel where it has one. Otherwise it saves a copy or copies the PDF's web link.
- New: This "What's new" page, also reachable from Settings and How to use Inkwell.
- Fixed: On phones and small tablets, the "Save PDF" label pushed the search and More buttons off the screen.

## 0.8.11 - 2026-12-05
- New: Linux Flatpak bundle.
- New: Read aloud on Android with the phone's own voices, with sentence and word highlighting.
- Improved: The Web AI panel on phones opens nearly full height, with a Split/Full switch.
- Fixed: Settings did not open on some Android phones.
- Fixed: Ask AI, Explain, Send PDF and Send page on Android.

## 0.8.10 - 2026-12-05
- New: Separate layouts for Android phones and tablets, with a floating tool dock and AI button.
- Improved: Smoother pen pressure, eraser-end and side-button support on Android tablets.
- Fixed: "File access not granted" when opening older recent PDFs in the desktop app.
- Fixed: A resting palm no longer scrolls the page or cuts off pen strokes.
- Removed: The extra note text below the Web AI panel.

## 0.8.9 - 2026-12-05
- New: The desktop app keeps your AI key in the system's encrypted storage.
- Improved: AI sites must ask before using the camera, microphone or clipboard.
- Improved: The desktop app only reads and writes PDFs that you opened.
- Improved: Downloaded read-aloud voices are checked before use.
