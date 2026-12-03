"""Enrollment scoring, request validation and HTTP contract, without models.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
"""

import asyncio
import base64
import io
import json
import runpy
import struct
import sys
import threading
import wave
from concurrent.futures import CancelledError as FutureCancelledError
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest
from starlette.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parents[1]))
import mock_server  # noqa: E402
from pipeline import session, voice_check  # noqa: E402
from pipeline.calls import BackendCalls, DevCalls, voice_check_secret  # noqa: E402
from pipeline.config import Settings  # noqa: E402
from pipeline.models import Models  # noqa: E402
from pipeline.parts import EngineInfo, Heard, Piece  # noqa: E402

SCRIPT = "SentinelScript carries a blue bag."
TRANSCRIPT = "SentinelTranscript carries a blue bag."
ERROR = "SentinelException after enrollment"
HEADERS = {"Authorization": "Bearer test-secret"}
URL = "/voice-check"


class WorkerPanic(BaseException):
    pass


WORKER_ERRORS = (StopIteration, asyncio.CancelledError, FutureCancelledError, WorkerPanic, GeneratorExit)


def make_wav(rate=16000, frames=16, channels=1, width=2):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setparams((channels, width, rate, 0, "NONE", "not compressed"))
        w.writeframes(bytes(frames * channels * width))
    return buf.getvalue()


WAV = make_wav()


def payload(wav=WAV, script=SCRIPT):
    return {"script": script, "audio_wav": base64.b64encode(wav).decode("ascii")}


def make_app(transcribe=lambda wav: Heard(TRANSCRIPT, True), *, secret="test-secret",
             settings=Settings(), calls=None):
    stt = SimpleNamespace(transcribe_wav=transcribe, model_name="fake-stt")
    tts = SimpleNamespace(info=EngineInfo("fake-tts", 24000, 1))
    models = Models(stt=stt, tts=tts, llm=None, new_segmenter=None)
    return session.create_app(models, calls, settings, voice_check_secret=secret), models


@pytest.fixture
def run_worker_job(monkeypatch):
    async def run(operation):
        loop = asyncio.get_running_loop()
        submit = loop.run_in_executor
        jobs = []

        def track(*args):
            job = submit(*args)
            jobs.append(job)
            return job

        with monkeypatch.context() as patch:
            patch.setattr(loop, "run_in_executor", track)
            task = asyncio.create_task(operation)
            try:
                done, _ = await asyncio.wait({task}, timeout=2)
                assert task in done, "worker operation did not complete"
                return task.result()
            finally:
                # A regression can leave an executor future pending indefinitely.
                for job in jobs:
                    job.cancel()
                if not task.done():
                    task.cancel()

    return run


@pytest.mark.parametrize("script, transcript, expected", [
    ("green leaves", "green leaves", 1),
    ("ＷE’RE on a well-lit street, Straße!", "were ON a well lit STREET strasse", 1),
    ("rock‘n’roll; blue—green", "rock'n'roll blue green", 1),
    ("one red leaf", "one dry leaf", 2 / 3),
    ("one red leaf", "one leaf", 2 / 3),
    ("one leaf", "one red leaf", 2 / 3),
    ("a blue boat", "purple jacket", 0),
    ("blue boat", " ... ", 0),
    ("", "blue boat", 0),
    ("", "", 0),
    ("blue boat", Heard("blue boat", False), 0),
])
def test_score(script, transcript, expected):
    assert voice_check.score(script, transcript) == pytest.approx(expected)


@pytest.mark.parametrize("rate, frames, script", [
    (8000, 1, "X"), (48000, 31 * 48000, "a" * 1000), (16000, 16, "word " * 100),
])
def test_parser_accepts_limits(rate, frames, script):
    wav = make_wav(rate, frames)
    assert voice_check.parse_request(json.dumps(payload(wav, script)).encode()) == (script, wav)


@pytest.mark.parametrize("script", ["", "z" * 1001, " -‘’--", "$ 😀", 12, "good\ud800"])
def test_parser_rejects_invalid_scripts(script):
    with pytest.raises(ValueError, match="^Invalid voice check request$"):
        voice_check.parse_request(json.dumps(payload(script=script)).encode())


@pytest.mark.parametrize("body", [
    b"[]", b"null", b"{}", b'{"script": "x"}', b"\xff", b"{{",
    b"[" * 2000 + b"]" * 2000,
    b'{"script":"x","script":"y","audio_wav":"YQ=="}',
    json.dumps({**payload(), "extra": 0}).encode(),
])
def test_parser_requires_strict_json_object(body):
    with pytest.raises(ValueError, match="^Invalid voice check request$"):
        voice_check.parse_request(body)


@pytest.mark.parametrize("audio", [
    42, "", "💬", "YQ", "YR==", "YQ====", "YQ-=", base64.b64encode(WAV).decode() + "\n",
    base64.b64encode(WAV).decode()[:-3] + "B==",  # same WAV with nonzero padding bits
    base64.b64encode(make_wav(frames=17)).decode() + "=",  # unpadded WAV with an extra "="
])
def test_parser_rejects_invalid_base64(audio):
    with pytest.raises(ValueError, match="^Invalid voice check request$"):
        voice_check.parse_request(json.dumps({**payload(), "audio_wav": audio}).encode())


def riff(contents: bytes) -> bytes:
    return b"RIFF" + struct.pack("<I", len(contents)) + contents


JUNK_CHUNK = b"JUNK\x02\x00\x00\x00\x00\x00"
PCM_EXTENSION = struct.pack("<HHI", 22, 16, 4) + bytes.fromhex("0100000000001000800000aa00389b71")


@pytest.mark.parametrize("wav", [
    b"not a WAV", WAV[:22], WAV[:-1],
    WAV[:12] + b"JUNK\xff\xff\xff\xff" + WAV[12:],
    make_wav(frames=0), make_wav(rate=7999), make_wav(rate=48001),
    make_wav(rate=8000, frames=31 * 8000 + 1),
    make_wav(channels=2), make_wav(width=1), make_wav(width=3),
    WAV[:20] + b"\x03\x00" + WAV[22:],  # float format tag
    WAV[:34] + b"\x0f\x00" + WAV[36:],  # 15 bits
    WAV[:40] + bytes([31, 0, 0, 0]) + WAV[44:],  # incomplete frame in the data chunk
    riff(WAV[8:36] + JUNK_CHUNK + WAV[36:]),
    riff(WAV[8:] + JUNK_CHUNK),
    riff(WAV[8:] + WAV[36:]),  # second data chunk
    WAV[:4] + struct.pack("<I", len(WAV) - 10) + WAV[8:],  # wrong RIFF size
    WAV[:40] + struct.pack("<I", len(WAV) - 46) + WAV[44:],  # wrong data size
    WAV + b"\x00\x00",
    riff(WAV[8:16] + struct.pack("<IH", 40, 0xfffe) + WAV[22:36] + PCM_EXTENSION + WAV[36:]),
    WAV[:28] + struct.pack("<I", 16000) + WAV[32:],  # wrong byte rate
    WAV[:32] + struct.pack("<H", 1) + WAV[34:],  # wrong block alignment
    riff(WAV[8:40] + struct.pack("<I", len(WAV) - 45) + WAV[44:-1]),  # odd data size
])
def test_parser_rejects_invalid_wavs(wav):
    with pytest.raises(ValueError, match="^Invalid voice check request$"):
        voice_check.parse_request(json.dumps(payload(wav)).encode())


@pytest.mark.parametrize("script", ["word " * 101, "\ufdfa " * 26])
def test_real_endpoint_rejects_more_than_100_normalized_words(script):
    app, _ = make_app(lambda wav: pytest.fail("invalid script reached STT"))
    response = TestClient(app).post(URL, headers=HEADERS, json=payload(script=script))
    assert response.status_code == 422


def test_real_endpoint_scores_the_exact_wav_and_returns_no_text(caplog):
    def transcribe(wav):
        assert wav == WAV
        return Heard(TRANSCRIPT, True)

    app, _ = make_app(transcribe)
    response = TestClient(app).post(URL, headers=HEADERS, json=payload())
    assert response.status_code == 200
    assert response.json() == {"score": 0.8, "model_version": "fake-stt/script-match-v1"}
    for sentinel in (SCRIPT, TRANSCRIPT, payload()["audio_wav"]):
        assert sentinel not in response.text + caplog.text


def test_real_endpoint_accepts_maximum_wav_and_script():
    wav = make_wav(rate=48000, frames=31 * 48000)
    script = "a" * 1000

    def transcribe(recording):
        assert recording == wav
        return Heard(script, True)

    app, _ = make_app(transcribe)
    response = TestClient(app).post(URL, headers=HEADERS, json=payload(wav, script))
    assert response.status_code == 200
    assert response.json()["score"] == 1


@pytest.mark.parametrize("headers", [
    {}, {"Authorization": "Basic test-secret"}, {"Authorization": "Bearer wrong"},
    {"Authorization": b"Bearer \xff"},
])
def test_auth_is_checked_before_reading_the_body(headers):
    async def unread_body():
        pytest.fail("unauthenticated request body was read")
        yield b""

    async def run():
        app, _ = make_app()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(URL, headers=headers, content=unread_body())
        assert response.status_code == 401
        assert response.headers["www-authenticate"] == "Bearer"

    asyncio.run(run())


@pytest.mark.parametrize("calls", [None, DevCalls("operator-token", "voice.wav")])
def test_real_endpoint_is_absent_without_a_secret(calls):
    assert voice_check_secret(calls) == ""
    app, _ = make_app(secret=voice_check_secret(calls), calls=calls)
    assert TestClient(app).post(URL, headers=HEADERS, json=payload()).status_code == 404


def test_backend_calls_supply_the_voice_check_secret():
    async def run():
        async with httpx.AsyncClient() as client:
            calls = BackendCalls("http://backend", "test-secret", client)
            assert voice_check_secret(calls) == "test-secret"

    asyncio.run(run())


@pytest.mark.parametrize("mock", [False, True])
def test_routes_reject_invalid_requests(mock, caplog):
    client = TestClient(mock_server.app if mock else make_app()[0])
    response = client.post(URL, headers=HEADERS, content=f'{{"script": "{SCRIPT}"')
    assert response.status_code == 422
    assert SCRIPT not in response.text + caplog.text


@pytest.mark.parametrize("mock", [False, True])
def test_routes_enforce_the_cap_while_reading_chunks(mock):
    async def oversize():
        yield b"x" * (2 * 1024 * 1024)
        yield b"x" * (2 * 1024 * 1024)
        yield b"x"
        pytest.fail("read beyond the body cap")

    async def run():
        app = mock_server.app if mock else make_app()[0]
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(URL, headers=HEADERS, content=oversize())
        assert response.status_code == 413

    asyncio.run(run())


def test_body_read_has_one_deadline(monkeypatch):
    monkeypatch.setattr(voice_check, "BODY_TIMEOUT_SECONDS", 0.2)

    async def slow():
        for _ in range(10):
            yield b" "
            await asyncio.sleep(0.05)

    async def run():
        app, _ = make_app()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post(URL, headers=HEADERS, content=slow())
        assert response.status_code == 408

    asyncio.run(run())


@pytest.mark.parametrize("error_type", [RuntimeError, *WORKER_ERRORS])
def test_stt_failure_is_generic_and_logs_only_the_type(caplog, error_type, run_worker_job):
    def transcribe(wav):
        if wav == WAV:
            raise error_type(f"{ERROR}: {SCRIPT} {TRANSCRIPT} {payload()['audio_wav']}")
        return Heard(SCRIPT, True)

    loop_errors = []

    async def run():
        asyncio.get_running_loop().set_exception_handler(lambda loop, context: loop_errors.append(context))
        app, models = make_app(transcribe)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await run_worker_job(client.post(URL, headers=HEADERS, json=payload()))
            assert not models.gpu.locked() and not models.voice_check_running
            success = await run_worker_job(client.post(URL, headers=HEADERS, json=payload(make_wav(frames=17))))
            assert success.status_code == 200
            assert success.json()["score"] == 1
        assert response.status_code == 500
        assert response.json() == {"detail": "Voice check failed"}
        for sentinel in (SCRIPT, TRANSCRIPT, ERROR, payload()["audio_wav"]):
            assert sentinel not in response.text + caplog.text

    asyncio.run(run())
    assert "voice check failed: RuntimeError" in caplog.text
    assert not loop_errors


def assert_sanitized(error, error_type):
    assert type(error) is RuntimeError
    assert error.args == (error_type.__name__,)
    assert error.__context__ is None and error.__cause__ is None
    assert error.__suppress_context__


@pytest.mark.parametrize("error_type", WORKER_ERRORS)
def test_worker_error_reaches_transcribe_recording(error_type, run_worker_job):
    def transcribe(wav):
        if wav == b"fail":
            raise error_type(ERROR)
        return Heard(SCRIPT, True)

    async def run():
        _, models = make_app(transcribe)
        with pytest.raises(RuntimeError) as raised:
            await run_worker_job(models.transcribe_recording(b"fail"))
        assert_sanitized(raised.value, error_type)
        assert not models.gpu.locked() and not models.voice_check_running
        assert await run_worker_job(models.transcribe_recording(b"later")) == Heard(SCRIPT, True)

    asyncio.run(run())


@pytest.mark.parametrize("error_type", WORKER_ERRORS)
def test_worker_error_reaches_speech_consumer(error_type, run_worker_job):
    piece = Piece(b"\0\0", 24000)

    def speak(text, *args):
        if text != "fail":
            return iter([piece])
        if error_type is StopIteration:
            raise error_type(ERROR)

        def broken_stream():
            yield piece
            raise error_type(ERROR)

        return broken_stream()

    async def run():
        _, models = make_app()
        models.tts.speak = speak

        async def consume(text):
            return [piece async for piece in models.speak(text, "voice", True)]

        with pytest.raises(RuntimeError) as raised:
            await run_worker_job(consume("fail"))
        assert_sanitized(raised.value, error_type)
        assert not models.gpu.locked() and not models.voice_check_running
        assert await run_worker_job(consume("later")) == [piece]

    asyncio.run(run())


def test_health_and_busy_during_a_check(monkeypatch):
    clock = [0]
    monkeypatch.setattr(session, "time", SimpleNamespace(monotonic=lambda: clock[0]))

    async def run():
        loop = asyncio.get_running_loop()
        entered = asyncio.Event()
        release = threading.Event()

        def transcribe(wav):
            loop.call_soon_threadsafe(entered.set)
            assert release.wait(5)
            return Heard(SCRIPT, False)

        app, models = make_app(transcribe)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            clock[0] = 50
            assert (await client.get("/health")).json()["idle_seconds"] == 50
            assert (await client.post(URL, json=payload())).status_code == 401
            assert (await client.post(URL, headers=HEADERS, json={})).status_code == 422
            assert (await client.get("/health")).json()["idle_seconds"] == 50
            task = asyncio.create_task(client.post(URL, headers=HEADERS, json=payload()))
            try:
                await asyncio.wait_for(entered.wait(), 2)
                assert models.voice_check_running
                clock[0] = 90
                assert (await client.get("/health")).json()["idle_seconds"] == 0
                busy = await asyncio.wait_for(client.post(URL, headers=HEADERS, json=payload()), 1)
                assert busy.status_code == 503
                assert busy.json()["detail"]["code"] == "busy"
            finally:
                release.set()
                response = await asyncio.wait_for(task, 2)
            assert response.status_code == 200
            assert response.json()["score"] == 0
            assert (await client.get("/health")).json()["idle_seconds"] == 0
            clock[0] = 104
            assert (await client.get("/health")).json()["idle_seconds"] == 14

    asyncio.run(run())


def test_gpu_lock_timeout_returns_busy(monkeypatch):
    monkeypatch.delenv("PIPELINE_VOICE_CHECK_LOCK_SECONDS", raising=False)
    assert Settings.from_env().voice_check_lock_seconds == 10
    monkeypatch.setenv("PIPELINE_VOICE_CHECK_LOCK_SECONDS", "0.01")

    async def run():
        app, models = make_app(lambda wav: pytest.fail("submitted without acquiring the lock"),
                               settings=Settings.from_env())
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            async with models.gpu:
                response = await asyncio.wait_for(client.post(URL, headers=HEADERS, json=payload()), 1)
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "busy"
        assert not models.voice_check_running

    asyncio.run(run())


@pytest.fixture
def load_mock(monkeypatch):
    for suffix in ("SCORE", "DELAY", "ERROR"):
        monkeypatch.delenv(f"MOCK_VOICE_CHECK_{suffix}", raising=False)

    def load(**settings):
        for suffix, value in settings.items():
            monkeypatch.setenv(f"MOCK_VOICE_CHECK_{suffix.upper()}", value)
        return runpy.run_path(mock_server.__file__)["voice_check"].__globals__

    return load


@pytest.mark.parametrize("config, score, delay, error", [
    ({}, 0.95, 1, False),
    ({"score": "0.4", "delay": "2.5", "error": "false"}, 0.4, 2.5, False),
    ({"score": "1", "delay": "0", "error": "true"}, 1.0, 0, True),
])
def test_mock_defaults_and_overrides(load_mock, monkeypatch, config, score, delay, error):
    module = load_mock(**config)
    delays = []

    async def sleep(seconds):
        delays.append(seconds)

    monkeypatch.setitem(module, "asyncio", SimpleNamespace(sleep=sleep))
    response = TestClient(module["app"]).post(URL, json=payload())
    assert delays == [delay]
    if error:
        assert response.status_code == 503
        assert response.json()["detail"]["code"] == "busy"
    else:
        assert response.status_code == 200
        assert response.json() == {"score": score, "model_version": "mock"}
        real = TestClient(make_app()[0]).post(URL, headers=HEADERS, json=payload()).json()
        assert {k: type(v) for k, v in response.json().items()} == {k: type(v) for k, v in real.items()}


@pytest.mark.parametrize("name, value", [
    ("score", "nan"), ("score", "inf"), ("score", "1.01"), ("score", "-0.01"),
    ("score", "bad"), ("delay", "bad"), ("delay", "nan"), ("delay", "inf"),
    ("delay", "-1"), ("error", "maybe"), ("error", ""),
])
def test_mock_rejects_bad_config_at_startup(load_mock, name, value):
    with pytest.raises(ValueError, match=f"MOCK_VOICE_CHECK_{name.upper()} must be"):
        load_mock(**{name: value})
