-- Migration 007: store private direction icons independently of analysis revisions.

begin;

alter table public.user_research_directions
  add column if not exists logo text not null default 'compass';

alter table public.user_research_directions
  drop constraint if exists user_research_directions_logo_check;
alter table public.user_research_directions
  add constraint user_research_directions_logo_check check (logo in (
    'compass', 'layers', 'orbit', 'brain', 'heart-pulse', 'microscope', 'dna', 'leaf',
    'satellite', 'robot', 'circuit', 'wave', 'network', 'book', 'map', 'sparkle'
  ));

grant insert (logo), update (logo) on public.user_research_directions to authenticated;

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
    -- A visual change keeps existing classifications and reports current.
    if row(new.name, new.keywords, new.semantic_enabled) is distinct from
       row(old.name, old.keywords, old.semantic_enabled) then
      new.updated_at := greatest(statement_timestamp(), old.updated_at + interval '1 microsecond');
    else
      new.updated_at := old.updated_at;
    end if;
  end if;

  return new;
end;
$$;

commit;
