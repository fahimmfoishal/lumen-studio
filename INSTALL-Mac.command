#!/bin/bash
cd "$(dirname "$0")"
DEST="$HOME/Library/Application Support/Adobe/CEP/extensions/LUMEN Studio"
rm -rf "$DEST"; mkdir -p "$(dirname "$DEST")"
cp -R "LUMEN Studio" "$DEST"
xattr -dr com.apple.quarantine "$DEST" 2>/dev/null
for v in 9 10 11 12 13 14; do defaults write com.adobe.CSXS.$v PlayerDebugMode 1; done
echo "Done! Restart Premiere Pro -> Window > Extensions > LUMEN Studio"
