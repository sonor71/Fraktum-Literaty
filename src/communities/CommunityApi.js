import {rpc,guestRead,guestAsset,findProfileByUsername,getSession,uploadCommunityMedia,signCommunityMedia} from '../cloud.js';

const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const mediaMime={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','video/mp4':'mp4','video/webm':'webm'};

export function communityApi(actor){
  const slots=new WeakMap(),requests=new Map();
  if(!actor)return {
    actor:null,
    list:({format,query,category,offset})=>guestRead('clubs',{format,query,category,offset}),
    get:slug=>guestRead('club',{slug}),
    section:(id,section,data)=>guestRead('club-section',{...data,entry:data?.entry||data?.id,id,section}),
    wiki:(id,action,data)=>guestRead('wiki-'+action,{...data,id}),
    async images(root,cache){
      for(const image of root.querySelectorAll('[data-club-asset]')){
        if(image.getAttribute('src'))continue;
        const path=image.dataset.clubAsset;
        try{
          let asset=cache.get(path);
          if(!asset||asset.expires<=Date.now()){
            asset={expires:Date.now()+95000,promise:guestAsset('lit-community-media',path)};
            cache.set(path,asset);
          }
          const url=await asset.promise;
          if(image.isConnected)image.src=url;
        }catch{
          cache.delete(path);
          if(image.isConnected){image.hidden=true;image.parentElement?.querySelector('[data-club-asset-error]')?.removeAttribute('hidden');}
        }
      }
    }
  };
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
    list:({tab,query,category,sort,offset,format,ownership})=>rpc('lit_community_spaces',{
      p_tab:tab,p_query:query,p_category:category,p_sort:sort,p_offset:offset,p_format:format,p_ownership:ownership}),
    floodPass:(action,club,data={})=>rpc('lit_community_flood_pass',{p_action:action,p_club:club,p_data:data}),
    voice:(club,action,data={})=>rpc('lit_community_voice',{p_club:club,p_action:action,p_data:data}),
    wiki:(club,action,data={})=>rpc('lit_community_wiki',{p_club:club,p_action:action,p_data:data}),
    bot:(action,data={})=>rpc('lit_community_bot_portal',{p_action:action,p_data:data}),
    interaction:(channel,command,args,id)=>rpc('lit_community_bot_interaction',{p_channel:channel,p_command:command,p_args:args,p_id:id}),
    notices:(club,channel=null,mode=null)=>rpc('lit_community_notices',{p_club:club,p_channel:channel,p_mode:mode}),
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
