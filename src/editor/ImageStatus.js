/** Visible failure UI without inline handlers (the production CSP forbids them). */
export function attachEditorImageStatus(root=document){
  root.querySelectorAll('.canvas-image-object img,.studio-inline-image,.canvas-media-card > img,.page-background-image').forEach(image=>{
    if(image.dataset.statusBound)return;image.dataset.statusBound='1';
    const holder=image.classList.contains('studio-inline-image')?null:image.closest('.canvas-image-object')||image.parentElement;
    const failed=()=>{
      image.hidden=true;
      if(!holder){image.hidden=false;image.alt=image.alt||'Изображение недоступно';return;}
      if(holder.querySelector(':scope > .media-load-error'))return;
      const message=document.createElement('span');message.className='media-load-error';message.setAttribute('role','status');
      message.textContent='Изображение недоступно. Загрузите его повторно.';holder.appendChild(message);
    };
    image.addEventListener('error',failed);
    image.addEventListener('load',()=>{image.hidden=false;holder?.querySelector(':scope > .media-load-error')?.remove();});
    if(!image.dataset.workAsset&&(!image.getAttribute('src')||(image.complete&&image.naturalWidth===0)))failed();
  });
}
