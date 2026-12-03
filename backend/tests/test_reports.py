"""Tests for reporting users.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
"""

from uuid import UUID

import pytest

from supabase_mock import body, postgres_error, rows, user_row

URL = "/api/v1/reports"
ME = UUID(int=1)  # matches the test_user fixture
OTHER = UUID(int=2)
PAYLOAD = {"reported_user_id": str(OTHER), "reason": "Pretending to be my friend."}


def test_report_user(db_client, db):
    db.on("GET", "users", rows({"id": str(ME)}, {"id": str(OTHER)}))
    values = {**PAYLOAD, "reporter_id": str(ME)}
    created = {**values, "id": str(UUID(int=100)), "created_at": "2026-12-03T10:00:00Z"}
    db.on("POST", "user_reports", rows(created, status=201))

    response = db_client.post(
        URL, json={**PAYLOAD, "reason": f"  {PAYLOAD['reason']}  "}
    )

    assert response.status_code == 201
    assert response.json() == created
    assert db.sent("GET", "users")[0].url.params["id"] == f"in.({ME},{OTHER})"
    # The reporter comes from the token, and the reason is trimmed.
    assert body(db.sent("POST", "user_reports")[0]) == values


def test_report_self_is_400(db_client, db):
    response = db_client.post(URL, json={**PAYLOAD, "reported_user_id": str(ME)})
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "cannot_report_self"


@pytest.mark.parametrize(
    ("existing", "status", "code"),
    [(OTHER, 409, "profile_required"), (ME, 404, "user_not_found")],
)
def test_report_with_missing_profile(db_client, db, existing, status, code):
    db.on("GET", "users", rows({"id": str(existing)}))
    response = db_client.post(URL, json=PAYLOAD)
    assert response.status_code == status
    assert response.json()["detail"]["code"] == code


def test_account_deleted_during_report_is_404(db_client, db):
    db.on("GET", "users", rows({"id": str(ME)}, {"id": str(OTHER)}))
    db.on("POST", "user_reports", postgres_error("23503", "user_reports"))
    response = db_client.post(URL, json=PAYLOAD)
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "user_not_found"


def test_reporting_the_same_user_again_is_409(db_client, db):
    db.on("GET", "users", rows({"id": str(ME)}, {"id": str(OTHER)}))
    db.on("POST", "user_reports", postgres_error("23505", "user_reports_pair_idx"))
    response = db_client.post(URL, json=PAYLOAD)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "already_reported"


@pytest.mark.parametrize(
    "change",
    [
        {"reason": "   "},
        {"reason": "x" * 1001},
        {"reason": "a\x00b"},
        {"reason": None},
        {"reported_user_id": "not-a-uuid"},
        # Nobody can report in someone else's name.
        {"reporter_id": str(OTHER)},
    ],
)
def test_invalid_report_is_422(db_client, change):
    assert db_client.post(URL, json={**PAYLOAD, **change}).status_code == 422


def test_report_requires_sign_in(client):
    assert client.post(URL, json=PAYLOAD).status_code in (401, 503)


# GET /reports


def test_admin_lists_reports(db_client, db, application):
    application.state.settings.admin_user_ids = {ME}
    leaky = {**user_row(OTHER, "sam_lee"), "onboarding_answers": {"pet_name": "Max"}}
    report = {
        "id": str(UUID(int=100)),
        "reason": "Spam.",
        "created_at": "2026-12-03T10:00:00Z",
        "reporter": user_row(UUID(int=3), "kim_park"),
        "reported_user": leaky,
    }
    db.on("GET", "user_reports", rows(report))

    response = db_client.get(URL, params={"limit": 5, "offset": 10})

    assert response.status_code == 200
    page = response.json()
    assert (page["limit"], page["offset"]) == (5, 10)
    [item] = page["items"]
    assert item["reported_user"]["user_id"] == str(OTHER)
    assert item["reporter"]["username"] == "kim_park"
    assert item["reason"] == "Spam."
    assert "onboarding_answers" not in response.text
    params = db.sent("GET", "user_reports")[0].url.params
    assert (params["order"], params["limit"], params["offset"]) == (
        "created_at.desc,id",
        "5",
        "10",
    )


def test_admin_lists_no_reports(db_client, db, application):
    application.state.settings.admin_user_ids = {ME}
    db.on("GET", "user_reports", rows())
    assert db_client.get(URL).json()["items"] == []


@pytest.mark.parametrize("admins", [set(), {OTHER}])
def test_non_admins_cannot_list_reports(db_client, db, application, admins):
    application.state.settings.admin_user_ids = admins
    response = db_client.get(URL)
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "admin_only"
    assert db.requests == []


def test_listing_reports_requires_sign_in(client):
    assert client.get(URL).status_code in (401, 503)
