import {createServer} from 'node:http';
import {Pool,Client} from 'pg';
import {supabaseAuthenticator} from './auth.js';
import {createCollaborationStore} from './store.js';
import {attachCollaborationSocket} from './socket.js';

const {LIT_COLLAB_DATABASE_URL:connectionString,LIT_COLLAB_ORIGIN:origin,
  LIT_COLLAB_PORT='8787',LIT_COLLAB_HOST='127.0.0.1',VITE_SUPABASE_URL:url,VITE_SUPABASE_PUBLISHABLE_KEY:key}=process.env;
if(!connectionString||!origin||!url||!key)throw new Error('Set LIT_COLLAB_DATABASE_URL, LIT_COLLAB_ORIGIN and the Supabase public configuration');
const pool=new Pool({connectionString,max:12,statement_timeout:10_000,application_name:'literary-collaboration'});
const server=createServer((request,response)=>{
  response.setHeader('Cache-Control','no-store');
  if(request.method!=='GET'||request.url!=='/healthz')return response.writeHead(404).end();
  void pool.query('select 1').then(()=>response.writeHead(200).end('ok'),()=>response.writeHead(503).end());
});
const sync=attachCollaborationSocket(server,{store:createCollaborationStore(pool),authenticate:supabaseAuthenticator({url,key,privateNetwork:process.env.LIT_SUPABASE_INTERNAL_AUTH==='true'}),origin});
const acl=new Client({connectionString,application_name:'literary-collaboration-acl'});
acl.on('notification',notice=>{if(notice.channel==='lit_collab_acl'&&notice.payload)void sync.checkProject(notice.payload);});
acl.on('error',()=>console.error('Collaboration ACL notifications interrupted. Polling remains active.'));
pool.on('error',()=>console.error('Collaboration database connection interrupted.'));
await acl.connect();
await acl.query('listen lit_collab_acl');
server.listen(Number(LIT_COLLAB_PORT),LIT_COLLAB_HOST,()=>console.info(`Literary collaboration listens on ${LIT_COLLAB_HOST}:${LIT_COLLAB_PORT}`));
async function stop(){
  sync.close();server.close();
  await Promise.all([pool.end(),acl.end()]);
}
process.once('SIGTERM',stop);
process.once('SIGINT',stop);
