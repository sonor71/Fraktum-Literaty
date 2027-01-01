// Browser regression fixtures exercise the real UI and HTTP contract. They do
// not connect to production or establish that Supabase RLS/OTP delivery works.
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {createServer} from 'node:net';
import {chromium} from 'playwright-core';

export const USER_ID='11111111-1111-4111-8111-111111111111';
export const POST_ID='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
export const BACKEND_ORIGIN='https://e2e.supabase.co';
export const PROFILE={id:USER_ID,username:'regression',nickname:'Regression Author',first_name:'Test',last_name:'Author',account_role:'author',author_verified:true,is_admin:false,xp:0,reviewer_reputation:0,bio:'Browser regression profile',avatar_path:null,banner_path:null};
const TABLES=['lit_profiles','lit_posts','lit_post_media','lit_post_reactions','lit_comments','lit_comment_reactions','lit_genres','lit_topics','lit_work_formats','lit_audience_segments','lit_tags','lit_profile_favorite_books','lit_profile_social_links','lit_profile_genre_preferences','lit_profile_topic_preferences','lit_follows','lit_user_achievements','lit_achievements','lit_profile_format_preferences','lit_profile_audience_preferences','lit_profile_tag_preferences','lit_author_verification_requests','lit_works','lit_work_versions','lit_reviews','lit_work_genres','lit_work_audiences','lit_work_tags','lit_review_reactions','lit_reading_progress','lit_conversation_members','lit_conversations','lit_messages','lit_calls','lit_call_signals','lit_notifications','lit_reports','lit_fragments','lit_review_annotations','lit_work_assets','lit_studio_drafts','lit_studio_checkpoints'];

function session(){
  return {access_token:'e2e-browser-access-token',refresh_token:'e2e-browser-refresh-token',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,user:{id:USER_ID,email:'regression@example.test'}};
}

export function createBackendFixture({posts=true,profile=PROFILE}={}){
  const tables=Object.fromEntries(TABLES.map(name=>[name,[]]));
  tables.lit_profiles=[structuredClone(profile)];
  tables.lit_genres=[{id:1,slug:'fantasy',name:'Фэнтези',active:true,sort_order:1}];
  if(posts)tables.lit_posts=[{id:POST_ID,author_id:USER_ID,post_type:'text',body:'Проверка стабильной ссылки на публикацию.',visibility:'public',created_at:'2026-10-26T10:00:00.000Z'}];
  const requests=[];
  const studioResponses=new Map();
  const failures=[];
  const objects=new Map();
  const objectTypes=new Map();
  const fixture={tables,requests,failures,objects,session:session()};
  fixture.handle=async route=>{
    const request=route.request(),url=new URL(request.url()),method=request.method();
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,PATCH,DELETE,OPTIONS'};
    const reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',headers,body:JSON.stringify(data)});
    if(fixture.offline)return route.abort('internetdisconnected');
    if(method==='OPTIONS')return reply(null,200);
    let body;
    try{body=request.postDataJSON();}catch{body=null;}
    requests.push({pathname:url.pathname,search:url.search,method,body});
    if(url.pathname==='/auth/v1/otp')return reply({});
    if(url.pathname==='/auth/v1/verify'||url.pathname==='/auth/v1/token')return reply(fixture.session);
    if(url.pathname==='/auth/v1/logout')return reply({});
    if(url.pathname.startsWith('/storage/v1/object/')){
      const signing=url.pathname.startsWith('/storage/v1/object/sign/');
      const key=decodeURIComponent(url.pathname.replace('/storage/v1/object/','').replace(/^(?:public|sign)\//,''));
      if(signing&&method==='POST'){
        if(!objects.has(key))return reply({message:'Asset unavailable'},404);
        return reply({signedURL:`/object/sign/${key}?token=fixture-signature`});
      }
      if(url.pathname.startsWith('/storage/v1/object/public/lit-work-assets/'))return reply({message:'Private bucket'},404);
      if(method==='POST'){
        objects.set(key,request.postDataBuffer());
        objectTypes.set(key,request.headers()['content-type']||'application/octet-stream');
        return reply({Key:key});
      }
      if(method==='DELETE'){
        for(const path of body?.prefixes||[]){objects.delete(`${key}/${path}`);objectTypes.delete(`${key}/${path}`);}
        return reply([]);
      }
      if(!objects.has(key))return reply({message:'Object not found in Storage fixture'},404);
      return route.fulfill({status:200,contentType:objectTypes.get(key),headers,body:objects.get(key)});
    }
    if(url.pathname.startsWith('/rest/v1/rpc/')){
      const rpc=url.pathname.split('/').at(-1);
      if(rpc==='lit_guest_read'){
        if(request.headers().authorization)return reply({message:'Unexpected session on public request'},403);
        const {id,author,slug,query}=body.p_data;
        const profiles=tables.lit_profiles;
        const works=tables.lit_works.filter(w=>w.status==='published'&&(!author||w.author_id===author)&&
          (!query||String(w.title).toLowerCase().includes(query.toLowerCase()))).flatMap(w=>{
          const v=tables.lit_work_versions.filter(v=>v.work_id===w.id&&v.published_at).at(-1);
          const p=profiles.find(p=>p.id===w.author_id);
          return v?[{...w,title:v.title,version_id:v.id,version_no:v.version_no,published_at:v.published_at,text_length:v.plain_text.length,
            username:p?.username,nickname:p?.nickname,plain_text:v.plain_text,content:v.content}]:[];
        });
        const posts=tables.lit_posts.filter(p=>p.visibility==='public').map(p=>({...p,username:'regression',nickname:'Regression Author',
          likes:0,comments:0,media:[]}));
        const data={
          feed:posts,post:posts.find(p=>p.id===id)??null,
          works,work:works.find(w=>w.id===id)??null,
          profiles:profiles.filter(p=>query&&p.nickname.toLowerCase().includes(query.toLowerCase())),
          profile:profiles.find(p=>p.username===slug)??null,reviews:[],genres:tables.lit_genres,
          comments:tables.lit_comments.filter(c=>c.post_id===id&&posts.some(p=>p.id===id)),
          clubs:fixture.publicClubs||[],club:fixture.publicClubs?.find(c=>c.slug===slug)??null,
          'wiki-list':{categories:[],articles:fixture.publicArticles||[]},
          'wiki-read':fixture.publicArticles?.find(a=>a.slug===slug)??null
        };
        return reply(data[body.p_kind]??null);
      }
      if(rpc==='lit_create_studio_checkpoint'){
        const draft=tables.lit_studio_drafts.find(row=>row.id===body.p_draft&&row.author_id===fixture.session.user.id);
        if(!draft)return reply({message:'Draft unavailable'},403);
        if(draft.revision!==body.p_revision)return reply({message:'Studio draft revision conflict',code:'PT409'},409);
        const checkpoint={id:body.p_id,draft_id:draft.id,author_id:draft.author_id,revision:draft.revision,
          name:body.p_name,comment:body.p_comment,snapshot:structuredClone(draft.snapshot),created_at:new Date().toISOString()};
        tables.lit_studio_checkpoints.push(checkpoint);
        return reply(checkpoint);
      }
      if(rpc==='lit_save_studio_draft'){
        const {p_id:id,p_revision:expected,p_mutation:mutation,p_snapshot:snapshot,p_action:action,p_public:published}=body;
        const previous=tables.lit_studio_drafts.find(draft=>draft.id===id);
        if(previous?.mutation_id===mutation)return reply(studioResponses.get(id));
        if((previous?.revision||0)!==expected)return reply({code:'PT409',message:'Studio draft revision conflict'},409);
        let work_id=previous?.work_id||null,fragment_id=previous?.fragment_id||null;
        if(action==='published'||action==='evaluation'&&snapshot.creationType!=='fragment'){
          work_id=id;
          let work=tables.lit_works.find(row=>row.id===id);
          if(!work){work={id,author_id:USER_ID,status:'draft',created_at:new Date().toISOString()};tables.lit_works.push(work);}
          if(action==='published')Object.assign(work,{title:published.title,summary:published.summary,kind:published.kind,
            status:'published',genres:published.genres,cover_path:published.cover,content_rating:published.contentRating});
          const versions=tables.lit_work_versions.filter(version=>version.work_id===id);
          if(action==='evaluation')versions.forEach(version=>version.evaluation_open=false);
          tables.lit_work_versions.push({id:crypto.randomUUID(),work_id:id,version_no:versions.length+1,
            title:published.title,content:published.content||{},plain_text:published.plainText||published.excerpt,evaluation_excerpt:published.excerpt,
            evaluation_open:action==='evaluation',published_at:action==='published'?new Date().toISOString():null});
        }else if(action==='evaluation'){
          const previousFragment=tables.lit_fragments.find(row=>row.id===fragment_id);
          if(previousFragment)previousFragment.evaluation_open=false;
          fragment_id=fragment_id?crypto.randomUUID():id;
          tables.lit_fragments.push({id:fragment_id,studio_draft_id:id,author_id:USER_ID,title:published.title,
            visibility:'public',plain_text:published.excerpt,evaluation_open:true,published_at:new Date().toISOString()});
        }else if(action==='close'){
          for(const version of tables.lit_work_versions.filter(row=>row.work_id===work_id))version.evaluation_open=false;
          const fragment=tables.lit_fragments.find(row=>row.id===fragment_id);
          if(fragment)fragment.evaluation_open=false;
        }
        const draft={id,work_id,fragment_id,author_id:USER_ID,revision:expected+1,mutation_id:mutation,snapshot};
        if(previous)Object.assign(previous,draft);else tables.lit_studio_drafts.push(draft);
        const result={id,work_id,fragment_id,revision:draft.revision,mutation_id:mutation,
          published_version:tables.lit_work_versions.filter(row=>row.work_id===work_id&&row.published_at).at(-1)?.version_no||null,
          evaluation_open:tables.lit_work_versions.some(row=>row.work_id===work_id&&row.evaluation_open)||
            tables.lit_fragments.some(row=>row.id===fragment_id&&row.evaluation_open)};
        studioResponses.set(id,result);
        return reply(result);
      }
      if(rpc==='lit_list_evaluation_excerpts'){
        return reply(tables.lit_work_versions.filter(row=>row.evaluation_open).map(row=>({version_id:row.id,
          work_id:row.work_id,version_no:row.version_no,title:row.title,plain_text:row.evaluation_excerpt})));
      }
      if(rpc==='lit_list_work_reviews'){
        return reply(tables.lit_reviews.filter(row=>body.p_works.includes(row.work_id)).slice(body.p_offset,body.p_offset+body.p_limit));
      }
      if(rpc==='lit_save_work_review'){
        const input=body.p_review;
        const existing=tables.lit_reviews.find(row=>row.version_id===input.version_id&&row.reviewer_id===USER_ID&&row.scope===input.scope);
        const review={id:existing?.id||crypto.randomUUID(),created_at:existing?.created_at||new Date().toISOString(),reviewer_id:USER_ID,...input};
        if(existing)Object.assign(existing,review);else tables.lit_reviews.push(review);
        return reply({id:review.id,created_at:review.created_at});
      }
      if(rpc==='lit_get_or_create_direct_conversation'){
        const peerId=body.p_other;
        const existing=tables.lit_conversations.find(conversation=>conversation.conversation_type==='direct'&&tables.lit_conversation_members.some(member=>member.conversation_id===conversation.id&&member.user_id===peerId));
        if(existing)return reply(existing.id);
        const id=crypto.randomUUID();
        tables.lit_conversations.push({id,conversation_type:'direct',created_by:USER_ID,created_at:new Date().toISOString()});
        tables.lit_conversation_members.push({conversation_id:id,user_id:USER_ID,role:'owner'},{conversation_id:id,user_id:peerId,role:'member'});
        return reply(id);
      }
      if(rpc==='lit_save_my_profile'){
        Object.assign(tables.lit_profiles.find(profile=>profile.id===USER_ID),body.p_profile);
        const details=body.p_details;
        tables.lit_profile_favorite_books=(details.favoriteBooks||[]).map(book=>({user_id:USER_ID,title:book.title,author_name:book.authorName,external_url:book.externalUrl}));
        tables.lit_profile_social_links=(details.socialLinks||[]).map(link=>({user_id:USER_ID,...link}));
        for(const [domain,column] of [['Genres','genre_id'],['Topics','topic_id']]){
          tables[`lit_profile_${domain==='Genres'?'genre':'topic'}_preferences`]=['wanted','unwanted'].flatMap(preference=>(details.preferences[`${preference}${domain}`]||[]).map(id=>({user_id:USER_ID,[column]:id,preference})));
        }
        return reply(null);
      }
      if(['lit_evaluate_my_achievements','lit_replace_my_profile_details','lit_replace_my_taxonomy_v2_preferences','lit_replace_work_taxonomy'].includes(rpc))return reply(null);
      if(rpc==='lit_admin_access')return reply(fixture.monetizationAdmin?{role:'owner',permissions:['monetization.manage'] }:{});
      if(rpc==='lit_studio_asset_in_history')return reply(false);
      if(rpc==='lit_ad_slots')return reply(fixture.premium?.active?[]:fixture.ads||[]);
      if(rpc==='lit_ad_event')return reply(null);
      if(rpc==='lit_subscription'){
        const data=fixture.premium||{active:false,checkout_mode:'off',payments:[]};
        const plans=[['monthly',1,19900],['semiannual',6,79900],['annual',12,139900],['biennial',24,249900]]
          .map(([id,months,amount])=>({id,months,amount,version:1,enabled:true}));
        return reply({plans,recurring:{enabled:false},...data});
      }
      if(rpc==='lit_billing_admin'&&fixture.monetizationAdmin){
        const plans=fixture.billingPlans??=[{id:'monthly',months:1,amount:19900,version:1,enabled:true}];
        if(body.p_action==='price')Object.assign(plans.find(p=>p.id===body.p_data.plan),
          {amount:body.p_data.amount,enabled:body.p_data.enabled,version:body.p_data.version+1});
        return reply({plans,prices:[],sales:[],mode:'off'});
      }
      if(rpc==='lit_monetization_admin'&&fixture.monetizationAdmin){
        fixture.campaigns??=[];
        if(body.p_action==='save-campaign')fixture.campaigns=[{...body.p_data,id:body.p_data.id||crypto.randomUUID(),impressions:0,clicks:0}];
        return reply({campaigns:fixture.campaigns,active_count:0,revenue:0,mode:'off',subscriptions:[],grants:[],payments:[],audit:[]});
      }
      if(rpc==='lit_platform_notice')return reply({announcements:[],maintenance:false,public_beta:false});
      failures.push(`Unhandled RPC fixture: ${rpc}`);
      return reply({message:`Unhandled fixture RPC ${rpc}`},500);
    }
    const table=url.pathname.replace('/rest/v1/','');
    if(!Object.hasOwn(tables,table)){
      failures.push(`Unhandled endpoint fixture: ${method} ${url.pathname}`);
      return reply({message:'Unhandled fixture endpoint'},500);
    }
    const matches=row=>[...url.searchParams].every(([column,filter])=>{
      if(filter.startsWith('eq.'))return String(row[column])===filter.slice(3);
      if(filter.startsWith('in.('))return filter.slice(4,-1).split(',').map(value=>value.replaceAll('"','')).includes(String(row[column]));
      if(filter.startsWith('ilike.'))return String(row[column]).toLowerCase()===filter.slice(6).toLowerCase();
      if(filter==='is.null')return row[column]==null;
      return true;
    });
    if(method==='GET')return reply(tables[table].filter(matches).slice(Number(url.searchParams.get('offset')||0),Number(url.searchParams.get('offset')||0)+Number(url.searchParams.get('limit')||1000)));
    if(method==='POST'){
      const inserted=(Array.isArray(body)?body:[body]).map(row=>({id:crypto.randomUUID(),created_at:new Date().toISOString(),...row}));
      tables[table].push(...inserted);
      return reply(inserted,201);
    }
    if(method==='PATCH'){
      const rows=tables[table].filter(matches);
      rows.forEach(row=>Object.assign(row,body));
      return reply(rows);
    }
    if(method==='DELETE'){
      tables[table]=tables[table].filter(row=>!matches(row));
      return reply([]);
    }
    failures.push(`Unhandled fixture method: ${method}`);
    return reply({message:'Unhandled fixture method'},405);
  };
  return fixture;
}

async function availablePort(){
  const reservation=createServer();
  await new Promise((resolve,reject)=>{reservation.once('error',reject);reservation.listen(0,'127.0.0.1',resolve);});
  const {port}=reservation.address();
  await new Promise(resolve=>reservation.close(resolve));
  return port;
}

export async function createBrowserHarness({environment={},port:requestedPort}={}){
  const port=requestedPort||await availablePort(),baseURL=`http://127.0.0.1:${port}`;
  let serverOutput='';
  const server=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),VITE_SUPABASE_URL:BACKEND_ORIGIN,VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_browser_regression',...environment},stdio:['ignore','pipe','pipe']});
  server.stdout.on('data',data=>{serverOutput+=data;});
  server.stderr.on('data',data=>{serverOutput+=data;});
  let browser;
  try{
    let ready=false;
    for(let attempt=0;attempt<80;attempt++){
      if(server.exitCode!=null)throw new Error(`Server exited: ${serverOutput}`);
      try{ready=(await fetch(baseURL)).ok;}catch{}
      if(ready)break;
      await new Promise(resolve=>setTimeout(resolve,50));
    }
    if(!ready)throw new Error(`Server readiness timeout: ${serverOutput}`);
    const executablePath=process.env.CHROMIUM_PATH||(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':chromium.executablePath());
    browser=await chromium.launch({executablePath,headless:true,args:['--no-sandbox','--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream','--autoplay-policy=no-user-gesture-required']});
  }catch(error){server.kill();throw error;}
  return {
    browser,baseURL,
    async close(){await browser.close();server.kill();},
    async scenario(t,{authenticated=true,viewport={width:1366,height:900},reducedMotion='reduce',fixture=createBackendFixture(),path='/',isMobile=false,hasTouch=false}={}){
      const context=await browser.newContext({viewport,reducedMotion,isMobile,hasTouch,permissions:['clipboard-read','clipboard-write']});
      const errors=[];
      t.after(async()=>{await context.close();});
      await context.route(`${BACKEND_ORIGIN}/**`,fixture.handle);
      if(authenticated)await context.addInitScript(({session,backend})=>{
        if(!localStorage.getItem('__e2e-session-seeded')){
          localStorage.setItem(`fraktum-literary-session:${backend}`,JSON.stringify(session));
          localStorage.setItem('__e2e-session-seeded','1');
        }
      },{session:fixture.session,backend:BACKEND_ORIGIN});
      const page=await context.newPage();
      page.on('pageerror',error=>errors.push(error.message));
      page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
      await page.goto(`${baseURL}${path}`);
      await page.waitForSelector(authenticated?'.app-shell:not(.guest-shell),.app-layout':'.guest-shell');
      return {page,context,fixture,errors,baseURL};
    }
  };
}
