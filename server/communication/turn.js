import {createHmac} from 'node:crypto';

// coturn shared-secret authentication uses an expiry-prefixed username and HMAC-SHA1.
export function createTurnIssuer({urls='',secret,permitted,now=Date.now}){
  const relayURLs=urls.split(',').map(value=>value.trim()).filter(Boolean);
  if(relayURLs.length&&(!secret||secret.length<32||relayURLs.some(url=>!/^turns?:[a-zA-Z0-9.-]+:\d+\?transport=(?:udp|tcp)$/.test(url)))){
    throw new Error('Configure valid TURN URLs and a private shared secret');
  }
  return async (call,actor)=>{
    if(!relayURLs.length)return {iceServers:[]};
    if(!(await permitted(call,actor.id)))throw Object.assign(new Error('Call unavailable'),{code:'42501'});
    const expires=Math.floor(Math.min(actor.expiresAt,now()+3600_000)/1000);
    const username=expires+':'+actor.id;
    const credential=createHmac('sha1',secret).update(username).digest('base64');
    return {iceServers:[{urls:relayURLs,username,credential}],expires};
  };
}
