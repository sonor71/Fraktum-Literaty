import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {verifyPaymentWebhook} from '../../server/monetization/BillingBridge.js';

test('billing webhook verifies exact bytes, signing time and authentication',()=>{
  const now=1890000000000;
  const time=String(now/1000);
  const key='synthetic-integration-key-for-webhook-verification';
  const raw=Buffer.from('{"order":"fixture","amount":19900}');
  const signature=createHmac('sha256',key).update(time+'.').update(raw).digest('hex');
  assert.equal(verifyPaymentWebhook(raw,time,signature,key,now),true);
  assert.equal(verifyPaymentWebhook(Buffer.from(raw+' '),time,signature,key,now),false);
  assert.equal(verifyPaymentWebhook(raw,time,signature,key,now+301000),false);
  assert.equal(verifyPaymentWebhook(raw,time,'not-a-signature',key,now),false);
});
