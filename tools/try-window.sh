#!/usr/bin/env bash
# Launch a visible nested desktop; keep its settings and clipboard private.
set -eu
project=$(cd "$(dirname "$0")/.." && pwd)
if [[ ${1:-} != --session ]]; then
    trial=$(mktemp -d)
    trap 'rm -rf -- "$trial"' EXIT
    env -u DBUS_SESSION_BUS_ADDRESS -u XDG_SESSION_ID \
        XDG_CONFIG_HOME="$trial/config" XDG_DATA_HOME="$trial/data" \
        XDG_STATE_HOME="$trial/state" XDG_CACHE_HOME="$trial/cache" GSETTINGS_BACKEND=keyfile \
        dbus-run-session -- "$0" --session "$trial"
    exit
fi
trial=$2
uuid=voice-pill@local
socket="voice-pill-$$"
"$project/tools/install.sh" "$XDG_DATA_HOME/gnome-shell/extensions/$uuid"
gsettings set org.gnome.shell enabled-extensions "['$uuid']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.desktop.session idle-delay 0
gnome-shell --devkit --devkit-args='--monitor-size=1024x700' --wayland --no-x11 --wayland-display="$socket" &
shell_pid=$!
trap 'kill "$shell_pid" 2>/dev/null || true' EXIT
for i in {1..120}; do
    kill -0 "$shell_pid" || exit 1
    if [[ -S "$XDG_RUNTIME_DIR/$socket" ]] && gnome-extensions info "$uuid" 2>/dev/null | rg 'State: ACTIVE' >/dev/null; then
        WAYLAND_DISPLAY="$socket" GDK_BACKEND=wayland python3 "$project/tools/try-field.py"
        exit
    fi
    sleep .2
done
exit 1
