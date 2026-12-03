-- Reports of one user by another (backend/app/modules/reports).
--
-- Only the backend reads or writes this table (with the secret key), so Row
-- Level Security is on with no policies: clients can neither read nor write
-- it, and a reported user cannot find out who reported them.
--
-- AI-assisted code (written with Claude Code), cited per the CSC398 AI policy.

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

alter table public.user_reports enable row level security;
