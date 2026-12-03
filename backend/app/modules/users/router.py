"""Current-user profile and onboarding routes.

AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal, NoReturn

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import ValidationError

from app.core.auth import AuthenticatedUser, get_current_user
from app.core.errors import NOT_FOUND_RESPONSES, Responses, database_unavailable
from app.integrations.supabase import (
    SupabaseConflictError,
    SupabaseDatabase,
    SupabaseUnavailableError,
    get_supabase_db,
)
from app.modules.users.schemas import (
    ConflictDetail,
    ConflictResponse,
    InvalidNamesDetail,
    InvalidNamesResponse,
    OnboardingRequest,
    SignUpNames,
    UpdateProfileRequest,
    UserProfileResponse,
)
from app.modules.verification.service import SETTLED, latest_verification
from app.modules.voices.status import VOICE_APPROVAL_COLUMNS, effective_status

router = APIRouter(prefix="/users/me", tags=["Users"])

CurrentUser = Annotated[AuthenticatedUser, Depends(get_current_user)]
SupabaseDb = Annotated[SupabaseDatabase, Depends(get_supabase_db)]

PROFILE_COLUMNS = (
    "id,username,first_name,last_name,preferred_language,verified_at,onboarding_answers,"
    "created_at,"
    # One-to-one (voices.user_id is unique), so PostgREST embeds an object or null.
    f"voice:voices({VOICE_APPROVAL_COLUMNS})"
)
# Default Postgres names for the primary key and the unique username constraint.
PROFILE_EXISTS_CONSTRAINT = "users_pkey"
USERNAME_TAKEN_CONSTRAINT = "users_username_key"

ONBOARDING_CONFLICT_RESPONSES: Responses = {
    status.HTTP_409_CONFLICT: {
        "model": ConflictResponse,
        "description": (
            "The user has already finished onboarding (`profile_exists`), or the "
            "username is taken (`username_taken`)."
        ),
    }
}
INVALID_NAMES_RESPONSES: Responses = {
    status.HTTP_422_UNPROCESSABLE_CONTENT: {
        "model": InvalidNamesResponse,
        "description": (
            "The request body is invalid, or (`detail.code = \"invalid_names\"`) the "
            "user's Supabase metadata has no valid `first_name` and `last_name`."
        ),
    }
}
PROFILE_UPDATE_CONFLICT_RESPONSES: Responses = {
    status.HTTP_409_CONFLICT: {
        "model": ConflictResponse,
        "description": (
            "The username is taken (`username_taken`), or the first or last name can't change "
            "(`name_locked`): the user's identity is verified, or a verification is in "
            "progress, and the provider checked the ID against the current name."
        ),
    }
}
PROFILE_NOT_FOUND_RESPONSES: Responses = {
    status.HTTP_404_NOT_FOUND: {
        **NOT_FOUND_RESPONSES[status.HTTP_404_NOT_FOUND],
        "description": "The user has not finished onboarding, so has no profile yet.",
    }
}


@router.get("", response_model=UserProfileResponse, responses=PROFILE_NOT_FOUND_RESPONSES)
async def get_user_info(
    request: Request, user: CurrentUser, supabase_db: SupabaseDb
) -> UserProfileResponse:
    """Return the current user's profile.

    Returns `404` if the user has not finished onboarding, because the profile
    is only created then.
    """
    try:
        rows = await supabase_db.select("users", {"id": f"eq.{user.user_id}"}, PROFILE_COLUMNS)
    except SupabaseUnavailableError:
        database_unavailable()
    if not rows:
        _profile_not_found()
    return _to_profile(rows[0], allow_mock=request.app.state.settings.voice_check_mock)


@router.patch(
    "",
    response_model=UserProfileResponse,
    responses=PROFILE_NOT_FOUND_RESPONSES | PROFILE_UPDATE_CONFLICT_RESPONSES,
)
async def edit_user_info(
    payload: UpdateProfileRequest, request: Request, user: CurrentUser, supabase_db: SupabaseDb
) -> UserProfileResponse:
    """Update the current user's profile.

    Only the fields that are sent are changed. Send `"onboarding_answers": null`
    to remove the stored answers; the user is not sent back through onboarding.

    Identity verification checks the ID against the first and last name, so
    they can't change once the user is verified, or while a verification is in
    progress (`409 name_locked`). Sending the current name is allowed.
    """
    values = payload.model_dump(exclude_unset=True)
    if not values:
        return await get_user_info(request, user, supabase_db)
    filters = {"id": f"eq.{user.user_id}"}
    renames = await _renames(supabase_db, user, values)
    if renames:
        # Also checked in the update itself, in case verification finished meanwhile.
        filters["verified_at"] = "is.null"
    try:
        rows = await supabase_db.update("users", filters, values, PROFILE_COLUMNS)
    except SupabaseUnavailableError:
        database_unavailable()
    except SupabaseConflictError as exc:
        if exc.constraint == USERNAME_TAKEN_CONSTRAINT:
            _username_taken()
        raise
    if not rows:
        if renames:
            _name_locked_verified()
        _profile_not_found()
    return _to_profile(rows[0], allow_mock=request.app.state.settings.voice_check_mock)


async def _renames(
    supabase_db: SupabaseDatabase, user: AuthenticatedUser, values: dict[str, Any]
) -> bool:
    """Check a profile update's name change before it is written.

    Identity verification sends Didit the profile's first and last name, and
    Didit declines an ID that shows a different one. This keeps that check
    meaningful: once a name has been checked, it can't be swapped for another.

    Returns False when `values` don't change the name: no `first_name` or
    `last_name` is sent, or the ones sent equal the stored ones (so a form that
    sends every field unchanged still works). Returns True when the name
    changes and may. The caller then also requires `verified_at` to be null in
    the update itself, in case the user became verified after this check.

    Raises `409 name_locked` when the name changes but can't:

    - the user is verified;
    - their latest verification session is unsettled (not started, in
      progress, in review...). Didit reuses an unfinished session, which still
      carries the name it was created with.

    After a declined, expired or abandoned session the name may change, so a
    user declined over a typo can correct it and verify again.

    Raises `404` if the user has no profile, and `503` if the database is
    unreachable or returns a malformed row.
    """
    names = {key: values[key] for key in ("first_name", "last_name") if key in values}
    if not names:
        return False
    try:
        rows = await supabase_db.select(
            "users", {"id": f"eq.{user.user_id}"}, "first_name,last_name,verified_at"
        )
        if not rows:
            _profile_not_found()
        current = rows[0]
        if all(current[key] == value for key, value in names.items()):
            return False
        verified = current["verified_at"] is not None
        latest = None if verified else await latest_verification(supabase_db, user.user_id)
        # Declined, expired or abandoned sessions are over: a user declined for
        # a name mismatch can correct their name and verify again.
        in_progress = latest is not None and latest["status"] not in SETTLED
    except (SupabaseUnavailableError, KeyError, TypeError):  # unreachable, or a malformed row
        database_unavailable()
    if verified:
        _name_locked_verified()
    if in_progress:
        _conflict(
            "name_locked",
            "Your name can't be changed while your identity verification is in progress.",
        )
    return True


def _name_locked_verified() -> NoReturn:
    _conflict("name_locked", "Your name can't be changed after your identity is verified.")


@router.post(
    "/onboarding",
    response_model=UserProfileResponse,
    status_code=status.HTTP_201_CREATED,
    responses=ONBOARDING_CONFLICT_RESPONSES | INVALID_NAMES_RESPONSES,
)
async def finish_onboarding(
    payload: OnboardingRequest, request: Request, user: CurrentUser, supabase_db: SupabaseDb
) -> UserProfileResponse:
    """Create the current user's profile from their onboarding answers and return it.

    The first and last name are taken from the user's Supabase metadata, set at
    sign-up. Records that the user accepted the current privacy policy. Can only
    be done once per user.
    """
    names = _sign_up_names(user.user_metadata)
    row = {
        "id": str(user.user_id),
        "username": payload.username,
        "first_name": names.first_name,
        "last_name": names.last_name,
        "onboarding_answers": payload.answers,
        "privacy_policy_version": request.app.state.settings.privacy_policy_version,
        "privacy_policy_accepted_at": datetime.now(UTC).isoformat(),
    }
    try:
        created = await supabase_db.insert("users", row, PROFILE_COLUMNS)
    except SupabaseUnavailableError:
        database_unavailable()
    except SupabaseConflictError as exc:
        if exc.constraint == PROFILE_EXISTS_CONSTRAINT:
            _conflict("profile_exists", "Onboarding is already finished.")
        if exc.constraint == USERNAME_TAKEN_CONSTRAINT:
            _username_taken()
        raise
    return _to_profile(created, allow_mock=request.app.state.settings.voice_check_mock)


def _sign_up_names(metadata: dict[str, Any]) -> SignUpNames:
    """The names from the user's metadata.

    The sign-up form saves them inside `display_name`; they can also be at the top level.
    """
    for source in (metadata.get("display_name"), metadata):
        try:
            return SignUpNames.model_validate(source)
        except ValidationError:
            continue
    _invalid_names()


def _to_profile(row: dict[str, Any], *, allow_mock: bool) -> UserProfileResponse:
    try:
        return UserProfileResponse(
            user_id=row["id"],
            username=row["username"],
            first_name=row["first_name"],
            last_name=row["last_name"],
            preferred_language=row["preferred_language"],
            verified=row["verified_at"] is not None,
            onboarding_answers=row["onboarding_answers"],
            created_at=row["created_at"],
            voice_status=_voice_status(row.get("voice"), allow_mock=allow_mock),
        )
    except (KeyError, ValidationError):
        # A row missing columns or holding invalid values is a malformed response.
        database_unavailable()


def _invalid_names() -> NoReturn:
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=InvalidNamesDetail(
            message=(
                "Your account has no valid first and last name. Set `first_name` and "
                "`last_name` (1–50 characters each) in your Supabase user metadata."
            )
        ).model_dump(),
    )


def _voice_status(voice: Any, *, allow_mock: bool) -> str | None:
    # Accept a one-item list too, in case PostgREST does not detect the one-to-one.
    if isinstance(voice, list):
        voice = voice[0] if voice else None
    return effective_status(voice, allow_mock=allow_mock) if isinstance(voice, dict) else None


def _profile_not_found() -> NoReturn:
    raise HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail="No profile yet. Finish onboarding to create it.",
    )


def _username_taken() -> NoReturn:
    _conflict("username_taken", "That username is taken.")


def _conflict(
    code: Literal["profile_exists", "username_taken", "name_locked"], message: str
) -> NoReturn:
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail=ConflictDetail(code=code, message=message).model_dump(),
    )
