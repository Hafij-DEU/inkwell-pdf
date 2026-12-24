#!/bin/bash
# Install the Inkwell PDF save helper for every Chromium-based browser of this user (snap browsers included).
# Usage: bash install.sh            (install / update)
#        bash install.sh --remove   (uninstall)
set -euo pipefail
NAME=com.hafij.inkwell
EXT_ID=obnjolopihoilnemnlcekpnbokjfcmdb
SRC="$(cd "$(dirname "$0")" && pwd)/inkwell-host.py"
REMOVE=0; [ "${1:-}" = "--remove" ] && REMOVE=1

# Browser config dirs (user level). Snap browsers can only run helpers inside their own snap folder.
plain=(
  "$HOME/.config/google-chrome" "$HOME/.config/google-chrome-beta" "$HOME/.config/chromium"
  "$HOME/.config/BraveSoftware/Brave-Browser" "$HOME/.config/microsoft-edge" "$HOME/.config/vivaldi" "$HOME/.config/opera"
)
done_any=0
put() { # $1 = browser config dir, $2 = folder for the helper script
  local cfg="$1" bin="$2"
  if [ $REMOVE = 1 ]; then rm -f "$cfg/NativeMessagingHosts/$NAME.json"; rm -rf "$bin"; return; fi
  mkdir -p "$cfg/NativeMessagingHosts" "$bin"
  install -m 755 "$SRC" "$bin/inkwell-host.py"
  cat > "$cfg/NativeMessagingHosts/$NAME.json" <<JSON
{
  "name": "$NAME",
  "description": "Reefora PDF save helper (writes the PDF you opened back to disk)",
  "path": "$bin/inkwell-host.py",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
  echo "  $cfg"
  done_any=1
}
echo "Reefora PDF save helper:"
for cfg in "${plain[@]}"; do [ -d "$cfg" ] && put "$cfg" "$HOME/.local/share/inkwell-pdf/host"; done
for s in brave chromium; do
  [ -d "$HOME/snap/$s" ] || continue
  for cfg in "$HOME/snap/$s/current/.config/BraveSoftware/Brave-Browser" "$HOME/snap/$s/current/.config/chromium" "$HOME/snap/$s/common/chromium"; do
    [ -d "$cfg" ] && put "$cfg" "$HOME/snap/$s/common/inkwell-pdf-host"
  done
done
if [ $REMOVE = 1 ]; then echo "  removed"; exit 0; fi
[ $done_any = 1 ] || { echo "  no Chromium-based browser found"; exit 1; }
echo "Done. Reload Reefora PDF (or restart the browser); Ctrl+S then saves into the PDF itself."
