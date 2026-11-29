import {esc} from '../ui.js';
import {workImageAttributes} from './WorkAsset.js';

export const planningTypes={
  character:'Персонаж',place:'Локация',event:'Событие',note:'Заметка',chapter:'План главы',
  plot:'Сюжетная линия',idea:'Идея',research:'Исследовательский материал'
};
const text=(value,limit)=>String(value||'').trim().slice(0,limit);
const choices=(keys,selected)=>Object.entries(keys).map(([id,label])=>`<option value="${id}" ${selected===id?'selected':''}>${label}</option>`).join('');

export function planningOf(value){
  const collection={cards:[],links:[]};
  if(!value||typeof value!=='object')return collection;
  const ids=new Set();
  for(const card of Array.isArray(value.cards)?value.cards:[]){
    if(!card||typeof card.id!=='string'||ids.has(card.id)||!Object.hasOwn(planningTypes,card.type))continue;
    ids.add(card.id);
    collection.cards.push({id:card.id,type:card.type,name:text(card.name,140),description:text(card.description,6000),
      traits:text(card.traits,3000),notes:text(card.notes,6000),date:/^\d{4}-\d{2}-\d{2}$/.test(card.date||'')?card.date:'',
      image:/^(?:\/__lit_work_asset__\/[\w./-]+|asset-\d+)$/.test(card.image||'')?card.image:''});
  }
  for(const link of Array.isArray(value.links)?value.links:[]){
    if(!link||!ids.has(link.from)||!ids.has(link.to)||link.from===link.to||typeof link.id!=='string')continue;
    collection.links.push({id:link.id,from:link.from,to:link.to,label:text(link.label,160)});
  }
  return collection;
}

export function planningForm(work,selected='',filter=''){
  const {cards,links}=planningOf(work.planning);
  const current=cards.find(card=>card.id===selected);
  const list=filter?cards.filter(card=>card.type===filter):cards;
  const options=cards.map(card=>`<option value="${esc(card.id)}">${esc(card.name)}</option>`).join('');
  const cardNames=new Map(cards.map(card=>[card.id,card.name]));
  const chronology=cards.filter(card=>card.type==='event'&&card.date).sort((a,b)=>a.date.localeCompare(b.date));
  return `<h2>Планирование произведения</h2><p>Карточки и связи видны автору черновика.</p>
    <div class="planning-grid">
      <section aria-label="Карточки"><label>Категория<select data-planning-filter><option value="">Все</option>${choices(planningTypes,filter)}</select></label>
      <button type="button" data-action="studio-planning-new">Новая карточка</button>
      <ul class="publishing-chapters">${list.map(card=>`<li><button type="button" data-action="studio-planning-card" data-id="${esc(card.id)}">${esc(card.name)} · ${planningTypes[card.type]}</button></li>`).join('')}</ul>
      ${chronology.length?`<h3>Хронология</h3><ol class="publishing-chapters">${chronology.map(card=>`<li><time>${esc(card.date)}</time> · ${esc(card.name)}</li>`).join('')}</ol>`:''}
      </section>
      <form id="studioPlanningCardForm" class="publishing-form">
        <input name="cardId" type="hidden" value="${esc(current?.id||'')}">
        <label>Тип карточки<select name="type">${choices(planningTypes,current?.type||filter)}</select></label>
        <label>Имя или название<input name="name" maxlength="140" value="${esc(current?.name||'')}" required></label>
        <label>Описание<textarea name="description" maxlength="6000" rows="2">${esc(current?.description||'')}</textarea></label>
        <label>Особенности<textarea name="traits" maxlength="3000" rows="2">${esc(current?.traits||'')}</textarea></label>
        <label>Заметки автора<textarea name="notes" maxlength="6000" rows="2">${esc(current?.notes||'')}</textarea></label>
        <label>Дата в хронологии<input name="date" type="date" value="${esc(current?.date||'')}"></label>
        ${current?.image?`<img class="planning-photo" ${workImageAttributes(current.image)} alt="Иллюстрация карточки"><label><input type="checkbox" name="removeImage"> Убрать изображение</label>`:''}
        <label>Изображение<input name="image" type="file" accept="image/png,image/jpeg,image/webp,image/gif"></label>
        <div class="studio-dialog-actions"><button type="submit" class="primary">Сохранить карточку</button>
          ${current?`<button type="button" data-action="studio-planning-delete" data-id="${esc(current.id)}">Удалить карточку</button>`:''}
        </div>
      </form>
    </div>
    <h3>Связи карточек</h3>
    ${links.length?`<ul class="planning-graph">${links.map(link=>`<li><button type="button" data-action="studio-planning-card" data-id="${esc(link.from)}">${esc(cardNames.get(link.from))}</button><span>→ ${esc(link.label||'связь')} →</span><button type="button" data-action="studio-planning-card" data-id="${esc(link.to)}">${esc(cardNames.get(link.to))}</button><button type="button" data-action="studio-planning-unlink" data-id="${esc(link.id)}" aria-label="Удалить связь">×</button></li>`).join('')}</ul>`:''}
    ${cards.length>=2?`<form id="studioPlanningLinkForm" class="publishing-form">
      <div class="studio-margin-inputs"><label>Исходная карточка<select name="from" required><option value="">Выбрать</option>${options}</select></label>
      <label>Связанная карточка<select name="to" required><option value="">Выбрать</option>${options}</select></label></div>
      <label>Характер связи<input name="label" maxlength="160"></label><button type="submit">Добавить связь</button></form>`:''}`;
}

export function applyPlanningCard(value,fields,image){
  const collection=planningOf(value);
  const id=String(fields.get('cardId')||'')||crypto.randomUUID();
  const name=text(fields.get('name'),140);
  const type=fields.get('type');
  if(!name||!Object.hasOwn(planningTypes,type))throw new Error('Укажите название и тип карточки');
  const previous=collection.cards.find(item=>item.id===id);
  const card={id,type,name,description:text(fields.get('description'),6000),traits:text(fields.get('traits'),3000),
    notes:text(fields.get('notes'),6000),date:String(fields.get('date')||''),image:image||(fields.has('removeImage')?'':previous?.image||'')};
  if(previous)Object.assign(previous,card);
  else collection.cards.push(card);
  return {planning:collection,id};
}

export function applyPlanningLink(value,fields){
  const collection=planningOf(value);
  const from=fields.get('from'),to=fields.get('to'),label=text(fields.get('label'),160);
  if(from===to||![from,to].every(id=>collection.cards.some(card=>card.id===id)))throw new Error('Выберите две разные карточки');
  if(!collection.links.some(link=>link.from===from&&link.to===to&&link.label===label)){
    collection.links.push({id:crypto.randomUUID(),from,to,label});
  }
  return collection;
}
