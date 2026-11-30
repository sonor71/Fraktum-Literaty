begin;

create table lit_private.wiki_categories (
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  id uuid not null default gen_random_uuid(),
  name text not null check(length(name) between 2 and 100),
  primary key(club_id,id),
  unique(club_id,name)
);
create table lit_private.wiki_articles (
  id uuid primary key default gen_random_uuid(),
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  slug text not null check(slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  version integer not null check(version>0),
  updated_at timestamptz not null default now(),
  unique(club_id,slug),
  unique(club_id,id)
);
create table lit_private.wiki_versions (
  club_id uuid not null,
  article_id uuid not null,
  version integer not null check(version>0),
  category_id uuid,
  title text not null check(length(title) between 2 and 150),
  markdown text not null check(length(markdown)<=48000),
  redirect_slug text,
  assets text[] not null default '{}',
  related text[] not null default '{}',
  author_id uuid not null references public.lit_profiles(id),
  reviewer_id uuid not null references public.lit_profiles(id),
  note text not null default '',
  created_at timestamptz not null default now(),
  primary key(article_id,version),
  foreign key(club_id,article_id) references lit_private.wiki_articles(club_id,id) on delete cascade,
  foreign key(club_id,category_id) references lit_private.wiki_categories(club_id,id)
);
create table lit_private.wiki_proposals (
  id uuid primary key,
  club_id uuid not null references public.lit_communities(id) on delete cascade,
  article_id uuid,
  slug text not null check(slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
  parent_version integer not null check(parent_version>=0),
  category_id uuid,
  title text not null check(length(title) between 2 and 150),
  markdown text not null check(length(markdown)<=48000),
  redirect_slug text,
  assets text[] not null default '{}',
  related text[] not null default '{}',
  author_id uuid not null references public.lit_profiles(id),
  author_comment text not null default '',
  status text not null default 'pending' check(status in ('pending','approved','rejected','changes')),
  reviewer_id uuid references public.lit_profiles(id),
  review_comment text not null default '',
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  foreign key(club_id,article_id) references lit_private.wiki_articles(club_id,id),
  foreign key(club_id,category_id) references lit_private.wiki_categories(club_id,id)
);
create index wiki_proposals_queue on lit_private.wiki_proposals(club_id,status,created_at desc,id);
create index wiki_versions_assets on lit_private.wiki_versions using gin(assets);
create index wiki_proposals_assets on lit_private.wiki_proposals using gin(assets);
create index wiki_articles_by_club on lit_private.wiki_articles(club_id,updated_at desc,id);
alter table lit_private.wiki_categories enable row level security;
alter table lit_private.wiki_articles enable row level security;
alter table lit_private.wiki_versions enable row level security;
alter table lit_private.wiki_proposals enable row level security;
revoke all on lit_private.wiki_categories,lit_private.wiki_articles,lit_private.wiki_versions,lit_private.wiki_proposals from public,anon,authenticated;

create function lit_private.wiki_seed_categories()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if new.space_format='fandom' then
    insert into lit_private.wiki_categories(club_id,name)
      select new.id,label from unnest(array['Персонажи','Локации','Организации','События','Хронология',
        'Артефакты','Терминология','История мира','Теории']) label;
  end if;
  return new;
end
$$;
revoke all on function lit_private.wiki_seed_categories() from public,anon,authenticated;
create trigger wiki_seed_fandom_categories after insert on public.lit_communities
  for each row execute function lit_private.wiki_seed_categories();

create function lit_private.wiki_can_read(p_club uuid)
returns boolean language sql stable set search_path=''
as $$
  select auth.uid() is not null and exists(select from public.lit_communities c where c.id=p_club and c.space_format='fandom'
    and c.archived_at is null and (c.access='public' or lit_private.community_role(c.id) is not null))
$$;

create function lit_private.wiki_api(p_club uuid,p_action text,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.community_actor();
  community_role text;
  can_review boolean;
  article lit_private.wiki_articles;
  proposal lit_private.wiki_proposals;
  old_version lit_private.wiki_versions;
  target uuid:=nullif(p_data->>'id','')::uuid;
  category uuid:=nullif(p_data->>'category','')::uuid;
  address text:=p_data->>'slug';
  title_value text:=trim(coalesce(p_data->>'title',''));
  content text:=coalesce(p_data->>'markdown','');
  redirect text:=nullif(p_data->>'redirect_slug','');
  assets text[];
  related text[];
  note text:=left(trim(coalesce(p_data->>'note','')),1000);
  query text:=lower(left(trim(coalesce(p_data->>'query','')),120));
  status_value text:=coalesce(p_data->>'status','pending');
  expected integer:=coalesce((p_data->>'version')::integer,0);
  skip int:=least(greatest(coalesce((p_data->>'offset')::int,0),0),100000);
  result jsonb;
begin
  if p_action in ('category','propose','review','restore') then
    perform 1 from public.lit_communities where id=p_club for update;
  end if;
  if not lit_private.wiki_can_read(p_club) then raise insufficient_privilege; end if;
  community_role:=coalesce(lit_private.community_role(p_club),'guest');
  can_review:=community_role in ('owner','admin','moderator');

  if p_action='list' then
    return jsonb_build_object('categories',(select coalesce(jsonb_agg(to_jsonb(c) order by name),'[]')
        from lit_private.wiki_categories c where club_id=p_club),
      'articles',(select coalesce(jsonb_agg(to_jsonb(page) order by updated_at desc,id),'[]') from (
        select a.id,a.slug,a.version,a.updated_at,v.title,v.category_id,v.redirect_slug from lit_private.wiki_articles a
        join lit_private.wiki_versions v on v.article_id=a.id and v.version=a.version
        where a.club_id=p_club and (category is null or v.category_id=category)
          and (query='' or strpos(lower(v.title),query)>0 or strpos(lower(v.markdown),query)>0)
        order by a.updated_at desc,a.id limit 24 offset skip) page));
  elsif p_action in ('read','history') then
    select * into article from lit_private.wiki_articles where club_id=p_club and (slug=address or id=target);
    if not found then return null; end if;
    if p_action='history' then
      select coalesce(jsonb_agg(to_jsonb(page) order by version desc),'[]') into result from (
        select v.version,v.title,v.note,v.created_at,u.nickname as author from lit_private.wiki_versions v
        left join public.lit_profiles u on u.id=v.author_id where v.article_id=article.id order by v.version desc limit 40 offset skip
      ) page;
      return result;
    end if;
    return (select to_jsonb(v)||jsonb_build_object('slug',article.slug,'id',article.id,'current_version',article.version)
      from lit_private.wiki_versions v where v.article_id=article.id and v.version=coalesce(nullif(expected,0),article.version));
  elsif p_action in ('queue','proposal') then
    if community_role='guest' then raise insufficient_privilege; end if;
    select coalesce(jsonb_agg(to_jsonb(page) order by created_at desc,id),'[]') into result from (
      select p.id,p.slug,p.parent_version,p.category_id,p.title,p.markdown,p.redirect_slug,p.related,p.assets,p.status,p.created_at,
        p.author_comment,p.review_comment,p.reviewed_at,u.nickname as author,old.markdown as previous,
        a.version as current_version,a.id as article_id
      from lit_private.wiki_proposals p left join public.lit_profiles u on u.id=p.author_id
      left join lit_private.wiki_articles a on a.id=p.article_id
      left join lit_private.wiki_versions old on old.article_id=p.article_id and old.version=p.parent_version
      where p.club_id=p_club and (can_review or p.author_id=actor)
        and (p_action='queue' and p.status=status_value or p_action='proposal' and p.id=target)
      order by p.created_at desc,p.id limit 30 offset skip
    ) page;
    return case when p_action='proposal' then result->0 else result end;
  end if;

  if not lit_private.community_can_write(p_club) then raise insufficient_privilege; end if;
  if p_action='category' then
    if community_role not in ('owner','admin') then raise insufficient_privilege; end if;
    insert into lit_private.wiki_categories(club_id,name) values(p_club,title_value) on conflict do nothing;
  elsif p_action='propose' then
    if target is null or address is null or address !~ '^[a-z0-9][a-z0-9-]{1,63}$' or
      (redirect is not null and (address=redirect or not exists(select 1 from lit_private.wiki_articles a
        join lit_private.wiki_versions v on v.article_id=a.id and v.version=a.version
        where a.club_id=p_club and a.slug=redirect and v.redirect_slug is null))) or
      (redirect is null and trim(content)='') or length(content)>48000 then raise invalid_parameter_value; end if;
    if exists(select from lit_private.wiki_proposals where id=target and author_id=actor and club_id=p_club) then
      return jsonb_build_object('id',target);
    end if;
    select * into article from lit_private.wiki_articles where club_id=p_club and slug=address;
    if coalesce(article.version,0)<>expected then raise sqlstate 'PT409' using message='Статья изменилась. Откройте свежую редакцию.'; end if;
    assets:=lit_private.community_assets(p_club,actor,p_data->'assets');
    if exists(select from unnest(assets) path where path !~ '\.(jpg|png|gif|webp)$') then raise invalid_parameter_value; end if;
    if article.id is not null then
      select * into old_version from lit_private.wiki_versions v where v.article_id=article.id and v.version=article.version;
      select array(select distinct path from unnest(assets||coalesce(old_version.assets,'{}')) path) into assets;
    end if;
    if cardinality(assets)>12 then raise invalid_parameter_value using message='До 12 изображений на статью'; end if;
    select array(select distinct value from jsonb_array_elements_text(coalesce(p_data->'related','[]'))
      where value<>address and exists(select from lit_private.wiki_articles a where a.club_id=p_club and a.slug=value) limit 16) into related;
    insert into lit_private.wiki_proposals(id,club_id,article_id,slug,parent_version,category_id,title,markdown,redirect_slug,assets,related,author_id,author_comment)
      values(target,p_club,article.id,address,expected,category,title_value,content,redirect,assets,related,actor,note);
  elsif p_action in ('review','restore') then
    if not can_review then raise insufficient_privilege; end if;
    if p_action='review' then
      if status_value not in ('approved','rejected','changes') then raise invalid_parameter_value; end if;
      select * into proposal from lit_private.wiki_proposals where id=target and club_id=p_club;
      if not found then raise insufficient_privilege; end if;
      if proposal.status=status_value then return jsonb_build_object('id',target); end if;
      if proposal.status<>'pending' then raise sqlstate 'PT409' using message='Предложение уже рассмотрено'; end if;
      if status_value='approved' then
        select * into article from lit_private.wiki_articles where club_id=p_club and slug=proposal.slug;
        if coalesce(article.version,0)<>proposal.parent_version then
          raise sqlstate 'PT409' using message='Статья изменилась после предложения. Запросите доработку.';
        end if;
        if article.id is null then
          insert into lit_private.wiki_articles(club_id,slug,version) values(p_club,proposal.slug,1) returning * into article;
        else
          update lit_private.wiki_articles set version=version+1,updated_at=now() where id=article.id returning * into article;
        end if;
        insert into lit_private.wiki_versions(club_id,article_id,version,category_id,title,markdown,redirect_slug,assets,related,author_id,reviewer_id,note)
          values(p_club,article.id,article.version,proposal.category_id,proposal.title,proposal.markdown,proposal.redirect_slug,proposal.assets,
            proposal.related,proposal.author_id,actor,proposal.author_comment);
      end if;
      update lit_private.wiki_proposals set status=status_value,reviewer_id=actor,review_comment=note,reviewed_at=now(),article_id=coalesce(article.id,proposal.article_id)
        where id=target;
      if actor<>proposal.author_id then
        insert into public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id) values(proposal.author_id,actor,
          'wiki_review',case status_value when 'approved' then 'Правка энциклопедии одобрена' when 'rejected' then 'Правка энциклопедии отклонена'
            else 'Правку энциклопедии нужно доработать' end,proposal.title,'community',p_club);
      end if;
    else
      select * into article from lit_private.wiki_articles where club_id=p_club and id=target;
      if not found then raise insufficient_privilege; end if;
      if article.version<>coalesce((p_data->>'expected')::int,0) then raise sqlstate 'PT409' using message='Статья уже изменилась'; end if;
      select * into old_version from lit_private.wiki_versions where article_id=target and version=expected;
      if not found or expected>=article.version then raise invalid_parameter_value; end if;
      update lit_private.wiki_articles set version=version+1,updated_at=now() where id=article.id returning * into article;
      insert into lit_private.wiki_versions(club_id,article_id,version,category_id,title,markdown,redirect_slug,assets,related,author_id,reviewer_id,note)
        values(p_club,article.id,article.version,old_version.category_id,old_version.title,old_version.markdown,old_version.redirect_slug,
          old_version.assets,old_version.related,actor,actor,'Восстановление версии '||expected);
    end if;
    insert into lit_private.community_audit(community_id,actor_id,action,target_id,reason)
      values(p_club,actor,case when p_action='review' then 'wiki_'||status_value else 'wiki_restore' end,target,note);
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',target,'article',article.id);
end
$$;

create function lit_private.wiki_asset_visible(p_path text)
returns boolean language sql stable set search_path=''
as $$
  select exists(select from lit_private.wiki_versions w where w.assets @> array[p_path] and lit_private.wiki_can_read(w.club_id))
    or exists(select from lit_private.wiki_proposals p where p.assets @> array[p_path] and lit_private.wiki_can_read(p.club_id)
      and (p.author_id=auth.uid() or lit_private.community_role(p.club_id) in ('owner','admin','moderator')))
$$;

create or replace function lit_private.community_media_visible(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$select lit_private.can_read_community_media(p_path) or lit_private.community_event_media(p_path) or lit_private.wiki_asset_visible(p_path)$$;

create function public.lit_community_wiki(p_club uuid,p_action text,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.wiki_api(p_club,p_action,p_data)$$;
revoke all on function lit_private.wiki_can_read(uuid),lit_private.wiki_asset_visible(text),
  lit_private.wiki_api(uuid,text,jsonb),public.lit_community_wiki(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function lit_private.wiki_api(uuid,text,jsonb),public.lit_community_wiki(uuid,text,jsonb) to authenticated;

commit;
