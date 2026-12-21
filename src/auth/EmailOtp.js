// Client-side backoff only. The server remains the source of truth for rate limits.
const MIN_WAIT_MS=60_000;

function retryDelay(value,now){
  if(typeof value!=='string'||!value.trim())return MIN_WAIT_MS;
  const seconds=Number(value);
  if(Number.isFinite(seconds)&&seconds>=0)return Math.max(MIN_WAIT_MS,seconds*1000);
  const timestamp=Date.parse(value);
  return Number.isFinite(timestamp)?Math.max(MIN_WAIT_MS,timestamp-now):MIN_WAIT_MS;
}

export function createEmailOtpGate({key='fraktum-email-otp',now=Date.now,storage}={}){
  let until=0;
  let busy=false;
  const persisted=()=>{try{return Number((storage??globalThis.localStorage)?.getItem(key))||0;}catch{return 0;}};
  const remainingSeconds=()=>Math.max(0,Math.ceil((Math.max(until,persisted())-now())/1000));
  const remember=milliseconds=>{
    until=Math.max(until,persisted(),now()+milliseconds);
    try{(storage??globalThis.localStorage)?.setItem(key,String(until));}catch{/* storage can be unavailable */}
  };
  return {
    remainingSeconds,
    async send(request){
      if(busy)throw new Error('Запрос кода уже выполняется.');
      if(remainingSeconds())throw new Error(`Подождите ${remainingSeconds()} с перед повторной отправкой кода.`);
      busy=true;
      try{
        const result=await request();
        remember(MIN_WAIT_MS);
        return result;
      }catch(error){
        if(error?.status===429){
          remember(retryDelay(error.retryAfter,now()));
          throw new Error('Слишком много запросов кода. Дождитесь окончания отсчёта; если серверный лимит сохранится, попробуйте позже.');
        }
        throw error;
      }finally{busy=false;}
    }
  };
}
