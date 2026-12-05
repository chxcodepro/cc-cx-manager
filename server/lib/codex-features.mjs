// 解析 Codex 源码中的功能开关定义（codex-rs/features/src/lib.rs、legacy.rs）
// 输出：[{ key, stage, default, en, name }]

export function parseFeaturesRust(libRs, legacyRs = '') {
  // 1) enum Feature 变体上的文档注释
  const docs = {};
  const enumStart = libRs.indexOf('pub enum Feature {');
  const enumEnd = libRs.indexOf('\n}', enumStart);
  const body = libRs.slice(enumStart, enumEnd);
  let buf = [];
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('///')) { buf.push(line.replace(/^\/\/\/\s?/, '')); continue; }
    const m = /^([A-Z][A-Za-z0-9]*)\s*,?$/.exec(line);
    if (m) { docs[m[1]] = buf.join(' ').trim(); buf = []; continue; }
    if (!line.startsWith('//') && line) buf = [];
  }
  // 2) FEATURES 数组
  const out = [];
  const arrStart = libRs.indexOf('pub const FEATURES: &[FeatureSpec] = &[');
  const arr = libRs.slice(arrStart);
  const re = /FeatureSpec\s*\{\s*id:\s*Feature::(\w+),\s*key:\s*"([^"]+)",/g;
  let m;
  while ((m = re.exec(arr))) {
    const [, variant, key] = m;
    const start = arr.indexOf('{', m.index);
    let end = start + 1, depth = 1;
    for (; end < arr.length && depth; end++) {
      if (arr[end] === '"') {
        for (end++; end < arr.length; end++) {
          if (arr[end] === '\\') end++;
          else if (arr[end] === '"') break;
        }
      } else if (arr[end] === '{') depth++;
      else if (arr[end] === '}') depth--;
    }
    if (depth) throw new Error(`功能开关 ${key} 的定义不完整`);
    re.lastIndex = end;
    const spec = arr.slice(start + 1, end - 1);
    const stageBody = /stage:\s*([\s\S]*?),\s*default_enabled:/.exec(spec)?.[1];
    // prevent_idle_sleep 按目标平台选择阶段；本项目支持的三端均命中第一个分支。
    const stageRaw = /Stage::(\w+)/.exec(stageBody || '')?.[1];
    const def = /default_enabled:\s*([\s\S]*?),?\s*$/.exec(spec)?.[1]?.replace(/,$/, '').trim();
    if (!stageRaw || !def) throw new Error(`无法解析功能开关 ${key}`);
    const stage = { Stable: 'stable', Experimental: 'experimental', UnderDevelopment: 'under development', Deprecated: 'deprecated', Removed: 'removed' }[stageRaw] || stageRaw;
    const item = { key, stage, en: docs[variant] || undefined, variant };
    if (def === 'true' || def === 'false') item.default = def === 'true';
    else if (/^cfg!\(windows\)$/.test(def)) item.defaultNote = 'Windows 默认开启，macOS / Linux 默认关闭';
    else throw new Error(`无法解析功能开关 ${key} 的默认值：${def}`);
    if (stageBody) {
      const name = /name:\s*"([^"]*)"/.exec(stageBody);
      const menu = /menu_description:\s*"([^"]*)"/.exec(stageBody);
      if (name && name[1]) item.name = name[1];
      if (menu && menu[1]) item.en = menu[1] + (item.en && item.en !== menu[1] ? ` (${item.en})` : '');
    }
    out.push(item);
  }
  // 3) 旧别名
  const byVariant = Object.fromEntries(out.map((f) => [f.variant, f.key]));
  const aliasRe = /legacy_key:\s*"([^"]+)",\s*feature:\s*Feature::(\w+)/g;
  while ((m = aliasRe.exec(legacyRs))) {
    out.push({ key: m[1], stage: 'deprecated', aliasOf: byVariant[m[2]] || m[2], en: `Legacy alias of \`${byVariant[m[2]] || m[2]}\`.` });
  }
  return out;
}

/** 使用源码默认值；features list 显示的是用户配置后的有效值，不能当作默认值。 */
export function featureItems(parsed) {
  if (!parsed.length) throw new Error('没有从官方源码解析到功能开关');
  return parsed.map((f) => {
    const item = { key: `features.${f.key}`, type: 'boolean', stage: f.stage, ...(f.default !== undefined ? { default: f.default } : {}), en: f.en };
    if (f.defaultNote) item.defaultNote = f.defaultNote;
    if (f.name) item.featureName = f.name;
    if (f.aliasOf) item.aliasOf = f.aliasOf;
    if (f.aliasOf || f.stage === 'removed' || f.stage === 'deprecated') item.deprecated = true;
    return item;
  });
}
