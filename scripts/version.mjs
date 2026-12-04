#!/usr/bin/env node
/**
 * 产物版本号：年月日时分秒，用来区分同一功能反复出的第几版。
 *
 * 用法：
 *   node version.mjs --dir docs/spec-arch/unit-test --show          # 看当前版本与历史
 *   node version.mjs --dir docs/spec-arch/unit-test --note "补形状绑定"  # 打一个新版本（用当前时间）
 *   node version.mjs --dir docs/spec-arch/unit-test --set 20261204-211724  # 手动指定（补历史用）
 *
 * 版本写在 spec.json 的 version 与 revisions 里；serve 的页面标题旁会显示它。
 */

import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = { dir: '', note: '', set: '', show: false, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') out.dir = argv[++i];
    else if (a === '--note') out.note = argv[++i];
    else if (a === '--set') out.set = argv[++i];
    else if (a === '--show') out.show = true;
    else if (a === '--list') out.list = true;
  }
  return out;
}

export function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

/** 20261204-211724 → 2026-12-04 21:17:24；认不出来就原样返回 */
export function human(v) {
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  if (!m) return String(v || '');
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
}

const args = parseArgs(process.argv.slice(2));
if (!args.dir) {
  console.error('缺少 --dir。示例：node version.mjs --dir docs/spec-arch/unit-test --show');
  process.exit(1);
}
const dir = path.resolve(args.dir);
const specPath = path.join(dir, 'spec.json');

let spec;
try {
  spec = JSON.parse(await fs.readFile(specPath, 'utf8'));
} catch {
  console.error(`读不到 ${specPath}（先 scaffold 建目录）`);
  process.exit(1);
}

const revisions = Array.isArray(spec.revisions) ? spec.revisions : [];

if (args.show || args.list || (!args.note && !args.set)) {
  console.log(`\n${spec.slug || path.basename(dir)} · 当前版本 ${human(spec.version) || '（没有版本号）'}`);
  if (!revisions.length) console.log('  还没有历史记录');
  for (const r of revisions) {
    const mark = r.version === spec.version ? '*' : ' ';
    console.log(`  ${mark} ${human(r.version).padEnd(20, ' ')} ${r.note || ''}`);
  }
  console.log('');
  process.exit(0);
}

const next = args.set || stamp(new Date());
if (!/^\d{8}-\d{6}$/.test(next)) {
  console.error('--set 要写成 20261204-211724 这种（年月日-时分秒）');
  process.exit(1);
}

spec.version = next;
spec.updatedAt = new Date().toISOString().slice(0, 10);
spec.revisions = revisions.filter((r) => r.version !== next);
spec.revisions.push({ version: next, at: new Date().toISOString(), note: args.note || '' });
// 只留最近 20 版，太长的历史没人看
if (spec.revisions.length > 20) spec.revisions = spec.revisions.slice(-20);

await fs.writeFile(specPath, JSON.stringify(spec, null, 2) + '\n', 'utf8');
console.log(`✔ ${spec.slug || path.basename(dir)} 版本 → ${human(next)}  ${args.note || ''}`);
