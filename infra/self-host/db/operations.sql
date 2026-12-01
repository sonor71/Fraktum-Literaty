\set ON_ERROR_STOP on
BEGIN;
CREATE SCHEMA IF NOT EXISTS literary_ops;
REVOKE ALL ON SCHEMA literary_ops FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA literary_ops TO literary_worker;
CREATE TABLE IF NOT EXISTS literary_ops.event_deliveries (
  event_id uuid REFERENCES lit_private.community_events(id) ON DELETE CASCADE,
  user_id uuid REFERENCES public.lit_profiles(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  delivered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(event_id,user_id,starts_at)
);
CREATE TABLE IF NOT EXISTS literary_ops.worker_status (
  worker text PRIMARY KEY,
  last_success timestamptz NOT NULL,
  reminders integer NOT NULL,
  expired_invites integer NOT NULL
);
ALTER TABLE literary_ops.event_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE literary_ops.worker_status ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA literary_ops FROM PUBLIC, anon, authenticated;
CREATE INDEX IF NOT EXISTS community_events_reminder_time ON lit_private.community_events(starts_at,id) WHERE status='scheduled';
CREATE INDEX IF NOT EXISTS community_invites_expiry ON lit_private.community_invitations(expires_at);

CREATE OR REPLACE FUNCTION literary_ops.tick()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $$
DECLARE reminders integer; expired integer;
BEGIN
  WITH due AS (
    SELECT e.id,a.user_id,e.starts_at FROM lit_private.community_events e
    JOIN lit_private.community_event_attendees a ON a.event_id=e.id
    JOIN public.lit_community_members m ON m.community_id=e.club_id AND m.user_id=a.user_id AND m.status='active'
    JOIN public.lit_communities c ON c.id=e.club_id AND c.archived_at IS NULL
    WHERE e.status='scheduled' AND e.starts_at>now() AND e.starts_at<=now()+interval '1 hour'
      AND NOT lit_private.admin_blocked(a.user_id,'account')
      AND NOT EXISTS(SELECT FROM lit_private.admin_community_controls x WHERE x.community_id=c.id AND (x.blocked OR x.suspended))
      AND NOT EXISTS(SELECT FROM literary_ops.event_deliveries sent WHERE sent.event_id=e.id AND sent.user_id=a.user_id AND sent.starts_at=e.starts_at)
    ORDER BY e.starts_at,e.id,a.user_id LIMIT 250
  ), recorded AS (
    INSERT INTO literary_ops.event_deliveries(event_id,user_id,starts_at)
    SELECT id,user_id,starts_at FROM due ON CONFLICT DO NOTHING RETURNING event_id,user_id
  )
  INSERT INTO public.lit_notifications(user_id,actor_id,kind,title,body,entity_type,entity_id)
    SELECT r.user_id,e.organizer_id,'community_event_reminder','Скоро начнётся мероприятие','','community',e.club_id
    FROM recorded r JOIN lit_private.community_events e ON e.id=r.event_id;
  GET DIAGNOSTICS reminders=ROW_COUNT;

  DELETE FROM lit_private.community_invitations i WHERE EXISTS (
    SELECT FROM (SELECT community_id,user_id FROM lit_private.community_invitations
      WHERE expires_at<now()-interval '7 days' ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED) x
    WHERE x.community_id=i.community_id AND x.user_id=i.user_id
  );
  GET DIAGNOSTICS expired=ROW_COUNT;
  PERFORM lit_private.admin_purge_expired_evidence();
  INSERT INTO literary_ops.worker_status(worker,last_success,reminders,expired_invites)
    VALUES('literary',now(),reminders,expired) ON CONFLICT(worker) DO UPDATE SET last_success=excluded.last_success,
      reminders=excluded.reminders,expired_invites=excluded.expired_invites;
  RETURN jsonb_build_object('reminders',reminders,'expiredInvites',expired);
END
$$;
REVOKE ALL ON FUNCTION literary_ops.tick() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION literary_ops.tick() TO literary_worker;
GRANT SELECT(worker,last_success,reminders,expired_invites) ON literary_ops.worker_status TO literary_worker;
DROP POLICY IF EXISTS worker_heartbeat ON literary_ops.worker_status;
CREATE POLICY worker_heartbeat ON literary_ops.worker_status FOR SELECT TO literary_worker USING(worker='literary');

CREATE OR REPLACE FUNCTION lit_private.infra_turn_allowed(call_id uuid, actor uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$
  SELECT NOT lit_private.admin_blocked(actor,'calls') AND lit_private.admin_flag('voice')
    AND NOT lit_private.admin_flag('maintenance') AND EXISTS (
      SELECT FROM public.lit_calls c JOIN public.lit_conversation_members m ON m.conversation_id=c.conversation_id
      JOIN public.lit_conversations t ON t.id=c.conversation_id
      WHERE c.id=call_id AND t.conversation_type='direct' AND t.archived_at IS NULL
        AND c.status IN ('ringing','active') AND m.user_id=actor
    )
$$;
REVOKE ALL ON FUNCTION lit_private.infra_turn_allowed(uuid,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION lit_private.infra_turn_allowed(uuid,uuid) TO lit_voice_api;
COMMIT;
