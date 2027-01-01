import {createHmac,randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile,rename,stat,chmod} from 'node:fs/promises';
import {isIP} from 'node:net';
import {existsSync} from 'node:fs';
import {basename,resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {createRuntimeConfig,parseEnvFile,serializeRuntimeConfig} from '../runtime-config.mjs';

const {values:args}=parseArgs({options:{
  directory:{type:'string'},mode:{type:'string'},site:{type:'string'},rtc:{type:'string'},
  ip:{type:'string'},commit:{type:'string'},build:{type:'string'},registry:{type:'string'},
  certificate:{type:'string'},acme:{type:'string'},'mail-port':{type:'string'},refresh:{type:'boolean'}
}});
const secret=()=>randomBytes(32).toString('base64url');
function jwt(role,key){
  const packed=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
  const body=packed({alg:'HS256',typ:'JWT'})+'.'+packed({iss:'supabase',role,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+365*86400});
  return body+'.'+createHmac('sha256',key).update(body).digest('base64url');
}
async function put(file,value,mode){
  const temp=file+'.'+process.pid;
  await writeFile(temp,value,{mode,flag:'wx'});
  await chmod(temp,mode);
  await rename(temp,file);
}
function baseURL(value,protocols){
  const url=new URL(value);
  if(!protocols.includes(url.protocol)||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new Error('Expected an origin URL');
  return url;
}
const fileSafe=value=>typeof value==='string'&&/^[/a-zA-Z0-9._-]+$/.test(value);
if(!args.directory||!['staging','production'].includes(args.mode)||!args.site||!args.rtc||
   !/^[a-f0-9]{40}$/.test(args.commit||'')||!/^[-a-zA-Z0-9._]{1,75}$/.test(args.build||'')){
  throw new Error('Use --directory, --mode staging|production, --site, --rtc, --commit and --build');
}
const deploy=resolve(args.directory);
if(!fileSafe(deploy))throw new Error('Deployment directory must use simple Linux path characters');
const production=args.mode==='production';
const site=baseURL(args.site,[production?'https:':'http:']);
const rtc=baseURL(args.rtc,[production?'wss:':'ws:']);
if(production){
  const hostname=/^(?:[a-z0-9]+(?:-[a-z0-9]+)*\.)+[a-z]{2,}$/;
  if(![site,rtc].every(url=>hostname.test(url.hostname)&&!url.port)||site.hostname===rtc.hostname||isIP(args.ip||'')!==4||
     !fileSafe(args.certificate)||!fileSafe(args.acme)||!args.certificate.startsWith('/')||!args.acme.startsWith('/')){
    throw new Error('Production requires separate website/RTC DNS names, public IPv4 and absolute ACME and certificate paths');
  }
}else if([site,rtc].some(url=>url.hostname!=='127.0.0.1'||!url.port)){
  throw new Error('Staging is isolated on explicit 127.0.0.1 ports');
}
const registry=args.registry||'fraktum-literary';
if(!/^[a-z0-9][a-z0-9/._:-]*$/.test(registry))throw new Error('Invalid image namespace');
await mkdir(deploy,{mode:0o700,recursive:true});
if((await stat(deploy)).mode&0o077)throw new Error('Deployment directory must have mode 0700');
await mkdir(deploy+'/public',{mode:0o755,recursive:true});
await chmod(deploy+'/public',0o755);
const envFile=deploy+'/stack.env';
let env={};
if(args.refresh){
  if((await stat(envFile)).mode&0o077)throw new Error('stack.env must be private');
  env=parseEnvFile(await readFile(envFile,'utf8'));
  if(env.DEPLOY_MODE!==args.mode||env.SITE_URL!==site.origin||env.LIVEKIT_PUBLIC_URL!==rtc.origin)throw new Error('Refresh requires the original instance and origins');
}else{
  const passwords=['POSTGRES','AUTH_DB','REST_DB','STORAGE_DB','REALTIME_DB','COLLAB_DB','VOICE_DB','BOT_DB','WORKER_DB'];
  for(const name of passwords)env[name+'_PASSWORD']=secret();
  Object.assign(env,{JWT_SECRET:secret(),REALTIME_DB_ENC_KEY:randomBytes(8).toString('hex'),REALTIME_SECRET_KEY_BASE:secret()+secret(),
    REALTIME_RELEASE_COOKIE:secret(),LIVEKIT_API_KEY:'literary_'+randomBytes(6).toString('hex'),LIVEKIT_API_SECRET:secret(),TURN_SHARED_SECRET:secret(),
    SMTP_FROM:production?'replace@'+site.hostname:'literary@local.test',SMTP_HOST:production?'REPLACE_ME':'mailpit',
    SMTP_PORT:production?'587':'1025',SMTP_USER:'',SMTP_PASSWORD:'',DEPLOY_MODE:args.mode,
    BACKUP_INSTANCE:randomBytes(16).toString('hex')});
  env.ANON_KEY=jwt('anon',env.JWT_SECRET);
  env.SERVICE_ROLE_KEY=jwt('service_role',env.JWT_SECRET);
  await writeFile(envFile,'',{mode:0o600,flag:'wx'});
}
Object.assign(env,{DEPLOY_DIR:deploy,SITE_URL:site.origin,LIVEKIT_PUBLIC_URL:rtc.origin,COMMIT_SHA:args.commit,BUILD_ID:args.build,
  WEB_IMAGE:`${registry}-web:${args.commit}`,SERVICES_IMAGE:`${registry}-services:${args.commit}`,
  LOCAL_WEB_PORT:site.port,LOCAL_RTC_PORT:rtc.port,LOCAL_MAIL_PORT:args['mail-port']||'8825',
  TURN_PUBLIC_URLS:production?`turn:${rtc.hostname}:3478?transport=udp,turns:${rtc.hostname}:5349?transport=tcp`:'',
  CERTIFICATE_DIR:production?args.certificate:'',ACME_WEBROOT:production?args.acme:''});
const ports=['LOCAL_WEB_PORT','LOCAL_RTC_PORT','LOCAL_MAIL_PORT'].map(k=>Number(env[k]));
if(!production&&(ports.some(p=>!Number.isInteger(p)||p<1024||p>65535)||new Set(ports).size!==3))throw new Error('Choose three distinct staging ports above 1023');
const collab=production?`wss://${site.host}`:`ws://${site.host}`;
const legalDir=deploy+'/legal';
await mkdir(legalDir,{mode:0o755,recursive:true});
const legalFile=legalDir+'/publication.json';
const runtime=createRuntimeConfig({VITE_SUPABASE_URL:site.origin,VITE_SUPABASE_PUBLISHABLE_KEY:env.ANON_KEY,
  VITE_COLLABORATION_URL:collab,VITE_COMMUNICATION_URL:site.origin,VITE_RTC_INDEPENDENT:'true',
  VITE_ENABLE_PREMIUM:env.VITE_ENABLE_PREMIUM,VITE_ENABLE_ADS:env.VITE_ENABLE_ADS,
  LIT_PUBLIC_LEGAL_FILE:existsSync(legalFile)?legalFile:''});
await put(deploy+'/public/runtime-config.js',serializeRuntimeConfig(runtime),0o644);
const rtcConfig=production?`  node_ip: ${args.ip}\n`:'  node_ip: 127.0.0.1\n';
await put(deploy+'/livekit.yaml',`port: 7880\nbind_addresses: ["0.0.0.0"]\nrtc:\n  tcp_port: 7881\n  udp_port: 7882\n  use_external_ip: false\n${rtcConfig}room:\n  max_participants: 10\nlogging:\n  level: warn\nkeys:\n  ${env.LIVEKIT_API_KEY}: ${env.LIVEKIT_API_SECRET}\n`,0o644);
if(production){
  await put(deploy+'/turn.conf',`realm=${rtc.hostname}\nfingerprint\nuse-auth-secret\nstatic-auth-secret=${env.TURN_SHARED_SECRET}\nlistening-port=3478\ntls-listening-port=5349\nlistening-ip=${args.ip}\nrelay-ip=${args.ip}\nmin-port=49160\nmax-port=49259\ncert=/run/literary/tls/${rtc.hostname}/fullchain.pem\npkey=/run/literary/tls/${rtc.hostname}/privkey.pem\nno-loopback-peers\ndenied-peer-ip=10.0.0.0-10.255.255.255\ndenied-peer-ip=172.16.0.0-172.31.255.255\ndenied-peer-ip=192.168.0.0-192.168.255.255\ndenied-peer-ip=169.254.0.0-169.254.255.255\nno-multicast-peers\nno-cli\nno-dtls\nstale-nonce=600\nuser-quota=8\ntotal-quota=100\nmax-bps=3000000\nlog-file=stdout\n`,0o644);
  const acme='location ^~ /.well-known/acme-challenge/ { root /srv/acme; try_files $uri =404; }';
  const tls=hostname=>`listen 443 ssl;\n    server_name ${hostname};\n    ssl_certificate /run/literary/tls/${hostname}/fullchain.pem;\n    ssl_certificate_key /run/literary/tls/${hostname}/privkey.pem;\n    ssl_protocols TLSv1.2 TLSv1.3;`;
  const content=`server { listen 80 default_server; server_name _; return 444; }
server {
    listen 80;
    server_name ${site.hostname} ${rtc.hostname};
    ${acme}
    location / { return 308 https://$host$request_uri; }
}
server {
    ${tls(site.hostname)}
    include /etc/nginx/routes.conf;
}
server {
    ${tls(rtc.hostname)}
    access_log /dev/stdout literary_metrics;
    error_log /dev/stderr crit;
    location / {
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $literary_connection;
        proxy_read_timeout 75s;
        limit_conn literary_sockets 30;
        set $upstream http://livekit:7880;
        proxy_pass $upstream;
    }
}
`;
  await put(deploy+'/nginx-tls.conf',content,0o644);
}
await put(envFile,Object.entries(env).map(([key,value])=>{
  if(/[\r\n]/.test(value))throw new Error('Unexpected multiline config field '+key);
  return key+"='"+String(value).replaceAll("'","\\'")+"'";
}).join('\n')+'\n',0o600);
console.log('Deployment configuration prepared:',basename(deploy),args.mode);
