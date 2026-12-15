-- Before deploying, save psql -XqAt output to a protected file. The result is
-- executable DDL for the exact definitions and grants found on this database.
begin read only;

with saved as (
  select pg_get_expr(polqual,polrelid) as post_policy,
    pg_get_functiondef('lit_private.admin_post_access(uuid)'::regprocedure) as post_helper
  from pg_policy where polrelid='public.lit_posts'::regclass and polname='administration_posts_read'
), evaluation as (
  select pg_get_expr(polqual,polrelid) as owner_policy
  from pg_policy where polrelid='public.lit_evaluation_session_items'::regclass and polname='owner evaluation items'
), new_profile_grants as (
  select string_agg(quote_ident(a.attname),',' order by a.attnum) as names
  from pg_attribute a
  where a.attrelid='public.lit_profiles'::regclass and a.attnum>0 and not a.attisdropped
    and a.attname in ('id','username','nickname','first_name','last_name','account_role','wanted_genres','unwanted_genres')
    and not exists(select from aclexplode(a.attacl) acl where acl.grantee='authenticated'::regrole and acl.privilege_type='INSERT')
), profile_restore as (
  select case when to_regprocedure('public.lit_save_my_profile(jsonb,jsonb)') is null then concat_ws(E'\n',
    'drop function if exists public.lit_save_my_profile(jsonb,jsonb);',
    'drop policy if exists tatnet_profile_owner_update on public.lit_profiles;',
    'drop policy if exists tatnet_profile_update_scope on public.lit_profiles;',
    (select format('revoke update (%s) on public.lit_profiles from authenticated;',string_agg(quote_ident(a.attname),',' order by a.attnum))
      from pg_attribute a
      where a.attrelid='public.lit_profiles'::regclass and not a.attisdropped
        and a.attname in ('nickname','username','first_name','last_name','bio','current_status','interests','favorite_topics')
        and not exists(select from aclexplode(a.attacl) acl where acl.grantee='authenticated'::regrole and acl.privilege_type='UPDATE')
      having count(*)>0)) end as ddl
), legacy_communities as (
  select string_agg(format('create policy %I on public.%I as %s for %s to %s%s%s;',
    policyname,tablename,permissive,cmd,
    (select string_agg(quote_ident(role_name),',') from unnest(roles) role_name),
    case when qual is not null then format(' using (%s)',qual) else '' end,
    case when with_check is not null then format(' with check (%s)',with_check) else '' end),
    E'\n' order by tablename,policyname) as ddl
  from pg_policies where schemaname='public' and (tablename,policyname) in
    (('lit_communities','lit_communities_public_read'),('lit_community_members','lit_members_manage'))
), helper_grant as (
  select case when helper is not null and not has_function_privilege('authenticated',helper,'execute')
    then 'revoke execute on function private.lit_is_conversation_member(uuid,uuid) from authenticated;' end as restore_acl
  from (select to_regprocedure('private.lit_is_conversation_member(uuid,uuid)') as helper) entry
), reactions as (
  select string_agg(format('drop policy if exists %I on public.%I;',policy,relation),E'\n' order by relation,policy) as ddl
  from unnest(array['lit_comment_reactions','lit_post_reactions']) r(relation)
  cross join unnest(array['tatnet_reaction_read_scope','tatnet_reaction_insert_scope','tatnet_reaction_update_scope',
    'tatnet_reaction_delete_scope']) p(policy)
)
select concat_ws(E'\n',
 'begin;',
 'set local lock_timeout = ''5s'';',
 format('alter policy administration_posts_read on public.lit_posts using (%s);',saved.post_policy),
 saved.post_helper||';',
 case when evaluation.owner_policy is not null then format('alter policy "owner evaluation items" on public.lit_evaluation_session_items using (%s);',evaluation.owner_policy) end,
 'drop policy if exists tatnet_comment_insert_scope on public.lit_comments;',
 'drop policy if exists tatnet_comment_update_scope on public.lit_comments;',
 'drop policy if exists tatnet_comment_delete_scope on public.lit_comments;',
 reactions.ddl,
 profile_restore.ddl,
 'drop policy if exists tatnet_community_direct_scope on public.lit_communities;',
 'drop policy if exists tatnet_community_direct_scope on public.lit_community_members;',
 legacy_communities.ddl,
 'drop policy if exists tatnet_profile_onboarding_scope on public.lit_profiles;',
 'drop policy if exists tatnet_profile_onboarding on public.lit_profiles;',
 case when new_profile_grants.names is not null then
   format('revoke insert (%s) on public.lit_profiles from authenticated;',new_profile_grants.names) end,
 helper_grant.restore_acl,
 'drop function if exists public.lit_commit_feed_post(uuid,text,jsonb);',
 'drop function if exists lit_private.tatnet_commit_feed_post(uuid,text,jsonb);',
 'drop function if exists lit_private.tatnet_comment_visible(uuid);',
 'drop function if exists lit_private.tatnet_owns_evaluation_session(uuid);',
 'drop function if exists lit_private.tatnet_post_row_visible(uuid,uuid,text,uuid,text,uuid,uuid);',
 'notify pgrst,''reload schema'';',
 'commit;') as rollback_sql
from saved cross join new_profile_grants cross join helper_grant cross join reactions cross join profile_restore cross join legacy_communities left join evaluation on true;
rollback;
