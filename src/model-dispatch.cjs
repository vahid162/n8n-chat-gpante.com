'use strict';

const { modelResult, settled, failure, completeReply, groundingFallback } = require('./chat.cjs');
const { openAiRequest, openAiResult, OPENAI_MAX_OUTPUT_TOKENS } = require('./model-providers.cjs');
const { appendDiagnostic, modelDiagnostic } = require('./diagnostics.cjs');

// Leave time for the response and persistence before the workflow's 150-second limit.
const MODEL_DEADLINE_MS = 140000;
const MIN_MODEL_TIME_MS = 5000;
const FALLBACK_TIME_MS = 15000;

function modelAvailabilityReply(state, reason) {
  return completeReply({ ...state, fallbackReason: reason }, groundingFallback(state, reason));
}

function switchMessages(messages) {
  let nextCallId = 0;
  let callIds = new Map();
  return messages.map(message => {
    if (message.role === 'assistant' && message.tool_calls?.length) {
      callIds = new Map();
      const toolCalls = message.tool_calls.map(call => {
        const id = 'catalog_call_' + ++nextCallId;
        callIds.set(call.id, id);
        return { ...call, id };
      });
      return { role: 'assistant', content: null, tool_calls: toolCalls };
    }
    if (message.role === 'tool') return { ...message, tool_call_id: callIds.get(message.tool_call_id) };
    return message;
  });
}

function prepareModelAttempt(state, now = Date.now()) {
  const isOpenAi = state.modelProvider !== 'deepseek';
  const timeLeft = state.modelDeadline - now;
  if (timeLeft < MIN_MODEL_TIME_MS + (isOpenAi ? FALLBACK_TIME_MS : 0)) {
    return modelAvailabilityReply(state, 'model_deadline');
  }
  const openAiControls = isOpenAi ? state.openAiControls ?? state.body.messages.slice(1 + state.messages.length) : undefined;
  const wireBody = isOpenAi ? openAiRequest({ ...state.body, messages: state.body.messages.slice(0, 1 + state.messages.length) },
    state.openAiExchanges, openAiControls) : state.body;
  if (JSON.stringify(wireBody).length > (isOpenAi ? 768000 : 96000)) return { ...state, ...failure('context_limit') };
  return { ...state, isOpenAi, modelProvider: isOpenAi ? 'openai' : 'deepseek',
    attemptIndex: (state.attemptIndex ?? 0) + 1, switchProvider: false, wireBody, openAiControls };
}

function providerFailure(response, parsed) {
  const { statusCode, body } = response || {};
  if (body?.choices?.[0]?.finish_reason === 'content_filter') return null;
  if (statusCode == null) return 'model_network_error';
  if (statusCode === 429) return 'model_rate_limit';
  if ([401, 403, 404].includes(statusCode)) return 'model_unavailable';
  if (statusCode === 408 || statusCode >= 500) return 'model_provider_error';
  if (statusCode !== 200) return null;
  const code = parsed.response?.error?.code;
  return ['model_message_missing', 'model_usage_invalid', 'model_empty_content', 'model_finish_length',
    'model_provider_resource', 'model_provider_aborted', 'model_finish_unexpected', 'model_finish_mismatch',
    'model_tool_calls_missing', 'model_tool_invalid_id', 'model_tool_duplicate_id', 'model_tool_invalid_type',
    'model_tool_unknown_name', 'model_tool_invalid_arguments'].includes(code) ? code : null;
}

function inspectModelAttempt(state, httpResponse, now = Date.now()) {
  const { wireBody, ...context } = state;
  const { response, nativeOutput } = state.isOpenAi ? openAiResult(httpResponse) : { response: httpResponse };
  const next = modelDiagnostic(modelResult(context, response, state.isOpenAi ? OPENAI_MAX_OUTPUT_TOKENS : 1536));
  const problem = providerFailure(response, next);
  let usage = response?.body?.usage;
  if (typeof response?.body === 'string') {
    try { usage = JSON.parse(response.body)?.usage; } catch { usage = null; }
  }
  const cached = state.isOpenAi ? usage?.cached_tokens : usage?.prompt_cache_hit_tokens ?? usage?.prompt_tokens_details?.cached_tokens;
  const writes = state.isOpenAi ? usage?.cache_write_tokens : 0;
  next.usage.cached = Number.isSafeInteger(cached) && cached >= 0 && cached <= next.usage.prompt ? cached : null;
  next.usage.cacheWrite = Number.isSafeInteger(writes) && writes >= 0 && writes <= next.usage.prompt ? writes : null;
  if (state.isOpenAi && next.toolsPending && nativeOutput?.length) {
    next.openAiExchanges = { ...state.openAiExchanges, [state.messages.length]: nativeOutput };
  }
  return { ...next, modelProblem: problem, allowProviderSwitch: Boolean(state.isOpenAi && problem
    && state.modelDeadline - now >= MIN_MODEL_TIME_MS) };
}

function finishModelAttempt(before, result, settlement) {
  if (settlement?.confirmed !== true) return settled(result, settlement);
  if (result.allowProviderSwitch) {
    const { openAiExchanges, openAiControls, wireBody, ...context } = before;
    const notes = appendDiagnostic({ ...context, diagnostics: result.diagnostics },
      { event: 'rejection', code: 'openai_switched_to_deepseek' });
    return { ...notes, modelProvider: 'deepseek', switchProvider: true,
      messages: switchMessages(context.messages), body: { ...context.body, messages: switchMessages(context.body.messages) } };
  }
  const { modelProblem, allowProviderSwitch, ...next } = result;
  if (modelProblem) return modelAvailabilityReply(next, modelProblem);
  return settlement.usageKnown === false && !next.done ? { ...next, ...failure('accounting_unavailable') } : next;
}

module.exports = { MODEL_DEADLINE_MS, MIN_MODEL_TIME_MS, FALLBACK_TIME_MS, prepareModelAttempt, inspectModelAttempt, finishModelAttempt };
