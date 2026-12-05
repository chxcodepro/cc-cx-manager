// 「同步最新参数」：从本机已安装的程序与官方源重新生成基础定义，
// 让管理器在 Claude Code / Codex 升级后自动认识新增参数（未翻译的会标注出来）
import { extractClaudeSettingsFromBinary } from './claude-schema.mjs';
import { flattenCodexSchema } from './codex-schema.mjs';
import { parseClaudeEnvDoc, parseCodexEnvDoc } from './env-docs.mjs';
import { parseFeaturesRust, featureItems } from './codex-features.mjs';
import { findClaudeBinary, installedVersion } from './versions.mjs';
import { writeCache, getCatalog } from './catalog.mjs';

async function fetchText(url, timeout = 20000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally {
    clearTimeout(t);
  }
}

function now() {
  return new Date().toISOString();
}

export async function fetchCodexSource(version, file) {
  let lastErr;
  for (const url of [
    `https://raw.githubusercontent.com/openai/codex/rust-v${version}/codex-rs/${file}`,
    `https://cdn.jsdelivr.net/gh/openai/codex@rust-v${version}/codex-rs/${file}`,
  ]) {
    try { return await fetchText(url); } catch (e) { lastErr = e; }
  }
  throw new Error('下载 Codex 官方定义失败：' + lastErr?.message);
}

export async function syncClaudeSettings() {
  const ver = await installedVersion('claude');
  const bin = await findClaudeBinary();
  if (!bin) throw new Error('没有找到 Claude Code 程序文件');
  const { items, topKeys } = extractClaudeSettingsFromBinary(bin);
  if (topKeys.length < 50) throw new Error(`只提取到 ${topKeys.length} 个参数，结果不可信，已放弃`);
  writeCache('claude-settings', { meta: { version: ver || '0', source: 'binary', path: bin, generatedAt: now() }, items });
  return { version: ver, count: topKeys.length };
}

export async function syncClaudeEnv() {
  const ver = await installedVersion('claude');
  const md = await fetchText('https://code.claude.com/docs/en/env-vars.md');
  const items = parseClaudeEnvDoc(md);
  if (items.length < 50) throw new Error('文档解析结果过少，已放弃');
  writeCache('claude-env', { meta: { version: ver || '0', source: 'https://code.claude.com/docs/en/env-vars.md', generatedAt: now() }, items });
  return { version: ver, count: items.length };
}

export async function syncCodexConfig() {
  const ver = await installedVersion('codex');
  if (!ver) throw new Error('没有检测到 Codex CLI');
  const urls = [
    `https://raw.githubusercontent.com/openai/codex/rust-v${ver}/codex-rs/core/config.schema.json`,
    `https://cdn.jsdelivr.net/gh/openai/codex@rust-v${ver}/codex-rs/core/config.schema.json`,
  ];
  let schema = null;
  let lastErr;
  for (const u of urls) {
    try {
      schema = JSON.parse(await fetchText(u));
      break;
    } catch (e) {
      lastErr = e;
    }
  }
  if (!schema) throw new Error('下载 Codex 官方 schema 失败：' + (lastErr?.message || ''));
  const items = flattenCodexSchema(schema).filter((i) => i.key !== 'features' && !i.key.startsWith('features.'));
  if (items.length < 50) throw new Error('Codex schema 解析结果过少，已放弃');
  writeCache('codex-config', { meta: { version: ver, source: urls[0], generatedAt: now() }, items });
  return { version: ver, count: items.length };
}

export async function syncCodexFeatures() {
  const ver = await installedVersion('codex');
  if (!ver) throw new Error('没有检测到 Codex CLI');
  const [lib, legacy] = await Promise.all([
    fetchCodexSource(ver, 'features/src/lib.rs'),
    fetchCodexSource(ver, 'features/src/legacy.rs'),
  ]);
  const items = featureItems(parseFeaturesRust(lib, legacy));
  if (items.length < 20) throw new Error('功能开关解析结果过少，已放弃');
  writeCache('codex-features', { meta: { version: ver, source: `openai/codex@rust-v${ver} features/src/lib.rs + legacy.rs`, generatedAt: now() }, items });
  return { version: ver, count: items.length };
}

export async function syncCodexEnv() {
  const ver = await installedVersion('codex');
  const source = 'https://learn.chatgpt.com/docs/config-file/environment-variables.md';
  const items = parseCodexEnvDoc(await fetchText(source));
  if (items.length < 5) throw new Error('Codex 环境变量文档解析结果过少，已放弃');
  writeCache('codex-env', { meta: { version: ver || '0', source, generatedAt: now() }, items });
  return { version: ver, count: items.length };
}

/** 依次执行全部同步步骤，单步失败不影响其他步骤 */
export async function syncAll() {
  const steps = [
    ['claude-settings', '从本机 Claude Code 程序提取 settings 参数', syncClaudeSettings],
    ['claude-env', '从官方文档同步 Claude Code 环境变量', syncClaudeEnv],
    ['codex-config', '下载与本机 Codex 版本对应的官方 schema', syncCodexConfig],
    ['codex-features', '从对应版本官方源码同步功能开关与默认值', syncCodexFeatures],
    ['codex-env', '从官方文档同步 Codex 环境变量', syncCodexEnv],
  ];
  const results = [];
  for (const [id, label, fn] of steps) {
    try {
      const r = await fn();
      results.push({ id, label, ok: true, ...r });
    } catch (e) {
      results.push({ id, label, ok: false, error: e.message });
    }
  }
  const untranslated = {};
  for (const c of ['claude-settings', 'claude-env', 'codex-config', 'codex-env']) {
    untranslated[c] = getCatalog(c).stats.untranslated;
  }
  return { results, untranslated };
}
