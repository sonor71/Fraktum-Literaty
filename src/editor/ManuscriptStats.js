import {workPages} from './MediaModel.js';

const metricsCache=new WeakMap();
export const wordsIn=text=>(String(text||'').match(/[\p{L}\p{N}]+(?:['’\-‑][\p{L}\p{N}]+)*/gu)||[]).length;

function paragraphCount(node){
  if(!node)return 0;
  if(['paragraph','heading','codeBlock'].includes(node.type))return node.content?.length?1:0;
  return (node.content||[]).reduce((total,child)=>total+paragraphCount(child),0);
}

function textMetrics(object,textOf){
  const text=textOf(object);
  const cached=metricsCache.get(object);
  if(cached?.text===text)return cached;
  let chars=0,withoutSpaces=0;
  for(const char of text){chars++;if(!/\s/u.test(char))withoutSpaces++;}
  const paragraphs=object.textDocument?.version===1?paragraphCount(object.textDocument.doc):text.split(/\n+/).filter(Boolean).length;
  const result={text,chars,withoutSpaces,paragraphs,words:wordsIn(text)};
  metricsCache.set(object,result);
  return result;
}

export function pageWordCount(page,textOf){
  return (page?.canvas?.objects||[]).reduce((total,object)=>object.type==='text'?total+textMetrics(object,textOf).words:total,0);
}

export function manuscriptStats(work,textOf){
  const pages=workPages(work);
  const totals={words:0,chars:0,withoutSpaces:0,paragraphs:0,pages:pages.length};
  const chapters=new Map();
  let priorText=false;
  for(const page of pages){
    if(page.type&&page.type!=='content')continue;
    let pageText=false,words=0;
    for(const object of page.canvas.objects){
      if(object.type!=='text')continue;
      const count=textMetrics(object,textOf);
      if(!count.text)continue;
      totals.chars+=count.chars+(pageText?1:priorText?2:0);
      totals.withoutSpaces+=count.withoutSpaces;
      totals.paragraphs+=count.paragraphs;
      totals.words+=count.words;words+=count.words;
      pageText=true;priorText=true;
    }
    if(page.chapter?.id)chapters.set(page.chapter.id,(chapters.get(page.chapter.id)||0)+words);
  }
  const speed=Math.max(50,Math.min(1500,Number(work.writingStats?.speed)||200));
  const goal=Math.max(0,Number(work.writingStats?.goal)||0);
  const chapterWords=[...chapters.values()].reduce((total,value)=>total+value,0);
  return {...totals,chapters:chapters.size,averageChapter:chapters.size?Math.round(chapterWords/chapters.size):0,
    minutes:Math.ceil(totals.words/speed),speed,goal};
}

export function recordWritingDelta(work,before,after,textOf,now=new Date()){
  const delta=pageWordCount(after,textOf)-pageWordCount(before,textOf);
  if(!delta)return;
  const day=[now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
  const stats=work.writingStats||{};
  const days={...stats.days};
  const entry={...days[day]};
  entry[work.editorMode]=(entry[work.editorMode]||0)+delta;
  days[day]=entry;
  work.writingStats={...stats,days};
}
