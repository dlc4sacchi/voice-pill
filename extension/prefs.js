import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const flashLite = 'google/gemini-3.5-flash-lite';

function choiceRow(group, settings, key, title, values, names) {
    const row = new Adw.ComboRow({title, model: Gtk.StringList.new(names)});
    group.add(row);
    function sync() {
        row.selected = Math.max(0, values.indexOf(settings.get_string(key)));
    }
    sync();
    settings.connect('changed::' + key, sync);
    row.connect('notify::selected', () => {
        if (row.selected < values.length)
            settings.set_string(key, values[row.selected]);
    });
    return row;
}

function settingEntry(group, settings, key, title, validate = () => true) {
    const row = new Adw.EntryRow({title, text: settings.get_string(key), show_apply_button: true});
    row.connect('apply', () => {
        const value = row.text.trim();
        if (validate(value)) {
            settings.set_string(key, value);
            row.text = value;
        }
    });
    group.add(row);
    return row;
}

function keyRows(window, group, {filename, variable, endpoint}) {
    const file = Gio.File.new_for_path(GLib.build_filenamev([
        GLib.get_home_dir(), '.config', 'voice-pill', filename,
    ]));
    const status = new Adw.ActionRow({title: 'API key'});
    const entry = new Adw.PasswordEntryRow({title: 'New API key', show_apply_button: true});
    function isSaved() {
        try {
            const saved = new TextDecoder().decode(file.load_contents(null)[1]).trim();
            return endpoint ? Boolean(saved && JSON.parse(saved).endpoint === endpoint()) : Boolean(saved);
        } catch {
            return false;
        }
    }
    function refresh() {
        const ready = !endpoint || Boolean(endpoint());
        status.subtitle = !ready ? 'Apply the endpoint URL first' :
            isSaved() ? 'API key saved' :
            GLib.getenv(variable) ? 'Using an environment key' :
            endpoint ? 'Optional if your endpoint accepts unauthenticated requests' : 'No API key set';
        entry.sensitive = ready;
    }
    entry.connect('apply', () => {
        const value = entry.text.trim();
        if (!value || (endpoint && !endpoint())) return;
        try {
            GLib.mkdir_with_parents(file.get_parent().get_path(), 0o700);
            const saved = endpoint ? JSON.stringify({endpoint: endpoint(), key: value}) : value;
            file.replace_contents(new TextEncoder().encode(saved), null, false,
                Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, null);
            entry.text = '';
            refresh();
        } catch {
            window.add_toast(new Adw.Toast({title: 'Could not save API key'}));
        }
    });
    group.add(status);
    group.add(entry);
    refresh();
    return refresh;
}

function addAudioSettings(page, settings) {
    const refresh = new Gtk.Button({icon_name: 'view-refresh-symbolic', tooltip_text: 'Refresh microphones',
        valign: Gtk.Align.CENTER, css_classes: ['flat']});
    const audio = new Adw.PreferencesGroup({title: 'Audio', header_suffix: refresh});
    page.add(audio);
    const microphone = new Adw.ComboRow({title: 'Microphone'});
    const mute = new Adw.SwitchRow({title: 'Mute playback while recording',
        subtitle: 'Restore the previous playback state when recording stops'});
    audio.add(microphone);
    audio.add(mute);
    settings.bind('mute-playback', mute, 'active', Gio.SettingsBindFlags.DEFAULT);

    let names = [];
    let syncing = false;
    function showDevices(devices) {
        const saved = settings.get_string('microphone');
        const selected = devices.findIndex(device => device.name === saved);
        const available = selected !== -1 || !saved;
        const labels = ['System default', ...devices.map(device => device.label)];
        names = ['', ...devices.map(device => device.name)];
        if (!available) {
            names.push(saved);
            labels.push('Saved microphone (unavailable)');
        }
        syncing = true;
        microphone.model = Gtk.StringList.new(labels);
        microphone.selected = available ? selected + 1 : names.length - 1;
        syncing = false;
    }
    async function loadDevices() {
        refresh.sensitive = false;
        try {
            const process = Gio.Subprocess.new(['pw-dump'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            const stdout = await new Promise((resolve, reject) => {
                process.communicate_utf8_async(null, null, (source, result) => {
                    try {
                        const [, output] = source.communicate_utf8_finish(result);
                        if (!source.get_successful()) throw new Error('pw-dump failed');
                        resolve(output);
                    } catch (error) {
                        reject(error);
                    }
                });
            });
            const devices = JSON.parse(stdout)
                .filter(node => node.type === 'PipeWire:Interface:Node' &&
                    node.info?.props?.['media.class'] === 'Audio/Source')
                .map(node => {
                    const props = node.info.props;
                    const name = props['node.name'];
                    return {name, label: props['node.description'] || props['node.nick'] || name};
                })
                .filter(device => device.name && !device.name.endsWith('.monitor'))
                .sort((a, b) => a.label.localeCompare(b.label));
            showDevices(devices);
            microphone.subtitle = devices.length ? '' : 'No microphones found';
        } catch {
            microphone.subtitle = 'Microphones could not be listed';
        } finally {
            refresh.sensitive = true;
        }
    }
    showDevices([]);
    microphone.connect('notify::selected', () => {
        if (!syncing && microphone.selected < names.length)
            settings.set_string('microphone', names[microphone.selected]);
    });
    refresh.connect('clicked', loadDevices);
    loadDevices();
}

export default class VoicePillPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({title: 'Dictation', icon_name: 'audio-input-microphone-symbolic'});
        window.add(page);
        addAudioSettings(page, settings);
        const transcription = new Adw.PreferencesGroup({title: 'Transcription'});
        page.add(transcription);
        const provider = choiceRow(transcription, settings, 'transcription-provider', 'Transcription provider',
            ['chatgpt', 'openrouter', 'custom'], ['ChatGPT (Codex sign-in)', 'OpenRouter', 'Custom endpoint']);
        const transcriptionModel = choiceRow(transcription, settings, 'openrouter-transcription-model',
            'OpenRouter transcription model',
            ['google/gemini-3.5-transcribe', flashLite, 'openai/whisper-large-v3-turbo', 'other'],
            ['Gemini 3.5 Transcribe', 'Gemini 3.5 Flash-Lite', 'Whisper Large v3 Turbo', 'Other speech-to-text model']);
        const customModelId = settingEntry(transcription, settings, 'openrouter-other-model', 'OpenRouter model ID');

        const custom = new Adw.PreferencesGroup({title: 'Custom endpoint',
            description: 'Use an OpenAI-compatible transcription URL over HTTPS or local HTTP.'});
        page.add(custom);
        const endpoint = () => settings.get_string('custom-transcription-url');
        settingEntry(custom, settings, 'custom-transcription-url', 'Full transcription URL', value => {
            if (!value) return true;
            try {
                const uri = GLib.Uri.parse(value, GLib.UriFlags.NONE);
                const loopback = ['localhost', '127.0.0.1', '::1'].includes(uri.get_host());
                if (uri.get_host() && uri.get_userinfo() === null && uri.get_query() === null &&
                    uri.get_fragment() === null && !/[\s\\]/.test(value) &&
                    (uri.get_scheme() === 'https' || (loopback && uri.get_scheme() === 'http')))
                    return true;
            } catch {
                // Invalid URLs use the same feedback as unsupported schemes.
            }
            window.add_toast(new Adw.Toast({title: 'Enter an HTTPS URL or a local HTTP URL'}));
            return false;
        });
        settingEntry(custom, settings, 'custom-transcription-model', 'Model name');
        const refreshCustomKey = keyRows(window, custom, {
            filename: 'custom-transcription-api-key', variable: 'VOICE_PILL_CUSTOM_API_KEY', endpoint,
        });
        settings.connect('changed::custom-transcription-url', refreshCustomKey);

        const openrouter = new Adw.PreferencesGroup({title: 'OpenRouter'});
        page.add(openrouter);
        keyRows(window, openrouter, {filename: 'openrouter-api-key', variable: 'OPENROUTER_API_KEY'});

        const cleanup = new Adw.PreferencesGroup({title: 'Transcript cleanup'});
        page.add(cleanup);
        const enabled = new Adw.SwitchRow({title: 'Clean up transcripts',
            subtitle: 'Remove fillers, apply spoken corrections, and format lists'});
        cleanup.add(enabled);
        settings.bind('cleanup-enabled', enabled, 'active', Gio.SettingsBindFlags.DEFAULT);
        const model = choiceRow(cleanup, settings, 'cleanup-model', 'Cleanup model',
            [flashLite, 'google/gemini-3.1-flash-lite'], ['Gemini 3.5 Flash-Lite', 'Gemini 3.1 Flash-Lite']);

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

        function updateOptions() {
            const selected = settings.get_string('transcription-provider');
            const usesOpenRouter = selected === 'openrouter';
            const selectedModel = settings.get_string('openrouter-transcription-model');
            const inlineCleanup = usesOpenRouter && selectedModel === flashLite;
            const separateCleanup = enabled.active && !inlineCleanup;
            provider.subtitle = {
                chatgpt: 'Sends microphone audio to ChatGPT',
                openrouter: 'Sends microphone audio to OpenRouter',
                custom: 'Sends microphone audio to your endpoint',
            }[selected];
            transcriptionModel.visible = usesOpenRouter;
            customModelId.visible = usesOpenRouter && selectedModel === 'other';
            custom.visible = selected === 'custom';
            openrouter.visible = usesOpenRouter || separateCleanup;
            openrouter.description = usesOpenRouter ? 'The same API key works for transcription and cleanup.' :
                'Optional for cleanup. OpenRouter receives the transcript.';
            cleanup.description = inlineCleanup ? 'Gemini applies the editing instructions during transcription.' :
                'When enabled, OpenRouter edits the transcript before paste.';
            model.visible = separateCleanup;
            instructions.visible = enabled.active;
        }
        settings.connect('changed::transcription-provider', updateOptions);
        settings.connect('changed::openrouter-transcription-model', updateOptions);
        enabled.connect('notify::active', updateOptions);
        updateOptions();

    }
}
