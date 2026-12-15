-- Read-only inspection. No application rows, account identities or secrets.
begin read only;

select current_setting('server_version') as postgres_version,
  current_setting('pgrst.db_schemas',true) as configured_api_schemas;

with expected(name,kind) as (values
  ('lit_profiles','relation'),('lit_posts','relation'),('lit_post_media','relation'),('lit_comments','relation'),
  ('lit_post_reactions','relation'),('lit_comment_reactions','relation'),('lit_works','relation'),
  ('lit_work_versions','relation'),('lit_studio_drafts','relation'),
  ('lit_studio_checkpoints','relation'),('lit_community_members','server-only relation'),
  ('lit_conversations','relation'),('lit_conversation_members','relation'),('lit_messages','relation'),
  ('lit_notifications','relation'),('lit_calls','relation'),('lit_call_signals','relation'),
  ('lit_save_my_profile','rpc'),('lit_replace_my_profile_details','rpc'),('lit_get_or_create_direct_conversation','rpc'),
  ('lit_messenger_command','rpc'),('lit_save_studio_draft','rpc'),('lit_create_studio_checkpoint','rpc'),
  ('lit_start_collaboration','rpc'),('lit_list_collaboration','rpc'),('lit_community_get','rpc'),
  ('lit_community_member_change','rpc'),('lit_community_section','rpc'),('lit_community_reserve_asset','rpc'),
  ('lit_community_voice','rpc'),('lit_account_portal','rpc'),('lit_commit_feed_post','candidate rpc')
)
select kind,name,case when kind in ('rpc','candidate rpc') then exists(
    select from pg_proc p where p.pronamespace='public'::regnamespace and p.proname=expected.name)
  else to_regclass('public.'||name) is not null end as present
from expected order by kind,name;

select n.nspname as schema_name,c.relname as relation,c.relkind,c.relrowsecurity,c.relforcerowsecurity,
  has_table_privilege('anon',c.oid,'select') as anon_select,
  has_table_privilege('authenticated',c.oid,'select') as authenticated_select,
  has_table_privilege('authenticated',c.oid,'insert') as authenticated_insert,
  has_table_privilege('authenticated',c.oid,'update') as authenticated_update,
  has_table_privilege('authenticated',c.oid,'delete') as authenticated_delete,
  array_agg(a.attname || ':' || format_type(a.atttypid,a.atttypmod) order by a.attnum) as columns,
  array_agg(a.attname order by a.attnum) filter
    (where has_column_privilege('authenticated',c.oid,a.attnum,'select')) as readable_columns,
  array_agg(a.attname order by a.attnum) filter
    (where has_column_privilege('authenticated',c.oid,a.attnum,'insert')) as insertable_columns,
  array_agg(a.attname order by a.attnum) filter
    (where has_column_privilege('authenticated',c.oid,a.attnum,'update')) as updatable_columns
from pg_class c join pg_namespace n on n.oid=c.relnamespace
join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped
where c.relkind in ('r','p','v','m')
  and ((n.nspname='public' and left(c.relname,4)='lit_') or n.nspname='lit_private')
group by n.nspname,c.oid
order by 1,2;

select schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check
from pg_policies
where (schemaname='public' and left(tablename,4)='lit_') or schemaname='lit_private'
  or (schemaname='storage' and tablename='objects'
    and (policyname like 'literary%' or coalesce(qual,'') similar to '%lit-(avatars|profile-banners|work-assets|post-media|message-media|community-media)%'
      or coalesce(with_check,'') similar to '%lit-(avatars|profile-banners|work-assets|post-media|message-media|community-media)%'))
order by 1,2,3;

-- Static policy dependencies. A function's internal and dynamic SQL needs
-- separate inspection in its owner/definer context.
with policies as (
  select p.oid,p.polname,p.polroles,c.oid::regclass::text as relname
  from pg_policy p join pg_class c on c.oid=p.polrelid
  where (c.relnamespace='public'::regnamespace and left(c.relname,4)='lit_') or c.relnamespace=to_regnamespace('lit_private')
    or (c.oid=to_regclass('storage.objects') and concat_ws(' ',p.polname,pg_get_expr(p.polqual,p.polrelid),
      pg_get_expr(p.polwithcheck,p.polrelid)) ~ '(^literary|lit-(avatars|profile-banners|work-assets|post-media|message-media|community-media)|lit_private\.)')
), roles as (
  select oid,rolname from pg_roles where rolname in ('anon','authenticated')
)
select p.relname,p.polname,r.rolname,d.refobjid::regprocedure::text as dependency,
  'execute' as needed,has_function_privilege(r.oid,d.refobjid,'execute') as granted
from policies p join pg_depend d on d.objid=p.oid and d.classid='pg_policy'::regclass
join roles r on 0=any(p.polroles) or r.oid=any(p.polroles)
where d.refclassid='pg_proc'::regclass
union
select p.relname,p.polname,r.rolname,(d.refobjid::regclass)::text,
  case when d.refobjsubid=0 then 'select on relation' else 'select on '||a.attname end,
  case when d.refobjsubid=0 then has_table_privilege(r.oid,d.refobjid,'select')
    else has_column_privilege(r.oid,d.refobjid,d.refobjsubid::smallint,'select') end
from policies p join pg_depend d on d.objid=p.oid and d.classid='pg_policy'::regclass
join roles r on 0=any(p.polroles) or r.oid=any(p.polroles)
join pg_policy source on source.oid=p.oid and d.refobjid<>source.polrelid
left join pg_attribute a on a.attrelid=d.refobjid and a.attnum=d.refobjsubid
where d.refclassid='pg_class'::regclass
order by 1,2,3,4,5;

select n.nspname,p.proname,pg_get_function_identity_arguments(p.oid) as arguments,
  p.prosecdef as definer,pg_get_userbyid(p.proowner) as owner,
  has_function_privilege('anon',p.oid,'execute') as anon_execute,
  has_function_privilege('authenticated',p.oid,'execute') as authenticated_execute,
  array(select setting from unnest(p.proconfig) as c(setting) where setting like 'search_path=%') as search_path
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where (n.nspname='public' and left(p.proname,4)='lit_')
  or n.nspname='lit_private' or (n.nspname='private' and p.proname='lit_is_conversation_member')
order by 1,2,3;

select n.nspname,c.relname,i.relname as index_name,indexdef
from pg_index x join pg_class c on c.oid=x.indrelid join pg_class i on i.oid=x.indexrelid
join pg_namespace n on n.oid=c.relnamespace
cross join lateral (select pg_get_indexdef(i.oid) as indexdef) detail
where (n.nspname='public' and left(c.relname,4)='lit_') or n.nspname='lit_private'
order by 1,2,3;

select c.conrelid::regclass as relation,c.conname,c.convalidated,pg_get_constraintdef(c.oid) as definition
from pg_constraint c join pg_class r on r.oid=c.conrelid
where (r.relnamespace='public'::regnamespace and left(r.relname,4)='lit_')
  or r.relnamespace=to_regnamespace('lit_private')
order by 1,2;

select t.tgrelid::regclass as relation,t.tgname,t.tgenabled,t.tgfoid::regprocedure as function_name
from pg_trigger t join pg_class c on c.oid=t.tgrelid
where not t.tgisinternal and ((c.relnamespace='public'::regnamespace and left(c.relname,4)='lit_')
  or c.relnamespace=to_regnamespace('lit_private') or t.tgrelid=to_regclass('auth.users'))
order by 1,2;

select id,public,file_size_limit,allowed_mime_types from storage.buckets where id in
 ('lit-avatars','lit-profile-banners','lit-work-assets','lit-post-media','lit-message-media','lit-community-media')
order by id;
select purpose,role_name, r.oid is not null as present,r.rolcanlogin,r.rolbypassrls
from (values ('Data API','anon'),('Data API','authenticated'),('Optional bot gateway','lit_bot_api'),
  ('Optional collaboration server','lit_collab_sync'),('Optional voice server','lit_voice_api'),
  ('Independent-stack scheduler login','literary_worker')) expected(purpose,role_name)
left join pg_roles r on r.rolname=expected.role_name order by role_name;

rollback;
