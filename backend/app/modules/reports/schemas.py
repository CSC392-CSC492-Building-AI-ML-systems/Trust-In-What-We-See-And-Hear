"""Request and response shapes for reporting users.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
"""

from datetime import datetime
from typing import Annotated
from uuid import UUID

from pydantic import BaseModel, Field, StringConstraints

from app.api.schemas import RequestModel
from app.modules.users.public import PublicUser

# Matches the check on user_reports.reason.
REASON_MAX_LENGTH = 1000

Reason = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True,
        min_length=1,
        max_length=REASON_MAX_LENGTH,
        # Postgres text cannot hold null characters.
        pattern=r"^[^\x00]*$",
    ),
    Field(description="Why the user is being reported.", examples=["Pretending to be my friend."]),
]


class ReportCreate(RequestModel):
    """The user making the report comes from the access token, not this body."""

    reported_user_id: UUID = Field(description="The user being reported.")
    reason: Reason


class ReportResponse(BaseModel):
    id: UUID
    reporter_id: UUID = Field(description="The user who made the report (the current user).")
    reported_user_id: UUID
    reason: str
    created_at: datetime


class ReportDetails(BaseModel):
    """A report as the team sees it."""

    id: UUID
    reporter: PublicUser = Field(description="The user who made the report.")
    reported_user: PublicUser = Field(description="The user being reported.")
    reason: str
    created_at: datetime
