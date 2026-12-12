-- Migration 006: explicitly opt in to semantic research direction matching.

begin;

alter table public.user_research_directions
  add column if not exists semantic_enabled boolean not null default false;

alter table public.user_research_directions
  drop constraint if exists user_research_directions_keywords_count_check;
alter table public.user_research_directions
  add constraint user_research_directions_keywords_count_check check (
    (semantic_enabled and cardinality(keywords) = 0)
    or (cardinality(keywords) between 1 and 20
      and array_ndims(keywords) = 1
      and array_lower(keywords, 1) = 1)
  );

create or replace function public.validate_user_research_direction()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- The table constraint controls whether an empty array is permitted.
  if cardinality(new.keywords) > 0 and not (
    select coalesce(bool_and(
      keyword is not null
      and char_length(keyword) between 1 and 80
      and keyword !~ '^[[:space:]]|[[:space:]]$'
    ), false)
    and count(distinct lower(keyword)) = count(*)
    from unnest(new.keywords) as items(keyword)
  ) then
    raise check_violation using
      message = 'Keywords must be unique, trimmed strings of 1 to 80 characters.',
      constraint = 'user_research_directions_keywords_check';
  end if;

  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id then
      raise check_violation using message = 'The direction owner cannot be changed.';
    end if;
    new.updated_at := statement_timestamp();
  end if;

  return new;
end;
$$;

grant insert (semantic_enabled), update (semantic_enabled)
  on public.user_research_directions to authenticated;
grant select (id, name, keywords, semantic_enabled, updated_at)
  on public.user_research_directions to service_role;

create table if not exists public.research_direction_memberships (
  direction_id         uuid primary key references public.user_research_directions(id) on delete cascade,
  direction_updated_at timestamptz not null,
  generated_at         timestamptz not null,
  model_key            text not null,
  payload              jsonb not null,
  decisions            jsonb not null
);

alter table public.research_direction_memberships enable row level security;

drop policy if exists research_direction_memberships_owner_read on public.research_direction_memberships;
create policy research_direction_memberships_owner_read on public.research_direction_memberships
  for select to authenticated
  using (exists (
    select 1 from public.user_research_directions as direction
    where direction.id = research_direction_memberships.direction_id
      and direction.user_id = (select auth.uid())
      and direction.updated_at = research_direction_memberships.direction_updated_at
      and direction.semantic_enabled
  ));

revoke all on table public.research_direction_memberships from public, anon, authenticated, service_role;
grant select (direction_id, direction_updated_at, generated_at, payload)
  on table public.research_direction_memberships to authenticated;
grant select on table public.research_direction_memberships to service_role;

-- Neither clients nor the worker can write directly. The worker invokes this
-- function, which holds the parent row lock through publication.
create or replace function public.publish_research_direction_membership(
  p_direction_id uuid,
  p_direction_updated_at timestamptz,
  p_generated_at timestamptz,
  p_model_key text,
  p_payload jsonb,
  p_decisions jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform 1 from public.user_research_directions as direction
  where direction.id = p_direction_id
    and direction.updated_at = p_direction_updated_at
    and direction.semantic_enabled
  for no key update;
  if not found then
    return false;
  end if;

  insert into public.research_direction_memberships as previous (
    direction_id, direction_updated_at, generated_at, model_key, payload, decisions
  ) values (
    p_direction_id, p_direction_updated_at, p_generated_at, p_model_key, p_payload, p_decisions
  )
  on conflict (direction_id) do update set
    direction_updated_at = excluded.direction_updated_at,
    generated_at = excluded.generated_at,
    model_key = excluded.model_key,
    payload = excluded.payload,
    decisions = excluded.decisions
  where previous.generated_at < excluded.generated_at;

  return found;
end;
$$;

revoke all on function public.publish_research_direction_membership(uuid, timestamptz, timestamptz, text, jsonb, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.publish_research_direction_membership(uuid, timestamptz, timestamptz, text, jsonb, jsonb)
  to service_role;

commit;
