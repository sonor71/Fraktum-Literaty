import {Room, RoomEvent, Track} from 'livekit-client';

const q=(root,selector)=>root.querySelector(selector);
const button=(root,action)=>q(root,`[data-call-action="${action}"]`);
const mediaOptions={echoCancellation:true,noiseSuppression:true,autoGainControl:true};

export class GroupCall {
  constructor({endpoint,token,report}){
    Object.assign(this,{endpoint,token,report});
    this.generation=0;
    this.mode='window';
    this.incoming=true;
    this.master=1;
    this.tiles=new Map();
    this.volumes=new Map();
    this.processing={...mediaOptions};
  }

  get active(){return Boolean(this.room);}

  async request(path,body){
    const token=await this.token();
    if(!token)throw new Error('Войдите в аккаунт');
    const response=await fetch(this.endpoint+'/v1/voice/'+path,{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
      body:JSON.stringify(body),signal:AbortSignal.timeout(10000),redirect:'error'});
    const data=await response.json();
    if(!response.ok)throw new Error(data.error||'Не удалось подключиться к комнате');
    return data;
  }

  async join(scope,id,title,mode){
    if(this.active)throw new Error('Сначала покиньте текущий звонок');
    if(!this.endpoint)throw new Error('Сервис групповых звонков не настроен');
    const call=++this.generation;
    this.mode='window';
    this.incoming=true;
    this.volumes.clear();
    this.processing={...mediaOptions};
    this.room=new Room({adaptiveStream:true,dynacast:true,audioCaptureDefaults:this.processing});
    const room=this.room;
    this.open(title);
    const status=value=>{if(this.room===room){q(this.box,'[data-call-status]').textContent=value;this.sync();}};
    this.bind(room,status);
    try{
      const ticket=await this.request('join',{scope,id});
      if(call!==this.generation)return;
      this.seat=ticket.seat;
      await room.connect(ticket.url,ticket.token);
      if(call!==this.generation)return;
      status('Подключено');
      this.levels=setInterval(()=>{
        for(const participant of [room.localParticipant,...room.remoteParticipants.values()]){
          const tile=this.tiles.get(participant.identity);
          if(tile)q(tile.node,'meter').value=participant.audioLevel;
        }
      },250);
      try{
        await room.localParticipant.setMicrophoneEnabled(true,this.processing);
        if(mode==='video'&&call===this.generation)await room.localParticipant.setCameraEnabled(true);
      }catch{this.notice('Камера или микрофон недоступны. Можно остаться в звонке и включить устройства позже.');}
    }catch(error){
      if(call===this.generation){await this.close();throw error;}
    }
  }

  open(title){
    const panel=document.createElement('section');
    panel.className='group-call';
    panel.dataset.mode=this.mode;
    panel.setAttribute('aria-label','Звонок');
    panel.innerHTML=`
      <header class="group-call-head"><div><h2></h2><p data-call-status role="status">Соединение…</p></div>
      <button type="button" data-call-action="mini">Свернуть</button>
      <button type="button" data-call-action="full">Развернуть</button>
      <button type="button" data-call-action="leave">Покинуть</button></header>
      <div class="group-call-people" aria-label="Участники звонка"></div>
      <p data-call-notice role="status"></p><div class="group-call-controls">
      <button type="button" data-call-action="mic">Микрофон</button><button type="button" data-call-action="audio">Входящий звук</button>
      <button type="button" data-call-action="camera">Камера</button>
      ${navigator.mediaDevices?.getDisplayMedia?'<button type="button" data-call-action="screen">Экран</button>':''}
      <button type="button" data-call-action="settings" aria-expanded="false">Настройки</button></div>
      <form class="group-call-settings" hidden>
      <label>Общая громкость<input name="master" type="range" min="0" max="1" step=".05" value="${this.master}"></label>
      <div data-call-devices></div>
      <div class="group-call-controls">
      <label><input type="checkbox" name="noiseSuppression" checked> Шумоподавление</label>
      <label><input type="checkbox" name="echoCancellation" checked> Подавление эха</label>
      <label><input type="checkbox" name="autoGainControl" checked> Авторегулировка усиления</label></div>
      <button type="button" data-call-action="test">Проверить микрофон</button>
      <meter aria-label="Уровень микрофона" min="0" max="1" value="0"></meter></form>`;
    q(panel,'h2').textContent=title;
    panel.addEventListener('click',event=>{const action=event.target.closest('[data-call-action]');if(action)void this.action(action);});
    panel.addEventListener('input',event=>{
      const control=event.target;
      if(control.name==='master'){this.master=Number(control.value);this.sound();}
      if(control.name==='volume'){this.volumes.set(control.dataset.identity,Number(control.value));this.sound();}
    });
    panel.addEventListener('change',event=>{void this.deviceChange(event.target).catch(()=>this.notice('Не удалось изменить настройку устройства.'));});
    panel.addEventListener('submit',event=>event.preventDefault());
    document.body.append(panel);
    this.box=panel;
  }

  bind(room,status){
    const change=()=>{if(this.room===room)this.sync();};
    for(const event of [RoomEvent.Connected,RoomEvent.ParticipantConnected,RoomEvent.ParticipantDisconnected,RoomEvent.TrackSubscribed,
      RoomEvent.TrackUnsubscribed,RoomEvent.TrackMuted,RoomEvent.TrackUnmuted,RoomEvent.TrackPublished,RoomEvent.TrackUnpublished,
      RoomEvent.LocalTrackPublished,RoomEvent.LocalTrackUnpublished,RoomEvent.ActiveSpeakersChanged,RoomEvent.ParticipantAttributesChanged])room.on(event,change);
    room.on(RoomEvent.Reconnecting,()=>status('Переподключение…'));
    room.on(RoomEvent.Reconnected,()=>status('Подключено'));
    room.on(RoomEvent.Disconnected,()=>{
      if(this.room===room){this.report('Соединение потеряно или доступ отозван.');void this.close();}
    });
  }

  notice(value){const node=this.box&&q(this.box,'[data-call-notice]');if(node)node.textContent=value;}

  async action(control){
    const room=this.room;
    if(!room)return;
    const action=control.dataset.callAction;
    const local=room.localParticipant;
    if(action==='leave'){await this.close();return;}
    if(action==='mini'||action==='full'){
      this.mode=this.mode===action?'window':action;
      this.box.dataset.mode=this.mode;
      button(this.box,'mini').textContent=this.mode==='mini'?'Открыть':'Свернуть';
      button(this.box,'full').textContent=this.mode==='full'?'В окно':'Развернуть';
      if(this.mode==='mini')this.stopTest();
      return;
    }
    if(action==='focus'){
      const tile=control.closest('.group-call-tile');
      const current=this.box.classList.contains('has-focus')&&tile.classList.contains('focused');
      this.box.querySelector('.focused')?.classList.remove('focused');
      this.box.classList.toggle('has-focus',!current);
      tile.classList.toggle('focused',!current);
      return;
    }
    control.disabled=true;
    try{
      if(action==='mic')await local.setMicrophoneEnabled(!local.isMicrophoneEnabled,this.processing);
      if(action==='camera')await local.setCameraEnabled(!local.isCameraEnabled);
      if(action==='screen')await local.setScreenShareEnabled(!local.isScreenShareEnabled,{audio:false});
      if(action==='audio'){
        this.incoming=!this.incoming;
        this.sound();
        await local.setAttributes({'literary.listen':this.incoming?'1':'0'});
        if(this.incoming)await room.startAudio();
      }
      if(action==='settings'){
        const form=q(this.box,'form');form.hidden=!form.hidden;control.setAttribute('aria-expanded',String(!form.hidden));
        if(form.hidden)this.stopTest();else await this.loadDevices();
      }
      if(action==='test'){
        if(this.test){this.stopTest();control.textContent='Проверить микрофон';}
        else {await this.startTest();if(this.test)control.textContent='Завершить проверку';}
      }
      this.notice('');
    }catch{
      this.notice(action==='audio'?'Браузер ограничил воспроизведение звука. Повторите действие.':'Не удалось выполнить действие. Проверьте разрешения и устройства.');
    }finally{
      control.disabled=false;
      if(this.room===room)this.sync();
    }
  }

  sync(){
    if(!this.box||!this.room)return;
    const {room}=this;
    const people=[room.localParticipant,...room.remoteParticipants.values()].filter(person=>person.identity);
    const missing=new Set(this.tiles.keys());
    for(const person of people){
      missing.delete(person.identity);
      const local=person===room.localParticipant;
      let tile=this.tiles.get(person.identity);
      if(!tile){
        const node=document.createElement('article');
        node.className='group-call-tile';
        node.innerHTML=`<div data-call-media></div><div class="group-call-person"><b></b><small></small></div>
          <meter aria-label="Входящий сигнал" min="0" max="1" value="0"></meter>
          <button type="button" data-call-action="focus">В фокус</button>
          ${local?'':'<label>Громкость<input name="volume" type="range" min="0" max="1" step=".05" value="1"></label>'}`;
        tile={node,tracks:new Map()};this.tiles.set(person.identity,tile);
        const input=q(node,'input');if(input)input.dataset.identity=person.identity;
        q(this.box,'.group-call-people').append(node);
      }
      q(tile.node,'b').textContent=(person.name||'Участник')+(local?' · Вы':'');
      q(tile.node,'small').textContent=[
        person.isMicrophoneEnabled?'Микрофон включён':'Микрофон выключен',
        (local?!this.incoming:person.attributes['literary.listen']==='0')?'Входящий звук отключён':'',person.isCameraEnabled?'Камера включена':'Камера выключена',
        person.isScreenShareEnabled?'Экран':'',person.isSpeaking?'Говорит':''].filter(Boolean).join(' · ');
      q(tile.node,'meter').value=person.audioLevel;
      tile.node.classList.toggle('speaking',person.isSpeaking);
      const audio=person.getTrackPublication(Track.Source.Microphone);
      const camera=person.getTrackPublication(person.isScreenShareEnabled?Track.Source.ScreenShare:Track.Source.Camera);
      this.updateTrack(tile,'video',camera?.isMuted?null:camera?.track,true);
      this.updateTrack(tile,'audio',local?null:audio?.track,false);
    }
    for(const identity of missing){
      const tile=this.tiles.get(identity);
      if(tile.node.classList.contains('focused'))this.box.classList.remove('has-focus');
      for(const entry of tile.tracks.values())entry.track.detach(entry.element);
      tile.node.remove();this.tiles.delete(identity);
    }
    for(const [name,value] of Object.entries({mic:room.localParticipant.isMicrophoneEnabled,audio:this.incoming,
      camera:room.localParticipant.isCameraEnabled,screen:room.localParticipant.isScreenShareEnabled})){
      button(this.box,name)?.setAttribute('aria-pressed',String(value));
    }
    this.sound();
  }

  updateTrack(tile,kind,track,muted){
    const current=tile.tracks.get(kind);
    if(track===current?.track)return;
    if(current){current.track.detach(current.element);current.element.remove();tile.tracks.delete(kind);}
    if(!track)return;
    const element=document.createElement(kind);
    element.autoplay=true;element.playsInline=true;element.muted=muted;
    track.attach(element);
    q(tile.node,'[data-call-media]').append(element);
    tile.tracks.set(kind,{track,element});
  }

  sound(){
    for(const person of this.room?.remoteParticipants.values()||[]){
      const volume=this.incoming?this.master*(this.volumes.get(person.identity)??1):0;
      person.setVolume(volume);
      const element=this.tiles.get(person.identity)?.tracks.get('audio')?.element;
      if(element){element.volume=volume;element.muted=!this.incoming;}
    }
  }

  async loadDevices(){
    const room=this.room;
    const devices=await navigator.mediaDevices.enumerateDevices();
    if(this.room!==room)return;
    const root=q(this.box,'[data-call-devices]');
    root.replaceChildren();
    for(const [kind,text] of [['audioinput','Микрофон'],['videoinput','Камера'],['audiooutput','Устройство вывода']]){
      if(kind==='audiooutput'&&!('setSinkId' in globalThis.HTMLMediaElement.prototype))continue;
      const matching=devices.filter(item=>item.kind===kind&&item.deviceId);
      if(!matching.length)continue;
      const label=document.createElement('label');
      label.textContent=text;
      const select=document.createElement('select');select.name=kind;
      for(const item of matching)select.add(new globalThis.Option(item.label||text,item.deviceId));
      select.value=room.getActiveDevice(kind)||matching[0].deviceId;
      label.append(select);root.append(label);
    }
  }

  async deviceChange(control){
    if(!this.box?.contains(control))return;
    if(['audioinput','videoinput','audiooutput'].includes(control.name)){
      const ok=await this.room.switchActiveDevice(control.name,control.value);
      if(!ok)throw new Error();
    }
    if(Object.hasOwn(mediaOptions,control.name)){
      this.processing[control.name]=control.checked;
      const publication=this.room.localParticipant.getTrackPublication(Track.Source.Microphone);
      if(publication?.track&&!publication.isMuted)await publication.track.restartTrack(this.processing);
    }
  }

  async startTest(){
    const call=this.generation;
    const stream=await navigator.mediaDevices.getUserMedia({audio:this.processing,video:false});
    if(call!==this.generation||q(this.box,'form').hidden){for(const track of stream.getTracks())track.stop();return;}
    const context=new globalThis.AudioContext(),analyser=context.createAnalyser();
    context.createMediaStreamSource(stream).connect(analyser);
    const data=new Uint8Array(analyser.fftSize);
    const meter=q(this.box,'form meter');
    const timer=setInterval(()=>{
      analyser.getByteTimeDomainData(data);
      meter.value=Math.min(1,Math.sqrt(data.reduce((sum,value)=>sum+((value-128)/128)**2,0)/data.length)*4);
    },100);
    this.test={context,stream,timer,meter};
  }

  stopTest(){
    if(!this.test)return;
    const {context,stream,timer,meter}=this.test;
    this.test=null;
    clearInterval(timer);meter.value=0;
    if(this.box)button(this.box,'test').textContent='Проверить микрофон';
    for(const track of stream.getTracks())track.stop();
    void context.close();
  }

  async close(){
    ++this.generation;
    const {room,seat}=this;
    this.room=null;this.seat=null;
    clearInterval(this.levels);
    this.stopTest();
    for(const tile of this.tiles.values())for(const entry of tile.tracks.values())entry.track.detach(entry.element);
    this.tiles.clear();
    this.box?.remove();this.box=null;
    if(room)await room.disconnect().catch(()=>{});
    if(seat)await this.request('leave',{seat}).catch(()=>{});
  }
}
