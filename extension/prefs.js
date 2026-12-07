import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class VoicePillPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'Dictation', icon_name: 'audio-input-microphone-symbolic'});
        window.add(page);
        const cleanup = new Adw.PreferencesGroup({title: 'Transcript cleanup',
            description: 'After you release Home, send the transcript to OpenRouter for editing before paste.'});
        page.add(cleanup);
        const enabled = new Adw.SwitchRow({title: 'Clean up transcripts'});
        cleanup.add(enabled);
        settings.bind('cleanup-enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);

        const models = ['google/gemini-3.5-flash-lite', 'google/gemini-3.1-flash-lite'];
        const model = new Adw.ComboRow({title: 'Cleanup model', model: Gtk.StringList.new([
            'Gemini 3.5 Flash-Lite', 'Gemini 3.1 Flash-Lite']),
            selected: Math.max(0, models.indexOf(settings.get_string('cleanup-model')))});
        cleanup.add(model);
        model.connect('notify::selected', () => settings.set_string('cleanup-model', models[model.selected]));

        const path = GLib.build_filenamev([GLib.get_home_dir(), '.config', 'voice-pill', 'openrouter-api-key']);
        const keyFile = Gio.File.new_for_path(path);
        const key = new Adw.PasswordEntryRow({title: 'New OpenRouter API key', show_apply_button: true});
        const keyStatus = new Adw.ActionRow({title: 'OpenRouter connection'});
        function updateStatus() {
            keyStatus.subtitle = keyFile.query_exists(null) ? 'API key saved' :
                GLib.getenv('OPENROUTER_API_KEY') ? 'Using an environment key' : 'Enter a key to enable cleanup';
        }
        updateStatus();
        key.connect('apply', () => {
            const value = key.text.trim();
            if (!value) return;
            try {
                GLib.mkdir_with_parents(keyFile.get_parent().get_path(), 0o700);
                keyFile.replace_contents(new TextEncoder().encode(value), null, false,
                    Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
                key.text = '';
                updateStatus();
            } catch {
                window.add_toast(new Adw.Toast({title: 'Could not save API key'}));
            }
        });
        cleanup.add(keyStatus);
        cleanup.add(key);

        const instructions = new Adw.PreferencesGroup({title: 'Editing instructions'});
        page.add(instructions);
        const defaults = new TextDecoder().decode(this.dir.get_child('cleanup-prompt.txt').load_contents(null)[1]).trim();
        const editor = new Gtk.TextView({wrap_mode: Gtk.WrapMode.WORD_CHAR, top_margin: 12, bottom_margin: 12,
            left_margin: 12, right_margin: 12, accepts_tab: false});
        editor.update_property([Gtk.AccessibleProperty.LABEL], ['Cleanup instructions']);
        const buffer = editor.buffer;
        buffer.text = settings.get_string('cleanup-prompt') || defaults;
        const scroll = new Gtk.ScrolledWindow({child: editor, min_content_height: 190,
            hscrollbar_policy: Gtk.PolicyType.NEVER, has_frame: true});
        instructions.add(scroll);
        buffer.connect('changed', () => settings.set_string('cleanup-prompt',
            buffer.text.trim() === defaults ? '' : buffer.text.trim()));
        const reset = new Gtk.Button({label: 'Restore default instructions', halign: Gtk.Align.END, margin_top: 8});
        reset.connect('clicked', () => { buffer.text = defaults; });
        instructions.add(reset);
    }
}
