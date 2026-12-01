# Backend api

<!-- Edited from the default template readme -->

The backend API for the project, built with FastAPI.

## Development

To run the whole stack (frontend, backend, mock voice pipeline and local Supabase), follow
[Local development](../README.md#local-development) in the root README. Its `npm run setup`
creates `backend/.env` for the local Supabase stack.

To run only the backend, you need [uv](https://docs.astral.sh/uv/getting-started/installation/) and Python >= 3.14 (which uv can install),
and [ffmpeg](https://ffmpeg.org/download.html) on `PATH` (or set `FFMPEG_PATH`) to decode uploaded voice
samples (`winget install ffmpeg`, `brew install ffmpeg`, `apt install ffmpeg`). Without it, voice
uploads return `503` and the voice tests are skipped.

```powershell
uv sync
uv run fastapi dev
```

- API: <http://localhost:8000>
- API docs: <http://localhost:8000/docs>
- Health: <http://localhost:8000/health>
- OpenAPI schema: <http://localhost:8000/openapi.json>

To run tests, `uv run pytest`.

## API Reference

The generated docs at `/docs` are the API reference. Document endpoints in route docstrings and schema `Field` descriptions, and API-wide conventions in `app/api/openapi.py`.
Mark undecided behavior as **TBD** rather than describing a guess.

## Current State

Authentication, the current user's profile and voice, friends, consents, scenarios and
calls are implemented; other business routes under `/api/v1` return `501 Not Implemented`.
Calls also need `PIPELINE_WS_URL` and `PIPELINE_BACKEND_SECRET` (see `.env.example` and
[voice-pipeline/BACKEND.md](../voice-pipeline/BACKEND.md)); without them, `POST /calls`
returns `503`.
Authentication is handled by Supabase Auth: the frontend signs users up and in (email and
password) with supabase-js and sends the session's access token as
`Authorization: Bearer <token>`. The backend only verifies that token with Supabase.
Copy `.env.example` to `.env` and set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and
`SUPABASE_SECRET_KEY`; without them, protected routes return `503`.
See [docs/authentication.md](../docs/authentication.md) for Supabase setup and the frontend flow.

## Voice enrollment

1. Call `POST /api/v1/users/me/voice/script` for an `id`, `text` and `expires_at`.
   It uses up any previous unused script. The default expiry is 10 minutes. The API prunes the
   user's scripts older than 24 hours on issuance and allows 10 scripts per hour by default.
   Concurrent requests can briefly exceed the hourly limit.
2. Read the script aloud and send multipart fields `audio`, `script_id` and
   `owner_consent=true` to `PUT /api/v1/users/me/voice`. The backend checks the same
   tidied WAV it will store. A match at or above the configured score saves the sample
   with approval tied to its Storage path.

Invalid audio leaves the script available. A mismatch (`400 script_mismatch`) uses it
up and keeps the old voice. Unknown, expired, used or other users' scripts get the same
`409 script_unusable` response. If the pipeline check is unavailable, the backend tries
once to restore the claim. A newer unused script can prevent restoration. Cancellation,
an uncertain claim and a save failure after a pass can leave the script used. Deleting an
existing voice during a check makes the replacement return `409 voice_changed`. An upload
that found no voice before its check can still save its checked sample after a deletion,
even if the deletion removed a newer sample. Wait for all uploads to finish before deleting,
then refresh voice status.

Set `PIPELINE_HTTP_URL` to the pipeline's bare HTTPS origin and set
`PIPELINE_BACKEND_SECRET` to the same secret as the pipeline. For local mock enrollment,
set `VOICE_CHECK_MOCK=true` and use an HTTP(S) origin on `localhost`, `127.0.0.1`,
`::1` or `pipeline`. The backend sends the bearer only in real mode. With no origin,
or no secret in real mode, issuance and upload return `503 voice_check_unavailable`.
See `.env.example` for the score, script lifetime, hourly limit and timeout settings.

Profiles and voice status responses ask users with old, unchecked samples to record
again. Calls use the default voice when the sample lacks real approval, including when
the mock approved it. Matching a fresh script helps block ordinary captured recordings.
It provides no identity or liveness proof. Keep the DevCalls operator link and token private.
The request format and service limits are in [the pipeline contract](../voice-pipeline/BACKEND.md#5-checking-an-enrollment-recording-post-voice-check).

## Structure

```text
main.py             Development entry point
app/main.py         Application factory
app/core/           Configuration, authentication, and shared errors
app/api/            Router registration, health, and shared schemas
app/modules/        Feature routers and request/response schemas
app/integrations/   External service clients
tests/              Automated testing with pytest
```

AI-assisted changes (written with Codex), cited per the CSC398 AI policy.

