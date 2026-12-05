'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { OPENAI_MAX_OUTPUT_TOKENS, openAiRequest, openAiResult } = require('../src/model-providers.cjs');

const lookup = { name: 'Product_Search', description: 'Read public catalog', parameters: {
  type: 'object', properties: { search: { type: 'string' } }, additionalProperties: false
} };
const history = [{ role: 'system', content: 'راهنمای پشتیبانی' }, { role: 'user', content: 'طرح جعبه دارید؟' }];
const deepseekBody = { model: 'deepseek-flash', messages: history, tools: [{ type: 'function', function: lookup }],
  thinking: { type: 'disabled' }, stream: false, max_tokens: 1536, temperature: 0.2, tool_choice: 'auto' };
const providerUsage = { input_tokens: 1200, input_tokens_details: { cached_tokens: 1024, cache_write_tokens: 128 },
  output_tokens: 400, output_tokens_details: { reasoning_tokens: 350 }, total_tokens: 1600 };
const providerReasoning = { type: 'reasoning', id: 'rs_test', summary: [{ type: 'summary_text', text: 'not replayed' }],
  encrypted_content: 'encrypted-test-context' };
const providerCall = { type: 'function_call', id: 'fc_test', call_id: 'call_test', name: 'Product_Search',
  arguments: '{"search":"جعبه"}', status: 'completed' };
const providerMessage = content => ({ type: 'message', role: 'assistant', content });
const completed = output => ({ statusCode: 200, body: { status: 'completed', output, usage: providerUsage } });

test('OpenAI requests use stateless high reasoning and the existing function contracts', () => {
  assert.deepEqual(openAiRequest(deepseekBody), {
    model: 'gpt-6.2-sol', reasoning: { effort: 'high' }, store: false,
    include: ['reasoning.encrypted_content'], max_output_tokens: OPENAI_MAX_OUTPUT_TOKENS,
    input: [{ role: 'developer', content: history[0].content }, history[1]],
    tools: [{ type: 'function', ...lookup, strict: false }], tool_choice: 'auto', parallel_tool_calls: true
  });
  assert.equal(openAiRequest({ ...deepseekBody, tool_choice: 'none' }).tool_choice, 'none');
});

test('OpenAI tools are normalized for application validation and replayed with matching IDs', () => {
  const preamble = { type: 'message', id: 'msg_preamble', status: 'completed', phase: 'commentary', role: 'assistant',
    content: [{ type: 'output_text', text: 'سرفصل را بررسی می‌کنم.', annotations: [] }] };
  const { response, nativeOutput } = openAiResult(completed([providerReasoning, preamble, providerCall]));
  const choice = response.body.choices[0];
  assert.equal(choice.finish_reason, 'tool_calls');
  assert.deepEqual(choice.message.tool_calls, [{ type: 'function', id: 'call_test', function: {
    name: 'Product_Search', arguments: providerCall.arguments
  } }]);
  assert.deepEqual(nativeOutput, [
    { ...providerReasoning, summary: [] },
    preamble,
    { type: 'function_call', id: 'fc_test', call_id: 'call_test', name: 'Product_Search', arguments: providerCall.arguments }
  ]);
  const canonicalMessages = [...history, { role: 'assistant', content: null, tool_calls: choice.message.tool_calls },
    { role: 'tool', tool_call_id: 'call_test', content: '{"ok":true}' }, { role: 'system', content: 'منبع همین نوبت را بررسی کن.' }];
  const controls = [{ role: 'system', content: 'ابتدا دورهٔ مناسب را پیدا کن.' }];
  const initialInput = openAiRequest(deepseekBody, {}, controls).input;
  assert.deepEqual(openAiRequest({ ...deepseekBody, messages: canonicalMessages }, { 1: nativeOutput }, controls).input, [
    ...initialInput, ...nativeOutput,
    { type: 'function_call_output', call_id: 'call_test', output: '{"ok":true}' },
    { role: 'developer', content: 'منبع همین نوبت را بررسی کن.' }
  ]);
});

test('OpenAI visible response and full billed tokens are normalized without exposing provider reasoning', () => {
  const { response, nativeOutput } = openAiResult(completed([providerReasoning,
    providerMessage([{ type: 'output_text', text: 'نتیجه پیدا شد.' }, { type: 'output_text', text: 'این طرح دانلودی است.' }])]));
  assert.deepEqual(response.body.usage, { prompt_tokens: 1200, completion_tokens: 400, total_tokens: 1600,
    cached_tokens: 1024, cache_write_tokens: 128 });
  assert.deepEqual(response.body.choices, [{ finish_reason: 'stop', message: { content: 'نتیجه پیدا شد.\n\nاین طرح دانلودی است.' } }]);
  assert.deepEqual(nativeOutput, []);
});

test('OpenAI preserves refusal, incomplete, empty, network and HTTP response distinctions', () => {
  const refusal = completed([providerCall, providerMessage([{ type: 'refusal', refusal: 'private refusal text' }])]);
  assert.deepEqual(openAiResult(refusal).response.body.choices, [{ finish_reason: 'content_filter', message: {} }]);
  const incomplete = { statusCode: 200, body: JSON.stringify({ status: 'incomplete', usage: providerUsage,
    incomplete_details: { reason: 'max_output_tokens' } }) };
  assert.equal(openAiResult(incomplete).response.body.choices[0].finish_reason, 'length');
  assert.deepEqual(openAiResult(completed([])).response.body.choices, [{ finish_reason: 'stop', message: { content: '' } }]);
  assert.equal(openAiResult({ error: 'socket timeout' }).response.statusCode, undefined);
  assert.equal(openAiResult({ statusCode: 429, body: 'invalid JSON' }).response.statusCode, 429);
  assert.deepEqual(openAiResult(completed([{ ...providerReasoning, encrypted_content: null }, providerCall])).response.body.choices, []);
});
