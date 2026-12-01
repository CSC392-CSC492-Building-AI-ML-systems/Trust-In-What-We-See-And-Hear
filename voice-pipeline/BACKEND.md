# What the pipeline needs from the backend

How a call gets from `POST /api/v1/calls` to the voice pipeline and back.
Both sides are built: the backend in `backend/app/modules/calls/router.py`
(sections 1 and 4) and `internal.py` (sections 2 and 3), the pipeline in
`pipeline/calls.py` (`BackendCalls`). Names follow
`supabase/database-schema.md`.

The pipeline never reads the database or Storage itself. It holds one secret
(for the backend) and no Supabase keys.

```
browser                    backend                      pipeline
   | POST /api/v1/calls       |                            |
   |------------------------->| checks consent, makes      |
   |   id, ws_url (has token) | the call row and a token   |
   |<-------------------------|                            |
   | connect to ws_url                                     |
   |------------------------------------------------------>|
   |                          |  POST .../claim (token)    |
   |                          |<---------------------------|
   |                          |  context, voice_url, limit |
   |                          |--------------------------->|
   |                  the call (PROTOCOL.md)               |
   |<----------------------------------------------------->|
   |                          |  POST .../result           |
   |                          |<---------------------------|
   | GET /api/v1/calls/<id>   |                            |
   |------------------------->|                            |
```

## 1. Starting a call: `POST /api/v1/calls`

The logged-in user sends `consent_id` and `scenario_id`. The backend runs
`use_consent`, creates the `calls` row as `queued`, and makes a token. The
response includes `ws_url` (abridged here; `/docs` on a running backend has
the full shape):

```json
{
  "id": "<call id>",
  "consent_id": "...",
  "scenario_id": "...",
  "status": "queued",
  "ws_url": "wss://<pipeline host>/ws/calls/<call id>?token=<token>"
}
```

- `ws_url` is complete, so the frontend does not need to know where the
  pipeline runs. The host is a backend setting.
- A user with no friends yet sends `"test_friend": true` instead of
  `consent_id`. The call comes from a made-up friend ("River", shown as
  "Test friend" in history, `is_test: true`) in the default voice, and uses
  no consent. Its claim always has `voice_url: null`.
- The token is random (32 bytes or more, URL-safe), single use, and expires
  if not claimed within 2 minutes. Only a hash of it is stored.

## 2. Claiming a call: `POST /api/v1/internal/calls/<call id>/claim`

Called by the pipeline when the browser connects.

```
Authorization: Bearer <PIPELINE_BACKEND_SECRET>
{"token": "<token from the browser>"}
```

The backend checks the token against the call, marks it used, sets the call
to `in_progress` with `started_at`, and answers:

```json
{
  "context": { "persona": {}, "target": {}, "scenario": {}, "details": {} },
  "voice_url": "https://<storage>/...signed...",
  "max_duration_seconds": 300
}
```

- `context`: the call context from `backend/app/modules/calls/context.py`
  (example: `sample_call_context.json`).
- `voice_url`: a signed Supabase Storage link to the persona's
  `voices.sample_storage_path`, valid for at least 60 seconds, or `null` when
  the persona has no usable voice (never recorded, uploading, failed or
  deleted), or the sample is unapproved or was approved only by the mock.
  With `null` the pipeline uses its default voice,
  `voices/default.wav`. It must be
  `https` (plain `http` is accepted only from `localhost`, for a local
  Supabase) and a WAV of at most 25 MB (the upload endpoint already makes mono
  WAV). The pipeline downloads it once, deletes its copy when the voice is
  ready, and keeps nothing after the call.
- `max_duration_seconds`: from the scenario. It must be more than 0, or the
  call fails to set up. The pipeline caps it at 600.

Answers the pipeline understands:

| Status | Meaning | The browser sees |
|---|---|---|
| 200 | the call may start | `ready` |
| 403 | token wrong, expired or already used | socket closed, code `4401` |
| 404, 422 | no such call, or the ID is not a UUID | socket closed, code `4401` |
| anything else, or no answer in 10 s | backend problem | `error` `setup_failed`, then `call_ended` |

If the pipeline has no free line it says `busy` without claiming, so the
token is not spent and the same `ws_url` can be tried again until it expires.

A call that was claimed but never gets a result (the pod died, for example)
stays `in_progress`. The backend fails it with `failure_reason: timed_out`
the next time the user lists or reads their calls, once
`call_result_timeout_seconds` (default 15 minutes) have passed since it
started. A `queued` call whose token expired is failed the same way.

## 3. Handing over the result: `POST /api/v1/internal/calls/<call id>/result`

Sent by the pipeline (`pipeline/scoring.py`, `BackendCalls.report`) after
every call that was claimed, a few seconds after it ends, with the same
`Authorization` header. If the backend is down or answers 429 or 5xx, the
pipeline tries twice more over about five seconds and then gives up. The
backend answers `204`, and also `204` for a call that is already finished,
so the same report can be sent twice. A call that was never claimed gets
`409`.

```json
{
  "ended_by": "hangup",
  "duration_seconds": 42,
  "result": {
    "outcome": "recognized_scam",
    "score": 85,
    "summary": "You questioned who was calling and did not agree to send money.",
    "did_well": ["Asked the caller to prove who they were."],
    "to_improve": ["Hang up and call the person back on a number you know."],
    "red_flags_noticed": ["urgency"],
    "red_flags_missed": ["secrecy"],
    "sensitive_info_shared": false,
    "model_version": "qwen3-8b/score-v1"
  }
}
```

- `ended_by`: the `call_ended` reason (`hangup`, `time_limit`, `completed`,
  `error`).
- `result` matches the `call_results` table column for column. It is `null`
  when the call could not be scored, or never started.
- A call where the user said nothing is `inconclusive` with a `score` of 0.
  The score means nothing for that outcome, so the backend serves it as
  `null`.
- `red_flags_noticed` and `red_flags_missed` only contain values from the
  scenario's `tactics`, when it has any.
- The backend stores the result, sets `ended_at` and `duration_seconds`, and
  sets the call to `completed`, or `failed` when `ended_by` is `error` or
  `result` is `null`.
- No transcript is sent or stored anywhere.

## 4. What the browser reads: `GET /api/v1/calls/<call id>`

`status` uses the existing `call_status` values. `summary` is `null` until
the call is `completed`, then it is the stored result plus
`duration_seconds`. A `failed` call has a `failure_reason`: `timed_out`,
`error`, `not_scored` or `voice_unavailable`. The example is abridged;
`/docs` has the full response:

```json
{
  "id": "<call id>",
  "consent_id": "...",
  "scenario_id": "...",
  "status": "completed",
  "summary": {
    "outcome": "recognized_scam",
    "score": 85,
    "summary": "...",
    "did_well": [],
    "to_improve": [],
    "red_flags_noticed": [],
    "red_flags_missed": [],
    "sensitive_info_shared": false,
    "duration_seconds": 42
  }
}
```

After `call_ended` the browser polls this until `status` is `completed` or
`failed`. `mock_server.py` serves sections 1, 4 and 5 with canned data, so
the frontend and backend can build against them now.

## 5. Checking an enrollment recording: `POST /voice-check`

The backend sends the fresh enrollment script and the exact WAV it intends
to store. Send `Authorization: Bearer <PIPELINE_BACKEND_SECRET>` and a UTF-8
JSON object with exactly these two string fields:

```json
{"script": "<issued script>", "audio_wav": "<standard base64 WAV>"}
```

The script is 1–1000 characters and must contain 1–100 words after
normalization. The WAV must use the canonical 44-byte RIFF/WAVE header that
Python's `wave` module writes, as used by the backend's `audio._wav`. It
contains a `fmt ` chunk with a 16-byte payload for mono, 16-bit PCM at
8–48 kHz, followed by one `data` chunk with a duration greater than zero
and at most 31 seconds. Header sizes must match the file exactly. Extra
chunks, trailing bytes and WAVE_FORMAT_EXTENSIBLE are rejected. The whole
body is capped at 4 MiB, including for chunked requests.

```json
{"score": 0.95, "model_version": "large-v3-turbo/script-match-v1"}
```

The score is between 0 and 1. The pipeline transcribes without hints,
normalizes both texts using NFKC and case folding, drops apostrophes, and
splits words at whitespace, punctuation and hyphens. The score is one minus
word edit distance divided by the longer word count. Empty or rejected
speech scores zero. The configured `STT_MODEL` supplies the model name in
`model_version`. Scripts, enrollment audio and transcripts are kept in
memory for the check and never logged, returned or written to disk.

| Status | Meaning |
|---|---|
| 200 | Check completed. The backend decides whether the score is high enough. |
| 401 | Bearer token missing or invalid. Auth is checked before the body is read. |
| 404 | The real route is disabled without a backend secret or in `DevCalls` mode. |
| 408 | Reading the full request body exceeded 10 seconds. |
| 413 | Body exceeds 4 MiB. |
| 422 | Invalid JSON, script, base64 or WAV. |
| 503 | Another check is running or GPU lock acquisition timed out. The body is `{"detail":{"code":"busy","message":"Voice check is busy. Try again later."}}`. |
| 500 | Transcription failed. The response is generic and the log records the exception type only. |

The pipeline handles one check at a time. `PIPELINE_VOICE_CHECK_LOCK_SECONDS`
sets how long that check may wait for the GPU (default 10 seconds). The
timeout covers lock acquisition only. While a check is waiting or running,
`/health` reports `idle_seconds: 0`.

The mock uses the same request limits and response fields, without auth.
Its `model_version` is always `mock`. It waits `MOCK_VOICE_CHECK_DELAY`
seconds (default 1, finite and nonnegative), then returns
`MOCK_VOICE_CHECK_SCORE` (default 0.95, finite and between 0 and 1). Setting
`MOCK_VOICE_CHECK_ERROR=true` returns the 503 response after the delay.
The error setting defaults to `false`.

A fresh script check helps block ordinary captured recordings during app
enrollment. A matching script gives no proof of a speaker's identity or
liveness. Live cloning, splicing and trickery remain possible. The operator
tool (`DevCalls`) is for test calls only. Keep its link and token private.

## Settings

| Where | Setting | For |
|---|---|---|
| backend | pipeline WebSocket address | building `ws_url` |
| backend | pipeline secret | checking the `Authorization` header |
| pipeline | `PIPELINE_BACKEND_URL` | where to send claim and result |
| pipeline | `PIPELINE_BACKEND_SECRET` | the same secret for claims, results and voice checks |
| pipeline | `PIPELINE_VOICE_CHECK_LOCK_SECONDS` | how long a voice check waits to acquire the GPU |

The pipeline runs on a rented GPU machine, so the backend must be reachable
from the internet over `https` for this to work. Without
`PIPELINE_BACKEND_URL` the pipeline uses one fixed token and voice file
(`DevCalls`), which is how it is tested today.

## Still open

- Whether to add a `scoring` status between `in_progress` and `completed`.
  Not needed for the flow above.

AI-assisted documentation (written with Claude Code), cited per the CSC398 AI
policy.
AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
