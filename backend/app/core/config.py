"""Optional environment settings."""

from functools import lru_cache
from uuid import UUID

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env", env_file_encoding="utf-8", extra="ignore"
    )

    app_name: str = "Trust In What We See And Hear API"
    environment: str = "development"
    # Browser origins allowed to call the API (exact scheme://host:port, no trailing slash). In an
    # env file, a JSON list: CORS_ALLOW_ORIGINS=["http://localhost:3000"]
    cors_allow_origins: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]
    supabase_url: str | None = None
    supabase_publishable_key: SecretStr | None = None
    # Bypasses Row Level Security. Backend only; never send it to a client.
    supabase_secret_key: SecretStr | None = None
    # User IDs of the team members who can read reports (app/modules/reports). In an
    # env file, a JSON list. Empty: nobody can.
    admin_user_ids: set[UUID] = Field(default_factory=set)
    # Recorded on each profile as the privacy policy version the user accepted.
    privacy_policy_version: str = "2026-11"
    # How long an accepted consent can be used before it expires unused. Each
    # consent is also single use. Placeholder until the team agrees a period.
    consent_valid_minutes: int = Field(default=24 * 60, gt=0)

    # Private Supabase Storage buckets for voice reference samples and any files
    # the voice pipeline derives from them. Only the backend can read them.
    voice_samples_bucket: str = "voice-samples"
    voice_models_bucket: str = "voice-models"
    # Limits for a voice reference sample. The size limit also caps every
    # request body (see app/core/body_limit.py). The minimum counts the audio
    # left after tidying (app/modules/voices/audio.py: silence at the ends cut,
    # long pauses shortened), so it is speech. Ming needs at least 3 seconds;
    # 10 gives the engines enough to clone from. The maximum counts the upload
    # as recorded; at most 30 seconds of it are kept.
    voice_sample_max_bytes: int = Field(default=10 * 1024 * 1024, gt=0)
    voice_sample_min_seconds: float = Field(default=10.0, gt=0)
    voice_sample_max_seconds: float = Field(default=60.0, gt=0)
    # A recording quieter than this on average (RMS, dB relative to full scale,
    # measured after tidying and before leveling) is treated as silent. Speech
    # is usually -30 to -15 dBFS; even a quiet microphone stays well above -50.
    voice_sample_min_dbfs: float = Field(default=-50.0, lt=0)
    # Uploads are converted to mono WAV at this rate, the rate the call audio
    # uses (voice-pipeline/PROTOCOL.md). The engines resample as they need.
    voice_sample_rate: int = Field(default=24_000, ge=8_000, le=48_000)
    # ffmpeg decodes uploaded audio. A name on PATH or a full path.
    ffmpeg_path: str = "ffmpeg"

    # The voice pipeline (voice-pipeline/BACKEND.md). Calls cannot start
    # without both. The WebSocket base address, e.g. wss://pipeline.example,
    # is where `ws_url` points the browser.
    pipeline_ws_url: str | None = None
    # Shared secret the pipeline sends to /api/v1/internal (PIPELINE_BACKEND_SECRET there).
    pipeline_backend_secret: SecretStr | None = None
    # How long the token in `ws_url` can be claimed after the call is created.
    call_claim_valid_seconds: int = Field(default=120, gt=0)
    # How long the signed link to the persona's voice sample works.
    call_voice_url_valid_seconds: int = Field(default=300, ge=60)
    # Supabase's address as the pipeline reaches it, when that is not
    # SUPABASE_URL: a pipeline on a rented GPU cannot open links to a local
    # Supabase, so they go through a tunnel (voice-pipeline/dev/tunnels.py).
    # The voice links in a claim use it. Unset: SUPABASE_URL.
    pipeline_supabase_url: str | None = None
    # A call still in progress this long after it started never got a result
    # (the pipeline caps calls at 600 s, plus time for scoring), so it is failed.
    call_result_timeout_seconds: int = Field(default=15 * 60, gt=0)

    # Identity verification with Didit (app/modules/verification). Verification
    # cannot start without the API key and the workflow ID. Sandbox and live
    # use different keys, same URL.
    didit_api_url: str = "https://verification.didit.me"
    didit_api_key: SecretStr | None = None
    # The workflow to run, from the Didit console (Basic KYC: ID, liveness, face match).
    didit_workflow_id: str | None = None
    # Where Didit sends the user when they finish, e.g. the frontend's
    # /verify-identity page. Optional: without it Didit shows its own end page.
    identity_verification_return_url: str | None = None


@lru_cache
def get_settings() -> Settings:
    return Settings()
