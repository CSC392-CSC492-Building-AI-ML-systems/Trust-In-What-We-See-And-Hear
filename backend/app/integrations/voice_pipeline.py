"""Hand-off point to the self-hosted voice pipeline.

Before a sample is stored, VoiceChecker sends it with its enrollment script to
the pipeline's /voice-check (voice-pipeline/BACKEND.md section 5) for a score.

Its voice engines (Ming, Drama) are pretrained and clone a voice from a
reference recording, so there is no per-user training: the pipeline reads the
stored sample (mono WAV, already tidied by app/modules/voices/audio.py) when a
call starts, and an upload that passes the check is `ready` at once. Nothing is
derived from the sample ahead of time, so the voice-models bucket is unused for
now.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

import asyncio
import base64
import logging
from typing import NoReturn

import httpx
from fastapi import Request, status

from app.core.errors import api_error
from app.modules.calls.service import pipeline_secret

logger = logging.getLogger(__name__)

MOCK_MODEL = "mock"
MAX_MODEL_VERSION_LENGTH = 200
VOICE_CHECK_UNAVAILABLE = (
    "voice_check_unavailable", "Voice checking is unavailable. Try again later.",
)


class VoiceCheckUnavailableError(Exception):
    """The pipeline could not provide a usable check result."""


class VoiceChecker:
    def __init__(
        self, client: httpx.AsyncClient, origin: str, secret: str, mock: bool, timeout: float
    ):
        self._client = client
        self._url = f"{origin}/voice-check"
        self._headers = {} if mock else {"Authorization": f"Bearer {secret}"}
        self._mock = mock
        self._timeout = timeout

    async def check(self, script: str, wav: bytes) -> tuple[float, str]:
        """Score the exact WAV intended for Storage."""
        try:
            async with asyncio.timeout(self._timeout):
                response = await self._client.post(
                    self._url,
                    headers=self._headers,
                    json={"script": script, "audio_wav": base64.b64encode(wav).decode("ascii")},
                )
                if response.status_code != 200:
                    _log_refusal(response.status_code)
                    raise VoiceCheckUnavailableError
                result = response.json(object_pairs_hook=_unique_keys)
        except (httpx.HTTPError, TimeoutError, ValueError, RecursionError) as exc:
            logger.warning("Voice check failed (%s).", type(exc).__name__)
            raise VoiceCheckUnavailableError from None

        score = result.get("score") if isinstance(result, dict) else None
        model = result.get("model_version") if isinstance(result, dict) else None
        if (
            type(score) not in (int, float)
            or not 0 <= score <= 1
            or not isinstance(model, str)
            or len(model) > MAX_MODEL_VERSION_LENGTH
            or not model.strip()
            or not model.isprintable()
            or (model != MOCK_MODEL if self._mock else model.strip() == MOCK_MODEL)
        ):
            logger.warning("Voice check returned an invalid result.")
            raise VoiceCheckUnavailableError
        return float(score), model


def _log_refusal(status_code: int) -> None:
    # 401, 404, 413 and 422 mean this backend's request or settings do not match
    # the pipeline's (secret, route, size or WAV format), so retrying cannot help.
    # 408 and 429 may pass on a retry, like 5xx.
    if 400 <= status_code < 500 and status_code not in (408, 429):
        logger.error(
            "Voice check refused the request with HTTP %s. Check that the backend's settings "
            "and recordings match the pipeline (voice-pipeline/BACKEND.md section 5).",
            status_code,
        )
    else:
        logger.warning("Voice check returned HTTP %s.", status_code)


def _unique_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate fields in voice check response.")
    return result


def get_voice_checker(request: Request) -> VoiceChecker:
    settings = request.app.state.settings
    secret = pipeline_secret(settings)
    if not settings.pipeline_http_url:
        voice_check_unavailable()
    # Reject values the HTTP transport could include in a header error.
    if not settings.voice_check_mock and (
        not secret or not secret.isascii() or not secret.isprintable() or secret != secret.strip()
    ):
        voice_check_unavailable()
    return VoiceChecker(
        request.app.state.voice_check_client,
        settings.pipeline_http_url,
        secret,
        settings.voice_check_mock,
        settings.voice_check_timeout_seconds,
    )


def voice_check_unavailable() -> NoReturn:
    api_error(status.HTTP_503_SERVICE_UNAVAILABLE, *VOICE_CHECK_UNAVAILABLE)
