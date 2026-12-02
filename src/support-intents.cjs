'use strict';

const SUPPORT_CONTACT = '[تماس با پشتیبانی](https://gpante.com/contact-us/)';
const SUPPORT_ORDER_GUIDE = '[راهنمای ثبت سفارش](https://gpante.com/faq-ai/#faq-order-process)';
const SUPPORT_WHOLESALE_MIN = 101;
const SUPPORT_SUBSCRIPTION_TITLE = 'آیا برای دانلود فایل‌های طراحی اشتراک دارید؟';
const SUPPORT_FILE = /فایل|وکتور|دانلود|\b(?:cdr|dxf|svg|pdf)\b/i;
const SUPPORT_PROCESS = /حکاکی|حک کنید|برش|لیزر کنید|ساخت(?:ن)?|بسازید|تولید|مونتاژ/;
const SUPPORT_SERVICE_ACTION = /خدمات|انجام|می زن(?:ید|ی|ین)|می ساز(?:ید|ی|ین)|برای من|برام|بزنید|ببرید|برش بد(?:ید|ین)|سفارش ساخت|سفارش تولید|ساخت محصول/;
const SUPPORT_CUT_OR_ENGRAVING_DESIGN = /(?:^|[^\p{L}\d])طرح (?:(?:[^؟?!.،]{1,34}) )?(?:برش|حکاکی)(?=$|[^\p{L}\d])/u;
const SUPPORT_PHYSICAL_REQUEST = /(?:خدمات|انجام|سفارش) (?:برش|حکاکی|ساخت)|(?:برش|حکاکی|اجرا) (?:بدید|بدین|بزنید|بزنیدش|کنید|کنین|می زنید|می زنیدش|انجام بدید)|(?:حک|لیزر) کنید|ببرید|بسازید/;
const SUPPORT_SURFACE = /فوم|خودکار|فلز|آهن|چوب|طلق|مقوا|پلکسی|پارچه|شیشه|پلاستیک|نمد|mdf/i;
const SUPPORT_SINGLE = /(?:سفارش|خرید|می فروش(?:ید|ین)|می ش(?:ه|ود)|ثبت|ساخت).{0,24}(?:تکی|تک عدد|تک نسخه|تک سفارش|یک عدد)|(?:تکی|تک عدد|یک عدد).{0,22}(?:خرید|سفارش|بخر|می ش(?:ه|ود)|بفروش|می فروش(?:ید|ین))/;

function supportText(value) {
  return String(value || '').toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک')
    .replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15))
    .replace(/[\u200b-\u200f]/g, ' ').replace(/٫/g, '.').replace(/\s+/g, ' ').trim();
}

function supportPrevious(state) {
  const messages = (state.messages || []).filter(message => message.role === 'user' || message.role === 'assistant' && !message.tool_calls);
  if (messages.at(-1)?.role === 'user' && messages.at(-1).content === state.chatInput) messages.pop();
  return messages;
}

function supportQuantity(q) {
  // A range can cross the cutoff. Neither its endpoints nor a dimension are a confirmed quantity.
  if (/\d\s*(?:تا|الی|–|-)\s*\d/.test(q)) return null;
  const match = q.match(/(?:^|[^\d.])([1-9]\d{0,5}(?:[٬,]\d{3})*)\s*(?:عدد|قطعه|دونه|تا)(?=$|[\s،؛؟.!])/)
    || q.match(/^(?:تعداد(?:ش)?[: ]+)?([1-9]\d{0,5}(?:[٬,]\d{3})*)[.!؟?]*$/);
  if (match) return Number(match[1].replace(/[٬,]/g, ''));
  return /(?:^|[\s،؛])(?:تکی|یک عدد|یکی|یه دونه)(?:$|[\s،؛؟.!])/.test(q) ? 1 : null;
}

function supportPrecision(q) {
  return /(?:تلرانس|اختلاف(?: اندازه)?|دقت(?:ش)?(?: تا)?)[^0-9؟?]{0,20}[±+\-]?\s*\d+(?:\.\d+)?\s*(?:mm|میلی\s*متر|میل|سانت(?:ی\s*متر)?)(?=$|\s|[،؟.!])/i.test(q)
    || /^(?:حدود\s+|تا\s+)?[±+\-]?\s*\d+(?:\.\d+)?\s*(?:mm|میلی\s*متر|میل)[؟?.!]*$/i.test(q);
}

function supportSingleFile() {
  return { kind: 'faq', scenario: 'single_file', query: 'اشتراک دانلود', id: 'faq-download-subscription', title: SUPPORT_SUBSCRIPTION_TITLE };
}

function supportServiceReply(count, kind, needsPrecision, hasPrecision) {
  if (count !== null && count < SUPPORT_WHOLESALE_MIN) {
    return 'برای سفارش‌های ۱۰۰ عدد یا کمتر، خدمات ' + kind + ' انجام نمی‌دیم.';
  }
  if (count !== null) {
    const accuracy = needsPrecision && !hasPrecision ? ' اگر دقت مشخصی مدنظرتونه، بگید حداکثر اختلاف اندازه تا چند میلی‌متر قابل‌قبوله.' : '';
    return 'برای بررسی امکان ' + kind + ' و قیمت سفارش عمده، تعداد و مشخصاتی که گفتید رو با پشتیبانی مطرح کنید.' + accuracy + '\n\n' + SUPPORT_CONTACT;
  }
  const accuracy = needsPrecision && !hasPrecision ? ' و حداکثر اختلاف اندازه تا چند میلی‌متر براتون قابل‌قبوله' : '';
  return 'خدمات ' + kind + ' برای سفارش‌های بالای ۱۰۰ عدد بررسی می‌شه. چند قطعه می‌خواید' + accuracy + '؟';
}

function supportIntent(state) {
  const q = supportText(state.chatInput);
  if (!q) return null;
  const past = supportPrevious(state);
  const recentQuestions = past.filter(message => message.role === 'user').map(message => supportText(message.content)).slice(-3).reverse();
  const previous = recentQuestions[0] || '';
  const previousAnswer = past.at(-1)?.role === 'assistant' ? supportText(past.at(-1).content) : '';
  const followupQuestion = /منظورتون (?:خرید یک فایل طرحه یا سفارش ساخت محصول|خودمون|انجام خدمات|اینه که ما)|چند قطعه می خواید|اختلاف اندازه تا چند|چه متن، لوگو یا طرحی مدنظرتونه/.test(previousAnswer);

  const instagram = /اینستا(?:گرام)?|instagram/.test(q);
  const availability = /فعال هست(?:ید|ین|ن)|فعال(?:ه| است)|باز هست(?:ید|ین)|تعطیل (?:شده|ه)|هنوز|همچنان|الان|حالا|در حال حاضر/.test(q);
  const acceptsOrders = /ثبت سفارش|سفارش می ?گیر|سفارش (?:قبول|می ?پذیر)|خرید (?:انجام|ثبت)|می ?ش(?:ه|ود).{0,22}(?:از سایت خرید|سفارش ثبت)/.test(q);
  const personal = /سفارش(?:م| من| خودم)|شماره سفارش|پیگیری|رهگیری|سفارشم/.test(q);
  const standaloneAvailability = /(?:فروشگاه|سایت).{0,20}(?:هنوز )?(?:فعال(?:ه| است)|باز(?:ه| است)|تعطیل(?:ه| است))|(?:فعال هست(?:ید|ین)|باز هست(?:ید|ین)).{0,18}(?:؟|\?|$)/.test(q);
  const withoutSocialContext = q.replace(/[؟?!]\s*آخرین پست اینستا.{0,45}قدیمی(?:ه| است)[.!]*$/, '؟');
  const mixed = /[؟?!]\s*(?!(?:چون|آخه|اخه|برای اینکه|دلیلش)(?=$|[\s،؛.!؟]))[\p{L}\d]/u.test(withoutSocialContext)
    || / و (?:من|می ?خوا|لطفا|لطفاً|درباره|آیا|چطور|چرا|چه|یه|یک|چند).{0,28}(?:محصول|طرح|قیمت|دوره|مرجوعی|پیگیری|پک|معرفی)/.test(q);
  if (!personal && !mixed && (availability && acceptsOrders || standaloneAvailability) && !SUPPORT_PROCESS.test(q)) {
    return { kind: 'faq', scenario: 'open_sales', query: 'سفارش طرح', id: 'faq-order-process', instagram };
  }
  if (!mixed && /(?:^|\s)اشتراک(?:ی|ات)?(?=$|[\s،؛؟.!])/.test(q)
      && !/اشتراک گذاری|به اشتراک|لغو|تمدید|بازپرداخت|دوره|آموزش|اکانت|حساب|ایمیل|تلفن/.test(q)
      && (SUPPORT_FILE.test(q) || /خرید|بخر|دار(?:ید|ین)|اشتراک(?: می ?خواهم| می ?خوام)?[؟?.!]*$/.test(q))) {
    return { ...supportSingleFile(), scenario: 'download_subscription' };
  }

  const explicitFile = SUPPORT_FILE.test(q);
  const singleOrder = SUPPORT_SINGLE.test(q);
  const previousSingle = followupQuestion && SUPPORT_SINGLE.test(previous);
  if (/آموزش|یادگیری|دوره|مقاله|ترفند/.test(q) || mixed) return null;
  const designRequest = SUPPORT_CUT_OR_ENGRAVING_DESIGN.test(q);
  if (designRequest && !SUPPORT_PHYSICAL_REQUEST.test(q)) return null;
  const individualFilePurchase = /جداگانه|یکی یکی|تک تکی|(?:یک|یه|1) (?:طرح|فایل)/.test(q) && /خرید|بخر|تهیه|می فروش|سفارش/.test(q);
  if (explicitFile && (singleOrder || previousSingle || individualFilePurchase) && !SUPPORT_SERVICE_ACTION.test(q)) return supportSingleFile();
  if (singleOrder && !explicitFile && !SUPPORT_PROCESS.test(q) && SUPPORT_FILE.test(previous) && /خرید|بخر|دانلود/.test(previous)) return supportSingleFile();

  const process = SUPPORT_PROCESS.test(q);
  const priorProcess = recentQuestions.some(question => SUPPORT_PROCESS.test(question));
  const count = supportQuantity(q);
  const clearlyNewProduct = /باکس|استند|جعبه|طرح|محصول|فایل/.test(q) && /دارید|می خوام|معرفی/.test(q) && !process && !/^خود (?:محصول|باکس)/.test(q);
  const asksAboutMachine = /(?:قیمت|خرید|توان|تنظیمات|دقت) دستگاه|دستگاه.{0,30}چند وات/.test(q) && !SUPPORT_SERVICE_ACTION.test(q);
  if (asksAboutMachine) return null;
  const continuation = followupQuestion && !clearlyNewProduct && (count !== null || supportPrecision(q) || SUPPORT_SURFACE.test(q) || /^(?:خدمات|ساخت|خود (?:محصول|باکس)|همین کار|بله|آره|نه|تعداد|دقت|تلرانس|برای )/.test(q));
  const hasJobDetails = SUPPORT_SERVICE_ACTION.test(q) || SUPPORT_SURFACE.test(q) || /قیمت|هزینه|تعداد|عمده|تکی|سفارش|تیراژ|ابعاد|چند/.test(q) || count !== null;
  if (explicitFile && (process && hasJobDetails || followupQuestion && priorProcess)) {
    const genericFile = /^(?:(?:منظورم|فقط|نه|بله|آره|یه|یک) )?(?:(?:فایل|طرح|وکتور)(?: (?:طرح|برش|حکاکی))?)(?: (?:می ?خوام|می ?خواهم|رو می ?خوام|مدنظرم هست|بده|لطفا))?[؟?.!]*$/.test(q)
      || /^فایل.{0,12}برای (?:برش|حکاکی) (?:روی|رو|بر روی).{1,35}[؟?.!]*$/.test(q);
    return genericFile ? { kind: 'reply', output: 'چه متن، لوگو یا طرحی مدنظرتونه؟ بگید تا فایل مرتبط رو پیدا کنیم.' } : null;
  }
  if (explicitFile || personal || /اشتراک|طرح سفارشی|طراحی سفارشی/.test(q) || !designRequest && /طرح آماده|فایل آماده/.test(q)) return null;
  if (singleOrder && !process && !continuation) {
    return { kind: 'reply', output: 'سلام! منظورتون خرید یک فایل طرحه یا سفارش ساخت محصول؟' };
  }
  if (!(process && hasJobDetails) && !(continuation && (priorProcess || previousSingle))) return null;

  const related = continuation ? recentQuestions.filter(question => SUPPORT_PROCESS.test(question) || supportQuantity(question) !== null || supportPrecision(question)) : [];
  const topic = [q, ...related].find(question => SUPPORT_PROCESS.test(question)) || '';
  const kind = /حکاکی|حک کنید/.test(topic) ? 'حکاکی' : /برش|لیزر کنید/.test(topic) ? 'برش' : 'ساخت';
  const material = [q, ...related].find(question => SUPPORT_SURFACE.test(question)) || '';
  const needsPrecision = kind === 'برش' && /فوم|دقت|تلرانس|اختلاف اندازه/.test([material, topic, q].join(' '));
  const confirmed = SUPPORT_SERVICE_ACTION.test(q) || count !== null || previousSingle || continuation;
  if (!confirmed) {
    const alternative = needsPrecision ? 'دربارهٔ دقت دستگاه می‌پرسید' : kind === 'حکاکی' ? 'فایل طرح برای حکاکی می‌خواید' : 'فایل طرح می‌خواید';
    const followup = needsPrecision ? 'اگر خدمات می‌خواید، چند قطعه و با چه تلرانسی؟' : 'اگر خدمات می‌خواید، چند عدد هست؟ اگر فایل می‌خواید، چه متن، لوگو یا طرحی مدنظرتونه؟';
    return { kind: 'reply', output: 'منظورتون اینه که ما ' + kind + ' رو انجام بدیم یا ' + alternative + '؟ ' + followup };
  }
  const knownQuantity = count ?? related.map(supportQuantity).find(value => value !== null) ?? (previousSingle ? 1 : null);
  const hasPrecision = [q, ...related].some(supportPrecision);
  return { kind: 'reply', output: supportServiceReply(knownQuantity, kind, needsPrecision, hasPrecision) };
}

function supportFaqReply(intent, entry) {
  if (!intent || intent.kind !== 'faq' || !entry || entry.kind !== 'faq' || entry.truncated !== false
      || typeof entry.excerpt !== 'string' || !entry.excerpt.trim()) return null;
  if (entry.id !== intent.id && (!intent.title || !/^elementor-/.test(entry.id) || supportText(entry.title) !== supportText(intent.title))) return null;
  if (entry.url !== 'https://gpante.com/faq-ai/#' + intent.id && !(intent.title && entry.url === 'https://gpante.com/faq-ai/')) return null;
  const excerpt = entry.excerpt.replace(/(?:https?:)?\/\/[^\s<>()[\]]+/gi, '').replace(/[\[\]<>\x60]/g, '').trim();
  if (!excerpt) return null;
  if (intent.scenario === 'open_sales') {
    const policy = supportText(excerpt);
    if (/تعطیل|توقف.{0,20}سفارش|ثبت سفارش.{0,30}(?:غیرفعال|امکان ندارد|انجام نمی شود|نمی پذیریم|نمی گیرد|ممکن نیست|مقدور نیست)/.test(policy)) return excerpt + '\n\n' + SUPPORT_ORDER_GUIDE;
    const acceptsOrders = /فروشگاه(?: ما)? (?:فعال(?:ه| است)|باز(?:ه| است))|ثبت سفارش(?: آنلاین)? (?:فعال|امکان پذیر|ممکن) است|سفارش(?: خود|تان)? (?:را|رو) (?:ثبت|تکمیل) کنید/.test(policy)
      || /سبد خرید/.test(policy) && /تسویه حساب|ادامه (?:خرید|سفارش)|رزرو|پرداخت|ثبت سفارش/.test(policy);
    if (!acceptsOrders) return null;
    const context = intent.instagram ? ' زمان آخرین پست اینستاگرام روی ثبت سفارش در سایت اثری نداره.' : '';
    return 'بله، فروشگاه فعاله و می‌تونید از همین سایت سفارش ثبت کنید.' + context + ' چه محصول یا طرحی مدنظرتونه؟\n\n' + SUPPORT_ORDER_GUIDE;
  }
  const allowsIndividual = /(?:جداگانه|تکی|به صورت جدا).{0,55}(?:خرید|بخر|تهیه)|(?:خرید|بخر|تهیه).{0,35}(?:جداگانه|تکی|به صورت جدا)/.test(supportText(excerpt));
  if (intent.scenario === 'single_file' && allowsIndividual && !/(?:خرید|تهیه).{0,25}(?:تکی|جداگانه).{0,20}(?:امکان ندارد|غیرممکن|انجام نمی شود|ممکن نیست)/.test(supportText(excerpt))) {
    return 'بله، می‌تونید یک فایل طرح رو جداگانه بخرید و بعد از خرید دانلود کنید.\n\n' + SUPPORT_ORDER_GUIDE;
  }
  const reference = '[راهنمای اشتراک و دانلود](' + entry.url + ')';
  if (intent.scenario === 'download_subscription') {
    return 'اگر منظورتون اشتراک دانلود فایل‌های طراحی‌ه، ' + excerpt + ' اگر نوع دیگه‌ای از اشتراک مدنظرتونه، بگید کدوم.\n\n' + reference;
  }
  return excerpt + '\n\n' + reference;
}

function supportFaqFallback(intent) {
  if (intent?.scenario === 'open_sales') return 'برای شروع خرید یا بررسی امکان ثبت سفارش، راهنمای ثبت سفارش رو ببینید.\n\n' + SUPPORT_ORDER_GUIDE;
  return 'برای بررسی شرایط خرید فایل یا نوع اشتراکی که مدنظرتونه، به پشتیبانی پیام بدید.\n\n' + SUPPORT_CONTACT;
}

module.exports = { supportIntent, supportFaqReply, supportFaqFallback };
