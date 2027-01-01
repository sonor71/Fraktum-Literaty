export const NAVIGATION_PAGES=new Set(['home','evaluate','evaluation','read','work','reader','library','create','notes','communities','community','developers','messages','profile','public-profile','premium','analytics','admin','assistance','feedback']);
export const POST_UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COMMUNITY_PATH=/^\/community\/([a-z0-9][a-z0-9-]{1,47}[a-z0-9])(?:\/(overview|feed|discussions|chat|books|members|events|projects|voice|wiki|bots|info|manage)(?:\/([a-z0-9][a-z0-9-]{1,63}))?)?\/?$/i;

const wikiSlug=/^[a-z0-9][a-z0-9-]{1,63}$/i;
const validEntry=(section,id)=>section==='wiki'?wikiSlug.test(id||''):POST_UUID.test(id||'');

export function routeFromLocation(location){
  const club=String(location.pathname||'').match(COMMUNITY_PATH);
  if(club){
    const search=new globalThis.URLSearchParams(location.search||'');
    const reply=search.get('reply')||'';
    return {page:'community',selectedCommunityId:club[1].toLowerCase(),communitySection:club[2]||'overview',
      communityEntryId:validEntry(club[2],club[3])?club[3].toLowerCase():null,communityReplyId:POST_UUID.test(reply)?reply.toLowerCase():null};
  }
  const post=String(location.pathname||'').match(/^\/post\/([^/]+)\/?$/);
  if(post)return {page:'post',postId:POST_UUID.test(post[1])?post[1]:null};
  const work=String(location.pathname||'').match(/^\/(work|read)\/([^/]+)\/?$/);
  if(work)return {page:work[1]==='work'?'work':'reader',selectedWorkId:POST_UUID.test(work[2])?'cloud:'+work[2].toLowerCase():null};
  const profile=String(location.pathname||'').match(/^\/author\/([A-Za-z0-9._-]{1,48})\/?$/);
  if(profile)return {page:'public-profile',publicUsername:profile[1]};
  const page=String(location.hash||'').replace(/^#\/?/,'');
  const room=page.match(/^create\/collaboration\/([^/]+)$/);
  if(room&&(room[1]==='inbox'||POST_UUID.test(room[1])))return {page:'create',collaborationId:room[1].toLowerCase()};
  return {page:NAVIGATION_PAGES.has(page)?page:'home'};
}

export function routeUrl(route){
  if(route.page==='community'){
    const address=String(route.selectedCommunityId||'');
    const section=route.communitySection||'overview';
    const entry=validEntry(section,route.communityEntryId)?'/'+route.communityEntryId:'';
    const reply=POST_UUID.test(route.communityReplyId||'')?'?reply='+route.communityReplyId:'';
    const url=`/community/${address}${section==='overview'?'':'/'+section}${entry}`;
    if(COMMUNITY_PATH.test(url))return url+reply;
  }
  if(['work','reader'].includes(route.page)){
    const id=String(route.selectedWorkId||'').replace(/^cloud:/,'');
    if(POST_UUID.test(id))return `/${route.page==='reader'?'read':'work'}/${id}`;
  }
  if(route.page==='public-profile'&&/^[A-Za-z0-9._-]{1,48}$/.test(route.publicUsername||''))return '/author/'+route.publicUsername;
  if(route.page==='post'&&POST_UUID.test(route.postId||''))return `/post/${route.postId}`;
  if(route.page==='create'&&(route.collaborationId==='inbox'||POST_UUID.test(route.collaborationId||''))){
    return `/#/create/collaboration/${route.collaborationId}`;
  }
  return `/#/${NAVIGATION_PAGES.has(route.page)?route.page:'home'}`;
}

// Only the page participates. The persistent navigation and chat remain still.
export function transitionPage(update,{document:doc=globalThis.document,reducedMotion=false}={}){
  if(reducedMotion){update();return Promise.resolve();}
  if(typeof doc.startViewTransition==='function'){
    const transition=doc.startViewTransition(update);
    // A transition can be skipped by the browser; rendering errors still reach
    // the caller through updateCallbackDone.
    transition.ready?.catch(()=>{});
    transition.finished?.catch(()=>{});
    return transition.updateCallbackDone;
  }
  update();
  const page=doc.querySelector('.page');
  if(page){
    page.classList.add('navigation-enter');
    page.addEventListener('animationend',()=>page.classList.remove('navigation-enter'),{once:true});
  }
  return Promise.resolve();
}
