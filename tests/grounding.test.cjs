'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { admitted, modelRequest, modelResult, toolResult, requiredSource, groundingError, finish } = require('../src/chat.cjs');
const product = { id: 1, name: 'باکس', url: 'https://gpante.com/product/box/', price: { amount: '50000', currency: 'IRT' },
  attributes: [{ taxonomy: 'pa_file-format', terms: [{ name: 'DXF', slug: 'dxf' }] },
    { taxonomy: 'pa_thickness', terms: [{ name: '2.7', slug: '2.7' }] },
    { taxonomy: 'pa_materials-required', terms: [{ name: 'MDF', slug: 'mdf' }] }] };
const faq = { id: 'faq-email', url: 'https://gpante.com/faq-ai/#faq-email', links: [] };
const approvedFaq = (id, excerpt) => ({ id, kind: 'faq', excerpt, truncated: false, links: [],
  url: 'https://gpante.com/faq-ai/' + (id.startsWith('faq-') ? '#' + id : '') });
const facts = (source, results = [faq]) => ({ name: 'Knowledge_Search', source, ok: true, results });
const state = (chatInput, evidence = []) => ({ chatInput, messages: [{ role: 'user', content: chatInput }], callIndex: 1, toolCount: evidence.length, evidence });

test('purchase delivery questions read FAQ while unrelated product names retain product intent', () => {
  for (const q of ['خریدم کی ارسال میشه؟', 'امروز خرید کردم چه روزی ارسال میشه؟',
    'بعد از پرداخت فایل از کجا تحویل میگیرم؟', 'سفارشم با پست ارسال میشه؟']) {
    assert.equal(requiredSource(state(q)), 'faq', q);
  }
  assert.equal(requiredSource(state('طرح پستچی دارید؟')), 'products');
  assert.equal(requiredSource(state('طرح کامیون حمل بار دارید؟')), 'products');
  assert.equal(requiredSource(state('با پست ارسال می‌کنید یا فایل دانلودی این باکس رو دارید؟')), 'products');
  assert.equal(requiredSource(state('جنس این محصول چیست؟')), 'products');
  assert.equal(requiredSource(state('این ماکت از چه موادی ساخته می‌شود؟')), 'products');
  assert.equal(requiredSource(state('فایل DXF چیست؟')), 'faq');
});

test('missing downloads after payment use FAQ without capturing a fresh product question', () => {
  for (const question of ['پرداخت کردم ولی لینک دانلود نیومده', 'از حسابم پول کم شده ولی فایل رو نمی‌بینم']) {
    assert.equal(requiredSource(state(question)), 'faq', question);
  }
  assert.equal(requiredSource(state('فایل را قبلاً خریدم، این مدل جدید را پیدا نمی‌کنم')), null);
});

test('clear purchase and public delivery use proven first-page FAQ terms without replacing specialized reads', () => {
  const request = (id, search, source = 'faq') => ({ id, type: 'function', function: {
    name: 'Knowledge_Search', arguments: JSON.stringify({ source, search })
  } });
  const run = (s, calls) => modelResult(s, { statusCode: 200, body: {
    usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
    choices: [{ finish_reason: 'tool_calls', message: { tool_calls: calls } }]
  } });
  const search = call => JSON.parse(call.function.arguments).search;
  for (const [question, broad, canonical] of [
    ['نحوه خرید از این سایت چطوره؟', 'نحوه خرید', 'سفارش طرح'],
    ['روش ثبت سفارش طرح چیست؟', 'راهنمای خرید', 'سفارش طرح'],
    ['آیا ارسال پستی دارید؟', 'ارسال پستی', 'تحویل فایل'],
    ['پرداخت کردم ولی لینک دانلود نیومده', 'دانلود', 'فایل را ندیدم'],
  ]) {
    const s = state(question);
    assert.equal(requiredSource(s), 'faq', question);
    assert(modelRequest(s, 'system').body.messages.some(m => m.content.includes(`search="${canonical}"`)), question);
    const parsed = run(s, [request('one', broad), request('two', 'بازپرداخت')]);
    assert.equal(search(parsed.pendingTool), canonical, question);
    assert.equal(search(parsed.pendingTools[0]), 'بازپرداخت');
    assert.deepEqual(parsed.messages.at(-1).tool_calls[0], parsed.pendingTool);
    assert.equal(search(run(s, [request('exact', canonical), request('other', broad)]).pendingTools[0]), broad);
    assert.equal(search(run(s, [request('three', 'ارسال باکس هدیه ستاره')]).pendingTool), 'ارسال باکس هدیه ستاره');
    assert.equal(search(run(s, [request('four', broad, 'site')]).pendingTool), broad);
    assert.equal(search(run(state(question, [facts('faq', [])]), [request('five', broad)]).pendingTool), broad);
  }
  for (const question of ['شرایط خرید از سایت چیه؟', 'قوانین خرید طرح چیست؟',
    'پرداخت کردم ولی لینک دانلود نیومده و می‌خواهم درخواست بازپرداخت بدم']) {
    assert.equal(search(run(state(question), [request('qualified', 'بازپرداخت')]).pendingTool), 'بازپرداخت');
  }
  const followup = 'آیا با پست ارسال می‌کنید؟';
  const context = { ...state(followup), messages: [{ role: 'user', content: 'محصول باکس هدیه را نشان بده' },
    { role: 'assistant', content: `این گزینه را ببینید: [باکس](${product.url})` }, { role: 'user', content: followup }] };
  assert.equal(requiredSource(context), 'products');
  assert.equal(search(run(context, [request('related', 'ارسال باکس هدیه')]).pendingTool), 'ارسال باکس هدیه');
});

test('generic order instructions do not add the custom designer contact and FAQ misses can offer the FAQ page', () => {
  const question = 'راهنمای سفارش طرح';
  const entry = approvedFaq('faq-order-process', 'محصول را به سبد خرید اضافه کنید.');
  const r = modelRequest(state(question, [facts('faq', [entry])]), 'system');
  assert.equal(r.success, true);
  assert.match(r.response.output, /faq-order-process/);
  assert(!r.response.output.includes('tel:'));
  assert.equal(groundingError(state(question, [facts('faq', [])]), 'پاسخ مرتبطی پیدا نکردم.\n[پرسش‌های متداول](https://gpante.com/faq-ai/)'), null);
});

test('practical design purchase and download guidance requires current FAQ evidence', () => {
  const purchased = ['بعد از خرید فایل از کجا دانلود کنم؟', 'فایل خریدم از کجا دانلودش کنم؟',
    'فایل خریداری‌شده را از کجا دانلود کنم؟', 'می‌خوام فایل خریدم رو دانلود کنم، چطور؟'];
  const questions = ['دوره کورل خریدم؛ فایل را از کجا دانلود کنم؟',
    'خرید فایل CDR شامل ماکت آماده است؟', 'خرید فایل DXF شامل کالای فیزیکی است؟',
    'طرح را از کجا دانلود کنم؟'];
  const delivery = { id: 'faq-design-delivery', url: 'https://gpante.com/faq-ai/#faq-design-delivery', links: [] };
  for (const question of [...purchased, ...questions]) {
    assert.equal(requiredSource(state(question)), 'faq', question);
    assert.equal(groundingError(state(question), 'خرید شامل فایل طراحی قابل دانلود است.'), 'source_required', question);
    assert.equal(groundingError(state(question, [facts('products', [product])]), 'خرید شامل فایل طراحی قابل دانلود است.'), 'source_required', question);
    if (purchased.includes(question)) {
      const response = modelRequest(state(question, [facts('faq', [approvedFaq('faq-order-download', 'بخش دانلودها یا جزئیات سفارش را ببینید.')])]), 'system');
      assert.match(response.response.output, /\/my-account\/downloads\//, question);
      assert.equal(groundingError(state(question, [facts('faq', [delivery])]), 'راهنمای تحویل فایل.\n[راهنما](' + delivery.url + ')'), 'faq_claim_unverified', question);
    } else {
      assert.equal(groundingError(state(question, [facts('faq', [delivery])]), 'راهنمای تحویل فایل.\n[راهنما](' + delivery.url + ')'), null, question);
    }
  }
  for (const question of ['این محصول را بخرم ماکت آماده ارسال می‌شود؟', 'این محصول فیزیکی است یا دانلودی؟', 'جنس این محصول چیست؟',
    'قیمت طرح ماکت چقدر است؟', 'چطور قیمت طرح را قبل از خرید ببینم؟',
    'قیمت خرید طرح شامل هزینه فایل هم هست؟', 'طرح رایگان گل برای دانلود دارید؟',
    'طرح رایگان برای دانلود از کجا پیدا کنم؟', 'طرح پستچی دارید؟']) {
    assert.equal(requiredSource(state(question)), 'products', question);
  }
  for (const question of ['کورل را از کجا دانلود کنم؟', 'فایل راهنمای نصب کورل را از کجا دانلود کنم؟',
    'آموزش کورل را از کجا دانلود کنم؟']) assert.equal(requiredSource(state(question)), 'site', question);
  for (const question of ['خرید طرح ماکت شامل فایل CDR است؟', 'خرید طرح ماکت شامل چه فرمت و ضخامت هایی است؟',
    'خرید این طرح شامل فایل CDR است؟', 'خرید طرح ماکت آماده شامل چه فرمت هایی است؟',
    'خرید طرح ماکت شامل قطعات MDF است؟', 'خرید طرح ماکت شامل چه ابعاد و اندازه هایی است؟',
    'خرید طرح ماکت با ضخامت ۳ میل، چه چیزی دریافت می‌کنم؟']) {
    assert.equal(requiredSource(state(question)), null, question);
  }
  assert.equal(requiredSource(state('خرید این طرح شامل چه متریالی است؟')), 'products');
  assert.equal(requiredSource(state('متن قوانین خرید و دانلود و بازپرداخت را بگو')), 'guides');
});

test('course follow-up does not turn an installer version or an incomplete catalogue into course claims', () => {
  const url = 'https://gpante.com/course-sample/';
  const history = [{ role: 'user', content: 'دوره کورل چی یاد می‌دهد؟' }, { role: 'assistant', content: 'آموزش مقدماتی کورل' }];
  const course = { kind: 'page', url, title: 'دورهٔ آموزش کورل' };
  const q = 'نرم افزار مورد آموزش چ ورژنی هست؟';
  const version = { ...state(q, [facts('site', [{ ...course, excerpt: 'برای نصب، نسخه‌های کورل ۲۰۲۰ و ۲۰۲۱ پیشنهاد شده است.' }])]), messages: history };
  const reply = 'مدرس در این دوره کورل ۲۰۲۱ استفاده می‌کند.\n[دوره](' + url + ')';
  assert.equal(groundingError(version, reply), 'course_fact_unverified');
  const sourced = { ...version, evidence: [facts('site', [{ ...course, excerpt: 'مدرس در ویدئوهای دوره از کورل ۲۰۲۱ استفاده می‌کند.' }])] };
  assert.equal(groundingError(sourced, reply), null);
  const scope = { ...state('این دوره تا پیشرفته هم ادامه داره؟', [facts('site', [{ ...course, excerpt: 'این دوره مقدماتی است.' }])]), messages: history };
  assert.equal(groundingError(scope, 'دورهٔ پیشرفته نداریم.\n[دوره](' + url + ')'), 'course_fact_unverified');
});

test('the shape gate does not confuse necklaces with round boxes and keeps explicit multiple shapes grounded', () => {
  const necklace = { ...product, name: 'جعبه گردنبند' };
  const link = `فایل طراحی قابل دانلود. [طرح](${product.url})`;
  const search = [{ name: 'Product_Search', ok: true, status: 'ok', results: [necklace] }];
  assert.equal(groundingError(state('یک جعبه برای گردنبند معرفی کن', search), link), null);
  assert.equal(groundingError(state('باکس مثلثی و بیضی دارید؟', search), link), 'shape_unverified');
});

test('known public policies use the matching current FAQ text and reject contradictory or unrelated citations', () => {
  const order = approvedFaq('faq-order-process', 'محصول را به سبد خرید اضافه کنید.');
  const delivery = approvedFaq('elementor-55836bfc', 'فایل طراحی قابل دانلود را دریافت می‌کنید. کالای فیزیکی ارسال نمی‌شود.');
  const email = approvedFaq('faq-order-no-email', 'در مسیر معمول خرید، ایمیل اختیاری است.');
  const missing = approvedFaq('faq-order-missing', 'بخش دانلود یا جزئیات سفارش را ببینید.');
  for (const [q, entry, invented] of [
    ['طرح را چطور بخرم؟', order, 'عکس کارت بانکی را بفرستید.'],
    ['آیا ارسال پستی دارید؟', delivery, 'ماکت فیزیکی تا دو روز دیگر ارسال می‌شود.'],
    ['آیا خرید طرح، شامل ماکت آماده است؟', delivery, 'ماکت فیزیکی ارسال می‌شود.'],
    ['بعد از خرید چی دریافت می‌کنم؟', delivery, 'ماکت فیزیکی ارسال می‌شود.'],
    ['ایمیل ندارم می‌توانم خرید کنم؟', email, 'ایمیل الزامی است.'],
    ['پرداخت کردم ولی لینک دانلود نیومده', missing, 'پرداخت شما ناموفق بود.'],
  ]) {
    const s = state(q, [facts('faq', [entry])]);
    assert.equal(requiredSource(s), 'faq', q);
    const wrong = invented + ' [راهنما](' + entry.url + ')';
    assert.equal(groundingError(s, wrong), 'faq_claim_unverified', q);
    assert.equal(groundingError(state(q, [facts('faq', [faq])]), invented + ' [راهنما](' + faq.url + ')'), 'faq_claim_unverified', q);
    const verified = modelRequest(s, 'system');
    assert.equal(verified.success, true, q);
    assert.equal(verified.body, undefined);
    assert.match(verified.response.output, /پاسخ رسمی در پرسش‌های متداول/);
    assert(verified.response.output.startsWith(entry.excerpt), q);
  }
});

test('a private order status links public account/support without generating a status or reading an unrelated FAQ', () => {
  for (const q of ['سفارش من کی می‌رسه؟', 'سفارشم با پست ارسال میشه؟', 'شماره سفارش ۱۲۳ چی شد؟', 'سفارش من پرداخت شده؟']) {
    const s = state(q);
    const answered = modelRequest(s, 'system');
    assert.equal(answered.success, true, q);
    assert.equal(answered.body, undefined);
    assert.match(answered.response.output, /https:\/\/gpante\.com\/my-account\//);
    assert.match(answered.response.output, /https:\/\/gpante\.com\/contact-us\//);
    assert.doesNotMatch(answered.response.output, /۱۲۳|123|دو روز|ارسال شده/);
    assert.equal(groundingError(s, 'سفارش شما تا دو روز دیگر می‌رسد.'), 'private_order_status');
  }
  const mixed = modelRequest(state('سفارش من کی می‌رسه و فرمت محصول چیست؟'), 'system');
  assert.equal(mixed.success, true);
  assert.match(mixed.response.output, /سؤال دیگر را در پیام جداگانه/);
});

test('checkout FAQ templates do not mask a second public question in the same turn', () => {
  const checkout = [approvedFaq('faq-order-no-email', 'در مسیر معمول خرید، ایمیل اختیاری است.'),
    approvedFaq('faq-order-login', 'خرید مهمان فعال است.'), approvedFaq('faq-order-missing', 'بخش دانلود یا جزئیات سفارش را ببینید.')];
  for (const q of ['ایمیل ندارم می‌توانم خرید کنم و فرمت DXF دارد؟',
    'خرید مهمان و نصب فایل را توضیح بده', 'بدون حساب می‌شود خرید کرد؟ برای نصب برنامه راهنما هم می‌خواهم.',
    'پرداخت کردم ولی لینک دانلود نیومده و محصول قفسه دارین؟']) {
    const r = modelRequest(state(q, [facts('faq', checkout)]), 'system');
    assert.notEqual(r.done, true, q);
    assert(r.body, q);
  }
});

test('the file licence shortcut does not answer unrelated questions or decide physical-sale permissions', () => {
  const entry = approvedFaq('elementor-2d8092a0', 'اشتراک‌گذاری فایل خریداری‌شده مجاز نیست.');
  for (const q of ['مجوز استفاده از فایل چیست؟ یک دورهٔ کورل هم معرفی کن.',
    'مدت مجوز فایل چقدره و دانلودش کجاست؟', 'مجوز فایل چقدره، از کجا دانلودش کنم؟',
    'مجوز فایل چقدره و این فایل برای چه دستگاهی مناسبه؟',
    'طبق مجوز فایل می‌توانم کالایی را که از روی طرح می‌سازم بفروشم؟',
    'با مجوز این طرح چند بار اجازهٔ دانلود فایل را دارم؟']) {
    const r = modelRequest(state(q, [facts('faq', [entry])]), 'system');
    assert(r.body, q);
    assert.notEqual(r.done, true, q);
  }
});

test('current WooCommerce evidence supplies exact product delivery in direct and contextual questions', () => {
  const direct = 'ارسال این محصول بعد از خرید چطور است؟ ' + product.url;
  const followup = 'آیا با پست ارسال می‌کنید؟';
  const context = { ...state(followup), messages: [{ role: 'assistant', content: '[باکس](' + product.url + ')' }, { role: 'user', content: followup }] };
  for (const s of [state(direct), context]) {
    assert.equal(requiredSource(s), 'products');
    assert.equal(groundingError(s, 'با پست ارسال خواهد شد.'), 'source_required');
    const item = { ...product, virtual: true, downloadable: true };
    const evidence = [{ name: 'Product_Details', ok: true, results: [item] }];
    const answered = modelRequest({ ...s, evidence }, 'system');
    assert.equal(answered.success, true);
    assert.equal(answered.body, undefined);
    assert.match(answered.response.output, /فایل طراحی قابل دانلود/);
    assert(answered.response.output.includes(product.url));
    const other = { ...s, evidence: [{ ...evidence[0], results: [{ ...item, url: 'https://gpante.com/product/other/' }] }] };
    assert.equal(groundingError(other, 'با پست ارسال خواهد شد.'), 'product_delivery_required');
  }
});

test('course syllabus and product package contents retain their own current-turn sources', () => {
  const course = { id: 42, kind: 'page', url: 'https://gpante.com/corel-course/',
    content: 'دوره شامل رسم شکل و آماده سازی فایل برش است.', truncated: false };
  const read = { name: 'Knowledge_Read', source: 'site', ok: true, results: [course] };
  for (const question of ['قبل از خرید، دوره کورل شامل چه مباحثی است؟',
    'قبل از خرید دوره کورل چه چیزی دریافت می‌کنم؟', 'بعد از خرید دوره کورل چه چیزی یاد می‌گیرم؟']) {
    assert.equal(requiredSource(state(question)), 'site', question);
    assert.equal(groundingError(state(question, [read]), course.content + '\n[دوره](' + course.url + ')'), null, question);
    assert.equal(groundingError(state(question, [facts('faq')]), 'دوره شامل رسم شکل است.'), 'source_required', question);
  }
  const details = { name: 'Product_Details', source: 'products', ok: true,
    results: [{ ...product, summary: 'بسته شامل قطعات بدنه و سقف است. ابعاد آن ۳۰ در ۲۰ سانتی‌متر است.' }] };
  for (const question of ['خرید طرح ماکت شامل چه قطعاتی است؟', 'خرید این طرح شامل چه بخش‌هایی است؟']) {
    assert.equal(requiredSource(state(question)), null, question);
    assert.equal(groundingError(state(question, [details]), 'بسته شامل قطعات بدنه و سقف است.\n[محصول](' + product.url + ')'), null, question);
  }
  const modelReply = (question, text, evidence = [details]) => modelResult(state(question, evidence), { statusCode: 200, body: {
    usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, choices: [{ finish_reason: 'stop', message: { content: text } }],
  } });
  const link = '\n[محصول](' + product.url + ')';
  for (const [question, answer] of [
    ['خرید طرح ماکت شامل چه قطعاتی است؟', 'بسته شامل قطعات بدنه و سقف است.'],
    ['ابعاد این باکس چیست؟', 'ابعاد این مدل ۳۰ در ۲۰ سانتی‌متر است.'],
  ]) {
    const result = modelReply(question, answer + link);
    assert.equal(result.success, true);
    assert.equal(result.output, answer + link);
  }
  const second = { ...product, id: 2, name: 'مدل دوم', url: 'https://gpante.com/product/box-2/', summary: 'بسته شامل قطعات بدنه است.' };
  const comparison = 'بستهٔ اول قطعات بدنه و سقف دارد.' + link + '\n\nبستهٔ دوم فقط قطعات بدنه دارد.\n[مدل دوم](' + second.url + ')';
  const compared = modelReply('این دو مدل چه تفاوتی دارند؟', comparison, [details, { ...details, results: [second] }]);
  assert.equal(compared.success, true);
  assert.equal(compared.output, comparison);
  const badPrice = modelReply('بسته شامل چه قطعاتی است و قیمتش چقدر است؟', 'قیمت بسته شامل قطعات بدنه ۶۰٬۰۰۰ تومان است.' + link);
  assert.equal(badPrice.success, true);
  assert.match(badPrice.output, /۵۰٬۰۰۰ تومان/);
  assert.doesNotMatch(badPrice.output, /۶۰٬۰۰۰/);
});

test('a linked verified virtual download must be introduced as a downloadable design file', () => {
  const item = { ...product, virtual: true, downloadable: true };
  const s = state('ماکت ساختمان دارید؟', [{ name: 'Product_Search', source: 'products', ok: true, status: 'ok', results: [item] }]);
  const link = '[مشاهدهٔ محصول](' + product.url + ')';
  assert.equal(groundingError(s, 'بله موجود است.\n' + link), 'product_type_required');
  assert.equal(groundingError(s, 'این محصول فایل طراحی قابل دانلود است، نه ماکت آماده.\n' + link), null);
  for (const description of ['این محصول ماکت آماده است و فایل دانلودی نیست.',
    'این فایل قابل دانلود نیست؛ ماکت آماده دریافت می‌کنید.',
    'این فایل دیجیتال است و ماکت آماده هم ارسال می‌شود.',
    'فایل طراحی قابل دانلود است و با پست ارسال می‌شود.',
    'این محصول فایل طراحی قابل دانلود است و ماکت آماده بدون هزینه ارسال می‌شود.']) {
    const reply = description + '\n' + link;
    assert.equal(groundingError(s, reply), 'product_type_required', description);
    const result = modelResult({ ...s, callIndex: 4 }, { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      choices: [{ finish_reason: 'stop', message: { content: reply } }] } });
    assert.equal(result.success, true);
    assert.equal(result.success, true);
    assert.match(result.response.output, /فایل طراحی قابل دانلود است و کالای فیزیکی ارسال نمی‌شود/);
    assert(result.response.output.includes(product.url));
    assert(!result.response.output.includes(description));
  }
  assert.equal(groundingError(s, 'این محصول فایل طراحی قابل دانلود است و ماکت آماده ارسال نمی‌شود.\n' + link), null);
  assert.equal(groundingError(s, '**طرح ماکت آماده**\nفایل طراحی قابل دانلود است.\n' + link), null);
  assert.equal(groundingError(s, 'طرح ماکت آماده یک فایل طراحی قابل دانلود است.\n' + link), null);
  assert.equal(groundingError(s, 'طرح پستچی یک فایل طراحی قابل دانلود است.\n' + link), null);
  assert.equal(groundingError(s, 'فایل طراحی قابل دانلود است و ماکت آماده بدون هزینه ارسال نمی‌شود.\n' + link), null);
  assert.equal(groundingError(s, 'این محصول نه ماکت آماده است بلکه یک فایل طراحی قابل دانلود است.\n' + link), null);
  assert.equal(groundingError(s, 'این محصول نه یک ماکت آماده است و نه کالای فیزیکی است؛ فایل طراحی قابل دانلود است.\n' + link), null);
  assert.equal(groundingError(s, 'این محصول نه **ماکت آماده است** بلکه یک **فایل طراحی قابل دانلود** است.\n' + link), null);
  assert.equal(groundingError(s, 'فایل طراحی قابل دانلود است و **ماکت آماده بدون هزینه ارسال می‌شود**.\n' + link), 'product_type_required');
  for (const flags of [{}, { virtual: null, downloadable: null }, { virtual: false, downloadable: false },
    { virtual: false, downloadable: true }]) {
    assert.equal(groundingError({ ...s, evidence: [{ ...s.evidence[0], results: [{ ...product, ...flags }] }] }, 'این گزینه موجود است.\n' + link), null);
  }
});

test('normalizing existing referral labels always preserves the response and replay length cap', () => {
  const s = state('طراحی سفارشی می خواهم', [facts('faq', [])]);
  const start = 'اطلاعات کافی نیست.';
  const tail = '\n[x](tel:+989179509010)\n[c](https://gpante.com/contact-us/)';
  const content = start + ' '.repeat(8000 - start.length - tail.length) + tail;
  assert.equal(content.length, 8000);
  const result = modelResult(s, { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    choices: [{ finish_reason: 'stop', message: { content } }] } });
  assert.equal(result.success, true);
  assert(result.output.length <= 8000);
  assert.equal(result.output.split('tel:+989179509010').length, 2);
  assert.equal(result.output.split('https://gpante.com/contact-us/').length, 2);
  const replay = admitted({}, { allowed: true, replay: true, requestId: 'a'.repeat(32), output: result.output });
  assert.equal(replay.status, 200);
  assert.equal(replay.response.output, result.output);
});

test('raw and Markdown approved referral destinations normalize to one phone/contact pair', () => {
  const s = state('طراحی اختصاصی می خواهم', [facts('faq')]);
  const phone = 'tel:+989179509010';
  const contact = 'https://gpante.com/contact-us/';
  for (const existing of [phone + '\n' + contact, '[x](' + phone + ')\n' + phone + '\n[c](' + contact + ')\n' + contact]) {
    const content = 'برای بررسی طراحی، این راهنما را ببینید.\n[راهنما](' + faq.url + ')\n' + existing;
    const result = modelResult(s, { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      choices: [{ finish_reason: 'stop', message: { content } }] } });
    assert.equal(result.success, true);
    assert.equal(result.output.split(phone).length, 2);
    assert.equal(result.output.split(contact).length, 2);
    assert(result.output.includes('09179509010'));
  }
});

test('custom design and honest product absence return the approved call and contact links together', () => {
  const done = (s, output) => modelResult(s, { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    choices: [{ finish_reason: 'stop', message: { content: output } }] } });
  const phone = '[تماس مستقیم با طراح: 09179509010](tel:+989179509010)';
  const contact = '[صفحهٔ تماس با ما](https://gpante.com/contact-us/)';
  const absence = 'طرح مرتبطی پیدا نکردم.';
  const custom = state('طراحی سفارشی می خواهم', [facts('faq', [])]);
  const missing = state('طرح صندوق دارید؟', [{ name: 'Product_Search', source: 'products', ok: true, status: 'no_matches', results: [] }]);
  for (const s of [custom, missing]) {
    const result = done(s, absence);
    assert.equal(result.success, true);
    assert(result.output.includes(phone));
    assert(result.output.includes(contact));
    assert.equal(result.response.output, result.output);
  }
  const paired = done(custom, absence + '\n' + phone + '\n' + contact);
  assert.equal(paired.success, true);
  assert.equal(paired.output.split('tel:+989179509010').length, 2);
  assert.equal(paired.output.split('https://gpante.com/contact-us/').length, 2);
  const unavailable = { ...missing, evidence: [{ ...missing.evidence[0], ok: false, status: 'transport_error' }] };
  assert(!done(unavailable, 'اطلاعات فعلاً در دسترس نیست.').output.includes('tel:'));
  const incomplete = { ...missing, evidence: [{ ...missing.evidence[0], status: 'incomplete_source', coverage: { complete: false } }] };
  assert(!done(incomplete, 'اطلاعات فعلاً در دسترس نیست.').output.includes('tel:'));
  const found = { ...missing, evidence: [{ ...missing.evidence[0], status: 'ok', results: [product] }] };
  assert(!done(found, 'این گزینه موجود است.\n[محصول](' + product.url + ')').output.includes('tel:'));
  assert(!finish({ output: absence }).includes('tel:'));
  const clause = 'اطلاعات کافی نیست.\n';
  const long = done(custom, clause.repeat(Math.floor(7990 / clause.length)).trim());
  assert.equal(long.success, true);
  assert(long.output.length <= 8000);
  assert(long.output.includes(phone) && long.output.includes(contact));
});

test('source requirements are narrow, preserve explicit intent, and use context only for follow-ups', () => {
  for (const q of ['ایمیل ندارم می‌توانم خرید کنم؟', 'شماره همراه برای خرید اجباریه؟', 'زبانه تو شیار جا نمیره', 'DXF چیست؟', 'طراحی اختصاصی می‌خواهم']) assert.equal(requiredSource(state(q)), 'faq', q);
  assert.equal(requiredSource(state('طرح استند موبایل دارید؟')), 'products');
  assert.equal(requiredSource(state('باکس MDF معرفی کن و بگو بدون ایمیل میشه خرید؟')), 'faq');
  assert.equal(requiredSource(state('آموزش کورل')), 'site');
  assert.equal(requiredSource(state('متن قوانین بازپرداخت')), 'guides');
  assert.equal(requiredSource(state('سلام')), null);
  assert.equal(requiredSource(state('پایتخت فرانسه کجاست؟')), null);
  assert.equal(requiredSource(state('قیمت دلار چنده؟')), null);
  assert.equal(requiredSource({ ...state('ارزان‌ترش را داری؟'), messages: [{ role: 'user', content: 'باکس MDF دارید؟' }, { role: 'assistant', content: 'گزینه قبلی' }, { role: 'user', content: 'ارزان‌ترش را داری؟' }] }), 'products');
});

test('factual answers require the right current-turn source; greeting needs no source', () => {
  const q = 'چرا ایمیل در تسویه حساب پرسیده می‌شود؟';
  assert.equal(groundingError(state('سلام'), 'سلام؛ چطور کمک کنم؟'), null);
  assert.equal(groundingError(state(q), 'ایمیل الزامی است.'), 'source_required');
  assert.equal(groundingError(state(q, [facts('guides')]), 'ایمیل الزامی است.'), 'source_required');
  assert.equal(groundingError(state(q, [facts('faq')]), 'ایمیل اختیاری است. [مرجع](' + faq.url + ')'), null);
  assert.equal(groundingError(state(q, [facts('faq')]), 'ایمیل اختیاری است.'), 'reference_required');
});

test('citations must come from this turn, including exact FAQ anchors and design references', () => {
  const s = state('چرا ایمیل در تسویه حساب پرسیده می‌شود؟', [facts('faq')]);
  assert.equal(groundingError(s, '[مرجع](https://gpante.com/faq-ai/#faq-made-up)'), 'unverified_reference');
  assert.equal(groundingError(s, '[تلگرام](https://t.me/gpante_designer)'), 'unverified_reference');
  assert.equal(groundingError({ ...s, evidence: [facts('faq', [{ ...faq, links: [{ url: 'https://t.me/gpante_designer' }] }])] }, '[مرجع](' + faq.url + ') [تلگرام](https://t.me/gpante_designer)'), null);
  assert.equal(groundingError(state('باکس دارید؟'), '[محصول](' + product.url + ')'), 'source_required');
});

test('product price and supported attributes are checked against the linked product, not another result', () => {
  const s = state('باکس MDF دارید؟', [{ name: 'Product_Search', ok: true, results: [product, { ...product, id: 2, url: 'https://gpante.com/product/other/', price: { amount: '60000', currency: 'IRT' } }] }]);
  const reply = price => '**باکس**\n| ویژگی | مشخصات |\n| قیمت | ' + price + ' |\n| فرمت | DXF |\n| ضخامت | ۲٫۷ میلی‌متر |\n| متریال | MDF |\n[محصول](' + product.url + ')';
  assert.equal(groundingError(s, reply('۵۰٬۰۰۰ تومان')), null);
  assert.equal(groundingError(s, reply('۵۰ هزار تومان')), null);
  assert.equal(groundingError(s, reply('۶۰٬۰۰۰ تومان')), 'price_mismatch');
  assert.equal(groundingError(s, reply('۵۰٬۰۰۰ ریال')), 'price_mismatch');
  assert.equal(groundingError(s, reply('رایگان')), 'price_mismatch');
  for (const [from, to] of [['DXF', 'CDR'], ['۲٫۷ میلی‌متر', '۳ میلی‌متر'], ['MDF', 'پلکسی']]) assert.equal(groundingError(s, reply('۵۰٬۰۰۰ تومان').replace(from, to)), 'attribute_mismatch');
  assert.equal(groundingError(s, reply('۵۰٬۰۰۰ تومان').replace(product.url, 'https://gpante.com/product/invented/')), 'unverified_reference');
  assert.equal(groundingError(s, 'این فایل CDR با ضخامت ۶ میلی‌متر برای پلکسی است.\n[محصول](' + product.url + ')'), 'attribute_mismatch');
});

test('product cards use only named verified picks, separate currencies and preserve a link when price is missing', () => {
  const variable = { ...product, name: 'محصول متغیر', type: 'variable',
    url: 'https://gpante.com/product/variable/', priceRange: { min: { amount: '0.00', currency: 'USD' }, max: { amount: '1200.50', currency: 'USD' } } };
  const unknown = { ...product, id: 2, name: 'بدون قیمت', url: 'https://gpante.com/product/unknown/', price: null };
  const incidental = { ...product, id: 3, url: 'https://gpante.com/product/incidental/' };
  const s = state('قیمت این محصولات را بگو', [{ name: 'Product_Search', ok: true, source: 'products', results: [variable, unknown, incidental] }]);
  const content = `اولی با CDR و ضخامت ۶ میلی‌متر ۷۵ دلار است.\n[محصول](${variable.url})\n\nاین یکی رایگان است.\n[محصول](${unknown.url})`;
  const result = modelResult(s, { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    choices: [{ finish_reason: 'stop', message: { content } }] } });
  assert.equal(result.fallbackReason, 'unverified_price');
  assert.match(result.output, /از ۰ دلار تا ۱٬۲۰۰٫۵ دلار/);
  assert.match(result.output, /DXF/);
  assert.match(result.output, /۲٫۷/);
  assert.match(result.output, /قیمت فعلی تأیید نشد/);
  assert(result.output.includes(variable.url));
  assert(result.output.includes(unknown.url));
  assert(!result.output.includes(incidental.url));
  assert.doesNotMatch(result.output, /رایگان|CDR|۶ میلی|۷۵ دلار/);
});

test('a verified product card preserves a separate cited public FAQ answer', () => {
  const s = state('این محصول را نشان بده و آیا ایمیل برای خرید لازم است؟', [
    { name: 'Product_Search', ok: true, source: 'products', results: [product] },
    facts('faq', [{ ...faq, title: 'ایمیل', excerpt: 'ایمیل اختیاری است.' }]),
  ]);
  const reply = `این باکس را ببینید.\n[محصول](${product.url})\n\nایمیل اختیاری است.\n[راهنما](${faq.url})`;
  const result = modelResult(s, { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
    choices: [{ finish_reason: 'stop', message: { content: reply } }] } });
  assert.equal(result.success, true);
  assert.match(result.output, /ایمیل اختیاری است/);
  assert.match(result.output, /۵۰٬۰۰۰ تومان/);
  assert(result.output.includes(faq.url));
  assert(result.output.includes(product.url));
});

test('decimal thickness names and canonical slugs never authorize their integer components', () => {
  for (const term of [
    { name: '۲٫۷ میلیمتر', slug: '2-7' },
    { name: '', slug: '2-7' },
    { name: '۲٫۶ میلیمتر', slug: '2-6-%d9%85%db%8c%d9%84%db%8c%d9%85%d8%aa%d8%b1' },
    { name: '۲٫۴۵ میلیمتر', slug: '2-45-mm' },
  ]) {
    const expected = term.slug.startsWith('2-45') ? '2.45' : term.slug.startsWith('2-6') ? '2.6' : '2.7';
    const item = { ...product, attributes: [{ taxonomy: 'pa_thickness', terms: [term] }] };
    const s = state('باکس دارید؟', [{ name: 'Product_Search', ok: true, results: [item] }]);
    const reply = thickness => '| ضخامت | ' + thickness + ' میلی‌متر |\n[محصول](' + item.url + ')';
    for (const value of [expected, expected.replace('.', '-'), expected.replace('.', ',')]) {
      assert.equal(groundingError(s, reply(value)), null, JSON.stringify({ term, value }));
    }
    for (const value of expected.split('.')) {
      assert.equal(groundingError(s, reply(value)), 'attribute_mismatch', JSON.stringify({ term, value }));
    }
  }
});

test('explicit CDR table versions match the linked product while generic CDR remains valid', () => {
  const item = { ...product, attributes: [{ taxonomy: 'pa_file-format', terms: [{ name: 'CDR نسخه ۱۵', slug: 'cdr-v15' }] }] };
  const s = state('باکس دارید؟', [{ name: 'Product_Search', ok: true, results: [item] }]);
  const reply = format => '| فرمت | ' + format + ' |\n[محصول](' + item.url + ')';
  for (const format of ['CDR', 'CDR۱۵', 'CDR ۱۵', 'CDR نسخه۱۵', 'CDR نسخهٔ۱۵', 'CDR (نسخه۱۵)', 'CDR:۱۵', 'CDR v15', 'CDR version 15', 'cdr-v15', 'کورل ۱۵']) {
    assert.equal(groundingError(s, reply(format)), null, format);
  }
  for (const format of ['CDR۲۰', 'CDR ۲۰', 'CDR نسخه۲۰', 'CDR نسخهٔ۲۰', 'CDR (نسخه۲۰)', 'CDR:۲۰', 'CDR v20', 'CDR version 20', 'cdr-v20', 'کورل ۲۰', 'CDR۱۵ و CDR۲۰', 'DXF']) {
    assert.equal(groundingError(s, reply(format)), 'attribute_mismatch', format);
  }
  const all = { ...s, evidence: [{ name: 'Product_Search', ok: true, results: [{ ...item, attributes: [{ taxonomy: 'pa_file-format', terms: [{ name: 'تمام نسخه‌های CDR', slug: 'all-cdr' }] }] }] }] };
  assert.equal(groundingError(all, reply('CDR')), null);
  assert.equal(groundingError(all, reply('all-cdr')), null);
  for (const format of ['CDR15', 'CDR نسخهٔ۲۰', 'CDR version 20']) assert.equal(groundingError(all, reply(format)), null, format);
  const v13 = { ...s, evidence: [{ name: 'Product_Search', ok: true, results: [{ ...item, attributes: [{ taxonomy: 'pa_file-format', terms: [{ name: 'کورل ۱۳', slug: 'cdr-v3' }] }] }] }] };
  for (const format of ['کورل ۱۳', 'CDR13', 'CDRv13', 'cdr-v3']) assert.equal(groundingError(v13, reply(format)), null, format);
  assert.equal(groundingError(v13, reply('CDR۲۰')), 'attribute_mismatch');
});

test('failed/empty reads permit an honest abstention but cannot authorize invented facts', () => {
  const s = state('باکس دارید؟', [{ name: 'Product_Search', ok: false, status: 'transport_error', results: [] }]);
  assert.equal(groundingError(s, 'اطلاعات محصولات فعلاً در دسترس نیست.'), null);
  assert.equal(groundingError(s, 'باکس ۵۰٬۰۰۰ تومان است.'), 'unverified_price');
  assert.equal(groundingError(state('باکس دارید؟', [{ name: 'Product_Search', ok: true, results: [] }]), 'طرح مرتبطی پیدا نشد.'), null);
  assert.equal(groundingError(state('ایمیل ندارم می‌توانم خرید کنم؟', [facts('faq', [])]), 'ایمیل اختیاری است.'), 'source_unavailable');
});

test('rejected content is corrected within existing calls; exhausted rounds never send unsupported content', () => {
  const response = { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 }, choices: [{ finish_reason: 'stop', message: { content: 'ایمیل الزامی است.' } }] } };
  const s = modelRequest(admitted({ chatInput: 'ایمیل ندارم می‌توانم خرید کنم؟', action: 'sendMessage' }, { allowed: true, requestId: 'a'.repeat(32), messages: [] }), 'system');
  const retry = modelResult(s, response);
  assert.equal(retry.done, false); assert.equal(retry.success, undefined);
  assert.equal(retry.toolsPending, false);
  assert.equal(retry.groundingError, 'source_required');
  assert.equal(retry.messages.at(-1).role, 'system');
  assert(!JSON.stringify(retry.messages).includes('ایمیل الزامی است.'));
  const last = modelResult({ ...s, callIndex: 4 }, response);
  assert.equal(last.fallbackReason, 'source_required');
  assert.match(last.response.output, /https:\/\/gpante\.com\/faq-ai\//);
  assert(!last.response.output.includes('ایمیل الزامی است.'));
  const pending = { ...s, pendingTool: { id: 'a', function: { name: 'Knowledge_Search', arguments: '{"source":"faq"}' } } };
  const read = toolResult(pending, { ok: true, kind: 'knowledge', source: 'faq', results: [faq] });
  assert.equal(read.evidence[0].source, 'faq');
  assert.equal(read.evidence[0].results[0].id, faq.id);
});

test('terminal grounding fallback distinguishes verified search misses, read errors and incomplete coverage', () => {
  const response = { statusCode: 200, body: { usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    choices: [{ finish_reason: 'stop', message: { content: 'این طرح موجود است.' } }] } };
  const miss = { name: 'Product_Search', source: 'products', ok: true, status: 'no_matches', results: [] };
  const result = entries => modelResult({ ...state('طرح باکس دارید؟', entries), callIndex: 4 }, response).response.output;
  const empty = result([miss]);
  assert.match(empty, /طرحی مطابق مشخصات پیدا نکردم/);
  assert.match(empty, /tel:\+989179509010/);
  assert.match(empty, /https:\/\/gpante\.com\/contact-us\//);
  const unavailable = result([miss, { ...miss, ok: false, status: 'transport_error' }]);
  assert.match(unavailable, /نتوانستم همهٔ منابع لازم را بخوانم/);
  assert.doesNotMatch(unavailable, /پیدا نکردم|tel:/);
  const incomplete = result([{ ...miss, status: 'incomplete_source', coverage: { complete: false } }]);
  assert.match(incomplete, /پوشش جست‌وجو کامل نیست/);
  assert.doesNotMatch(incomplete, /پیدا نکردم|tel:/);
  const laterPage = toolResult({ ...state('طرح باکس دارید؟', []),
    pendingTool: { id: 'products', function: { name: 'Product_Search', arguments: '{}' } } },
    { ...miss, pagination: { page: 3, total: 1 } });
  const unverified = result(laterPage.evidence);
  assert.match(unverified, /اگر نام یا کاربرد طرح/);
  assert.doesNotMatch(unverified, /پیدا نکردم|tel:/);
});

test('workflow sends a rejected final directly to the next model round without a phantom tool', () => {
  const { build } = require('../scripts/build-workflow.cjs');
  const workflow = build();
  for (let round = 1; round <= 3; round++) {
    assert.equal(workflow.connections['Reply Is Ready ' + round].main[1][0].node, 'Tools Remain ' + round);
    assert.equal(workflow.connections['Tools Remain ' + round].main[1][0].node, 'Prepare Model ' + (round + 1));
    assert.equal(workflow.connections['Tools Remain ' + round].main[0][0].node, 'Prepare Tool ' + round);
  }
});

test('category-only requests accept category evidence of the correct content type', () => {
  const url = 'https://gpante.com/category/tutorials/';
  const s = state('دسته‌های مقاله‌ها را می‌خواهم', [{ name: 'Category_Search', source: 'articles', ok: true, results: [{ id: 12, url }] }]);
  assert.equal(requiredSource(s), 'article_categories');
  assert.equal(groundingError(s, '[دسته آموزش](' + url + ')'), null);
  assert.equal(groundingError({ ...s, evidence: [{ ...s.evidence[0], source: 'products' }] }, '[دسته آموزش](' + url + ')'), 'source_required');
  const productCategory = { ...s, chatInput: 'لیست دسته‌های محصولات را نشان بده', evidence: [{ ...s.evidence[0], source: 'products' }] };
  assert.equal(requiredSource(productCategory), 'product_categories');
  assert.equal(groundingError(productCategory, '[دسته محصولات](' + url + ')'), null);
  assert.equal(requiredSource(state('پرفروش‌های همین دسته را نشان بده')), 'products');
});

test('successive product follow-ups retain the source gate and explicit topic changes reset it', () => {
  const messages = ['باکس MDF دارید؟', 'ارزان‌ترش را داری؟', 'ادامه', 'ادامه'].map(content => ({ role: 'user', content }));
  assert.equal(requiredSource({ ...state('ادامه'), messages }), 'products');
  assert.equal(requiredSource({ ...state('ادامه'), messages: [...messages, { role: 'user', content: 'پایتخت فرانسه کجاست؟' }, { role: 'user', content: 'ادامه' }] }), null);
});

test('a failed read cannot be reported as a successful search with no matches', () => {
  for (const status of ['api_error', 'transport_error', 'invalid_response', 'rate_limited', 'incomplete_response', 'constraint_mismatch', 'sort_unverifiable']) {
    const s = state('باکس دارید؟', [{ name: 'Product_Search', ok: false, status, results: [] }]);
    assert.equal(groundingError(s, 'طرح مرتبطی پیدا نشد.'), 'source_read_failed');
    assert.equal(groundingError(s, 'اطلاعات محصولات فعلاً در دسترس نیست.'), null);
  }
  assert.equal(groundingError(state('گزینه‌ای پیدا کردی؟', [{ name: 'Product_Search', ok: false, status: 'transport_error', results: [] }]), 'طرح مرتبطی پیدا نشد.'), 'source_read_failed');
});

test('practical checkout guidance takes precedence over the generic training keyword', () => {
  const s = state('آموزش خرید بدون ایمیل را بگو', [facts('faq')]);
  assert.equal(requiredSource(s), 'faq');
  assert.equal(groundingError(s, 'ایمیل اختیاری است. [مرجع](' + faq.url + ')'), null);
});

test('valid free prices, unknown attributes and separate product sections remain usable', () => {
  const free = { ...product, price: { amount: '0', currency: 'IRT' } };
  const second = { ...product, id: 2, url: 'https://gpante.com/product/second/', price: { amount: '12.50', currency: 'USD' } };
  const s = state('باکس دارید؟', [{ name: 'Product_Search', ok: true, results: [free, second] }]);
  assert.equal(groundingError(s, '**باکس**\n| قیمت | رایگان |\n| ضخامت | در منبع ذکر نشده |\n[محصول](' + free.url + ')'), null);
  assert.equal(groundingError(s, '**باکس**\nقیمت: رایگان\n[محصول](' + free.url + ')\n\n**مدل دوم**\nقیمت: ۱۲٫۵۰ دلار\n[محصول](' + second.url + ')'), null);
  assert.equal(groundingError(s, '**باکس**\nقیمت: ۱۲٫۵۰ دلار\n[محصول](' + free.url + ')\n\n**مدل دوم**\nقیمت: رایگان\n[محصول](' + second.url + ')'), 'price_mismatch');
});

test('variable product ranges cannot become an exact price or a blanket free claim', () => {
  const variable = { ...product, type: 'variable', virtual: true, downloadable: true,
    price: { amount: '0', currency: 'IRT' },
    priceRange: { min: { amount: '0', currency: 'IRT' }, max: { amount: '70000', currency: 'IRT' } } };
  const s = state('باکس معرفی کن', [{ name: 'Product_Search', ok: true, results: [variable] }]);
  const reply = price => 'فایل طراحی قابل دانلود است.\nقیمت: ' + price + '\n[محصول](' + variable.url + ')';
  for (const price of ['از ۰ تومان', 'از ۰ تومان تا ۷۰٬۰۰۰ تومان', '۰ تا ۷۰ هزار تومان']) {
    assert.equal(groundingError(s, reply(price)), null, price);
  }
  const qualification = 'رایگان‌بودن یک گزینه به معنی رایگان‌بودن همهٔ گزینه‌های محصول نیست.';
  assert.equal(groundingError(s, reply('از ۰ تومان تا ۷۰٬۰۰۰ تومان\n' + qualification)), null);
  assert.equal(groundingError(s, reply('از ۰ تومان تا ۷۰٬۰۰۰ تومان\n' + qualification + '\nاین محصول رایگان است.')), 'price_mismatch');
  for (const price of ['رایگان', '۰ تومان', '۷۰٬۰۰۰ تومان', 'از ۱ تومان', '۰ تا ۸۰ هزار تومان', 'از ۰ ریال',
    'از ۰ تومان تا ۷۰٬۰۰۰ تومان؛ قیمت نهایی ۰ تومان']) {
    assert.equal(groundingError(s, reply(price)), 'price_mismatch', price);
  }
  assert.equal(groundingError(s, reply('از ۰ تومان').replace('فایل طراحی قابل دانلود است.', 'ماکت آماده است.')), 'product_type_required');
  const same = { ...variable, priceRange: { min: variable.price, max: variable.price } };
  assert.equal(groundingError({ ...s, evidence: [{ ...s.evidence[0], results: [same] }] }, reply('رایگان')), null);
  const unknown = { ...variable, price: null, priceRange: null, virtual: null, downloadable: null };
  assert.equal(groundingError({ ...s, evidence: [{ ...s.evidence[0], results: [unknown] }] }, reply('از ۰ تومان')), 'price_mismatch');
  const euros = { ...variable, priceRange: { min: { amount: '0', currency: 'EUR' }, max: { amount: '70000', currency: 'EUR' } } };
  assert.equal(groundingError({ ...s, evidence: [{ ...s.evidence[0], results: [euros] }] }, reply('از ۰ دلار تا ۷۰٬۰۰۰ دلار')), 'price_mismatch');
});
