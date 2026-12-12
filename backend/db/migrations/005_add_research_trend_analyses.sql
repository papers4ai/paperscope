-- Migration 005: publish arXiv and private direction trend analyses.

begin;

create table if not exists public.research_trend_analyses (
  scope_key            text primary key,
  direction_id         uuid references public.user_research_directions(id) on delete cascade,
  direction_updated_at timestamptz,
  window_end           date not null,
  generated_at         timestamptz not null default now(),
  model                text,
  payload              jsonb not null,
  constraint research_trend_analyses_scope_check check (
    (scope_key = 'arxiv' and direction_id is null and direction_updated_at is null)
    or (direction_id is not null and direction_updated_at is not null and scope_key = direction_id::text)
  ),
  constraint research_trend_analyses_payload_check check (jsonb_typeof(payload) = 'object')
);

create index if not exists research_trend_analyses_direction_idx
  on public.research_trend_analyses (direction_id) where direction_id is not null;

alter table public.research_trend_analyses enable row level security;

drop policy if exists research_trend_analyses_public_read on public.research_trend_analyses;
create policy research_trend_analyses_public_read on public.research_trend_analyses
  for select to anon, authenticated using (scope_key = 'arxiv');

drop policy if exists research_trend_analyses_owner_read on public.research_trend_analyses;
create policy research_trend_analyses_owner_read on public.research_trend_analyses
  for select to authenticated
  using (exists (
    select 1 from public.user_research_directions as direction
    where direction.id = research_trend_analyses.direction_id
      and direction.updated_at = research_trend_analyses.direction_updated_at
      and direction.user_id = (select auth.uid())
  ));

revoke all on table public.research_trend_analyses from public, anon, authenticated, service_role;
grant select on table public.research_trend_analyses to anon, authenticated;
grant select, insert, update on table public.research_trend_analyses to service_role;
-- The publish RPC locks a direction before checking its revision. The lock
-- requires UPDATE privilege on at least one column of the parent table.
grant select (id, keywords, updated_at), update (updated_at)
  on table public.user_research_directions to service_role;

create or replace function public.publish_research_trend(
  p_scope_key text,
  p_direction_id uuid,
  p_direction_updated_at timestamptz,
  p_window_end date,
  p_generated_at timestamptz,
  p_model text,
  p_payload jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_direction_id is not null then
    perform 1 from public.user_research_directions as direction
    where direction.id = p_direction_id and direction.updated_at = p_direction_updated_at
    for no key update;
    if not found then
      return false;
    end if;
  end if;

  insert into public.research_trend_analyses as previous (
    scope_key, direction_id, direction_updated_at, window_end, generated_at, model, payload
  ) values (
    p_scope_key, p_direction_id, p_direction_updated_at, p_window_end, p_generated_at, p_model, p_payload
  )
  on conflict (scope_key) do update set
    direction_updated_at = excluded.direction_updated_at,
    window_end = excluded.window_end,
    generated_at = excluded.generated_at,
    model = excluded.model,
    payload = excluded.payload
  where (previous.window_end, previous.generated_at) < (excluded.window_end, excluded.generated_at);

  return found;
end;
$$;

revoke all on function public.publish_research_trend(text, uuid, timestamptz, date, timestamptz, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.publish_research_trend(text, uuid, timestamptz, date, timestamptz, text, jsonb)
  to service_role;

commit;
