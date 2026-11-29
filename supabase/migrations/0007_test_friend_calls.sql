-- Test-friend calls (backend/app/modules/calls).
--
-- A user with no friends yet can practise with a made-up friend who speaks in
-- the voice pipeline's default voice (POST /calls with test_friend: true). No
-- real person's voice or details are used, so the call has no persona and no
-- consent. The flag tells such a call apart from one whose persona deleted
-- their account (both have a null persona_user_id).
--
-- AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.

alter table public.calls
  add column is_test boolean not null default false,
  add constraint calls_test_has_no_persona
    check (not is_test or (persona_user_id is null and consent_id is null));
