begin;

-- The synchronization process connects with a dedicated, non-owner login.
do $$
begin
  if not exists(select 1 from pg_catalog.pg_roles where rolname='lit_collab_sync') then
    create role lit_collab_sync nologin;
  end if;
end;
$$;

create table lit_private.collab_projects (
  id uuid primary key references public.lit_studio_drafts(id) on delete restrict,
  owner_id uuid not null references public.lit_profiles(id) on delete restrict,
  title text not null,
  base jsonb not null,
  revision bigint not null default 0,
  started_at timestamptz not null default now()
);
create index collab_projects_owner on lit_private.collab_projects(owner_id,id);
create table lit_private.collab_members (
  project_id uuid not null references lit_private.collab_projects(id) on delete cascade,
  user_id uuid not null references public.lit_profiles(id) on delete restrict,
  role text not null check (role in ('coauthor','editor','proofreader','observer')),
  status text not null check (status in ('invited','active')),
  paused boolean not null default false,
  primary key(project_id,user_id)
);
create index collab_members_user on lit_private.collab_members(user_id,project_id);
create table lit_private.collab_blocks (
  project_id uuid not null references lit_private.collab_projects(id) on delete cascade,
  block text not null,
  checkpoint bytea not null,
  checkpoint_revision bigint not null default 0,
  primary key(project_id,block)
);
create table lit_private.collab_receipts (
  project_id uuid not null references lit_private.collab_projects(id) on delete cascade,
  operation uuid not null,
  actor uuid not null,
  block text not null,
  digest bytea not null,
  revision bigint not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id,operation),
  unique(project_id,revision)
);
create table lit_private.collab_ops (
  project_id uuid not null,
  block text not null,
  revision bigint not null,
  delta bytea not null check(octet_length(delta) between 1 and 262144),
  primary key(project_id,block,revision),
  foreign key(project_id,block) references lit_private.collab_blocks(project_id,block) on delete cascade
);

create table lit_private.collab_geometry (
  project_id uuid not null references lit_private.collab_projects(id) on delete cascade,
  object_id text not null,
  geometry jsonb not null,
  revision bigint not null,
  primary key(project_id,object_id)
);
alter table lit_private.collab_geometry enable row level security;
revoke all on lit_private.collab_geometry from public,anon,authenticated;
grant select,insert,update(geometry,revision) on lit_private.collab_geometry to lit_collab_sync;
create policy collab_sync_geometry on lit_private.collab_geometry to lit_collab_sync using(true) with check(true);

create table lit_private.collab_threads (
  project_id uuid not null references lit_private.collab_projects(id) on delete cascade,
  id uuid not null,
  block text not null,
  actor uuid not null,
  actor_name text not null,
  anchor text not null,
  head text not null,
  quote text not null,
  body text not null,
  replacement text,
  status text not null default 'open' check(status in ('open','resolved','accepted','declined')),
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id,id)
);
create index collab_threads_block on lit_private.collab_threads(project_id,block,created_at desc);
create table lit_private.collab_replies (
  project_id uuid not null,
  thread_id uuid not null,
  id uuid not null,
  actor_name text not null,
  body text not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(project_id,thread_id,id),
  foreign key(project_id,thread_id) references lit_private.collab_threads(project_id,id) on delete cascade
);
alter table lit_private.collab_threads enable row level security;
alter table lit_private.collab_replies enable row level security;
revoke all on lit_private.collab_threads,lit_private.collab_replies from public,anon,authenticated;
grant select,insert,update(status) on lit_private.collab_threads to lit_collab_sync;
grant select,insert on lit_private.collab_replies to lit_collab_sync;
create policy collab_sync_threads on lit_private.collab_threads to lit_collab_sync using(true) with check(true);
create policy collab_sync_replies on lit_private.collab_replies to lit_collab_sync using(true) with check(true);

alter table lit_private.collab_projects enable row level security;
alter table lit_private.collab_members enable row level security;
alter table lit_private.collab_blocks enable row level security;
alter table lit_private.collab_receipts enable row level security;
alter table lit_private.collab_ops enable row level security;
revoke all on lit_private.collab_projects,lit_private.collab_members,lit_private.collab_blocks,lit_private.collab_receipts,lit_private.collab_ops
  from public,anon,authenticated;
grant usage on schema lit_private to lit_collab_sync;
grant select,update(revision) on lit_private.collab_projects to lit_collab_sync;
grant select on lit_private.collab_members to lit_collab_sync;
grant select,insert,update(checkpoint,checkpoint_revision) on lit_private.collab_blocks to lit_collab_sync;
grant select,insert on lit_private.collab_receipts to lit_collab_sync;
grant select,insert,delete on lit_private.collab_ops to lit_collab_sync;
create policy collab_sync_projects on lit_private.collab_projects to lit_collab_sync using(true) with check(true);
create policy collab_sync_members on lit_private.collab_members for select to lit_collab_sync using(true);
create policy collab_sync_blocks on lit_private.collab_blocks to lit_collab_sync using(true) with check(true);
create policy collab_sync_receipts on lit_private.collab_receipts to lit_collab_sync using(true) with check(true);
create policy collab_sync_ops on lit_private.collab_ops to lit_collab_sync using(true) with check(true);

create function lit_private.collab_user_name(p_user uuid)
returns text language sql stable security definer set search_path=''
as $$
  select left(coalesce(nullif(to_jsonb(u)->>'nickname',''),to_jsonb(u)->>'username','Участник'),120)
  from public.lit_profiles u where u.id=p_user;
$$;
revoke all on function lit_private.collab_user_name(uuid) from public,anon,authenticated;
grant execute on function lit_private.collab_user_name(uuid) to lit_collab_sync;

create function lit_private.freeze_collaborative_draft()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if exists(select 1 from lit_private.collab_projects where id=old.id) then
    raise sqlstate 'PT409' using message='Collaborative draft must be edited through synchronization';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end
$$;
revoke all on function lit_private.freeze_collaborative_draft() from public,anon,authenticated;
create trigger freeze_collaborative_draft before update or delete on public.lit_studio_drafts
  for each row execute function lit_private.freeze_collaborative_draft();

create function lit_private.start_collaboration(p_draft uuid,p_revision bigint)
returns uuid language plpgsql security definer set search_path=''
as $$
declare source public.lit_studio_drafts; actor uuid:=auth.uid();
begin
  if actor is null or not lit_private.is_verified_author() then
    raise insufficient_privilege using message='Verified author required';
  end if;
  select * into source from public.lit_studio_drafts where id=p_draft and author_id=actor for update;
  if not found or source.fragment_id is not null or source.snapshot->>'creationType'='fragment' then
    raise insufficient_privilege using message='Draft unavailable';
  end if;
  if exists(select 1 from lit_private.collab_projects where id=p_draft and owner_id=actor) then return p_draft; end if;
  if source.revision is distinct from p_revision then
    raise sqlstate 'PT409' using message='Draft revision conflict';
  end if;
  if jsonb_path_exists(source.snapshot,'lax $.documentPages[*].canvas.objects[*] ? (@.type == "text" && (!exists(@.textDocument.doc) || @.textDocument.version != 1))')
    or jsonb_path_exists(source.snapshot,'lax $.bookPages[*].canvas.objects[*] ? (@.type == "text" && (!exists(@.textDocument.doc) || @.textDocument.version != 1))') then
    raise invalid_parameter_value using message='Structured text required before collaboration';
  end if;
  insert into lit_private.collab_projects(id,owner_id,title,base)
    values (p_draft,actor,left(coalesce(source.snapshot->>'title','Без названия'),200),source.snapshot);
  return p_draft;
end
$$;

create function lit_private.list_collaboration()
returns jsonb language sql stable security definer set search_path=''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',p.id,'title',p.title,'role',
    case when p.owner_id=auth.uid() then 'owner' else m.role end,
    'status',coalesce(m.status,'active'),'paused',coalesce(m.paused,false)) order by p.started_at desc),'[]'::jsonb)
  from lit_private.collab_projects p left join lit_private.collab_members m on p.id=m.project_id and m.user_id=auth.uid()
  where auth.uid() is not null and (p.owner_id=auth.uid() or m.user_id=auth.uid());
$$;

create function lit_private.collaboration_members(p_project uuid)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); result jsonb;
begin
  if actor is null or not exists(select 1 from lit_private.collab_projects where id=p_project and owner_id=actor) then
    raise insufficient_privilege using message='Project unavailable';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',m.user_id,'role',m.role,'status',m.status,'paused',m.paused,'name',
    coalesce(nullif(to_jsonb(u)->>'nickname',''),to_jsonb(u)->>'username',m.user_id::text)) order by m.user_id),'[]'::jsonb)
  into result from lit_private.collab_members m join public.lit_profiles u on u.id=m.user_id where m.project_id=p_project;
  return result;
end
$$;

create function lit_private.change_collaborator(p_project uuid,p_user uuid,p_action text,p_role text)
returns boolean language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); project_owner uuid;
begin
  if actor is null then raise insufficient_privilege; end if;
  select owner_id into project_owner from lit_private.collab_projects where id=p_project for update;
  if not found or p_user is null or p_user=project_owner then raise insufficient_privilege using message='Project unavailable'; end if;

  if p_action in ('accept','decline') then
    if actor<>p_user then raise insufficient_privilege; end if;
    if p_action='accept' then
      update lit_private.collab_members set status='active' where project_id=p_project and user_id=p_user and status='invited';
    else
      delete from lit_private.collab_members where project_id=p_project and user_id=p_user and status='invited';
    end if;
    if not found then raise insufficient_privilege using message='Invitation unavailable'; end if;
  else
    if actor<>project_owner then raise insufficient_privilege; end if;
    case p_action
      when 'invite' then
        if exists(select 1 from lit_private.collab_members where project_id=p_project and user_id=p_user) then
          raise invalid_parameter_value using message='Participant or invitation already exists';
        end if;
        insert into lit_private.collab_members(project_id,user_id,role,status) values(p_project,p_user,p_role,'invited');
      when 'role' then update lit_private.collab_members set role=p_role where project_id=p_project and user_id=p_user;
      when 'pause' then update lit_private.collab_members set paused=true where project_id=p_project and user_id=p_user;
      when 'resume' then update lit_private.collab_members set paused=false where project_id=p_project and user_id=p_user;
      when 'remove' then delete from lit_private.collab_members where project_id=p_project and user_id=p_user;
      else raise invalid_parameter_value using message='Invalid participant action';
    end case;
    if not found then raise insufficient_privilege using message='Participant unavailable'; end if;
  end if;
  perform pg_catalog.pg_notify('lit_collab_acl',p_project::text);
  return true;
end
$$;

create function public.lit_start_collaboration(p_draft uuid,p_revision bigint)
returns uuid language sql security invoker set search_path='' as $$select lit_private.start_collaboration(p_draft,p_revision)$$;
create function public.lit_list_collaboration()
returns jsonb language sql stable security invoker set search_path='' as $$select lit_private.list_collaboration()$$;
create function public.lit_collaboration_members(p_project uuid)
returns jsonb language sql stable security invoker set search_path='' as $$select lit_private.collaboration_members(p_project)$$;
create function public.lit_change_collaborator(p_project uuid,p_user uuid,p_action text,p_role text default null)
returns boolean language sql security invoker set search_path=''
as $$select lit_private.change_collaborator(p_project,p_user,p_action,p_role)$$;

revoke all on function
  lit_private.start_collaboration(uuid,bigint),lit_private.list_collaboration(),lit_private.collaboration_members(uuid),
  lit_private.change_collaborator(uuid,uuid,text,text),public.lit_start_collaboration(uuid,bigint),
  public.lit_list_collaboration(),public.lit_collaboration_members(uuid),public.lit_change_collaborator(uuid,uuid,text,text)
  from public,anon,authenticated;
grant execute on function
  lit_private.start_collaboration(uuid,bigint),lit_private.list_collaboration(),lit_private.collaboration_members(uuid),
  lit_private.change_collaborator(uuid,uuid,text,text),public.lit_start_collaboration(uuid,bigint),
  public.lit_list_collaboration(),public.lit_collaboration_members(uuid),public.lit_change_collaborator(uuid,uuid,text,text)
  to authenticated;

create function lit_private.collaboration_asset(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(
    select 1
    from lit_private.collab_members m join lit_private.collab_projects p on p.id=m.project_id
    where m.user_id=auth.uid() and m.status='active' and p.owner_id::text=split_part(p_path,'/',1)
      and (jsonb_path_exists(p.base,'lax $.documentPages[*].canvas.**.assetPath ? (@ == $path)',jsonb_build_object('path',p_path))
        or jsonb_path_exists(p.base,'lax $.bookPages[*].canvas.**.assetPath ? (@ == $path)',jsonb_build_object('path',p_path))
        or jsonb_path_exists(p.base,'lax $.documentPages[*].canvas.**.storagePath ? (@ == $path)',jsonb_build_object('path',p_path))
        or jsonb_path_exists(p.base,'lax $.bookPages[*].canvas.**.storagePath ? (@ == $path)',jsonb_build_object('path',p_path)))
  );
$$;
revoke all on function lit_private.collaboration_asset(text) from public,anon,authenticated;
grant execute on function lit_private.collaboration_asset(text) to authenticated;
create policy collaboration_asset_read on storage.objects for select to authenticated
  using(bucket_id='lit-work-assets' and lit_private.collaboration_asset(name));
alter policy foundation_work_assets_private on storage.objects using (
  bucket_id<>'lit-work-assets' or (select auth.uid())::text=split_part(name,'/',1)
  or lit_private.published_work_asset(name) or lit_private.collaboration_asset(name)
);

commit;
