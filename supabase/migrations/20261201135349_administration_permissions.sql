begin;

create table lit_private.admin_permissions (key text primary key);
insert into lit_private.admin_permissions(key) values
  ('overview.read'),('users.read'),('users.restrict'),('users.ban'),('authors.review'),
  ('content.read'),('content.moderate'),('communities.read'),('communities.moderate'),
  ('reports.read'),('reports.review'),('reports.evidence'),('reports.identify'),('appeals.review'),
  ('bots.review'),('support.review'),('staff.read'),('staff.write'),('audit.read'),
  ('announcements.write'),('settings.write');

create table lit_private.admin_roles (
  key text primary key check(key ~ '^[a-z][a-z0-9_]{2,39}$'),
  label text not null check(length(label) between 2 and 100),
  level integer not null check(level between 1 and 1000),
  builtin boolean not null default false
);
insert into lit_private.admin_roles values
  ('owner','Владелец платформы',1000,true),('chief','Главный администратор',900,true),
  ('admin','Администратор',750,true),('lead_moderator','Старший модератор',650,true),
  ('moderator','Модератор',500,true),('verification','Специалист по верификации авторов',350,true),
  ('bot_moderator','Модератор ботов',350,true),('support','Сотрудник поддержки',300,true),
  ('analyst','Аналитик',200,true);

create table lit_private.admin_role_permissions (
  role text not null references lit_private.admin_roles(key),
  permission text not null references lit_private.admin_permissions(key),
  primary key(role,permission)
);
insert into lit_private.admin_role_permissions
select 'owner',key from lit_private.admin_permissions
union all
select 'chief',key from lit_private.admin_permissions where key not in ('settings.write','reports.identify')
union all
select role,unnest(scopes) from (values
  ('admin',array['overview.read','users.read','users.restrict','users.ban','authors.review','content.read','content.moderate',
    'communities.read','communities.moderate','reports.read','reports.review','reports.evidence','appeals.review','bots.review','support.review','staff.read','audit.read','announcements.write']),
  ('lead_moderator',array['overview.read','users.read','users.restrict','content.read','content.moderate','communities.read','communities.moderate','reports.read','reports.review','reports.evidence','appeals.review','audit.read']),
  ('moderator',array['users.read','content.read','content.moderate','communities.read','reports.read','reports.review']),
  ('verification',array['authors.review']),
  ('bot_moderator',array['reports.read','bots.review']),
  ('support',array['support.review']),
  ('analyst',array['overview.read'])
) grants(role,scopes);

create table lit_private.admin_staff (
  user_id uuid primary key references public.lit_profiles(id) on delete restrict,
  role text not null references lit_private.admin_roles(key),
  assigned_by uuid,
  assigned_at timestamptz not null default now()
);
create index admin_staff_role_idx on lit_private.admin_staff(role);
create table lit_private.admin_owner_bootstrap (
  once boolean primary key default true check(once),
  initial_owner uuid not null,
  created_at timestamptz not null default now()
);
create table lit_private.admin_audit (
  id bigint generated always as identity primary key,
  actor_id uuid not null,
  action text not null,
  target_type text not null,
  target_id text,
  reason text,
  changes jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index admin_audit_actor_idx on lit_private.admin_audit(actor_id,id desc);
create index admin_audit_object_idx on lit_private.admin_audit(target_type,target_id,id desc);
create table lit_private.admin_receipts (
  actor_id uuid not null,
  operation uuid not null,
  signature bytea not null,
  created_at timestamptz not null default now(),
  primary key(actor_id,operation)
);

alter table public.lit_profiles add column if not exists is_admin boolean not null default false;
insert into lit_private.admin_staff(user_id,role) select id,'admin' from public.lit_profiles where is_admin is true;
insert into lit_private.admin_audit(actor_id,action,target_type,target_id,changes)
  select user_id,'legacy_staff_import','staff',user_id::text,jsonb_build_object('role',role) from lit_private.admin_staff;

do $$
declare rel text;
begin
  foreach rel in array array['admin_permissions','admin_roles','admin_role_permissions','admin_staff','admin_owner_bootstrap','admin_audit','admin_receipts'] loop
    execute format('alter table lit_private.%I enable row level security',rel);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',rel);
  end loop;
end
$$;

create function lit_private.admin_log(p_actor uuid,p_action text,p_type text,p_target text,p_reason text,p_changes jsonb default '{}')
returns void language sql set search_path=''
as $$
  insert into lit_private.admin_audit(actor_id,action,target_type,target_id,reason,changes)
    values(p_actor,p_action,p_type,p_target,nullif(left(trim(p_reason),1600),''),p_changes)
$$;

create function lit_private.admin_bootstrap_owner(p_user uuid)
returns void language plpgsql security definer set search_path=''
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('literary:staff',0));
  if p_user is null or not exists(select from public.lit_profiles where id=p_user)
    or not exists(select from auth.users where id=p_user and deleted_at is null)
  then raise invalid_parameter_value using message='An existing Literary profile and Auth user must be supplied'; end if;
  if exists(select from lit_private.admin_owner_bootstrap) or exists(select from lit_private.admin_staff where role='owner')
  then raise sqlstate 'PT409' using message='Owner bootstrap has already been consumed'; end if;
  insert into lit_private.admin_owner_bootstrap(initial_owner) values(p_user);
  insert into lit_private.admin_staff(user_id,role) values(p_user,'owner')
    on conflict(user_id) do update set role='owner',assigned_by=null,assigned_at=now();
  perform lit_private.admin_log(p_user,'owner_bootstrap','staff',p_user::text,'DB operator bootstrap','{"role":"owner"}');
end
$$;

create function lit_private.admin_has(p_actor uuid,p_permission text)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from lit_private.admin_staff s join lit_private.admin_role_permissions g on g.role=s.role
    where s.user_id=p_actor and g.permission=p_permission)
$$;

create function lit_private.admin_session(p_actor uuid,p_fresh boolean default false)
returns boolean language sql stable set search_path=''
as $$
  select exists(
    select from auth.sessions s join auth.users u on u.id=s.user_id
    where s.user_id=p_actor and s.id::text=auth.jwt()->>'session_id' and u.deleted_at is null
      and (s.not_after is null or s.not_after>now())
      and (not p_fresh or s.created_at>now()-interval '15 minutes')
      and coalesce(auth.jwt()->>'is_anonymous','false')='false')
$$;

create function lit_private.admin_require(p_permission text,p_fresh boolean default false)
returns uuid language plpgsql stable set search_path=''
as $$
declare actor uuid:=auth.uid();
begin
  if actor is null or not lit_private.admin_has(actor,p_permission) then
    raise insufficient_privilege using message='Недостаточно административных полномочий';
  end if;
  if not lit_private.admin_session(actor,p_fresh) then
    raise sqlstate 'PT401' using message='Откройте свежую сессию FRAKTUM и повторите действие';
  end if;
  return actor;
end
$$;

create function lit_private.admin_access()
returns jsonb language sql stable security definer set search_path=''
as $$
  select coalesce((select jsonb_build_object('role',s.role,'label',r.label,'permissions',
    (select jsonb_agg(g.permission order by g.permission) from lit_private.admin_role_permissions g where g.role=s.role),'recent',lit_private.admin_session(auth.uid(),true))
    from lit_private.admin_staff s join lit_private.admin_roles r on r.key=s.role
    where s.user_id=auth.uid() and lit_private.admin_session(auth.uid())), '{}'::jsonb)
$$;

create function lit_private.admin_claim(p_actor uuid,p_operation uuid,p_action text,p_data jsonb)
returns boolean language plpgsql set search_path=''
as $$
declare fingerprint bytea:=sha256(convert_to(jsonb_build_array(p_action,p_data)::text,'UTF8')); old_digest bytea;
begin
  if p_operation is null then raise invalid_parameter_value using message='An operation UUID is required'; end if;
  insert into lit_private.admin_receipts(actor_id,operation,signature) values(p_actor,p_operation,fingerprint) on conflict do nothing;
  if found then return true; end if;
  select signature into old_digest from lit_private.admin_receipts where actor_id=p_actor and operation=p_operation;
  if old_digest is distinct from fingerprint then raise sqlstate 'PT409' using message='Идентификатор действия уже использован'; end if;
  return false;
end
$$;

create function lit_private.admin_staff_change(p_actor uuid,p_action text,p_data jsonb)
returns void language plpgsql set search_path=''
as $$
declare
  target uuid:=nullif(p_data->>'id','')::uuid;
  role_key text:=p_data->>'role';
  existing_role text;
  requested lit_private.admin_roles;
  requester lit_private.admin_roles;
  reason text:=left(trim(coalesce(p_data->>'reason','')),1600);
  grants text[];
  rank_value int;
begin
  perform pg_advisory_xact_lock(hashtextextended('literary:staff',0));
  -- Recheck after the serialization lock, so role revocation takes effect on retries.
  if lit_private.admin_require('staff.write',true)<>p_actor then raise insufficient_privilege; end if;
  if reason='' then raise invalid_parameter_value using message='Укажите основание'; end if;
  select r.* into requester from lit_private.admin_staff s join lit_private.admin_roles r on r.key=s.role where s.user_id=p_actor;
  if p_action='role.create' then
    if requester.key<>'owner' then raise insufficient_privilege; end if;
    rank_value:=coalesce((p_data->>'level')::integer,250);
    grants:=array(select distinct value from jsonb_array_elements_text(coalesce(p_data->'permissions','[]')));
    if rank_value not between 1 and 800 or cardinality(grants)=0 or exists(
      select from unnest(grants) x where x in ('settings.write','staff.write') or not lit_private.admin_has(p_actor,x))
    then raise invalid_parameter_value; end if;
    insert into lit_private.admin_roles(key,label,level) values(role_key,trim(p_data->>'label'),rank_value);
    insert into lit_private.admin_role_permissions(role,permission) select role_key,unnest(grants);
    perform lit_private.admin_log(p_actor,p_action,'role',role_key,reason,jsonb_build_object('permissions',grants,'level',rank_value));
    return;
  end if;
  if target is null or not exists(select from public.lit_profiles where id=target) then raise invalid_parameter_value; end if;
  select role into existing_role from lit_private.admin_staff where user_id=target;
  if existing_role='owner' and p_action='staff.remove' and (select count(*) from lit_private.admin_staff where role='owner')<=1
    then raise sqlstate 'PT409' using message='Последний владелец не может быть удалён'; end if;
  if target=p_actor and not (existing_role='owner' and p_action='staff.remove') then raise insufficient_privilege; end if;
  if requester.key<>'owner' and exists(select from lit_private.admin_roles where key=existing_role and level>=requester.level)
    then raise insufficient_privilege; end if;
  if p_action='staff.assign' then
    select * into requested from lit_private.admin_roles where key=role_key;
    if not found or existing_role='owner' or (requested.level>=requester.level and requester.key<>'owner') or exists(
      select from lit_private.admin_role_permissions where role=role_key and not lit_private.admin_has(p_actor,permission))
    then raise insufficient_privilege; end if;
    insert into lit_private.admin_staff(user_id,role,assigned_by) values(target,role_key,p_actor)
      on conflict(user_id) do update set role=excluded.role,assigned_by=p_actor,assigned_at=now();
  elsif p_action='staff.remove' then
    delete from lit_private.admin_staff where user_id=target;
    role_key:=null;
  else raise invalid_parameter_value;
  end if;
  perform lit_private.admin_log(p_actor,p_action,'staff',target::text,reason,jsonb_build_object('before',existing_role,'after',role_key));
end
$$;

create function public.lit_admin_access()
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.admin_access()$$;

revoke all on function lit_private.admin_log(uuid,text,text,text,text,jsonb),lit_private.admin_bootstrap_owner(uuid),
  lit_private.admin_has(uuid,text),lit_private.admin_session(uuid,boolean),lit_private.admin_require(text,boolean),
  lit_private.admin_access(),lit_private.admin_claim(uuid,uuid,text,jsonb),lit_private.admin_staff_change(uuid,text,jsonb),
  public.lit_admin_access() from public,anon,authenticated;
grant execute on function public.lit_admin_access(),lit_private.admin_access() to authenticated;

-- The persisted legacy flag no longer gives a client the pre-v0.26 moderation path.
do $$
declare fn record;
begin
  for fn in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname like 'lit_resolve_author_verification%'
  loop
    execute format('revoke all on function %s from public,anon,authenticated',fn.signature);
  end loop;
end
$$;

commit;
