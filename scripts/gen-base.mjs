#!/usr/bin/env node
// 生成随程序附带的基础定义（catalog/base/*.base.json）
// 数据来源：
//   claude-settings ← 本机安装的 Claude Code 程序内置 schema
//   claude-env      ← 官方文档 env-vars.md
//   codex-config    ← openai/codex 仓库对应版本的 config.schema.json
//   codex-features  ← openai/codex 对应版本源码 features/src/lib.rs + legacy.rs
//   codex-env       ← 官方文档 environment-variables.md
// 用法：node scripts/gen-base.mjs [--only claude-settings,codex-config]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractClaudeSettingsFromBinary } from '../server/lib/claude-schema.mjs';
import { flattenCodexSchema } from '../server/lib/codex-schema.mjs';
import { parseClaudeEnvDoc, parseCodexEnvDoc } from '../server/lib/env-docs.mjs';
import { parseFeaturesRust, featureItems } from '../server/lib/codex-features.mjs';
import { findClaudeBinary, installedVersion } from '../server/lib/versions.mjs';
import { fetchCodexSource } from '../server/lib/sync.mjs';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'catalog', 'base');
fs.mkdirSync(OUT, { recursive: true });

const { values: args } = parseArgs({ options: {
  only: { type: 'string' }, 'claude-version': { type: 'string' },
  'claude-binary': { type: 'string' }, 'codex-version': { type: 'string' },
} });
const only = args.only?.split(',');
const want = (n) => !only || only.includes(n);
if (args['claude-binary'] && !args['claude-version']) throw new Error('--claude-binary 需要同时指定 --claude-version');

async function get(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
  return res.text();
}

function write(name, meta, items) {
  const minimum = { 'claude-settings': 50, 'claude-env': 50, 'codex-config': 50, 'codex-features': 20, 'codex-env': 5 }[name];
  if (items.length < minimum) throw new Error(`${name} 解析结果过少，保留原目录`);
  fs.writeFileSync(path.join(OUT, `${name}.base.json`), JSON.stringify({ meta: { ...meta, generatedAt: new Date().toISOString() }, items }, null, 1) + '\n');
  console.log(`✓ ${name}: ${items.length} 条（${meta.version}）`);
}

const claudeVer = args['claude-version'] || await installedVersion('claude');
const codexVer = args['codex-version'] || await installedVersion('codex');
console.log(`Claude Code ${claudeVer}，Codex ${codexVer}`);

if (want('claude-settings')) {
  const bin = args['claude-binary'] || await findClaudeBinary();
  if (!bin) throw new Error('未找到 Claude Code 程序');
  if (!claudeVer) throw new Error('无法确定 Claude Code 版本，请提供 --claude-version');
  const { items } = extractClaudeSettingsFromBinary(bin);
  write('claude-settings', { version: claudeVer, source: 'Claude Code 程序内置 settings schema' }, items);
}

if (want('claude-env')) {
  const md = await get('https://code.claude.com/docs/en/env-vars.md');
  write('claude-env', { version: claudeVer, source: 'https://code.claude.com/docs/en/env-vars.md' }, parseClaudeEnvDoc(md));
}

if (want('codex-config')) {
  if (!codexVer) throw new Error('无法确定 Codex 版本，请提供 --codex-version');
  const schema = JSON.parse(await fetchCodexSource(codexVer, 'core/config.schema.json'));
  fs.mkdirSync(path.join(ROOT, 'schemas'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'schemas', 'codex-config.schema.json'), JSON.stringify(schema, null, 2) + '\n');
  const items = flattenCodexSchema(schema).filter((i) => i.key !== 'features');
  write('codex-config', { version: codexVer, source: `openai/codex@rust-v${codexVer} codex-rs/core/config.schema.json` }, items);
}

if (want('codex-features')) {
  if (!codexVer) throw new Error('无法确定 Codex 版本，请提供 --codex-version');
  const [lib, legacy] = await Promise.all([
    fetchCodexSource(codexVer, 'features/src/lib.rs'), fetchCodexSource(codexVer, 'features/src/legacy.rs'),
  ]);
  write('codex-features', { version: codexVer, source: `openai/codex@rust-v${codexVer} features/src/lib.rs + legacy.rs` }, featureItems(parseFeaturesRust(lib, legacy)));
}

if (want('codex-env')) {
  const md = await get('https://learn.chatgpt.com/docs/config-file/environment-variables.md');
  write('codex-env', { version: codexVer, source: 'https://learn.chatgpt.com/docs/config-file/environment-variables.md' }, parseCodexEnvDoc(md));
}
