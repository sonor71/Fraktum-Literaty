begin;

create table lit_private.community_books (
  id uuid primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  work_id uuid not null references public.lit_works(id) on delete cascade,
  version_id uuid not null references public.lit_work_versions(id) on delete cascade,
  proposer_id uuid references public.lit_profiles(id) on delete set null,
  status text not null default 'pending' check(status in ('pending','approved','rejected')),
  collection text not null default '',
  pinned boolean not null default false,
  monthly boolean not null default false,
  created_at timestamptz not null default clock_timestamp(),
  unique(club_id,work_id,version_id)
);
create index community_books_club on lit_private.community_books(club_id,status,created_at desc,id);
create unique index community_books_monthly on lit_private.community_books(club_id) where monthly and status='approved';

create table lit_private.community_events (
  id uuid primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  organizer_id uuid references public.lit_profiles(id) on delete set null,
  type text not null check(type in ('contest','reading','discussion','marathon','meeting','assignment','author_meeting')),
  title text not null,
  description text not null,
  rules text not null,
  image_path text,
  starts_at timestamptz not null,
  status text not null default 'scheduled' check(status in ('scheduled','finished','cancelled')),
  created_at timestamptz not null default clock_timestamp()
);
create index community_events_club on lit_private.community_events(club_id,starts_at,id);
create table lit_private.community_event_attendees(
  event_id uuid references lit_private.community_events(id) on delete cascade,
  user_id uuid references public.lit_profiles(id) on delete cascade,
  primary key(event_id,user_id)
);
create table lit_private.community_projects(
  id uuid primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  project_id uuid not null references lit_private.collab_projects(id) on delete cascade,
  description text not null default '',
  type text not null check(type in ('collection','novel','journal','universe','anthology')),
  created_at timestamptz not null default clock_timestamp(),
  unique(club_id,project_id)
);
create index community_projects_club on lit_private.community_projects(club_id,created_at desc,id);
alter table lit_private.community_books enable row level security;
alter table lit_private.community_events enable row level security;
alter table lit_private.community_event_attendees enable row level security;
alter table lit_private.community_projects enable row level security;
revoke all on lit_private.community_books,lit_private.community_events,lit_private.community_event_attendees,lit_private.community_projects from public,anon,authenticated;

create function lit_private.community_books_list(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare role text:=lit_private.community_scope(p_club,'books',false); result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(page) order by monthly desc,pinned desc,created_at desc,id),'[]') into result from (
    select b.id,b.work_id,b.version_id,b.status,b.collection,b.pinned,b.monthly,b.created_at,w.title,w.summary,p.nickname as author
    from lit_private.community_books b
    join public.lit_works w on w.id=b.work_id and w.status='published'
    join public.lit_work_versions v on v.id=b.version_id and v.work_id=b.work_id and v.published_at is not null
    left join public.lit_profiles p on p.id=w.author_id
    where b.club_id=p_club and (b.status='approved' or role in ('owner','admin') or b.proposer_id=auth.uid())
      and (coalesce(p_data->>'collection','')='' or b.collection=p_data->>'collection')
    order by b.monthly desc,b.pinned desc,b.created_at desc,b.id limit 24 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),100000)
  ) page;
  return result;
end
$$;

create function lit_private.community_books_change(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); role text; item_id uuid:=nullif(p_data->>'id','')::uuid;
  work uuid:=nullif(p_data->>'work','')::uuid; edition uuid:=nullif(p_data->>'version','')::uuid;
  book lit_private.community_books;
begin
  perform 1 from public.lit_communities where id=p_club for update;
  role:=lit_private.community_scope(p_club,'books',true);
  if p_action='suggest' then
    if work is null or edition is null or not lit_private.community_reference(work,edition,null) then
      raise insufficient_privilege using message='Published edition required'; end if;
    insert into lit_private.community_books(id,club_id,work_id,version_id,proposer_id)
      values(item_id,p_club,work,edition,actor) on conflict(club_id,work_id,version_id) do nothing;
    select b.id into item_id from lit_private.community_books b where b.club_id=p_club and b.work_id=work and b.version_id=edition;
  else
    if role not in ('owner','admin') then raise insufficient_privilege; end if;
    select * into book from lit_private.community_books b where b.id=item_id and b.club_id=p_club;
    if not found then raise insufficient_privilege; end if;
    case p_action
      when 'approve','reject' then update lit_private.community_books set status=case when p_action='approve' then 'approved' else 'rejected' end,
        monthly=false,pinned=false where id=item_id;
      when 'remove' then delete from lit_private.community_books where id=item_id;
      when 'curate' then
        if book.status<>'approved' then raise insufficient_privilege; end if;
        if coalesce((p_data->>'monthly')::boolean,false) then update lit_private.community_books set monthly=false where club_id=p_club and monthly; end if;
        update lit_private.community_books set monthly=coalesce((p_data->>'monthly')::boolean,false),
          pinned=coalesce((p_data->>'pinned')::boolean,false),collection=left(trim(coalesce(p_data->>'collection','')),100) where id=item_id;
      else raise invalid_parameter_value;
    end case;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(p_club,actor,'book_'||p_action,item_id);
  end if;
  return jsonb_build_object('id',item_id);
end
$$;

create function lit_private.community_event_media(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select 1 from lit_private.community_events e join public.lit_communities c on c.id=e.club_id
    where e.image_path=p_path and 'events'=any(c.sections) and
      (c.archived_at is null or c.owner_id=auth.uid()) and (c.access='public' or lit_private.community_role(c.id) is not null))
$$;
revoke all on function lit_private.community_event_media(text) from public,anon,authenticated;
create function lit_private.community_media_visible(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$select lit_private.can_read_community_media(p_path) or lit_private.community_event_media(p_path)$$;
revoke all on function lit_private.community_media_visible(text) from public,anon,authenticated;
grant execute on function lit_private.community_media_visible(text) to authenticated;
alter policy community_assets_select on storage.objects using(bucket_id='lit-community-media' and lit_private.community_media_visible(name));
alter policy community_assets_select_scope on storage.objects using(bucket_id<>'lit-community-media' or lit_private.community_media_visible(name));

create function lit_private.community_events_list(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare role text:=lit_private.community_scope(p_club,'events',false); result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(page) order by starts_at,id),'[]') into result from (
    select e.id,e.title,e.type,e.description,e.rules,e.image_path,e.starts_at,e.status,p.nickname as organizer,
      (select count(*) from lit_private.community_event_attendees a where a.event_id=e.id) participants,
      exists(select 1 from lit_private.community_event_attendees a where a.event_id=e.id and a.user_id=auth.uid()) as joined
    from lit_private.community_events e left join public.lit_profiles p on p.id=e.organizer_id
    where e.club_id=p_club order by e.starts_at,e.id limit 24 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),100000)
  ) page;
  return result;
end
$$;

create function lit_private.community_events_change(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); role text; item_id uuid:=nullif(p_data->>'id','')::uuid;
  event lit_private.community_events; pic text:=nullif(p_data->>'image_path',''); event_title text:=trim(coalesce(p_data->>'title',''));
begin
  perform 1 from public.lit_communities where id=p_club for update;
  role:=lit_private.community_scope(p_club,'events',true);
  select * into event from lit_private.community_events where id=item_id and club_id=p_club;
  if p_action in ('join','leave') then
    if event.id is null then raise insufficient_privilege; end if;
    if p_action='join' then
      if event.status<>'scheduled' then raise insufficient_privilege; end if;
      insert into lit_private.community_event_attendees(event_id,user_id) values(item_id,actor) on conflict do nothing;
    else delete from lit_private.community_event_attendees where event_id=item_id and user_id=actor;
    end if;
  else
    if role not in ('owner','admin') then raise insufficient_privilege; end if;
    if p_action='save' then
      if length(event_title) not between 2 and 160 or length(coalesce(p_data->>'description',''))>5000 or
        length(coalesce(p_data->>'rules',''))>5000 or (pic is not null and pic !~ '\.(jpg|png|gif|webp)$')
        then raise invalid_parameter_value; end if;
      if pic is distinct from event.image_path and not lit_private.community_media_path(pic,p_club,actor) then raise insufficient_privilege; end if;
      insert into lit_private.community_events(id,club_id,organizer_id,type,title,description,rules,image_path,starts_at)
        values(item_id,p_club,actor,p_data->>'type',event_title,coalesce(p_data->>'description',''),coalesce(p_data->>'rules',''),pic,(p_data->>'starts_at')::timestamptz)
        on conflict(id) do update set type=excluded.type,title=excluded.title,description=excluded.description,rules=excluded.rules,
          image_path=excluded.image_path,starts_at=excluded.starts_at where community_events.club_id=p_club;
      if not found then raise insufficient_privilege; end if;
    elsif p_action in ('finish','cancel') then
      if event.id is null then raise insufficient_privilege; end if;
      update lit_private.community_events set status=case when p_action='finish' then 'finished' else 'cancelled' end where id=item_id;
    else raise invalid_parameter_value; end if;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id) values(p_club,actor,'event_'||p_action,item_id);
  end if;
  return jsonb_build_object('id',item_id);
end
$$;

create function lit_private.community_projects_list(p_club uuid,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare role text:=lit_private.community_scope(p_club,'projects',false); result jsonb;
begin
  select coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id),'[]') into result from (
    select c.id,c.type,c.description,c.created_at,p.id as project_id,p.title,p.owner_id,u.nickname as owner_name,
      (p.owner_id=auth.uid() or m.status='active') is true as can_open
    from lit_private.community_projects c join lit_private.collab_projects p on p.id=c.project_id
    left join lit_private.collab_members m on m.project_id=p.id and m.user_id=auth.uid()
    left join public.lit_profiles u on u.id=p.owner_id where c.club_id=p_club
    order by c.created_at desc,c.id limit 24 offset least(greatest(coalesce((p_data->>'offset')::int,0),0),100000)
  ) page;
  return result;
end
$$;

create function lit_private.community_projects_change(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare actor uuid:=lit_private.community_actor(); role text; item_id uuid:=nullif(p_data->>'id','')::uuid;
  studio_id uuid:=nullif(p_data->>'project','')::uuid; target uuid:=nullif(p_data->>'target','')::uuid;
  item lit_private.community_projects;
begin
  perform 1 from public.lit_communities where id=p_club for update;
  role:=lit_private.community_scope(p_club,'projects',true);
  if p_action='link' then
    if role not in ('owner','admin') or not exists(select 1 from lit_private.collab_projects where id=studio_id and owner_id=actor) then
      raise insufficient_privilege; end if;
    insert into lit_private.community_projects(id,club_id,project_id,description,type)
      values(item_id,p_club,studio_id,left(trim(coalesce(p_data->>'description','')),2000),p_data->>'type') on conflict(club_id,project_id) do nothing;
    select c.id into item_id from lit_private.community_projects c where c.club_id=p_club and c.project_id=studio_id;
  elsif p_action='invite' then
    select * into item from lit_private.community_projects where id=item_id and club_id=p_club;
    if not found or not exists(select 1 from public.lit_community_members where community_id=p_club and user_id=target and status='active')
      or p_data->>'role' is null or (p_data->>'role') not in ('coauthor','editor','proofreader','observer') then raise insufficient_privilege; end if;
    perform lit_private.change_collaborator(item.project_id,target,'invite',p_data->>'role');
  elsif p_action='unlink' then
    if role not in ('owner','admin') then raise insufficient_privilege; end if;
    delete from lit_private.community_projects where id=item_id and club_id=p_club;
  else raise invalid_parameter_value; end if;
  return jsonb_build_object('id',item_id);
end
$$;

create or replace function lit_private.community_section(p_club uuid,p_section text,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
begin
  case p_section
    when 'feed','discussions' then return lit_private.community_feed(p_club,p_section,p_data);
    when 'replies' then return lit_private.community_replies_list(p_club,(p_data->>'entry')::uuid,(p_data->>'offset')::int,nullif(p_data->>'reply','')::uuid);
    when 'chat' then return lit_private.community_chat_read(p_club,p_data);
    when 'reports' then return lit_private.community_reports(p_club,p_data);
    when 'books' then return lit_private.community_books_list(p_club,p_data);
    when 'events' then return lit_private.community_events_list(p_club,p_data);
    when 'projects' then return lit_private.community_projects_list(p_club,p_data);
    else raise invalid_parameter_value;
  end case;
end
$$;
create or replace function lit_private.community_activity(p_club uuid,p_section text,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  case p_section
    when 'feed','discussions' then return lit_private.community_entry_change(p_club,p_action,p_data);
    when 'chat' then return lit_private.community_chat_change(p_club,p_action,p_data);
    when 'reports' then return lit_private.community_report_change(p_club,p_action,p_data);
    when 'books' then return lit_private.community_books_change(p_club,p_action,p_data);
    when 'events' then return lit_private.community_events_change(p_club,p_action,p_data);
    when 'projects' then return lit_private.community_projects_change(p_club,p_action,p_data);
    else raise invalid_parameter_value;
  end case;
end
$$;
revoke all on function lit_private.community_books_list(uuid,jsonb),lit_private.community_books_change(uuid,text,jsonb),
  lit_private.community_events_list(uuid,jsonb),lit_private.community_events_change(uuid,text,jsonb),
  lit_private.community_projects_list(uuid,jsonb),lit_private.community_projects_change(uuid,text,jsonb) from public,anon,authenticated;
commit;
