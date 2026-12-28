#!/usr/bin/env node
// E0-04：分层测试运行器 —— 执行对应 test:static / test:behavior 并在末尾打印带层标签的用例统计（CI 日志可直接核验）
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { extractNodeTestArgs, parseTapSummary, formatLayerSummary } from './lib/test-layers.mjs';

export function runLayer(layer, opts = {}) {
  if (layer !== 'static' && layer !== 'behavior') throw new Error('Unknown test layer: ' + layer);
  const cwd = opts.cwd || process.cwd();
  const scriptText = opts.scriptText ?? JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8')).scripts['test:' + layer];
  const { flags, files } = extractNodeTestArgs(scriptText);
  if (!files.length) throw new Error('No test files configured for layer ' + layer);
  const log = opts.log || ((line) => console.log(line));
  const outStream = opts.stdout || process.stdout;
  const errStream = opts.stderr || process.stderr;
  const quiet = opts.quiet === true;

  return new Promise((resolve, reject) => {
    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, [...flags, '--test', '--test-reporter=tap', ...files], { cwd, env: childEnv, stdio: ['inherit', 'pipe', 'pipe'] });
    let buf = '';
    child.stdout.on('data', (d) => { if (!quiet) outStream.write(d); buf += d.toString(); });
    child.stderr.on('data', (d) => { if (!quiet) errStream.write(d); });
    child.on('error', reject);
    child.on('close', (c) => {
      const tap = parseTapSummary(buf);
      const summary = formatLayerSummary(layer, files.length, tap);
      log(summary);
      const exitCode = (c === 0 && tap.fail === 0 && tap.found) ? 0 : (c || 1);
      resolve({ code: exitCode, summary, tap, files });
    });
  });
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  const layer = process.argv[2];
  runLayer(layer).then((r) => {
    process.exit(r.code);
  }).catch((err) => {
    console.error('[test-layer] runner error:', err && err.message ? err.message : err);
    process.exit(1);
  });
}
