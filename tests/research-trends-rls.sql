\set ON_ERROR_STOP on
-- Run in a fresh database. Roles may already exist from the directions test.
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
   'Robotics', array['robot'], '2026-12-11T00:00:00Z'),
  ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '22222222-2222-4222-8222-222222222222',
   'Vision', array['vision'], '2026-12-11T00:00:00Z');

set role service_role;
do $$
declare
  alice uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  bob uuid := 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  revision timestamptz := '2026-12-11T00:00:00Z';
begin
  if (select count(*) from public.user_research_directions where keywords is not null and updated_at = revision) <> 2 then
    raise exception 'Worker could not read the direction inputs';
  end if;
  if not public.publish_research_trend('arxiv', null, null, '2026-12-12', '2026-12-12T03:00:00Z', null, '{"result":"public"}')
    or not public.publish_research_trend(alice::text, alice, revision, '2026-12-12', '2026-12-12T03:00:00Z', 'test', '{"result":"alice"}')
    or not public.publish_research_trend(bob::text, bob, revision, '2026-12-12', '2026-12-12T03:00:00Z', 'test', '{"result":"bob"}') then
    raise exception 'Worker could not publish the expected rows';
  end if;
  if public.publish_research_trend('arxiv', null, null, '2026-12-11', '2026-12-12T04:00:00Z', null, '{}')
    or public.publish_research_trend('arxiv', null, null, '2026-12-12', '2026-12-12T02:00:00Z', null, '{}')
    or public.publish_research_trend('arxiv', null, null, '2026-12-12', '2026-12-12T03:00:00Z', null, '{}') then
    raise exception 'An older or identical public result replaced the current one';
  end if;
  if not public.publish_research_trend('arxiv', null, null, '2026-12-12', '2026-12-12T04:00:00Z', null, '{"result":"public-newer"}') then
    raise exception 'A newer same-day public result was not published';
  end if;
  begin
    perform public.publish_research_trend('arxiv', alice, revision, '2026-12-12', '2026-12-12T05:00:00Z', 'test', '{}');
    raise exception 'A direction row was published to the public scope';
  exception when check_violation then null;
  end;
  begin
    perform public.publish_research_trend('arxiv', null, null, '2026-12-12', '2026-12-12T05:00:00Z', null, '[]');
    raise exception 'A non-object payload was published';
  exception when check_violation then null;
  end;
end $$;
reset role;

set role anon;
do $$
begin
  if (select array_agg(scope_key) from public.research_trend_analyses) is distinct from array['arxiv'] then
    raise exception 'Anonymous access did not return just the public trend';
  end if;
  if (select payload->>'result' from public.research_trend_analyses where scope_key = 'arxiv') is distinct from 'public-newer' then
    raise exception 'The public result is not the newest successful publication';
  end if;
  if has_table_privilege('public.research_trend_analyses', 'INSERT, UPDATE, DELETE')
    or has_function_privilege('public.publish_research_trend(text,uuid,timestamptz,date,timestamptz,text,jsonb)', 'EXECUTE') then
    raise exception 'Anonymous client can publish trends';
  end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
do $$
begin
  if (select array_agg(scope_key order by scope_key) from public.research_trend_analyses)
    is distinct from array['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'arxiv'] then
    raise exception 'Alice could not read exactly her trend and the public one';
  end if;
  if has_table_privilege('public.research_trend_analyses', 'INSERT, UPDATE, DELETE')
    or has_function_privilege('public.publish_research_trend(text,uuid,timestamptz,date,timestamptz,text,jsonb)', 'EXECUTE') then
    raise exception 'Authenticated client can publish trends';
  end if;
end $$;

select set_config('request.jwt.claim.sub', '22222222-2222-4222-8222-222222222222', false);
do $$
begin
  if (select array_agg(scope_key order by scope_key) from public.research_trend_analyses)
    is distinct from array['arxiv', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'] then
    raise exception 'Bob could not read exactly his trend and the public one';
  end if;
end $$;

select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
update public.user_research_directions set keywords = array['robotics'];
do $$
begin
  if (select array_agg(scope_key) from public.research_trend_analyses) is distinct from array['arxiv'] then
    raise exception 'A previous direction revision is still visible after editing';
  end if;
end $$;
reset role;

set role service_role;
do $$
declare
  alice uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  current_revision timestamptz;
begin
  select updated_at into strict current_revision from public.user_research_directions where id = alice;
  if public.publish_research_trend(alice::text, alice, '2026-12-11T00:00:00Z', '2026-12-13', '2026-12-13T00:00:00Z', 'test', '{}') then
    raise exception 'The worker published an old direction revision after editing';
  end if;
  if not public.publish_research_trend(alice::text, alice, current_revision, '2026-12-12', '2026-12-12T05:00:00Z', 'test', '{"result":"edited"}') then
    raise exception 'The worker could not publish a new direction revision';
  end if;
end $$;
reset role;

set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', false);
do $$
begin
  if (select payload->>'result' from public.research_trend_analyses where direction_id is not null) is distinct from 'edited' then
    raise exception 'The current direction result is not visible';
  end if;
end $$;
delete from public.user_research_directions;
reset role;

set role service_role;
do $$
declare alice uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
begin
  if exists (select 1 from public.research_trend_analyses where direction_id = alice) then
    raise exception 'Deleting a direction did not delete its published trend';
  end if;
  if public.publish_research_trend(alice::text, alice, '2026-12-11T00:00:00Z', '2026-12-13', '2026-12-13T00:00:00Z', 'test', '{}') then
    raise exception 'The worker republished a deleted direction';
  end if;
end $$;
reset role;
