begin;

alter table public.lit_reports enable row level security;
alter table public.lit_reports drop constraint if exists lit_reports_status_check;
alter table public.lit_reports add constraint lit_reports_status_check
  check(status in ('open','assigned','reviewing','waiting','resolved','dismissed','appealed'));
alter table public.lit_reports
  add column assigned_to uuid references public.lit_profiles(id),
  add column priority text not null default 'normal' check(priority in ('low','normal','high','urgent')),
  add column original_url text,
  add column disputed_url text,
  add column standing text;
create index lit_admin_reports_queue_idx on public.lit_reports(status,created_at desc,id);
create index lit_admin_reports_target_idx on public.lit_reports(target_type,target_id,created_at desc);
create policy administration_report_read on public.lit_reports as restrictive for select to anon,authenticated
  using(reporter_id=(select auth.uid()));
create policy administration_report_direct_insert on public.lit_reports as restrictive for insert to anon,authenticated with check(false);
create policy administration_report_direct_update on public.lit_reports as restrictive for update to anon,authenticated using(false) with check(false);
create policy administration_report_direct_delete on public.lit_reports as restrictive for delete to anon,authenticated using(false);

alter table public.lit_author_verification_requests enable row level security;
alter table public.lit_author_verification_requests drop constraint if exists lit_author_verification_requests_status_check;
alter table public.lit_author_verification_requests add constraint lit_author_verification_requests_status_check
  check(status in ('pending','reviewing','more_information','approved','rejected','withdrawn'));
alter table public.lit_author_verification_requests
  add column assigned_to uuid references public.lit_profiles(id),add column links text[] not null default '{}',
  add column review_note text;
create index lit_admin_verification_queue_idx on public.lit_author_verification_requests(status,created_at desc,id);
create policy administration_author_read on public.lit_author_verification_requests as restrictive for select to anon,authenticated using(user_id=(select auth.uid()));
create policy administration_author_direct_insert on public.lit_author_verification_requests as restrictive for insert to anon,authenticated with check(false);
create policy administration_author_direct_update on public.lit_author_verification_requests as restrictive for update to anon,authenticated using(false) with check(false);
create policy administration_author_direct_delete on public.lit_author_verification_requests as restrictive for delete to anon,authenticated using(false);

create table lit_private.admin_case_notes (
  id bigint generated always as identity primary key,
  report_id uuid not null references public.lit_reports(id),
  actor_id uuid not null,
  body text not null check(length(body) between 2 and 3000),
  created_at timestamptz not null default now()
);
create index admin_case_notes_report_idx on lit_private.admin_case_notes(report_id,id);
create table lit_private.admin_evidence (
  report_id uuid primary key references public.lit_reports(id),
  snapshot text not null check(length(snapshot)<=2000),
  expires_at timestamptz not null default now()+interval '30 days'
);
create table lit_private.admin_appeals (
  id uuid primary key,
  actor_id uuid not null references public.lit_profiles(id),
  sanction_id uuid not null references lit_private.admin_sanctions(id),
  body text not null check(length(body) between 3 and 6000),
  status text not null default 'pending' check(status in ('pending','upheld','reduced','cancelled','reopened')),
  resolved_by uuid,
  reason text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique(actor_id,sanction_id)
);
create index admin_appeals_queue_idx on lit_private.admin_appeals(status,created_at desc,id);

create table lit_private.support_tickets (
  id uuid primary key,
  number bigint generated always as identity unique,
  owner_id uuid not null references public.lit_profiles(id),
  category text not null check(category in ('technical','account','authorship','work','community','bot','complaint','suggestion','other','data_copy','account_deletion')),
  subject text not null check(length(subject) between 3 and 140),
  status text not null default 'open' check(status in ('open','waiting','closed')),
  assignee uuid references public.lit_profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index support_tickets_owner_idx on lit_private.support_tickets(owner_id,updated_at desc,id);
create index support_tickets_queue_idx on lit_private.support_tickets(status,updated_at desc,id);
create table lit_private.support_replies (
  id uuid primary key,
  ticket_id uuid not null references lit_private.support_tickets(id),
  actor_id uuid not null,
  staff boolean not null default false,
  body text not null check(length(body) between 3 and 6000),
  created_at timestamptz not null default now()
);
create index support_replies_ticket_idx on lit_private.support_replies(ticket_id,created_at,id);
create table lit_private.admin_announcements (
  id uuid primary key,
  author_id uuid not null,
  kind text not null check(kind in ('news','update','maintenance','warning','rules')),
  audience text not null check(audience in ('all','author','reader')),
  title text not null check(length(title) between 3 and 140),
  body text not null check(length(body) between 3 and 2800),
  pinned boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz,
  withdrawn_at timestamptz,
  check(ends_at is null or ends_at>starts_at)
);

do $$
declare rel text;
begin
  foreach rel in array array['admin_case_notes','admin_evidence','admin_appeals','support_tickets','support_replies','admin_announcements'] loop
    execute format('alter table lit_private.%I enable row level security',rel);
    execute format('revoke all on lit_private.%I from public,anon,authenticated',rel);
  end loop;
end
$$;

create function lit_private.admin_notify(p_user uuid,p_kind text,p_title text,p_entity text,p_id uuid)
returns void language sql set search_path=''
as $$
  insert into public.lit_notifications(user_id,kind,title,body,entity_type,entity_id) values(p_user,p_kind,p_title,'',p_entity,p_id)
$$;

create function lit_private.admin_can_target(p_actor uuid,p_target uuid)
returns boolean language sql stable set search_path=''
as $$
  select p_actor<>p_target and (not exists(select from lit_private.admin_staff where user_id=p_target) or exists(
    select from lit_private.admin_staff s join lit_private.admin_roles r on r.key=s.role
    join lit_private.admin_staff t on t.user_id=p_target join lit_private.admin_roles x on x.key=t.role
    where s.user_id=p_actor and r.level>x.level))
$$;

create function lit_private.admin_content_owner(p_kind text,p_id uuid)
returns uuid language plpgsql stable set search_path=''
as $$
begin
  case p_kind
    when 'work' then return (select author_id from public.lit_works where id=p_id and status='published');
    when 'version' then return (select w.author_id from public.lit_work_versions v join public.lit_works w on w.id=v.work_id
      where v.id=p_id and v.published_at is not null and w.status='published');
    when 'fragment' then return (select author_id from public.lit_fragments where id=p_id and visibility='public' and published_at is not null);
    when 'post' then return (select author_id from public.lit_posts where id=p_id and visibility='public');
    when 'post_media' then return (select p.author_id from public.lit_post_media m join public.lit_posts p on p.id=m.post_id where m.id=p_id and p.visibility='public');
    when 'comment' then return (select c.author_id from public.lit_comments c where c.id=p_id and
      (exists(select from public.lit_posts p where p.id=c.post_id and p.visibility='public') or
       exists(select from public.lit_works w where w.id=c.work_id and w.status='published')));
    when 'review' then return (select r.reviewer_id from public.lit_reviews r join public.lit_work_versions v on v.id=r.version_id
      join public.lit_works w on w.id=r.work_id where r.id=p_id and r.scope='full' and v.published_at is not null and w.status='published');
    when 'entry' then return (select e.author_id from lit_private.community_entries e join public.lit_communities c on c.id=e.club_id
      where e.id=p_id and c.access='public');
    when 'reply' then return (select r.author_id from lit_private.community_replies r join lit_private.community_entries e on e.id=r.entry_id
      join public.lit_communities c on c.id=e.club_id where r.id=p_id and c.access='public');
    when 'wiki' then return (select v.author_id from lit_private.wiki_articles a join lit_private.wiki_versions v on a.id=v.article_id and a.version=v.version
      join public.lit_communities c on c.id=a.club_id where a.id=p_id and c.access='public');
    when 'community' then return (select owner_id from public.lit_communities where id=p_id);
    else return null;
  end case;
end
$$;

create function lit_private.admin_moderate(p_actor uuid,p_action text,p_data jsonb)
returns void language plpgsql set search_path=''
as $$
declare
  target uuid:=nullif(p_data->>'id','')::uuid;
  target_kind text:=p_data->>'kind';
  mode_value text:=p_data->>'mode';
  reason text:=left(trim(coalesce(p_data->>'reason','')),1600);
  member_id uuid;
  before_mode text;
  previous jsonb;
  next_value jsonb;
begin
  if target is null or length(reason)<2 then raise invalid_parameter_value using message='Укажите объект и основание'; end if;
  if p_action='content.state' then
    if coalesce(target_kind,'') not in ('work','version','fragment','post','post_media','comment','review','entry','reply','wiki')
    then raise invalid_parameter_value; end if;
    member_id:=lit_private.admin_content_owner(target_kind,target);
    if member_id is null or member_id=p_actor then raise insufficient_privilege; end if;
    perform pg_advisory_xact_lock(hashtextextended('literary:moderate:'||target_kind||':'||target::text,0));
    select mode into before_mode from lit_private.admin_content_rules where object_id=target and admin_content_rules.kind=target_kind;
    if mode_value='restore' then
      delete from lit_private.admin_content_rules where object_id=target and admin_content_rules.kind=target_kind;
    elsif mode_value in ('hidden','restricted','changes') then
      insert into lit_private.admin_content_rules(kind,object_id,mode,reason,decided_by)
        values(target_kind,target,mode_value,reason,p_actor)
        on conflict on constraint admin_content_rules_pkey do update set mode=excluded.mode,reason=excluded.reason,decided_by=p_actor,updated_at=now();
    else raise invalid_parameter_value; end if;
    perform lit_private.admin_log(p_actor,p_action,target_kind,target::text,reason,jsonb_build_object('before',before_mode,'after',mode_value));
    if target_kind<>'review' then perform lit_private.admin_notify(member_id,'moderation','Решение по материалу','assistance',target); end if;
  elsif p_action='community.state' then
    select owner_id into member_id from public.lit_communities where id=target for update;
    if not found or member_id=p_actor then raise insufficient_privilege; end if;
    select to_jsonb(c)-'community_id' into previous from lit_private.admin_community_controls c where community_id=target;
    insert into lit_private.admin_community_controls(community_id) values(target) on conflict do nothing;
    if mode_value in ('hidden','restore_card') then
      if mode_value='hidden' then
        insert into lit_private.admin_content_rules(kind,object_id,mode,reason,decided_by)
          values('community',target,'hidden',reason,p_actor)
          on conflict on constraint admin_content_rules_pkey do update set mode='hidden',reason=excluded.reason,decided_by=p_actor,updated_at=now();
      else delete from lit_private.admin_content_rules where admin_content_rules.kind='community' and object_id=target; end if;
    elsif mode_value='remove_badge' then update public.lit_communities set author_space=false where id=target;
    elsif mode_value in ('limit_posts','limit_join','suspended','blocked','restore') then
      update lit_private.admin_community_controls set
        limit_posts=case when mode_value='restore' then false when mode_value='limit_posts' then true else limit_posts end,
        limit_join=case when mode_value='restore' then false when mode_value='limit_join' then true else limit_join end,
        suspended=case when mode_value='restore' then false when mode_value='suspended' then true else suspended end,
        blocked=case when mode_value='restore' then false when mode_value='blocked' then true else blocked end
        where community_id=target;
    else raise invalid_parameter_value; end if;
    select to_jsonb(c)-'community_id' into next_value from lit_private.admin_community_controls c where community_id=target;
    perform lit_private.admin_log(p_actor,p_action,'community',target::text,reason,jsonb_build_object('before',previous,'after',next_value,'mode',mode_value));
    perform lit_private.admin_notify(member_id,'moderation','Решение по объединению','assistance',target);
  elsif p_action='bot.state' then
    select owner_id,moderation_state into member_id,before_mode from lit_private.bot_apps where id=target for update;
    if not found or member_id=p_actor then raise insufficient_privilege; end if;
    if mode_value not in ('pending','approved','rejected','suspended','blocked','private') or mode_value is null then raise invalid_parameter_value; end if;
    if mode_value in ('blocked','suspended') or before_mode='blocked' then perform lit_private.admin_require('bots.review',true); end if;
    update lit_private.bot_apps set moderation_state=mode_value where id=target;
    if mode_value in ('blocked','suspended') then update lit_private.bots set token_hash=null where app_id=target; end if;
    if mode_value in ('rejected','blocked','suspended') then
      insert into lit_private.admin_sanctions(user_id,kind,reason,decided_by,subject_id) values(member_id,'bot_review',reason,p_actor,target);
    end if;
    perform lit_private.admin_log(p_actor,p_action,'bot',target::text,reason,jsonb_build_object('before',before_mode,'after',mode_value));
    perform lit_private.admin_notify(member_id,'moderation','Решение по приложению','assistance',target);
  else raise invalid_parameter_value;
  end if;
end
$$;

create function lit_private.admin_sanction_change(p_actor uuid,p_action text,p_operation uuid,p_data jsonb)
returns void language plpgsql set search_path=''
as $$
declare
  target uuid:=nullif(p_data->>'id','')::uuid;
  report uuid:=nullif(p_data->>'report','')::uuid;
  kind text:=p_data->>'kind';
  reason text:=left(trim(coalesce(p_data->>'reason','')),1600);
  until_date timestamptz:=nullif(p_data->>'expires','')::timestamptz;
  sanction lit_private.admin_sanctions;
begin
  if target is null or length(reason)<2 then raise invalid_parameter_value; end if;
  if p_action='sanction.revoke' then
    select * into sanction from lit_private.admin_sanctions where id=target for update;
    if not found then raise insufficient_privilege; end if;
    if sanction.kind='account' then perform lit_private.admin_require('users.ban',true); end if;
    if not lit_private.admin_can_target(p_actor,sanction.user_id) or sanction.kind in ('verification','bot_review') then raise insufficient_privilege; end if;
    if sanction.revoked_at is not null then return; end if;
    update lit_private.admin_sanctions set revoked_at=now(),revoked_by=p_actor where id=target;
    perform lit_private.admin_log(p_actor,p_action,'user',sanction.user_id::text,reason,
      jsonb_build_object('decision',target,'kind',sanction.kind,'revoked',true));
    perform lit_private.admin_notify(sanction.user_id,'sanction','Ограничение снято','assistance',target);
  else
    if kind='account' then perform lit_private.admin_require('users.ban',true); end if;
    if kind in ('verification','bot_review') then raise invalid_parameter_value; end if;
    if not lit_private.admin_can_target(p_actor,target) or not exists(select from public.lit_profiles where id=target)
    then raise insufficient_privilege; end if;
    if until_date<=now() then raise invalid_parameter_value using message='Срок должен быть в будущем'; end if;
    if report is not null and not exists(select from public.lit_reports r where r.id=report and
      (r.target_type='user' and r.target_id=target::text or r.target_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
        and lit_private.admin_content_owner(r.target_type,r.target_id::uuid)=target))
    then raise insufficient_privilege; end if;
    insert into lit_private.admin_sanctions(id,user_id,kind,reason,decided_by,expires_at,report_id)
      values(p_operation,target,kind,reason,p_actor,until_date,report);
    perform lit_private.admin_log(p_actor,p_action,'user',target::text,reason,jsonb_build_object('decision',p_operation,'kind',kind,'expires',until_date));
    perform lit_private.admin_notify(target,'sanction','Вынесено решение модерации','assistance',p_operation);
  end if;
end
$$;

create function lit_private.admin_case_change(p_actor uuid,p_action text,p_data jsonb)
returns void language plpgsql set search_path=''
as $$
declare
  target uuid:=nullif(p_data->>'id','')::uuid;
  decision text:=p_data->>'status';
  reason_value text:=left(trim(coalesce(p_data->>'reason','')),1600);
  assignee uuid:=coalesce(nullif(p_data->>'assignee','')::uuid,p_actor);
  item public.lit_reports;
  review public.lit_author_verification_requests;
  appeal lit_private.admin_appeals;
  sanction lit_private.admin_sanctions;
  expiry timestamptz:=nullif(p_data->>'expires','')::timestamptz;
begin
  if target is null or length(reason_value)<2 then raise invalid_parameter_value; end if;
  if p_action like 'report.%' then
    select * into item from public.lit_reports where id=target for update;
    if not found or item.reporter_id=p_actor then raise insufficient_privilege; end if;
    if p_action='report.assign' then
      if item.status in ('resolved','dismissed','appealed') or not lit_private.admin_has(assignee,'reports.review') then
        raise insufficient_privilege;
      end if;
      if (assignee<>p_actor or item.assigned_to is not null and item.assigned_to<>p_actor) and not lit_private.admin_has(p_actor,'staff.write') then
        raise insufficient_privilege;
      end if;
      update public.lit_reports set assigned_to=assignee,status='assigned',priority=coalesce(p_data->>'priority',priority) where id=target;
    else
      if item.assigned_to is distinct from p_actor then raise insufficient_privilege; end if;
      if item.status in ('resolved','dismissed','appealed') then raise sqlstate 'PT409' using message='Дело закрыто'; end if;
      if p_action='report.note' then
        insert into lit_private.admin_case_notes(report_id,actor_id,body) values(target,p_actor,reason_value);
      elsif p_action='report.state' then
        if decision is null or decision not in ('reviewing','waiting','resolved','dismissed') then raise invalid_parameter_value; end if;
        update public.lit_reports set status=decision,moderator_id=p_actor,resolved_at=case when decision in ('resolved','dismissed') then now() end where id=target;
        perform lit_private.admin_notify(item.reporter_id,'report','Статус вашей жалобы изменён','assistance',target);
      else raise invalid_parameter_value; end if;
    end if;
    perform lit_private.admin_log(p_actor,p_action,'report',target::text,case when p_action<>'report.note' then reason_value end,
      jsonb_build_object('before',item.status,'after',case when p_action='report.assign' then 'assigned' else decision end));
  elsif p_action like 'author.%' then
    select * into review from public.lit_author_verification_requests where id=target for update;
    if not found or review.user_id=p_actor then raise insufficient_privilege; end if;
    if p_action='author.assign' then
      if review.status not in ('pending','reviewing','more_information') or not lit_private.admin_has(assignee,'authors.review') then raise insufficient_privilege; end if;
      if (assignee<>p_actor or review.assigned_to is not null and review.assigned_to<>p_actor) and not lit_private.admin_has(p_actor,'staff.write')
      then raise insufficient_privilege; end if;
      update public.lit_author_verification_requests set assigned_to=assignee,status='reviewing' where id=target;
    elsif p_action='author.state' then
      if review.assigned_to is distinct from p_actor or review.status not in ('pending','reviewing','more_information') then raise insufficient_privilege; end if;
      if decision is null or decision not in ('more_information','approved','rejected') then raise invalid_parameter_value; end if;
      update public.lit_author_verification_requests set status=decision,reviewed_by=p_actor,reviewed_at=now(),review_note=reason_value where id=target;
      if decision='approved' then update public.lit_profiles set author_verified=true,account_role='author' where id=review.user_id; end if;
      perform lit_private.admin_notify(review.user_id,'author_review','Решение по верификации автора','assistance',target);
    elsif p_action='author.revoke' then
      perform lit_private.admin_require('authors.review',true);
      if review.status<>'approved' or not lit_private.admin_can_target(p_actor,review.user_id) then raise insufficient_privilege; end if;
      update public.lit_profiles set author_verified=false where id=review.user_id;
      update public.lit_author_verification_requests set status='withdrawn',reviewed_at=now(),reviewed_by=p_actor,review_note=reason_value where id=target;
      insert into lit_private.admin_sanctions(user_id,kind,reason,decided_by,subject_id)
        values(review.user_id,'verification',reason_value,p_actor,target);
      perform lit_private.admin_notify(review.user_id,'author_review','Верификация отозвана','assistance',target);
    else raise invalid_parameter_value; end if;
    perform lit_private.admin_log(p_actor,p_action,'author',target::text,reason_value,jsonb_build_object('before',review.status,'after',decision));
  elsif p_action='appeal.state' then
    select * into appeal from lit_private.admin_appeals where id=target for update;
    if not found or appeal.status<>'pending' or appeal.actor_id=p_actor then raise insufficient_privilege; end if;
    select * into sanction from lit_private.admin_sanctions where id=appeal.sanction_id for update;
    if sanction.decided_by=p_actor or not lit_private.admin_can_target(p_actor,sanction.user_id) then
      raise insufficient_privilege using message='Апелляцию должен рассмотреть другой сотрудник';
    end if;
    if sanction.kind='account' then perform lit_private.admin_require('users.ban',true); end if;
    if sanction.kind='verification' then perform lit_private.admin_require('authors.review',true); end if;
    if sanction.kind='bot_review' then perform lit_private.admin_require('bots.review',true); end if;
    if decision='cancelled' then
      update lit_private.admin_sanctions set revoked_at=coalesce(revoked_at,now()),revoked_by=coalesce(revoked_by,p_actor) where id=sanction.id;
      if sanction.kind='verification' and not exists(
        select from lit_private.admin_sanctions recent where recent.kind='verification'
          and recent.user_id=sanction.user_id and recent.revoked_at is null
          and (recent.created_at,recent.id)>(sanction.created_at,sanction.id)
      ) then
        update public.lit_author_verification_requests set status='approved',reviewed_at=now(),reviewed_by=p_actor
          where id=sanction.subject_id and status='withdrawn';
        if found then update public.lit_profiles set author_verified=true,account_role='author' where id=sanction.user_id; end if;
      elsif sanction.kind='bot_review' and not exists(
        select from lit_private.admin_sanctions recent where recent.kind='bot_review'
          and recent.subject_id=sanction.subject_id and recent.revoked_at is null
          and (recent.created_at,recent.id)>(sanction.created_at,sanction.id)
      ) then
        update lit_private.bot_apps set moderation_state='pending'
          where id=sanction.subject_id and owner_id=sanction.user_id and moderation_state in ('rejected','suspended','blocked');
      end if;
    elsif decision='reduced' then
      if sanction.kind in ('verification','bot_review') or expiry is null or expiry<=now() or (sanction.expires_at is not null and expiry>=sanction.expires_at) then raise invalid_parameter_value; end if;
      update lit_private.admin_sanctions set expires_at=expiry where id=sanction.id and revoked_at is null;
    elsif decision='reopened' then
      if sanction.report_id is null then raise invalid_parameter_value; end if;
      update public.lit_reports set status='open',assigned_to=null,moderator_id=null,resolved_at=null where id=sanction.report_id;
    elsif decision is distinct from 'upheld' then raise invalid_parameter_value;
    end if;
    if sanction.report_id is not null and decision<>'reopened' then
      update public.lit_reports set status='resolved',resolved_at=now(),moderator_id=p_actor where id=sanction.report_id and status='appealed';
    end if;
    update lit_private.admin_appeals set status=decision,resolved_by=p_actor,reason=reason_value,resolved_at=now() where id=target;
    perform lit_private.admin_log(p_actor,p_action,'appeal',target::text,reason_value,jsonb_build_object('decision',decision,'sanction',sanction.id));
    perform lit_private.admin_notify(appeal.actor_id,'appeal','Апелляция рассмотрена','assistance',target);
  else raise invalid_parameter_value;
  end if;
end
$$;

create function lit_private.admin_ticket_change(p_actor uuid,p_action text,p_id uuid,p_operation uuid,p_data jsonb,p_staff boolean)
returns void language plpgsql set search_path=''
as $$
declare ticket lit_private.support_tickets; body_value text:=trim(coalesce(p_data->>'body','')); state_value text:=p_data->>'status';
begin
  select * into ticket from lit_private.support_tickets where id=p_id for update;
  if not found or (not p_staff and ticket.owner_id<>p_actor) then raise insufficient_privilege; end if;
  if p_staff and ticket.owner_id=p_actor then raise insufficient_privilege; end if;
  if p_action='support.claim' and p_staff then
    if ticket.status='closed' or (ticket.assignee is not null and ticket.assignee<>p_actor and not lit_private.admin_has(p_actor,'staff.write'))
    then raise insufficient_privilege; end if;
    update lit_private.support_tickets set assignee=p_actor,updated_at=now() where id=p_id;
  elsif p_action='support.reply' then
    if ticket.status='closed' or p_staff and ticket.assignee is distinct from p_actor then raise insufficient_privilege; end if;
    insert into lit_private.support_replies(id,ticket_id,actor_id,staff,body) values(p_operation,p_id,p_actor,p_staff,body_value);
    update lit_private.support_tickets set status=case when p_staff then 'waiting' else 'open' end,updated_at=now() where id=p_id;
    if p_staff then perform lit_private.admin_notify(ticket.owner_id,'support','Новый ответ поддержки','assistance',p_id); end if;
  elsif p_action='support.state' and p_staff and ticket.assignee=p_actor and state_value in ('open','closed') then
    update lit_private.support_tickets set status=state_value,updated_at=now() where id=p_id;
    perform lit_private.admin_notify(ticket.owner_id,'support',case state_value when 'closed' then 'Обращение закрыто' else 'Обращение открыто повторно' end,'assistance',p_id);
  else raise insufficient_privilege;
  end if;
  if p_staff then perform lit_private.admin_log(p_actor,p_action,'support',p_id::text,null,jsonb_build_object('status',state_value)); end if;
end
$$;

create function lit_private.admin_evidence_guard(p_report uuid,p_actor uuid)
returns void language plpgsql set search_path=''
as $$
begin
  if not exists(select from public.lit_reports where id=p_report and assigned_to=p_actor and status in ('assigned','reviewing','waiting')) then
    raise insufficient_privilege using message='Доказательства доступны ответственному сотруднику открытого дела';
  end if;
end
$$;

create function lit_private.admin_write(p_action text,p_operation uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  allowed text;
  actor uuid;
  reason text:=left(trim(coalesce(p_data->>'reason','')),1600);
  target uuid:=case when p_action in ('flag.set','role.create') then null else nullif(p_data->>'id','')::uuid end;
  flag_name text:=p_data->>'key';
  old_value boolean;
  next_enabled boolean:=(p_data->>'enabled')::boolean;
  found_report public.lit_reports;
  hidden_reviewer uuid;
  snapshot text;
begin
  allowed:=case p_action
    when 'role.create' then 'staff.write' when 'staff.assign' then 'staff.write' when 'staff.remove' then 'staff.write'
    when 'sanction.apply' then 'users.restrict' when 'sanction.revoke' then 'users.restrict'
    when 'content.state' then 'content.moderate' when 'community.state' then 'communities.moderate'
    when 'report.assign' then 'reports.review' when 'report.state' then 'reports.review' when 'report.note' then 'reports.review'
    when 'report.evidence' then 'reports.evidence' when 'report.identify' then 'reports.identify'
    when 'author.assign' then 'authors.review' when 'author.state' then 'authors.review' when 'author.revoke' then 'authors.review'
    when 'appeal.state' then 'appeals.review' when 'bot.state' then 'bots.review'
    when 'support.claim' then 'support.review' when 'support.reply' then 'support.review' when 'support.state' then 'support.review'
    when 'flag.set' then 'settings.write' when 'announcement.save' then 'announcements.write' when 'announcement.withdraw' then 'announcements.write'
    end;
  if allowed is null or octet_length(p_data::text)>24000 then raise invalid_parameter_value; end if;
  actor:=lit_private.admin_require(allowed,allowed in ('staff.write','settings.write','reports.identify'));
  if not lit_private.admin_claim(actor,p_operation,p_action,p_data) then return jsonb_build_object('replayed',true); end if;
  perform lit_private.admin_rate(actor,'staff_write',90,interval '1 minute');
  if p_action in ('role.create','staff.assign','staff.remove') then
    perform lit_private.admin_staff_change(actor,p_action,p_data);
  elsif p_action in ('sanction.apply','sanction.revoke') then
    perform lit_private.admin_sanction_change(actor,p_action,p_operation,p_data);
  elsif p_action in ('content.state','community.state','bot.state') then
    perform lit_private.admin_moderate(actor,p_action,p_data);
  elsif p_action in ('report.evidence','report.identify') then
    if length(reason)<2 then raise invalid_parameter_value; end if;
    perform lit_private.admin_evidence_guard(target,actor);
    if p_action='report.evidence' then
      select e.snapshot into snapshot from lit_private.admin_evidence e where report_id=target and expires_at>now();
      perform lit_private.admin_log(actor,p_action,'report',target::text,reason,'{}');
      return jsonb_build_object('snapshot',snapshot);
    end if;
    select * into found_report from public.lit_reports where id=target and target_type='review';
    if not found then raise insufficient_privilege; end if;
    select reviewer_id into hidden_reviewer from public.lit_reviews where id::text=found_report.target_id and anonymous;
    if not found then raise insufficient_privilege; end if;
    perform lit_private.admin_log(actor,p_action,'report',target::text,reason,'{}');
    return jsonb_build_object('reviewer_id',hidden_reviewer);
  elsif p_action like 'report.%' or p_action like 'author.%' or p_action='appeal.state' then
    perform lit_private.admin_case_change(actor,p_action,p_data);
  elsif p_action like 'support.%' then
    perform lit_private.admin_ticket_change(actor,p_action,target,p_operation,p_data,true);
  elsif p_action='flag.set' then
    if length(reason)<2 then raise invalid_parameter_value; end if;
    select f.enabled into old_value from lit_private.admin_flags f where f.key=flag_name for update;
    if not found or next_enabled is null then raise invalid_parameter_value; end if;
    update lit_private.admin_flags set enabled=next_enabled where key=flag_name;
    perform lit_private.admin_log(actor,p_action,'flag',flag_name,reason,jsonb_build_object('before',old_value,'after',next_enabled));
  elsif p_action in ('announcement.save','announcement.withdraw') then
    if length(reason)<2 then raise invalid_parameter_value; end if;
    if p_action='announcement.withdraw' then
      update lit_private.admin_announcements set withdrawn_at=coalesce(withdrawn_at,now()) where id=target;
      if not found then raise insufficient_privilege; end if;
    else
      target:=coalesce(target,p_operation);
      insert into lit_private.admin_announcements(id,author_id,kind,audience,title,body,pinned,starts_at,ends_at)
        values(target,actor,p_data->>'kind',p_data->>'audience',trim(p_data->>'title'),trim(p_data->>'body'),
          coalesce((p_data->>'pinned')::boolean,false),coalesce(nullif(p_data->>'starts','')::timestamptz,now()),nullif(p_data->>'ends','')::timestamptz)
        on conflict(id) do update set kind=excluded.kind,audience=excluded.audience,title=excluded.title,body=excluded.body,
          pinned=excluded.pinned,starts_at=excluded.starts_at,ends_at=excluded.ends_at;
    end if;
    perform lit_private.admin_log(actor,p_action,'announcement',target::text,reason,'{}');
  end if;
  return jsonb_build_object('id',coalesce(target,p_operation),'ok',true);
end
$$;

create function lit_private.admin_directory(p_section text)
returns table(id uuid,label text,detail text,status text,created timestamptz,kind text,owner_id uuid,quantity bigint)
language plpgsql stable set search_path=''
as $$
begin
  case p_section
    when 'users' then return query select p.id,coalesce(nullif(p.nickname,''),p.username),concat_ws(' ',p.username,p.first_name,p.last_name),
      case when p.author_verified and p.account_role='author' then 'author' else 'reader' end,p.created_at,'user'::text,p.id,null::bigint from public.lit_profiles p;
    when 'works' then
      return query select w.id,w.title,w.summary,coalesce(r.mode,w.status),w.published_at,'work'::text,w.author_id,null::bigint
        from public.lit_works w left join lit_private.admin_content_rules r on r.kind='work' and r.object_id=w.id
        where w.status='published'
      union all select f.id,f.title,'Самостоятельный отрывок',coalesce(r.mode,f.visibility),f.published_at,'fragment',f.author_id,null::bigint
        from public.lit_fragments f left join lit_private.admin_content_rules r on r.kind='fragment' and r.object_id=f.id
        where f.visibility='public' and f.published_at is not null
      union all select v.id,v.title,'Редакция '||v.version_no,coalesce(r.mode,'published'),v.published_at,'version',w.author_id,null::bigint
        from public.lit_work_versions v join public.lit_works w on w.id=v.work_id
        left join lit_private.admin_content_rules r on r.kind='version' and r.object_id=v.id
        where v.published_at is not null and w.status='published';
    when 'posts' then
      return query select p.id,left(p.body,110),'Публикация',coalesce(r.mode,p.visibility),p.created_at,'post'::text,p.author_id,null::bigint
        from public.lit_posts p left join lit_private.admin_content_rules r on r.kind='post' and r.object_id=p.id
        where p.visibility='public'
      union all select c.id,left(c.body,110),'Комментарий',coalesce(r.mode,'public'),c.created_at,'comment',c.author_id,null::bigint
        from public.lit_comments c left join lit_private.admin_content_rules r on r.kind='comment' and r.object_id=c.id
        where exists(select from public.lit_posts p where p.id=c.post_id and p.visibility='public')
          or exists(select from public.lit_works w where w.id=c.work_id and w.status='published')
      union all select e.id,left(coalesce(nullif(e.title,''),e.body),110),c.name,coalesce(r.mode,'public'),e.created_at,'entry',e.author_id,null::bigint
        from lit_private.community_entries e join public.lit_communities c on c.id=e.club_id
        left join lit_private.admin_content_rules r on r.kind='entry' and r.object_id=e.id where c.access='public'
      union all select x.id,left(x.body,110),'Ответ в обсуждении',coalesce(r.mode,'public'),x.created_at,'reply',x.author_id,null::bigint
        from lit_private.community_replies x join lit_private.community_entries e on e.id=x.entry_id join public.lit_communities c on c.id=e.club_id
        left join lit_private.admin_content_rules r on r.kind='reply' and r.object_id=x.id where c.access='public'
      union all select m.id,coalesce(m.alt_text,'Вложение'),'Вложение публикации',coalesce(r.mode,'public'),m.created_at,'post_media',p.author_id,null::bigint
        from public.lit_post_media m join public.lit_posts p on p.id=m.post_id
        left join lit_private.admin_content_rules r on r.kind='post_media' and r.object_id=m.id where p.visibility='public';
    when 'reviews' then
      return query select r.id,left(r.body,110),case when r.anonymous then 'Анонимная рецензия' else 'Рецензия' end,
        coalesce(rule.mode,'public'),r.created_at,'review'::text,case when not r.anonymous then r.reviewer_id end,null::bigint
        from public.lit_reviews r join public.lit_work_versions v on v.id=r.version_id join public.lit_works w on w.id=r.work_id
        left join lit_private.admin_content_rules rule on rule.kind='review' and rule.object_id=r.id
        where w.status='published' and r.scope='full' and v.published_at is not null;
    when 'wiki' then
      return query select a.id,v.title,c.name,coalesce(r.mode,'published'),a.updated_at,'wiki'::text,v.author_id,null::bigint
        from lit_private.wiki_articles a join lit_private.wiki_versions v on v.article_id=a.id and v.version=a.version
        join public.lit_communities c on c.id=a.club_id
        left join lit_private.admin_content_rules r on r.kind='wiki' and r.object_id=a.id where c.access='public';
    when 'bots' then
      return query select a.id,a.name,a.description,a.moderation_state,a.created_at,'bot'::text,a.owner_id,
        (select count(*) from lit_private.bot_installations i join lit_private.bots b on b.id=i.bot_id where b.app_id=a.id)
        from lit_private.bot_apps a;
    when 'reports' then
      return query select r.id,r.reason,r.target_type,r.status,r.created_at,'report'::text,r.assigned_to,null::bigint from public.lit_reports r;
    when 'authors' then
      return query select a.id,coalesce(p.nickname,p.username),p.username,a.status,a.created_at,'author'::text,a.assigned_to,null::bigint
        from public.lit_author_verification_requests a join public.lit_profiles p on p.id=a.user_id;
    when 'appeals' then
      return query select a.id,'Апелляция',s.kind,a.status,a.created_at,'appeal'::text,a.resolved_by,null::bigint
        from lit_private.admin_appeals a join lit_private.admin_sanctions s on s.id=a.sanction_id;
    when 'support' then
      return query select t.id,'Обращение №'||t.number,t.category,t.status,t.updated_at,'support'::text,t.assignee,null::bigint from lit_private.support_tickets t;
    when 'staff' then
      return query select s.user_id,coalesce(p.nickname,p.username),r.label,s.role,s.assigned_at,'staff'::text,s.user_id,null::bigint
        from lit_private.admin_staff s join public.lit_profiles p on p.id=s.user_id join lit_private.admin_roles r on r.key=s.role;
    else
      return query select c.id,c.name,case when lit_private.verified_space(c.owner_id,c.author_space) then 'Авторское' else 'Пользовательское' end,
        case when coalesce(x.blocked,false) then 'blocked' when coalesce(x.suspended,false) then 'suspended'
          when c.archived_at is not null then 'archived' else coalesce(rule.mode,'active') end,c.created_at,'community'::text,c.owner_id,
        (select count(*) from public.lit_community_members m where m.community_id=c.id and m.status='active')
      from public.lit_communities c left join lit_private.admin_community_controls x on x.community_id=c.id
      left join lit_private.admin_content_rules rule on rule.kind='community' and rule.object_id=c.id
      where c.space_format=case p_section when 'floods' then 'flood' when 'fandoms' then 'fandom' else 'community' end;
  end case;
end
$$;

create function lit_private.admin_read(p_section text,p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  allowed text;
  actor uuid;
  target uuid:=nullif(p_data->>'id','')::uuid;
  query text:=lower(left(trim(coalesce(p_data->>'query','')),140));
  status_value text:=nullif(p_data->>'status','');
  kind_value text:=nullif(p_data->>'kind','');
  owner_value uuid:=nullif(p_data->>'owner','')::uuid;
  minimum int:=nullif(p_data->>'min','')::int;
  older boolean:=p_data->>'sort'='older';
  less int:=least(31,greatest(1,coalesce((p_data->>'limit')::int,25)));
  skip int:=least(100000,greatest(0,coalesce((p_data->>'offset')::int,0)));
  days int:=least(366,greatest(1,coalesce((p_data->>'days')::int,30)));
  grain text:=p_data->>'grain';
  answer jsonb;
  found_report public.lit_reports;
begin
  allowed:=case p_section when 'overview' then 'overview.read' when 'users' then 'users.read' when 'authors' then 'authors.review'
    when 'works' then 'content.read' when 'posts' then 'content.read' when 'reviews' then 'content.read' when 'wiki' then 'content.read'
    when 'communities' then 'communities.read' when 'floods' then 'communities.read' when 'fandoms' then 'communities.read'
    when 'bots' then 'bots.review' when 'reports' then 'reports.read' when 'appeals' then 'appeals.review' when 'support' then 'support.review'
    when 'staff' then 'staff.read' when 'audit' then 'audit.read' when 'security' then 'audit.read'
    when 'settings' then 'settings.write' when 'announcements' then 'announcements.write' end;
  if allowed is null then raise invalid_parameter_value; end if;
  actor:=lit_private.admin_require(allowed);
  if p_section='overview' then
    grain:=case grain when 'week' then 'week' when 'month' then 'month' else 'day' end;
    return jsonb_build_object('users',(select count(*) from public.lit_profiles),
      'new_users',(select count(*) from public.lit_profiles p where p.created_at>=now()-make_interval(days=>days)),
      'active_users',null,'readers',(select count(*) from public.lit_profiles where not coalesce(author_verified and account_role='author',false)),
      'authors',(select count(*) from public.lit_profiles where author_verified and account_role='author'),
      'works',(select count(*) from public.lit_works where status='published'),'posts',(select count(*) from public.lit_posts where visibility='public'),
      'reviews',(select count(*) from public.lit_reviews),'communities',(select count(*) from public.lit_communities where space_format='community'),
      'floods',(select count(*) from public.lit_communities where space_format='flood'),'fandoms',(select count(*) from public.lit_communities where space_format='fandom'),
      'bots',(select count(*) from lit_private.bots),'reports',(select count(*) from public.lit_reports where status not in ('resolved','dismissed')),
      'appeals',(select count(*) from lit_private.admin_appeals where status='pending'),
      'verification',(select count(*) from public.lit_author_verification_requests where status in ('pending','reviewing','more_information')),
      'support',(select count(*) from lit_private.support_tickets where status<>'closed'),
      'registrations',(select coalesce(jsonb_agg(to_jsonb(t) order by at),'[]') from (
        select date_trunc(grain,p.created_at at time zone 'UTC') as at,count(*) as count from public.lit_profiles p
        where p.created_at>=now()-make_interval(days=>days) group by 1) t));
  elsif p_section in ('audit','security') then
    select coalesce(jsonb_agg(to_jsonb(page) order by id desc),'[]') into answer from (
      select id,actor_id,action,target_type,target_id,reason,changes,created_at from lit_private.admin_audit a
      where (p_section<>'security' or (action like 'sanction.%' or action like 'staff.%' or action like 'report.evidence%' or action='report.identify'))
        and (query='' or strpos(lower(concat_ws(' ',a.action,a.actor_id,a.target_id,a.target_type)),query)>0)
        and (kind_value is null or a.target_type=kind_value)
      order by id desc limit less offset skip) page;
    return jsonb_build_object('rows',answer);
  elsif p_section='settings' then
    return jsonb_build_object('rows',(select jsonb_agg(to_jsonb(f) order by key) from lit_private.admin_flags f));
  elsif p_section='announcements' then
    return jsonb_build_object('rows',(select coalesce(jsonb_agg(to_jsonb(page) order by starts_at desc),'[]') from (
      select * from lit_private.admin_announcements order by starts_at desc,id limit less offset skip) page));
  elsif p_section='staff' and p_data->>'meta'='true' then
    return jsonb_build_object('roles',(select jsonb_agg(to_jsonb(r) order by level desc,key) from lit_private.admin_roles r),
      'permissions',(select jsonb_agg(key order by key) from lit_private.admin_permissions));
  end if;
  if target is not null then
    if p_section='users' then
      return (select jsonb_build_object('id',p.id,'label',coalesce(p.nickname,p.username),'username',p.username,'bio',p.bio,
        'registered',p.created_at,'author_verified',p.author_verified,'account_role',p.account_role,
        'works',(select coalesce(jsonb_agg(to_jsonb(w)),'[]') from (select id,title,published_at from public.lit_works where author_id=p.id and status='published' order by published_at desc limit 15) w),
        'posts',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from (select id,left(body,120) as body,created_at from public.lit_posts where author_id=p.id and visibility='public' order by created_at desc limit 15) m),
        'sanctions',(select coalesce(jsonb_agg(to_jsonb(s) order by created_at desc),'[]') from
          (select id,kind,reason,created_at,expires_at,revoked_at,decided_by from lit_private.admin_sanctions where user_id=p.id order by created_at desc limit 50) s),
        'reports',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from (select id,status,created_at from public.lit_reports
          where target_type='user' and target_id=p.id::text order by created_at desc limit 20) r),
        'history',(select coalesce(jsonb_agg(to_jsonb(a) order by id desc),'[]') from (select id,action,created_at from lit_private.admin_audit
          where target_type in ('user','staff') and target_id=p.id::text order by id desc limit 25) a)) from public.lit_profiles p where p.id=target);
    elsif p_section='reports' then
      select * into found_report from public.lit_reports where id=target;
      if not found then return null; end if;
      return jsonb_build_object('id',target,'status',found_report.status,'target_type',found_report.target_type,'target_id',found_report.target_id,
        'reason',found_report.reason,'priority',found_report.priority,'assigned_to',found_report.assigned_to,'created',found_report.created_at,
        'details',case when found_report.assigned_to=actor then found_report.details end,
        'original_url',case when found_report.assigned_to=actor then found_report.original_url end,
        'disputed_url',case when found_report.assigned_to=actor then found_report.disputed_url end,
        'standing',case when found_report.assigned_to=actor then found_report.standing end,
        'notes',case when found_report.assigned_to=actor then (select coalesce(jsonb_agg(to_jsonb(n) order by id desc),'[]')
          from (select id,body,created_at from lit_private.admin_case_notes where report_id=target order by id desc limit 25) n) else '[]'::jsonb end);
    elsif p_section='authors' then
      return (select to_jsonb(v)-'reviewed_by' from public.lit_author_verification_requests v where id=target);
    elsif p_section='appeals' then
      return (select to_jsonb(a)||jsonb_build_object('original_reason',s.reason,'sanction_kind',s.kind,'expires',s.expires_at,'decided_by',s.decided_by)
        from lit_private.admin_appeals a join lit_private.admin_sanctions s on s.id=a.sanction_id where a.id=target);
    elsif p_section='support' then
      return (select to_jsonb(t)||jsonb_build_object('messages',case when t.assignee=actor then
        (select coalesce(jsonb_agg(to_jsonb(m) order by created_at,id),'[]') from (
          select id,staff,body,created_at from lit_private.support_replies where ticket_id=t.id order by created_at desc,id limit 100) m)
        else '[]'::jsonb end) from lit_private.support_tickets t where t.id=target);
    elsif p_section='bots' then
      return (select jsonb_build_object('id',a.id,'label',a.name,'description',a.description,'status',a.moderation_state,'owner_id',a.owner_id,
        'scopes',(select coalesce(jsonb_agg(distinct scope),'[]') from lit_private.bot_installations i
          join lit_private.bots b on b.id=i.bot_id cross join lateral unnest(i.scopes) scope where b.app_id=a.id))
        from lit_private.bot_apps a where a.id=target);
    else return (select to_jsonb(t) from lit_private.admin_directory(p_section) t where t.id=target);
    end if;
  end if;
  select coalesce(jsonb_agg(to_jsonb(page)-'ordinal' order by ordinal),'[]') into answer from (
    select t.*,row_number() over(order by case when older then t.created end asc nulls last,
      case when not coalesce(older,false) then t.created end desc nulls last,t.id) as ordinal
    from lit_private.admin_directory(p_section) t where
      (query='' or strpos(lower(concat_ws(' ',t.label,t.detail,t.id,t.owner_id)),query)>0)
      and (status_value is null or t.status=status_value) and (kind_value is null or t.kind=kind_value)
      and (owner_value is null or t.owner_id=owner_value) and (minimum is null or t.quantity>=minimum)
    order by ordinal limit less offset skip
  ) page;
  return jsonb_build_object('rows',answer);
end
$$;

create function lit_private.account_report(p_actor uuid,p_operation uuid,p_data jsonb)
returns void language plpgsql set search_path=''
as $$
declare
  target uuid:=nullif(p_data->>'id','')::uuid;
  target_kind text:=p_data->>'kind';
  category text:=p_data->>'category';
  detail text:=trim(coalesce(p_data->>'details',''));
  original text:=nullif(trim(p_data->>'original_url'),'');
  disputed text:=nullif(trim(p_data->>'disputed_url'),'');
  standing_value text:=nullif(trim(p_data->>'standing'),'');
  snapshot text;
  allowed boolean:=false;
begin
  if target is null or category is null or category not in ('spam','fraud','harassment','threats','privacy','copyright','age','illegal','impersonation','abuse','other')
    or length(detail)>6000
  then raise invalid_parameter_value; end if;
  if category='copyright' and (coalesce(original,'') !~ '^https?://' or coalesce(disputed,'') !~ '^https?://'
    or length(original)>2048 or length(disputed)>2048 or coalesce(length(standing_value),0) not between 3 and 1600
    or length(detail)<3)
  then raise invalid_parameter_value using message='Укажите оригинал, спорный материал, полномочия и обоснование'; end if;
  -- Same-account submissions serialize, preventing a concurrent burst from bypassing the time window.
  perform pg_advisory_xact_lock(hashtextextended('literary:report:'||p_actor::text,0));
  if (select count(*) from public.lit_reports where reporter_id=p_actor and created_at>now()-interval '10 minutes')>=8 then
    raise sqlstate 'PT429' using message='Слишком много жалоб. Повторите позже.';
  end if;
  if target_kind='message' then
    select left(m.body,2000) into snapshot from public.lit_messages m where m.id=target
      and lit_private.admin_thread_access(m.conversation_id) and (m.metadata->>'literary_deleted' is distinct from 'true');
    allowed:=found;
  elsif target_kind='user' then allowed:=exists(select from public.lit_profiles where id=target);
  elsif target_kind='bot' then
    allowed:=exists(select from lit_private.bot_apps a where a.id=target and (a.owner_id=p_actor or
      a.listed and a.moderation_state='approved' or exists(select from lit_private.bot_installations i join lit_private.bots b on b.id=i.bot_id
        where b.app_id=a.id and lit_private.community_role(i.club_id) is not null)));
  elsif target_kind='community' then
    allowed:=lit_private.admin_community_visible(target) and exists(select from public.lit_communities c
      where c.id=target and (c.access<>'private' or lit_private.community_role(c.id) is not null));
  else
    allowed:=lit_private.admin_content_owner(target_kind,target) is not null and lit_private.admin_visible(target_kind,target);
    if target_kind='work' then allowed:=allowed and lit_private.admin_public_work(target); end if;
    if target_kind='post' then allowed:=allowed and lit_private.admin_post_access(target); end if;
  end if;
  if not coalesce(allowed,false) then raise insufficient_privilege using message='Объект недоступен для подачи жалобы'; end if;
  insert into public.lit_reports(id,reporter_id,target_type,target_id,reason,details,original_url,disputed_url,standing)
    values(p_operation,p_actor,target_kind,target::text,category,detail,
      case when category='copyright' then original end,case when category='copyright' then disputed end,case when category='copyright' then standing_value end);
  if snapshot is not null then insert into lit_private.admin_evidence(report_id,snapshot) values(p_operation,snapshot); end if;
end
$$;

create function lit_private.admin_capture_community_evidence()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  insert into lit_private.admin_evidence(report_id,snapshot)
    select r.id,left(m.body,2000) from public.lit_reports r join public.lit_messages m on m.id::text=r.target_id
    join lit_private.community_channels ch on ch.conversation_id=m.conversation_id
    where r.id=new.report_id and r.target_type='community_message' and ch.community_id=new.club_id
    on conflict do nothing;
  return new;
end
$$;

create trigger administration_community_evidence after insert on lit_private.community_report_context
  for each row execute function lit_private.admin_capture_community_evidence();

create function lit_private.account_portal(p_action text,p_operation uuid,p_data jsonb)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare
  actor uuid:=auth.uid();
  target uuid:=nullif(p_data->>'id','')::uuid;
  detail text:=trim(coalesce(p_data->>'body',''));
  ticket_kind text:=p_data->>'category';
  request public.lit_author_verification_requests;
  sanction lit_private.admin_sanctions;
  links_value text[];
begin
  if actor is null or not lit_private.admin_session(actor) then raise insufficient_privilege; end if;
  if octet_length(p_data::text)>24000 then raise invalid_parameter_value; end if;
  if p_action='summary' then
    return jsonb_build_object(
      'sanctions',(select coalesce(jsonb_agg(to_jsonb(s) order by created_at desc),'[]') from (
        select id,kind,reason,created_at,expires_at,revoked_at from lit_private.admin_sanctions where user_id=actor order by created_at desc limit 50) s),
      'appeals',(select coalesce(jsonb_agg(to_jsonb(a) order by created_at desc),'[]') from (
        select id,sanction_id,reason,status,created_at from lit_private.admin_appeals where actor_id=actor order by created_at desc limit 50) a),
      'reports',(select coalesce(jsonb_agg(to_jsonb(r) order by created_at desc),'[]') from (
        select id,reason,status,created_at from public.lit_reports where reporter_id=actor order by created_at desc limit 30) r),
      'verification',(select coalesce(jsonb_agg(to_jsonb(v) order by created_at desc),'[]') from (
        select id,status,note,review_note,links,created_at from public.lit_author_verification_requests where user_id=actor order by created_at desc limit 10) v),
      'support',(select coalesce(jsonb_agg(to_jsonb(t) order by updated_at desc),'[]') from (
        select id,number,category,subject,status,updated_at from lit_private.support_tickets where owner_id=actor order by updated_at desc limit 30) t));
  elsif p_action='support.thread' then
    if not exists(select from lit_private.support_tickets where id=target and owner_id=actor) then raise insufficient_privilege; end if;
    return (select coalesce(jsonb_agg(to_jsonb(m) order by created_at,id),'[]') from (
      select id,staff,body,created_at from lit_private.support_replies where ticket_id=target order by created_at desc,id limit 100) m);
  end if;
  if not lit_private.admin_claim(actor,p_operation,p_action,p_data) then
    return jsonb_build_object('id',p_operation,'replayed',true);
  end if;
  if p_action='report.create' then
    perform lit_private.account_report(actor,p_operation,p_data);
  elsif p_action='support.open' then
    if ticket_kind in ('data_copy','account_deletion') and
      (not lit_private.admin_session(actor,true) or coalesce((p_data->>'confirmed')::boolean,false) is not true)
    then raise sqlstate 'PT401' using message='Подтвердите действие в свежей сессии'; end if;
    perform pg_advisory_xact_lock(hashtextextended('literary:support:'||actor::text,0));
    if (select count(*) from lit_private.support_tickets where owner_id=actor and created_at>now()-interval '1 hour')>=8 then raise sqlstate 'PT429'; end if;
    insert into lit_private.support_tickets(id,owner_id,category,subject) values(p_operation,actor,ticket_kind,trim(p_data->>'title'));
    insert into lit_private.support_replies(id,ticket_id,actor_id,body) values(p_operation,p_operation,actor,detail);
  elsif p_action='support.reply' then
    perform lit_private.admin_ticket_change(actor,p_action,target,p_operation,p_data,false);
  elsif p_action='appeal.open' then
    select * into sanction from lit_private.admin_sanctions where id=target and user_id=actor for update;
    if not found or sanction.revoked_at is not null then raise insufficient_privilege; end if;
    insert into lit_private.admin_appeals(id,actor_id,sanction_id,body) values(p_operation,actor,target,detail);
    if sanction.report_id is not null then update public.lit_reports set status='appealed' where id=sanction.report_id and status='resolved'; end if;
  elsif p_action in ('author.submit','author.withdraw') then
    perform pg_advisory_xact_lock(hashtextextended('literary:verification:'||actor::text,0));
    select * into request from public.lit_author_verification_requests where user_id=actor and status in ('pending','reviewing','more_information')
      order by created_at desc,id limit 1 for update;
    if p_action='author.withdraw' then
      if request.id is null or request.id is distinct from target then raise insufficient_privilege; end if;
      update public.lit_author_verification_requests set status='withdrawn' where id=target;
    else
      if lit_private.admin_blocked(actor,'account') or exists(select from public.lit_profiles where id=actor and author_verified)
      then raise insufficient_privilege; end if;
      if length(detail) not between 10 and 6000 then raise invalid_parameter_value; end if;
      links_value:=array(select distinct value from jsonb_array_elements_text(coalesce(p_data->'links','[]')));
      if cardinality(links_value)>5 or exists(select from unnest(links_value) x where x !~ '^https?://[^[:space:]]+$' or length(x)>2048)
      then raise invalid_parameter_value; end if;
      if request.id is not null then
        if request.status<>'more_information' then raise sqlstate 'PT409' using message='Активная заявка уже существует'; end if;
        update public.lit_author_verification_requests set note=detail,links=links_value,status='reviewing' where id=request.id;
        return jsonb_build_object('id',request.id);
      end if;
      insert into public.lit_author_verification_requests(id,user_id,note,status,links) values(p_operation,actor,detail,'pending',links_value);
    end if;
  else raise invalid_parameter_value;
  end if;
  return jsonb_build_object('id',coalesce(case when p_action='author.withdraw' then target end,p_operation),'ok',true);
end
$$;

create function lit_private.platform_notice()
returns jsonb language sql stable security definer set search_path=''
as $$
  select jsonb_build_object(
    'maintenance',lit_private.admin_flag('maintenance'),'public_beta',lit_private.admin_flag('public_beta'),'registration',lit_private.admin_flag('registration'),
    'announcements',(select coalesce(jsonb_agg(to_jsonb(n) order by pinned desc,starts_at desc,id),'[]') from (
      select id,kind,title,body,pinned,starts_at from lit_private.admin_announcements a
      where withdrawn_at is null and starts_at<=now() and (ends_at is null or ends_at>now())
        and (a.audience='all' or exists(select from public.lit_profiles p where p.id=auth.uid()
          and a.audience=case when p.author_verified and p.account_role='author' then 'author' else 'reader' end))
      order by pinned desc,starts_at desc,id limit 5) n))
$$;

create function public.lit_admin_read(p_section text,p_data jsonb)
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.admin_read(p_section,p_data)$$;
create function public.lit_admin_write(p_action text,p_operation uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.admin_write(p_action,p_operation,p_data)$$;
create function public.lit_account_portal(p_action text,p_operation uuid,p_data jsonb)
returns jsonb language sql security invoker set search_path=''
as $$select lit_private.account_portal(p_action,p_operation,p_data)$$;
create function public.lit_platform_notice()
returns jsonb language sql stable security invoker set search_path=''
as $$select lit_private.platform_notice()$$;

revoke all on function lit_private.admin_notify(uuid,text,text,text,uuid),lit_private.admin_can_target(uuid,uuid),
  lit_private.admin_content_owner(text,uuid),lit_private.admin_moderate(uuid,text,jsonb),lit_private.admin_sanction_change(uuid,text,uuid,jsonb),
  lit_private.admin_case_change(uuid,text,jsonb),lit_private.admin_ticket_change(uuid,text,uuid,uuid,jsonb,boolean),lit_private.admin_evidence_guard(uuid,uuid),
  lit_private.admin_directory(text),lit_private.account_report(uuid,uuid,jsonb),lit_private.admin_capture_community_evidence(),
  lit_private.admin_write(text,uuid,jsonb),lit_private.admin_read(text,jsonb),lit_private.account_portal(text,uuid,jsonb),
  lit_private.platform_notice(),public.lit_admin_read(text,jsonb),public.lit_admin_write(text,uuid,jsonb),public.lit_account_portal(text,uuid,jsonb),
  public.lit_platform_notice() from public,anon,authenticated;
grant execute on function lit_private.admin_write(text,uuid,jsonb),lit_private.admin_read(text,jsonb),lit_private.account_portal(text,uuid,jsonb),
  public.lit_admin_read(text,jsonb),public.lit_admin_write(text,uuid,jsonb),public.lit_account_portal(text,uuid,jsonb),
  lit_private.platform_notice(),public.lit_platform_notice() to authenticated;
grant execute on function lit_private.platform_notice(),public.lit_platform_notice() to anon;
create function lit_private.admin_purge_expired_evidence()
returns bigint language sql set search_path=''
as $$
  with pruned as (delete from lit_private.admin_evidence where report_id in (
    select report_id from lit_private.admin_evidence where expires_at<=now() order by expires_at limit 1000
  ) returning 1) select count(*) from pruned
$$;
revoke all on function lit_private.admin_purge_expired_evidence() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
