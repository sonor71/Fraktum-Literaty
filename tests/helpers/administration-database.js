import {communityDatabase,people,project,legacyVersion,legacyClub} from './community-database.js';
import {migration} from './studio-database.js';

export {project,legacyVersion,legacyClub};
export const author=people[0].id,reader=people[1].id,outsider=people[2].id;
export const owner='b1000000-0000-4000-8000-000000000001';
export const moderator='b1000000-0000-4000-8000-000000000002';
export const colleague='b1000000-0000-4000-8000-000000000003';
export const staff=[owner,moderator,colleague];
export const sessions=new Map([...people.map(item=>item.id),...staff].map(actor=>[actor,crypto.randomUUID()]));

export async function administrationDatabase(){
  const db=await communityDatabase({wiki:true,bots:true});
  await db.admin(async sql=>{
    await sql.exec(`
      create table auth.users(id uuid primary key,deleted_at timestamptz);
      create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users,created_at timestamptz default now(),not_after timestamptz);
      create function auth.jwt() returns jsonb language sql as
        $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
      alter table public.lit_profiles add column created_at timestamptz default now(),add column first_name text,add column last_name text,
        add column bio text,add column is_admin boolean default false,add column adult_content_enabled boolean default false;
      alter table public.lit_calls add column started_by uuid;
      create table public.lit_author_verification_requests(id uuid primary key,user_id uuid references public.lit_profiles,
        note text,status text default 'pending',created_at timestamptz default now(),reviewed_at timestamptz,reviewed_by uuid);
      create table public.lit_posts(id uuid primary key,author_id uuid not null references public.lit_profiles,
        body text,visibility text default 'public',work_id uuid,version_id uuid,community_id uuid,created_at timestamptz default now());
      create table public.lit_comments(id uuid primary key,author_id uuid not null references public.lit_profiles,
        post_id uuid,work_id uuid,body text,created_at timestamptz default now());
      create table public.lit_post_media(id uuid primary key,post_id uuid references public.lit_posts,alt_text text,storage_path text,created_at timestamptz default now());
      do $$declare rel text;begin
        foreach rel in array array['lit_reports','lit_profiles','lit_author_verification_requests','lit_posts','lit_comments','lit_post_media'] loop
          execute format('alter table public.%I enable row level security',rel);
          execute format('grant select,insert,update,delete on public.%I to anon,authenticated',rel);
          execute format('create policy legacy_fixture on public.%I using(true) with check(true)',rel);
        end loop;
      end$$;
      grant select on public.lit_fragments to authenticated;
      insert into storage.buckets values ('lit-post-media','lit-post-media',true,12000000,null);
      insert into public.lit_profiles(id,account_role,username,nickname,author_verified,is_admin) values
        ('${owner}','reader','operator','Владелец тестового стенда',false,false),
        ('${moderator}','reader','moderator','Тестовый модератор',false,false),
        ('${colleague}','reader','reviewer','Старший сотрудник',false,true);
    `);
    for(const [actor,session] of sessions){
      await sql.query('insert into auth.users(id) values($1)',[actor]);
      await sql.query('insert into auth.sessions(id,user_id) values($1,$2)',[session,actor]);
    }
    for(const file of ['20261201135349_administration_permissions','20261201135352_administration_safety','20261201135354_administration_workflows','20261221144000_studio_staff_access']){
      await sql.exec(await migration(file));
    }
  });
  const acting=(actor,fn)=>db.acting(actor,async sql=>{
    await sql.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify({session_id:sessions.get(actor),is_anonymous:false})]);
    return fn(sql);
  });
  const call=(actor,name,args)=>acting(actor,async sql=>{
    const names=new Set(['admin_access','admin_read','admin_write','account_portal','platform_notice','community_get','community_activity','community_section','community_bot_portal','lit_list_work_reviews']);
    if(!names.has(name))throw new Error('Invalid test RPC name');
    const rpc=name.startsWith('lit_')?name:'lit_'+name;
    return (await sql.query(`select public.${rpc}(${args.map((_,n)=>'$'+(n+1)).join(',')}) result`,args)).rows[0].result;
  });
  return {...db,acting,call,
    boot:actor=>db.admin(sql=>sql.query('select lit_private.admin_bootstrap_owner($1)',[actor])),
    access:actor=>call(actor,'admin_access',[]),
    read:(actor,section,data={})=>call(actor,'admin_read',[section,data]),
    write:(actor,action,data={},op=crypto.randomUUID())=>call(actor,'admin_write',[action,op,data]),
    portal:(actor,action,data={},op=crypto.randomUUID())=>call(actor,'account_portal',[action,op,data])
  };
}
