# The page calls these through addJavascriptInterface.
-keepclassmembers class com.hafij.inkwell.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
