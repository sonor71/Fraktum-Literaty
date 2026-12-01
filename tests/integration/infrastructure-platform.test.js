import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {administrationDatabase,author,reader,outsider,legacyClub} from '../helpers/administration-database.js';

let db;
test.before(async()=>{
  db=await administrationDatabase();
  await db.admin(async sql=>{
    await sql.exec("CREATE ROLE literary_worker NOLOGIN; ALTER TABLE public.lit_calls ADD COLUMN status text NOT NULL DEFAULT 'ringing'");
    await sql.exec(await readFile(new URL('../../infra/self-host/db/operations.sql',import.meta.url),'utf8').then(text=>text.replace(/^\\set[^\n]*\n/m,'')));
  });
});
test.after(async()=>{await db?.close();});

test('the dedicated worker delivers an upcoming event once and cleans old invitations',async()=>{
  const event=crypto.randomUUID();
  await db.admin(async sql=>{
    await sql.query(`INSERT INTO lit_private.community_events(id,club_id,organizer_id,type,title,description,rules,starts_at)
      VALUES($1,$2,$3,'reading','Fixture','','',now()+interval '20 minutes')`,[event,legacyClub,author]);
    await sql.query('INSERT INTO lit_private.community_event_attendees(event_id,user_id) VALUES($1,$2)',[event,reader]);
    await sql.query(`INSERT INTO lit_private.community_invitations(community_id,user_id,expires_at)
      VALUES($1,$2,now()-interval '10 days')`,[legacyClub,outsider]);
    await sql.exec('SET ROLE literary_worker');
    try{
      assert.deepEqual((await sql.query('SELECT literary_ops.tick() AS result')).rows[0].result,{reminders:1,expiredInvites:1});
      assert.deepEqual((await sql.query('SELECT literary_ops.tick() AS result')).rows[0].result,{reminders:0,expiredInvites:0});
      await assert.rejects(sql.query('SELECT * FROM public.lit_messages'),{code:'42501'});
    }finally{await sql.exec('RESET ROLE');}
    const result=await sql.query("SELECT count(*)::int AS total FROM public.lit_notifications WHERE user_id=$1 AND kind='community_event_reminder'",[reader]);
    assert.equal(result.rows[0].total,1);
  });
});

test('temporary relay eligibility requires an active direct call and obeys moderation',async()=>{
  const conversation=crypto.randomUUID(),call=crypto.randomUUID();
  await db.admin(async sql=>{
    await sql.query("INSERT INTO public.lit_conversations(id,conversation_type,created_by) VALUES($1,'direct',$2)",[conversation,author]);
    await sql.query('INSERT INTO public.lit_conversation_members(conversation_id,user_id) VALUES($1,$2),($1,$3)',[conversation,author,reader]);
    await sql.query('INSERT INTO public.lit_calls(id,conversation_id,started_by) VALUES($1,$2,$3)',[call,conversation,author]);
    const access=async actor=>(await sql.query('SELECT lit_private.infra_turn_allowed($1,$2) AS allowed',[call,actor])).rows[0].allowed;
    assert.equal(await access(reader),true);
    assert.equal(await access(outsider),false);
    await sql.query(`INSERT INTO lit_private.admin_sanctions(user_id,kind,reason,decided_by)
      VALUES($1,'calls','Fixture denial',$2)`,[reader,author]);
    assert.equal(await access(reader),false);
    await sql.query("UPDATE public.lit_calls SET status='ended' WHERE id=$1",[call]);
    assert.equal(await access(author),false);
  });
});
