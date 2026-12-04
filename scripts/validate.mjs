#!/usr/bin/env node
/**
 * 产物体检：结构、语法关键字、占位符、必备小节、产品完整性。
 * 只做离线可判定的检查；真正的渲染校验在浏览器里跑（渲染失败会红字）。
 *
 * 用法：node validate.mjs --dir docs/spec-arch/<slug>         # 功能或产品均可
 * 退出码：0 = 通过（可能有警告）；1 = 有硬伤
 */

import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = { dir: '' };
  for (let i = 0; i < argv.length; i++) if (argv[i] === '--dir') out.dir = argv[++i];
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.dir) {
  console.error('缺少 --dir。示例：node validate.mjs --dir docs/spec-arch/order-pay');
  process.exit(1);
}
const DIR = path.resolve(args.dir);

const DIAGRAM_KINDS = [
  'flowchart', 'graph', 'stateDiagram', 'stateDiagram-v2', 'sequenceDiagram', 'classDiagram',
  'erDiagram', 'journey', 'gantt', 'mindmap', 'timeline', 'quadrantChart', 'requirementDiagram',
  'C4Context', 'block-beta', 'sankey-beta', 'xychart-beta',
];

const results = [];
const add = (level, name, msg) => results.push({ level, name, msg });
const ok = (n, m = '') => add('PASS', n, m);
const warn = (n, m) => add('WARN', n, m);
const fail = (n, m) => add('FAIL', n, m);

async function read(p) {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return null;
  }
}
async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}
async function dirsOf(p) {
  try {
    const es = await fs.readdir(p, { withFileTypes: true });
    return es.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
  } catch {
    return [];
  }
}

// 1. manifest
let spec = {};
const specRaw = await read(path.join(DIR, 'spec.json'));
if (!specRaw) {
  fail('spec.json', '缺失');
} else {
  try {
    spec = JSON.parse(specRaw);
    if (!spec.feature && !spec.slug) fail('spec.json', '缺 feature/slug 字段');
    else if (!spec.mode) warn('spec.json', '缺 mode（forward/reverse/both）');
    else ok('spec.json', `${spec.feature || spec.slug} · ${spec.mode} · ${spec.kind || 'feature'}`);
    if (spec.mode === 'reverse' || spec.mode === 'both') {
      if (await exists(path.join(DIR, 'evidence', 'evidence.json'))) ok('证据包', 'evidence.json 存在');
      else fail('证据包', '反推模式必须先生成 evidence/evidence.json（node extract.mjs）');
    }
  } catch (e) {
    fail('spec.json', '不是合法 JSON：' + e.message);
  }
}
const kind = spec.kind || 'feature';
const notApplicable = spec.notApplicable && typeof spec.notApplicable === 'object' ? spec.notApplicable : {};

// 2. 图
const diagrams = [
  { file: 'program-flowchart.mmd', label: '程序流程图', needDecision: true },
  { file: 'state-transition.mmd', label: '状态流转图', needState: true },
  { file: 'user-flow.mmd', label: '用户交互流转图', optional: true },
];

for (const d of diagrams) {
  const p = path.join(DIR, d.file);
  const naKey = d.file === 'user-flow.mmd' ? 'user-flow' : null;
  if (!(await exists(p))) {
    if (d.optional) {
      if (naKey && notApplicable[naKey]) ok(d.label, `登记不适用：${notApplicable[naKey]}`);
      else warn(d.label, `${d.file} 未生成且未在 notApplicable 登记理由`);
    } else {
      fail(d.label, `${d.file} 缺失`);
    }
    continue;
  }
  const src = (await read(p)) || '';
  const body = src.replace(/^\s*%%\{[\s\S]*?\}%%\s*$/gm, '').trim();
  if (!body) {
    fail(d.label, '文件为空');
    continue;
  }
  const first = body.split('\n').find((l) => l.trim() && !l.trim().startsWith('%%')) || '';
  const kindHit = DIAGRAM_KINDS.find((k) => first.trim().toLowerCase().startsWith(k.toLowerCase()));
  if (!kindHit) {
    fail(d.label, `首行不是合法图类型：${first.trim().slice(0, 40)}`);
    continue;
  }
  const issues = [];
  const headerRest = first.trim().slice(kindHit.length).trim();
  if (/[[\]{}()]|-->/.test(headerRest)) issues.push('图类型行混入了节点或连线，mermaid 要求它独占一行');
  if (/TODO|待补|待定|<!--|XXX/i.test(src)) issues.push('仍有占位符/TODO');
  if (d.needState) {
    if (!/\[\*\]/.test(src)) issues.push('缺初态/终态 [*]');
    if (!/-->/.test(src)) issues.push('没有任何迁移边');
    const states = new Set((src.match(/^\s*\w[\w-]*\s*(?=-->)/gm) || []).map((s) => s.trim()));
    if (states.size < 2) issues.push('状态少于 2 个');
    // stateDiagram 的边标签里再出现冒号会直接解析失败（如 service.js:23）
    const badEdge = src
      .split('\n')
      .filter((l) => l.includes('-->') && !l.trim().startsWith('%%'))
      .filter((l) => (l.match(/:/g) || []).length > 1);
    if (badEdge.length) issues.push(`边标签含多余冒号（会把 file:line 写进标签）→ ${badEdge[0].trim().slice(0, 50)}`);
  }
  if (d.needDecision) {
    if (!/\{|\?/.test(src)) warn(d.label, '没看到判定节点（流程可能没写分支）');
    if (!/(异常|失败|错误|error|fail|reject)/i.test(src)) warn(d.label, '没看到异常/失败分支');
  }
  issues.length ? fail(d.label, issues.join('；')) : ok(d.label, `${kindHit} · ${body.split('\n').length} 行`);
}

// 3. 架构文档
const mdPath = path.join(DIR, 'architecture.md');
const md = await read(mdPath);

// 图例绑定可追溯：%% @bind 里写的接口，要么在证据包里有，要么架构文档里提过
{
  const bindApis = new Set();
  for (const f of ['program-flowchart.mmd', 'state-transition.mmd', 'user-flow.mmd']) {
    const src = (await read(path.join(DIR, f))) || '';
    for (const m of src.matchAll(/%%\s*@bind\s+[\w.:-]+\s+(.+)$/gm)) {
      for (const kv of m[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) {
        if (kv[1] === 'api' && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\//i.test(kv[2].trim())) bindApis.add(kv[2].trim());
      }
    }
  }
  if (bindApis.size) {
    let routes = [];
    const evid = await read(path.join(DIR, 'evidence', 'evidence.json'));
    if (evid) {
      try {
        routes = (JSON.parse(evid).routes || []).map((r) => `${r.method} ${r.path}`);
      } catch {}
    }
    const text = md || '';
    const missing = [...bindApis].filter((a) => {
      if (routes.includes(a)) return false;
      const p = a.split(/\s+/)[1] || a;
      return !text.includes(p) && !text.includes(p.replace(/:[^/]+/g, ''));
    });
    if (missing.length) warn('图例绑定', `以下接口在证据包与架构文档里都找不到：${missing.join('、')}`);
    else ok('图例绑定', `${bindApis.size} 条接口均可追溯`);

    // 关键函数同样要能对上：证据包里没有这个函数名就是编造
    const funcNames = new Set();
    for (const f of ['program-flowchart.mmd', 'state-transition.mmd', 'user-flow.mmd']) {
      const src = (await read(path.join(DIR, f))) || '';
      for (const m of src.matchAll(/%%\s*@bind\s+[\w.:-]+\s+(.+)$/gm)) {
        for (const kv of m[1].matchAll(/func\s*=\s*"([^"]*)"/g)) funcNames.add(kv[1].split('@')[0].trim());
      }
    }
    if (funcNames.size && evid) {
      let handlers = [];
      try {
        handlers = (JSON.parse(evid).handlers || []).map((h) => h.name);
      } catch {}
      const ghost = [...funcNames].filter((n) => !handlers.includes(n));
      if (ghost.length) warn('关键函数', `证据包里找不到这些函数：${ghost.join('、')}`);
      else ok('关键函数', `${funcNames.size} 个函数均可追溯`);
    }
  }
}
if (!md) {
  fail('架构文档', 'architecture.md 缺失');
} else {
  const issues = [];
  if (/TODO|待补|待定|<!--/i.test(md)) issues.push('仍有占位符');
  const heads = Array.from(md.matchAll(/^#{1,3}\s*(.+)$/gm)).map((m) => m[1].trim());
  const SECTIONS = ['概览', '上下文', '组件', '关键流程', '数据模型', '接口', '状态', '失败', '风险'];
  const hit = SECTIONS.filter((k) => heads.some((h) => h.includes(k)));
  if (!heads.some((h) => h.includes('架构'))) issues.push('缺"架构"主标题');
  if (hit.length < 6) issues.push(`必备小节不足（命中 ${hit.length}/9：${hit.join('、') || '无'}）`);
  if (kind === 'product' && !heads.some((h) => h.includes('功能清单'))) issues.push('产品级缺"功能清单"一节');
  if (md.length < 800) issues.push(`正文过短（${md.length} 字符）`);
  if (issues.length) fail('架构文档', issues.join('；'));
  else if (hit.length < 9) warn('架构文档', `小节命中 ${hit.length}/9：${hit.join('、')}`);
  else ok('架构文档', `${heads.length} 个小节 · ${md.length} 字符`);
}

// 4. 产品完整性
if (kind === 'product') {
  const kids = await dirsOf(path.join(DIR, 'features'));
  if (!kids.length) {
    fail('功能下钻', '产品级至少要有一个 features/<slug>/ 功能目录');
  } else {
    ok('功能下钻', `${kids.length} 个功能：${kids.join('、')}`);
    const orphans = [];
    for (const k of kids) {
      const childSpec = await read(path.join(DIR, 'features', k, 'spec.json'));
      if (!childSpec) {
        warn(`功能 ${k}`, '缺 spec.json（用 scaffold --parent 建）');
        continue;
      }
      try {
        const cs = JSON.parse(childSpec);
        if (cs.parent && cs.parent !== (spec.slug || spec.feature)) orphans.push(`${k}(parent=${cs.parent})`);
      } catch {
        warn(`功能 ${k}`, 'spec.json 不是合法 JSON');
      }
    }
    if (orphans.length) warn('功能归属', `parent 与产品 slug 不一致：${orphans.join('、')}`);
  }
}

// 输出
const color = (l) => (l === 'PASS' ? '\x1b[32m' : l === 'WARN' ? '\x1b[33m' : '\x1b[31m');
console.log(`\n体检：${DIR}  （${kind}）\n`);
for (const r of results) console.log(`  ${color(r.level)}${r.level}\x1b[0m  ${r.name.padEnd(16, ' ')} ${r.msg}`);
const fails = results.filter((r) => r.level === 'FAIL').length;
const warns = results.filter((r) => r.level === 'WARN').length;
console.log(`\n${fails ? '✘' : '✔'} 失败 ${fails} · 警告 ${warns}\n`);
process.exit(fails ? 1 : 0);
