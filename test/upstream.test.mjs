import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { schemaTextToItems, extractClaudeSettingsFromBinary } from '../server/lib/claude-schema.mjs';
import { parseFeaturesRust, featureItems } from '../server/lib/codex-features.mjs';
import { flattenCodexSchema } from '../server/lib/codex-schema.mjs';
import { parseClaudeEnvDoc, parseCodexEnvDoc } from '../server/lib/env-docs.mjs';
import { keyToPath, getIn, setIn, unsetIn, diffOps } from '../web/src/model.ts';
import { shapeFor } from '../web/src/shapes.ts';
import { toml, applyOps } from '../server/lib/formats.mjs';

test('Claude schema：压缩构造器改名后仍解析嵌套字段、惰性工厂和扩展设置', () => {
  const main = '{$schema:()=>n().optional(),respectGitignore:()=>M(),feedbackSurveyRate:()=>T(),fileSuggestion:()=>u({type:x("command"),command:n()}),companyAnnouncements:()=>P(n()),spinnerVerbs:()=>u({mode:B(["append","replace"])}),env:()=>fe(()=>ev()),permissions:()=>fe(()=>rr()),modelSettings:()=>iu((v)=>v,Te(n(),u({effort:B(["low","high"])}))),pluginConfigs:()=>Te(n(),u({value:ct([n(),T()])})),model:()=>n()}';
  const win = 'var ev=f(()=>Te(n(),n())),rr=f(()=>u({allow:P(n()),defaultMode:B(["default","plan"])}));function settings(){return' + main + '}';
  const result = schemaTextToItems({ main, extras: ['{voiceEnabled:M().optional()}'], win, rel: win.indexOf('return') });
  const items = new Map(result.items.map((i) => [i.key, i]));
  for (const [key, type] of Object.entries({ model: 'string', respectGitignore: 'boolean', feedbackSurveyRate: 'number', companyAnnouncements: 'string[]', env: 'map', 'permissions.allow': 'string[]', voiceEnabled: 'boolean', 'modelSettings.*.effort': 'enum' })) {
    assert.equal(items.get(key)?.type, type, key);
  }
  assert.deepEqual(items.get('permissions.defaultMode').enum.map((i) => i.value), ['default', 'plan']);
  assert.equal(items.get('pluginConfigs.*.value').union, 'string|number');
});

test('Claude schema：提取退化时拒绝使用结果', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-schema-'));
  try {
    const bin = path.join(dir, 'claude');
    fs.writeFileSync(bin, 'return{$schema:()=>r(),model:()=>r()}');
    assert.throws(() => extractClaudeSettingsFromBinary(bin), /提取不完整/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Codex 功能：源码默认值、平台默认值、条件阶段和别名', () => {
  const src = `pub enum Feature {
    /// Memory extraction.
    Memories,
    SecretAuthStorage,
    PreventIdleSleep,
    OldFlag,
}
pub const FEATURES: &[FeatureSpec] = &[
    FeatureSpec { id: Feature::Memories, key: "memories", stage: Stage::Stable, default_enabled: false },
    FeatureSpec { id: Feature::SecretAuthStorage, key: "secret_auth_storage", stage: Stage::Stable, default_enabled: cfg!(windows) },
    FeatureSpec { id: Feature::PreventIdleSleep, key: "prevent_idle_sleep", stage: if cfg!(any(target_os = "macos", target_os = "linux", target_os = "windows")) { Stage::Experimental { name: "Prevent sleep", menu_description: "Keep awake {while running}.", announcement: "" } } else { Stage::UnderDevelopment }, default_enabled: false },
    FeatureSpec { id: Feature::OldFlag, key: "old_flag", stage: Stage::Removed, default_enabled: false },
];`;
  const items = featureItems(parseFeaturesRust(src, 'legacy_key: "memory_tool", feature: Feature::Memories'));
  assert.equal(items.length, 5);
  assert.equal(items[0].default, false);
  assert.equal(items[0].en, 'Memory extraction.');
  assert.equal(Object.hasOwn(items[1], 'default'), false);
  assert.match(items[1].defaultNote, /Windows 默认开启/);
  assert.equal(items[2].stage, 'experimental');
  assert.equal(items[2].featureName, 'Prevent sleep');
  assert.equal(items[3].deprecated, true);
  assert.equal(items[4].aliasOf, 'memories');
  assert.equal(items[4].deprecated, true);
  assert.throws(() => featureItems([]), /没有/);
});

test('Codex 功能：未知默认表达式拒绝解析，不静默丢失开关', () => {
  assert.throws(() => parseFeaturesRust('pub const FEATURES: &[FeatureSpec] = &[FeatureSpec { id: Feature::X, key: "x", stage: Stage::Stable, default_enabled: new_default() }];'), /默认值/);
});

test('Codex 带点的功能名：读取、编辑、保存和删除均使用同一字面键', () => {
  const source = '# 保留注释\n[features]\n"guardianv3.shadow_enabled" = false # 保留行内注释\nhooks = true\n';
  const before = toml.parse(source);
  const key = keyToPath('features.guardianv3.shadow_enabled');
  assert.equal(getIn(before, key), false);
  const draft = setIn(before, key, true);
  const data = structuredClone(before);
  applyOps(data, diffOps(before, draft));
  const output = toml.serialize(data, source);
  assert.match(output, /"guardianv3\.shadow_enabled" = true # 保留行内注释/);
  assert.deepEqual({ ...toml.parse(output).features }, { 'guardianv3.shadow_enabled': true, hooks: true });
  const deleted = unsetIn(data, key);
  assert.deepEqual(deleted.features, { hooks: true });
});

test('官方环境变量表格：仅解析变量节，兼容多列、链接和重复行', () => {
  const claude = parseClaudeEnvDoc('## Other\n| `NOT_A_SETTING` | ignored |\n\n## Variables\n| `NEW_SWITCH` | Set to `1` to enable. |\n\n## After\n| `IGNORED` | ignored |');
  assert.deepEqual(claude.map((i) => [i.key, i.type]), [['NEW_SWITCH', 'boolean']]);
  const codex = parseCodexEnvDoc('| `CODEX_HOME` | CLI | `~/.codex` | Root [directory](https://example.com). |\n| `RUST_LOG` | Logs. |\n| `RUST_LOG` | duplicate |');
  assert.deepEqual(codex.map((i) => [i.key, i.en]), [['CODEX_HOME', 'Root directory.'], ['RUST_LOG', 'Logs.']]);
});

test('Codex 内置目录与随附官方 schema 一致', () => {
  const schema = JSON.parse(fs.readFileSync(new URL('../schemas/codex-config.schema.json', import.meta.url), 'utf8'));
  const base = JSON.parse(fs.readFileSync(new URL('../catalog/base/codex-config.base.json', import.meta.url), 'utf8'));
  assert.deepEqual(JSON.parse(JSON.stringify(flattenCodexSchema(schema).filter((i) => i.key !== 'features'))), base.items);
});

test('可视化表单：MCP 工具 hook 支持失败拦截，状态栏支持内置和 MCP 来源', () => {
  const hook = shapeFor({ key: 'hooks' }).of.of.fields.find((f) => f.k === 'hooks').s.of;
  const onFailure = hook.fields.find((f) => f.k === 'onFailure');
  assert.equal(onFailure.when({ type: 'mcp_tool' }), true);
  assert.equal(onFailure.when({ type: 'prompt' }), false);
  const status = shapeFor({ key: 'tui.status_line_provider' });
  assert.equal(status.of[0].enum[0].v, 'default');
  assert.deepEqual(status.of[1].fields.map((f) => f.k), ['server', 'tool']);
});
