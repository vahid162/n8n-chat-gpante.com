-- Apply as gpante_chat_app after 010, before publishing a Main that calls finish_v5.
-- The nullable marker classifies new replies without keeping a second copy of any text.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE gpante_chat.turns ADD COLUMN IF NOT EXISTS fallback_used BOOLEAN;

CREATE OR REPLACE FUNCTION gpante_chat.finish_v5(rid TEXT,assistant_text TEXT,outcome TEXT,code TEXT,
  diagnostics JSONB,is_fallback BOOLEAN)
RETURNS JSONB LANGUAGE plpgsql SET search_path=pg_catalog,gpante_chat AS $$
DECLARE result JSONB;
BEGIN
  result:=gpante_chat.finish_v4(rid,assistant_text,outcome,code,diagnostics);
  IF outcome='success' AND result->>'saved'='true' THEN
    UPDATE gpante_chat.turns SET fallback_used=is_fallback WHERE request_id=rid;
  END IF;
  RETURN result;
END $$;

CREATE OR REPLACE FUNCTION gpante_chat.admin_api(input JSONB) RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,gpante_chat SET statement_timeout='8s' AS $$
DECLARE result JSONB; cfg gpante_chat.runtime; ts TIMESTAMPTZ:=clock_timestamp(); active BIGINT;
  reason TEXT; counts JSONB; total BIGINT; used_nano NUMERIC; settled_nano NUMERIC; outcomes JSONB;
BEGIN
  result:=gpante_chat.admin_api_before_observability(input);
  IF input->>'operation' IS DISTINCT FROM 'getDiagnostics' OR result ? 'error' THEN RETURN result; END IF;
  SELECT * INTO cfg FROM gpante_chat.runtime WHERE singleton;
  active:=(result->'budget'->>'activeLeases')::bigint;
  reason:=CASE WHEN cfg.singleton IS NULL THEN 'unavailable' ELSE gpante_chat.answer_availability(ts) END;
  IF reason='ready' AND active>=2 THEN reason:='capacity'; END IF;
  IF cfg.singleton IS NOT NULL THEN
    SELECT coalesce(sum(cost_nano),0),coalesce(sum(cost_nano) FILTER(WHERE state='settled'),0)
      INTO used_nano,settled_nano FROM gpante_chat.model_calls
      WHERE month=date_trunc('month',ts AT TIME ZONE 'UTC')::date;
    result:=result||jsonb_build_object('budget',result->'budget'||jsonb_build_object('budgetLimitEnabled',false,
      'monthlyBudgetNano',NULL::bigint,'usedNano',used_nano,'settledNano',settled_nano));
  END IF;

  -- The complete rolling window is independent of page/search filters. For older
  -- versions, a fallback event wins; classify as fulfilled only with execution metadata.
  SELECT jsonb_build_object('fulfilled',count(*) FILTER(WHERE classified.fallback IS FALSE),
    'fallbacks',count(*) FILTER(WHERE classified.fallback IS TRUE),
    'replyOutcomeUnknown',count(*) FILTER(WHERE classified.fallback IS NULL))
    INTO outcomes
  FROM gpante_chat.turns t
  LEFT JOIN gpante_chat.search_diagnostics d ON d.request_id=t.request_id AND t.fallback_used IS NULL
  CROSS JOIN LATERAL (SELECT coalesce(t.fallback_used,(
    SELECT CASE
      WHEN bool_or(e->>'event'='rejection' AND e->>'code' ~ '^fallback_[a-z_]+$') THEN true
      WHEN bool_or(e->>'event'='execution') THEN false
      END
    FROM jsonb_array_elements(d.events) e
  )) AS fallback) classified
  WHERE t.created_at>ts-INTERVAL '7 days' AND t.status IN ('success','legacy');

  SELECT coalesce(jsonb_agg(jsonb_build_object('date',day,'reason',r.reason,'count',refused) ORDER BY day DESC,r.reason),'[]'::jsonb),
    coalesce(sum(refused),0) INTO counts,total FROM gpante_chat.admission_refusals r WHERE day BETWEEN (ts AT TIME ZONE 'UTC')::date-6 AND (ts AT TIME ZONE 'UTC')::date;
  RETURN result||jsonb_build_object('summary',result->'summary'||outcomes,
    'readiness',jsonb_build_object('canAcceptNewTurn',reason='ready','reason',reason,
      'remainingNano',NULL::bigint,'checkedAt',ts,'pricingReviewSoon',cfg.pricing_valid_until>ts AND cfg.pricing_valid_until<=ts+INTERVAL '7 days'),
    'refusals',jsonb_build_object('windowDays',7,'calendarUtc',true,'total',total,'days',counts));
END $$;

REVOKE ALL ON FUNCTION gpante_chat.finish_v5(TEXT,TEXT,TEXT,TEXT,JSONB,BOOLEAN) FROM PUBLIC;
COMMIT;
