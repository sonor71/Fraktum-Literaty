import {esc} from '../ui.js';
import {publicationDetails,writingStates} from './PublicationModel.js';

const choices=(items,current,none='')=>`${none?'<option value="">'+esc(none)+'</option>':''}${items.map(([id,label])=>
  `<option value="${esc(id)}" ${String(current)===String(id)?'selected':''}>${esc(label)}</option>`).join('')}`;
const checkboxes=(name,items,selected)=>items.length?`<fieldset class="publication-classifiers">${items.map(([value,label])=>
  `<label><input type="checkbox" name="${name}" value="${esc(value)}" ${selected.includes(String(value))?'checked':''}> ${esc(label)}</label>`).join('')}</fieldset>`:'';

export function publicationForm(work,catalogs){
  const meta=publicationDetails(work.publication||{language:work.language,status:work.writingStatus});
  const assetOptions=new Map([[work.cover||'','Текущая обложка']]);
  for(const asset of work.mediaLibrary||[])if(asset.url)assetOptions.set(asset.url,asset.name||'Иллюстрация');
  return `<h2>Подготовка к публикации</h2>
    <form id="studioPublicationForm" class="publishing-form">
      <label>Название<input name="title" required maxlength="200" value="${esc(work.title)}"></label>
      <label>Аннотация<textarea name="summary" required minlength="20" maxlength="8000" rows="4">${esc(work.summary)}</textarea></label>
      <label>Обложка<select name="cover">${choices([...assetOptions],work.cover)}</select></label>
      ${[['Жанры','genres',(catalogs.genres||[]).map(item=>[item.name,item.name]),work.genres||[]],
        ['Темы','topics',(catalogs.topics||[]).map(item=>[item.name,item.name]),work.topics||[]],
        ['Целевая аудитория','audienceIds',(catalogs.audiences||[]).map(item=>[item.id,item.name]),(work.audienceIds||[]).map(String)],
        ['Теги','tagIds',(catalogs.tags||[]).map(item=>[item.id,item.name]),(work.tagIds||[]).map(String)]].map(([label,name,list,current])=>
          list.length?`<details ${name==='genres'?'open':''}><summary>${label}</summary>${checkboxes(name,list,current)}</details>`:'').join('')}
      <div class="studio-margin-inputs">
        <label>Возрастная маркировка<select name="contentRating">${choices([['general','0+'],['teen','12+'],['mature','16+'],['adult_18','18+']],work.contentRating)}</select></label>
        <label>Язык (BCP 47)<input name="language" required pattern="[a-z]{2,3}(-[A-Za-z0-9]{2,8})*" value="${esc(meta.language)}"></label>
        <label>Статус<select name="status">${choices(Object.entries(writingStates),meta.status)}</select></label>
        <label>Рецензии<select name="reviews">${choices([['open','Открыть для читателей'],['closed','Закрыть для этой версии']],meta.reviews)}</select></label>
        <label>Название версии<input name="edition" maxlength="120" value="${esc(meta.edition)}"></label>
        <label>Доступ<select name="visibility"><option value="public">Опубликовать для читателей</option><option value="draft">Только сохранить черновик</option></select></label>
      </div>
      <label>Комментарий к версии<textarea name="comment" maxlength="1200" rows="2">${esc(meta.comment)}</textarea></label>
      <p>Публикация создаёт новую версию текущей раскладки. Прежние рецензии относятся к своим версиям.</p>
      <div class="modal-actions"><button type="button" data-action="studio-publication-preview">Предпросмотр читателя</button>
      <button type="button" class="primary" data-action="confirm-publish-work">${work.publicationStatus==='published'?'Обновить публикацию':'Опубликовать'}</button></div>
    </form>`;
}

export function publicationInput(work,catalogs,fields){
  const title=String(fields.get('title')||'').trim();
  const summary=String(fields.get('summary')||'').trim();
  const visibility=fields.get('visibility')==='draft'?'draft':'public';
  const cover=String(fields.get('cover')||'');
  const names=key=>new Set((catalogs[key]||[]).map(item=>item.name));
  const ids=key=>new Set((catalogs[key]||[]).map(item=>Number(item.id)));
  const genres=fields.getAll('genres').filter(name=>names('genres').has(name)).slice(0,3);
  if(visibility==='public'&&(!title||summary.length<20||!genres.length||String(work.content||'').trim().length<100)){
    throw new Error('Для публикации нужны название, аннотация от 20 знаков, жанр и рукопись от 100 знаков.');
  }
  if(![work.cover||'',...(work.mediaLibrary||[]).map(asset=>asset.url)].includes(cover))throw new Error('Выберите обложку из медиатеки');
  const publication=publicationDetails(Object.fromEntries(fields));
  return {visibility,values:{title,summary,cover,publication,language:publication.language,writingStatus:publication.status,
    contentRating:['general','teen','mature','adult_18'].includes(fields.get('contentRating'))?fields.get('contentRating'):'general',
    genres,genreIds:(catalogs.genres||[]).filter(item=>genres.includes(item.name)).map(item=>Number(item.id)),
    topics:fields.getAll('topics').filter(name=>names('topics').has(name)),
    audienceIds:fields.getAll('audienceIds').map(Number).filter(id=>ids('audiences').has(id)),
    tagIds:fields.getAll('tagIds').map(Number).filter(id=>ids('tags').has(id)).slice(0,30)}};
}
