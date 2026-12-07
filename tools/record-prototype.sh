#!/usr/bin/env bash
# Record the project extension in a fresh GNOME Shell session.
set -euo pipefail

project=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
if [[ ${1:-} != --session ]]; then
    output=$(realpath -m "${1:-"$project/review/voice-pill-demo.mp4"}")
    duration=${2:-24}
    session_dir=$(mktemp -d)
    trap 'rm -rf -- "$session_dir"' EXIT
    mkdir -m 700 "$session_dir/"{runtime,home}
    mkdir -p "$(dirname "$output")"
    env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XDG_SESSION_ID \
        HOME="$session_dir/home" XDG_RUNTIME_DIR="$session_dir/runtime" XDG_CONFIG_HOME="$session_dir/config" \
        XDG_DATA_HOME="$session_dir/data" XDG_STATE_HOME="$session_dir/state" \
        XDG_CACHE_HOME="$session_dir/cache" GSETTINGS_BACKEND=keyfile \
        XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland \
        dbus-run-session -- "$0" --session "$session_dir" "$output" "$duration" \
        > "$session_dir/session.log" 2>&1 || {
            cat "$session_dir/session.log" >&2
            [[ ! -f "$session_dir/shell.log" ]] || cat "$session_dir/shell.log" >&2
            exit 1
        }
    printf '%s\n' "$output"
    exit
fi

session_dir=$2
output=$3
duration=$4
uuid=voice-pill@local
extensions="$XDG_DATA_HOME/gnome-shell/extensions"
mkdir -p "$extensions"
cp -R "$project/prototype" "$extensions/$uuid"

# Skip the initial overview in the fresh compositor.
shell_version=$(gnome-shell --version)
shell_version=${shell_version##* }
setup_uuid=voice-pill-recording@local
mkdir -p "$extensions/$setup_uuid"
printf '{"uuid":"%s","name":"Voice Pill Recording","description":"Prepare the recording desktop","shell-version":["%s"]}\n' \
    "$setup_uuid" "${shell_version%%.*}" > "$extensions/$setup_uuid/metadata.json"
cat > "$extensions/$setup_uuid/extension.js" <<'JS'
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export default class RecordingDesktop extends Extension {
    enable() {
        this._source = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            if (Main.layoutManager._startingUp)
                return GLib.SOURCE_CONTINUE;
            Main.overview.hide();
            this._redraw = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, () => {
                global.stage.queue_redraw();
                return GLib.SOURCE_CONTINUE;
            });
            this._source = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        if (this._source)
            GLib.Source.remove(this._source);
        if (this._redraw)
            GLib.Source.remove(this._redraw);
    }
}
JS

gsettings set org.gnome.shell enabled-extensions "['$setup_uuid', '$uuid']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.desktop.screensaver lock-enabled false
export VOICE_PILL_DEMO="$session_dir/demo-start"
pipewire > "$session_dir/pipewire.log" 2>&1 &
pipewire_pid=$!
for attempt in {1..100}; do
    [[ ! -S "$XDG_RUNTIME_DIR/pipewire-0" ]] || break
    sleep .05
done
wireplumber --profile=policy > "$session_dir/wireplumber.log" 2>&1 &
policy_pid=$!
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1920x1080@60 \
    --force-animations > "$session_dir/shell.log" 2>&1 &
shell_pid=$!
trap 'kill "$shell_pid" "$policy_pid" "$pipewire_pid" 2>/dev/null || true' EXIT

for attempt in {1..100}; do
    if gnome-extensions info "$uuid" 2>/dev/null | rg -q 'State: ACTIVE'; then
        sleep 1
        raw_recording="$session_dir/native.mp4"
        python3 "$project/tools/record-mutter.py" "$raw_recording" "$duration" "$VOICE_PILL_DEMO"
        # Mutter stops emitting frames when the desktop has no further visual damage.
        ffmpeg -hide_banner -loglevel error -i "$raw_recording" \
            -vf tpad=stop_mode=clone:stop_duration=5 -t "$duration" \
            -c:v libx264 -preset veryfast -crf 15 -movflags +faststart "$session_dir/review.mp4"
        mv -- "$session_dir/review.mp4" "$output"
        exit
    fi
    if ! kill -0 "$shell_pid" 2>/dev/null; then
        break
    fi
    sleep .15
done
gnome-extensions info "$uuid" >&2 || true
printf 'GNOME Shell did not activate %s\n' "$uuid" >&2
exit 1
