import {rpc,findProfileByUsername,getSession,uploadCommunityMedia,signCommunityMedia} from '../cloud.js';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const mediaMime={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm'};

export function communityApi(actor){
  const slots=new WeakMap(),requests=new Map();
  async function member(club,action,target=null,data={}){
    const key=JSON.stringify([club,action,target,data]);
    const operation=requests.get(key)||crypto.randomUUID();
    requests.set(key,operation);
    try{
      const result=await rpc('lit_community_member_change',{p_id:club,p_action:action,p_target:target,p_data:{...data,operation}});
      requests.delete(key);
      return result;
    }catch(error){
      if(error.status>=400&&error.status<500)requests.delete(key);
      if(requests.size>50)requests.delete(requests.keys().next().value);
      throw error;
    }
  }
  const ensureActor=()=>{if(getSession()?.user?.id!==actor)throw new Error('Учётная запись изменилась');};
  return {
    actor,member,
    list:({tab,query,category,sort,offset})=>rpc('lit_community_list',{p_tab:tab,p_query:query,p_category:category,p_sort:sort,p_offset:offset}),
    get:address=>rpc('lit_community_get',{p_address:address}),
    save:(id,data)=>rpc('lit_community_save',{p_id:id,p_data:data}),
    roster:(id,view,{query='',role='',offset=0}={})=>rpc('lit_community_roster',{p_id:id,p_view:view,p_query:query,p_role:role,p_offset:offset}),
    section:(club,section,data={})=>rpc('lit_community_section',{p_club:club,p_section:section,p_data:data}),
    activity:(club,section,action,data)=>rpc('lit_community_activity',{p_club:club,p_section:section,p_action:action,p_data:data}),
    search:findProfileByUsername,
    ownStudio:async()=>((await rpc('lit_list_collaboration'))||[]).filter(item=>item.role==='owner'),
    async upload(club,file,imageOnly=false){
      ensureActor();
      if(!UUID.test(club))throw new Error('Некорректный адрес файла');
      if(!mediaMime[file.type]||!file.size||file.size>25_000_000||imageOnly&&!file.type.startsWith('image/')){
        throw new Error('Выберите поддерживаемый файл до 25 МБ');
      }
      const cached=slots.get(file);
      if(cached?.club===club)return cached.path;
      const path=`${actor}/${club}/${crypto.randomUUID()}.${mediaMime[file.type]}`;
      await rpc('lit_community_reserve_asset',{p_path:path});
      await uploadCommunityMedia(path,file,actor);
      ensureActor();
      slots.set(file,{club,path});
      return path;
    },
    async images(root,cache){
      if(!root)return;
      await Promise.all([...root.querySelectorAll('[data-club-asset]')].map(async element=>{
        if(element.getAttribute('src'))return;
        const path=element.dataset.clubAsset;
        try{
          let packet=cache.get(path);
          if(!packet||packet.expires<=Date.now()){
            packet={expires:Date.now()+95_000,promise:signCommunityMedia(path,actor)};
            cache.set(path,packet);
          }
          const url=await packet.promise;
          if(element.isConnected&&getSession()?.user?.id===actor)element.src=url;
        }catch{
          cache.delete(path);
          if(element.isConnected){element.hidden=true;element.parentElement?.querySelector('[data-club-asset-error]')?.removeAttribute('hidden');}
        }
      }));
    }
  };
}
