-- Migration 004: 创建每个已登录用户的私有研究方向

begin;

-- ========== 用户研究方向 ==========
create table if not exists public.user_research_directions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null,
  keywords    text[] not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint user_research_directions_name_check check (
    char_length(name) between 1 and 50
    and name !~ '^[[:space:]]|[[:space:]]$'
  ),
  constraint user_research_directions_keywords_count_check check (
    cardinality(keywords) between 1 and 20
    and array_ndims(keywords) = 1
    and array_lower(keywords, 1) = 1
  )
);

create unique index if not exists user_research_directions_user_name_idx
  on public.user_research_directions (user_id, lower(name));

create or replace function public.validate_user_research_direction()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- 逐项约束需要展开数组。忽略大小写比较，保留关键词原始写法。
  if not (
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

drop trigger if exists user_research_directions_validate on public.user_research_directions;
create trigger user_research_directions_validate
  before insert or update on public.user_research_directions
  for each row execute function public.validate_user_research_direction();

alter table public.user_research_directions enable row level security;

drop policy if exists user_research_directions_owner on public.user_research_directions;
create policy user_research_directions_owner on public.user_research_directions
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- Supabase 新表可能继承默认授权，先移除再授予业务所需列权限。
revoke all on table public.user_research_directions from public, anon, authenticated;
grant select, delete on table public.user_research_directions to authenticated;
grant insert (name, keywords), update (name, keywords)
  on table public.user_research_directions to authenticated;

commit;
