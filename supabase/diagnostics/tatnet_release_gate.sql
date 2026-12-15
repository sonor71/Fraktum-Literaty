-- psql -v installed=false before installation, installed=true after it.
begin read only;
select set_config('literary.tatnet_installed', :'installed', true) is not null as gate;
do $$
declare
  installed boolean:=current_setting('literary.tatnet_installed')::boolean;
  signature text;
  relation text;
begin
  foreach signature in array array['public.lit_replace_my_profile_details(jsonb,jsonb,bigint[],bigint[],bigint[],bigint[])',
    'public.lit_save_studio_draft(uuid,bigint,uuid,jsonb,text,jsonb)'] loop
    if to_regprocedure(signature) is null then raise exception 'Missing prerequisite %',signature; end if;
  end loop;
  foreach relation in array array['lit_communities','lit_community_members'] loop
    if exists(select from unnest(array['anon','authenticated']) r(role_name)
      where has_any_column_privilege(r.role_name,'public.'||relation,'select,insert,update')
      or has_table_privilege(r.role_name,'public.'||relation,'delete'))
      then raise exception 'Unexpected direct Data API access to %',relation; end if;
  end loop;
  if (select count(*) from storage.buckets where id in
    ('lit-avatars','lit-profile-banners','lit-work-assets','lit-post-media','lit-message-media','lit-community-media'))<>6
    or exists(select from storage.buckets where id in ('lit-work-assets','lit-post-media') and public)
    then raise exception 'Check Literary Storage buckets and privacy before release'; end if;
  if installed then
    foreach signature in array array['public.lit_save_my_profile(jsonb,jsonb)','public.lit_commit_feed_post(uuid,text,jsonb)'] loop
      if to_regprocedure(signature) is null or not has_function_privilege('authenticated',signature,'execute')
        or has_function_privilege('anon',signature,'execute') then raise exception 'Invalid release RPC ACL for %',signature; end if;
    end loop;
    if exists(select from pg_policies where schemaname='public' and (tablename,policyname) in
      (('lit_communities','lit_communities_public_read'),('lit_community_members','lit_members_manage')))
      then raise exception 'Dormant community policies remain installed'; end if;
  end if;
end
$$;
rollback;
