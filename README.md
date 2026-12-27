# Reefora PDF (browser extension, desktop app and Android app)

Reefora PDF lets you write on PDF files as if they were paper. Use a pen that reacts to pressure, a highlighter that keeps the text sharp, an eraser, typed text, pictures and comments. You can also add blank pages for notes.

<img src="docs/screenshots/pdf.webp" alt="Highlighter and pen on a PDF in Reefora PDF" width="860">

Saving writes into the same PDF, so your notes also appear in other PDF programs. Your ink stays editable when you open the file again. Autosave does this for you. You can also keep the PDF untouched and store your notes in a separate .xopp file, as Xournal++ does.

It is a good place to read. Every PDF opens again at the page where you stopped. Read aloud marks each sentence and word while it reads and scrolls along, at the speed you like. The desktop app has offline voices for 41 languages.

A side panel holds the AI you already use: Gemini, ChatGPT, Claude, Copilot, Perplexity, DeepSeek, Grok or Mistral, with your own login. Send the whole PDF, one page or a selection, and ask about it. Nothing is sent until you press Send. With your own API key you can also chat with links to the right page and let the AI find and highlight passages.

Reefora PDF was called Inkwell PDF up to version 0.8.12. The package names, commands, folders and release file names still use `inkwell`, so an update installs over the old version and keeps its data.

## Features

- **Pen, highlighter and eraser**: With pressure from a stylus, in any colour.
- **Text and pictures**: Type with any installed font, and paste or insert pictures. Move and resize them later.
- **Comments**: Sticky notes with formatting that other PDF readers show too.
- **Saves into the PDF**: Notes are part of the file and stay editable. A flattened copy can be exported.
- **Works with Xournal++**: Reads and writes .xopp files.
- **Read aloud**: Marks each word as it reads. Offline voices for 41 languages in the desktop app.
- **Remembers your place**: Opens every PDF at the page where you left it, with the AI chat you had open.
- **AI side panel**: Eight AI services with your own login, or your own API key.
- **AI search**: Finds passages in the document and highlights them.
- **Find, zoom and thumbnails**: Move quickly through long documents.
- **Share**: Send the PDF with your notes from the app.
- **Android app**: Pen pressure, pinch to zoom, and saving back into the same file.
- **Browser extension**: Opens PDF links in Chrome, Brave and Edge.

## Desktop app (Linux .deb, Windows .exe)
The same editor as its own app, no browser needed. Download `inkwell-pdf_<version>_amd64.deb` from the latest release and install it:

```bash
sudo apt install ./inkwell-pdf_0.11.0_amd64.deb
```

Windows 10/11: download `inkwell-pdf-<version>-setup.exe` from the latest release and run it (installs for your user; Reefora Hub for Windows can install and update it too). When a new version is out, a pop-up offers it: **Update** downloads the setup, checks it and starts it. Read aloud downloads the Windows build of Piper.

Open PDFs with **Open**, by dropping them on the window, or with "Open with Reefora PDF" in the file manager. Save (Ctrl+S) and autosave write straight into the PDF wherever it is. The sidebar has the same Web tab (Gemini, ChatGPT, Claude… signed in right inside the app, with Send PDF / page / selection) plus Chat and AI search (API key). Source: `desktop/` (Electron: the same Chromium engine as Chrome and Brave, so pages, text selection and the AI sites behave as in the browser), built on GitHub Actions (`.github/workflows/desktop.yml`).

## Android app (.apk)

<p align="center"><img src="docs/screenshots/phone.webp" width="300" alt="Reefora PDF on a phone"></p>

`inkwell-pdf-<version>.apk` on the releases page (package `com.hafij.inkwell`). It replaces the old
Reefora PDF app and installs over it. Open a PDF from Files or any app (Open with / Share), or with the
Open button. Saving and autosave write back into the same file; the `.xopp` notes next to a PDF ask
once where to go. Pen pressure, stylus eraser (eraser end or side button), two-finger pinch zoom,
long-press text selection with the highlight bar, and the Web AI panel all work.
When a new version is out, a pop-up offers it: **Update** downloads the APK, checks it and opens Android's install screen.
Source: `android/` (plain Java WebView shell; the web app is copied in at build time).

## Install (unpacked)
With [Reefora Hub](https://github.com/Hafij-DEU/Application-hub): install **Reefora PDF** in My Apps ▸ Browser extensions. It unpacks the latest release into `~/Documents/Inkwell PDF Browser Extension` and keeps that folder up to date.

Then, once:
1. Open `chrome://extensions` (Brave: `brave://extensions`, Edge: `edge://extensions`).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick `~/Documents/Inkwell PDF Browser Extension` (or this folder, or an unzipped release `.zip`).
4. Optional: in the extension's **Details**, turn on **Allow access to file URLs** to open `file:///…pdf` tabs.

After an update, click the reload button on Reefora PDF's card in the extensions page. The extension ID is fixed by the `key` in `manifest.json` (`obnjolopihoilnemnlcekpnbokjfcmdb`), so the ID, settings and ink kept in the browser stay the same whichever folder it is loaded from.

Click the toolbar icon to open the viewer. On a PDF tab, the icon reopens that PDF in Reefora PDF. Right-click a PDF link → **Open PDF in Reefora PDF**.

## Features
- PDF links and local PDFs (file://) open in Reefora PDF instead of the browser's own viewer. Turn this off by right-clicking the toolbar icon and unticking "Open PDFs in Reefora PDF automatically". For local files, turn on "Allow access to file URLs" for Reefora PDF on the extensions page. Add `#noinkwell` to a PDF address to use the browser's viewer once.
- Pages with thumbnails, zoom (Ctrl+wheel), find (Ctrl+F), text selection.
- Read aloud (speaker button, Ctrl+Shift+U), like Edge's: from the selection or the top of the visible page, sentence and word highlighted, the page scrolls along; Space pauses, Esc stops, speed 0.5–2.5×. The desktop app reads with Piper, natural offline voices for 41 languages downloaded once in Settings → Read aloud (Download, Update, Import .onnx voice files, Delete; deleting the last voice removes Piper completely). The extension uses the browser's voices (Edge's natural voices in Edge).
- Remembers where you left off: each PDF reopens at the same page and scroll position, and the Web tab reopens the chat (e.g. the Gemini conversation) you had open with that PDF, also after a browser restart.
- Save (Ctrl+S) and autosave replace the PDF you opened; Save as (Ctrl+Shift+S) makes a copy. For PDFs opened from disk (file://), allow their folder once (Settings → Saving, or the prompt on first save); Downloads, Documents, Desktop or a drive folder work, the whole Home folder is blocked by the browser.
- Sidebar Web tab (default): Gemini (default), ChatGPT, Claude, Microsoft Copilot, Perplexity, DeepSeek, Grok or Mistral Le Chat with your own login; pick it in Settings → Sidebar (the only place to change it). Chat and AI search tabs (API key) can be turned off there; with Chat off or no key, Ask AI / Explain / Translate send the selection to the web AI.
- AI sidebar on any web page (browser side panel): right-click a page › **Ask Reefora PDF AI about this page**, selected text › **Send to Reefora PDF AI**, the toolbar icon's right-click menu › **Open Reefora PDF AI sidebar**, or Alt+I. Same Web / Chat / AI search tabs, settings and chats as in the PDF viewer; Send page / Send selection put the tab's text into the prompt box, and nothing is sent until you press Send. Reefora PDF reads the tab only when you ask; on a tab it may not read yet it offers "Allow on all sites" (optional permission).
- Send PDF (Web tab): attaches the open PDF, with your ink, to the web AI's prompt so it can read the whole document. Most sites need you to be signed in to take files; if the site takes no file, Reefora PDF sends the text instead. Nothing is sent until you press Send on the site.
- Pen (pressure with a stylus), highlighter, eraser, text, images (Ctrl+V paste, Insert image, drop on a page).
- Text (T): click to type (the box grows with the text) or drag to draw a box (the text wraps inside it). Toolbar: any installed font (searchable list, each name shown in its own font, recent fonts first), S / M / L sizes, any size in the number field, any colour. Saved PDFs embed the font (only the letters used), so other readers show it too; fonts like Arial, Times New Roman and Courier New use the PDF's built-in fonts. In the extension, "Show all fonts on this computer" asks the browser once for the full list. Drag the box's corner to resize it: the text re-wraps, or, with the resize-mode button on, the font grows and shrinks with the box (Shift flips the mode). Font, size and colour also change the box you are typing in or have picked with Move. Ctrl+Enter or Esc finishes. Long pasted text (Ctrl+V on the page, or into a growing box) becomes a squarish wrapped box; drag its corner to reshape it.
- Comments (N): click the page to add a note; hover the icon to read it, click it to edit, change its colour or delete it. Pasted text keeps its formatting (bold, italic, colours, headings, lists, tables, links; Ctrl+click opens a link). The box grows with the comment and scrolls when it is long. Saved into the PDF as standard comments (sticky notes), so other readers show them too. With Move (M), drag a note; double-click opens it.
- Add page: the toolbar button inserts a blank page after the current one, the same size as it (Undo in the toast).
- Move tool (M): drag ink, text or images; drag an image's corner to resize (Shift = free ratio) or a text box's corner (see Text); arrows nudge; Delete removes.
- Undo/redo; ink autosaves per PDF in the browser and comes back when the same PDF is opened again.
- Save helper (Linux): run `bash native-host/install.sh` once, then restart the browser. Ctrl+S and autosave then replace any PDF you opened from disk, wherever it is (home, other drives), with no folder list, browser flag or prompt. It works with snap Brave/Chromium too. The helper writes only .pdf/.xopp files, only for Reefora PDF, and refuses a PDF that another program changed since you opened it. Remove it with `bash native-host/install.sh --remove`.
- Without the helper, Brave needs brave://flags/#file-system-access-api (Enabled, relaunch) and an allowed folder, or Save can't replace the PDF. Reefora PDF tells you when it is off.
- Save into the PDF, like Edge (Ctrl+S or the "Save PDF…" button): ink is written into the PDF file as normal annotations, so other readers show it. After the first save, later edits save to the same file by themselves. Reefora PDF also stores its own copy of the ink inside the PDF, so it stays editable (pressure, images, text) when you open the file again. Files opened from a web link are downloaded instead. Password-protected PDFs cannot be rewritten; use export.
- The arrow next to Save opens the save menu:
  - Save ink into: the PDF itself (like Edge) or a .xopp file (like Xournal++; the PDF stays unchanged, and this also works for password-protected PDFs).
  - Autosave on/off (off = save only when you press Ctrl+S).
  - Save as… (Ctrl+Shift+S), Import .xopp…, Export flattened PDF (Ctrl+E), Save a .xopp copy (Ctrl+Alt+S).
- When a PDF is opened from a link or a file:// address, Reefora PDF looks for `name.xopp` or `name.pdf.xopp` in the same folder, like Xournal++. If the PDF has no ink yet, the .xopp ink loads by itself; otherwise Reefora PDF asks. PDFs picked with Open can't see their folder: pick the PDF and its .xopp together, or use Import .xopp. Once a PDF has a .xopp (imported or saved), Reefora PDF checks it again every time the PDF opens and offers its ink when it differs.
  - Remove name.xopp… in the menu deletes that .xopp from disk (after asking), or, for a .xopp found by address, stops Reefora PDF from using it for that PDF.
- Share (button next to Save): shares the PDF with your ink. Android opens the system share sheet; the desktop app can email it (Linux), copy the file, show it in its folder or save a copy; the browser opens its share panel where it has one (Chrome on Linux has none: save a copy or copy the web link).
- What's new (Settings, or How to use Reefora PDF) lists the last 4 releases. It is made from `CHANGELOG.md` with `node tools/make_changelog.mjs`.
- Ctrl+Z / Ctrl+Y undo and redo also after saving; the undone state is saved like any other change.
- Web tab in the AI sidebar: the Gemini or ChatGPT website with your own login (no API key). Send page / Send selection puts the PDF text into the site's prompt box; you press Send. If sign-in fails inside the sidebar, use Open in tab, sign in there, and come back. To allow this, Reefora PDF removes the "do not show me inside other pages" headers (X-Frame-Options, Content-Security-Policy) from those sites, only when Reefora PDF's own sidebar loads them.
- AI sidebar (Ctrl+J): chat with page links ([p. N] jumps to the page), AI search (finds passages and highlights them), Summarize page/document, select text → Ask AI / Explain / Translate / Highlight (yellow, green, blue, pink, orange or any colour). Highlights blend like a real marker, so the text under them stays sharp and black; Settings (gear in the sidebar) → Highlight fade makes the colour paler (remembered). Select highlighted text → Remove highlight, and every highlight/removal has an Undo button. Scanned pages are sent as an image to vision models.

## AI setup
AI settings (gear icon): paste an OpenRouter key from https://openrouter.ai/keys, pick a model (Load model list, “Free models only”). Advanced: base URL for Ollama (`http://localhost:11434/v1`, no key) or another OpenAI-compatible server. The PDF text you ask about is sent to that provider.

## Shortcuts
V select text · P pen · H highlighter · E eraser · T text · M move · Ctrl+O open · Ctrl+S save · Ctrl+Shift+S save as · Ctrl+Alt+S save .xopp · Ctrl+E export · Ctrl+Z/Y undo/redo · F9 thumbnails.

## Develop / test
- `python3 -I tests/mock_server.py 8781 sample.pdf` serves the viewer at http://localhost:8781/viewer.html plus a fake AI at `/v1` (set base URL to `http://localhost:8781/v1`).
- `python3 tests/make_sample_pdf.py sample.pdf` makes a 5-page test PDF.
- `python3 tools/make_icons.py` copies the icon from `tools/icon/` to the extension, desktop and Android folders.

Third-party: pdf.js 6.5.438 (Apache-2.0), pdf-lib 1.17.1 (MIT) in `vendor/`.

## Privacy

Once a day the desktop and Android apps tell the developer that one more device uses them: the app's version, the system and a
code that changes every month. No name, file or address is stored, and nothing is sent on the first day.
**Settings › Privacy › Count this device** turns it off.
