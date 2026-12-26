begin;

-- Keep v0.28 grants and paid entitlements as the only source used by advertising.
update lit_private.billing_settings set checkout_mode='off';
do $$begin
  if to_regrole('lit_billing_service') is not null then
    revoke execute on function lit_private.billing_start(uuid,uuid),
      lit_private.billing_paid(uuid,text,integer,text) from lit_billing_service;
  end if;
end$$;

create table lit_private.billing_plans (
  id text primary key,
  months integer not null check(months in (1,6,12,24)),
  version integer not null default 1,
  enabled boolean not null default true
);
insert into lit_private.billing_plans(id,months) values
  ('monthly',1),('semiannual',6),('annual',12),('biennial',24);

create table lit_private.billing_prices (
  plan text references lit_private.billing_plans(id),
  version integer not null,
  amount integer not null check(amount between 100 and 10000000),
  created_at timestamptz not null default now(),
  primary key(plan,version)
);
insert into lit_private.billing_prices(plan,version,amount) values
  ('monthly',1,19900),('semiannual',1,79900),('annual',1,139900),('biennial',1,249900);

alter table lit_private.premium_payments
  drop constraint premium_payments_amount_check,
  add constraint premium_payments_positive_amount check(amount>0),
  add column provider text not null default 'legacy' check(provider in ('legacy','yookassa')),
  add column plan text,
  add column price_version integer,
  add column months integer not null default 1 check(months in (1,6,12,24)),
  add foreign key(plan,price_version) references lit_private.billing_prices(plan,version),
  add column renewal_at timestamptz,
  add column consent_id uuid,
  add column attempted_at timestamptz,
  add column last_attempt_at timestamptz,
  add column checked_at timestamptz,
  add column settled_at timestamptz,
  add column period_start timestamptz,
  add column refunded integer not null default 0 check(refunded between 0 and amount),
  add column receipt_state text check(receipt_state in ('pending','succeeded','canceled'));
create unique index billing_pending_order on lit_private.premium_payments(user_id,mode)
  where provider='yookassa' and status='pending';
create unique index billing_one_renewal on lit_private.premium_payments(user_id,mode,renewal_at)
  where renewal_at is not null;
create index billing_pending_check on lit_private.premium_payments(mode,checked_at)
  where provider='yookassa' and status='pending';

create table lit_private.billing_recurring (
  user_id uuid references public.lit_profiles(id) on delete cascade,
  mode text check(mode in ('test','live')),
  plan text,
  price_version integer,
  foreign key(plan,price_version) references lit_private.billing_prices(plan,version),
  method text,
  enabled boolean not null default false,
  consent_id uuid,
  terms_version text,
  consented_at timestamptz,
  test_until timestamptz,
  primary key(user_id,mode)
);
create table lit_private.billing_consents (
  id uuid primary key,
  user_id uuid not null references public.lit_profiles(id) on delete cascade,
  mode text not null check(mode in ('test','live')),
  plan text,
  price_version integer,
  foreign key(plan,price_version) references lit_private.billing_prices(plan,version),
  action text not null check(action in ('checkout','change','disable','detach')),
  terms_version text,
  created_at timestamptz not null default clock_timestamp()
);
create table lit_private.billing_refunds (
  id text primary key,
  payment_id uuid not null references lit_private.premium_payments(id),
  amount integer not null check(amount>0),
  created_at timestamptz not null default now(),
  receipt_state text check(receipt_state in ('pending','succeeded','canceled'))
);
create table lit_private.billing_notices (
  user_id uuid references public.lit_profiles(id) on delete cascade,
  key text,
  primary key(user_id,key)
);
create table lit_private.billing_terms (
  version text primary key check(length(version) between 1 and 80),
  body text not null check(length(body) between 1 and 24000),
  published_at timestamptz not null default now()
);
alter table lit_private.premium_payments add column terms_version text references lit_private.billing_terms(version);
alter table lit_private.billing_settings
  add column terms_version text references lit_private.billing_terms(version),
  add column worker_at timestamptz,
  add column worker_mode text,
  add column worker_error text,
  add column provider_ready boolean not null default false,
  add column recurring_ready boolean not null default false;
insert into lit_private.billing_terms(version,body) values ('sandbox-1',
  'Тестовый магазин. Реальных списаний и налоговых чеков нет. Согласие на регулярные списания распространяется только на тестовые операции.');

do $$
declare name text;
begin
  foreach name in array array['billing_plans','billing_prices','billing_recurring','billing_consents','billing_refunds','billing_notices','billing_terms'] loop
    execute format('alter table lit_private.%I enable row level security',name);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',name);
    if to_regrole('lit_billing_service') is not null then
      execute format('revoke all on lit_private.%I from lit_billing_service',name);
    end if;
  end loop;
end
$$;

create function lit_private.billing_lock(p_user uuid)
returns void language sql set search_path=''
as $$select pg_advisory_xact_lock(hashtextextended('lit-billing:'||p_user::text,0))$$;

create function lit_private.billing_notice(p_user uuid,p_key text,p_title text,p_body text default '')
returns void language plpgsql set search_path=''
as $$
begin
  insert into lit_private.billing_notices values(p_user,p_key) on conflict do nothing;
  if found then
    insert into public.lit_notifications(user_id,kind,title,body,entity_type)
      values(p_user,'billing',p_title,p_body,'premium');
  end if;
end
$$;

create function lit_private.billing_plan_list()
returns jsonb language sql stable set search_path=''
as $$
  select jsonb_agg(jsonb_build_object('id',p.id,'months',p.months,'enabled',p.enabled,'version',p.version,'amount',v.amount)
    order by p.months)
  from lit_private.billing_plans p join lit_private.billing_prices v on (v.plan,v.version)=(p.id,p.version)
$$;

create function public.lit_subscription(p_action text default 'status',p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  settings lit_private.billing_settings;
  recurring lit_private.billing_recurring;
  selected_plan lit_private.billing_plans;
  expiry timestamptz;
  consent uuid;
  selected_mode text;
  terms text;
  paid timestamptz;
  ready boolean;
begin
  if actor is null or not lit_private.admin_session(actor,false)
     or not exists(select from public.lit_profiles where id=actor) then raise insufficient_privilege; end if;
  select * into settings from lit_private.billing_settings;
  selected_mode:=case when settings.checkout_mode='test' then 'test' else 'live' end;
  terms:=case when selected_mode='test' then 'sandbox-1' else settings.terms_version end;
  ready:=coalesce(settings.worker_at>now()-interval '2 minutes' and settings.worker_mode=settings.checkout_mode and settings.provider_ready,false);
  if p_action<>'status' then
    perform lit_private.billing_lock(actor);
    insert into lit_private.billing_recurring(user_id,mode) values(actor,selected_mode) on conflict do nothing;
    consent:=gen_random_uuid();
    if p_action in ('disable','detach') then
      update lit_private.billing_recurring r set enabled=false,consent_id=null,
        method=case when p_action='detach' then null else method end
        where r.user_id=actor and r.mode=selected_mode returning * into recurring;
      -- Detach both isolated records when billing is switched off or the user moves to live.
      if p_action='detach' then
        update lit_private.billing_recurring r set enabled=false,consent_id=null,method=null where r.user_id=actor;
      end if;
      perform lit_private.billing_notice(actor,p_action||':'||consent,
        case when p_action='detach' then 'Способ оплаты отвязан' else 'Автопродление отключено' end);
    elsif p_action='change' then
      select * into selected_plan from lit_private.billing_plans where id=p_data->>'plan' and enabled for share;
      if selected_plan.id is null or selected_plan.version is distinct from (p_data->>'version')::integer or
        p_data->>'terms' is distinct from terms or p_data->>'recurring' is distinct from 'true'
        or not coalesce((case when selected_mode='test' then
          (select r.test_until from lit_private.billing_recurring r where r.user_id=actor and r.mode=selected_mode)
          else (select pp.paid_until from lit_private.premium_paid pp where pp.user_id=actor) end)>now(),false)
        or not ready or not settings.recurring_ready or terms is null then raise sqlstate 'PT409'; end if;
      update lit_private.billing_recurring r set plan=selected_plan.id,price_version=selected_plan.version,enabled=true,
        consent_id=consent,terms_version=terms,consented_at=now()
        where r.user_id=actor and r.mode=selected_mode and r.method is not null returning * into recurring;
      if not found then raise sqlstate 'PT409'; end if;
      perform lit_private.billing_notice(actor,'change:'||consent,'Условия автопродления подтверждены');
    else
      raise invalid_parameter_value;
    end if;
    insert into lit_private.billing_consents(id,user_id,mode,plan,price_version,action,terms_version)
      values(consent,actor,selected_mode,recurring.plan,recurring.price_version,p_action,recurring.terms_version);
  end if;
  select r.* into recurring from lit_private.billing_recurring r where r.user_id=actor and r.mode=selected_mode;
  select paid_until into paid from lit_private.premium_paid where user_id=actor;
  expiry:=lit_private.premium_until(actor);
  return jsonb_build_object(
    'active',coalesce(expiry>now(),false),'expires_at',expiry,
    'checkout_mode',case when ready and terms is not null then settings.checkout_mode else 'off' end,
    'recurring_ready',ready and settings.recurring_ready and terms is not null,
    'terms',(select jsonb_build_object('version',t.version,'body',t.body) from lit_private.billing_terms t where t.version=terms),
    'plans',lit_private.billing_plan_list(),
    'recurring',jsonb_build_object('enabled',coalesce(recurring.enabled,false),'saved',recurring.method is not null,
      'plan',recurring.plan,'amount',(select amount from lit_private.billing_prices where (plan,version)=(recurring.plan,recurring.price_version)),
      'next_at',case when recurring.enabled then case when selected_mode='test' then recurring.test_until else paid end end,
      'paid_until',case when selected_mode='test' then recurring.test_until else paid end,
      'test_until',recurring.test_until),
    'current',(select jsonb_build_object('plan',p.plan,'since',coalesce(p.period_start,p.created_at)) from lit_private.premium_payments p
      where p.user_id=actor and p.mode='live' and p.status='paid' and p.refunded<p.amount
        and coalesce(p.period_start,p.created_at)<=now() and p.period_end>now()
      order by p.settled_at desc nulls last,p.created_at desc limit 1),
    'payments',(select coalesce(jsonb_agg(to_jsonb(p) order by p.created_at desc),'[]') from (
      select id,amount,status,mode,plan,months,refunded,receipt_state,created_at,
        (provider='yookassa' and renewal_at is null and status='pending') as resumable from lit_private.premium_payments payment
      where payment.user_id=actor order by created_at desc limit 50) p));
end
$$;

create or replace function public.lit_premium(p_action text default 'status',p_id uuid default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
begin
  if p_action is distinct from 'status' then raise insufficient_privilege; end if;
  return public.lit_subscription('status','{}')||jsonb_build_object('price',199,'checkout_mode','off');
end
$$;

create function lit_private.yk_runtime(p_mode text,p_ready boolean,p_recurring boolean,p_error text)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  update lit_private.billing_settings set worker_at=now(),worker_mode=p_mode,worker_error=left(p_error,80),provider_ready=p_ready,recurring_ready=p_ready and p_recurring
    where checkout_mode=p_mode and p_mode in ('live','test') and (p_mode='test' or terms_version is not null);
  return found;
end
$$;

create function lit_private.yk_checkout(p_user uuid,p_order uuid,p_plan text,p_version integer,p_terms text,p_consent boolean,p_mode text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare
  payment lit_private.premium_payments;
  plan lit_private.billing_plans;
  price integer;
  settings lit_private.billing_settings;
  consent uuid;
begin
  perform lit_private.billing_lock(p_user);
  select * into settings from lit_private.billing_settings for share;
  if p_mode not in ('test','live') or settings.checkout_mode is distinct from p_mode or not settings.provider_ready
    or p_terms is null or p_terms is distinct from (case when p_mode='test' then 'sandbox-1' else settings.terms_version end)
    or (p_consent and not settings.recurring_ready) then raise insufficient_privilege; end if;
  select * into payment from lit_private.premium_payments where id=p_order;
  if found then
    if (payment.user_id,payment.mode,payment.plan,payment.price_version,payment.provider) is distinct from
      (p_user,p_mode,p_plan,p_version,'yookassa'::text) or payment.terms_version is distinct from p_terms or
      payment.renewal_at is not null or
      (payment.consent_id is not null) is distinct from p_consent then raise sqlstate 'PT409'; end if;
    return payment.id;
  end if;
  select * into plan from lit_private.billing_plans where id=p_plan and enabled for share;
  if plan.id is null or plan.version is distinct from p_version then raise sqlstate 'PT409'; end if;
  select v.amount into strict price from lit_private.billing_prices v where (v.plan,v.version)=(p_plan,p_version);
  if exists(select from lit_private.premium_payments where user_id=p_user and provider='yookassa'
    and mode=p_mode and status='pending') then raise sqlstate 'PT409'; end if;
  if (select count(*) from lit_private.premium_payments where user_id=p_user and mode=p_mode and renewal_at is null and created_at>now()-interval '1 minute')>=5
    then raise sqlstate 'PT429'; end if;
  if p_consent then
    consent:=gen_random_uuid();
    insert into lit_private.billing_recurring(user_id,mode) values(p_user,p_mode) on conflict do nothing;
    -- Stage consent separately. The existing paid agreement remains in effect until this order settles.
    insert into lit_private.billing_consents(id,user_id,mode,plan,price_version,action,terms_version)
      values(consent,p_user,p_mode,p_plan,p_version,'checkout',p_terms);
  end if;
  insert into lit_private.premium_payments(id,user_id,mode,provider,amount,plan,price_version,months,consent_id,terms_version)
    values(p_order,p_user,p_mode,'yookassa',price,p_plan,p_version,plan.months,consent,p_terms);
  return p_order;
end
$$;

create function lit_private.yk_resume(p_user uuid,p_order uuid,p_mode text)
returns uuid language sql stable security definer set search_path=''
as $$
  select id from lit_private.premium_payments where id=p_order and user_id=p_user and provider='yookassa'
    and mode=p_mode and renewal_at is null and status='pending'
$$;

create function lit_private.yk_order(p_order uuid,p_mode text)
returns jsonb language sql stable security definer set search_path=''
as $$
  select jsonb_build_object('id',id,'amount',amount,'plan',plan,'price_version',price_version,'months',months,
    'reference',provider_payment_id,'status',status,'attempted_at',attempted_at,'renewal',renewal_at is not null,
    'save_method',consent_id is not null and renewal_at is null)
  from lit_private.premium_payments where id=p_order and provider='yookassa' and mode=p_mode
$$;

create function lit_private.yk_method(p_order uuid,p_mode text)
returns text language sql stable security definer set search_path=''
as $$
  select r.method from lit_private.premium_payments p join lit_private.billing_recurring r
    on (r.user_id,r.mode,r.consent_id)=(p.user_id,p.mode,p.consent_id)
  where p.id=p_order and p.mode=p_mode and p.provider='yookassa' and p.status='pending'
    and p.renewal_at is not null and r.enabled
$$;

create function lit_private.yk_unavailable(p_order uuid,p_mode text,p_method text)
returns void language plpgsql security definer set search_path=''
as $$
declare payment lit_private.premium_payments;
begin
  select * into payment from lit_private.premium_payments where id=p_order and mode=p_mode and provider='yookassa';
  if not found or payment.renewal_at is null then return; end if;
  perform lit_private.billing_lock(payment.user_id);
  select * into payment from lit_private.premium_payments where id=p_order for update;
  if payment.status<>'pending' or payment.provider_payment_id is not null then return; end if;
  update lit_private.billing_recurring set enabled=false,method=null where user_id=payment.user_id
    and mode=p_mode and consent_id=payment.consent_id and method=p_method;
  if not found then return; end if;
  -- An earlier POST may already have reached YooKassa. Let its verified webhook settle it.
  if payment.attempted_at is null then
    update lit_private.premium_payments set status='cancelled',checked_at=now(),settled_at=now() where id=p_order;
  end if;
  perform lit_private.billing_notice(payment.user_id,p_order||':method','Способ оплаты недоступен',
    'Автопродление отключено. Вы можете продлить подписку вручную.');
end
$$;

create function lit_private.billing_period_end(p_start timestamptz,p_months integer)
returns timestamptz language sql immutable set search_path='' set timezone='UTC'
as $$select p_start+make_interval(months=>p_months)$$;

create function lit_private.yk_dispatch(p_order uuid,p_mode text,p_method text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  payment lit_private.premium_payments;
  r lit_private.billing_recurring;
  settings lit_private.billing_settings;
begin
  select * into payment from lit_private.premium_payments where id=p_order and provider='yookassa' and mode=p_mode;
  if not found then return null; end if;
  perform lit_private.billing_lock(payment.user_id);
  select * into payment from lit_private.premium_payments where id=p_order for update;
  select * into settings from lit_private.billing_settings;
  if payment.status<>'pending' or payment.provider_payment_id is not null or settings.checkout_mode is distinct from p_mode
    or not settings.provider_ready or payment.attempted_at<now()-interval '23 hours' or payment.last_attempt_at>now()-interval '12 seconds' then return null; end if;
  if payment.renewal_at is not null then
    select * into r from lit_private.billing_recurring where user_id=payment.user_id and mode=p_mode;
    if not settings.recurring_ready or r.enabled is distinct from true or r.method is null or r.method is distinct from p_method
      or payment.renewal_at is distinct from (case when p_mode='test' then r.test_until else
        (select paid_until from lit_private.premium_paid where user_id=payment.user_id) end)
      or r.consent_id is distinct from payment.consent_id
      or not exists(select from lit_private.billing_plans where id=payment.plan and enabled) then
      if payment.attempted_at is null then
        update lit_private.premium_payments set status='cancelled',checked_at=now(),settled_at=now() where id=p_order;
      end if;
      return null;
    end if;
  elsif payment.attempted_at is null then
    if not exists(select from lit_private.billing_plans where id=payment.plan and enabled) then
      update lit_private.premium_payments set status='cancelled',checked_at=now(),settled_at=now() where id=p_order;
      return null;
    end if;
  end if;
  update lit_private.premium_payments set attempted_at=coalesce(attempted_at,now()),last_attempt_at=now() where id=p_order;
  return lit_private.yk_order(p_order,p_mode)||jsonb_build_object('method',r.method);
end
$$;

create function lit_private.yk_sync(p_order uuid,p_mode text,p_reference text,p_status text,p_amount integer,
  p_plan text,p_version integer,p_method text,p_receipt text)
returns void language plpgsql security definer set search_path='' set timezone='UTC'
as $$
declare
  payment lit_private.premium_payments;
  start_at timestamptz;
  end_at timestamptz;
  consent lit_private.billing_consents;
begin
  select * into payment from lit_private.premium_payments where id=p_order and mode=p_mode and provider='yookassa';
  if not found then raise no_data_found; end if;
  perform lit_private.billing_lock(payment.user_id);
  select * into payment from lit_private.premium_payments where id=p_order for update;
  if payment.attempted_at is null or payment.amount is distinct from p_amount or payment.plan is distinct from p_plan
     or payment.price_version is distinct from p_version or p_reference is null or length(p_reference) not between 1 and 80
     or (payment.provider_payment_id is not null and payment.provider_payment_id<>p_reference)
     or p_status not in ('pending','waiting_for_capture','succeeded','canceled') then raise invalid_parameter_value; end if;
  update lit_private.premium_payments set provider_payment_id=p_reference,checked_at=now(),
    receipt_state=coalesce(p_receipt,receipt_state) where id=p_order;
  if payment.status<>'pending' then return; end if;
  if p_status='canceled' then
    update lit_private.premium_payments set status='cancelled',settled_at=now() where id=p_order;
    if payment.renewal_at is not null then
      update lit_private.billing_recurring set enabled=false where user_id=payment.user_id and mode=p_mode and consent_id=payment.consent_id;
      perform lit_private.billing_notice(payment.user_id,p_order||':failed','Не удалось продлить Premium','Вы можете продлить подписку вручную.');
    end if;
    return;
  end if;
  if p_status<>'succeeded' then return; end if;

  if p_mode='live' then
    select paid_until into start_at from lit_private.premium_paid where user_id=payment.user_id;
  else
    insert into lit_private.billing_recurring(user_id,mode) values(payment.user_id,p_mode) on conflict do nothing;
    select test_until into start_at from lit_private.billing_recurring where user_id=payment.user_id and mode=p_mode;
  end if;
  start_at:=greatest(now(),start_at);
  end_at:=lit_private.billing_period_end(start_at,payment.months);
  if p_mode='live' then
    insert into lit_private.premium_paid values(payment.user_id,end_at)
      on conflict(user_id) do update set paid_until=excluded.paid_until;
  else
    update lit_private.billing_recurring set test_until=end_at where user_id=payment.user_id and mode=p_mode;
  end if;
  update lit_private.premium_payments set status='paid',period_start=start_at,period_end=end_at,settled_at=now() where id=p_order;
  if payment.renewal_at is null and payment.consent_id is not null and p_method is not null
     and length(p_method) between 1 and 120 then
    select * into strict consent from lit_private.billing_consents where id=payment.consent_id;
    if not exists(select from lit_private.billing_consents c where c.user_id=payment.user_id
      and (c.mode=p_mode or c.action='detach') and c.created_at>consent.created_at) then
      update lit_private.billing_recurring set method=p_method,enabled=true,plan=payment.plan,price_version=payment.price_version,
        consent_id=consent.id,terms_version=consent.terms_version,consented_at=consent.created_at
        where user_id=payment.user_id and mode=p_mode;
      perform lit_private.billing_notice(payment.user_id,p_order||':enabled','Автопродление подключено');
    end if;
  end if;
  perform lit_private.billing_notice(payment.user_id,p_order||':paid',
    case when p_mode='test' then 'ЮKassa подтвердила тестовую оплату'
      when payment.renewal_at is not null then 'Premium продлён' else 'Premium активирован' end);
end
$$;

create function lit_private.yk_refund(p_order uuid,p_mode text,p_id text,p_reference text,p_amount integer,p_receipt text)
returns void language plpgsql security definer set search_path=''
as $$
declare
  payment lit_private.premium_payments;
  previous lit_private.billing_refunds;
  removed interval;
begin
  select * into payment from lit_private.premium_payments where id=p_order and mode=p_mode and provider='yookassa';
  if not found then raise no_data_found; end if;
  perform lit_private.billing_lock(payment.user_id);
  select * into payment from lit_private.premium_payments where id=p_order for update;
  if payment.status<>'paid' or payment.provider_payment_id is distinct from p_reference or p_amount<=0 then raise invalid_parameter_value; end if;
  select * into previous from lit_private.billing_refunds where id=p_id;
  if found then
    if (previous.payment_id,previous.amount) is distinct from (p_order,p_amount) then raise invalid_parameter_value; end if;
    update lit_private.billing_refunds set receipt_state=coalesce(p_receipt,receipt_state) where id=p_id;
    return;
  end if;
  if payment.refunded+p_amount>payment.amount then raise invalid_parameter_value; end if;
  insert into lit_private.billing_refunds(id,payment_id,amount,receipt_state) values(p_id,p_order,p_amount,p_receipt);
  update lit_private.premium_payments set refunded=refunded+p_amount where id=p_order;
  if payment.refunded+p_amount=payment.amount then
    removed:=greatest(interval '0',payment.period_end-greatest(now(),payment.period_start));
    -- Remove only unused access from this purchase and shift later prepaid periods together.
    update lit_private.premium_payments set period_start=period_start-removed,period_end=period_end-removed
      where user_id=payment.user_id and mode=p_mode and period_start>=payment.period_end and id<>p_order;
    if p_mode='live' then
      update lit_private.premium_paid set paid_until=greatest(now(),paid_until-removed) where user_id=payment.user_id;
    else
      update lit_private.billing_recurring set test_until=greatest(now(),test_until-removed) where user_id=payment.user_id and mode=p_mode;
    end if;
    update lit_private.billing_recurring set enabled=false where user_id=payment.user_id and mode=p_mode;
  end if;
  perform lit_private.billing_notice(payment.user_id,'refund:'||p_id,'Возврат платежа обработан',
    (p_amount/100.0)::numeric(12,2)::text||' ₽');
end
$$;

create function lit_private.yk_queue(p_mode text)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC'
as $$
declare
  item record;
  cutoff timestamptz;
  r lit_private.billing_recurring;
  settings lit_private.billing_settings;
begin
  select * into settings from lit_private.billing_settings;
  if settings.checkout_mode is distinct from p_mode then return '[]'; end if;
  if settings.recurring_ready then
    for item in
      select u.user_id from lit_private.billing_recurring u
      join lit_private.billing_plans p on p.id=u.plan and p.enabled
      left join lit_private.premium_paid e on e.user_id=u.user_id
      where u.mode=p_mode and u.enabled and u.method is not null
        and (case when p_mode='test' then u.test_until else e.paid_until end)<=now()
        and not exists(select from lit_private.premium_payments q where q.user_id=u.user_id and q.mode=p_mode
          and q.provider='yookassa' and (q.status='pending' or q.renewal_at=(case when p_mode='test' then u.test_until else e.paid_until end)))
      order by coalesce(u.test_until,e.paid_until) limit 16
    loop
      -- Do not wait on accounts currently settling a payment or changing their consent.
      if not pg_try_advisory_xact_lock(hashtextextended('lit-billing:'||item.user_id::text,0)) then continue; end if;
      select * into r from lit_private.billing_recurring where user_id=item.user_id and mode=p_mode;
      cutoff:=case when p_mode='test' then r.test_until else
        (select paid_until from lit_private.premium_paid where user_id=item.user_id) end;
      if not r.enabled or r.method is null or cutoff is null or cutoff>now() then continue; end if;
      insert into lit_private.premium_payments(user_id,mode,provider,amount,plan,price_version,months,renewal_at,consent_id,terms_version)
      select r.user_id,p_mode,'yookassa',v.amount,p.id,v.version,p.months,cutoff,r.consent_id,r.terms_version
      from lit_private.billing_plans p join lit_private.billing_prices v on v.plan=p.id
      where p.id=r.plan and p.enabled and v.version=r.price_version
      on conflict do nothing;
    end loop;
  end if;
  return (select coalesce(jsonb_agg(id),'[]') from (
    select id from lit_private.premium_payments where provider='yookassa' and mode=p_mode and
      ((status='pending' and
        (provider_payment_id is not null or (renewal_at is not null or attempted_at is not null)
          and (attempted_at is null or attempted_at>now()-interval '23 hours')
          and (last_attempt_at is null or last_attempt_at<now()-interval '45 seconds'))
        and (checked_at is null or checked_at<now()-interval '30 seconds'))
       or (status='paid' and settled_at>now()-interval '90 days' and checked_at<now()-interval '12 hours'))
    order by checked_at nulls first,created_at limit 12
  ) orders);
end
$$;

create function lit_private.yk_touch(p_order uuid,p_mode text)
returns void language sql security definer set search_path=''
as $$update lit_private.premium_payments set checked_at=now() where id=p_order and provider='yookassa' and mode=p_mode$$;

create function lit_private.yk_notices(p_mode text)
returns void language plpgsql security definer set search_path='' set timezone='UTC'
as $$
declare item record; phase text; summary text;
begin
  if p_mode<>'live' then return; end if;
  for item in
    select s.user_id,s.paid_until,r.enabled,r.plan,p.amount,greatest(
      (select max(expires_at) from lit_private.premium_grants where user_id=s.user_id and revoked_at is null),s.paid_until) expires_at
    from lit_private.premium_paid s left join lit_private.billing_recurring r on r.user_id=s.user_id and r.mode=p_mode
    left join lit_private.billing_prices p on (p.plan,p.version)=(r.plan,r.price_version)
    where s.paid_until between now()-interval '2 days' and now()+interval '7 days'
  loop
    phase:=case when item.paid_until<=now() then 'expired' when item.paid_until<now()+interval '24 hours' then '24h' else '7d' end;
    summary:=case when item.enabled and phase<>'expired' then
      item.plan||' · '||(item.amount/100.0)::numeric(12,2)::text||' ₽ · '||to_char(item.paid_until,'DD.MM.YYYY HH24:MI "UTC"')
      else '' end;
    if item.expires_at>now() and phase='expired' then continue; end if;
    perform lit_private.billing_notice(item.user_id,phase||':'||extract(epoch from item.paid_until),
      case when phase='expired' then 'Срок Premium закончился' when item.enabled then 'Предстоящее списание за Premium'
        else 'Срок Premium скоро закончится' end,summary);
  end loop;
end
$$;

create function public.lit_billing_admin(p_action text default 'read',p_data jsonb default '{}',p_operation uuid default null)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=lit_private.admin_require('monetization.manage',false);
  selected lit_private.billing_plans;
  new_amount integer;
  start_at timestamptz:=coalesce((p_data->>'from')::timestamptz,now()-interval '30 days');
  end_at timestamptz:=coalesce((p_data->>'to')::timestamptz,now());
  terms text;
begin
  if p_action='read' then
    if start_at>end_at then raise invalid_parameter_value; end if;
    return (
      with orders as (
        select * from lit_private.premium_payments where mode='live'
          and coalesce(settled_at,created_at)>=start_at and coalesce(settled_at,created_at)<end_at
      ), refunds as (
        select f.* from lit_private.billing_refunds f join lit_private.premium_payments p on p.id=f.payment_id
        where p.mode='live' and f.created_at>=start_at and f.created_at<end_at
      ), paid_active as (
        select s.user_id,s.paid_until,r.enabled,r.plan,r.price_version from lit_private.premium_paid s
        left join lit_private.billing_recurring r on r.user_id=s.user_id and r.mode='live' where s.paid_until>now()
      ), totals as (
        select count(*) filter(where status='paid') successful,count(*) filter(where status='cancelled') unsuccessful,
          coalesce(sum(amount) filter(where status='paid'),0) gross,coalesce(round(avg(amount) filter(where status='paid')),0) average
          from orders
      ), active as (
        select count(*) filter(where a.enabled) recurring,
          coalesce(sum(v.amount::numeric/p.months) filter(where a.enabled and p.enabled),0) mrr
        from paid_active a left join lit_private.billing_plans p on p.id=a.plan
        left join lit_private.billing_prices v on (v.plan,v.version)=(a.plan,a.price_version)
      )
      select jsonb_build_object('plans',lit_private.billing_plan_list(),
        'prices',(select jsonb_agg(to_jsonb(v) order by v.created_at desc) from lit_private.billing_prices v),
        'terms',(select jsonb_build_object('version',t.version,'body',t.body) from lit_private.billing_terms t
          where t.version=b.terms_version),
        'mode',b.checkout_mode,'worker_mode',b.worker_mode,'worker_at',b.worker_at,'worker_error',b.worker_error,
        'recurring_ready',b.recurring_ready,'provider_ready',b.provider_ready,'successful',t.successful,'unsuccessful',t.unsuccessful,'gross',t.gross,'average',t.average,
        'refunds',(select count(*) from refunds),'refunded',(select coalesce(sum(amount),0) from refunds),
        'net',t.gross-(select coalesce(sum(amount),0) from refunds),'mrr',round(a.mrr),'arr',round(a.mrr*12),
        'recurring_count',a.recurring,'nonrecurring_count',(select count(*) from paid_active)-a.recurring,
        'active_count',(select count(*) from (select user_id from paid_active union
           select user_id from lit_private.premium_grants where expires_at>now() and revoked_at is null) active_users),
        'expired',(select count(*) from lit_private.premium_paid where paid_until>=start_at and paid_until<least(end_at,now())),
        'new_subscribers',(select count(*) from (
          select user_id from lit_private.premium_payments where mode='live' and status='paid'
           group by user_id having min(coalesce(settled_at,created_at))>=start_at and min(coalesce(settled_at,created_at))<end_at) first_purchases),
        'sales',(select jsonb_agg(jsonb_build_object('plan',p.id,
          'orders',(select count(*) from orders where coalesce(plan,'monthly')=p.id and status='paid'),
          'subscribers',(select count(*) from paid_active a1 where p.id=coalesce((
            select coalesce(last.plan,'monthly') from lit_private.premium_payments last where last.user_id=a1.user_id
              and last.mode='live' and last.status='paid' and last.refunded<last.amount
              and coalesce(last.period_start,last.created_at)<=now() and last.period_end>now() order by last.created_at desc limit 1),'monthly'))))
          from lit_private.billing_plans p),
        'attention',(select count(*) from lit_private.premium_payments where status='pending' and provider='yookassa'
          and provider_payment_id is null and attempted_at<now()-interval '23 hours'),
        'receipt_errors',(select count(*) from orders where receipt_state='canceled')+
          (select count(*) from refunds where receipt_state='canceled'))
      from lit_private.billing_settings b cross join totals t cross join active a
    );
  end if;

  if not lit_private.admin_claim(actor,p_operation,'monetization.'||p_action,p_data) then return '{"replayed":true}'; end if;
  if p_action='price' then
    select * into strict selected from lit_private.billing_plans where id=p_data->>'plan' for update;
    if (p_data->>'version')::integer is distinct from selected.version then raise sqlstate 'PT409'; end if;
    new_amount:=(p_data->>'amount')::integer;
    if new_amount is distinct from (select amount from lit_private.billing_prices where (plan,version)=(selected.id,selected.version)) then
      selected.version:=selected.version+1;
      insert into lit_private.billing_prices(plan,version,amount) values(selected.id,selected.version,new_amount);
      perform lit_private.billing_notice(r.user_id,'price:'||selected.id||':'||selected.version,
        'Цена тарифа Premium обновлена','Автопродление сохраняет согласованную цену. Новая цена действует для новых покупок.')
        from lit_private.billing_recurring r where r.plan=selected.id and r.enabled and r.mode='live';
    end if;
    update lit_private.billing_plans set version=selected.version,enabled=(p_data->>'enabled')::boolean where id=selected.id;
    perform lit_private.admin_log(actor,'monetization.price','monetization',selected.id,'',
      jsonb_build_object('amount',new_amount,'version',selected.version,'enabled',p_data->'enabled'));
  elsif p_action='terms' then
    terms:=p_data->>'version';
    if terms like 'sandbox-%' then raise invalid_parameter_value; end if;
    insert into lit_private.billing_terms(version,body) values(terms,p_data->>'body');
    update lit_private.billing_settings set terms_version=terms;
    perform lit_private.admin_log(actor,'monetization.terms','monetization',terms,'','{}');
  else raise invalid_parameter_value;
  end if;
  return '{"saved":true}';
end
$$;

revoke all on function lit_private.billing_lock(uuid),lit_private.billing_notice(uuid,text,text,text),
  lit_private.billing_plan_list(),lit_private.billing_period_end(timestamptz,integer),public.lit_subscription(text,jsonb),public.lit_billing_admin(text,jsonb,uuid)
  from public,anon,authenticated;
grant execute on function public.lit_subscription(text,jsonb),public.lit_billing_admin(text,jsonb,uuid) to authenticated;

revoke all on function lit_private.yk_runtime(text,boolean,boolean,text),lit_private.yk_checkout(uuid,uuid,text,integer,text,boolean,text),
  lit_private.yk_resume(uuid,uuid,text),lit_private.yk_order(uuid,text),lit_private.yk_method(uuid,text),
  lit_private.yk_unavailable(uuid,text,text),lit_private.yk_dispatch(uuid,text,text),lit_private.yk_sync(uuid,text,text,text,integer,text,integer,text,text),
  lit_private.yk_refund(uuid,text,text,text,integer,text),lit_private.yk_queue(text),lit_private.yk_touch(uuid,text),lit_private.yk_notices(text)
  from public,anon,authenticated;
do $$begin
  if to_regrole('lit_billing_service') is not null then
    grant execute on function lit_private.yk_runtime(text,boolean,boolean,text),lit_private.yk_checkout(uuid,uuid,text,integer,text,boolean,text),
      lit_private.yk_resume(uuid,uuid,text),lit_private.yk_order(uuid,text),lit_private.yk_method(uuid,text),
      lit_private.yk_unavailable(uuid,text,text),lit_private.yk_dispatch(uuid,text,text),lit_private.yk_sync(uuid,text,text,text,integer,text,integer,text,text),
      lit_private.yk_refund(uuid,text,text,text,integer,text),lit_private.yk_queue(text),lit_private.yk_touch(uuid,text),lit_private.yk_notices(text)
      to lit_billing_service;
  end if;
end$$;

notify pgrst,'reload schema';
commit;
