# Voice script check

To enroll a voice, read a fresh, English-only script issued to your account. The backend prepares
the recording for cloning and sends that exact WAV to the voice pipeline. The pipeline transcribes
it and compares the words with the script. The backend saves the checked WAV only after a pass.

A fresh script helps block ordinary captured recordings. A match gives no proof of identity,
liveness, or consent. Live cloning, splicing, and trickery can still work. The check covers app
enrollment. Keep the test operator tool (`DevCalls`) link and token private.

Voices enrolled before the check need to be recorded again. Calls use the default voice until the
owner enrolls a recording approved by the real pipeline. Old recordings stay in private Storage
until the owner replaces or deletes them. The local mock can exercise the enrollment flow, but
calls always use the default voice for mock-approved recordings.

The default cutoff of `0.7` is provisional. First calibrate it on a developer's own GPU, without a
pod, using real recordings from consenting speakers. Compare matching and mismatched recordings
under realistic recording conditions before settling on a cutoff. In the next pod session, check
clone quality with accepted samples, how enrollment checks affect live calls, and how long an
upload takes end to end.

## Frontend handoff

Send `Authorization: Bearer <Supabase access token>` on every request below. The backend makes the
GPU request itself. Keep the pipeline origin and shared secret in server settings.

1. `POST /api/v1/users/me/voice/script` needs no body. `201 Created` returns `id` (UUID), `text`
   (the English script to display verbatim), and `expires_at` (timestamp). The default lifetime is
   10 minutes. A new script supersedes the previous unused one. Request one when the user is ready
   to record. The default limit is 10 scripts per rolling hour and is approximate when requests
   overlap. An issuance request prunes that user's scripts older than 24 hours.
2. Ask the user to read the script aloud in their own voice. Ask for consent with an unchecked
   checkbox and require the user to check it before submitting. Example wording follows.

   > This is my own voice, and I agree to let the app clone it for simulated scam calls. The app
   > sends my prepared recording to its GPU service to check that I read the script. If it passes,
   > the app stores the recording so it can be used in simulations I consent to. I can replace or
   > delete my recording in the app.

   The GPU service keeps the recording and transcript in memory for the check and discards them
   afterward. It returns a score and a model version to the backend. The browser receives the
   enrollment status.
3. `PUT /api/v1/users/me/voice` accepts `multipart/form-data`. Use the file part `audio`, the
   text field `script_id` with the issued UUID, and the text field `owner_consent` with `true`
   from the checked box. Let the browser set the multipart boundary when using `FormData`.
   Accepted formats are WebM, MP4/M4A, Ogg, MP3, FLAC, and WAV. Defaults are a 10 MiB file limit,
   at most 60 seconds recorded, at least 10 seconds of speech after trimming silence and shortening
   pauses, and enough volume to be heard. The API keeps at most 30 seconds of prepared audio.
   `200 OK` returns the voice status and replaces any previous voice.
4. `GET /api/v1/users/me/voice` returns the same voice status on `200 OK`. Both responses contain
   `status`, `error_message` (string or null), `sample_duration_seconds` (number or null),
   `owner_consent_at` (timestamp), and `updated_at` (timestamp). `GET /api/v1/users/me` also
   returns `voice_status`, which reflects these states and is `null` when there is no voice.

   | Voice status | What to show |
   |---|---|
   | `ready` | Show successful enrollment. A real-approved recording is ready to use in calls. |
   | `failed` | Show `error_message` when present. Offer to request a script and record again. An old unchecked recording shows `Record your voice again`. |
   | `uploaded`, `training` | Reserved for future processing. If received, show that the voice is pending. |
   | No voice (`404 voice_not_found` on GET, `null` in the profile) | Offer to start enrollment. |

5. `DELETE /api/v1/users/me/voice` needs no body. `204 No Content` means no voice was found or
   deletion succeeded. An upload that found no voice before its check can still save its checked
   sample afterward, even if this request deleted a newer sample. Wait for all uploads to finish
   before deleting, then refresh voice status.

Feature errors use `detail.code` and `detail.message`. Shared auth and service errors can have a
string `detail`, and field validation returns a list in `detail`.

| HTTP status and code | Request | What to do |
|---|---|---|
| `400 owner_consent_required` | Upload | Ask the owner to confirm consent. Keep the current script while it is valid. |
| `400 audio_too_short` | Upload | Record the same script again with enough speech. |
| `400 audio_too_long` | Upload | Record the same script again within the time limit. |
| `400 audio_too_quiet` | Upload | Record the same script closer to the microphone and speak clearly. |
| `400 script_mismatch` | Upload | Ask for a new script and record it again. The old script was used and the previous voice remains. |
| `400` (multipart parse error) or `422` (validation errors) | Upload | Rebuild the form with a file, valid UUID, and consent from the checkbox. Keep the script while it is valid. |
| `401` (missing, invalid, or expired token) | All | Refresh the session or ask the user to sign in again. |
| `404 voice_not_found` | Get | Show the enrollment action. |
| `409 profile_required` | Issue or upload | Finish onboarding, then request a script and record. |
| `409 script_changed` | Issue | Ask for a script again and display the newly returned text. Another request changed the previous script. |
| `409 script_unusable` | Upload | Request a new script and record it. The ID can be unknown, used, expired, or owned by another account. |
| `409 voice_changed` | Upload | Refresh voice status, then request a new script and make a new recording. |
| `409 voice_changed` | Delete | Refresh voice status and let the user retry deletion for the current recording. |
| `413 file_too_large` or `413 request_too_large` | Upload | Record a smaller file and keep the current script while it is valid. |
| `415 unsupported_audio` | Upload | Record again in a supported format. Keep the current script while it is valid. |
| `429 too_many_voice_scripts` | Issue | Wait for the rolling hourly limit to clear, then request a script. |
| `429 upload_in_progress` | Upload | Wait for the other upload to finish, then check voice status and retry if needed. |
| `503 audio_processing_unavailable` | Upload | Try the same recording and script again after a short wait, while the script is valid. |
| `503 voice_check_unavailable` | Issue | Show that voice checking is temporarily unavailable and let the user retry issuance later. |
| `503 voice_check_unavailable` | Upload | Keep the **same recording and `script_id`** and retry shortly, up to `expires_at`. The server tries to release the script once, so it may already be used. If a retry returns `script_unusable`, or the script has expired, request a new script and record it. |
| `503` (auth, database, or Storage unavailable) | All | Try again later. After an upload or delete, refresh voice status first since the write may already have finished. If a retried upload returns `script_unusable`, request a new script and record it. |
| `500` or network failure | All | Show a temporary error. Check voice status after an interrupted upload or deletion before offering another attempt. |

Prevent double submissions and avoid immediately requesting another script on a transient upload
error. Invalid audio is rejected before the script is used. An interrupted upload or a save failure
after a passing check may leave the script used.

## Release and cutover on Cloud Run

1. Apply `supabase/migrations/0008_voice_script_checks.sql` to the release database first. The
   gated backend needs `voice_scripts` and the two approval columns on `voices`. The migration
   leaves existing rows and recordings in place. Approval ties the stored object key to the
   exact recording checked, so keep keys immutable in the private samples bucket.
2. Deploy the real pipeline in backend mode. Set `PIPELINE_BACKEND_URL` to the backend service
   origin reachable from the pipeline and configure `PIPELINE_BACKEND_SECRET`. The new backend
   needs the authenticated `POST /voice-check` route as well as the call protocol. Verify the
   pipeline serves the check at its intended HTTPS origin before configuring the backend to send
   recordings there. Use the shared secret only with the trusted pipeline and backend.
3. Stage the gated backend image as a new Cloud Run revision with zero service traffic. Set
   `PIPELINE_HTTP_URL` to the verified pipeline HTTPS origin, `PIPELINE_WS_URL` to its browser
   WSS address, `PIPELINE_BACKEND_SECRET` to the matching secret, and `VOICE_CHECK_MOCK=false`.
   Verify the effective settings before sending audio. Test script issuance and a real enrollment
   with a dedicated test account. Send test call creation and claim requests directly to the
   staged revision. The pipeline still claims through the service URL, which serves the previous
   revision at this point. Verify `voice_url` is null for an unchecked or mock-approved voice and a
   signed link for a real-approved voice. Stage the frontend with the scripted upload flow and
   consent wording so it can switch with the backend.
4. Send 100% of backend service traffic to the new revision and release the matching frontend.
   Remove tags pointing at old backend revisions, including any tags used for earlier tests.
   A tagged URL can reach its revision with zero traffic on the service URL. Smoke test a call
   through the service URL after the switch. Route future traffic only to revisions that enforce
   the check, with the emergency procedure below for the old image.
5. Once the old revision is unreachable and its in-flight claims have finished, wait out both
   `CALL_CLAIM_VALID_SECONDS` (default 120) and `CALL_VOICE_URL_VALID_SECONDS` (default 300), using
   the values that were in effect on that revision. Already issued tokens and signed links can
   remain valid after the traffic switch. Let existing calls finish if they already loaded a voice
   before declaring the cutover complete.

## Emergency rollback

1. If active call results matter, let the pipeline finish those calls and report their results
   before moving traffic. The rollback revision will reject pipeline requests.
2. Deploy the old image as a **new** Cloud Run revision with zero service traffic. Set both
   `PIPELINE_WS_URL` and `PIPELINE_BACKEND_SECRET` to explicit empty strings on that revision.
   Check the revision's settings for inherited values or secret references. The empty WebSocket
   setting blocks issuing new call tokens and the empty secret blocks claiming queued calls.
3. If the old image accepts unchecked uploads, keep public enrollment unavailable during the
   rollback. Before exposing the candidate, block direct voice uploads at ingress as well as in
   the UI, including through the Cloud Run service and tag URLs. If you cannot enforce that, keep
   serving gated code while preparing a fix.
4. Before moving service traffic, reach the candidate via a temporary test tag and verify both
   routes return `503` with `detail.code` equal to `calls_unavailable`. Use an authenticated
   `POST /api/v1/calls` with a valid request for the first probe. For the second, send a valid
   claim-shaped request to `POST /api/v1/internal/calls/{id}/claim`, including the previous
   pipeline bearer, using test values for the call ID and token. The guard must reject the
   request before any call or voice lookup.
5. Once the candidate passes its checks, send service traffic only to that new rollback revision
   and remove temporary and old tags. Keep the database migration in place so a gated revision can
   take over again. Restore calls and enrollment together with a gated backend and compatible
   frontend.

AI-assisted documentation (written with Codex), cited per the CSC398 AI policy.
