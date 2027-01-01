'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { build, admin, cleanup } = require('../scripts/build-workflow.cjs');
const { buildWidget } = require('../scripts/build-widget.cjs');
const root = path.resolve(__dirname, '..');

test('shared n8n keeps chat nodes, entry points and database operations scoped to their roles', () => {
  const nativeTypes = new Set(['code', 'httpRequest', 'if', 'postgres', 'respondToWebhook', 'scheduleTrigger', 'stickyNote', 'webhook']
    .map(name => 'n8n-nodes-base.' + name));
  const contracts = [
    [build(), 'Main', ['gpante-ai-support-v1'], ['admit_v4', 'reserve_provider_call', 'settle_provider_call', 'finish_v5']],
    [admin(), 'Admin', ['gpante-ai-support-admin-v1'], ['admin_api']],
    [cleanup(), 'Retention', [], ['cleanup']],
  ];
  const ids = new Set();
  for (const [workflow, role, paths, operations] of contracts) {
    assert.equal(workflow.name, 'gpante.com — AI Support — ' + role);
    const hooks = [];
    const calls = new Set();
    for (const node of workflow.nodes) {
      assert(nativeTypes.has(node.type), 'review new node type before adding it to the shared instance: ' + node.type);
      assert(!ids.has(node.id), 'duplicate chat node ID at ' + node.name);
      ids.add(node.id);
      assert(!node.credentials, 'credential bindings must remain in n8n');
      if (node.type === 'n8n-nodes-base.webhook') {
        assert.equal(node.parameters.authentication, 'headerAuth');
        hooks.push(node.parameters.path);
      }
      if (node.type !== 'n8n-nodes-base.postgres') continue;
      assert.equal(node.parameters.operation, 'executeQuery');
      const call = /^SELECT gpante_chat\.(\w+)\(([^()]*)\) AS result$/.exec(node.parameters.query);
      assert(call, 'expected a single parameterized chat function at ' + node.name);
      if (call[2]) {
        call[2].split(',').forEach((arg, i) => {
          assert.match(arg, /^\$\d+::(?:text|integer|jsonb|boolean)$/);
          assert.equal(arg.split('::')[0], '$' + (i + 1));
        });
      }
      calls.add(call[1]);
    }
    assert.deepEqual(hooks, paths);
    assert.deepEqual(calls, new Set(operations));
  }
});

for (const [file, generate] of [
  ['workflows/gpante-support-main.json', () => JSON.stringify(build(), null, 2) + '\n'],
  ['workflows/gpante-support-admin.json', () => JSON.stringify(admin(), null, 2) + '\n'],
  ['workflows/gpante-support-retention.json', () => JSON.stringify(cleanup(), null, 2) + '\n'],
  ['integration/wordpress/woodmart-chat.html', buildWidget],
]) {
  test('tracked deployment artifact matches its generator: ' + file, () => {
    assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), generate(),
      'Regenerate the changed workflow/widget before publishing its tracked output.');
  });
}
