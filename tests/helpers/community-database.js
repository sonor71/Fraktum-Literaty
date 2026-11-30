import {Pool} from 'pg';
import {PGlite} from '@electric-sql/pglite';
import {setup,migration,author,reader,other,project,legacyVersion} from './studio-database.js';

export {author,reader,other,project,legacyVersion};
export const legacyClub='aa100000-0000-4000-8000-000000000001';
export const people=[
  {id:author,username:'maria',nickname:'Мария Волкова',role:'author'},
  {id:reader,username:'ivan',nickname:'Иван Серов',role:'reader'},
  {id:other,username:'elena',nickname:'Елена Орлова',role:'author'}
];

export async function communityDatabase({programs=true,communication=true,wiki=false,bots=false}={}){
  const native=process.env.LIT_COMMUNITY_TEST_DATABASE_URL;
  let db;
  if(native){
    const url=new URL(native);
    if(!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/literary_communities_test'){
      throw new Error('Use the isolated loopback literary_communities_test database');
    }
    const pool=new Pool({connectionString:native});
    const client=await pool.connect();
    db={exec:sql=>client.query(sql),query:client.query.bind(client),close:()=>{client.release();return pool.end();}};
  }else db=new PGlite();
  await setup(db);
  await db.exec(await migration('20261129220016_publishing_checkpoints'));
  await db.exec(await migration('20261130131218_collaborative_studio'));
  await db.exec(`
    alter table public.lit_profiles add column username text,add column nickname text,add column avatar_path text;
    create table public.lit_communities(
      id uuid primary key default gen_random_uuid(), owner_id uuid not null references public.lit_profiles(id),name text not null,
      description text not null default '', access text not null default 'public' check(access in ('public','request','private')),
      avatar_path text, created_at timestamptz not null default now());
    create table public.lit_community_members(
      community_id uuid references public.lit_communities(id), user_id uuid references public.lit_profiles(id),
      role text not null default 'member' check(role in ('owner','admin','moderator','member')),
      status text not null default 'active' check(status in ('active','pending','blocked')),
      joined_at timestamptz not null default now(), primary key(community_id,user_id));
    create table public.lit_conversations(id uuid primary key default gen_random_uuid(),conversation_type text not null
      check(conversation_type in ('direct','group','project')),title text,created_by uuid not null references public.lit_profiles(id),
      work_id uuid references public.lit_works(id),created_at timestamptz not null default now(),expires_at timestamptz,archived_at timestamptz);
    create table public.lit_conversation_members(conversation_id uuid references public.lit_conversations(id),user_id uuid references public.lit_profiles(id),
      role text default 'member', notification_mode text default 'all', sounds_enabled boolean default true, joined_at timestamptz not null default now(),primary key(conversation_id,user_id));
    create table public.lit_messages(id uuid primary key default gen_random_uuid(),conversation_id uuid not null references public.lit_conversations(id),
      sender_id uuid not null references public.lit_profiles(id),body text not null default '',reply_to uuid references public.lit_messages(id),
      created_at timestamptz not null default now(),edited_at timestamptz,metadata jsonb default '{}',is_important bool not null default false,
      has_attachments bool not null default false);
    create table public.lit_calls(id uuid primary key default gen_random_uuid(),conversation_id uuid not null references public.lit_conversations(id));
    create table public.lit_notifications(id uuid primary key default gen_random_uuid(),user_id uuid not null,actor_id uuid,
      kind text not null,title text not null,body text default '',entity_type text,entity_id uuid,created_at timestamptz default now(),read_at timestamptz);
    create table public.lit_reports(id uuid primary key default gen_random_uuid(),reporter_id uuid not null,target_type text not null,target_id text not null,
      reason text not null,details text default '',status text default 'open',moderator_id uuid,resolved_at timestamptz,created_at timestamptz default now());
    do $$declare rel text; begin
      foreach rel in array array['lit_communities','lit_community_members','lit_conversations','lit_conversation_members','lit_messages','lit_calls'] loop
        execute format('alter table public.%I enable row level security',rel);
        execute format('grant select,insert,update,delete on public.%I to anon,authenticated',rel);
        execute format('create policy fixture_permissive on public.%I using(true) with check(true)',rel);
      end loop;
    end$$;
    insert into public.lit_communities(id,owner_id,name,access) values('${legacyClub}','${author}','Архивный клуб','public');
    insert into public.lit_community_members(community_id,user_id,status) values('${legacyClub}','${reader}','active');
  `);
  for(const person of people)await db.query('update public.lit_profiles set username=$2,nickname=$3 where id=$1',[person.id,person.username,person.nickname]);
  await db.exec(await migration('20261130135617_literary_community_access'));
  await db.exec(await migration('20261130135852_literary_community_content'));
  if(programs)await db.exec(await migration('20261130140320_literary_community_programs'));
  if(communication){
    await db.exec(await migration('20261130194510_communication_spaces'));
    await db.exec(await migration('20261130194512_communication_voice'));
  }
  if(wiki)await db.exec(await migration('20261130194514_fandom_wiki'));
  if(bots)await db.exec(await migration('20261130195838_literary_bot_api'));
  if(communication)await db.exec(await migration('20261130200831_communication_chat_tools'));
  let queue=Promise.resolve();
  const isolated=operation=>{
    const pending=queue.then(operation);
    queue=pending.catch(()=>{});
    return pending;
  };
  const acting=(actor,operation)=>isolated(async()=>{
    await db.exec('begin');
    try{
      await db.query("select set_config('request.jwt.claim.sub',$1,true)",[actor||'']);
      await db.exec(actor?'set local role authenticated':'set local role anon');
      const result=await operation(db);
      await db.exec('commit');
      return result;
    }catch(error){await db.exec('rollback');throw error;}
  });
  const names=new Set(['list','get','save','member_change','roster','section','activity','reserve_asset','spaces','flood_pass','voice','wiki','bot_portal','bot_interaction','notices']);
  const rpc=(actor,name,args)=>acting(actor,async connection=>{
    if(!names.has(name))throw new Error('Invalid test endpoint');
    const query=`select public.lit_community_${name}(${args.map((_,n)=>'$'+(n+1)).join(',')}) result`;
    return (await connection.query(query,args)).rows[0].result;
  });
  return {
    rpc,acting,admin:operation=>isolated(()=>operation(db)),close:()=>db.close(),
    save:(actor,id,data)=>rpc(actor,'save',[id,data]),
    get:(actor,address)=>rpc(actor,'get',[address]),
    member:(actor,club,action,target=null,data={})=>rpc(actor,'member_change',[club,action,target,data]),
    read:(actor,club,section,data={})=>rpc(actor,'section',[club,section,data]),
    act:(actor,club,section,action,data={})=>rpc(actor,'activity',[club,section,action,data])
  };
}

export const clubSettings=(slug,access='public')=>({
  create:true,slug,access,name:'Литературный круг',category:'club',language:'ru',age_rating:'general',
  description:'Совместное чтение и разговор о книгах',rules:'Обсуждаем текст уважительно.',genres:['фэнтези'],topics:['книги'],tags:['чтение']
});
