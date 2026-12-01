import http from 'node:http';
import pg from 'pg';

if(!process.env.LIT_WORKER_DATABASE_URL)throw new Error('Missing worker database URL');
const pool=new pg.Pool({connectionString:process.env.LIT_WORKER_DATABASE_URL,max:2,connectionTimeoutMillis:5000,statement_timeout:20_000});
pool.on('error',()=>console.error('Worker database connection interrupted'));
let lastSuccess=0,stopping=false,idle;
const server=http.createServer((request,response)=>{
  response.setHeader('Cache-Control','no-store');
  if(request.method!=='GET'||request.url!=='/healthz')return response.writeHead(404).end();
  const healthy=Date.now()-lastSuccess<120_000;
  response.writeHead(healthy?200:503).end(healthy?'ok':'delayed');
});
async function tick(){
  try{
    await pool.query('SELECT literary_ops.tick()');
    lastSuccess=Date.now();
  }catch(error){if(!stopping)console.error('Worker tick failed',error.code||error.name);}
  if(!stopping)idle=setTimeout(tick,30_000);
}
server.listen(8095,'0.0.0.0');
void tick();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
  stopping=true;
  clearTimeout(idle);
  server.close(()=>{void pool.end();});
});
