"""Test the backend's enrollment check configuration and HTTP client.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
"""

import asyncio
import base64
import json

import httpx
import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.integrations.voice_pipeline import VoiceChecker, VoiceCheckUnavailableError
from app.main import lifespan

REAL_MODEL = "large-v3-turbo/script-match-v1"


@pytest.mark.parametrize(
    ("mock", "origin", "expected"),
    [
        (False, "", None),
        (False, "https://pipeline.example/", "https://pipeline.example"),
        (False, "https://pipeline.example:8443", "https://pipeline.example:8443"),
        (True, "http://localhost:8001", "http://localhost:8001"),
        (True, "https://127.0.0.1:8001/", "https://127.0.0.1:8001"),
        (True, "http://[::1]:8001", "http://[::1]:8001"),
        (True, "http://pipeline:8001/", "http://pipeline:8001"),
    ],
)
def test_pipeline_origins(mock, origin, expected):
    assert Settings(
        _env_file=None, voice_check_mock=mock, pipeline_http_url=origin
    ).pipeline_http_url == expected


@pytest.mark.parametrize(
    ("mock", "origin"),
    [
        (False, "http://pipeline.example"),
        (False, "wss://pipeline.example"),
        (False, "https:///"),
        (False, "https://pipeline.example:/"),
        (False, "https://pipeline.example:/voice-check"),
        (False, "https://pipeline.example/a/.."),
        (False, "https://pipeline.example//"),
        (False, "https://pipeline.example?"),
        (False, "https://pipeline.example/#"),
        pytest.param(False, "https://user:secret@pipeline.example", id="credentials"),
        (False, "https://@pipeline.example"),
        (False, "https://pipeline.example\\target"),
        (False, "https://pipeline.example\n"),
        (False, "https://pipeline.example:8443 "),
        (True, "https://pipeline.example"),
        (True, "http://localhost.example"),
        (True, "ftp://localhost"),
        (True, "http://127.0.0.2"),
        (True, "http://localhost:65536"),
        (True, "http://localhost:-1"),
    ],
)
def test_invalid_pipeline_origins_fail_settings_validation(mock, origin):
    with pytest.raises(ValidationError, match="pipeline_http_url") as error:
        Settings(_env_file=None, voice_check_mock=mock, pipeline_http_url=origin)
    assert "secret" not in str(error.value)


@pytest.mark.parametrize(
    ("setting", "value"),
    [
        ("voice_check_min_score", 0),
        ("voice_check_min_score", 1.1),
        ("voice_check_min_score", float("nan")),
        ("voice_script_valid_seconds", -1),
        ("voice_scripts_per_hour", 0),
        ("voice_check_timeout_seconds", 0),
        ("voice_check_timeout_seconds", float("inf")),
    ],
)
def test_invalid_check_settings(setting, value):
    with pytest.raises(ValidationError, match=setting):
        Settings(_env_file=None, **{setting: value})


def test_voice_client_has_its_own_pool_and_ignores_proxies(application, monkeypatch):
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        monkeypatch.setenv(name, "http://127.0.0.1:1")
    monkeypatch.setenv("NO_PROXY", "")

    async def run():
        async with lifespan(application):
            client = application.state.voice_check_client
            shared = application.state.http_client
            url = httpx.URL("https://pipeline.example/voice-check")
            assert client is not shared
            assert client._transport_for_url(url) is client._transport
            assert shared._transport_for_url(url) is not shared._transport
            assert not client.follow_redirects
            assert client.timeout == httpx.Timeout(None)
            assert not client.is_closed
        assert client.is_closed

    asyncio.run(run())


@pytest.mark.parametrize(
    ("mock", "status_code", "payload"),
    [
        (False, 302, {"score": 1, "model_version": REAL_MODEL}),
        (False, 503, {"score": 1, "model_version": REAL_MODEL}),
        (False, 200, None),
        (False, 200, "Invalid JSON"),
        (False, 200, '{"score":0,"score":1,"model_version":"real"}'),
        (False, 200, []),
        (False, 200, {"model_version": REAL_MODEL}),
        (False, 200, {"score": "0.95", "model_version": REAL_MODEL}),
        (False, 200, {"score": True, "model_version": REAL_MODEL}),
        (False, 200, {"score": float("nan"), "model_version": REAL_MODEL}),
        (False, 200, {"score": float("inf"), "model_version": REAL_MODEL}),
        (False, 200, {"score": -0.1, "model_version": REAL_MODEL}),
        (False, 200, {"score": 1.001, "model_version": REAL_MODEL}),
        (False, 200, {"score": 1}),
        (False, 200, {"score": 1, "model_version": 1}),
        (False, 200, {"score": 1, "model_version": " "}),
        (False, 200, {"score": 1, "model_version": "x" * 201}),
        (False, 200, {"score": 1, "model_version": "\x00"}),
        (False, 200, {"score": 1, "model_version": "mock"}),
        (False, 200, {"score": 1, "model_version": " mock "}),
        (True, 200, {"score": 1, "model_version": REAL_MODEL}),
        (True, 200, {"score": 1, "model_version": " mock "}),
    ],
)
def test_checker_refuses_invalid_results_and_wrong_model_modes(mock, status_code, payload):
    def reply(request):
        content = payload if isinstance(payload, str) else json.dumps(payload)
        return httpx.Response(status_code, content=content, headers={"Location": "/other"})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            checker = VoiceChecker(client, "https://pipeline.example", "secret", mock, 1)
            with pytest.raises(VoiceCheckUnavailableError):
                await checker.check("Read this script aloud.", b"wav")

    asyncio.run(run())


def test_checker_response_recursion_error_is_unavailable():
    class UnparseableResponse(httpx.Response):
        def json(self, **kwargs):
            raise RecursionError

    async def run():
        transport = httpx.MockTransport(lambda request: UnparseableResponse(200))
        async with httpx.AsyncClient(transport=transport) as client:
            checker = VoiceChecker(client, "https://pipeline.example", "secret", False, 1)
            with pytest.raises(VoiceCheckUnavailableError):
                await checker.check("Read this script aloud.", b"wav")

    asyncio.run(run())


@pytest.mark.parametrize(
    ("status_code", "level"),
    [
        (401, "ERROR"),
        (404, "ERROR"),
        (413, "ERROR"),
        (422, "ERROR"),
        (408, "WARNING"),
        (429, "WARNING"),
        (500, "WARNING"),
        (503, "WARNING"),
    ],
)
def test_checker_logs_refused_requests_as_errors(caplog, status_code, level):
    """A refusal that retrying cannot fix is an error; a passing one is a warning."""

    async def run():
        transport = httpx.MockTransport(lambda request: httpx.Response(status_code))
        async with httpx.AsyncClient(transport=transport) as client:
            checker = VoiceChecker(client, "https://pipeline.example", "secret", False, 1)
            with pytest.raises(VoiceCheckUnavailableError):
                await checker.check("Read this script aloud.", b"wav")

    with caplog.at_level("WARNING", logger="app.integrations.voice_pipeline"):
        asyncio.run(run())
    [record] = [r for r in caplog.records if r.name == "app.integrations.voice_pipeline"]
    assert record.levelname == level
    assert str(status_code) in record.getMessage()
    assert "Read this script aloud." not in record.getMessage()


@pytest.mark.parametrize(("mock", "model"), [(False, REAL_MODEL), (True, "mock")])
def test_checker_sends_the_wav_and_limits_the_bearer_to_real_mode(mock, model):
    def reply(request):
        assert request.method == "POST"
        assert request.url.path == "/voice-check"
        assert request.headers.get("authorization") == (None if mock else "Bearer secret")
        assert json.loads(request.content) == {
            "script": "Read this script aloud.",
            "audio_wav": base64.b64encode(b"wav").decode("ascii"),
        }
        return httpx.Response(200, json={"score": 1, "model_version": model})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply)) as client:
            checker = VoiceChecker(client, "https://localhost", "secret", mock, 1)
            assert await checker.check("Read this script aloud.", b"wav") == (1.0, model)

    asyncio.run(run())


def test_timeout_covers_headers_and_the_full_response_body():
    class SlowBody(httpx.AsyncByteStream):
        async def __aiter__(self):
            for chunk in (b'{"score":1,', b'"model_version":"mock"}'):
                await asyncio.sleep(0.15)
                yield chunk

    async def reply(request):
        await asyncio.sleep(0.15)
        return httpx.Response(200, stream=SlowBody())

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(reply), timeout=None) as client:
            checker = VoiceChecker(client, "http://pipeline", "", True, 0.35)
            with pytest.raises(VoiceCheckUnavailableError):
                await checker.check("Read this script aloud.", b"wav")

    asyncio.run(run())
