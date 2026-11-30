import {PGlite} from '@electric-sql/pglite';
import {Pool} from 'pg';
import {setup,migration,author,reader,other,asset,unused} from './studio-database.js';

export const collaborator=reader;
export const outsider=other;
export {author,asset,unused};
export const collaborationProject='6c2119a1-4113-4dc4-85b6-a40abaee8801';
export const paths={
  author:{name:'Мария Волкова',username:'maria',id:author,role:'author'},
  collaborator:{name:'Иван Серов',username:'ivan',id:collaborator,role:'reader'},
  outsider:{name:'Елена Орлова',username:'elena',id:outsider,role:'author'}
};
export const sampleBlock=JSON.stringify(['documentPages','sheet-1','body-1']);
const doc=text=>({type:'doc',content:[{type:'paragraph',content:[{type:'text',text}]}]});
const page=(n,text)=>({id:`sheet-${n}`,type:'content',label:`Глава ${n}`,
  canvas:{background:{color:'#f7f1e5'},objects:[
    {id:`body-${n}`,type:'text',role:'body',html:`<p>${text}</p>`,textDocument:{version:1,doc:doc(text)}}
  ]}});
export const sample={
  id:collaborationProject,authorId:author,title:'Разговор у маяка',editorMode:'document',kind:'Роман',creationType:'work',
  documentPages:[page(1,'Ветер у маяка.'),page(2,'Глава на другом берегу.')],
  bookPages:[page(3,'Свободные страницы книги.')],
  planning:{cards:[{name:'Приватный сюжет владельца'}]},
  mediaLibrary:[{assetPath:unused}]
};

function serialized(database){
  let queue=Promise.resolve();
  async function reserve(){
    let release;
    const wait=queue;
    queue=new Promise(resolve=>release=resolve);
    await wait;
    return release;
  }
  return {
    async connect(){
      const release=await reserve();
      await database.exec('set role lit_collab_sync');
      return {query:database.query.bind(database),release};
    },
    async query(sql,params){
      const db=await this.connect();
      try{return await db.query(sql,params);}finally{db.release();}
    },
    async admin(run){
      const release=await reserve();
      try{await database.exec('reset role');return await run(database);}
      finally{release();}
    }
  };
}

export async function collaborationDatabase(){
  let admin,pool,close;
  const native=process.env.LIT_COLLAB_TEST_DATABASE_URL;
  if(native){
    const parsed=new URL(native);
    if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname!=='/literary_collaboration_test'){
      throw new Error('Use the isolated loopback literary_collaboration_test database');
    }
    const root=new Pool({connectionString:native});
    pool=new Pool({connectionString:native,options:'-c role=lit_collab_sync'});
    admin=async run=>{
      const client=await root.connect();
      try{return await run({exec:sql=>client.query(sql),query:client.query.bind(client)});}
      finally{client.release();}
    };
    close=()=>Promise.all([root.end(),pool.end()]);
  }else{
    const wasm=new PGlite();
    pool=serialized(wasm);
    admin=pool.admin.bind(pool);
    close=()=>wasm.close();
  }
  const acting=async (actor,run)=>admin(async db=>{
    await db.exec('begin');
    try{
      await db.query("select set_config('request.jwt.claim.sub',$1,true)",[actor]);
      await db.exec('set local role authenticated');
      const result=await run(db);
      await db.exec('commit');
      return result;
    }catch(error){await db.exec('rollback');throw error;}
  });
  await admin(async db=>{
    await setup(db);
    await db.exec(await migration('20261129220016_publishing_checkpoints'));
    await db.exec(await migration('20261130131218_collaborative_studio'));
    await db.exec('alter table public.lit_profiles add column nickname text; alter table public.lit_profiles add column username text');
    for(const {id,name,username} of Object.values(paths))await db.query('update public.lit_profiles set nickname=$2,username=$3 where id=$1',[id,name,username]);
  });
  const call=(actor,name,values=[])=>acting(actor,async db=>{
    if(!['lit_start_collaboration','lit_change_collaborator','lit_collaboration_members','lit_list_collaboration','lit_save_studio_draft'].includes(name))throw new Error('Unknown test RPC');
    const {rows}=await db.query(`select public.${name}(${values.map((_,i)=>'$'+(i+1)).join(',')}) as result`,values);
    return rows[0].result;
  });
  const change=(actor,user,action,role=null)=>call(actor,'lit_change_collaborator',[collaborationProject,user,action,role]);
  const save=(actor,revision,snapshot=sample,action='draft')=>call(actor,'lit_save_studio_draft',[collaborationProject,revision,crypto.randomUUID(),snapshot,action,{}]);
  const start=(actor=author,revision=1)=>call(actor,'lit_start_collaboration',[collaborationProject,revision]);
  return {pool,admin,acting,call,change,save,start,close};
}
