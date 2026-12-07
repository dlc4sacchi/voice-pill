# Voice Pill

Push-to-talk dictation for **GNOME Shell 51 on Wayland**. Click a text field, hold **Home** while speaking, and release to transcribe and paste. A small pill above the bottom edge of the screen shows your microphone level while your app keeps keyboard focus.

![Voice Pill moves from a live waveform through transcription and cleanup to paste confirmation](docs/media/dictation.gif)

[Watch the close-up at 60 fps (MP4, 9 seconds)](docs/media/dictation.mp4). The demo uses a repeatable speech envelope in a real GNOME Shell session.

## Install

You need GNOME Shell 51, PipeWire with `pw-record`, Python 3, and a working Codex CLI signed in with ChatGPT. Voice Pill reads the file-based ChatGPT credentials used by Codex and invokes the CLI when the token needs refreshing.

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

## Transcript cleanup

Open **GNOME Extensions → Voice Pill → Settings** or run `gnome-extensions prefs voice-pill@local`. Enter an OpenRouter key, apply it, and choose a model. The default is **Gemini 3.5 Flash-Lite**. You can switch to Gemini 3.1 Flash-Lite, edit the instructions, restore the defaults, or turn cleanup off. Changes apply on the next dictation.

The [default prompt](cleanup-prompt.txt) preserves the speaker’s language, negations, and intent. For example, “make it forty-two, sorry, twenty-four” becomes “Make it 24.” A contrast such as “42, not 24” keeps both numbers. When cleanup fails or exceeds six seconds, Voice Pill delivers the original transcript.

## Where the data goes

- PipeWire supplies mono, 16 kHz audio to a one-shot Python helper. The helper buffers audio in memory and sends the WAV to ChatGPT for transcription after capture stops.
- With cleanup enabled and a key available, OpenRouter receives the transcript and cleanup instructions. The request excludes microphone audio, surrounding editor text, and clipboard contents.
- The settings page saves the OpenRouter key outside the checkout at `~/.config/voice-pill/openrouter-api-key` with user-only permissions. The helper also accepts `OPENROUTER_API_KEY` when no saved key exists. Removing the extension leaves the saved key in your config directory.
- Transcription uses ChatGPT’s web backend through the existing Codex login. Compatibility depends on that endpoint and the Codex credential format.

## Development

The Shell UI uses GJS, St, and Clutter. The helper uses the Python standard library. The same renderer powers the extension and the recording fixture. See the [state and motion specification](MOTION.md).

| Command | Purpose |
| --- | --- |
| `python3 -B tools/test-helper.py -v` | Run offline tests for capture, auth errors, cleanup, fallback, and cancellation. |
| `./tools/test-extension.sh` | Hold and release Home in an isolated GNOME Shell and verify paste into a GTK text field using a fixture helper. |
| `./tools/try-window.sh` | Open a visible nested GNOME desktop with a text field and the real backend. |
| `./tools/record-prototype.sh /tmp/voice-pill.mp4` | Record the UI with fixture audio levels and state changes. |

The desktop tests use GNOME Shell, its extensions CLI, and Python GTK 4 bindings. Recording also requires WirePlumber, the GStreamer PipeWire and x264 plugins, and FFmpeg.

Voice Pill’s Codex-authenticated transcription path was informed by [GPT Voice](https://github.com/entropyconquers/gpt-voice).
