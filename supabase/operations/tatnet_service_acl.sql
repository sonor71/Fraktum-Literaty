-- Opt in to one existing service per invocation with psql -v service=collab|voice|bot.
-- This script does not provision passwords, service logins or schemas.
begin;
set local lock_timeout='5s';
select set_config('literary.tatnet_service', :'service', true);
do $$
declare
  service text:=current_setting('literary.tatnet_service');
  role_name text;
  relation_name text;
  policy_name text;
  policy_clause text;
begin
  role_name:=case service when 'collab' then 'lit_collab_sync' when 'voice' then 'lit_voice_api' when 'bot' then 'lit_bot_api' end;
  if role_name is null then raise exception 'Choose collab, voice or bot'; end if;
  if not exists(select from pg_roles where rolname=role_name) then
    execute format('create role %I nologin',role_name);
  end if;
  if exists(select from pg_roles where rolname=role_name and
    (rolcanlogin or rolsuper or rolbypassrls or rolcreaterole or rolcreatedb or rolreplication))
    or pg_has_role('anon',role_name,'MEMBER') or pg_has_role('authenticated',role_name,'MEMBER') then
    raise exception 'Unexpected privileges or membership on %',role_name;
  end if;
  execute format('grant usage on schema lit_private to %I',role_name);
  case service
    when 'collab' then
      for relation_name,policy_name,policy_clause in select * from (values
        ('collab_projects','collab_sync_projects','using(true) with check(true)'),
        ('collab_members','collab_sync_members','using(true)'),
        ('collab_blocks','collab_sync_blocks','using(true) with check(true)'),
        ('collab_receipts','collab_sync_receipts','using(true) with check(true)'),
        ('collab_ops','collab_sync_ops','using(true) with check(true)'),
        ('collab_geometry','collab_sync_geometry','using(true) with check(true)'),
        ('collab_threads','collab_sync_threads','using(true) with check(true)'),
        ('collab_replies','collab_sync_replies','using(true) with check(true)')
      ) objects(rel,policy,clause) loop
        if not exists(select from pg_class where oid=to_regclass('lit_private.'||relation_name) and relrowsecurity) then
          raise exception 'Missing protected relation lit_private.%',relation_name;
        end if;
        if not exists(select from pg_policies where schemaname='lit_private' and tablename=relation_name and policyname=policy_name) then
          execute format('create policy %I on lit_private.%I %s to lit_collab_sync %s',policy_name,relation_name,
            case when relation_name='collab_members' then 'for select' else '' end,policy_clause);
        elsif not exists(select from pg_policies where schemaname='lit_private' and tablename=relation_name
          and policyname=policy_name and roles=array['lit_collab_sync']::name[]) then
          raise exception 'Unexpected existing policy %',policy_name;
        end if;
      end loop;
      grant select,update(revision) on lit_private.collab_projects to lit_collab_sync;
      grant select on lit_private.collab_members to lit_collab_sync;
      grant select,insert,update(checkpoint,checkpoint_revision) on lit_private.collab_blocks to lit_collab_sync;
      grant select,insert on lit_private.collab_receipts,lit_private.collab_replies to lit_collab_sync;
      grant select,insert,delete on lit_private.collab_ops to lit_collab_sync;
      grant select,insert,update(geometry,revision) on lit_private.collab_geometry to lit_collab_sync;
      grant select,insert,update(status) on lit_private.collab_threads to lit_collab_sync;
      grant execute on function lit_private.collab_user_name(uuid) to lit_collab_sync;
    when 'voice' then
      grant execute on function lit_private.voice_reserve(text,uuid,uuid,timestamptz),lit_private.voice_roster(),
        lit_private.voice_refresh(uuid),lit_private.voice_release(uuid,uuid,timestamptz) to lit_voice_api;
      if to_regprocedure('lit_private.infra_turn_allowed(uuid,uuid)') is not null then
        grant execute on function lit_private.infra_turn_allowed(uuid,uuid) to lit_voice_api;
      end if;
    when 'bot' then
      grant execute on function lit_private.bot_request(text,text,jsonb),lit_private.bot_prune_events() to lit_bot_api;
  end case;
end
$$;
commit;
