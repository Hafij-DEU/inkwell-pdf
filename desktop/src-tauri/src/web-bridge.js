// Runs in the AI website (Gemini, ChatGPT, Claude, …) shown in the desktop app's Web panel.
// The app calls window.__inkwell to put text into the site's prompt box or attach the PDF.
// It never presses Send. The site gets no access to the app or to files.
(() => {
  if (window.top !== window || window.__inkwell) return;
  const BOXES = [
    "rich-textarea .ql-editor[contenteditable='true']", // Gemini
    "#prompt-textarea",                                  // ChatGPT
    "div.ProseMirror[contenteditable='true']",           // Claude, Le Chat
    "#userInput",                                        // Copilot
    "#ask-input",                                        // Perplexity
    "#chat-input",                                       // DeepSeek
    "div[contenteditable='true'][role='textbox']",
    "textarea:not([readonly]):not([disabled])",
    "[contenteditable='true']",
  ];
  const visible = (el) => !!el && el.getClientRects().length > 0;
  const findBox = () => BOXES.flatMap((s) => [...document.querySelectorAll(s)]).find(visible);

  // Attach a file: file input first, then paste, then drop. Sites differ; any of them may work.
  function attach(file) {
    const dt = () => { const d = new DataTransfer(); d.items.add(file); return d; };
    const inputs = [...document.querySelectorAll("input[type=file]")].filter((i) => !i.disabled &&
      (!i.accept || /pdf|application\/\*|\*\/\*/i.test(i.accept) || i.accept.split(",").some((a) => a.trim() === ".pdf")));
    if (inputs.length) {
      const inp = inputs.find((i) => /pdf/i.test(i.accept)) || inputs[0];
      inp.files = dt().files;
      inp.dispatchEvent(new Event("input", { bubbles: true }));
      inp.dispatchEvent(new Event("change", { bubbles: true }));
      return "input";
    }
    const box = findBox();
    if (!box) return "";
    box.focus();
    const paste = new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt() });
    box.dispatchEvent(paste);
    if (paste.defaultPrevented) return "paste";
    const d = dt();
    for (const type of ["dragenter", "dragover", "drop"]) {
      const ev = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: d });
      box.dispatchEvent(ev);
      if (type === "drop" && ev.defaultPrevented) return "drop";
    }
    return "";
  }

  function insert(text) {
    const box = findBox();
    if (!box) return false;
    box.focus();
    if (box.tagName === "TEXTAREA") {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      set.call(box, (box.value ? box.value + "\n\n" : "") + text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }
    return document.execCommand("insertText", false, text);
  }

  // Does the page show the file name outside the prompt box (an attachment chip)?
  function seen(name) {
    const box = findBox();
    const q = CSS.escape(name);
    return [...document.querySelectorAll(`[aria-label*="${q}"],[title*="${q}"],[alt*="${q}"]`)].some((el) => !box?.contains(el)) ||
      [...document.querySelectorAll("body *")].some((el) => el.childElementCount === 0 && !box?.contains(el) && el.textContent.includes(name));
  }

  let parts = [];
  Object.defineProperty(window, "__inkwell", {
    value: Object.freeze({
      insert: (t) => { try { return insert(String(t)); } catch { return false; } },
      // The PDF arrives in base64 pieces (one eval each), then attachFile() builds it.
      part: (b64, first) => { if (first) parts = []; parts.push(b64); return parts.length; },
      attachFile: (name, mime) => {
        try {
          const chunks = parts.map((p) => Uint8Array.from(atob(p), (c) => c.charCodeAt(0)));
          parts = [];
          return attach(new File(chunks, String(name), { type: mime || "application/pdf" }));
        } catch { parts = []; return ""; }
      },
      seen: (name) => { try { return seen(String(name)); } catch { return false; } },
    }),
  });

  // Ctrl+S here saves the PDF in Inkwell. The app catches this address; the page never leaves.
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    e.stopPropagation();
    location.href = "inkwell://save";
  }, true);
})();
