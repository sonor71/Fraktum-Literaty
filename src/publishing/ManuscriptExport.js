import {cacheMedia,markdownManuscript,plainManuscript,readableSheets} from './ExportMarkup.js';
import {createBackup} from './PortableBackup.js';
import {createDocx} from './WordExport.js';
import {createEpub} from './EpubExport.js';

const types={docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',epub:'application/epub+zip',
  fraktum:'application/zip',md:'text/markdown;charset=utf-8',txt:'text/plain;charset=utf-8'};

export async function exportManuscript(work,format,loadImage){
  const readImage=cacheMedia(loadImage);
  let output;
  if(format==='fraktum')output=await createBackup(work,readImage);
  else{
    const sheets=readableSheets(work);
    if(format==='docx')output=await createDocx(work,sheets,readImage);
    else if(format==='epub')output=await createEpub(work,sheets,readImage);
    else if(format==='md')output=markdownManuscript(sheets);
    else if(format==='txt')output=plainManuscript(sheets);
    else throw new Error('Выберите поддерживаемый формат');
  }
  const name=String(work.title||'Рукопись').replace(/[<>:"/\\|?*\u0000-\u001f]/g,'-').slice(0,100);
  return new File([output],`${name}.${format}`,{type:types[format]});
}
