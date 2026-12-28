// E0-04：测试分层纯函数工具（static = 只读源码/资源内容断言；behavior = 执行运行时逻辑/事件/HTTP/DOM 行为）
export function extractTestFiles(scriptText) {
  const files = [];
  const re = /(?:^|\s)([^\s]+\.test\.(?:mjs|cjs|ts))(?=\s|$)/g;
  let m;
  while ((m = re.exec(scriptText || '')) !== null) files.push(m[1]);
  return files;
}

export function extractNodeTestArgs(scriptText) {
  const text = String(scriptText || '').trim();
  const tokens = text.split(/\s+/).filter(Boolean);
  const testIdx = tokens.indexOf('--test');
  if (testIdx < 0) throw new Error('test layer script must use node --test: ' + text);
  // tokens: ['node', '--experimental-strip-types'?, '--test', ...files]
  const flags = tokens.slice(1, testIdx).filter(t => t.startsWith('-'));
  const files = tokens.slice(testIdx + 1).filter(t => t.endsWith('.test.mjs') || t.endsWith('.test.ts') || t.endsWith('.test.cjs'));
  return { flags, files };
}

export function parseTapSummary(output) {
  const readMetric = (name) => {
    const matches = [...String(output || '').matchAll(new RegExp('^#\\s+' + name + '\\s+(\\d+)\\s*$', 'gm'))];
    return matches.length ? Number(matches[matches.length - 1][1]) : null;
  };
  const tests = readMetric('tests');
  return {
    found: tests !== null,
    tests: tests ?? 0,
    suites: readMetric('suites') ?? 0,
    pass: readMetric('pass') ?? 0,
    fail: readMetric('fail') ?? 0,
    cancelled: readMetric('cancelled') ?? 0,
    skipped: readMetric('skipped') ?? 0,
    todo: readMetric('todo') ?? 0,
  };
}

export function formatLayerSummary(layer, filesCount, tap) {
  return '[test-layer] layer=' + layer + ' files=' + filesCount
    + ' tests=' + tap.tests + ' pass=' + tap.pass + ' fail=' + tap.fail
    + ' skipped=' + tap.skipped + ' cancelled=' + tap.cancelled + ' todo=' + tap.todo
    + ' (' + (layer === 'static' ? '静态字符串/资源断言' : '行为/运行时断言') + '用例统计)';
}

export function allLayerScripts(pkg) {
  const s = (pkg.scripts && pkg.scripts['test:static']) || '';
  const b = (pkg.scripts && pkg.scripts['test:behavior']) || '';
  return s + '\n' + b;
}

// 直连线上生产的 live 运维探针白名单（LIVE_PROBE_EXCLUDE）：仅手动执行（package.json probe:live:*），
// 严禁加入 test:static / test:behavior / 聚合 test 的 node --test 文件清单（防生产网络抖动假红 CI）。
export const LIVE_PROBE_EXCLUDE = [
  'scripts/live-probe-battle-page.mjs', // 手动命令：pnpm probe:live:battle（原 tests/b-m3-battle-page.test.mjs）
];
