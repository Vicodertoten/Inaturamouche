-- Phase 3B: align public.user_species_stats with Dexie stats schema (xp, streak, first_seen_at)

alter table public.user_species_stats
  add column if not exists xp integer not null default 0 check (xp >= 0),
  add column if not exists streak integer not null default 0 check (streak >= 0),
  add column if not exists first_seen_at timestamptz;
