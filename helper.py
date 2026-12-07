#!/usr/bin/env python3
"""One-shot PipeWire recording and Codex-authenticated transcription."""

import array
import base64
import io
import json
import math
import os
from pathlib import Path
import queue
import selectors
import signal
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid
import wave


ENDPOINT = "https://chatgpt.com/backend-api/transcribe"
RATE = 16000
MAX_SECONDS = 300
MAX_JSON = 1024 * 1024


class Failure(Exception):
    pass


class Cancelled(Exception):
    pass


def emit(event, **fields):
    print(json.dumps({"type": event, **fields}), flush=True)


class Control:
    def __init__(self):
        self.stopped = threading.Event()
        self.cancelled = threading.Event()
        threading.Thread(target=self.read, daemon=True).start()

    def read(self):
        pending = b""
        try:
            while chunk := os.read(0, 64):
                lines = (pending + chunk).split(b"\n")
                pending = lines.pop()
                for line in lines:
                    if line.strip() == b"cancel":
                        return
                    if line.strip() == b"stop":
                        self.stopped.set()
                if len(pending) > 64:
                    return
        except OSError:
            pass
        finally:
            self.cancelled.set()

    def check(self):
        if self.cancelled.is_set():
            raise Cancelled


def executable(name, extra=()):
    for directory in (*extra, *os.get_exec_path()):
        if os.path.isabs(directory):
            candidate = os.path.join(directory, name)
            if os.path.isfile(candidate) and os.access(candidate, os.X_OK):
                return candidate
    return None


def end_child(child):
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def measure(chunk):
    samples = array.array("h")
    samples.frombytes(chunk[:len(chunk) // 2 * 2])
    if sys.byteorder != "little":
        samples.byteswap()
    if not samples:
        return 0
    rms = math.sqrt(sum(sample * sample for sample in samples) / len(samples))
    decibels = 20 * math.log10(max(1, rms) / 32768)
    return round(max(0, min(1, (decibels + 55) / 42)), 3)


def capture(control):
    command = executable("pw-record")
    if command is None:
        raise Failure("microphone")

    pcm = bytearray()
    last_level = 0
    limit = RATE * 2 * MAX_SECONDS
    try:
        with subprocess.Popen(
            [command, "--raw", "--rate", str(RATE), "--channels", "1",
             "--format", "s16", "--latency", "40ms", "--media-role", "Communication", "-"],
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        ) as child, selectors.DefaultSelector() as selector:
            try:
                selector.register(child.stdout, selectors.EVENT_READ)
                last_data = time.monotonic()
                deadline = last_data + MAX_SECONDS
                while (not control.stopped.is_set() and len(pcm) < limit
                       and time.monotonic() < deadline):
                    control.check()
                    now = time.monotonic()
                    if not selector.select(0.05):
                        if now - last_data > 5:
                            raise Failure("microphone")
                        continue
                    chunk = os.read(child.stdout.fileno(), min(8192, limit - len(pcm)))
                    if not chunk:
                        if control.stopped.is_set():
                            break
                        raise Failure("microphone")
                    if not pcm:
                        emit("ready")
                    pcm.extend(chunk)
                    last_data = now
                    if now - last_level >= 0.05:
                        emit("level", level=measure(chunk))
                        last_level = now
            finally:
                end_child(child)
    except OSError as error:
        raise Failure("microphone") from error

    control.check()
    if len(pcm) % 2:
        pcm.pop()
    if not pcm:
        raise Failure("empty")
    with io.BytesIO() as data:
        with wave.open(data, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(RATE)
            wav.writeframes(pcm)
        return data.getvalue()


def jwt_claims(token):
    try:
        _, payload, _ = token.split(".")
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        return claims if isinstance(claims, dict) else {}
    except (ValueError, UnicodeError, RecursionError):
        return {}


def credential(token, account):
    for value in (token, account):
        if (not isinstance(value, str) or not value or len(value) > 32768
                or any(not 33 <= ord(character) <= 126 for character in value)):
            raise Failure("auth")
    return token, account


def load_credentials():
    path = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex") / "auth.json"
    try:
        with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                raise Failure("auth")
            encoded = source.read(MAX_JSON + 1)
        if len(encoded) > MAX_JSON:
            raise Failure("auth")
        auth = json.loads(encoded)
        if auth["auth_mode"] != "chatgpt":
            raise Failure("auth")
        return credential(auth["tokens"]["access_token"], auth["tokens"]["account_id"])
    except (OSError, KeyError, TypeError, ValueError, RecursionError) as error:
        raise Failure("auth") from error


def refresh(control):
    control.check()
    command = executable("codex", ("/usr/local/bin", str(Path.home() / ".local/bin")))
    if command is None:
        raise Failure("auth")
    try:
        with subprocess.Popen(
            [command, "app-server", "--stdio"], cwd=Path.home(),
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        ) as child, selectors.DefaultSelector() as selector:
            try:
                return refresh_session(child, selector, control)
            finally:
                end_child(child)
    except (OSError, ValueError, AttributeError, RecursionError) as error:
        raise Failure("auth") from error


def refresh_session(child, selector, control):
    def send(message):
        child.stdin.write(json.dumps(message).encode() + b"\n")
        child.stdin.flush()

    selector.register(child.stdout, selectors.EVENT_READ)
    deadline = time.monotonic() + 30
    send({"id": 1, "method": "initialize", "params": {
        "clientInfo": {"name": "codex_dictation", "version": "0.1.0"},
        "capabilities": {"experimentalApi": True},
    }})
    pending = b""
    requested = False
    while time.monotonic() < deadline:
        control.check()
        if not selector.select(0.05):
            continue
        chunk = os.read(child.stdout.fileno(), 8192)
        if not chunk or len(pending) + len(chunk) > MAX_JSON:
            break
        lines = (pending + chunk).split(b"\n")
        pending = lines.pop()
        for line in lines:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            if not isinstance(message, dict):
                continue
            if message.get("id") == 1 and not requested:
                if message.get("error") is not None:
                    raise Failure("auth")
                send({"method": "initialized"})
                send({"id": 2, "method": "getAuthStatus", "params": {
                    "includeToken": True, "refreshToken": True,
                }})
                requested = True
            elif message.get("id") == 2 and requested:
                if message.get("error") is not None:
                    raise Failure("auth")
                result = message.get("result")
                if not isinstance(result, dict) or result.get("authMethod") != "chatgpt":
                    raise Failure("auth")
                token = result.get("authToken")
                if not isinstance(token, str):
                    raise Failure("auth")
                claims = jwt_claims(token)
                auth = claims.get("https://api.openai.com/auth", {})
                return credential(token, auth.get("chatgpt_account_id"))
    raise Failure("auth")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        return None


def upload(request):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        with opener.open(request, timeout=90) as response:
            if response.status != 200:
                return response.status, None
            body = response.read(MAX_JSON + 1)
    except urllib.error.HTTPError as error:
        error.close()
        return error.code, None
    except (OSError, urllib.error.URLError, TimeoutError) as error:
        raise Failure("network") from error

    if len(body) > MAX_JSON:
        raise Failure("service")
    try:
        result = json.loads(body)
    except (ValueError, RecursionError) as error:
        raise Failure("service") from error
    if not isinstance(result, dict) or not isinstance(result.get("text"), str):
        raise Failure("service")
    return 200, result["text"]


def await_response(operation, control, seconds):
    result = queue.Queue(maxsize=1)

    def work():
        try:
            result.put(operation())
        except Failure as error:
            result.put(error)
        except Exception:
            result.put(Failure("service"))

    # This one-shot process can exit even when a network socket is still blocked.
    control.check()
    threading.Thread(target=work, daemon=True).start()
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        control.check()
        try:
            value = result.get(timeout=0.05)
        except queue.Empty:
            continue
        control.check()
        if isinstance(value, Failure):
            raise value
        return value
    raise Failure("network")


CLEANUP_MODEL = "google/gemini-3.5-flash-lite"



def cleanup_key():
    try:
        key = (Path.home() / ".config/voice-pill/openrouter-api-key").read_text().strip()
    except (OSError, UnicodeError):
        key = os.getenv("OPENROUTER_API_KEY", "")
    return key.strip()


def gemini_cleanup(text, key):
    payload = {
        "model": os.getenv("VOICE_PILL_MODEL") or CLEANUP_MODEL,
        "messages": [
            {"role": "system", "content": os.getenv("VOICE_PILL_PROMPT") or Path(__file__).with_name("cleanup-prompt.txt").read_text().strip()},
            {"role": "user", "content": text},
        ],
        "reasoning": {"effort": "minimal", "exclude": True},
    }
    request = urllib.request.Request(
        "https://openrouter.ai/api/v1/chat/completions",
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=6) as response:
        body = response.read(MAX_JSON + 1)
    if len(body) > MAX_JSON:
        raise Failure("service")
    choice = json.loads(body)["choices"][0]
    if choice.get("finish_reason") != "stop":
        raise Failure("service")
    edited = choice["message"]["content"]
    if not isinstance(edited, str) or not edited.strip():
        raise Failure("empty")
    return edited.strip()


def clean_transcript(text, control):
    if os.getenv("VOICE_PILL_CLEANUP") == "0":
        return text
    key = cleanup_key()
    if not key:
        return text
    emit("cleaning")
    try:
        return await_response(lambda: gemini_cleanup(text, key), control, 6)
    except Failure:
        return text


def transcribe(audio, control):
    credentials = load_credentials()
    expires = jwt_claims(credentials[0]).get("exp")
    if type(expires) in (float, int) and expires < time.time() + 60:
        credentials = refresh(control)

    boundary = "----codex-dictation-" + str(uuid.uuid4())
    prefix = (f"--{boundary}\r\n"
              'Content-Disposition: form-data; name="file"; filename="dictation.wav"\r\n'
              "Content-Type: audio/wav\r\n\r\n").encode()
    body = prefix + audio + f"\r\n--{boundary}--\r\n".encode()

    def request(credentials):
        control.check()
        token, account = credentials
        http_request = urllib.request.Request(ENDPOINT, data=body, headers={
            "Authorization": f"Bearer {token}",
            "ChatGPT-Account-Id": account,
            "Content-Type": f"multipart/form-data; boundary={boundary}",
            "User-Agent": "GPTVoice",
            "originator": "codex_dictation",
        })
        return await_response(lambda: upload(http_request), control, 110)

    status, transcript = request(credentials)
    if status == 401:
        status, transcript = request(refresh(control))
    if status in (401, 403):
        raise Failure("auth")
    if status != 200:
        raise Failure("service")
    if not transcript.strip():
        raise Failure("empty")
    return transcript


def main():
    def cancel(*_):
        raise Cancelled

    signal.signal(signal.SIGTERM, cancel)
    signal.signal(signal.SIGINT, cancel)
    control = Control()
    try:
        control.check()
        audio = capture(control)
        control.check()
        emit("transcribing")
        result = transcribe(audio, control)
        control.check()
        result = clean_transcript(result, control)
        control.check()
        emit("result", text=result)
    except (Cancelled, BrokenPipeError):
        return 0
    except Failure as error:
        if not control.cancelled.is_set():
            emit("error", code=str(error))
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
