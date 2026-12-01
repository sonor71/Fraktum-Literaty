import {parseArgs} from 'node:util';
import {performance} from 'node:perf_hooks';
const {values}=parseArgs({options:{url:{type:'string'},path:{type:'string',multiple:true},requests:{type:'string'}}});
const origin=new URL(values.url||'http://127.0.0.1:8843');
if(!['127.0.0.1','localhost','[::1]'].includes(origin.hostname)||origin.username||origin.password){
  throw new Error('Load test runs only on an isolated loopback destination');
}
const paths=values.path||['/','/healthz','/auth/v1/health'];
if(paths.some(path=>!/^\/[a-zA-Z0-9/_?=%.&,-]*$/.test(path)||path.startsWith('//')))throw new Error('Invalid local request path');
const requests=Number(values.requests||'4');
if(!Number.isInteger(requests)||requests<1||requests>20)throw new Error('Use 1–20 requests per simulated client');
for(const concurrency of [10,50,100,300]){
  const times=[];
  const statuses={};
  const started=performance.now();
  await Promise.all(Array.from({length:concurrency},async(_,client)=>{
    for(let n=0;n<requests;n++){
      const before=performance.now();
      let status='error';
      try{
        const response=await fetch(new URL(paths[(client+n)%paths.length],origin),{
          redirect:'error',signal:AbortSignal.timeout(10_000),
          headers:process.env.LIT_BENCH_ANON?{apikey:process.env.LIT_BENCH_ANON,Authorization:'Bearer '+process.env.LIT_BENCH_ANON}:{}
        });
        await response.arrayBuffer();
        status=String(response.status);
      }catch{ /* status aggregates transport errors */ }
      statuses[status]=(statuses[status]||0)+1;
      times.push(performance.now()-before);
    }
  }));
  times.sort((a,b)=>a-b);
  const pct=p=>Number(times[Math.ceil(times.length*p)-1].toFixed(1));
  console.log(JSON.stringify({concurrency,total:times.length,statuses,p50ms:pct(.50),p95ms:pct(.95),elapsedMs:Math.round(performance.now()-started)}));
}
