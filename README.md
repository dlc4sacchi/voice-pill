# Voice Pill

Push-to-talk dictation for **GNOME Shell 51 on Wayland**. Click a text field, hold **Home** while speaking, and release to transcribe and paste. A small pill above the bottom edge of the screen shows your microphone level while your app keeps keyboard focus.

![Voice Pill moves from a live waveform through transcription and cleanup to paste confirmation](docs/media/dictation.gif)

[Watch the close-up at 60 fps (MP4, 9 seconds)](docs/media/dictation.mp4). The demo uses a repeatable speech envelope in a real GNOME Shell session.

## Install

You need GNOME Shell 51, PipeWire with `pw-record`, Python 3, and a transcription provider.

1. Download `voice-pill@local.shell-extension.zip` from the [latest release](https://github.com/dlc4sacchi/voice-pill/releases/latest).
2. In the directory containing the ZIP, run:

   ```sh
   gnome-extensions install ./voice-pill@local.shell-extension.zip
   ```

3. Sign out and back in so GNOME discovers the extension. Then enable it:

   ```sh
   gnome-extensions enable voice-pill@local
   ```

To install from a checkout, run `./tools/install.sh` in place of step 2. To remove Voice Pill, run `gnome-extensions uninstall voice-pill@local`.

## Audio settings

Open **Voice Pill → Settings → Audio** to choose a **Microphone**. **System default** follows GNOME’s selected input. You can refresh the list after connecting a device. Voice Pill remembers your selection and shows a microphone error if that device is disconnected.

Enable **Mute playback while recording** to silence GNOME’s current default output while the microphone is recording. Voice Pill restores playback on release or cancellation, before the transcript is ready. This preserves the output volume and leaves an already muted output muted.

## Dictate

| Action | Result |
| --- | --- |
| Hold **Home** | Opens the microphone. Nine bars follow your voice and settle into dots in silence. |
| Release **Home** | Stops recording, transcribes, optionally cleans the text, and sends the paste shortcut. |
| Press **Super + Alt + Escape** | Cancels recording or a pending result. |
| Change windows before delivery | Leaves the transcript on the clipboard for manual paste. |

Voice Pill uses the plain Home key globally while enabled. A successful dictation replaces your clipboard text. **Paste sent** confirms that the extension sent the shortcut. **Copied** means you can paste the transcript yourself. The helper exits after each dictation, and a recording is limited to five minutes.

| Listening | Transcribing | Optional cleanup |
| :---: | :---: | :---: |
| ![Coral microphone with a nine-bar waveform](docs/media/listening.png) | ![Transcribing status in the native pill](docs/media/transcribing.png) | ![Cleaning up status in the native pill](docs/media/cleaning.png) |

## Transcription and cleanup

Open **GNOME Extensions → Voice Pill → Settings** or run `gnome-extensions prefs voice-pill@local`. Choose a **Transcription provider**.

- **ChatGPT (Codex sign-in)** is the default. Sign in to the Codex CLI with ChatGPT to use it.
- **OpenRouter** reuses the key saved for cleanup. Choose Gemini 3.5 Transcribe, Gemini 3.5 Flash-Lite, Whisper Large v3 Turbo, or enter another OpenRouter speech-to-text model ID.
- **Custom endpoint** accepts a full OpenAI-compatible transcription URL and a model name. Use HTTPS for remote endpoints or HTTP on localhost. The endpoint must accept multipart WAV audio and return JSON with a `text` field. An optional Bearer key is saved separately for that URL.

Turn off **Clean up transcripts** for direct transcription. With Gemini 3.5 Flash-Lite selected for OpenRouter transcription, the same request applies the editing instructions when cleanup is on. Other transcription models can send their transcript to OpenRouter for a separate cleanup pass. If that pass fails or exceeds six seconds, Voice Pill delivers the original transcript. Changes apply on the next dictation.

The [default prompt](cleanup-prompt.txt) asks Gemini to preserve the speaker’s language, negations, and intent. For example, “make it forty-two, sorry, twenty-four” becomes “Make it 24.” A contrast such as “42, not 24” keeps both numbers. You can edit or restore the instructions in Settings.

## Where the data goes

- PipeWire supplies mono, 16 kHz audio to a one-shot Python helper. The helper buffers audio in memory and sends the WAV to the selected provider after capture stops.
- OpenRouter receives audio when selected as the transcription provider. For a separate cleanup pass it receives the transcript and editing instructions. Dictation never sends surrounding editor text or clipboard contents.
- Settings saves keys in user-only files under `~/.config/voice-pill/`. The helper also supports `OPENROUTER_API_KEY` and `VOICE_PILL_CUSTOM_API_KEY` as environment variables. Removing the extension leaves the saved keys in your config directory.
- The ChatGPT option uses ChatGPT’s web backend through the existing Codex login. Compatibility depends on that endpoint and the Codex credential format.

## Development

The Shell UI uses GJS, St, and Clutter. The helper uses the Python standard library. The same renderer powers the extension and the recording fixture. See the [state and motion specification](MOTION.md).

| Command | Purpose |
| --- | --- |
| `python3 -B tools/test-helper.py -v` | Run offline tests for capture, provider routing, auth errors, cleanup, fallback, and cancellation. |
| `./tools/test-extension.sh` | Test native settings, the Home shortcut, and paste in an isolated headless GNOME Shell. |
| `./tools/try-window.sh` | Open a visible nested GNOME desktop with a text field and the real backend. |
| `./tools/record-prototype.sh /tmp/voice-pill.mp4` | Record the UI with fixture audio levels and state changes. |

The desktop tests use GNOME Shell, its extensions CLI, Python GTK 4 bindings, and an isolated PipeWire session with WirePlumber, PipeWire Pulse, and `pactl`. Recording the UI also requires the GStreamer PipeWire and x264 plugins and FFmpeg.

Voice Pill’s Codex-authenticated transcription path was informed by [GPT Voice](https://github.com/entropyconquers/gpt-voice).

## License

[MIT](LICENSE)
