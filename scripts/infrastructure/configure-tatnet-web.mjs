import {mkdir,rename,writeFile,chmod} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {createRuntimeConfig,serializeRuntimeConfig} from '../runtime-config.mjs';

const {values}=parseArgs({options:{directory:{type:'string'}}});
if(!values.directory)throw new Error('Provide --directory for the frontend-only deployment');
const dir=resolve(values.directory);
const runtime=createRuntimeConfig({...process.env,VITE_RTC_INDEPENDENT:'true'});
if(runtime.VITE_ENABLE_DEMO_DATA==='true')throw new Error('Disable demo data for the TatNet deployment');
if(runtime.VITE_TURN_CREDENTIAL)throw new Error('TatNet requires server-issued TURN credentials');
const publishable=runtime.VITE_SUPABASE_PUBLISHABLE_KEY;
if(!publishable.startsWith('sb_publishable_')){
  const claims=JSON.parse(Buffer.from(publishable.split('.')[1],'base64url').toString('utf8'));
  if(claims.role!=='anon')throw new Error('The TatNet browser key must have the anon role');
}

const endpoints=['VITE_SUPABASE_URL','VITE_COLLABORATION_URL','VITE_COMMUNICATION_URL'];
const origins=new Set(endpoints.filter(key=>runtime[key]).map(key=>new URL(runtime[key]).origin));
origins.add(new URL(runtime.VITE_SUPABASE_URL).origin.replace(/^http/,'ws'));
if(process.env.LIT_TATNET_LIVEKIT_URL){
  const liveKit=new URL(process.env.LIT_TATNET_LIVEKIT_URL);
  if(liveKit.protocol!=='wss:'||liveKit.username||liveKit.password||liveKit.search||liveKit.hash)throw new Error('Expected a public WSS URL for LiveKit');
  origins.add(liveKit.origin);
  origins.add(liveKit.origin.replace(/^wss:/,'https:'));
}
if([...origins].some(origin=>!/^(?:https?|wss?):\/\/[a-z0-9.:\[\]-]+$/i.test(origin))){
  throw new Error('Invalid public connection origin');
}
const policy=[
  "default-src 'self'","base-uri 'none'","frame-ancestors 'none'","object-src 'none'",
  "script-src 'self'","style-src 'self' 'unsafe-inline'","img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:","font-src 'self' data:",
  "connect-src 'self' "+[...origins].join(' '),"worker-src 'self' blob:","frame-src 'self' blob:"
].join('; ');
const nginx=`server {
    listen 80 default_server;
    server_name _;
    root /usr/share/nginx/html;
    server_tokens off;
    access_log /dev/stdout literary_metrics;
    error_log /dev/stderr crit;
    gzip on;
    gzip_types application/javascript application/json application/manifest+json text/css image/svg+xml;
    add_header X-Content-Type-Options nosniff always;
    add_header Referrer-Policy no-referrer always;
    add_header Content-Security-Policy "${policy}" always;
    expires -1;
    location = /healthz { default_type text/plain; return 200 "ok"; }
    location = /build-info.json { try_files $uri =404; }
    location = /runtime-config.js {
        alias /run/literary/public/runtime-config.js;
        expires off;
        add_header Cache-Control no-store always;
        add_header X-Content-Type-Options nosniff always;
    }
    location ~ ^/(auth|rest|storage|realtime|v1|collaboration)(/|$) { return 404; }
    location /src/ { try_files $uri =404; }
    location /assets/ { try_files $uri =404; }
    location /icons/ { try_files $uri =404; }
    error_page 503 /maintenance.html;
    location = /maintenance.html { internal; }
    location / {
        if (-f /run/literary/public/maintenance) { return 503; }
        try_files $uri /index.html;
    }
}
`;
await mkdir(dir,{recursive:true});
await chmod(dir,0o755);
for(const [name,data] of Object.entries({'site.conf':nginx,'runtime-config.js':serializeRuntimeConfig(runtime)})){
  const temporary=dir+'/'+name+'.'+process.pid;
  await writeFile(temporary,data,{flag:'wx',mode:0o644});
  await chmod(temporary,0o644);
  await rename(temporary,dir+'/'+name);
}
console.log('Frontend configuration generated');
