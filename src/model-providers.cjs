'use strict';

const OPENAI_MAX_OUTPUT_TOKENS = 8192;

function openAiRequest(deepseekBody, exchanges = {}, controls = []) {
  const input = deepseekBody.messages.flatMap((message, index) => {
    if (message.role === 'tool') {
      return [{ type: 'function_call_output', call_id: message.tool_call_id, output: message.content }];
    }
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const replay = exchanges[index - 1];
      if (replay?.length) return replay;
      return message.tool_calls.map(call => ({
        type: 'function_call', call_id: call.id, name: call.function.name, arguments: call.function.arguments
      }));
    }
    return [{ role: message.role === 'system' ? 'developer' : message.role, content: message.content }];
  });
  input.splice(1, 0, ...controls.map(message => ({ role: 'developer', content: message.content })));
  return {
    model: 'gpt-6.2-sol', reasoning: { effort: 'high' }, store: false,
    include: ['reasoning.encrypted_content'], max_output_tokens: OPENAI_MAX_OUTPUT_TOKENS,
    input, tools: deepseekBody.tools.map(tool => ({ type: 'function', ...tool.function, strict: false })),
    tool_choice: deepseekBody.tool_choice, parallel_tool_calls: true
  };
}

function openAiUsage(body) {
  if (!body?.usage) return undefined;
  const { input_tokens, input_tokens_details, output_tokens, total_tokens } = body.usage;
  return {
    prompt_tokens: input_tokens, completion_tokens: output_tokens, total_tokens,
    cached_tokens: input_tokens_details?.cached_tokens ?? null,
    cache_write_tokens: input_tokens_details?.cache_write_tokens ?? null
  };
}

function openAiResult(httpResponse) {
  const statusCode = httpResponse?.statusCode;
  let body = httpResponse?.body;
  try { if (typeof body === 'string') body = JSON.parse(body); } catch { body = null; }
  const usage = openAiUsage(body);
  const result = (finishReason, message = {}, nativeOutput = []) => ({
    response: { statusCode, body: { usage, choices: finishReason ? [{ finish_reason: finishReason, message }] : [] } },
    nativeOutput
  });

  const output = Array.isArray(body?.output) ? body.output : [];
  const refusal = output.some(item => item?.type === 'message' && Array.isArray(item.content)
    && item.content.some(part => part?.type === 'refusal'));
  const failureReason = body?.incomplete_details?.reason ?? body?.error?.code;
  if (refusal || ['content_filter', 'content_policy_violation'].includes(failureReason)) return result('content_filter');
  if (statusCode !== 200 || !body) return result();
  if (failureReason === 'max_output_tokens') return result('length');
  if (body.status === 'failed') return result('insufficient_system_resource');
  if (body.status === 'incomplete') return result('aborted');
  if (body.status !== 'completed' || !Array.isArray(body.output) || output.length > 32) return result();

  const nativeOutput = [];
  const calls = [];
  const text = [];
  let invalidReplay = false;
  for (const item of output) {
    if (item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === 'output_text' && typeof part.text === 'string') text.push(part.text);
      }
      const { id, status, phase, content } = item;
      if (typeof id !== 'string' || id.length > 128 || content.length > 16 || JSON.stringify(content).length > 16000) {
        invalidReplay = true;
      } else {
        nativeOutput.push({ type: 'message', id, role: 'assistant', status, phase,
          content: content.filter(part => part?.type === 'output_text' && typeof part.text === 'string')
            .map(part => ({ type: 'output_text', text: part.text, annotations: [] })) });
      }
    } else if (item?.type === 'function_call') {
      const { id, call_id, name, arguments: args } = item;
      if (item.status && item.status !== 'completed') return result('aborted');
      calls.push({ type: 'function', id: call_id, function: { name, arguments: args } });
      nativeOutput.push({ type: 'function_call', id, call_id, name, arguments: args });
    } else if (item?.type === 'reasoning') {
      const { id, encrypted_content } = item;
      if (typeof id !== 'string' || id.length > 128 || typeof encrypted_content !== 'string'
        || !encrypted_content.length || encrypted_content.length > 131072) {
        invalidReplay = true;
      } else {
        nativeOutput.push({ type: 'reasoning', id, summary: [], encrypted_content });
      }
    } else {
      return result();
    }
  }

  const content = text.join('\n\n');
  if (calls.length && invalidReplay) return result();
  return calls.length ? result('tool_calls', { content, tool_calls: calls }, nativeOutput) : result('stop', { content });
}

module.exports = { OPENAI_MAX_OUTPUT_TOKENS, openAiRequest, openAiResult };
