import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getMixerControl} from 'resource:///org/gnome/shell/ui/status/volume.js';
import {Pill} from './pill.js';

const errors = new Set(['empty', 'microphone', 'auth', 'network', 'service',
    'openrouter-auth', 'openrouter-credit', 'openrouter-model', 'rate-limit', 'custom-auth', 'custom-config']);
const modifiers = Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK |
    Clutter.ModifierType.SUPER_MASK | Clutter.ModifierType.MOD4_MASK | Clutter.ModifierType.SHIFT_MASK;

export default class VoicePill extends Extension {
    enable() {
        this.pill = new Pill();
        this.settings = this.getSettings();
        Main.wm.addKeybinding('cancel-recording', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => {
                if (this.session) this.finish(this.session, 'cancelled');
            });
        this.action = global.display.grab_accelerator(this.settings.get_strv('toggle-recording')[0] ?? 'Home',
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT | Meta.KeyBindingFlags.TRIGGER_RELEASE);
        if (!this.action) throw new Error('Home is already assigned');
        this.binding = Meta.external_binding_name_for_action(this.action);
        Main.wm.allowKeybinding(this.binding, Shell.ActionMode.NORMAL);
        this.pressed = global.display.connect('accelerator-activated', (_display, action) => {
            if (action === this.action && !this.session) this.start();
        });
        this.released = global.display.connect('accelerator-deactivated', (_display, action) => {
            if (action !== this.action || !this.session || this.session.stopping) return;
            this.session.stopping = true;
            this.restorePlayback(this.session);
            this.pill.show('transcribing');
            this.sendStop(this.session);
        });
    }

    start() {
        const session = {target: global.display.focus_window, cancellable: new Gio.Cancellable(),
            focusChanged: false, stopping: false, pasteTimer: 0};
        this.session = session;
        this.pill.show('starting');
        try {
            session.focusSignal = global.display.connect('notify::focus-window', () => {
                if (global.display.focus_window !== session.target) session.focusChanged = true;
            });
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE,
            });
            const model = this.settings.get_string('openrouter-transcription-model');
            launcher.setenv('VOICE_PILL_PROVIDER', this.settings.get_string('transcription-provider'), true);
            launcher.setenv('VOICE_PILL_TRANSCRIPTION_MODEL', model === 'other' ?
                this.settings.get_string('openrouter-other-model') : model, true);
            launcher.setenv('VOICE_PILL_CUSTOM_URL', this.settings.get_string('custom-transcription-url'), true);
            launcher.setenv('VOICE_PILL_CUSTOM_MODEL', this.settings.get_string('custom-transcription-model'), true);
            launcher.setenv('VOICE_PILL_MICROPHONE', this.settings.get_string('microphone'), true);
            launcher.setenv('VOICE_PILL_CLEANUP', this.settings.get_boolean('cleanup-enabled') ? '1' : '0', true);
            launcher.setenv('VOICE_PILL_MODEL', this.settings.get_string('cleanup-model'), true);
            launcher.setenv('VOICE_PILL_PROMPT', this.settings.get_string('cleanup-prompt'), true);
            session.process = launcher.spawnv(['python3', this.path + '/helper.py']);
            session.input = session.process.get_stdin_pipe();
            session.events = new Gio.DataInputStream({base_stream: session.process.get_stdout_pipe()});
            this.read(session);
        } catch {
            this.finish(session, 'service');
        }
    }

    sendStop(session) {
        const bytes = new GLib.Bytes(new TextEncoder().encode('stop\n'));
        session.input.write_bytes_async(bytes, GLib.PRIORITY_DEFAULT, session.cancellable, (stream, result) => {
            try { stream.write_bytes_finish(result); }
            catch { this.finish(session, 'service'); }
        });
    }

    read(session) {
        session.events.read_line_async(GLib.PRIORITY_DEFAULT, session.cancellable, (stream, result) => {
            try {
                const [line] = stream.read_line_finish_utf8(result);
                if (session !== this.session) return;
                if (line === null) {
                    this.finish(session, 'service');
                    return;
                }
                const event = JSON.parse(line);
                switch (event.type) {
                case 'ready':
                    if (!session.stopping) {
                        this.mutePlayback(session);
                        this.pill.show('listening');
                    }
                    break;
                case 'level':
                    if (!session.stopping && Number.isFinite(event.level)) this.pill.level(event.level);
                    break;
                case 'transcribing':
                    this.restorePlayback(session);
                    if (!session.stopping) this.pill.show('transcribing');
                    session.stopping = true;
                    break;
                case 'cleaning':
                    this.pill.show('cleaning');
                    break;
                case 'result':
                    this.deliver(session, event.text);
                    return;
                case 'error':
                    this.finish(session, errors.has(event.code) ? event.code : 'service');
                    return;
                default:
                    throw new Error('Unrecognized helper event');
                }
                this.read(session);
            } catch {
                this.finish(session, 'service');
            }
        });
    }

    deliver(session, text) {
        if (typeof text !== 'string' || !text.trim()) {
            this.finish(session, 'empty');
            return;
        }
        const clipboard = St.Clipboard.get_default();
        const started = GLib.get_monotonic_time();
        // Wait for shortcut modifiers to be released before synthesizing paste.
        session.pasteTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
            const focused = session.target && !session.focusChanged &&
                global.display.focus_window === session.target && (global.stage.key_focus === null || global.stage.key_focus === global.stage) && !Main.overview.visible;
            const held = global.get_pointer()[2] & modifiers;
            if (focused && held && GLib.get_monotonic_time() - started < 600000)
                return GLib.SOURCE_CONTINUE;
            session.pasteTimer = 0;
            let state = 'service';
            try {
                clipboard.set_text(St.ClipboardType.CLIPBOARD, text);
                state = 'copied';
                if (focused && !held) {
                    this.paste(session.target);
                    state = 'pasted';
                }
            } catch {
                // The transcript remains available when a virtual paste cannot be sent.
            } finally {
                this.finish(session, state);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    paste(target) {
        this.keyboard ??= global.stage.get_context().get_backend().get_default_seat()
            .create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        const appId = Shell.WindowTracker.get_default().get_window_app(target)?.get_id() ?? '';
        const terminal = /terminal|console|ptyxis|kgx|kitty|alacritty|wezterm|foot|ghostty/i.test(appId);
        const keys = terminal ? [Clutter.KEY_Control_L, Clutter.KEY_Shift_L, Clutter.KEY_v] :
            [Clutter.KEY_Control_L, Clutter.KEY_v];
        for (const key of keys)
            this.keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.PRESSED);
        for (const key of keys.reverse())
            this.keyboard.notify_keyval(GLib.get_monotonic_time(), key, Clutter.KeyState.RELEASED);
    }

    mutePlayback(session) {
        if (!this.settings.get_boolean('mute-playback')) return;
        const output = getMixerControl().get_default_sink();
        if (output && !output.is_muted && output.change_is_muted(true))
            session.mutedOutput = output;
    }

    restorePlayback(session) {
        const output = session.mutedOutput;
        session.mutedOutput = null;
        output?.change_is_muted(false);
    }

    finish(session, state) {
        if (session !== this.session) return;
        this.session = null;
        this.restorePlayback(session);
        if (session.focusSignal) global.display.disconnect(session.focusSignal);
        if (session.pasteTimer) GLib.source_remove(session.pasteTimer);
        session.cancellable.cancel();
        if (!state || state === 'cancelled') session.process?.send_signal(15);
        // EOF also covers clients that close during capture or upload.
        session.input?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        session.events?.close_async(GLib.PRIORITY_DEFAULT, null, null);
        if (state) this.pill.show(state, state === 'empty' ? 2500 : errors.has(state) ? 3000 : 1200);
    }

    disable() {
        Main.wm.removeKeybinding('cancel-recording');
        global.display.disconnect(this.pressed);
        global.display.disconnect(this.released);
        global.display.ungrab_accelerator(this.action);
        Main.wm.allowKeybinding(this.binding, Shell.ActionMode.NONE);
        if (this.session) this.finish(this.session, null);
        this.pill.destroy();
        this.keyboard?.run_dispose();
        this.keyboard = this.pill = this.settings = null;
    }
}
