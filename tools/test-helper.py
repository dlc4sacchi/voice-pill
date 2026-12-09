#!/usr/bin/env python3
"""Exercise the one-shot helper offline using a fake recorder and provider responses."""

import json
import os
from pathlib import Path
import select
import subprocess
import sys
import tempfile
import time
import unittest


PROJECT = Path(__file__).resolve().parents[1]
RECORDER = """\
import json
import os
import struct
import sys
import time

target = os.environ.get("VOICE_PILL_MICROPHONE")
options = dict(argument.split("=", 1) for argument in sys.argv[1:] if "=" in argument)
if target:
    assert options["--target"] == target
    assert json.loads(options["--properties"])["node.dont-fallback"] is True
else:
    assert "--target" not in options and "--target" not in sys.argv

while True:
    os.write(1, struct.pack("<h", 1000) * 640)
    time.sleep(0.04)
"""
RUNNER = """\
import base64
import io
import json
import os
from pathlib import Path
import sys
import time
import wave
import helper

mode = sys.argv[1]

def check_audio(audio):
    with wave.open(io.BytesIO(audio)) as wav:
        assert wav.getframerate() == 16000
        assert wav.getnchannels() == 1
        assert wav.getsampwidth() == 2
        assert wav.getnframes() >= 640

def upload(request):
    assert not mode.startswith(("router-", "custom-"))
    if mode in ("cancel", "eof"):
        (Path(os.environ["CODEX_HOME"]) / "uploading").touch()
        time.sleep(30)
    assert request.headers["Authorization"] == "Bearer fixture-token"
    check_audio(request.data.split(b"\\r\\n\\r\\n", 1)[1])
    return 200, "Fixture transcript."

def cleanup(text, key):
    if mode == "router-separate-cleanup":
        assert key == "fixture-router-saved" and text == "Router transcript."
    else:
        assert mode.startswith("cleanup") and key == "fixture-cleanup" and text == "Fixture transcript."
    if mode == "cleanup-fallback":
        raise helper.Failure("network")
    return "1. Fixture item."

def request_json(request, timeout):
    assert timeout == helper.DICTATION_TIMEOUT
    if mode.startswith("custom-"):
        assert request.full_url == os.environ["VOICE_PILL_CUSTOM_URL"]
        expected_key = "Bearer fixture-custom" if mode == "custom-match" else None
        assert request.get_header("Authorization") == expected_key
        boundary = request.get_header("Content-type").partition("boundary=")[2].encode()
        parts = request.data.split(b"--" + boundary)
        assert b'name="file"; filename="dictation.wav"' in parts[1]
        check_audio(parts[1].split(b"\\r\\n\\r\\n", 1)[1])
        assert b'name="model"\\r\\n\\r\\nfixture-model\\r\\n' in parts[2]
        assert b'name="response_format"\\r\\n\\r\\njson\\r\\n' in parts[3]
        return 200, {"text": " Custom transcript. "}

    assert request.get_header("Authorization") == "Bearer fixture-router-saved"
    payload = json.loads(request.data)
    if mode.startswith("router-flash-"):
        assert request.full_url == helper.OPENROUTER + "/chat/completions"
        assert payload["model"] == helper.CLEANUP_MODEL
        system, user = payload["messages"]
        assert system["role"] == "system" and user["role"] == "user"
        edit = mode == "router-flash-clean"
        assert ("Fixture editing rules." in system["content"]) == edit
        assert ("Preserve fillers" in system["content"]) != edit
        assert user["content"][0]["type"] == "input_audio"
        audio = user["content"][0]["input_audio"]
        result = {"choices": [{"finish_reason": "stop", "message": {"content": "Inline transcript."}}]}
    else:
        assert request.full_url == helper.OPENROUTER + "/audio/transcriptions"
        assert payload["model"] == "example/fixture-model:free"
        audio = payload["input_audio"]
        result = {"text": " Router transcript. "}
    assert audio["format"] == "wav"
    check_audio(base64.b64decode(audio["data"], validate=True))
    if mode == "router-credit":
        return 402, None
    if mode == "router-limit":
        return 429, None
    if mode == "router-empty":
        return 200, {"text": " "}
    return 200, result

helper.gemini_cleanup = cleanup
helper.upload = upload
if mode.startswith(("custom-", "router-")):
    helper.request_json = request_json
sys.exit(helper.main())
"""


class HelperTests(unittest.TestCase):
    def run_helper(self, mode, *, error=None, preflight=False):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory)
            recorder = fixture / "pw-record"
            recorder.write_text(f"#!{sys.executable}\n{RECORDER}")
            recorder.chmod(0o700)
            auth = {"auth_mode": "chatgpt", "tokens": {
                "access_token": "fixture-token", "account_id": "fixture-account",
            }}
            (fixture / "auth.json").write_text(json.dumps({} if mode == "error" else auth))
            provider = "chatgpt"
            custom_url = "http://127.0.0.1:1234/audio/transcriptions"
            config = fixture / ".config/voice-pill"
            config.mkdir(parents=True)
            if mode.startswith("router-"):
                provider = "openrouter"
                if mode != "router-missing-key":
                    (config / "openrouter-api-key").write_text("fixture-router-saved")
            elif mode.startswith("custom-"):
                provider = "custom"
                (config / "openrouter-api-key").write_text("fixture-router-saved")
                (config / "custom-transcription-api-key").write_text(json.dumps({
                    "endpoint": custom_url, "key": "fixture-custom",
                }))
                if mode == "custom-changed-url":
                    custom_url += "/different"
                elif mode == "custom-cleartext":
                    custom_url = "http://example.test/audio/transcriptions"
            cleanup = mode.startswith("cleanup") or mode in ("router-flash-clean", "router-separate-cleanup")
            model = "google/gemini-3.5-flash-lite" if mode.startswith("router-flash-") else "example/fixture-model:free"
            env = {
                **os.environ,
                "HOME": directory,
                "PATH": directory,
                "CODEX_HOME": directory,
                "OPENROUTER_API_KEY": "fixture-cleanup" if mode.startswith("cleanup") else "",
                "VOICE_PILL_PROVIDER": provider,
                "VOICE_PILL_CLEANUP": "1" if cleanup else "0",
                "VOICE_PILL_MICROPHONE": "fixture-microphone" if mode == "microphone" else "",
                "VOICE_PILL_TRANSCRIPTION_MODEL": model,
                "VOICE_PILL_CUSTOM_URL": custom_url,
                "VOICE_PILL_CUSTOM_MODEL": "fixture-model",
                "VOICE_PILL_CUSTOM_API_KEY": "",
                "VOICE_PILL_PROMPT": "Fixture editing rules.",
            }
            with subprocess.Popen(
                [sys.executable, "-B", "-c", RUNNER, mode], cwd=PROJECT,
                env=env,
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                bufsize=0,
            ) as child:
                def event():
                    self.assertTrue(select.select([child.stdout], [], [], 5)[0], "event timed out")
                    line = child.stdout.readline()
                    self.assertTrue(line, "helper exited before emitting an event")
                    return json.loads(line)

                try:
                    if preflight:
                        self.assertEqual(event(), {"type": "error", "code": error})
                        self.assertEqual(child.wait(timeout=5), 1)
                        self.assertEqual(child.stdout.read(), b"")
                        self.assertEqual(child.stderr.read(), b"")
                        return
                    self.assertEqual(event(), {"type": "ready"})
                    self.assertEqual(event(), {"type": "level", "level": 0.588})
                    child.stdin.write(b"stop\n")
                    while (next_event := event())["type"] == "level":
                        pass
                    self.assertEqual(next_event, {"type": "transcribing"})
                    if mode in ("cancel", "eof"):
                        deadline = time.monotonic() + 5
                        while not (fixture / "uploading").exists():
                            self.assertLess(time.monotonic(), deadline, "upload did not start")
                            time.sleep(0.01)
                    if mode == "cancel":
                        child.stdin.write(b"cancel\n")
                    elif mode == "eof":
                        child.stdin.close()

                    self.assertEqual(child.wait(timeout=5), 1 if error else 0)
                    self.assertEqual(child.stderr.read(), b"")
                    return [json.loads(line) for line in child.stdout.read().splitlines()]
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait()

    def test_result(self):
        self.assertEqual(self.run_helper("result"), [{"type": "result", "text": "Fixture transcript."}])

    def test_microphone_selection(self):
        self.assertEqual(self.run_helper("microphone"), [{"type": "result", "text": "Fixture transcript."}])

    def test_cleanup(self):
        for mode, expected in [("cleanup", "1. Fixture item."), ("cleanup-fallback", "Fixture transcript.")]:
            with self.subTest(mode=mode):
                self.assertEqual(self.run_helper(mode), [
                    {"type": "cleaning"}, {"type": "result", "text": expected},
                ])

    def test_auth_error(self):
        self.assertEqual(self.run_helper("error", error="auth"), [{"type": "error", "code": "auth"}])

    def test_openrouter_transcription(self):
        for mode, text in (
            ("router-raw", "Router transcript."),
            ("router-flash-clean", "Inline transcript."),
            ("router-flash-raw", "Inline transcript."),
        ):
            with self.subTest(mode=mode):
                self.assertEqual(self.run_helper(mode), [{"type": "result", "text": text}])
        self.assertEqual(self.run_helper("router-separate-cleanup"), [
            {"type": "cleaning"}, {"type": "result", "text": "1. Fixture item."},
        ])

    def test_openrouter_errors(self):
        for mode, error in (
            ("router-credit", "openrouter-credit"), ("router-limit", "rate-limit"),
            ("router-empty", "empty"),
        ):
            with self.subTest(mode=mode):
                self.assertEqual(self.run_helper(mode, error=error), [{"type": "error", "code": error}])
        self.run_helper("router-missing-key", error="openrouter-auth", preflight=True)

    def test_custom_endpoint(self):
        for mode in ("custom-match", "custom-changed-url"):
            with self.subTest(mode=mode):
                self.assertEqual(self.run_helper(mode), [{"type": "result", "text": "Custom transcript."}])
        self.run_helper("custom-cleartext", error="custom-config", preflight=True)

    def test_upload_cancellation(self):
        for mode in ("cancel", "eof"):
            with self.subTest(mode=mode):
                self.assertEqual(self.run_helper(mode), [])

    def test_meter_bounds(self):
        sys.path.insert(0, str(PROJECT))
        self.addCleanup(sys.path.pop, 0)
        import helper

        self.assertEqual(helper.measure(b"\x00\x00" * 640), 0)
        self.assertEqual(helper.measure(b"\xff\x7f" * 640), 1)


if __name__ == "__main__":
    unittest.main()
