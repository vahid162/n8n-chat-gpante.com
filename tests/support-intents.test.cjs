'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { supportIntent, supportFaqReply, supportFaqFallback } = require('../src/support-intents.cjs');

const ask = (chatInput, prior = []) => supportIntent({ chatInput, messages: [...prior, { role: 'user', content: chatInput }] });
const turn = (question, answer) => [{ role: 'user', content: question }, { role: 'assistant', content: answer }];
const proof = (intent, fields) => ({
  kind: 'faq',
  id: intent.id,
  url: 'https://gpante.com/faq-ai/#' + intent.id,
  truncated: false,
  ...fields,
});

test('general ordering availability uses the exact official guide and addresses the social-media concern', () => {
  const intent = ask('سلام، هنوز سایت فعال است و ثبت سفارش انجام می‌دید؟ چون مدت‌هاست در اینستاگرام پست تازه‌ای ندارید');
  assert.equal(intent.kind, 'faq');
  assert.equal(intent.id, 'faq-order-process');
  const reply = supportFaqReply(intent, proof(intent, { excerpt: 'طرح را در سایت انتخاب کنید و سفارش را ثبت کنید.' }));
  assert.match(reply, /^بله، فروشگاه فعاله/);
  assert.match(reply, /پست اینستاگرام روی ثبت سفارش در سایت اثری نداره/);
  assert.match(reply, /faq-ai\/#faq-order-process/);
  assert.equal(supportFaqReply(intent, proof(intent, { excerpt: 'نمونه', id: 'faq-unrelated' })), null);
  assert.equal(supportFaqReply(intent, proof(intent, { excerpt: 'برای اطلاع از وضعیت ثبت سفارش با پشتیبانی تماس بگیرید.' })), null);
  assert.match(supportFaqReply(intent, proof(intent, { excerpt: 'محصول را به سبد خرید اضافه کنید. به صفحه تسویه حساب بروید و پرداخت را انجام دهید.' })), /^بله، فروشگاه فعاله/);
  const closed = supportFaqReply(intent, proof(intent, { excerpt: 'فروشگاه تعطیل است و ثبت سفارش انجام نمی‌شود.' }));
  assert.match(closed, /تعطیل است/);
  assert.doesNotMatch(closed, /فروشگاه فعاله/);
  assert.doesNotMatch(supportFaqFallback(intent), /فروشگاه فعاله/);
  assert.equal(ask('آخرین پست اینستاگرام کی بود؟'), null);
  assert.equal(ask('سفارش من هنوز ثبت شده یا نه؟'), null);
});

test('a download-subscription reply needs the exact published FAQ identity and leaves other subscriptions open', () => {
  const intent = ask('آیا در سایت می‌شه اشتراک خرید؟');
  assert.equal(intent.scenario, 'download_subscription');
  const evidence = proof(intent, {
    id: 'elementor-1fc9d3',
    url: 'https://gpante.com/faq-ai/',
    title: 'آیا برای دانلود فایل‌های طراحی اشتراک دارید؟',
    excerpt: 'فعلاً اشتراک دانلود نداریم. می‌توانید هر طرح را جداگانه بخرید و بعد از خرید دریافت کنید.',
  });
  const reply = supportFaqReply(intent, evidence);
  assert.match(reply, /^اگر منظورتون اشتراک دانلود فایل‌های طراحی‌ه/);
  assert.match(reply, /اشتراک دانلود نداریم.*جداگانه بخرید/);
  assert.match(reply, /نوع دیگه‌ای/);
  assert.equal(supportFaqReply(intent, { ...evidence, title: 'اشتراک‌های دیگر' }), null);
  assert.equal(supportFaqReply(intent, { ...evidence, truncated: true }), null);
  assert.match(supportFaqFallback(intent), /پشتیبانی/);
  assert.equal(ask('اشتراک آموزش کورل چقدر است؟'), null);
  assert.equal(ask('چطور طرح را به اشتراک بگذارم؟'), null);
  assert.equal(ask('آیا برای دانلود فایل طراحی اشتراک دارید؟ یک پک برای هدیه هم معرفی کن.'), null);
  assert.equal(ask('آیا برای دانلود فایل طراحی اشتراک دارید و یه پک برای هدیه هم معرفی کن'), null);
});

test('single ordering clarifies the two meanings once and then separates buying a file from manufacturing', () => {
  const q = 'سفارش تکی هم میشه انجام داد؟';
  const clarification = ask(q).output;
  assert.match(clarification, /خرید یک فایل طرحه یا سفارش ساخت محصول/);
  const context = turn(q, clarification);
  assert.match(ask('خود محصول رو می‌خوام', context).output, /۱۰۰ عدد یا کمتر.*انجام نمی‌دیم/);
  const intent = ask('خرید فایل طرح', context);
  assert.equal(intent.scenario, 'single_file');
  assert.match(supportFaqReply(intent, proof(intent, { excerpt: 'هر طرح را جداگانه خریداری کنید.' })), /جداگانه بخرید.*دانلود/);
  assert.doesNotMatch(supportFaqReply(intent, proof(intent, { excerpt: 'خرید تکی امکان ندارد.' })), /بله/);
  assert.equal(ask('می‌توانم فایل‌ها را جداگانه خریداری کنم؟').scenario, 'single_file');
});

test('engraving requests distinguish an executed job from a file instead of searching for loosely similar products', () => {
  const q = 'حکاکی روی خودکار چه قیمتی دارد؟';
  const reply = ask(q).output;
  assert.match(reply, /حکاکی رو انجام بدیم یا فایل طرح/);
  assert.match(reply, /چند عدد.*چه متن، لوگو یا طرحی/);
  const context = turn(q, reply);
  const repeat = ask('حکاکی روی خودکار', context).output;
  assert.match(repeat, /چند قطعه/);
  assert.doesNotMatch(repeat, /فایل طرح.*حکاکی می‌خواید/);
  assert.match(ask('فایل طرح می‌خوام', context).output, /چه متن، لوگو یا طرحی/);
  assert.equal(ask('فایل وکتور لوگوی درخت برای حکاکی روی فلز می‌خواهم'), null);
  assert.equal(ask('آموزش حکاکی روی فلز'), null);
});

test('named cutting and engraving designs stay searchable even when a quantity or surface is mentioned', () => {
  for (const q of ['طرح برش جعبه برای ۲۰ عدد میخوام', 'طرح برش باکس چوبی دارید؟', 'طرح آماده حکاکی روی چوب برام پیدا کن', 'طرح جعبه مناسب برش لیزر می‌خوام']) {
    assert.equal(ask(q), null, q);
  }
  assert.match(ask('خدمات برش با طرح برش آماده برای ۲۰ عدد می‌خوام').output, /۱۰۰ عدد یا کمتر/);
  assert.match(ask('این طرح حکاکی رو برای ۱۵۰ عدد برام حکاکی کنید').output, /contact-us/);
});

test('exactly 100 units and below are declined while 101 units or more get the right wholesale link', () => {
  for (const q of ['خدمات ساخت ۱۰۰ عدد باکس می‌خوام', 'سفارش حکاکی ٩٩ عدد فلز دارم', 'ساخت تکی جعبه دارید؟']) {
    const reply = ask(q).output;
    assert.match(reply, /۱۰۰ عدد یا کمتر/);
    assert.doesNotMatch(reply, /contact-us/);
  }
  for (const q of ['خدمات ساخت ۱۰۱ عدد باکس می‌خوام', 'تیراژ ٣٠٠ عدد گیفت می‌خوام تولید کنید', 'تکی نمی‌خوام، سفارش ساخت محصول برای ۱۵۰ تا دارم']) {
    assert.match(ask(q).output, /contact-us/);
  }
  const range = ask('خدمات حکاکی برای ۹۰ تا ۱۲۰ عدد').output;
  assert.match(range, /چند قطعه/);
  assert.doesNotMatch(range, /contact-us/);
});

test('cutting dialogue preserves quantities and precision but does not guess or confuse millimetres with units', () => {
  const q = 'فوم ۳ سانتی رو شما برش می‌زنید؟';
  const first = ask(q).output;
  assert.match(first, /چند قطعه/);
  assert.match(first, /اختلاف اندازه/);
  assert.doesNotMatch(first, /contact-us/);
  const context = turn(q, first);
  const count = '١٥٠ قطعه';
  const second = ask(count, context).output;
  assert.match(second, /contact-us/);
  assert.match(second, /اختلاف اندازه/);
  const complete = ask('تلرانس ۰٫۲ میلی‌متر', [...context, ...turn(count, second)]).output;
  assert.match(complete, /contact-us/);
  assert.doesNotMatch(complete, /چند قطعه|تا چند میلی‌متر/);
  assert.doesNotMatch(complete, /۰\.۲|0\.2/);
  assert.equal(ask('قیمت دستگاه برش فوم چقدره؟', context), null);
  assert.equal(ask('باکس چوبی دارید؟', context), null);
});
