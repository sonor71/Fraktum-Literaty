import {AccessToken, RoomServiceClient, TrackSource} from 'livekit-server-sdk';

export function livekitMedia({url,publicUrl,key,secret}){
  const api=new RoomServiceClient(url,key,secret,{requestTimeout:5});
  const roomName=room=>'literary-'+room;
  return {
    publicUrl,
    async prepare(room){
      // An existing LiveKit room keeps its active participants and configured limit.
      if((await api.listRooms([roomName(room)])).length)return;
      await api.createRoom({name:roomName(room),maxParticipants:10,emptyTimeout:90,departureTimeout:35});
    },
    async ticket(seat){
      const token=new AccessToken(key,secret,{identity:seat.seat,name:seat.name,ttl:'45s'});
      token.addGrant({roomJoin:true,room:roomName(seat.room),canPublish:true,canSubscribe:true,
        canPublishData:false,canUpdateOwnMetadata:true,canPublishSources:[TrackSource.MICROPHONE,TrackSource.CAMERA,TrackSource.SCREEN_SHARE]});
      return token.toJwt();
    },
    async rooms(){
      return new Set((await api.listRooms()).map(room=>room.name).filter(name=>name.startsWith('literary-'))
        .map(name=>name.slice('literary-'.length)));
    },
    async participants(room){return new Set((await api.listParticipants(roomName(room))).map(person=>person.identity));},
    async remove(room,seat){await api.removeParticipant(roomName(room),seat);}
  };
}

export class VoiceService {
  constructor({store,media}){Object.assign(this,{store,media});}

  async join(scope,target,actor){
    const seat=await this.store.reserve(scope,target,actor);
    await this.media.prepare(seat.room);
    return {url:this.media.publicUrl,token:await this.media.ticket(seat),seat:seat.seat};
  }

  async leave(seat,actor){
    const entry=(await this.store.roster()).find(row=>row.id===seat&&row.actor===actor);
    if(!entry)return;
    const rooms=await this.media.rooms();
    if(rooms.has(entry.room)&&(await this.media.participants(entry.room)).has(seat)){
      await this.media.remove(entry.room,seat);
    }
    // Leave the reservation to the reconciler for longer than the join ticket.
    // This also accounts for a client that disconnected during negotiation.
  }

  async reconcile(){
    const rows=await this.store.roster();
    const rooms=await this.media.rooms();
    const byRoom=new Map();
    for(const seat of rows){
      const members=byRoom.get(seat.room)||[];
      members.push(seat);
      byRoom.set(seat.room,members);
    }
    for(const room of rooms)if(!byRoom.has(room))byRoom.set(room,[]);
    const outcomes=await Promise.allSettled([...byRoom].map(async([room,seats])=>{
      const active=rooms.has(room)?await this.media.participants(room):new Set();
      for(const seat of seats){
        if(!active.delete(seat.id)){
          if(seat.stale)await this.store.release(seat.id,null,seat.retry_at);
          continue;
        }
        if(seat.eligible&&await this.store.refresh(seat.id))continue;
        await this.media.remove(room,seat.id);
      }
      for(const identity of active){
        if(!await this.store.refresh(identity))await this.media.remove(room,identity);
      }
    }));
    if(outcomes.some(result=>result.status==='rejected'))throw new Error('Some voice rooms could not be reconciled');
  }
}
