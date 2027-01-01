import {esc} from '../ui.js';
import {animateLocal} from '../motion/Motion.js';
import {routeFromLocation} from '../navigation/Navigation.js';
import {catalogue,clubEmpty,clubHeader,clubSettingsForm,manage,previewSettings,routeLink,sectionNames,visibility} from './CommunityView.js';
import {booksView,channelForm,chatMessageHTML,chatView,curateForm,entryForm,eventForm,eventsView,feedView,inviteForm,projectForm,
  projectsView,repliesView,reportForm,roleForm,rosterView,textEditForm,topicForm} from './CommunitySections.js';

import {mountBotPortal} from './BotPortal.js';
import {floodPassForm,redeemFloodForm,voiceForm,voiceView,noticeForm} from './CommunicationSections.js';

const fieldsOf=form=>new FormData(form);
const split=value=>String(value||'').split(',').map(part=>part.trim()).filter(Boolean);
const uuid=()=>crypto.randomUUID();
const pageSizes={feed:20,discussions:20,books:24,events:24,projects:24,members:50,manage:50};
const confirmation={
  archive:'Архивировать сообщество?',leave:'Выйти из сообщества?',transfer:'Передать владение этому участнику?',
  block:'Заблокировать этого участника?',remove:'Исключить участника или убрать выбранную запись?',
  revoke_invite:'Отозвать приглашение?',hide:'Скрыть материал?',hide_reply:'Скрыть ответ?',
  cancel:'Отменить событие?',unlink:'Убрать связь с рукописью?'
};

export function mountCommunity(root,api,{navigate,platformWorks,verified=false,onVoiceJoin,requireLogin}){
  const guest=!api.actor;
  const {address,section='overview',entry,reply,portal}=root.dataset;
  if(portal)return mountBotPortal(root,api);
  const directory=!address;
  const catalog={format:'community',ownership:'all',tab:'recommend',query:'',category:'',sort:'popular',offset:0};
  const view={query:'',role:'',sort:section==='discussions'?'active':'new',category:'',offset:0,manageTab:'members'};
  const openReplies=new Map(),commentRows=new Map(),assetCache=new Map(),messageDrafts=new Map();
  let club,data,channel,renderedChannel,headSignature,disposed=false,loadRevision=0,pollTimer,previewUrls=[],chatMode,lastRead='';
  let repliesBusy=false,closeWiki,closeBots;
  root.innerHTML='<div data-club-head></div><p data-club-status role="status">Загрузка…</p><div data-club-edit></div><div data-club-section></div>';
  const find=selector=>root.querySelector(selector);
  const status=(text='',error=false)=>{
    if(disposed)return;
    const node=find('[data-club-status]');node.textContent=text;node.classList.toggle('club-error',error);
  };
  const fail=error=>status(error.status===403?'Запрашиваемое действие или раздел недоступны.':error.message||'Не удалось выполнить запрос.',true);
  const editor=find('[data-club-edit]');
  const body=find('[data-club-section]');
  const head=find('[data-club-head]');
  const availableWorks=()=>platformWorks().filter(work=>work.cloudId&&work.cloudVersionId&&work.publicationStatus==='published');
  const entryFor=id=>data?.items?.find(item=>item.id===id);
  const rowFor=id=>Array.isArray(data)?data.find(item=>item.id===id||item.user_id===id):null;

  function closeEditor(){
    for(const url of previewUrls)URL.revokeObjectURL(url);
    previewUrls=[];
    editor.replaceChildren();
  }
  function showEditor(html){
    closeEditor();
    editor.innerHTML=html;
    editor.scrollIntoView({block:'start',behavior:'instant'});
    editor.querySelector('input:not([type=file]),textarea,select')?.focus({preventScroll:true});
  }
  function renderHead(){
    const markup=clubHeader(club,section);
    if(markup!==headSignature){headSignature=markup;head.innerHTML=markup;void api.images(head,assetCache);}
  }
  const readData=()=>({offset:view.offset,...(entry?{id:entry}:{}),sort:view.sort,category:view.category,fandom_kind:view.fandom_kind});
  async function refresh(){
    const revision=++loadRevision;
    try{
      let next;
      if(directory){
        next=await api.list(catalog);
        if(disposed||revision!==loadRevision)return;
        data=next;
        head.innerHTML=catalogue(catalog,data,{guest});
        void api.images(head,assetCache);
        status();
        return;
      }
      const current=await api.get(address);
      if(disposed||revision!==loadRevision)return;
      if(!current){head.replaceChildren();body.innerHTML=clubEmpty('Сообщество недоступно.');status();return;}
      club=current;root.dataset.format=club.format||'community';renderHead();
      if(!visibility(club,section)){
        body.innerHTML=clubEmpty('Раздел недоступен для текущей роли.');
        status();return;
      }
      if(['overview','info'].includes(section)){
        body.innerHTML=`<div class="club-overview"><section class="club-entry"><h2>${section==='info'?'О сообществе':'О клубе'}</h2>
          <p class="club-preserve">${esc(club.description)}</p><p>Язык ${esc(club.language)}</p></section>
          ${club.rules?`<section class="club-entry"><h2>Правила</h2><p class="club-preserve">${esc(club.rules)}</p></section>`:''}
          ${section==='overview'?'<div class="club-actions">'+['feed','discussions','books','events'].filter(id=>visibility(club,id))
            .map(id=>routeLink(club.slug,id,sectionNames[id],'','club-link')).join('')+'</div>':''}</div>`;
        status();return;
      }
      if(section==='bots'){
        closeBots?.();
        closeBots=mountBotPortal(body,api,club);
        status();return;
      }
      if(section==='wiki'){
        const {mountWiki}=await import('./Wiki.js');
        if(disposed||revision!==loadRevision)return;
        closeWiki?.();
        closeWiki=mountWiki(body,{api,club,entry,images:node=>api.images(node,assetCache)});
        status();return;
      }
      if(section==='members'||section==='manage'){
        const roster=section==='members'?'members':view.manageTab;
        next=roster==='reports'?await api.section(club.id,'reports',{offset:view.offset}):await api.roster(club.id,roster,view);
      }else if(section==='chat'){
        next=await readChat({channel,...(entry?{message:entry}:{})});
      }else if(section==='voice')next=await api.voice(club.id,'list');
      else next=await api.section(club.id,section,readData());
      if(disposed||revision!==loadRevision)return;
      data=next;
      renderSection();
      status();
    }catch(error){
      if(disposed||revision!==loadRevision)return;
      if(error.status===403){head.replaceChildren();body.replaceChildren();assetCache.clear();}
      fail(error);
    }
  }

  function renderSection(){
    const renders={
      feed:()=>feedView(club,section,data,view,api.actor,entry),
      discussions:()=>feedView(club,section,data,view,api.actor,entry),
      books:()=>booksView(club,data,view.offset,availableWorks()),
      events:()=>eventsView(club,data,view.offset),
      projects:()=>projectsView(club,data,view.offset,api.actor),
      members:()=>rosterView(club,'public',data,view,api.actor),
      voice:()=>voiceView(club,data,Boolean(onVoiceJoin)),
      manage:()=>rosterView(club,view.manageTab,data,view,api.actor)
    };
    if(section==='chat'){renderChat();return;}
    body.innerHTML=renders[section]();
    void api.images(body,assetCache);
    if(entry&&reply)openReplies.set(entry,0);
    for(const [id,offset] of openReplies)if(find(`[data-club-replies="${CSS.escape(id)}"]`))void loadReplies(id,offset);
  }

  function chatKey(){return JSON.stringify([data.channel,data.can_send,data.channels.map(item=>[item.id,item.title,item.category,item.archived_at,item.unread]),
    data.people?.map(person=>[person.user_id,person.nickname,person.current_status])]);}
  function saveChatDraft(){
    const form=find('[data-club-form="message"]');
    if(form&&renderedChannel)messageDrafts.set(renderedChannel,{body:form.elements.body.value,parent:form.dataset.parent,id:form.dataset.id});
  }
  function renderChat(){
    // Keep the existing message stream and composer in place while polling.
    const changedChannel=renderedChannel!==data.channel;
    if(changedChannel)saveChatDraft();
    channel=data.channel;renderedChannel=channel;
    const key=chatKey();
    if(key!==chatMode||!find('[data-club-messages]')){
      if(!changedChannel)saveChatDraft();
      chatMode=key;
      const stream=find('[data-club-messages]'),composer=find('[data-club-form="message"]');
      const next=document.createElement('template');
      next.innerHTML=chatView(club,data,view,api.actor);
      if(!changedChannel&&stream)next.content.querySelector('[data-club-messages]')?.replaceWith(stream);
      if(!changedChannel&&composer&&data.can_send)next.content.querySelector('[data-club-form="message"]')?.replaceWith(composer);
      body.replaceChildren(next.content);
      if(changedChannel){
        const remembered=messageDrafts.get(channel),form=find('[data-club-form="message"]');
        if(remembered&&form){
          form.elements.body.value=remembered.body;
          form.dataset.parent=remembered.parent||'';form.dataset.id=remembered.id;
        }
      }
    }
    const stream=find('[data-club-messages]');
    if(!stream)return;
    const near=stream.scrollHeight-stream.clientHeight-stream.scrollTop<68;
    const byId=new Map([...stream.querySelectorAll('[data-club-message]')].map(node=>[node.dataset.clubMessage,node]));
    let cursor=stream.firstElementChild;
    for(const row of data.messages){
      let bubble=byId.get(row.id);
      if(!bubble){
        bubble=document.createElement('article');
        bubble.className='message'+(row.author_id===api.actor?' mine':'');
        bubble.dataset.clubMessage=row.id;
        if(!changedChannel)animateLocal(bubble);
      }
      byId.delete(row.id);
      if(bubble!==cursor)stream.insertBefore(bubble,cursor);
      else cursor=cursor.nextElementSibling;
      const markup=chatMessageHTML(row,club,api.actor,data.messages);
      if(bubble.clubMarkup!==markup){bubble.clubMarkup=markup;bubble.innerHTML=markup;}
    }
    for(const bubble of byId.values())bubble.remove();
    if(changedChannel||near)stream.scrollTop=stream.scrollHeight;
    void api.images(stream,assetCache);
    if(entry)stream.querySelector(`[data-club-message="${CSS.escape(entry)}"]`)?.scrollIntoView({block:'nearest'});
    if(changedChannel)animateLocal(stream);
    if(near||changedChannel)void markRead();
  }

  async function markRead(){
    const latest=data?.messages?.findLast(row=>!row.hidden);
    if(!latest||latest.id===lastRead||!channel)return;
    lastRead=latest.id;
    try{await api.activity(club.id,'chat','read',{channel,id:latest.id});}
    catch{if(lastRead===latest.id)lastRead='';}
  }
  async function readChat(filters){
    const packet=await api.section(club.id,'chat',filters);
    if(club.format==='flood')packet.people=await api.roster(club.id,'members');
    return packet;
  }
  async function pollChat(){
    if(disposed||section!=='chat'||!club?.my_role||!channel||view.earlier||repliesBusy)return;
    const selected=channel,revision=loadRevision;
    try{
      const next=await readChat({channel:selected});
      if(disposed||selected!==channel||revision!==loadRevision)return;
      data=next;renderChat();
    }catch(error){
      if(disposed||revision!==loadRevision)return;
      if(error.status===403){body.replaceChildren();assetCache.clear();closeEditor();club=null;await refresh();}
      else fail(error);
    }
  }

  async function loadReplies(id,offset=0){
    const box=find(`[data-club-replies="${CSS.escape(id)}"]`);
    if(!box)return;
    openReplies.set(id,offset);
    try{
      const rows=await api.section(club.id,'replies',{entry:id,offset,...(reply&&entry===id?{reply}:{})});
      if(disposed||!box.isConnected||openReplies.get(id)!==offset)return;
      commentRows.set(id,rows);
      box.innerHTML=repliesView(entryFor(id)?.closed?{...club,can_write:false}:club,section,id,rows,api.actor,offset);
      if(reply)box.querySelector(`#reply-${CSS.escape(reply)}`)?.scrollIntoView({block:'center'});
    }catch(error){if(box.isConnected)fail(error);}
  }

  function promptReason(action){
    if(confirmation[action]&&!window.confirm(confirmation[action]))return null;
    if(['block','restrict','hide','hide_reply','resolve','transfer','remove'].includes(action)){
      return window.prompt('Причина действия (необязательно)','');
    }
    return '';
  }

  async function click(event){
    const link=event.target.closest('[data-club-link]');
    if(link&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey){
      event.preventDefault();
      await navigate(routeFromLocation(new URL(link.href)));
      return;
    }
    const control=event.target.closest('[data-club-action]');
    if(!control||control.disabled)return;
    const {clubAction:action,id,kind}=control.dataset;
    if(guest){
      const browsable=['catalog-format','catalog-tab','page-prev','page-next','open-replies','reply-page'];
      if(!browsable.includes(action)){requireLogin?.();return;}
    }
    const containingId=control.closest('[data-club-entry]')?.dataset.clubEntry;
    control.disabled=true;
    try{
      const actions={
        'new-club':()=>showEditor(clubSettingsForm(null,catalog.format,verified)),settings:()=>showEditor(clubSettingsForm(club,club.format,verified)),
        'catalog-format':async()=>{closeEditor();Object.assign(catalog,{format:kind,ownership:'all',tab:kind==='flood'?'mine':'recommend',query:'',offset:0});await refresh();},
        'redeem-flood':()=>showEditor(redeemFloodForm()),
        'flood-pass-list':async()=>showEditor(floodPassForm(await api.floodPass('list',club.id))),
        'revoke-pass':async()=>{if(window.confirm('Отозвать код?')){await api.floodPass('revoke',club.id,{id});showEditor(floodPassForm(await api.floodPass('list',club.id)));}},
        'club-notices':async()=>showEditor(noticeForm(await api.notices(club.id))),
        'channel-notices':async()=>showEditor(noticeForm(await api.notices(club.id,channel),channel)),
        'new-voice':()=>showEditor(voiceForm()),'edit-voice':()=>showEditor(voiceForm(rowFor(id))),
        'join-voice':()=>onVoiceJoin?.(id,rowFor(id).title),
        'close-editor':closeEditor,
        'preview-settings':()=>{
          for(const url of previewUrls)URL.revokeObjectURL(url);
          const form=control.closest('form');
          const selected=Object.fromEntries(['avatar','banner'].flatMap(name=>{
            const file=form.elements[name].files[0];
            return file?[[name,URL.createObjectURL(file)]]:[];
          }));
          previewUrls=Object.values(selected);
          const box=form.querySelector('[data-club-preview]');
          box.innerHTML=previewSettings(form,selected);box.hidden=false;
        },
        'catalog-tab':async()=>{Object.assign(catalog,{tab:kind,offset:0});await refresh();},
        'page-prev':()=>movePage(-1),'page-next':()=>movePage(1),
        'membership':async()=>{
          const reason=promptReason(kind);
          if(reason===null)return;
          await api.member(id,kind,null,{reason});
          if(!directory&&club.access==='private'&&['leave','decline'].includes(kind))await navigate({page:'communities'});
          else await refresh();
        },
        invite:()=>showEditor(inviteForm()),'project-invite':()=>showEditor(inviteForm(id)),report:()=>showEditor(reportForm(kind,id)),
        'manage-tab':async()=>{Object.assign(view,{manageTab:kind,offset:0,query:'',role:''});await refresh();},
        'role-editor':()=>showEditor(roleForm(club,rowFor(id))),
        'member-action':async()=>{
          const reason=promptReason(kind);
          if(reason===null)return;
          const hours=kind==='restrict'?window.prompt('На сколько часов ограничить публикации?','24'):null;
          if(kind==='restrict'&&(hours===null||!/^[0-9]+$/.test(hours)))return;
          await api.member(club.id,kind,id,{reason,...(hours?{hours:Number(hours)}:{})});
          await refresh();
        },
        'resolve-report':async()=>{
          const reason=promptReason('resolve');if(reason===null)return;
          await mutate('reports','resolve',{id,status:kind,reason});
        },
        'new-entry':()=>showEditor(entryForm(club,section,data.categories,availableWorks())),
        'new-topic':()=>showEditor(topicForm()),'edit-entry':()=>showEditor(entryForm(club,section,data.categories,availableWorks(),entryFor(id))),
        'entry-like':()=>mutate(section,'react',{id,value:control.getAttribute('aria-pressed')!=='true'}),
        'entry-state':async()=>{const reason=promptReason(kind);if(reason!==null)await mutate(section,kind,{id,reason});},
        'open-replies':async()=>{
          const box=find(`[data-club-replies="${CSS.escape(id)}"]`);
          if(box.firstChild){box.replaceChildren();openReplies.delete(id);}else await loadReplies(id);
        },
        'reply-page':()=>loadReplies(containingId,Number(control.dataset.offset)||0),
        'reply-to':()=>setReply(find(`[data-club-replies="${CSS.escape(containingId)}"] form`),id),
        'reply-like':()=>changeReply('react_reply',id,containingId,{value:control.getAttribute('aria-pressed')!=='true'}),
        'edit-reply':()=>showEditor(textEditForm('edit-reply',commentRows.get(containingId).find(item=>item.id===id),containingId)),
        'reply-state':async()=>{const reason=promptReason(kind);if(reason!==null)await changeReply(kind,id,containingId,{reason});},
        'new-channel':()=>showEditor(channelForm()),'edit-channel':()=>showEditor(channelForm(data.channels.find(item=>item.id===id))),
        channel:async()=>{saveChatDraft();view.earlier=false;channel=id;chatMode=null;lastRead='';body.replaceChildren();await refresh();},
        'chat-earlier':async()=>{
          view.earlier=true;
          const old=await api.section(club.id,'chat',{channel,before:control.dataset.before,before_id:id});
          if(disposed)return;
          if(!old.messages.length){status('Более ранних сообщений нет.');return;}
          const stream=find('[data-club-messages]');
          const previous=stream.scrollHeight;
          data={...data,messages:[...old.messages,...data.messages]};chatMode=null;renderChat();
          stream.scrollTop+=stream.scrollHeight-previous;
        },
        'chat-reply':()=>setReply(find('[data-club-form="message"]'),id),
        'chat-like':()=>mutate('chat','react',{id,channel,value:control.getAttribute('aria-pressed')!=='true'}),
        'edit-message':()=>showEditor(textEditForm('edit-message',data.messages.find(item=>item.id===id))),
        'chat-state':async()=>{const reason=promptReason(kind);if(reason!==null)await mutate('chat',kind,{id,channel,reason});},
        'curate-book':()=>showEditor(curateForm(rowFor(id))),
        'book-state':async()=>{if(promptReason(kind)!==null)await mutate('books',kind,{id});},
        'new-event':()=>showEditor(eventForm()),'edit-event':()=>showEditor(eventForm(rowFor(id))),
        'event-state':async()=>{if(promptReason(kind)!==null)await mutate('events',kind,{id});},
        'link-project':async()=>showEditor(projectForm(await api.ownStudio())),
        'unlink-project':async()=>{if(promptReason('unlink')!==null)await mutate('projects','unlink',{id});}
      };
      if(actions[action])await actions[action]();
    }catch(error){fail(error);}
    finally{if(control.isConnected)control.disabled=false;}
  }

  function setReply(form,parent){
    if(!form)return;
    form.dataset.parent=parent;
    const label=form.querySelector('label');
    if(label?.firstChild?.nodeType===3)label.firstChild.textContent='Ответ на выбранное сообщение ';
    form.elements.body.focus();
  }
  async function changeReply(action,id,entry,extra={}){
    await api.activity(club.id,section,action,{id,entry,...extra});
    await loadReplies(entry,openReplies.get(entry)||0);
  }
  async function movePage(direction){
    const model=directory?catalog:view;
    const size=directory?24:section==='manage'&&view.manageTab==='reports'?40:(pageSizes[section]||24);
    model.offset=Math.max(0,model.offset+direction*size);await refresh();
  }
  async function mutate(area,action,details){
    if(area==='chat')view.earlier=false;
    await api.activity(club.id,area,action,details);
    await refresh();
  }
  function files(fields,name,imageOnly=false,id=club.id){
    return Promise.all(fields.getAll(name).filter(file=>file?.size).map(file=>api.upload(id,file,imageOnly)));
  }

  async function submit(event){
    const form=event.target.closest('[data-club-form]');
    if(!form)return;
    event.preventDefault();
    if(guest&&!['catalog','feed-filter'].includes(form.dataset.clubForm)){requireLogin?.();return;}
    const submitter=event.submitter||form.querySelector('button[type=submit]');
    if(submitter?.disabled)return;
    if(submitter)submitter.disabled=true;
    const {clubForm:mode,id,entry:parentEntry}=form.dataset;
    const fields=fieldsOf(form), values=Object.fromEntries(fields);
    status();
    try{
      if(mode==='catalog'){
        Object.assign(catalog,{query:values.query,category:values.category,sort:values.sort,ownership:values.ownership,offset:0});await refresh();return;
      }
      if(mode==='feed-filter'||mode==='roster-filter'){Object.assign(view,values,{offset:0});await refresh();return;}
      if(mode==='redeem-flood'){
        const saved=await api.floodPass('redeem',null,{secret:values.secret.toLowerCase()});
        closeEditor();
        await navigate({page:'community',selectedCommunityId:saved.slug,communitySection:'chat'});
        return;
      }
      if(mode==='flood-pass'){
        const secret=form.dataset.secret;
        await api.floodPass('create',club.id,{secret,uses:Number(values.uses),hours:Number(values.hours)});
        showEditor(floodPassForm(await api.floodPass('list',club.id)));
        const output=document.createElement('label');
        output.textContent='Код приглашения';
        const code=document.createElement('input');code.readOnly=true;code.value=secret;output.append(code);
        editor.firstElementChild.prepend(output);code.focus();code.select();
        return;
      }
      if(mode==='notices'){
        await api.notices(club.id,id||null,values.mode);
        closeEditor();status('Настройки уведомлений сохранены.');return;
      }
      if(mode==='voice'){
        await api.voice(club.id,'save',{id,create:form.dataset.new==='true',title:values.title,category:values.category,position:Number(values.position),
          read_roles:['owner',...fields.getAll('read_roles')],archived:fields.has('archived')});
        closeEditor();await refresh();return;
      }
      if(mode==='settings'){
        const [avatar,banner]=await Promise.all(['avatar','banner'].map(name=>files(fields,name,true,id)));
        const {name,slug,category,language,age_rating,description,rules}=values;
        const saved=await api.save(id,{create:directory,name,slug,category,language,age_rating,description,rules,
          format:values.format,...(form.elements.author_space?{author_space:fields.has('author_space')}:{}),
          access:values.access||club?.access,genres:split(values.genres),topics:split(values.topics),tags:split(values.tags),
          sections:fields.getAll('section'),avatar_path:avatar[0]||club?.avatar_path||null,banner_path:banner[0]||club?.banner_path||null});
        if(disposed)return;
        closeEditor();
        if(directory||saved.slug!==club.slug)await navigate({page:'community',selectedCommunityId:saved.slug,communitySection:saved.format==='flood'?'chat':'overview'});
        else await refresh();
        return;
      }
      if(mode==='invite'||mode==='project-invite'){
        const person=await api.search(values.username);
        if(!person)throw new Error('Пользователь не найден');
        if(mode==='invite')await api.member(club.id,'invite',person.id);
        else await api.activity(club.id,'projects','invite',{id,target:person.id,role:values.role});
        closeEditor();await refresh();status('Приглашение сохранено.');return;
      }
      if(mode==='role'){
        await api.member(club.id,'role',id,{role:values.role,reason:values.reason});closeEditor();await refresh();return;
      }
      if(mode==='entry'){
        const editing=form.dataset.edit;
        const [work,version]=String(values.work||'').split('@');
        const details=editing?{id,body:values.body}:{id,section,type:values.type,title:values.title,body:values.body,category:values.category,
          link:values.link,work,version,excerpt:values.excerpt,fandom_kind:values.fandom_kind,assets:await files(fields,'attachments'),
          options:String(values.options||'').split('\n').map(line=>line.trim()).filter(Boolean),multiple:fields.has('multiple'),
          anonymous:fields.has('anonymous'),ends:values.ends?new Date(values.ends).toISOString():null};
        await api.activity(club.id,section,editing?'edit':'create',details);closeEditor();await refresh();return;
      }
      if(mode==='reply'||mode==='edit-reply'){
        await changeReply(mode==='reply'?'reply':'edit_reply',id,parentEntry,{body:values.body,parent:form.dataset.parent||null});
        if(mode==='edit-reply')closeEditor();
        return;
      }
      if(mode==='message'){
        repliesBusy=true;
        const command=club.format!=='community'&&values.body.trim().match(/^[/]([a-z][a-z0-9_-]{1,31})(?:\s+(.*))?$/s);
        if(command){
          if(form.dataset.parent||fields.getAll('attachments').some(file=>file.size))throw new Error('Вызов команды нельзя прикрепить к сообщению');
          await api.interaction(channel,command[1],command[2]||'',id);
        }else await api.activity(club.id,'chat','send',{id,channel,body:values.body,parent:form.dataset.parent||null,assets:await files(fields,'attachments')});
        form.reset();form.dataset.id=uuid();form.dataset.parent='';messageDrafts.delete(channel);
        view.earlier=false;await refresh();return;
      }
      const [work,version]=String(values.work||'').split('@');
      const commands={
        topic:['discussions','topic',{id,section:'discussions',title:values.title}],
        vote:[section,'vote',{id,choices:fields.getAll('choice').map(Number)}],
        'edit-message':['chat','edit',{id,channel,body:values.body}],
        channel:['chat','channel',{channel:id,create:form.dataset.new==='true',title:values.title,body:values.body,slow:Number(values.slow)||0,position:values.position||null,category:values.category,
          read_roles:fields.getAll('read_roles'),write_roles:fields.getAll('write_roles'),archived:fields.has('archived')}],
        suggest:['books','suggest',{id,work,version}],
        curate:['books','curate',{id,collection:values.collection,monthly:fields.has('monthly'),pinned:fields.has('pinned')}],
        project:['projects','link',{id,project:values.project,type:values.type,description:values.description}],
        report:['reports','create',{id,target:form.dataset.target,kind:form.dataset.kind,reason:values.reason,details:values.details}]
      };
      if(mode==='event'){
        const path=(await files(fields,'attachments',true))[0]||rowFor(id)?.image_path||null;
        await api.activity(club.id,'events','save',{id,title:values.title,description:values.description,rules:values.rules,type:values.type,
          starts_at:new Date(values.starts_at).toISOString(),image_path:path});
      }else if(commands[mode])await api.activity(club.id,...commands[mode]);
      else return;
      closeEditor();await refresh();if(mode==='report')status('Жалоба отправлена.');
    }catch(error){fail(error);}
    finally{repliesBusy=false;if(submitter?.isConnected)submitter.disabled=false;}
  }

  root.addEventListener('click',click);
  root.addEventListener('submit',submit);
  root.addEventListener('change',event=>{
    if(event.target.matches('[data-club-form="entry"] [name=type]')){
      event.target.form.querySelector('[data-club-poll-options]').hidden=event.target.value!=='poll';
    }
  });
  root.addEventListener('scroll',event=>{
    if(event.target.matches?.('[data-club-messages]')&&event.target.scrollHeight-event.target.scrollTop-event.target.clientHeight<68){
      void markRead();
    }
  },true);
  void refresh();
  if(section==='chat')pollTimer=setInterval(()=>void pollChat(),4000);
  return ()=>{disposed=true;closeWiki?.();closeBots?.();clearInterval(pollTimer);closeEditor();assetCache.clear();};
}
