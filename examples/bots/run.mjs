import {readFile,writeFile,rename} from 'node:fs/promises';
import {FraktumBot,eventMessageId} from '../../sdk/fraktum.js';
import {adaptFraktumEvent} from '../../sdk/discord-adapter.js';

const mode=process.argv[2];
const modes={welcome:['MEMBER_JOIN'],poll:['INTERACTION_CREATE'],spam:['MESSAGE_CREATE'],recommend:['INTERACTION_CREATE']};
if(!Object.hasOwn(modes,mode))throw new Error('Choose welcome, poll, spam or recommend');
const client=new FraktumBot({url:process.env.FRAKTUM_BOT_URL,token:process.env.FRAKTUM_BOT_TOKEN});
const club=process.env.FRAKTUM_CLUB_ID;
const welcomeChannel=process.env.FRAKTUM_CHANNEL_ID;
if(!club||mode==='welcome'&&!welcomeChannel)throw new Error('Set FRAKTUM_CLUB_ID and the welcome channel when needed');
const localState=process.env.FRAKTUM_BOT_STATE||`./fraktum-${mode}-state.json`;
const readJSON=async file=>JSON.parse(await readFile(file,'utf8'));
let saved={after:'0',polls:{}};
try{saved=await readJSON(localState);}
catch(error){if(error.code!=='ENOENT')throw error;}
const catalogue=mode==='recommend'?await readJSON(process.env.FRAKTUM_BOOK_CATALOGUE):[];
if(!Array.isArray(catalogue))throw new Error('Catalogue must be a JSON array');
const controller=new AbortController();
for(const name of ['SIGINT','SIGTERM'])process.once(name,()=>controller.abort());
const persist=async value=>{
  const temporary=localState+'.tmp';
  await writeFile(temporary,JSON.stringify(value),{mode:0o600});
  await rename(temporary,localState);
};
const send=(event,channel,text)=>client.send({club,channel,text,id:eventMessageId(event.id,mode+client.botId)});
async function consume(event){
  if(event.club_id!==club)return;
  const channel=event.channel_id,body=event.body;
  if(mode==='welcome'){await send(event,welcomeChannel,'Добро пожаловать! Загляните в правила и расскажите, что вы читаете.');return;}
  if(mode==='spam'){
    if(body.bot_id)return;
    const urlCount=(String(body.text||'').match(/https?:[/][/]/gi)||[]).length;
    if(urlCount>=5)await client.hide({club,channel,id:body.id,reason:'Пять или более ссылок в одном сообщении'});
    return;
  }
  if(mode==='recommend'){
    const interaction=adaptFraktumEvent(client,event)?.payload;
    if(interaction?.commandName!=='recommend')return;
    const query=interaction.options.getString('query').toLocaleLowerCase('ru');
    const matches=catalogue.filter(book=>[book.title,book.author,book.genre].some(value=>String(value||'').toLocaleLowerCase('ru').includes(query))).slice(0,5);
    await interaction.reply(matches.length?matches.map(book=>`• ${book.title} — ${book.author}`).join('\n'):'Каталог не содержит подходящих книг.');
    return;
  }
  const polls=saved.polls;
  if(body.command==='poll'){
    if(polls[channel]?.event!==event.id){
      const options=body.args.split('|').map(word=>word.trim().slice(0,100)).filter(Boolean);
      if(options.length<2||options.length>8){await send(event,channel,'Укажите от 2 до 8 вариантов через |.');return;}
      polls[channel]={options,votes:{},event:event.id};
      await persist(saved);
    }
    await send(event,channel,polls[channel].options.map((option,index)=>`${index+1}. ${option}`).join('\n')+'\nГолосуйте командой /vote номер.');
  }
  if(body.command==='vote'){
    const poll=polls[channel],index=Number(body.args)-1;
    if(!poll||!Number.isInteger(index)||!poll.options[index]){await send(event,channel,'Выберите номер варианта действующего опроса.');return;}
    poll.votes[body.actor]=index;
    await persist(saved);
    const votes=Object.values(poll.votes);
    await send(event,channel,poll.options.map((option,i)=>`${option} · ${votes.filter(value=>value===i).length}`).join('\n'));
  }
}
await client.subscribe({events:modes[mode],consume,after:saved.after,signal:controller.signal,saveCursor:async after=>{
  saved.after=after;
  await persist(saved);
}});
