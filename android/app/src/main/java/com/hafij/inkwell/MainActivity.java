package com.hafij.inkwell;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import android.util.Base64;
import android.util.Xml;
import android.view.ActionMode;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Inkwell PDF for Android: the same web app as the browser extension and the desktop app,
 * in a WebView. The page reaches files through the "InkwellAndroid" bridge (see js/desktop.js).
 *
 * Files are Android documents (content:// addresses). The page sees them as paths
 * /saf/&lt;base64url of the address&gt;/&lt;display name&gt;, so its desktop code paths work unchanged.
 * A path with another name in the same "folder" (the .xopp next to a PDF) is a new document:
 * the first save asks where to put it and remembers the answer.
 */
public class MainActivity extends Activity {
    private static final String HOST = "inkwell.local";
    private static final String ORIGIN = "https://" + HOST;
    private static final int REQ_OPEN = 1, REQ_SAVE = 2, REQ_CREATE = 3, REQ_CHOOSER = 4;

    private FrameLayout root;
    private WebView main;
    private WebView web;              // the Web AI site, over the sidebar
    private volatile String webUrl;
    private String bridgeJs;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final Map<String, ByteArrayOutputStream> writes = new HashMap<>();
    private SharedPreferences created; // pseudo path -> document made for it
    private final List<String> startup = new ArrayList<>();

    // One system picker at a time.
    private String pendingId;
    private String pendingPath;
    private byte[] pendingBytes;
    private ValueCallback<Uri[]> chooserCb;
    private volatile boolean textMenu = true; // Android's Copy/Share bar (off over PDF text: the page shows its own)
    private TextToSpeech tts;
    private volatile boolean ttsReady;
    private boolean ttsStarting;
    private final List<Runnable> ttsWaiters = new ArrayList<>();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        created = getSharedPreferences("created", MODE_PRIVATE);
        DeviceCount.start(this);
        root = new FrameLayout(this);
        main = new WebView(this);
        // Disable Android 14+ system stylus handwriting interception and focus outline on the canvas WebView.
        if (Build.VERSION.SDK_INT >= 34) main.setAutoHandwritingEnabled(false);
        if (Build.VERSION.SDK_INT >= 26) main.setDefaultFocusHighlightEnabled(false);
        root.addView(main, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);

        WebSettings s = main.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setTextZoom(100);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        main.addJavascriptInterface(new Bridge(), "InkwellAndroid");
        main.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                return serve(u);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (HOST.equals(u.getHost())) return false;
                openExternal(u.toString());
                return true;
            }
        });
        main.setWebChromeClient(new Chooser());

        collectIntent(getIntent(), startup);
        main.loadUrl(ORIGIN + "/viewer.html");
    }

    // ------------------------------------------------------------------ page files

    private WebResourceResponse serve(Uri u) {
        String path = u.getPath() == null ? "/" : u.getPath();
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        try {
            if (path.equals("/__file")) {
                Uri doc = resolve(u.getQueryParameter("p"));
                if (doc == null) return notFound();
                InputStream in = getContentResolver().openInputStream(doc);
                if (in == null) return notFound();
                return new WebResourceResponse("application/octet-stream", null, 200, "OK", h, in);
            }
            if (path.equals("/__font")) {
                File f = Fonts.file(u.getQueryParameter("f"));
                if (f == null) return notFound();
                return new WebResourceResponse("font/ttf", null, 200, "OK", h, new FileInputStream(f));
            }
            if (path.equals("/") || path.isEmpty()) path = "/viewer.html";
            if (path.contains("..")) return notFound();
            InputStream in = getAssets().open("web" + path);
            if (path.equals("/viewer.html")) {
                // Only this app's own pages may be framed in the main view: the file bridge is in every frame.
                h.put("Content-Security-Policy", "frame-src 'self' blob: data:; object-src 'none'");
            }
            return new WebResourceResponse(mime(path), mime(path).startsWith("text/") ? "utf-8" : null, 200, "OK", h, in);
        } catch (FileNotFoundException e) {
            return notFound();
        } catch (Exception e) {
            return new WebResourceResponse("text/plain", "utf-8", 500, "Error", h,
                new ByteArrayInputStream(String.valueOf(e.getMessage()).getBytes(StandardCharsets.UTF_8)));
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", new HashMap<>(), new ByteArrayInputStream(new byte[0]));
    }

    private static String mime(String p) {
        String e = p.substring(p.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        switch (e) {
            case "html": return "text/html";
            case "js": case "mjs": return "text/javascript";
            case "css": return "text/css";
            case "json": return "application/json";
            case "png": return "image/png";
            case "svg": return "image/svg+xml";
            case "wasm": return "application/wasm";
            case "woff2": return "font/woff2";
            case "ttf": return "font/ttf";
            case "otf": return "font/otf";
            case "ftl": case "md": case "txt": return "text/plain";
            default: return "application/octet-stream";
        }
    }

    // ------------------------------------------------------------------ documents

    private static String enc(String s) {
        return Base64.encodeToString(s.getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private String displayName(Uri u) {
        String name = null;
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) name = c.getString(0);
        } catch (Exception ignored) { }
        if (name == null || name.isEmpty()) name = u.getLastPathSegment();
        if (name == null || name.isEmpty()) name = "document";
        name = name.replace('/', '_');
        if (!name.contains(".")) {
            String type = null;
            try { type = getContentResolver().getType(u); } catch (Exception ignored) { }
            if ("application/pdf".equals(type)) name += ".pdf";
        }
        return name;
    }

    private String pathFor(Uri u) {
        return "/saf/" + enc(u.toString()) + "/" + displayName(u);
    }

    /** The document behind a /saf/... path, or null. */
    private Uri resolve(String path) {
        if (path == null) return null;
        String mapped = created.getString(path, null);
        if (mapped != null) return Uri.parse(mapped);
        Uri u = baseOf(path);
        if (u == null) return null;
        String name = path.substring(path.indexOf('/', 5) + 1);
        return name.equals(displayName(u)) ? u : null;
    }

    /** The document a /saf/... path was made from (its "folder"), or null. */
    private static Uri baseOf(String path) {
        if (path == null || !path.startsWith("/saf/")) return null;
        int s = path.indexOf('/', 5);
        if (s < 0) return null;
        try {
            return Uri.parse(new String(Base64.decode(path.substring(5, s), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    private long sizeOf(Uri u) {
        try (Cursor c = getContentResolver().query(u, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getLong(0);
        } catch (Exception ignored) { }
        return -1;
    }

    private void keep(Uri u, Intent data) {
        try {
            int f = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            getContentResolver().takePersistableUriPermission(u, f);
        } catch (Exception ignored) { }
    }

    private void writeTo(String id, Uri u, byte[] bytes, String expect) {
        try {
            if (expect != null && !expect.isEmpty()) {
                long now = sizeOf(u);
                if (now >= 0 && now != Long.parseLong(expect)) { done(id, false, "changed on disk"); return; }
            }
            ContentResolver cr = getContentResolver();
            OutputStream os;
            try { os = cr.openOutputStream(u, "wt"); } catch (Exception e) { os = cr.openOutputStream(u, "w"); }
            if (os == null) throw new FileNotFoundException("could not open the file");
            try (OutputStream o = os) { o.write(bytes); }
            done(id, true, "");
        } catch (SecurityException e) {
            done(id, false, "Android does not let Reefora PDF change this file. Use Save as to save a copy.");
        } catch (Exception e) {
            done(id, false, String.valueOf(e.getMessage()));
        }
    }

    /** A save to a document that does not exist yet (the .xopp next to a PDF): ask where to make it. */
    private void createFor(String id, String path, byte[] bytes) {
        Uri base = baseOf(path);
        if (base == null) { done(id, false, "not found"); return; }
        String name = path.substring(path.indexOf('/', 5) + 1);
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(name.toLowerCase(Locale.ROOT).endsWith(".pdf") ? "application/pdf" : "application/octet-stream")
            .putExtra(Intent.EXTRA_TITLE, name)
            .putExtra(DocumentsContract.EXTRA_INITIAL_URI, base);
        startPicker(i, REQ_CREATE, id, path, bytes);
    }

    private void startPicker(Intent i, int req, String id, String path, byte[] bytes) {
        if (pendingId != null) done(pendingId, false, "cancelled");
        pendingId = id; pendingPath = path; pendingBytes = bytes;
        try {
            startActivityForResult(i, req);
        } catch (ActivityNotFoundException e) {
            pendingId = null; pendingBytes = null;
            done(id, false, "No file picker on this phone");
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_CHOOSER) {
            if (chooserCb == null) return;
            Uri[] r = null;
            if (res == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    r = new Uri[data.getClipData().getItemCount()];
                    for (int k = 0; k < r.length; k++) r[k] = data.getClipData().getItemAt(k).getUri();
                } else if (data.getData() != null) r = new Uri[]{data.getData()};
            }
            chooserCb.onReceiveValue(r);
            chooserCb = null;
            return;
        }
        String id = pendingId, path = pendingPath;
        byte[] bytes = pendingBytes;
        pendingId = null; pendingPath = null; pendingBytes = null;
        if (id == null) return;
        boolean ok = res == RESULT_OK && data != null;
        switch (req) {
            case REQ_OPEN: {
                JSONArray out = new JSONArray();
                if (ok) {
                    List<Uri> uris = new ArrayList<>();
                    if (data.getClipData() != null)
                        for (int k = 0; k < data.getClipData().getItemCount(); k++) uris.add(data.getClipData().getItemAt(k).getUri());
                    else if (data.getData() != null) uris.add(data.getData());
                    for (Uri u : uris) { keep(u, data); out.put(pathFor(u)); }
                }
                done(id, true, out.toString());
                break;
            }
            case REQ_SAVE: {
                if (!ok || data.getData() == null) { done(id, true, ""); break; }
                keep(data.getData(), data);
                done(id, true, pathFor(data.getData()));
                break;
            }
            case REQ_CREATE: {
                if (!ok || data.getData() == null) { done(id, false, "Not saved: no place was chosen for " + path.substring(path.lastIndexOf('/') + 1)); break; }
                Uri u = data.getData();
                keep(u, data);
                created.edit().putString(path, u.toString()).apply();
                io.execute(() -> writeTo(id, u, bytes, ""));
                break;
            }
        }
    }

    // ------------------------------------------------------------------ intents

    private void collectIntent(Intent i, List<String> out) {
        if (i == null) return;
        Uri u = null;
        if (Intent.ACTION_VIEW.equals(i.getAction())) u = i.getData();
        else if (Intent.ACTION_SEND.equals(i.getAction())) u = i.getParcelableExtra(Intent.EXTRA_STREAM);
        if (u != null && "content".equals(u.getScheme())) out.add(pathFor(u));
    }

    @Override
    protected void onNewIntent(Intent i) {
        super.onNewIntent(i);
        setIntent(i);
        List<String> paths = new ArrayList<>();
        collectIntent(i, paths);
        if (!paths.isEmpty()) js("window.__inkwellA&&__inkwellA.drop(" + new JSONArray(paths) + ")");
    }

    @Override
    protected void onResume() {
        super.onResume();
        UpdateInstall.resumed(this, this::showUpdate);
    }

    private static final String[] UPDATE_STATES = {"idle", "permission", "downloading", "confirm", "failed"};

    /** Tells the page's pop-up how the update stands. */
    private void showUpdate(int state, int percent, String error) {
        js("window.__inkwellA&&__inkwellA.update('" + UPDATE_STATES[state] + "'," + percent + ","
            + JSONObject.quote(error == null ? "" : error) + ")");
    }

    /** Only an APK from this app's own releases is installed, whatever the page asks for. */
    static boolean ownApk(String url) {
        return url != null && url.matches(
            "https://github\\.com/Hafij-DEU/inkwell-pdf/releases/download/v?[0-9.]+/inkwell-pdf-[0-9.]+\\.apk");
    }

    private static final String[] UPDATE_SOURCES = {
        "https://app-counter.hafijbd.workers.dev/v1/github", "https://api.github.com"};

    private static String latestRelease(int source) throws Exception {
        HttpURLConnection h = (HttpURLConnection) new URL(UPDATE_SOURCES[source]
            + "/repos/Hafij-DEU/inkwell-pdf/releases/latest").openConnection();
        try {
            h.setConnectTimeout(15_000);
            h.setReadTimeout(15_000);
            h.setRequestProperty("Accept", "application/vnd.github+json");
            h.setRequestProperty("User-Agent", "reefora-update");
            if (h.getResponseCode() != 200) throw new java.io.IOException("HTTP " + h.getResponseCode());
            try (InputStream in = h.getInputStream()) {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
                return b.toString("UTF-8");
            }
        } finally {
            h.disconnect();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        UpdateInstall.paused(this);
        // Save now: the app may be closed while it is in the background.
        if (main != null) js("dispatchEvent(new Event('pagehide'))");
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        if (main != null) {
            int action = ev.getActionMasked();
            if (action == MotionEvent.ACTION_DOWN || action == MotionEvent.ACTION_POINTER_DOWN) {
                int idx = ev.getActionIndex();
                int tool = ev.getToolType(idx);
                if (tool == MotionEvent.TOOL_TYPE_STYLUS || tool == MotionEvent.TOOL_TYPE_ERASER) {
                    // Deliver low-latency unbuffered stylus coordinates directly to WebView.
                    main.requestUnbufferedDispatch(ev);
                }
            }
        }
        return super.dispatchTouchEvent(ev);
    }

    @Override
    public void onActionModeStarted(ActionMode mode) {
        super.onActionModeStarted(mode);
        if (!textMenu && mode.getType() == ActionMode.TYPE_FLOATING) mode.getMenu().clear();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        moveTaskToBack(true); // keep the open document; nothing is lost
    }

    @Override
    protected void onDestroy() {
        io.shutdown();
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) { }
            tts = null;
        }
        if (web != null) web.destroy();
        main.destroy();
        super.onDestroy();
    }

    // ------------------------------------------------------------------ helpers

    private void js(String code) {
        runOnUiThread(() -> main.evaluateJavascript(code, null));
    }

    private void done(String id, boolean ok, String value) {
        js("window.__inkwellA&&__inkwellA.done(" + JSONObject.quote(id) + "," + ok + "," + JSONObject.quote(value == null ? "" : value) + ")");
    }

    private void openExternal(String url) {
        try {
            Uri u = Uri.parse(url);
            String sch = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
            if (!sch.equals("http") && !sch.equals("https") && !sch.equals("mailto")) return;
            startActivity(new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        } catch (Exception e) {
            Toast.makeText(this, "No app can open this link", Toast.LENGTH_SHORT).show();
        }
    }

    private class Chooser extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (chooserCb != null) chooserCb.onReceiveValue(null);
            chooserCb = cb;
            try {
                Intent i = p.createIntent();
                if (p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                startActivityForResult(i, REQ_CHOOSER);
            } catch (Exception e) {
                chooserCb = null;
                cb.onReceiveValue(null);
            }
            return true;
        }
    }

    // ------------------------------------------------------------------ Web AI panel

    private String bridge() {
        if (bridgeJs == null) {
            try (InputStream in = getAssets().open("web/web-bridge.js")) {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
                bridgeJs = b.toString("UTF-8");
            } catch (Exception e) {
                bridgeJs = "";
            }
        }
        return bridgeJs;
    }

    private void makeWeb() {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportMultipleWindows(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setFocusable(true);
        web.setFocusableInTouchMode(true);
        // Sign-in pages refuse app web views ("; wv" in the user agent).
        s.setUserAgentString(s.getUserAgentString().replace("; wv", ""));
        CookieManager.getInstance().setAcceptThirdPartyCookies(web, true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String sch = u.getScheme() == null ? "" : u.getScheme();
                if (sch.equals("inkwell")) { js("window.__inkwellA&&__inkwellA.save()"); return true; }
                if (sch.equals("http") || sch.equals("https")) return false;
                openExternal(u.toString());
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript(bridge(), null);
            }

            @Override
            public void doUpdateVisitedHistory(WebView view, String url, boolean reload) {
                webUrl = url;
            }
        });
        web.setWebChromeClient(new Chooser());
        root.addView(web, new FrameLayout.LayoutParams(1, 1, Gravity.TOP | Gravity.START));
    }

    private void placeWeb(double x, double y, double w, double h, boolean visible) {
        if (web == null) return;
        FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) web.getLayoutParams();
        lp.leftMargin = (int) Math.round(x);
        lp.topMargin = (int) Math.round(y);
        lp.width = Math.max(1, (int) Math.round(w));
        lp.height = Math.max(1, (int) Math.round(h));
        web.setLayoutParams(lp);
        web.setVisibility(visible && w > 0 && h > 0 ? View.VISIBLE : View.GONE);
    }

    // ------------------------------------------------------------------ native TextToSpeech (Read aloud)

    private void withTts(Runnable action, String failId) {
        runOnUiThread(() -> {
            if (ttsReady && tts != null) { action.run(); return; }
            ttsWaiters.add(() -> {
                if (ttsReady && tts != null) action.run();
                else if (failId != null) done(failId, false, "Text-to-speech engine is not available on this device");
            });
            if (ttsStarting) return;
            ttsStarting = true;
            tts = new TextToSpeech(getApplicationContext(), status -> runOnUiThread(() -> {
                ttsStarting = false;
                ttsReady = (status == TextToSpeech.SUCCESS);
                if (ttsReady && tts != null) {
                    tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                        @Override public void onStart(String id) { }
                        @Override public void onDone(String id) { done(id, true, ""); }
                        @Override public void onStop(String id, boolean interrupted) { done(id, true, ""); }
                        @Override @SuppressWarnings("deprecation")
                        public void onError(String id) { done(id, false, "Speech failed"); }
                        @Override public void onError(String id, int errorCode) { done(id, false, "Speech failed (" + errorCode + ")"); }
                        @Override public void onRangeStart(String id, int start, int end, int frame) {
                            js("window.__inkwellA&&__inkwellA.ttsRange(" + JSONObject.quote(id) + "," + start + "," + end + ")");
                        }
                    });
                }
                List<Runnable> pending = new ArrayList<>(ttsWaiters);
                ttsWaiters.clear();
                for (Runnable r : pending) r.run();
            }));
        });
    }

    private String formatTtsVoices() {
        JSONArray arr = new JSONArray();
        try {
            Voice def = tts.getDefaultVoice();
            String defName = def != null ? def.getName() : "";
            Set<Voice> voices = tts.getVoices();
            if (voices != null && !voices.isEmpty()) {
                List<Voice> list = new ArrayList<>();
                for (Voice v : voices) {
                    if (v == null || v.getLocale() == null) continue;
                    // Prefer installed offline voices so read aloud works smoothly without network lag.
                    if (!v.isNetworkConnectionRequired() || v.getName().equals(defName)) list.add(v);
                }
                if (list.isEmpty()) list.addAll(voices);
                list.sort((a, b) -> {
                    boolean ad = a.getName().equals(defName), bd = b.getName().equals(defName);
                    if (ad != bd) return ad ? -1 : 1;
                    return a.getLocale().getDisplayName().compareToIgnoreCase(b.getLocale().getDisplayName());
                });
                int limit = Math.min(list.size(), 80);
                for (int i = 0; i < limit; i++) {
                    Voice v = list.get(i);
                    JSONObject o = new JSONObject();
                    o.put("id", v.getName());
                    String disp = v.getLocale().getDisplayName();
                    o.put("name", v.getName().equals(defName) ? disp + " (Default)" : disp + " · " + v.getName());
                    o.put("lang", v.getLocale().toLanguageTag());
                    o.put("def", v.getName().equals(defName));
                    arr.put(o);
                }
            }
            if (arr.length() == 0) {
                JSONObject o = new JSONObject();
                o.put("id", "");
                o.put("name", "Device default");
                o.put("lang", Locale.getDefault().toLanguageTag());
                o.put("def", true);
                arr.put(o);
            }
        } catch (Exception ignored) { }
        return arr.toString();
    }

    private void openShareSheet(String id, Uri u, String name) {
        Intent send = new Intent(Intent.ACTION_SEND).setType("application/pdf")
            .putExtra(Intent.EXTRA_STREAM, u)
            .putExtra(Intent.EXTRA_SUBJECT, name)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        send.setClipData(ClipData.newRawUri(name, u)); // carries the read permission through the share sheet
        Intent sheet = Intent.createChooser(send, null)
            .putExtra(Intent.EXTRA_EXCLUDE_COMPONENTS, new ComponentName[]{getComponentName()});
        try {
            startActivity(sheet);
            done(id, true, "");
        } catch (ActivityNotFoundException e) {
            done(id, false, "no app can take the PDF");
        }
    }

    // ------------------------------------------------------------------ bridge for the page

    public class Bridge {
        @JavascriptInterface
        public void writeBegin(String id) {
            synchronized (writes) { writes.put(id, new ByteArrayOutputStream()); }
        }

        @JavascriptInterface
        public void writeChunk(String id, String b64) {
            byte[] b = Base64.decode(b64, Base64.DEFAULT);
            synchronized (writes) {
                ByteArrayOutputStream o = writes.get(id);
                if (o != null) o.write(b, 0, b.length);
            }
        }

        @JavascriptInterface
        public void writeCommit(String id, String path, String expect) {
            ByteArrayOutputStream o;
            synchronized (writes) { o = writes.remove(id); }
            if (o == null) { done(id, false, "nothing to write"); return; }
            byte[] bytes = o.toByteArray();
            io.execute(() -> {
                Uri u = resolve(path);
                if (u == null) runOnUiThread(() -> createFor(id, path, bytes));
                else writeTo(id, u, bytes, expect);
            });
        }

        /** Share the bytes sent with writeBegin/writeChunk as a PDF through the system share sheet. */
        @JavascriptInterface
        public void share(String id, String name) {
            ByteArrayOutputStream o;
            synchronized (writes) { o = writes.remove(id); }
            if (o == null || o.size() == 0) { done(id, false, "nothing to share"); return; }
            String n = name == null ? "" : name.replace('/', '_').replace('\0', '_');
            String file = n.isEmpty() || n.equals(".") || n.equals("..") ? "document.pdf" : n;
            io.execute(() -> {
                try {
                    Uri u = ShareProvider.put(MainActivity.this, file, o.toByteArray());
                    runOnUiThread(() -> openShareSheet(id, u, file));
                } catch (Exception e) {
                    done(id, false, String.valueOf(e.getMessage()));
                }
            });
        }

        @JavascriptInterface
        public long size(String path) {
            Uri u = resolve(path);
            return u == null ? -1 : sizeOf(u);
        }

        @JavascriptInterface
        public String startupFiles() {
            JSONArray a = new JSONArray(startup);
            startup.clear();
            return a.toString();
        }

        @JavascriptInterface
        public void pickOpen(String id) {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"application/pdf", "application/x-xopp", "application/octet-stream", "application/gzip", "application/x-gzip"})
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            runOnUiThread(() -> startPicker(i, REQ_OPEN, id, null, null));
        }

        @JavascriptInterface
        public void pickSave(String id, String name, String ext) {
            Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType("pdf".equalsIgnoreCase(ext) ? "application/pdf" : "application/octet-stream")
                .putExtra(Intent.EXTRA_TITLE, name);
            runOnUiThread(() -> startPicker(i, REQ_SAVE, id, null, null));
        }

        @JavascriptInterface
        public void openExternal(String url) {
            runOnUiThread(() -> MainActivity.this.openExternal(url));
        }

        @JavascriptInterface
        public void textMenu(boolean on) {
            textMenu = on;
        }

        @JavascriptInterface
        public boolean countDevice() {
            return DeviceCount.enabled(MainActivity.this);
        }

        @JavascriptInterface
        public void setCountDevice(boolean on) {
            DeviceCount.setEnabled(MainActivity.this, on);
        }

        @JavascriptInterface
        public String appVersion() {
            try {
                return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        /** The newest release as GitHub describes it, from the developer's server (0) or GitHub (1). */
        @JavascriptInterface
        public void updateFetch(String id, int source) {
            new Thread(() -> {
                try {
                    done(id, true, latestRelease(source));
                } catch (Exception e) {
                    done(id, false, String.valueOf(e.getMessage()));
                }
            }, "update-check").start();
        }

        @JavascriptInterface
        public void updateInstall(String url, String sha256) {
            if (!ownApk(url) || sha256 == null || !sha256.matches("[0-9a-f]{64}")) return;
            runOnUiThread(() -> UpdateInstall.start(MainActivity.this, url, sha256));
        }

        @JavascriptInterface
        public void updateCancel() {
            runOnUiThread(() -> UpdateInstall.cancel(MainActivity.this));
        }

        @JavascriptInterface
        public void updateState() {
            runOnUiThread(UpdateInstall::report);
        }

        @JavascriptInterface
        public String listFonts() {
            return new JSONArray(Fonts.names()).toString();
        }

        @JavascriptInterface
        public void webOpen(String url, double x, double y, double w, double h) {
            Uri u = Uri.parse(url);
            if (!"https".equals(u.getScheme()) && !"http".equals(u.getScheme())) return;
            runOnUiThread(() -> {
                if (web == null) makeWeb();
                webUrl = url;
                web.loadUrl(url);
                placeWeb(x, y, w, h, true);
            });
        }

        @JavascriptInterface
        public void webPlace(double x, double y, double w, double h, boolean visible) {
            runOnUiThread(() -> placeWeb(x, y, w, h, visible));
        }

        @JavascriptInterface
        public String webUrl() {
            return webUrl;
        }

        @JavascriptInterface
        public void webEval(String id, String code) {
            runOnUiThread(() -> {
                if (web == null) { done(id, false, "no web view"); return; }
                if (web.getVisibility() == View.VISIBLE && code != null
                        && (code.contains(".insert(") || code.contains(".attachFile("))) {
                    web.requestFocus();
                }
                web.evaluateJavascript(bridge() + "\n;" + code, (v) -> done(id, true, v));
            });
        }

        @JavascriptInterface
        public void ttsVoices(String id) {
            withTts(() -> done(id, true, formatTtsVoices()), id);
        }

        @JavascriptInterface
        public void ttsSpeak(String id, String text, String voiceId, float rate) {
            withTts(() -> {
                try {
                    tts.setSpeechRate(Math.max(0.5f, Math.min(2.5f, rate <= 0 ? 1.0f : rate)));
                    if (voiceId != null && !voiceId.isEmpty()) {
                        Set<Voice> voices = tts.getVoices();
                        if (voices != null) {
                            for (Voice v : voices) {
                                if (voiceId.equals(v.getName())) { tts.setVoice(v); break; }
                            }
                        }
                    }
                    int rc = tts.speak(text == null ? "" : text, TextToSpeech.QUEUE_FLUSH, null, id);
                    if (rc != TextToSpeech.SUCCESS) done(id, false, "Could not start speech");
                } catch (Exception e) {
                    done(id, false, String.valueOf(e.getMessage()));
                }
            }, id);
        }

        @JavascriptInterface
        public void ttsStop() {
            runOnUiThread(() -> { if (tts != null) try { tts.stop(); } catch (Exception ignored) { } });
        }
    }

    // ------------------------------------------------------------------ system fonts

    /** Font families from Android's fonts.xml, and the regular file of each. */
    static final class Fonts {
        private static Map<String, String> files;

        static synchronized List<String> names() {
            load();
            return new ArrayList<>(files.keySet());
        }

        static synchronized File file(String family) {
            load();
            String f = family == null ? null : files.get(family);
            if (f == null) return null;
            File file = new File("/system/fonts", f);
            return file.isFile() ? file : null;
        }

        private static void load() {
            if (files != null) return;
            files = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
            Map<String, String> alias = new HashMap<>();
            for (String xml : new String[]{"/system/etc/fonts.xml", "/system/etc/font_fallback.xml"}) {
                File x = new File(xml);
                if (!x.isFile()) continue;
                try (InputStream in = new FileInputStream(x)) {
                    XmlPullParser p = Xml.newPullParser();
                    p.setInput(in, null);
                    String family = null, regular = null, any = null;
                    boolean inFont = false, regularFont = false;
                    for (int t = p.getEventType(); t != XmlPullParser.END_DOCUMENT; t = p.next()) {
                        if (t == XmlPullParser.START_TAG) {
                            switch (p.getName()) {
                                case "family":
                                    family = p.getAttributeValue(null, "name");
                                    regular = null; any = null;
                                    break;
                                case "font": {
                                    inFont = true;
                                    String w = p.getAttributeValue(null, "weight"), st = p.getAttributeValue(null, "style"), idx = p.getAttributeValue(null, "index");
                                    regularFont = (w == null || w.equals("400")) && (st == null || st.equals("normal")) && (idx == null || idx.equals("0"));
                                    break;
                                }
                                case "alias": {
                                    String n = p.getAttributeValue(null, "name"), to = p.getAttributeValue(null, "to");
                                    if (n != null && to != null && p.getAttributeValue(null, "weight") == null) alias.put(n, to);
                                    break;
                                }
                            }
                        } else if (t == XmlPullParser.TEXT && inFont) {
                            String f = p.getText().trim();
                            if (!f.isEmpty() && f.matches("(?i).+\\.(ttf|otf)")) {
                                if (any == null) any = f;
                                if (regularFont && regular == null) regular = f;
                            }
                        } else if (t == XmlPullParser.END_TAG) {
                            if (p.getName().equals("font")) inFont = false;
                            else if (p.getName().equals("family")) {
                                if (family != null && !files.containsKey(family) && (regular != null || any != null))
                                    files.put(family, regular != null ? regular : any);
                                family = null;
                            }
                        }
                    }
                } catch (Exception ignored) { }
            }
            for (Map.Entry<String, String> e : alias.entrySet()) {
                String f = files.get(e.getValue());
                if (f != null && !files.containsKey(e.getKey())) files.put(e.getKey(), f);
            }
        }
    }
}
