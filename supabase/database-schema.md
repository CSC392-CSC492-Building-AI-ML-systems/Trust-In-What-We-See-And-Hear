# Database Schema (Draft / Mock)

> Status: **Draft, pending team review**. Updated for the friends and consent-based direction.
>
> The SQL below is applied by the migrations in [`migrations/`](migrations/), which are the source
> of truth. When the schema changes, add a new migration and update this document to match (see
> [README.md](README.md)).

Database: **Supabase (Postgres)**. Auth: **Supabase Auth** (`auth.users`). The frontend signs users
up and in (email and password; no other providers for now) directly with Supabase, and sends
the resulting access token (a JWT) to the backend, which verifies it. The backend has no login or
registration endpoints and there is no session table in our schema. See
[docs/authentication.md](../docs/authentication.md).
Binary files (voice samples, any files the voice pipeline derives from them, call recordings) live in **Supabase Storage**,
and the tables only store the storage path.

---

## 1. Overview

| Table | Purpose | Main endpoints |
|---|---|---|
| `auth.users` | Managed by Supabase Auth (email, password hash) | None (Supabase Auth on the client) |
| `users` | App-level profile for each user (name, ID verification, onboarding answers) | `finishOnboarding`, `VerifyUser`, `getUserInfo`, `editUserInfo` |
| `identity_verifications` | Each identity verification session started with Didit, and its status | `VerifyUser`, `getVerification` |
| `friendships` | Friend requests and accepted friendships between two users | `sendFriendRequest`, `acceptFriendRequest`, `declineFriendRequest`, `getFriendsList`, `removeFriend` |
| `voices` | Each user's own voice reference sample for the voice pipeline | `uploadVoiceSample`, `getVoice`, `deleteVoice` |
| `voice_scripts` | Expiring, single-use scripts for voice enrollment | `issueVoiceScript`, `uploadVoiceSample` |
| `scam_consents` | Time-limited permission from a friend to use their profile and voice | `RequestConsent`, `AcceptConsent`, `DeclineConsent`, `getConsents` |
| `scam_scenarios` | Built-in and user-created scam scripts the AI pipeline uses | `addScenario`, `removeScenario`, `UpdateScenario` |
| `calls` | One row per simulated scam call | `GetCallHistory`, `GetCallDetails` |
| `call_results` | Post-call score, summary and feedback | `GetCallDetails` |
| `user_reports` | Reports of one user by another, with the reason | `reportUser`, `getReports` |

### Entity relationships

```mermaid
erDiagram
    auth_users ||--|| users : "has"
    users ||--o{ identity_verifications : "verifies with"
    users ||--o{ friendships : "sends request"
    users ||--o{ friendships : "receives request"
    users ||--o| voices : "has voice"
    users ||--o{ voice_scripts : "requests enrollment scripts"
    users ||--o{ scam_consents : "requests"
    users ||--o{ scam_consents : "grants"
    users ||--o{ scam_scenarios : "creates"
    users ||--o{ calls : "receives (recipient)"
    users |o--o{ calls : "impersonated in (persona)"
    scam_consents |o--o{ calls : "authorizes"
    scam_scenarios |o--o{ calls : "scenario"
    calls ||--o| call_results : "result"
    users ||--o{ user_reports : "makes report"
    users ||--o{ user_reports : "is reported in"
```

### How a call is authorized

Users practise on themselves. In this example, Alex and Sam are two users. Alex wants to practise
spotting a scam that uses a clone of their friend Sam's voice:

1. Alex sends a `RequestConsent` request for Sam, which creates a `pending` row in `scam_consents`.
2. Sam accepts through `AcceptConsent`. The row becomes `accepted`, and `expires_at` is set to a
   short time from now. Or Sam declines through `DeclineConsent`, and the row becomes `declined`.
3. `getConsents` returns Alex's accepted consents that have not been used or expired.
4. Alex chooses which consenting friend to use (here, Sam) and a scenario. The AI then holds the
   simulated call with Alex, using Sam's voice and profile. Simulated calls do not go through the
   phone network.

On a simulated call, `user_id` is Alex (who receives the call) and `persona_user_id` is Sam (who is
being impersonated).

Before starting a simulated call, the backend must check that the consent is `accepted`, unused
and not expired, and that the two users are still friends, then mark the consent used.
`use_consent` in `backend/app/modules/consents/service.py` does all of this. The call uses the
pipeline's default voice unless Sam's current sample has real approval and is `ready`.

---

## 2. Enums

```sql
-- No 'declined': declining a request or removing a friend deletes the row.
create type friendship_status as enum ('pending', 'accepted');

create type consent_status as enum ('pending', 'accepted', 'declined', 'revoked');  -- 'revoked': migration 0002

create type voice_status as enum ('uploaded', 'training', 'ready', 'failed');

create type scam_category as enum (
  'grandparent_emergency', 'executive_impersonation', 'bank_fraud_alert',
  'government_agency', 'tech_support', 'romance', 'prize_lottery', 'other'
);

create type call_status as enum ('queued', 'in_progress', 'completed', 'failed', 'canceled');

create type call_outcome as enum (
  'recognized_scam',      -- hung up / called it out / verified identity
  'partially_complied',   -- shared some info but stopped before money/credentials
  'fully_complied',       -- agreed to send money or shared sensitive info
  'inconclusive'          -- call too short to grade
);
```

---

## 3. Tables

### `users`

One row per Supabase Auth user who has finished onboarding. Sign-up goes straight from the frontend
to Supabase, and only the backend writes to this table (see [Row Level Security](#4-row-level-security)),
so `finishOnboarding`, the first backend call after sign-up, creates the row with the username,
first and last name and privacy policy acceptance. A signed-in user with no row has not finished
onboarding, and `getUserInfo` returns `404` for them.

We keep this table instead of relying on `auth.users` alone because:

- The `auth` schema is not exposed through Supabase's API, and we must not expose other users'
  emails anyway. Friends find each other by `username` and see `first_name`/`last_name` from this table.
- Every other table references `users(id)`, so a user must have a profile before they can add
  friends, train a voice or receive calls.
- Supabase `user_metadata` can be changed by the user themselves (`supabase.auth.updateUser`), so
  it cannot hold trusted fields such as `verified_at`. This table is written only by the backend
  (see [Row Level Security](#4-row-level-security)).

```sql
create table public.users (
  id                        uuid primary key references auth.users(id) on delete cascade,
  username                  text unique not null,  -- how friends find each other
  first_name                text not null,
  last_name                 text not null,
  preferred_language        text not null default 'en',
  verified_at               timestamptz,           -- null = ID not verified (VerifyUser)
  -- Answers used to tailor the scenario. Null if never given or removed by the user.
  -- e.g. {"city": "Toronto", "pet_name": "Max", "school": "UofT"}
  onboarding_answers        jsonb,
  privacy_policy_version    text not null,
  privacy_policy_accepted_at timestamptz not null,
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);
```

Notes:

- Email and password are in `auth.users`, not duplicated here.
- There is no "onboarding completed" column: the row only exists once onboarding is finished, so
  `created_at` is when it finished. Removing onboarding answers through `editUserInfo` sets
  `onboarding_answers` to null but keeps the row, so the user is not sent back through onboarding.
- ID documents are not stored here. `verified_at` only records that verification passed. It is set
  when the backend sees a Didit session is `approved` (`identity_verifications`).

### `identity_verifications` (VerifyUser, getVerification)

One row per verification session the backend starts with Didit (migration `0006`). The user
verifies on Didit's page (ID document, selfie, liveness); the backend only follows the session's
status, read from Didit's API. Names, dates of birth, document numbers and images stay with Didit
and are never copied here.

```sql
create table public.identity_verifications (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null references public.users(id) on delete cascade,
  provider_session_id text unique not null,  -- Didit's session_id
  -- Didit's status in snake case, e.g. 'Not Started' is stored as 'not_started'.
  -- 'kyc_expired' is allowed because Didit has it, but is only seen once the
  -- webhook is added (see backend/app/modules/verification/README.md).
  status              text not null check (status in (
    'not_started', 'in_progress', 'in_review', 'awaiting_user', 'resubmitted',
    'approved', 'declined', 'expired', 'abandoned', 'kyc_expired'
  )),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index identity_verifications_user_created_idx
  on public.identity_verifications (user_id, created_at desc);
```

- Starting again before finishing reuses the session: Didit hands back the user's unfinished one,
  so a user has a new row only after a session ends without approval.
- `status` is a `text` check, not an enum, so a status Didit adds later needs only a new migration
  that widens the check.
- RLS is on with no policies: only the backend reads or writes it.

### `friendships`

One row per pair of users, whichever of them sent the request.

- `sendFriendRequest` inserts a `pending` row.
- `acceptFriendRequest` sets it to `accepted`, which puts each user on the other's friends list.
- `declineFriendRequest` and `removeFriend` delete the row, so the users can send a new request later.
- `updateFriendNotes` sets the current user's own private note about the friend (migration 0005).
  The row is shared, so each side has its own column, and clients cannot read either note column
  directly (column privileges); only the backend returns a user's own note. A user's note about a
  friend goes into the call context when that user starts a call with the friend's voice.

```sql
create table public.friendships (
  id            uuid primary key default gen_random_uuid(),
  requester_id  uuid not null references public.users(id) on delete cascade,
  addressee_id  uuid not null references public.users(id) on delete cascade,
  status        friendship_status not null default 'pending',
  created_at    timestamptz not null default now(),
  accepted_at   timestamptz,
  requester_notes text check (char_length(requester_notes) <= 100),  -- requester's note about addressee (0005)
  addressee_notes text check (char_length(addressee_notes) <= 100),  -- addressee's note about requester (0005)
  check (requester_id <> addressee_id)
);

-- Only one row per pair, in either direction
create unique index friendships_pair_idx on public.friendships (
  least(requester_id, addressee_id), greatest(requester_id, addressee_id)
);
create index friendships_requester_id_idx on public.friendships(requester_id);
create index friendships_addressee_id_idx on public.friendships(addressee_id);
```

### `voices` (uploadVoiceSample)

One voice per user. The voice engines are pretrained and clone a voice from a reference recording, so there
is no per-user training: the user uploads a reference sample of their own voice
(`PUT /api/v1/users/me/voice`), and uploading again replaces it and deletes the old files. The
backend tidies the recording (silence at the ends cut, long pauses shortened, at most 30 seconds kept, leveled)
and checks its length and loudness. The backend checks the resulting WAV against the issued script
before storing it and marking it `ready`. `uploaded` and
`training` are not used for now, and nothing is derived from the sample, so `model_storage_path`
stays null. Only the owner's own voice is ever uploaded. Friends get access through
`scam_consents`, and never receive any file.

Migration `0008_voice_script_checks.sql` adds `script_checked_path` and `script_check_model`.
An approved voice needs a nonempty path that matches the checked path and a model version.
Approval relies on immutable object keys in the configured voice samples bucket. Existing voices
retain null evidence. Replacing a sample changes its key, so any older approval no longer applies.
Calls accept only real pipeline approvals, even where the local mock can enroll samples.

```sql
create table public.voices (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid unique not null references public.users(id) on delete cascade,
  sample_storage_path   text,                      -- Supabase Storage: voice-samples/{user_id}/{upload_id}.wav
  sample_duration_seconds numeric(6,2),
  model_storage_path    text,                      -- Supabase Storage: voice-models/..., if the pipeline derives a file (TBD)
  script_checked_path   text,
  script_check_model    text,
  status                voice_status not null default 'uploaded',
  error_message         text,
  -- User confirms the sample is their own voice and agrees to it being cloned
  voice_owner_consent_at timestamptz not null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
```

### `voice_scripts` (migration `0008`)

Issuing a script marks the previous unused one used. The partial unique index allows at most
one unused script per user. Uploads atomically claim an unused, unexpired script belonging
to the user. If the pipeline is unavailable, the backend can restore the claim only if its
`used_at` still matches the returned timestamp and there is no other unused script.

```sql
create table public.voice_scripts (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users(id) on delete cascade,
  text       text not null,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

create index voice_scripts_user_created_idx on public.voice_scripts (user_id, created_at);
create unique index voice_scripts_one_unused_per_user
  on public.voice_scripts (user_id) where used_at is null;
```

### `scam_consents` (RequestConsent, AcceptConsent, DeclineConsent, getConsents)

Each consent covers **one call**. `expires_at` is set when the consent is accepted, and `used_at`
(added in draft migration `0003_single_use_consents.sql`) when a call starts with it. The expiry
stops a requester holding an unused consent until the consenter has forgotten giving it. Expiry is
worked out by comparing `expires_at` to the current time, so no scheduled job is needed. An
available consent is one where `status = 'accepted' and used_at is null and expires_at > now()`.
The consenter can revoke an accepted, unused consent, which sets its status to `revoked` (a value
added by migration 0002). Each consent belongs to the friendship it was requested under (`friendship_id`, also migration
0002), so removing the friend deletes the consents in the same statement, and becoming friends
again never revives them.

```sql
create table public.scam_consents (
  id            uuid primary key default gen_random_uuid(),
  requester_id  uuid not null references public.users(id) on delete cascade,  -- who will receive the call
  consenter_id  uuid not null references public.users(id) on delete cascade,  -- whose profile and voice are used
  friendship_id uuid not null references public.friendships(id) on delete cascade,  -- migration 0002
  status        consent_status not null default 'pending',
  requested_at  timestamptz not null default now(),
  responded_at  timestamptz,
  expires_at    timestamptz,
  used_at       timestamptz,                     -- set when a call starts with it (migration 0002)
  check (requester_id <> consenter_id),
  check (status <> 'accepted' or expires_at is not null),
  check (used_at is null or status = 'accepted')
);

-- Only one unanswered request at a time for each requester and friend
create unique index scam_consents_one_pending_idx on public.scam_consents(requester_id, consenter_id)
  where status = 'pending';
create index scam_consents_requester_id_idx on public.scam_consents(requester_id, status);
create index scam_consents_consenter_id_idx on public.scam_consents(consenter_id, status);
create index scam_consents_friendship_id_idx on public.scam_consents(friendship_id);
create index scam_consents_usable_idx on public.scam_consents(requester_id, expires_at)
  where status = 'accepted' and used_at is null;
```

### `scam_scenarios` (addScenario, removeScenario, UpdateScenario)

Rows with a null `created_by` are built-in scenarios managed by the team. Users can only edit or
delete scenarios they created, and those scenarios are visible only to their creator.

```sql
create table public.scam_scenarios (
  id              uuid primary key default gen_random_uuid(),
  created_by      uuid references public.users(id) on delete cascade,  -- null = built-in
  title           text not null,
  category        scam_category not null,
  difficulty      smallint not null default 2 check (difficulty between 1 and 3),
  description     text not null,                   -- shown to the user when choosing a scenario
  ask             text,                            -- what the caller asks for (migration 0005); null = cannot start a call
  system_prompt   text not null,                   -- OpenAI prompt for the scammer agent
  red_flags       jsonb not null default '[]'::jsonb, -- ["urgency", "secrecy request", "gift cards"]
  max_duration_seconds int not null default 300,
  is_active       boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index scam_scenarios_created_by_idx on public.scam_scenarios(created_by);
```

### `calls` (GetCallHistory, GetCallDetails)

`consent_id`, `persona_user_id` and `scenario_id` are nullable so that call history survives when
those rows are deleted. The backend requires all three when it creates a call. A test-friend call
(`is_test`, migration 0007) still needs `scenario_id`, but has no `persona_user_id` and no
`consent_id`: a made-up friend in the default voice, for a user with no friends yet.

A call is `queued` when created, `in_progress` once the voice pipeline claims it with the one-time
token, then `completed` when the pipeline reports a result, or `failed`. A call never claimed before
`claim_expires_at`, or with no result long after it started, is failed as `timed_out` the next
time its user reads their calls. See `backend/app/modules/calls/service.py`.

```sql
create table public.calls (
  id                    uuid primary key default gen_random_uuid(),
  user_id               uuid not null references public.users(id) on delete cascade,  -- who receives the call
  persona_user_id       uuid references public.users(id) on delete set null,          -- who is impersonated
  consent_id            uuid references public.scam_consents(id) on delete set null,
  scenario_id           uuid references public.scam_scenarios(id) on delete set null,
  -- snapshots so history still reads well if a user or scenario is deleted
  persona_name          text not null,
  scenario_title        text not null,
  status                call_status not null default 'queued',
  started_at            timestamptz,
  ended_at              timestamptz,
  duration_seconds      int,
  recording_storage_path text,                     -- optional; subject to retention policy
  failure_reason        text,                     -- timed_out, error, not_scored or voice_unavailable
  created_at            timestamptz not null default now(),
  -- migration 0005: what the voice pipeline needs (voice-pipeline/BACKEND.md)
  claim_token_hash      text,                     -- SHA-256 of the one-time token in ws_url; cleared when claimed
  claim_expires_at      timestamptz,
  call_context          jsonb,                    -- validated call context; cleared once the pipeline has it
  max_duration_seconds  int check (max_duration_seconds > 0),
  -- migration 0007: a test-friend call has no persona and uses no consent
  is_test               boolean not null default false,
  constraint calls_test_has_no_persona
    check (not is_test or (persona_user_id is null and consent_id is null))
);

create index calls_user_id_created_at_idx on public.calls(user_id, created_at desc);
create index calls_persona_user_id_idx on public.calls(persona_user_id);
create index calls_consent_id_idx on public.calls(consent_id);
create index calls_scenario_id_idx on public.calls(scenario_id);
```

### `call_results` (GetCallDetails)

```sql
create table public.call_results (
  call_id             uuid primary key references public.calls(id) on delete cascade,
  outcome             call_outcome not null,
  score               smallint not null check (score between 0 and 100),
  summary             text not null,
  did_well            jsonb not null default '[]'::jsonb,   -- ["Asked a personal question only the real person would know"]
  to_improve          jsonb not null default '[]'::jsonb,   -- ["Agreed to keep the call secret"]
  red_flags_noticed   jsonb not null default '[]'::jsonb,
  red_flags_missed    jsonb not null default '[]'::jsonb,
  sensitive_info_shared boolean not null default false,
  model_version       text,                                  -- which OpenAI model/prompt graded it
  created_at          timestamptz not null default now()
);
```

### `user_reports` (reportUser, getReports)

One row per report of a user by another (migration `0009`). The reporter comes from the access
token. A user can report the same person only once.

```sql
create table public.user_reports (
  id               uuid primary key default gen_random_uuid(),
  reporter_id      uuid not null references public.users(id) on delete cascade,  -- who made the report
  reported_user_id uuid not null references public.users(id) on delete cascade,  -- who is being reported
  reason           text not null check (char_length(reason) between 1 and 1000),
  created_at       timestamptz not null default now(),
  check (reporter_id <> reported_user_id)
);

-- A user can report the same person only once
create unique index user_reports_pair_idx on public.user_reports (reporter_id, reported_user_id);
create index user_reports_reported_user_id_idx on public.user_reports (reported_user_id);
```

- RLS is on with no policies: only the backend reads or writes it, so a reported user cannot find
  out who reported them.

### `updated_at` trigger

`users`, `identity_verifications`, `voices` and `scam_scenarios` have an `updated_at` column. A trigger sets it on every
update, so the backend never has to.

```sql
create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger users_set_updated_at
  before update on public.users
  for each row execute function public.set_updated_at();
create trigger voices_set_updated_at
  before update on public.voices
  for each row execute function public.set_updated_at();
create trigger scam_scenarios_set_updated_at
  before update on public.scam_scenarios
  for each row execute function public.set_updated_at();
```

---

## 4. Row Level Security

All writes go through the FastAPI backend, which uses the **service role key** after checking the
user's JWT. Clients get read-only policies, and only when signed in (`to authenticated`), so
anonymous requests made with just the publishable key can read nothing. This stops a user from
using their own JWT to write directly to Supabase and, for example, set their own `verified_at`,
accept a consent on a friend's behalf, or mark a voice as `ready`.

```sql
alter table public.users          enable row level security;
alter table public.friendships    enable row level security;
alter table public.voices         enable row level security;
alter table public.voice_scripts  enable row level security;
alter table public.scam_consents  enable row level security;
alter table public.scam_scenarios enable row level security;
alter table public.calls          enable row level security;
alter table public.call_results   enable row level security;

-- users: a user can only read their own row (this includes onboarding answers)
create policy "own user (read)" on public.users
  for select to authenticated using (id = auth.uid());

-- friendships / consents: readable by either user involved
create policy "own friendships (read)" on public.friendships
  for select to authenticated using (auth.uid() in (requester_id, addressee_id));
create policy "own consents (read)" on public.scam_consents
  for select to authenticated using (auth.uid() in (requester_id, consenter_id));

-- voices / calls: owned directly by user_id
create policy "own voice (read)" on public.voices
  for select to authenticated using (user_id = auth.uid());
create policy "own calls (read)" on public.calls
  for select to authenticated using (user_id = auth.uid());

-- child table: owned through its parent
create policy "own call results (read)" on public.call_results
  for select to authenticated
  using (exists (select 1 from public.calls c
                 where c.id = call_id and c.user_id = auth.uid()));

-- scenarios: any signed-in user can read active built-in scenarios and their own
create policy "read scenarios" on public.scam_scenarios
  for select to authenticated
  using ((created_by is null and is_active) or created_by = auth.uid());
```

`identity_verifications` (migration `0006`) has RLS on and no policies, so clients cannot read or
write it at all; `GET /users/me/verification` returns the user's own status through the backend.
Only the backend can read or write `voice_scripts`, which has RLS enabled with no policies.
`user_reports` (migration `0009`) is also closed to clients.

Friends cannot read each other's `users` rows through RLS, because policies apply to whole rows and
would expose onboarding answers. `getFriendsList` returns only the safe fields
through the backend.

### Storage buckets

| Bucket | Path | Access |
|---|---|---|
| `voice-samples` (private) | `{user_id}/{upload_id}.wav` (mono 16-bit WAV, converted from the upload) | backend only; never sent to a client |
| `voice-models` (private) | `{user_id}/...` (unused for now) | backend only; never sent to a client |
| `call-recordings` (private) | `{user_id}/{call_id}.mp3` | owner only; deleted after retention period |

Draft migration `0004_voice_storage_buckets.sql` creates the two voice buckets. They have no
`storage.objects` policies, so clients cannot read or write them; the backend uses the secret key.
Each upload gets a new `upload_id`, so a failed upload never overwrites the sample the database
points to. After a successful upload, the backend deletes the replaced sample and anything derived from it.
Deleting the voice deletes its files, then the row (so a failed attempt can be retried). Both also
delete leftovers of failed requests: unreferenced files in the user's folders older than 10
minutes (a newer one may belong to an upload still saving its record).

---

## 5. Data retention & deletion (proposal)

- **Delete user** cascades to their friendships, voice scripts, voice, consents, scenarios,
  the calls they received, and the reports they made or were named in. The backend also deletes their files from Storage. On other users' calls that
  impersonated them, `persona_user_id` and `consent_id` become null and only the `persona_name`
  snapshot remains.
- **Remove friend** deletes the `friendships` row, and with it every consent between the two users
  (`friendship_id ... on delete cascade`). Past calls keep their snapshots; `consent_id` becomes null.
- **Delete scenario** sets `scenario_id` to null on past calls, which keep the `scenario_title`
  snapshot.
- **Call recordings**: deleted after 30 days (scheduled job). Results are kept until the user deletes
  them.
- **Voice scripts**: expire after 10 minutes by default. Requesting a new script prunes the
  user's rows older than 24 hours.
- **Voice samples**: kept until the user replaces or deletes their voice
  (`DELETE /api/v1/users/me/voice`, which deletes the files, then the row, then older leftovers;
  it can be repeated until it succeeds). A file left by a failed request is deleted on the user's
  next upload or delete. **TBD:** a scheduled sweep for users who never come back. The sample is
  needed for every call, since the voice engines clone from it each time.

---

## 6. Endpoint to table mapping

Every endpoint requires a valid Supabase access token. Sign-up and sign-in are not backend endpoints;
the frontend calls Supabase Auth directly, which writes `auth.users`.

| Endpoint | Reads | Writes |
|---|---|---|
| `POST VerifyUser` | `users`, `identity_verifications` | `identity_verifications`, `users.verified_at` (when Didit reports an unfinished session was approved) |
| `GET getVerification` | `users`, `identity_verifications` | `identity_verifications`, `users.verified_at` (when Didit reports a new status) |
| `POST finishOnboarding` | `users`, `voices` | `users` (creates the row: `username`, `first_name`/`last_name` copied from Supabase `user_metadata`, privacy policy acceptance, `onboarding_answers`) |
| `GET getUserInfo` | `users`, `voices` | – |
| `PATCH editUserInfo` | `users`, `voices` | `users` (profile fields) |
| `POST sendFriendRequest` | `users`, `friendships` | `friendships` |
| `POST acceptFriendRequest` | `friendships` | `friendships` (addressee only) |
| `POST declineFriendRequest` | `friendships` | `friendships` (deletes row; addressee only) |
| `GET getFriendsList` | `friendships`, `users` (safe fields) | – |
| `DEL removeFriend` | `friendships` | `friendships` (deletes row) |
| `PUT updateFriendNotes` | `friendships` | `friendships` (the current user's own notes column) |
| `POST RequestConsent` | `friendships`, `voices` | `scam_consents` |
| `POST AcceptConsent` | `scam_consents`, `friendships` | `scam_consents` (consenter only; sets `expires_at`) |
| `POST DeclineConsent` | `scam_consents` | `scam_consents` (consenter only) |
| `GET getConsents` | `scam_consents`, `users` (safe fields) | – |
| `POST StartCall` | `scam_scenarios`, `scam_consents`, `users` (names; the user's own `onboarding_answers`), `voices`, `friendships` (the user's note) | `scam_consents` (`used_at`), `calls` |
| `GET GetCallHistory` | `calls`, `call_results` (score/outcome) | `calls` (fails stale calls) |
| `GET GetCallDetails` | `calls`, `call_results` | `calls` (fails stale calls) |
| `POST issueVoiceScript` | `voice_scripts` | `voice_scripts` (prune, supersede, insert) |
| `PUT uploadVoiceSample` | `voices`, `voice_scripts` | `voice_scripts` (claim or restore), Storage and `voices` after approval |
| `GET getVoice` | `voices` | – |
| `DEL deleteVoice` | `voices` | Storage, `voices` (deletes row) |
| `POST addScenario` | – | `scam_scenarios` |
| `PUT UpdateScenario` | `scam_scenarios` | `scam_scenarios` (creator only) |
| `DEL removeScenario` | `scam_scenarios` | `scam_scenarios` (creator only) |
| `POST reportUser` | `users` | `user_reports` |
| `GET getReports` (admins only) | `user_reports`, `users` (safe fields) | – |
| Pipeline: claim a call | `calls`, `voices` | `calls`; signed Storage link to the sample |
| Pipeline: report a result | `calls` | `calls`, `call_results` |

---

AI-assisted changes (written with Codex), cited per the CSC398 AI policy.
