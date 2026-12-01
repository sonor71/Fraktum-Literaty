import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import pg from 'pg';

export const literaryTables = `
  SELECT n.nspname||'.'||c.relname AS name,c.relkind AS kind,c.relrowsecurity AS rls,c.relforcerowsecurity AS forced,
         pg_get_userbyid(c.relowner) AS owner,c.relacl::text AS grant
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
  WHERE c.relkind IN ('r','p','v','m','S')
    AND (n.nspname='lit_private' OR (n.nspname='public' AND left(c.relname,4)='lit_'))
`;

const declarations={
  relations:literaryTables+' ORDER BY 1',
  columns:`SELECT n.nspname||'.'||c.relname AS relation, a.attnum AS position, a.attname AS name,
      format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required,
      a.attidentity AS identity,a.attgenerated AS generated,pg_get_expr(d.adbin,d.adrelid) AS default
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE a.attnum>0 AND NOT a.attisdropped AND (n.nspname||'.'||c.relname) IN (SELECT name FROM (${literaryTables}) lit)
    ORDER BY 1,2`,
  indexes:`SELECT schemaname||'.'||tablename AS relation,indexname AS name,indexdef AS definition FROM pg_indexes
    WHERE (schemaname||'.'||tablename) IN (SELECT name FROM (${literaryTables}) lit) ORDER BY 1,2`,
  constraints:`SELECT n.nspname||'.'||c.relname AS relation,k.conname AS name,k.convalidated AS validated,
    pg_get_constraintdef(k.oid) AS definition FROM pg_constraint k JOIN pg_class c ON k.conrelid=c.oid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE (n.nspname||'.'||c.relname) IN (SELECT name FROM (${literaryTables}) lit) ORDER BY 1,2`,
  triggers:`SELECT n.nspname||'.'||c.relname AS relation,t.tgname AS name,t.tgenabled AS enabled,
    pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t JOIN pg_class c ON t.tgrelid=c.oid
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE NOT t.tgisinternal AND (n.nspname||'.'||c.relname) IN (SELECT name FROM (${literaryTables}) lit) ORDER BY 1,2`,
  functions:`SELECT n.nspname AS schema,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS args,
    pg_get_function_result(p.oid) AS result,p.prosecdef AS definer,p.proconfig AS config,p.proacl::text AS grant,
    encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') AS fingerprint
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind IN ('f','p')
      AND (n.nspname='lit_private' OR (n.nspname='public' AND left(p.proname,4)='lit_')) ORDER BY 1,2,3`,
  types:`SELECT n.nspname AS schema,t.typname AS name,json_agg(e.enumlabel ORDER BY e.enumsortorder) AS values
    FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid
    WHERE n.nspname IN ('public','lit_private') AND (n.nspname='lit_private' OR EXISTS (
      SELECT FROM pg_attribute a JOIN pg_class c ON a.attrelid=c.oid JOIN pg_namespace s ON s.oid=c.relnamespace
      WHERE a.atttypid=t.oid AND s.nspname='public' AND left(c.relname,4)='lit_'))
    GROUP BY 1,2 ORDER BY 1,2`,
  policies:`SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies
    WHERE (schemaname||'.'||tablename) IN (SELECT name FROM (${literaryTables}) lit)
       OR (schemaname='storage' AND tablename IN ('objects','buckets')
           AND (policyname ~* '(literary|studio|community_|wiki_|lit_)' OR concat(qual,with_check) ~ 'lit[-_]'))
    ORDER BY 1,2,3`,
  extensions:'SELECT e.extname AS name,e.extversion AS version,n.nspname AS schema FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace ORDER BY 1',
  roles:`SELECT rolname,rolinherit,rolcanlogin,rolbypassrls,rolsuper,rolreplication
    FROM pg_roles WHERE rolname ~ '^lit(erary)?_' OR rolname IN
    ('anon','authenticated','service_role','authenticator','supabase_auth_admin','supabase_storage_admin','supabase_admin') ORDER BY 1`,
  memberships:`SELECT granted.rolname AS role, member.rolname AS member, m.admin_option,m.inherit_option,m.set_option
    FROM pg_auth_members m JOIN pg_roles granted ON granted.oid=m.roleid JOIN pg_roles member ON member.oid=m.member
    WHERE granted.rolname ~ '^lit(erary)?_' OR member.rolname ~ '^lit(erary)?_' ORDER BY 1,2`,
  externalReferences:`SELECT n.nspname||'.'||c.relname AS relation, k.conname AS name,
    t.nspname||'.'||target.relname AS dependency FROM pg_constraint k JOIN pg_class c ON k.conrelid=c.oid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_class target ON target.oid=k.confrelid
    JOIN pg_namespace t ON t.oid=target.relnamespace WHERE k.contype='f'
      AND (n.nspname||'.'||c.relname) IN (SELECT name FROM (${literaryTables}) lit)
      AND (t.nspname||'.'||target.relname) NOT IN (SELECT name FROM (${literaryTables}) lit) ORDER BY 1,2`
};

export async function connect(dsn,kind){
  if(!dsn)throw new Error('Missing '+kind+' connection setting');
  const url = new URL(dsn);
  if(!['postgres:','postgresql:'].includes(url.protocol))throw new Error('Expected PostgreSQL DSN');
  if(!['127.0.0.1','localhost','[::1]','db'].includes(url.hostname)&&url.searchParams.get('sslmode')!=='verify-full'){
    throw new Error('Remote PostgreSQL DSN requires sslmode=verify-full');
  }
  const client=new pg.Client({connectionString:dsn,connectionTimeoutMillis:5000,application_name:'literary-infrastructure'});
  await client.connect();
  return client;
}

export async function catalog(client){
  const output={};
  for(const [key,sql] of Object.entries(declarations))output[key]=(await client.query(sql)).rows;
  output.migrations=[];
  if((await client.query("SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS installed")).rows[0].installed){
    output.migrations=(await client.query(`SELECT version,name FROM supabase_migrations.schema_migrations
      WHERE name ~* '(lit_|literary|studio|publishing|communication|fandom|wiki|administration)' ORDER BY version`)).rows;
  }
  return output;
}

async function main(){
  const {values}=parseArgs({options:{compare:{type:'string',multiple:true}}});
  if(values.compare){
    if(values.compare.length!==2)throw new Error('Supply --compare twice with two inventory files');
    const [before,after]=await Promise.all(values.compare.map(async file=>JSON.parse(await readFile(file,'utf8'))));
    const delta=Object.fromEntries(Object.keys({...before,...after}).flatMap(key=>{
      const a=new Set((before[key]||[]).map(row=>JSON.stringify(row)));
      const b=new Set((after[key]||[]).map(row=>JSON.stringify(row)));
      const removed=[...a].filter(value=>!b.has(value)).map(value=>JSON.parse(value));
      const added=[...b].filter(value=>!a.has(value)).map(value=>JSON.parse(value));
      return removed.length||added.length?[[key,{removed,added}]]:[];
    }));
    process.stdout.write(JSON.stringify(delta,null,2)+'\n');
    if(Object.keys(delta).length)process.exitCode=2;
    return;
  }
  const db=await connect(process.env.LIT_SOURCE_DSN,'source');
  try{
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    process.stdout.write(JSON.stringify(await catalog(db),null,2)+'\n');
  }finally{await db.end();}
}

if(import.meta.main)main().catch(error=>{
  console.error('Catalog failed:',error.code||error.message);
  process.exitCode=1;
});
