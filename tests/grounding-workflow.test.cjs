'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { build } = require('../scripts/build-workflow.cjs');

// Run the actual generated Code/gate graph; only SQL and remote HTTP boundaries are fixtures.
function run(question, replies, source, options = {}) {
  const w = build();
  const outputs = new Map();
  const visited = [], modelRequests = [], wireRequests = [];
  let pageItems;
  let name = 'Validate Trusted Input', data = { body: { action: 'sendMessage', policyVersion: 2,
    sessionId: 'a'.repeat(64), clientId: 'b'.repeat(64), chatInput: question } }, calls = 0;
  while (name !== 'Return Chat Reply') {
    assert(visited.length < 100, 'bounded graph');
    visited.push(name);
    const node = w.nodes.find(n => n.name === name);
    let branch = 0;
    if (node.type === 'n8n-nodes-base.code') {
      const lookup = key => ({ first: () => ({ json: outputs.get(key) }), itemMatching: () => ({ json: outputs.get(key) }) });
      data = new Function('$input', '$', node.parameters.jsCode)({
        first: () => ({ json: data }), all: () => pageItems || [{ json: data }]
      }, lookup)[0].json;
      pageItems = undefined;
    } else if (node.type === 'n8n-nodes-base.if') {
      const field = node.parameters.conditions.conditions[0].leftValue.match(/\$json\.(\w+)/)[1];
      branch = data[field] === true ? 0 : 1;
    } else if (node.type === 'n8n-nodes-base.postgres') {
      data = { result: name === 'Admit Request' ? { allowed: true, requestId: 'c'.repeat(32), messages: options.messages ?? [], policy: { version: 2 }, expiresAt: '2026-11-01T00:00:00Z' }
        : name.startsWith('Reserve Model') ? { allowed: true } : name.startsWith('Settle Model') ? { confirmed: options.settlementRefused !== true && options.settlementRefusedRound !== calls } : { saved: true } };
    } else if (name.startsWith('Call DeepSeek') || name.startsWith('Call OpenAI')) {
      assert(calls < replies.length, 'no unexpected model dispatch');
      modelRequests.push(data.body);
      wireRequests.push(data.wireBody);
      const message = replies[calls++];
      if (message.httpResponse) data = message.httpResponse;
      else if (name.startsWith('Call OpenAI')) {
        const output = message.tool_calls ? message.tool_calls.map((call, index) => ({ type: 'function_call', id: `fc_${calls}_${index}`,
          call_id: call.id, name: call.function.name, arguments: call.function.arguments, status: 'completed' }))
          : [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: message.content }] }];
        data = { statusCode: 200, body: { status: 'completed', output,
          usage: { input_tokens: 10, output_tokens: 10, total_tokens: 20 } } };
      } else {
        data = { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          choices: [{ finish_reason: message.tool_calls ? 'tool_calls' : 'stop', message }] } };
      }
    } else if (name.startsWith('Read Public Source')) {
      const request = data.toolRequest;
      const response = tool => typeof source === 'function' ? source(tool) : source;
      const paging = node.parameters.options.pagination?.pagination;
      if (paging) {
        assert(paging.limitPagesFetched, 'HTTP paging requires an explicit bound');
        const [parameter] = paging.parameters.parameters;
        const value = new Function('$pageCount', `return (${parameter.value.slice(3, -2)})`);
        const complete = new Function('$json', '$response', '$pageCount',
          `return (${paging.completeExpression.slice(3, -2)})`);
        pageItems = [];
        for (let index = 0; index < paging.maxRequests; index++) {
          const json = response({ ...request, qs: { ...request.qs, [parameter.name]: value(index) } });
          pageItems.push({ json });
          if (!json || complete(data, json, index + 1)) break;
        }
        data = pageItems[0].json;
      } else data = response(request);
    }
    else assert.fail('Unexpected graph node: ' + name);
    outputs.set(name, data);
    name = w.connections[name].main[branch][0].node;
  }
  return { data, calls, visited, modelRequests, wireRequests };
}
const call = (name, args) => ({ tool_calls: [{ id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const http = body => ({ statusCode: 200, headers: { 'x-wp-total': '1', 'x-wp-totalpages': '1' }, body });
const catalogPage = (body, total) => ({ statusCode: 200, headers: {
  'x-wp-total': String(total), 'x-wp-totalpages': String(Math.ceil(total / 5))
}, body });
const emailQuestion = 'چرا ایمیل در تسویه حساب پرسیده می‌شود؟';

const feedbackProduct = (name, price, suffix, extra = {}) => ({ id: 55, name, permalink: `https://gpante.com/product/${suffix}/`, status: 'publish',
  type: 'simple', catalog_visibility: 'visible', is_password_protected: false, is_virtual: true, is_downloadable: true, is_in_stock: true,
  prices: { price: String(price), currency_code: 'IRT', currency_minor_unit: 0 }, ...extra });
const feedbackFaq = (id, title, rendered) => ({ id, page_id: 51415, status: 'publish', is_password_protected: false,
  link: 'https://gpante.com/faq-ai/' + (id.startsWith('faq-') ? '#' + id : ''), title: { rendered: title },
  content: { rendered, protected: false, truncated: false }, links: [] });

test('feedback applies the short-search assumption to a different term and identifies a downloadable design', () => {
  const item = feedbackProduct('فایل طرح چراغ', 12000, 'lamp-example');
  const next = run('چراغ', [call('Product_Search', { search: 'چراغ' }),
    { content: `فایل طراحی قابل دانلود. [طرح](${item.permalink})` }], http([item]));
  assert.match(next.data.response.output, /^اگر منظورتان.*چراغ/);
  assert.match(next.data.response.output, /فایل طراحی قابل دانلود/);
  assert.match(next.data.response.output, /کاربرد یا نام دقیق/);
});

test('feedback separates shared wholesale service, subscription and ordering from catalogue searches', () => {
  const subscription = feedbackFaq('elementor-subscription', 'آیا برای دانلود فایل‌های طراحی اشتراک دارید؟', 'فعلاً اشتراک دانلود نداریم. می‌توانید هر طرح را جداگانه بخرید و بعد از خرید دریافت کنید.');
  const result = run('سلام میشه تو سایت اشتراک بخرم؟', [], http([subscription]));
  assert.match(result.data.response.output, /اشتراک دانلود نداریم.*جداگانه/);
  assert.equal(result.calls, 0);
  assert.match(run('سفارش تکی دارید؟', [], null).data.response.output, /خرید یک فایل طرحه یا سفارش ساخت/);
  const singleHistory = [{ role: 'user', content: 'سفارش تکی دارید؟' }, { role: 'assistant', content: 'منظورتون خرید یک فایل طرحه یا سفارش ساخت محصول؟' }];
  assert.match(run('خرید فایل طرح', [], http([subscription]), { messages: singleHistory }).data.response.output, /جداگانه.*دانلود/);
  assert.match(run('برای من ۱۰۰ قطعه رو حکاکی کنید', [], null).data.response.output, /۱۰۰ عدد یا کمتر/);
  assert.match(run('برای ما ۱۰۱ قطعه رو حکاکی کنید', [], null).data.response.output, /تماس با پشتیبانی/);
  assert.match(run('فوم ۳ سانتی رو با چه دقتی برش می‌زنید؟', [], null).data.response.output, /دقت|تلرانس|اختلاف اندازه/);
  const checkout = feedbackFaq('faq-order-process', 'روش ثبت سفارش', 'طرح را در سایت انتخاب کنید و سفارش را ثبت کنید.');
  const opening = run('فعال هستید و ثبت سفارش انجام می‌دید؟ آخرین پست اینستاگرامتون خیلی قدیمیه', [], http([checkout]));
  assert.match(opening.data.response.output, /^بله، فروشگاه فعاله/);
  assert.match(opening.data.response.output, /#faq-order-process/);
});

test('feedback preserves download of a prior purchase through a product-name follow-up', () => {
  const download = feedbackFaq('faq-order-download', 'چطور فایل خریداری‌شده را دانلود کنم؟', 'جزئیات همان سفارش و بخش دانلودهای حساب کاربری را ببینید.');
  const question = 'قبلاً یه طرح خریدم الان فایلشو پیدا نمی‌کنم؛ از سایت چطور بگیرم؟';
  const first = run(question, [], http([download]));
  assert.match(first.data.response.output, /^با ایمیل یا شماره موبایل/);
  assert.match(first.data.response.output, /\/my-account\/downloads\//);
  const messages = [{ role: 'user', content: question }, { role: 'assistant', content: first.data.response.output }];
  const followup = run('باکس خشکبار ترمه', [], http([download]), { messages });
  assert.equal(followup.data.response.output, first.data.response.output);
  assert.equal(followup.calls, 0);
});

test('feedback checks current exact catalogue price and handles paid-only, miss and free-download follow-up', () => {
  const item = feedbackProduct('پک رایگان وکتور نمونه‌شاپ', 0, 'vector-example');
  const question = 'سلام طرح رایگان نمونه‌شاپ را میخوام دانلود کنم نمیشه؟!';
  const free = run(question, [], req => {
    assert.equal(req.qs.search, 'نمونه شاپ');
    return http([{ ...item, name: 'پک رایگان وکتور نمونه شاپ' }]);
  });
  assert.match(free.data.response.output, /رایگان است/);
  assert(free.data.response.output.includes(item.permalink));
  const named = run('یک فایل رایگان نمونه‌شاپ سفارش بدم؟', [], http([{ ...item, name: 'وکتور نمونه شاپ' }]));
  assert(named.data.response.output.includes(item.permalink));
  const paid = run(question, [], http([{ ...item, name: 'وکتور نمونه شاپ', prices: { ...item.prices, price: '75000' } }]));
  assert.match(paid.data.response.output, /نسخهٔ رایگان پیدا نشد.*نسخهٔ پولی/);
  assert(paid.data.response.output.includes(item.permalink));
  const noMatch = run(question, [], { statusCode: 200, headers: { 'x-wp-total': '0', 'x-wp-totalpages': '0' }, body: [] });
  assert.match(noMatch.data.response.output, /نشانی صفحه/);
  const followup = run('لینکش خطا می‌ده', [], null, { messages: [{ role: 'user', content: question }, { role: 'assistant', content: free.data.response.output }] });
  assert.match(followup.data.response.output, /متن خطا/);
  for (const result of [free, paid, noMatch, followup]) assert.doesNotMatch(result.data.response.output, /پشتیبانی|tel:|نتوانستم پاسخ قابل‌استنادی/);
});

test('feedback only offers a box with a confirmed matching shape and safely handles a public download error', () => {
  const wrong = feedbackProduct('جعبه نمونهٔ فندق', 12000, 'wrong-shape');
  const rejected = run('باکس مثلث شکل میخوام', [], http([wrong]));
  assert.doesNotMatch(rejected.data.response.output, /wrong-shape/);
  assert.match(rejected.data.response.output, /ابعاد.*عکس/);
  const correct = feedbackProduct('جعبه مثلثی نمونه', 12000, 'verified-shape');
  const result = run('یه جعبه مثلثی می‌خوام', [], http([correct]));
  assert(result.data.response.output.includes(correct.permalink));
  const error = run('صفحه دانلود فایل فعال ساز چرا ارور میده', [], null);
  assert.match(error.data.response.output, /نشانی عمومی.*متن خطا/);
  assert.doesNotMatch(error.data.response.output, /جزئیات سفارش/);
});

test('direct shape search checks later pages before suggesting custom design', () => {
  const unrelated = Array.from({ length: 5 }, (_, i) =>
    feedbackProduct('باکس فندقی', 123, `hazelnut-${i}`, { id: i + 1 }));
  const triangle = feedbackProduct('جعبه مثلثی نمونه', 12000, 'page-two-triangle');
  const pages = [];
  const result = run('باکس مثلث شکل میخوام', [], request => {
    pages.push(request.qs.page);
    return catalogPage(request.qs.page === 1 ? unrelated : [triangle], 6);
  });
  assert.deepEqual(pages, [1, 2]);
  assert.match(result.data.response.output, /page-two-triangle/);
  assert.doesNotMatch(result.data.response.output, /hazelnut|تماس با طراح/);
  assert.equal(result.data.diagnostics.filter(event => event.event === 'source').length, 2);
  assert.equal(result.data.diagnostics.find(event => event.event === 'execution').toolCalls, 2);
  assert.equal(result.calls, 0);

  const missing = run('باکس مثلث شکل میخوام', [], request =>
    catalogPage(request.qs.page === 1 ? unrelated : [{ ...unrelated[0], id: 8 }], 6));
  assert.match(missing.data.response.output, /تماس با طراح/);
  assert.equal(missing.data.fallbackReason, 'shape_unverified');
});

test('direct shape search reports bounded or failed coverage without a premature designer referral', () => {
  const pages = [];
  const rows = page => Array.from({ length: 5 }, (_, i) =>
    feedbackProduct('باکس فندقی', 123, `hazelnut-${page}-${i}`, { id: page * 5 + i }));
  const bounded = run('باکس مثلث شکل میخوام', [], request => {
    pages.push(request.qs.page);
    return catalogPage(rows(request.qs.page), 16);
  });
  assert.deepEqual(pages, [1, 2, 3]);
  assert.match(bounded.data.response.output, /همهٔ نتیجه‌های جست‌وجو در این نوبت بررسی نشد/);
  assert.equal(bounded.data.fallbackReason, 'incomplete_source');
  assert.equal(bounded.data.diagnostics.find(event => event.event === 'execution').toolCalls, 3);

  const interrupted = run('باکس مثلث شکل میخوام', [], request =>
    request.qs.page === 1 ? catalogPage(rows(1), 16) : { statusCode: 503, body: {}, headers: {} });
  assert.match(interrupted.data.response.output, /خواندن کاتالوگ در این نوبت کامل نشد/);
  assert.equal(interrupted.data.fallbackReason, 'source_read_failed');
  assert.equal(interrupted.data.diagnostics.find(event => event.event === 'execution').toolCalls, 2);
  for (const result of [bounded, interrupted]) {
    assert.doesNotMatch(result.data.response.output, /تماس با طراح|tel:/);
    assert.equal(result.calls, 0);
  }
});

test('direct free search checks later pages and qualifies paid evidence when coverage is incomplete', () => {
  const question = 'طرح رایگان نمونه‌شاپ می‌خوام دانلود کنم';
  const paid = Array.from({ length: 5 }, (_, i) =>
    feedbackProduct('وکتور نمونه شاپ', 123, `paid-vector-${i}`, { id: i + 1 }));
  const free = feedbackProduct('وکتور نمونه شاپ', 0, 'page-two-free');
  const result = run(question, [], request => catalogPage(request.qs.page === 1 ? paid : [free], 6));
  assert.match(result.data.response.output, /رایگان است/);
  assert.match(result.data.response.output, /page-two-free/);
  assert.doesNotMatch(result.data.response.output, /پولی/);

  const partial = run(question, [], request => catalogPage(paid.map(item => ({ ...item, id: item.id + request.qs.page * 10 })), 16));
  assert.match(partial.data.response.output, /همهٔ نتیجه‌های جست‌وجو.*نسخهٔ پولی/);
  assert.doesNotMatch(partial.data.response.output, /نسخهٔ رایگان پیدا نشد/);
  assert.equal(partial.calls, 0);
});

test('generated graph settles and repairs an unsupported final before reading FAQ and persisting once', () => {
  const url = 'https://gpante.com/faq-ai/#faq-email';
  const source = http([{ id: 'faq-email', page_id: 51415, status: 'publish', is_password_protected: false, link: url,
    title: { rendered: 'ایمیل ندارم' }, content: { rendered: 'ایمیل اختیاری است.', protected: false, truncated: false }, links: [] }]);
  const result = run(emailQuestion, [{ content: 'ایمیل الزامی است.' },
    call('Knowledge_Search', { source: 'faq', search: 'ایمیل' }), { content: 'ایمیل اختیاری است. [مرجع](' + url + ')' }], source);
  assert.equal(result.data.status, 200); assert.equal(result.calls, 3);
  assert(!result.visited.includes('Prepare Tool 1'));
  assert(result.visited.includes('Prepare Tool 2'));
  assert.equal(result.visited.filter(n => n.startsWith('Settle Model')).length, 3);
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  const execution = result.data.diagnostics.find(event => event.event === 'execution');
  assert.equal(execution.workflowVersion, '1.14.0');
  assert.match(execution.sourceRevision, /^[a-f0-9]{64}$/);
  assert.equal(execution.modelRounds, 3);
  assert.equal(execution.toolCalls, 1);
  assert(!result.data.diagnostics.some(event => event.code?.startsWith('fallback_')));
  assert(!result.data.response.output.includes('الزامی'));
});

test('generated graph renders a mismatched price from current evidence without a correction round', () => {
  const url = 'https://gpante.com/product/box/';
  const source = http([{ id: 1, name: 'باکس', permalink: url, status: 'publish', type: 'simple', catalog_visibility: 'visible',
    is_password_protected: false, prices: { price: '50000', currency_code: 'IRT', currency_minor_unit: 0 }, attributes: [], images: [] }]);
  const result = run('قیمت باکس چنده؟', [call('Product_Search', { search: 'باکس' }),
    { content: 'باکس ۶۰٬۰۰۰ تومان [محصول](' + url + ')' }], source);
  assert.equal(result.data.status, 200); assert.equal(result.calls, 2);
  assert.equal(result.visited.filter(n => n.startsWith('Read Public Source')).length, 1);
  assert(result.visited.includes('Settle Model 2')); assert(!result.visited.includes('Reserve Model 3'));
  assert(result.data.response.output.includes('۵۰٬۰۰۰'));
  assert.doesNotMatch(result.data.response.output, /۶۰٬۰۰۰/);
});

test('generated graph stops the second identical unsupported response', () => {
  const result = run(emailQuestion, Array.from({ length: 2 }, () => ({ content: 'ایمیل الزامی است.' })));
  assert.equal(result.calls, 2); assert.equal(result.data.fallbackReason, 'source_required');
  assert(!result.visited.some(n => n.startsWith('Read Public Source') || n.startsWith('Prepare Tool')));
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  assert.equal(result.data.success, true);
  assert.match(result.data.response.output, /https:\/\/gpante\.com\/faq-ai\//);
  assert.doesNotMatch(result.data.response.output, /ایمیل الزامی است/);
});

test('settlement refusal after a rejected final prevents any correction dispatch and closes once', () => {
  const result = run(emailQuestion, [{ content: 'ایمیل الزامی است.' }], undefined, { settlementRefused: true });
  assert.equal(result.calls, 1); assert.equal(result.data.response.error.code, 'accounting_unavailable');
  assert(!result.visited.includes('Prepare Model 2'));
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  assert.equal(result.data.success, false);
});


test('generated graph corrects a summary-only lesson by reading the discovered public page within four calls', () => {
  const url = 'https://gpante.com/corel-training/';
  const record = { id: 123, status: 'publish', is_password_protected: false, content_type: 'page', navigation_only: false,
    link: url, title: { rendered: 'آموزش کورل' } };
  const source = request => http([{ ...record, [request.context.kind === 'read' ? 'content' : 'excerpt']:
    { rendered: request.context.kind === 'read' ? 'مرحله اول یک سند تازه بسازید.' : 'آموزش طراحی کورل', protected: false, truncated: false } }]);
  const result = run('مراحل آموزش کورل را گام به گام توضیح بده', [
    call('Knowledge_Search', { source: 'site', search: 'کورل', intent: 'learning' }),
    { content: 'مرحله اول یک سند تازه بسازید. [آموزش](' + url + ')' },
    call('Knowledge_Read', { contentId: 123 }),
    { content: 'مرحله اول یک سند تازه بسازید. [آموزش](' + url + ')' }
  ], source);
  assert.equal(result.data.status, 200); assert.equal(result.calls, 4);
  assert.equal(result.visited.filter(n => n.startsWith('Read Public Source')).length, 2);
  assert.equal(result.visited.filter(n => n.startsWith('Settle Model')).length, 4);
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  assert.equal(result.data.toolCount, 2);
});

test('the fourth-round OpenAI timeout gets one DeepSeek attempt with the same grounded reads', () => {
  const url = 'https://gpante.com/corel-training/';
  const record = { id: 123, status: 'publish', is_password_protected: false, content_type: 'page', navigation_only: false,
    link: url, title: { rendered: 'آموزش کورل' } };
  const phrase = 'مرحله اول یک سند تازه بسازید.';
  const result = run('مراحل آموزش کورل را گام به گام توضیح بده', [
    call('Knowledge_Search', { source: 'site', search: 'کورل', intent: 'learning' }),
    { content: `${phrase} [آموزش](${url})` },
    call('Knowledge_Read', { contentId: 123 }),
    { httpResponse: { error: 'timed out' } },
    { content: `${phrase} [آموزش](${url})` }
  ], request => http([{ ...record, [request.context.kind === 'read' ? 'content' : 'excerpt']:
    { rendered: request.context.kind === 'read' ? phrase : 'آموزش طراحی کورل', protected: false, truncated: false } }]));
  assert.equal(result.calls, 5);
  assert.equal(result.data.callIndex, 4);
  assert.equal(result.data.toolCount, 2);
  assert.equal(result.data.response.output, `${phrase} [آموزش](${url})`);
  assert.equal(result.visited.filter(n => n === 'Settle Model 4').length, 2);
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  assert.deepEqual(result.wireRequests.map(body => body.model), Array(4).fill('gpt-6.2-sol').concat('deepseek-flash'));
  assert.equal(result.wireRequests[0].reasoning.effort, 'high');
  assert.equal(result.wireRequests[0].store, false);
  assert.deepEqual(result.wireRequests[1].input.slice(0, result.wireRequests[0].input.length), result.wireRequests[0].input);
  assert.equal(result.wireRequests[4].tool_choice, 'none');
  assert.equal(result.wireRequests[4].messages.filter(message => message.role === 'tool').length, 2);
  assert(result.wireRequests[4].messages.filter(message => message.role === 'tool')
    .every(message => message.tool_call_id.startsWith('catalog_call_')));
  assert(result.data.diagnostics.some(event => event.code === 'openai_switched_to_deepseek'));
});

test('rate limit switches once, then both provider failures return help without an extra attempt', () => {
  const result = run(emailQuestion, [{ httpResponse: { statusCode: 429 } }, { httpResponse: { statusCode: 503 } }]);
  assert.equal(result.calls, 2);
  assert.equal(result.data.success, true);
  assert.match(result.data.response.output, /https:\/\/gpante\.com\/faq-ai\//);
  assert.equal(result.visited.filter(n => n === 'Settle Model 1').length, 2);
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);

  const unsettled = run(emailQuestion, [{ httpResponse: { statusCode: 429 } }], undefined, { settlementRefused: true });
  assert.equal(unsettled.calls, 1);
  assert(!unsettled.visited.includes('Call DeepSeek 1'));
});

test('a provider safety refusal is never sent to DeepSeek', () => {
  const result = run(emailQuestion, [{ httpResponse: { statusCode: 200, body: { status: 'incomplete',
    incomplete_details: { reason: 'content_filter' }, usage: { input_tokens: 10, output_tokens: 1, total_tokens: 11 } } } }]);
  assert.equal(result.calls, 1);
  assert.equal(result.data.response.error.code, 'model_content_filter');
});

test('generated graph rejects mixed uncertainty after an empty FAQ and settles the honest correction', () => {
  const empty = { statusCode: 200, headers: { 'x-wp-total': '0', 'x-wp-totalpages': '0' }, body: [] };
  const result = run(emailQuestion, [
    call('Knowledge_Search', { source: 'faq', search: 'ایمیل' }),
    { content: 'نام فروشنده مشخص نیست؛ اما ایمیل برای خرید اجباری است.' },
    { content: 'پاسخ مرتبطی پیدا نکردم.' }
  ], empty);
  assert.equal(result.data.status, 200); assert.equal(result.calls, 3);
  assert.equal(result.visited.filter(n => n.startsWith('Read Public Source')).length, 1);
  assert.equal(result.visited.filter(n => n.startsWith('Settle Model')).length, 3);
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  assert.equal(result.data.response.output, 'پاسخ مرتبطی پیدا نکردم.');
});

test('generated graph stops a repeated unsupported answer and persists only a settled safe fallback', () => {
  const empty = { statusCode: 200, headers: { 'x-wp-total': '0', 'x-wp-totalpages': '0' }, body: [] };
  const unsupported = { content: 'ایمیل برای خرید اجباری است.' };
  const replies = [call('Knowledge_Search', { source: 'faq', search: 'ایمیل' }), unsupported, unsupported];
  const successful = run(emailQuestion, replies, empty);
  assert.equal(successful.calls, 3);
  assert.equal(successful.data.fallbackReason, 'source_unavailable');
  assert.equal(successful.data.success, true);
  assert.match(successful.data.response.output, /در پرسش‌های متداول پاسخ مرتبطی پیدا نکردم/);
  assert.match(successful.data.response.output, /https:\/\/gpante\.com\/faq-ai\//);
  assert.doesNotMatch(successful.data.response.output, /ایمیل برای خرید اجباری است/);
  assert(successful.data.diagnostics.some(event => event.event === 'rejection' && event.code === 'fallback_source_unavailable'));
  assert(successful.visited.indexOf('Settle Model 3') < successful.visited.indexOf('Finish Request'));
  assert.equal(successful.visited.filter(n => n === 'Finish Request').length, 1);
  const unsettled = run(emailQuestion, replies, empty, { settlementRefusedRound: 3 });
  assert.equal(unsettled.calls, 3);
  assert.equal(unsettled.data.success, false);
  assert.equal(unsettled.data.response.error.code, 'accounting_unavailable');
  assert.doesNotMatch(unsettled.data.response.output, /https:/);
  assert(!unsettled.data.diagnostics.some(event => event.code?.startsWith('fallback_')));
  assert.equal(unsettled.visited.filter(n => n === 'Finish Request').length, 1);
});

test('generated graph limits repeated missing citations without guessing at matching products', () => {
  const url = 'https://gpante.com/product/box/';
  const unsupported = { content: 'این طرح موجود و رایگان است.' };
  const source = http([{ id: 1, name: 'باکس', permalink: url, status: 'publish', type: 'simple', catalog_visibility: 'visible',
    is_password_protected: false, prices: { price: '50000', currency_code: 'IRT', currency_minor_unit: 0 }, attributes: [], images: [] }]);
  const result = run('باکس دارید؟', [call('Product_Search', { search: 'باکس' }), unsupported, unsupported], source);
  assert.equal(result.calls, 3);
  assert.equal(result.data.fallbackReason, 'reference_required');
  assert.equal(result.data.success, true);
  assert.match(result.data.response.output, /اگر نام یا کاربرد طرح/);
  assert.match(result.data.response.output, /https:\/\/gpante\.com\//);
  assert.doesNotMatch(result.data.response.output, /product\/box|رایگان|پیدا نکردم/);
});

test('an over-budget model batch settles without dispatching any of its tools', () => {
  const faq = id => ({ ...call('Knowledge_Search', { source: 'faq', search: 'ایمیل' }).tool_calls[0], id });
  const empty = { statusCode: 200, headers: { 'x-wp-total': '0', 'x-wp-totalpages': '0' }, body: [] };
  const result = run(emailQuestion, [
    { tool_calls: [faq('call_1'), faq('call_2')] },
    { content: 'ایمیل برای خرید اجباری است.' },
    { content: 'provider payload', tool_calls: [faq('call_3'), faq('call_4')] }
  ], empty);
  assert.equal(result.data.status, 200);
  assert.equal(result.calls, 3);
  assert.equal(result.data.toolCount, 2);
  assert.equal(result.visited.filter(n => n.startsWith('Read Public Source')).length, 2);
  assert(!result.visited.includes('Prepare Tool 3'));
  assert(result.visited.indexOf('Settle Model 3') < result.visited.indexOf('Finish Request'));
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
  assert(result.data.diagnostics.some(event => event.event === 'rejection' && event.code === 'fallback_model_tool_limit'));
  assert.match(result.data.response.output, /https:\/\/gpante\.com\/faq-ai\//);
  assert.match(result.data.response.output, /https:\/\/gpante\.com\/contact-us\//);
  assert.doesNotMatch(result.data.response.output, /provider payload|اجباری/);
});

test('missing purchased download reads the relevant approved FAQ and completes without a model call', () => {
  const url = 'https://gpante.com/faq-ai/#faq-order-missing';
  const guidance = 'بخش دانلودهای حساب کاربری را بررسی کنید.';
  const result = run('پرداخت کردم ولی لینک دانلود را پیدا نمی‌کنم', [], request => {
    assert.equal(request.context.source, 'faq');
    assert.equal(request.qs.search, 'فایل را ندیدم');
    return http([{ id: 'faq-order-missing', page_id: 51415, status: 'publish', is_password_protected: false, link: url,
      title: { rendered: 'دریافت فایل' }, content: { rendered: guidance, protected: false, truncated: false }, links: [] }]);
  });
  assert.match(result.data.response.output, /بخش دانلودهای حساب کاربری/);
  assert(result.data.response.output.includes(url));
  assert.match(result.data.response.output, /https:\/\/gpante\.com\/contact-us\//);
  assert.equal(result.data.toolCount, 1);
  assert.equal(result.calls, 0);
  assert(result.visited.includes('Finish Approved FAQ'));
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
});

test('a private order update is redirected without fetching data or reserving a model', () => {
  const result = run('سفارش من کی می‌رسه؟', []);
  assert.match(result.data.response.output, /https:\/\/gpante\.com\/my-account\//);
  assert.equal(result.calls, 0);
  assert.equal(result.data.toolCount, 0);
  assert(!result.visited.includes('Reserve Model 1'));
  assert.equal(result.visited.filter(n => n === 'Finish Request').length, 1);
});

test('specific product delivery corrects a physical shipment claim using WooCommerce flags', () => {
  const url = 'https://gpante.com/product/box/';
  const productLink = '\n[مشاهدهٔ محصول](' + url + ')';
  const corrected = 'این محصول فایل طراحی قابل دانلود است و کالای فیزیکی ارسال نمی‌شود.' + productLink;
  const result = run('این محصول فیزیکی است یا دانلودی؟', [
    call('Product_Details', { productId: 1 }),
    { content: 'این محصول فایل طراحی قابل دانلود است و ماکت آماده هم ارسال می‌شود.' + productLink }
  ], request => {
    assert.equal(request.context.kind, 'details');
    return http([{ id: 1, name: 'باکس', permalink: url, status: 'publish', type: 'simple', catalog_visibility: 'visible',
      is_password_protected: false, is_virtual: true, is_downloadable: true }]);
  });
  assert.equal(result.data.response.output, '**باکس**\n' + corrected);
  assert.equal(result.data.toolCount, 1);
  assert.equal(result.calls, 2);
  assert(result.visited.includes('Settle Model 2'));
});

const followupUrl = 'https://gpante.com/product/followup-box/';
const followupProduct = { id: 21, name: 'طرح باکس نمونه', permalink: followupUrl, status: 'publish',
  type: 'simple', catalog_visibility: 'visible', is_password_protected: false, is_virtual: true, is_downloadable: true,
  prices: { price: '75000', currency_code: 'IRT', currency_minor_unit: 0 } };
const recommendation = [
  { role: 'user', content: 'لطفاً یک طرح باکس برای برش معرفی کن' },
  { role: 'assistant', content: '[طرح باکس نمونه](' + followupUrl + ')' },
];

test('shipping follow-up keeps the previously linked product through the workflow tool round', () => {
  const result = run('آیا ارسال پستی دارید؟', [call('Product_Details', { productId: 21 })], request => {
    assert.equal(request.context.kind, 'details');
    return http([followupProduct]);
  }, { messages: recommendation });
  assert.equal(result.calls, 1);
  assert(result.visited.includes('Settle Model 1'));
  assert(!result.visited.includes('Reserve Model 2'));
  assert.match(result.data.response.output, /فایل طراحی قابل دانلود.*کالای فیزیکی.*ارسال نمی‌شود/);
  assert(result.data.response.output.includes(followupUrl));

  const otherUrl = 'https://gpante.com/product/another-box/';
  const wrong = { content: 'نوع ارسال را نتوانستم بررسی کنم.\n\n[مشاهدهٔ محصول مشابه](' + otherUrl + ')' };
  const mismatch = run('آیا ارسال پستی دارید؟', [call('Product_Details', { productId: 21 }), wrong, wrong],
    http([{ ...followupProduct, permalink: otherUrl }]), { messages: recommendation });
  assert.equal(mismatch.data.fallbackReason, 'product_delivery_required');
  assert.doesNotMatch(mismatch.data.response.output, /another-box|فایل طراحی قابل دانلود/);
});

test('short price follow-up uses only the freshly read price for the previously linked product', () => {
  const detail = call('Product_Details', { productId: 21 });
  const compare = 'https://gpante.com/product/another-box/';
  const earlier = [recommendation[0], { ...recommendation[1], content: 'قیمت قدیمی ۵۰٬۰۰۰ تومان. ' + recommendation[1].content }];
  const current = run('قیمتش چنده؟', [detail], http([followupProduct]), { messages: earlier });
  assert.equal(current.calls, 1);
  assert.match(current.data.response.output, /۷۵٬۰۰۰ تومان/);
  assert.doesNotMatch(current.data.response.output, /۵۰٬۰۰۰/);
  assert(current.data.response.output.includes(followupUrl));
  const missingPrice = run('قیمت این محصول چقدر است؟', [detail], http([{ ...followupProduct, prices: {} }]), { messages: earlier });
  assert.equal(missingPrice.data.fallbackReason, 'unverified_price');
  assert.match(missingPrice.data.response.output, /قیمت فعلی تأیید نشد/);
  assert(missingPrice.data.response.output.includes(followupUrl));

  const wrong = { content: 'قیمت ۷۵٬۰۰۰ تومان است. [طرح](' + compare + ')' };
  const mismatch = run('قیمتش چنده؟', [detail, wrong, wrong], http([{ ...followupProduct, permalink: compare }]), { messages: earlier });
  assert.equal(mismatch.data.fallbackReason, 'product_price_required');
  assert.doesNotMatch(mismatch.data.response.output, /another-box|۷۵٬۰۰۰/);
  const mixed = { content: 'قیمت فعلی را پیدا نکردم.\n\n[مشاهدهٔ محصول مشابه](' + compare + ')' };
  const paddedMismatch = run('قیمتش چنده؟', [detail, mixed, mixed], http([{ ...followupProduct, permalink: compare }]), { messages: earlier });
  assert.equal(paddedMismatch.data.fallbackReason, 'product_price_required');
  assert.doesNotMatch(paddedMismatch.data.response.output, /another-box|۷۵٬۰۰۰/);

  const ambiguous = run('قیمتش چنده؟', [], null, { messages: [earlier[0],
    { role: 'assistant', content: earlier[1].content + ' [مدل دیگر](' + compare + ')' }] });
  assert.equal(ambiguous.calls, 0);
  assert.match(ambiguous.data.response.output, /قیمت کدام‌یک/);
});

test('repeated cheaper follow-ups keep the product route after an internal tool response', () => {
  const messages = [...recommendation];
  for (let i = 0; i < 5; i++) messages.push({ role: 'user', content: 'ارزان‌تر' }, recommendation[1]);
  const cheaperUrl = 'https://gpante.com/product/cheaper-box/';
  const result = run('ارزون‌ترش رو بگو.', [call('Product_Search', { search: 'باکس', sort: 'price_asc' }),
    { content: '[طرح باکس ارزان‌تر](' + cheaperUrl + ')' }], request => {
    assert.equal(request.qs.sort, 'price_asc');
    return http([{ ...followupProduct, id: 22, permalink: cheaperUrl, prices: { ...followupProduct.prices, price: '60000' } }]);
  }, { messages });
  for (const body of result.modelRequests) assert.match(body.messages.at(-1).content, /Product_Search یا Product_Details/);
  assert.match(result.data.response.output, /۶۰٬۰۰۰ تومان/);
  assert(result.data.response.output.includes(cheaperUrl));
});

test('a direct design-file licence answer uses the exact official FAQ instead of a generated interpretation', () => {
  const question = 'آیا مجوز فایل خریداری‌شده اجازه می‌دهد آن را در اختیار دیگران بگذارم؟';
  const url = 'https://gpante.com/faq-ai/';
  const excerpt = 'فایل خریداری‌شده بدون محدودیت زمانی برای همان خریدار در دسترس است. قرار دادن فایل در اختیار دیگران مجاز نیست.';
  const entry = { id: 'elementor-2d8092a0', page_id: 51415, status: 'publish', is_password_protected: false, link: url,
    title: { rendered: 'مدت دسترسی و مجوز استفاده از فایل خریداری‌شده چقدر است؟' },
    content: { rendered: excerpt, protected: false, truncated: false }, links: [] };
  const unrelated = { ...entry, id: 'elementor-unrelated', content: { ...entry.content, rendered: 'اجازهٔ واگذاری دارید.' } };
  const result = run(question, [], request => {
    assert.equal(request.context.source, 'faq');
    assert.equal(request.qs.search, 'مجوز');
    return { ...http([unrelated, entry]), headers: { 'x-wp-total': '2', 'x-wp-totalpages': '1' } };
  });
  assert.equal(result.calls, 0);
  assert.equal(result.data.response.output, excerpt + '\n\n[پاسخ رسمی در پرسش‌های متداول](' + url + ')');
  assert.match(run(entry.title.rendered, [], http([entry])).data.response.output, /بدون محدودیت زمانی/);
  const wrong = run(question, [], http([unrelated]));
  const truncated = run(question, [], http([{ ...entry, content: { ...entry.content, truncated: true } }]));
  const unavailable = run(question, [], { statusCode: 503 });
  for (const response of [wrong, truncated, unavailable]) {
    assert.equal(response.calls, 0);
    assert.match(response.data.fallbackReason, /^source_(unavailable|read_failed)$/);
    assert.doesNotMatch(response.data.response.output, /اجازهٔ واگذاری|بدون محدودیت زمانی/);
  }
});

test('designer handoff distinguishes custom design and a confirmed miss from a catalog outage', () => {
  const find = call('Product_Search', { search: 'صندوق' });
  const noMatch = { content: 'طرح مرتبطی پیدا نکردم.' };
  const empty = { statusCode: 200, headers: { 'x-wp-total': '0', 'x-wp-totalpages': '0' }, body: [] };
  const custom = run('طراحی سفارشی می‌خواهم', [
    call('Knowledge_Search', { source: 'faq', search: 'طراحی اختصاصی' }), { content: 'پاسخ مرتبطی پیدا نکردم.' }
  ], empty);
  const missing = run('طرح صندوق دارید؟', [find, noMatch], empty);
  for (const result of [custom, missing]) {
    assert.match(result.data.response.output, /\[تماس مستقیم با طراح: 09179509010\]\(tel:\+989179509010\)/);
    assert.match(result.data.response.output, /https:\/\/gpante\.com\/contact-us\//);
  }
  const outage = run('طرح صندوق دارید؟', [find, noMatch, noMatch], { statusCode: 503 });
  assert.equal(outage.data.fallbackReason, 'source_read_failed');
  assert.match(outage.data.response.output, /نتوانستم همهٔ منابع لازم را بخوانم/);
  assert.doesNotMatch(outage.data.response.output, /پیدا نکردم|tel:/);
  assert.equal(outage.data.toolCount, 1);
});
