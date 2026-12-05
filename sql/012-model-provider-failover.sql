-- Apply after 011 with Main drained. Legacy functions remain available for rollback.
BEGIN;
SET LOCAL ROLE gpante_chat_app;
SET LOCAL lock_timeout='5s';
SELECT pg_advisory_xact_lock(hashtext('gpante_chat_admission_v2'));
SELECT pg_advisory_xact_lock(hashtext('gpante_chat_money_v2'));
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM gpante_chat.requests WHERE NOT finished AND expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION 'Drain Main before applying model provider accounting';
  END IF;
END $$;

ALTER TABLE gpante_chat.model_calls
  DROP CONSTRAINT model_calls_call_index_check,
  ADD COLUMN provider TEXT,
  ADD COLUMN model TEXT,
  ADD COLUMN model_round INTEGER,
  ADD COLUMN cached_tokens INTEGER,
  ADD COLUMN cache_write_tokens INTEGER,
  ADD COLUMN cost_estimated BOOLEAN,
  ADD COLUMN switch_allowed BOOLEAN NOT NULL DEFAULT false,
  ADD CONSTRAINT model_calls_provider_attempt_check CHECK (
    call_index BETWEEN 1 AND 5
    AND num_nonnulls(provider,model,model_round) IN (0,3)
    AND (provider IS NULL AND call_index<=4 AND NOT switch_allowed
      OR model_round BETWEEN 1 AND 4 AND call_index BETWEEN model_round AND model_round+1
        AND (provider='openai' AND model='gpt-6.2-sol' AND call_index=model_round
          OR provider='deepseek' AND model='deepseek-flash' AND call_index=model_round+1 AND NOT switch_allowed))
  );

CREATE FUNCTION gpante_chat.reserve_provider_call(rid TEXT,ordinal INTEGER,provider TEXT,model_round INTEGER)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,gpante_chat AS $$
DECLARE ts TIMESTAMPTZ; config gpante_chat.runtime; previous gpante_chat.model_calls;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('gpante_chat_money_v2'));
  ts:=clock_timestamp();
  SELECT * INTO config FROM gpante_chat.runtime WHERE singleton;
  IF NOT FOUND OR NOT config.enabled OR config.pricing_valid_until<=ts THEN
    RETURN jsonb_build_object('allowed',false,'reason','pricing_review');
  END IF;
  IF ordinal IS NULL OR ordinal NOT BETWEEN 1 AND 5 OR model_round IS NULL OR model_round NOT BETWEEN 1 AND 4
    OR provider IS NULL OR provider NOT IN ('openai','deepseek')
    OR NOT EXISTS(SELECT 1 FROM gpante_chat.requests WHERE request_id=rid AND NOT finished AND expires_at>ts) THEN
    RETURN jsonb_build_object('allowed',false,'reason','expired_request');
  END IF;
  IF EXISTS(SELECT 1 FROM gpante_chat.model_calls WHERE request_id=rid AND call_index=ordinal) THEN
    RETURN jsonb_build_object('allowed',false,'reason','duplicate_or_unsettled');
  END IF;
  IF ordinal=1 THEN
    IF provider<>'openai' OR model_round<>1 THEN
      RETURN jsonb_build_object('allowed',false,'reason','duplicate_or_unsettled');
    END IF;
  ELSE
    SELECT * INTO previous FROM gpante_chat.model_calls WHERE request_id=rid AND call_index=ordinal-1;
    IF NOT FOUND OR previous.provider IS NULL OR previous.state='reserved' THEN
      RETURN jsonb_build_object('allowed',false,'reason','duplicate_or_unsettled');
    END IF;
    IF previous.switch_allowed THEN
      IF provider<>'deepseek' OR model_round<>previous.model_round THEN
        RETURN jsonb_build_object('allowed',false,'reason','duplicate_or_unsettled');
      END IF;
    ELSIF provider<>previous.provider OR model_round<>previous.model_round+1 OR previous.prompt_tokens IS NULL THEN
      RETURN jsonb_build_object('allowed',false,'reason','duplicate_or_unsettled');
    END IF;
  END IF;

  INSERT INTO gpante_chat.model_calls(request_id,call_index,month,created_at,cost_nano,provider,model,model_round)
    VALUES(rid,ordinal,date_trunc('month',ts AT TIME ZONE 'UTC')::date,ts,
      CASE provider WHEN 'openai' THEN 1000000000 ELSE 320000000 END,
      provider,CASE provider WHEN 'openai' THEN 'gpt-6.2-sol' ELSE 'deepseek-flash' END,model_round);
  RETURN jsonb_build_object('allowed',true);
END $$;

CREATE FUNCTION gpante_chat.settle_provider_call(rid TEXT,ordinal INTEGER,prompt_count INTEGER,
  completion_count INTEGER,total_count INTEGER,cached_count INTEGER,cache_write_count INTEGER,allow_switch BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,gpante_chat AS $$
DECLARE attempt gpante_chat.model_calls; utc_time TIMESTAMP; estimate BOOLEAN; known_usage BOOLEAN;
  peak_window BOOLEAN; cost BIGINT; cached INTEGER; writes INTEGER; regular INTEGER; openai BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('gpante_chat_money_v2'));
  SELECT * INTO attempt FROM gpante_chat.model_calls
    WHERE request_id=rid AND call_index=ordinal AND provider IS NOT NULL AND state='reserved';
  IF NOT FOUND OR allow_switch IS NULL OR (allow_switch AND attempt.provider<>'openai') THEN
    RETURN jsonb_build_object('confirmed',false);
  END IF;

  openai:=attempt.provider='openai';
  known_usage:=prompt_count IS NOT NULL AND completion_count IS NOT NULL AND total_count IS NOT NULL
    AND prompt_count BETWEEN 0 AND (CASE WHEN openai THEN 262144 ELSE 1048576 END)
    AND completion_count BETWEEN 0 AND (CASE WHEN openai THEN 32768 ELSE 1536 END)
    AND total_count=prompt_count::bigint+completion_count;
  cost:=attempt.cost_nano;
  estimate:=true;
  IF known_usage THEN
    cached:=CASE WHEN cached_count BETWEEN 0 AND prompt_count THEN cached_count END;
    writes:=CASE WHEN cache_write_count BETWEEN 0 AND prompt_count-coalesce(cached,0) THEN cache_write_count END;
    IF openai THEN
      -- A missing cache breakdown is billed conservatively at the 30-minute write rate.
      estimate:=cached IS NULL OR writes IS NULL;
      regular:=prompt_count-coalesce(cached,0)-coalesce(writes,prompt_count-coalesce(cached,0));
      cost:=coalesce(cached,0)::bigint*100
        +coalesce(writes,prompt_count-coalesce(cached,0))::bigint*2500
        +regular::bigint*2000+completion_count::bigint*10000;
    ELSE
      utc_time:=attempt.created_at AT TIME ZONE 'UTC';
      peak_window:=extract(isodow FROM utc_time)<=5 AND extract(hour FROM utc_time) IN (1,2,3,6,7,8,9);
      -- Chinese public holidays also bill off-peak. Use the higher rate when the weekday window could be peak.
      estimate:=cached IS NULL OR peak_window;
      writes:=NULL;
      cost:=(coalesce(cached,0)::bigint*3+(prompt_count-coalesce(cached,0))::bigint*150
        +completion_count::bigint*600)*(CASE WHEN peak_window THEN 2 ELSE 1 END);
    END IF;
  END IF;
  UPDATE gpante_chat.model_calls SET cost_nano=cost,state=CASE WHEN known_usage THEN 'settled' ELSE 'burned' END,
    prompt_tokens=CASE WHEN known_usage THEN prompt_count END,completion_tokens=CASE WHEN known_usage THEN completion_count END,
    cached_tokens=cached,cache_write_tokens=writes,cost_estimated=estimate,switch_allowed=allow_switch
    WHERE request_id=rid AND call_index=ordinal AND state='reserved';
  RETURN jsonb_build_object('confirmed',FOUND,'usageKnown',known_usage,'estimated',estimate);
END $$;

REVOKE ALL ON FUNCTION gpante_chat.reserve_provider_call(TEXT,INTEGER,TEXT,INTEGER),
  gpante_chat.settle_provider_call(TEXT,INTEGER,INTEGER,INTEGER,INTEGER,INTEGER,INTEGER,BOOLEAN) FROM PUBLIC,gpante_chat_admin;
COMMIT;
