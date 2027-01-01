import http from 'node:http';
import pg from 'pg';
import {loadEnvironment} from '../../scripts/runtime-config.mjs';
import {approvedCheckoutVersion,loadLegalPublication} from '../../scripts/legal-publication.mjs';
import {supabaseAuthenticator} from '../collaboration/auth.js';
import {botApi,botDatabase} from './BotGateway.js';
import {VoiceStore} from './VoiceStore.js';
import {livekitMedia,VoiceService} from './VoiceService.js';
import {communicationHandler} from './http.js';
import {createTurnIssuer} from './turn.js';
import {prodamusClient,prodamusHandler} from '../monetization/Prodamus.js';

const env=loadEnvironment(process.cwd());
for(const key of ['VOICE_DATABASE_URL','VITE_SUPABASE_URL','VITE_SUPABASE_PUBLISHABLE_KEY',
  'COMMUNICATION_SITE_ORIGIN','LIVEKIT_URL','LIVEKIT_PUBLIC_URL','LIVEKIT_API_KEY','LIVEKIT_API_SECRET']){
  if(!env[key])throw new Error(`Missing ${key}`);
}
const origin=new URL(env.COMMUNICATION_SITE_ORIGIN).origin;
const publicMedia=new URL(env.LIVEKIT_PUBLIC_URL);
if(publicMedia.protocol!=='wss:'&&!(publicMedia.protocol==='ws:'&&['localhost','127.0.0.1','[::1]'].includes(publicMedia.hostname))){
  throw new Error('The public LiveKit URL requires WSS outside loopback');
}
const pool=new pg.Pool({connectionString:env.VOICE_DATABASE_URL,max:8,connectionTimeoutMillis:5000,statement_timeout:5000});
const authenticate=supabaseAuthenticator({url:env.VITE_SUPABASE_URL,key:env.VITE_SUPABASE_PUBLISHABLE_KEY,privateNetwork:env.LIT_SUPABASE_INTERNAL_AUTH==='true'});
const media=livekitMedia({url:env.LIVEKIT_URL,publicUrl:publicMedia.href,key:env.LIVEKIT_API_KEY,secret:env.LIVEKIT_API_SECRET});
const voice=new VoiceService({store:new VoiceStore(pool),media});
const report=error=>console.error('Voice service:',error.code||error.name);
const issueTurn=createTurnIssuer({urls:env.TURN_PUBLIC_URLS,secret:env.TURN_SHARED_SECRET,
  permitted:async (call,actor)=>(await pool.query('select lit_private.infra_turn_allowed($1,$2) ok',[call,actor])).rows[0].ok});
const voiceHandler=communicationHandler({voice,authenticate,origin,report,issueTurn});
const botPool=env.BOT_DATABASE_URL?new pg.Pool({connectionString:env.BOT_DATABASE_URL,max:8,
  connectionTimeoutMillis:5000,statement_timeout:5000}):null;
const bots=botPool?botApi(botDatabase(botPool)):null;
const billingMode=env.LIT_ENABLE_PAYMENT_CHECKOUT==='true'?(env.BILLING_MODE||'off').toLowerCase():'off';
if(!['off','test','live'].includes(billingMode))throw new Error('Invalid BILLING_MODE');
let legalVersion=null;
if(billingMode==='live'){
  try{
    legalVersion=approvedCheckoutVersion(loadLegalPublication(env.LIT_PUBLIC_LEGAL_FILE,{
      json:env.LIT_PUBLIC_LEGAL_JSON
    }));
  }
  catch{console.error('Billing: approved legal configuration unavailable');}
}
const billingEnabled=billingMode==='test'&&env.BILLING_TEST_ALLOWED==='true'||
  billingMode==='live'&&legalVersion&&env.BILLING_LIVE_APPROVED==='true'&&env.PRODAMUS_RECEIPTS_CONFIRMED==='true';
const billingPool=billingEnabled&&env.BILLING_DATABASE_URL?new pg.Pool({connectionString:env.BILLING_DATABASE_URL,max:4,
  connectionTimeoutMillis:5000,statement_timeout:5000}):null;
const shopPrefix=billingMode==='test'?'PRODAMUS_TEST_':'PRODAMUS_LIVE_';
let billingHttp=null;
if(billingPool){
  try{
    if(env.PRODAMUS_TEST_FORM_URL&&env.PRODAMUS_LIVE_FORM_URL&&
      new URL(env.PRODAMUS_TEST_FORM_URL).hostname===new URL(env.PRODAMUS_LIVE_FORM_URL).hostname){
      throw new Error('Production and demo forms must be separate');
    }
    const client=prodamusClient({mode:billingMode,formUrl:env[shopPrefix+'FORM_URL'],secret:env[shopPrefix+'SECRET_KEY'],
      webhookSecret:env[shopPrefix+'WEBHOOK_SECRET']||undefined,sys:env[shopPrefix+'SYS'],returnUrl:origin+'/#/premium'});
    billingHttp=prodamusHandler({pool:billingPool,mode:billingMode,client,authenticate,origin,legalVersion});
  }catch{console.error('Billing: Prodamus configuration unavailable');}
}
let billingRun=null;
function tickBilling(){
  if(!billingHttp||billingRun)return;
  billingRun=billingPool.query('select lit_private.prodamus_runtime($1,$2)',[billingMode,legalVersion]).catch(error=>console.error('Billing worker:',error.code||error.name)).finally(()=>{billingRun=null;});
}
const workerInterval=Math.max(15,Math.min(60,Number(env.BILLING_WORKER_INTERVAL_SECONDS)||30));
const billingTimer=billingHttp&&setInterval(tickBilling,workerInterval*1000).unref();
tickBilling();
const server=http.createServer({requestTimeout:12000},(request,response)=>{
  if(request.method==='GET'&&request.url==='/healthz'){
    response.setHeader('Cache-Control','no-store');
    void Promise.all([pool.query('select 1'),botPool?.query('select 1')]).then(
      ()=>response.writeHead(200).end('ok'),()=>response.writeHead(503).end());
    return;
  }
  if(['/v1/billing/checkout','/v1/billing/webhook'].includes(request.url)){
    if(billingHttp)void billingHttp(request,response);else response.writeHead(404).end();
    return;
  }
  const operation=request.url?.match(/^[/]v1[/]bots[/]([a-z]+)$/)?.[1];
  if(operation&&bots){void bots.handle(request,response,operation);return;}
  void voiceHandler(request,response);
});
const gateway=bots?.attach(server);
server.maxConnections=250;
let reconciling=false;
const timer=setInterval(async()=>{
  if(reconciling)return;
  reconciling=true;
  try{await voice.reconcile();}
  catch(error){report(error);}
  finally{reconciling=false;}
},5000).unref();
const pruneTimer=botPool&&setInterval(()=>{
  void botPool.query('select lit_private.bot_prune_events()').catch(report);
},60000).unref();
server.listen(Number(env.COMMUNICATION_PORT||8091),env.COMMUNICATION_BIND||'127.0.0.1',()=>console.log('Literary communication service started'));
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
  clearInterval(timer);clearInterval(pruneTimer);clearInterval(billingTimer);
  for(const client of gateway?.clients||[])client.close(1012,'Server restarting');
  gateway?.close();
  server.close(()=>{void pool.end();void botPool?.end();void Promise.resolve(billingRun).then(()=>billingPool?.end());});
});
