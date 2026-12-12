\set ON_ERROR_STOP on
-- Run in a fresh database. Roles may already exist from other RLS tests.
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

insert into auth.users (id) values
  ('11111111-1111-4111-8111-111111111111'),
  ('22222222-2222-4222-8222-222222222222');
insert into public.user_research_directions (id, user_id, name, keywords, updated_at) values
  ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '11111111-1111-4111-8111-111111111111',
   'Robotics', array['robot'], '2026-12-11T00:00:00Z');

\ir ../backend/db/migrations/006_add_research_direction_memberships.sql

set role service_role;
do $$
declare
  direction_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  existing record;
begin
  select name, keywords, updated_at, semantic_enabled into strict existing
    from public.user_research_directions where id = direction_id;
  if existing.semantic_enabled or existing.name <> 'Robotics' or existing.keywords <> array['robot'] then
    raise exception 'Migrating the pre-existing direction did not preserve its text and default to opted out';
  end if;
  if public.publish_research_direction_membership(direction_id, existing.updated_at,
      '2026-12-12T00:00:00Z', 'test', '{}', '{}') then
    raise exception 'The worker published an opted-out direction';
  end if;
  if has_table_privilege('public.research_direction_memberships', 'INSERT, UPDATE, DELETE') then
    raise exception 'The worker has direct write access outside the publish function';
  end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
update public.user_research_directions set semantic_enabled = true where name = 'Robotics';
insert into public.user_research_directions (name, keywords) values ('Default', array['default']);
do $$
begin
  if (select semantic_enabled from public.user_research_directions where name = 'Default') is distinct from false then
    raise exception 'A new direction defaulted to opted in';
  end if;
  if has_table_privilege('public.research_direction_memberships', 'INSERT, UPDATE, DELETE')
    or has_function_privilege('public.publish_research_direction_membership(uuid,timestamptz,timestamptz,text,jsonb,jsonb)', 'EXECUTE')
    or has_column_privilege('public.research_direction_memberships', 'decisions', 'SELECT')
    or has_column_privilege('public.research_direction_memberships', 'model_key', 'SELECT') then
    raise exception 'Authenticated clients can publish or see internal membership data';
  end if;
end $$;

insert into public.user_research_directions (name, keywords, semantic_enabled)
  values ('Name only', array[]::text[], true);
do $$
begin
  if not exists (select 1 from public.user_research_directions
    where name = 'Name only' and semantic_enabled and cardinality(keywords) = 0) then
    raise exception 'A semantic direction with only a name could not be saved';
  end if;
  begin
    update public.user_research_directions set semantic_enabled = false where name = 'Name only';
    raise exception 'Opting out without any keywords was allowed';
  exception when check_violation then null;
  end;
  begin
    insert into public.user_research_directions (name, keywords) values ('Empty', array[]::text[]);
    raise exception 'A keyword-only direction was created without keywords';
  exception when check_violation then null;
  end;
  begin
    update public.user_research_directions set keywords = array['Robot', 'robot'] where name = 'Name only';
    raise exception 'A semantic direction accepted duplicate nonempty keywords';
  exception when check_violation then null;
  end;
  update public.user_research_directions
    set keywords = array['name'], semantic_enabled = false where name = 'Name only';
  if not exists (select 1 from public.user_research_directions
    where name = 'Name only' and not semantic_enabled and keywords = array['name']) then
    raise exception 'Opting out while adding a keyword did not save';
  end if;
end $$;

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
insert into public.user_research_directions (name, keywords, semantic_enabled) values ('Vision', array['vision'], true);
do $$
declare count_updated integer;
begin
  update public.user_research_directions set semantic_enabled = false where name = 'Robotics';
  get diagnostics count_updated = ROW_COUNT;
  if count_updated <> 0 then raise exception 'An account changed another account''s opt-in'; end if;
end $$;
reset role;

set role service_role;
do $$
declare direction record;
begin
  for direction in
    select id, name, updated_at from public.user_research_directions where semantic_enabled order by id
  loop
    if not public.publish_research_direction_membership(direction.id, direction.updated_at,
        '2026-12-12T01:00:00Z', 'test', jsonb_build_object('name', direction.name), '{"test":true}') then
      raise exception 'The worker could not publish an opted-in direction';
    end if;
    if public.publish_research_direction_membership(direction.id, direction.updated_at,
        '2026-12-12T00:59:00Z', 'test', '{}', '{}')
      or public.publish_research_direction_membership(direction.id, direction.updated_at,
        '2026-12-12T01:00:00Z', 'test', '{}', '{}') then
      raise exception 'The worker replaced a current generation with an older or equal one';
    end if;
  end loop;
  if (select count(*) from public.research_direction_memberships where decisions->>'test' = 'true') <> 2 then
    raise exception 'The worker could not read two saved decision sets';
  end if;
end $$;
reset role;

set role anon;
do $$
begin
  if has_any_column_privilege('public.research_direction_memberships', 'SELECT')
    or has_table_privilege('public.research_direction_memberships', 'INSERT, UPDATE, DELETE')
    or has_function_privilege('public.publish_research_direction_membership(uuid,timestamptz,timestamptz,text,jsonb,jsonb)', 'EXECUTE') then
    raise exception 'Anonymous clients have access to membership data or publication';
  end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
do $$
begin
  if (select array_agg(payload->>'name') from public.research_direction_memberships) is distinct from array['Robotics'] then
    raise exception 'Alice could not read exactly her membership';
  end if;
end $$;
select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
do $$
begin
  if (select array_agg(payload->>'name') from public.research_direction_memberships) is distinct from array['Vision'] then
    raise exception 'Bob could not read exactly his membership';
  end if;
end $$;
reset role;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
select set_config('test.direction_revision', updated_at::text, true)
  from public.user_research_directions where name = 'Robotics';
update public.user_research_directions set keywords = array['robotics'] where name = 'Robotics';
do $$
begin
  if exists (select direction_id from public.research_direction_memberships) then
    raise exception 'A previous result is still visible after a direction edit';
  end if;
end $$;

set local role service_role;
do $$
declare
  direction_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  current_revision timestamptz;
begin
  select updated_at into strict current_revision from public.user_research_directions where id = direction_id;
  if public.publish_research_direction_membership(direction_id, current_setting('test.direction_revision')::timestamptz,
      '2026-12-12T02:00:00Z', 'test', '{}', '{}') then
    raise exception 'The worker published a stale direction revision';
  end if;
  if not public.publish_research_direction_membership(direction_id, current_revision,
      '2026-12-12T02:00:00Z', 'test', '{"name":"Edited"}', '{}') then
    raise exception 'The worker could not publish the edited direction';
  end if;
end $$;

set local role authenticated;
do $$
begin
  if (select array_agg(payload->>'name') from public.research_direction_memberships) is distinct from array['Edited'] then
    raise exception 'The fresh membership is not visible';
  end if;
end $$;
update public.user_research_directions set semantic_enabled = false where name = 'Robotics';
do $$
begin
  if exists (select direction_id from public.research_direction_memberships) then
    raise exception 'A result is still visible after opt-out';
  end if;
end $$;

set local role service_role;
do $$
declare
  direction_id uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  current_revision timestamptz;
begin
  select updated_at into strict current_revision from public.user_research_directions where id = direction_id;
  if public.publish_research_direction_membership(direction_id, current_revision,
      '2026-12-12T03:00:00Z', 'test', '{}', '{}') then
    raise exception 'The worker published a current revision after opt-out';
  end if;
end $$;

set local role authenticated;
delete from public.user_research_directions where name = 'Robotics';
set local role service_role;
do $$
begin
  if exists (select 1 from public.research_direction_memberships where direction_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') then
    raise exception 'Deleting a direction did not delete its membership';
  end if;
end $$;
commit;
