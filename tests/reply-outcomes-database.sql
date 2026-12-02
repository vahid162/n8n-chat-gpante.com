-- Isolated test database after 011. All fixtures roll back, with no model calls.
BEGIN;
SET LOCAL ROLE gpante_chat_app;
DO $$
DECLARE sid TEXT:=repeat('a',64); cid TEXT:=repeat('b',64); rid TEXT; result JSONB; summary JSONB;
  end_event JSONB:=jsonb_build_object('event','execution','workflowVersion','1.11.1',
    'sourceRevision',repeat('a',64),'modelRounds',2,'toolCalls',1);
  fallback_event JSONB:='{"event":"rejection","code":"fallback_unverified_price"}';
  stamp TIMESTAMPTZ:=clock_timestamp();
BEGIN
  ASSERT current_database() IN ('gpante_chat_archive_test','gpante_chat_feature017_test'),'isolated database required';
  DELETE FROM gpante_chat.requests;
  DELETE FROM gpante_chat.request_counters;
  DELETE FROM gpante_chat.turns;
  DELETE FROM gpante_chat.send_guards;
  UPDATE gpante_chat.runtime SET enabled=true,pricing_valid_until=stamp+INTERVAL '1 day';

  INSERT INTO gpante_chat.turns(request_id,session_id,created_at,user_expires_at,status) VALUES
    (md5('historic-fallback'),sid,stamp,stamp+INTERVAL '1 day','success'),
    (md5('historic-fulfilled'),sid,stamp,stamp+INTERVAL '1 day','success'),
    (md5('historic-unknown'),sid,stamp,stamp+INTERVAL '1 day','success'),
    (md5('historic-legacy'),sid,stamp,stamp+INTERVAL '1 day','legacy'),
    (md5('historic-pending'),sid,stamp,stamp+INTERVAL '1 day','pending'),
    (md5('historic-interrupted'),sid,stamp,stamp+INTERVAL '1 day','interrupted'),
    (md5('outside-window'),sid,stamp-INTERVAL '8 days',stamp+INTERVAL '1 day','success');
  INSERT INTO gpante_chat.search_diagnostics(request_id,events) VALUES
    (md5('historic-fallback'),jsonb_build_array(fallback_event,end_event)),
    (md5('historic-fulfilled'),jsonb_build_array(end_event)),
    (md5('historic-unknown'),'[]'),
    (md5('historic-interrupted'),jsonb_build_array(fallback_event)),
    (md5('outside-window'),jsonb_build_array(fallback_event));

  result:=gpante_chat.admit_v4(sid,cid,'sendMessage','fallback fixture',2,md5('send-fallback'),NULL,NULL,NULL);
  rid:=result->>'requestId';
  ASSERT result->>'allowed'='true','ordinary admission still works';
  -- The new Boolean is authoritative even when optional diagnostic events are rejected or pruned.
  result:=gpante_chat.finish_v5(rid,'fallback answer fixture','success',NULL,'{}',true);
  ASSERT result->>'saved'='true','fallback is still a successfully stored conversational reply';
  DELETE FROM gpante_chat.search_diagnostics WHERE request_id=rid;
  ASSERT (SELECT fallback_used AND status='success' FROM gpante_chat.turns WHERE request_id=rid),'marker survives diagnostic eviction';
  ASSERT gpante_chat.finish_v5(rid,'duplicate','success',NULL,'[]',false)->>'saved'='false','duplicate finish cannot change the marker';
  ASSERT (SELECT fallback_used FROM gpante_chat.turns WHERE request_id=rid),'original fallback marker remains';
  ASSERT (SELECT count(*)=2 FROM gpante_chat.histories WHERE turn_id=rid),'original exchange is persisted exactly once';

  result:=gpante_chat.admit_v4(sid,cid,'sendMessage','normal fixture',2,md5('send-fulfilled'),NULL,NULL,NULL);
  rid:=result->>'requestId';
  ASSERT gpante_chat.finish_v5(rid,'normal answer fixture','success',NULL,'[]',false)->>'saved'='true','fulfilled reply saves without diagnostics';
  ASSERT (SELECT fallback_used IS FALSE FROM gpante_chat.turns WHERE request_id=rid),'normal marker is explicit';
  result:=gpante_chat.admit_v4(sid,cid,'sendMessage','technical failure fixture',2,md5('send-error'),NULL,NULL,NULL);
  rid:=result->>'requestId';
  ASSERT gpante_chat.finish_v5(rid,NULL,'error','accounting_error',jsonb_build_array(fallback_event),true)->>'saved'='true','technical error remains technical';
  ASSERT (SELECT fallback_used IS NULL FROM gpante_chat.turns WHERE request_id=rid),'no outcome marker on error';

  summary:=gpante_chat.admin_api('{"operation":"getDiagnostics"}')->'summary';
  ASSERT summary->>'fulfilled'='2' AND summary->>'fallbacks'='2' AND summary->>'replyOutcomeUnknown'='2'
    AND summary->>'errors'='2' AND summary->>'total'='9','full seven-day window separates outcomes, errors, and unknowns';
  result:=gpante_chat.admin_api('{"operation":"getDiagnostics","search":"no matching diagnostics","status":"error","page":2}');
  ASSERT result->'summary'=summary AND result->'turns'='[]'::jsonb,'report filters only change detail rows';
  result:=gpante_chat.admit_v4(sid,cid,'loadPreviousSession',NULL,2,NULL,NULL,NULL,NULL);
  ASSERT NOT (result ?| ARRAY['fulfilled','fallbacks','replyOutcomeUnknown','summary']),'public session response omits diagnostic aggregates';
  ASSERT NOT has_function_privilege('public','gpante_chat.finish_v5(text,text,text,text,jsonb,boolean)','EXECUTE')
    AND NOT has_function_privilege('gpante_chat_admin','gpante_chat.finish_v5(text,text,text,text,jsonb,boolean)','EXECUTE'),
    'new finish function remains private';
END $$;

SET LOCAL ROLE gpante_chat_admin;
DO $$ BEGIN
  ASSERT gpante_chat.admin_api('{"operation":"getDiagnostics"}')#>>'{summary,fallbacks}'='2','existing administrator can read report';
END $$;
ROLLBACK;
