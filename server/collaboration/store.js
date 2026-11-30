import {createHash,timingSafeEqual} from 'node:crypto';
import * as Y from 'yjs';
import {roomLayout,seedBlock,openBlock,checkBlock,writable,imageGeometry,snapshotDocument,anchoredRange,replaceAnchoredText} from './model.js';

export class CollaborationError extends Error{
  constructor(code){super(code);this.code=code;}
}

async function transaction(pool,operation){
  const db=await pool.connect();
  try{
    await db.query('begin');
    const result=await operation(db);
    await db.query('commit');
    return result;
  }catch(error){
    await db.query('rollback');
    throw error;
  }finally{db.release();}
}
const one=async (db,sql,params)=>(await db.query(sql,params)).rows[0];

async function access(db,project,actor,withBase=false){
  const row=await one(db,`select p.revision,case when p.owner_id=$2 then 'owner' else m.role end as role,
      coalesce(m.paused,false) as paused${withBase?',p.base':''}
    from lit_private.collab_projects p left join lit_private.collab_members m on m.project_id=p.id
      and m.user_id=$2 and m.status='active'
    where p.id=$1 and (p.owner_id=$2 or m.user_id=$2)`,[project,actor]);
  if(!row)throw new CollaborationError('access');
  return {...row,revision:Number(row.revision)};
}

async function lockProject(db,project,actor,withBase=false){
  // Read membership after acquiring the project lock with a fresh READ COMMITTED snapshot.
  await db.query('select id from lit_private.collab_projects where id=$1 for update',[project]);
  return access(db,project,actor,withBase);
}
async function geometryOf(db,project){
  return (await db.query('select object_id,geometry,revision from lit_private.collab_geometry where project_id=$1',[project])).rows;
}

async function stateOf(db,project,block,seed,create=false){
  const existing=await one(db,'select checkpoint from lit_private.collab_blocks where project_id=$1 and block=$2',[project,block]);
  if(!existing){
    const doc=seedBlock(seed);
    if(create)await db.query('insert into lit_private.collab_blocks(project_id,block,checkpoint) values($1,$2,$3)',
      [project,block,Buffer.from(Y.encodeStateAsUpdate(doc))]);
    return {doc,operations:0};
  }
  const {rows}=await db.query('select delta from lit_private.collab_ops where project_id=$1 and block=$2 order by revision',[project,block]);
  return {doc:openBlock(existing.checkpoint,rows),operations:rows.length};
}

async function writeTextOperation(db,{project,actor,block,seed,id,data,role,doc,operations,compactEvery}){
  const checkpoint=checkBlock(doc,seed);
  const revision=role.revision+1;
  const digest=createHash('sha256').update(data).digest();
  await db.query('update lit_private.collab_projects set revision=$2 where id=$1',[project,revision]);
  await db.query('insert into lit_private.collab_receipts(project_id,operation,actor,block,digest,revision) values($1,$2,$3,$4,$5,$6)',
    [project,id,actor,block,digest,revision]);
  if(operations+1>=compactEvery){
    await db.query('update lit_private.collab_blocks set checkpoint=$3,checkpoint_revision=$4 where project_id=$1 and block=$2',
      [project,block,Buffer.from(checkpoint),revision]);
    await db.query('delete from lit_private.collab_ops where project_id=$1 and block=$2',[project,block]);
  }else await db.query('insert into lit_private.collab_ops(project_id,block,revision,delta) values($1,$2,$3,$4)',
    [project,block,revision,Buffer.from(data)]);
  return revision;
}
const repliesSQL=`select id,actor_name,body,created_at from lit_private.collab_replies
  where project_id=$1 and thread_id=$2 order by created_at limit 200`;

export function createCollaborationStore(pool,{compactEvery=64}={}){
  return {
    access:(project,actor)=>access(pool,project,actor),
    async enter(project,actor){
      return transaction(pool,async db=>{
        const {base,...role}=await lockProject(db,project,actor,true);
        const profile=await one(db,'select lit_private.collab_user_name($1) as name',[actor]);
        return {...roomLayout(base,await geometryOf(db,project)),role,name:profile.name};
      });
    },
    async state(project,actor,block,seed,vector){
      return transaction(pool,async db=>{
        const role=await lockProject(db,project,actor);
        // The first read persists the seed so simultaneous first subscribers use the same CRDT identities.
        const {doc}=await stateOf(db,project,block,seed,true);
        try{return {role,data:Y.encodeStateAsUpdate(doc,vector)};}
        finally{doc.destroy();}
      });
    },
    async move(project,actor,object,seed,id,values){
      let geometry;
      try{geometry=imageGeometry(values);}catch{throw new CollaborationError('invalid-update');}
      return transaction(pool,async db=>{
        const role=await lockProject(db,project,actor);
        if(!writable(role)||seed.locked)throw new CollaborationError('read-only');
        const digest=createHash('sha256').update(JSON.stringify(geometry)).digest(), key='image:'+object;
        const previous=await one(db,'select actor,block,digest,revision from lit_private.collab_receipts where project_id=$1 and operation=$2',[project,id]);
        if(previous){
          if(previous.actor!==actor||previous.block!==key||!timingSafeEqual(previous.digest,digest))throw new CollaborationError('invalid');
          return {revision:Number(previous.revision),empty:true};
        }
        const revision=role.revision+1;
        await db.query('update lit_private.collab_projects set revision=$2 where id=$1',[project,revision]);
        await db.query('insert into lit_private.collab_receipts(project_id,operation,actor,block,digest,revision) values($1,$2,$3,$4,$5,$6)',
          [project,id,actor,key,digest,revision]);
        await db.query(`insert into lit_private.collab_geometry(project_id,object_id,geometry,revision) values($1,$2,$3,$4)
          on conflict(project_id,object_id) do update set geometry=excluded.geometry,revision=excluded.revision`,[project,object,geometry,revision]);
        return {revision,geometry};
      });
    },
    async history(project,actor,before){
      return transaction(pool,async db=>{
        const role=await lockProject(db,project,actor);
        if(!['owner','coauthor','editor'].includes(role.role))throw new CollaborationError('read-only');
        return (await db.query(`select revision,block,created_at,lit_private.collab_user_name(actor) as name
          from lit_private.collab_receipts where project_id=$1 and revision<$2 order by revision desc limit 51`,
          [project,before??Number.MAX_SAFE_INTEGER])).rows;
      });
    },
    async threads(project,actor,block){
      return transaction(pool,async db=>{
        await lockProject(db,project,actor);
        const {rows}=await db.query(`select id,actor,actor_name,anchor,head,quote,body,replacement,status,created_at
           from lit_private.collab_threads where project_id=$1 and block=$2 order by created_at desc limit 70`,[project,block]);
        return Promise.all(rows.map(async row=>({...row,replies:(await db.query(repliesSQL,[project,row.id])).rows})));
      });
    },
    async discuss(project,actor,block,seed,id,action,options,name){
      return transaction(pool,async db=>{
        const role=await lockProject(db,project,actor);
        if(role.paused||role.role==='observer')throw new CollaborationError('read-only');
        if(action==='new'){
          const {doc}=await stateOf(db,project,block,seed,true);
          try{
            const range=anchoredRange(doc,options.anchor,options.head);
            if(!range?.quote.trim()||range.quote.length>2000||
               (options.replacement!==null&&(!range.sameTextblock||range.quote.includes('\uFFFC')))){
              throw new CollaborationError('invalid-update');
            }
            await db.query(`insert into lit_private.collab_threads(project_id,id,block,actor,actor_name,anchor,head,quote,body,replacement)
              values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict(project_id,id) do nothing`,[project,id,block,actor,name,
              Buffer.from(options.anchor).toString('base64'),Buffer.from(options.head).toString('base64'),range.quote,options.body,options.replacement]);
            return {};
          }finally{doc.destroy();}
        }
        const thread=await one(db,'select * from lit_private.collab_threads where project_id=$1 and block=$2 and id=$3',[project,block,options.thread]);
        if(!thread)throw new CollaborationError('invalid-update');
        if(action==='reply'){
          if(thread.status!=='open')throw new CollaborationError('invalid-update');
          await db.query(`insert into lit_private.collab_replies(project_id,thread_id,id,actor_name,body)
            values($1,$2,$3,$4,$5) on conflict do nothing`,[project,thread.id,id,name,options.body]);
          return {};
        }
        const proposal=['accept','decline'].includes(action);
        if((proposal&&!writable(role))||(!proposal&&actor!==thread.actor&&!writable(role)))throw new CollaborationError('read-only');
        const next={close:'resolved',reopen:'open',accept:'accepted',decline:'declined'}[action];
        if(!next||(action==='reopen'?thread.status!=='resolved':thread.status!=='open')||
           (proposal&&thread.replacement===null))throw new CollaborationError('invalid-update');
        let applied={};
        if(action==='accept'){
          if(seed.locked)throw new CollaborationError('read-only');
          const {doc,operations}=await stateOf(db,project,block,seed,true);
          try{
            const range=anchoredRange(doc,Buffer.from(thread.anchor,'base64'),Buffer.from(thread.head,'base64'));
            if(!range?.sameTextblock||range.quote!==thread.quote)throw new CollaborationError('invalid-update');
            const data=replaceAnchoredText(doc,range,thread.replacement);
            const revision=await writeTextOperation(db,{project,actor,block,seed,id,data,role,doc,operations,compactEvery});
            applied={revision,data:Buffer.from(data).toString('base64')};
          }finally{doc.destroy();}
        }
        await db.query('update lit_private.collab_threads set status=$3 where project_id=$1 and id=$2',[project,thread.id,next]);
        return applied;
      });
    },
    async snapshot(project,actor){
      return transaction(pool,async db=>{
        const {base,role,revision}=await lockProject(db,project,actor,true);
        if(role!=='owner')throw new CollaborationError('read-only');
        const states=(await db.query('select block,checkpoint from lit_private.collab_blocks where project_id=$1',[project])).rows;
        const overlays=new Map(states.map(row=>[row.block,{checkpoint:row.checkpoint,deltas:[]}]));
        const {rows}=await db.query('select block,delta from lit_private.collab_ops where project_id=$1 order by revision',[project]);
        for(const row of rows)overlays.get(row.block)?.deltas.push(row);
        const geometry=new Map((await geometryOf(db,project)).map(row=>[row.object_id,row.geometry]));
        for(const field of ['documentPages','bookPages']){
          for(const page of base[field]||[]){
            for(const object of page.canvas?.objects||[]){
              const key=JSON.stringify([field,page.id,object.id]);
              if(object.type==='image'&&geometry.has(key))Object.assign(object,geometry.get(key));
              const saved=overlays.get(key);
              if(object.type==='text'&&saved){
                const doc=openBlock(saved.checkpoint,saved.deltas);
                try{object.textDocument=snapshotDocument(doc);}
                finally{doc.destroy();}
              }
            }
          }
        }
        return {revision,work:base};
      });
    },
    async update(project,actor,block,seed,id,data){
      return transaction(pool,async db=>{
        const role=await lockProject(db,project,actor);
        if(!writable(role)||seed.locked)throw new CollaborationError('read-only');
        const digest=createHash('sha256').update(data).digest();
        const previous=await one(db,'select actor,block,digest,revision from lit_private.collab_receipts where project_id=$1 and operation=$2',[project,id]);
        if(previous){
          if(previous.actor!==actor||previous.block!==block||!timingSafeEqual(previous.digest,digest))throw new CollaborationError('invalid');
          return {revision:Number(previous.revision),empty:true};
        }
        const {doc,operations}=await stateOf(db,project,block,seed,true);
        try{
          Y.applyUpdate(doc,data);
          const revision=await writeTextOperation(db,{project,actor,block,seed,id,data,role,doc,operations,compactEvery});
          return {revision};
        }catch(error){
          if(!error.code)throw new CollaborationError('invalid-update');
          throw error;
        }finally{doc.destroy();}
      });
    }
  };
}
