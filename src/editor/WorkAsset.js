const referencePrefix='/__lit_work_asset__/';
const storagePrefix='/storage/v1/object/';

export function workAssetPath(value){
  const url=String(value||'');
  if(url.startsWith(referencePrefix))return url.slice(referencePrefix.length);
  const match=url.match(/^https?:\/\/[^/]+\/storage\/v1\/object\/(?:public|sign|authenticated)\/lit-work-assets\/([^?#]+)(?:[?#].*)?$/i);
  if(!match)return '';
  try{return decodeURIComponent(match[1]);}catch{return '';}
}

export function workAssetRef(path){return path?referencePrefix+path:'';}

export function workImageAttributes(value,{fallback=''}={}){
  const path=workAssetPath(value);
  return path?`data-work-asset="${attr(path)}"${fallback?` src="${attr(fallback)}"`:''}`:`src="${attr(value||fallback)}"`;
}

function attr(value){
  return String(value||'').replace(/[&<>"']/g,character=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
}

export function storageSignedUrl(root,value,bucket='lit-work-assets'){
  const path=String(value||'');
  if(!path.startsWith('/object/sign/'+bucket+'/')&&!path.startsWith(storagePrefix+'sign/'+bucket+'/')){
    throw new Error('Хранилище не вернуло ссылку на изображение');
  }
  return root+(path.startsWith(storagePrefix)?path:'/storage/v1'+path);
}

// One cache per signed-in account. URLs never enter the document or recovery data.
export function createWorkImageLoader(sign){
  let actor=null;
  const cache=new Map();
  function setActor(next){
    if(actor!==next){cache.clear();actor=next;}
  }
  function attach(root){
    for(const element of root.querySelectorAll('[data-work-asset]')){
      const path=element.dataset.workAsset;
      if(!path||!actor)continue;
      const currentActor=actor;
      if(!cache.has(path)||cache.get(path).expires<Date.now()){
        const request={expires:Date.now()+240_000};
        request.url=Promise.resolve().then(()=>sign(path,currentActor)).catch(error=>{
          request.expires=Date.now()+10_000;
          throw error;
        });
        cache.set(path,request);
      }
      cache.get(path).url.then(url=>{
        if(actor!==currentActor||!element.isConnected||
          element.dataset.workAsset!==path)return;
        delete element.dataset.workAssetError;
        if(element.getAttribute('src')!==url)element.src=url;
      }).catch(()=>{
        if(actor===currentActor&&element.isConnected&&
          element.dataset.workAsset===path){
          element.dataset.workAssetError='Изображение недоступно';
          element.alt=element.alt||'Изображение недоступно';
          if(!element.getAttribute('src'))element.dispatchEvent(new globalThis.Event('error'));
        }
      });
    }
  }
  return {setActor,attach};
}
