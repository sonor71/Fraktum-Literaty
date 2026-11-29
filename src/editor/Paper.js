export const paperSizes=Object.freeze({a4:[210,297],a5:[148,210],a6:[105,148],letter:[215.9,279.4]});

const finite=(value,fallback,min,max)=>Number.isFinite(Number(value))&&value!==''?Math.max(min,Math.min(max,Number(value))):fallback;
const shortText=value=>String(value||'').slice(0,180);

export function normalizePaper(values={}){
  const format=Object.hasOwn(paperSizes,values.format)?values.format:'custom';
  const orientation=values.orientation==='landscape'?'landscape':'portrait';
  const [width,height]=paperSizes[format]||[finite(values.width,190,50,1500),finite(values.height,270,50,1500)];
  return {
    format,orientation,width:orientation==='landscape'?Math.max(width,height):width,
    height:orientation==='landscape'?Math.min(width,height):height,
    header:shortText(values.header),footer:shortText(values.footer),
    number:['left','right','center','none'].includes(values.number)?values.number:'center'
  };
}

export function sheetMetrics(page={}){
  const paper=page.paper?normalizePaper(page.paper):null;
  const width=paper?.width||190,height=paper?.height||270;
  const overflow=finite(page.overflowRatio,1,1,10000);
  return {paper,width,height,overflow,ratio:width/(height*overflow)};
}

export function sheetCSS(page){
  const {ratio,overflow}=sheetMetrics(page);
  return `--sheet-ratio:${ratio};--sheet-overflow:${overflow}`;
}
