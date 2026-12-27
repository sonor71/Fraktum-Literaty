begin;

insert into lit_private.admin_permissions(key) values ('monetization.manage');
insert into lit_private.admin_role_permissions(role,permission) values ('owner','monetization.manage');

create table lit_private.billing_settings (
  singleton boolean primary key default true check(singleton),
  checkout_mode text not null default 'off' check(checkout_mode in ('off','test','live'))
);
insert into lit_private.billing_settings default values;

create table lit_private.premium_paid (
  user_id uuid primary key references public.lit_profiles(id) on delete cascade,
  paid_until timestamptz not null
);
create table lit_private.premium_grants (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.lit_profiles(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index premium_grants_active_user on lit_private.premium_grants(user_id,expires_at) where revoked_at is null;
create table lit_private.premium_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.lit_profiles(id) on delete cascade,
  amount integer not null default 19900 check(amount=19900),
  currency text not null default 'RUB' check(currency='RUB'),
  status text not null default 'pending' check(status in ('pending','paid','cancelled')),
  mode text not null check(mode in ('test','live')),
  provider_payment_id text unique,
  period_end timestamptz,
  created_at timestamptz not null default now()
);
create index premium_payments_history on lit_private.premium_payments(user_id,created_at desc);

create table lit_private.ad_campaigns (
  id uuid primary key default gen_random_uuid(),
  title text not null check(char_length(title) between 1 and 120),
  advertiser text not null check(char_length(advertiser) between 1 and 160),
  disclosure text not null default '' check(char_length(disclosure)<=160),
  image_path text not null check(image_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'),
  destination text not null check(destination ~ '^https://[a-zA-Z0-9][a-zA-Z0-9.-]*([:/?#]|$)' and char_length(destination)<=2048
    and destination !~ '[[:space:]\\]' and split_part(split_part(destination,'/',3),'?',1) not like '%@%'),
  placements text[] not null check(cardinality(placements)>0 and placements <@ array['left','right','home-recommendations','home-progress']),
  sections text[] not null check(cardinality(sections)>0 and sections <@ array['home','post','evaluate','evaluation','read','work',
    'reader','library','notes','communities','community','developers','messages','profile','analytics','admin','assistance','feedback','premium']),
  starts_at timestamptz not null,
  ends_at timestamptz not null check(ends_at>starts_at),
  enabled boolean not null default false,
  created_at timestamptz not null default now()
);
create table lit_private.ad_events (
  campaign_id uuid references lit_private.ad_campaigns(id) on delete cascade,
  viewer uuid references public.lit_profiles(id) on delete cascade,
  placement text not null,
  kind text not null check(kind in ('impression','click')),
  hour timestamptz not null,
  primary key(campaign_id,viewer,placement,kind,hour)
);

do $$
declare name text;
begin
  foreach name in array array['billing_settings','premium_paid','premium_grants','premium_payments','ad_campaigns','ad_events'] loop
    execute format('alter table lit_private.%I enable row level security',name);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',name);
  end loop;
end
$$;

create function lit_private.premium_until(p_user uuid)
returns timestamptz language sql stable set search_path=''
as $$
  select greatest(
    (select paid_until from lit_private.premium_paid where user_id=p_user),
    (select max(expires_at) from lit_private.premium_grants where user_id=p_user and revoked_at is null))
$$;

create function lit_private.premium_settle(p_payment uuid,p_reference text,p_amount integer,p_currency text,p_mode text)
returns timestamptz language plpgsql set search_path=''
as $$
declare payment lit_private.premium_payments; next_end timestamptz;
begin
  select * into payment from lit_private.premium_payments where id=p_payment for update;
  if not found or p_reference is null or char_length(p_reference) not between 1 and 200
    or payment.amount is distinct from p_amount or payment.currency is distinct from p_currency
    or payment.mode is distinct from p_mode then raise invalid_parameter_value; end if;
  if payment.status='paid' and payment.provider_payment_id=p_reference then return payment.period_end; end if;
  if payment.status<>'pending' then raise sqlstate 'PT409'; end if;
  insert into lit_private.premium_paid(user_id,paid_until) values(payment.user_id,now()+interval '1 month')
    on conflict(user_id) do update set paid_until=greatest(now(),lit_private.premium_paid.paid_until)+interval '1 month'
    returning paid_until into next_end;
  update lit_private.premium_payments set status='paid',provider_payment_id=p_reference,period_end=next_end where id=p_payment;
  return next_end;
end
$$;

create function public.lit_premium(p_action text default 'status',p_id uuid default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare actor uuid:=auth.uid(); selected_mode text; expires timestamptz; pending uuid;
begin
  if actor is null or not lit_private.admin_session(actor,false) or
    not exists(select from public.lit_profiles where id=actor) then raise insufficient_privilege; end if;
  select checkout_mode into selected_mode from lit_private.billing_settings;
  case p_action
  when 'status' then null;
  when 'start-test' then
    if selected_mode<>'test' then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended('literary-test:'||actor::text,0));
    select id into pending from lit_private.premium_payments where user_id=actor and mode='test' and status='pending' limit 1;
    if pending is null then insert into lit_private.premium_payments(user_id,mode) values(actor,'test') returning id into pending; end if;
  when 'confirm-test' then
    if selected_mode<>'test' or not exists(select from lit_private.premium_payments where id=p_id and user_id=actor and mode='test') then
      raise insufficient_privilege;
    end if;
    perform lit_private.premium_settle(p_id,'test:'||p_id,19900,'RUB','test');
  when 'cancel-test' then
    update lit_private.premium_payments set status='cancelled' where id=p_id and user_id=actor and mode='test' and status='pending';
    if not found then raise sqlstate 'PT409'; end if;
  else raise invalid_parameter_value;
  end case;
  expires:=lit_private.premium_until(actor);
  return jsonb_build_object('active',coalesce(expires>now(),false),'expires_at',expires,'checkout_mode',selected_mode,
    'price',199,'pending',pending,'payments',(select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at desc),'[]')
    from (select id,amount,currency,status,mode,period_end,created_at from lit_private.premium_payments
      where user_id=actor order by created_at desc limit 50) p));
end
$$;

create function lit_private.ad_available(p_user uuid)
returns boolean language sql stable set search_path=''
as $$
 select p_user is not null and exists(select from public.lit_profiles where id=p_user)
   and not coalesce(lit_private.premium_until(p_user)>now(),false)
$$;

create function public.lit_ad_slots(p_section text)
returns jsonb language sql stable security definer set search_path=''
as $$
 select coalesce(jsonb_agg(to_jsonb(a)),'[]') from (
   select distinct on (placement) c.id,c.title,c.advertiser,c.disclosure,c.image_path,c.destination,placement
   from lit_private.ad_campaigns c cross join lateral unnest(c.placements) p(placement)
   where lit_private.ad_available(auth.uid()) and p_section=any(c.sections) and c.enabled
     and now()>=c.starts_at and now()<c.ends_at
   order by placement,c.starts_at desc,c.id
 ) a
$$;

create function public.lit_ad_event(p_id uuid,p_section text,p_placement text,p_kind text)
returns void language sql security definer set search_path=''
as $$
 insert into lit_private.ad_events(campaign_id,viewer,placement,kind,hour)
 select c.id,auth.uid(),p_placement,p_kind,date_trunc('hour',now())
 from lit_private.ad_campaigns c
 where c.id=p_id and p_placement=any(c.placements) and p_section=any(c.sections)
   and c.enabled and now()>=c.starts_at and now()<c.ends_at
   and p_kind in ('impression','click') and lit_private.ad_available(auth.uid())
 on conflict do nothing
$$;

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
  values ('lit-ad-banners','lit-ad-banners',false,5242880,array['image/jpeg','image/png','image/webp']);

create function lit_private.ad_staff()
returns boolean language sql stable security definer set search_path=''
as $$select lit_private.admin_has(auth.uid(),'monetization.manage') and lit_private.admin_session(auth.uid(),false)$$;
create function lit_private.ad_banner_view(p_path text)
returns boolean language sql stable security definer set search_path=''
as $$
 select lit_private.ad_staff() or (lit_private.ad_available(auth.uid()) and exists(select from lit_private.ad_campaigns
  where image_path=p_path and enabled and now()>=starts_at and now()<ends_at))
$$;
create policy lit_ad_banner_read on storage.objects for select to authenticated
  using(bucket_id='lit-ad-banners' and lit_private.ad_banner_view(name));
create policy lit_ad_banner_read_scope on storage.objects as restrictive for select to anon,authenticated
  using(bucket_id<>'lit-ad-banners' or (select auth.uid()) is not null and lit_private.ad_banner_view(name));
create policy lit_ad_banner_upload on storage.objects for insert to authenticated
  with check(bucket_id='lit-ad-banners' and split_part(name,'/',1)=auth.uid()::text and lit_private.ad_staff());
create policy lit_ad_banner_insert_scope on storage.objects as restrictive for insert to anon,authenticated
  with check(bucket_id<>'lit-ad-banners' or split_part(name,'/',1)=auth.uid()::text and lit_private.ad_staff());
create policy lit_ad_banner_update_scope on storage.objects as restrictive for update to anon,authenticated
  using(bucket_id<>'lit-ad-banners') with check(bucket_id<>'lit-ad-banners');
create policy lit_ad_banner_delete_scope on storage.objects as restrictive for delete to anon,authenticated
  using(bucket_id<>'lit-ad-banners');

create function public.lit_monetization_admin(p_action text,p_data jsonb default '{}',p_operation uuid default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.admin_require('monetization.manage',false);
  target uuid:=(p_data->>'id')::uuid;
  subject uuid:=(p_data->>'user_id')::uuid;
  expiry timestamptz:=(p_data->>'expires_at')::timestamptz;
  image text:=p_data->>'image_path';
  skip integer:=greatest(0,least(100000,coalesce((p_data->>'offset')::integer,0)));
begin
  if p_action='read' then
    return jsonb_build_object('campaigns',(select coalesce(jsonb_agg(to_jsonb(c) order by created_at desc),'[]')
      from (select a.*,
        (select count(*) from lit_private.ad_events where campaign_id=a.id and kind='impression') impressions,
        (select count(*) from lit_private.ad_events where campaign_id=a.id and kind='click') clicks
        from lit_private.ad_campaigns a order by created_at desc limit 30 offset skip) c),
      'active_count',(select count(*) from (
        select user_id from lit_private.premium_paid where paid_until>now()
        union select user_id from lit_private.premium_grants where revoked_at is null and expires_at>now()) subscribers),
      'revenue',(select coalesce(sum(amount),0) from lit_private.premium_payments where mode='live' and status='paid'),
      'payments',(select coalesce(jsonb_agg(to_jsonb(p) order by created_at desc),'[]')
        from (select * from lit_private.premium_payments order by created_at desc limit 30 offset skip) p),
      'grants',(select coalesce(jsonb_agg(to_jsonb(g) order by created_at desc),'[]')
        from (select * from lit_private.premium_grants order by created_at desc limit 30 offset skip) g),
      'subscriptions',(select coalesce(jsonb_agg(to_jsonb(s) order by expires_at desc),'[]') from (
        select user_id,max(active.expiry) expires_at from (
          select user_id,paid_until as expiry from lit_private.premium_paid where paid_until>now()
          union all select user_id,expires_at from lit_private.premium_grants where revoked_at is null and expires_at>now()
        ) active group by user_id order by max(active.expiry) desc limit 30 offset skip) s),
      'audit',(select coalesce(jsonb_agg(to_jsonb(a) order by created_at desc),'[]')
        from (select actor_id,action,target_id,created_at from lit_private.admin_audit where action like 'monetization.%'
          order by created_at desc limit 30 offset skip) a),
      'mode',(select checkout_mode from lit_private.billing_settings));
  end if;
  if not lit_private.admin_claim(actor,p_operation,'monetization.'||p_action,p_data) then
    return jsonb_build_object('replayed',true);
  end if;
  case p_action
  when 'save-campaign' then
    if not exists(select from storage.objects where bucket_id='lit-ad-banners' and name=image) then
      raise invalid_parameter_value using message='Загрузите баннер';
    end if;
    if target is not null and not exists(select from lit_private.ad_campaigns where id=target) then raise no_data_found; end if;
    insert into lit_private.ad_campaigns(id,title,advertiser,disclosure,image_path,destination,placements,sections,starts_at,ends_at,enabled)
      values(coalesce(target,gen_random_uuid()),trim(p_data->>'title'),trim(p_data->>'advertiser'),coalesce(trim(p_data->>'disclosure'),''),
        image,p_data->>'destination',array(select jsonb_array_elements_text(p_data->'placements')),
        array(select jsonb_array_elements_text(p_data->'sections')),(p_data->>'starts_at')::timestamptz,(p_data->>'ends_at')::timestamptz,
        coalesce((p_data->>'enabled')::boolean,false))
      on conflict(id) do update set title=excluded.title,advertiser=excluded.advertiser,disclosure=excluded.disclosure,
        image_path=excluded.image_path,destination=excluded.destination,placements=excluded.placements,sections=excluded.sections,
        starts_at=excluded.starts_at,ends_at=excluded.ends_at,enabled=excluded.enabled returning id into target;
  when 'grant' then
    if expiry is null or expiry<=now() then raise invalid_parameter_value; end if;
    insert into lit_private.premium_grants(user_id,expires_at) values(subject,expiry) returning id into target;
  when 'revoke' then
    update lit_private.premium_grants set revoked_at=now() where id=target and revoked_at is null;
    if not found then raise no_data_found; end if;
  else raise invalid_parameter_value;
  end case;
  perform lit_private.admin_log(actor,'monetization.'||p_action,'monetization',target::text,'',jsonb_build_object('user_id',subject));
  return jsonb_build_object('id',target);
end
$$;

-- Managed databases may permit application DDL without granting CREATEROLE.
-- In that case install the OFF-mode schema without exposing payment functions.
do $$begin
  if to_regrole('lit_billing_service') is null and exists(
    select 1 from pg_roles where rolname=current_user and (rolsuper or rolcreaterole)
  ) then
    create role lit_billing_service nologin;
  end if;
end$$;
create function lit_private.billing_start(p_user uuid,p_order uuid)
returns uuid language plpgsql security definer set search_path=''
as $$
declare saved uuid;
begin
  if not exists(select from lit_private.billing_settings where checkout_mode='live') then raise insufficient_privilege; end if;
  insert into lit_private.premium_payments(id,user_id,mode) values(p_order,p_user,'live')
    on conflict(id) do nothing;
  select id into saved from lit_private.premium_payments where id=p_order and user_id=p_user and mode='live' and status='pending';
  if saved is null then raise insufficient_privilege; end if;
  return saved;
end
$$;
create function lit_private.billing_paid(p_order uuid,p_reference text,p_amount integer,p_currency text)
returns timestamptz language sql security definer set search_path=''
as $$select lit_private.premium_settle(p_order,p_reference,p_amount,p_currency,'live')$$;

revoke all on function lit_private.premium_until(uuid),lit_private.premium_settle(uuid,text,integer,text,text),
  lit_private.ad_available(uuid),lit_private.ad_staff(),lit_private.ad_banner_view(text),
  public.lit_premium(text,uuid),public.lit_ad_slots(text),public.lit_ad_event(uuid,text,text,text),
  public.lit_monetization_admin(text,jsonb,uuid),lit_private.billing_start(uuid,uuid),lit_private.billing_paid(uuid,text,integer,text)
  from public,anon,authenticated;
grant execute on function public.lit_premium(text,uuid),public.lit_ad_slots(text),public.lit_ad_event(uuid,text,text,text),
  public.lit_monetization_admin(text,jsonb,uuid) to authenticated;
grant execute on function lit_private.ad_banner_view(text),lit_private.ad_staff() to anon,authenticated;
do $$begin
  if to_regrole('lit_billing_service') is not null then
    grant usage on schema lit_private to lit_billing_service;
    grant execute on function lit_private.billing_start(uuid,uuid),lit_private.billing_paid(uuid,text,integer,text) to lit_billing_service;
  end if;
end$$;
notify pgrst,'reload schema';
commit;
