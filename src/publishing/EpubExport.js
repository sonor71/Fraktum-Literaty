import {writeArchive} from './Archive.js';
import {assetSource} from './PortableBackup.js';
import {inlineSource} from './ExportMarkup.js';
import {esc} from '../ui.js';

const utf8=value=>new globalThis.TextEncoder().encode(value);
const xhtml=(title,language,body)=>
  `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${esc(language)}" lang="${esc(language)}"><head><title>${esc(title)}</title></head><body>${body}</body></html>`;
const mediaExt={'image/jpeg':'jpg','image/png':'png','image/gif':'gif','image/webp':'webp'};

export async function createEpub(work,sheets,readImage){
  const files={mimetype:[utf8('application/epub+zip'),{level:0}]};
  const language=/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(work.language||'')?work.language:'ru';
  const manifest=[],spine=[],toc=[],images=new Map();
  async function imagePath(source,cover=false){
    if(images.has(source.key))return images.get(source.key);
    const {bytes,mime}=await readImage(source);
    const ext=mediaExt[mime];
    if(!ext)throw new Error('Неподдерживаемый формат иллюстрации в EPUB');
    const id=`image-${images.size+1}`;
    const path=`media/${id}.${ext}`;
    files[`EPUB/${path}`]=bytes;images.set(source.key,path);
    manifest.push(`<item id="${id}" href="${path}" media-type="${mime}"${cover?' properties="cover-image"':''}/>`);
    return path;
  }
  const addChapter=(title,html,cover=false)=>{
    const id=`chapter-${spine.length+1}`;
    const path=`${id}.xhtml`;
    files[`EPUB/${path}`]=utf8(xhtml(title,language,html));
    manifest.push(`<item id="${id}" href="${path}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${id}"${cover?' linear="no"':''}/>`);
    toc.push(`<li><a href="${path}">${esc(title)}</a></li>`);
  };
  if(work.cover){
    const path=await imagePath(assetSource(work.cover),true);
    addChapter('Обложка',`<section epub:type="cover"><img src="${path}" alt="${esc(work.title)}"/></section>`,true);
  }
  let group=null;
  for(const [index,{page,blocks}] of sheets.entries()){
    const id=page.chapter?.id||page.id;
    if(group&&id!==group.id){addChapter(group.title,group.html);group=null;}
    group??={id,title:page.chapter?.title||page.label||`Лист ${index+1}`,html:'',noteCount:0};
    for(const block of blocks){
      if(block.image){
        const path=await imagePath(assetSource(block.image));
        group.html+=`<figure><img src="${path}" alt="${esc(block.image.alt||'')}"/>${block.image.caption?`<figcaption>${esc(block.image.caption)}</figcaption>`:''}</figure>`;
        continue;
      }
      const root=block.root;
      const notes=[];
      for(const note of root.querySelectorAll('sup[data-studio-note]')){
        const noteNumber=++group.noteCount;
        const noteId=`note-${noteNumber}`;
        const link=document.createElement('a');
        link.setAttribute('href',`#${noteId}`);
        link.textContent=String(noteNumber);
        note.replaceChildren(link);
        notes.push(`<aside id="${noteId}" epub:type="footnote"><p>${esc(note.dataset.studioNote)}</p></aside>`);
        note.removeAttribute('data-studio-note');
      }
      for(const image of root.querySelectorAll('img')){
        const source=inlineSource(image);
        if(!source){image.remove();continue;}
        image.setAttribute('src',await imagePath(source));
        image.removeAttribute('data-work-asset');
      }
      for(const line of root.querySelectorAll('[data-studio-break]'))line.remove();
      for(const span of root.querySelectorAll('[data-studio-size]')){
        if(/^\d{1,3}(?:\.\d+)?px$/.test(span.dataset.studioSize))span.style.fontSize=span.dataset.studioSize;
        span.removeAttribute('data-studio-size');
      }
      const serializer=new globalThis.XMLSerializer();
      group.html+=[...root.childNodes].map(node=>serializer.serializeToString(node)).join('')+notes.join('');
    }
  }
  if(group)addChapter(group.title,group.html);
  files['META-INF/container.xml']=utf8('<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  files['EPUB/nav.xhtml']=utf8(xhtml('Оглавление',language,`<nav epub:type="toc" id="toc"><h1>Оглавление</h1><ol>${toc.join('')}</ol></nav>`));
  files['EPUB/package.opf']=utf8(`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${language}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${esc(work.title||'Без названия')}</dc:title><dc:language>${language}</dc:language><dc:creator>${esc(work.author||'')}</dc:creator>${work.summary?`<dc:description>${esc(work.summary)}</dc:description>`:''}<meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d{3}Z$/,'Z')}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>`);
  return writeArchive(files);
}
