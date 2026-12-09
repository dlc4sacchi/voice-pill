import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

Gio.resources_register(Gio.Resource.load('/usr/share/gnome-shell/org.gnome.Shell.Extensions.src.gresource'));
Adw.init();

const dir = Gio.File.new_for_path(ARGV[0]);
const read = file => new TextDecoder().decode(file.load_contents(null)[1]);
const metadata = JSON.parse(read(dir.get_child('metadata.json')));
const {default: Preferences} = await import(dir.get_child('prefs.js').get_uri());
const prefs = new Preferences({...metadata, dir, path: dir.get_path()});
const window = new Adw.PreferencesWindow();
prefs.fillPreferencesWindow(window);
const settings = prefs.getSettings();

function find(widget, property, value) {
    if (widget[property] === value)
        return widget;
    for (let child = widget.get_first_child(); child; child = child.get_next_sibling()) {
        const match = find(child, property, value);
        if (match) return match;
    }
    return null;
}

function control(title, inside = window.get_visible_page()) {
    const row = find(inside, 'title', title);
    if (!row) throw new Error('Missing control: ' + title);
    return row;
}

function assert(condition, description) {
    if (!condition) throw new Error(description);
}

function apply(row, text) {
    row.text = text;
    row.emit('apply');
}

const provider = control('Transcription provider');
const routerModel = control('OpenRouter transcription model');
const otherModel = control('OpenRouter model ID');
const custom = control('Custom endpoint');
const openrouter = control('OpenRouter');
const instructions = control('Editing instructions');
const enabled = control('Clean up transcripts');
const microphone = control('Microphone');
const mutePlayback = control('Mute playback while recording');
assert(microphone.selected === 0 && !mutePlayback.active, 'Audio defaults');
for (let retry = 0; microphone.model.get_n_items() < 2 && retry < 50; retry++) {
    await new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        resolve();
        return GLib.SOURCE_REMOVE;
    }));
}
const microphones = Array.from({length: microphone.model.get_n_items()},
    (_, index) => microphone.model.get_string(index));
const micIndex = microphones.findIndex(label => label === 'VoicePillHeadlessMicrophone' ||
    label.includes('voice_pill_test_mic'));
assert(micIndex > 0, 'Private PipeWire microphone found among ' + microphones.join(', '));
microphone.selected = micIndex;
assert(settings.get_string('microphone') === 'voice_pill_test_mic', 'Microphone selection persisted');
mutePlayback.active = true;
assert(settings.get_boolean('mute-playback'), 'Playback mute enabled');
assert(provider.selected === 0 && !routerModel.visible, 'Default ChatGPT selection');
assert(enabled.active && instructions.visible, 'Cleanup enabled by default');
enabled.active = false;
assert(!settings.get_boolean('cleanup-enabled') && !openrouter.visible && !instructions.visible, 'Cleanup disabled');

provider.selected = 1;
assert(settings.get_string('transcription-provider') === 'openrouter', 'OpenRouter saved');
assert(openrouter.visible && routerModel.visible && !custom.visible, 'OpenRouter fields visible');
assert(routerModel.selected === 0, 'Gemini Transcribe is the default');
apply(control('New API key', openrouter), 'fixture-router');
assert(control('API key', openrouter).subtitle === 'API key saved', 'OpenRouter key status');
routerModel.selected = 1;
enabled.active = true;
assert(instructions.visible && !control('Cleanup model').visible, 'Flash-Lite applies instructions in one request');
routerModel.selected = 2;
assert(control('Cleanup model').visible, 'Whisper can run a separate cleanup pass');
routerModel.selected = 3;
assert(otherModel.visible, 'Other OpenRouter model input is visible');
apply(otherModel, 'example/my-model');
assert(settings.get_string('openrouter-other-model') === 'example/my-model', 'Other OpenRouter model saved');

provider.selected = 2;
assert(custom.visible && !routerModel.visible && !otherModel.visible, 'Custom fields visible');
const url = control('Full transcription URL', custom);
const customKey = control('New API key', custom);
assert(!customKey.sensitive, 'Custom key requires an applied URL');
apply(url, 'http://example.test/v1/audio/transcriptions');
assert(!settings.get_string('custom-transcription-url'), 'Remote cleartext URL rejected');
const local = 'http://127.0.0.1:1234/v1/audio/transcriptions';
apply(url, local);
apply(control('Model name', custom), 'my-local-model');
apply(customKey, 'fixture-custom');
assert(settings.get_string('custom-transcription-url') === local, 'Local URL saved');
assert(settings.get_string('custom-transcription-model') === 'my-local-model', 'Custom model saved');

const config = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_home_dir(), '.config', 'voice-pill']));
const routerFile = config.get_child('openrouter-api-key');
const customFile = config.get_child('custom-transcription-api-key');
assert(read(routerFile) === 'fixture-router', 'OpenRouter saved key reused');
const stored = JSON.parse(read(customFile));
assert(stored.endpoint === local && stored.key === 'fixture-custom', 'Custom key is scoped to the endpoint');
for (const file of [routerFile, customFile]) {
    const mode = file.query_info('unix::mode', Gio.FileQueryInfoFlags.NONE, null).get_attribute_uint32('unix::mode');
    assert((mode & 0o077) === 0, 'API key file is private');
}

apply(url, 'https://example.test/v1/audio/transcriptions');
assert(control('API key', custom).subtitle !== 'API key saved', 'Changing URLs detaches the old key');
enabled.active = false;
assert(!instructions.visible, 'Cleanup off hides instructions across providers');
window.close();
Gio.Settings.sync();
print('PASS Native preferences persist providers, microphones, playback mute and private keys.');
