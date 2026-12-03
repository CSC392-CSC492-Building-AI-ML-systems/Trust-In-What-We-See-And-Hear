"""Determine whether a voice row has approval for its current sample.

AI-assisted code (written with Codex), cited per the CSC398 AI policy.
"""

from typing import Any

from app.integrations.voice_pipeline import MOCK_MODEL

VOICE_APPROVAL_COLUMNS = "status,sample_storage_path,script_checked_path,script_check_model"
RECORD_AGAIN = "Record your voice again"


def effective_status(row: dict[str, Any], *, allow_mock: bool) -> str:
    status = row["status"]
    if status == "ready":
        path = row.get("sample_storage_path")
        model = row.get("script_check_model")
        if (
            not path
            or path != row.get("script_checked_path")
            or not isinstance(model, str)
            or not model.strip()
            or (model.strip() == MOCK_MODEL and not allow_mock)
        ):
            return "failed"
    return status
