\set ON_ERROR_STOP on
-- Run in a fresh database. Roles may already exist from the other RLS tests.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role bypassrls;
  end if;
end $$;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;

\ir ../backend/db/migrations/004_add_user_research_directions.sql
\ir ../backend/db/migrations/005_add_research_trend_analyses.sql
\ir ../backend/db/migrations/006_add_research_direction_memberships.sql

insert into auth.users (id) values
  ('11111111-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222');
insert into public.user_research_directions (id, user_id, name, keywords, semantic_enabled, updated_at) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
   'Robotics', array['robot'], true, '2026-12-11T00:00:00.123456Z');

set role service_role;
do $$
declare
  direction_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  revision timestamptz := '2026-12-11T00:00:00.123456Z';
begin
  if not public.publish_research_direction_membership(direction_id, revision,
      '2026-12-12T00:00:00Z', 'test', '{"test":true}', '{}') then
    raise exception 'Could not publish the initial membership';
  end if;
  if not public.publish_research_trend(direction_id::text, direction_id, revision,
      '2026-12-11', '2026-12-12T00:00:00Z', 'test', '{"test":true}') then
    raise exception 'Could not publish the initial trend';
  end if;
end $$;
reset role;

\ir ../backend/db/migrations/007_add_research_direction_logos.sql

set role anon;
do $$
begin
  if has_column_privilege('public.user_research_directions', 'logo', 'SELECT')
    or has_column_privilege('public.user_research_directions', 'logo', 'INSERT')
    or has_column_privilege('public.user_research_directions', 'logo', 'UPDATE') then
    raise exception 'Anonymous clients can access private logos';
  end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
insert into public.user_research_directions (name, keywords) values ('Default', array['default']);
insert into public.user_research_directions (name, keywords, semantic_enabled, logo)
  values ('Name only', array[]::text[], true, 'sparkle');
do $$
declare prior_revision timestamptz := '2026-12-11T00:00:00.123456Z';
begin
  if (select count(*) from public.user_research_directions where logo = 'compass') <> 2 then
    raise exception 'The existing and new directions did not both default to compass';
  end if;
  if (select logo from public.user_research_directions where name = 'Name only') is distinct from 'sparkle' then
    raise exception 'The owner could not choose a logo on insert';
  end if;
  begin
    update public.user_research_directions set logo = 'invalid' where name = 'Robotics';
    raise exception 'An unsupported logo was accepted';
  exception when check_violation then null;
  end;
  begin
    update public.user_research_directions set logo = null where name = 'Robotics';
    raise exception 'A null logo was accepted';
  exception when not_null_violation then null;
  end;
  begin
    update public.user_research_directions set semantic_enabled = false where name = 'Name only';
    raise exception 'Opt-out without keywords passed after the logo migration';
  exception when check_violation then null;
  end;
  begin
    update public.user_research_directions set keywords = array['Robot', 'robot'] where name = 'Robotics';
    raise exception 'Duplicate keywords passed after the logo migration';
  exception when check_violation then null;
  end;

  -- The browser can send existing content fields together with its logo.
  update public.user_research_directions
    set logo = 'robot', name = 'Robotics', keywords = array['robot'], semantic_enabled = true
    where name = 'Robotics';
  if not exists (select 1 from public.user_research_directions
    where name = 'Robotics' and logo = 'robot' and updated_at = prior_revision) then
    raise exception 'Changing only the logo changed the semantic revision';
  end if;
  if not exists (select direction_id from public.research_direction_memberships)
    or not exists (select scope_key from public.research_trend_analyses) then
    raise exception 'Changing only the logo hid a current result';
  end if;
end $$;

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
do $$
declare updated integer;
begin
  if exists (select logo from public.user_research_directions) then
    raise exception 'A second user can read the first user''s logos';
  end if;
  update public.user_research_directions set logo = 'leaf';
  get diagnostics updated = ROW_COUNT;
  if updated <> 0 then raise exception 'A second user can change the first user''s logos'; end if;
end $$;
reset role;

set role service_role;
do $$
declare
  direction_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  revision timestamptz := '2026-12-11T00:00:00.123456Z';
begin
  if (select updated_at from public.user_research_directions where id = direction_id) is distinct from revision then
    raise exception 'The worker reads a different revision after the logo update';
  end if;
  if not public.publish_research_direction_membership(direction_id, revision,
      '2026-12-12T01:00:00Z', 'test', '{"after_logo":true}', '{}') then
    raise exception 'The logo update prevented publication for the existing revision';
  end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
do $$
declare
  next_revision timestamptz;
  previous_revision timestamptz;
begin
  update public.user_research_directions set name = 'Robotics and control' where name = 'Robotics'
    returning updated_at into strict next_revision;
  if next_revision <= '2026-12-11T00:00:00.123456Z'::timestamptz then
    raise exception 'Changing the name did not advance the revision';
  end if;
  if exists (select direction_id from public.research_direction_memberships)
    or exists (select scope_key from public.research_trend_analyses) then
    raise exception 'Changing the name did not hide the old results';
  end if;

  previous_revision := next_revision;
  update public.user_research_directions set keywords = array['control'] where name = 'Robotics and control'
    returning updated_at into strict next_revision;
  if next_revision <= previous_revision then raise exception 'Changing keywords did not advance the revision'; end if;

  previous_revision := next_revision;
  update public.user_research_directions set semantic_enabled = false where name = 'Robotics and control'
    returning updated_at into strict next_revision;
  if next_revision <= previous_revision then raise exception 'Changing the matching mode did not advance the revision'; end if;
end $$;
reset role;
