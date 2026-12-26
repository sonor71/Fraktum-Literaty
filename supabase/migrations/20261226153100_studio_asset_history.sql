begin;

-- The caller can only inspect a draft and editions visible under existing RLS.
create function public.lit_studio_asset_in_history(p_draft uuid,p_path text)
returns boolean language sql stable security invoker set search_path=''
as $$
  with draft as (
    select d.work_id,d.fragment_id,d.id from public.lit_studio_drafts d
    where d.id=p_draft and d.author_id=(select auth.uid())
      and split_part(p_path,'/',1)=d.author_id::text
  ), editions as (
    select c.snapshot as content from public.lit_studio_checkpoints c join draft d on c.draft_id=d.id
    union all
    select v.content from public.lit_work_versions v join draft d on v.work_id=d.work_id
    union all
    select f.content from public.lit_fragments f join draft d on f.id=d.fragment_id
  )
  select exists (
    select from editions e
    where jsonb_path_exists(e.content,
      'lax $.** ? (@.assetPath == $path || @.storagePath == $path || @.image == $url || @.src == $url || @.url == $url || @.cover == $url)',
      jsonb_build_object('path',p_path,'url','/__lit_work_asset__/'||p_path))
  );
$$;

revoke all on function public.lit_studio_asset_in_history(uuid,text) from public,anon;
grant execute on function public.lit_studio_asset_in_history(uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
