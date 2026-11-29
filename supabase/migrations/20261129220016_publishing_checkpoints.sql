begin;

create table public.lit_studio_checkpoints (
  id uuid primary key,
  draft_id uuid not null references public.lit_studio_drafts(id) on delete restrict,
  author_id uuid not null references public.lit_profiles(id) on delete restrict,
  revision bigint not null check (revision > 0),
  name text not null check (char_length(name) between 1 and 120),
  comment text not null default '' check (char_length(comment) <= 1200),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_at timestamptz not null default now()
);
create index lit_studio_checkpoints_author_draft_idx on public.lit_studio_checkpoints(author_id,draft_id,created_at desc);
alter table public.lit_studio_checkpoints enable row level security;
revoke all on table public.lit_studio_checkpoints from public, anon, authenticated;
grant select on table public.lit_studio_checkpoints to authenticated;
create policy studio_checkpoint_owner on public.lit_studio_checkpoints for select to authenticated
  using (author_id=(select auth.uid()));

create function lit_private.create_studio_checkpoint(p_draft uuid,p_revision bigint,p_id uuid,p_name text,p_comment text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  draft public.lit_studio_drafts;
  prior public.lit_studio_checkpoints;
  entry_name text := btrim(coalesce(p_name,''));
  entry_comment text := coalesce(p_comment,'');
begin
  if actor is null or not lit_private.is_verified_author() then
    raise exception 'Verified author required' using errcode = '42501';
  end if;
  if p_draft is null or p_id is null or p_revision is null or p_revision < 1
    or char_length(entry_name) not between 1 and 120 or char_length(entry_comment) > 1200 then
    raise exception 'Invalid Studio checkpoint' using errcode = '22023';
  end if;
  select * into draft from public.lit_studio_drafts where id=p_draft and author_id=actor for share;
  if not found then raise exception 'Draft unavailable' using errcode = '42501'; end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('studio-checkpoint:' || p_id::text,0));
  select * into prior from public.lit_studio_checkpoints where id=p_id;
  if found then
    if (prior.draft_id,prior.author_id,prior.revision,prior.name,prior.comment) is distinct from
       (p_draft,actor,p_revision,entry_name,entry_comment) then
      raise exception 'Checkpoint unavailable' using errcode = '42501';
    end if;
  else
    if draft.revision <> p_revision then
      raise sqlstate 'PT409' using message = 'Studio draft revision conflict';
    end if;
    insert into public.lit_studio_checkpoints (id,draft_id,author_id,revision,name,comment,snapshot)
    values (p_id,p_draft,actor,p_revision,entry_name,entry_comment,draft.snapshot) returning * into prior;
  end if;
  return jsonb_build_object('id',prior.id,'revision',prior.revision,'created_at',prior.created_at);
end;
$$;
revoke all on function lit_private.create_studio_checkpoint(uuid,bigint,uuid,text,text) from public,anon,authenticated;
grant execute on function lit_private.create_studio_checkpoint(uuid,bigint,uuid,text,text) to authenticated;

create function public.lit_create_studio_checkpoint(p_draft uuid,p_revision bigint,p_id uuid,p_name text,p_comment text)
returns jsonb language sql security invoker set search_path = ''
as $$ select lit_private.create_studio_checkpoint(p_draft,p_revision,p_id,p_name,p_comment); $$;
revoke all on function public.lit_create_studio_checkpoint(uuid,bigint,uuid,text,text) from public,anon,authenticated;
grant execute on function public.lit_create_studio_checkpoint(uuid,bigint,uuid,text,text) to authenticated;

create or replace function lit_private.check_review_target()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare author uuid; work_status text; open boolean; published timestamptz; full_review_closed boolean;
begin
  if tg_op = 'UPDATE' then
    if (old.reviewer_id,old.work_id,old.version_id,old.scope) is distinct from
       (new.reviewer_id,new.work_id,new.version_id,new.scope) then
      raise exception 'Review target is immutable' using errcode = '42501';
    end if;
  end if;
  select v.evaluation_open, v.published_at, w.author_id, w.status, v.content#>>'{publication,reviews}' = 'closed'
    into open, published, author, work_status, full_review_closed
    from public.lit_work_versions v join public.lit_works w on w.id = v.work_id
    where v.id = new.version_id and w.id = new.work_id for share of v;
  if not found or new.reviewer_id = author or
     (new.scope = 'evaluation' and (open is not true or work_status is null or work_status not in ('draft','published'))) or
     (new.scope = 'full' and (published is null or work_status <> 'published' or full_review_closed is true)) or
     new.scope is null or new.scope not in ('full','evaluation') then
    raise exception 'This version is closed for reviews' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function lit_private.check_review_target() from public;

commit;
