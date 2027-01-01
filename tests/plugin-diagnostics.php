<?php
// Standalone administrator boundary/escaping checks; no WordPress database or network.
define('ABSPATH', __DIR__);
define('MINUTE_IN_SECONDS', 60);
define('DAY_IN_SECONDS', 86400);
$admin = true;
$nonce = true;
$actions = array();
$menus = array();
$calls = array();
$no_cache = 0;
$checks = 0;
$result = array();
$health = array('complete' => false, 'invalidDocuments' => 2, 'initializing' => true,
    'documents' => 30, 'invalidIds' => range(1, 30), 'reconciledAt' => '<script>health</script>');
class WP_Error {
    public function __construct(public string $code, public string $message) {}
    public function get_error_message() { return $this->message; }
}
class DiagnosticDie extends RuntimeException {
    public function __construct(public int $status, string $message) { parent::__construct($message); }
}
class DiagnosticRedirect extends RuntimeException {}
function add_action($hook, $callback) { $GLOBALS['actions'][$hook] = $callback; }
function wp_next_scheduled($hook) { return $GLOBALS['schedules'][$hook][0] ?? false; }
function wp_schedule_event($when, $interval, $hook) { $GLOBALS['schedules'][$hook] = [$when, $interval]; }
function get_option($key) { return $GLOBALS['options'][$key] ?? false; }
function update_option($key, $value, $autoload) { check($autoload === false, 'pricing notice is not autoloaded'); $GLOBALS['options'][$key] = $value; }
function add_submenu_page(...$args) { $GLOBALS['menus'][] = $args; }
function current_user_can($cap) { return $GLOBALS['admin'] && 'manage_options' === $cap; }
function __($text, $domain) { return $text; }
function esc_html($text) { return htmlspecialchars((string) $text, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8'); }
function esc_html__($text, $domain) { return esc_html($text); }
function esc_attr($text) { return esc_html($text); }
function esc_attr__($text,$domain) { return esc_attr($text); }
function esc_html_e($text,$domain) { echo esc_html($text); }
function number_format_i18n($value,$decimals=0) { return number_format($value,$decimals,'.',','); }
function wp_date($format,$timestamp,$zone=null) { return (new DateTimeImmutable('@'.$timestamp))->setTimezone($zone??new DateTimeZone('UTC'))->format($format); }
function sanitize_text_field($value) { return strip_tags($value); }
function absint($value) { return abs((int)$value); }
function selected($left,$right) { if ($left===$right) echo 'selected'; }
function add_query_arg($query,$url) { return $url.'?'.http_build_query($query); }
function esc_url($text) { return esc_html($text); }
function wp_json_encode($value) { return json_encode($value, JSON_UNESCAPED_UNICODE); }
function admin_url($path) { return 'https://example.invalid/wp-admin/' . $path; }
function gpante_support_archive_value($value) { return null === $value ? '—' : esc_html($value); }
function gpante_support_search_index_health() { return $GLOBALS['health']; }
function gpante_support_admin_request($payload) { $GLOBALS['calls'][] = $payload; return $GLOBALS['result']; }
function is_wp_error($value) { return $value instanceof WP_Error; }
function nocache_headers() { ++$GLOBALS['no_cache']; }
function wp_nonce_field($action) { echo '<input name="_wpnonce" value="' . esc_attr($action) . '">'; }
function submit_button($text, ...$unused) { echo '<button>' . esc_html($text) . '</button>'; }
function wp_unslash($value) { return stripslashes($value); }
function check_admin_referer($action) {
    check('gpante_support_synthetic' === $action, 'fixed nonce action');
    if (!$GLOBALS['nonce']) throw new DiagnosticDie(403, 'bad nonce');
}
function wp_die($message, $title, $options) { throw new DiagnosticDie($options['response'], $message); }
function wp_safe_redirect($url) { throw new DiagnosticRedirect($url); }
function check($condition, $message) {
    ++$GLOBALS['checks'];
    if (!$condition) throw new RuntimeException($message);
}
function render_page() { ob_start(); gpante_support_diagnostics_page(); return ob_get_clean(); }
function denied($status) {
    try { gpante_support_mark_synthetic(); throw new RuntimeException('mutation unexpectedly returned'); }
    catch (DiagnosticDie $error) { check($status === $error->status, 'expected mutation status ' . $status); }
}
require __DIR__ . '/../wordpress-plugin/gpante-support-chat/includes/diagnostics.php';
check(isset($actions['admin_menu'], $actions['admin_post_gpante_support_synthetic']), 'authenticated hooks registered');
check(!array_filter(array_keys($actions), static fn($hook) => str_starts_with($hook, 'admin_post_nopriv_')), 'no anonymous mutation hook');
gpante_support_diagnostics_menu();
check($menus[0][0] === 'gpante-support-conversations' && $menus[0][3] === 'manage_options'
    && $menus[0][4] === 'gpante-support-diagnostics', 'capability protected submenu');
$admin = false;
check(render_page() === '' && !$calls && $no_cache === 0, 'subscriber cannot read local or service diagnostics');
$_SERVER['REQUEST_METHOD'] = 'POST';
$_POST = array('request_id' => str_repeat('a', 32));
denied(403);
check(!$calls, 'denied mutation does not contact backend');
$admin = true;
$result = array('summary' => array('total' => 21, 'synthetic' => 1, 'unclassified' => 20, 'errors' => 2,
    'helpful' => 3, 'unhelpful' => 4, 'secret' => 'private-summary'),
    'budget' => array('enabled' => true, 'monthlyBudgetNano' => 2000000000, 'usedNano' => 1000,
    'pricingValidUntil' => '<img src=x onerror=alert(1)>', 'activeLeases' => 0, 'shared_key' => 'private-key'), 'turns' => array());
for ($i = 1; $i <= 21; ++$i) {
    $result['turns'][] = array('requestId' => str_pad(dechex($i), 32, '0', STR_PAD_LEFT),
        'createdAt' => '<script>turn</script>', 'status' => 'success', 'errorCode' => null,
        'trafficKind' => $i === 1 ? 'synthetic' : 'unclassified', 'feedback' => 'helpful',
        'messages' => array(array('content' => 'private-transcript')), 'sessionId' => 'private-session',
        'events' => array(array('event' => 'source', 'tool' => 'Knowledge_Search', 'source' => 'site',
        'status' => 'ok', 'query' => '<script>query</script>', 'coverage' => 'incomplete',
        'body' => 'private-body', 'url' => 'private-url', 'filters' => array('format' => 'dxf', 'secret' => 'private-filter'),
        'results' => array(array('id' => 123, 'rank' => 1, 'kind' => 'page', 'title' => 'private-title'))),
        array('event' => 'rejection', 'code' => 'source_required', 'body' => 'private-rejection'),
        array('event' => 'rejection', 'code' => 'openai_switched_to_deepseek', 'body' => 'private-failover')));
}
$_GET = array('operation' => 'markSynthetic', 'request_id' => str_repeat('b', 32));
$html = render_page();
check($calls === array(array('operation' => 'getDiagnostics')), 'GET ignores mutation filters and only calls fixed read');
check($no_cache === 1, 'administrator diagnostics are not cacheable');
check(substr_count($html, 'class="postbox gpante-admin-card"') === 20 && substr_count($html, 'name="action" value="gpante_support_synthetic"') === 19, 'twenty turns and only unclassified labels');
check(!str_contains($html, '<script>') && !str_contains($html, '<img ')
    && str_contains($html, '&lt;script&gt;') && str_contains($html, '&lt;img '), 'all technical/JSON values escaped');
foreach (array('private-summary', 'private-key', 'private-transcript', 'private-session', 'private-body', 'private-url', 'private-filter', 'private-title', 'private-rejection', 'private-failover') as $secret) {
    check(!str_contains($html, $secret), 'unknown field excluded: ' . $secret);
}
check(str_contains($html, '&quot;format&quot;:&quot;dxf&quot;') && str_contains($html, '&quot;rank&quot;:1')
    && str_contains($html, 'source_required'), 'allowed nested decision metadata retained');
check(str_contains($html, 'جابه‌جایی مدل</td><td colspan="3">پس از خطای OpenAI، مسیر پشتیبان DeepSeek برای ادامهٔ همین نوبت انتخاب شد.')
    && str_contains($html, '<code>openai_switched_to_deepseek</code>')
    && str_contains($html, '&quot;code&quot;:&quot;openai_switched_to_deepseek&quot;'),
    'provider switch displays a dedicated label and preserves its technical code');
check(str_contains($html, '[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20]')
    && !str_contains($html, '19,20,21]'), 'invalid document IDs capped at twenty');
check(str_contains($html, 'پاسخ کامل: نامشخص') && str_contains($html, 'پاسخ جایگزین: نامشخص'),
    'older diagnostics reports leave unavailable reply metrics unknown');
$result['summary'] += array('fulfilled' => 17, 'fallbacks' => 0, 'replyOutcomeUnknown' => 2);
$html = render_page();
check(str_contains($html, 'پاسخ کامل: 17') && str_contains($html, 'پاسخ جایگزین: 0')
    && str_contains($html, 'نوع پاسخ نامشخص: 2') && str_contains($html, 'خطا یا قطع‌شده: 2'),
    'overview displays separate reply outcome counts including a real zero');
$before = count($calls);
$_SERVER['REQUEST_METHOD'] = 'GET';
denied(405);
check(count($calls) === $before, 'GET never mutates even with administrator session');
$_SERVER['REQUEST_METHOD'] = 'POST';
$nonce = false;
denied(403);
check(count($calls) === $before, 'invalid nonce never reaches service');
$nonce = true;
foreach (array('', str_repeat('A', 32), str_repeat('a', 31), str_repeat('a', 32) . "\n", array('a')) as $invalid) {
    $_POST = array('request_id' => $invalid);
    denied(400);
}
check(count($calls) === $before, 'malformed identifiers never reach service');
$_POST = array('request_id' => str_repeat('a', 32), 'operation' => 'setPolicy', 'userDays' => 3);
foreach (array(array('ok' => false), array('ok' => 'true'), array('ok' => 1), new WP_Error('unavailable', '<script>failure</script>')) as $invalid) {
    $result = $invalid;
    denied(502);
    check(end($calls) === array('operation' => 'markSynthetic', 'requestId' => str_repeat('a', 32)), 'mutation payload fixed');
}
$result = array('ok' => true);
try { gpante_support_mark_synthetic(); throw new RuntimeException('missing success redirect'); }
catch (DiagnosticRedirect $redirect) { check($redirect->getMessage() === admin_url('admin.php?page=gpante-support-diagnostics'), 'success redirects only to fixed diagnostics page'); }
$result = new WP_Error('unavailable', '<script>service failure</script>');
$saved_get=$_GET;$_GET=array('search'=>'preserve this filter','status'=>'error');
$html = render_page();
check(!str_contains($html, '<script>') && str_contains($html, '&lt;script&gt;'), 'service errors escaped');
check(str_contains($html,'name="search" maxlength="100" value="preserve this filter"') && str_contains($html,'فیلتر گزارش'), 'backend failures retain editable filter controls');
$_GET=$saved_get;
$result = array('summary' => array(), 'budget' => array(), 'turns' => 'invalid');
check(!str_contains(render_page(), 'class="postbox gpante-admin-card"'), 'malformed read payload does not render turns');
$result=array('summary'=>array(),'budget'=>array(),'turns'=>array(),'hasMore'=>false);
foreach (array(1,2) as $page) {
    $_GET=array('search'=>'0','diagnostic_page'=>$page);$result['page']=$page;
    $html=render_page();$sent=end($calls);
    check(($sent['search']??null)==='0' && ($sent['page']??null)===$page,'zero search is sent consistently on both diagnostic pages');
    check(str_contains($html,'name="search" maxlength="100" value="0"'),'zero search remains visible');
}
unset($result['page']);$_GET=array('search'=>'0');
check(str_contains(render_page(),'بک‌اند، صفحه و فیلترهای گزارش را تأیید نکرد'),'zero search requires backend filter acknowledgement too');
$_GET=array();
$result=array('summary'=>array(),'budget'=>array('pricingValidUntil'=>'2026-11-18T00:00:00Z'),'turns'=>array(),
    'readiness'=>array('canAcceptNewTurn'=>false,'reason'=>'monthly_budget','remainingNano'=>0,'checkedAt'=>'2026-11-04T00:00:00Z','pricingReviewSoon'=>true),
    'refusals'=>array('windowDays'=>7,'calendarUtc'=>true,'total'=>3,'days'=>array(
        array('date'=>'2026-11-04','reason'=>'capacity','count'=>3,'message'=>'private-refusal'),
        array('date'=>'2026-11-04','reason'=>array('malformed'),'count'=>1),
        array('date'=>'<script>','reason'=>'capacity','count'=>1))));
$html=render_page();
check(str_contains($html,'آمادگی پذیرش سؤال جدید') && str_contains($html,'فعلاً متوقف')
    && str_contains($html,'برای رزرو نخستین تماس کافی نیست'),'backend admission snapshot distinct from management connectivity');
check(str_contains($html,'اعتبار تعرفه در هفت روز آینده') && str_contains($html,'بودجهٔ باقی‌مانده'),'pricing lead-time and remaining budget visible outside collapsed details');
check(str_contains($html,'درخواست‌های ردشده پیش از پذیرش') && str_contains($html,'ظرفیت هم‌زمان')
    && !str_contains($html,'private-refusal'),'separate bounded refusal counters contain no transcript');
$legacy = $result;
$result['budget'] += array('budgetLimitEnabled'=>false,'monthlyBudgetNano'=>null,'settledNano'=>2500234567,'usedNano'=>2800234567);
$result['readiness'] = array_replace($result['readiness'],array('canAcceptNewTurn'=>true,'reason'=>'ready','remainingNano'=>null));
$html=render_page();
check(str_contains($html,'ثبت هزینه بدون سقف ماهانه') && str_contains($html,'$2.500234567') && str_contains($html,'$2.800234567'),
    'tracking-only dashboard distinguishes the settled amount from the conservative total');
check(!str_contains($html,'بودجهٔ باقی‌مانده') && !str_contains($html,'سقف ماه، USD') && !str_contains($html,'فعلاً متوقف'),
    'tracking-only backend can admit above the legacy ceiling without displaying remaining funds');
$result['budget']['settledNano'] = 0;
check(str_contains(render_page(),'$0.00'),'zero settled cost is displayed as zero');
$result = $legacy;
unset($result['readiness'],$result['refusals']);
$html=render_page();
check(str_contains($html,'وضعیت آمادگی توسط بک‌اند تأیید نشده است') && !str_contains($html,'فعلاً متوقف'),'old backend metadata stays unknown');
$execution=array('event'=>'execution','workflowVersion'=>'1.9.0','sourceRevision'=>str_repeat('a',64),'modelRounds'=>4,'toolCalls'=>3,'body'=>'private-execution');
check(count(gpante_support_diagnostic_metadata($execution))===5,'execution metadata fixed allowlist');
$execution['modelRounds']=5;
check(gpante_support_diagnostic_metadata($execution)===array(),'invalid execution counts rejected');
$target=array('event'=>'source','tool'=>'Knowledge_Read','targetId'=>456,'status'=>'api_error');
check((gpante_support_diagnostic_metadata($target)['targetId']??null)===456,'failed detail target remains readable');
$target['targetId']='private@example.invalid';
check(!isset(gpante_support_diagnostic_metadata($target)['targetId']),'invalid target excluded');
$actions['init']();
$scheduled=$schedules['gpante_support_pricing_review'];
check($scheduled[1]==='daily' && $scheduled[0] > time(), 'pricing review runs daily');
$actions['init']();
check($schedules['gpante_support_pricing_review']===$scheduled, 'pricing review is not scheduled twice');
$result=['budget'=>['pricingValidUntil'=>gmdate('c',time()+2*DAY_IN_SECONDS)]];
$actions['gpante_support_pricing_review']();
$sent=end($calls);
check($sent['operation']==='getDiagnostics' && $sent['from']===$sent['to'] && $sent['from']>gmdate('Y-m-d'), 'pricing review uses private read with no conversation dates');
ob_start(); $actions['admin_notices'](); $notice=ob_get_clean();
check(str_contains($notice,'در هفت روز آینده') && str_contains($notice,'gpante-support-diagnostics'), 'near expiry notice links to diagnostics');
$admin=false;
ob_start(); $actions['admin_notices'](); $notice=ob_get_clean();
check($notice==='', 'notice only visible to administrators');
$admin=true;
$last_expiry=$options['gpante_support_pricing_review_expiry'];
$result=new WP_Error('unavailable','fixture');
$actions['gpante_support_pricing_review']();
check($options['gpante_support_pricing_review_expiry']===$last_expiry, 'failed read preserves known deadline');
$result = ['budget'=>['pricingValidUntil'=>gmdate('c', time()-DAY_IN_SECONDS), 'budgetLimitEnabled'=>false],
    'readiness'=>['reason'=>'pricing_review', 'canAcceptNewTurn'=>false]];
$actions['gpante_support_pricing_review']();
ob_start(); $actions['admin_notices'](); $notice=ob_get_clean();
check(str_contains($notice,'پایان یافته است') && !str_contains($notice,'هفت روز آینده'), 'expired deadline replaces advance warning');
ob_start(); gpante_support_diagnostic_readiness($result); $card=ob_get_clean();
check(str_contains($card,'فعلاً متوقف') && str_contains($card,'اعتبار تعرفه پایان یافته')
    && !str_contains($card,'بودجهٔ باقی‌مانده'), 'tariff expiry is visible even without a monthly cap');
$result['budget']['pricingValidUntil'] = gmdate('c', time()+30*DAY_IN_SECONDS);
$result['readiness'] = ['reason'=>'ready', 'canAcceptNewTurn'=>true];
$actions['gpante_support_pricing_review']();
ob_start(); $actions['admin_notices'](); $notice=ob_get_clean();
check($notice==='' && $schedules['gpante_support_pricing_review']===$scheduled, 'renewal clears the alert without rescheduling');
ob_start(); gpante_support_diagnostic_readiness($result); $card=ob_get_clean();
check(str_contains($card,'آماده') && !str_contains($card,'فعلاً متوقف')
    && str_contains($card,gpante_support_admin_time($result['budget']['pricingValidUntil'])), 'ready card shows the renewed deadline');
echo "Administrator diagnostics: $checks capability, nonce, POST, escaping, allowlist, bounds and read-only checks passed.\n";
