import {attr,child,children,descendants,importedImage,parseXml} from './ImportMarkup.js';
import {archivePath} from './Archive.js';
import {esc} from '../ui.js';

const val=(element,name)=>attr(child(element,name),'val');
const on=element=>element&&!['false','0','off','none'].includes(attr(element,'val'));
const validColor=value=>/^[0-9A-F]{6}$/i.test(value||'')?`#${value}`:'';
const fit=(value,min,max)=>Math.max(min,Math.min(max,value));

function runCSS(properties){
  const result={};
  for(const [property,tag] of [['color','color'],['background-color','shd']]){
    const value=validColor(attr(child(properties,tag),tag==='shd'?'fill':'val'));
    if(value)result[property]=value;
  }
  const size=Number(val(properties,'sz'));
  if(size>0)result['font-size']=`${fit(size*2/3,6,100).toFixed(2)}px`;
  const font=attr(child(properties,'rFonts'),'ascii')||attr(child(properties,'rFonts'),'hAnsi');
  if(font&&/^[\p{L}\p{N} ,'-]{1,80}$/u.test(font))result['font-family']=font;
  return result;
}

function css(values){
  const rules=Object.entries(values).map(([property,value])=>`${property}:${value}`).join(';');
  return rules?` style="${esc(rules)}"`:'';
}

function listReader(archive){
  const model=parseXml(archive.get('word/numbering.xml'),'word/numbering.xml',false);
  const abstracts=new Map(descendants(model,'abstractNum').map(item=>[attr(item,'abstractNumId'),item]));
  const numbers=new Map(descendants(model,'num').map(item=>[attr(item,'numId'),item]));
  return (id,level)=>{
    const number=numbers.get(id);
    const abstract=abstracts.get(val(number,'abstractNumId'));
    const override=children(number,'lvlOverride').find(item=>Number(attr(item,'ilvl'))===level);
    const format=child(override,'lvl')||children(abstract,'lvl').find(item=>Number(attr(item,'ilvl'))===level);
    const style=val(format,'numFmt')||'decimal';
    const start=Number(val(override,'startOverride')||val(format,'start'))||1;
    return {tag:style==='bullet'?'ul':'ol',start};
  };
}

function pageOptions(root){
  const section=descendants(root,'sectPr')[0];
  const size=child(section,'pgSz');
  if(!size)return null;
  const mm=value=>Number(value)*25.4/1440;
  const width=mm(attr(size,'w')),height=mm(attr(size,'h'));
  if(!width||!height)return null;
  const margins=child(section,'pgMar');
  const margin=(side,units,total)=>Math.round(fit(Number(attr(margins,side)||1440)*25.4/1440/total*units,0,300));
  return {paper:{format:'custom',width,height,orientation:width>height?'landscape':'portrait'},margins:{
    left:margin('left',760,width),right:margin('right',760,width),top:margin('top',1080,height),bottom:margin('bottom',1080,height)
  }};
}

export function readDocx(archive,assets,warnings){
  const document=parseXml(archive.get('word/document.xml'),'word/document.xml');
  const stylesDoc=parseXml(archive.get('word/styles.xml'),'word/styles.xml',false);
  const notesDoc=parseXml(archive.get('word/footnotes.xml'),'word/footnotes.xml',false);
  const rels=parseXml(archive.get('word/_rels/document.xml.rels'),'word/_rels/document.xml.rels',false);
  const properties=parseXml(archive.get('docProps/core.xml'),'docProps/core.xml',false);
  const stylesMap=new Map(descendants(stylesDoc,'style').map(style=>[attr(style,'styleId'),style]));
  const relationship=new Map(descendants(rels,'Relationship').map(rel=>[attr(rel,'Id'),rel]));
  const notes=new Map(descendants(notesDoc,'footnote').map(note=>[attr(note,'id'),descendants(note,'t').map(text=>text.textContent).join(' ')]));
  const numberStyle=listReader(archive);
  const title=descendants(properties,'title')[0]?.textContent.trim();
  const body=descendants(document,'body')[0];
  if(!body)throw new Error('В DOCX нет основного документа');
  for(const tag of ['pict','object','ins','del','fldSimple','endnoteReference','vMerge','drawing']){
    if(descendants(body,tag).length&&tag!=='drawing')warnings.add('Сложные поля, исправления, внедрённые объекты и объединения по вертикали могут отличаться от Word.');
  }
  if(archive.names.some(name=>/^word\/(?:header|footer)/.test(name)))warnings.add('Колонтитулы исходного DOCX требуют ручного переноса.');
  if(descendants(body,'sectPr').length>1)warnings.add('Использован формат первой секции. Последующие параметры секций требуют проверки.');
  const defaults=child(child(descendants(stylesDoc,'docDefaults')[0],'rPrDefault'),'rPr');
  function styleChain(id){
    const chain=[],seen=new Set();
    while(stylesMap.has(id)&&!seen.has(id)){
      seen.add(id);
      const style=stylesMap.get(id);
      chain.unshift(style);id=val(style,'basedOn');
    }
    return chain;
  }
  function image(element){
    const ref=descendants(element,'blip')[0];
    const rel=relationship.get(attr(ref,'embed'));
    const path=archivePath('word/document.xml',attr(rel,'Target'));
    if(!path||attr(rel,'TargetMode')==='External'){
      warnings.add('Связанные изображения и объекты без изображения пропущены.');
      return '';
    }
    const key=assets.add(path,archive.get(path),path);
    const props=descendants(element,'docPr')[0];
    if(descendants(element,'anchor').length)warnings.add('Перемещаемые иллюстрации Word вставлены в строку.');
    return importedImage(key,attr(props,'descr')||attr(props,'name')||'');
  }

  function run(element,inherited){
    const direct=child(element,'rPr');
    const props=[defaults,...inherited,...styleChain(val(direct,'rStyle')).map(style=>child(style,'rPr')),direct].filter(Boolean);
    const features={};
    for(const group of props)for(const tag of ['b','i','u','strike']){
      const item=child(group,tag);
      if(item)features[tag]=on(item);
    }
    const styling=css(Object.assign({},...props.map(runCSS)));
    const tags=Object.entries(features).filter(([,active])=>active).map(([tag])=>tag==='strike'?'s':tag);
    const wrap=value=>tags.reduce((text,tag)=>`<${tag}>${text}</${tag}>`,styling?`<span${styling}>${value}</span>`:value);
    return [...element.children].flatMap(part=>{
      const type=part.localName;
      if(type==='br'&&attr(part,'type')==='page')return [null];
      if(type==='t')return [wrap(esc(part.textContent))];
      if(type==='br'||type==='cr')return ['<br>'];
      if(type==='tab')return ['&#160;&#160;&#160;&#160;'];
      if(type==='drawing')return [image(part)];
      if(type==='footnoteReference'){
        const note=notes.get(attr(part,'id'));
        return note?[`<sup data-studio-note="${esc(note)}">⁎</sup>`]:[];
      }
      return [];
    });
  }

  function paragraph(element){
    const props=child(element,'pPr');
    const styleId=val(props,'pStyle');
    const chain=styleChain(styleId);
    const name=val(chain.at(-1),'name')||styleId||'';
    const heading=name.match(/(?:heading|заголовок)\s*([1-6])/i)?.[1];
    const level=Number(val(props,'outlineLvl'));
    const tag=heading?`h${heading}`:Number.isInteger(level)&&level<6?`h${level+1}`:name.toLowerCase()==='title'?'h1':'p';
    const paragraphProperties=[...chain.map(style=>child(style,'pPr')),props];
    const paragraphCSS={};
    let leadingBreak=false;
    for(const property of paragraphProperties){
      const alignment=val(property,'jc');
      if(['left','right','center','both','justify'].includes(alignment))paragraphCSS['text-align']=alignment==='both'?'justify':alignment;
      const spacing=child(property,'spacing');
      if(attr(spacing,'after'))paragraphCSS['margin-bottom']=`${fit(Number(attr(spacing,'after'))/15,0,100)}px`;
      if(attr(spacing,'line')&&!['exact','atLeast'].includes(attr(spacing,'lineRule')))paragraphCSS['line-height']=String(fit(Number(attr(spacing,'line'))/240,.75,4));
      const indent=attr(child(property,'ind'),'firstLine');
      if(indent)paragraphCSS['text-indent']=`${fit(Number(indent)/15,0,180)}px`;
      if(child(property,'pageBreakBefore'))leadingBreak=on(child(property,'pageBreakBefore'));
    }
    const formatted=[];
    let value='';
    const push=items=>{
      for(const item of items){
        if(item===null){formatted.push(value,null);value='';}
        else value+=item;
      }
    };
    const inherited=chain.map(style=>child(style,'rPr'));
    for(const item of [...element.children]){
      if(item.localName==='r')push(run(item,inherited));
      else if(item.localName==='hyperlink'){
        const rel=relationship.get(attr(item,'id'));
        const href=attr(rel,'Target');
        const label=children(item,'r').flatMap(element=>run(element,inherited));
        if(/^https?:\/\//i.test(href||'')&&!label.includes(null))push([`<a href="${esc(href)}">${label.join('')}</a>`]);
        else push(label);
      }else if(['ins','smartTag','sdt'].includes(item.localName))push(descendants(item,'r').flatMap(element=>run(element,inherited)));
    }
    formatted.push(value);
    const block=formatted.filter((entry,index)=>entry||entry===null||formatted.length===1&&index===0)
      .map(entry=>entry===null?'<div data-studio-break></div>':`<${tag}${css(paragraphCSS)}>${entry}</${tag}>`).join('');
    const number=paragraphProperties.map(property=>child(property,'numPr')).filter(Boolean).at(-1);
    return {html:(leadingBreak?'<div data-studio-break></div>':'')+block,
      numberId:val(number,'numId'),level:fit(Number(val(number,'ilvl'))||0,0,8)};
  }

  function blocks(parent){
    const output=[],lists=[];
    const flush=()=>{while(lists.length)output.push(`</li></${lists.pop().tag}>`);};
    for(const element of [...parent.children]){
      if(element.localName==='p'){
        const {html,numberId,level}=paragraph(element);
        if(!numberId||numberId==='0'){flush();output.push(html);continue;}
        const {tag,start}=numberStyle(numberId,level);
        const current=lists[level];
        while(lists.length>level+1)output.push(`</li></${lists.pop().tag}>`);
        if(current&&current.id===numberId&&current.tag===tag)output.push('</li><li>');
        else{
          if(current)output.push(`</li></${lists.pop().tag}>`);
          const opening=`<${tag}${tag==='ol'&&start!==1?` start="${start}"`:''}>`;
          while(lists.length<=level){
            output.push(opening+'<li>');lists.push({tag,id:numberId});
            if(lists.length<=level)output.push('<p></p>');
          }
        }
        output.push(html);
      }else if(element.localName==='tbl'){
        flush();
        const rows=children(element,'tr').map(row=>`<tr>${children(row,'tc').map(cell=>{
          const span=fit(Number(val(child(cell,'tcPr'),'gridSpan'))||1,1,128);
          const tag=on(child(child(row,'trPr'),'tblHeader'))?'th':'td';
          return `<${tag}${span>1?` colspan="${span}"`:''}>${blocks(cell)||'<p></p>'}</${tag}>`;
        }).join('')}</tr>`);
        output.push(`<table><tbody>${rows.join('')}</tbody></table>`);
      }else if(element.localName==='sdt'){
        flush();const content=child(element,'sdtContent');if(content)output.push(blocks(content));
      }
    }
    flush();return output.join('');
  }
  return {title,html:blocks(body),layout:pageOptions(body)};
}
