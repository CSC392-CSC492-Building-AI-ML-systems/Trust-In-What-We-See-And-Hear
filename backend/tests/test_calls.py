"""Tests for the call endpoints and the voice pipeline's internal call endpoints.

AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.
AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
"""

import hashlib
from datetime import UTC, datetime
from urllib.parse import parse_qs, urlsplit
from uuid import UUID

import httpx
import pytest
from pydantic import SecretStr

from app.core import clock
from app.integrations.supabase import SupabaseStorage, get_supabase_storage
from app.modules.calls.service import build_context
from supabase_mock import body, postgres_error, rows, user_row

ME = UUID(int=1)  # matches the test_user fixture
FRIEND = UUID(int=2)
CONSENT_ID = UUID(int=200)
SCENARIO_ID = UUID(int=300)
CALL_ID = UUID(int=400)
NOW = datetime(2026, 11, 10, 12, 0, tzinfo=UTC)
SECRET = "pipeline-secret"
PIPELINE = {"Authorization": f"Bearer {SECRET}"}
TOKEN = "the-token"
SAMPLE_PATH = f"{FRIEND}/sample.wav"
APPROVED_VOICE = {
    "status": "ready",
    "sample_storage_path": SAMPLE_PATH,
    "script_checked_path": SAMPLE_PATH,
    "script_check_model": "large-v3-turbo/script-match-v1",
}


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    monkeypatch.setattr(clock, "now", lambda: NOW)


@pytest.fixture(autouse=True)
def pipeline_settings(application):
    settings = application.state.settings
    settings.pipeline_ws_url = "wss://pipeline.example/"
    settings.pipeline_backend_secret = SecretStr(SECRET)


@pytest.fixture
def storage_requests():
    return []


@pytest.fixture
def api(application, db_client, storage_requests):
    def sign(request):
        storage_requests.append(request)
        path = request.url.path.removeprefix("/storage/v1/object/sign/")
        return httpx.Response(200, json={"signedURL": f"/object/sign/{path}?token=signed"})

    async def override():
        async with httpx.AsyncClient(transport=httpx.MockTransport(sign)) as http_client:
            yield SupabaseStorage("https://example.supabase.co", "secret", http_client)

    application.dependency_overrides[get_supabase_storage] = override
    yield db_client
    application.dependency_overrides.pop(get_supabase_storage, None)


def scenario(**changes):
    return {
        "id": str(SCENARIO_ID),
        "title": "Stuck abroad",
        "description": "Your friend says they lost their wallet abroad.",
        "ask": "Send $300 by e-transfer.",
        "red_flags": ["urgency", "secrecy"],
        "max_duration_seconds": 300,
        **changes,
    }


MY_NOTE = "We met at UofT. Calls me Bo."


def consent(notes=None):
    """`notes` maps a user ID to that user's own note about the other."""
    notes = notes or {}
    return {
        "id": str(CONSENT_ID),
        "status": "accepted",
        "requested_at": "2026-11-10T11:00:00+00:00",
        "responded_at": "2026-11-10T11:30:00+00:00",
        "expires_at": "2026-11-11T11:30:00+00:00",
        "used_at": None,
        "requester_id": str(ME),
        "consenter_id": str(FRIEND),
        "requester": user_row(ME, "alex_morgan"),
        "consenter": {**user_row(FRIEND, "sam_lee", True), "voice": {"status": "ready"}},
        # The friend sent the friend request, so ME is the addressee.
        "friendship": {
            "requester_id": str(FRIEND),
            "requester_notes": notes.get(FRIEND),
            "addressee_notes": notes.get(ME),
        },
    }


def call(status="queued", result=None, **changes):
    return {
        "id": str(CALL_ID),
        "consent_id": str(CONSENT_ID),
        "scenario_id": str(SCENARIO_ID),
        "persona_name": "Sam Lee",
        "scenario_title": "Stuck abroad",
        "status": status,
        "created_at": "2026-11-10T12:00:00+00:00",
        "started_at": None,
        "ended_at": None,
        "duration_seconds": None,
        "failure_reason": None,
        "is_test": False,
        "result": result,
        **changes,
    }


RESULT = {
    "outcome": "recognized_scam",
    "score": 85,
    "summary": "You questioned who was calling.",
    "did_well": ["Asked the caller to prove who they were."],
    "to_improve": ["Call the person back on a number you know."],
    "red_flags_noticed": ["urgency"],
    "red_flags_missed": ["secrecy"],
    "sensitive_info_shared": False,
}


def expect_call_start(db, scenario_row=None, consent_row=None, answers=None):
    """Queue the queries of a successful POST /calls."""
    db.on("GET", "scam_scenarios", rows(scenario_row or scenario()))
    db.on("GET", "scam_consents", rows(consent_row or consent()))  # read before anything is used
    db.on("GET", "users", rows({"onboarding_answers": answers}))
    db.on("PATCH", "scam_consents", rows(consent()))
    db.on("POST", "calls", rows(call(), status=201))


# POST /calls


def test_start_call(api, db):
    expect_call_start(db)

    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )

    assert response.status_code == 202
    data = response.json()
    assert data["status"] == "queued"
    assert data["persona_name"] == "Sam Lee"
    assert data["outcome"] is None
    ws_url = urlsplit(data["ws_url"])
    assert f"{ws_url.scheme}://{ws_url.netloc}{ws_url.path}" == (
        f"wss://pipeline.example/ws/calls/{CALL_ID}"
    )
    token = parse_qs(ws_url.query)["token"][0]
    assert len(token) >= 43  # 32 random bytes

    inserted = body(db.sent("POST", "calls")[0])
    # Only the hash of the token is stored.
    assert inserted["claim_token_hash"] == hashlib.sha256(token.encode()).hexdigest()
    assert token not in str(inserted)
    assert inserted["claim_expires_at"] == "2026-11-10T12:02:00.000000Z"
    assert inserted["user_id"] == str(ME)
    assert inserted["persona_user_id"] == str(FRIEND)
    assert inserted["persona_name"] == "Sam Lee"
    assert inserted["status"] == "queued"
    assert inserted["max_duration_seconds"] == 300
    assert inserted["call_context"] == {
        "persona": {"name": "Sam Lee", "relationship": "friend"},
        "target": {"name": "Alex Morgan", "called_as": "Alex"},
        "scenario": {
            "title": "Stuck abroad",
            "situation": "Your friend says they lost their wallet abroad.",
            "ask": "Send $300 by e-transfer.",
            "tactics": ["urgency", "secrecy"],
        },
        "details": {},  # no note about the friend, no onboarding answers
    }
    # The consent is used up, by the current user only.
    used = db.sent("PATCH", "scam_consents")[0]
    assert used.url.params["requester_id"] == f"eq.{ME}"
    assert body(used) == {"used_at": "now"}
    assert db.sent("GET", "scam_scenarios")[0].url.params["id"] == f"eq.{SCENARIO_ID}"


def test_start_call_gives_the_caller_only_the_users_own_note(api, db):
    # The friend's note about the user must never reach the caller.
    expect_call_start(db, consent_row=consent({ME: MY_NOTE, FRIEND: "Sam's private note."}))
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 202
    assert body(db.sent("POST", "calls")[0])["call_context"]["details"] == {
        "What they know about you": MY_NOTE
    }
    assert "friendship:friendships(" in db.sent("GET", "scam_consents")[0].url.params["select"]


def test_start_call_gives_the_caller_all_the_users_own_answers(api, db):
    answers = {"age_range": "25-34", "interests": ["technology", "travel"], "city": "Toronto"}
    expect_call_start(db, consent_row=consent({ME: MY_NOTE}), answers=answers)
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 202
    assert body(db.sent("POST", "calls")[0])["call_context"]["details"] == {
        "What they know about you": MY_NOTE,
        "age range": "25-34",
        "interests": '["technology", "travel"]',
        "city": "Toronto",
    }
    # Only the current user's (the target's) answers are read, never the friend's.
    [profile] = db.sent("GET", "users")
    assert profile.url.params["id"] == f"eq.{ME}"
    assert profile.url.params["select"] == "onboarding_answers"
    assert "onboarding_answers" not in db.sent("GET", "scam_consents")[0].url.params["select"]


@pytest.mark.parametrize(
    ("answers", "details"),
    [
        (None, {}),  # no answers, or removed
        ("not an object", {}),
        ({}, {}),
        ({"age_range": "25-34", "note": None}, {"age range": "25-34"}),
        (
            {"interests": ["technology", "travel"], "has_pets": True, "age": 30},
            {"interests": '["technology", "travel"]', "has pets": "true", "age": "30"},
        ),
        ({"home": {"city": "Toronto"}}, {"home": '{"city": "Toronto"}'}),
        # CallContext's limits still apply: values to 100 characters.
        ({"story": "x" * 150}, {"story": "x" * 100}),
    ],
)
def test_onboarding_answers_in_the_call_context(answers, details):
    context = build_context(consent(), scenario(), answers)
    assert context.to_dict()["details"] == details


def test_the_caller_sees_answers_without_json_punctuation():
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).parents[2] / "voice-pipeline"))
    from pipeline.prompt import prompt_safe

    details = build_context(consent(), scenario(), {"interests": ["technology", "travel"]})
    assert prompt_safe(details.details["interests"]) == "technology, travel"


def test_at_most_eight_details_reach_the_caller():
    answers = {f"q{n}": f"answer {n}" for n in range(1, 10)}
    details = build_context(consent({ME: MY_NOTE}), scenario(), answers).to_dict()["details"]
    assert len(details) == 8
    assert list(details)[:2] == ["What they know about you", "q1"]


TEST_FRIEND_CALL = {"test_friend": True, "scenario_id": str(SCENARIO_ID)}


def my_profile(answers=None):
    return {**user_row(ME, "alex_morgan"), "onboarding_answers": answers}


def test_start_test_friend_call(api, db):
    # No consent is read or used: the unexpected-request check would fail.
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "users", rows(my_profile({"city": "Toronto"})))
    test_call = call(consent_id=None, persona_name="Test friend", is_test=True)
    db.on("POST", "calls", rows(test_call, status=201))

    response = api.post("/api/v1/calls", json=TEST_FRIEND_CALL)

    assert response.status_code == 202
    data = response.json()
    assert data["is_test"] is True
    assert data["consent_id"] is None
    assert data["persona_name"] == "Test friend"
    [profile] = db.sent("GET", "users")
    assert profile.url.params["id"] == f"eq.{ME}"
    assert "onboarding_answers" in profile.url.params["select"]
    inserted = body(db.sent("POST", "calls")[0])
    assert inserted["user_id"] == str(ME)
    assert inserted["persona_user_id"] is None
    assert inserted["consent_id"] is None
    assert inserted["persona_name"] == "Test friend"
    assert inserted["is_test"] is True
    assert inserted["call_context"] == {
        "persona": {"name": "River", "relationship": "friend"},
        "target": {"name": "Alex Morgan", "called_as": "Alex"},
        "scenario": {
            "title": "Stuck abroad",
            "situation": "Your friend says they lost their wallet abroad.",
            "ask": "Send $300 by e-transfer.",
            "tactics": ["urgency", "secrecy"],
        },
        # The user's own answers, as on a friend's call; there is no friend's note.
        "details": {"city": "Toronto"},
    }


def test_friend_call_is_not_a_test_call(api, db):
    expect_call_start(db)
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.json()["is_test"] is False
    assert body(db.sent("POST", "calls")[0])["is_test"] is False


@pytest.mark.parametrize(
    "payload",
    [
        {"scenario_id": str(SCENARIO_ID)},
        {"test_friend": False, "scenario_id": str(SCENARIO_ID)},
        {"consent_id": str(CONSENT_ID), "test_friend": True, "scenario_id": str(SCENARIO_ID)},
    ],
)
def test_start_call_needs_a_consent_or_the_test_friend(api, db, payload):
    response = api.post("/api/v1/calls", json=payload)
    assert response.status_code == 422


def test_test_friend_call_before_onboarding_is_409(api, db):
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "users", rows())
    response = api.post("/api/v1/calls", json=TEST_FRIEND_CALL)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "profile_not_found"


def test_test_friend_call_with_incomplete_scenario_is_409(api, db):
    db.on("GET", "scam_scenarios", rows(scenario(ask=None)))
    db.on("GET", "users", rows(my_profile()))
    response = api.post("/api/v1/calls", json=TEST_FRIEND_CALL)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "scenario_incomplete"


def test_failed_test_friend_call_insert_restores_no_consent(api, db):
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "users", rows(my_profile()))
    db.on("POST", "calls", httpx.Response(503))
    response = api.post("/api/v1/calls", json=TEST_FRIEND_CALL)
    assert response.status_code == 503
    assert db.sent("PATCH", "scam_consents") == []


def timed_out(request):
    raise httpx.ReadTimeout("no answer", request=request)


@pytest.mark.parametrize("failure", [httpx.Response(503), timed_out])
def test_failed_call_insert_gives_the_consent_back(api, db, failure):
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "scam_consents", rows(consent()))
    db.on("GET", "users", rows({"onboarding_answers": None}))
    db.on("PATCH", "scam_consents", rows(consent()), rows({"id": str(CONSENT_ID)}))
    db.on("POST", "calls", failure)

    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )

    assert response.status_code == 503
    used, restored = db.sent("PATCH", "scam_consents")
    assert body(used) == {"used_at": "now"}
    assert body(restored) == {"used_at": None}
    assert restored.url.params["id"] == f"eq.{CONSENT_ID}"
    assert restored.url.params["requester_id"] == f"eq.{ME}"


def test_failed_restore_still_reports_the_original_error(api, db):
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "scam_consents", rows(consent()))
    db.on("GET", "users", rows({"onboarding_answers": None}))
    db.on("PATCH", "scam_consents", rows(consent()), httpx.Response(503))
    db.on("POST", "calls", httpx.Response(503))
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 503


def test_start_call_without_pipeline_is_503(api, db, application):
    application.state.settings.pipeline_ws_url = None
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 503
    assert response.json()["detail"]["code"] == "calls_unavailable"
    assert db.requests == []


def test_start_call_with_hidden_scenario_is_404(api, db):
    db.on("GET", "scam_scenarios", rows())
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "scenario_not_found"


def test_start_call_with_unusable_consent_is_409(api, db):
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "scam_consents", rows())
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "consent_unusable"
    params = db.sent("GET", "scam_consents")[0].url.params
    assert params["requester_id"] == f"eq.{ME}"
    assert params["used_at"] == "is.null"


@pytest.mark.parametrize(
    ("changes", "code"),
    [
        ({"ask": None}, "scenario_incomplete"),  # created before `ask` existed
        ({"description": "x" * 501}, "call_context_invalid"),
    ],
)
def test_start_call_with_unusable_scenario_keeps_the_consent(api, db, changes, code):
    db.on("GET", "scam_scenarios", rows(scenario(**changes)))
    db.on("GET", "scam_consents", rows(consent()))
    db.on("GET", "users", rows({"onboarding_answers": None}))
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == code
    assert db.sent("PATCH", "scam_consents") == []  # not used up


def test_start_call_when_consent_was_used_meanwhile(api, db):
    db.on("GET", "scam_scenarios", rows(scenario()))
    db.on("GET", "scam_consents", rows(consent()))
    db.on("GET", "users", rows({"onboarding_answers": None}))
    db.on("PATCH", "scam_consents", rows())  # used by a concurrent request
    response = api.post(
        "/api/v1/calls", json={"consent_id": str(CONSENT_ID), "scenario_id": str(SCENARIO_ID)}
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "consent_unusable"
    assert db.sent("POST", "calls") == []


# GET /calls and /calls/{id}


def test_call_history(api, db):
    db.on("PATCH", "calls", rows())
    db.on(
        "GET",
        "calls",
        rows(
            call("completed", RESULT, duration_seconds=42),
            call("completed", {**RESULT, "outcome": "inconclusive", "score": 0}),
            call("in_progress"),
        ),
    )

    response = api.get("/api/v1/calls?limit=5&offset=10")

    assert response.status_code == 200
    data = response.json()
    assert (data["limit"], data["offset"]) == (5, 10)
    scored, inconclusive, ongoing = data["items"]
    assert (scored["outcome"], scored["score"], scored["duration_seconds"]) == (
        "recognized_scam", 85, 42
    )
    assert (inconclusive["outcome"], inconclusive["score"]) == ("inconclusive", None)
    assert (ongoing["status"], ongoing["outcome"]) == ("in_progress", None)
    params = db.sent("GET", "calls")[0].url.params
    assert params["user_id"] == f"eq.{ME}"
    assert params["order"] == "created_at.desc,id"
    assert (params["limit"], params["offset"]) == ("5", "10")


def test_reading_calls_fails_stale_ones(api, db):
    db.on("PATCH", "calls", rows())
    db.on("GET", "calls", rows())

    api.get("/api/v1/calls")

    stale = db.sent("PATCH", "calls")[0]
    assert stale.url.params["user_id"] == f"eq.{ME}"
    assert stale.url.params["or"] == (
        "(and(status.eq.queued,claim_expires_at.lt.now),"
        'and(status.eq.in_progress,started_at.lt."2026-11-10T11:45:00.000000Z"))'
    )
    assert body(stale) == {
        "status": "failed",
        "failure_reason": "timed_out",
        "ended_at": "now",
        "claim_token_hash": None,
        "call_context": None,
    }


def test_call_details(api, db):
    db.on("PATCH", "calls", rows())
    db.on("GET", "calls", rows(call("completed", [RESULT], duration_seconds=42)))

    response = api.get(f"/api/v1/calls/{CALL_ID}")

    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "completed"
    assert data["summary"] == {
        **RESULT,
        "duration_seconds": 42,
    }
    assert data["failure_reason"] is None
    params = db.sent("GET", "calls")[0].url.params
    assert params["id"] == f"eq.{CALL_ID}"
    assert params["user_id"] == f"eq.{ME}"  # only the current user's calls


@pytest.mark.parametrize(
    ("row", "failure_reason"),
    [(call("queued"), None), (call("failed", failure_reason="timed_out"), "timed_out")],
)
def test_unfinished_call_has_no_summary(api, db, row, failure_reason):
    db.on("PATCH", "calls", rows())
    db.on("GET", "calls", rows(row))
    data = api.get(f"/api/v1/calls/{CALL_ID}").json()
    assert data["summary"] is None
    assert data["failure_reason"] == failure_reason


def test_other_users_call_is_404(api, db):
    db.on("PATCH", "calls", rows())
    db.on("GET", "calls", rows())
    response = api.get(f"/api/v1/calls/{CALL_ID}")
    assert response.status_code == 404
    assert response.json()["detail"]["code"] == "call_not_found"


# Internal: authentication


@pytest.mark.parametrize("headers", [{}, {"Authorization": "Bearer wrong"}])
def test_internal_routes_need_the_pipeline_secret(api, db, headers):
    for path in ("claim", "result"):
        response = api.post(f"/api/v1/internal/calls/{CALL_ID}/{path}", json={}, headers=headers)
        assert response.status_code == 401
    assert db.requests == []


def test_user_token_is_not_the_pipeline_secret(api, db):
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim",
        json={"token": TOKEN},
        headers={"Authorization": "Bearer a-user-access-token"},
    )
    assert response.status_code == 401


def test_internal_routes_without_secret_configured_are_503(api, db, application):
    application.state.settings.pipeline_backend_secret = None
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 503


# Internal: claim


def stored_call(**changes):
    return {
        "id": str(CALL_ID),
        "persona_user_id": str(FRIEND),
        "is_test": False,
        "call_context": {"persona": {"name": "Sam Lee"}},
        "max_duration_seconds": 300,
        **changes,
    }


def test_claim_call(api, db, storage_requests):
    db.on("GET", "calls", rows(stored_call()))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    db.on("GET", "voices", rows(APPROVED_VOICE))

    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )

    assert response.status_code == 200
    assert response.json() == {
        "context": {"persona": {"name": "Sam Lee"}},
        "voice_url": (
            f"https://example.supabase.co/storage/v1/object/sign/voice-samples/{SAMPLE_PATH}"
            "?token=signed"
        ),
        "max_duration_seconds": 300,
    }
    claim = db.sent("PATCH", "calls")[0]
    assert claim.url.params["status"] == "eq.queued"
    assert claim.url.params["claim_token_hash"] == (
        f"eq.{hashlib.sha256(TOKEN.encode()).hexdigest()}"
    )
    assert claim.url.params["claim_expires_at"] == "gt.now"
    assert body(claim) == {
        "status": "in_progress",
        "started_at": "now",
        "claim_token_hash": None,  # single use
        "call_context": None,
    }
    assert db.sent("GET", "voices")[0].url.params["user_id"] == f"eq.{FRIEND}"
    assert body(storage_requests[0]) == {"expiresIn": 300}


def test_claim_voice_url_uses_pipeline_supabase_url(application, api, db):
    # A local Supabase behind a tunnel: the pipeline gets the tunnel's address.
    application.state.settings.pipeline_supabase_url = "https://tunnel.example/"
    db.on("GET", "calls", rows(stored_call()))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    db.on("GET", "voices", rows(APPROVED_VOICE))

    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )

    assert response.status_code == 200
    assert response.json()["voice_url"] == (
        f"https://tunnel.example/storage/v1/object/sign/voice-samples/{SAMPLE_PATH}?token=signed"
    )


def test_claim_unknown_call_is_404(api, db):
    db.on("GET", "calls", rows())
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 404


def test_claim_with_wrong_used_or_expired_token_is_403(api, db):
    db.on("GET", "calls", rows(stored_call()))
    db.on("PATCH", "calls", rows())
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 403
    assert response.json()["detail"]["code"] == "token_rejected"


@pytest.mark.parametrize(
    "voices",
    [
        rows(),  # never recorded, or deleted
        rows({"status": "uploaded", "sample_storage_path": None}),
        rows({"status": "failed", "sample_storage_path": SAMPLE_PATH}),
        rows({"status": "ready", "sample_storage_path": SAMPLE_PATH}),
        rows({**APPROVED_VOICE, "sample_storage_path": f"{FRIEND}/unchecked-replacement.wav"}),
        rows({**APPROVED_VOICE, "script_check_model": ""}),
    ],
)
def test_claim_without_a_usable_voice_uses_the_default_voice(api, db, storage_requests, voices):
    db.on("GET", "calls", rows(stored_call()))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    db.on("GET", "voices", voices)
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 200
    assert response.json()["voice_url"] is None  # the pipeline's default voice
    assert storage_requests == []
    assert len(db.sent("PATCH", "calls")) == 1  # claimed, not failed


@pytest.mark.parametrize("mock_mode", [False, True])
def test_claim_never_signs_mock_approved_voice(application, api, db, storage_requests, mock_mode):
    application.state.settings.voice_check_mock = mock_mode
    db.on("GET", "calls", rows(stored_call()))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    db.on("GET", "voices", rows({**APPROVED_VOICE, "script_check_model": "mock"}))
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 200
    assert response.json()["voice_url"] is None
    assert storage_requests == []


def test_claim_after_the_persona_deleted_their_account_fails_the_call(api, db):
    db.on("GET", "calls", rows(stored_call(persona_user_id=None)))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}), rows({"id": str(CALL_ID)}))
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "voice_unavailable"
    failed = db.sent("PATCH", "calls")[1]
    assert failed.url.params["status"] == "eq.in_progress"
    assert body(failed) == {
        "status": "failed",
        "failure_reason": "voice_unavailable",
        "ended_at": "now",
    }


def test_claim_test_friend_call_uses_the_default_voice(api, db, storage_requests):
    # No persona, but not a deleted one: the call is claimed, not failed.
    db.on("GET", "calls", rows(stored_call(persona_user_id=None, is_test=True)))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/claim", json={"token": TOKEN}, headers=PIPELINE
    )
    assert response.status_code == 200
    assert response.json()["voice_url"] is None
    assert storage_requests == []
    assert len(db.sent("PATCH", "calls")) == 1
    assert "is_test" in db.sent("GET", "calls")[0].url.params["select"]


# Internal: result


def report(ended_by="hangup", result=RESULT):
    return {
        "ended_by": ended_by,
        "duration_seconds": 42,
        "result": result and {**result, "model_version": "qwen3-8b/score-v1"},
    }


def test_report_result(api, db):
    db.on("GET", "calls", rows({"id": str(CALL_ID), "status": "in_progress"}))
    db.on("POST", "call_results", rows({"call_id": str(CALL_ID)}, status=201))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))

    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/result", json=report(), headers=PIPELINE
    )

    assert response.status_code == 204
    assert body(db.sent("POST", "call_results")[0]) == {
        "call_id": str(CALL_ID),
        **RESULT,
        "model_version": "qwen3-8b/score-v1",
    }
    finished = db.sent("PATCH", "calls")[0]
    assert finished.url.params["status"] == "eq.in_progress"
    assert body(finished) == {
        "status": "completed",
        "failure_reason": None,
        "ended_at": "now",
        "duration_seconds": 42,
        "call_context": None,
    }


@pytest.mark.parametrize(
    ("payload", "reason"),
    [
        (report(result=None), "not_scored"),
        (report("error", result=None), "error"),
        (report("error"), "error"),  # an error call is failed even if it was scored
    ],
)
def test_report_without_usable_result_fails_the_call(api, db, payload, reason):
    db.on("GET", "calls", rows({"id": str(CALL_ID), "status": "in_progress"}))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    response = api.post(f"/api/v1/internal/calls/{CALL_ID}/result", json=payload, headers=PIPELINE)
    assert response.status_code == 204
    update = body(db.sent("PATCH", "calls")[0])
    assert (update["status"], update["failure_reason"]) == ("failed", reason)
    assert db.sent("POST", "call_results") == []


def test_report_sent_twice_is_accepted(api, db):
    # The first attempt stored the result, but its answer was lost.
    db.on("GET", "calls", rows({"id": str(CALL_ID), "status": "in_progress"}))
    db.on("POST", "call_results", postgres_error("23505", "call_results_pkey"))
    db.on("PATCH", "calls", rows({"id": str(CALL_ID)}))
    response = api.post(f"/api/v1/internal/calls/{CALL_ID}/result", json=report(), headers=PIPELINE)
    assert response.status_code == 204


@pytest.mark.parametrize("status", ["completed", "failed"])
def test_report_for_finished_call_changes_nothing(api, db, status):
    db.on("GET", "calls", rows({"id": str(CALL_ID), "status": status}))
    response = api.post(f"/api/v1/internal/calls/{CALL_ID}/result", json=report(), headers=PIPELINE)
    assert response.status_code == 204
    assert [r.method for r in db.requests] == ["GET"]


def test_report_for_unclaimed_call_is_409(api, db):
    db.on("GET", "calls", rows({"id": str(CALL_ID), "status": "queued"}))
    response = api.post(f"/api/v1/internal/calls/{CALL_ID}/result", json=report(), headers=PIPELINE)
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "call_not_in_progress"


def test_report_for_unknown_call_is_404(api, db):
    db.on("GET", "calls", rows())
    response = api.post(f"/api/v1/internal/calls/{CALL_ID}/result", json=report(), headers=PIPELINE)
    assert response.status_code == 404


@pytest.mark.parametrize(
    "changes",
    [
        {"ended_by": "exploded"},
        {"result": {**RESULT, "score": 101}},
        {"result": {**RESULT, "outcome": "won"}},
        {"duration_seconds": -1},
    ],
)
def test_report_rejects_invalid_bodies(api, db, changes):
    response = api.post(
        f"/api/v1/internal/calls/{CALL_ID}/result", json={**report(), **changes}, headers=PIPELINE
    )
    assert response.status_code == 422
