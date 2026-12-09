-- Phase 3 Foundation: backend telemetry/reports + private synced player tables with strict RLS

create table if not exists public.app_reports (
  id uuid primary key,
  description text not null check (char_length(description) <= 2000),
  url text not null default '' check (char_length(url) <= 500),
  user_agent text not null default '' check (char_length(user_agent) <= 500),
  source_ip_hash text,
  locale text,
  mode text,
  route text,
  request_id text,
  created_at timestamptz not null default now()
);

create index if not exists app_reports_created_at_idx
  on public.app_reports (created_at desc);

create table if not exists public.player_confusions (
  correct_taxon_id integer not null check (correct_taxon_id > 0),
  wrong_taxon_id integer not null check (wrong_taxon_id > 0 and wrong_taxon_id <> correct_taxon_id),
  confusion_count bigint not null default 1 check (confusion_count > 0),
  last_seen_at timestamptz not null default now(),
  primary key (correct_taxon_id, wrong_taxon_id)
);

create index if not exists player_confusions_count_idx
  on public.player_confusions (confusion_count desc)
  where confusion_count >= 3;

alter table public.app_reports enable row level security;
alter table public.player_confusions enable row level security;
revoke all on table public.app_reports from anon, authenticated;
revoke all on table public.player_confusions from anon, authenticated;

create table if not exists public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) <= 60),
  locale text not null default 'fr' check (locale in ('fr', 'en', 'nl')),
  xp bigint not null default 0 check (xp >= 0),
  stats_json jsonb not null default '{}'::jsonb,
  achievements text[] not null default '{}',
  daily_streak_json jsonb not null default '{}'::jsonb,
  rewards_json jsonb not null default '{}'::jsonb,
  preferences_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.user_species_stats (
  user_id uuid not null references auth.users(id) on delete cascade,
  taxon_id integer not null check (taxon_id > 0),
  iconic_taxon_id integer,
  mastery_level smallint not null default 0 check (mastery_level between 0 and 5),
  seen_count integer not null default 0 check (seen_count >= 0),
  correct_count integer not null default 0 check (correct_count >= 0),
  next_review_date timestamptz,
  review_interval integer not null default 1 check (review_interval >= 1),
  ease_factor numeric(4,2) not null default 2.50 check (ease_factor between 1.30 and 3.00),
  last_seen_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, taxon_id)
);

create index if not exists user_species_stats_user_updated_idx
  on public.user_species_stats (user_id, updated_at desc);

create table if not exists public.user_saved_packs (
  user_id uuid not null references auth.users(id) on delete cascade,
  pack_id text not null check (char_length(pack_id) between 1 and 120),
  name text not null check (char_length(name) between 1 and 120),
  config_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (user_id, pack_id)
);

create index if not exists user_saved_packs_user_updated_idx
  on public.user_saved_packs (user_id, updated_at desc);

alter table public.user_profiles enable row level security;
alter table public.user_species_stats enable row level security;
alter table public.user_saved_packs enable row level security;

revoke all on table public.user_profiles from anon;
revoke all on table public.user_species_stats from anon;
revoke all on table public.user_saved_packs from anon;

grant select, insert, update, delete on table public.user_profiles to authenticated;
grant select, insert, update, delete on table public.user_species_stats to authenticated;
grant select, insert, update, delete on table public.user_saved_packs to authenticated;

-- Owner-scoped RLS policies (optimized with (select auth.uid()) per Supabase Postgres best practices)
do $$
declare
  tbl text;
begin
  foreach tbl in array array['user_profiles', 'user_species_stats', 'user_saved_packs'] loop
    execute format('drop policy if exists %I on public.%I', tbl || '_select_own', tbl);
    execute format(
      'create policy %I on public.%I for select to authenticated using ((select auth.uid()) = user_id)',
      tbl || '_select_own', tbl
    );
    execute format('drop policy if exists %I on public.%I', tbl || '_insert_own', tbl);
    execute format(
      'create policy %I on public.%I for insert to authenticated with check ((select auth.uid()) = user_id)',
      tbl || '_insert_own', tbl
    );
    execute format('drop policy if exists %I on public.%I', tbl || '_update_own', tbl);
    execute format(
      'create policy %I on public.%I for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id)',
      tbl || '_update_own', tbl
    );
    execute format('drop policy if exists %I on public.%I', tbl || '_delete_own', tbl);
    execute format(
      'create policy %I on public.%I for delete to authenticated using ((select auth.uid()) = user_id)',
      tbl || '_delete_own', tbl
    );
  end loop;
end $$;
