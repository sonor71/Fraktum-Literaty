import {rpc,signAdBanner} from '../cloud.js';

function availableSlots(page,section){
  const pageBox=page.getBoundingClientRect();
  const shell=page.closest('.content-shell').getBoundingClientRect();
  const slots=new Map();
  if(pageBox.left-shell.left>=180)slots.set('left',page);
  if(section!=='home'&&shell.right-pageBox.right>=180)slots.set('right',page);
  if(section==='home'){
    const sidebar=page.querySelector('[data-home-ad-panels]');
    if(sidebar?.getBoundingClientRect().width>=250){
      const anchors=sidebar.querySelectorAll('section');
      if(anchors[0])slots.set('home-recommendations',anchors[0]);
      if(anchors[1])slots.set('home-progress',anchors[1]);
    }
  }
  return slots;
}

export function mountAds(page,section,actor,initial){
  if(!page||!actor||section==='create')return ()=>{};
  const wide=window.matchMedia('(min-width: 1280px)');
  const cards=new Map(),seen=new Set();
  let stopped=false,request=0,layout='';
  function remove(placement){
    const card=cards.get(placement);
    if(!card)return;
    impressions.unobserve(card);
    card.remove();
    cards.delete(placement);
  }
  const record=(card,kind)=>void rpc('lit_ad_event',{
    p_id:card.dataset.campaign,p_section:section,p_placement:card.dataset.placement,p_kind:kind
  }).catch(()=>{});
  const impressions=new window.IntersectionObserver(entries=>{
    for(const entry of entries){
      if(!entry.isIntersecting||entry.intersectionRatio<0.5)continue;
      const card=entry.target;
      const key=card.dataset.campaign+'/'+card.dataset.placement;
      if(seen.has(key))continue;
      seen.add(key);
      record(card,'impression');
    }
  },{threshold:0.5});
  async function load(force=false){
    const slots=wide.matches?availableSlots(page,section):new Map();
    const next=[...slots.keys()].join(',');
    if(!force&&layout===next)return;
    layout=next;
    const generation=++request;
    for(const key of cards.keys())if(!slots.has(key))remove(key);
    if(!slots.size)return;
    try{
      const cached=initial;
      initial=null;
      const data=cached||await rpc('lit_ad_slots',{p_section:section});
      if(stopped||generation!==request)return;
      const eligible=new Map(data.filter(item=>slots.has(item.placement)).map(item=>[item.placement,item]));
      for(const [placement,card] of cards)if(eligible.get(placement)?.id!==card.dataset.campaign)remove(placement);
      await Promise.all([...eligible].map(async ([placement,item])=>{
        if(cards.has(placement))return;
        const destination=new URL(item.destination);
        if(destination.protocol!=='https:'||destination.username||destination.password)return;
        const url=await signAdBanner(item.image_path,actor);
        if(stopped||generation!==request)return;
        const card=document.createElement('aside');
        card.className='ad-placement ad-placement-'+placement;
        card.dataset.campaign=item.id;
        card.dataset.placement=placement;
        const label=document.createElement('small');
        label.textContent=['Реклама',item.advertiser,item.disclosure].filter(Boolean).join(' · ');
        const link=document.createElement('a');
        link.href=destination.href;link.target='_blank';link.rel='sponsored noopener noreferrer';
        link.addEventListener('click',()=>record(card,'click'));
        link.addEventListener('auxclick',event=>{if(event.button===1)record(card,'click');});
        const image=document.createElement('img');
        image.alt=item.title;image.loading='lazy';image.src=url;
        image.addEventListener('error',()=>{if(cards.get(placement)===card)remove(placement);},{once:true});
        link.append(image);card.append(label,link);
        const anchor=slots.get(placement);
        if(anchor===page)page.append(card);else anchor.after(card);
        cards.set(placement,card);
        impressions.observe(card);
      }));
    }catch{
      if(!stopped&&generation===request)for(const key of cards.keys())remove(key);
    }
  }
  const resized=new window.ResizeObserver(()=>void load());
  resized.observe(page);
  resized.observe(page.closest('.content-shell'));
  wide.addEventListener('change',loadOnLayout);
  function loadOnLayout(){void load();}
  const polling=setInterval(()=>void load(true),30000);
  void load();
  return ()=>{
    stopped=true;clearInterval(polling);resized.disconnect();impressions.disconnect();
    wide.removeEventListener('change',loadOnLayout);
    for(const key of cards.keys())remove(key);
  };
}
