import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {connect,literaryTables} from './catalog.mjs';

const tableName=/^(?:public\.lit_[a-z0-9_]+|lit_private\.[a-z][a-z0-9_]*)$/;
const identifier=/^[a-z_][a-z0-9_]*$/;
const identityUUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const protectedColumn=/(?:token|secret|password|credential|api_key)/i;
const id=name=>'"'+name.replaceAll('"','""')+'"';
const relation=name=>name.split('.').map(id).join('.');
const count=async(db,table)=>(await db.query('SELECT count(*)::text AS count FROM '+relation(table))).rows[0].count;

function reviewPlan(plan){
  if(!Array.isArray(plan.tables)||!plan.tables.length||!Array.isArray(plan.omit)||!Array.isArray(plan.dependencies)){
    throw new Error('A reviewed plan needs tables, omit and dependencies');
  }
  const items=[...plan.tables,...plan.omit];
  if(new Set(items.map(item=>item.name)).size!==items.length||items.some(item=>!tableName.test(item.name)||item.name.length>110)){
    throw new Error('Use only unique, explicit Literary table names');
  }
  if(plan.omit.some(item=>typeof item.reason!=='string'||!item.reason.trim()))throw new Error('Each omission needs a reason');
  if(plan.dependencies.some(name=>!['auth.users','storage.buckets','storage.objects'].includes(name))){
    throw new Error('External data dependency needs a separate reviewed procedure');
  }
  for(const table of plan.tables){
    table.reset=table.reset||[];
    if(!Array.isArray(table.reset)||table.reset.some(col=>!identifier.test(col)))throw new Error('Invalid reset-column list');
    if(table.name==='lit_private.bots'&&!table.reset.includes('token_hash'))throw new Error('Bot tokens must be reset');
  }
  return new Set(items.map(item=>item.name));
}

async function tableColumns(db,table){
  return (await db.query(`SELECT a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,a.attnotnull AS required,
    a.attgenerated AS generated,a.attidentity AS identity,pg_get_serial_sequence($1,a.attname) AS sequence
    FROM pg_attribute a WHERE a.attrelid=to_regclass($1) AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum`,[table])).rows;
}

async function foreignKeys(db,tables){
  return (await db.query(`SELECT c.conname AS name,n.nspname||'.'||r.relname AS child,
    p.nspname||'.'||s.relname AS parent,c.confmatchtype AS match,
    array_agg(x.attname::text ORDER BY k.pos) AS columns,array_agg(y.attname::text ORDER BY k.pos) AS references
    FROM pg_constraint c
    JOIN pg_class r ON r.oid=c.conrelid JOIN pg_namespace n ON n.oid=r.relnamespace
    JOIN pg_class s ON s.oid=c.confrelid JOIN pg_namespace p ON p.oid=s.relnamespace
    CROSS JOIN LATERAL unnest(c.conkey,c.confkey) WITH ORDINALITY AS k(a,b,pos)
    JOIN pg_attribute x ON x.attrelid=r.oid AND x.attnum=k.a
    JOIN pg_attribute y ON y.attrelid=s.oid AND y.attnum=k.b
    WHERE c.contype='f' AND (n.nspname||'.'||r.relname)=ANY($1)
    GROUP BY 1,2,3,4 ORDER BY 1,2`,[tables])).rows;
}

async function verifyReferences(db,keys){
  for(const key of keys){
    const pairs=key.columns.map((name,index)=>'p.'+id(key.references[index])+'=c.'+id(name));
    const nullParts=key.columns.map(name=>'c.'+id(name)+' IS NULL');
    const hasMissing='NOT EXISTS(SELECT FROM '+relation(key.parent)+' p WHERE '+pairs.join(' AND ')+')';
    const incomplete=key.match==='f'?nullParts.join(' AND '):nullParts.join(' OR ');
    const query='SELECT EXISTS(SELECT FROM '+relation(key.child)+' c WHERE NOT ('+incomplete+') AND '+hasMissing+') AS invalid';
    if((await db.query(query)).rows[0].invalid)throw new Error('Foreign key check failed: '+key.child+' / '+key.name);
  }
}

async function moveTable(source,target,table,columns){
  const fieldList=columns.map(id).join(',');
  const q=relation(table);
  await source.query('DECLARE literary_rows NO SCROLL CURSOR FOR SELECT row_to_json(selected)::text AS row FROM (SELECT '+fieldList+' FROM '+q+') selected');
  try{
    while(true){
      const {rows}=await source.query('FETCH 200 FROM literary_rows');
      if(!rows.length)break;
      const batch='['+rows.map(row=>row.row).join(',')+']';
      await target.query('INSERT INTO '+q+'('+fieldList+') OVERRIDING SYSTEM VALUE SELECT '+fieldList+
        ' FROM json_populate_recordset(NULL::'+q+',$1::json)',[batch]);
    }
  }finally{await source.query('CLOSE literary_rows');}
}

async function advanceIdentity(target,source,table,columns){
  for(const column of columns.filter(c=>c.sequence)){
    const parts=(await target.query(`SELECT n.nspname AS schema,c.relname AS name,s.seqincrement::text AS increment
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_sequence s ON s.seqrelid=c.oid
      WHERE c.oid=to_regclass($1)`,[column.sequence])).rows[0];
    if(parts.increment!=='1')throw new Error('Review nonstandard sequence: '+column.sequence);
    const sequence=id(parts.schema)+'.'+id(parts.name);
    const current=(await source.query('SELECT last_value::text AS latest FROM '+sequence)).rows[0].latest;
    const max=(await target.query('SELECT COALESCE(max('+id(column.name)+'),0)::text AS latest FROM '+relation(table))).rows[0].latest;
    const restart=(BigInt(max)>BigInt(current)?BigInt(max):BigInt(current))+1n;
    await target.query('ALTER SEQUENCE '+sequence+' RESTART WITH '+restart);
  }
}

async function importAccounts(target,file,source){
  if(!file)return 0;
  const accounts=JSON.parse(await readFile(file,'utf8'));
  if(!Array.isArray(accounts))throw new Error('Accounts file must be a reviewed array');
  for(const user of accounts){
    if(!identityUUID.test(user.id)||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email)||user.email.length>254||typeof user.confirmed!=='boolean'){
      throw new Error('Malformed identity manifest');
    }
    const permitted=(await source.query(`SELECT EXISTS(SELECT FROM public.lit_profiles p JOIN auth.users u ON u.id=p.id
      WHERE p.id=$1 AND lower(u.email)=lower($2) AND (NOT $3 OR u.email_confirmed_at IS NOT NULL)) AS allowed`,
      [user.id,user.email,user.confirmed])).rows[0].allowed;
    if(!permitted)throw new Error('Identity is outside the approved profile set or confirmation is inconsistent');
    await target.query(`INSERT INTO auth.users(id, aud, role, email, email_confirmed_at,raw_app_meta_data,raw_user_meta_data,created_at,updated_at)
      VALUES($1,'authenticated','authenticated',lower($2),CASE WHEN $3 THEN now() END,'{"provider":"email","providers":["email"]}','{}',now(),now())`,
      [user.id,user.email,user.confirmed]);
    await target.query(`INSERT INTO auth.identities(user_id,provider,provider_id,identity_data,created_at,updated_at)
      VALUES($1,'email',$1::text,jsonb_build_object('sub',$1::text,'email',lower($2),'email_verified',$3),now(),now())`,[user.id,user.email,user.confirmed]);
  }
  return accounts.length;
}

async function main(){
  const {values:args}=parseArgs({options:{plan:{type:'string'},apply:{type:'boolean'},accounts:{type:'string'}}});
  if(!args.plan)throw new Error('Provide --plan reviewed-plan.json');
  if(args.accounts&&!args.apply)throw new Error('Account provisioning is only available in explicit apply mode');
  const plan=JSON.parse(await readFile(args.plan,'utf8'));
  const all=reviewPlan(plan);
  const marker=process.env.LIT_IMPORT_TARGET;
  if(!/^[a-z0-9-]{20,100}$/.test(marker||''))throw new Error('Set the unique non-secret LIT_IMPORT_TARGET marker');
  const source=await connect(process.env.LIT_SOURCE_DSN,'source');
  let target;
  try{
    target=await connect(process.env.LIT_TARGET_DSN,'target');
    await source.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    await target.query('BEGIN ISOLATION LEVEL REPEATABLE READ'+(args.apply?'':' READ ONLY'));
    await source.query('SET LOCAL row_security=off');
    await target.query('SET LOCAL row_security=off');
    const getMarker=async db=>(await db.query("SELECT current_setting('literary.import_target',true) AS marker")).rows[0].marker;
    if(await getMarker(source)===marker||await getMarker(target)!==marker)throw new Error('Target marker does not designate a separate import database');
    if(args.apply){
      await target.query("SELECT pg_advisory_xact_lock(hashtext('literary:offline-migration'))");
      await target.query("SET LOCAL lock_timeout='5s'");
    }
    const sourceTables=(await source.query(literaryTables+' AND c.relkind IN (\'r\',\'p\') ORDER BY 1')).rows;
    if(sourceTables.some(row=>!all.has(row.name))||sourceTables.length!==all.size)throw new Error('Plan must explicitly account for every Literary source table');
    const tables=plan.tables.map(table=>table.name);
    const keys=await foreignKeys(target,tables);
    if(JSON.stringify(keys)!==JSON.stringify(await foreignKeys(source,tables)))throw new Error('Foreign-key shapes differ between source and destination');
    if(keys.some(key=>!tables.includes(key.parent)&&!plan.dependencies.includes(key.parent)))throw new Error('An unreviewed relationship leads outside the transfer');
    const summary=[];
    const prepared=[];
    for(const table of plan.tables){
      const expected=sourceTables.find(row=>row.name===table.name);
      if(expected.kind!=='r')throw new Error('Partitioned tables need a separate plan: '+table.name);
      if(args.apply)await target.query('LOCK TABLE '+relation(table.name)+' IN ACCESS EXCLUSIVE MODE');
      const [from,to]=await Promise.all([tableColumns(source,table.name),tableColumns(target,table.name)]);
      if(!from.length||JSON.stringify(from)!==JSON.stringify(to))throw new Error('Column shapes differ: '+table.name);
      const reset=new Set(table.reset);
      const columns=from.filter(col=>!col.generated&&!reset.has(col.name));
      if(reset.size!==from.filter(col=>reset.has(col.name)&&!col.required).length||columns.some(col=>protectedColumn.test(col.name))){
        throw new Error('Review credentials and required columns: '+table.name);
      }
      const total=await count(source,table.name);
      if(await count(target,table.name)!=='0')throw new Error('Destination table is already populated: '+table.name);
      summary.push({table:table.name,rows:total,reset:[...reset]});
      prepared.push({name:table.name,columns,total});
    }
    if(!args.apply){
      process.stdout.write(JSON.stringify({mode:'dry-run',relations:summary,omitted:plan.omit,foreignKeys:keys.length},null,2)+'\n');
      return;
    }
    await target.query("SET LOCAL session_replication_role='replica'");
    const accounts=await importAccounts(target,args.accounts,source);
    for(const table of prepared){
      await moveTable(source,target,table.name,table.columns.map(col=>col.name));
      if(await count(target,table.name)!==table.total)throw new Error('Row count mismatch: '+table.name);
      await advanceIdentity(target,source,table.name,table.columns);
    }
    await verifyReferences(target,keys);
    const identityMissing=(await target.query(`SELECT EXISTS(SELECT FROM public.lit_profiles p LEFT JOIN auth.users u ON u.id=p.id
      WHERE u.id IS NULL) AS missing`)).rows[0].missing;
    if(identityMissing)throw new Error('Some Literary profiles lack a matching Auth UUID');
    await target.query('COMMIT');
    process.stdout.write(JSON.stringify({mode:'committed',relations:summary,accounts,foreignKeys:keys.length},null,2)+'\n');
  }finally{await Promise.allSettled([source.end(),target?.end()]);}
}

main().catch(error=>{
  console.error('Transfer failed:',error.code||error.message);
  process.exitCode=1;
});
