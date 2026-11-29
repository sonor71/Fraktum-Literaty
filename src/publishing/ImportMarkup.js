import {sanitizeHtml} from '../security/SanitizeHtml.js';
import {esc} from '../ui.js';
import {archivePath} from './Archive.js';

const MIME_TYPES={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp'};
export const bytesToText=(bytes,label='Файл')=>{
  if(!bytes?.length)return '';
  const utf16=bytes[0]===0xff&&bytes[1]===0xfe?'utf-16le':bytes[0]===0xfe&&bytes[1]===0xff?'utf-16be':null;
  try{return new globalThis.TextDecoder(utf16||'utf-8',{fatal:true}).decode(bytes);}
  catch{throw new Error(`${label}: поддерживается UTF-8 или UTF-16 с BOM`);}
};
export const children=(element,name)=>[...(element?.children||[])].filter(child=>child.localName===name);
export const child=(element,name)=>children(element,name)[0];
export const attr=(element,name)=>[...(element?.attributes||[])].find(attribute=>attribute.localName===name)?.value;
export const descendants=(element,name)=>element?[...element.getElementsByTagNameNS('*',name)]:[];

export function parseXml(bytes,path,required=true){
  if(!bytes&& !required)return null;
  const xml=bytesToText(bytes,path);
  if(!xml||/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error(`Повреждён XML: ${path}`);
  const doc=new globalThis.DOMParser().parseFromString(xml,'application/xml');
  if(descendants(doc,'parsererror').length)throw new Error(`Повреждён XML: ${path}`);
  return doc;
}

function mimeOf(bytes){
  if(bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return MIME_TYPES.jpg;
  if(bytes[0]===0x89&&bytes[1]===0x50&&bytes[2]===0x4e&&bytes[3]===0x47)return MIME_TYPES.png;
  const signature=new globalThis.TextDecoder().decode(bytes.subarray(0,12));
  if(/^GIF8[79]a/.test(signature))return MIME_TYPES.gif;
  if(/^RIFF....WEBP/s.test(signature))return MIME_TYPES.webp;
  return null;
}

export function importImages(warnings){
  const images=new Map(),keys=new Map();
  let total=0;
  function add(name,bytes,key=name){
    if(!bytes)return null;
    if(keys.has(key))return keys.get(key);
    const mime=mimeOf(bytes);
    if(!mime){warnings.add('Неподдерживаемые изображения пропущены. Поддерживаются PNG, JPEG, GIF и WebP.');return null;}
    if(bytes.length>12_000_000)throw new Error(`Изображение «${name}» превышает 12 МБ`);
    total+=bytes.length;
    if(total>96*1024*1024)throw new Error('Суммарный размер изображений превышает объём импорта');
    const id=String(images.size+1);
    images.set(id,new File([bytes],name.split('/').at(-1)||'image',{type:mime}));
    keys.set(key,id);
    return id;
  }
  return {images,add};
}

export function importedImage(key,alt=''){
  return key?`<span data-studio-import-image="${esc(key)}" title="${esc(alt)}"></span>`:'';
}

export function sanitizeImportHTML(html,{archive=null,path='',assets,warnings}){
  const container=document.createElement('template');
  container.innerHTML=html;
  container.content.querySelectorAll('[data-work-asset],[data-studio-import-image]').forEach(el=>{
    el.removeAttribute('data-work-asset');el.removeAttribute('data-studio-import-image');
  });
  for(const image of container.content.querySelectorAll('img')){
    const src=image.getAttribute('src')||'';
    const alt=image.getAttribute('alt')||'';
    const internal=archive&&archivePath(path,src);
    let key=internal&&assets.add(internal,archive.get(internal),internal);
    const embedded=src.match(/^data:image\/(?:png|jpeg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
    if(!key&&embedded){
      if(embedded[1].length>17_000_000)throw new Error('Встроенное изображение превышает 12 МБ');
      try{key=assets.add(alt||'Изображение',Uint8Array.from(globalThis.atob(embedded[1]),c=>c.charCodeAt(0)),src);}catch(error){
        if(!(error instanceof globalThis.DOMException))throw error;
        warnings.add('Повреждённое встроенное изображение пропущено.');
      }
    }
    if(key){
      const placeholder=document.createElement('span');
      placeholder.dataset.studioImportImage=key;placeholder.title=alt;
      image.replaceWith(placeholder);
    }else{
      if(src)warnings.add('Внешние или отсутствующие иллюстрации не загружены. Остальные элементы сохранены.');
      image.replaceWith(document.createTextNode(alt));
    }
  }
  for(const link of container.content.querySelectorAll('a[href]')){
    if(!/^https?:\/\//i.test(link.getAttribute('href')))link.removeAttribute('href');
  }
  for(const node of container.content.querySelectorAll('script,iframe,object,svg,video,audio,form,link,style')){
    warnings.add('Активные элементы, формы, SVG и таблицы стилей исключены.');
    node.remove();
  }
  return sanitizeHtml(container.innerHTML,{studio:true});
}

export function chaptersFromHTML(html,fallback){
  const root=document.createElement('template');root.innerHTML=html;
  // EPUB commonly wraps the chapter in a body or section.
  const chapters=[];
  let nodes=[],title=fallback;
  const finish=()=>{
    if(!nodes.length)return;
    const content=document.createElement('div');content.append(...nodes);nodes=[];
    chapters.push({title,html:content.innerHTML});
  };
  for(const node of [...root.content.childNodes]){
    if(node.nodeType===1&&node.tagName==='H1'){
      finish();title=node.textContent.trim()||fallback;
    }else if(node.nodeType===3&&!node.textContent.trim())continue;
    nodes.push(node);
  }
  finish();
  return chapters;
}
