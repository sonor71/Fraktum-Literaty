import http from 'node:http';
import pg from 'pg';
import {loadEnvironment} from '../../scripts/runtime-config.mjs';
import {supabaseAuthenticator} from '../collaboration/auth.js';
import {botApi,botDatabase} from './BotGateway.js';
import {VoiceStore} from './VoiceStore.js';
import {livekitMedia,VoiceService} from './VoiceService.js';
import {communicationHandler} from './http.js';
import {createTurnIssuer} from './turn.js';
import {billingHandler} from '../monetization/BillingBridge.js';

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
const billingPool=env.BILLING_DATABASE_URL?new pg.Pool({connectionString:env.BILLING_DATABASE_URL,max:4,
  connectionTimeoutMillis:5000,statement_timeout:5000}):null;
const billing=billingPool?billingHandler({pool:billingPool,authenticate,origin,adapterUrl:env.BILLING_ADAPTER_URL,
  adapterKey:env.BILLING_ADAPTER_KEY,checkoutOrigin:env.BILLING_CHECKOUT_ORIGIN,webhookSecret:env.BILLING_WEBHOOK_SECRET}):null;
const server=http.createServer({requestTimeout:12000},(request,response)=>{
  if(request.method==='GET'&&request.url==='/healthz'){
    response.setHeader('Cache-Control','no-store');
    void Promise.all([pool.query('select 1'),botPool?.query('select 1')]).then(
      ()=>response.writeHead(200).end('ok'),()=>response.writeHead(503).end());
    return;
  }
  if(['/v1/billing/checkout','/v1/billing/webhook'].includes(request.url)){
    if(billing)void billing(request,response);else response.writeHead(404).end();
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
  clearInterval(timer);clearInterval(pruneTimer);
  for(const client of gateway?.clients||[])client.close(1012,'Server restarting');
  gateway?.close();
  server.close(()=>{void pool.end();void botPool?.end();void billingPool?.end();});
});
