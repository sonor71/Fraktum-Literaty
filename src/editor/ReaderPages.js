/**
 * The reserved sheet sizes keep the scroll position stable while nearby
 * compositions are mounted. Signed image requests only start after mounting.
 */
export function mountReaderPages(root,pages,{render,onMount}){
  const slots=[...root.querySelectorAll('[data-reader-page]')];
  if(!slots.length)return ()=>{};
  function mount(slot){
    const index=Number(slot.dataset.readerPage);
    const page=pages[index];
    if(!page||slot.firstElementChild)return;
    slot.innerHTML=render(page,index);
    onMount(slot);
  }
  const observer=new globalThis.IntersectionObserver(entries=>{
    const selection=globalThis.getSelection();
    for(const {target,isIntersecting} of entries){
      if(isIntersecting){mount(target);continue;}
      if(target.contains(document.activeElement)||target.contains(selection?.anchorNode)||target.contains(selection?.focusNode))continue;
      target.replaceChildren();
    }
  },{rootMargin:'1000px 0px',root:getComputedStyle(root).overflowY==='auto'?root:null});
  slots.forEach(slot=>observer.observe(slot));
  mount(slots[0]);
  return ()=>observer.disconnect();
}
