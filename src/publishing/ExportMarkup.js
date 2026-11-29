import {sanitizeHtml} from '../security/SanitizeHtml.js';
import {workPages} from '../editor/MediaModel.js';
import {assetSource} from './PortableBackup.js';

export function readableSheets(work){
  return workPages(structuredClone(work)).map(page=>{
    const ordered=[...page.canvas.objects].sort((left,right)=>(left.y||0)-(right.y||0)||(left.x||0)-(right.x||0));
    const blocks=[];
    for(const item of ordered){
      if(item.type==='image')blocks.push({image:item});
      else{
        const template=document.createElement('template');
        template.innerHTML=sanitizeHtml(item.html||'',{studio:true});
        blocks.push({root:template.content,style:item.style||{}});
      }
    }
    return {page,blocks};
  });
}

export function inlineSource(element){
  return element.dataset.workAsset
    ?assetSource({storagePath:element.dataset.workAsset})
    :assetSource(element.getAttribute('src'));
}

export function cacheMedia(loadImage){
  const cache=new Map();
  return source=>{
    if(!source)throw new Error('Изображение без файла');
    if(!cache.has(source.key))cache.set(source.key,loadImage(source));
    return cache.get(source.key);
  };
}

export function warningsFor(work,format){
  const sheets=workPages(work);
  const hasFree=sheets.some(page=>page.canvas.objects.some(object=>object.type==='image'||
    object.type==='text'&&object.role!=='body'));
  const result=[];
  if(format==='docx'&&hasFree)result.push('Word и LibreOffice могут иначе обтекать плавающие иллюстрации. Свободные текстовые блоки идут в порядке чтения.');
  if(format==='docx'&&sheets.some(page=>page.canvas.background?.image))result.push('Фотографии фона экспортируются за редактируемым текстом.');
  if(format==='docx'&&sheets.some(page=>page.canvas.objects.some(object=>object.opacity!==undefined&&object.opacity!==1||object.crop?.width<1||object.crop?.height<1)))result.push('Параметры обрезки и прозрачности плавающих изображений могут отличаться.');
  if(format==='epub')result.push('Адаптивный EPUB перестраивает страницы под экран. Свободные объекты добавляются в поток чтения, координаты, слои, поля и фоны листов не переносятся.');
  if(['txt','md'].includes(format))result.push(format==='txt'?'TXT содержит только текст.':'Markdown сохраняет базовую структуру и текстовые подписи изображений.');
  if(format==='pdf')result.push('PDF создаётся в системном окне печати. Выберите сохранение в PDF и отключите системные колонтитулы.');
  return result;
}

export function plainManuscript(sheets){
  return sheets.map(({blocks})=>blocks.map(block=>block.root?.textContent||block.image?.caption||'').join('\n')).join('\n\n');
}

function markdownNodes(nodes){
  let result='';
  for(const node of nodes){
    if(node.nodeType===3){result+=node.textContent.replace(/[\\`*_\[\]]/g,'\\$&');continue;}
    const name=node.tagName;
    const content=markdownNodes(node.childNodes);
    if(/^H[1-6]$/.test(name))result+=`${'#'.repeat(Number(name[1]))} ${content.trim()}\n\n`;
    else if(['STRONG','B'].includes(name))result+=`**${content}**`;
    else if(['EM','I'].includes(name))result+=`*${content}*`;
    else if(name==='A'&&node.getAttribute('href'))result+=`[${content}](${node.getAttribute('href').replace(/[()]/g,encodeURIComponent)})`;
    else if(name==='IMG')result+=node.getAttribute('alt')||'';
    else if(name==='HR')result+='\n---\n\n';
    else if(name==='BR')result+='  \n';
    else if(name==='SUP'&&node.dataset.studioNote)result+=` (${node.dataset.studioNote})`;
    else if(name==='P')result+=content+'\n\n';
    else if(name==='UL'||name==='OL')result+=[...node.children].map((child,index)=>{
      const marker=name==='OL'?`${index+(Number(node.getAttribute('start'))||1)}.`:'-';
      return `${marker} ${markdownNodes(child.childNodes).trim().replaceAll('\n','\n   ')}`;
    }).join('\n')+'\n\n';
    else if(name==='TABLE'){
      const rows=[...node.querySelectorAll('tr')].map(row=>[...row.children].map(cell=>cell.textContent.replaceAll('|','\\|')));
      if(rows.length){
        const line=cells=>'| '+cells.join(' | ')+' |\n';
        result+=line(rows[0])+line(rows[0].map(()=>'---'))+rows.slice(1).map(line).join('')+'\n';
      }
    }else result+=content;
  }
  return result;
}

export function markdownManuscript(sheets){
  return sheets.map(({blocks})=>blocks.map(block=>block.root?markdownNodes(block.root.childNodes):block.image.caption||block.image.alt||'').join('\n')).join('\n\n').trimEnd()+'\n';
}
