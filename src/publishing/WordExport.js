import {AlignmentType,Document,ExternalHyperlink,Footer,FootnoteReferenceRun,Header,HeadingLevel,ImageRun,LevelFormat,
  Packer,PageBreak,Paragraph,SectionType,Table,TableCell,TableRow,TextRun,TextWrappingSide,TextWrappingType,WidthType} from 'docx';
import {sheetMetrics} from '../editor/Paper.js';
import {assetSource} from './PortableBackup.js';
import {inlineSource} from './ExportMarkup.js';

const twips=mm=>Math.round(mm*1440/25.4);
const pixels=mm=>Math.round(mm*96/25.4);
const imageTypes={'image/jpeg':'jpg','image/png':'png','image/gif':'gif'};
const alignments={left:AlignmentType.LEFT,center:AlignmentType.CENTER,right:AlignmentType.RIGHT,justify:AlignmentType.JUSTIFIED};
const headings=[null,HeadingLevel.HEADING_1,HeadingLevel.HEADING_2,HeadingLevel.HEADING_3,HeadingLevel.HEADING_4,HeadingLevel.HEADING_5,HeadingLevel.HEADING_6];
const hex=value=>{
  const text=String(value||'');
  if(/^#[0-9a-f]{6}$/i.test(text))return text.slice(1);
  const rgb=text.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  return rgb?rgb.slice(1).map(channel=>Number(channel).toString(16).padStart(2,'0')).join(''):undefined;
};
const size=value=>Number.isFinite(parseFloat(value))?Math.max(10,Math.min(144,Math.round(parseFloat(value)*1.5))):undefined;

async function imageBytes(source,readImage){
  const {bytes,mime}=await readImage(source);
  if(imageTypes[mime])return {data:bytes,type:imageTypes[mime]};
  if(mime!=='image/webp')throw new Error('Формат иллюстрации нельзя сохранить в DOCX');
  const bitmap=await globalThis.createImageBitmap(new globalThis.Blob([bytes],{type:mime}));
  try{
    const canvas=document.createElement('canvas');canvas.width=bitmap.width;canvas.height=bitmap.height;
    canvas.getContext('2d').drawImage(bitmap,0,0);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!blob)throw new Error('Не удалось преобразовать иллюстрацию WebP');
    return {data:new Uint8Array(await blob.arrayBuffer()),type:'png'};
  }finally{bitmap.close();}
}

export async function createDocx(work,sheets,readImage){
  const numbering=[];
  async function inline(nodes,inherited){
    const runs=[];
    for(const node of nodes){
      if(node.nodeType===3){if(node.textContent)runs.push(new TextRun({...inherited,text:node.textContent}));continue;}
      const name=node.tagName;
      if(!name)continue;
      if(name==='BR'){runs.push(new TextRun({break:1}));continue;}
      if(name==='IMG'){
        const source=inlineSource(node);
        if(source)runs.push(new ImageRun({...await imageBytes(source,readImage),transformation:{width:120,height:90},
          altText:{name:'Иллюстрация',title:node.alt||'Иллюстрация',description:node.alt||''}}));
        continue;
      }
      if(name==='SUP'&&node.dataset.studioNote){
        runs.push(new FootnoteReferenceRun({children:[new Paragraph(node.dataset.studioNote)]}));continue;
      }
      const font=node.style.fontFamily||node.getAttribute('face');
      const color=hex(node.style.color||node.getAttribute('color'));
      const fontSize=size(node.dataset.studioSize||node.style.fontSize);
      const background=hex(node.style.backgroundColor);
      const style={...inherited,...(font?{font:font.split(',')[0].replace(/['"]/g,'')}:{}),
        ...(fontSize?{size:fontSize}:{}),...(color?{color}:{}),...(background?{shading:{fill:background}}:{}),
        ...(['STRONG','B'].includes(name)||node.style.fontWeight==='bold'?{bold:true}:{}),
        ...(['EM','I'].includes(name)||node.style.fontStyle==='italic'?{italics:true}:{}),
        ...(name==='U'||node.style.textDecoration.includes('underline')?{underline:{}}:{}),
        ...(['S','STRIKE','DEL'].includes(name)?{strike:true}:{})};
      const children=await inline(node.childNodes,style);
      const href=node.getAttribute('href');
      if(name==='A'&&/^https?:\/\//i.test(href||''))runs.push(new ExternalHyperlink({link:href,children}));
      else runs.push(...children);
    }
    return runs;
  }

  async function paragraph(node,base,options={}){
    const name=node.tagName||'';
    const style=node.style||{};
    const children=await inline(node.childNodes,{...base,...(style.fontFamily?{font:style.fontFamily}:{}),
      ...(size(style.fontSize)?{size:size(style.fontSize)}:{}),...(hex(style.color)?{color:hex(style.color)}:{})});
    const line=Number(style.lineHeight);
    const spacing={...(line?{line:Math.round(line*240)}:{}),
      ...(style.marginBottom?.endsWith('px')?{after:Math.round(parseFloat(style.marginBottom)*15)}:{})};
    return new Paragraph({children,heading:/^H[1-6]$/.test(name)?headings[Number(name[1])]:undefined,
      alignment:alignments[style.textAlign]||alignments[base.alignment],spacing,
      ...(style.textIndent?.endsWith('px')?{indent:{firstLine:Math.round(parseFloat(style.textIndent)*15)}}:{}),...options});
  }

  async function list(node,base,depth){
    const level=Math.min(depth,8);
    const reference=`studio-list-${numbering.length+1}`;
    const ordered=node.tagName==='OL';
    numbering.push({reference,levels:[{level,format:ordered?LevelFormat.DECIMAL:LevelFormat.BULLET,
      text:ordered?`%${level+1}.`:'•',start:Number(node.getAttribute('start'))||1,
      style:{paragraph:{indent:{left:480*(level+1),hanging:240}}}}]});
    const result=[];
    for(const item of [...node.children]){
      const parts=[...item.childNodes];
      const first=parts.find(part=>part.nodeType===1&&part.tagName==='P');
      if(first)result.push(await paragraph(first,base,{numbering:{reference,level}}));
      else{
        const text=parts.filter(part=>!['UL','OL','TABLE'].includes(part.tagName));
        result.push(await paragraph({childNodes:text},base,{numbering:{reference,level}}));
      }
      for(const part of parts){
        if(part===first)continue;
        if(['UL','OL'].includes(part.tagName))result.push(...await list(part,base,depth+1));
        else if(first&&part.nodeType===1)result.push(...await blocks([part],base));
      }
    }
    return result;
  }

  async function table(node,base){
    const rows=[];
    for(const row of [...node.querySelectorAll(':scope > tr,:scope > tbody > tr,:scope > thead > tr,:scope > tfoot > tr')]){
      const cells=[];
      for(const cell of [...row.cells]){
        const children=await blocks(cell.childNodes,base);
        cells.push(new TableCell({children:children.length?children:[new Paragraph('')],columnSpan:cell.colSpan,rowSpan:cell.rowSpan}));
      }
      if(cells.length)rows.push(new TableRow({children:cells,tableHeader:[...row.cells].every(cell=>cell.tagName==='TH')}));
    }
    return rows.length?new Table({rows,width:{size:100,type:WidthType.PERCENTAGE}}):null;
  }

  async function blocks(nodes,base){
    const result=[];
    for(const node of nodes){
      const name=node.tagName;
      if(node.nodeType===3){if(node.textContent.trim())result.push(new Paragraph({children:[new TextRun({...base,text:node.textContent})]}));}
      else if(name==='TABLE'){const grid=await table(node,base);if(grid)result.push(grid);}
      else if(['UL','OL'].includes(name))result.push(...await list(node,base,0));
      else if(name==='BLOCKQUOTE')result.push(...await blocks(node.childNodes,{...base,italics:true}));
      else if(name==='DIV'&&node.hasAttribute('data-studio-break'))result.push(new Paragraph({children:[new PageBreak()]}));
      else if(name==='HR')result.push(new Paragraph({border:{bottom:{color:'777777',size:4,style:'single'}}}));
      else result.push(await paragraph(node,base));
    }
    return result;
  }

  async function floating(figure,metrics,background=false){
    const {width,height}=metrics;
    const unitX=width/760,unitY=height/1080;
    const image=background?{x:0,y:0,w:760,h:1080,z:0,alt:'Фон листа'}:figure;
    const offset=(value,unit)=>Math.round((Number(value)||0)*unit*36000);
    const wrapped=!background&&image.wrapMode!=='none'&&image.stack!=='above'&&image.stack!=='behind';
    return new Paragraph({spacing:{before:0,after:0,line:20},children:[new ImageRun({
      ...await imageBytes(assetSource(figure),readImage),
      transformation:{width:Math.max(1,pixels((Number(image.w)||280)*unitX)),height:Math.max(1,pixels((Number(image.h)||220)*unitY)),
        rotation:((Number(image.rotation)||0)+360)%360},
      floating:{horizontalPosition:{relative:'page',offset:offset(image.x,unitX)},verticalPosition:{relative:'page',offset:offset(image.y,unitY)},
        behindDocument:background||image.stack==='behind',allowOverlap:true,zIndex:Math.round(Number(image.z)||0),
        wrap:{type:wrapped?TextWrappingType.SQUARE:TextWrappingType.NONE,side:TextWrappingSide.BOTH_SIDES}},
      altText:{name:image.alt||'Иллюстрация',title:image.caption||image.alt||'Иллюстрация',description:image.alt||''}
    })]});
  }

  const sections=[];
  for(const [index,{page,blocks:items}] of sheets.entries()){
    const metrics=sheetMetrics(page),body=page.canvas.objects.find(item=>item.role==='body');
    const children=[];
    if(assetSource(page.canvas.background))children.push(await floating(page.canvas.background,metrics,true));
    for(const item of items){
      if(item.image){
        children.push(await floating(item.image,metrics));
        if(item.image.caption)children.push(new Paragraph(item.image.caption));
      }else children.push(...await blocks(item.root.childNodes,{font:item.style.fontFamily||'Georgia',size:size(item.style.fontSize||18),alignment:item.style.align}));
    }
    const footer=[metrics.paper?.footer,metrics.paper?.number!=='none'&&page.type!=='cover'?String(index+1):''].filter(Boolean);
    sections.push({
      children:children.length?children:[new Paragraph('')],
      ...(metrics.paper?.header?{headers:{default:new Header({children:[new Paragraph({text:metrics.paper.header,alignment:AlignmentType.CENTER})]})}}:{}),
      footers:{default:new Footer({children:footer.length?footer.map(text=>new Paragraph({text,alignment:alignments[metrics.paper?.number]||AlignmentType.CENTER})):[new Paragraph('')]})},
      properties:{type:SectionType.NEXT_PAGE,page:{size:{width:twips(metrics.width),height:twips(metrics.height*metrics.overflow)},
        margin:{left:twips(metrics.width*(body?.x??72)/760),right:twips(metrics.width*(body?Math.max(0,760-body.x-body.w):72)/760),
          top:twips(metrics.height*(body?.y??72)/1080),bottom:twips(metrics.height*(body?Math.max(0,1080-body.y-body.h):72)/1080)}}}
    });
  }
  const doc=new Document({creator:work.author||'',title:work.title||'Без названия',description:work.summary||'',numbering:{config:numbering},sections});
  return Packer.toBlob(doc);
}
