import {Inflate,zipSync} from 'fflate';

export const archiveLimits={file:64*1024*1024,entry:48*1024*1024,expanded:192*1024*1024};
const decoder=new globalThis.TextDecoder('utf-8',{fatal:true});
const crcTable=Uint32Array.from({length:256},(_,index)=>{
  let value=index;
  for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value;
});
function crc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes)crc=(crc>>>8)^crcTable[(crc^byte)&255];
  return (crc^0xffffffff)>>>0;
}

export function archivePath(base,reference){
  if(!reference||/^(?:[a-z][a-z0-9+.-]*:|\/|\\)/i.test(reference)||/[\\\u0000-\u001f]/.test(reference))return null;
  const parts=base.split('/').slice(0,-1);
  for(const part of reference.split(/[?#]/,1)[0].split('/')){
    let decoded;
    try{decoded=decodeURIComponent(part);}catch{return null;}
    if(decoded==='..'){if(!parts.length)return null;parts.pop();}
    else if(decoded&&decoded!=='.'){
      if(/[\/\\\u0000-\u001f]/.test(decoded))return null;
      parts.push(decoded);
    }
  }
  return parts.join('/')||null;
}

export function readArchive(bytes,limits=archiveLimits){
  if(bytes.length>limits.file||bytes.length<22)throw new Error('Недопустимый размер архива');
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u16=(at)=>data.getUint16(at,true),u32=(at)=>data.getUint32(at,true);
  const broken=()=>new Error('Файл ZIP повреждён или использует неподдерживаемый формат');
  let end=-1;
  for(let at=bytes.length-22;at>=Math.max(0,bytes.length-65557);at--){
    if(u32(at)===0x06054b50&&at+22+u16(at+20)===bytes.length){end=at;break;}
  }
  if(end<0||u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10))throw broken();
  const count=u16(end+10),central=u32(end+16);
  if(count===65535||central+u32(end+12)!==end)throw broken();
  const entries=new Map();
  let cursor=central,total=0;
  for(let index=0;index<count;index++){
    if(cursor+46>end||u32(cursor)!==0x02014b50)throw broken();
    const flag=u16(cursor+8),method=u16(cursor+10),checksum=u32(cursor+16);
    const length=u32(cursor+20),size=u32(cursor+24),nameLength=u16(cursor+28),local=u32(cursor+42);
    const next=cursor+46+nameLength+u16(cursor+30)+u16(cursor+32);
    if(next>end||local+30>central||(flag&0x2041)||![0,8].includes(method)||u32(local)!==0x04034b50||u16(local+8)!==method||u16(local+6)!==flag)throw broken();
    const name=decoder.decode(bytes.subarray(cursor+46,cursor+46+nameLength));
    const localLength=u16(local+26),start=local+30+localLength+u16(local+28);
    const localName=decoder.decode(bytes.subarray(local+30,local+30+localLength));
    if(start+length>central||localName!==name||entries.has(name)||name.startsWith('/')||name.split('/').some(part=>part==='..'||part==='.')||/[\\\u0000-\u001f]/.test(name))throw broken();
    total+=size;
    if(size>limits.entry||total>limits.expanded)throw new Error('Архив превышает допустимый объём распаковки');
    entries.set(name,{method,checksum,length,size,start});
    cursor=next;
  }
  if(cursor!==end)throw broken();
  const released=new Map();
  return {
    names:[...entries.keys()],
    get(name){
      if(released.has(name))return released.get(name);
      const part=entries.get(name);
      if(!part)return undefined;
      const compressed=bytes.subarray(part.start,part.start+part.length);
      let output;
      if(part.method===0)output=compressed;
      else{
        output=new Uint8Array(part.size);
        let offset=0;
        const reader=new Inflate(chunk=>{
          if(offset+chunk.length>part.size)throw broken();
          output.set(chunk,offset);offset+=chunk.length;
        });
        // Bound the data a single inflate call can expand even when the
        // archive lies about the uncompressed length in its directory.
        if(!compressed.length)throw broken();
        for(let at=0;at<compressed.length;at+=8192){
          reader.push(compressed.subarray(at,at+8192),at+8192>=compressed.length);
        }
        if(offset!==part.size)throw broken();
      }
      if(output.length!==part.size||crc32(output)!==part.checksum)throw broken();
      released.set(name,output);
      return output;
    }
  };
}

export function writeArchive(files){return zipSync(files,{level:3});}
