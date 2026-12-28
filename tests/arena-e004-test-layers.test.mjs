import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractTestFiles, extractNodeTestArgs, parseTapSummary, formatLayerSummary, allLayerScripts, LIVE_PROBE_EXCLUDE } from '../scripts/lib/test-layers.mjs';
import { runLayer } from '../scripts/run-test-layer.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

test('E0-04 TAP 解析与分层参数提取纯函数行为正确', () => {
  const script = 'node --experimental-strip-types --test tests/a.test.ts tests/b.test.mjs && node scripts/foo.mjs';
  assert.deepEqual(extractTestFiles(script), ['tests/a.test.ts', 'tests/b.test.mjs']);
  assert.deepEqual(extractNodeTestArgs('node --test tests/x.test.mjs'), { flags: [], files: ['tests/x.test.mjs'] });
  assert.deepEqual(extractNodeTestArgs('node --experimental-strip-types --test tests/x.test.ts'), { flags: ['--experimental-strip-types'], files: ['tests/x.test.ts'] });
  const tap = parseTapSummary('TAP version 13\n1..2\n# tests 2\n# suites 0\n# pass 1\n# fail 1\n# skipped 0\n');
  assert.equal(tap.found, true);
  assert.equal(tap.tests, 2);
  assert.equal(tap.fail, 1);
  const line = formatLayerSummary('behavior', 1, tap);
  assert.ok(line.includes('layer=behavior') && line.includes('tests=2') && line.includes('fail=1'));
});

test('E0-04 runLayer 真实子进程执行：通过层返回 0 并汇总用例数，失败层返回非 0', { timeout: 30000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e004-layer-'));
  try {
    fs.mkdirSync(path.join(tmp, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'tests', 'pass.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('ok', () => assert.equal(1 + 1, 2));\n");
    fs.writeFileSync(path.join(tmp, 'tests', 'fail.test.mjs'), "import test from 'node:test'; import assert from 'node:assert/strict'; test('bad', () => assert.equal(1, 2));\n");

    const logsPass = [];
    const rPass = await runLayer('static', { cwd: tmp, scriptText: 'node --test tests/pass.test.mjs', quiet: true, log: (l) => logsPass.push(l) });
    assert.equal(rPass.code, 0);
    assert.equal(rPass.tap.tests, 1);
    assert.equal(rPass.tap.pass, 1);
    assert.equal(rPass.tap.fail, 0);
    assert.ok(logsPass[0].includes('layer=static files=1 tests=1 pass=1 fail=0'));

    const logsFail = [];
    const rFail = await runLayer('behavior', { cwd: tmp, scriptText: 'node --test tests/fail.test.mjs', quiet: true, log: (l) => logsFail.push(l) });
    assert.notEqual(rFail.code, 0);
    assert.equal(rFail.tap.fail, 1);
    assert.ok(logsFail[0].includes('layer=behavior') && logsFail[0].includes('fail=1'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('E0-04 本仓 package.json 分层注册完备且互斥，聚合 test 依次调用两层并保留后置门禁', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const sFiles = extractTestFiles(pkg.scripts['test:static'] || '');
  const bFiles = extractTestFiles(pkg.scripts['test:behavior'] || '');
  assert.ok(sFiles.length > 0, 'test:static 不能为空');
  assert.ok(bFiles.length > 0, 'test:behavior 不能为空');
  const overlap = sFiles.filter(f => bFiles.includes(f));
  assert.deepEqual(overlap, [], '同一测试文件不能同时出现在 static 与 behavior');
  for (const f of [...sFiles, ...bFiles]) assert.ok(fs.existsSync(path.join(ROOT, f)), '测试文件存在: ' + f);
  for (const f of LIVE_PROBE_EXCLUDE) {
    assert.ok(fs.existsSync(path.join(ROOT, f)), 'LIVE_PROBE_EXCLUDE 登记的 live 探针存在: ' + f);
    assert.ok(!sFiles.includes(f) && !bFiles.includes(f), 'live 生产探针禁入 CI 分层测试清单: ' + f);
    assert.ok(!pkg.scripts.test.includes(f), 'live 生产探针禁入聚合 pnpm test: ' + f);
  }
  assert.ok(bFiles.includes('tests/arena-e004-test-layers.test.mjs'), 'E0-04 自身测试必须在 behavior 层');
  assert.ok(pkg.scripts.test.indexOf('run-test-layer.mjs static') >= 0 && pkg.scripts.test.indexOf('run-test-layer.mjs behavior') > pkg.scripts.test.indexOf('run-test-layer.mjs static'), '聚合 test 必须先 static 后 behavior');
  const combined = allLayerScripts(pkg);
  assert.ok(combined.includes('tests/arena-e004-test-layers.test.mjs'));
  assert.ok(fs.existsSync(path.join(ROOT, 'CONTRIBUTING.md')), '必须有 CONTRIBUTING.md');
  const doc = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');
  assert.ok(doc.includes('behavior') && doc.includes('UI') && doc.includes('弹层'), '贡献文档必须写明 UI 改动行为断言规则');
  
});
