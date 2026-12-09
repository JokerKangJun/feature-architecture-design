#!/usr/bin/env node
/**
 * 产物体检：结构、语法关键字、占位符、必备小节、产品完整性。
 * 只做离线可判定的检查；真正的渲染校验在浏览器里跑（渲染失败会红字）。
 *
 * 用法：node validate.mjs --dir docs/spec-arch/<slug>         # 功能或产品均可
 *       node validate.mjs --dir ... --strict                  # 缺 @note 也从 WARN 升为 FAIL（交付门禁）
 * 退出码：0 = 通过（可能有警告）；1 = 有硬伤
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { shapeIndex, bindGaps } from './lib-shapes.mjs';

function parseArgs(argv) {
  const out = { dir: '', root: '', strict: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dir') out.dir = argv[++i];
    if (argv[i] === '--root') out.root = argv[++i];
    if (argv[i] === '--strict') out.strict = true;
  }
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
    // 版本号：没有它，同一功能出到第三版也分不清哪版是哪版
    if (!spec.version) fail('版本号', 'spec.json 缺 version（用 node version.mjs --dir <产物> --note "改了什么" 打一版）');
    else if (!/^\d{8}-\d{6}$/.test(String(spec.version))) fail('版本号', `version 应为 年月日-时分秒（如 20261204-211724），当前是 ${spec.version}`);
    else {
      const revs = Array.isArray(spec.revisions) ? spec.revisions.length : 0;
      ok('版本号', `${spec.version}${revs > 1 ? ` · 已出 ${revs} 版` : ''}`);
    }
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

// 0. 形状绑定与说明门禁：图里每一个形状都必须交代清楚它背后是什么、自己在流程里做什么
//    @bind 在反推里是硬性要求；@note 是抽屉解释的来源，所有产物都应有，缺了先警告再交付前补齐。
{
  const DIAGRAMS = ['program-flowchart.mmd', 'state-transition.mmd', 'user-flow.mmd'];
  let totalShapes = 0;
  const unbound = [];
  const partial = [];
  const dangling = [];
  const missingNotes = [];
  const danglingNotes = [];
  const duplicateNotes = [];
  const conflicts = [];
  const duplicateAliases = [];
  for (const f of DIAGRAMS) {
    const src = await read(path.join(DIR, f));
    if (!src) continue;
    const idx = shapeIndex(src);
    const tag = f.replace('.mmd', '');
    totalShapes += idx.nodes.size;
    for (const [id, n] of idx.nodes) {
      const gaps = bindGaps(n.binds);
      if (gaps.length) {
        if (gaps[0] === '没有任何 @bind') unbound.push(`${tag}.${id}`);
        else partial.push(`${tag}.${id}（${gaps.join('/')}）`);
      }
      if (!n.note) missingNotes.push(`${tag}.${id}`);
    }
    for (const d of idx.dangling) dangling.push(`${tag}.${d}`);
    for (const d of idx.danglingNotes) danglingNotes.push(`${tag}.${d}`);
    for (const d of idx.duplicateNotes) duplicateNotes.push(`${tag}.${d.id}`);
    for (const d of idx.conflicts) conflicts.push(`${tag}.${d.id}（${d.first} / ${d.second}）`);
    for (const d of idx.duplicateAliases) duplicateAliases.push(`${tag}.${d.id}（${d.first} / ${d.second}）`);
  }
  // 反推有代码可回指，必须绑；正推代码还没写，绑不出来是正常的，不拦
  const needBind = ['reverse', 'both'].includes(String(spec?.mode || 'forward'));
  if (!totalShapes) {
    warn('形状绑定', '没找到任何形状节点（图可能没画）');
  } else if (!needBind) {
    const filled = unbound.length + partial.length;
    ok('形状绑定', `正推产物（代码未落地），绑定不作强制${filled ? `；已绑 ${totalShapes - filled}/${totalShapes}` : ''}`);
  } else if (unbound.length || partial.length) {
    const head = [
      `${unbound.length + partial.length}/${totalShapes} 个形状没交代`,
      `未绑 ${unbound.length} 个：${unbound.slice(0, 8).join('、')}${unbound.length > 8 ? ` 等` : ''}`,
      partial.length ? `绑了但不全 ${partial.length} 个：${partial.slice(0, 6).join('、')}` : '',
      '每个形状都要写 %% @bind <id> api="..." table="..." stack="..." func="函数 @ 文件:行"；纯展示节点写 %% @bind <id> none="原因"',
    ].filter(Boolean);
    fail('形状绑定', head.join('；'));
  } else {
    ok('形状绑定', `${totalShapes} 个形状全部交代清楚`);
  }
  if (dangling.length) fail('形状绑定', `@bind 指向图里没有的形状：${[...new Set(dangling)].join('、')}`);
  if (missingNotes.length) {
    const msg = `${missingNotes.length}/${totalShapes} 个形状缺 @note，抽屉会少了“这一步做什么”：${missingNotes.slice(0, 10).join('、')}${missingNotes.length > 10 ? ' 等' : ''}`;
    warn('形状说明', msg); // --strict 在输出段统一把所有 WARN 升为 FAIL
  } else if (totalShapes) {
    ok('形状说明', `${totalShapes} 个形状都有 @note`);
  }
  if (danglingNotes.length) fail('形状说明', `@note 指向图里没有的形状：${[...new Set(danglingNotes)].join('、')}`);
  if (duplicateNotes.length) fail('形状说明', `同一形状写了多条 @note，抽屉只会保留最后一条：${[...new Set(duplicateNotes)].join('、')}`);
  if (conflicts.length) fail('节点命名', `同一个 id 被赋予了不同标签，抽屉会串台：${conflicts.join('、')}`);
  if (duplicateAliases.length) fail('节点命名', `stateDiagram 里同一个状态 id 重复声明，mermaid 会合并成跨分组节点：${duplicateAliases.join('、')}`);
}

// 图例绑定可追溯：接口要能在证据包/架构文档/源码里找到；函数要能按 file:line 真读出这个名字
{
  // 证据包里的 root 就是源码根，用它把仓库相对路径解析成真实文件
  let ROOT = args.root ? path.resolve(args.root) : '';
  const evidRaw = await read(path.join(DIR, 'evidence', 'evidence.json'));
  let evid = null;
  try { evid = evidRaw ? JSON.parse(evidRaw) : null; } catch {}
  if (!ROOT && evid?.root) ROOT = path.resolve(evid.root);
  if (!ROOT) ROOT = process.cwd(); // 没有证据包（比如产品级目录）时按当前目录解析

  const fileCache = new Map();
  const readSrc = async (rel) => {
    if (!ROOT) return null;
    if (fileCache.has(rel)) return fileCache.get(rel);
    let v = await read(path.resolve(ROOT, rel));
    if (v == null) v = await read(path.resolve(process.cwd(), rel));
    fileCache.set(rel, v);
    return v;
  };
  // 每个 func 绑定：文件名、行号、函数名都要对得上
  const funcGhost = [];
  const funcOk = [];
  const funcNoFile = [];
  const apiInFile = new Set();
  for (const f of ['program-flowchart.mmd', 'state-transition.mmd', 'user-flow.mmd']) {
    const src = (await read(path.join(DIR, f))) || '';
    for (const m of src.matchAll(/%%\s*@bind\s+[\w.:-]+\s+(.+)$/gm)) {
      const attrs = {};
      for (const kv of m[1].matchAll(/(api|table|stack|func|none)\s*=\s*"([^"]*)"/g)) attrs[kv[1]] = kv[2];
      if (!attrs.func) continue;
      const [name, loc] = attrs.func.split(' @ ').map((x) => (x || '').trim());
      if (!name || !loc) { funcGhost.push(`${attrs.func}（格式应为 函数名 @ 文件:行）`); continue; }
      const idx = loc.lastIndexOf(':');
      const rel = loc.slice(0, idx);
      const ln = Number(loc.slice(idx + 1));
      const text = await readSrc(rel);
      if (text == null) { funcNoFile.push(rel); continue; }
      // 源码里写的是 function create(...)，绑定里可能写成 create()，比对前先去括号
      const bare = name.replace(/\([^)]*\)$/, '').trim();
      const hit = text.split('\n').slice(Math.max(0, ln - 3), ln + 2).join('\n');
      if (!hit.includes(bare)) funcGhost.push(`${name} @ ${rel}:${ln}`);
      else funcOk.push(bare);
      if (attrs.api) apiInFile.add(`${attrs.api}\t${rel}`);
    }
  }
  if (funcOk.length) ok('关键函数', `${new Set(funcOk).size} 个函数按 file:line 在源码里核实通过`);
  if (funcNoFile.length) warn('关键函数', `这些文件按证据包 root 找不到：${[...new Set(funcNoFile)].slice(0, 5).join('、')}`);
  if (funcGhost.length) fail('关键函数', `这些位置的源码里没有该函数（写错了或已改行）：${funcGhost.slice(0, 8).join('、')}`);

  // 接口：证据包路由 → 架构文档 → 该形状自己的函数所在文件，三处任一命中即可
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
    const inFile = new Map();
    for (const pair of apiInFile) {
      const [api, rel] = pair.split('\t');
      const body = await readSrc(rel);
      if (body && body.includes((api.split(/\s+/)[1] || '').replace(/:[^/]+/g, ''))) inFile.set(api, rel);
    }
    const missing = [...bindApis].filter((a) => {
      if (routes.includes(a)) return false;
      if (inFile.has(a)) return false;
      const p = a.split(/\s+/)[1] || a;
      return !text.includes(p) && !text.includes(p.replace(/:[^/]+/g, ''));
    });
    const viaSrc = [...bindApis].filter((a) => inFile.has(a)).length;
    if (missing.length) warn('图例绑定', `以下接口在证据包与架构文档里都找不到：${missing.join('、')}`);
    else ok('图例绑定', `${bindApis.size} 条接口均可追溯${viaSrc ? `（其中 ${viaSrc} 条按源码文件核对）` : ''}`);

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

// --strict：交付门禁。所有 WARN 一律升为 FAIL（含缺 @note、反幻觉接口找不到、
// 图小节不足等），不再只 gate @note 一项，避免"核心项压根没进门禁"的两张皮。
if (args.strict) {
  for (const r of results) {
    if (r.level === 'WARN') {
      r.level = 'FAIL';
      if (!/（--strict/.test(r.msg)) r.msg += '（--strict：警告升为硬伤）';
    }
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
