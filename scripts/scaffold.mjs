#!/usr/bin/env node
/**
 * 建产物骨架（只建骨架，不伪造内容）
 *
 * 用法：
 *   产品：  node scaffold.mjs --dir docs/spec-arch --slug shop --title "商城" --mode product
 *   功能：  node scaffold.mjs --dir docs/spec-arch --slug order-pay --title "订单支付" --mode reverse
 *   子功能：node scaffold.mjs --dir docs/spec-arch --slug order-pay --title "订单支付" --mode reverse --parent shop
 *
 * 产出：
 *   <dir>/<slug>/spec.json（产品）
 *   <dir>/<slug>/features/<slug>/spec.json（子功能）
 *   <dir>/<slug>/spec.json（独立功能）
 *   以及 evidence/ 目录
 */

import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = { dir: 'docs/spec-arch', slug: '', title: '', mode: 'forward', kind: '', parent: '', force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') out.dir = argv[++i];
    else if (a === '--slug') out.slug = argv[++i];
    else if (a === '--title') out.title = argv[++i];
    else if (a === '--mode') out.mode = argv[++i];
    else if (a === '--kind') out.kind = argv[++i];
    else if (a === '--parent') out.parent = argv[++i];
    else if (a === '--force') out.force = true;
    else if (a === '--help' || a === '-h') {
      console.log(`用法：
  node scaffold.mjs --dir <产物根> --slug <slug> --title "<标题>" [--mode forward|reverse|both|product] [--parent <产品slug>] [--kind feature|product] [--force]`);
      process.exit(0);
    }
  }
  return out;
}

const normSlug = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, '-')
    .replace(/^-+|-+$/g, '');

const args = parseArgs(process.argv.slice(2));

if (!args.slug) {
  console.error('缺少 --slug。示例：node scaffold.mjs --dir docs/spec-arch --slug order-pay --title "订单支付" --mode forward');
  process.exit(1);
}

let kind = args.kind || '';
let mode = args.mode || 'forward';
// 兼容写法：--mode product
if (mode === 'product') {
  kind = kind || 'product';
  mode = 'forward';
}
if (!kind) kind = 'feature';
if (!['feature', 'product'].includes(kind)) {
  console.error('--kind 只能是 feature | product');
  process.exit(1);
}
if (!['forward', 'reverse', 'both'].includes(mode)) {
  console.error('--mode 只能是 forward | reverse | both | product');
  process.exit(1);
}
if (kind === 'product' && args.parent) {
  console.error('产品级不能再挂 --parent');
  process.exit(1);
}

const slug = normSlug(args.slug);
if (!slug) {
  console.error('--slug 归一化后为空，请换一个');
  process.exit(1);
}
const parent = args.parent ? normSlug(args.parent) : '';

const relDir = kind === 'product' ? slug : parent ? path.join(parent, 'features', slug) : slug;
const dir = path.resolve(args.dir, relDir);
const specPath = path.join(dir, 'spec.json');

await fs.mkdir(path.join(dir, 'evidence'), { recursive: true });
if (kind === 'product') await fs.mkdir(path.join(dir, 'features'), { recursive: true });

if (await exists(specPath)) {
  if (!args.force) {
    console.log(`已存在，未覆盖：${specPath}`);
    console.log('  （要重写 spec.json 加 --force）');
    console.log(dir);
    process.exit(0);
  }
}

const now = new Date();
// 版本号用年月日时分秒：同一产物反复出图时，靠它区分是哪一版
const stamp = (d) =>
  `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}` +
  `-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}${String(d.getSeconds()).padStart(2, '0')}`;
const version = stamp(now);
const spec = {
  schemaVersion: 2,
  feature: slug, // 兼容旧字段
  slug,
  title: args.title || slug,
  kind,
  mode,
  parent: kind === 'feature' && parent ? parent : null,
  updatedAt: now.toISOString().slice(0, 10),
  version,           // 20261204-211724 这种；每重出一版就换一个
  revisions: [{ version, at: now.toISOString(), note: '初版' }],
  artifacts: {
    'program-flowchart': 'program-flowchart.mmd',
    'state-transition-diagram': 'state-transition.mmd',
    'user-flow': 'user-flow.mmd',
    'tech-pipeline': 'tech-pipeline.mmd',
    architecture: 'architecture.md',
  },
  notApplicable: {},
  sourceText: '',
  assumptions: [],
  openQuestions: [],
  sources: [],
};

await fs.writeFile(specPath, JSON.stringify(spec, null, 2) + '\n', 'utf8');

console.log(`✔ 已建：${dir}`);
console.log(`  spec.json：${specPath}`);
console.log(`  粒度：${kind}${parent ? `（归属 ${parent}）` : ''} · 方向：${mode} · 版本：${version}`);
console.log(
  kind === 'product'
    ? '  下一步：先写功能清单，再画 program-flowchart / state-transition / user-flow / architecture'
    : '  下一步：写 program-flowchart.mmd / state-transition.mmd / architecture.md（界面类再写 user-flow.mmd）'
);
console.log(dir);

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
