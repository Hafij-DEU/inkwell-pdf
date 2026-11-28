// Runs inside the AI websites (Gemini, ChatGPT, Claude, …) only when they are shown in Inkwell's sidebar frame.
// Inkwell posts text; this puts it into the site's prompt box. It never presses Send.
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
  const visible = (el) => !!el && el.getClientRects().length > 0;
  window.addEventListener("message", (e) => {
    if (e.origin !== ORIGIN || e.data?.type !== "inkwell-insert") return;
    const box = BOXES.flatMap((s) => [...document.querySelectorAll(s)]).find(visible);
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
