-- Phase 3C: Shared Postgres cache & quality feedback loop for Coach IA v2 (backend-only RLS)

create table if not exists public.ai_explanations_cache (
  correct_taxon_id integer not null check (correct_taxon_id > 0),
  wrong_taxon_id integer not null check (wrong_taxon_id > 0 and wrong_taxon_id <> correct_taxon_id),
  media_type text not null default 'photo' check (media_type in ('photo', 'sound')),
  locale text not null check (locale in ('fr', 'en', 'nl')),
  prompt_version text not null default 'v2',
  model text not null,
  severity text not null check (severity in ('CLOSE', 'MEDIUM', 'HUGE')),
  payload_json jsonb not null,
  sources_json jsonb not null default '[]'::jsonb,
  helpful_count integer not null default 0 check (helpful_count >= 0),
  unhelpful_count integer not null default 0 check (unhelpful_count >= 0),
  regen_count smallint not null default 0 check (regen_count >= 0),
  needs_regen boolean not null default false,
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (correct_taxon_id, wrong_taxon_id, media_type, locale, prompt_version)
);

create index if not exists ai_explanations_cache_created_at_idx
  on public.ai_explanations_cache (created_at desc);

alter table public.ai_explanations_cache enable row level security;
revoke all on table public.ai_explanations_cache from anon, authenticated;
