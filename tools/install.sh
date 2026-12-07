#!/usr/bin/env bash
set -euo pipefail
project=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-"${XDG_DATA_HOME:-$HOME/.local/share}/gnome-shell/extensions/voice-pill@local"}
mkdir -p "$target/schemas"
install -m 644 "$project"/extension/{extension.js,prefs.js,metadata.json} "$project"/prototype/{pill.js,stylesheet.css} "$target/"
install -m 644 "$project/cleanup-prompt.txt" "$target/"
install -m 755 "$project/helper.py" "$target/"
install -m 644 "$project"/extension/schemas/*.xml "$target/schemas/"
glib-compile-schemas --strict "$target/schemas"
printf 'Installed Voice Pill in %s\n' "$target"
