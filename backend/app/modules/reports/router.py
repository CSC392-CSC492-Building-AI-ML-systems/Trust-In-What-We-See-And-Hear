"""Reporting another user.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
"""

from typing import Annotated, NoReturn

from fastapi import APIRouter, Depends, Query, Request, status

from app.api.schemas import Page, Pagination
from app.core.auth import AuthenticatedUser, get_current_user
from app.core.errors import api_error, error_responses
from app.integrations.supabase import (
    SupabaseConflictError,
    SupabaseDatabase,
    SupabaseForeignKeyError,
    get_supabase_db,
)
from app.modules.reports.schemas import ReportCreate, ReportDetails, ReportResponse
from app.modules.users.public import PUBLIC_USER_COLUMNS, to_public_user

router = APIRouter(prefix="/reports", tags=["Reports"])

CurrentUser = Annotated[AuthenticatedUser, Depends(get_current_user)]
SupabaseDb = Annotated[SupabaseDatabase, Depends(get_supabase_db)]

REPORT_PAIR_CONSTRAINT = "user_reports_pair_idx"

REPORT_COLUMNS = "id,reporter_id,reported_user_id,reason,created_at"
REPORT_DETAILS_COLUMNS = (
    "id,reason,created_at,"
    f"reporter:users!user_reports_reporter_id_fkey({PUBLIC_USER_COLUMNS}),"
    f"reported_user:users!user_reports_reported_user_id_fkey({PUBLIC_USER_COLUMNS})"
)


async def require_admin(request: Request, user: CurrentUser) -> None:
    if user.user_id not in request.app.state.settings.admin_user_ids:
        api_error(status.HTTP_403_FORBIDDEN, "admin_only", "Only admins can read reports.")


@router.post(
    "",
    response_model=ReportResponse,
    status_code=status.HTTP_201_CREATED,
    responses={
        **error_responses(
            status.HTTP_400_BAD_REQUEST,
            ("cannot_report_self", "The reported user is the current user."),
        ),
        **error_responses(
            status.HTTP_404_NOT_FOUND, ("user_not_found", "No user has this ID.")
        ),
        **error_responses(
            status.HTTP_409_CONFLICT,
            ("profile_required", "The current user has not finished onboarding."),
            ("already_reported", "The current user already reported this user."),
        ),
    },
)
async def report_user(
    payload: ReportCreate, user: CurrentUser, supabase_db: SupabaseDb
) -> ReportResponse:
    """Report another user. They do not have to be a friend, and are not told.

    Each user can be reported once by the same person.
    """
    reported_id = payload.reported_user_id
    if reported_id == user.user_id:
        api_error(
            status.HTTP_400_BAD_REQUEST, "cannot_report_self", "You cannot report yourself."
        )
    rows = await supabase_db.select(
        "users", {"id": f"in.({user.user_id},{reported_id})"}, "id"
    )
    found = {row["id"] for row in rows}
    if str(user.user_id) not in found:
        api_error(status.HTTP_409_CONFLICT, "profile_required", "Finish onboarding first.")
    if str(reported_id) not in found:
        _user_not_found()
    try:
        created = await supabase_db.insert(
            "user_reports",
            {
                "reporter_id": str(user.user_id),
                "reported_user_id": str(reported_id),
                "reason": payload.reason,
            },
            REPORT_COLUMNS,
        )
    except SupabaseForeignKeyError:
        # A user's account was deleted since the check above.
        _user_not_found()
    except SupabaseConflictError as exc:
        if exc.constraint == REPORT_PAIR_CONSTRAINT:
            api_error(
                status.HTTP_409_CONFLICT,
                "already_reported",
                "You have already reported this user.",
            )
        raise
    return ReportResponse(**created)


@router.get(
    "",
    response_model=Page[ReportDetails],
    dependencies=[Depends(require_admin)],
    responses=error_responses(
        status.HTTP_403_FORBIDDEN,
        ("admin_only", "The current user is not in the backend's `ADMIN_USER_IDS`."),
    ),
)
async def get_reports(
    pagination: Annotated[Pagination, Query()], supabase_db: SupabaseDb
) -> Page[ReportDetails]:
    """List every report with the reported user, newest first. Admins only.

    A user reported by several people appears once per report.
    """
    rows = await supabase_db.select(
        "user_reports",
        {},
        REPORT_DETAILS_COLUMNS,
        order="created_at.desc,id",
        limit=pagination.limit,
        offset=pagination.offset,
    )
    return Page(
        items=[
            ReportDetails(
                id=row["id"],
                reporter=to_public_user(row["reporter"]),
                reported_user=to_public_user(row["reported_user"]),
                reason=row["reason"],
                created_at=row["created_at"],
            )
            for row in rows
        ],
        limit=pagination.limit,
        offset=pagination.offset,
    )


def _user_not_found() -> NoReturn:
    api_error(status.HTTP_404_NOT_FOUND, "user_not_found", "No user has that ID.")
