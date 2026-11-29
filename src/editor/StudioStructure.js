import {normalizePageMedia} from './MediaModel.js';

export function pageLabel(page,index){
  if(page.type==='cover')return page.label||'Обложка';
  if(page.type==='title')return page.label||'Титульный лист';
  return page.label||`Страница ${index+1}`;
}

export function duplicatePage(page){
  const copy=structuredClone(page);
  copy.id=crypto.randomUUID();
  copy.canvas.objects.forEach(object=>{object.id=crypto.randomUUID();});
  return normalizePageMedia(copy);
}

export function chapterRange(pages,index,{includeChildren=true}={}){
  const chapter=pages[index]?.chapter;
  if(!chapter)return null;
  let from=index,to=index+1;
  while(from>0&&pages[from-1].chapter?.id===chapter.id)from--;
  while(to<pages.length){
    const next=pages[to].chapter;
    if(!next||(next.id!==chapter.id&&(!includeChildren||next.level<=chapter.level)))break;
    to++;
  }
  return {from,to,chapter};
}

export function duplicateChapter(pages){
  const chapters=new Map();
  return pages.map(page=>{
    const copy=duplicatePage(page);
    if(!chapters.has(copy.chapter.id)){
      chapters.set(copy.chapter.id,{...copy.chapter,id:crypto.randomUUID(),title:`${copy.chapter.title} — копия`});
    }
    return {...copy,chapter:chapters.get(copy.chapter.id)};
  });
}
