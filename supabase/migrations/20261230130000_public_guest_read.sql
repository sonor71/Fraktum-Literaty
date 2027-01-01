begin;

-- Keep browser clients away from the underlying tables. The guest API exposes
-- explicit projections and always applies the public visibility predicates.
create function lit_private.guest_club(p_club uuid,p_section text default null)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_communities c where c.id=p_club and c.access='public'
    and c.space_format in ('community','fandom') and c.archived_at is null
    and lit_private.admin_community_visible(c.id)
    and (p_section is null or p_section='wiki' and c.space_format='fandom' and lit_private.admin_flag('wiki')
      or p_section<>'wiki' and p_section=any(c.sections)))
$$;

create or replace function lit_private.community_scope(p_club uuid,p_section text,p_write boolean)
returns text language plpgsql stable security definer set search_path=''
as $$
declare actor uuid; club public.lit_communities; role text:=lit_private.community_role(p_club);
begin
  if auth.uid() is null then
    if p_write is distinct from false or p_section is null or p_section not in ('feed','discussions','books','events')
       or not lit_private.guest_club(p_club,p_section) then raise insufficient_privilege; end if;
    return 'guest';
  end if;
  actor:=lit_private.community_actor();
  if p_section='chat' and lit_private.admin_blocked(actor,'messenger') then raise insufficient_privilege; end if;
  if p_write then
    perform lit_private.admin_guard(actor,case p_section when 'chat' then 'messenger' else 'account' end);
    if exists(select from lit_private.admin_community_controls where community_id=p_club and suspended)
    then raise insufficient_privilege using message='Действия в объединении приостановлены'; end if;
  end if;
  if not lit_private.admin_community_visible(p_club) then raise insufficient_privilege; end if;
  select * into club from public.lit_communities where id=p_club;
  if not found or (club.archived_at is not null and role is distinct from 'owner')
    or (p_section is not null and not (p_section=any(club.sections)))
    or (p_write and not coalesce(lit_private.community_can_write(p_club),false))
    or (role is null and (club.access<>'public' or p_section not in ('feed','discussions','books','events')))
  then raise insufficient_privilege using message='Community section unavailable'; end if;
  return coalesce(role,'guest');
end
$$;

create function lit_private.guest_post(p_id uuid)
returns boolean language sql stable security definer set search_path=''
as $$
  select exists(select from public.lit_posts p where p.id=p_id and p.visibility='public'
    and (p.community_id is null or lit_private.guest_club(p.community_id))
    and lit_private.admin_post_access(p.id))
$$;

create function lit_private.guest_media(p_bucket text,p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
  select auth.uid() is null and case p_bucket
    when 'lit-work-assets' then lit_private.published_work_asset(p_path)
    when 'lit-post-media' then exists(select from public.lit_post_media m where m.storage_path=p_path
      and lit_private.admin_visible('post_media',m.id) and lit_private.guest_post(m.post_id))
    when 'lit-community-media' then exists(select from public.lit_communities c
      where c.id::text=split_part(p_path,'/',2) and lit_private.guest_club(c.id)
        and (p_path in (c.avatar_path,c.banner_path)
          or exists(select from lit_private.community_entries e where e.club_id=c.id and e.kind=any(c.sections)
            and not e.hidden and lit_private.admin_visible('entry',e.id) and e.assets @> array[p_path])
          or exists(select from lit_private.community_events e where e.club_id=c.id and 'events'=any(c.sections) and e.image_path=p_path)
          or (lit_private.guest_club(c.id,'wiki') and exists(select from lit_private.wiki_articles a
            join lit_private.wiki_versions v on (v.article_id,v.version)=(a.id,a.version)
            where a.club_id=c.id and lit_private.admin_visible('wiki',a.id) and v.assets @> array[p_path]))))
    else false end
$$;

create function public.lit_guest_read(p_kind text,p_data jsonb default '{}')
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  target uuid:=nullif(p_data->>'id','')::uuid;
  author uuid:=nullif(p_data->>'author','')::uuid;
  address text:=left(coalesce(p_data->>'slug',''),64);
  section text:=p_data->>'section';
  query text:=lower(left(trim(coalesce(p_data->>'query','')),120));
  skip int:=least(greatest(coalesce((p_data->>'offset')::int,0),0),100000);
  result jsonb;
begin
  if auth.uid() is not null then raise insufficient_privilege; end if;

  if p_kind in ('feed','post') then
    select coalesce(jsonb_agg(to_jsonb(row) order by created_at desc,id),'[]') into result from (
      select p.id,p.author_id,p.post_type,p.body,p.work_id,p.created_at,
        u.nickname,u.username,u.avatar_path,u.account_role,
        (select count(*) from public.lit_post_reactions r where r.post_id=p.id) as likes,
        (select count(*) from public.lit_comments c where c.post_id=p.id
          and lit_private.admin_visible('comment',c.id)) as comments,
        (select coalesce(jsonb_agg(jsonb_build_object('storage_path',m.storage_path,'media_type',m.media_type,
          'alt_text',m.alt_text) order by m.sort_order,m.id),'[]') from public.lit_post_media m
          where m.post_id=p.id and lit_private.admin_visible('post_media',m.id)) as media
      from public.lit_posts p left join public.lit_profiles u on u.id=p.author_id
      where (p_kind='feed' or p.id=target) and lit_private.guest_post(p.id)
      order by p.created_at desc,p.id limit 50
    ) row;
    return case when p_kind='post' then result->0 else result end;
  elsif p_kind='comments' then
    return (select coalesce(jsonb_agg(to_jsonb(row) order by created_at,id),'[]') from (
      select c.id,c.body,c.created_at,u.nickname,u.username
      from public.lit_comments c left join public.lit_profiles u on u.id=c.author_id
      where c.post_id=target and lit_private.guest_post(c.post_id) and lit_private.admin_visible('comment',c.id)
        and (c.work_id is null or lit_private.admin_public_work(c.work_id))
      order by c.created_at,c.id limit 100
    ) row);
  elsif p_kind in ('works','work') then
    select coalesce(jsonb_agg(to_jsonb(row) order by published_at desc,id),'[]') into result from (
      select w.id,w.author_id,u.nickname,u.username,w.summary,w.kind,w.status,w.genres,w.topics,w.cover_path,w.content_rating,
        v.id as version_id,v.title,v.version_no,v.published_at,jsonb_build_object('reviews',v.content#>>'{publication,reviews}') as publication,
        length(coalesce(v.plain_text,'')) as text_length,
        -- Only published composition. Legacy snapshots may also contain Studio planning.
        case when p_kind='work' then v.plain_text end as plain_text,
        case when p_kind='work' then jsonb_build_object('editorMode',v.content->'editorMode',
          'documentPages',case when v.content->>'editorMode' is distinct from 'book' then v.content->'documentPages' end,
          'bookPages',case when v.content->>'editorMode'='book' then v.content->'bookPages' end) end as content
      from public.lit_works w left join public.lit_profiles u on u.id=w.author_id
      join lateral (
        select v.id,v.title,v.version_no,v.published_at,v.plain_text,v.content from public.lit_work_versions v
        where v.work_id=w.id and v.published_at is not null order by v.version_no desc,v.id limit 1
      ) v on true
      where (p_kind='works' or w.id=target) and (author is null or w.author_id=author)
        and lit_private.admin_public_work(w.id,v.id)
        and (query='' or strpos(lower(concat_ws(' ',v.title,w.title,u.nickname,u.username)),query)>0)
      order by v.published_at desc,w.id limit 48 offset skip
    ) row;
    return case when p_kind='work' then result->0 else result end;
  elsif p_kind='reviews' then
    return (select coalesce(jsonb_agg(to_jsonb(row) order by created_at desc,id),'[]') from (
      select r.id,r.rating,r.body,r.anonymous,r.created_at,v.version_no,v.id as version_id,
        case when not r.anonymous then u.nickname end as nickname,
        case when not r.anonymous then u.username end as username
      from public.lit_reviews r join public.lit_work_versions v on (v.id,v.work_id)=(r.version_id,r.work_id)
      left join public.lit_profiles u on u.id=r.reviewer_id and not r.anonymous
      where r.work_id=target and r.scope='full' and r.version_id=nullif(p_data->>'version','')::uuid
        and lit_private.admin_public_work(r.work_id,r.version_id) and lit_private.admin_visible('review',r.id)
      order by r.created_at desc,r.id limit 100
    ) row);
  elsif p_kind='genres' then
    return (select coalesce(jsonb_agg(to_jsonb(row) order by sort_order,id),'[]') from (
      select g.id,g.name,g.sort_order from public.lit_genres g where g.active order by g.sort_order,g.id limit 200
    ) row);
  elsif p_kind in ('profile','profiles') then
    select coalesce(jsonb_agg(to_jsonb(row) order by username),'[]') into result from (
      select u.id,u.username,u.nickname,u.bio,u.avatar_path,u.account_role,u.author_verified
      from public.lit_profiles u where nullif(u.username,'') is not null
        and not lit_private.admin_blocked(u.id,'account')
        and (p_kind='profile' and lower(u.username)=lower(address)
          or p_kind='profiles' and query<>'' and strpos(lower(concat_ws(' ',u.username,u.nickname)),query)>0)
      order by u.username,u.id limit 24
    ) row;
    return case when p_kind='profile' then result->0 else result end;
  elsif p_kind='clubs' then
    return (select coalesce(jsonb_agg(lit_private.community_summary(page.id) order by page.created_at desc,page.id),'[]') from (
      select c.id,c.created_at from public.lit_communities c
      where lit_private.guest_club(c.id) and c.space_format=coalesce(p_data->>'format','community')
        and (query='' or strpos(lower(concat_ws(' ',c.name,c.description,array_to_string(c.tags,' '))),query)>0)
        and (coalesce(p_data->>'category','')='' or c.category=p_data->>'category')
      order by c.created_at desc,c.id limit 24 offset skip
    ) page);
  elsif p_kind='club' then
    return (select lit_private.community_summary(c.id)||
      jsonb_build_object('wiki_available',lit_private.guest_club(c.id,'wiki')) from public.lit_communities c
      where (c.slug=address or c.id::text=address) and lit_private.guest_club(c.id) limit 1);
  elsif p_kind='club-section' then
    if section in ('feed','discussions') then
      result:=lit_private.community_feed(target,section,p_data-'id'||jsonb_build_object('id',p_data->'entry'));
      return jsonb_set(result,'{items}',(select coalesce(jsonb_agg(
        item - 'reference_id' #- '{poll,voters}' #- '{poll,mine}' order by position),'[]')
        from jsonb_array_elements(result->'items') with ordinality as rows(item,position)));
    elsif section='books' then return lit_private.community_books_list(target,p_data);
    elsif section='events' then return lit_private.community_events_list(target,p_data);
    elsif section='replies' then
      return lit_private.community_replies_list(target,(p_data->>'entry')::uuid,skip,nullif(p_data->>'reply','')::uuid);
    end if;
  elsif p_kind in ('wiki-list','wiki-read') then
    if not lit_private.guest_club(target,'wiki') then raise insufficient_privilege; end if;
    if p_kind='wiki-read' then
      return (select jsonb_build_object('id',a.id,'slug',a.slug,'version',a.version,'current_version',a.version,
        'title',v.title,'markdown',v.markdown,'assets',v.assets,'related',v.related,'redirect_slug',v.redirect_slug,'created_at',v.created_at)
        from lit_private.wiki_articles a join lit_private.wiki_versions v on (v.article_id,v.version)=(a.id,a.version)
        where a.club_id=target and a.slug=address and lit_private.admin_visible('wiki',a.id));
    end if;
    return jsonb_build_object('categories',(select coalesce(jsonb_agg(jsonb_build_object('id',c.id,'name',c.name) order by c.name),'[]')
        from lit_private.wiki_categories c where c.club_id=target),
      'articles',(select coalesce(jsonb_agg(to_jsonb(row) order by updated_at desc,id),'[]') from (
        select a.id,a.slug,a.version,a.updated_at,v.title,v.category_id from lit_private.wiki_articles a
        join lit_private.wiki_versions v on (v.article_id,v.version)=(a.id,a.version)
        where a.club_id=target and lit_private.admin_visible('wiki',a.id)
          and (nullif(p_data->>'category','') is null or v.category_id=nullif(p_data->>'category','')::uuid)
          and (query='' or strpos(lower(v.title),query)>0 or strpos(lower(v.markdown),query)>0)
        order by a.updated_at desc,a.id limit 24 offset skip
      ) row));
  end if;
  raise invalid_parameter_value;
end
$$;

revoke all on function lit_private.guest_club(uuid,text),lit_private.guest_post(uuid),lit_private.guest_media(text,text),
  public.lit_guest_read(text,jsonb) from public,anon,authenticated;
grant execute on function public.lit_guest_read(text,jsonb),lit_private.guest_media(text,text) to anon;

-- Restrict anonymous media reads to the same public content; all write fences stay in place.
alter policy foundation_work_assets_no_anon on storage.objects
  using(bucket_id<>'lit-work-assets' or lit_private.guest_media(bucket_id,name));
alter policy community_assets_no_anon on storage.objects
  using(bucket_id<>'lit-community-media' or lit_private.guest_media(bucket_id,name));
create policy lit_guest_post_media_scope on storage.objects as restrictive for select to anon
  using(bucket_id<>'lit-post-media' or lit_private.guest_media(bucket_id,name));
create policy lit_guest_media_read on storage.objects for select to anon
  using(bucket_id in ('lit-work-assets','lit-post-media','lit-community-media') and lit_private.guest_media(bucket_id,name));

update lit_private.billing_settings set checkout_mode='off',provider_ready=false,recurring_ready=false;
notify pgrst,'reload schema';
commit;
