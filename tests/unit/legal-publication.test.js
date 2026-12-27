import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRuntimeConfig,parseEnvFile,serializeRuntimeConfig} from '../../scripts/runtime-config.mjs';
import {approvedCheckoutVersion,loadLegalPublication} from '../../scripts/legal-publication.mjs';

test('runtime includes only individually approved legal material and explicit public fields',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'literary-legal-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const filename=join(dir,'publication.json');
  const merchant={approved:false,npdConfirmed:false,name:'PRIVATE_DRAFT',inn:'000000000000',
    email:'pay@example.test',phone:'+70000000000'};
  const offer={approved:true,version:'2026.1',text:'Approved plain text </script>'};
  const source={merchant,documents:{offer,privacy:{approved:false,text:'DRAFT_PRIVACY'}}};
  const save=()=>writeFile(filename,JSON.stringify(source));
  const env={VITE_SUPABASE_URL:'https://fixture.example.test',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',
    LIT_PUBLIC_LEGAL_FILE:filename,YOOKASSA_LIVE_SECRET_KEY:'SERVER_ONLY'};
  await save();
  const privateConfig=serializeRuntimeConfig(createRuntimeConfig(env));
  assert.doesNotMatch(privateConfig,/PRIVATE_DRAFT|DRAFT_PRIVACY|SERVER_ONLY|<\/script>/);
  assert.match(privateConfig,/Approved plain text/);
  assert.equal(approvedCheckoutVersion(loadLegalPublication(filename)),null);

  merchant.approved=true;merchant.npdConfirmed=true;
  source.documents={offer,privacy:offer,terms:offer,'subscription-terms':offer};
  await save();
  const approved=loadLegalPublication(filename);
  assert.equal(approvedCheckoutVersion(approved),'2026.1');
  assert.deepEqual(Object.keys(approved.merchant),['name','inn','email','phone']);

  merchant.supportByEmail=true;
  await save();
  assert.equal(loadLegalPublication(filename).merchant.supportByEmail,true);

  merchant.passport='never public';
  await save();
  assert.throws(()=>loadLegalPublication(filename),/Invalid approved public merchant details/);
  delete merchant.passport;
  merchant.npdConfirmed=false;
  await save();
  assert.throws(()=>loadLegalPublication(filename),/Invalid approved public merchant details/);
});

test('TatNet can read approved JSON from environment or dotenv without a publication file',()=>{
  const merchant={approved:true,npdConfirmed:true,name:'Тестовый Получатель',inn:'000000000000',
    email:'pay@example.test',phone:'+70000000000',supportByEmail:true};
  const json=JSON.stringify({merchant,documents:{terms:{approved:false,text:'DRAFT_TERMS'}}});
  const env={VITE_SUPABASE_URL:'https://fixture.example.test',VITE_SUPABASE_PUBLISHABLE_KEY:'sb_publishable_fixture',
    LIT_PUBLIC_LEGAL_FILE:'/fixture/file-does-not-exist.json',BILLING_MODE:'off',YOOKASSA_LIVE_SECRET_KEY:'SERVER_ONLY'};
  const direct=createRuntimeConfig({...env,LIT_PUBLIC_LEGAL_JSON:json});
  const imported=createRuntimeConfig({...env,...parseEnvFile("LIT_PUBLIC_LEGAL_JSON='"+json+"'")});
  assert.deepEqual(imported.legal,direct.legal);
  assert.equal(direct.legal.merchant.name,merchant.name);
  assert.equal(direct.legal.merchant.supportByEmail,true);
  assert.deepEqual(direct.legal.documents,{});
  assert.equal(approvedCheckoutVersion(direct.legal),null);
  assert.doesNotMatch(serializeRuntimeConfig(direct),/DRAFT_TERMS|SERVER_ONLY|LIT_PUBLIC_LEGAL_JSON/);
  assert.throws(()=>createRuntimeConfig({...env,LIT_PUBLIC_LEGAL_JSON:'{ INVALID_PRIVATE_JSON'}),{
    message:'Invalid JSON in LIT_PUBLIC_LEGAL_JSON'
  });
  assert.throws(()=>loadLegalPublication('',{json:' '.repeat(600_001)+json}),/LIT_PUBLIC_LEGAL_JSON is too large/);
});
