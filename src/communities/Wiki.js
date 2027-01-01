import {marked} from 'marked';
import {esc} from '../ui.js';
import {sanitizeHtml} from '../security/SanitizeHtml.js';
import {compareManuscripts} from '../publishing/VersionComparison.js';
import {admin,assetImage,clubEmpty,clubURL,date,manage} from './CommunityView.js';

const states={pending:'Ожидает рассмотрения',approved:'Одобрено',rejected:'Отклонено',changes:'Требует доработки'};
const slugPattern='[a-z0-9][a-z0-9\\-]{1,63}';
const slugValid=/^[a-z0-9][a-z0-9-]{1,63}$/;
const action=(name,label,value='')=>`<button type="button" data-wiki-action="${name}" data-value="${esc(value)}">${label}</button>`;
const link=(club,slug,title)=>`<a data-club-link href="${clubURL(club.slug,'wiki',encodeURIComponent(slug))}">${esc(title)}</a>`;
const options=(categories,selected)=>'<option value="">Без категории</option>'+
  categories.map(row=>`<option value="${row.id}" ${row.id===selected?'selected':''}>${esc(row.name)}</option>`).join('');

function wikiMarkup(markdown,club){
  const template=document.createElement('template');
  template.innerHTML=marked.parse(markdown,{gfm:true,async:false});
  for(const image of template.content.querySelectorAll('img'))image.replaceWith(document.createTextNode(image.alt));
  for(const anchor of template.content.querySelectorAll('a[href]')){
    const value=anchor.getAttribute('href');
    if(value.startsWith('wiki:')&&slugValid.test(value.slice(5)))anchor.href=clubURL(club.slug,'wiki',value.slice(5));
  }
  template.innerHTML=sanitizeHtml(template.innerHTML,{studio:true});
  for(const element of template.content.querySelectorAll('*')){
    for(const attribute of [...element.attributes]){
      if(!['href','rel','title','colspan','rowspan','start','alt'].includes(attribute.name))element.removeAttribute(attribute.name);
    }
    element.removeAttribute('name');
  }
  for(const anchor of template.content.querySelectorAll('a[href]')){
    const url=new URL(anchor.href);
    if(url.origin===location.origin&&url.pathname.startsWith(clubURL(club.slug,'wiki')+'/'))anchor.dataset.clubLink='';
    else anchor.target='_blank';
  }
  const headings=[...template.content.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((heading,index)=>{
    const anchor='wiki-title-'+(index+1);
    heading.id=anchor;
    return action('heading',esc(heading.textContent),anchor);
  });
  return (headings.length?`<nav class="wiki-contents" aria-label="Оглавление">${headings.join('')}</nav>`:'')+
    `<div class="wiki-content">${template.innerHTML}</div>`;
}

function versionDiff(older,newer){
  const diff=compareManuscripts(older,newer);
  if(diff.truncated)return clubEmpty('Изменения слишком объёмны для краткого сравнения. Ниже доступны обе редакции.');
  if(!diff.changed)return clubEmpty('Текст редакций совпадает.');
  return `<div class="wiki-diff" aria-label="Различия">${diff.changes.map(row=>
    `<pre class="${row.kind}">${row.kind==='added'?'+':'−'} ${esc(row.text)}</pre>`).join('')}</div>`;
}

export function mountWiki(root,{api,club,entry,images}){
  let disposed=false,request=0,mode=entry?'article':'list',record,previous,displayed,queueStatus='pending',query='',category='',offset=0;
  let filters=[];
  const writing=club.can_write&&!club.archived_at;
  const reviewer=manage(club)&&writing;
  const allowedLinks=()=>`<div class="club-actions">${link(club,'','Энциклопедия').replace('/wiki/','/wiki')}
    ${writing?action('propose','Предложить статью'):!api.actor?'<button type="button" data-action="guest-auth">Предложить статью</button>':''}${club.my_role?action('queue',reviewer?'Очередь Wiki':'Мои предложения'):''}</div>`;
  const content=document.createElement('div'),status=document.createElement('p');
  status.setAttribute('role','status');
  root.replaceChildren(status,content);

  function failure(error){if(!disposed)status.textContent=error.message||'Запрос Wiki не выполнен.';}
  function show(markup){
    if(disposed)return;
    content.innerHTML=allowedLinks()+markup;
    void images(content);
  }
  async function load(){
    const token=++request;
    status.textContent='Загрузка…';
    try{
      const data=await api.wiki(club.id,'list',{query,category,offset});
      if(disposed||request!==token)return;
      filters=data.categories;
      if(mode==='list'){
        show(`<h2>Энциклопедия фандома</h2><form data-wiki-form="search" class="club-filters">
          <label>Поиск статей<input name="query" type="search" value="${esc(query)}"></label>
          <label>Категория<select name="category">${options(filters,category)}</select></label><button>Найти</button></form>
          ${reviewer&&admin(club)?`<form data-wiki-form="category" class="club-actions">
            <label>Новая категория<input name="title" minlength="2" maxlength="100" required></label><button>Добавить</button></form>`:''}
          <div class="club-stack">${data.articles.map(row=>`<article class="club-entry"><h3>${link(club,row.slug,row.title)}</h3>
            <small>${esc(filters.find(x=>x.id===row.category_id)?.name)} · Редакция ${row.version}</small></article>`).join('')||clubEmpty('Статьи по этим условиям не найдены.')}</div>
          <div class="club-actions">${offset?action('page','Назад',-24):''}${data.articles.length===24?action('page','Далее',24):''}</div>`);
      }else if(mode==='article'){
        record=await api.wiki(club.id,'read',{slug:entry});
        if(disposed||request!==token)return;
        displayed=record;previous=null;
        renderArticle();
      }
      status.textContent='';
    }catch(error){failure(error);}
  }
  function renderArticle(){
    if(!record){show(clubEmpty('Опубликованная статья не найдена.'));return;}
    const older=displayed.version!==record.current_version;
    const body=displayed.redirect_slug?`<p>Перенаправление на ${link(club,displayed.redirect_slug,displayed.redirect_slug)}</p>`:wikiMarkup(displayed.markdown,club);
    show(`<article class="club-entry wiki-article"><h2>${esc(displayed.title)}</h2>
      <p>Редакция ${displayed.version} · ${esc(date(displayed.created_at))}</p>
      <div class="club-actions">${api.actor?action('history','История'):''}${writing&&!older?action('edit','Предложить правку'):''}
      ${older?action('current','Текущая редакция')+action('compare','Сравнить с текущей'):''}
      ${older&&reviewer?action('restore','Восстановить эту редакцию'):''}</div>
      ${previous?versionDiff(displayed.markdown,record.markdown):''}${body}
      <div class="club-attachments">${displayed.assets.map(path=>assetImage(path,'Иллюстрация к статье')).join('')}</div>
      ${displayed.related.length?`<h3>Связанные статьи</h3><ul>${displayed.related.map(slug=>`<li>${link(club,slug,slug)}</li>`).join('')}</ul>`:''}</article>`);
  }

  function editor(article=null){
    show(`<form class="club-form" data-wiki-form="propose" data-version="${article?.version||0}" data-id="${crypto.randomUUID()}">
      <h2>${article?'Предложить правку':'Предложить статью'}</h2>
      <label>Заголовок<input name="title" minlength="2" maxlength="150" value="${esc(article?.title)}" required></label>
      <label>Адрес<input name="slug" pattern="${slugPattern}" value="${esc(article?.slug)}" required ${article?'readonly':''}></label>
      <label>Категория<select name="category">${options(filters,article?.category_id)}</select></label>
      <label>Текст Markdown<textarea name="markdown" rows="12" maxlength="48000">${esc(article?.markdown)}</textarea></label>
      <small>Заголовки, таблицы и цитаты поддерживаются. Для ссылки на статью используйте [название](wiki:адрес).</small>
      <label>Изображения<input name="images" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple></label>
      <label>Связанные адреса через запятую<input name="related" value="${esc(article?.related?.join(', '))}"></label>
      <label>Перенаправление на адрес<input name="redirect_slug" pattern="${slugPattern}" value="${esc(article?.redirect_slug)}"></label>
      <label>Комментарий к правке<textarea name="note" rows="2" maxlength="1000"></textarea></label>
      <div class="club-actions"><button class="primary">Отправить на рассмотрение</button>${action('cancel','Отмена')}</div></form>`);
  }

  async function queue(){
    queueStatus=queueStatus||'pending';
    mode='queue';
    const rows=await api.wiki(club.id,'queue',{status:queueStatus});
    show(`<h2>${reviewer?'Очередь Wiki':'Мои предложения'}</h2>
      <div class="club-actions">${Object.entries(states).map(([id,label])=>action('queue-state',label,id)).join('')}</div>
      <p>${states[queueStatus]}</p><div class="club-stack">${rows.map(row=>`<article class="club-entry"><h3>${esc(row.title)}</h3><p>
        ${esc(row.author||'Участник')} · ${esc(date(row.created_at))}</p>${action('proposal','Открыть предложение',row.id)}</article>`).join('')||
      clubEmpty('В этой очереди пока нет предложений.')}</div>`);
  }

  async function proposal(id){
    const row=await api.wiki(club.id,'proposal',{id});
    if(!row)return;
    show(`<article class="club-entry"><h2>${esc(row.title)}</h2><p>${esc(row.author||'Участник')} · ${esc(date(row.created_at))} · ${states[row.status]}</p>
      <p>${esc(row.author_comment)}</p>${row.review_comment?`<p>Решение · ${esc(row.review_comment)}</p>`:''}
      ${row.current_version&&row.current_version!==row.parent_version?clubEmpty('Опубликованная версия изменилась после отправки правки.'):''}
      ${versionDiff(row.previous,row.markdown)}<details><summary>Предыдущая версия</summary><pre>${esc(row.previous)}</pre></details>
      <details><summary>Предлагаемая версия</summary>${wikiMarkup(row.markdown,club)}</details>
      <div class="club-attachments">${row.assets.map(path=>assetImage(path,'Иллюстрация к предложению')).join('')}</div>
      ${row.status==='pending'&&reviewer?`<form class="club-form" data-wiki-form="review" data-id="${row.id}">
        <label>Комментарий к решению<textarea name="note" rows="2" maxlength="1000"></textarea></label><div class="club-actions">
        <button name="status" value="approved">Одобрить</button><button name="status" value="rejected">Отклонить</button>
        <button name="status" value="changes">Запросить доработку</button></div></form>`:''}${action('queue','К очереди')}</article>`);
  }

  async function click(event){
    const button=event.target.closest('[data-wiki-action]');
    if(!button)return;
    const {wikiAction:name,value}=button.dataset;
    button.disabled=true;
    try{
      status.textContent='';
      if(name==='propose'||name==='edit')editor(name==='edit'?record:null);
      if(name==='cancel'){mode=record?'article':'list';if(record)renderArticle();else await load();}
      if(name==='queue'||name==='queue-state'){if(name==='queue-state')queueStatus=value;await queue();}
      if(name==='proposal')await proposal(value);
      if(name==='heading')content.querySelector('#'+CSS.escape(value))?.scrollIntoView({block:'start'});
      if(name==='current'){displayed=record;previous=null;renderArticle();}
      if(name==='compare'){previous=true;renderArticle();}
      if(name==='page'){offset=Math.max(0,offset+Number(value));await load();}
      if(name==='history'){
        const rows=await api.wiki(club.id,'history',{id:record.id});
        if(disposed)return;
        show(`<h2>История статьи</h2>${rows.map(row=>`<article class="club-entry"><b>Редакция ${row.version}</b> · ${esc(row.author)} · ${esc(date(row.created_at))}
          <p>${esc(row.note)}</p>${action('version','Открыть',row.version)}</article>`).join('')}${action('current','К текущей редакции')}`);
      }
      if(name==='version'){displayed=await api.wiki(club.id,'read',{id:record.id,version:Number(value)});previous=null;renderArticle();}
      if(name==='restore'&&window.confirm('Восстановить редакцию с созданием новой версии?')){
        await api.wiki(club.id,'restore',{id:record.id,version:displayed.version,expected:record.current_version});
        mode='article';await load();
      }
    }catch(error){failure(error);}
    finally{button.disabled=false;}
  }

  async function submit(event){
    const form=event.target.closest('[data-wiki-form]');
    if(!form)return;
    event.preventDefault();
    const button=event.submitter;
    if(button)button.disabled=true;
    const {wikiForm:name,id,version}=form.dataset;
    const fields=new FormData(form),values=Object.fromEntries(fields);
    try{
      status.textContent='';
      if(name==='search'){query=values.query;category=values.category;offset=0;mode='list';await load();}
      if(name==='category'){await api.wiki(club.id,'category',{title:values.title});await load();}
      if(name==='propose'){
        const assets=await Promise.all(fields.getAll('images').filter(file=>file.size).map(file=>api.upload(club.id,file,true)));
        await api.wiki(club.id,'propose',{...values,images:undefined,id,version:Number(version),assets,related:values.related.split(',').map(part=>part.trim())});
        queueStatus='pending';await queue();status.textContent='Предложение отправлено.';
      }
      if(name==='review'){
        if(!button||!window.confirm('Сохранить решение по правке?'))return;
        await api.wiki(club.id,'review',{id,status:button.value,note:values.note});
        await queue();
      }
    }catch(error){failure(error);}
    finally{if(button)button.disabled=false;}
  }

  root.addEventListener('click',click);root.addEventListener('submit',submit);
  void load();
  return ()=>{disposed=true;root.removeEventListener('click',click);root.removeEventListener('submit',submit);};
}
