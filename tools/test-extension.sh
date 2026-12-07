#!/usr/bin/env bash
# Exercise the installed GNOME extension's shortcut, helper protocol and paste.
set -euo pipefail

project=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
if [[ ${1:-} != --session ]]; then
    session_dir=$(mktemp -d)
    trap 'rm -rf -- "$session_dir"' EXIT
    mkdir -m 700 "$session_dir/"{runtime,home}
    env -u WAYLAND_DISPLAY -u DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XDG_SESSION_ID \
        HOME="$session_dir/home" XDG_RUNTIME_DIR="$session_dir/runtime" \
        XDG_CONFIG_HOME="$session_dir/config" XDG_DATA_HOME="$session_dir/data" \
        XDG_STATE_HOME="$session_dir/state" XDG_CACHE_HOME="$session_dir/cache" \
        GSETTINGS_BACKEND=keyfile XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland \
        dbus-run-session -- "$0" --session "$session_dir" \
        > "$session_dir/session.log" 2>&1 || {
            cat "$session_dir/session.log" >&2
            [[ ! -f "$session_dir/shell.log" ]] || cat "$session_dir/shell.log" >&2
            exit 1
        }
    rg '^PASS ' "$session_dir/session.log"
    exit
fi

session_dir=$2
uuid=voice-pill@local
probe_uuid=voice-pill-integration@local
extensions="$XDG_DATA_HOME/gnome-shell/extensions"
"$project/tools/install.sh" "$extensions/$uuid"
cat > "$extensions/$uuid/helper.py" <<'PY'
#!/usr/bin/env python3
"""Local substitute for microphone capture and network transcription."""
import json
import sys
import time


def emit(event, **fields):
    print(json.dumps({"type": event, **fields}), flush=True)


emit("ready")
for level in (0.25, 0.6, 0.15):
    emit("level", level=level)
    time.sleep(0.08)
for line in sys.stdin:
    if line.strip() == "cancel":
        break
    if line.strip() == "stop":
        emit("transcribing")
        emit("cleaning")
        time.sleep(0.15)
        emit("result", text="Fixture transcript.")
        break
PY

shell_version=$(gnome-shell --version)
shell_version=${shell_version##* }
mkdir -p "$extensions/$probe_uuid"
printf '{"uuid":"%s","name":"Voice Pill Integration Probe","description":"Drive the private GTK test window","shell-version":["%s"]}\n' \
    "$probe_uuid" "${shell_version%%.*}" > "$extensions/$probe_uuid/metadata.json"
cat > "$extensions/$probe_uuid/extension.js" <<'JS'
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export default class TestDriver extends Extension {
    enable() {
        this.keyboard = global.stage.get_context().get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this.focusPoll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
            if (Main.layoutManager._startingUp)
                return GLib.SOURCE_CONTINUE;
            Main.overview.hide();
            if (Main.actionMode !== Shell.ActionMode.NORMAL || Main.overview.visible)
                return GLib.SOURCE_CONTINUE;
            const window = global.get_window_actors()
                .find(actor => actor.meta_window.title === 'Voice Pill integration probe')
                ?.meta_window;
            if (!window)
                return GLib.SOURCE_CONTINUE;
            if (global.display.focus_window !== window) {
                Main.activateWindow(window);
                return GLib.SOURCE_CONTINUE;
            }
            // Allow the startup focus handoff to settle before simulating a user's hold.
            this.focusedSince ??= GLib.get_monotonic_time();
            if (GLib.get_monotonic_time() - this.focusedSince < 1000000)
                return GLib.SOURCE_CONTINUE;
            this.focusPoll = 0;
            // Model a click into the entry after dismissing the startup overview.
            global.stage.set_key_focus(null);
            this.home(Clutter.KeyState.PRESSED);
            this.stopTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
                this.stopTimer = 0;
                this.home(Clutter.KeyState.RELEASED);
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    home(state) {
        this.keyboard.notify_keyval(GLib.get_monotonic_time(), Clutter.KEY_Home, state);
    }

    disable() {
        if (this.focusPoll)
            GLib.Source.remove(this.focusPoll);
        if (this.stopTimer)
            GLib.Source.remove(this.stopTimer);
        this.keyboard = null;
    }
}
JS

gsettings set org.gnome.shell enabled-extensions "['$probe_uuid', '$uuid']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.desktop.session idle-delay 0
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720@60 \
    --force-animations > "$session_dir/shell.log" 2>&1 &
shell_pid=$!
trap 'kill "$shell_pid" 2>/dev/null || true' EXIT

for attempt in {1..100}; do
    if [[ -S "$XDG_RUNTIME_DIR/wayland-0" ]] &&
        gnome-extensions info "$uuid" 2>/dev/null | rg -q 'State: ACTIVE' &&
        gnome-extensions info "$probe_uuid" 2>/dev/null | rg -q 'State: ACTIVE'; then
        export WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland
        export VOICE_PILL_PASS="$session_dir/passed"
        timeout 22s python3 "$project/tools/integration-probe.py" || {
            printf 'The GTK entry did not receive the fixture transcript.\n' >&2
            exit 1
        }
        test -f "$VOICE_PILL_PASS"
        if rg -n -C 9 'JS ERROR|Extension [^ ]+: Error' "$session_dir/shell.log" |
            rg 'voice-pill(@local|-integration@local)' >/dev/null; then
            printf 'GNOME Shell logged a Voice Pill JavaScript error.\n' >&2
            exit 1
        fi
        printf 'PASS Installed shortcut and helper pasted Fixture transcript. into a private GTK entry.\n'
        exit
    fi
    if ! kill -0 "$shell_pid" 2>/dev/null; then
        break
    fi
    sleep .15
done
gnome-extensions info "$uuid" >&2 || true
gnome-extensions info "$probe_uuid" >&2 || true
printf 'GNOME Shell did not activate both extensions.\n' >&2
exit 1
