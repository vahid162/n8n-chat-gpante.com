-- Isolated test database after 012. All fixtures roll back, with no model calls.
BEGIN;
SET LOCAL ROLE gpante_chat_app;
SET LOCAL TIME ZONE 'Pacific/Honolulu';
DO $$
DECLARE s TEXT:=repeat('a',64); c TEXT:=repeat('b',64); rid TEXT; result JSONB; round INTEGER;
  before_used BIGINT; before_settled BIGINT; m DATE:=date_trunc('month',clock_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  ASSERT current_database() IN ('gpante_chat_archive_test','gpante_chat_feature017_test'),'isolated database required';
  UPDATE gpante_chat.runtime SET enabled=true,pricing_valid_until=clock_timestamp()+INTERVAL '1 day';
  result:=gpante_chat.admin_api('{"operation":"getDiagnostics"}');
  before_used:=(result#>>'{budget,usedNano}')::bigint;
  before_settled:=(result#>>'{budget,settledNano}')::bigint;
  rid:=gpante_chat.admit_v4(s,c,'sendMessage','model provider fixture',2,repeat('1',32),NULL,NULL,NULL)->>'requestId';
  ASSERT rid IS NOT NULL,'main admission succeeded';
  ASSERT gpante_chat.reserve_provider_call(rid,1,'deepseek',1)->>'allowed'='false','OpenAI always starts a turn';
  ASSERT gpante_chat.reserve_provider_call(rid,1,'openai',1)->>'allowed'='true','primary reservation allowed';
  ASSERT gpante_chat.reserve_provider_call(rid,1,'openai',1)->>'allowed'='false','duplicate primary blocked';
  ASSERT gpante_chat.reserve_provider_call(rid,2,'deepseek',1)->>'allowed'='false','no switch before settlement';
  ASSERT gpante_chat.reserve_provider_call(rid,2,'openai',2)->>'allowed'='false','unsettled predecessor blocks next round';
  ASSERT gpante_chat.settle_provider_call(rid,1,1000,300,1300,200,100,false) @>
    '{"confirmed":true,"usageKnown":true,"estimated":false}','OpenAI known usage settles';
  ASSERT (SELECT provider='openai' AND model='gpt-6.2-sol' AND month=m
    AND cost_nano=4670000 AND state='settled' AND cache_write_tokens=100
    FROM gpante_chat.model_calls WHERE request_id=rid AND call_index=1),'OpenAI charges cache reads, writes, uncached input and output exactly once';
  ASSERT gpante_chat.reserve_provider_call(rid,2,'deepseek',1)->>'allowed'='false','normal completion does not authorize switch';

  FOR round IN 2..3 LOOP
    ASSERT gpante_chat.reserve_provider_call(rid,round,'openai',round)->>'allowed'='true','normal next OpenAI round';
    ASSERT gpante_chat.settle_provider_call(rid,round,1000,300,1300,200,100,false)->>'confirmed'='true','settle OpenAI round';
  END LOOP;
  ASSERT gpante_chat.reserve_provider_call(rid,4,'openai',4)->>'allowed'='true','fourth OpenAI round can fail over';
  ASSERT gpante_chat.settle_provider_call(rid,4,NULL,NULL,NULL,NULL,NULL,true) @>
    '{"confirmed":true,"usageKnown":false,"estimated":true}','timeout records a committed estimate and authorizes switch';
  ASSERT gpante_chat.settle_provider_call(rid,4,0,0,0,0,0,false)->>'confirmed'='false','settlement is exactly once';
  ASSERT gpante_chat.reserve_provider_call(rid,5,'openai',4)->>'allowed'='false','cannot try OpenAI again after a switch';
  ASSERT gpante_chat.reserve_provider_call(rid,5,'deepseek',4)->>'allowed'='true','one additional attempt on the same logical round';
  UPDATE gpante_chat.model_calls SET created_at='2026-11-28 02:00:00+00' WHERE request_id=rid AND call_index=5;
  ASSERT gpante_chat.settle_provider_call(rid,5,1000,300,1300,200,NULL,true)->>'confirmed'='false','DeepSeek cannot authorize another switch';
  ASSERT gpante_chat.settle_provider_call(rid,5,1000,300,1300,200,NULL,false) @>
    '{"confirmed":true,"usageKnown":true,"estimated":false}','DeepSeek known off-peak usage settles';
  ASSERT (SELECT provider='deepseek' AND model='deepseek-flash' AND model_round=4
    AND cost_nano=300600 AND state='settled'
    FROM gpante_chat.model_calls WHERE request_id=rid AND call_index=5),'DeepSeek uses its own rates';
  ASSERT gpante_chat.reserve_provider_call(rid,6,'deepseek',4)->>'allowed'='false','five actual attempts is a hard limit';
  ASSERT gpante_chat.reserve_provider_call(rid,5,'deepseek',4)->>'allowed'='false','cannot charge the fallback twice';
  result:=gpante_chat.admin_api('{"operation":"getDiagnostics"}');
  ASSERT (result#>>'{budget,usedNano}')::bigint=before_used+1014310600
    AND (result#>>'{budget,settledNano}')::bigint=before_settled+14310600,'provider estimates and settled amounts roll up in the same report';
  ASSERT gpante_chat.finish_v5(rid,'one reply','success',NULL,'[]',false)->>'saved'='true','turn persists with the existing contract';
  ASSERT gpante_chat.finish_v5(rid,'another reply','success',NULL,'[]',false)->>'saved'='false','only one reply persists';
  ASSERT (SELECT calls=5 AND cost_nano=1014310600 AND NOT usage_complete FROM gpante_chat.turns WHERE request_id=rid),
    'archived turn includes both providers and flags the unknown attempt';

  rid:=gpante_chat.admit_v4(s,c,'sendMessage','early switch fixture',2,repeat('2',32),NULL,NULL,NULL)->>'requestId';
  ASSERT gpante_chat.reserve_provider_call(rid,1,'openai',1)->>'allowed'='true','another turn starts with OpenAI';
  ASSERT gpante_chat.settle_provider_call(rid,1,1000,300,1300,NULL,NULL,true) @>
    '{"confirmed":true,"usageKnown":true,"estimated":true}','missing cache breakdown is estimated without losing known tokens';
  ASSERT gpante_chat.reserve_provider_call(rid,2,'deepseek',1)->>'allowed'='true','switch in first round';
  UPDATE gpante_chat.model_calls SET created_at='2026-12-01 02:00:00+00' WHERE request_id=rid AND call_index=2;
  ASSERT gpante_chat.settle_provider_call(rid,2,1000,300,1300,200,NULL,false) @>
    '{"confirmed":true,"usageKnown":true,"estimated":true}','apply conservative rate in a possible peak window';
  ASSERT (SELECT cost_nano=601200 AND cost_estimated AND state='settled' FROM gpante_chat.model_calls
    WHERE request_id=rid AND call_index=2),'DeepSeek peak pricing estimate remains separate from confirmed token usage';
  ASSERT gpante_chat.reserve_provider_call(rid,3,'openai',2)->>'allowed'='false','cannot switch back within a turn';
  ASSERT gpante_chat.reserve_provider_call(rid,3,'deepseek',2)->>'allowed'='true','known usage allows progression even when price is estimated';
  ASSERT gpante_chat.settle_provider_call(rid,3,NULL,NULL,NULL,NULL,NULL,false)->>'confirmed'='true','DeepSeek timeout also keeps its estimate';
  ASSERT gpante_chat.reserve_provider_call(rid,4,'deepseek',3)->>'allowed'='false','cannot retry failed DeepSeek or continue unknown usage';
  ASSERT gpante_chat.finish_v5(rid,NULL,'error','model_http_error','[]',false)->>'saved'='true','close the failed test turn';

  rid:=gpante_chat.admit_v4(s,c,'sendMessage','rollback fixture',2,repeat('3',32),NULL,NULL,NULL)->>'requestId';
  ASSERT gpante_chat.reserve_call(rid,1)->>'allowed'='true','the legacy DeepSeek-only workflow can still reserve';
  ASSERT gpante_chat.settle_call(rid,1,100,10,110)->>'confirmed'='true','the legacy DeepSeek-only workflow can still settle';
  ASSERT (SELECT cost_nano=42000 AND provider IS NULL FROM gpante_chat.model_calls WHERE request_id=rid AND call_index=1),
    'legacy cost and metadata are preserved';
  ASSERT NOT has_function_privilege('public','gpante_chat.reserve_provider_call(text,integer,text,integer)','EXECUTE')
    AND NOT has_function_privilege('gpante_chat_admin','gpante_chat.settle_provider_call(text,integer,integer,integer,integer,integer,integer,boolean)','EXECUTE'),
    'new writing functions are restricted to the application role';
END $$;
ROLLBACK;
