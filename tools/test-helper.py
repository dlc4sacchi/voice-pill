#!/usr/bin/env python3
"""Exercise the one-shot helper offline using a fake recorder and upload."""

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
import os
import struct
import time

while True:
    os.write(1, struct.pack("<h", 1000) * 640)
    time.sleep(0.04)
"""
RUNNER = """\
import io
import os
from pathlib import Path
import sys
import time
import wave
import helper

def upload(request):
    if sys.argv[1] in ("cancel", "eof"):
        (Path(os.environ["CODEX_HOME"]) / "uploading").touch()
        time.sleep(30)
    assert request.headers["Authorization"] == "Bearer fixture-token"
    audio = request.data.split(b"\\r\\n\\r\\n", 1)[1]
    with wave.open(io.BytesIO(audio)) as wav:
        assert wav.getframerate() == 16000
        assert wav.getnchannels() == 1
        assert wav.getsampwidth() == 2
        assert wav.getnframes() >= 640
    return 200, "Fixture transcript."

def cleanup(text, key):
    assert key == "fixture-cleanup" and text == "Fixture transcript."
    if sys.argv[1] == "cleanup-fallback":
        raise helper.Failure("network")
    return "1. Fixture item."

helper.gemini_cleanup = cleanup
helper.upload = upload
sys.exit(helper.main())
"""


class HelperTests(unittest.TestCase):
    def run_helper(self, mode):
        with tempfile.TemporaryDirectory() as directory:
            fixture = Path(directory)
            recorder = fixture / "pw-record"
            recorder.write_text(f"#!{sys.executable}\n{RECORDER}")
            recorder.chmod(0o700)
            auth = {"auth_mode": "chatgpt", "tokens": {
                "access_token": "fixture-token", "account_id": "fixture-account",
            }}
            (fixture / "auth.json").write_text(json.dumps({} if mode == "error" else auth))
            with subprocess.Popen(
                [sys.executable, "-B", "-c", RUNNER, mode], cwd=PROJECT,
                env={**os.environ, "HOME": directory, "PATH": directory, "CODEX_HOME": directory, "OPENROUTER_API_KEY": "fixture-cleanup" if mode.startswith("cleanup") else ""},
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                bufsize=0,
            ) as child:
                def event():
                    self.assertTrue(select.select([child.stdout], [], [], 5)[0], "event timed out")
                    line = child.stdout.readline()
                    self.assertTrue(line, "helper exited before emitting an event")
                    return json.loads(line)

                try:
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

                    self.assertEqual(child.wait(timeout=5), 1 if mode == "error" else 0)
                    self.assertEqual(child.stderr.read(), b"")
                    return [json.loads(line) for line in child.stdout.read().splitlines()]
                finally:
                    if child.poll() is None:
                        child.kill()
                        child.wait()

    def test_result(self):
        self.assertEqual(self.run_helper("result"), [{"type": "result", "text": "Fixture transcript."}])

    def test_cleanup(self):
        for mode, expected in [("cleanup", "1. Fixture item."), ("cleanup-fallback", "Fixture transcript.")]:
            with self.subTest(mode=mode):
                self.assertEqual(self.run_helper(mode), [
                    {"type": "cleaning"}, {"type": "result", "text": expected},
                ])

    def test_auth_error(self):
        self.assertEqual(self.run_helper("error"), [{"type": "error", "code": "auth"}])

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
