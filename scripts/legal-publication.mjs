import fs from 'node:fs';
import {legalDocuments} from '../src/legal/routes.js';

function exactKeys(value,keys){
  return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(key=>keys.includes(key));
}

function requiredText(value,min,max){
  return typeof value==='string'&&value.trim().length>=min&&value.length<=max;
}

function readMerchant(merchant){
  if(!merchant?.approved)return undefined;
  if(!exactKeys(merchant,['approved','name','inn','npdConfirmed','email','phone','supportByEmail'])||merchant.approved!==true||
    merchant.npdConfirmed!==true||
    (merchant.supportByEmail!==undefined&&typeof merchant.supportByEmail!=='boolean')||!requiredText(merchant.name,3,200)||/[<>\r\n]/.test(merchant.name)||
    typeof merchant.inn!=='string'||!/^\d{12}$/.test(merchant.inn)||
    typeof merchant.email!=='string'||merchant.email.length>254||!/^[a-z\d._%+-]+@[a-z\d.-]+\.[a-z]{2,}$/i.test(merchant.email)||
    typeof merchant.phone!=='string'||!/^\+[1-9]\d{7,14}$/.test(merchant.phone)){
    throw new Error('Invalid approved public merchant details');
  }
  return {name:merchant.name.trim(),inn:merchant.inn,email:merchant.email,phone:merchant.phone,
    ...(merchant.supportByEmail?{supportByEmail:true}:{})};
}

function parseLegalPublication(value,sourceName){
  if(Buffer.byteLength(value,'utf8')>600_000)throw new Error(sourceName+' is too large');
  let source;
  try{source=JSON.parse(value);}
  catch{throw new Error('Invalid JSON in '+sourceName);}
  if(!exactKeys(source,['merchant','documents'])||
    !exactKeys(source.documents??{},Object.keys(legalDocuments)))throw new Error('Unknown legal publication field');
  const merchant=readMerchant(source.merchant);
  const documents={};
  for(const key of Object.keys(legalDocuments)){
    const entry=source.documents?.[key];
    if(!entry?.approved)continue;
    if(!exactKeys(entry,['approved','version','text'])||entry.approved!==true||
      typeof entry.version!=='string'||!/^[-a-zA-Z0-9._]{1,80}$/.test(entry.version)||
      entry.version.startsWith('sandbox-')||!requiredText(entry.text,1,24000)){
      throw new Error('Invalid approved legal document: '+key);
    }
    documents[key]={version:entry.version,text:entry.text};
  }
  return {merchant,documents};
}

export function loadLegalPublication(filename,{json}={}){
  if(json?.trim())return parseLegalPublication(json,'LIT_PUBLIC_LEGAL_JSON');
  if(!filename)return {documents:{}};
  if(fs.statSync(filename).size>600_000)throw new Error('Legal publication file is too large');
  return parseLegalPublication(fs.readFileSync(filename,'utf8'),'LIT_PUBLIC_LEGAL_FILE');
}

export function approvedCheckoutVersion(publication){
  if(!publication.merchant||!Object.keys(legalDocuments).every(key=>publication.documents[key]))return null;
  return publication.documents['subscription-terms'].version;
}
