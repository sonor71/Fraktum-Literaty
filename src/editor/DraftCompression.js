import {deflateSync,inflateSync,strFromU8,strToU8} from 'fflate';

const encoding='deflate-1';

export function encodeDraftRecovery(serialized,mutation){
  const data=strFromU8(deflateSync(strToU8(serialized),{level:1}),true);
  return JSON.stringify({encoding,mutation,data});
}

export function decodeDraftRecovery(raw){
  const entry=JSON.parse(raw);
  return entry?.encoding===encoding?JSON.parse(strFromU8(inflateSync(strToU8(entry.data,true)))):entry;
}
