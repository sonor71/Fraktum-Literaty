import {publicPages,guestActions,guestForms} from './auth/GuestAccess.js';
import {guestRead,guestPosts,guestWorks,guestComments,guestAsset,followsProfile,setProfileFollow} from './cloud.js';
import {legalFooter} from './legal/routes.js';
import {mountPremium} from './monetization/Premium.js';
import {fetchIssuedIce} from './webrtc-config.js';
import {mountAdministration} from './administration/AdminWorkspace.js';
import {mountAssistance} from './administration/Assistance.js';
import {administrationApi} from './administration/AdministrationApi.js';
import {options as adminOptions} from './administration/AdminViews.js';
import {mountCommunity} from './communities/CommunityController.js';
import {communityApi} from './communities/CommunityApi.js';
import {mountCollaborationPane} from './editor/CollaborationPane.js';
import {alignedPosition,groupDelta} from './editor/CanvasGeometry.js';
import {normalizedTextStyle,pageRoles,studioStyles,styleDialog,templates} from './editor/StudioStyles.js';
import {publicationForm,publicationInput} from './publishing/PublicationView.js';
import {applyPlanningCard,applyPlanningLink,planningForm,planningOf} from './editor/StudioPlanning.js';
import {manuscriptStats,recordWritingDelta} from './editor/ManuscriptStats.js';
import {exportForm,exportWarnings} from './publishing/ExportView.js';
import {importFileForm,importPreview} from './publishing/ImportView.js';
import {materializePagination,setPageText} from './editor/PageReflow.js';
import {normalizePaper,paperSizes} from './editor/Paper.js';
import {renderPageNotes} from './editor/PageNotes.js';
import {mountReaderPages} from './editor/ReaderPages.js';
import {state,update,save,xpToLevel,normalizeWork,clearAccountState,restoreAccountState} from './state.js';
import {ANNOTATION_TYPES,FEEDBACK_CATEGORIES} from './data.js';
import * as pages from './pages.js';
import {esc,modal,toast} from './ui.js';
import {showFeedback,withOperation} from './feedback/OperationFeedback.js';
import {ensureSession,getSession,signOut,getMyProfile,updateMyProfile,fetchPublicFeed,createCloudPost,toggleCloudPostLike,fetchPostComments,createCloudComment,setCloudCommentReaction,isCloudAuthenticated,requestOtp,otpRetrySeconds,verifyOtp,createMyProfile,findProfileByUsername,getOrCreateDirectConversation,getConversationPeer,createCloudCall,fetchIncomingCalls,getCloudCall,setCloudCallStatus,sendCloudCallSignal,fetchCloudCallSignals,fetchNotifications,markNotificationRead,markAllNotificationsRead,createReport,requestAuthorVerification,fetchMyVerificationRequests,fetchCloudLiterature,saveCloudStudioDraft,signWorkAsset,saveCloudReview,setCloudReviewReaction,saveCloudReadingProgress,uploadWorkAsset,publicObjectUrl,fetchDiscoveryCatalogs,fetchMyProfileDetails,replaceMyProfileDetails,uploadProfileMedia,createEvaluationSession,completeEvaluationItem,fetchEvaluationCatalog,createCloudAnnotation,deleteCloudAnnotation,fetchAuthorFeedback,rpc} from './cloud.js';
import {AssetService} from './editor/AssetService.js';
import {CallSession,CALL_STATUS_LABELS} from './CallSession.js';
import {chapterRange,duplicateChapter,duplicatePage,pageLabel} from './editor/StudioStructure.js';
import {createPageHistory} from './editor/PageHistory.js';
import {normalizeMediaObject,workPages} from './editor/MediaModel.js';
import {attachEditorImageStatus} from './editor/ImageStatus.js';
import {createSaveQueue} from './editor/SaveQueue.js';
import {config} from './config.js';
import {createDraftJournal,draftIdentity,studioSnapshot,copyRecoveredDraft,recoverStudioDrafts} from './editor/StudioDraft.js';
import {createWorkImageLoader,workAssetPath,workImageAttributes} from './editor/WorkAsset.js';
import {hasLegacyRecovery,legacyImageFile,legacyRecoveryKeys,replaceLegacyReferences} from './editor/LegacyMediaRecovery.js';
import {profileEditor} from './profile/ProfileEditor.js';
import {normalizePreferences,normalizeUrl,parseRows,profilePayload} from './profile/ProfileService.js';
import {cropProfileImage} from './profile/ProfileMediaService.js';
import {removeProfileMedia,saveMyProfile} from './cloud.js';
import {profileMediaState} from './profile/ProfileService.js';
import {captureTextAnchor} from './annotations/TextAnchor.js';
import {mountRichText,runTextCommand,applyTextTool,textTools,setTextExclusions,textSnapshot,focusText,readTextDocument,readImportedDocument,findText,replaceDocumentText,paginateBody,insertInlineIllustration,joinTextDocuments,updateTextDocument,hasSelectedIllustration,removeSelectedIllustration} from './editor/RichText.js';
import {sanitizeHtml} from './security/SanitizeHtml.js';
import {advanceSession,createLocalSession,validateSessionSize} from './evaluation/EvaluationService.js';
import {fetchCloudPost,fetchStudioHistory,fetchStudioVersion,createStudioCheckpoint} from './cloud.js';
import {NAVIGATION_PAGES,routeFromLocation,routeUrl,transitionPage} from './navigation/Navigation.js';
import {sharePost} from './navigation/SharePost.js';
import {ChatController} from './chat/ChatController.js';
import {PollingChatTransport} from './chat/ChatTransport.js';
import {SupabaseChatRepository} from './chat/SupabaseChatRepository.js';
import {ModalLifecycle} from './motion/ModalLifecycle.js';

const app=document.querySelector('#app');
const communicationEndpoint=globalThis.__FRAKTUM_CONFIG__?.VITE_COMMUNICATION_URL;
let groupCall,groupCallLoading=false;
const groupCallActive=()=>groupCallLoading||groupCall?.active;
async function joinGroupCall(scope,id,title,mode){
  if(activeRtc||callStarting||groupCallActive())throw new Error('Сначала завершите текущий звонок');
  groupCallLoading=true;
  const actor=state.user?.id;
  try{
    if(!groupCall){
      const {GroupCall}=await import('./communication/GroupCall.js');
      groupCall=new GroupCall({endpoint:communicationEndpoint,token:async()=>(await ensureSession())?.access_token,report:showFeedback});
    }
    if(!actor||state.user?.id!==actor)return;
    await groupCall.join(scope,id,title,mode);
  }finally{groupCallLoading=false;}
}
state.collaborationAvailable=Boolean(config.collaborationUrl);
const modalLifecycle=new ModalLifecycle({root:app,onClose:()=>update(s=>s.ui.modal=null,{persist:false})});
const chat=new ChatController({transport:new PollingChatTransport(new SupabaseChatRepository({getUser:()=>state.user,getPeople:()=>state.peopleDirectory})),getState:()=>state,update,report:showFeedback});
let signupRole=null;
let loginMode=false;
let forceAuthScreen=false;
let otpControlsTimer=null;
let otpPending=null;
let cloudFeedLoaded=false;
let readerFont=18;
let readerTheme=0;
let selectedTextAnchor=null;
const richEditors=new Map();
let activeTextEditor=null;
let studioTextFocus=null;
let disconnectReaderPages=null;
let disconnectReadingProgress=null;
let wrapResizePending=false;
let selectedCanvasObject=null;
const selectedCanvasIds=new Set();
let canvasSelectionScope=null;
const PAGE_CANVAS_W=760;
const PAGE_CANVAS_H=1080;
const studioTimers=new Map();
const draftJournal=createDraftJournal(localStorage,config.supabaseUrl);
const workImages=createWorkImageLoader((path,actor)=>actor==='guest'?guestAsset('lit-work-assets',path,300):signWorkAsset(path,actor));
const unprotectedDrafts=new Set();
const queueStudioSave=createSaveQueue();
let bookFlipLocked=false;
let swipeStartX=null;
let authReady=false;
let incomingCallTimer=null;
let notificationsTimer=null;
let activeRtc=null;
let callStarting=false;
let pendingIncomingCallId=null;
let incomingCallPolling=false;
const seenIncomingCalls=new Set();
const workAssets=new AssetService({
  upload:uploadWorkAsset
});
const editorRoot=createPageHistory({
  readContext:()=>{
    const ctx=currentCanvasState();
    return ctx&&{key:`${ctx.w.id}:${ctx.w.editorMode}`,pages:workPages(ctx.w),index:ctx.idx,work:ctx.w};
  },
  apply:target=>{
    state.ui.bookPageIndex=target.index;
    state.ui.canvasSelectedObjectId=target.objectId||null;
    studioTextFocus=target.text||null;
    render();
  },
  onChange:change=>{
    const work=currentCanvasState()?.w;
    if(work&&change?.before)recordWritingDelta(work,change.before,change.after,plainObjectText);
    if(work)scheduleStudioAutosave(work,change);
  }
});
document.addEventListener('keydown',event=>{
  if(typeof event.key!=='string')return;
  const key=event.key.toLowerCase();
  if(!(event.ctrlKey||event.metaKey)||!['z','y'].includes(key)||!document.querySelector('#freePageCanvas'))return;
  if(event.target.closest?.('input,textarea,[contenteditable="true"]'))return;
  event.preventDefault();event.stopImmediatePropagation();
  if(key==='y'||event.shiftKey)editorRoot.redo();else editorRoot.undo();
},true);

let closeCollaboration=null,collaborationNode=null,collaborationActor=null;
function detachCollaboration(){
  closeCollaboration?.();closeCollaboration=null;collaborationNode=null;collaborationActor=null;
}
const listCollaboration=()=>rpc('lit_list_collaboration');
function attachCollaboration(){
  const slot=app.querySelector('#collaborationHost');
  const actor=state.user?.id;
  if(!slot||!actor){detachCollaboration();return;}
  if(collaborationNode?.dataset.room===slot.dataset.room&&collaborationActor===actor){slot.replaceWith(collaborationNode);return;}
  detachCollaboration();
  collaborationNode=slot;collaborationActor=actor;
  closeCollaboration=mountCollaborationPane(slot,{
    actor,url:config.collaborationUrl,token:async()=>{const session=await ensureSession();return session?.user?.id===actor?session.access_token:null;},
    list:listCollaboration,search:findProfileByUsername,images:root=>workImages.attach(root),
    open:id=>go('create',{route:{collaborationId:id}}),export:(work,format)=>exportCollaborativeSnapshot(work,format,actor),
    members:id=>rpc('lit_collaboration_members',{p_project:id}),
    change:(project,user,action,role=null)=>rpc('lit_change_collaborator',{p_project:project,p_user:user,p_action:action,p_role:role})
  });
}
let activeCommunity;
function detachCommunity(){
  activeCommunity?.close();
  activeCommunity=null;
}
function attachCommunity(){
  const host=app.querySelector('#communityHost');
  const actor=state.user?.id||null;
  if(!host){detachCommunity();return;}
  const key=JSON.stringify([actor,host.dataset.address,host.dataset.section,host.dataset.entry,host.dataset.reply,host.dataset.portal]);
  if(activeCommunity?.key===key){host.replaceWith(activeCommunity.host);return;}
  detachCommunity();
  const close=mountCommunity(host,communityApi(actor),{
    navigate:route=>go(route.page,{route}),
    platformWorks:()=>state.works,verified:state.user?.verified&&state.user.role==='author',requireLogin,
    onVoiceJoin:actor&&communicationEndpoint?(id,title)=>joinGroupCall('voice',id,title,'audio'):null
  });
  activeCommunity={host,key,close};
}
let closeAds=()=>{},closePremium=()=>{};
function attachAds(){
  closeAds();
  const page=app.querySelector('.page');
  const section=state.ui.page,actor=state.user?.id;
  if(!config.adsEnabled||!page||!actor||section==='create')return;
  const wide=window.matchMedia('(min-width: 1280px)');
  let stopped=false,loaded=false,inFlight=false,unmount=()=>{};
  async function check(){
    if(stopped||loaded||inFlight||!wide.matches)return;
    inFlight=true;
    try{
      const eligible=await rpc('lit_ad_slots',{p_section:section});
      if(stopped||!wide.matches||!eligible?.length)return;
      const {mountAds}=await import('./monetization/AdSlots.js');
      if(!stopped){
        loaded=true;
        unmount=mountAds(page,section,actor,eligible);
      }
    }catch{
      // Ads are optional, including while a deployment is upgrading its schema.
    }finally{inFlight=false;}
  }
  wide.addEventListener('change',check);
  const poll=setInterval(check,30000);
  closeAds=()=>{
    stopped=true;
    clearInterval(poll);
    wide.removeEventListener('change',check);
    unmount();
  };
  void check();
}
function render(){
  closeAds();
  closePremium();
  disconnectReadingProgress?.();
  disconnectReadingProgress=null;
  disconnectReaderPages?.();
  disconnectReaderPages=null;
  const focusedEditor=[...richEditors].find(([element])=>element.contains(document.activeElement));
  const focus=focusedEditor&&{id:focusedEditor[0].dataset.objectId,selection:focusedEditor[1].state.selection.toJSON()};
  for(const editor of richEditors.values())editor.destroy();
  richEditors.clear();
  if(pendingCompositions.size)editorRoot.commit();
  pendingCompositions.clear();
  activeTextEditor=null;
  if(!authReady){detachAdministration();detachCommunity();detachCollaboration();app.innerHTML='<main class="onboarding"><section class="onboard-card"><h2>Подключение к Фрактум Библиотеке…</h2><p class="muted">Проверяем сессию Supabase.</p></section></main>';return;}
  if(forceAuthScreen){detachAdministration();detachCommunity();detachCollaboration();workImages.setActor(null);const auth={pending:otpPending,fromApp:false}; app.innerHTML='<div class="guest-auth-back"><button type="button" data-action="continue-as-guest">← Продолжить просмотр</button></div>'+(loginMode?pages.loginPage(auth):(signupRole?pages.registration(signupRole,auth):pages.onboarding()))+legalFooter(); attachSpecial(); return; }
  const map={home:pages.home,premium:pages.premiumPage,post:pages.postPage,evaluate:pages.evaluatePage,evaluation:pages.evaluationSession,read:pages.readDiscovery,work:pages.workDetailPage,reader:pages.readerPage,library:pages.library,create:pages.createPage,notes:pages.notesPage,communities:pages.communitiesPage,community:pages.communityDetail,developers:pages.developerPortal,messages:pages.messagesPage,profile:pages.profilePage,'public-profile':pages.publicProfilePage,analytics:pages.analyticsPage,admin:pages.adminPage,assistance:pages.assistancePage,feedback:pages.feedbackPage};
  const persistentChat=app.querySelector('.chat-shell');
  const chatScroll=chat.captureScroll();
  const previouslyFocused=document.activeElement;
  const outlineScroll=app.querySelector('.page-list')?.scrollTop;
  app.innerHTML=(map[state.ui.page]||pages.home)();
  if(persistentChat)app.querySelector('.chat-shell')?.replaceWith(persistentChat);
  chat.restoreScroll(chatScroll);
  const outline=app.querySelector('.page-list');
  if(outline){
    outline.scrollTop=outlineScroll||0;
    const active=outline.querySelector('.page-list-item.active')?.getBoundingClientRect();
    const bounds=outline.getBoundingClientRect();
    if(active?.bottom>bounds.bottom)outline.scrollTop+=active.bottom-bounds.bottom;
    if(active?.top<bounds.top)outline.scrollTop-=bounds.top-active.top;
  }
  if(!state.ui.modal&&modalLifecycle.node)void modalLifecycle.close();
  modalLifecycle.restore();
  if(previouslyFocused?.isConnected&&persistentChat?.contains(previouslyFocused))previouslyFocused.focus({preventScroll:true});
  if(state.ui.toast){ app.insertAdjacentHTML('beforeend',toast(state.ui.toast)); setTimeout(()=>{update(s=>s.ui.toast=null,{persist:false}); const t=document.querySelector('.toast'); if(t)t.remove();},1800); }
  attachSpecial();
  const target=studioTextFocus||focus;
  studioTextFocus=null;
  if(target){
    const editor=[...richEditors].find(([element])=>element.dataset.objectId===target.id)?.[1];
    if(editor?.isEditable)focusText(editor,target.selection);
  }
  workImages.setActor(state.user?.id||'guest');workImages.attach(app);
  if(state.user)chat.mount();
  attachCollaboration();
  attachCommunity();
  attachAdministration();
  attachAds();
  const premium=app.querySelector('[data-premium]');
  if(premium&&config.premiumEnabled)closePremium=mountPremium(premium,attachAds);
}

function toggleChatPanel(){
  const opening=!state.ui.chatPanelOpen;chat.setOpen(opening);
  if(!opening)document.querySelector('.chat-edge-toggle')?.focus({preventScroll:true});
}

function notify(text){
  document.querySelector('.toast')?.remove();
  app.insertAdjacentHTML('beforeend',toast(text));
  const node=app.querySelector('.toast');setTimeout(()=>node?.remove(),1800);
}
const reportedSyncIssues=new Set();
function reportSyncIssue(context,error){
  const message=`${context}: ${error instanceof Error?error.message:String(error)}`;
  update(s=>s.cloud.error=message,{persist:false});
  if(reportedSyncIssues.has(message))return;
  if(reportedSyncIssues.size>=32)reportedSyncIssues.clear();
  reportedSyncIssues.add(message);
  showFeedback(`Не удалось синхронизировать ${message}`,{kind:'error'});
}
function navigationSnapshot(){
  const {page,postId,selectedWorkId,selectedStudioWorkId,selectedCommunityId,publicUsername,evaluationWorkId,collaborationId,communitySection,communityEntryId,communityReplyId}=state.ui;
  return {page,postId,selectedWorkId,selectedStudioWorkId,selectedCommunityId,publicUsername,evaluationWorkId,collaborationId,communitySection,communityEntryId,communityReplyId};
}
function rememberNavigationScroll(){
  window.history.replaceState({...window.history.state,fraktum:{route:navigationSnapshot(),scroll:{x:window.scrollX,y:window.scrollY}}},'');
}
let navigationRevision=0;
let restoringNavigationScroll=false;
async function go(page,{route={},historyMode='push',scroll={x:0,y:0},restorationId=null}={}){
  if(!NAVIGATION_PAGES.has(page)&&page!=='post')return;
  if(page==='premium'&&!config.premiumEnabled){
    page='home';route={};historyMode='replace';
  }
  if(!state.user&&!publicPages.has(page)){
    if(restorationId==null){requireLogin();return;}
    await go('home',{restorationId,historyMode:'none',scroll});
    requireLogin();
    return;
  }
  if(document.querySelector('#workEditor')){const work=captureStudioDraft();if(work?.recovery)recordStudioDraft(work);save();}
  if(historyMode==='push'&&!restoringNavigationScroll)rememberNavigationScroll();
  const revision=restorationId??++navigationRevision;
  if(restorationId==null){restoringNavigationScroll=false;clearTimeout(navigationScrollTimer);}
  const next={...navigationSnapshot(),collaborationId:null,communitySection:null,communityEntryId:null,communityReplyId:null,...route,page};
  if(historyMode!=='none')window.history[historyMode==='replace'?'replaceState':'pushState']({fraktum:{route:next,scroll}},'',routeUrl(next));
  if(modalLifecycle.node)await closeModal();
  if(revision!==navigationRevision)return;
  if(page==='public-profile'||!state.user&&['work','reader'].includes(page)){
    try{
      if(page==='public-profile'){
        const profile=await guestRead('profile',{slug:next.publicUsername});
        const [works,following]=profile?await Promise.all([guestWorks({author:profile.id}),
          state.user?followsProfile(profile.id).catch(()=>null):false]):[[],false];
        if(revision!==navigationRevision)return;
        state.publicProfile=profile&&{...profile,avatarUrl:profile.avatar_path?publicObjectUrl('lit-avatars',profile.avatar_path):''};
        state.publicFollowing=following;
        state.publicProfileWorks=works.map(normalizeWork);
        mergeGuestWorks(works);
      }else{
        const id=next.selectedWorkId?.replace(/^cloud:/,'');
        const works=id?await guestWorks({id}):[];
        if(revision!==navigationRevision)return;
        state.works=state.works.filter(work=>work.id!==next.selectedWorkId);
        mergeGuestWorks(works);
        if(works.length&&page==='work'){
          const work=works[0];
          const reviews=await guestRead('reviews',{id,version:work.cloudVersionId}).catch(()=>[]);
          if(revision!==navigationRevision)return;
          state.reviews=reviews.map(r=>({id:'cloud-review:'+r.id,cloud:true,cloudId:r.id,workId:work.id,
            version:String(r.version_no),scope:'full',author:r.nickname||r.username||'Читатель',
            anonymous:r.anonymous,rating:r.rating,comment:r.body,categories:{},reactions:{},createdAt:r.created_at}));
          const displayed=state.works.find(item=>item.id===work.id);
          displayed.ratingsCount=reviews.length;
          displayed.rating=reviews.length?reviews.reduce((sum,r)=>sum+Number(r.rating),0)/reviews.length:0;
        }
      }
    }catch(error){
      if(revision!==navigationRevision)return;
      if(page==='public-profile')state.publicProfile=null;
      else state.works=state.works.filter(work=>work.id!==next.selectedWorkId);
      showFeedback('Не удалось открыть страницу. Проверьте соединение и обновите её.');
    }
  }
  if(forceAuthScreen)return;
  await transitionPage(()=>{
    if(forceAuthScreen||revision!==navigationRevision)return;
    modalLifecycle.discard();
    update(s=>{Object.assign(s.ui,next);s.ui.modal=null;s.ui.sidebarOpen=false;},{persist:false});
    render();
    window.scrollTo({left:scroll.x||0,top:scroll.y||0,behavior:'instant'});
    document.querySelector('.page')?.focus({preventScroll:true});
  },{reducedMotion:window.matchMedia('(prefers-reduced-motion: reduce)').matches});
}
async function restoreLocation({initial=false}={}){
  if(!authReady||forceAuthScreen)return;
  const revision=++navigationRevision;
  restoringNavigationScroll=true;
  clearTimeout(navigationScrollTimer);
  const stored=window.history.state?.fraktum;
  const route={...(stored?.route||{}),...routeFromLocation(window.location)};
  const scroll=initial?{x:0,y:0}:stored?.scroll||{x:0,y:0};
  if(route.page==='post')update(s=>{s.ui.postRouteStatus='loading';s.ui.postRouteError=null;},{persist:false});
  try{
    await go(route.page,{route,historyMode:initial?'replace':'none',scroll,restorationId:revision});
    if(forceAuthScreen||revision!==navigationRevision||route.page!=='post')return;
    try{
      const post=route.postId?(state.user?await fetchCloudPost(route.postId):(await guestPosts(route.postId))[0]):null;
      if(forceAuthScreen||revision!==navigationRevision)return;
      update(s=>{s.ui.postRouteStatus=post?'ready':'missing';if(post)s.posts=[post,...s.posts.filter(item=>item.id!==post.id)];},{persist:false});
    }catch(error){
      if(forceAuthScreen||revision!==navigationRevision)return;
      update(s=>{s.ui.postRouteStatus='error';s.ui.postRouteError=error.message;},{persist:false});
    }
    render();
    // The loading screen is shorter than the restored post. Apply the saved
    // position only after its content exists, and keep that position in history
    // while the request is pending.
    window.scrollTo({left:scroll.x||0,top:scroll.y||0,behavior:'instant'});
  }finally{
    if(revision===navigationRevision)restoringNavigationScroll=false;
  }
}
window.history.scrollRestoration='manual';
let navigationScrollTimer=null;
window.addEventListener('scroll',()=>{
  clearTimeout(navigationScrollTimer);
  if(restoringNavigationScroll)return;
  navigationScrollTimer=setTimeout(()=>{
    if(restoringNavigationScroll)return;
    const current=window.history.state;
    if(current?.fraktum)window.history.replaceState({...current,fraktum:{...current.fraktum,scroll:{x:window.scrollX,y:window.scrollY}}},'');
  },100);
},{passive:true});
window.addEventListener('popstate',()=>{restoreLocation().catch(error=>notify(`Не удалось перейти: ${error.message}`));});
window.addEventListener('keydown',event=>{if(modalLifecycle.trap(event))return;if(event.key==='Escape'&&state.ui.chatPanelOpen&&!state.ui.modal){toggleChatPanel();}});
function openModal(html,size){const markup=modal(html,size);update(s=>s.ui.modal=markup,{persist:false});modalLifecycle.open(markup);attachDialogControls(modalLifecycle.node);workImages.attach(modalLifecycle.node);}
function closeModal(){pendingManuscript=null;return modalLifecycle.close();}
function requireLogin(){
  openModal('<h2>Вход в Фрактум Библиотеку</h2><p>Зарегистрируйтесь или войдите, чтобы выполнить это действие</p><div class="actions"><button type="button" class="primary" data-action="show-signup">Зарегистрироваться</button><button type="button" data-action="show-login">Войти</button></div>');
}
let registrationGenres;
async function authScreen(login){
  if(!forceAuthScreen){
    if(location.pathname==='/'||publicPages.has(routeFromLocation(window.location).page))rememberNavigationScroll();
    if(modalLifecycle.node)await closeModal();
  }
  forceAuthScreen=true;loginMode=login;signupRole=null;otpPending=null;render();
  if(!login&&!state.catalogs?.genres?.length&&!registrationGenres){
    registrationGenres=guestRead('genres').then(genres=>{
      if(!state.user&&Array.isArray(genres))state.catalogs.genres=genres;
    }).catch(()=>{}).finally(()=>{registrationGenres=null;});
  }
}
function mergeGuestWorks(rows){
  const merged=new Map(state.works.map(work=>[work.id,work]));
  for(const work of rows){
    if(!merged.has(work.id)||work.guestFull)merged.set(work.id,normalizeWork(work));
  }
  state.works=[...merged.values()];
}
let guestCatalogRevision=0;
async function loadGuestCatalog(query='',more=false){
  const revision=++guestCatalogRevision;
  const offset=more?state.guestWorkOffset||0:0;
  try{
    const [works,profiles]=await Promise.all([guestWorks({query,offset}),query?guestRead('profiles',{query}):[]]);
    if(state.user||revision!==guestCatalogRevision)return;
    mergeGuestWorks(works);
    state.guestCatalogIds=[...(more?state.guestCatalogIds||[]:[]),...works.map(w=>w.id)];
    state.guestWorkOffset=offset+works.length;
    state.guestWorksMore=works.length===48;
    state.publicSearchProfiles=profiles;
    state.guestErrors={...state.guestErrors,works:false};
  }catch{
    if(state.user||revision!==guestCatalogRevision)return;
    state.guestErrors={...state.guestErrors,works:true};
  }
}
async function loadGuestHome(){
  const feeds=guestPosts().then(posts=>{
    if(!state.user){state.posts=state.ui.page==='post'?[...state.posts.filter(post=>post.cloudId===state.ui.postId&&!posts.some(item=>item.id===post.id)),...posts]:posts;}
  }).catch(()=>{if(!state.user)state.guestErrors={...state.guestErrors,feed:true};});
  const catalog=state.guestCatalogIds?null:loadGuestCatalog(state.ui.readFilters.query);
  await Promise.all([feeds,catalog]);
  if(!state.user&&!forceAuthScreen)render();
}


const dialogBindings=new WeakSet();
function attachDialogControls(root){
  for(const control of root.querySelectorAll('#profileAvatarUpload,#profileBannerUpload,#profileAvatarRemove,#profileBannerRemove,[data-tag-search],[data-taxonomy-search],.preference-selector input[type="checkbox"]')){
    if(dialogBindings.has(control))continue;dialogBindings.add(control);
    if(control.id==='profileAvatarUpload'||control.id==='profileBannerUpload')control.addEventListener('change',event=>handleProfileMedia(event,control.id.includes('Avatar')?'avatar':'banner'));
    else if(control.id==='profileAvatarRemove'||control.id==='profileBannerRemove')control.addEventListener('click',()=>handleProfileMediaRemoval(control.id.includes('Avatar')?'avatar':'banner'));
    else if(control.matches('[data-tag-search],[data-taxonomy-search]'))control.addEventListener('input',()=>{
      const query=control.value.trim().toLowerCase(),tags=control.matches('[data-tag-search]');
      control.closest(tags?'.preference-selector':'.taxonomy-choices')?.querySelectorAll(tags?'[data-tag-label]':'[data-taxonomy-label]').forEach(label=>{label.hidden=!!query&&!(tags?label.dataset.tagLabel:label.dataset.taxonomyLabel).includes(query);});
    });
    else control.addEventListener('change',()=>{
      if(!control.checked)return;const [domain,side]=control.closest('[data-preference-kind]').dataset.preferenceKind.split('-');
      const opposite=root.querySelector(`[data-preference-kind="${domain}-${side==='wanted'?'unwanted':'wanted'}"] input[value="${CSS.escape(control.value)}"]`);if(opposite)opposite.checked=false;
    });
  }
}

function updateOtpControls(){
  const controls=document.querySelectorAll('[data-otp-send]');
  const seconds=otpRetrySeconds();
  for(const control of controls){
    if(control.getAttribute('aria-busy')==='true')continue;
    control.disabled=seconds>0;
    control.textContent=seconds>0?`Повтор через ${seconds} с`:control.dataset.otpLabel;
  }
  if(!controls.length){clearInterval(otpControlsTimer);otpControlsTimer=null;}
}
function attachSpecial(){
  clearInterval(otpControlsTimer);otpControlsTimer=null;
  updateOtpControls();
  if(document.querySelector('[data-otp-send]'))otpControlsTimer=setInterval(updateOtpControls,500);
  const studioForm=document.querySelector('#workEditor');
  if(studioForm){
    const metadataNames=new Set(['title','kind','summary','contentRating','formatId','genres','audienceIds','tagIds','targetType','evaluationTarget','evaluationText','feedback']);
    const captureMetadata=event=>{if(!metadataNames.has(event.target.name))return;const fields=collectEditor();if(!fields)return;const work=state.studioWorks.find(work=>work.id===fields.id);if(!work)return;const {id,...values}=fields;Object.assign(work,values);if(event.target.name==='title'){
      const current=currentCanvasState();editorRoot.begin('project title');
      for(const page of work.bookPages||[])if(page.type==='cover'||page.type==='title'){page.title=work.title;for(const object of page.canvas?.objects||[])if(object.type==='text'&&object.role==='title'){object.html=`<div>${esc(work.title)}</div>`;delete object.textDocument;delete object.plainText;}}
      const titleObject=current?.canvas.objects.find(object=>object.type==='text'&&object.role==='title');if(titleObject){const element=document.querySelector(`[data-object-id="${CSS.escape(titleObject.id)}"]`);richEditors.get(element)?.commands.setContent(readTextDocument(titleObject).toJSON(),{emitUpdate:false});}
      editorRoot.commit();
    }scheduleStudioAutosave();};
    studioForm.addEventListener('input',captureMetadata);studioForm.addEventListener('change',captureMetadata);
  }
  const reg=document.querySelector('#registrationOtpRequestForm'); if(reg) reg.addEventListener('submit',withOperation(handleRegistrationOtpRequest));
  const login=document.querySelector('#loginOtpRequestForm'); if(login) login.addEventListener('submit',withOperation(handleLoginOtpRequest));
  const verify=document.querySelector('#otpVerifyForm'); if(verify) verify.addEventListener('submit',withOperation(handleOtpVerify));
  const text=document.querySelector('#readerText');
  if(text){
    text.style.fontSize=`${readerFont}px`; text.dataset.theme=String(readerTheme); text.addEventListener('mouseup',captureSelection);
    if(state.ui.page==='reader'){
      const work=state.works.find(item=>item.id===text.dataset.work);
      if(work?.documentPages?.length)disconnectReaderPages=mountReaderPages(text,work.documentPages,{
        render:(page,index)=>pages.renderPageComposition(page,work,{variant:'reader',number:index+1}),
        onMount:slot=>{attachEditorImageStatus(slot);attachCanvasWrapProxies(slot);workImages.attach(slot);}
      });
      if(state.user)disconnectReadingProgress=attachReadingProgress(text);
    }
  }
  const global=document.querySelector('#globalSearch'); if(global) global.addEventListener('keydown',e=>{if(e.key==='Enter') searchGlobal(e.target.value)});
  const ribbon=document.querySelector('.word-ribbon');
  const zoom=studioForm?.querySelector('[data-studio-zoom]');
  zoom?.addEventListener('change',()=>{
    state.ui.studioZoom=Number(zoom.value);
    studioForm.style.setProperty('--studio-zoom',zoom.value/100);
    studioForm.querySelector('[data-studio-status-zoom]').textContent=`${zoom.value}%`;
    attachCanvasWrapProxies();
  });
  studioForm?.querySelector('[data-studio-mode]')?.addEventListener('change',event=>switchStudioMode(event.target.value));
  ribbon?.addEventListener('mousedown',event=>{if(event.target.closest('[data-cmd]'))event.preventDefault();});
  ribbon?.querySelectorAll('[data-editor-tool]').forEach(control=>{
    control.addEventListener('change',()=>applyEditorTool(control.dataset.editorTool,control.value));
  });
  const objectList=document.querySelector('#canvasObjectList');
  objectList?.addEventListener('change',()=>selectCanvasObject(document.querySelector(`#freePageCanvas > [data-object-id="${CSS.escape(objectList.value)}"]`)));
  document.querySelectorAll('[data-canvas-multi]').forEach(input=>input.addEventListener('change',()=>{
    if(input.checked)selectedCanvasIds.add(input.value);else selectedCanvasIds.delete(input.value);
    refreshCanvasSelection(document.querySelector(`#freePageCanvas > [data-object-id="${CSS.escape(input.value)}"]`));
  }));
  for(const axis of ['X','Y']){
    const input=document.querySelector(`#canvasExact${axis}`);
    input?.addEventListener('change',()=>setCanvasCoordinate(axis.toLowerCase(),Number(input.value)));
  }
  const ratio=document.querySelector('#canvasKeepRatio');
  ratio?.addEventListener('change',()=>{
    if(!selectedCanvasObject||selectedCanvasObject.dataset.locked==='1')return;
    editorRoot.begin('aspect ratio');selectedCanvasObject.dataset.keepRatio=ratio.checked?'1':'0';
    syncCanvasDomToState();editorRoot.commit();
  });
  const upload=document.querySelector('#mediaUpload'); if(upload) upload.addEventListener('change',handleMediaUpload);
  const legacyUpload=document.querySelector('#legacyMediaUpload');if(legacyUpload)legacyUpload.addEventListener('change',async event=>{const file=event.target.files?.[0];if(file)await restoreLegacyMedia(file);});
  attachDialogControls(document);
  attachCanvasInteractions();
  attachEditorImageStatus();
  attachCanvasWrapProxies();
  updateCanvasInspector();
  const bgColor=document.querySelector('#pageBackgroundColor'); if(bgColor) bgColor.addEventListener('input',()=>setPageBackgroundColor(bgColor.value));
  const textColor=document.querySelector('#pageTextColor'); if(textColor) textColor.addEventListener('input',()=>setPageTextColor(textColor.value));
  const bgFit=document.querySelector('#pageBackgroundFit'); if(bgFit) bgFit.addEventListener('change',()=>setPageBackgroundFit(bgFit.value));
  const rot=document.querySelector('#canvasRotationSlider'); if(rot) rot.addEventListener('input',()=>setCanvasObjectProperty('rotation',rot.value,true));
  const op=document.querySelector('#canvasOpacitySlider'); if(op) op.addEventListener('input',()=>setCanvasObjectProperty('opacity',Number(op.value)/100,true));
  const rad=document.querySelector('#canvasRadiusSlider'); if(rad) rad.addEventListener('input',()=>setCanvasObjectProperty('radius',rad.value,true));
  const fit=document.querySelector('#canvasImageFit'); if(fit) fit.addEventListener('change',()=>setCanvasObjectProperty('fit',fit.value));
  const wrap=document.querySelector('#canvasImageWrap'); if(wrap) wrap.addEventListener('change',()=>setCanvasObjectProperty('wrap',wrap.value));
  const layout=document.querySelector('#canvasImageLayout');if(layout)layout.addEventListener('change',()=>setCanvasObjectProperty('layout',layout.value));
  const caption=document.querySelector('#canvasImageCaption');if(caption)caption.addEventListener('change',()=>setCanvasObjectProperty('caption',caption.value));
  const gap=document.querySelector('#canvasWrapGapSlider'); if(gap) gap.addEventListener('input',()=>setCanvasObjectProperty('gap',gap.value,true));
  const tbg=document.querySelector('#canvasTextBgColor'); if(tbg) tbg.addEventListener('input',()=>setCanvasObjectProperty('textBg',tbg.value,true));
  const tbgm=document.querySelector('#canvasTextBgMode'); if(tbgm) tbgm.addEventListener('change',()=>setCanvasObjectProperty('textBgMode',tbgm.value));
  const tflow=document.querySelector('#canvasTextFlow'); if(tflow) tflow.addEventListener('change',()=>setCanvasObjectProperty('flow',tflow.value));
  attachBookSwipe();
  updateEditorWordCount();
  syncEditorToolbar();
}

function showStudioStatus(work,message){
  work.saveStatus=message;
  const form=document.querySelector('#workEditor');
  if(form?.dataset.id!==work.id)return;
  const label=form.querySelector('[data-studio-save-status]');
  if(label)label.textContent=message;
  const recovery=form.querySelector('[data-action="recover-draft-copy"]');
  if(recovery)recovery.hidden=!work.saveConflict;
}

function recordStudioDraft(work){
  if(work.authorId!==state.user?.id)return false;
  const snapshot=studioSnapshot(work);
  const previous=work.recovery;
  if(previous?.snapshot&&JSON.stringify(previous.snapshot)===JSON.stringify(snapshot))return !unprotectedDrafts.has(work.draftId);
  const record={id:work.draftId,revision:work.draftRevision||0,snapshot,mutation:crypto.randomUUID(),
    priorMutation:work.inFlightMutation,savedAt:Date.now(),ready:true};
  record.legacyPending=hasLegacyRecovery(work);
  work.recovery=record;
  try{
    record.storageKey=draftJournal.write(work.authorId,work.draftId,record);
    if(previous?.storageKey&&previous.storageKey!==record.storageKey)draftJournal.clear(previous.storageKey,previous.mutation);
    unprotectedDrafts.delete(work.draftId);
    showStudioStatus(work,'Черновик сохранён на этом устройстве');
    return true;
  }catch{
    unprotectedDrafts.add(work.draftId);
    showStudioStatus(work,'Не удалось сохранить на устройстве. Сохраните в облако перед выходом.');
    return false;
  }
}

function recordStudioPageChange(work,index){
  const previous=work.recovery;
  const field=work.editorMode==='book'?'bookPages':'documentPages';
  const page=work[field]?.[index];
  if(!page||!previous?.ready||!previous.storageKey||previous.id!==work.draftId||
     previous.legacyPending||unprotectedDrafts.has(work.draftId)||work.creationType==='fragment')return false;
  const baseMutation=previous.baseMutation||previous.mutation;
  const pages=[...(previous.pages||[])].filter(([mode,position])=>mode!==field||position!==index);
  pages.push([field,index,structuredClone(page)]);
  const record={id:work.draftId,baseMutation,revision:work.draftRevision||0,mutation:crypto.randomUUID(),
    priorMutation:work.inFlightMutation??previous.priorMutation,savedAt:Date.now(),ready:true,pages,writingStats:work.writingStats};
  try{record.storageKey=draftJournal.writePages(work.authorId,work.draftId,record);}
  catch{return false;}
  work.recovery=record;
  showStudioStatus(work,'Черновик сохранён на этом устройстве');
  return true;
}

async function enableStudioCollaboration(id){
  const work=id?state.studioWorks.find(item=>item.id===id):captureStudioDraft();
  if(!work||!config.collaborationUrl||work.authorId!==state.user?.id||work.creationType==='fragment')return;
  const project=work.draftId;
  if(!state.collaborationProjects?.some(item=>item.id===project)){
    if(hasLegacyRecovery(work))throw new Error('Сначала восстановите старые изображения.');
    if(!window.confirm('Включить совместную работу? Текст проекта будет храниться в журнале синхронизации. Доступ участники получат после принятия приглашения.'))return;
    for(const field of ['documentPages','bookPages']){
      const pages=work[field]||[];
      const ids=new Set();
      for(const sheet of pages){
        if(!sheet.id||ids.has(sheet.id))sheet.id=crypto.randomUUID();
        ids.add(sheet.id);
        const objects=new Set();
        for(const object of sheet.canvas?.objects||[]){
          if(!object.id||objects.has(object.id))object.id=crypto.randomUUID();
          objects.add(object.id);
          if(object.type==='text')assignPageText(sheet,object,readTextDocument(object));
        }
      }
    }
    work.content=studioPlainText(work);
    recordStudioDraft(work);
    const saved=await persistStudioWork(work);
    if(!saved||work.recovery)throw new Error('Есть более свежие правки. Сохраните их и повторите.');
    const started=await rpc('lit_start_collaboration',{p_draft:project,p_revision:work.draftRevision});
    if(started!==project)throw new Error('Сервер не подтвердил переход.');
    state.collaborationProjects=[...(state.collaborationProjects||[]),{id:project,role:'owner',status:'active'}];
  }
  return go('create',{route:{collaborationId:project}});
}

function captureStudioDraft(){
  const form=document.querySelector('#workEditor');
  const work=state.studioWorks.find(item=>item.id===form?.dataset.id);
  if(!work)return null;
  const fields=collectEditor();
  if(fields){
    const {id,...values}=fields;
    Object.assign(work,values,{minutes:Math.max(1,Math.ceil(values.content.length/900))});
    if(work.editorMode==='book'){
      const cover=work.bookPages.find(page=>page.type==='cover');
      work.cover=cover?.canvas?.background?.image||'/assets/home/reading-cover.png';
    }
  }
  return work;
}

function scheduleStudioAutosave(work=captureStudioDraft(),change=null){
  if(!work||work.authorId!==state.user?.id)return;
  const patched=Number.isInteger(change?.pageIndex)&&recordStudioPageChange(work,change.pageIndex);
  if(!patched){
    work.content=studioPlainText(work);
    if(work.creationType==='fragment')work.evaluationText=work.content;
    recordStudioDraft(work);
  }
  if(work.recovery?.legacyPending||!work.recovery||work.saveConflict)return;
  clearTimeout(studioTimers.get(work.draftId));
  studioTimers.set(work.draftId,setTimeout(()=>{
    studioTimers.delete(work.draftId);
    if(work.recovery)void persistStudioWork(work).catch(()=>{});
  },650));
}

function persistStudioWork(work,action='draft'){
  clearTimeout(studioTimers.get(work.draftId));
  studioTimers.delete(work.draftId);
  const pending=work.recovery;
  if(pending?.pages)work.content=studioPlainText(work);
  const snapshot=studioSnapshot(work);
  // Retrying a draft uses the same token. Explicit actions are never replayed by autosave.
  const mutation=action==='draft'&&pending?.ready&&(pending.pages||JSON.stringify(pending.snapshot)===JSON.stringify(snapshot))
    ?pending.mutation:crypto.randomUUID();
  return queueStudioSave(async()=>{
    if(work.authorId!==state.user?.id||state.user?.role!=='author'||!state.user.verified||!isCloudAuthenticated()){
      throw new Error('Войдите как верифицированный автор');
    }
    if(action==='draft'&&pending&&work.recovery!==pending)return;
    if(work.saveConflict)throw new Error('Сохраните правки отдельной копией');
    if(hasLegacyRecovery(work))throw new Error('Сначала восстановите старые изображения');
    showStudioStatus(work,'Сохраняем в облаке…');
    work.inFlightMutation=mutation;
    try{
      const result=await saveCloudStudioDraft(snapshot,{id:work.draftId,revision:work.draftRevision||0,
        mutation,action,actor:work.authorId});
      Object.assign(work,{draftRevision:Number(result.revision),draftMutation:result.mutation_id,
        cloudId:result.work_id,fragmentCloudId:result.fragment_id,
        publicationStatus:result.published_version?'published':'draft',evaluationStatus:result.evaluation_open?'open':'closed'});
      if(result.published_version)work.version=String(result.published_version);
      if(work.recovery===pending){
        if(pending)draftJournal.clear(pending.storageKey,pending.mutation);
        delete work.recovery;
        unprotectedDrafts.delete(work.draftId);
      }else if(work.recovery){
        const latest=work.recovery;
        latest.revision=work.draftRevision;
        try{latest.storageKey=latest.pages?draftJournal.writePages(work.authorId,work.draftId,latest):draftJournal.write(work.authorId,work.draftId,latest);}
        catch{unprotectedDrafts.add(work.draftId);}
      }
      showStudioStatus(work,work.recovery?'Есть новые правки на этом устройстве':'Черновик сохранён в облаке');
      return result;
    }catch(error){
      const baseConflict=error.status===409||error.code==='PT409';
      if(baseConflict)work.saveConflict=true;
      showStudioStatus(work,baseConflict?'Конфликт версий. Сохраните правки отдельной копией.':
        `Ошибка сохранения в облаке: ${error.message}`);
      throw error;
    }finally{delete work.inFlightMutation;}
  });
}

async function resolveDraftConflict(){
  const original=captureStudioDraft();
  if(!original?.saveConflict)return;
  const copy=copyRecoveredDraft(original);
  if(!recordStudioDraft(copy)){
    unprotectedDrafts.delete(copy.draftId);
    showFeedback('Копию не удалось сохранить на устройстве. Исходные правки оставлены в редакторе.');
    return;
  }
  draftJournal.clear(original.recovery?.storageKey,original.recovery?.mutation);
  unprotectedDrafts.delete(original.draftId);
  state.studioWorks=state.studioWorks.filter(work=>work!==original);
  state.studioWorks.unshift(copy);
  state.ui.selectedStudioWorkId=copy.id;
  await refreshCloudLiterature();
  render();
  scheduleStudioAutosave(copy);
}

window.addEventListener('resize',()=>{
  if(wrapResizePending||!document.querySelector('.page-composition'))return;
  wrapResizePending=true;
  requestAnimationFrame(()=>{wrapResizePending=false;attachCanvasWrapProxies();});
});
window.addEventListener('online',()=>{
  for(const work of state.studioWorks)if(work.recovery&&!work.saveConflict)scheduleStudioAutosave(work);
});
window.addEventListener('beforeunload',event=>{
  if(unprotectedDrafts.size){event.preventDefault();event.returnValue='';}
});
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden'){
    for(const work of state.studioWorks)if(work.recovery&&!work.saveConflict&&!hasLegacyRecovery(work))void persistStudioWork(work).catch(()=>{});
  }
});

async function restoreLegacyMedia(replacementFile=null){
  const work=currentCanvasState()?.w;if(!work)return;
  const keys=legacyRecoveryKeys(work);if(!keys.length)return;
  try{
    for(const key of replacementFile?keys.slice(0,1):keys){
      const file=replacementFile||await legacyImageFile(key),asset=await uploadStudioAsset(file);
      replaceLegacyReferences(work,key,asset);
      work.mediaLibrary??=[];if(!work.mediaLibrary.some(item=>item.storagePath===asset.storagePath))work.mediaLibrary.push(asset);
    }
    if(!hasLegacyRecovery(work)&&recordStudioDraft(work)){state.cloud.error=null;state.legacyWorks=state.legacyWorks.filter(item=>item.id!==work.id||item.authorId!==work.authorId);save();}
    render();scheduleStudioAutosave();
  }catch(error){showFeedback(`Не удалось восстановить изображение: ${error.message}`);}
}

function attachBookSwipe(){
  document.querySelectorAll('.book-preview-scene,.reader-book-scene').forEach(scene=>{
    scene.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse'&&e.button!==0)return;swipeStartX=e.clientX;});
    scene.addEventListener('pointerup',e=>{if(swipeStartX==null)return;const dx=e.clientX-swipeStartX;swipeStartX=null;if(Math.abs(dx)<55)return;const reader=scene.classList.contains('reader-book-scene');const action=dx<0?(reader?'reader-book-next':'book-spread-next'):(reader?'reader-book-prev':'book-spread-prev');const btn=scene.querySelector(`[data-action="${action}"]`);if(btn&&!btn.disabled)btn.click();});
  });
}

function makeCanvasPage(type='content',title='Без названия',author=''){
  const id=Date.now()+Math.random().toString(36).slice(2,6);
  if(type==='cover')return {id:`cover-${id}`,type:'cover',title,author,subtitle:'',canvas:{background:{color:'#101d2d',image:'',fit:'cover',position:'center'},textColor:'#ffffff',objects:[
    {id:`cover-title-${id}`,type:'text',role:'title',x:72,y:150,w:616,h:210,z:3,rotation:0,html:`<div>${title}</div>`,flow:false,locked:false,style:{fontFamily:'Georgia',fontSize:54,lineHeight:1.05,color:'#ffffff',align:'center',background:'transparent',padding:8}},
    {id:`cover-author-${id}`,type:'text',role:'author',x:150,y:830,w:460,h:90,z:3,rotation:0,html:`<div>${author}</div>`,flow:false,locked:false,style:{fontFamily:'Georgia',fontSize:20,lineHeight:1.25,color:'#ffffff',align:'center',background:'transparent',padding:6}}
  ]}};
  if(type==='title')return {id:`title-${id}`,type:'title',title,author,subtitle:'',year:String(new Date().getFullYear()),canvas:{background:{color:'#f7f1e5',image:'',fit:'cover',position:'center'},textColor:'#191715',objects:[
    {id:`title-main-${id}`,type:'text',role:'title',x:90,y:170,w:580,h:180,z:2,rotation:0,html:`<div>${title}</div>`,flow:false,locked:false,style:{fontFamily:'Georgia',fontSize:42,lineHeight:1.08,color:'#191715',align:'center',background:'transparent',padding:8}},
    {id:`title-author-${id}`,type:'text',role:'author',x:150,y:630,w:460,h:90,z:2,rotation:0,html:`<div>${author}</div>`,flow:false,locked:false,style:{fontFamily:'Georgia',fontSize:21,lineHeight:1.3,color:'#191715',align:'center',background:'transparent',padding:6}},
    {id:`title-year-${id}`,type:'text',role:'year',x:260,y:920,w:240,h:70,z:2,rotation:0,html:`<div>${new Date().getFullYear()}</div>`,flow:false,locked:false,style:{fontFamily:'Georgia',fontSize:16,lineHeight:1.2,color:'#514a43',align:'center',background:'transparent',padding:4}}
  ]}};
  return {id:`page-${id}`,type:'content',label:'Страница',html:'<p><br></p>',canvas:{background:{color:'#f7f1e5',image:'',fit:'cover',position:'center'},textColor:'#191715',objects:[{id:`flow-${id}`,type:'text',role:'body',x:72,y:72,w:616,h:936,z:1,rotation:0,html:'<p><br></p>',flow:true,locked:false,style:{fontFamily:'Georgia',fontSize:18,lineHeight:1.55,color:null,align:'left',background:'transparent',padding:6}}]}};
}
function currentCanvasState(){
  const form=document.querySelector('#workEditor'); if(!form)return null;
  const w=state.studioWorks.find(x=>x.id===form.dataset.id); if(!w)return null;
  const pages=workPages(w),idx=Math.max(0,Math.min(pages.length-1,state.ui.bookPageIndex||0));
  const page=pages[idx]; if(!page)return null;
  page.canvas=page.canvas||{background:{color:page.type==='cover'?'#101d2d':'#f7f1e5',image:page.image||'',fit:'cover',position:'center'},textColor:page.type==='cover'?'#ffffff':'#191715',objects:[]};
  page.canvas.background=page.canvas.background||{color:'#f7f1e5',image:'',fit:'cover',position:'center'};
  page.canvas.objects=Array.isArray(page.canvas.objects)?page.canvas.objects:[];
  return {form,w,page,idx,canvas:page.canvas};
}
function canvasPercent(v,total){return `${(Number(v||0)/total*100).toFixed(4)}%`;}
function clampCanvas(v,min,max){return Math.max(min,Math.min(max,v));}
function applyCanvasObjectGeometry(obj){
  if(!obj)return;
  const x=Number(obj.dataset.x)||0,y=Number(obj.dataset.y)||0,w=Number(obj.dataset.w)||100,h=Number(obj.dataset.h)||100,r=Number(obj.dataset.rotation)||0;
  obj.style.left=canvasPercent(x,PAGE_CANVAS_W);obj.style.top=`calc(${canvasPercent(y,PAGE_CANVAS_H)} / var(--sheet-overflow,1))`;obj.style.width=canvasPercent(w,PAGE_CANVAS_W);obj.style.height=obj.dataset.role==='body'?canvasPercent(h,PAGE_CANVAS_H):`calc(${canvasPercent(h,PAGE_CANVAS_H)} / var(--sheet-overflow,1))`;obj.style.setProperty('--object-order',String(Number(obj.dataset.z)||1));obj.style.transform=`rotate(${r}deg)`;
}
function serializeCanvasObject(obj,old={}){
  const base={...old,id:obj.dataset.objectId,type:obj.dataset.objectType||old.type||'text',x:Number(obj.dataset.x)||0,y:Number(obj.dataset.y)||0,w:Number(obj.dataset.w)||100,h:Number(obj.dataset.h)||100,z:Number(obj.dataset.z)||1,rotation:Number(obj.dataset.rotation)||0,locked:obj.dataset.locked==='1',groupId:obj.dataset.groupId||null,keepRatio:obj.dataset.keepRatio!=='0'};
  if(base.type==='image'){
    const img=obj.querySelector('img');
    return normalizeMediaObject({...base,width:base.w,height:base.h,zIndex:base.z,assetId:old.assetId||'',storagePath:old.storagePath||'',url:old.url||old.src||img?.getAttribute('src')||'',alt:img?.getAttribute('alt')||old.alt||'',caption:obj.dataset.caption||'',layoutMode:obj.dataset.layoutMode||old.layoutMode||'free',wrapMode:obj.dataset.wrapMode||old.wrapMode||'around',fit:obj.dataset.fit||old.fit||'cover',radius:Number(obj.dataset.radius)||0,opacity:obj.dataset.opacity==null?(old.opacity??1):Number(obj.dataset.opacity),gap:Number(obj.dataset.gap??14)},obj.closest('.page-composition')?.dataset.pageId||'');
  }
  return {...base,html:old.html||'<p><br></p>',flow:obj.dataset.flow!=='0',role:obj.dataset.role||old.role||'',style:{...(old.style||{}),fontFamily:obj.dataset.fontFamily||old.style?.fontFamily||'Georgia',fontSize:Number(obj.dataset.fontSize)||old.style?.fontSize||18,lineHeight:Number(obj.dataset.lineHeight)||old.style?.lineHeight||1.55,color:obj.dataset.baseColor||old.style?.color||null,align:obj.dataset.align||old.style?.align||'left',background:obj.dataset.bg||old.style?.background||'transparent',padding:Number(obj.dataset.padding)||old.style?.padding||6}};
}
function syncCanvasDomToState(){
  const ctx=currentCanvasState(),canvasEl=document.querySelector('#freePageCanvas');if(!ctx||!canvasEl)return;
  const old=new Map((ctx.canvas.objects||[]).map(o=>[o.id,o]));
  ctx.canvas.objects=[...canvasEl.querySelectorAll(':scope > .canvas-object')].map(el=>serializeCanvasObject(el,old.get(el.dataset.objectId)||{}));
  ctx.canvas.background={...(ctx.canvas.background||{}),color:canvasEl.dataset.bgColor||ctx.canvas.background?.color||'#f7f1e5',image:canvasEl.dataset.bgImage||'',fit:canvasEl.dataset.bgFit||'cover',position:'center'};
  ctx.canvas.textColor=canvasEl.dataset.textColor||ctx.canvas.textColor||'#191715';
  ctx.page.html=ctx.canvas.objects.filter(object=>object.type==='text').map(object=>object.html||'').join('');
  const roleText={};for(const o of ctx.canvas.objects){if(o.type==='text'&&o.role&&o.role!=='body')roleText[o.role]=o.plainText??textFromHtml(o.html);}
  if(roleText.title&&(ctx.page.type==='cover'||ctx.page.type==='title')){ctx.page.title=roleText.title;ctx.w.title=roleText.title;const titleInput=ctx.form.elements?.title;if(titleInput&&document.activeElement!==titleInput)titleInput.value=roleText.title;}
  if(roleText.subtitle!=null)ctx.page.subtitle=roleText.subtitle;
  if(roleText.author)ctx.page.author=roleText.author;
  if(roleText.year)ctx.page.year=roleText.year;
}
function selectCanvasObject(obj,{extend=false}={}){
  const canvas=document.querySelector('#freePageCanvas');
  const scope=canvas?.dataset.pageId||null;
  if(scope!==canvasSelectionScope){selectedCanvasIds.clear();canvasSelectionScope=scope;}
  if(!obj||!extend)selectedCanvasIds.clear();
  if(obj){
    const id=obj.dataset.objectId;
    if(extend&&selectedCanvasIds.has(id))selectedCanvasIds.delete(id);
    else selectedCanvasIds.add(id);
    const group=obj.dataset.groupId;
    if(group&&!extend)for(const candidate of canvas.querySelectorAll(':scope > .canvas-object')){
      if(candidate.dataset.groupId===group)selectedCanvasIds.add(candidate.dataset.objectId);
    }
  }
  refreshCanvasSelection(obj);
}

function refreshCanvasSelection(primary=null){
  const canvas=document.querySelector('#freePageCanvas');
  const elements=[...canvas?.querySelectorAll(':scope > .canvas-object')||[]];
  for(const element of elements)element.classList.toggle('is-selected',selectedCanvasIds.has(element.dataset.objectId));
  selectedCanvasObject=selectedCanvasIds.has(primary?.dataset.objectId)?primary:elements.find(element=>selectedCanvasIds.has(element.dataset.objectId))||null;
  state.ui.canvasSelectedObjectId=selectedCanvasObject?.dataset.objectId||null;
  document.querySelectorAll('[data-canvas-multi]').forEach(input=>{input.checked=selectedCanvasIds.has(input.value);});
  updateCanvasInspector();
}

function canvasGeometry(element){
  return {element,x:Number(element.dataset.x)||0,y:Number(element.dataset.y)||0,w:Number(element.dataset.w)||100,h:Number(element.dataset.h)||100};
}

function setGroupAction(action){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const canvas=document.querySelector('#freePageCanvas');
  const selected=[...canvas.querySelectorAll(':scope > .canvas-object')].filter(item=>selectedCanvasIds.has(item.dataset.objectId)&&
    item.dataset.locked!=='1'&&item.dataset.role!=='body');
  if(action!=='ungroup'&&selected.length<2){notify('Выберите несколько доступных объектов.');return;}
  if(!selected.length)return;
  editorRoot.begin(action);
  if(action==='align'){
    const models=selected.map(canvasGeometry);
    const alignment=document.querySelector('#canvasGroupAlignment').value;
    for(const shape of models){
      const {x,y}=alignedPosition(models,shape,alignment);
      shape.element.dataset.x=String(x);shape.element.dataset.y=String(y);
      if(shape.element.dataset.objectType==='image')shape.element.dataset.layoutMode='free';
      applyCanvasObjectGeometry(shape.element);
    }
  }else{
    const group=action==='group'?crypto.randomUUID():'';
    for(const element of selected)element.dataset.groupId=group;
  }
  syncCanvasDomToState();editorRoot.commit();
  attachCanvasWrapProxies();updateCanvasInspector();
}

function setCanvasCoordinate(axis,value){
  const object=selectedCanvasObject;
  if(!object||object.dataset.locked==='1'||object.dataset.role==='body'||!Number.isFinite(value))return;
  editorRoot.begin('coordinate');
  const geometry=canvasGeometry(object);
  object.dataset[axis]=String(clampCanvas(value,0,axis==='x'?PAGE_CANVAS_W-geometry.w:PAGE_CANVAS_H-geometry.h));
  if(object.dataset.objectType==='image')object.dataset.layoutMode='free';
  applyCanvasObjectGeometry(object);
  syncCanvasDomToState();editorRoot.commit();attachCanvasWrapProxies();updateCanvasInspector();
}
function updateCanvasInspector(){
  const empty=document.querySelector('#canvasObjectEmpty'),box=document.querySelector('#canvasObjectControls');
  if(!empty||!box)return;
  const obj=selectedCanvasObject&&document.body.contains(selectedCanvasObject)?selectedCanvasObject:null;
  const objectList=document.querySelector('#canvasObjectList');
  if(objectList)objectList.value=obj?.dataset.objectId||'';
  empty.hidden=!!obj;box.hidden=!obj;if(!obj)return;
  for(const axis of ['X','Y']){
    const input=document.querySelector(`#canvasExact${axis}`);
    if(input){input.value=Number(obj.dataset[axis.toLowerCase()]||0).toFixed(1);input.disabled=obj.dataset.locked==='1'||obj.dataset.role==='body';}
  }
  const ratio=document.querySelector('#canvasKeepRatio');
  if(ratio){ratio.checked=obj.dataset.keepRatio!=='0';ratio.disabled=obj.dataset.locked==='1';}
  const isImage=obj.dataset.objectType==='image';
  const remove=box.querySelector('#canvasDeleteButton');
  remove.textContent=isImage?'Удалить изображение':'Удалить объект';
  remove.disabled=obj.dataset.locked==='1';
  box.querySelectorAll('[data-image-only]').forEach(button=>button.hidden=!isImage);
  const kind=document.querySelector('#canvasObjectKind');if(kind)kind.textContent=isImage?'Фото / изображение':'Текстовый блок';
  const imageControls=document.querySelector('#canvasImageControls');if(imageControls)imageControls.hidden=!isImage;
  const textControls=document.querySelector('#canvasTextControls');if(textControls)textControls.hidden=isImage;
  const rot=document.querySelector('#canvasRotationSlider'),ro=document.querySelector('#canvasRotationOutput');if(rot)rot.value=String(Math.round(Number(obj.dataset.rotation)||0));if(ro)ro.textContent=`${Math.round(Number(obj.dataset.rotation)||0)}°`;
  const lock=document.querySelector('#canvasLockButton');if(lock)lock.textContent=obj.dataset.locked==='1'?'🔒 Разблокировать':'🔓 Зафиксировать';
  if(isImage){
    const op=document.querySelector('#canvasOpacitySlider'),oo=document.querySelector('#canvasOpacityOutput');const opacity=Math.round(Number(obj.dataset.opacity??1)*100);if(op)op.value=String(opacity);if(oo)oo.textContent=`${opacity}%`;
    const rad=document.querySelector('#canvasRadiusSlider'),rout=document.querySelector('#canvasRadiusOutput');if(rad)rad.value=String(Number(obj.dataset.radius)||0);if(rout)rout.textContent=`${Number(obj.dataset.radius)||0}px`;
    const fit=document.querySelector('#canvasImageFit');if(fit)fit.value=obj.dataset.fit||'cover';
    const wrap=document.querySelector('#canvasImageWrap');if(wrap)wrap.value=obj.dataset.wrapMode||'around';
    const layout=document.querySelector('#canvasImageLayout');if(layout)layout.value=obj.dataset.layoutMode||'free';
    const caption=document.querySelector('#canvasImageCaption');if(caption)caption.value=obj.dataset.caption||'';
    const gap=document.querySelector('#canvasWrapGapSlider'),go=document.querySelector('#canvasWrapGapOutput');if(gap)gap.value=String(Number(obj.dataset.gap)||14);if(go)go.textContent=`${Number(obj.dataset.gap)||14}px`;
  }else{
    const bg=document.querySelector('#canvasTextBgColor'),mode=document.querySelector('#canvasTextBgMode'),flow=document.querySelector('#canvasTextFlow');
    const current=obj.dataset.bg||'transparent';if(bg)bg.value=current==='transparent'?'#fff1a8':current;if(mode)mode.value=current==='transparent'?'transparent':'color';if(flow)flow.value=obj.dataset.flow==='0'?'0':'1';
  }
}
function canvasPointerToUnits(canvas,clientX,clientY){
  const r=canvas.getBoundingClientRect();return {x:(clientX-r.left)/Math.max(1,r.width)*PAGE_CANVAS_W,y:(clientY-r.top)/Math.max(1,r.height)*PAGE_CANVAS_H*(Number(canvas.dataset.sheetOverflow)||1)};
}
function showCanvasGuides(canvas,obj){
  const x=Number(obj.dataset.x)||0,y=Number(obj.dataset.y)||0,w=Number(obj.dataset.w)||0,h=Number(obj.dataset.h)||0;
  const vx=Math.abs(x+w/2-PAGE_CANVAS_W/2)<7,hy=Math.abs(y+h/2-PAGE_CANVAS_H/2)<7;
  canvas.classList.toggle('show-guide-v',vx);canvas.classList.toggle('show-guide-h',hy);return {vx,hy};
}
function clearCanvasGuides(canvas){canvas?.classList.remove('show-guide-v','show-guide-h');}
function finishCanvasObjectGesture(obj,canvas){
  obj?.classList.remove('is-dragging','is-resizing','is-rotating');clearCanvasGuides(canvas);syncCanvasDomToState();editorRoot.commit();save();attachCanvasWrapProxies();updateCanvasInspector();
}
function startCanvasDrag(event,object){
  if(!object||object.dataset.locked==='1'||event.button!==0)return;
  event.preventDefault();event.stopPropagation();
  const canvas=object.closest('#freePageCanvas');
  if(!canvas)return;
  editorRoot.begin('move');
  if(!selectedCanvasIds.has(object.dataset.objectId))selectCanvasObject(object);
  object.classList.add('is-dragging');
  const members=[...canvas.querySelectorAll(':scope > .is-selected')].filter(element=>element.dataset.locked!=='1'&&
    (element===object||element.dataset.role!=='body')).map(canvasGeometry);
  const primary=members.find(member=>member.element===object);
  if(!primary){editorRoot.cancel();return;}
  for(const {element} of members)if(element.dataset.objectType==='image')element.dataset.layoutMode='free';
  const start=canvasPointerToUnits(canvas,event.clientX,event.clientY);
  const target=event.currentTarget;
  try{target.setPointerCapture(event.pointerId);}catch{}
  const move=gesture=>{
    const point=canvasPointerToUnits(canvas,gesture.clientX,gesture.clientY);
    let dx=point.x-start.x,dy=point.y-start.y;
    if(state.ui.studioGrid&&!gesture.altKey){
      dx=Math.round((primary.x+dx)/10)*10-primary.x;
      dy=Math.round((primary.y+dy)/10)*10-primary.y;
    }
    const centerX=PAGE_CANVAS_W/2-primary.w/2,centerY=PAGE_CANVAS_H/2-primary.h/2;
    if(!gesture.altKey&&Math.abs(primary.x+dx-centerX)<7)dx=centerX-primary.x;
    if(!gesture.altKey&&Math.abs(primary.y+dy-centerY)<7)dy=centerY-primary.y;
    const difference=groupDelta(members,dx,dy);
    for(const {element,x,y} of members){
      element.dataset.x=String(x+difference.x);
      element.dataset.y=String(y+difference.y);
      applyCanvasObjectGeometry(element);
    }
    showCanvasGuides(canvas,object);attachCanvasWrapProxies();
  };
  const up=gesture=>{
    try{target.releasePointerCapture(gesture.pointerId);}catch{}
    target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',up);target.removeEventListener('pointercancel',up);
    finishCanvasObjectGesture(object,canvas);
  };
  target.addEventListener('pointermove',move);target.addEventListener('pointerup',up);target.addEventListener('pointercancel',up);
}
function startCanvasResize(e,obj,dir){
  if(!obj||obj.dataset.locked==='1'||e.button!==0)return;e.preventDefault();e.stopPropagation();editorRoot.begin('resize');const canvas=obj.closest('#freePageCanvas');if(!canvas)return;selectCanvasObject(obj);obj.classList.add('is-resizing');
  const start=canvasPointerToUnits(canvas,e.clientX,e.clientY),ox=Number(obj.dataset.x)||0,oy=Number(obj.dataset.y)||0,ow=Number(obj.dataset.w)||100,oh=Number(obj.dataset.h)||100,ratio=ow/Math.max(1,oh),isImage=obj.dataset.objectType==='image';const target=e.currentTarget;try{target.setPointerCapture(e.pointerId);}catch{}
  const move=ev=>{const pt=canvasPointerToUnits(canvas,ev.clientX,ev.clientY);let dx=pt.x-start.x,dy=pt.y-start.y,x=ox,y=oy,w=ow,h=oh;const minW=isImage?60:90,minH=isImage?50:48;if(dir.includes('e'))w=Math.max(minW,ow+dx);if(dir.includes('s'))h=Math.max(minH,oh+dy);if(dir.includes('w')){w=Math.max(minW,ow-dx);x=ox+(ow-w);}if(dir.includes('n')){h=Math.max(minH,oh-dy);y=oy+(oh-h);}if(isImage&&obj.dataset.keepRatio!=='0'&&!ev.shiftKey&&dir.length===2){if(Math.abs(dx)>Math.abs(dy)){h=w/ratio;if(dir.includes('n'))y=oy+oh-h;}else{w=h*ratio;if(dir.includes('w'))x=ox+ow-w;}}w=clampCanvas(w,minW,PAGE_CANVAS_W);h=clampCanvas(h,minH,PAGE_CANVAS_H);x=clampCanvas(x,0,PAGE_CANVAS_W-w);y=clampCanvas(y,0,PAGE_CANVAS_H-h);obj.dataset.x=String(x);obj.dataset.y=String(y);obj.dataset.w=String(w);obj.dataset.h=String(h);applyCanvasObjectGeometry(obj);attachCanvasWrapProxies();};
  const up=ev=>{try{target.releasePointerCapture(ev.pointerId);}catch{}target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',up);target.removeEventListener('pointercancel',up);finishCanvasObjectGesture(obj,canvas);};target.addEventListener('pointermove',move);target.addEventListener('pointerup',up);target.addEventListener('pointercancel',up);
}
function startCanvasRotate(e,obj){
  if(!obj||obj.dataset.locked==='1'||e.button!==0)return;e.preventDefault();e.stopPropagation();editorRoot.begin('rotate');const canvas=obj.closest('#freePageCanvas');if(!canvas)return;selectCanvasObject(obj);obj.classList.add('is-rotating');const or=obj.getBoundingClientRect(),cx=or.left+or.width/2,cy=or.top+or.height/2;const startAngle=Math.atan2(e.clientY-cy,e.clientX-cx)*180/Math.PI,base=Number(obj.dataset.rotation)||0,target=e.currentTarget;try{target.setPointerCapture(e.pointerId);}catch{}
  const move=ev=>{let angle=base+(Math.atan2(ev.clientY-cy,ev.clientX-cx)*180/Math.PI-startAngle);if(!ev.altKey)angle=Math.round(angle/5)*5;obj.dataset.rotation=String(Math.round(angle));applyCanvasObjectGeometry(obj);updateCanvasInspector();};
  const up=ev=>{try{target.releasePointerCapture(ev.pointerId);}catch{}target.removeEventListener('pointermove',move);target.removeEventListener('pointerup',up);target.removeEventListener('pointercancel',up);finishCanvasObjectGesture(obj,canvas);};target.addEventListener('pointermove',move);target.addEventListener('pointerup',up);target.addEventListener('pointercancel',up);
}
function addCanvasChrome(obj){
  if(obj.querySelector(':scope > .canvas-object-chrome'))return;
  const chrome=document.createElement('div');chrome.className='canvas-object-chrome';chrome.setAttribute('contenteditable','false');
  const move=document.createElement('button');move.type='button';move.className='canvas-move-handle';move.title='Перетащить';move.textContent='⠿';move.addEventListener('pointerdown',e=>startCanvasDrag(e,obj));chrome.appendChild(move);
  if(obj.dataset.objectType==='image'){
    const remove=document.createElement('button');
    remove.type='button';remove.className='canvas-delete-handle';remove.dataset.action='canvas-delete-image';
    remove.setAttribute('aria-label','Удалить изображение');remove.title='Удалить изображение';remove.textContent='🗑';
    chrome.appendChild(remove);
  }
  for(const dir of ['nw','n','ne','e','se','s','sw','w']){const h=document.createElement('span');h.className=`canvas-resize-handle handle-${dir}`;h.dataset.dir=dir;h.addEventListener('pointerdown',e=>startCanvasResize(e,obj,dir));chrome.appendChild(h);}
  const rot=document.createElement('span');rot.className='canvas-rotate-handle';rot.title='Повернуть';rot.addEventListener('pointerdown',e=>startCanvasRotate(e,obj));chrome.appendChild(rot);obj.appendChild(chrome);
}
function autoGrowCanvasText(content){
  const obj=content.closest('.canvas-text-object'),canvas=obj?.closest('#freePageCanvas');if(!obj||!canvas)return;const overflow=content.scrollHeight-content.clientHeight;if(overflow<=2)return;const cr=canvas.getBoundingClientRect();const extra=overflow/Math.max(1,cr.height)*PAGE_CANVAS_H+8;const y=Number(obj.dataset.y)||0;obj.dataset.h=String(Math.min(PAGE_CANVAS_H-y,Number(obj.dataset.h||120)+extra));applyCanvasObjectGeometry(obj);
}
const pendingCompositions=new Map();

function assignPageText(page,object,doc){
  setPageText(page,object,textSnapshot(doc));
}

function completeTextReflow(object,selection,index,count){
  const target={index,objectId:object.id,text:{id:object.id,selection}};
  editorRoot.commit({count,selection:target});
  studioTextFocus=target.text;
  state.ui.bookPageIndex=index;
  state.ui.canvasSelectedObjectId=object.id;
  render();
}

function sameFlowLayout(first,next,body,continuation){
  const defaults={fontFamily:'Georgia',fontSize:18,lineHeight:1.55,color:null,align:'left',background:'transparent',padding:6};
  return first.chapter?.id===next.chapter?.id&&
    ['x','y','w','h','rotation'].every(key=>Number(body[key]||0)===Number(continuation[key]||0))&&
    Object.entries(defaults).every(([key,value])=>(body.style?.[key]??value)===(continuation.style?.[key]??value))&&
    String(first.canvas.background.color)===String(next.canvas.background.color)&&
    !first.canvas.background.image&&!next.canvas.background.image&&first.canvas.textColor===next.canvas.textColor;
}

function backfillText(ctx,body,editor,initial){
  const pages=workPages(ctx.w);
  const next=pages[ctx.idx+1];
  if(!ctx.page.flow||ctx.page.flow.id!==next?.flow?.id)return false;
  const continuation=next.canvas.objects.find(object=>object.role==='body');
  if(!continuation||continuation.locked||!sameFlowLayout(ctx.page,next,body,continuation))return false;
  const original=editor.state.doc;
  const selection=editor.state.selection.toJSON();
  const following=original.type.schema.nodeFromJSON(readTextDocument(continuation).toJSON());
  const combined=joinTextDocuments(original,following,next.flow.joinsParagraph);
  updateTextDocument(editor,combined,selection);
  if(!editor.state.doc.eq(combined)){
    updateTextDocument(editor,original,selection);
    return false;
  }
  const pagination=paginateBody(editor);
  if(pagination&&(pagination.pages.length!==2||pagination.selectedPage!==0)){
    updateTextDocument(editor,original,selection);
    return false;
  }
  editorRoot.begin('backfill',{...initial,count:2,group:null});
  if(pagination){
    assignPageText(ctx.page,body,pagination.pages[0]);
    assignPageText(next,continuation,pagination.pages[1]);
    ctx.page.overflowRatio=pagination.overflow[0];next.overflowRatio=pagination.overflow[1];
    next.flow={...next.flow,joinsParagraph:pagination.breaks[0]==='paragraph'};
    completeTextReflow(body,pagination.selection,ctx.idx,2);
  }else{
    assignPageText(ctx.page,body,editor.state.doc);
    delete ctx.page.overflowRatio;
    let count=2;
    if(next.canvas.objects.length===1&&!next.label){
      pages.splice(ctx.idx+1,1);count=1;
    }else{
      assignPageText(next,continuation,original.type.createAndFill());
      delete next.flow;
    }
    completeTextReflow(body,selection,ctx.idx,count);
  }
  return true;
}

function commitTextChange(ctx,object,editor,initial,shrinking=false){
  const key=object.id;
  pendingCompositions.delete(key);
  const flowing=ctx.w.editorMode==='document'&&object.role==='body'&&Math.abs(object.rotation||0)<1;
  if(flowing&&shrinking&&backfillText(ctx,object,editor,initial))return;
  editorRoot.begin('edit text',initial);
  const pagination=flowing?paginateBody(editor):null;
  if(!pagination){
    Object.assign(object,textSnapshot(editor.state.doc));
    if(!flowing)autoGrowCanvasText(editor.view.dom);
    syncCanvasDomToState();
    editorRoot.commit({selection:{index:ctx.idx,objectId:key,text:{id:key,selection:editor.state.selection.toJSON()}}});
    updateEditorWordCount();
    const composition=editor.view.dom.closest('.page-composition');
    renderPageNotes(composition);
    workImages.attach(editor.view.dom);
    return;
  }
  const [, ...following]=materializePagination(ctx.page,object,pagination,textSnapshot);
  workPages(ctx.w).splice(ctx.idx+1,0,...following);
  const selected=pagination.selectedPage?following[pagination.selectedPage-1].canvas.objects[0]:object;
  completeTextReflow(selected,pagination.selection,ctx.idx+pagination.selectedPage,following.length+1);
}

function attachCanvasInteractions(){
  const canvas=document.querySelector('#freePageCanvas');if(!canvas){selectedCanvasObject=null;selectedCanvasIds.clear();return;}
  if(canvas.dataset.pageId!==canvasSelectionScope){selectedCanvasIds.clear();canvasSelectionScope=canvas.dataset.pageId;}
  canvas.addEventListener('pointerdown',e=>{if(e.target===canvas||e.target.classList.contains('page-background-image'))selectCanvasObject(null);});
  canvas.addEventListener('dblclick',e=>{if(e.target.closest('.canvas-object'))return;const pt=canvasPointerToUnits(canvas,e.clientX,e.clientY);addCanvasTextObject('text',pt.x,pt.y);});
  canvas.addEventListener('dragover',e=>{if([...e.dataTransfer?.items||[]].some(i=>i.type?.startsWith('image/'))){e.preventDefault();canvas.classList.add('is-file-over');}});
  canvas.addEventListener('dragleave',e=>{if(!canvas.contains(e.relatedTarget))canvas.classList.remove('is-file-over');});
  canvas.addEventListener('drop',handleCanvasImageDrop);
  canvas.addEventListener('paste',handleCanvasImagePaste);
  canvas.querySelectorAll(':scope > .canvas-object').forEach(obj=>{
    addCanvasChrome(obj);obj.addEventListener('pointerdown',e=>{
      if(e.shiftKey&&obj.dataset.role!=='body'){e.preventDefault();selectCanvasObject(obj,{extend:true});return;}
      if(!selectedCanvasIds.has(obj.dataset.objectId))selectCanvasObject(obj);
      else refreshCanvasSelection(obj);
      if(obj.dataset.objectType==='image'&&!e.target.closest('.canvas-object-chrome')){
        obj.tabIndex=-1;
        obj.focus({preventScroll:true});
        if(obj.dataset.locked!=='1')startCanvasDrag(e,obj);
      }
    },true);
    const frame=obj.querySelector('.canvas-text-frame');
    const object=currentCanvasState()?.canvas.objects.find(item=>item.id===obj.dataset.objectId);
    if(!frame||!object)return;
    const editor=mountRichText(frame,object,{
      onChange:(current,transaction)=>{
        const ctx=currentCanvasState();
        const live=ctx?.canvas.objects.find(item=>item.id===obj.dataset.objectId);
        if(!live)return;
        const key=live.id;
        const initial={selection:{index:ctx.idx,objectId:key,text:{id:key,selection:transaction.getMeta('studioSelectionBefore')||current.state.selection.toJSON()}},
          group:transaction.getMeta('uiEvent')||transaction.steps.some(step=>step.toJSON().stepType!=='replace')?null:key};
        if(pendingCompositions.has(key))initial.selection=pendingCompositions.get(key);
        if(current.view.composing){
          if(!pendingCompositions.has(key)){
            pendingCompositions.set(key,initial.selection);
            editorRoot.begin('composition',initial);
          }
          Object.assign(live,textSnapshot(current.state.doc));
          syncCanvasDomToState();
          scheduleStudioAutosave(ctx.w);
          return;
        }
        commitTextChange(ctx,live,current,initial,transaction.doc.content.size<transaction.before.content.size);
      },
      history:command=>editorRoot[command](),
      onFocus:current=>{activeTextEditor=current;selectCanvasObject(obj);syncEditorToolbar();},
      onSelection:syncEditorToolbar,
      save:()=>saveWork('draft'),
      invalidPaste:()=>showFeedback('Изображения вставляйте файлом, чтобы сохранить их в облаке.')
    });
    richEditors.set(obj,editor);
    editor.view.dom.addEventListener('compositionend',()=>{
      requestAnimationFrame(()=>{
        const initial=pendingCompositions.get(object.id);
        const ctx=currentCanvasState();
        const live=ctx?.canvas.objects.find(item=>item.id===object.id);
        if(initial&&live&&!editor.isDestroyed)commitTextChange(ctx,live,editor,{selection:initial});
      });
    });
  });
  const wanted=state.ui.canvasSelectedObjectId;const target=wanted?canvas.querySelector(`[data-object-id="${CSS.escape(wanted)}"]`):null;if(target)selectCanvasObject(target);
  if(!document.body.dataset.canvasKeysBound){document.body.dataset.canvasKeysBound='1';document.addEventListener('keydown',e=>{const obj=selectedCanvasObject;if(!obj||!document.body.contains(obj))return;if(e.defaultPrevented||e.target.closest?.('[contenteditable=true],input,textarea,select,[role=dialog]')||state.ui.modal)return;if((e.key==='Delete'||e.key==='Backspace')){e.preventDefault();deleteSelectedCanvasObject();return;}if((e.ctrlKey||e.metaKey)&&typeof e.key==='string'&&e.key.toLowerCase()==='d'){e.preventDefault();duplicateSelectedCanvasObject();return;}if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)&&obj.dataset.locked!=='1'){e.preventDefault();editorRoot.begin('keyboard move');if(obj.dataset.objectType==='image')obj.dataset.layoutMode='free';const step=e.shiftKey?10:1;let x=Number(obj.dataset.x)||0,y=Number(obj.dataset.y)||0,w=Number(obj.dataset.w)||100,h=Number(obj.dataset.h)||100;if(e.key==='ArrowLeft')x-=step;if(e.key==='ArrowRight')x+=step;if(e.key==='ArrowUp')y-=step;if(e.key==='ArrowDown')y+=step;obj.dataset.x=String(clampCanvas(x,0,PAGE_CANVAS_W-w));obj.dataset.y=String(clampCanvas(y,0,PAGE_CANVAS_H-h));applyCanvasObjectGeometry(obj);syncCanvasDomToState();editorRoot.commit();scheduleStudioAutosave();attachCanvasWrapProxies();}if(e.key==='Escape')selectCanvasObject(null);});}
}
async function placeUploadedImages(files,x,y){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const {w:work,page}=ctx;
  const uploaded=[];
  for(const file of files){
    if(state.user?.id!==work.authorId||!state.studioWorks.includes(work))return;
    try{uploaded.push(await uploadStudioAsset(file,work.draftId,work.authorId));}
    catch(error){showFeedback(`Не удалось загрузить «${file.name}»: ${error.message}`);}
  }
  if(!uploaded.length||state.user?.id!==work.authorId||!state.studioWorks.includes(work))return;
  (work.mediaLibrary??=[]).push(...uploaded);
  const current=currentCanvasState();
  if(current?.w===work&&current.page.id===page.id){
    syncCanvasDomToState();
    editorRoot.begin('add images');
    for(const [index,asset] of uploaded.entries())insertCanvasImage(current,asset.url,asset.name,x+index*30,y+index*26,asset);
    editorRoot.commit();
    render();
  }else scheduleStudioAutosave(work);
}

async function handleCanvasImageDrop(e){
  const canvas=e.currentTarget;
  canvas.classList.remove('is-file-over');
  const files=[...e.dataTransfer?.files||[]].filter(item=>item.type?.startsWith('image/'));
  if(!files.length)return;
  e.preventDefault();
  const point=canvasPointerToUnits(canvas,e.clientX,e.clientY);
  try{await placeUploadedImages(files,point.x-140,point.y-110);}
  catch(error){showFeedback(`Не удалось загрузить изображение: ${error.message}`);}
}
async function handleCanvasImagePaste(e){
  const files=[...e.clipboardData?.files||[]].filter(item=>item.type?.startsWith('image/'));
  if(!files.length)return;
  e.preventDefault();
  try{await placeUploadedImages(files,240,250);}
  catch(error){showFeedback(`Не удалось вставить изображение: ${error.message}`);}
}
function addCanvasTextObject(kind='text',x=100,y=120){
  const ctx=currentCanvasState();if(!ctx)return;syncCanvasDomToState();editorRoot.begin('create text');const id=`text-${Date.now()}-${Math.random().toString(36).slice(2,6)}`,note=kind==='note';const z=Math.max(0,...ctx.canvas.objects.map(o=>Number(o.z)||0))+1;ctx.canvas.objects.push({id,type:'text',x:clampCanvas(x,0,PAGE_CANVAS_W-260),y:clampCanvas(y,0,PAGE_CANVAS_H-120),w:note?300:360,h:note?180:150,z,rotation:0,html:note?'<p>Новая заметка</p>':'<p>Введите текст…</p>',flow:!note,locked:false,style:{fontFamily:'Georgia',fontSize:note?20:18,lineHeight:1.45,color:note?'#34230f':null,align:'left',background:note?'#fff1a8':'transparent',padding:note?18:8}});update(s=>s.ui.canvasSelectedObjectId=id,{persist:false});editorRoot.commit();save();render();requestAnimationFrame(()=>{const el=document.querySelector(`[data-object-id="${CSS.escape(id)}"]`);richEditors.get(el)?.chain().focus().selectAll().run();});
}
function insertCanvasImage(ctx,src,name,x,y,asset){
  const id=crypto.randomUUID();
  const zIndex=Math.max(0,...ctx.canvas.objects.map(object=>Number(object.z)||0))+1;
  ctx.canvas.objects.push(normalizeMediaObject({id,x,y,width:280,height:220,zIndex,assetId:asset.assetId,
    assetPath:asset.storagePath,url:src,alt:name||'Иллюстрация',layoutMode:'free',wrapMode:'around'},ctx.page.id));
  state.ui.canvasSelectedObjectId=id;
}
function addCanvasImageObject(src,name){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const asset=ctx.w.mediaLibrary.find(item=>item.url===src||item.src===src)||{};
  syncCanvasDomToState();
  editorRoot.begin('create image');
  insertCanvasImage(ctx,src,name,220,220,asset);
  editorRoot.commit();render();
}
function selectedImage(){
  const ctx=currentCanvasState();
  const object=ctx?.canvas.objects.find(item=>item.id===selectedCanvasObject?.dataset.objectId&&item.type==='image');
  if(!object){notify('Выберите изображение на листе.');return null;}
  if(object.locked){notify('Разблокируйте изображение.');return null;}
  return {ctx,object};
}
function updateSelectedImage(property,value){
  const selected=selectedImage();
  if(!selected)return;
  const {ctx,object}=selected;
  editorRoot.begin(property);
  if(property==='full')Object.assign(object,normalizeMediaObject({...object,x:0,y:0,width:PAGE_CANVAS_W,height:PAGE_CANVAS_H,
    rotation:0,layoutMode:'free',stack:'behind',wrapMode:'none'},ctx.page.id));
  if(property==='stack')Object.assign(object,normalizeMediaObject({...object,stack:value==='wrap'?'normal':value,
    wrapMode:value==='wrap'?'around':'none',wrap:value==='wrap'?'auto':'none'},ctx.page.id));
  if(property==='crop')Object.assign(object,normalizeMediaObject({...object,crop:value},ctx.page.id));
  editorRoot.commit();
  render();
}
function openCropCanvasImage(){
  const selected=selectedImage();
  if(!selected)return;
  const {x,y,width,height}=selected.object.crop||{x:0,y:0,width:1,height:1};
  openModal(`<h2>Обрезка изображения</h2><form id="studioCropForm"><p>Укажите долю, которую нужно обрезать с каждой стороны.</p><div class="studio-margin-inputs">${[
    ['left','Слева',x],['right','Справа',1-x-width],['top','Сверху',y],['bottom','Снизу',1-y-height]
  ].map(([name,label,value])=>`<label>${label}, %<input type="number" name="${name}" min="0" max="95" value="${Math.round(value*100)}" required></label>`).join('')}</div><p role="status" data-crop-status></p><button class="primary">Применить</button></form>`);
}
function cropCanvasImage(fields){
  const [x,right,y,bottom]=['left','right','top','bottom'].map(side=>Number(fields.get(side))/100);
  if(x+right>0.95||y+bottom>0.95){
    document.querySelector('[data-crop-status]').textContent='Оставьте не менее 5% ширины и высоты.';
    return;
  }
  closeModal();updateSelectedImage('crop',{x,y,width:1-x-right,height:1-y-bottom});
}
function openMoveCanvasObject(){
  const ctx=currentCanvasState();
  const object=ctx?.canvas.objects.find(item=>item.id===selectedCanvasObject?.dataset.objectId);
  if(!object)return;
  if(object.locked){notify('Разблокируйте объект.');return;}
  const pages=workPages(ctx.w);
  if(pages.length<2){notify('Сначала добавьте лист.');return;}
  openModal(`<h2>Перенести объект</h2><form id="studioMoveObjectForm"><label>Лист<select name="page" required>${
    pages.map((page,index)=>index===ctx.idx?'':`<option value="${esc(page.id)}">${esc(pageLabel(page,index))}</option>`).join('')
  }</select></label><button class="primary">Перенести</button></form>`);
}
function moveCanvasObject(fields){
  const ctx=currentCanvasState();
  const object=ctx?.canvas.objects.find(item=>item.id===selectedCanvasObject?.dataset.objectId);
  if(!object||object.locked)return;
  const pages=workPages(ctx.w);
  const index=pages.findIndex(page=>page.id===fields.get('page'));
  if(index<0||index===ctx.idx)return;
  const target=pages[index];
  const moved=object.type==='image'?normalizeMediaObject({...object,layoutMode:'free'},target.id):object;
  const sourceObjects=ctx.canvas.objects.filter(item=>item!==object);
  const targetObjects=[...target.canvas.objects,moved];
  closeModal();
  editorRoot.replace([
    {index:ctx.idx,page:{...ctx.page,canvas:{...ctx.canvas,objects:sourceObjects},html:sourceObjects.filter(item=>item.type==='text').map(item=>item.html).join('')}},
    {index,page:{...target,canvas:{...target.canvas,objects:targetObjects},html:targetObjects.filter(item=>item.type==='text').map(item=>item.html).join('')}}
  ],{index,objectId:object.id});
}
function deleteSelectedCanvasObject(){if(!selectedCanvasObject)return;const id=selectedCanvasObject.dataset.objectId,ctx=currentCanvasState();if(!ctx)return;const object=ctx.canvas.objects.find(item=>item.id===id);if(!object)return;if(object.locked){notify('Разблокируйте объект.');return;}if(object?.type==='text'&&plainObjectText(object).length>=200&&!window.confirm('Удалить текстовый блок? Действие можно отменить.'))return;syncCanvasDomToState();editorRoot.begin('delete');ctx.canvas.objects=ctx.canvas.objects.filter(o=>o.id!==id);update(s=>s.ui.canvasSelectedObjectId=null,{persist:false});selectedCanvasObject=null;selectedCanvasIds.clear();editorRoot.commit();save();render();}
function duplicateSelectedCanvasObject(){if(!selectedCanvasObject)return;const id=selectedCanvasObject.dataset.objectId,ctx=currentCanvasState();if(!ctx)return;syncCanvasDomToState();editorRoot.begin('duplicate');const source=ctx.canvas.objects.find(o=>o.id===id);if(!source)return;const clone=structuredClone(source);clone.id=`${source.type}-${Date.now()}-${Math.random().toString(36).slice(2,6)}`;clone.x=clampCanvas((source.x||0)+28,0,PAGE_CANVAS_W-(source.w||100));clone.y=clampCanvas((source.y||0)+28,0,PAGE_CANVAS_H-(source.h||100));clone.z=Math.max(0,...ctx.canvas.objects.map(o=>Number(o.z)||0))+1;if(clone.type==='image')clone.zIndex=clone.z;ctx.canvas.objects.push(clone);update(s=>s.ui.canvasSelectedObjectId=clone.id,{persist:false});editorRoot.commit();save();render();}
function setCanvasLayer(mode){if(!selectedCanvasObject)return;if(selectedCanvasObject.dataset.locked==='1'){notify('Разблокируйте объект.');return;}editorRoot.begin('layer');const canvas=selectedCanvasObject.closest('#freePageCanvas');if(!canvas)return;const objects=[...canvas.querySelectorAll(':scope > .canvas-object')].sort((a,b)=>(Number(a.dataset.z)||0)-(Number(b.dataset.z)||0));let i=objects.indexOf(selectedCanvasObject);if(i<0)return;let j=i;if(mode==='front')j=objects.length-1;else if(mode==='back')j=0;else if(mode==='forward')j=Math.min(objects.length-1,i+1);else if(mode==='backward')j=Math.max(0,i-1);objects.splice(i,1);objects.splice(j,0,selectedCanvasObject);objects.forEach((o,k)=>{o.dataset.z=String(k+1);o.style.setProperty('--object-order',String(k+1));});syncCanvasDomToState();editorRoot.commit();save();}
function toggleCanvasLock(){if(!selectedCanvasObject)return;editorRoot.begin('lock');selectedCanvasObject.dataset.locked=selectedCanvasObject.dataset.locked==='1'?'0':'1';selectedCanvasObject.classList.toggle('is-locked',selectedCanvasObject.dataset.locked==='1');richEditors.get(selectedCanvasObject)?.setEditable(selectedCanvasObject.dataset.locked!=='1',false);syncCanvasDomToState();editorRoot.commit();save();updateCanvasInspector();}
function setCanvasObjectProperty(prop,value,live=false){
  const obj=selectedCanvasObject;if(!obj)return;if(obj.dataset.locked==='1'){notify('Разблокируйте объект.');updateCanvasInspector();return;}editorRoot.begin(`change ${prop}`);const img=obj.querySelector('img');
  if(prop==='rotation'){obj.dataset.rotation=String(Number(value)||0);applyCanvasObjectGeometry(obj);const o=document.querySelector('#canvasRotationOutput');if(o)o.textContent=`${Math.round(Number(value)||0)}°`;}
  if(obj.dataset.objectType==='image'){
    if(prop==='opacity'){obj.dataset.opacity=String(value);if(img)img.style.opacity=String(value);const o=document.querySelector('#canvasOpacityOutput');if(o)o.textContent=`${Math.round(Number(value)*100)}%`;}
    if(prop==='radius'){obj.dataset.radius=String(Number(value)||0);if(img)img.parentElement.style.borderRadius=`${Number(value)||0}px`;const o=document.querySelector('#canvasRadiusOutput');if(o)o.textContent=`${Number(value)||0}px`;}
    if(prop==='fit'){obj.dataset.fit=String(value);if(img)img.style.objectFit=String(value);}
    if(prop==='layout'||prop==='wrap'){
      if(prop==='layout')obj.dataset.layoutMode=value==='flow'?'flow':'free';
      if(prop==='wrap')obj.dataset.wrapMode=String(value);
      const media=normalizeMediaObject({x:Number(obj.dataset.x),y:Number(obj.dataset.y),width:Number(obj.dataset.w),height:Number(obj.dataset.h),layoutMode:obj.dataset.layoutMode,wrapMode:obj.dataset.wrapMode});
      obj.dataset.x=String(media.x);obj.dataset.y=String(media.y);obj.dataset.w=String(media.width);obj.dataset.h=String(media.height);obj.dataset.wrap=media.wrap;
      applyCanvasObjectGeometry(obj);attachCanvasWrapProxies();
    }
    if(prop==='caption'){obj.dataset.caption=String(value);let caption=obj.querySelector('.canvas-image-caption');if(!caption){caption=document.createElement('span');caption.className='canvas-image-caption';obj.appendChild(caption);}caption.textContent=String(value);}
    if(prop==='gap'){obj.dataset.gap=String(Number(value)||0);const o=document.querySelector('#canvasWrapGapOutput');if(o)o.textContent=`${Number(value)||0}px`;attachCanvasWrapProxies();}
  }else{
    const content=obj.querySelector('.canvas-text-content');
    if(prop==='textBg'){obj.dataset.bg=String(value);if(content)content.style.background=String(value);const mode=document.querySelector('#canvasTextBgMode');if(mode)mode.value='color';}
    if(prop==='textBgMode'){if(String(value)==='transparent'){obj.dataset.bg='transparent';if(content)content.style.background='transparent';}else{const c=document.querySelector('#canvasTextBgColor')?.value||'#fff1a8';obj.dataset.bg=c;if(content)content.style.background=c;}}
    if(prop==='flow'){obj.dataset.flow=String(value)==='0'?'0':'1';attachCanvasWrapProxies();}
  }
  syncCanvasDomToState();editorRoot.commit();if(live)scheduleStudioAutosave();else save();
}
function applyCanvasBackgroundDom(){
  const ctx=currentCanvasState(),canvas=document.querySelector('#freePageCanvas');if(!ctx||!canvas)return;const bg=ctx.canvas.background||{};canvas.dataset.bgColor=bg.color||'#f7f1e5';canvas.dataset.bgImage=bg.image||'';canvas.dataset.bgFit=bg.fit||'cover';canvas.dataset.textColor=ctx.canvas.textColor||'#191715';canvas.style.backgroundColor=bg.color||'#f7f1e5';let im=canvas.querySelector(':scope > .page-background-image');if(bg.image){if(!im){im=document.createElement('img');im.className='page-background-image';im.alt='';im.draggable=false;canvas.prepend(im);}const path=workAssetPath(bg.image);if(path){if(im.dataset.workAsset!==path)im.removeAttribute('src');im.dataset.workAsset=path;}else{delete im.dataset.workAsset;im.src=bg.image;}im.style.objectFit=bg.fit||'cover';workImages.attach(canvas);}else im?.remove();canvas.querySelectorAll('.canvas-text-object').forEach(o=>{const content=o.querySelector('.canvas-text-content');if(content&&!o.dataset.baseColor)content.style.color=ctx.canvas.textColor||'#191715';});
}
function setPageBackgroundColor(color){const ctx=currentCanvasState();if(!ctx)return;editorRoot.begin('background color');ctx.canvas.background.color=String(color);editorRoot.commit();applyCanvasBackgroundDom();scheduleStudioAutosave();}
function setPageTextColor(color){const ctx=currentCanvasState();if(!ctx)return;editorRoot.begin('text color');ctx.canvas.textColor=String(color);editorRoot.commit();applyCanvasBackgroundDom();scheduleStudioAutosave();}
function setPageBackgroundFit(fit){const ctx=currentCanvasState();if(!ctx)return;editorRoot.begin('background fit');ctx.canvas.background.fit=fit==='contain'?'contain':'cover';editorRoot.commit();applyCanvasBackgroundDom();scheduleStudioAutosave();}
function setPageBackgroundImage(src){const ctx=currentCanvasState();if(!ctx)return;editorRoot.begin('background');const asset=(ctx.w.mediaLibrary||[]).find(item=>(item.url||item.src)===src);Object.assign(ctx.canvas.background,{image:String(src||''),assetId:asset?.assetId||null,assetPath:asset?.storagePath||null,storagePath:asset?.storagePath||null});delete ctx.canvas.background.backgroundRecoveryKey;editorRoot.commit();applyCanvasBackgroundDom();attachEditorImageStatus();save();}
function clearPageBackgroundImage(){
  const ctx=currentCanvasState();
  if(!ctx?.canvas.background.image)return;
  editorRoot.begin('remove background');
  ctx.page.image='';
  setPageBackgroundImage('');
}
function studioUsesImage(w,path){
  const matches=value=>workAssetPath(value)===path;
  return matches(w.cover)||[...w.documentPages,...w.bookPages].some(page=>
    matches(page.image)||matches(page.canvas?.background?.image)||
    page.canvas?.objects?.some(object=>object.storagePath===path||matches(object.url)||
      hasManuscriptAsset(object.textDocument?.doc,path)));
}
async function removeStudioLibraryImage(path){
  const work=currentCanvasState()?.w;
  if(!work?.mediaLibrary.some(asset=>asset.storagePath===path))return;
  if(studioUsesImage(work,path)){notify('Изображение используется в рукописи. Сначала уберите его со страниц или обложки.');return;}
  const inHistory=work.draftRevision>0&&await rpc('lit_studio_asset_in_history',{
    p_draft:work.draftId,p_path:path
  }).catch(()=>null);
  if(currentCanvasState()?.w!==work||!work.mediaLibrary.some(asset=>asset.storagePath===path)||studioUsesImage(work,path))return;
  editorRoot.begin('remove library image',{media:true});
  work.mediaLibrary=work.mediaLibrary.filter(asset=>asset.storagePath!==path);
  editorRoot.commit();
  render();
  if(inHistory)notify('Изображение убрано из медиатеки. Файл сохранён для прежних версий.');
}
function hasManuscriptAsset(node,path){
  return node?.attrs?.media?.assetPath===path||node?.content?.some(child=>hasManuscriptAsset(child,path));
}
function mergeBands(bands){const sorted=bands.filter(b=>b.end>b.start).sort((a,b)=>a.start-b.start),out=[];for(const b of sorted){const last=out.at(-1);if(last&&b.start<=last.end)last.end=Math.max(last.end,b.end);else out.push({...b});}return out;}
function exclusionGradient(bands,height){const m=mergeBands(bands);if(!m.length)return 'none';const stops=['transparent 0%'];for(const b of m){const a=clampCanvas(b.start/height*100,0,100),z=clampCanvas(b.end/height*100,0,100);stops.push(`transparent ${a.toFixed(2)}%`,`rgba(0,0,0,1) ${a.toFixed(2)}%`,`rgba(0,0,0,1) ${z.toFixed(2)}%`,`transparent ${z.toFixed(2)}%`);}stops.push('transparent 100%');return `linear-gradient(to bottom,${stops.join(',')})`;}
function attachCanvasWrapProxies(root=document){
  root?.querySelectorAll('.page-composition').forEach(canvas=>{
    renderPageNotes(canvas);
    const images=[...canvas.querySelectorAll(':scope > .canvas-image-object[data-wrap="auto"]')];
    for(const textObj of canvas.querySelectorAll(':scope > .canvas-text-object')){
      const content=textObj.querySelector('.canvas-text-content');if(!content)continue;const rich=richEditors.get(textObj);if(!rich)content.querySelectorAll('.canvas-wrap-proxy').forEach(proxy=>proxy.remove());const tr=textObj.getBoundingClientRect();const left=[],right=[];
      for(const image of (textObj.dataset.flow==='1'&&Math.abs(Number(textObj.dataset.rotation)||0)<=1&&tr.width>=20&&tr.height>=20?images:[])){const ir=image.getBoundingClientRect();const ix=Math.max(ir.left,tr.left),iy=Math.max(ir.top,tr.top),rx=Math.min(ir.right,tr.right),by=Math.min(ir.bottom,tr.bottom);if(rx<=ix||by<=iy)continue;const gap=(Number(image.dataset.gap)||14)*(tr.width/PAGE_CANVAS_W);const center=(ir.left+ir.right)/2;const side=center<tr.left+tr.width/2?'left':'right';const band={start:Math.max(0,iy-tr.top-gap),end:Math.min(tr.height,by-tr.top+gap),width:side==='left'?Math.min(tr.width,rx-tr.left+gap):Math.min(tr.width,tr.right-ix+gap)};(side==='left'?left:right).push(band);}
      const widgets=[];
      for(const [side,bands] of [['left',left],['right',right]]){
        if(!bands.length)continue;
        const width=Math.max(...bands.map(band=>band.width));
        widgets.push({className:`canvas-wrap-proxy proxy-${side}`,style:`float:${side};width:${Math.max(1,width)}px;height:${Math.max(1,tr.height)}px;shape-outside:${exclusionGradient(bands,tr.height)};shape-image-threshold:.1;pointer-events:none;user-select:none;opacity:0;`});
      }
      if(rich)setTextExclusions(rich,widgets);
      else for(const widget of widgets){
        const proxy=document.createElement('span');proxy.className=widget.className;proxy.style.cssText=widget.style;content.prepend(proxy);
      }
    }
  });
}

function attachReadingProgress(text){
  const workId=text.dataset.work;
  if(!workId)return;
  const saved=Math.max(0,Math.min(100,Number(state.readingProgress?.[workId]||0)));
  const innerScroll=getComputedStyle(text).overflowY==='auto';
  const source=innerScroll?text:window;
  const measure=()=>innerScroll?{length:text.scrollHeight-text.clientHeight,position:text.scrollTop}:
    {length:text.offsetHeight-window.innerHeight,position:-text.getBoundingClientRect().top};
  if(saved>0&&saved<100)requestAnimationFrame(()=>{
    if(!text.isConnected)return;
    const {length}=measure();
    if(length<=0)return;
    if(innerScroll)text.scrollTop=length*saved/100;
    else window.scrollTo(0,window.scrollY+text.getBoundingClientRect().top+length*saved/100);
  });
  let timer;
  const onScroll=()=>{
    const {length,position}=measure();
    if(length<=0)return;
    const pct=Math.max(0,Math.min(99,Math.round(position/length*100)));
    const label=document.querySelector('#readerProgressValue');
    if(label)label.textContent=`${pct}%`;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      update(s=>{s.readingProgress[workId]=pct;if(!s.library.completed.includes(workId)&&!s.library.reading.includes(workId))s.library.reading.push(workId);});
      const work=state.works.find(item=>item.id===workId);
      if(work?.cloud)saveCloudReadingProgress(work,{progress:pct,status:'reading'}).catch(error=>reportSyncIssue('Прогресс чтения',error));
    },320);
  };
  source.addEventListener('scroll',onScroll,{passive:true});
  return ()=>source.removeEventListener('scroll',onScroll);
}

function activeRichEditor(){
  return activeTextEditor?.isEditable?activeTextEditor:[...richEditors.values()].find(editor=>editor.isEditable);
}
function updateEditorWordCount(){
  const label=document.querySelector('#editorWordCount');
  const ctx=currentCanvasState();
  if(!label||!ctx)return;
  const count=manuscriptStats(ctx.w,plainObjectText);
  label.textContent=`${count.words} слов · ${count.chars} знаков · ${count.pages} стр.`;
}
function execEditorCommand(command,value=null){
  const editor=activeRichEditor();
  if(command==='undo'||command==='redo'){editorRoot[command]();return;}
  if(!runTextCommand(editor,command,value))notify('Поставьте курсор в подходящий текстовый блок.');
  syncEditorToolbar();
}
function applyEditorTool(tool,value){
  if(!applyTextTool(activeRichEditor(),tool,value))notify('Выберите текстовый блок.');
  syncEditorToolbar();
}
function syncEditorToolbar(){
  const editor=activeRichEditor();
  const remove=app.querySelector('[data-action=remove-inline-media]');
  if(remove)remove.hidden=!hasSelectedIllustration(editor);
  if(!editor)return;
  const values=textTools(editor);
  const ribbon=document.querySelector('.word-ribbon');
  ribbon?.querySelectorAll('[data-editor-tool]').forEach(control=>{
    const value=String(values[control.dataset.editorTool]??'');
    if(control.tagName==='SELECT'&&[...control.options].some(option=>option.value===value))control.value=value;
  });
  for(const command of ['bold','italic','underline','strikeThrough']){
    ribbon?.querySelector(`[data-cmd="${command}"]`)?.setAttribute('aria-pressed',String(values[command]));
  }
}
function setStudioTab(tab){
  state.ui.studioTab=tab;
  const ribbon=document.querySelector('.word-ribbon');
  ribbon?.querySelectorAll('[role="tab"]').forEach(button=>{
    const active=button.dataset.tab===tab;
    button.classList.toggle('active',active);
    button.setAttribute('aria-selected',String(active));
    document.getElementById(button.getAttribute('aria-controls')).hidden=!active;
  });
}

function switchStudioMode(mode){
  const work=captureStudioDraft();
  if(!work||work.editorMode===mode||!['book','document'].includes(mode))return;
  work.editorMode=mode;
  state.ui.bookPageIndex=0;
  state.ui.bookSpreadIndex=0;
  state.ui.bookViewMode=false;
  state.ui.canvasSelectedObjectId=null;
  scheduleStudioAutosave(work);
  render();
}

function insertStudioPage(type='content',chapter){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const page=makeCanvasPage(type,ctx.w.title,ctx.w.author);
  if(chapter)page.chapter=chapter;
  else if(type==='content'&&ctx.page.chapter)page.chapter=ctx.page.chapter;
  if(type==='content')delete page.label;
  if(type==='cover')delete page.label;
  const index=ctx.idx+1;
  state.ui.bookViewMode=false;
  editorRoot.splice(index,0,[page],{index});
}

function studioDialogActions(operations,target){
  return operations.map(([operation,label,disabled])=>
    `<button type="button" data-action="studio-page-mutation" data-operation="${operation}" data-target="${target}" ${disabled?'disabled':''}>${label}</button>`).join('');
}

function openStudioPageOptions(){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const pages=workPages(ctx.w);
  const book=ctx.w.editorMode==='book';
  openModal(`<h2>${esc(pageLabel(ctx.page,ctx.idx))}</h2><div class="studio-dialog-actions">${studioDialogActions([
    ['rename','Переименовать'],['duplicate','Дублировать'],['previous','Сдвинуть выше',ctx.idx===0],
    ['next','Сдвинуть ниже',ctx.idx===pages.length-1],['delete','Удалить',pages.length===1],
    ...(book?[['cover','Добавить обложку'],['title','Добавить титульный лист']]:[])
  ],'page')}</div>`);
}

function openStudioChapterOptions(){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const chapter=chapterRange(workPages(ctx.w),ctx.idx);
  const label=chapter?.chapter.title||'Главы и подглавы';
  openModal(`<h2>${esc(label)}</h2><div class="studio-dialog-actions">${studioDialogActions([
    ['chapter','Новая глава'],['subchapter','Новая подглава',!chapter],['rename','Переименовать',!chapter],
    ['duplicate','Дублировать',!chapter],['previous','Сдвинуть выше',!chapter],['next','Сдвинуть ниже',!chapter],['delete','Удалить',!chapter]
  ],'chapter')}</div>`);
}

function handleStudioPageMutation(operation,target){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const pages=workPages(ctx.w);
  const isChapter=target==='chapter';
  if(operation==='chapter'||operation==='subchapter'){
    const title=prompt(operation==='chapter'?'Название главы':'Название подглавы')?.trim();
    if(!title)return;
    const level=operation==='chapter'?1:2;
    const id=crypto.randomUUID();
    if(ctx.page.type==='cover'||ctx.page.type==='title'||ctx.page.chapter){
      closeModal();insertStudioPage('content',{id,title,level});
    }else{
      closeModal();editorRoot.splice(ctx.idx,1,[{...ctx.page,chapter:{id,title,level}}],{index:ctx.idx});
    }
    return;
  }
  if(operation==='cover'||operation==='title'){closeModal();insertStudioPage(operation);return;}
  const range=isChapter?chapterRange(pages,ctx.idx,{includeChildren:operation!=='rename'}):{from:ctx.idx,to:ctx.idx+1};
  if(!range)return;
  const {from,to}=range;
  const source=pages.slice(from,to);
  if(operation==='rename'){
    const name=prompt('Новое название',isChapter?range.chapter.title:pageLabel(ctx.page,ctx.idx))?.trim();
    if(!name)return;
    const renamed=source.map(page=>isChapter?{...page,chapter:{...page.chapter,title:name}}:{...page,label:name});
    closeModal();editorRoot.splice(from,to-from,renamed,{index:ctx.idx});
  }else if(operation==='duplicate'){
    const copies=isChapter?duplicateChapter(source):[duplicatePage(ctx.page)];
    closeModal();editorRoot.splice(to,0,copies,{index:to});
  }else if(operation==='delete'){
    if(to-from>=pages.length){showFeedback('В произведении должен остаться хотя бы один лист.');return;}
    if(!window.confirm(`Удалить ${isChapter?'главу с её листами':'этот лист'}? Действие можно отменить.`))return;
    closeModal();editorRoot.splice(from,to-from,[],{index:Math.min(from,pages.length-(to-from)-1)});
  }else{
    const neighbor=operation==='previous'?from-1:to;
    if(!pages[neighbor]){showFeedback('Дальше переместить нельзя.');return;}
    const sibling=isChapter?(chapterRange(pages,neighbor)||{from:neighbor,to:neighbor+1}):{from:neighbor,to:neighbor+1};
    if(sibling.from<to&&sibling.to>from){showFeedback('Выберите соседнюю главу того же уровня.');return;}
    const other=pages.slice(sibling.from,sibling.to);
    closeModal();
    if(operation==='previous')editorRoot.splice(sibling.from,to-sibling.from,[...source,...other],{index:sibling.from});
    else editorRoot.splice(from,sibling.to-from,[...other,...source],{index:from+other.length});
  }
}

function measureStudioSheet(page,work){
  const body=page.canvas.objects.find(object=>object.role==='body');
  if(!body||body.locked||Math.abs(body.rotation||0)>=1)return [page];
  const host=document.createElement('div');
  host.className='studio-measurement-sheet';
  host.setAttribute('aria-hidden','true');
  host.innerHTML=pages.renderPageComposition(page,work,{editable:true,variant:'measurement'});
  const canvas=host.firstElementChild;
  canvas.removeAttribute('id');
  canvas.querySelectorAll('img').forEach(image=>image.removeAttribute('src'));
  const frame=canvas.querySelector(`[data-object-id="${CSS.escape(body.id)}"] .canvas-text-frame`);
  document.body.appendChild(host);
  const noop=()=>{};
  let editor;
  try{
    editor=mountRichText(frame,body,{onChange:noop,onFocus:noop,onSelection:noop,save:noop,invalidPaste:noop,history:noop});
    const object=frame.parentElement;
    richEditors.set(object,editor);
    attachCanvasWrapProxies(host);
    const pagination=paginateBody(editor);
    return pagination?materializePagination(page,body,pagination,textSnapshot):[page];
  }finally{
    richEditors.delete(frame.parentElement);
    editor?.destroy();
    host.remove();
  }
}

function openStudioMargins(){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const body=ctx.canvas.objects.find(object=>object.role==='body');
  const paper=normalizePaper(ctx.page.paper);
  const fields=[['left','Слева',body?.x??72],['right','Справа',body?PAGE_CANVAS_W-body.x-body.w:72],
    ['top','Сверху',body?.y??72],['bottom','Снизу',body?PAGE_CANVAS_H-body.y-body.h:72]];
  openModal(`<h2>Параметры листа</h2><form id="studioMarginsForm" class="publishing-form">
    <div class="studio-margin-inputs">
      <label>Размер<select name="format">${Object.keys(paperSizes).map(format=>`<option value="${format}" ${paper.format===format?'selected':''}>${format.toUpperCase()}</option>`).join('')}<option value="custom" ${paper.format==='custom'?'selected':''}>Пользовательский</option></select></label>
      <label>Ориентация<select name="orientation"><option value="portrait">Книжная</option><option value="landscape" ${paper.orientation==='landscape'?'selected':''}>Альбомная</option></select></label>
      <label>Ширина, мм<input name="width" type="number" min="50" max="1500" step="any" value="${paper.width}"></label>
      <label>Высота, мм<input name="height" type="number" min="50" max="1500" step="any" value="${paper.height}"></label>
      ${fields.map(([side,label,value])=>`<label>${label}, ед. сетки<input name="${side}" type="number" min="0" max="300" value="${Math.round(value)}" required></label>`).join('')}
      <label>Поля<select name="mirror"><option value="0">Слева и справа</option><option value="1">Внутри и снаружи</option></select></label>
      <label>Номер<select name="number">${[['center','По центру'],['left','Слева'],['right','Справа'],['none','Без номера']].map(([id,label])=>`<option value="${id}" ${paper.number===id?'selected':''}>${label}</option>`).join('')}</select></label>
      <label>Верхний колонтитул<input name="header" maxlength="180" value="${esc(paper.header)}"></label>
      <label>Нижний колонтитул<input name="footer" maxlength="180" value="${esc(paper.footer)}"></label>
      <label>Шрифт основного текста<select name="font"><option value="">Текущий</option>${['Georgia','Arial','Times New Roman','Verdana','Courier New'].map(font=>`<option>${font}</option>`).join('')}</select></label>
      <label>Размер основного шрифта<input name="fontSize" type="number" min="8" max="72" placeholder="Текущий"></label>
      <label>Межстрочный интервал<input name="lineHeight" type="number" step="0.05" min="0.8" max="4" placeholder="Текущий"></label>
      <label>Область<select name="scope"><option value="page">Лист</option>${ctx.page.chapter?'<option value="chapter">Глава</option>':''}<option value="work">Текущая раскладка</option></select></label>
    </div><p>Поля и шрифт применяются к основному тексту. Ручное форматирование сохраняется.</p><button class="primary">Применить</button></form>`,'wide');
}

function applyStudioMargins(form){
  const ctx=currentCanvasState();
  if(!ctx)return;
  const values=Object.fromEntries(form);
  const paper=normalizePaper(values);
  const active=workPages(ctx.w);
  const chapter=values.scope==='chapter'&&chapterRange(active,ctx.idx,{includeChildren:false});
  const from=values.scope==='work'?0:(chapter?.from??ctx.idx);
  const to=values.scope==='work'?active.length:(chapter?.to??ctx.idx+1);
  const replacement=[];
  let selected=ctx.idx;
  for(let index=from;index<to;index++){
    const page=structuredClone(active[index]);
    page.paper=paper;
    delete page.overflowRatio;
    const body=page.canvas.objects.find(object=>object.role==='body');
    if(body&&!body.locked){
      const [left,right]=[Number(values.left),Number(values.right)];
      const [x,outer]=values.mirror==='1'&&index%2===1?[right,left]:[left,right];
      const [y,bottom]=[Number(values.top),Number(values.bottom)];
      Object.assign(body,{x,y,w:PAGE_CANVAS_W-x-outer,h:PAGE_CANVAS_H-y-bottom});
      body.style={...body.style,...(values.font?{fontFamily:values.font}:{}),
        ...(values.fontSize?{fontSize:Number(values.fontSize)}:{}),...(values.lineHeight?{lineHeight:Number(values.lineHeight)}:{})};
    }
    if(index===ctx.idx)selected=from+replacement.length;
    replacement.push(...(ctx.w.editorMode==='document'?measureStudioSheet(page,ctx.w):[page]));
  }
  closeModal();
  editorRoot.splice(from,to-from,replacement,{index:selected});
}

function openStudioSearch(){
  openModal(`<h2>Найти и заменить</h2><form id="studioSearchForm"><label>Найти<input name="query" required></label><label>Заменить на<input name="replacement"></label><p role="status" data-studio-search-status></p><div class="studio-dialog-actions"><button class="primary">Найти далее</button><button type="button" data-action="studio-search-replace">Заменить все в режиме</button></div></form>`);
}

let lastStudioSearch=null;
function handleStudioSearch(action){
  const ctx=currentCanvasState();
  const form=document.querySelector('#studioSearchForm');
  if(!ctx||!form||!form.reportValidity())return;
  const fields=new FormData(form),needle=String(fields.get('query')),replacement=String(fields.get('replacement'));
  const pages=workPages(ctx.w);
  const status=form.querySelector('[data-studio-search-status]');
  if(action==='studio-search-replace'){
    let count=0,first=pages.length,last=-1;
    const modified=pages.map((page,index)=>{
      let changed=false;
      const objects=page.canvas.objects.map(object=>{
        if(object.type!=='text'||object.locked||!plainObjectText(object).includes(needle))return object;
        const result=replaceDocumentText(readTextDocument(object),needle,replacement);
        if(!result)return object;
        changed=true;count+=result.count;
        return {...object,...textSnapshot(result.doc)};
      });
      if(!changed)return page;
      first=Math.min(first,index);last=index;
      return {...page,canvas:{...page.canvas,objects},html:objects.filter(object=>object.type==='text').map(object=>object.html).join('')};
    });
    if(!count){status.textContent='Совпадений для замены нет.';return;}
    closeModal();
    editorRoot.splice(first,last-first+1,modified.slice(first,last+1),{index:ctx.idx});
    notify(`Заменено: ${count}`);
    return;
  }
  const found=[];
  for(const [index,page] of pages.entries())for(const object of page.canvas.objects){
    if(object.type!=='text'||object.locked||!plainObjectText(object).includes(needle))continue;
    for(const match of findText(readTextDocument(object),needle))found.push({index,id:object.id,...match});
  }
  if(!found.length){status.textContent='Совпадений нет.';return;}
  const previous=lastStudioSearch?.query===needle&&lastStudioSearch?.work===ctx.w.id&&lastStudioSearch?.mode===ctx.w.editorMode
    ?found.findIndex(match=>match.id===lastStudioSearch.id&&match.from===lastStudioSearch.from):-1;
  const first=found.findIndex(match=>match.index>=ctx.idx);
  const match=found[previous<0?Math.max(0,first):(previous+1)%found.length];
  lastStudioSearch={...match,query:needle,work:ctx.w.id,mode:ctx.w.editorMode};
  closeModal();
  state.ui.bookPageIndex=match.index;
  state.ui.bookViewMode=false;
  state.ui.canvasSelectedObjectId=match.id;
  studioTextFocus={id:match.id,selection:{anchor:match.from,head:match.to}};
  render();
}

function syncCurrentBookPage(){syncCanvasDomToState();}
function syncStudioEditor(){syncCanvasDomToState();}
function textFromHtml(html){
  const template=document.createElement('template');template.innerHTML=sanitizeHtml(html,{studio:true});
  const read=node=>{
    if(node.nodeType===3)return node.textContent;
    if(node.nodeName==='BR')return '\n';
    if(node.nodeName==='SUP'&&node.dataset.studioNote)return node.dataset.studioNote;
    const children=[...node.childNodes].map(read).join('');
    return /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|TR|PRE)$/.test(node.nodeName)?children+'\n':children;
  };
  return read(template.content).trim();
}
async function handleMediaUpload(event){
  const files=[...event.target.files||[]];
  if(!files.length)return;
  syncStudioEditor();
  try{await placeUploadedImages(files,220,220);}
  catch(error){showFeedback(`Не удалось загрузить изображение: ${error.message}`);}
  finally{event.target.value='';}
}
async function uploadStudioAsset(file,workId=currentCanvasState()?.w?.draftId||'draft',actor=state.user?.id){
  if(!isCloudAuthenticated())throw new Error('Для загрузки изображения нужна активная облачная сессия');
  return workAssets.uploadImage(file,{workId:String(workId).replace(/^cloud:/,''),actor});
}

function blankStudioWork(type,mode,id=crypto.randomUUID(),title='Без названия'){
  const user=state.user;
  return {id,draftId:id,draftRevision:0,authorId:user.id,author:user.name,title,kind:type==='fragment'?'Фрагмент':'Роман',
    genres:[],summary:'',cover:'/assets/home/reading-cover.png',version:'0.1',rating:0,ratingsCount:0,authorActivity:20,
    createdAt:new Date().toISOString(),minutes:2,publicationStatus:'draft',evaluationStatus:'closed',status:'draft',
    targetType:'Фрагмент',evaluationTarget:'Фрагмент',evaluationText:'',feedbackWanted:[],content:'',creationType:type,
    writingStatus:type==='draft'?'draft':'writing',editorMode:mode,documentPages:[makeCanvasPage('content',title,user.name)],
    bookPages:[makeCanvasPage('cover',esc(title),esc(user.name)),makeCanvasPage('title',esc(title),esc(user.name)),makeCanvasPage('content',title,user.name)],mediaLibrary:[]};
}

function openNewStudioWork(work){
  update(s=>{
    s.studioWorks.unshift(work);s.ui.selectedStudioWorkId=work.id;s.ui.createDraftType=null;
    s.ui.bookPageIndex=0;s.ui.bookViewMode=false;s.ui.bookSpreadIndex=0;s.ui.canvasSelectedObjectId=null;s.ui.page='create';
  });
  render();scheduleStudioAutosave();
}

function startCreateProject(type,mode){openNewStudioWork(blankStudioWork(type,mode));}

let pendingManuscript=null;

function openManuscriptImport(){
  pendingManuscript=null;
  openModal(importFileForm());
}

async function reviewManuscript(form){
  const file=new FormData(form).get('manuscript');
  if(!file?.size)throw new Error('Выберите файл с рукописью');
  const actor=state.user?.id;
  const project=currentCanvasState()?.w;
  const {inspectManuscript}=await import('./publishing/ManuscriptImport.js');
  const plan=await inspectManuscript(file);
  if(!form.isConnected||actor!==state.user?.id)return;
  pendingManuscript={plan,actor,project,uploaded:new Map(),draftId:crypto.randomUUID()};
  openModal(importPreview(plan,{canAppend:!!project,mode:project?.editorMode}),'wide');
}

function buildImportedPages(plan,mode,work,uploaded){
  const result=[];
  if(plan.cover&&mode==='book'){
    const cover=makeCanvasPage('cover',esc(plan.title),esc(work.author));
    const asset=uploaded.get(plan.cover);
    Object.assign(cover.canvas.background,{image:asset.url,assetPath:asset.storagePath,storagePath:asset.storagePath,fit:'cover'});
    result.push(cover);
  }
  for(const chapter of plan.chapters){
    const sheet=makeCanvasPage();
    delete sheet.label;
    sheet.chapter={id:crypto.randomUUID(),title:chapter.title,level:1};
    const body=sheet.canvas.objects[0];
    if(plan.layout){
      sheet.paper=normalizePaper(plan.layout.paper);
      const {left,right,top,bottom}=plan.layout.margins;
      Object.assign(body,{x:left,y:top,w:PAGE_CANVAS_W-left-right,h:PAGE_CANVAS_H-top-bottom});
    }
    assignPageText(sheet,body,readImportedDocument(chapter.html,uploaded));
    result.push(...measureStudioSheet(sheet,work));
  }
  return result;
}

async function applyManuscriptImport(form){
  const pending=pendingManuscript;
  if(!pending||pending.actor!==state.user?.id)return;
  const {plan,actor,project,uploaded}=pending;
  const fields=new FormData(form);
  const append=!plan.backup&&fields.get('destination')==='append';
  const mode=(plan.backup?.editorMode||fields.get('mode'))==='book'?'book':'document';
  if(append&&(!project||currentCanvasState()?.w!==project||project.editorMode!==mode)){
    throw new Error('Откройте текущий проект в выбранной раскладке, чтобы добавить листы');
  }
  const work=append?project:blankStudioWork('work',mode,pending.draftId,plan.title);
  for(const [key,file] of plan.images){
    if(pendingManuscript!==pending||actor!==state.user?.id)return;
    if(!uploaded.has(key))uploaded.set(key,await uploadStudioAsset(file,work.draftId,actor));
  }
  if(pendingManuscript!==pending||!form.isConnected||actor!==state.user?.id)return;
  if(plan.backup){
    const {restoreBackup}=await import('./publishing/PortableBackup.js');
    const restored=restoreBackup(plan.backup,uploaded,value=>textSnapshot(readTextDocument(value)));
    if(pendingManuscript!==pending||actor!==state.user?.id)return;
    Object.assign(work,restored,{creationType:'work',editorMode:mode,authorId:actor,author:state.user.name,version:'0.1'});
  }else{
    const imported=buildImportedPages(plan,mode,work,uploaded);
    work.mediaLibrary.push(...uploaded.values());
    if(append){
      const sheets=workPages(work);
      const target=sheets.length;
      closeModal();editorRoot.splice(target,0,imported,{index:target});return;
    }
    work[mode==='book'?'bookPages':'documentPages']=imported;
    work.summary=String(plan.summary||'');
    work.language=String(plan.language||'ru');
    if(plan.cover)work.cover=uploaded.get(plan.cover).url;
  }
  closeModal();openNewStudioWork(work);
}
async function openManuscriptExport(){
  const work=captureStudioDraft();
  if(!work)return;
  const {warningsFor}=await import('./publishing/ExportMarkup.js');
  if(currentCanvasState()?.w===work)openModal(exportForm(work,warningsFor(work,'docx')));
}

function loadWorkImageForExport(actor){
  const supported=new Set(['image/png','image/jpeg','image/gif','image/webp']);
  return async ({url,path})=>{
    if(state.user?.id!==actor)throw new Error('Учётная запись изменилась');
    const source=path?await signWorkAsset(path,actor):url;
    const parsed=new URL(source,location.origin);
    if(!['http:','https:'].includes(parsed.protocol))throw new Error('Недопустимый адрес иллюстрации');
    const response=await fetch(parsed,{credentials:'omit',referrerPolicy:'no-referrer'});
    const mime=response.headers.get('content-type')?.split(';')[0];
    if(!response.ok||!supported.has(mime))throw new Error('Не удалось прочитать иллюстрацию. Проверьте доступ к файлу.');
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(bytes.length>12_000_000)throw new Error('Иллюстрация превышает 12 МБ');
    return {bytes,mime};
  };
}

async function exportCollaborativeSnapshot(work,format,actor){
  for(const field of ['documentPages','bookPages']){
    for(const page of work[field]||[]){
      for(const object of page.canvas?.objects||[]){
        if(object.type==='text')assignPageText(page,object,readTextDocument(object));
      }
    }
  }
  const {exportManuscript}=await import('./publishing/ManuscriptExport.js');
  const file=await exportManuscript(work,format,loadWorkImageForExport(actor));
  if(actor!==state.user?.id)return;
  downloadStudioFile(file);
}
function downloadStudioFile(file){
  const download=document.createElement('a');
  const url=URL.createObjectURL(file);
  download.href=url;download.download=file.name;
  document.body.append(download);download.click();download.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30_000);
}

async function downloadManuscript(form){
  const work=captureStudioDraft();
  if(!work)return;
  const actor=state.user?.id;
  const format=new FormData(form).get('format');
  const snapshot=structuredClone(work);
  const loadImage=loadWorkImageForExport(actor);
  if(format==='pdf'){
    const {preparePrint}=await import('./publishing/PrintLayout.js');
    const area=await preparePrint(snapshot,{
      render:(sheet,index)=>pages.renderPageComposition(sheet,snapshot,{variant:'reader',number:index+1}),
      finishComposition:attachCanvasWrapProxies,loadImage
    });
    if(!form.isConnected||actor!==state.user?.id){area.dispatchEvent(new globalThis.Event('dispose'));return;}
    window.print();
    return;
  }
  const {exportManuscript}=await import('./publishing/ManuscriptExport.js');
  const file=await exportManuscript(snapshot,format,loadImage);
  if(!form.isConnected||actor!==state.user?.id)return;
  downloadStudioFile(file);
  closeModal();
}

function openStudioStyles(id='body'){
  const work=currentCanvasState()?.w;
  if(work)openModal(styleDialog(work,id),'wide');
}

function reflowStyledSheets(work,styleId){
  const context=currentCanvasState();
  if(context?.w!==work||work.editorMode!=='document')return;
  const source=workPages(work);
  const touched=source.flatMap((page,index)=>page.canvas.objects.some(object=>object.role==='body'&&
    object.html?.includes(`data-studio-style="${styleId}"`))?[index]:[]);
  if(!touched.length){render();return;}
  const from=touched[0],to=touched.at(-1)+1;
  const selected=source[context.idx].id;
  const replacement=source.slice(from,to).flatMap((page,offset)=>touched.includes(from+offset)
    ?measureStudioSheet({...structuredClone(page),overflowRatio:1},work):[page]);
  const relocated=replacement.findIndex(page=>page.id===selected);
  editorRoot.splice(from,to-from,replacement,{index:relocated>=0?from+relocated:context.idx+(context.idx>=to?replacement.length-(to-from):0)});
}

function saveStudioStyle(form){
  const work=currentCanvasState()?.w;
  if(!work)return;
  const fields=Object.fromEntries(new FormData(form));
  const id=fields.styleId==='new'?`s-${crypto.randomUUID()}`:fields.styleId;
  const styles=studioStyles(work.textStyles);
  if(fields.styleId!=='new'&&!Object.hasOwn(styles,id))return;
  work.textStyles={...work.textStyles,[id]:normalizedTextStyle(fields,styles[id])};
  scheduleStudioAutosave(work);
  reflowStyledSheets(work,id);
  openStudioStyles(id);
}

async function applyStudioStyle(id){
  const work=currentCanvasState()?.w;
  if(!work||!Object.hasOwn(studioStyles(work.textStyles),id))return;
  work.textStyles??={};
  await closeModal();
  // Apply the selector before ProseMirror measures the newly styled paragraph.
  const canvas=document.querySelector('#freePageCanvas');
  if(canvas&&!canvas.querySelector(':scope > style')){
    const template=document.createElement('template');
    template.innerHTML=pages.renderPageComposition(currentCanvasState().page,work,{editable:true});
    const css=template.content.querySelector('style');
    if(css)canvas.prepend(css);
  }
  applyEditorTool('studioStyle',id);
}

function duplicateOrDeleteStyle(operation,id){
  const work=currentCanvasState()?.w;
  const style=work&&studioStyles(work.textStyles)[id];
  if(!style)return;
  if(operation==='duplicate'){
    const copy=`s-${crypto.randomUUID()}`;
    work.textStyles={...work.textStyles,[copy]:{...style,name:`${style.name} — копия`}};
    scheduleStudioAutosave(work);openStudioStyles(copy);return;
  }
  if(!id.startsWith('s-')||!window.confirm('Удалить стиль? Связанные абзацы вернутся к обычному оформлению, ручные настройки сохранятся.'))return;
  delete work.textStyles[id];
  scheduleStudioAutosave(work);
  reflowStyledSheets(work,id);
  openStudioStyles();
}

function openStudioTemplates(){
  openModal(`<h2>Шаблон оформления</h2><form id="studioTemplateForm" class="publishing-form">
    <label>Шаблон<select name="template">${Object.entries(templates).map(([id,item])=>`<option value="${id}">${item.name}</option>`).join('')}</select></label>
    <p>Шаблон меняет фон бумаги, размер листа и базовый стиль текущей раскладки. Текст, изображения и ручное форматирование сохраняются.</p>
    <button class="primary" type="submit">Применить</button></form>`);
}

function applyStudioTemplate(form){
  const ctx=currentCanvasState();
  const template=templates[new FormData(form).get('template')];
  if(!ctx||!template)return;
  const {w:work}=ctx;
  const style=normalizedTextStyle({...template,name:'Основной текст'});
  work.textStyles={...work.textStyles,body:style};
  const source=workPages(work);
  const replacement=[];
  let selected=ctx.idx;
  for(const [index,original] of source.entries()){
    const page=structuredClone(original);
    page.paper=normalizePaper({format:template.format});
    page.canvas.background.color=template.paper;delete page.overflowRatio;
    const body=page.canvas.objects.find(object=>object.role==='body');
    if(body&&!body.locked){
      const doc=readTextDocument(body).toJSON();
      function apply(node){
        if(['paragraph','heading'].includes(node.type)&&!node.attrs?.studioStyle)node.attrs={...node.attrs,studioStyle:node.type==='heading'?'chapter':'body'};
        for(const child of node.content||[])apply(child);
      }
      apply(doc);
      assignPageText(page,body,readTextDocument({textDocument:{version:1,doc}}));
    }
    if(index===ctx.idx)selected=replacement.length;
    replacement.push(...(work.editorMode==='document'?measureStudioSheet(page,work):[page]));
  }
  closeModal();editorRoot.splice(0,source.length,replacement,{index:selected});
}

function openPageRoleDialog(){
  openModal(`<h2>Добавить книжную страницу</h2><form id="studioPageRoleForm" class="publishing-form">
    <label>Тип<select name="role">${Object.entries(pageRoles).map(([id,label])=>`<option value="${id}">${label}</option>`).join('')}</select></label>
    <label>Собственное название<input name="label" maxlength="120"></label>
    <button class="primary" type="submit">Добавить страницу</button></form>`);
}

function addPageRole(form){
  const ctx=currentCanvasState();
  const fields=new FormData(form);
  const role=fields.get('role');
  if(!ctx||!Object.hasOwn(pageRoles,role))return;
  const label=String(fields.get('label')||'').trim()||pageRoles[role];
  const type=role==='front'?'cover':role==='title'?'title':'content';
  const page=makeCanvasPage(type,esc(ctx.w.title),esc(ctx.w.author));
  page.label=label;page.pageRole=role;
  if(role==='chapter')page.chapter={id:crypto.randomUUID(),title:label,level:1};
  const index=role==='back'?workPages(ctx.w).length:ctx.idx+1;
  closeModal();editorRoot.splice(index,0,[page],{index});
}

let planningFilter='';
function openStudioPlanning(card=''){
  const work=currentCanvasState()?.w;
  if(work)openModal(planningForm(work,card,planningFilter),'wide');
}

async function saveStudioPlanningCard(form){
  const work=currentCanvasState()?.w;
  const actor=state.user?.id;
  if(!work||work.authorId!==actor)return;
  const fields=new FormData(form);
  const file=fields.get('image');
  const asset=file?.size?await uploadStudioAsset(file,work.draftId,actor):null;
  if(!form.isConnected||currentCanvasState()?.w!==work||state.user?.id!==actor)return;
  const result=applyPlanningCard(work.planning,fields,asset?.url);
  work.planning=result.planning;
  if(asset)work.mediaLibrary.push(asset);
  scheduleStudioAutosave(work);
  openStudioPlanning(result.id);
}

function deletePlanningItem(type,id){
  const work=currentCanvasState()?.w;
  if(!work)return;
  const collection=planningOf(work.planning);
  if(type==='card'){
    if(!window.confirm('Удалить карточку и все связи с ней?'))return;
    collection.cards=collection.cards.filter(item=>item.id!==id);
    collection.links=collection.links.filter(item=>item.from!==id&&item.to!==id);
  }else collection.links=collection.links.filter(item=>item.id!==id);
  work.planning=collection;
  scheduleStudioAutosave(work);
  openStudioPlanning();
}

function openStudioStatistics(){
  const work=currentCanvasState()?.w;
  if(!work)return;
  const stats=manuscriptStats(work,plainObjectText);
  const days=Object.entries(work.writingStats?.days||{}).sort(([a],[b])=>b.localeCompare(a)).slice(0,30);
  const mode=work.editorMode;
  const figures=[
    ['Слова',stats.words],['Символы с пробелами',stats.chars],['Символы без пробелов',stats.withoutSpaces],
    ['Листы',stats.pages],['Главы и подглавы',stats.chapters],['Абзацы',stats.paragraphs],
    ['Средний объём главы',`${stats.averageChapter} слов`],['Чтение',`около ${stats.minutes} мин`]
  ];
  openModal(`<h2>Статистика рукописи</h2><dl class="publishing-summary">${figures.map(([label,value])=>`<dt>${label}</dt><dd>${value}</dd>`).join('')}</dl>
    <form id="studioStatsForm" class="publishing-form">
      <label>Скорость чтения, слов в минуту<input type="number" name="speed" min="50" max="1500" value="${stats.speed}" required></label>
      <label>Цель по словам<input type="number" name="goal" min="0" step="1" value="${stats.goal}" required></label>
      ${stats.goal?`<label>Прогресс ${stats.words} из ${stats.goal}<progress value="${Math.min(stats.words,stats.goal)}" max="${stats.goal}"></progress></label>`:''}
      <button type="submit" class="primary">Сохранить параметры</button>
    </form><h3>Изменение числа слов при наборе</h3>
    ${days.length?`<ul class="publishing-chapters">${days.map(([day,entry])=>`<li>${esc(day)} · ${Number(entry[mode])||0}</li>`).join('')}</ul>`:'<p>История набора появится после редактирования текста.</p>'}`,'wide');
}

function saveStudioStatistics(form){
  const work=currentCanvasState()?.w;
  if(!work)return;
  const fields=new FormData(form);
  work.writingStats={...work.writingStats,speed:Number(fields.get('speed')),goal:Number(fields.get('goal'))};
  scheduleStudioAutosave(work);
  openStudioStatistics();
}

function cleanIdentifier(value){
  return String(value||'').trim().toLowerCase();
}
function cloudUserFrom(profile,authUser,fallback={}){
  return {
    id:authUser?.id||profile?.id,
    nickname:profile?.nickname||fallback.nickname||profile?.username||'Пользователь',
    name:profile?.nickname||fallback.nickname||profile?.username||'Пользователь',
    firstName:profile?.first_name??fallback.firstName??'',
    lastName:profile?.last_name??fallback.lastName??'',
    username:profile?.username||fallback.username||'',
    email:authUser?.email||fallback.email||'',
    phone:authUser?.phone||fallback.phone||'',
    role:(profile?.account_role==='author'&&profile?.author_verified)?'author':'reader',
    requestedRole:profile?.account_role||fallback.role||'reader',
    verified:!!profile?.author_verified,
    isAdmin:false,
    xp:profile?.xp||0,
    reputation:profile?.reviewer_reputation||0,
    bio:profile?.bio??fallback.bio??'',currentStatus:profile?.current_status??fallback.currentStatus??'',interests:profile?.interests??fallback.interests??[],favoriteTopics:profile?.favorite_topics??fallback.favoriteTopics??[],
    ...profileMediaState(profile,fallback,publicObjectUrl),
    preferences:profile?.wanted_genres||fallback.preferences||[],
    avoid:profile?.unwanted_genres||fallback.avoid||[],
    cloud:true,
    createdAt:new Date().toISOString()
  };
}
function mergeProfileDetails(user,details,catalogs){
  const genreName=new Map(catalogs.genres.map(item=>[Number(item.id),item.name]));
  const ids=(rows,preference)=>rows.filter(row=>row.preference===preference).map(row=>Number(row.genre_id??row.topic_id));
  Object.assign(user,{favoriteBooks:details.favoriteBooks,socialLinks:details.socialLinks,followers:details.followers,following:details.following,achievements:details.achievements||[],wantedGenreIds:ids(details.genrePreferences,'wanted'),unwantedGenreIds:ids(details.genrePreferences,'unwanted'),wantedTopicIds:ids(details.topicPreferences,'wanted'),unwantedTopicIds:ids(details.topicPreferences,'unwanted')});
  user.wantedGenreNames=user.wantedGenreIds.map(id=>genreName.get(id)).filter(Boolean);
}
async function waitForProfile(){
  for(let i=0;i<4;i++){
    const profile=await getMyProfile();
    if(profile)return profile;
    await new Promise(r=>setTimeout(r,250*(i+1)));
  }
  return null;
}
async function handleRegistrationOtpRequest(e){
  e.preventDefault();
  const fd=new FormData(e.currentTarget); const role=e.currentTarget.dataset.role;
  const genres=fd.getAll('genres'); const avoid=fd.getAll('avoid').filter(x=>!genres.includes(x));
  const nickname=String(fd.get('nickname')||'').trim();
  const firstName=String(fd.get('firstName')||'').trim();
  const lastName=String(fd.get('lastName')||'').trim();
  const username=String(fd.get('username')||'').trim().replace(/^@/,'');
  const identifier=cleanIdentifier(fd.get('identifier'));
  const metadata={username,nickname,first_name:firstName,last_name:lastName,account_role:role};
  try{
    await requestOtp({method:'email',identifier,createUser:true,metadata});
    otpPending={mode:'register',method:'email',identifier,role,registration:{nickname,firstName,lastName,username,preferences:genres,avoid,email:identifier},metadata};
    render();
  }catch(err){showFeedback(`Не удалось отправить код: ${err.message}`);}
}
async function handleLoginOtpRequest(e){
  e.preventDefault();const fd=new FormData(e.currentTarget);const identifier=cleanIdentifier(fd.get('identifier'));
  try{
    await requestOtp({method:'email',identifier,createUser:false});
    otpPending={mode:'login',method:'email',identifier};render();
  }catch(err){showFeedback(`Не удалось отправить код: ${err.message}`);}
}
async function resendOtp(){
  if(!otpPending)return;
  try{
    await requestOtp({method:'email',identifier:otpPending.identifier,createUser:otpPending.mode==='register',metadata:otpPending.metadata||{}});
    showFeedback('Код отправлен повторно');
  }catch(err){showFeedback(`Не удалось повторно отправить код: ${err.message}`);}
}
async function handleOtpVerify(e){
  e.preventDefault(); if(!otpPending)return;
  const token=String(new FormData(e.currentTarget).get('token')||'').trim();
  if(!token){showFeedback('Введите код из сообщения.');return;}
  try{
    const auth=await verifyOtp({method:'email',identifier:otpPending.identifier,token});
    if(!auth?.access_token||!auth?.user)throw new Error('Supabase не вернул активную сессию');
    const fallback=otpPending.registration||{};
    let profile=await waitForProfile();
    // Создаём литературный профиль после подтверждения OTP, если его ещё нет.
    if(!profile && otpPending.mode==='register'){
      profile=await createMyProfile({
        username:fallback.username,
        nickname:fallback.nickname,
        firstName:fallback.firstName,
        lastName:fallback.lastName,
        role:'reader'
      });
    }
    if(!profile)throw new Error('Для этого аккаунта ещё нет профиля Фрактум Библиотеки. Нажмите «Регистрация», чтобы создать его.');
    if(otpPending.mode==='register'){
      const updated=await updateMyProfile({wanted_genres:fallback.preferences||[],unwanted_genres:fallback.avoid||[]}).catch(()=>null);
      if(updated) profile=updated;
      else Object.assign(profile,{wanted_genres:fallback.preferences||profile.wanted_genres,unwanted_genres:fallback.avoid||profile.unwanted_genres});
      if(otpPending.role==='author'){
        await requestAuthorVerification('Заявка создана при регистрации автора в Closed Beta.').catch(err=>reportSyncIssue('Заявка автора',err));
      }
    }
    restoreAccountState(auth.user.id);
    const user=cloudUserFrom(profile,auth.user,fallback);
    if(!state.catalogs?.genres?.length){try{state.catalogs=await fetchDiscoveryCatalogs();}catch(error){reportSyncIssue('Каталог жанров',error);}}
    await refreshIdentityData(user);
    await refreshAdministrationAccess(user);
    update(s=>{s.user=user;s.ui.page='home';s.cloud={...(s.cloud||{}),connected:true,serverOnline:true,lastSync:new Date().toISOString(),error:null};});
    signupRole=null;loginMode=false;otpPending=null;forceAuthScreen=false;await refreshCloudLiterature();await refreshCloudFeed();await refreshCloudChats(false);await refreshNotifications(false);startCloudPolling();render();await restoreLocation();
  }catch(err){showFeedback(`Код не подтверждён: ${err.message}`);}
}

async function refreshCloudFeed(){
  const actor=state.user?.id;
  if(!actor||!isCloudAuthenticated())return;
  try{const cloud=await fetchPublicFeed();if(state.user?.id!==actor)return;update(s=>{const linked=s.ui.page==='post'?s.posts.find(post=>post.cloudId===s.ui.postId):null;s.posts=linked&&!cloud.some(post=>post.id===linked.id)?[linked,...cloud]:cloud;s.cloud={...(s.cloud||{}),connected:true,serverOnline:true,lastSync:new Date().toISOString(),error:null};},{persist:false});cloudFeedLoaded=true;}catch(err){update(s=>{s.cloud={...(s.cloud||{}),connected:isCloudAuthenticated(),lastSync:null,error:err.message};},{persist:false});}
}
async function refreshIdentityData(user){
  const [catalogs,details]=await Promise.all([fetchDiscoveryCatalogs(),fetchMyProfileDetails()]);mergeProfileDetails(user,details,catalogs);update(s=>{s.catalogs=catalogs;s.user=user;},{persist:true});
}

function restoreStudioDrafts(remote=[]){
  const actor=state.user?.id;
  if(!actor)return;
  const journal=draftJournal.read(actor);
  for(const entry of journal)if(remote.some(work=>work.draftId===entry.id&&work.draftMutation===entry.mutation))draftJournal.clear(entry.storageKey,entry.mutation);
  const current=state.studioWorks.filter(work=>work.authorId===actor);
  const normalized=remote.map(normalizeWork);
  const known=new Set([...journal.map(entry=>entry.snapshot.id),...current.map(work=>work.id)]);
  const legacy=state.legacyWorks.filter(work=>work.authorId===actor&&!known.has(work.id));
  for(const item of legacy){
    const target=normalized.find(work=>work.id===item.id);
    const work=structuredClone({...item,draftRevision:0,draftId:draftIdentity(item)});
    if(target){
      if(target.draftRevision===0&&!hasLegacyRecovery(item)
        &&item.title===target.title&&item.content===target.content
        &&JSON.stringify(item.documentPages)===JSON.stringify(target.documentPages)
        &&JSON.stringify(item.bookPages)===JSON.stringify(target.bookPages))continue;
      if(!item.cloud&&!item.cloudId&&!item.fragmentCloudId)continue;
      work.draftId=crypto.randomUUID();work.id=work.draftId;work.cloudId=null;work.fragmentCloudId=null;
      work.title=`${work.title} — восстановленная копия`;work.publicationStatus='draft';work.evaluationStatus='closed';
    }
    recordStudioDraft(work);
    current.push(work);
  }
  const recovered=recoverStudioDrafts(normalized,current,journal);
  const active=document.querySelector('#workEditor');
  for(const work of current){
    const index=recovered.findIndex(item=>item.draftId===work.draftId);
    if(index>=0&&(work.recovery||work.inFlightMutation||active?.dataset.id===work.id))recovered[index]=work;
  }
  state.studioWorks=recovered.sort((a,b)=>String(b.createdAt||'').localeCompare(String(a.createdAt||'')));
  // Preserve the original legacy snapshot when it still contains recoverable media.
  if(!hasLegacyRecovery(state.legacyWorks)){
    state.legacyWorks=state.legacyWorks.filter(work=>work.authorId!==actor||!legacy.includes(work)||
      recovered.some(item=>item.id===work.id&&unprotectedDrafts.has(item.draftId)));
    save();
  }
}

let literatureRefresh=0;
async function refreshCloudLiterature(){
  if(!isCloudAuthenticated())return;
  const actor=getSession()?.user?.id, request=++literatureRefresh;
  try{
    const [data,collaborationProjects]=await Promise.all([fetchCloudLiterature(),
      config.collaborationUrl?listCollaboration().catch(()=>null):[]]);
    if(getSession()?.user?.id!==actor||request!==literatureRefresh)return;
    state.works=data.works.map(normalizeWork);
    if(collaborationProjects)state.collaborationProjects=collaborationProjects;
    state.reviews=data.reviews;
    restoreStudioDrafts(data.drafts);
  }catch(err){
    if(getSession()?.user?.id===actor&&request===literatureRefresh){
      restoreStudioDrafts();reportSyncIssue('Не удалось обновить произведения',err);
    }
  }
}

async function refreshNotifications(renderIfChanged=false){
  const actor=state.user?.id;
  if(!actor||!isCloudAuthenticated())return;
  try{
    const rows=await fetchNotifications();
    if(state.user?.id!==actor)return;
    const prevUnread=(state.notifications||[]).filter(n=>!n.read_at).length;
    const nextUnread=(rows||[]).filter(n=>!n.read_at).length;
    update(s=>s.notifications=rows||[],{persist:false});
    if(renderIfChanged&&prevUnread!==nextUnread){const bell=document.querySelector('.notification-bell');if(bell){bell.classList.toggle('has-unread',nextUnread>0);bell.innerHTML=`🔔${nextUnread?`<i>${nextUnread>99?'99+':nextUnread}</i>`:''}`;}}
  }catch(err){reportSyncIssue('notifications',err);}
}
async function refreshAdministrationAccess(user){
  const [rights,notice]=await Promise.allSettled([administrationApi.access(),administrationApi.notice()]);
  user.isAdmin=rights.status==='fulfilled'&&Boolean(rights.value?.role);
  if(notice.status==='fulfilled'&&!Array.isArray(notice.value))update(s=>s.platformNotice=notice.value,{persist:false});
}
let activeAdministration;
function detachAdministration(){
  activeAdministration?.close();activeAdministration=null;
}
function attachAdministration(){
  const host=app.querySelector('#administrationHost');
  const actor=state.user?.id,area=host?.dataset.area;
  if(host&&actor&&activeAdministration?.actor===actor&&activeAdministration.area===area){
    host.replaceWith(activeAdministration.host);return;
  }
  detachAdministration();
  if(host&&actor){
    const mount=area==='admin'?mountAdministration:mountAssistance;
    activeAdministration={host,actor,area,close:mount(host,administrationApi,actor)};
  }
}
function notificationCenter(){
  const items=state.notifications||[];
  openModal(`<div class="notification-center"><div class="row spread"><div><span class="eyebrow">FRAKTUM</span><h2>Уведомления</h2></div>${items.some(n=>!n.read_at)?`<button data-action="notifications-read-all">Прочитать всё</button>`:''}</div><div class="notification-list">${items.length?items.map(n=>`<button class="notification-item ${n.read_at?'':'unread'}" data-action="notification-open" data-id="${n.id}" data-kind="${esc(n.entity_type||'')}" data-entity="${esc(n.entity_id||'')}"><span>${n.kind==='message'?'💬':n.kind==='review'?'✍':n.kind==='comment'?'↩':n.kind==='reaction'?'♥':'●'}</span><div><b>${esc(n.title)}</b><p>${esc(n.body||'')}</p><small>${new Date(n.created_at).toLocaleString('ru-RU')}</small></div></button>`).join(''):'<div class="empty"><h3>Новых событий нет</h3><p>Комментарии, рецензии и сообщения появятся здесь.</p></div>'}</div></div>`,'wide');
}
function reportDialog(targetType,targetId){
  openModal(`<h2>Пожаловаться</h2><form id="reportForm" data-operation="${crypto.randomUUID()}">
    <input type="hidden" name="targetType" value="${esc(targetType)}"><input type="hidden" name="targetId" value="${esc(targetId)}">
    <label>Категория<select name="reason">${adminOptions(['spam','fraud','harassment','threats','privacy','copyright','age','illegal','impersonation','abuse','other'],'other')}</select></label>
    <label>Что произошло<textarea name="details" rows="4" maxlength="6000"></textarea></label>
    <fieldset data-report-copyright hidden><legend>Авторские права</legend><label>Оригинал<input type="url" name="originalUrl"></label>
      <label>Спорный материал<input type="url" name="disputedUrl"></label><label>Ваши полномочия<textarea name="standing" rows="2" maxlength="1600"></textarea></label></fieldset>
    <button class="primary wide">Отправить жалобу</button></form>`);
  const form=document.querySelector('#reportForm');
  form?.elements.reason.addEventListener('change',()=>{form.querySelector('[data-report-copyright]').hidden=form.elements.reason.value!=='copyright';});
}
function publishChecklistDialog(values=null){
  const work=captureStudioDraft();
  if(!work)return;
  openModal(publicationForm(values?{...work,...values}:work,state.catalogs),'wide');
  attachPublicationControls();
}

function attachPublicationControls(){
  const form=document.querySelector('#studioPublicationForm');
  if(!form)return;
  const confirm=form.querySelector('[data-action="confirm-publish-work"]');
  form.elements.visibility.addEventListener('change',()=>{
    confirm.textContent=form.elements.visibility.value==='draft'?'Сохранить черновик':'Опубликовать';
  });
}

async function confirmStudioPublication(button){
  const form=button.closest('#studioPublicationForm');
  const work=captureStudioDraft();
  if(!form||!work)return;
  if(!form.reportValidity())return;
  const {values,visibility}=publicationInput(work,state.catalogs,new FormData(form));
  if(visibility==='draft'){
    Object.assign(work,values);
    scheduleStudioAutosave(work);
    await closeModal();render();return;
  }
  return saveWork('published',undefined,values);
}

let previewEdition=null;
function showReaderEdition(work,index=0,returnTo='studio'){
  const sheets=workPages(work);
  const current=Math.max(0,Math.min(index,sheets.length-1));
  previewEdition={work,index:current,returnTo};
  openModal(`<h2>Вид читателя</h2><div class="preview-work-card"><img ${workImageAttributes(work.cover,{fallback:'/assets/home/reading-cover.png'})} alt="">
    <div><h3>${esc(work.title)}</h3><p>${esc(work.author||'')}</p><p>${esc(work.summary||'')}</p></div></div>
    <div class="modal-actions"><button type="button" data-action="studio-edition-turn" data-step="-1" ${current===0?'disabled':''}>Назад</button>
      <span>Лист ${current+1} из ${sheets.length}</span>
      <button type="button" data-action="studio-edition-turn" data-step="1" ${current===sheets.length-1?'disabled':''}>Вперёд</button></div>
    <div class="studio-sheet-preview">${pages.renderPageComposition(sheets[current],work,{variant:'reader',number:current+1})}</div>
    <button type="button" data-action="studio-edition-return">Вернуться</button>`,'wide');
  attachCanvasWrapProxies(modalLifecycle.node);
}

function previewStudioPublication(button){
  const form=button.closest('#studioPublicationForm');
  const work=captureStudioDraft();
  if(!work||!form)return;
  const fields=new FormData(form);
  const visibility=fields.get('visibility');
  fields.set('visibility','draft');
  const {values}=publicationInput(work,state.catalogs,fields);
  showReaderEdition({...structuredClone(work),...values,publicationVisibility:visibility},0,'publication');
}

function restorePublicationPreview(){
  const prior=previewEdition;
  if(prior?.returnTo==='publication'){
    publishChecklistDialog(prior.work);
    const visibility=document.querySelector('#studioPublicationForm [name=visibility]');
    if(visibility){visibility.value=prior.work.publicationVisibility||'public';visibility.dispatchEvent(new globalThis.Event('change'));}
  }else if(prior?.returnTo==='history')void openStudioHistory();
  else closeModal();
}

let studioHistorySelection=null;
async function openStudioHistory(){
  const work=currentCanvasState()?.w;
  const actor=state.user?.id;
  if(!work)return;
  const history=await fetchStudioHistory(work,actor);
  if(currentCanvasState()?.w!==work||state.user?.id!==actor)return;
  studioHistorySelection=null;
  openModal(`<h2>Версии произведения</h2><form id="studioCheckpointForm" class="publishing-form">
      <label>Название снимка<input name="name" maxlength="120" required></label>
      <label>Комментарий автора<textarea name="comment" maxlength="1200" rows="2"></textarea></label>
      <button class="primary" type="submit">Сохранить приватный снимок</button>
    </form><h3>Сохранённые версии</h3>
    ${history.length?`<ol class="publishing-chapters">${history.map(entry=>`<li><button type="button" data-action="studio-version-select" data-id="${esc(entry.id)}" data-kind="${esc(entry.source)}">${esc(entry.name||'Версия')}</button>
      <small>${entry.source==='checkpoint'?'Приватный снимок':`Публикация №${Number(entry.version)}`} · ${entry.created_at?esc(new Date(entry.created_at).toLocaleString('ru-RU')):''}</small></li>`).join('')}</ol>`:'<p>Сохранённых версий пока нет.</p>'}`,'wide');
}

async function saveStudioCheckpoint(form){
  const work=captureStudioDraft();
  if(!work)return;
  const fields=new FormData(form);
  const name=String(fields.get('name')||'').trim();
  if(!name)throw new Error('Укажите название снимка');
  const actor=state.user?.id;
  recordStudioDraft(work);
  const acknowledged=await persistStudioWork(work);
  if(!acknowledged||state.user?.id!==actor||!form.isConnected)return;
  await createStudioCheckpoint(work,actor,{name,comment:String(fields.get('comment')||''),id:crypto.randomUUID()});
  if(state.user?.id===actor&&form.isConnected)await openStudioHistory();
}

async function selectStudioVersion(id,source){
  const work=currentCanvasState()?.w;
  if(!work)return;
  const actor=state.user?.id;
  const model=await fetchStudioVersion(work,actor,source,id);
  if(currentCanvasState()?.w!==work||state.user?.id!==actor)return;
  studioHistorySelection={work,model,actor};
  openModal(`<h2>${esc(model.title||'Сохранённая версия')}</h2><p>${source==='checkpoint'?'Приватный снимок':'Опубликованная версия'}</p>
    <div class="studio-dialog-actions"><button type="button" data-action="studio-version-preview">Предпросмотр</button>
      <button type="button" data-action="studio-version-compare">Сравнить текст</button>
      <button type="button" class="primary" data-action="studio-version-copy">Создать отдельный черновик</button>
      <button type="button" data-action="studio-history">К списку версий</button></div>
    <div data-version-diff class="studio-version-diff" aria-live="polite"></div>`,'wide');
}

async function compareStudioVersion(){
  const selection=studioHistorySelection;
  const host=document.querySelector('[data-version-diff]');
  if(!selection||!host)return;
  const {compareManuscripts}=await import('./publishing/VersionComparison.js');
  const old=normalizeWork(structuredClone(selection.model));
  const result=compareManuscripts(studioPlainText(old),studioPlainText(selection.work));
  if(!host.isConnected)return;
  host.innerHTML=result.truncated?'<p>Слишком много различий для просмотра в браузере.</p>':!result.changed?'<p>Текст совпадает.</p>':
    result.changes.map(change=>`<pre data-change="${change.kind}">${change.kind==='added'?'+':'−'} ${esc(change.text)}</pre>`).join('');
}

function copyStudioVersion(){
  const selection=studioHistorySelection;
  if(!selection||state.user?.id!==selection.actor)return;
  const {model,work:source}=selection;
  const mode=model.editorMode==='book'?'book':'document';
  const title=`${model.title||source.title} — копия версии`;
  const work=blankStudioWork('work',mode,undefined,title);
  const {documentPages,bookPages,planning,textStyles,writingStats,publication,language,summary,genres,cover,mediaLibrary}=structuredClone(model);
  if(documentPages?.length)work.documentPages=documentPages;
  if(bookPages?.length)work.bookPages=bookPages;
  Object.assign(work,{planning,textStyles,writingStats,publication,language,summary:summary||source.summary,
    genres:genres||source.genres,cover:cover||source.cover,mediaLibrary:mediaLibrary||source.mediaLibrary||[]});
  closeModal();openNewStudioWork(normalizeWork(work));
}

function previewCurrentWork(){
  const x=collectEditor();if(!x)return;
  const w=state.studioWorks.find(z=>z.id===x.id);if(!w)return;
  openModal(`<div class="publish-preview"><h2>Предпросмотр листа</h2><div class="studio-sheet-preview">${pages.renderPageComposition(currentCanvasState().page,w,{variant:'preview',number:currentCanvasState().idx+1})}</div><span class="eyebrow">Карточка произведения</span><div class="preview-work-card"><img ${workImageAttributes(w.cover,{fallback:'/assets/home/reading-cover.png'})} alt=""><div><h2>${esc(x.title||'Без названия')}</h2><p class="muted">${esc(state.user.name)} · ${esc(x.kind)}</p><div>${x.genres.map(g=>`<span class="pill">${esc(g)}</span>`).join('')}</div><p>${esc(x.summary||'Описание ещё не добавлено.')}</p><small>${x.content.trim()?x.content.trim().split(/\s+/).length:0} слов · ~${Math.max(1,Math.ceil(x.content.length/900))} мин</small></div></div><div class="modal-actions"><button data-action="close-modal">Закрыть</button></div></div>`,'wide');
  attachCanvasWrapProxies(modalLifecycle.node);
}
async function refreshCloudChats(){if(isCloudAuthenticated())await chat.refresh();}
function startCloudPolling(){
  clearInterval(incomingCallTimer);clearInterval(notificationsTimer);chat.subscribe();
  incomingCallTimer=setInterval(pollIncomingCalls,1500);
  notificationsTimer=setInterval(()=>refreshNotifications(true),7000);
}
function stopCloudPolling(){chat.clear();clearInterval(incomingCallTimer);clearInterval(notificationsTimer);incomingCallTimer=null;notificationsTimer=null;}

async function pollIncomingCalls(){
  if(!isCloudAuthenticated()||activeRtc||groupCallActive()||callStarting||incomingCallPolling)return;
  incomingCallPolling=true;
  try{
    if(pendingIncomingCallId){
      const pending=await getCloudCall(pendingIncomingCallId);
      if(!pending||pending.status!=='ringing'){
        pendingIncomingCallId=null;
        if(document.querySelector('.incoming-call'))closeModal();
      }
    }
    const calls=await fetchIncomingCalls();
    if(!isCloudAuthenticated()||activeRtc||callStarting)return;
    const fresh=calls.find(c=>Date.now()-new Date(c.created_at).getTime()<60000&&!seenIncomingCalls.has(c.id));
    if(!fresh)return;
    seenIncomingCalls.add(fresh.id);
    pendingIncomingCallId=fresh.id;
    const caller=fresh.caller?.nickname||fresh.caller?.username||'Пользователь';
    openModal(`<div class="incoming-call"><span class="eyebrow">Входящий ${fresh.mode==='video'?'видеозвонок':'аудиозвонок'}</span><h2>${esc(caller)}</h2><p class="muted">Звонок идёт через WebRTC. Браузер попросит доступ к ${fresh.mode==='video'?'камере и микрофону':'микрофону'}.</p><div class="modal-actions"><button class="danger" data-action="decline-cloud-call" data-id="${fresh.id}">Отклонить</button><button class="primary" data-action="accept-cloud-call" data-id="${fresh.id}">Принять</button></div></div>`,'wide');
  }catch(err){reportSyncIssue('incoming calls',err);}finally{incomingCallPolling=false;}
}

function removeCallOverlay(){document.querySelector('#realCallOverlay')?.remove();}
function showCallOverlay({title,mode,status='Соединение'}){
  removeCallOverlay();
  const box=document.createElement('section');box.id='realCallOverlay';box.className=`real-call-overlay ${mode==='video'?'video':'audio'}`;
  box.setAttribute('role','dialog');box.setAttribute('aria-label','Звонок');
  box.innerHTML=`<div class="real-call-head"><div><span class="eyebrow">${mode==='video'?'Видеозвонок':'Аудиозвонок'}</span><h3>${esc(title)}</h3><small id="realCallStatus" role="status" aria-live="polite">${esc(status)}</small></div><button class="danger" id="realCallHangup">Завершить</button></div>${mode==='video'?`<div class="call-videos"><video id="remoteCallVideo" autoplay playsinline></video><video id="localCallVideo" autoplay playsinline muted></video></div>`:`<div class="audio-call-orb">☎</div><audio id="remoteCallAudio" autoplay></audio>`}<p id="realCallError" role="status" hidden></p><div class="actions"><button type="button" id="realCallMute" disabled aria-pressed="false">Выключить микрофон</button>${mode==='video'?'<button type="button" id="realCallCamera" disabled aria-pressed="false">Выключить камеру</button><button type="button" id="realCallSwitchCamera" disabled>Сменить камеру</button>':''}<button type="button" id="realCallPlay" hidden>Включить звук</button></div>`;
  document.body.appendChild(box);box.querySelector('#realCallHangup')?.addEventListener('click',()=>endCall(true));
  box.querySelector('#realCallMute')?.addEventListener('click',()=>{if(activeRtc)activeRtc.setMuted(!activeRtc.controls().muted);});
  box.querySelector('#realCallCamera')?.addEventListener('click',()=>{if(activeRtc)activeRtc.setCameraEnabled(!activeRtc.controls().cameraEnabled);});
  box.querySelector('#realCallSwitchCamera')?.addEventListener('click',async event=>{const session=activeRtc;if(!session)return;event.currentTarget.disabled=true;try{await session.switchCamera();}catch(error){showCallError(error.message);}finally{if(activeRtc===session)updateCallControls(session.controls());}});
  box.querySelector('#realCallPlay')?.addEventListener('click',async()=>{const media=document.querySelector(mode==='video'?'#remoteCallVideo':'#remoteCallAudio');try{await media?.play();box.querySelector('#realCallPlay').hidden=true;}catch(error){showCallError(`Браузер не разрешил воспроизведение: ${error.message}`);}});
}
function setCallStatusText(text){const el=document.querySelector('#realCallStatus');if(el)el.textContent=text;}
function showCallError(text){const el=document.querySelector('#realCallError');if(el){el.hidden=!text;el.textContent=text||'';}}
function updateCallControls({muted=false,cameraEnabled=true,canSwitchCamera=false}={}){
  const mic=document.querySelector('#realCallMute');if(mic){mic.disabled=!activeRtc?.localStream||activeRtc.ended;mic.textContent=muted?'Включить микрофон':'Выключить микрофон';mic.setAttribute('aria-pressed',String(muted));}
  const camera=document.querySelector('#realCallCamera');if(camera){camera.disabled=!activeRtc?.localStream||activeRtc.ended;camera.textContent=cameraEnabled?'Выключить камеру':'Включить камеру';camera.setAttribute('aria-pressed',String(!cameraEnabled));}
  const swap=document.querySelector('#realCallSwitchCamera');if(swap){swap.disabled=!canSwitchCamera||!activeRtc||activeRtc.ended;swap.title=canSwitchCamera?'Сменить камеру':'Вторая камера недоступна';}
}
function attachCallMedia(selector,stream){
  const media=document.querySelector(selector);if(!media)return;media.srcObject=stream;
  const playing=media.play();if(playing)playing.catch(()=>{if(!media.isConnected)return;const play=document.querySelector('#realCallPlay');if(play)play.hidden=false;});
}
async function setupRtc({callId,conversationId,peerId,title,mode,initiator}){
  showCallOverlay({title,mode,status:CALL_STATUS_LABELS[initiator?'calling':'connecting']});
  const session=new CallSession({callId,conversationId,peerId,title,mode,initiator,
    getIce:async()=>fetchIssuedIce(communicationEndpoint,callId,(await ensureSession())?.access_token),
    signaling:{send:(type,payload)=>sendCloudCallSignal(callId,peerId,type,payload),fetch:afterId=>fetchCloudCallSignals(callId,afterId),getStatus:()=>getCloudCall(callId),setStatus:status=>setCloudCallStatus(callId,status)},
    onState:(callState,detail)=>{
      if(activeRtc!==session&&!(session.ended&&document.querySelector('#realCallOverlay')?.dataset.callId===callId))return;
      const overlay=document.querySelector('#realCallOverlay');if(overlay)overlay.dataset.callState=callState;
      setCallStatusText(detail.label);showCallError(detail.error);
      window.dispatchEvent(new window.CustomEvent('fraktum:callstate',{detail:{state:callState}}));
    },
    onLocalStream:stream=>{if(activeRtc===session)attachCallMedia('#localCallVideo',stream);},
    onRemoteStream:stream=>{if(activeRtc===session)attachCallMedia(mode==='video'?'#remoteCallVideo':'#remoteCallAudio',stream);},
    onControlsChanged:controls=>{if(activeRtc===session)updateCallControls(controls);},
    onEnded:()=>{
      if(activeRtc!==session)return;activeRtc=null;
      update(s=>{s.callHistory.push({id:callId,title,mode:mode==='video'?'Видео':'Аудио',endedAt:new Date().toLocaleString('ru-RU',{hour:'2-digit',minute:'2-digit',day:'2-digit',month:'2-digit'})});s.activeCall=null;s.ui.chatTab='calls';},{persist:false});
      const close=document.querySelector('#realCallHangup');if(close)close.textContent='Закрыть';updateCallControls();chat.mount();
    }
  });
  activeRtc=session;
  callStarting=false;
  document.querySelector('#realCallOverlay').dataset.callId=callId;
  window.FraktumRTC={diagnostics:()=>({...session.diagnostics})};
  update(s=>{s.activeCall={threadId:conversationId,callId,title,mode,startedAt:new Date().toISOString(),real:true};s.ui.chatTab='calls';s.ui.chatPanelOpen=true;},{persist:false});
  chat.mount();
  await session.start();
}
async function acceptCloudCall(callId){
  if(activeRtc||groupCallActive()||callStarting){notify('Сначала завершите текущий звонок');return;}const attempt={};callStarting=attempt;
  try{
    const call=await getCloudCall(callId);if(!call||call.status!=='ringing')throw new Error('Звонок уже завершён');
    const peer=await getConversationPeer(call.conversation_id);pendingIncomingCallId=null;closeModal();
    await setupRtc({callId,conversationId:call.conversation_id,peerId:peer.id,title:peer.nickname||peer.username||'Пользователь',mode:call.mode,initiator:false});
  }catch(err){if(document.querySelector('#realCallOverlay')?.dataset.callId!==callId||!document.querySelector('#realCallError')?.textContent)showFeedback(`Не удалось принять звонок: ${err.message}`);}finally{if(callStarting===attempt)callStarting=false;}
}
async function declineCloudCall(callId){try{await setCloudCallStatus(callId,'declined');pendingIncomingCallId=null;closeModal();}catch(err){showFeedback(err.message);}}
async function finishLocalCall(updateServer=true){
  if(!activeRtc){removeCallOverlay();return;}
  await activeRtc.end({notifyPeer:updateServer});
  if(!updateServer)removeCallOverlay();
}
window.addEventListener('pagehide',()=>{if(activeRtc)activeRtc.end({notifyPeer:false});});

function animateBookTurn({reader=false,direction=1}){
  if(bookFlipLocked)return;
  const w=reader?state.works.find(x=>x.id===state.ui.selectedWorkId):currentCanvasState()?.w;if(!w)return;
  const pages=w.bookPages||[];const field=reader?'readerBookIndex':'bookSpreadIndex';const current=Math.max(0,Number(state.ui[field]||0));
  const singlePage=window.matchMedia?.('(max-width:820px)')?.matches;
  let next;if(singlePage)next=current+(direction>0?1:-1);else if(direction>0)next=current===0?1:current+2;else next=current<=1?0:current-2;next=Math.max(0,Math.min(pages.length-1,next));if(next===current)return;
  const spread=document.querySelector(reader?'.reader-book-spread':'[data-book-spread]');if(!spread){update(s=>s.ui[field]=next,{persist:false});render();return;}
  bookFlipLocked=true;spread.classList.add(direction>0?'turn-next':'turn-prev');
  if(reader){const pct=Math.min(99,Math.round(((next+1)/Math.max(1,pages.length))*100));update(s=>{s.readingProgress[w.id]=pct;if(!s.library.reading.includes(w.id))s.library.reading.push(w.id);},{persist:true});if(w.cloud)saveCloudReadingProgress(w,{progress:pct,status:'reading'}).catch(error=>reportSyncIssue('Прогресс чтения',error));}
  setTimeout(()=>{update(s=>s.ui[field]=next,{persist:false});bookFlipLocked=false;render();},360);
}

function captureSelection(){
  const text=document.querySelector('#readerText'),sel=window.getSelection();selectedTextAnchor=captureTextAnchor(text,sel);const quote=selectedTextAnchor?.selectedText;
  document.querySelector('#annotationQuickbar')?.remove();
  if(quote&&quote.length>=2){update(s=>s.ui.selectedQuote=quote,{persist:false});const bar=document.createElement('div');bar.id='annotationQuickbar';bar.className='annotation-quickbar';bar.innerHTML=ANNOTATION_TYPES.map(([type,label])=>`<button data-action="annotation-type" data-type="${type}">${label}</button>`).join('');text?.closest('.reader-sheet')?.appendChild(bar);}
}

async function searchGlobal(query){
  const q=String(query||'').trim();
  if(!q)return;
  state.ui.readFilters={query:q,genre:'',length:''};
  if(!state.user)await loadGuestCatalog(q);
  return go('read');
}

app.addEventListener('click',withOperation(async e=>{
  const el=e.target.closest('[data-action]'); if(!el)return;
  // A modal backdrop closes only when the backdrop itself is clicked.
  // Clicks on inputs, chips and controls inside the modal must stay inside the modal.
  if(el.classList.contains('modal-backdrop') && e.target.closest('[data-stop]')) return;
  const action=el.dataset.action;
  if(action==='show-login'||action==='show-signup'||action==='cloud-login')return authScreen(action!=='show-signup');
  if(action==='continue-as-guest'){
    if(!state.user&&getSession())await signOut().catch(error=>showFeedback(error.message));
    forceAuthScreen=false;otpPending=null;signupRole=null;loginMode=false;
    render();return restoreLocation();
  }
  if(forceAuthScreen){
    if(action==='choose-role'){
      const role=el.dataset.role;
      signupRole=role;loginMode=false;otpPending=null;
      await registrationGenres;
      if(forceAuthScreen&&signupRole===role)render();
    }
    if(action==='cancel-otp'){otpPending=null;render();}
    if(action==='resend-otp')return resendOtp();
    if(action==='back-onboarding'){signupRole=null;otpPending=null;render();}
    return;
  }
  if(!state.user&&!guestActions.has(action)){e.preventDefault();requireLogin();return;}
  if(action==='guest-auth'){requireLogin();return;}
  if(action==='cloud-logout'){
    const current=captureStudioDraft();if(current?.recovery)recordStudioDraft(current);
    for(const timer of studioTimers.values())clearTimeout(timer);
    studioTimers.clear();stopCloudPolling();
    if(activeRtc)await finishLocalCall(false);
    if(groupCall?.active)await groupCall.close();
    try{await signOut();}finally{
      clearAccountState();guestCatalogRevision++;workImages.setActor(null);
      modalLifecycle.discard();loginMode=false;forceAuthScreen=false;otpPending=null;
      const route=routeFromLocation(window.location);
      if(publicPages.has(route.page))await restoreLocation({initial:true});
      else await go('home',{historyMode:'replace'});
      void loadGuestHome();
    }
    return;
  }
  if(action==='navigate'){if(el.dataset.page==='feedback'&&state.user)await refreshAuthorFeedback();return go(el.dataset.page);}
  if(action==='open-public-profile'){
    if(e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();return go('public-profile',{route:{publicUsername:el.dataset.id}});
  }
  if(action==='follow-profile'&&state.user&&state.publicProfile){
    const id=state.publicProfile.id,following=!state.publicFollowing;
    await setProfileFollow(id,following);
    if(state.ui.page==='public-profile'&&state.publicProfile?.id===id){state.publicFollowing=following;render();}
    return;
  }
  if(action==='more-guest-works'&&!state.user){await loadGuestCatalog(state.ui.readFilters.query,true);if(!forceAuthScreen)render();return;}
  if(action==='toggle-sidebar'){const open=!state.ui.sidebarOpen;update(s=>s.ui.sidebarOpen=open,{persist:false});app.querySelector('.app-shell')?.classList.toggle('sidebar-is-open',open);app.querySelector('.sidebar')?.classList.toggle('open',open);app.querySelector('.sidebar-backdrop')?.classList.toggle('show',open);return;}
  if(action==='start-evaluation') return startEvaluation();
  if(action==='evaluation-session-dialog') return evaluationSessionDialog();
  if(action==='evaluation-catalog') return openEvaluationCatalog();
  if(action==='evaluation-catalog-more') return openEvaluationCatalog({more:true});
  if(action==='evaluation-mode-home'){update(s=>{s.ui.evaluationMode=null;s.evaluationSession=null;},{persist:false});render();return;}
  if(action==='evaluation-catalog-open') return openCatalogEvaluation(el.dataset.version);
  if(action==='evaluation-session-next') return advanceEvaluationSession();
  if(action==='evaluation-filters') return evaluationFiltersDialog();
  if(action==='close-modal'){closeModal();return;}
  if(action==='close-modal-local'){closeModal();return;}
  if(action==='switch-role') return switchRole();
  if(action==='collaboration-inbox')return go('create',{route:{collaborationId:'inbox'}});
  if(action==='collaboration-leave')return go('create');
  if(action==='collaboration-start')return enableStudioCollaboration(el.dataset.id);
  if(action==='open-work') return openWork(el.dataset.id);
  if(action==='work-details') return openWorkDetails(el.dataset.id);
  if(action==='start-reading') return openWork(el.dataset.id);
  if(action==='toggle-later') return toggleLibrary('later',el.dataset.id);
  if(action==='apply-read-filters') return applyReadFilters();
  if(action==='reset-read-filters') return resetReadFilters();
  if(action==='save-selection') return annotationDialog();
  if(action==='annotation-type') return annotationDialog(el.dataset.type);
  if(action==='delete-annotation') return deleteAnnotation(el.dataset.work,el.dataset.scope||'evaluation',Number(el.dataset.index));
  if(action==='open-review') return reviewDialog(el.dataset.id,el.dataset.mode||'full');
  if(action==='react-review') return reactReview(el.dataset.id,el.dataset.kind);
  if(action==='report-review') return reportDialog('review',el.dataset.id);
  if(action==='feedback-work'){update(s=>s.ui.feedbackWorkId=el.dataset.id,{persist:false});render();return;}
  if(action==='profile-tab'){update(s=>s.ui.profileTab=el.dataset.tab,{persist:false});render();return;}
  if(action==='open-post') return postDialog();
  if(action==='open-notifications'){await refreshNotifications(false);notificationCenter();return;}
  if(action==='notifications-read-all'){await markAllNotificationsRead();await refreshNotifications(false);notificationCenter();return;}
  if(action==='notification-open'){await markNotificationRead(el.dataset.id);await refreshNotifications(false);closeModal();if(el.dataset.kind==='premium')return go('premium');if(el.dataset.kind==='assistance')return go('assistance');if(el.dataset.kind==='community'&&el.dataset.entity)return go('community',{route:{selectedCommunityId:el.dataset.entity,communitySection:'overview'}});if(el.dataset.kind==='conversation'&&el.dataset.entity){update(s=>{s.ui.selectedChatId=el.dataset.entity;s.ui.page='messages';},{persist:false});await refreshCloudChats(false);}render();return;}
  if(action==='report-content') return reportDialog(el.dataset.targetType||'content',el.dataset.targetId||'');
  if(action==='open-post-comments') return postCommentsDialog(el.dataset.id);
  if(action==='react-post-comment') return reactPostComment(el.dataset.post,el.dataset.id,el.dataset.kind);
  if(action==='like-post') return likePost(el.dataset.id);
  if(action==='share-post'){
    try{const result=await sharePost(state.posts.find(post=>post.id===el.dataset.id));if(result==='copied')notify('Ссылка скопирована');}
    catch(error){notify(`Не удалось поделиться: ${error.message}`);}
    return;
  }
  if(action==='studio-styles'||action==='studio-style-new'){openStudioStyles(action==='studio-style-new'?'new':'body');return;}
  if(action==='studio-style-apply')return applyStudioStyle(el.dataset.id);
  if(action==='studio-style-duplicate'||action==='studio-style-delete'){duplicateOrDeleteStyle(action.replace('studio-style-',''),el.dataset.id);return;}
  if(action==='studio-templates'){openStudioTemplates();return;}
  if(action==='studio-page-role'){openPageRoleDialog();return;}
  if(action==='studio-planning'||action==='studio-planning-new'){if(action==='studio-planning')planningFilter='';openStudioPlanning();return;}
  if(action==='studio-planning-card'){openStudioPlanning(el.dataset.id);return;}
  if(action==='studio-planning-delete'){deletePlanningItem('card',el.dataset.id);return;}
  if(action==='studio-planning-unlink'){deletePlanningItem('link',el.dataset.id);return;}
  if(action==='studio-statistics'){openStudioStatistics();return;}
  if(action==='studio-export'){await openManuscriptExport();return;}
  if(action==='studio-import'){openManuscriptImport();return;}
  if(action==='new-work'){update(s=>{s.ui.selectedStudioWorkId='__new__';s.ui.createDraftType=null;s.ui.bookPageIndex=0;s.ui.bookViewMode=false;s.ui.bookSpreadIndex=0;},{persist:false});render();return;}
  if(action==='set-create-type'){update(s=>s.ui.createDraftType=el.dataset.type||null,{persist:false});render();return;}
  if(action==='start-create-project') return startCreateProject(el.dataset.type||'work',el.dataset.mode||'document');
  if(action==='studio-book-mode'){syncStudioEditor();update(s=>{s.ui.bookViewMode=el.dataset.mode==='book';if(s.ui.bookViewMode){const i=Math.max(0,s.ui.bookPageIndex||0);s.ui.bookSpreadIndex=i===0?0:(i%2===1?i:i-1);}},{persist:false});render();return;}
  if(action==='book-spread-next'){animateBookTurn({reader:false,direction:1});return;}
  if(action==='book-spread-prev'){animateBookTurn({reader:false,direction:-1});return;}
  if(action==='reader-book-next'){animateBookTurn({reader:true,direction:1});return;}
  if(action==='reader-book-prev'){animateBookTurn({reader:true,direction:-1});return;}
  if(action==='studio-ribbon-tab'){setStudioTab(el.dataset.tab);return;}
  if(action==='studio-focus-media'){const panel=document.querySelector('#studioMediaPanel');panel?.classList.remove('studio-inspector-collapsed');panel?.scrollIntoView({block:'nearest'});return;}
  if(action==='studio-hide-media'){document.querySelector('#studioMediaPanel')?.classList.add('studio-inspector-collapsed');return;}
  if(action==='studio-toggle-outline'){const form=document.querySelector('#workEditor');state.ui.studioOutlineCollapsed=!state.ui.studioOutlineCollapsed;form?.classList.toggle('studio-outline-collapsed',state.ui.studioOutlineCollapsed);return;}
  if(action==='studio-toggle-grid'){update(s=>s.ui.studioGrid=!s.ui.studioGrid,{persist:false});document.querySelector('.word-canvas')?.classList.toggle('show-page-grid',!!state.ui.studioGrid);document.querySelector('#freePageCanvas')?.classList.toggle('show-canvas-grid',!!state.ui.studioGrid);return;}
  if(action==='studio-fullscreen'){if(document.fullscreenElement)await document.exitFullscreen();else if(document.documentElement.requestFullscreen)await document.documentElement.requestFullscreen();else showFeedback('Полный экран недоступен в этом браузере.');return;}
  if(action==='studio-focus'){state.ui.studioFocus=!state.ui.studioFocus;document.querySelector('#workEditor')?.classList.toggle('studio-focus',state.ui.studioFocus);attachCanvasWrapProxies();return;}
  if(action==='studio-open-upload'){document.querySelector('#mediaUpload')?.click();return;}
  if(action==='editor-cmd'){execEditorCommand(el.dataset.cmd,el.dataset.value||null);return;}
  if(action==='editor-link'){const url=prompt('Ссылка (https://...)');if(url?.trim())execEditorCommand('createLink',url.trim());return;}
  if(action==='studio-footnote'){const value=prompt('Текст сноски');if(value?.trim())execEditorCommand('footnote',value.trim());return;}
  if(action==='studio-search'){openStudioSearch();return;}
  if(action==='studio-search-next'||action==='studio-search-replace'){handleStudioSearch(action);return;}
  if(action==='studio-page-options'){openStudioPageOptions();return;}
  if(action==='studio-chapter-options'){openStudioChapterOptions();return;}
  if(action==='studio-margins'){openStudioMargins();return;}
  if(action==='studio-page-mutation'){handleStudioPageMutation(el.dataset.operation,el.dataset.target);return;}
  if(action==='restore-legacy-media'){await restoreLegacyMedia();return;}
  if(action==='canvas-group'||action==='canvas-ungroup'||action==='canvas-align'){setGroupAction(action.replace('canvas-',''));return;}
  if(action==='canvas-add-text'){const c=document.querySelector('#freePageCanvas');addCanvasTextObject('text',c?PAGE_CANVAS_W*.18:110,c?PAGE_CANVAS_H*.16:150);return;}
  if(action==='canvas-add-note'){addCanvasTextObject('note',120,180);return;}
  if(action==='insert-canvas-media'){addCanvasImageObject(el.dataset.src,el.dataset.name);return;}
  if(action==='insert-inline-media'){
    const src=el.dataset.src;
    const asset=currentCanvasState()?.w.mediaLibrary.find(item=>item.url===src)||{url:src,name:el.dataset.name};
    if(!insertInlineIllustration(activeRichEditor(),asset))notify('Поставьте курсор в текстовый блок.');
    return;
  }
  if(action==='remove-inline-media'){removeSelectedIllustration(activeRichEditor());return;}
  if(action==='remove-library-media'){await removeStudioLibraryImage(el.dataset.path);return;}
  if(action==='studio-more-media'){state.ui.studioMediaLimit=(state.ui.studioMediaLimit||24)+24;render();return;}
  if(action==='canvas-full-page'){updateSelectedImage('full',null);return;}
  if(action==='canvas-photo-layer'){updateSelectedImage('stack',el.dataset.layer);return;}
  if(action==='canvas-move-page'){openMoveCanvasObject();return;}
  if(action==='canvas-crop'){openCropCanvasImage();return;}
  if(action==='set-page-background'){setPageBackgroundImage(el.dataset.src);return;}
  if(action==='clear-page-background'){clearPageBackgroundImage();return;}
  if(action==='canvas-layer'){setCanvasLayer(el.dataset.layer);return;}
  if(action==='canvas-duplicate'){duplicateSelectedCanvasObject();return;}
  if(action==='canvas-lock'){toggleCanvasLock();return;}
  if(action==='canvas-delete'||action==='canvas-delete-image'){deleteSelectedCanvasObject();return;}
  if(action==='book-page-select'){syncCurrentBookPage();const idx=Number(el.dataset.index)||0;update(s=>{s.ui.bookPageIndex=idx;s.ui.canvasSelectedObjectId=null;if(s.ui.bookViewMode)s.ui.bookSpreadIndex=idx===0?0:(idx%2===1?idx:idx-1);},{persist:false});render();return;}
  if(action==='book-page-prev'){syncCurrentBookPage();update(s=>{s.ui.bookPageIndex=Math.max(0,(s.ui.bookPageIndex||0)-1);s.ui.canvasSelectedObjectId=null;},{persist:false});render();return;}
  if(action==='book-page-next'){syncCurrentBookPage();const w=state.studioWorks.find(x=>x.id===document.querySelector('#workEditor')?.dataset.id);update(s=>{s.ui.bookPageIndex=Math.min(Math.max(0,(w?workPages(w).length:1)-1),(s.ui.bookPageIndex||0)+1);s.ui.canvasSelectedObjectId=null;},{persist:false});render();return;}
  if(action==='add-book-page'||action==='add-document-page'){insertStudioPage();return;}
  if(action==='studio-select'){syncStudioEditor();update(s=>{s.ui.selectedStudioWorkId=el.dataset.id;s.ui.page='create';s.ui.bookPageIndex=0;s.ui.bookViewMode=false;s.ui.bookSpreadIndex=0;s.ui.canvasSelectedObjectId=null;},{persist:false});render();const selected=state.studioWorks.find(work=>work.id===el.dataset.id);if(selected?.recovery&&!selected.saveConflict)scheduleStudioAutosave(selected);return;}
  if(action==='save-work') return saveWork('draft');
  if(action==='publish-work') return saveWork('published');
  if(action==='open-publish-checklist') return publishChecklistDialog();
  if(action==='confirm-publish-work')return confirmStudioPublication(el);
  if(action==='studio-publication-preview'){previewStudioPublication(el);return;}
  if(action==='studio-edition-turn'){if(previewEdition)showReaderEdition(previewEdition.work,previewEdition.index+Number(el.dataset.step),previewEdition.returnTo);return;}
  if(action==='studio-edition-return')return restorePublicationPreview();
  if(action==='studio-history')return openStudioHistory();
  if(action==='studio-version-select')return selectStudioVersion(el.dataset.id,el.dataset.kind);
  if(action==='studio-version-preview'){if(studioHistorySelection)showReaderEdition(normalizeWork({...structuredClone(studioHistorySelection.work),...structuredClone(studioHistorySelection.model)}),0,'history');return;}
  if(action==='studio-version-compare')return compareStudioVersion();
  if(action==='studio-version-copy'){copyStudioVersion();return;}
  if(action==='preview-work'||action==='preview-studio-sheet') return previewCurrentWork();
  if(action==='publish-evaluation'||action==='studio-review-publish') return publishEvaluationDialog();
  if(action==='close-evaluation') return closeEvaluation();
  if(action==='recover-draft-copy') return resolveDraftConflict();
  if(action==='evaluate-next'){closeModal();return startEvaluation();}
  if(action==='save-notes') return saveNotes();
  if(action==='open-community')return go('community',{route:{selectedCommunityId:el.dataset.id,communitySection:'overview'}});
  if(action==='analytics'){update(s=>{s.ui.selectedWorkId=el.dataset.id;s.ui.page='analytics';},{persist:false});render();return;}
  if(action==='generate-summary') return generateSummary(el.dataset.id);
  if(action==='font-up'){readerFont=Math.min(26,readerFont+1);render();return;}
  if(action==='font-down'){readerFont=Math.max(14,readerFont-1);render();return;}
  if(action==='toggle-reader-theme'){readerTheme=(readerTheme+1)%3;render();return;}
  if(action==='edit-profile') return profileDialog();
  if(action==='toggle-chat-panel'){toggleChatPanel();return;}
  if(action==='chat-tab')return chat.tab(el.dataset.tab);
  if(action==='open-thread')return chat.select(el.dataset.id);
  if(action==='select-thread')return chat.select(el.dataset.id,{open:false});
  if(action==='chat-retry'||action==='chat-latest')return; // ChatView owns these local events.
  if(action==='open-chat-person') return openChatWithPerson(el.dataset.id);
  if(action==='new-collab-group') return collaborationGroupDialog();
  if(action==='start-call') return startCall(el.dataset.id,el.dataset.mode||'audio');
  if(action==='accept-cloud-call') return acceptCloudCall(el.dataset.id);
  if(action==='decline-cloud-call') return declineCloudCall(el.dataset.id);
  if(action==='end-call') return endCall(true);
}));


app.addEventListener('change',async e=>{
  if(e.target.matches('[data-studio-style-select]')){openStudioStyles(e.target.value);return;}
  if(e.target.matches('[data-planning-filter]')){planningFilter=e.target.value;openStudioPlanning();return;}
  if(e.target.matches('#manuscriptExportForm [name="format"]')){
    const work=currentCanvasState()?.w;
    const element=e.target.form.querySelector('[data-export-warnings]');
    const {warningsFor}=await import('./publishing/ExportMarkup.js');
    if(work&&element.isConnected)element.innerHTML=exportWarnings(warningsFor(work,e.target.value));
    return;
  }
  const sel=e.target.closest('.word-command-select'); if(!sel)return;
  execEditorCommand(sel.dataset.command,sel.value);
});

app.addEventListener('submit',withOperation(async e=>{
  if(!state.user&&e.target.id&&!guestForms.has(e.target.id)){
    e.preventDefault();requireLogin();return;
  }
  if(e.target.id==='studioTextStyleForm'){e.preventDefault();saveStudioStyle(e.target);return;}
  if(e.target.id==='studioTemplateForm'){e.preventDefault();applyStudioTemplate(e.target);return;}
  if(e.target.id==='studioPageRoleForm'){e.preventDefault();addPageRole(e.target);return;}
  if(e.target.id==='studioCheckpointForm'){e.preventDefault();await saveStudioCheckpoint(e.target);return;}
  if(e.target.id==='studioPublicationForm'){e.preventDefault();await confirmStudioPublication(e.target.querySelector('[data-action=confirm-publish-work]'));return;}
  if(e.target.id==='studioPlanningCardForm'){e.preventDefault();await saveStudioPlanningCard(e.target);return;}
  if(e.target.id==='studioPlanningLinkForm'){
    e.preventDefault();
    const work=currentCanvasState()?.w;
    if(work){work.planning=applyPlanningLink(work.planning,new FormData(e.target));scheduleStudioAutosave(work);openStudioPlanning();}
    return;
  }
  if(e.target.id==='studioStatsForm'){e.preventDefault();saveStudioStatistics(e.target);return;}
  if(e.target.id==='manuscriptExportForm'){e.preventDefault();await downloadManuscript(e.target);return;}
  if(e.target.id==='manuscriptFileForm'){e.preventDefault();await reviewManuscript(e.target);return;}
  if(e.target.id==='manuscriptImportForm'){e.preventDefault();await applyManuscriptImport(e.target);return;}
  if(e.target.id==='studioMoveObjectForm'){e.preventDefault();moveCanvasObject(new FormData(e.target));}
  if(e.target.id==='studioCropForm'){e.preventDefault();cropCanvasImage(new FormData(e.target));}
  if(e.target.id==='studioSearchForm'){e.preventDefault();handleStudioSearch('studio-search-next');}
  if(e.target.id==='studioMarginsForm'){e.preventDefault();applyStudioMargins(new FormData(e.target));}
  if(e.target.id==='annotationForm'){e.preventDefault();await saveAnnotation(new FormData(e.target));}
  if(e.target.id==='evaluationPublishForm'){e.preventDefault();const excerpt=String(new FormData(e.target).get('excerpt')||'');await saveWork('evaluation',excerpt);}
  if(e.target.id==='reviewForm'){e.preventDefault();await submitReview(new FormData(e.target));}
  if(e.target.id==='postForm'){e.preventDefault();await submitPost(new FormData(e.target));}
  if(e.target.id==='reportForm'){e.preventDefault();const fd=new FormData(e.target);try{const report=await createReport({...Object.fromEntries(fd),operation:e.target.dataset.operation});if(!report?.id)throw new Error('Сервер не подтвердил создание жалобы');closeModal();notify('Жалоба отправлена модерации');}catch(err){showFeedback(`Не удалось отправить жалобу: ${err.message}`);}}
  if(e.target.id==='authorVerificationForm'){e.preventDefault();const fd=new FormData(e.target);try{await requestAuthorVerification(String(fd.get('note')||''),String(fd.get('links')||'').split('\n').map(value=>value.trim()).filter(Boolean),e.target.dataset.operation);closeModal();notify('Заявка отправлена. После проверки статус обновится.');}catch(err){showFeedback(`Не удалось отправить заявку: ${err.message}`);}}
  if(e.target.id==='postCommentForm'){e.preventDefault();await submitPostComment(new FormData(e.target));}
  if(e.target.id==='evaluationFiltersForm'){e.preventDefault();await saveEvaluationFilters(new FormData(e.target));}
  if(e.target.id==='evaluationSessionForm'){e.preventDefault();await beginEvaluationSession(new FormData(e.target));}
  if(e.target.id==='readFiltersForm'){e.preventDefault();await saveReadFilters(new FormData(e.target));}
  if(e.target.id==='profileForm'){e.preventDefault();await saveProfile(new FormData(e.target));}
  if(e.target.id==='friendForm'){e.preventDefault();await addFriend(new FormData(e.target));}
  if(e.target.id==='collabGroupForm'){e.preventDefault();await saveCollaborationGroup(e.target,new FormData(e.target));}
  if(e.target.matches('.thread-message-form')){e.preventDefault();await sendThreadMessage(e.target,new FormData(e.target));}
}));

async function openChatWithPerson(personId){
  const p=state.peopleDirectory.find(x=>x.id===personId); if(!p)return;
  try{
    const id=await getOrCreateDirectConversation(personId);
    await refreshCloudChats();await chat.select(id);
  }catch(err){showFeedback(`Не удалось открыть чат: ${err.message}`);}
}

async function addFriend(fd){
  const username=String(fd.get('username')||'').trim().replace(/^@/,'');
  if(!username)return;
  try{
    const p=await findProfileByUsername(username);
    if(!p){notify(`@${username} не найден`);return;}
    if(p.id===state.user.id){notify('Нельзя написать самому себе');return;}
    const id=await getOrCreateDirectConversation(p.id);
    await refreshCloudChats();await chat.select(id);
  }catch(err){showFeedback(`Не удалось добавить пользователя: ${err.message}`);}
}

function sendThreadMessage(form){chat.send(form);}

function saveNotes(){
  const notes=document.querySelector('#privateNotes');if(!notes)return;
  update(s=>{s.privateNotes=String(notes.value||'');});notify('Заметки сохранены на этом устройстве');
}

function generateSummary(workId){
  const work=state.studioWorks.find(item=>item.id===workId)||state.works.find(item=>item.id===workId);if(!work)return;
  const reviews=state.reviews.filter(review=>review.workId===(work.cloudId?`cloud:${work.cloudId}`:workId));
  if(!reviews.length){notify('Для сводки пока недостаточно рецензий');return;}
  const average=reviews.reduce((sum,review)=>sum+Number(review.rating||0),0)/reviews.length;
  const categories={};for(const review of reviews)for(const [name,value] of Object.entries(review.categories||{}))(categories[name]??=[]).push(Number(value)||0);
  const ranked=Object.entries(categories).map(([name,values])=>[name,values.reduce((a,b)=>a+b,0)/values.length]).sort((a,b)=>b[1]-a[1]);
  openModal(`<h2>Сводка: ${esc(work.title)}</h2><p>На основе ${reviews.length} рецензий средняя оценка — <b>${average.toFixed(1)} / 5</b>.</p>${ranked.length?`<p>Сильнее всего читатели оценили: <b>${esc(ranked[0][0])}</b> (${ranked[0][1].toFixed(1)}).</p><p>Основная зона роста: <b>${esc(ranked.at(-1)[0])}</b> (${ranked.at(-1)[1].toFixed(1)}).</p>`:'<p>Категориальных оценок пока нет.</p>'}<button class="primary wide" data-action="close-modal">Закрыть</button>`);
}

function collaborationGroupDialog(){
  if(state.user.role!=='author'){notify('Рабочие группы проектов доступны автору');return;}
  const friends=state.friends.map(id=>state.peopleDirectory.find(p=>p.id===id)).filter(Boolean);
  openModal(`<h2>Новая группа проекта</h2><p class="muted">Участники смогут получать сообщения со своих аккаунтов.</p><form id="collabGroupForm"><label>Название<input name="name" required placeholder="Например: Искусственная судьба — команда"></label><fieldset><legend>Участники</legend><div class="chip-checks">${friends.map(p=>`<label><input type="checkbox" name="members" value="${p.id}"><span>${esc(p.name)} · @${esc(p.username)}</span></label>`).join('')||'<p class="muted">Сначала откройте личный чат с пользователем по username.</p>'}</div></fieldset><p class="muted">Реальные WebRTC-звонки включены для личных чатов. Групповые звонки будут отдельным этапом.</p><button class="primary wide">Создать группу</button></form>`,'wide');
}

async function saveCollaborationGroup(form,fd){
  const title=String(fd.get('name')||'').trim();if(!title)return;
  const memberIds=fd.getAll('members'),signature=JSON.stringify([title,memberIds.slice().sort()]);
  if(form.dataset.groupInput!==signature){form.dataset.clientId=crypto.randomUUID();form.dataset.groupInput=signature;}
  const button=form.querySelector('button.primary');button.textContent='Создаём группу…';
  try{
    const thread=await chat.transport.createGroup({title,memberIds,clientId:form.dataset.clientId});
    chat.store.addThread(thread);chat.select(thread.id);
    await closeModal();
    showFeedback('Группа создана');
  }catch(error){showFeedback(`Группа не создана: ${error.message}`,{kind:'error'});}
  finally{button.textContent='Создать группу';}
}

async function startCall(threadId,mode){
  const t=state.chatThreads.find(x=>x.id===threadId); if(!t)return;
  if(t.type!=='dm'){
    try{await joinGroupCall('group',threadId,t.title,mode);}
    catch(error){showFeedback(error.message,{kind:'error'});}
    return;
  }
  if(activeRtc||groupCallActive()||callStarting){notify('Сначала завершите текущий звонок');return;}
  const attempt={};callStarting=attempt;
  let attemptedCallId=null;
  try{
    const peer=await getConversationPeer(threadId);
    const call=await createCloudCall(threadId,mode);
    if(!call)throw new Error('Сервер не создал звонок');
    attemptedCallId=call.id;
    await setupRtc({callId:call.id,conversationId:threadId,peerId:peer.id,title:peer.nickname||peer.username||t.title,mode:call.mode,initiator:true});
    chat.mount();
  }catch(err){
    if(document.querySelector('#realCallOverlay')?.dataset.callId!==attemptedCallId||!document.querySelector('#realCallError')?.textContent)showFeedback(`Не удалось начать звонок: ${err.message}`);
  }finally{if(callStarting===attempt)callStarting=false;}
}

async function endCall(updateServer=true){
  if(activeRtc)return finishLocalCall(updateServer);
  update(s=>s.activeCall=null,{persist:false});removeCallOverlay();chat.mount();
}

function switchRole(){
  if(state.user.role==='author'){ notify('Автор уже имеет все возможности читателя.'); return; }
  if(state.user.verified){ update(s=>{s.user.role='author';s.ui.page='create';});render();return; }
  openModal(`<h2>Стать автором</h2><p>Для закрытой beta мы используем ручную верификацию: заявка попадает администратору Фрактум Библиотеки. Документы на сайте не хранятся.</p><form id="authorVerificationForm" data-operation="${crypto.randomUUID()}"><label>Коротко о себе<textarea name="note" rows="5" placeholder="Что вы пишете, есть ли уже опубликованные тексты или профиль автора" minlength="10" maxlength="6000" required></textarea></label><label>Ссылки на публикации<textarea name="links" rows="2"></textarea></label><button class="primary wide">Отправить заявку</button></form>`);
}

function openWorkDetails(id){
  if(!state.user)return go('work',{route:{selectedWorkId:id}});
  const w=state.works.find(x=>x.id===id); if(!w||w.publicationStatus!=='published'){notify('Полная версия этого произведения пока не опубликована');return;}
  return go('work',{route:{selectedWorkId:id}});
}
function openWork(id){
  if(!state.user)return go('reader',{route:{selectedWorkId:id,readerBookIndex:0}});
  const w=state.works.find(x=>x.id===id); if(!w||w.publicationStatus!=='published'){notify('Полная версия этого произведения пока не опубликована');return;}
  update(s=>{if(!s.library.reading.includes(id)&&!s.library.completed.includes(id))s.library.reading.push(id);if(s.readingProgress[id]==null)s.readingProgress[id]=0;});
  if(w.cloud)saveCloudReadingProgress(w,{progress:Number(state.readingProgress[id]||0),status:'reading'}).catch(error=>reportSyncIssue('Прогресс чтения',error));
  return go('reader',{route:{selectedWorkId:id,readerBookIndex:0}});
}
async function toggleLibrary(bucket,id){ let added=false;update(s=>{const a=s.library[bucket];const i=a.indexOf(id);if(i>=0)a.splice(i,1);else{a.push(id);added=true;}});const w=state.works.find(x=>x.id===id);if(w?.cloud&&bucket==='later')await saveCloudReadingProgress(w,{progress:Number(state.readingProgress[id]||0),status:added?'read_later':'reading'}).catch(error=>reportSyncIssue('Прогресс чтения',error));render(); }

async function saveReadFilters(fd){
  update(s=>{s.ui.readFilters={query:String(fd.get('query')||'').trim(),genre:String(fd.get('genre')||''),length:String(fd.get('length')||'')};s.ui.page='read';},{persist:true});if(!state.user)await loadGuestCatalog(state.ui.readFilters.query);if(!forceAuthScreen)render();
}
function applyReadFilters(){
  const form=document.querySelector('#readFiltersForm'); if(form)return saveReadFilters(new FormData(form));
}
function resetReadFilters(){update(s=>s.ui.readFilters={query:'',genre:'',length:''});render();}

function evaluationSessionDialog(){
  openModal(`<h2>Быстрая сессия</h2><p class="muted">Набор фиксируется при старте и не меняется в процессе.</p><form id="evaluationSessionForm"><div class="session-size-options">${[3,5,10,20].map(size=>`<label><input type="radio" name="size" value="${size}" ${size===5?'checked':''}><span>${size}</span></label>`).join('')}</div><label>Другое количество<input name="customSize" type="number" min="1" max="50" placeholder="1–50"></label><button class="primary wide">Начать</button></form>`);
}
async function beginEvaluationSession(fd){
  let size;try{size=validateSessionSize(fd.get('customSize')||fd.get('size'));}catch(error){showFeedback(error.message);return;}
  try{const result=await createEvaluationSession(size),session=createLocalSession(result.items,size,result.id);update(s=>{s.evaluationSession=session;s.ui.evaluationMode='session';s.ui.page='evaluation';s.ui.modal=null;s.ui.selectedQuote='';},{persist:false});render();}catch(error){showFeedback(`Не удалось создать сессию: ${error.message}`);}
}
async function openEvaluationCatalog({more=false}={}){
  const limit=24,offset=more?state.evaluationCatalog.length:0;
  try{
    const items=await fetchEvaluationCatalog({limit:limit+1,offset,filters:state.ui.evaluationFilters});
    const visible=items.slice(0,limit);
    update(s=>{
      s.evaluationCatalog=more?[...s.evaluationCatalog,...visible]:visible;
      s.evaluationHasMore=items.length>limit;s.evaluationSession=null;s.ui.page='evaluate';s.ui.evaluationMode='catalog';
    },{persist:false});
    render();
  }catch(error){showFeedback(`Каталог недоступен: ${error.message}`);}
}
function openCatalogEvaluation(versionId){
  const item=state.evaluationCatalog.find(entry=>entry.versionId===versionId);if(!item)return;const session=createLocalSession([item],1,`catalog:${versionId}`);update(s=>{s.evaluationSession=session;s.ui.page='evaluation';s.ui.selectedQuote='';},{persist:false});render();
}
async function advanceEvaluationSession(){
  const session=state.evaluationSession;if(!session)return;const item=session.items[session.currentIndex];
  if(!String(session.id).startsWith('catalog:')){try{await completeEvaluationItem(session.id,item.position);}catch(error){showFeedback(`Прогресс не сохранён: ${error.message}`);return;}}
  const next=advanceSession(session);update(s=>{s.evaluationSession=next;s.ui.selectedQuote='';if(next.status==='completed'){s.ui.page='evaluate';s.ui.evaluationMode=null;}},{persist:false});render();if(next.status==='completed')notify('Сессия завершена');
}
async function startEvaluation(){
  return openEvaluationCatalog();
}

function evaluationFiltersDialog(){
  const f=state.ui.evaluationFilters||{genres:[],kinds:[],length:'any'};
  const kinds=['Роман','Рассказ','Повесть','Стихотворение','Фрагмент'];
  openModal(`<h2>Фильтр оценки</h2><p class="muted">Настройте, какие короткие отрывки будут попадаться в режиме «Оценить».</p><form id="evaluationFiltersForm"><fieldset class="taxonomy-choices"><legend>Жанры</legend><input type="search" data-taxonomy-search placeholder="Найти жанр"><div class="taxonomy-choice-list">${(state.catalogs?.genres||[]).map(g=>`<label data-taxonomy-label="${esc(g.name.toLowerCase())}"><input type="checkbox" name="genres" value="${esc(g.name)}" ${(f.genres||[]).includes(g.name)?'checked':''}><span>${esc(g.name)}</span></label>`).join('')}</div></fieldset><fieldset><legend>Тип произведения</legend><div class="chip-checks">${kinds.map(k=>`<label><input type="checkbox" name="kinds" value="${k}" ${(f.kinds||[]).includes(k)?'checked':''}><span>${k}</span></label>`).join('')}</div></fieldset><label>Размер отрывка<select name="length"><option value="any" ${f.length==='any'?'selected':''}>Любой, до 5 минут</option><option value="tiny" ${f.length==='tiny'?'selected':''}>Очень короткий, до 2 минут</option><option value="short" ${f.length==='short'?'selected':''}>Обычный, 3–5 минут</option></select></label><button class="primary wide">Сохранить фильтр</button></form>`,'wide');
}
async function saveEvaluationFilters(fd){
  update(s=>{s.ui.evaluationFilters={genres:fd.getAll('genres'),kinds:fd.getAll('kinds'),length:String(fd.get('length')||'any')};s.ui.evaluationWorkId=null;s.ui.modal=null;s.ui.page='evaluate';});
  await closeModal();return openEvaluationCatalog();
}

async function postCommentsDialog(postId){
  const post=state.posts.find(p=>p.id===postId); if(!post)return;
  let comments=state.postComments.filter(c=>c.postId===postId);
  if(post.cloud){
    openModal(`<h2>Комментарии</h2><p class="muted">Загрузка из облака…</p>`,'wide');
    const revision=navigationRevision, loading=modalLifecycle.node;
    try{comments=await (state.user?fetchPostComments(post.cloudId):guestComments(post.cloudId));}catch(err){showFeedback(err.message);comments=[];}
    if(revision!==navigationRevision||modalLifecycle.node!==loading)return;
  }
  const cards=comments.length?comments.map(c=>`<article class="post-comment"><div class="row spread"><b>${esc(c.author)}</b><small>${esc(c.time||'')}</small></div><p>${esc(c.text)}</p><div class="reaction-bar"><button class="${c.myReaction==='helpful'?'active':''}" data-action="react-post-comment" data-post="${postId}" data-id="${c.id}" data-kind="helpful">👍 Полезно ${c.reactions?.helpful||0}</button><button class="${c.myReaction==='disagree'?'active':''}" data-action="react-post-comment" data-post="${postId}" data-id="${c.id}" data-kind="disagree">≠ Не согласен ${c.reactions?.disagree||0}</button><button class="${c.myReaction==='unhelpful'?'active':''}" data-action="react-post-comment" data-post="${postId}" data-id="${c.id}" data-kind="unhelpful">👎 Бесполезно ${c.reactions?.unhelpful||0}</button><button data-action="report-content" data-target-type="comment" data-target-id="${c.id}">⚑</button></div></article>`).join(''):'<p class="muted">Комментариев пока нет. Будьте первым.</p>';
  openModal(`<div class="comments-modal-head"><div><span class="eyebrow">${esc(post.role||'Пользователь')}</span><h2>Комментарии к посту</h2></div><span>${comments.length} всего</span></div><blockquote>${esc(post.text)}</blockquote><section class="post-comments-list">${cards}</section>${state.user?`<form id="postCommentForm"><input type="hidden" name="postId" value="${postId}"><label>Ваш комментарий<textarea name="text" rows="4" required placeholder="Напишите мнение..."></textarea></label><button class="primary wide">Отправить комментарий</button></form>`: '<button class="primary" data-action="guest-auth">Написать комментарий</button>'}`,'wide');
}
async function submitPostComment(fd){
  const postId=String(fd.get('postId')); const text=String(fd.get('text')||'').trim(); if(!text)return;
  const post=state.posts.find(x=>x.id===postId);
  if(!post?.cloud){notify('Комментарии доступны только для серверных постов');return;}
  try{await createCloudComment(post.cloudId,text);await refreshCloudFeed();closeModal();await postCommentsDialog(postId);}catch(err){showFeedback(err.message);}
}
async function reactPostComment(postId,commentId,kind){
  const post=state.posts.find(x=>x.id===postId);
  if(!post?.cloud){notify('Реакции доступны только для серверных комментариев');return;}
  try{await setCloudCommentReaction(commentId,kind);await postCommentsDialog(postId);}catch(err){showFeedback(err.message);}
}

function annotationDialog(selectedType='unclear'){
  const quote=(state.ui.selectedQuote||'').trim();if(!quote){notify('Сначала выделите фразу в тексте');return;}const type=ANNOTATION_TYPES.some(([value])=>value===selectedType)?selectedType:'unclear',label=ANNOTATION_TYPES.find(([value])=>value===type)?.[1];
  openModal(`<h2>${label}</h2><blockquote>“${esc(quote.slice(0,500))}”</blockquote><form id="annotationForm"><input type="hidden" name="type" value="${type}"><label>Пояснение <span class="muted">необязательно</span><textarea name="comment" rows="4" placeholder="Почему вы отметили этот фрагмент?"></textarea></label><div class="modal-actions"><button type="button" data-action="close-modal">Отмена</button><button class="primary">Сохранить</button></div></form>`);
}
function reviewTarget(workId,scope){
  if(scope==='full')return state.works.find(work=>work.id===workId&&work.publicationStatus==='published');
  const session=state.evaluationSession,item=session?.items[session.currentIndex];
  if(state.ui.page!=='evaluation'||item?.workId!==workId||item.fragmentId)return null;
  return {id:workId,cloud:true,cloudId:item.cloudWorkId,cloudVersionId:item.versionId,
    title:item.title,version:item.version||' отрывка'};
}

async function saveAnnotation(fd){
  const session=state.ui.page==='evaluation'?state.evaluationSession:null;
  const item=session?.items[session.currentIndex];
  const work=state.ui.page==='reader'?reviewTarget(state.ui.selectedWorkId,'full'):null;
  const type=String(fd.get('type')||'comment'),body=String(fd.get('comment')||'').trim();
  const anchor=selectedTextAnchor||{selectedText:state.ui.selectedQuote};
  const versionId=item?.fragmentId?item.cloudVersionId:(item?.versionId||work?.cloudVersionId);
  const payload={type,body,...anchor,workId:item?.cloudWorkId||work?.cloudId||null,versionId:versionId||null,fragmentId:item?.fragmentId||null};
  if(!payload.workId&&!payload.fragmentId){showFeedback('Пометка требует облачную версию или фрагмент');return;}
  try{
    const saved=await createCloudAnnotation(payload);
    if(!saved?.id)throw new Error('Сервер не подтвердил сохранение');
    const key=item?`${item.versionId}:evaluation`:`${work.id}:full`;
    const label=ANNOTATION_TYPES.find(([value])=>value===type)?.[1]||type;
    update(s=>{(s.annotations[key]??=[]).push({id:saved.id,type,label,quote:anchor.selectedText,comment:body,anchor});s.ui.selectedQuote='';s.ui.modal=null;});
    selectedTextAnchor=null;render();
  }catch(error){showFeedback(`Пометка не сохранена: ${error.message}`);}
}
async function deleteAnnotation(work,scope,index){const key=`${work}:${scope}`,annotation=state.annotations[key]?.[index];try{if(annotation?.id)await deleteCloudAnnotation(annotation.id);update(s=>s.annotations[key]?.splice(index,1));render();}catch(error){showFeedback(`Пометка не удалена: ${error.message}`);}}
async function refreshAuthorFeedback(){try{const rows=await fetchAuthorFeedback();update(s=>s.authorFeedback=rows||[],{persist:false});}catch(error){reportSyncIssue('feedback sync',error);}}

function reviewDialog(workId,scope='full'){
  const w=reviewTarget(workId,scope);
  if(scope==='full'&&w?.publication?.reviews==='closed'){notify('Рецензии на эту версию закрыты.');return;} if(!w){showFeedback('Версия произведения недоступна. Обновите каталог.');return;} const existing=state.reviews.find(r=>r.workId===workId&&r.versionId===w.cloudVersionId&&r.authorId===state.user.id&&((r.scope||'evaluation')===scope));
  openModal(`<h2>${existing?'Изменить рецензию':'Полноценная рецензия'}</h2><p>${esc(w.title)} · версия ${esc(w.version)}</p><form id="reviewForm"><input type="hidden" name="workId" value="${w.id}"><input type="hidden" name="scope" value="${scope}"><input type="hidden" name="versionId" value="${esc(w.cloudVersionId)}"><label>Общая оценка<select name="rating">${[5,4,3,2,1].map(n=>`<option value="${n}" ${existing?.rating===n?'selected':''}>${n} / 5</option>`).join('')}</select></label><div class="rating-grid">${FEEDBACK_CATEGORIES.map(c=>`<label>${c}<select name="cat:${c}">${[5,4,3,2,1].map(n=>`<option value="${n}" ${existing?.categories?.[c]===n?'selected':''}>${n}</option>`).join('')}</select></label>`).join('')}</div><label>Общее мнение<textarea name="comment" rows="7" minlength="30" required placeholder="Минимум 30 символов. Что работает, что стоит улучшить и почему?">${esc(existing?.comment||'')}</textarea></label><label class="toggle"><input type="checkbox" name="anonymous" ${existing?.anonymous?'checked':''}> Опубликовать анонимно</label><p class="muted">За полноценную рецензию начисляется XP. Пометки внутри текста также учитываются.</p><button class="primary wide">Опубликовать рецензию</button></form>`,'wide');
}
async function submitReview(fd){
  const workId=String(fd.get('workId')); const scope=String(fd.get('scope')||'full'); const w=reviewTarget(workId,scope); if(!w?.cloudId||!w?.cloudVersionId||w.cloudVersionId!==fd.get('versionId')){showFeedback('Для рецензии нужна опубликованная облачная версия.');return;} const comment=String(fd.get('comment')||'').trim(); if(comment.length<30){showFeedback('Нужно минимум 30 символов.');return;}
  const cats={}; FEEDBACK_CATEGORIES.forEach(c=>cats[c]=Number(fd.get('cat:'+c)||0));
  const annotationKey=scope==='evaluation'?`${w.cloudVersionId}:evaluation`:`${workId}:full`;
  const previous=state.reviews.find(review=>review.workId===workId&&review.versionId===w.cloudVersionId&&review.authorId===state.user.id&&((review.scope||'evaluation')===scope));
  const reviewInput={...previous,scope,anonymous:fd.get('anonymous')==='on',rating:Number(fd.get('rating')),comment,categories:cats,annotations:structuredClone(state.annotations[annotationKey]||[])};
  let savedReview;
  try{savedReview=await saveCloudReview({work:w,review:reviewInput});if(!savedReview?.id)throw new Error('Сервер не подтвердил сохранение рецензии');}
  catch(error){showFeedback(`Рецензия не опубликована: ${error.message}`,{kind:'error'});return;}
  let wasFirst=false;
  update(s=>{
    let r=s.reviews.find(x=>x.workId===workId&&x.versionId===w.cloudVersionId&&x.authorId===s.user.id&&((x.scope||'evaluation')===scope));
    wasFirst=!r;
    const payload={...reviewInput,id:r?.id||`cloud-review:${savedReview.id}`,cloud:true,cloudId:savedReview.id,workId,version:w.version,versionId:w.cloudVersionId,scope,authorId:s.user.id,author:s.user.name,reactions:r?.reactions||{helpful:0,disagree:0,unhelpful:0},createdAt:savedReview.created_at||new Date().toISOString()};
    if(r)Object.assign(r,payload);else s.reviews.push(payload);
    if(scope==='full'){
      const current=s.reviews.filter(x=>x.workId===workId&&x.versionId===w.cloudVersionId&&x.scope==='full'); if(current.length){w.rating=current.reduce((a,x)=>a+x.rating,0)/current.length;w.ratingsCount=current.length;}
      s.library.reading=s.library.reading.filter(id=>id!==workId); if(!s.library.completed.includes(workId))s.library.completed.push(workId); s.readingProgress[workId]=100; s.ui.page='work';s.ui.selectedWorkId=workId;
    }else{
      s.ui.evaluationWorkId=null;
    }
    s.ui.modal=null;
  });
  if(scope==='full'&&w.cloud)saveCloudReadingProgress(w,{progress:100,status:'completed'}).catch(error=>reportSyncIssue('Прогресс чтения',error));
  await closeModal();render();
  if(scope==='evaluation'){
    await advanceEvaluationSession();
    notify(wasFirst?'Рецензия опубликована':'Рецензия обновлена');
  }else{
    notify(wasFirst?'Произведение прочитано. Рецензия опубликована':'Рецензия обновлена');
  }
}
async function reactReview(id,kind){const review=state.reviews.find(x=>x.id===id);if(review?.cloudId){try{await setCloudReviewReaction(review.cloudId,kind);await refreshCloudLiterature();render();return;}catch(err){showFeedback(`Реакция не сохранена: ${err.message}`);return;}}update(s=>{const r=s.reviews.find(x=>x.id===id);if(!r)return;r.reactions??={helpful:0,disagree:0,unhelpful:0};const prev=r.myReaction||null;if(prev===kind){r.reactions[kind]=Math.max(0,(r.reactions[kind]||0)-1);r.myReaction=null;}else{if(prev)r.reactions[prev]=Math.max(0,(r.reactions[prev]||0)-1);r.reactions[kind]=(r.reactions[kind]||0)+1;r.myReaction=kind;}});render();}
function postDialog(){openModal(`<h2>Новый пост</h2><form id="postForm"><label>Текст<textarea name="text" rows="5" placeholder="Что хотите рассказать?"></textarea></label><label>Фото или видео<input name="media" type="file" multiple accept="image/*,video/mp4,video/webm"></label><p class="muted">Фото и видео загружаются в Supabase Storage. Для медиа нужен облачный вход.</p><button class="primary wide">Опубликовать</button></form>`,'wide');}
async function submitPost(fd){
  const text=String(fd.get('text')||'').trim();const files=fd.getAll('media').filter(x=>x&&x.size);if(!text&&!files.length)return;
  if(!isCloudAuthenticated()){showFeedback('Сессия закончилась. Войдите снова.');loginMode=true;render();return;}
  try{await createCloudPost({text,files});update(s=>{s.ui.modal=null;},{persist:false});await refreshCloudFeed();render();}catch(err){showFeedback(`Не удалось опубликовать: ${err.message}`);}
}
async function likePost(id){const p=state.posts.find(x=>x.id===id);if(!p?.cloud){notify('Этот пост не является серверным');return;}try{await toggleCloudPostLike(p.cloudId);await refreshCloudFeed();const post=state.posts.find(item=>item.id===id);if(post)for(const button of app.querySelectorAll('[data-action="like-post"]'))if(button.dataset.id===id)button.textContent=`♡ ${post.likes}`;}catch(err){showFeedback(err.message);}}

const legacyTextCache=new WeakMap();
function plainObjectText(object){
  if(typeof object.plainText==='string')return object.plainText;
  const previous=legacyTextCache.get(object);
  if(previous?.html===object.html)return previous?.text||'';
  const text=textFromHtml(object.html);
  legacyTextCache.set(object,{html:object.html,text});
  return text;
}
function studioPlainText(work){
  return workPages(work).filter(page=>!page.type||page.type==='content')
    .map(page=>page.canvas.objects.filter(object=>object.type==='text')
      .map(plainObjectText).filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
}

function collectEditor(){
  const f=document.querySelector('#workEditor');if(!f)return null;const fd=new FormData(f);syncStudioEditor();const w=state.studioWorks.find(x=>x.id===f.dataset.id);if(!w)return null;
  const content=studioPlainText(w);
  const evaluationText=w.creationType==='fragment'?content:String(fd.get('evaluationText')??w.evaluationText??'');
  return {id:f.dataset.id,title:String(fd.get('title')??w.title??'').trim(),kind:fd.get('kind')||w.kind,genres:fd.getAll('genres').map(String).filter(Boolean),summary:String(fd.get('summary')||'').trim(),targetType:String(fd.get('targetType')||w.targetType||'Фрагмент'),evaluationTarget:String(fd.get('evaluationTarget')||w.evaluationTarget||'Фрагмент').trim(),evaluationText,feedbackWanted:fd.getAll('feedback'),contentRating:String(fd.get('contentRating')||w.contentRating||'general'),formatId:Number(fd.get('formatId'))||null,genreIds:fd.getAll('genres').map(name=>Number(state.catalogs.genres.find(item=>item.name===name)?.id)).filter(Number.isFinite).slice(0,3),audienceIds:fd.getAll('audienceIds').map(Number).filter(Number.isFinite),tagIds:fd.getAll('tagIds').map(Number).filter(Number.isFinite).slice(0,30),content};
}
function publishEvaluationDialog(){
  const work=captureStudioDraft();
  if(!work)return;
  if(work.creationType==='fragment')return saveWork('evaluation');
  openModal(`<h2>Отрывок для оценки</h2><form id="evaluationPublishForm"><label>Текст отрывка<textarea name="excerpt" required rows="8">${esc(work.evaluationText||'')}</textarea></label><p>Читатели увидят этот отрывок, название, тип и жанры.</p><button class="primary wide">Открыть приём рецензий</button></form>`,'wide');
}

async function saveWork(action='draft',excerpt,publicationValues){
  const work=captureStudioDraft();
  if(work&&publicationValues)Object.assign(work,publicationValues);
  if(!work||!work.title){showFeedback('Укажите название.');return;}
  if(excerpt!==undefined){work.evaluationText=excerpt.trim();const input=document.querySelector('#workEditor [name=evaluationText]');if(input)input.value=work.evaluationText;}
  recordStudioDraft(work);
  if(action==='published'&&!work.content.trim()){showFeedback('Добавьте текст произведения.');return;}
  if(action==='evaluation'&&!work.evaluationText.trim()){showFeedback('Укажите текст отрывка для оценки.');return;}
  try{
    const result=await persistStudioWork(work,action);
    if(!result)return;
    if(action!=='draft'){
      await closeModal();
      await refreshCloudLiterature();
      if(state.ui.page==='create')render();
    }
    const message={draft:'Черновик сохранён в облаке',published:'Произведение опубликовано в разделе «Читать»',
      evaluation:'Отрывок опубликован в каталоге оценки',close:'Приём новых оценок закрыт. Рецензии сохранены.'};
    notify(message[action]);
  }catch(error){if(!work.saveConflict)showFeedback(`Сервер не подтвердил операцию: ${error.message}`);}
}

function closeEvaluation(){return saveWork('close');}

function profileDialog(){openModal(profileEditor(state.user,state.catalogs||{genres:[],topics:[]}), 'wide');}
function profileMediaBusy(busy){
  for(const id of ['profileAvatarUpload','profileBannerUpload','profileAvatarRemove','profileBannerRemove']){
    const control=document.getElementById(id);if(control)control.disabled=busy||(id.endsWith('Remove')&&!state.user?.[id.includes('Banner')?'bannerPath':'avatarPath']);
  }
  const saveButton=document.querySelector('#profileForm button[type="submit"]');if(saveButton)saveButton.disabled=busy;
}
function applyProfileMedia(kind,result){update(s=>{s.user[`${kind}Path`]=result.path;s.user[`${kind}Url`]=result.url;});}
async function handleProfileMedia(event,kind){
  const file=event.target.files?.[0];if(!file)return;const status=document.querySelector('#profileMediaStatus');if(status)status.textContent='Загрузка…';profileMediaBusy(true);
  try{const prepared=await cropProfileImage(file,kind==='banner'?{aspect:3,width:1500,height:500}:{aspect:1,width:512,height:512});const result=await uploadProfileMedia(kind,prepared);applyProfileMedia(kind,result);if(status)status.textContent=result.cleanupWarning||'Изображение сохранено';}
  catch(error){if(status)status.textContent=`Ошибка загрузки: ${error.message}`;}finally{profileMediaBusy(false);event.target.value='';}
}
async function handleProfileMediaRemoval(kind){
  const status=document.querySelector('#profileMediaStatus');if(status)status.textContent='Удаление…';profileMediaBusy(true);
  try{const result=await removeProfileMedia(kind);applyProfileMedia(kind,result);if(status)status.textContent=result.cleanupWarning||'Изображение удалено';}
  catch(error){if(status)status.textContent=`Ошибка удаления: ${error.message}`;}finally{profileMediaBusy(false);}
}
async function saveProfile(fd){
  const payload=profilePayload(fd);if(!payload.nickname||!payload.username){showFeedback('Никнейм и username обязательны');return;}
  let favoriteBooks,socialLinks;try{favoriteBooks=parseRows(fd,'book',['title','authorName','externalUrl']).map(book=>({...book,externalUrl:book.externalUrl?normalizeUrl(book.externalUrl):''}));socialLinks=parseRows(fd,'social',['platform','label','url']).map(link=>({...link,label:link.label||link.platform,url:normalizeUrl(link.url)}));}catch(error){showFeedback(error.message);return;}
  const preferences=normalizePreferences({wantedGenres:fd.getAll('wantedGenres'),unwantedGenres:fd.getAll('unwantedGenres'),wantedTopics:fd.getAll('wantedTopics'),unwantedTopics:fd.getAll('unwantedTopics')});
  const button=document.querySelector('#profileForm button[type="submit"]'),status=document.querySelector('#profileSaveStatus');let committed=false;
  if(button){button.disabled=true;button.textContent='Сохранение…';}if(status)status.textContent='';
  try{await saveMyProfile({profile:payload,favoriteBooks,socialLinks,preferences});committed=true;const [profile,details]=await Promise.all([getMyProfile(),fetchMyProfileDetails()]);if(!profile)throw new Error('Профиль не найден после сохранения');const user=cloudUserFrom(profile,getSession()?.user,state.user);mergeProfileDetails(user,details,state.catalogs);update(s=>{s.user=user;s.ui.modal=null;});render();}
  catch(error){if(status)status.textContent=`${committed?'Изменения сохранены, но профиль не обновился. Обновите страницу':'Профиль не сохранён'}: ${error.message}`;}
  finally{if(button){button.disabled=false;button.textContent='Сохранить профиль';}}
}

async function bootstrap(){
  await ensureSession().catch(error=>reportSyncIssue('Восстановление сессии',error));
  const auth=getSession();
  if(auth?.user?.id){
    try{
      const profile=await getMyProfile();
      if(profile){
        if(state.user?.id!==auth.user.id){
          clearAccountState();
          restoreAccountState(auth.user.id);
        }
        const user=cloudUserFrom(profile,auth.user,state.user?.id===auth.user.id?state.user:{});
        await refreshIdentityData(user);
        await refreshAdministrationAccess(user);
        update(s=>{s.user=user;s.cloud={...(s.cloud||{}),connected:true,serverOnline:true};},{persist:true});
        try{state.catalogs=await fetchDiscoveryCatalogs();}catch(error){reportSyncIssue('Каталог жанров',error);}
        await refreshCloudLiterature();await refreshCloudFeed();await refreshCloudChats(false);await refreshNotifications(false);startCloudPolling();
      }else update(s=>s.user=null,{persist:false});
    }catch(err){
      reportSyncIssue('Загрузка профиля',err);
      if(getSession()?.user?.id===auth.user.id&&state.user?.id===auth.user.id&&(!err.status||err.status>=500))restoreStudioDrafts();
      else update(s=>s.user=null,{persist:false});
    }
  }
  if(!getSession()?.user?.id||!state.user){stopCloudPolling();clearAccountState();}
  authReady=true;await restoreLocation({initial:true});
  if(!state.user)void loadGuestHome();
}
bootstrap();
