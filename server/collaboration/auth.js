import {CollaborationError} from './store.js';

export function supabaseAuthenticator({url,key,privateNetwork=false}){
  const endpoint=privateNetwork?new URL('http://auth:9999/user'):new URL('/auth/v1/user',url);
  if(!privateNetwork&&endpoint.protocol!=='https:'&&!(endpoint.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))){
    throw new Error('Supabase Auth requires HTTPS outside localhost');
  }
  return async token=>{
    let claims;
    try{
      const parts=token.split('.');
      if(parts.length!==3)throw new Error();
      claims=JSON.parse(Buffer.from(parts[1],'base64url').toString());
    }catch{throw new CollaborationError('session');}
    if(!Number.isSafeInteger(claims.exp)||claims.exp*1000<=Date.now())throw new CollaborationError('session');
    const response=await fetch(endpoint,{headers:{apikey:key,authorization:`Bearer ${token}`},signal:AbortSignal.timeout(5000),redirect:'error'});
    if(!response.ok){
      if([401,403].includes(response.status))throw new CollaborationError('session');
      throw new Error('Auth temporarily unavailable');
    }
    const user=await response.json();
    if(!user.id||user.id!==claims.sub||user.is_anonymous)throw new CollaborationError('session');
    return {id:user.id,expiresAt:claims.exp*1000};
  };
}
