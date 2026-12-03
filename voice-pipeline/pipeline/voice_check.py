"""Validate enrollment recordings and score the words recognized in them.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
"""

from __future__ import annotations

import asyncio
import base64
import json
import struct
import unicodedata

from fastapi import HTTPException, Request
from starlette.requests import ClientDisconnect

from .parts import Heard

MAX_BODY_BYTES = 4 * 1024 * 1024
BODY_TIMEOUT_SECONDS = 10
BUSY_DETAIL = {"code": "busy", "message": "Voice check is busy. Try again later."}
WAV_HEADER = struct.Struct("<4sI4s4sIHHIIHH4sI")


def words(text: str) -> list[str]:
    text = unicodedata.normalize("NFKC", text).casefold()
    text = "".join(" " if unicodedata.category(c).startswith("P") else c
                   for c in text if c not in "'‘’")
    return [word for word in text.split() if any(c.isalnum() for c in word)]


def score(script: str, transcript: str | Heard) -> float:
    if isinstance(transcript, Heard):
        if not transcript.accepted:
            return 0.0
        transcript = transcript.text
    expected = words(script)
    heard = words(transcript)
    if not expected or not heard:
        return 0.0

    row = list(range(len(expected) + 1))
    for i, spoken in enumerate(heard, 1):
        previous, row = row, [i]
        for j, written in enumerate(expected, 1):
            row.append(min(row[-1] + 1, previous[j] + 1, previous[j - 1] + (spoken != written)))
    return 1.0 - row[-1] / max(len(expected), len(heard))


def _unique_keys(pairs: list) -> dict:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError
    return result


def _valid_wav(wav: bytes) -> bool:
    if len(wav) < WAV_HEADER.size:
        return False
    (riff, riff_size, wave, fmt, fmt_size, tag, channels, rate, byte_rate,
     block_align, bits, data, data_size) = WAV_HEADER.unpack_from(wav)
    return (
        riff == b"RIFF" and riff_size == len(wav) - 8 and wave == b"WAVE"
        and fmt == b"fmt " and fmt_size == 16 and tag == 1 and channels == 1
        and 8000 <= rate <= 48000 and byte_rate == rate * 2 and block_align == 2 and bits == 16
        and data == b"data" and data_size == len(wav) - WAV_HEADER.size
        and data_size % 2 == 0 and 0 < data_size <= rate * 31 * 2
    )


def parse_request(body: bytes | bytearray) -> tuple[str, bytes]:
    try:
        data = json.loads(body.decode("utf-8"), object_pairs_hook=_unique_keys)
        if not isinstance(data, dict) or data.keys() != {"script", "audio_wav"}:
            raise ValueError
        script, audio = data["script"], data["audio_wav"]
        if (not isinstance(script, str) or not 1 <= len(script) <= 1000
                or not 1 <= len(words(script)) <= 100):
            raise ValueError
        script.encode("utf-8")  # Reject unpaired surrogates from JSON escapes.
        if not isinstance(audio, str):
            raise ValueError
        encoded = audio.encode("ascii")
        wav = base64.b64decode(encoded, validate=True)
        tail = len(wav) % 3
        # Check canonical padding without encoding the whole recording again.
        if (len(encoded) != 4 * ((len(wav) + 2) // 3)
                or (tail and base64.b64encode(wav[-tail:]) != encoded[-4:])):
            raise ValueError

        if _valid_wav(wav):
            return script, wav
    except (ValueError, RecursionError):
        pass
    raise ValueError("Invalid voice check request")


async def read_request(request: Request) -> tuple[str, bytes]:
    body = bytearray()
    try:
        async with asyncio.timeout(BODY_TIMEOUT_SECONDS):
            async for chunk in request.stream():
                if len(body) + len(chunk) > MAX_BODY_BYTES:
                    raise HTTPException(413, "Voice check request is too large")
                body.extend(chunk)
        return parse_request(body)
    except TimeoutError:
        raise HTTPException(408, "Voice check request timed out") from None
    except (ValueError, ClientDisconnect):
        raise HTTPException(422, "Invalid voice check request") from None
