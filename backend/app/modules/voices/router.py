"""Endpoints for the current user's voice script and reference sample.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

import logging
from datetime import datetime, timedelta
from random import SystemRandom
from typing import Annotated, Any, NoReturn
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, Request, UploadFile, status
from pydantic import ValidationError

from app.core import clock
from app.core.auth import AuthenticatedUser, get_current_user
from app.core.config import Settings
from app.core.errors import (
    SERVICE_UNAVAILABLE_RESPONSES,
    api_error,
    error_responses,
    merge_responses,
)
from app.integrations.supabase import (
    SupabaseConflictError,
    SupabaseDatabase,
    SupabaseDatabaseError,
    SupabaseForeignKeyError,
    SupabaseStorage,
    SupabaseUnavailableError,
    get_supabase_db,
    get_supabase_storage,
)
from app.integrations.voice_pipeline import (
    VOICE_CHECK_UNAVAILABLE,
    VoiceChecker,
    VoiceCheckUnavailableError,
    get_voice_checker,
    voice_check_unavailable,
)
from app.modules.consents.service import DATABASE_NOW
from app.modules.voices.audio import (
    SUPPORTED_FORMATS,
    AudioDecoder,
    AudioProcessingUnavailableError,
    DecodeInProgressError,
)
from app.modules.voices.schemas import VoiceResponse, VoiceScriptResponse
from app.modules.voices.scripts import generate_script
from app.modules.voices.status import RECORD_AGAIN, VOICE_APPROVAL_COLUMNS, effective_status

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/users/me/voice", tags=["Voice"])

CurrentUser = Annotated[AuthenticatedUser, Depends(get_current_user)]
SupabaseDb = Annotated[SupabaseDatabase, Depends(get_supabase_db)]
Storage = Annotated[SupabaseStorage, Depends(get_supabase_storage)]
Checker = Annotated[VoiceChecker, Depends(get_voice_checker)]

VOICE_COLUMNS = (
    "id,error_message,sample_duration_seconds,voice_owner_consent_at,updated_at,"
    f"model_storage_path,{VOICE_APPROVAL_COLUMNS}"
)
SCRIPT_COLUMNS = "id,text,expires_at"
ONE_VOICE_PER_USER_CONSTRAINT = "voices_user_id_key"
PROFILE_REQUIRED = ("profile_required", "Finish onboarding first.")
SCRIPT_UNUSABLE = ("script_unusable", "This script is unavailable. Request a new script.")
SCRIPT_CHANGED = ("script_changed", "Another request changed your script. Request a new script.")
TOO_MANY_SCRIPTS = ("too_many_voice_scripts", "Too many scripts requested. Try again later.")
UPLOAD_VOICE_CHANGED = (
    "voice_changed", "Your voice changed during the upload. Request a new script and make a new recording.",
)
DELETE_VOICE_CHANGED = ("voice_changed", "Your voice changed during deletion. Retry the deletion.")
# Far longer than an upload request normally takes, so a file this old with no
# record pointing to it is a leftover. Not a hard guarantee: a request that
# keeps making slow progress could take longer.
LEFTOVER_GRACE = timedelta(minutes=10)

NOT_FOUND = error_responses(
    status.HTTP_404_NOT_FOUND, ("voice_not_found", "The current user has no voice yet.")
)


@router.post(
    "/script",
    response_model=VoiceScriptResponse,
    status_code=status.HTTP_201_CREATED,
    responses=merge_responses(
        error_responses(status.HTTP_409_CONFLICT, PROFILE_REQUIRED, SCRIPT_CHANGED),
        error_responses(status.HTTP_429_TOO_MANY_REQUESTS, TOO_MANY_SCRIPTS),
        SERVICE_UNAVAILABLE_RESPONSES,
        error_responses(status.HTTP_503_SERVICE_UNAVAILABLE, VOICE_CHECK_UNAVAILABLE),
    ),
)
async def issue_voice_script(
    request: Request, user: CurrentUser, checker: Checker, supabase_db: SupabaseDb
) -> VoiceScriptResponse:
    """Issue a fresh script to read aloud. Any unused script is superseded.

    The hourly issuance limit is approximate under concurrent requests.
    """
    settings: Settings = request.app.state.settings
    owner = {"user_id": f"eq.{user.user_id}"}
    now = clock.now()
    await supabase_db.delete(
        "voice_scripts", {**owner, "created_at": f"lt.{clock.to_iso(now - timedelta(days=1))}"}, "id"
    )
    # Check for the quota's last row without fetching the preceding rows.
    if await supabase_db.select(
        "voice_scripts",
        {**owner, "created_at": f"gte.{clock.to_iso(now - timedelta(hours=1))}"},
        "id",
        limit=1,
        offset=settings.voice_scripts_per_hour - 1,
    ):
        api_error(status.HTTP_429_TOO_MANY_REQUESTS, *TOO_MANY_SCRIPTS)
    await supabase_db.update(
        "voice_scripts", {**owner, "used_at": "is.null"}, {"used_at": DATABASE_NOW}, "id"
    )
    try:
        row = await supabase_db.insert(
            "voice_scripts",
            {
                "user_id": str(user.user_id),
                "text": generate_script(SystemRandom()),
                "expires_at": clock.to_iso(
                    clock.now() + timedelta(seconds=settings.voice_script_valid_seconds)
                ),
            },
            SCRIPT_COLUMNS,
        )
        return VoiceScriptResponse.model_validate(row)
    except SupabaseForeignKeyError:
        api_error(status.HTTP_409_CONFLICT, *PROFILE_REQUIRED)
    except SupabaseConflictError:
        api_error(status.HTTP_409_CONFLICT, *SCRIPT_CHANGED)
    except (SupabaseDatabaseError, ValidationError) as exc:
        logger.error("Could not issue a voice script (%s).", type(exc).__name__)
        voice_check_unavailable()


@router.put(
    "",
    response_model=VoiceResponse,
    responses=merge_responses(
        error_responses(
            status.HTTP_400_BAD_REQUEST,
            ("owner_consent_required", "`owner_consent` was not `true`."),
            ("audio_too_short", "The recording is shorter than the minimum length."),
            ("audio_too_long", "The recording is longer than the maximum length."),
            ("audio_too_quiet", "The recording is silent or almost silent."),
            ("script_mismatch", "The recording did not match the issued script."),
        ),
        error_responses(
            status.HTTP_409_CONFLICT,
            PROFILE_REQUIRED,
            SCRIPT_UNUSABLE,
            UPLOAD_VOICE_CHANGED,
        ),
        error_responses(
            status.HTTP_413_CONTENT_TOO_LARGE,
            ("file_too_large", "The file is larger than the maximum size."),
        ),
        error_responses(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            ("unsupported_audio", f"The file is not {SUPPORTED_FORMATS} audio."),
        ),
        error_responses(
            status.HTTP_429_TOO_MANY_REQUESTS,
            ("upload_in_progress", "Another upload by this user is still being processed."),
        ),
        # Joined with the shared 503 description, which a route's own 503 replaces.
        SERVICE_UNAVAILABLE_RESPONSES,
        error_responses(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            ("audio_processing_unavailable", "The audio decoder is missing or busy; retry."),
            VOICE_CHECK_UNAVAILABLE,
        ),
    ),
)
async def upload_voice_sample(
    audio: Annotated[
        UploadFile,
        File(description=f"Reference recording of the user's own voice: {SUPPORTED_FORMATS}."),
    ],
    owner_consent: Annotated[
        bool,
        Form(
            description=(
                "Must be `true`: the user confirms the recording is their own voice "
                "and agrees to it being cloned for simulated calls."
            )
        ),
    ],
    script_id: Annotated[UUID, Form(description="Script issued by POST /users/me/voice/script.")],
    request: Request,
    user: CurrentUser,
    checker: Checker,
    supabase_db: SupabaseDb,
    storage: Storage,
) -> VoiceResponse:
    """Upload the current user's voice reference sample, replacing any previous one.

    The file is decoded and tidied (silence at the ends cut, long pauses
    shortened, at most 30 seconds kept, leveled), then checked (length and
    loudness). The pipeline checks the final mono WAV against the issued
    script before anything is stored. A mismatch uses the script up and
    leaves any existing sample in place. A successful replacement deletes
    the previous sample and anything derived from it.

    An upload that found no voice before its check can still save its checked
    sample after a deletion, even if the deletion removed a newer sample.
    Wait for all uploads to finish before deleting, then refresh voice status.
    """
    settings: Settings = request.app.state.settings
    if not owner_consent:
        api_error(
            status.HTTP_400_BAD_REQUEST,
            "owner_consent_required",
            "Confirm that this is your own voice and that you agree to it being cloned.",
        )
    data = await audio.read(settings.voice_sample_max_bytes + 1)
    if len(data) > settings.voice_sample_max_bytes:
        api_error(
            status.HTTP_413_CONTENT_TOO_LARGE,
            "file_too_large",
            f"The file must be at most {settings.voice_sample_max_bytes} bytes.",
        )
    try:
        decoder: AudioDecoder = request.app.state.audio_decoder
        info = await decoder.decode(
            data,
            owner=user.user_id,
            ffmpeg_path=settings.ffmpeg_path,
            sample_rate=settings.voice_sample_rate,
            max_seconds=settings.voice_sample_max_seconds,
        )
    except DecodeInProgressError:
        api_error(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "upload_in_progress",
            "Your previous recording is still being processed. Wait for it to finish.",
        )
    except AudioProcessingUnavailableError:
        logger.exception("Could not decode an uploaded voice sample.")
        api_error(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "audio_processing_unavailable",
            "Your recording could not be processed right now. Try again shortly.",
        )
    if info is None:
        api_error(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            "unsupported_audio",
            f"Upload {SUPPORTED_FORMATS} audio.",
        )
    if info.recorded_seconds > settings.voice_sample_max_seconds:
        api_error(
            status.HTTP_400_BAD_REQUEST,
            "audio_too_long",
            f"The recording must be at most {settings.voice_sample_max_seconds:g} seconds long.",
        )
    # Loudness before length: a silent recording tidies to nothing, which is
    # better reported as silent than as short.
    if info.loudness_dbfs < settings.voice_sample_min_dbfs:
        api_error(
            status.HTTP_400_BAD_REQUEST,
            "audio_too_quiet",
            "The recording is silent or too quiet. Record again closer to the microphone.",
        )
    if info.duration_seconds < settings.voice_sample_min_seconds:
        api_error(
            status.HTTP_400_BAD_REQUEST,
            "audio_too_short",
            f"The recording needs at least {settings.voice_sample_min_seconds:g} seconds of "
            "speech, not counting silence at the start and end or long pauses.",
        )

    existing = await _find_voice(supabase_db, user.user_id)
    script, used_at = await _claim_script(supabase_db, user.user_id, script_id)
    try:
        score, model = await checker.check(script, info.data)
    except VoiceCheckUnavailableError:
        await _restore_script(supabase_db, user.user_id, script_id, used_at)
        voice_check_unavailable()
    if score < settings.voice_check_min_score:
        api_error(
            status.HTTP_400_BAD_REQUEST,
            "script_mismatch",
            "Request a new script and record yourself reading it aloud.",
        )

    # A new object name per upload, so a failed upload never overwrites the
    # sample the database still points to.
    sample_path = f"{user.user_id}/{uuid4()}.{info.extension}"
    # The converted audio is stored, not the upload.
    await storage.upload(settings.voice_samples_bucket, sample_path, info.data, info.content_type)

    values = {
        "sample_storage_path": sample_path,
        "script_checked_path": sample_path,
        "script_check_model": model,
        "sample_duration_seconds": round(info.duration_seconds, 2),
        "model_storage_path": None,
        # No training step: a sample that passed the checks can be cloned.
        "status": "ready",
        "error_message": None,
        "voice_owner_consent_at": clock.to_iso(clock.now()),
    }
    try:
        if existing is None:
            saved = await _insert_voice(supabase_db, user.user_id, values)
        else:
            saved = await _replace_voice(supabase_db, user.user_id, existing, values)
    except SupabaseUnavailableError:
        # The write may have been saved even though no answer came back, so the
        # new file is kept; the next upload or delete sweeps it if unused.
        raise
    except BaseException:
        await _remove_quietly(storage, settings.voice_samples_bucket, sample_path)
        raise

    try:
        if existing is not None:
            await _remove_voice_files(storage, settings, existing)
        await _sweep_leftovers(storage, settings, user.user_id, keep={sample_path})
    except Exception:
        logger.exception("Could not delete replaced voice files; the next change retries.")
    return _to_voice(saved, allow_mock=settings.voice_check_mock)


@router.get("", response_model=VoiceResponse, responses=NOT_FOUND)
async def get_voice(request: Request, user: CurrentUser, supabase_db: SupabaseDb) -> VoiceResponse:
    """Return the status of the current user's voice."""
    voice = await _find_voice(supabase_db, user.user_id)
    if voice is None:
        _voice_not_found()
    return _to_voice(voice, allow_mock=request.app.state.settings.voice_check_mock)


@router.delete(
    "",
    status_code=status.HTTP_204_NO_CONTENT,
    responses=error_responses(
        status.HTTP_409_CONFLICT,
        DELETE_VOICE_CHANGED,
    ),
)
async def delete_voice(
    request: Request, user: CurrentUser, supabase_db: SupabaseDb, storage: Storage
) -> None:
    """Delete the current user's voice: its stored files, then the record.

    Safe to repeat: it succeeds when there is no voice. If deleting files
    fails, it returns `503` and keeps the record, so retrying finishes the
    deletion. It also deletes files failed earlier requests left behind, once
    they are older than a few minutes (newer ones may belong to an upload
    still in progress). An upload that found no voice before its check can
    still save its checked sample after this request, even if this request
    removed a newer sample. Wait for all uploads to finish before deleting,
    then refresh voice status.
    """
    settings: Settings = request.app.state.settings
    voice = await _find_voice(supabase_db, user.user_id)
    if voice is not None:
        # Files first, while the record still names them: if this fails, a retry
        # finds the same record and deletes them. No other record can point to
        # them, since every upload has its own path.
        await _remove_voice_files(storage, settings, voice)
        path = voice["sample_storage_path"]
        deleted = await supabase_db.delete(
            "voices",
            {
                "id": f"eq.{voice['id']}",
                "user_id": f"eq.{user.user_id}",
                # Only the sample this request read, so a concurrent upload is
                # never left without its record.
                "sample_storage_path": "is.null" if path is None else f"eq.{path}",
            },
            "id",
        )
        if not deleted:
            api_error(status.HTTP_409_CONFLICT, *DELETE_VOICE_CHANGED)

    current = await _find_voice(supabase_db, user.user_id)
    keep = set() if current is None else {
        current["sample_storage_path"], current["model_storage_path"]
    }
    await _sweep_leftovers(storage, settings, user.user_id, keep)


async def _claim_script(
    db: SupabaseDatabase, user_id: UUID, script_id: UUID
) -> tuple[str, str]:
    try:
        claimed = await db.update(
            "voice_scripts",
            {
                "id": f"eq.{script_id}",
                "user_id": f"eq.{user_id}",
                "used_at": "is.null",
                "expires_at": f"gt.{DATABASE_NOW}",
            },
            {"used_at": DATABASE_NOW},
            "text,used_at",
        )
    except (SupabaseUnavailableError, SupabaseDatabaseError) as exc:
        # The update may have committed. Without its returned timestamp there
        # is no safe way to undo it.
        logger.warning("Could not claim a voice script (%s).", type(exc).__name__)
        voice_check_unavailable()
    if not claimed:
        api_error(status.HTTP_409_CONFLICT, *SCRIPT_UNUSABLE)
    script, used_at = claimed[0].get("text"), claimed[0].get("used_at")
    if len(claimed) != 1 or not isinstance(script, str) or not isinstance(used_at, str):
        voice_check_unavailable()
    try:
        if datetime.fromisoformat(used_at).tzinfo is None:
            raise ValueError
    except ValueError:
        voice_check_unavailable()
    return script, used_at


async def _restore_script(
    db: SupabaseDatabase, user_id: UUID, script_id: UUID, used_at: str
) -> None:
    try:
        await db.update(
            "voice_scripts",
            {"id": f"eq.{script_id}", "user_id": f"eq.{user_id}", "used_at": f"eq.{used_at}"},
            {"used_at": None},
            "id",
        )
    except Exception as exc:
        logger.warning("Could not restore a voice script (%s).", type(exc).__name__)


async def _find_voice(supabase_db: SupabaseDatabase, user_id: UUID) -> dict[str, Any] | None:
    rows = await supabase_db.select("voices", {"user_id": f"eq.{user_id}"}, VOICE_COLUMNS)
    return rows[0] if rows else None


async def _insert_voice(
    supabase_db: SupabaseDatabase, user_id: UUID, values: dict[str, Any]
) -> dict[str, Any]:
    try:
        return await supabase_db.insert(
            "voices", {**values, "user_id": str(user_id)}, VOICE_COLUMNS
        )
    except SupabaseForeignKeyError:
        api_error(status.HTTP_409_CONFLICT, *PROFILE_REQUIRED)
    except SupabaseConflictError as exc:
        if exc.constraint == ONE_VOICE_PER_USER_CONSTRAINT:
            api_error(status.HTTP_409_CONFLICT, *UPLOAD_VOICE_CHANGED)
        raise


async def _replace_voice(
    supabase_db: SupabaseDatabase,
    user_id: UUID,
    existing: dict[str, Any],
    values: dict[str, Any],
) -> dict[str, Any]:
    old_path = existing["sample_storage_path"]
    rows = await supabase_db.update(
        "voices",
        {
            "id": f"eq.{existing['id']}",
            "user_id": f"eq.{user_id}",
            # Only replace the sample this request read, so two uploads at the
            # same time cannot both win and orphan a file.
            "sample_storage_path": "is.null" if old_path is None else f"eq.{old_path}",
        },
        values,
        VOICE_COLUMNS,
    )
    if not rows:
        api_error(status.HTTP_409_CONFLICT, *UPLOAD_VOICE_CHANGED)
    return rows[0]


async def _remove_quietly(storage: SupabaseStorage, bucket: str, path: str) -> None:
    try:
        await storage.remove(bucket, [path])
    except Exception:
        logger.exception("Could not delete %s from Storage bucket %s.", path, bucket)


async def _remove_voice_files(
    storage: SupabaseStorage, settings: Settings, voice: dict[str, Any]
) -> None:
    for bucket, path in (
        (settings.voice_samples_bucket, voice["sample_storage_path"]),
        (settings.voice_models_bucket, voice["model_storage_path"]),
    ):
        if path:
            await storage.remove(bucket, [path])


async def _sweep_leftovers(
    storage: SupabaseStorage, settings: Settings, user_id: UUID, keep: set[str | None]
) -> None:
    """Delete files in the user's folders that failed requests left behind.

    Only files older than LEFTOVER_GRACE are deleted: a newer one may belong to
    an upload still in progress that has not saved its record yet.
    """
    cutoff = clock.now() - LEFTOVER_GRACE
    for bucket in (settings.voice_samples_bucket, settings.voice_models_bucket):
        objects = await storage.list_folder(bucket, str(user_id))
        stale = [
            item["path"]
            for item in objects
            if item["path"] not in keep
            and item["created_at"] is not None
            and datetime.fromisoformat(item["created_at"]) < cutoff
        ]
        await storage.remove(bucket, stale)


def _to_voice(row: dict[str, Any], *, allow_mock: bool) -> VoiceResponse:
    status = effective_status(row, allow_mock=allow_mock)
    return VoiceResponse(
        status=status,
        error_message=RECORD_AGAIN if status != row["status"] else row["error_message"],
        sample_duration_seconds=row["sample_duration_seconds"],
        owner_consent_at=row["voice_owner_consent_at"],
        updated_at=row["updated_at"],
    )


def _voice_not_found() -> NoReturn:
    api_error(status.HTTP_404_NOT_FOUND, "voice_not_found", "You have not uploaded a voice yet.")
