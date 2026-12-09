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
# Keep the audio graph private as well as GNOME, its settings, and its clipboard.
export PIPEWIRE_RUNTIME_DIR="$XDG_RUNTIME_DIR"
export PULSE_SERVER="unix:$XDG_RUNTIME_DIR/pulse/native"
mkdir -p "$XDG_CONFIG_HOME/wireplumber/wireplumber.conf.d"
cat > "$XDG_CONFIG_HOME/wireplumber/wireplumber.conf.d/10-test-audio.conf" <<'CONF'
wireplumber.profiles = {
  main = {
    monitor.alsa = disabled
    monitor.bluez = disabled
    monitor.v4l2 = disabled
    monitor.libcamera = disabled
  }
}
CONF
pipewire > "$session_dir/pipewire.log" 2>&1 &
pipewire_pid=$!
pipewire-pulse > "$session_dir/pulse.log" 2>&1 &
pulse_pid=$!
wireplumber > "$session_dir/wireplumber.log" 2>&1 &
wireplumber_pid=$!
shell_pid=
cleanup() {
    if [[ -n "$shell_pid" ]]; then kill "$shell_pid" 2>/dev/null || true; fi
    kill "$wireplumber_pid" "$pulse_pid" "$pipewire_pid" 2>/dev/null || true
}
trap cleanup EXIT
for attempt in {1..60}; do
    if pactl info >/dev/null 2>&1; then break; fi
    sleep .1
done
sink=voice_pill_test
pactl load-module module-null-sink "sink_name=$sink" > /dev/null
pactl set-default-sink "$sink"
pactl set-sink-volume "$sink" 37%
pactl set-sink-mute "$sink" 0
pactl load-module module-remap-source "master=$sink.monitor" source_name=voice_pill_test_mic \
    source_properties=device.description=VoicePillHeadlessMicrophone > /dev/null
"$project/tools/install.sh" "$extensions/$uuid"
cat > "$extensions/$uuid/helper.py" <<'PY'
#!/usr/bin/env python3
"""Local substitute for microphone capture and network transcription."""
import json
import os
import sys
import time


def emit(event, **fields):
    print(json.dumps({"type": event, **fields}), flush=True)


emit("ready")
assert os.getenv("VOICE_PILL_PROVIDER") == "openrouter"
assert os.getenv("VOICE_PILL_TRANSCRIPTION_MODEL") == "example/my-model"
assert os.getenv("VOICE_PILL_MICROPHONE") == "voice_pill_test_mic"
for level in (0.25, 0.6, 0.15):
    emit("level", level=level)
    time.sleep(0.08)
for line in sys.stdin:
    if line.strip() == "cancel":
        break
    if line.strip() == "stop":
        emit("transcribing")
        emit("cleaning")
        time.sleep(0.8)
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
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';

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
            const sink = getMixerControl().get_default_sink();
            this.osd = Main.osdWindowManager.showAll;
            let osdCount = 0;
            Main.osdWindowManager.showAll = (...args) => {
                osdCount++;
                this.osd.apply(Main.osdWindowManager, args);
            };
            // Model a click into the entry after dismissing the startup overview.
            global.stage.set_key_focus(null);
            const finishCapture = () => {
                this.stopTimer = 0;
                const mutedDuringCapture = sink?.is_muted;
                this.home(Clutter.KeyState.RELEASED);
                this.checkTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    this.checkTimer = 0;
                    if (mutedDuringCapture && !sink.is_muted && osdCount === 0)
                        GLib.file_set_contents(GLib.getenv('VOICE_PILL_AUDIO_PASS'), 'passed');
                    else
                        logError(new Error('Playback did not mute and restore silently'));
                    return GLib.SOURCE_REMOVE;
                });
                return GLib.SOURCE_REMOVE;
            };
            const captureThenRelease = () => {
                this.home(Clutter.KeyState.PRESSED);
                this.stopTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, finishCapture);
            };
            this.home(Clutter.KeyState.PRESSED);
            this.stopTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 650, () => {
                this.stopTimer = 0;
                const mutedBeforeCancel = sink?.is_muted;
                const chord = [Clutter.KEY_Super_L, Clutter.KEY_Alt_L, Clutter.KEY_Escape];
                for (const key of chord)
                    this.keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
                for (const key of chord.reverse())
                    this.keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
                this.home(Clutter.KeyState.RELEASED);
                this.checkTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 400, () => {
                    this.checkTimer = 0;
                    if (mutedBeforeCancel && !sink.is_muted)
                        GLib.file_set_contents(GLib.getenv('VOICE_PILL_CANCEL_PASS'), 'passed');
                    captureThenRelease();
                    return GLib.SOURCE_REMOVE;
                });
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
        if (this.checkTimer)
            GLib.Source.remove(this.checkTimer);
        if (this.osd)
            Main.osdWindowManager.showAll = this.osd;
        this.keyboard = null;
    }
}
JS

gsettings set org.gnome.shell enabled-extensions "['$probe_uuid', '$uuid']"
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.desktop.session idle-delay 0
export VOICE_PILL_AUDIO_PASS="$session_dir/audio-passed"
export VOICE_PILL_CANCEL_PASS="$session_dir/cancel-passed"
gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x720@60 \
    --force-animations > "$session_dir/shell.log" 2>&1 &
shell_pid=$!

for attempt in {1..100}; do
    if [[ -S "$XDG_RUNTIME_DIR/wayland-0" ]] &&
        gnome-extensions info "$uuid" 2>/dev/null | rg -q 'State: ACTIVE' &&
        gnome-extensions info "$probe_uuid" 2>/dev/null | rg -q 'State: ACTIVE'; then
        export WAYLAND_DISPLAY=wayland-0 GDK_BACKEND=wayland
        # The Extensions service normally supplies its own private GI paths.
        for shell_lib in /usr/lib{,64}/gnome-shell /usr/lib/*/gnome-shell; do
            if [[ -f "$shell_lib/girepository-1.0/Shew-0.typelib" ]]; then
                export GI_TYPELIB_PATH="$shell_lib/girepository-1.0${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}"
                export LD_LIBRARY_PATH="$shell_lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
                break
            fi
        done
        timeout 15s env -u OPENROUTER_API_KEY -u VOICE_PILL_CUSTOM_API_KEY \
            gjs -m "$project/tools/test-prefs.js" "$extensions/$uuid"
        schema=org.gnome.shell.extensions.voice-pill
        gsettings --schemadir "$extensions/$uuid/schemas" set "$schema" transcription-provider openrouter
        gsettings --schemadir "$extensions/$uuid/schemas" set "$schema" openrouter-transcription-model other
        export VOICE_PILL_PASS="$session_dir/passed"
        timeout 22s python3 "$project/tools/integration-probe.py" || {
            printf 'The GTK entry did not receive the fixture transcript.\n' >&2
            exit 1
        }
        test -f "$VOICE_PILL_PASS"
        test -f "$VOICE_PILL_AUDIO_PASS"
        test -f "$VOICE_PILL_CANCEL_PASS"
        pactl get-sink-volume "$sink" | rg -q '37%'
        if rg -n -C 9 'JS ERROR|Extension [^ ]+: Error' "$session_dir/shell.log" |
            rg 'voice-pill(@local|-integration@local)' >/dev/null; then
            printf 'GNOME Shell logged a Voice Pill JavaScript error.\n' >&2
            exit 1
        fi
        printf 'PASS Installed shortcut and helper pasted Fixture transcript. into a private GTK entry.\n'
        printf 'PASS Playback muted silently during capture and restored before paste at its original volume.\n'
        printf 'PASS Cancelling a recording restores playback.\n'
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
