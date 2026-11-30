import {eventMessageId} from './fraktum.js';

// A payload adapter for the documented subset of public Discord handler concepts.
export function adaptFraktumEvent(client,event){
  const {kind,body,club_id:club,channel_id:channel}=event;
  let sent=0;
  const reply=message=>client.send({club,channel,id:eventMessageId(event.id,'reply-'+client.botId+'-'+(++sent)),
    text:typeof message==='string'?message:message.content});
  if(kind==='INTERACTION_CREATE'){
    const values=String(body.args||'').trim();
    return {name:'interactionCreate',payload:{id:body.id,commandName:body.command,channelId:channel,guildId:club,
      user:{id:body.actor},isChatInputCommand:()=>true,options:{getString:name=>name==='query'?values:null},reply}};
  }
  if(kind==='MESSAGE_CREATE'){
    return {name:'messageCreate',payload:{id:body.id,author:{id:body.author_id||body.bot_id,bot:Boolean(body.bot_id)},
      content:body.text,channelId:channel,guildId:club,channel:{id:channel,send:reply},reply}};
  }
  return null;
}
