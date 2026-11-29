import {planningOf} from '../editor/StudioPlanning.js';
import {writeArchive} from './Archive.js';
import {bytesToText} from './ImportMarkup.js';
import {workAssetPath} from '../editor/WorkAsset.js';
import {sanitizeHtml} from '../security/SanitizeHtml.js';

const encode=value=>new globalThis.TextEncoder().encode(value);
const safeAsset=/^asset-[1-9]\d*$/;
const textKeys=['title','author','summary','language','kind','editorMode','creationType','contentRating','writingStatus','version','evaluationText'];
const arrayKeys=['genres','topics','genreIds','audienceIds','tagIds','feedbackWanted'];
const pageKeys=['id','type','label','title','author','subtitle','year','paper','flow','overflowRatio','chapter','pageRole'];
const objectKeys=['id','type','role','x','y','w','h','z','width','height','zIndex','rotation','locked','flow','style','textDocument','html','plainText',
  'layoutMode','wrapMode','wrap','fit','opacity','crop','gap','radius','stack','alt','caption','groupId','keepRatio'];
const pick=(source,keys)=>Object.fromEntries(keys.filter(key=>source?.[key]!==undefined).map(key=>[key,source[key]]));

function cleanSavedMarkup(html){
  const template=document.createElement('template');
  template.innerHTML=sanitizeHtml(html,{studio:true});
  for(const image of template.content.querySelectorAll('img'))image.remove();
  for(const link of template.content.querySelectorAll('a[href]')){
    if(workAssetPath(link.getAttribute('href')))link.removeAttribute('href');
  }
  return template.innerHTML;
}

function cleanStyle(style){
  return Object.fromEntries(Object.entries(pick(style,['fontFamily','fontSize','lineHeight','color','align','background','padding']))
    .filter(([,value])=>value===null||Number.isFinite(value)||typeof value==='string'&&/^[\p{L}\d#,. %()'"-]+$/u.test(value)));
}

export function assetSource(object){
  const url=typeof object==='string'?object:object?.url||object?.src||object?.image||'';
  const path=typeof object==='string'?workAssetPath(url):object?.assetPath||object?.storagePath||workAssetPath(url);
  return path||url?{key:path||url,path,url}:null;
}

export function portablePages(work,convert){
  const cloneDocument=doc=>{
    if(!doc||typeof doc!=='object')return doc;
    const {content,attrs,marks,...properties}=doc;
    const safeMarks=Array.isArray(marks)?marks.filter(mark=>mark?.type!=='link'||!workAssetPath(mark.attrs?.href)):null;
    if(doc.type==='inlineIllustration')return {...properties,attrs:{media:{...pick(attrs?.media,objectKeys),...convert(attrs?.media)}}};
    return {...properties,...(attrs?{attrs}:{}),...(safeMarks?{marks:safeMarks}:{}),...(content?{content:content.map(cloneDocument)}:{})};
  };
  return Object.fromEntries(['documentPages','bookPages'].map(mode=>[mode,(work[mode]||[]).map(page=>{
    const canvas=page.canvas||{};
    const background=canvas.background||{};
    const html=page.html?cleanSavedMarkup(page.html):'';
    const objects=(canvas.objects||[]).map(object=>{
      const result=pick(object,objectKeys);
      if(object.type==='image')return {...result,...convert(object)};
      if(object.html)result.html=cleanSavedMarkup(object.html);
      if(object.style)result.style=cleanStyle(object.style);
      if(object.textDocument?.version===1)result.textDocument={version:1,doc:cloneDocument(object.textDocument.doc)};
      return result;
    });
    return {...pick(page,pageKeys),...(objects.length?{}:{html}),
      canvas:{background:{color:cleanStyle({color:background.color}).color,fit:background.fit==='contain'?'contain':'cover',...convert(background)},textColor:cleanStyle({color:canvas.textColor}).color,objects}};
  })]));
}

export async function createBackup(work,loadImage){
  const files={},pending=new Map();
  function convert(object){
    const source=assetSource(object);
    if(!source)return {};
    if(!pending.has(source.key))pending.set(source.key,{id:`asset-${pending.size+1}`,source});
    return {portableAsset:pending.get(source.key).id};
  }
  const draft={...pick(work,[...textKeys,...arrayKeys,'formatId','planning','writingStats','textStyles','publication']),...portablePages(work,convert),
    cover:convert(work.cover).portableAsset,mediaLibrary:(work.mediaLibrary||[]).map(asset=>({name:asset.name,...convert(asset)})).filter(asset=>asset.portableAsset)};
  if(draft.planning){
    draft.planning=structuredClone(draft.planning);
    for(const card of draft.planning.cards||[]){
      const reference=convert(card.image);
      card.image=reference.portableAsset||'';
    }
  }
  const assets={};
  for(const {id,source} of pending.values()){
    const {bytes,mime}=await loadImage(source);
    const format={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'}[mime];
    if(!format)throw new Error('Резервная копия поддерживает PNG, JPEG, GIF и WebP');
    const path=`media/${id}.${format}`;
    files[path]=bytes;assets[id]=path;
  }
  files['manifest.json']=encode(JSON.stringify({format:'fraktum-literary',version:1,draft,assets}));
  return writeArchive(files);
}

export function readBackup(archive,images){
  let manifest;
  try{manifest=JSON.parse(bytesToText(archive.get('manifest.json'),'manifest.json'));}catch{throw new Error('Повреждён файл manifest.json резервной копии');}
  const {format,version,draft,assets}=manifest||{};
  if(format!=='fraktum-literary'||version!==1||!draft||typeof draft.title!=='string'||!assets||typeof assets!=='object')throw new Error('Версия резервной копии не поддерживается');
  for(const type of ['documentPages','bookPages']){
    if(!Array.isArray(draft[type])||draft[type].some(page=>!page||typeof page.id!=='string'||!Array.isArray(page.canvas?.objects)))throw new Error('Резервная копия содержит повреждённые листы');
  }
  const keys=new Map();
  for(const [id,path] of Object.entries(assets)){
    if(!safeAsset.test(id)||typeof path!=='string'||!/^media\/asset-[1-9]\d*\.(png|jpg|gif|webp)$/.test(path))throw new Error('Недопустимая ссылка резервной копии');
    const key=images.add(path,archive.get(path),path);
    if(!key)throw new Error('В резервной копии отсутствует иллюстрация');
    keys.set(id,key);
  }
  const warn=[];
  function convert(object){
    if(!object?.portableAsset)return {};
    const portableAsset=keys.get(object.portableAsset);
    if(!portableAsset)throw new Error('В резервной копии отсутствует изображение, на которое ссылается лист');
    return {portableAsset};
  }
  const cover=draft.cover?convert({portableAsset:draft.cover}).portableAsset:null;
  const planning=draft.planning&&planningOf(draft.planning);
  for(const card of planning?.cards||[])if(card.image)card.image=convert({portableAsset:card.image}).portableAsset;
  const backup={...pick(draft,[...textKeys,...arrayKeys,'formatId','writingStats','textStyles','publication']),...portablePages(draft,convert),
    ...(planning?{planning}:{}),cover,
    mediaLibrary:(Array.isArray(draft.mediaLibrary)?draft.mediaLibrary:[]).map(asset=>({name:String(asset.name||''),...convert(asset)}))};
  return {title:backup.title,chapters:[],backup,warnings:warn};
}

export function restoreBackup(backup,uploaded,snapshot){
  function convert(reference){
    if(!reference?.portableAsset)return {};
    const asset=uploaded.get(reference.portableAsset);
    if(!asset)throw new Error('Не удалось восстановить ссылку на изображение');
    return {assetId:asset.assetId,assetPath:asset.storagePath,storagePath:asset.storagePath,url:asset.url,src:asset.url,image:asset.url};
  }
  const draft={...backup,...portablePages(backup,convert)};
  const remappedFlows=new Map(),remappedChapters=new Map();
  for(const type of ['documentPages','bookPages']){
    for(const page of draft[type]){
      page.id=crypto.randomUUID();
      if(page.flow){
        if(!remappedFlows.has(page.flow.id))remappedFlows.set(page.flow.id,crypto.randomUUID());
        page.flow={...page.flow,id:remappedFlows.get(page.flow.id)};
      }
      if(page.chapter){
        if(!remappedChapters.has(page.chapter.id))remappedChapters.set(page.chapter.id,crypto.randomUUID());
        page.chapter={...page.chapter,id:remappedChapters.get(page.chapter.id)};
      }
      for(const object of page.canvas.objects){
        object.id=crypto.randomUUID();
        if(object.type==='text'&&object.textDocument)Object.assign(object,snapshot(object));
      }
      if(page.canvas.objects.length)page.html=page.canvas.objects.filter(object=>object.type==='text').map(object=>object.html||'').join('');
    }
  }
  draft.cover=uploaded.get(backup.cover)?.url||'';
  draft.mediaLibrary=[...uploaded.values()];
  if(draft.planning){
    draft.planning=structuredClone(draft.planning);
    for(const card of draft.planning.cards||[])card.image=uploaded.get(card.image)?.url||'';
  }
  return draft;
}
