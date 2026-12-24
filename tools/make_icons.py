"""Copy the Reefora PDF icon from tools/icon/ to every place that ships it.

    python3 tools/make_icons.py
"""
import os, shutil

root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
res = "android/app/src/main/res"

files = {f"icons/icon{n}.png": n for n in (16, 32, 48, 128)}  # extension and start screen
files["desktop/electron/icon.png"] = 512
# Android: whole icons, and the foreground layer of the adaptive icon.
for name, n in (("mdpi", 48), ("hdpi", 72), ("xhdpi", 96), ("xxhdpi", 144), ("xxxhdpi", 192)):
    files[f"{res}/mipmap-{name}/ic_launcher.png"] = n
files[f"{res}/drawable-xxxhdpi/ic_launcher_foreground.png"] = "android-foreground-432"

for target, source in files.items():
    path = os.path.join(root, target)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    shutil.copyfile(os.path.join(root, "tools", "icon", f"{source}.png"), path)
