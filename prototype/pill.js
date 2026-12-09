import Atk from 'gi://Atk';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const states = {
    starting: ['audio-input-microphone-symbolic', 'Opening mic'],
    listening: ['audio-input-microphone-symbolic', 'Listening'],
    cleaning: ['document-edit-symbolic', 'Cleaning up'],
    transcribing: ['view-more-horizontal-symbolic', 'Transcribing'],
    pasted: ['object-select-symbolic', 'Paste sent'],
    copied: ['edit-copy-symbolic', 'Copied'],
    cancelled: ['window-close-symbolic', 'Cancelled'],
    empty: ['audio-input-microphone-symbolic', 'No speech heard'],
    microphone: ['microphone-disabled-symbolic', 'Check microphone'],
    auth: ['dialog-password-symbolic', 'Sign in to Codex'],
    'openrouter-auth': ['dialog-password-symbolic', 'Check OpenRouter key'],
    'openrouter-credit': ['dialog-warning-symbolic', 'Check OpenRouter credits'],
    'openrouter-model': ['dialog-warning-symbolic', 'Check OpenRouter model'],
    'rate-limit': ['dialog-warning-symbolic', 'Rate limit reached'],
    'custom-auth': ['dialog-password-symbolic', 'Check custom API key'],
    'custom-config': ['dialog-warning-symbolic', 'Check endpoint settings'],
    network: ['network-offline-symbolic', 'Check connection'],
    service: ['dialog-warning-symbolic', 'Try again'],
};

const center = Clutter.ActorAlign.CENTER;
const ease = Clutter.AnimationMode.EASE_OUT_QUAD;
const motion = () => St.Settings.get().enable_animations &&
    St.Settings.get().reduced_motion !== St.ReducedMotion.REDUCE;

export class Pill {
    constructor() {
        this.actor = new St.Widget({layout_manager: new Clutter.BinLayout(),
            visible: false, reactive: false, can_focus: false});
        this.surface = new St.Widget({style_class: 'voice-pill', layout_manager: new Clutter.BinLayout(),
            x_align: center, y_align: center, accessible_role: Atk.Role.STATUSBAR});
        this.actor.add_child(this.surface);
        Main.uiGroup.add_child(this.actor);
        this.monitorSignal = Main.layoutManager.connect('monitors-changed', () => this.position());
        this.areaSignal = global.display.connect('workareas-changed', () => this.position());
        this.dismiss = 0;
    }

    position() {
        const monitor = Main.layoutManager.monitors[this.monitor] ?? Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const area = Main.layoutManager.getWorkAreaForMonitor(monitor.index);
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const height = this.surface.get_preferred_height(-1)[1];
        this.actor.set_size(area.width, height);
        this.actor.set_position(area.x, Math.round(area.y + area.height - height - 40 * scale));
    }

    clearDismiss() {
        if (this.dismiss) GLib.source_remove(this.dismiss);
        this.dismiss = 0;
    }

    show(state, hold = 0) {
        this.clearDismiss();
        const entering = !this.actor.visible;
        this.actor.remove_all_transitions();
        if (entering || state === 'starting')
            this.monitor = global.display.get_current_monitor();
        const old = this.row;
        this.bars = [];
        this.history = Array(9).fill(0);
        const [icon, label] = states[state];
        const row = new St.BoxLayout({style_class: 'voice-row', x_align: center, y_align: center});
        const recording = state === 'listening';
        const glyph = new St.Icon({icon_name: icon, icon_size: 16, y_align: center,
            style_class: recording ? 'voice-recording' : 'voice-glyph'});
        row.add_child(glyph);
        if (recording && motion()) {
            const wave = new St.BoxLayout({style_class: 'voice-bars', y_align: center});
            for (let i = 0; i < 9; i++) {
                const bar = new St.Widget({style_class: 'voice-bar', scale_y: 1 / 6,
                    opacity: 145 + Math.round(110 * i / 8)});
                bar.set_pivot_point(0.5, 0.5);
                wave.add_child(bar);
                this.bars.push(bar);
            }
            row.add_child(wave);
        } else {
            row.add_child(new St.Label({text: label, style_class: 'voice-label', y_align: center}));
        }
        this.surface.add_child(row);
        this.surface.accessible_name = label;
        this.row = row;
        this.actor.show();
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        // An even width keeps both capsule edges on whole pixels at the center anchor.
        const width = 2 * Math.ceil((row.get_preferred_width(-1)[1] + 34 * scale) / 2);
        this.position();
        const animate = motion() && !entering;
        this.surface.remove_transition('width');
        if (animate)
            this.surface.ease({width, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        else
            this.surface.width = width;
        if (old) {
            old.remove_all_transitions();
            old.ease({opacity: 0, duration: animate ? 75 : 0, onComplete: () => old.destroy()});
            row.opacity = 0;
            row.ease({opacity: 255, delay: animate ? 30 : 0, duration: animate ? 110 : 0});
        }
        if (entering) {
            this.actor.opacity = 0;
            this.actor.translation_y = 5;
        }
        this.actor.ease({opacity: 255, translation_y: 0, mode: ease, duration: motion() ? 160 : 0});
        if (hold) this.dismiss = GLib.timeout_add(GLib.PRIORITY_DEFAULT, hold, () => {
            this.dismiss = 0;
            this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    level(sample) {
        if (!this.bars.length) return;
        this.history.shift();
        this.history.push(Math.min(1, Math.max(0, sample)));
        this.bars.forEach((bar, i) => bar.ease({scale_y: (1 + 5 * this.history[i]) / 6,
            duration: 85, mode: ease}));
    }

    hide() {
        this.clearDismiss();
        this.actor.ease({opacity: 0, translation_y: 3, duration: motion() ? 140 : 0, mode: ease,
            onComplete: () => this.actor.hide()});
    }

    destroy() {
        this.clearDismiss();
        Main.layoutManager.disconnect(this.monitorSignal);
        global.display.disconnect(this.areaSignal);
        this.actor.destroy();
    }
}
