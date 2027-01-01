import {config} from './config.js';
import {createEmailOtpGate} from './auth/EmailOtp.js';
import {workAssetRef,storageSignedUrl} from './editor/WorkAsset.js';
import {studioCommitPayload} from './editor/StudioDraft.js';
import {validateProfileImage} from './profile/ProfileMediaService.js';
const SUPABASE_URL=config.supabaseUrl;
const SUPABASE_KEY=config.supabasePublishableKey;
const LEGACY_SESSION_KEY='d20-supabase-session-v1';
const SESSION_KEY=`fraktum-literary-session:${SUPABASE_URL}`;

let session=loadSession();
let sessionRefresh=null;
let sessionRevision=0;

function loadSession(){
  try{
    const current=localStorage.getItem(SESSION_KEY);
    if(current)return JSON.parse(current);
    const legacy=JSON.parse(localStorage.getItem(LEGACY_SESSION_KEY)||'null');
    const payload=legacy?.access_token?.split('.')[1];
    if(!payload)return null;
    const claims=JSON.parse(globalThis.atob(payload.replaceAll('-','+').replaceAll('_','/')));
    if(claims.iss!==`${SUPABASE_URL}/auth/v1`)return null;
    localStorage.setItem(SESSION_KEY,JSON.stringify(legacy));
    localStorage.removeItem(LEGACY_SESSION_KEY);
    return legacy;
  }catch{return null;}
}
function saveSession(next){sessionRevision++;session=next||null;if(session)localStorage.setItem(SESSION_KEY,JSON.stringify(session));else localStorage.removeItem(SESSION_KEY);return session;}
function authHeaders(json=true){
  const h={apikey:SUPABASE_KEY};
  if(session?.access_token)h.Authorization=`Bearer ${session.access_token}`;
  if(json)h['Content-Type']='application/json';
  return h;
}
async function parse(res,service='Supabase API'){
  const text=await res.text();let data=null;
  try{data=text?JSON.parse(text):null;}catch{data=text;}
  if(!res.ok){
    const details=[data?.msg,data?.message,data?.error_description,data?.error,typeof data==='string'?data:null].find(value=>typeof value==='string'&&value.trim());
    const error=new Error(`${service} ${res.status}${details?`: ${details.trim()}`:''}`);
    error.status=res.status;error.code=data?.code;
    throw error;
  }
  return data;
}
async function refreshSession(){
  if(!session?.refresh_token)return null;
  const revision=sessionRevision;
  const res=await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`,{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:session.refresh_token})});
  const data=await parse(res,'Supabase Auth');
  if(revision!==sessionRevision)return session;
  return saveSession({...data,expires_at:Math.floor(Date.now()/1000)+(data.expires_in||3600)});
}
export async function ensureSession(){
  if(!session)return null;
  if(session.expires_at && session.expires_at < Math.floor(Date.now()/1000)+60){
    // Token rotation must be single-flight: parallel profile/catalogue requests
    // otherwise invalidate one another's refresh token.
    if(!sessionRefresh)sessionRefresh=refreshSession().finally(()=>{sessionRefresh=null;});
    const revision=sessionRevision;
    try{await sessionRefresh;}catch(error){
      if(revision===sessionRevision&&(error.status===400||error.status===401))saveSession(null);
      throw error;
    }
  }
  return session;
}
export function getSession(){return session;}
export function isCloudAuthenticated(){return !!session?.access_token;}

export async function signOut(){
  try{
    if(session?.access_token){
      const response=await fetch(`${SUPABASE_URL}/auth/v1/logout`,{method:'POST',headers:authHeaders(false)});
      await parse(response,'Supabase Auth');
    }
  }catch(error){throw new Error(`Вы вышли на этом устройстве, но сервер не подтвердил отзыв сессии: ${error.message}`);}
  finally{saveSession(null);}
}

const otpGate=createEmailOtpGate({key:`fraktum-email-otp:${SUPABASE_URL}`});
export const otpRetrySeconds=()=>otpGate.remainingSeconds();
export async function requestOtp({method='email',identifier,createUser=false,metadata={}}){
  if(method!=='email')throw new Error('Вход доступен только по электронной почте.');
  const body={email:identifier,create_user:!!createUser};
  if(createUser&&metadata&&Object.keys(metadata).length)body.data=metadata;
  return otpGate.send(async()=>{
    const res=await fetch(`${SUPABASE_URL}/auth/v1/otp`,{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)});
    try{return await parse(res,'Supabase Auth');}
    catch(error){if(error.status===429)error.retryAfter=res.headers.get('Retry-After');throw error;}
  });
}

export async function verifyOtp({method='email',identifier,token}){
  if(method!=='email')throw new Error('Вход доступен только по электронной почте.');
  const body={type:'email',token:String(token||'').trim(),email:identifier};
  const res=await fetch(`${SUPABASE_URL}/auth/v1/verify`,{method:'POST',headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const data=await parse(res,'Supabase Auth');
  if(data?.access_token)saveSession({...data,expires_at:Math.floor(Date.now()/1000)+(data.expires_in||3600)});
  return data;
}

export async function checkServerConnection(){
  if(!SUPABASE_URL||!SUPABASE_KEY)return false;
  try{
    const res=await fetch(`${SUPABASE_URL}/rest/v1/lit_profiles?select=id&limit=1`,{headers:{apikey:SUPABASE_KEY}});
    if(!res.ok)return false;
    await res.text();
    return true;
  }catch{return false;}
}

export async function rest(path,{method='GET',body,headers={}}={}){
  await ensureSession();
  const res=await fetch(`${SUPABASE_URL}/rest/v1/${path}`,{method,headers:{...authHeaders(body!==undefined),...headers},body:body===undefined?undefined:JSON.stringify(body)});
  return parse(res);
}
export async function rpc(name,body={}){
  return rest(`rpc/${name}`,{method:'POST',body,headers:{Prefer:'return=representation'}});
}
export async function getMyProfile(){
  await ensureSession(); if(!session?.user?.id)return null;
  const rows=await rest(`lit_profiles?id=eq.${session.user.id}&select=*`);return rows?.[0]||null;
}
export async function createMyProfile({username,nickname='',firstName='',lastName='',role='reader'}={}){
  await ensureSession(); if(!session?.user?.id)throw new Error('Нет облачной сессии');
  const cleanUsername=String(username||'').trim().replace(/^@/,'');
  if(!cleanUsername)throw new Error('Username обязателен');
  const rows=await rest('lit_profiles',{method:'POST',body:{
    id:session.user.id,
    username:cleanUsername,
    nickname:String(nickname||'').trim(),
    first_name:String(firstName||'').trim(),
    last_name:String(lastName||'').trim(),
    account_role:role==='author'?'author':'reader',
    author_verified:false,
    xp:0,
    reviewer_reputation:0
  },headers:{Prefer:'return=representation'}});
  return rows?.[0]||null;
}
export async function updateMyProfile(patch){
  await ensureSession(); if(!session?.user?.id)throw new Error('Нет облачной сессии');
  const editable=new Set(['username','nickname','first_name','last_name','bio','current_status','interests','favorite_topics','wanted_genres','unwanted_genres','avatar_path','banner_path']);
  if(Object.keys(patch).some(key=>!editable.has(key)))throw new Error('Недопустимое поле профиля');
  const rows=await rest(`lit_profiles?id=eq.${session.user.id}`,{method:'PATCH',body:patch,headers:{Prefer:'return=representation'}});
  if(!rows?.[0])throw new Error('Профиль не обновлён: проверьте права доступа');
  return rows[0];
}

export async function saveMyProfile({profile,favoriteBooks=[],socialLinks=[],preferences}){
  await ensureSession();if(!session?.user?.id)throw new Error('Нет облачной сессии');
  return rpc('lit_save_my_profile',{p_profile:profile,p_details:{favoriteBooks,socialLinks,preferences}});
}

export async function fetchDiscoveryCatalogs(){
  const [genres,topics,formats,audiences,tags]=await Promise.all([
    rest('lit_genres?active=eq.true&select=id,slug,name,parent_id,sort_order&order=sort_order.asc&limit=200'),
    rest('lit_topics?active=eq.true&select=id,slug,name,group_name,sort_order&order=group_name.asc,sort_order.asc&limit=300'),
    rest('lit_work_formats?active=eq.true&select=id,slug,name,sort_order&order=sort_order.asc&limit=100'),
    rest('lit_audience_segments?active=eq.true&select=id,slug,name,sort_order&order=sort_order.asc&limit=100'),
    rest('lit_tags?active=eq.true&select=id,slug,name,group_name,adult_only,content_warning,aliases,sort_order&order=group_name.asc,sort_order.asc&limit=1000')
  ]);return {genres:genres||[],topics:topics||[],formats:formats||[],audiences:audiences||[],tags:tags||[]};
}
export async function fetchMyProfileDetails(){
  await ensureSession();const me=session?.user?.id;if(!me)return {favoriteBooks:[],socialLinks:[],genrePreferences:[],topicPreferences:[],followers:0,following:0};
  await rpc('lit_evaluate_my_achievements').catch(()=>null);
  const [favoriteBooks,socialLinks,genrePreferences,topicPreferences,followers,following,achievementProgress,achievements,formatPreferences,audiencePreferences,tagPreferences]=await Promise.all([
    rest(`lit_profile_favorite_books?user_id=eq.${me}&select=id,title,author_name,cover_path,external_url,sort_order&order=sort_order.asc&limit=50`),
    rest(`lit_profile_social_links?user_id=eq.${me}&select=id,platform,label,url,sort_order&order=sort_order.asc&limit=50`),
    rest(`lit_profile_genre_preferences?user_id=eq.${me}&select=genre_id,preference&limit=300`),rest(`lit_profile_topic_preferences?user_id=eq.${me}&select=topic_id,preference&limit=300`),
    rest(`lit_follows?following_id=eq.${me}&select=follower_id&limit=1000`),rest(`lit_follows?follower_id=eq.${me}&select=following_id&limit=1000`),
    rest(`lit_user_achievements?user_id=eq.${me}&select=achievement_id,earned_at,progress,showcase_order&limit=100`),rest('lit_achievements?active=eq.true&select=id,slug,name,description,category,icon,rarity,condition_value&limit=100'),rest(`lit_profile_format_preferences?user_id=eq.${me}&select=format_id,preference&limit=100`),rest(`lit_profile_audience_preferences?user_id=eq.${me}&select=audience_id,preference&limit=100`),rest(`lit_profile_tag_preferences?user_id=eq.${me}&select=tag_id,preference&limit=1000`)
  ]);
  const progressMap=Object.fromEntries((achievementProgress||[]).map(row=>[row.achievement_id,row]));const userAchievements=(achievements||[]).map(item=>({...item,...(progressMap[item.id]||{progress:0,earned_at:null})}));
  return {favoriteBooks:favoriteBooks||[],socialLinks:socialLinks||[],genrePreferences:genrePreferences||[],topicPreferences:topicPreferences||[],followers:followers?.length||0,following:following?.length||0,achievements:userAchievements,formatPreferences:formatPreferences||[],audiencePreferences:audiencePreferences||[],tagPreferences:tagPreferences||[]};
}
export async function replaceMyTaxonomyV2Preferences(preferences){return rpc('lit_replace_my_taxonomy_v2_preferences',{p_formats:preferences.formats||[],p_audiences:preferences.audiences||[],p_tags:preferences.tags||[]});}
export async function replaceMyProfileDetails({favoriteBooks=[],socialLinks=[],preferences}){
  return rpc('lit_replace_my_profile_details',{p_books:favoriteBooks,p_links:socialLinks,p_wanted_genres:preferences.wantedGenres,p_unwanted_genres:preferences.unwantedGenres,p_wanted_topics:preferences.wantedTopics,p_unwanted_topics:preferences.unwantedTopics});
}

export async function uploadProfileMedia(kind,file){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Войдите в аккаунт');
  const {bucket,column}=profileMediaTarget(kind);validateProfileImage(file,kind==='avatar'?5_242_880:8_388_608);
  const previous=await getMyProfile();if(!previous)throw new Error('Профиль не найден');
  const extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'}[file.type];
  const path=`${me}/${kind}/${crypto.randomUUID()}.${extension}`;
  const url=await uploadPublicMedia(bucket,path,file);
  try{await updateMyProfile({[column]:path});}
  catch(error){
    try{await removePublicMedia(bucket,path);}catch(cleanupError){throw new Error(`${error.message}. Не удалось убрать незакреплённый файл: ${cleanupError.message}`,{cause:error});}
    throw error;
  }
  let cleanupWarning='';
  if(previous[column]&&String(previous[column]).startsWith(`${me}/`)){
    try{await removePublicMedia(bucket,previous[column]);}catch(error){cleanupWarning=`Изображение сохранено, но прежний файл не удалён: ${error.message}`;}
  }
  return {path,url,cleanupWarning};
}

function profileMediaTarget(kind){
  if(!['avatar','banner'].includes(kind))throw new TypeError('Неизвестный тип изображения профиля');
  return {bucket:kind==='banner'?'lit-profile-banners':'lit-avatars',column:kind==='banner'?'banner_path':'avatar_path'};
}
async function removePublicMedia(bucket,path){
  const response=await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}`,{method:'DELETE',headers:authHeaders(),body:JSON.stringify({prefixes:[path]})});
  await parse(response,'Supabase Storage');
}
export async function removeProfileMedia(kind){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Войдите в аккаунт');
  const {bucket,column}=profileMediaTarget(kind),previous=await getMyProfile();if(!previous)throw new Error('Профиль не найден');
  // Detach first: a storage error must never leave a profile pointing at a missing image.
  await updateMyProfile({[column]:null});
  let cleanupWarning='';
  if(previous[column]&&String(previous[column]).startsWith(`${me}/`)){
    try{await removePublicMedia(bucket,previous[column]);}catch(error){cleanupWarning=`Изображение удалено из профиля, но файл не удалён из Storage: ${error.message}`;}
  }
  return {path:'',url:'',cleanupWarning};
}

const inFilter=ids=>ids.map(x=>`\"${String(x).replaceAll('"','')}\"`).join(',');
export function publicObjectUrl(bucket,path){return `${SUPABASE_URL}/storage/v1/object/public/${bucket}/${String(path).split('/').map(encodeURIComponent).join('/')}`;}
async function uploadMedia(bucket,path,file,actor){
  await ensureSession(); if(!session?.access_token)throw new Error('Войдите в аккаунт');
  if(actor&&session.user?.id!==actor)throw new Error('Учётная запись изменилась во время загрузки');
  const res=await fetch(`${SUPABASE_URL}/storage/v1/object/${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:`Bearer ${session.access_token}`,'Content-Type':file.type||'application/octet-stream','x-upsert':'false'},body:file});
  await parse(res,'Supabase Storage');
}

export async function uploadCommunityMedia(path,file,actor){
  return uploadMedia('lit-community-media',path,file,actor);
}

export async function signCommunityMedia(path,actor){
  await ensureSession();
  if(!actor||session?.user?.id!==actor)throw new Error('Учётная запись изменилась');
  if(!/^[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.(png|jpg|webp|gif|mp4|webm)$/.test(path)){
    throw new Error('Недоступный путь файла');
  }
  const response=await fetch(`${SUPABASE_URL}/storage/v1/object/sign/lit-community-media/${path}`,{
    method:'POST',headers:authHeaders(),body:JSON.stringify({expiresIn:120})
  });
  const result=await parse(response,'Supabase Storage');
  return storageSignedUrl(SUPABASE_URL,result?.signedURL||result?.signedUrl,'lit-community-media');
}

export async function uploadPublicMedia(bucket,path,file){
  await uploadMedia(bucket,path,file);
  return publicObjectUrl(bucket,path);
}

export async function signWorkAsset(path,actor){
  await ensureSession();
  if(!session?.access_token||session.user?.id!==actor)throw new Error('Сессия изменилась');
  const response=await fetch(`${SUPABASE_URL}/storage/v1/object/sign/lit-work-assets/${path.split('/').map(encodeURIComponent).join('/')}`,{
    method:'POST',headers:authHeaders(),body:JSON.stringify({expiresIn:300})
  });
  const data=await parse(response,'Supabase Storage');
  return storageSignedUrl(SUPABASE_URL,data?.signedURL);
}

// Public RPC calls always use the publishable key, including after an expired session.
export async function guestRead(kind,data={}){
  const res=await fetch(`${SUPABASE_URL}/rest/v1/rpc/lit_guest_read`,{method:'POST',
    headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify({p_kind:kind,p_data:data})});
  return parse(res);
}

export async function guestAsset(bucket,path,expiresIn=120){
  const encoded=String(path).split('/').map(encodeURIComponent).join('/');
  const res=await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${encoded}`,{method:'POST',
    headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},body:JSON.stringify({expiresIn})});
  const result=await parse(res,'Supabase Storage');
  return storageSignedUrl(SUPABASE_URL,result?.signedURL||result?.signedUrl,bucket);
}

export async function guestPosts(id){
  const rows=id?[await guestRead('post',{id})].filter(Boolean):await guestRead('feed');
  return Promise.all(rows.map(async p=>({
    id:`cloud:${p.id}`,cloudId:p.id,cloud:true,authorId:p.author_id,author:p.nickname||p.username||'Пользователь',username:p.username||'',
    avatar:p.avatar_path?publicObjectUrl('lit-avatars',p.avatar_path):'',role:p.account_role==='author'?'Автор':'Читатель',
    text:p.body||'',postType:p.post_type,workId:p.work_id,likes:p.likes,comments:p.comments,createdAt:p.created_at,
    media:(await Promise.all((p.media||[]).map(async item=>{
      try{return {...item,url:await guestAsset('lit-post-media',item.storage_path)};}catch{return null;}
    }))).filter(Boolean)
  })));
}

export async function guestComments(id){
  const rows=await guestRead('comments',{id});
  return rows.map(c=>({id:c.id,author:c.nickname||c.username||'Пользователь',text:c.body,
    time:new Date(c.created_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'})}));
}

export async function followsProfile(id){
  const actor=(await ensureSession())?.user?.id;
  if(!actor||actor===id)return false;
  const rows=await rest(`lit_follows?follower_id=eq.${encodeURIComponent(actor)}&following_id=eq.${encodeURIComponent(id)}&select=following_id&limit=1`);
  return Boolean(rows?.length);
}

export async function setProfileFollow(id,follow){
  const actor=(await ensureSession())?.user?.id;
  if(!actor||actor===id)throw new Error('Войдите в аккаунт или выберите другой профиль');
  if(follow){
    await rest('lit_follows',{method:'POST',body:{follower_id:actor,following_id:id},
      headers:{Prefer:'resolution=ignore-duplicates,return=minimal'}});
  }else await rest(`lit_follows?follower_id=eq.${encodeURIComponent(actor)}&following_id=eq.${encodeURIComponent(id)}`,{method:'DELETE'});
}
export async function uploadWorkAsset(path,file,actor){
  await ensureSession();if(!session?.user?.id)throw new Error('Войдите в аккаунт');
  if(!String(path).startsWith(`${session.user.id}/`))path=`${session.user.id}/${path}`;
  await uploadMedia('lit-work-assets',path,file,actor||session.user.id);
  return {storagePath:path,url:workAssetRef(path)};
}

export async function fetchPublicFeed(){
  const posts=await rest('lit_posts?visibility=eq.public&select=id,author_id,post_type,body,work_id,version_id,created_at&order=created_at.desc&limit=50');
  return hydrateCloudPosts(posts);
}

// A permalink must resolve independently of the newest fifty feed entries.
export async function fetchCloudPost(postId){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(postId||''))throw new Error('Некорректная ссылка на пост');
  const posts=await rest(`lit_posts?id=eq.${postId}&visibility=eq.public&select=id,author_id,post_type,body,work_id,version_id,created_at&limit=1`);
  const hydrated=await hydrateCloudPosts(posts);
  return hydrated[0]||null;
}

const postAssetLinks=new Map();
async function signPostAsset(path){
  const actor=session?.user?.id||'guest';
  const key=actor+'/'+path;
  const cached=postAssetLinks.get(key);
  if(cached?.until>Date.now())return cached.request;
  if(postAssetLinks.size>=600)postAssetLinks.delete(postAssetLinks.keys().next().value);
  const encoded=String(path).split('/').map(encodeURIComponent).join('/');
  const request=fetch(`${SUPABASE_URL}/storage/v1/object/sign/lit-post-media/${encoded}`,{
    method:'POST',headers:authHeaders(),body:JSON.stringify({expiresIn:120})
  }).then(response=>parse(response,'Supabase Storage')).then(value=>
    storageSignedUrl(SUPABASE_URL,value?.signedURL||value?.signedUrl,'lit-post-media')).catch(()=>{
      postAssetLinks.delete(key);return '';
    });
  postAssetLinks.set(key,{request,until:Date.now()+100_000});
  return request;
}
async function hydrateCloudPosts(posts){
  if(!posts?.length)return [];
  const postIds=posts.map(p=>p.id);const authorIds=[...new Set(posts.map(p=>p.author_id))];
  const [profiles,media,likes,comments]=await Promise.all([
    rest(`lit_profiles?id=in.(${inFilter(authorIds)})&select=id,username,nickname,avatar_path,account_role,author_verified`),
    rest(`lit_post_media?post_id=in.(${inFilter(postIds)})&select=*&order=sort_order.asc`),
    rest(`lit_post_reactions?post_id=in.(${inFilter(postIds)})&select=post_id,user_id,reaction`),
    rest(`lit_comments?post_id=in.(${inFilter(postIds)})&select=id,post_id`)
  ]);
  const profileMap=Object.fromEntries((profiles||[]).map(p=>[p.id,p]));
  const attachments=await Promise.all((media||[]).map(async item=>({...item,url:await signPostAsset(item.storage_path)})));
  return posts.map(p=>{
    const prof=profileMap[p.author_id]||{};
    const pm=attachments.filter(item=>item.post_id===p.id&&item.url);
    return {id:`cloud:${p.id}`,cloudId:p.id,cloud:true,authorId:p.author_id,author:prof.nickname||prof.username||'Пользователь',username:prof.username||'',avatar:prof.avatar_path?publicObjectUrl('lit-avatars',prof.avatar_path):'',role:prof.account_role==='author'?'Автор':'Читатель',text:p.body||'',postType:p.post_type,workId:p.work_id||null,media:pm,likes:(likes||[]).filter(x=>x.post_id===p.id).length,comments:(comments||[]).filter(x=>x.post_id===p.id).length,createdAt:p.created_at};
  });
}

export async function createCloudPost({text,files=[]}){
  await ensureSession();if(!session?.user?.id)throw new Error('Сначала войдите в аккаунт');
  const inserted=await rest('lit_posts',{method:'POST',body:{author_id:session.user.id,post_type:files.length?'media':'text',body:text,visibility:'public'},headers:{Prefer:'return=representation'}});
  const post=inserted?.[0];if(!post)throw new Error('Не удалось создать пост');
  let order=0;
  for(const file of files){
    const safe=file.name.replace(/[^a-zA-Z0-9._-]+/g,'-');
    const path=`${session.user.id}/${post.id}/${Date.now()}-${order}-${safe}`;
    await uploadMedia('lit-post-media',path,file);
    await rest('lit_post_media',{method:'POST',body:{post_id:post.id,media_type:file.type.startsWith('video/')?'video':'image',storage_path:path,sort_order:order,alt_text:file.name}});
    order++;
  }
  return post;
}
export async function toggleCloudPostLike(postId){
  await ensureSession();if(!session?.user?.id)throw new Error('Сначала войдите');
  const existing=await rest(`lit_post_reactions?post_id=eq.${postId}&user_id=eq.${session.user.id}&select=post_id`);
  if(existing?.length)await rest(`lit_post_reactions?post_id=eq.${postId}&user_id=eq.${session.user.id}`,{method:'DELETE'});
  else await rest('lit_post_reactions',{method:'POST',body:{post_id:postId,user_id:session.user.id,reaction:'like'}});
}
export async function fetchPostComments(postId){
  const comments=await rest(`lit_comments?post_id=eq.${postId}&select=id,author_id,body,created_at&order=created_at.asc`);
  if(!comments?.length)return [];
  const ids=[...new Set(comments.map(c=>c.author_id))];
  const [profiles,reactions]=await Promise.all([
    rest(`lit_profiles?id=in.(${inFilter(ids)})&select=id,nickname,username,avatar_path`),
    rest(`lit_comment_reactions?comment_id=in.(${inFilter(comments.map(c=>c.id))})&select=comment_id,user_id,reaction`)
  ]);
  const pm=Object.fromEntries((profiles||[]).map(p=>[p.id,p]));
  return comments.map(c=>{const p=pm[c.author_id]||{};const rs=(reactions||[]).filter(r=>r.comment_id===c.id);const mine=rs.find(r=>r.user_id===session?.user?.id)?.reaction||null;return {id:c.id,ownerId:c.created_by,cloud:true,author:p.nickname||p.username||'Пользователь',text:c.body,createdAt:c.created_at,time:new Date(c.created_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}),myReaction:mine,reactions:{helpful:rs.filter(r=>r.reaction==='helpful').length,disagree:rs.filter(r=>r.reaction==='disagree').length,unhelpful:rs.filter(r=>r.reaction==='unhelpful').length}};});
}
export async function createCloudComment(postId,text){
  await ensureSession();if(!session?.user?.id)throw new Error('Сначала войдите');
  return rest('lit_comments',{method:'POST',body:{author_id:session.user.id,post_id:postId,body:text},headers:{Prefer:'return=representation'}});
}
export async function setCloudCommentReaction(commentId,reaction){
  await ensureSession();if(!session?.user?.id)throw new Error('Сначала войдите');
  const userId=session.user.id;
  const current=await rest(`lit_comment_reactions?comment_id=eq.${commentId}&user_id=eq.${userId}&select=reaction`);
  const previous=current?.[0]?.reaction||null;
  if(previous===reaction){
    await rest(`lit_comment_reactions?comment_id=eq.${commentId}&user_id=eq.${userId}`,{method:'DELETE'});
    return {reaction:null};
  }
  if(previous){
    await rest(`lit_comment_reactions?comment_id=eq.${commentId}&user_id=eq.${userId}`,{method:'PATCH',body:{reaction},headers:{Prefer:'return=minimal'}});
  }else{
    await rest('lit_comment_reactions',{method:'POST',body:{comment_id:commentId,user_id:userId,reaction},headers:{Prefer:'return=minimal'}});
  }
  return {reaction};
}


// ---- Literature notifications, moderation and closed-beta administration ----
export async function fetchNotifications(limit=40){
  await ensureSession();const me=session?.user?.id;if(!me)return [];
  const rows=await rest(`lit_notifications?user_id=eq.${me}&select=id,user_id,actor_id,kind,title,body,entity_type,entity_id,created_at,read_at&order=created_at.desc&limit=${Number(limit)||40}`);
  return rows||[];
}
export async function markNotificationRead(id){
  await ensureSession();const me=session?.user?.id;if(!me)return;
  return rest(`lit_notifications?id=eq.${encodeURIComponent(id)}&user_id=eq.${me}`,{method:'PATCH',body:{read_at:new Date().toISOString()},headers:{Prefer:'return=minimal'}});
}
export async function markAllNotificationsRead(){
  await ensureSession();const me=session?.user?.id;if(!me)return;
  return rest(`lit_notifications?user_id=eq.${me}&read_at=is.null`,{method:'PATCH',body:{read_at:new Date().toISOString()},headers:{Prefer:'return=minimal'}});
}
export function createReport({targetType,targetId,reason,details='',originalUrl='',disputedUrl='',standing='',operation=crypto.randomUUID()}){
  const id=String(targetId||'').replace(/^(?:cloud:|cloud-review:)/,'');
  return rpc('lit_account_portal',{p_action:'report.create',p_operation:operation,
    p_data:{kind:targetType,id,category:reason,details,original_url:originalUrl,disputed_url:disputedUrl,standing}});
}
export function requestAuthorVerification(note='',links=[],operation=crypto.randomUUID()){
  return rpc('lit_account_portal',{p_action:'author.submit',p_operation:operation,p_data:{body:note,links}});
}
export async function fetchMyVerificationRequests(){
  await ensureSession();const me=session?.user?.id;if(!me)return [];
  return rest(`lit_author_verification_requests?user_id=eq.${me}&select=*&order=created_at.desc&limit=10`);
}

// ---- Cloud literature core: works, versions, reviews and reading progress ----
const kindToDb=(kind)=>({Роман:'novel',Повесть:'novella',Рассказ:'story',Стихотворение:'poem',Фрагмент:'other'}[kind]||'other');
const kindFromDb=(kind)=>({novel:'Роман',novella:'Повесть',story:'Рассказ',poem:'Стихотворение',other:'Другое'}[kind]||'Другое');

async function listRows(query,{pageSize=100}={}){
  const results=[];
  for(let offset=0;;offset+=pageSize){
    const rows=await rest(`${query}&limit=${pageSize}&offset=${offset}`);
    if(!Array.isArray(rows))throw new Error('Сервер вернул некорректный список');
    results.push(...rows);
    if(rows.length<pageSize)return results;
  }
}

async function listWorkReviews(ids){
  const results=[],pageSize=100;
  for(let offset=0;;offset+=pageSize){
    const rows=await rpc('lit_list_work_reviews',{p_works:ids,p_limit:pageSize,p_offset:offset});
    results.push(...rows);
    if(rows.length<pageSize)return results;
  }
}

function workFromRows(w,v,profile,taxonomy){
  const meta=v.evaluation_meta||{},content=v.content||{};
  return {
    id:`cloud:${w.id}`,cloud:true,cloudId:w.id,cloudVersionId:v.id,authorId:w.author_id,
    author:profile?.nickname||profile?.username||'Автор',title:v.title||w.title,summary:w.summary||'',
    kind:kindFromDb(w.kind),genres:w.genres||[],tags:w.topics||[],cover:w.cover_path||'/assets/home/reading-cover.png',
    version:String(v.version_no),rating:0,ratingsCount:0,authorActivity:50,createdAt:w.created_at,
    minutes:Math.max(1,Math.ceil(String(v.plain_text||'').length/900)),
    publicationStatus:w.status==='published'&&v.published_at?'published':'draft',
    evaluationStatus:v.evaluation_open?'open':'closed',targetType:meta.targetType||'Фрагмент',
    evaluationTarget:meta.evaluationTarget||'Фрагмент',evaluationText:v.evaluation_excerpt||'',
    feedbackWanted:meta.feedbackWanted||[],content:v.plain_text||'',creationType:content.creationType||'work',
    editorMode:content.editorMode||'document',documentPages:content.documentPages||[],bookPages:content.bookPages||[],
    mediaLibrary:content.mediaLibrary||[],contentRating:w.content_rating||'general',topics:w.topics||[],
    formatId:w.format_id||null,writingStatus:content.publication?.status||w.writing_status||'draft',publication:content.publication,textStyles:content.textStyles,...taxonomy
  };
}

export async function guestWorks({id,author,query,offset=0}={}){
  const rows=id?[await guestRead('work',{id})].filter(Boolean):await guestRead('works',{author,query,offset});
  return rows.map(row=>({...workFromRows(row,{...row,id:row.version_id,content:{...row.content,publication:row.publication}},row,{}),
    authorUsername:row.username,createdAt:row.published_at,minutes:Math.max(1,Math.ceil(row.text_length/900)),guestFull:Boolean(id)}));
}

export async function fetchCloudLiterature(){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Войдите в аккаунт');
  const [works,fragments,draftRows]=await Promise.all([
    listRows('lit_works?select=id,author_id,title,summary,kind,status,genres,topics,content_rating,cover_path,format_id,created_at,writing_status&order=id'),
    listRows(`lit_fragments?author_id=eq.${me}&select=id,author_id,title,content,plain_text,visibility,evaluation_open,created_at,studio_draft_id&order=id`),
    listRows(`lit_studio_drafts?author_id=eq.${me}&select=id,work_id,fragment_id,revision,mutation_id,snapshot&order=id`)
  ]);
  const uiWorks=[],workDrafts=[],uiReviews=[];
  const draftWorkIds=new Set(draftRows.map(row=>row.work_id));
  const ownStates=new Map();
  for(let offset=0;offset<works.length;offset+=40){
    const group=works.slice(offset,offset+40);
    const ids=inFilter(group.map(w=>w.id));
    const [versions,profiles,reviews,genres,audiences,tags]=await Promise.all([
      listRows(`lit_work_versions?work_id=in.(${ids})&select=id,work_id,version_no,title,content,plain_text,evaluation_open,evaluation_excerpt,evaluation_meta,published_at,created_at&order=id`),
      rest(`lit_profiles?id=in.(${inFilter([...new Set(group.map(w=>w.author_id))])})&select=id,username,nickname`),
      listWorkReviews(group.map(work=>work.id)),
      listRows(`lit_work_genres?work_id=in.(${ids})&select=work_id,genre_id,is_primary&order=work_id,genre_id`),
      listRows(`lit_work_audiences?work_id=in.(${ids})&select=work_id,audience_id&order=work_id,audience_id`),
      listRows(`lit_work_tags?work_id=in.(${ids})&select=work_id,tag_id&order=work_id,tag_id`)
    ]);
    const profileById=new Map(profiles.map(profile=>[profile.id,profile]));
    const versionById=new Map(versions.map(version=>[version.id,version]));
    for(const work of group){
      const history=versions.filter(version=>version.work_id===work.id).sort((a,b)=>b.version_no-a.version_no);
      const published=work.status==='published'?history.find(version=>version.published_at):null;
      const taxonomy={
        genreIds:genres.filter(row=>row.work_id===work.id).sort((a,b)=>Number(b.is_primary)-Number(a.is_primary)).map(row=>row.genre_id),
        audienceIds:audiences.filter(row=>row.work_id===work.id).map(row=>row.audience_id),
        tagIds:tags.filter(row=>row.work_id===work.id).map(row=>row.tag_id)
      };
      if(published)uiWorks.push(workFromRows(work,published,profileById.get(work.author_id),taxonomy));
      if(work.author_id!==me)continue;
      const evaluation=history.find(version=>version.evaluation_open);
      ownStates.set(work.id,{publicationStatus:published?'published':'draft',evaluationStatus:evaluation?'open':'closed',version:String(published?.version_no||history[0]?.version_no||'0.1')});
      // Use the latest legacy document, skipping the new excerpt-only rows.
      const legacy=history.find(version=>version.content?.editorMode||version.published_at)||history[0];
      if(legacy&&!draftWorkIds.has(work.id)){
        const draft=workFromRows(work,legacy,profileById.get(work.author_id),taxonomy);
        if(evaluation)draft.evaluationText=evaluation.evaluation_excerpt||'';
        workDrafts.push({...draft,...ownStates.get(work.id),draftId:work.id,draftRevision:0});
      }
    }
    for(let start=0;start<reviews.length;start+=40){
      const batch=reviews.slice(start,start+40);
      const reviewerIds=[...new Set(batch.map(row=>row.reviewer_id).filter(Boolean))];
      const [reviewers,reactions]=await Promise.all([
        reviewerIds.length?rest(`lit_profiles?id=in.(${inFilter(reviewerIds)})&select=id,username,nickname`):[],
        listRows(`lit_review_reactions?review_id=in.(${inFilter(batch.map(row=>row.id))})&select=review_id,user_id,reaction&order=review_id,user_id`)
      ]);
      for(const row of batch){
        const reviewer=reviewers.find(profile=>profile.id===row.reviewer_id);
        const rs=reactions.filter(reaction=>reaction.review_id===row.id);
        uiReviews.push({
          id:`cloud-review:${row.id}`,cloud:true,cloudId:row.id,workId:`cloud:${row.work_id}`,
          versionId:row.version_id,version:String(row.version_no||versionById.get(row.version_id)?.version_no||''),scope:row.scope,
          authorId:row.anonymous&&row.reviewer_id!==me?null:row.reviewer_id,author:reviewer?.nickname||reviewer?.username||'Читатель',
          anonymous:!!row.anonymous,rating:Number(row.rating||0),comment:row.body||'',categories:row.category_ratings||{},
          annotations:row.annotations||[],reactions:{helpful:rs.filter(x=>x.reaction==='helpful').length,
            disagree:rs.filter(x=>x.reaction==='disagree').length,unhelpful:rs.filter(x=>x.reaction==='unhelpful').length},
          myReaction:rs.find(x=>x.user_id===me)?.reaction||null,createdAt:row.created_at
        });
      }
    }
  }
  for(const w of uiWorks){
    const rs=uiReviews.filter(r=>r.workId===w.id&&r.scope==='full'&&r.versionId===w.cloudVersionId);
    if(rs.length){w.rating=rs.reduce((a,r)=>a+r.rating,0)/rs.length;w.ratingsCount=rs.length;}
  }
  for(const fragment of fragments.filter(item=>!item.studio_draft_id)){
    workDrafts.push({id:`fragment:${fragment.id}`,draftId:fragment.id,draftRevision:0,fragmentCloudId:fragment.id,
      authorId:me,author:'Автор',title:fragment.title,kind:'Фрагмент',genres:[],summary:'',cover:'',version:'1',
      content:fragment.plain_text||'',creationType:'fragment',editorMode:fragment.content?.editorMode||'document',
      documentPages:fragment.content?.documentPages||[],bookPages:fragment.content?.bookPages||[],
      mediaLibrary:fragment.content?.mediaLibrary||[],publicationStatus:'draft',
      evaluationStatus:fragment.evaluation_open?'open':'closed',evaluationText:fragment.plain_text||'',
      feedbackWanted:[],createdAt:fragment.created_at});
  }
  for(const row of draftRows){
    const fragment=fragments.find(item=>item.id===row.fragment_id);
    workDrafts.push({...row.snapshot,id:row.snapshot.id||row.id,authorId:me,
      draftId:row.id,draftRevision:Number(row.revision),draftMutation:row.mutation_id,cloudId:row.work_id,
      fragmentCloudId:row.fragment_id,publicationStatus:'draft',evaluationStatus:fragment?.evaluation_open?'open':'closed',
      ...ownStates.get(row.work_id)});
  }
  uiReviews.sort((a,b)=>String(b.createdAt).localeCompare(String(a.createdAt)));
  return {works:uiWorks,reviews:uiReviews,drafts:workDrafts};
}

export async function saveCloudStudioDraft(snapshot,{id,revision,mutation,action,actor}){
  await ensureSession();
  if(!actor||session?.user?.id!==actor)throw new Error('Сессия изменилась');
  const result=await rpc('lit_save_studio_draft',{
    p_id:id,p_revision:revision,p_mutation:mutation,p_snapshot:snapshot,p_action:action,
    p_public:studioCommitPayload(snapshot,action,kindToDb(snapshot.kind))
  });
  if(result?.id!==id||!Number.isSafeInteger(Number(result.revision))||result.mutation_id!==mutation){
    throw new Error('Сервер не подтвердил сохранение черновика');
  }
  return result;
}

function ownDraft(work,actor){
  if(!actor||session?.user?.id!==actor||work.authorId!==actor)throw new Error('Черновик недоступен');
}
export async function fetchStudioHistory(work,actor){
  await ensureSession();
  ownDraft(work,actor);
  const [privateRows,publicRows]=await Promise.all([
    work.draftRevision?listRows(`lit_studio_checkpoints?draft_id=eq.${encodeURIComponent(work.draftId)}&author_id=eq.${actor}&select=id,name,comment,created_at,revision&order=created_at.desc`):[],
    work.cloudId?listRows(`lit_work_versions?work_id=eq.${encodeURIComponent(work.cloudId)}&published_at=not.is.null&select=id,title,version_no,created_at,published_at,content&order=version_no.desc`):[]
  ]);
  return [...privateRows.map(row=>({...row,source:'checkpoint'})),...publicRows.filter(row=>row.published_at).map(row=>({
    id:row.id,source:'published',name:row.content?.publication?.edition||row.title,version:row.version_no,created_at:row.created_at||row.published_at
  }))].sort((a,b)=>String(b.created_at).localeCompare(String(a.created_at)));
}

export async function createStudioCheckpoint(work,actor,{name,comment,id}){
  await ensureSession();ownDraft(work,actor);
  return rpc('lit_create_studio_checkpoint',{p_draft:work.draftId,p_revision:work.draftRevision,p_id:id,p_name:name,p_comment:comment});
}

export async function fetchStudioVersion(work,actor,source,id){
  await ensureSession();ownDraft(work,actor);
  const clean=encodeURIComponent(id);
  const rows=source==='checkpoint'
    ?await rest(`lit_studio_checkpoints?id=eq.${clean}&draft_id=eq.${encodeURIComponent(work.draftId)}&author_id=eq.${actor}&select=id,snapshot&limit=1`)
    :await rest(`lit_work_versions?id=eq.${clean}&work_id=eq.${encodeURIComponent(work.cloudId)}&published_at=not.is.null&select=id,title,plain_text,content,published_at&limit=1`);
  const row=rows?.[0];
  if(!row||source!=='checkpoint'&&!row.published_at)throw new Error('Версия недоступна');
  return source==='checkpoint'?row.snapshot:{...row.content,title:row.title,content:row.plain_text};
}

export async function saveCloudReview({work,review}){
  if(!work?.cloudId||!work?.cloudVersionId)throw new Error('Для рецензии нужна облачная версия');
  return rpc('lit_save_work_review',{p_review:{work_id:work.cloudId,version_id:work.cloudVersionId,
    scope:review.scope||'evaluation',anonymous:!!review.anonymous,rating:Number(review.rating||0),
    category_ratings:review.categories||{},body:review.comment||'',annotations:review.annotations||[]}});
}

export async function setCloudReviewReaction(reviewId,reaction){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Сначала войдите');
  const current=await rest(`lit_review_reactions?review_id=eq.${reviewId}&user_id=eq.${me}&select=reaction`);const previous=current?.[0]?.reaction||null;
  if(previous===reaction){await rest(`lit_review_reactions?review_id=eq.${reviewId}&user_id=eq.${me}`,{method:'DELETE'});return null;}
  if(previous)await rest(`lit_review_reactions?review_id=eq.${reviewId}&user_id=eq.${me}`,{method:'PATCH',body:{reaction},headers:{Prefer:'return=minimal'}});
  else await rest('lit_review_reactions',{method:'POST',body:{review_id:reviewId,user_id:me,reaction},headers:{Prefer:'return=minimal'}});
  return reaction;
}

export async function saveCloudReadingProgress(work,{progress=0,status='reading'}={}){
  await ensureSession();const me=session?.user?.id;if(!me||!work?.cloudId)return;
  const row={user_id:me,work_id:work.cloudId,version_id:work.cloudVersionId||null,status,progress:Math.max(0,Math.min(100,Number(progress)||0)),last_position:0,updated_at:new Date().toISOString()};
  return rest('lit_reading_progress?on_conflict=user_id,work_id',{method:'POST',body:row,headers:{Prefer:'resolution=merge-duplicates,return=minimal'}});
}

export async function createEvaluationSession(targetCount){
  const rows=await rpc('lit_create_evaluation_session',{p_target_count:targetCount});
  if(!rows?.length)throw new Error('Сессия не содержит текстов');
  return {id:rows[0].session_id,items:rows.map(row=>({position:row.item_id,workId:`cloud:${row.work_id}`,cloudWorkId:row.work_id,versionId:row.version_id,title:row.title,plainText:row.plain_text,status:'pending'}))};
}
export async function completeEvaluationItem(sessionId,position){return rpc('lit_complete_evaluation_item',{p_session:sessionId,p_position:position});}
export async function fetchEvaluationCatalog({limit=24,offset=0,filters={}}={}){
  const kinds=(filters.kinds||[]).map(kind=>kind==='Фрагмент'?'fragment':kindToDb(kind));
  const rows=await rpc('lit_list_evaluation_excerpts',{p_limit:limit,p_offset:offset,
    p_filters:{...filters,kinds}});
  return rows.map(row=>({
    fragmentId:row.fragment_id,versionId:row.fragment_id?`fragment:${row.fragment_id}`:row.version_id,
    cloudVersionId:row.version_id,cloudWorkId:row.work_id,workId:row.work_id?`cloud:${row.work_id}`:`fragment:${row.fragment_id}`,
    title:row.title,version:String(row.version_no||''),summary:row.fragment_id?'Фрагмент':'',
    genres:row.genres||[],topics:[],plainText:row.plain_text||'',minutes:Math.max(1,Math.ceil((row.plain_text||'').length/900)),createdAt:row.created_at
  }));
}
export async function createCloudAnnotation(annotation){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Войдите в аккаунт');
  const rows=await rest('lit_review_annotations',{method:'POST',body:{reviewer_id:me,work_id:annotation.workId||null,version_id:annotation.versionId||null,fragment_id:annotation.fragmentId||null,annotation_type:annotation.type,block_id:annotation.blockId||null,start_offset:annotation.startOffset,end_offset:annotation.endOffset,selected_text:annotation.selectedText,prefix_text:annotation.prefixText||null,suffix_text:annotation.suffixText||null,body:annotation.body||''},headers:{Prefer:'return=representation'}});return rows?.[0];
}
export async function deleteCloudAnnotation(id){return rest(`lit_review_annotations?id=eq.${encodeURIComponent(id)}`,{method:'DELETE'});}
export async function fetchAuthorFeedback(){
  await ensureSession();const me=session?.user?.id;if(!me)return [];
  const works=await rest(`lit_works?author_id=eq.${me}&select=id&limit=200`);if(!works?.length)return [];
  return rest(`lit_review_annotations?work_id=in.(${inFilter(works.map(work=>work.id))})&select=id,reviewer_id,work_id,version_id,fragment_id,annotation_type,selected_text,body,created_at&order=created_at.desc&limit=200`);
}

// ---- Real user search, conversations and messages ----
export async function findProfileByUsername(username){
  await ensureSession();if(!session?.user?.id)throw new Error('Сначала войдите');
  const q=encodeURIComponent(String(username||'').trim().replace(/^@/,'').replace(/[,*()]/g,''));
  if(!q)return null;
  const rows=await rest(`lit_profiles?username=ilike.${q}&select=id,username,nickname,avatar_path,account_role,author_verified&limit=1`);
  return rows?.[0]||null;
}
export async function getOrCreateDirectConversation(otherUserId){
  await ensureSession();if(!session?.user?.id)throw new Error('Сначала войдите');
  return rpc('lit_get_or_create_direct_conversation',{p_other:otherUserId});
}
export async function createCloudGroupConversation(title,memberIds=[],workId=null,clientId=crypto.randomUUID()){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Сначала войдите');
  let rows;
  try{rows=await rest('lit_conversations',{method:'POST',body:{id:clientId,conversation_type:'project',title,created_by:me,work_id:workId||null},headers:{Prefer:'return=representation'}});}
  catch(error){if(error.status!==409)throw error;rows=await rest(`lit_conversations?id=eq.${clientId}&created_by=eq.${me}&select=id&limit=1`);}
  const c=rows?.[0];if(!c)throw new Error('Не удалось создать группу');
  const unique=[...new Set([me,...memberIds.filter(Boolean)])];
  await rest('lit_conversation_members?on_conflict=conversation_id,user_id',{method:'POST',body:unique.map(id=>({conversation_id:c.id,user_id:id,role:id===me?'owner':'member'})),headers:{Prefer:'resolution=ignore-duplicates'}});
  return c.id;
}
export async function fetchMyConversations(){
  await ensureSession();const me=session?.user?.id;if(!me)return {threads:[],people:[]};
  const own=await rest(`lit_conversation_members?user_id=eq.${me}&select=conversation_id,role`);
  const ids=[...new Set((own||[]).map(x=>x.conversation_id))];
  if(!ids.length)return {threads:[],people:[]};
  const [convs,members]=await Promise.all([
    rest(`lit_conversations?id=in.(${inFilter(ids)})&select=id,conversation_type,title,created_by,work_id,created_at&order=created_at.desc`),
    rest(`lit_conversation_members?conversation_id=in.(${inFilter(ids)})&select=conversation_id,user_id,role,joined_at`)
  ]);
  const userIds=[...new Set((members||[]).map(x=>x.user_id))];
  const profiles=userIds.length?await rest(`lit_profiles?id=in.(${inFilter(userIds)})&select=id,username,nickname,avatar_path,account_role,author_verified`):[];
  const pmap=Object.fromEntries((profiles||[]).map(p=>[p.id,p]));
  const threads=(convs||[]).map(c=>{
    const cm=(members||[]).filter(m=>m.conversation_id===c.id);
    const others=cm.filter(m=>m.user_id!==me).map(m=>pmap[m.user_id]).filter(Boolean);
    const direct=c.conversation_type==='direct';
    const title=direct?(others[0]?.nickname||others[0]?.username||'Пользователь'):(c.title||'Группа');
    return {id:c.id,ownerId:c.created_by,cloud:true,type:direct?'dm':'group',title,memberIds:others.map(p=>p.id),members:others.map(p=>({id:p.id,name:p.nickname||p.username,username:p.username,avatar:p.avatar_path?publicObjectUrl('lit-avatars',p.avatar_path):'',role:p.account_role,online:null})),messages:[],callsEnabled:direct};
  });
  const people=(profiles||[]).filter(p=>p.id!==me).map(p=>({id:p.id,name:p.nickname||p.username,username:p.username,avatar:p.avatar_path?publicObjectUrl('lit-avatars',p.avatar_path):'',role:p.account_role,online:null}));
  return {threads,people};
}
export async function fetchConversationMessages(conversationId){
  await ensureSession();const me=session?.user?.id;if(!me)return [];
  const rows=await rest(`lit_messages?conversation_id=eq.${conversationId}&select=id,sender_id,body,created_at,edited_at,reply_to,is_important,metadata&order=created_at.desc,id.desc&limit=250`);
  if(!rows?.length)return [];
  const ids=[...new Set(rows.map(x=>x.sender_id))];
  const profiles=await rest(`lit_profiles?id=in.(${inFilter(ids)})&select=id,nickname,username`);
  const pm=Object.fromEntries((profiles||[]).map(p=>[p.id,p]));
  return rows.slice().reverse().map(row=>chatMessageDto({...pm[row.sender_id],...row},me));
}
export function chatMessageDto(row,actor){
  const removed=row.removed||row.metadata?.literary_deleted===true;
  return {id:row.id,fromId:row.sender_id,from:row.nickname||row.username||'Пользователь',text:removed?'Сообщение удалено':row.body,
    time:new Date(row.created_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'}),createdAt:row.created_at,editedAt:row.edited_at,
    reply:row.reply_to||null,pinned:row.is_important===true,forwarded:Boolean(row.metadata?.literary_forward),removed,mine:row.sender_id===actor};
}
export function messengerCommand(thread,action,data){
  return rpc('lit_messenger_command',{p_thread:thread,p_action:action,p_data:data});
}
export async function sendCloudMessage(conversationId,text,clientId=crypto.randomUUID(),reply){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Сначала войдите');
  try{return await rest('lit_messages',{method:'POST',body:{id:clientId,conversation_id:conversationId,sender_id:me,body:text,...(reply?{reply_to:reply}:{})},headers:{Prefer:'return=representation'}});}
  catch(error){
    if(error.status!==409)throw error;
    const rows=await rest(`lit_messages?id=eq.${clientId}&conversation_id=eq.${conversationId}&sender_id=eq.${me}&select=id,sender_id,body,created_at&limit=1`);
    if(!rows?.length)throw error;return rows;
  }
}

// ---- Real WebRTC call signaling persisted in Supabase ----
export async function getConversationPeer(conversationId){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Сначала войдите');
  const members=await rest(`lit_conversation_members?conversation_id=eq.${conversationId}&select=user_id`);
  const ids=(members||[]).map(x=>x.user_id).filter(id=>id!==me);
  if(ids.length!==1)throw new Error('В этой версии реальный звонок работает только один-на-один');
  const profiles=await rest(`lit_profiles?id=eq.${ids[0]}&select=id,username,nickname,avatar_path&limit=1`);
  return profiles?.[0]||{id:ids[0],username:'',nickname:'Пользователь'};
}
export async function createCloudCall(conversationId,mode='audio'){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Сначала войдите');
  const rows=await rest('lit_calls',{method:'POST',body:{conversation_id:conversationId,started_by:me,mode:mode==='video'?'video':'audio',status:'ringing'},headers:{Prefer:'return=representation'}});
  return rows?.[0]||null;
}
export async function fetchIncomingCalls(){
  await ensureSession();const me=session?.user?.id;if(!me)return [];
  const rows=await rest(`lit_calls?status=eq.ringing&started_by=neq.${me}&select=id,conversation_id,started_by,mode,status,created_at&order=created_at.desc&limit=5`);
  if(!rows?.length)return [];
  const starters=[...new Set(rows.map(x=>x.started_by))];
  const profiles=await rest(`lit_profiles?id=in.(${inFilter(starters)})&select=id,username,nickname,avatar_path`);
  const pm=Object.fromEntries((profiles||[]).map(p=>[p.id,p]));
  return rows.map(c=>({...c,caller:pm[c.started_by]||null}));
}
export async function getCloudCall(callId){
  const rows=await rest(`lit_calls?id=eq.${callId}&select=*&limit=1`);return rows?.[0]||null;
}
export async function setCloudCallStatus(callId,status){
  const patch={status};if(status==='active')patch.answered_at=new Date().toISOString();if(['ended','declined','missed'].includes(status))patch.ended_at=new Date().toISOString();
  const rows=await rest(`lit_calls?id=eq.${callId}`,{method:'PATCH',body:patch,headers:{Prefer:'return=representation'}});return rows?.[0]||null;
}
export async function sendCloudCallSignal(callId,recipientId,signalType,payload={}){
  await ensureSession();const me=session?.user?.id;if(!me)throw new Error('Сначала войдите');
  return rest('lit_call_signals',{method:'POST',body:{call_id:callId,sender_id:me,recipient_id:recipientId,signal_type:signalType,payload},headers:{Prefer:'return=minimal'}});
}
export async function fetchCloudCallSignals(callId,afterId=0){
  await ensureSession();const me=session?.user?.id;if(!me)return [];
  return rest(`lit_call_signals?call_id=eq.${callId}&recipient_id=eq.${me}&id=gt.${Number(afterId)||0}&select=id,call_id,sender_id,recipient_id,signal_type,payload,created_at&order=id.asc`);
}

export async function uploadAdBanner(file){
  const extensions={'image/jpeg':'jpg','image/png':'png','image/webp':'webp'};
  const extension=extensions[file.type];
  if(!extension||file.size>5242880)throw new Error('Выберите JPEG, PNG или WebP до 5 МиБ.');
  await ensureSession();
  const actor=session?.user?.id;
  if(!actor)throw new Error('Сначала войдите в аккаунт.');
  const path=actor+'/'+crypto.randomUUID()+'.'+extension;
  await uploadMedia('lit-ad-banners',path,file,actor);
  return path;
}

export async function signAdBanner(path,actor){
  await ensureSession();
  if(session?.user?.id!==actor||!/^[-a-f0-9]{36}\/[-a-f0-9]{36}\.(jpg|png|webp)$/.test(path)){
    throw new Error('Рекламное изображение недоступно.');
  }
  const bucket='lit-ad-banners';
  const response=await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${bucket}/${path}`,{
    method:'POST',headers:authHeaders(),body:JSON.stringify({expiresIn:60})
  });
  const result=await parse(response,'Supabase Storage');
  return storageSignedUrl(SUPABASE_URL,result?.signedURL||result?.signedUrl,bucket);
}
