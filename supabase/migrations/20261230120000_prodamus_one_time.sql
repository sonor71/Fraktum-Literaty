begin;

update lit_private.billing_settings set checkout_mode='off',worker_mode=null,
  provider_ready=false,recurring_ready=false,worker_at=null;
update lit_private.billing_recurring set enabled=false where enabled;
alter table lit_private.billing_settings add column checkout_provider text
  check(checkout_provider='prodamus');

alter table lit_private.premium_payments
  drop constraint premium_payments_provider_check,
  add constraint premium_payments_provider_check check(provider in ('legacy','yookassa','prodamus')),
  add column checkout_url text check(length(checkout_url)<=2048);
create unique index prodamus_pending_order on lit_private.premium_payments(user_id,mode)
  where provider='prodamus' and status='pending';

alter function public.lit_subscription(text,jsonb) set schema lit_private;
alter function lit_private.lit_subscription(text,jsonb) rename to subscription_history;
revoke all on function lit_private.subscription_history(text,jsonb) from public,anon,authenticated;

create function public.lit_subscription(p_action text default 'status',p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  result jsonb;
  settings lit_private.billing_settings;
begin
  if p_action is distinct from 'status' then raise insufficient_privilege; end if;
  result:=lit_private.subscription_history('status','{}');
  select * into strict settings from lit_private.billing_settings;
  return (result-'recurring'-'recurring_ready') || jsonb_build_object(
    'provider',settings.checkout_provider,
    'checkout_mode',case when settings.checkout_provider='prodamus' then result->>'checkout_mode' else 'off' end,
    'pending_order',(select jsonb_build_object('id',p.id,'resumable',p.checkout_url is not null)
      from lit_private.premium_payments p where p.user_id=auth.uid() and p.provider='prodamus'
        and p.mode=settings.checkout_mode and p.status='pending'));
end
$$;

create function lit_private.prodamus_runtime(p_mode text,p_terms text)
returns boolean language plpgsql security definer set search_path=''
as $$
begin
  update lit_private.billing_settings set checkout_provider='prodamus',
    worker_mode=p_mode,worker_at=now(),provider_ready=true,recurring_ready=false,worker_error=null
    where checkout_mode=p_mode and (p_mode='test' or p_mode='live' and p_terms=terms_version);
  return found;
end
$$;

-- An attempted order stays pending if the outcome of link creation is unknown.
-- Restarting the process or sending a different operation ID cannot dispatch it again.
create function lit_private.prodamus_checkout(p_user uuid,p_order uuid,p_plan text,p_version integer,
  p_terms text,p_mode text,p_resume boolean)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  payment lit_private.premium_payments;
  settings lit_private.billing_settings;
  plan lit_private.billing_plans;
  price integer;
begin
  if p_user is null
    or not exists(select from public.lit_profiles where id=p_user) then raise insufficient_privilege; end if;
  perform lit_private.billing_lock(p_user);
  select * into strict settings from lit_private.billing_settings for share;
  if settings.checkout_mode is distinct from p_mode or settings.checkout_provider is distinct from 'prodamus'
    or not settings.provider_ready or settings.worker_mode is distinct from p_mode
    or settings.worker_at is null or settings.worker_at<=now()-interval '2 minutes' then raise insufficient_privilege; end if;
  select * into payment from lit_private.premium_payments where id=p_order;
  if found then
    if (payment.user_id,payment.mode,payment.provider) is distinct from (p_user,p_mode,'prodamus'::text)
      then raise insufficient_privilege; end if;
    if not p_resume and (payment.plan,payment.price_version,payment.terms_version)
      is distinct from (p_plan,p_version,p_terms) then raise sqlstate 'PT409'; end if;
    return jsonb_build_object('status',payment.status,'url',case when payment.status='pending' then payment.checkout_url end);
  end if;
  if p_resume or p_terms is null or p_terms is distinct from
    (case when p_mode='test' then 'sandbox-1' else settings.terms_version end) then raise sqlstate 'PT409'; end if;
  select * into plan from lit_private.billing_plans where id=p_plan and enabled for share;
  if not found or p_version is distinct from plan.version then raise sqlstate 'PT409'; end if;
  select amount into strict price from lit_private.billing_prices where (billing_prices.plan,version)=(p_plan,p_version);
  insert into lit_private.premium_payments(id,user_id,mode,provider,amount,plan,price_version,months,terms_version,attempted_at)
    values(p_order,p_user,p_mode,'prodamus',price,p_plan,p_version,plan.months,p_terms,now());
  return jsonb_build_object('dispatch',true,'amount',price,'months',plan.months);
end
$$;

create function lit_private.prodamus_link(p_order uuid,p_mode text,p_url text)
returns text language sql security definer set search_path=''
as $$
  update lit_private.premium_payments set checkout_url=p_url
    where id=p_order and provider='prodamus' and mode=p_mode and status='pending' and checkout_url is null
    returning checkout_url
$$;

create function lit_private.prodamus_settle(p_order uuid,p_mode text,p_reference text,p_amount integer,p_status text)
returns void language plpgsql security definer set search_path='' set timezone='UTC'
as $$
declare
  payment lit_private.premium_payments;
  start_at timestamptz;
  end_at timestamptz;
begin
  select * into payment from lit_private.premium_payments where id=p_order and mode=p_mode and provider='prodamus';
  if not found then raise no_data_found; end if;
  perform lit_private.billing_lock(payment.user_id);
  select * into strict payment from lit_private.premium_payments where id=p_order for update;
  if payment.amount is distinct from p_amount or p_reference is null or p_reference !~ '^[0-9]{1,30}$'
    or p_status is null or p_status not in ('success','order_canceled','order_denied')
    or (payment.provider_payment_id is not null and payment.provider_payment_id<>'prodamus:'||p_reference)
    then raise invalid_parameter_value; end if;
  if payment.status='paid' then return; end if;
  if p_status<>'success' then
    update lit_private.premium_payments set status='cancelled',provider_payment_id='prodamus:'||p_reference,
      settled_at=now(),checkout_url=null where id=p_order and status='pending';
    return;
  end if;
  -- A signed success for an earlier abandoned order may arrive after an interruption.
  if p_mode='live' then
    select paid_until into start_at from lit_private.premium_paid where user_id=payment.user_id;
  end if;
  start_at:=greatest(now(),start_at);
  end_at:=lit_private.billing_period_end(start_at,payment.months);
  if p_mode='live' then
    insert into lit_private.premium_paid values(payment.user_id,end_at)
      on conflict(user_id) do update set paid_until=excluded.paid_until;
  end if;
  update lit_private.premium_payments set status='paid',provider_payment_id='prodamus:'||p_reference,
    period_start=start_at,period_end=end_at,settled_at=now(),checkout_url=null where id=p_order;
  perform lit_private.billing_notice(payment.user_id,p_order||':paid',
    case when p_mode='test' then 'Prodamus подтвердил тестовую оплату' else 'Premium оплачен' end);
end
$$;

revoke all on function public.lit_subscription(text,jsonb),lit_private.prodamus_runtime(text,text),
  lit_private.prodamus_checkout(uuid,uuid,text,integer,text,text,boolean),
  lit_private.prodamus_link(uuid,text,text),lit_private.prodamus_settle(uuid,text,text,integer,text)
  from public,anon,authenticated;
grant execute on function public.lit_subscription(text,jsonb) to authenticated;
do $$begin
  if to_regrole('lit_billing_service') is not null then
    grant execute on function lit_private.prodamus_runtime(text,text),
      lit_private.prodamus_checkout(uuid,uuid,text,integer,text,text,boolean),
      lit_private.prodamus_link(uuid,text,text),lit_private.prodamus_settle(uuid,text,text,integer,text)
      to lit_billing_service;
    revoke execute on function lit_private.yk_checkout(uuid,uuid,text,integer,text,boolean,text),
      lit_private.yk_dispatch(uuid,text,text),lit_private.yk_queue(text),
      lit_private.yk_runtime(text,boolean,boolean,text),
      lit_private.yk_release_runtime(text,boolean,boolean,text,text) from lit_billing_service;
  end if;
end$$;
notify pgrst,'reload schema';
commit;
