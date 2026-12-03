"""Response models for the voice endpoints.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

VoiceStatus = Literal["uploaded", "training", "ready", "failed"]


class VoiceResponse(BaseModel):
    """The current user's voice. Never includes where the files are stored."""

    status: VoiceStatus = Field(
        description=(
            "`ready`: the sample passed its script check and needs no per-user training. "
            "Calls only use samples approved by the real pipeline. "
            "`failed`: see `error_message` and upload a new sample. "
            "`uploaded` and `training` are reserved for the voice pipeline, in case "
            "it ever needs to process a sample first; they are not used yet."
        )
    )
    error_message: str | None
    sample_duration_seconds: float | None
    owner_consent_at: datetime = Field(
        description="When the user confirmed the voice is theirs and agreed to it being cloned."
    )
    updated_at: datetime


class VoiceScriptResponse(BaseModel):
    id: UUID
    text: str
    expires_at: datetime
