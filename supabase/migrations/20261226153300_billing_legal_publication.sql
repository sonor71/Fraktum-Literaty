begin;

-- Keep the site's approved revision and the revision used in billing consent in sync.
create function lit_private.yk_release_runtime(
  p_mode text,p_ready boolean,p_recurring boolean,p_error text,p_public_terms text
) returns boolean language plpgsql security definer set search_path=''
as $$
declare
  billing lit_private.billing_settings;
begin
  if p_mode not in ('test','live') then return false; end if;
  select * into billing from lit_private.billing_settings for update;
  if billing.checkout_mode is distinct from p_mode then return false; end if;
  if p_mode='live' and (p_public_terms is null or p_public_terms is distinct from billing.terms_version) then
    update lit_private.billing_settings
      set worker_at=now(),worker_mode=p_mode,worker_error='approved_terms',provider_ready=false,recurring_ready=false;
    return false;
  end if;
  return lit_private.yk_runtime(p_mode,p_ready,p_recurring,p_error);
end
$$;

revoke all on function lit_private.yk_release_runtime(text,boolean,boolean,text,text) from public,anon,authenticated;
do $$begin
  if to_regrole('lit_billing_service') is not null then
    grant execute on function lit_private.yk_release_runtime(text,boolean,boolean,text,text) to lit_billing_service;
  end if;
end$$;

commit;
