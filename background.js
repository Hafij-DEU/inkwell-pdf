// Inkwell PDF service worker: toolbar button and right-click menu open the viewer,
// and PDF links open in Inkwell instead of the browser's own viewer (can be turned off).

const VIEWER = chrome.runtime.getURL("viewer.html");
const PANEL = "viewer.html?panel=1"; // the AI sidebar alone, for any web page
const WEB_PAGES = ["http://*/*", "https://*/*", "file:///*"];

/** Open the AI side panel. Call it straight from a click/shortcut handler (before any await). */
function openPanel(tab) {
  const win = () => chrome.windows.create({ url: chrome.runtime.getURL(PANEL), type: "popup", width: 440, height: 780 });
  if (!chrome.sidePanel?.open || !tab?.windowId) return win();
  chrome.sidePanel.open({ windowId: tab.windowId }).catch((e) => { console.warn("side panel", e); win(); });
}

function viewerFor(url) {
  return url ? `${VIEWER}?file=${encodeURIComponent(url)}` : VIEWER;
}

function looksLikePdf(url) {
  if (!url) return false;
  try {
    const u = new URL(url);
    return /\.pdf$/i.test(u.pathname) && /^(https?|file):$/.test(u.protocol);
  } catch {
    return false;
  }
}

const AUTO_KEY = "autoOpenPdf";

async function autoOpen() {
  const r = await chrome.storage.local.get(AUTO_KEY);
  return r[AUTO_KEY] !== false;
}

// Gemini and ChatGPT refuse to be shown inside other pages (X-Frame-Options / CSP
// frame-ancestors). Drop those headers only for frames that Inkwell itself (or the
// sites inside its frame, e.g. a sign-in redirect) loads, so the Web AI tab works.
const FRAME_SITES = ["gemini.google.com", "accounts.google.com", "chatgpt.com", "auth.openai.com", "claude.ai", "copilot.microsoft.com", "copilot.com", "www.copilot.com", "login.live.com", "login.microsoftonline.com", "www.perplexity.ai", "chat.deepseek.com", "grok.com", "accounts.x.ai", "chat.mistral.ai", "auth.mistral.ai"];

async function setFrameRules() {
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [1],
    addRules: [{
      id: 1,
      priority: 1,
      action: {
        type: "modifyHeaders",
        responseHeaders: [
          { header: "x-frame-options", operation: "remove" },
          { header: "content-security-policy", operation: "remove" },
        ],
      },
      condition: {
        requestDomains: FRAME_SITES,
        initiatorDomains: [chrome.runtime.id, ...FRAME_SITES],
        resourceTypes: ["sub_frame"],
      },
    }],
  });
}

chrome.runtime.onStartup.addListener(setFrameRules);

chrome.runtime.onInstalled.addListener(async () => {
  setFrameRules().catch((e) => console.warn("frame rules", e));
  chrome.contextMenus.create({
    id: "auto-open",
    title: "Open PDFs in Reefora PDF automatically",
    type: "checkbox",
    checked: await autoOpen(),
    contexts: ["action"],
  });
  chrome.sidePanel?.setOptions({ path: PANEL, enabled: true }).catch(() => {});
  chrome.contextMenus.create({ id: "ai-panel", title: "Open Reefora PDF AI sidebar", contexts: ["action"] });
  chrome.contextMenus.create({ id: "ai-page", title: "Ask Reefora PDF AI about this page", contexts: ["page"], documentUrlPatterns: WEB_PAGES });
  chrome.contextMenus.create({ id: "ai-sel", title: "Send to Reefora PDF AI", contexts: ["selection"], documentUrlPatterns: WEB_PAGES });
  chrome.contextMenus.create({
    id: "open-link",
    title: "Open PDF in Reefora PDF",
    contexts: ["link"],
    targetUrlPatterns: ["*://*/*.pdf", "*://*/*.PDF", "file:///*.pdf", "file:///*.PDF"],
  });
  chrome.contextMenus.create({
    id: "open-page",
    title: "Open this PDF in Reefora PDF",
    contexts: ["page"],
    documentUrlPatterns: ["*://*/*.pdf*", "*://*/*.PDF*", "file:///*.pdf", "file:///*.PDF"],
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "auto-open") {
    chrome.storage.local.set({ [AUTO_KEY]: !!info.checked });
    return;
  }
  if (/^ai-/.test(info.menuItemId)) {
    openPanel(tab); // first, while the click still counts as a user gesture
    if (info.menuItemId !== "ai-panel") {
      chrome.storage.session.set({ "panel.action": { kind: info.menuItemId === "ai-sel" ? "sel" : "page", tabId: tab?.id || 0, text: info.selectionText || "", t: Date.now() } });
    }
    return;
  }
  const url = info.menuItemId === "open-link" ? info.linkUrl : info.pageUrl;
  chrome.tabs.create({ url: viewerFor(url), index: tab ? tab.index + 1 : undefined });
});

chrome.action.onClicked.addListener((tab) => {
  // activeTab lets us read the URL of the tab the user clicked from.
  if (looksLikePdf(tab.url)) {
    chrome.tabs.update(tab.id, { url: viewerFor(tab.url) });
  } else {
    chrome.tabs.create({ url: VIEWER, index: tab.index + 1 });
  }
});

// Take over top-level navigations to .pdf URLs (web and file://), like Edge does.
// A "#noinkwell" hash keeps the browser's own viewer for that one load.
chrome.webNavigation.onBeforeNavigate.addListener(async (d) => {
  if (d.frameId !== 0 || d.tabId < 0 || !looksLikePdf(d.url) || /#noinkwell$/i.test(d.url)) return;
  if (!(await autoOpen())) return;
  chrome.tabs.update(d.tabId, { url: viewerFor(d.url) });
});

chrome.commands?.onCommand.addListener((cmd, tab) => {
  if (cmd === "open-ai-panel") openPanel(tab);
});
