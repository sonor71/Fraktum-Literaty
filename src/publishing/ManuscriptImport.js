import {marked} from 'marked';
import {archiveLimits,archivePath,readArchive} from './Archive.js';
import {readDocx} from './DocxImport.js';
import {bytesToText,chaptersFromHTML,descendants,importImages,parseXml,sanitizeImportHTML} from './ImportMarkup.js';
import {readBackup} from './PortableBackup.js';
import {esc} from '../ui.js';

export async function inspectManuscript(file){
  const extension=file.name.split('.').at(-1).toLowerCase();
  if(file.size>archiveLimits.file)throw new Error('Файл превышает 64 МБ');
  const bytes=new Uint8Array(await file.arrayBuffer());
  const warnings=new Set();
  const assets=importImages(warnings);
  const fallback=file.name.replace(/\.[^.]+$/,'')||'Импортированное произведение';
  let result={title:fallback,chapters:[]};
  if(extension==='docx'){
    const parsed=readDocx(readArchive(bytes),assets,warnings);
    result={title:parsed.title||fallback,chapters:chaptersFromHTML(parsed.html,fallback),layout:parsed.layout};
  }else if(extension==='epub')result=readEpub(readArchive(bytes),assets,warnings,fallback);
  else if(extension==='fraktum')result=readBackup(readArchive(bytes),assets);
  else if(['txt','md','markdown','htm','html'].includes(extension)){
    const text=bytesToText(bytes);
    const source=extension==='txt'
      ?text.replace(/\r\n?/g,'\n').split(/\n{2,}/).map(block=>`<p>${esc(block).replaceAll('\n','<br>')}</p>`).join('')
      :['md','markdown'].includes(extension)?marked.parse(text,{gfm:true,async:false}):text;
    result.chapters=chaptersFromHTML(sanitizeImportHTML(source,{assets,warnings}),fallback);
  }else throw new Error('Выберите DOCX, EPUB, TXT, Markdown, HTML или FRAKTUM');
  if(!result.chapters.length&&!result.backup)throw new Error('В файле нет доступного для импорта текста');
  return {...result,filename:file.name,images:assets.images,warnings:[...warnings,...(result.warnings||[])]};
}

function readEpub(archive,assets,warnings,fallback){
  const container=parseXml(archive.get('META-INF/container.xml'),'META-INF/container.xml');
  const path=archivePath('',descendants(container,'rootfile')[0]?.getAttribute('full-path'));
  const packageDoc=parseXml(archive.get(path),path||'EPUB OPF');
  const manifest=new Map(descendants(packageDoc,'item').map(item=>[item.getAttribute('id'),item]));
  const metadata=name=>descendants(packageDoc,name)[0]?.textContent.trim()||'';
  const coverId=descendants(packageDoc,'meta').find(node=>node.getAttribute('name')==='cover')?.getAttribute('content');
  const cover=[...manifest.values()].find(item=>(item.getAttribute('properties')||'').split(/\s+/).includes('cover-image'))||manifest.get(coverId);
  const coverPath=archivePath(path,cover?.getAttribute('href'));
  if(descendants(packageDoc,'meta').some(node=>node.getAttribute('property')==='rendition:layout'&&node.textContent.trim()==='pre-paginated')){
    warnings.add('EPUB фиксированного макета перенесён как адаптивный текст. Позиции исходного макета требуют ручной настройки.');
  }
  const chapters=[];
  for(const entry of descendants(packageDoc,'itemref')){
    const id=entry.getAttribute('idref');
    const item=manifest.get(id);
    if(!item)throw new Error(`EPUB: отсутствует ресурс ${id}`);
    const href=archivePath(path,item.getAttribute('href'));
    if(!href||!archive.get(href))throw new Error('EPUB: файл главы отсутствует');
    if(!/^(?:application\/xhtml\+xml|text\/html)$/.test(item.getAttribute('media-type')||'')){
      warnings.add('Элементы EPUB вне HTML/XHTML пропущены.');continue;
    }
    const html=bytesToText(archive.get(href),href);
    if(coverPath&&entry.getAttribute('linear')==='no'&&/epub:type=["']cover["']/.test(html))continue;
    const source=html.match(/<body(?:\s[^>]*)?>([\s\S]*?)<\/body\s*>/i)?.[1]||html;
    chapters.push(...chaptersFromHTML(sanitizeImportHTML(source,{archive,path:href,assets,warnings}),`Глава ${chapters.length+1}`));
  }
  return {title:metadata('title')||fallback,author:metadata('creator'),summary:metadata('description'),language:metadata('language'),
    chapters,cover:coverPath?assets.add(coverPath,archive.get(coverPath),coverPath):null};
}
