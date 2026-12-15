import {setTimeout} from 'node:timers/promises';
import {createRuntimeConfig} from '../runtime-config.mjs';

const config=createRuntimeConfig(process.env);
const base=config.VITE_SUPABASE_URL;
const key=config.VITE_SUPABASE_PUBLISHABLE_KEY;
const headers={apikey:key,'content-type':'application/json'};
if(key.startsWith('eyJ')){
  const claims=JSON.parse(Buffer.from(key.split('.')[1],'base64url'));
  if(claims.role!=='anon')throw new Error('Use an anonymous TatNet key');
  headers.authorization='Bearer '+key;
}
const health=await fetch(base+'/auth/v1/health',{headers,signal:AbortSignal.timeout(8000),redirect:'error'});
if(!health.ok)throw new Error('TatNet Auth health responded HTTP '+health.status);
if(process.argv.includes('--auth-only'))process.exit(0);

// An anonymous request must be denied by PostgreSQL after PostgREST resolves
// each function. These arguments cannot write rows even with a wrong gateway role.
for(const [rpc,body] of Object.entries({
  lit_save_my_profile:{p_profile:null,p_details:null},
  lit_commit_feed_post:{p_id:null,p_body:'',p_media:[]}
})){
  let response,data;
  for(let attempt=0;attempt<30;attempt++){
    response=await fetch(base+'/rest/v1/rpc/'+rpc,{
      method:'POST',headers,body:JSON.stringify(body),signal:AbortSignal.timeout(8000),redirect:'error'
    });
    data=await response.json().catch(()=>({}));
    if(response.status!==404||data?.code!=='PGRST202')break;
    await setTimeout(300);
  }
  if(![401,403].includes(response.status)){
    throw new Error(rpc+' did not reach the expected PostgreSQL ACL (HTTP '+response.status+', '+(data?.code||'no SQL code')+')');
  }
  if(data?.code!=='42501')console.log(rpc+': gateway denied the anonymous request; confirm the RPC with a test account');
}
