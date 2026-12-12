\set ON_ERROR_STOP on
-- Run on a fresh, disposable PostgreSQL instance. The JWT owner is simulated by role and claim.
create role anon;
create role authenticated;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

\ir ../backend/db/migrations/004_add_user_research_directions.sql

insert into auth.users (id) values
  ('11111111-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222');

set role anon;
do $$
begin
  begin
    perform id from public.user_research_directions;
    raise exception 'Anonymous role can read directions';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
insert into public.user_research_directions(name, keywords) values ('Robotics', array['robot']);
do $$
declare previous_revision timestamptz;
declare row_count integer;
begin
  select updated_at into strict previous_revision from public.user_research_directions;
  update public.user_research_directions
    set keywords = array['robotics'] where updated_at = previous_revision;
  get diagnostics row_count = ROW_COUNT;
  if row_count <> 1 then raise exception 'Owner update affected % rows', row_count; end if;
  update public.user_research_directions
    set keywords = array['stale'] where updated_at = previous_revision;
  get diagnostics row_count = ROW_COUNT;
  if row_count <> 0 then raise exception 'Stale edit unexpectedly updated a row'; end if;
end $$;

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
do $$
declare row_count integer;
begin
  if exists (select 1 from public.user_research_directions) then
    raise exception 'Second account can read first account';
  end if;
  update public.user_research_directions set name = 'Other';
  get diagnostics row_count = ROW_COUNT;
  if row_count <> 0 then raise exception 'Second account can update first account'; end if;
  delete from public.user_research_directions;
  get diagnostics row_count = ROW_COUNT;
  if row_count <> 0 then raise exception 'Second account can delete first account'; end if;
end $$;
insert into public.user_research_directions(name, keywords) values ('Robotics', array['embodied']);
delete from public.user_research_directions where name = 'Robotics';

select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
do $$
begin
  if not exists (
    select 1 from public.user_research_directions
    where name = 'Robotics' and keywords = array['robotics']
  ) then raise exception 'Owner could not read the expected saved direction'; end if;
end $$;
reset role;
