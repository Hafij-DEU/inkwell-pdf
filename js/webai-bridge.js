// Runs inside the AI websites (Gemini, ChatGPT, Claude, …) only when they are shown in Inkwell's sidebar frame.
// Inkwell posts text or the PDF file; this puts it into the site's prompt box / attaches it. It never presses Send.
(() => {
  if (window.top === window) return;
  const ORIGIN = "chrome-extension://" + chrome.runtime.id;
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
  // Tell Inkwell which chat is open (these sites change the URL without reloading), so it reopens it next time.
  if (window.parent === window.top && location.ancestorOrigins?.[0] === ORIGIN) {
    let last = "";
    const report = () => {
      if (location.href === last) return;
      last = location.href;
      window.parent.postMessage({ type: "inkwell-url", url: last }, ORIGIN);
    };
    report();
    setInterval(report, 1500);
  }

  // Ctrl+S here saves the PDF in Inkwell (instead of the browser's "Save page as").
  window.addEventListener("keydown", (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "s") return;
    e.preventDefault();
    e.stopPropagation();
    window.top.postMessage({ type: "inkwell-save" }, ORIGIN);
  }, true);

  const visible = (el) => !!el && el.getClientRects().length > 0;
  const findBox = () => BOXES.flatMap((s) => [...document.querySelectorAll(s)]).find(visible);

  // Attach a file (the PDF): file input first, then paste, then drop. Sites differ; any of them may work.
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

  window.addEventListener("message", (e) => {
    if (e.origin !== ORIGIN) return;
    if (e.data?.type === "inkwell-file") {
      const src = e.source, name = e.data.name;
      let how = "";
      try { how = attach(new File([e.data.bytes], name, { type: e.data.mime || "application/pdf" })); } catch {}
      // Did the site show the file? Look for its name outside the prompt box for up to 3 s.
      const shown = () => { const box = findBox();
        return [...document.querySelectorAll(`[aria-label*="${CSS.escape(name)}"],[title*="${CSS.escape(name)}"],[alt*="${CSS.escape(name)}"]`)].some((el) => !box?.contains(el)) ||
          [...document.querySelectorAll("body *")].some((el) => el.childElementCount === 0 && !box?.contains(el) && el.textContent.includes(name)); };
      const t0 = Date.now();
      const check = () => {
        const seen = !!how && shown();
        if (!seen && how && Date.now() - t0 < 3000) return setTimeout(check, 300);
        if (seen && e.data.text) { const box = findBox(); if (box) { box.focus(); document.execCommand("insertText", false, e.data.text); } }
        src?.postMessage({ type: "inkwell-file-result", id: e.data.id, how, seen }, ORIGIN);
      };
      check();
      return;
    }
    if (e.data?.type !== "inkwell-insert") return;
    const box = findBox();
    let ok = false;
    if (box) {
      box.focus();
      if (box.tagName === "TEXTAREA") {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
        set.call(box, (box.value ? box.value + "\n\n" : "") + e.data.text);
        box.dispatchEvent(new Event("input", { bubbles: true }));
        ok = true;
      } else {
        ok = document.execCommand("insertText", false, e.data.text);
      }
    }
    e.source?.postMessage({ type: "inkwell-insert-result", id: e.data.id, ok }, ORIGIN);
  });
})();
