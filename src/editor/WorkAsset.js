const referencePrefix='/__lit_work_asset__/';
const storagePrefix='/storage/v1/object/';

export function workAssetPath(value){
  const url=String(value||'');
  if(url.startsWith(referencePrefix))return url.slice(referencePrefix.length);
  let path;
  try {
    const parsed=new URL(url);
    if(!['https:','http:'].includes(parsed.protocol))return '';
    path=parsed.pathname.match(/\/storage\/v1\/object\/(?:public|sign|authenticated)\/lit-work-assets\/(.+)$/)?.[1];
    return path?decodeURIComponent(path):'';
  }catch{return '';}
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
  const base=new URL(root);
  const scope=base.pathname.replace(/\/$/,'');
  const relative='/object/sign/'+bucket+'/';
  const full=storagePrefix+'sign/'+bucket+'/';
  const raw=String(value||'');
  let signed;
  if(raw.startsWith(relative))signed=new URL(scope+'/storage/v1'+raw,base.origin);
  else if(raw.startsWith(full))signed=new URL(scope+raw,base.origin);
  else if(raw.startsWith(scope+full))signed=new URL(raw,base.origin);
  else if(/^https?:\/\//i.test(raw))signed=new URL(raw);
  if(!signed||signed.origin!==base.origin||signed.username||signed.password||signed.hash||
    !signed.pathname.startsWith(scope+full)||signed.pathname.length===(scope+full).length){
    throw new Error('Хранилище не вернуло ссылку на изображение');
  }
  return signed.href;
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
