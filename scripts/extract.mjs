#!/usr/bin/env node
/**
 * 反推取证器：把代码里"能证实的事实"抽出来，供上层写图与架构文档时引用。
 * 它只做确定性提取，不做语义猜测；猜测留给模型，但必须标在 assumptions 里。
 *
 * 用法：
 *   node extract.mjs --root <代码根> --out <产物目录> [--max-files 4000] [--max-bytes 2000000]
 *
 * 产出：
 *   <out>/evidence/evidence.json   结构化事实
 *   <out>/evidence/evidence.md     人读版，按 file:line 列证据
 */

import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const out = { root: '.', out: '', maxFiles: 4000, maxBytes: 2000000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') out.root = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--max-files') out.maxFiles = Number(argv[++i]);
    else if (a === '--max-bytes') out.maxBytes = Number(argv[++i]);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!args.out) {
  console.error('缺少 --out。示例：node extract.mjs --root . --out docs/spec-arch/user-login');
  process.exit(1);
}

const ROOT = path.resolve(args.root);
const OUT = path.resolve(args.out);
const SKIP_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit',
  'coverage', 'vendor', '.venv', 'venv', '__pycache__', 'target', 'Pods', '.idea', '.vscode',
  '.cache', '.turbo', 'tmp', 'temp', 'logs',
]);
const CODE_EXT = new Set([
  '.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.vue', '.svelte',
  '.py', '.go', '.java', '.kt', '.rs', '.php', '.rb', '.cs', '.swift', '.scala', '.sql',
]);

const stats = { files: 0, bytes: 0, languages: {}, skipped: 0 };
const files = [];

async function walk(dir) {
  if (files.length >= args.maxFiles) return;
  let entries = [];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (files.length >= args.maxFiles) return;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
      await walk(p);
    } else if (e.isFile()) {
      const ext = path.extname(e.name).toLowerCase();
      if (!CODE_EXT.has(ext)) continue;
      let st;
      try {
        st = await fs.stat(p);
      } catch {
        continue;
      }
      if (st.size > args.maxBytes) {
        stats.skipped++;
        continue;
      }
      files.push({ path: p, ext, size: st.size });
      stats.files++;
      stats.bytes += st.size;
      stats.languages[ext] = (stats.languages[ext] || 0) + 1;
    }
  }
}

await walk(ROOT);

const rel = (p) => path.relative(ROOT, p) || path.basename(p);

const ROUTES = [
  { re: /\b(?:app|router|server|fastify)\.(get|post|put|patch|delete|all|use)\(\s*['"`]([^'"`\s]+)['"`]/g, method: 1, p: 2 },
  { re: /@(Get|Post|Put|Patch|Delete)\(\s*['"`]?([^'"`)\s]*)/g, method: 1, p: 2 },
  { re: /@(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g, method: 1, p: 2 },
  { re: /\bpath\(\s*['"]([^'"]+)['"]/g, method: null, p: 1 },
  { re: /\b(?:HandleFunc|Handle)\(\s*"([^"]+)"/g, method: null, p: 1 },
  { re: /@(RequestMapping|GetMapping|PostMapping|PutMapping|DeleteMapping)\(\s*(?:value\s*=\s*)?"([^"]*)"/g, method: 1, p: 2 },
];

const STATE_ENUM = [
  { re: /enum\s+(\w*(?:Status|State|Stage|Phase)\w*)[^{]*\{([^}]{0,800})\}/g, name: 1, body: 2 },
  { re: /(?:const|let|var)\s+(\w*(?:STATUS|STATE|STAGE|PHASE)\w*)\s*=\s*\{([^}]{0,800})\}/g, name: 1, body: 2 },
  { re: /type\s+(\w*(?:Status|State|Stage)\w*)\s*=\s*([^;\n]{2,400})/g, name: 1, body: 2 },
  { re: /class\s+(\w*(?:Status|State|Stage)\w*)\s*\([^)]*Enum[^)]*\)\s*:?\s*\n((?:[ \t]+\w+\s*=\s*.+\n?){1,40})/g, name: 1, body: 2 },
  { re: /type\s+(\w*(?:Status|State)\w*)\s+(?:string|int|int32|int64)\b/g, name: 1, body: null },
];

const TRANSITION = [
  /\b\w+\.(?:status|state|stage|phase)\s*=(?!=)\s*[^;\n]{1,80}/g,
  /\b(?:setStatus|setState|transitionTo|changeState|updateStatus|markAs|moveTo)\([^)\n]{0,80}\)/g,
  /\bself\.(?:status|state|stage)\s*=\s*[^\n]{1,80}/g,
  /->(?:status|state)\s*=\s*[^;\n]{1,80}/g,
];

const FUNC = [
  /\bfunction\s+(\w{2,60})\s*\(/g,
  /\b(?:const|let)\s+(\w{2,60})\s*=\s*(?:async\s*)?\([^)]*\)\s*=>/g,
  /^\s*def\s+(\w{2,60})\s*\(/gm,
  /^\s*func\s+(?:\([^)]*\)\s*)?(\w{2,60})\s*\(/gm,
  /^\s*(?:public|private|protected)\s+(?:[\w<>\[\]]+\s+)?(\w{2,60})\s*\(/gm,
];

const TEST = [/\b(?:describe|it|test|specify)\(\s*['"`]([^'"`]{3,140})['"`]/g];

const COMMENT = /(?:\/\/|#|\*)\s*([^\n]{0,160})/g;
const COMMENT_KEYS = ['状态', '流转', '流程', '步骤', '校验', '失败', '重试', '超时', '并发', '幂等', '权限', 'state', 'status', 'transition', 'flow', 'step', 'retry', 'timeout', 'fallback'];

const routes = [];
const stateEnums = [];
const transitions = [];
const funcs = [];
const tests = [];
const comments = [];
const statusLiteralCount = new Map();
const statusLiteralSample = new Map();

function push(list, item, cap = 400) {
  if (list.length < cap) list.push(item);
}

function lineOf(text, index) {
  let n = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

for (const f of files) {
  let text;
  try {
    text = await fs.readFile(f.path, 'utf8');
  } catch {
    continue;
  }
  const file = rel(f.path);
  const lines = text.split('\n');

  for (const r of ROUTES) {
    r.re.lastIndex = 0;
    let m;
    while ((m = r.re.exec(text))) {
      const p = r.p === 1 ? m[1] : m[2];
      const method = r.method ? m[r.method].toUpperCase() : 'ANY';
      if (!p || p.length > 120) continue;
      push(routes, { path: p, method, file, line: lineOf(text, m.index) }, 600);
    }
  }

  for (const s of STATE_ENUM) {
    s.re.lastIndex = 0;
    let m;
    while ((m = s.re.exec(text))) {
      const name = m[1];
      const body = s.body ? m[s.body] || '' : '';
      const members = body
        ? Array.from(new Set((body.match(/\b[A-Z][A-Z0-9_]{1,40}\b|\b[a-z][a-zA-Z0-9]{2,30}(?=\s*[=,])/g) || []).map((x) => x.trim()))).slice(0, 30)
        : [];
      push(stateEnums, { name, members, file, line: lineOf(text, m.index) }, 200);
    }
  }

  for (const re of TRANSITION) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      const expr = m[0].trim().slice(0, 140);
      // 过滤 HTTP 状态码赋值（this.status = 400），那不是业务流程状态
      if (/\.(?:status|state|stage|phase)\s*=\s*\d{3}\b/.test(expr)) continue;
      const target = (expr.match(/=\s*(?:[\w$]+\.)*([A-Za-z_][\w]*)\s*;?$/) || [])[1] || '';
      push(transitions, { expr, target, file, line: lineOf(text, m.index) }, 600);
    }
  }

  for (const re of FUNC) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      push(funcs, { name: m[1], file, line: lineOf(text, m.index) }, 800);
    }
  }

  for (const re of TEST) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      push(tests, { name: m[1], file, line: lineOf(text, m.index) }, 400);
    }
  }

  // 状态字面量：status === 'PAID' / state: 'pending'
  const litRe = /\b(?:status|state|stage|phase)\s*(?:===|==|!==|!=|=|:)\s*['"]([A-Za-z_][\w-]{0,30})['"]/g;
  let lm;
  while ((lm = litRe.exec(text))) {
    const v = lm[1];
    statusLiteralCount.set(v, (statusLiteralCount.get(v) || 0) + 1);
    if (!statusLiteralSample.has(v)) statusLiteralSample.set(v, `${file}:${lineOf(text, lm.index)}`);
  }

  // 关键注释
  let cm;
  COMMENT.lastIndex = 0;
  while ((cm = COMMENT.exec(text))) {
    const t = cm[1].trim();
    if (t.length < 6) continue;
    const low = t.toLowerCase();
    if (!COMMENT_KEYS.some((k) => low.includes(k.toLowerCase()))) continue;
    push(comments, { text: t.slice(0, 160), file, line: lineOf(text, cm.index) }, 200);
  }
}

// 入口点
const entrypoints = [];
const probe = async (p, note) => {
  try {
    const st = await fs.stat(path.join(ROOT, p));
    if (st.isFile()) entrypoints.push({ path: p, note });
  } catch {}
};
try {
  const pkg = JSON.parse(await fs.readFile(path.join(ROOT, 'package.json'), 'utf8'));
  if (pkg.main) entrypoints.push({ path: pkg.main, note: 'package.json main' });
  for (const [k, v] of Object.entries(pkg.scripts || {})) {
    if (['dev', 'start', 'build', 'test'].includes(k)) entrypoints.push({ path: String(v).slice(0, 120), note: `npm run ${k}` });
  }
} catch {}
for (const p of ['index.js', 'index.ts', 'src/index.ts', 'src/main.ts', 'src/app.ts', 'app.js', 'server.js', 'main.py', 'app.py', 'manage.py', 'main.go', 'cmd/main.go', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml']) {
  await probe(p, '常见入口/部署文件');
}

// 功能线索：按路由首段与测试名归组
const hintMap = new Map();
const addHint = (key, sample) => {
  if (!key) return;
  const cur = hintMap.get(key) || { hint: key, count: 0, samples: [] };
  cur.count++;
  if (cur.samples.length < 4) cur.samples.push(sample);
  hintMap.set(key, cur);
};
const NOISE_SEG = new Set(['api', 'v1', 'v2', 'v3', 'rest', 'internal', 'public', 'admin', 'web', 'app']);
for (const r of routes) {
  const segs = r.path.split('/').filter(Boolean);
  const seg = segs.find((s) => !NOISE_SEG.has(s.toLowerCase()));
  if (seg) addHint(seg, `${r.method} ${r.path} @ ${r.file}:${r.line}`);
}
for (const t of tests) {
  const head = t.name.split(/[\s，,。:：]/)[0].slice(0, 14);
  if (head && head.length >= 2) addHint(head, `${t.name} @ ${t.file}:${t.line}`);
}

const statusLiterals = Array.from(statusLiteralCount.entries())
  .map(([value, count]) => ({ value, count, sample: statusLiteralSample.get(value) }))
  .sort((a, b) => b.count - a.count)
  .slice(0, 200);

// 落在当前目录之下就记相对路径，避免把本机绝对路径写进可公开的产物
const rootLabel = (() => {
  const rel = path.relative(process.cwd(), ROOT);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : ROOT;
})();

const result = {
  root: rootLabel,
  generatedAt: new Date().toISOString(),
  stats,
  entrypoints: entrypoints.slice(0, 30),
  routes,
  stateEnums,
  stateCandidates: Array.from(new Set([...stateEnums.flatMap((s) => s.members), ...statusLiterals.map((s) => s.value)])).slice(0, 120),
  transitions,
  statusLiterals,
  handlers: funcs,
  tests,
  comments,
  featureHints: Array.from(hintMap.values()).sort((a, b) => b.count - a.count).slice(0, 60),
  limits: { maxFiles: args.maxFiles, maxBytes: args.maxBytes, truncated: files.length >= args.maxFiles },
};

await fs.mkdir(path.join(OUT, 'evidence'), { recursive: true });
await fs.writeFile(path.join(OUT, 'evidence', 'evidence.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');

const b = (s) => `- \`${s}\``;
const md = [];
md.push(`# 反推证据包`);
md.push('');
md.push(`- 代码根：\`${rootLabel}\``);
md.push(`- 生成时间：${result.generatedAt}`);
md.push(`- 扫描：${stats.files} 个文件 / ${(stats.bytes / 1024).toFixed(0)} KB / 跳过超限 ${stats.skipped}`);
md.push(`- 语言分布：${Object.entries(stats.languages).map(([k, v]) => `${k}:${v}`).join('，') || '—'}`);
if (result.limits.truncated) md.push(`- ⚠️ 已达文件上限 ${args.maxFiles}，结论可能不完整`);
md.push('');
md.push(`## 1. 入口与部署`);
md.push(result.entrypoints.length ? result.entrypoints.map((e) => `- \`${e.path}\` — ${e.note}`).join('\n') : '- 未识别到');
md.push('');
md.push(`## 2. 接口/路由（${routes.length}）`);
md.push(routes.slice(0, 120).map((r) => `- \`${r.file}:${r.line}\` ${r.method} ${r.path}`).join('\n') || '- 未识别到');
md.push('');
md.push(`## 3. 状态枚举（${stateEnums.length}）`);
md.push(
  stateEnums.slice(0, 60).map((s) => `- \`${s.file}:${s.line}\` ${s.name}${s.members.length ? ' → ' + s.members.join(' | ') : ''}`).join('\n') ||
    '- 未识别到显式枚举'
);
md.push('');
md.push(`## 4. 状态字面量（按出现次数）`);
md.push(statusLiterals.slice(0, 60).map((s) => `- \`${s.value}\` ×${s.count}（首现 ${s.sample}）`).join('\n') || '- 未识别到');
md.push('');
md.push(`## 5. 状态迁移写入点（${transitions.length}）`);
md.push(transitions.slice(0, 100).map((t) => `- \`${t.file}:${t.line}\` ${t.expr}${t.target ? `（写入 → ${t.target}）` : ''}`).join('\n') || '- 未识别到');
md.push('');
md.push(`## 6. 关键注释（${comments.length}）`);
md.push(comments.slice(0, 60).map((c) => `- \`${c.file}:${c.line}\` ${c.text}`).join('\n') || '- 未识别到');
md.push('');
md.push(`## 7. 测试用例（${tests.length}）`);
md.push(tests.slice(0, 80).map((t) => `- \`${t.file}:${t.line}\` ${t.name}`).join('\n') || '- 未识别到');
md.push('');
md.push(`## 8. 功能线索（按路由首段 / 测试名归组）`);
md.push(result.featureHints.slice(0, 30).map((h) => `- **${h.hint}** ×${h.count}\n${h.samples.map((s) => `  - \`${s}\``).join('\n')}`).join('\n') || '- 未识别到');
md.push('');
md.push(`> 使用规则：图上每个节点/每条边若来自代码，必须能回指到本文某个 \`file:line\`；指不到的写进 assumptions，不许当事实。`);

await fs.writeFile(path.join(OUT, 'evidence', 'evidence.md'), md.join('\n') + '\n', 'utf8');

console.log(`✔ 证据包已生成`);
console.log(`  ${path.join(OUT, 'evidence', 'evidence.json')}`);
console.log(`  ${path.join(OUT, 'evidence', 'evidence.md')}`);
console.log(`  路由 ${routes.length} · 状态枚举 ${stateEnums.length} · 迁移点 ${transitions.length} · 测试 ${tests.length} · 注释 ${comments.length}`);
