import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseEnvFile} from '../../scripts/runtime-config.mjs';

const directory=process.env.LIT_DEPLOY_DIR;
assert.ok(directory);
const config=parseEnvFile(await readFile(directory+'/stack.env','utf8'));
assert.equal(config.DEPLOY_MODE,'staging');
const site=new URL(config.SITE_URL);
assert.equal(site.hostname,'127.0.0.1');
const endpoint=site.origin+'/auth/v1/';
const mail='http://127.0.0.1:'+config.LOCAL_MAIL_PORT+'/api/v1/';
const api=async(path,body,token=config.ANON_KEY)=>{
  const reply=await fetch(endpoint+path,{method:body===undefined?'GET':'POST',
    headers:{apikey:config.ANON_KEY,Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(6000)});
  if(!reply.ok)throw new Error(path+' returned '+reply.status);
  return reply.status===204?null:reply.json();
};
const email='author'+Date.now()+'@fixture.test';
await api('otp',{email,create_user:true});
let message;
for(let attempt=0;attempt<15;attempt++){
  const inbox=await (await fetch(mail+'messages')).json();
  message=inbox.messages.find(item=>item.To.some(to=>to.Address===email));
  if(message)break;
  await new Promise(resolve=>setTimeout(resolve,300));
}
assert.ok(message,'OTP email arrived in Mailpit');
const {HTML}=await (await fetch(mail+'message/'+message.ID)).json();
assert.ok(HTML.includes('Код для входа во FRAKTUM Literary'),'Expected the Russian code template');
const token=HTML.match(/<strong>([0-9]{6})<\/strong>/)?.[1];
assert.ok(token,'Expected a numeric code');
const session=await api('verify',{email,token,type:'email'});
assert.equal((await api('user',undefined,session.access_token)).id,session.user.id);
const fresh=await api('token?grant_type=refresh_token',{refresh_token:session.refresh_token});
assert.ok(fresh.refresh_token);
const logout=await fetch(endpoint+'logout',{method:'POST',
  headers:{apikey:config.ANON_KEY,Authorization:'Bearer '+fresh.access_token}});
assert.ok(logout.ok);
const revoked=await fetch(endpoint+'token?grant_type=refresh_token',{method:'POST',
  headers:{apikey:config.ANON_KEY,'Content-Type':'application/json'},body:JSON.stringify({refresh_token:fresh.refresh_token})});
assert.equal(revoked.ok,false);
assert.equal((await fetch(endpoint+'admin/users')).status,404);
console.log('Real GoTrue / Mailpit: Russian numeric OTP, login, refresh, revoke and excluded admin route passed');
