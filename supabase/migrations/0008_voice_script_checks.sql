-- Scripts are issued and claimed by the backend only.
-- AI-assisted code (written with Codex), cited per the CSC398 AI policy.

create table public.voice_scripts (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users(id) on delete cascade,
  text       text not null,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);

create index voice_scripts_user_created_idx
  on public.voice_scripts (user_id, created_at);

create unique index voice_scripts_one_unused_per_user
  on public.voice_scripts (user_id) where used_at is null;

alter table public.voice_scripts enable row level security;

-- Approval applies to one immutable object key in the voice-samples bucket.
alter table public.voices
  add column script_checked_path text,
  add column script_check_model text;
