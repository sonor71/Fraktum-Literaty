import {sheetMetrics,sheetCSS} from '../editor/Paper.js';
import {workPages} from '../editor/MediaModel.js';
import {assetSource} from './PortableBackup.js';
import {cacheMedia} from './ExportMarkup.js';

export async function preparePrint(work,{render,finishComposition,loadImage}){
  document.getElementById('studio-print-area')?.dispatchEvent(new globalThis.Event('dispose'));
  const sheets=workPages(structuredClone(work));
  const area=document.createElement('section');
  area.id='studio-print-area';
  area.className='studio-print-area';
  const styles=document.createElement('style');
  const urls=new Map();
  const load=cacheMedia(loadImage);
  function dispose(){
    window.removeEventListener('afterprint',dispose);
    for(const url of urls.values())URL.revokeObjectURL(url);
    area.remove();
  }
  area.addEventListener('dispose',dispose,{once:true});
  window.addEventListener('afterprint',dispose,{once:true});
  try{
    const sizes=new Map();
    for(const [index,sheet] of sheets.entries()){
      const {width,height,overflow}=sheetMetrics(sheet);
      const physicalHeight=Math.round(height*overflow*1000)/1000;
      const key=`${width}:${physicalHeight}`;
      if(!sizes.has(key))sizes.set(key,`fraktum-sheet-${sizes.size+1}`);
      const name=sizes.get(key);
      const element=document.createElement('article');
      element.className='studio-print-sheet';
      element.style.cssText=`page:${name};width:${width}mm;height:${physicalHeight}mm;${sheetCSS(sheet)}`;
      element.innerHTML=render(sheet,index);
      for(const image of element.querySelectorAll('img')){
        const source=image.dataset.workAsset?assetSource({storagePath:image.dataset.workAsset}):assetSource(image.getAttribute('src'));
        if(!source){image.remove();continue;}
        if(!urls.has(source.key)){
          const {bytes,mime}=await load(source);
          urls.set(source.key,URL.createObjectURL(new globalThis.Blob([bytes],{type:mime})));
        }
        image.src=urls.get(source.key);image.removeAttribute('data-work-asset');
        await image.decode();
      }
      area.appendChild(element);
    }
    styles.textContent=`@page{margin:0}${[...sizes].map(([key,name])=>{
      const [width,height]=key.split(':');
      return `@page ${name}{size:${width}mm ${height}mm;margin:0}`;
    }).join('')}`;
    area.prepend(styles);
    document.body.append(area);
    await document.fonts.ready;
    finishComposition(area);
    return area;
  }catch(error){dispose();throw error;}
}
