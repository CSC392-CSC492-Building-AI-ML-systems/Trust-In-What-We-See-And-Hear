"""Call settings, read from environment variables.

Model settings live next to each model (stt.py, llm.py, tts/chatterbox.py).

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

from __future__ import annotations

import os
from dataclasses import dataclass


@dataclass(frozen=True)
class Settings:
    # Longest call the server allows, whatever the scenario asks for.
    max_call_seconds: float = 600.0
    # Calls at once. The GPU does one job at a time, so more means slower replies.
    max_calls: int = 2
    # If the client never sends `played`, listen again this long after the
    # turn's audio would have finished. It also covers the player's start
    # delay and its pauses between chunks (0.15 s each, PROTOCOL.md).
    played_grace_seconds: float = 1.0
    # Messages of the conversation the LLM sees (the rest stays in memory).
    history_messages: int = 20
    # A client that gets `ready` must send `answered` within this long, or the
    # call ends. Without it a silent client would hold a line for good.
    answer_timeout_seconds: float = 60.0
    # Sentences the caller may say in one turn; the rest of a reply is dropped.
    max_reply_sentences: int = 3
    # Turns that may fail in a row before the call ends with reason "error".
    max_failed_turns: int = 2
    # Longest the LLM may take to score a call after it ends. Past this the
    # call is reported without a result.
    score_timeout_seconds: float = 45.0
    # Longest an enrollment check waits to acquire the GPU.
    voice_check_lock_seconds: float = 10.0

    @classmethod
    def from_env(cls) -> Settings:
        env = os.environ.get
        return cls(
            max_call_seconds=float(env("PIPELINE_MAX_CALL_SECONDS", "600")),
            max_calls=int(env("PIPELINE_MAX_CALLS", "2")),
            voice_check_lock_seconds=float(env("PIPELINE_VOICE_CHECK_LOCK_SECONDS", "10")),
        )
