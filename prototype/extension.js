import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import {Pill} from './pill.js';
import {envelope} from './envelope.js';

export default class Prototype extends Extension {
    enable() {
        this.pill = new Pill();
        const path = GLib.getenv('VOICE_PILL_DEMO');
        if (!path) return;
        const file = Gio.File.new_for_path(path);
        this.watch = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
        this.watch.connect('changed', () => {
            if (file.query_exists(null) && !this.timer) this.play();
        });
    }

    play() {
        const steps = [[0,'starting'],[0.65,'listening'],[5.6,'transcribing'],[6.55,'cleaning'],[7.45,'pasted',1200],
            [8.8,'starting'],[9.2,'listening'],[10.5,'cancelled',1200],[12,'empty',1400],
            [13.8,'microphone',1500],[15.6,'auth',1500],[17.4,'network',1500],
            [19.2,'service',1300],[21,'copied',1200]];
        const start = GLib.get_monotonic_time();
        let state, step = 0;
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 48, () => {
            const t = (GLib.get_monotonic_time() - start) / 1e6;
            if (step < steps.length && t >= steps[step][0]) {
                const [, next, hold] = steps[step++];
                state = next;
                this.pill.show(next, hold);
            }
            if (state === 'listening') {
                const index = Math.floor((t - (t < 6 ? 0.65 : 9.2)) / 0.048);
                this.pill.level(envelope[index] ?? 0);
            }
            if (t < 23) return GLib.SOURCE_CONTINUE;
            this.timer = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this.watch?.cancel();
        if (this.timer) GLib.source_remove(this.timer);
        this.timer = 0;
        this.pill.destroy();
    }
}
