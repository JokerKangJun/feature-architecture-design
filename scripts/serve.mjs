#!/usr/bin/env node
/**
 * 本地规格-架构渲染网关（产品 / 功能两层）
 *
 * 用法：
 *   node serve.mjs --dir <产物根目录> [--port 0] [--host 0.0.0.0] [--open]
 *
 * 路由：
 *   /                                          产物索引（产品 → 功能）
 *   /?class=program-flowchart&feature=<rel>                   该节点全量（四件套一页）
 *   /?class=program-flowchart&feature=<rel>
 *   /?class=state-transition-diagram&feature=<rel>
 *   /?class=architecture&feature=<rel>
 *   /?class=user-flow&feature=<rel>
 *   /?class=<class>&feature=<f>&parent=<p>      等价于 feature=<p>/features/<f>
 *   /api/index.json
 *
 * 零运行时依赖，图与文档全部本地渲染（assets/mermaid.min.js、assets/marked.umd.js）。
 */

import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { createHash } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.resolve(__dirname, '..', 'assets');

const CLASSES = [
  { id: 'program-flowchart', label: '程序流程图', file: 'program-flowchart.mmd', kind: 'diagram' },
  { id: 'state-transition-diagram', label: '状态流转图', file: 'state-transition.mmd', kind: 'diagram' },
  { id: 'user-flow', label: '用户交互流转图', file: 'user-flow.mmd', kind: 'diagram' },
  { id: 'architecture', label: '技术架构设计', file: 'architecture.md', kind: 'doc' },
];
const CLASS_IDS = new Set(CLASSES.map((c) => c.id));

function parseArgs(argv) {
  const out = { dirs: [], port: null, host: '0.0.0.0', open: false, force: false, killOld: false, ephemeral: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dir') out.dirs.push(argv[++i]);
    else if (a === '--roots') out.dirs.push(...String(argv[++i] || '').split(',').map((s) => s.trim()).filter(Boolean));
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--host') out.host = argv[++i];
    else if (a === '--open') out.open = true;
    else if (a === '--force') out.force = true;
    else if (a === '--kill-old') out.killOld = true;
    else if (a === '--ephemeral') out.ephemeral = true;
    else if (a === '--help' || a === '-h') {
      console.log(`node serve.mjs --dir <产物根目录> [--dir <另一个根> ...] [选项]

  一个进程、一个端口就能挂多个产物根，索引页把它们全列出来。

  --dir <路径>   产物根目录，可重复；第一个是默认根
  --roots <a,b>  同上，逗号分隔
  --port <N>     指定端口；--port 0 表示纯随机（自检用）
                 不传则默认复用上次的端口，端口还活着就沿用，不新起进程
  --host <IP>    默认 0.0.0.0，局域网内可直接访问；只本机用 127.0.0.1
  --open         启动后用浏览器打开
  --force        忽略已在运行的实例，强制新起一个
  --kill-old     先关掉同目录的旧实例，再接管它的端口
  --ephemeral    不读写端口记录（临时/自检场景）
  --no-adopt     不自动带上以前记录过的其它产物根`);
      process.exit(0);
    } else if (a === '--no-adopt') out.noAdopt = true;
  }
  out.dirs = out.dirs.map((d) => path.resolve(d));
  if (!out.dirs.length) out.dirs.push(process.cwd());
  return out;
}

const args = parseArgs(process.argv.slice(2));
const ROOT = args.dirs[0];

const rootKeyOf = (dir) => createHash('sha1').update(dir).digest('hex').slice(0, 8);

/** 本进程挂载的全部产物根：key -> dir，第一个是默认根 */
const ROOTS = new Map();
function registerRoot(dir) {
  if (!dir) return null;
  const abs = path.resolve(dir);
  const key = rootKeyOf(abs);
  if (!ROOTS.has(key)) ROOTS.set(key, abs);
  return key;
}
args.dirs.forEach(registerRoot);

/** 当前请求的根与页面链接后缀（渲染是同步的，请求间不会串） */
let ACTIVE_ROOT = ROOT;
let ACTIVE_QS = '';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function readJSON(p, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(p, 'utf8'));
  } catch {
    return fallback;
  }
}

async function fileExists(p) {
  try {
    const st = await fsp.stat(p);
    return st.isFile();
  } catch {
    return false;
  }
}

async function dirsOf(p) {
  try {
    const es = await fsp.readdir(p, { withFileTypes: true });
    return es
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'evidence')
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** 描述一个产物目录；没有任何产物也没有 manifest 时返回 null */
async function describe(dir, rel, parent) {
  const manifest = (await readJSON(path.join(dir, 'spec.json'), null)) || {};
  const present = {};
  for (const c of CLASSES) present[c.id] = await fileExists(path.join(dir, c.file));
  const any = Object.values(present).some(Boolean) || Boolean(manifest.title);
  if (!any) return null;

  let kind = 'feature';
  if (!parent) {
    if (manifest.kind === 'product') kind = 'product';
    else if (manifest.kind === 'feature') kind = 'feature';
    else if ((await dirsOf(path.join(dir, 'features'))).length > 0) kind = 'product';
  }

  return {
    rel,
    slug: manifest.slug || path.basename(dir),
    title: manifest.title || path.basename(dir),
    mode: manifest.mode || 'unknown',
    kind,
    parent: parent || null,
    updatedAt: manifest.updatedAt || '',
    version: manifest.version || '',
    revisions: Array.isArray(manifest.revisions) ? manifest.revisions : [],
    present,
    missing: CLASSES.filter((c) => !present[c.id]).map((c) => c.label),
    notApplicable: manifest.notApplicable || {},
    manifest,
  };
}

/** 全部节点：产品在前，其功能紧随其后 */
async function listNodes(root = ROOT) {
  const out = [];
  for (const name of await dirsOf(root)) {
    const dir = path.join(root, name);
    const node = await describe(dir, name, null);
    if (!node) continue;
    out.push(node);
    if (node.kind === 'product') {
      const kids = [];
      for (const sub of await dirsOf(path.join(dir, 'features'))) {
        const child = await describe(path.join(dir, 'features', sub), `${name}/features/${sub}`, name);
        if (child) {
          child.slug = sub;
          kids.push(child);
          out.push(child);
        }
      }
      node.children = kids;
    }
  }
  return out;
}

/** slug + parent -> 相对路径；slug 里已带 / 时直接用 */
function resolveRel(slug, parent) {
  if (!slug) return '';
  let s = String(slug).trim().replace(/^\/+|\/+$/g, '');
  if (!s) return '';
  if (s.includes('/')) return s;
  const p = parent ? String(parent).trim().replace(/^\/+|\/+$/g, '') : '';
  return p ? `${p}/features/${s}` : s;
}

async function loadNode(rel, root = ROOT) {
  if (!rel) return null;
  const dir = path.resolve(root, rel);
  if (dir === root || !dir.startsWith(root + path.sep)) return null;
  const parent = /\/features\//.test(rel) ? rel.split('/features/')[0] : null;
  const node = await describe(dir, rel, parent);
  if (!node) return null;
  node.dir = dir;
  const artifacts = {};
  for (const c of CLASSES) {
    const p = path.join(dir, c.file);
    artifacts[c.id] = (await fileExists(p)) ? await fsp.readFile(p, 'utf8') : null;
  }
  node.artifacts = artifacts;
  node.evidence = await loadEvidence(dir);
  if (node.kind === 'product') node.children = (await listNodes(root)).filter((n) => n.parent === node.rel);
  return node;
}

/** 读同目录下的证据包，抽屉里用来列"本功能真实接口"，不给节点硬套 */
async function loadEvidence(dir) {
  try {
    const raw = await fsp.readFile(path.join(dir, 'evidence', 'evidence.json'), 'utf8');
    const j = JSON.parse(raw);
    return {
      routes: (j.routes || []).slice(0, 40).map((r) => ({ method: r.method || '', path: r.path || '', file: r.file || '', line: r.line || 0 })),
      stateEnums: (j.stateEnums || []).slice(0, 6).map((s) => ({ name: s.name || '', members: s.members || [], file: s.file || '', line: s.line || 0 })),
    };
  } catch {
    return null;
  }
}

/**
 * 解析图里的绑定注释：%% @bind <节点id> api="POST /orders" table="orders" stack="Express 4"
 * 一条可以有多个 api/table/stack，也允许拆成多条写同一个节点。
 */
function parseBindings(src) {
  const out = {};
  const lineRe = /^[ \t]*%%\s*@bind\s+([A-Za-z0-9_.:-]+)\s+(.+?)\s*$/gm;
  let m;
  while ((m = lineRe.exec(String(src || '')))) {
    const id = m[1];
    const slot = (out[id] = out[id] || {});
    const kvRe = /([A-Za-z_][\w-]*)\s*=\s*"([^"]*)"/g;
    let k;
    while ((k = kvRe.exec(m[2]))) {
      const key = k[1];
      const val = k[2].trim();
      if (!key || !val) continue;
      slot[key] = slot[key] || [];
      if (!slot[key].includes(val)) slot[key].push(val);
    }
  }
  return out;
}

/**
 * 解析步骤说明：%% @note <节点id> "这一步做什么、产出什么"
 * 说明是抽屉解释这一步职责的唯一来源；validate 会检查缺失、悬空与重复。
 */
function parseNotes(src) {
  const out = {};
  const re = /^[ \t]*%%\s*@note\s+([A-Za-z0-9_.:-]+)\s+(.+?)\s*$/gm;
  let m;
  while ((m = re.exec(String(src || '')))) {
    const text = m[2].replace(/^["'「]|["'」]$/g, '').trim();
    if (text) out[m[1]] = text;
  }
  return out;
}

function badgeMode(mode) {
  const map = {
    forward: ['正推', '#0b7a53', '#e6f6ee'],
    reverse: ['反推', '#8a4b00', '#fdf1e3'],
    both: ['正推+反推', '#4b3fa8', '#eeecfb'],
    unknown: ['未标注', '#5b6470', '#eef1f4'],
  };
  return map[mode] || map.unknown;
}

function chipsOf(node, cls, size) {
  return CLASSES.map((c) => {
    const present = Boolean(node.present[c.id]);
    const na = node.notApplicable && node.notApplicable[c.id];
    const suffix = present ? '' : na ? ' · 不适用' : ' · 缺';
    return `<a class="chip ${present ? 'on' : na ? 'na' : 'off'}" href="/?class=${cls || c.id}&feature=${encodeURIComponent(node.rel)}${ACTIVE_QS}">${esc(
      c.label
    )}${esc(suffix)}</a>`;
  }).join('');
}

function shortDir(p) {
  const parts = String(p).split('/').filter(Boolean);
  return parts.length <= 3 ? String(p) : '…/' + parts.slice(-3).join('/');
}

function withQs(qs, fn) {
  const old = ACTIVE_QS;
  ACTIVE_QS = qs;
  try {
    return fn();
  } finally {
    ACTIVE_QS = old;
  }
}

function cardsOf(nodes) {
  const products = nodes.filter((n) => n.kind === 'product');
  const standalone = nodes.filter((n) => n.kind === 'feature' && !n.parent);

  const productCards = products
    .map((p) => {
      const [text, color, bg] = badgeMode(p.mode);
      const kids = (p.children || [])
        .map(
          (c) => `<div class="sub-line"><a class="sub-name" href="/?class=program-flowchart&feature=${encodeURIComponent(c.rel)}${ACTIVE_QS}">${esc(
            c.title
          )}</a><span class="sub-slug mono dim">${esc(c.slug)}</span><div class="sub-chips">${chipsOf(c, null, 'sm')}</div></div>`
        )
        .join('');
      return `<article class="card">
        <div class="card-h">
          <a class="card-title" href="/?class=program-flowchart&feature=${encodeURIComponent(p.rel)}${ACTIVE_QS}">${esc(p.title)}</a>
          <span class="badge" style="color:${color};background:${bg}">产品 · ${text}</span>
        </div>
        <div class="card-sub">${esc(p.rel)}${p.updatedAt ? ' · ' + esc(p.updatedAt) : ''} · ${(p.children || []).length} 个功能</div>
        <div class="chips">${chipsOf(p, null)}</div>
        ${kids ? `<div class="subs">${kids}</div>` : ''}
      </article>`;
    })
    .join('');

  const featureCards = standalone
    .map((f) => {
      const [text, color, bg] = badgeMode(f.mode);
      return `<article class="card">
        <div class="card-h">
          <a class="card-title" href="/?class=program-flowchart&feature=${encodeURIComponent(f.rel)}${ACTIVE_QS}">${esc(f.title)}</a>
          <span class="badge" style="color:${color};background:${bg}">功能 · ${text}</span>
        </div>
        <div class="card-sub">${esc(f.rel)}${f.updatedAt ? ' · ' + esc(f.updatedAt) : ''}</div>
        <div class="chips">${chipsOf(f, null)}</div>
      </article>`;
    })
    .join('');

  return {
    products,
    standalone,
    html: `${products.length ? `<h3 class="sub-h">产品</h3>${productCards}` : ''}${
      standalone.length ? `<h3 class="sub-h">独立功能</h3>${featureCards}` : ''
    }`,
  };
}

function renderIndex(sections, port) {
  let totalP = 0;
  let totalF = 0;

  const blocks = sections
    .map((s) => {
      const qs = s.isDefault ? '' : `&root=${s.key}`;
      const { products, standalone, html } = withQs(qs, () => cardsOf(s.nodes));
      totalP += products.length;
      totalF += standalone.length;
      const empty = s.nodes.length ? '' : `<div class="empty">这个根还没有产物：<code>${esc(s.dir)}</code></div>`;
      return `<section class="root-sec">
        <div class="root-head">
          <span class="root-name">${esc(shortDir(s.dir))}</span>
          ${s.isDefault ? '<span class="badge" style="color:#0b7a53;background:#e6f6ee">默认根</span>' : ''}
          <span class="dim mono path">${esc(s.dir)}</span>
          <span class="spacer"></span>
          <span class="dim">${s.nodes.length} 个节点</span>
        </div>
        ${empty}${html}
      </section>`;
    })
    .join('');

  return pageShell({
    title: '规格 · 架构产物',
    body: `
    <header class="top">
      <div class="brand">规格 · 架构 <span class="dim">/ local</span></div>
      <div class="spacer"></div>
      <div class="dim">${sections.length} 个产物根 · ${totalP} 个产品 · ${totalF} 个独立功能 · 端口 ${port}</div>
    </header>
    <main class="wrap">
      ${blocks || `<div class="empty">还没有任何产物根。</div>`}
    </main>`,
  });
}

/** 有多个节点却没指定 feature 时的选择页 */
function renderPicker(nodes, cls, port) {
  const target = CLASSES.find((c) => c.id === cls);
  const rows = nodes
    .map((n) => {
      const pad = n.parent ? 'style="padding-left:26px"' : '';
      const tag = n.kind === 'product' ? '产品' : '功能';
      return `<div class="pick" ${pad}>
        <a href="/?class=${cls || 'program-flowchart'}&feature=${encodeURIComponent(n.rel)}${ACTIVE_QS}">${esc(n.title)}</a>
        <span class="dim mono">${esc(n.rel)}</span>
        <span class="dim">${tag}</span>
      </div>`;
    })
    .join('');
  return pageShell({
    title: '选一个产物',
    body: `
    <header class="top">
      <a class="brand" href="/">规格 · 架构 <span class="dim">/ local</span></a>
      <div class="spacer"></div>
      <div class="dim">端口 ${port}</div>
    </header>
    <main class="wrap">
      <h2 class="sec">要看哪一份${target ? '「' + esc(target.label) + '」' : ''}？</h2>
      <div class="dim" style="margin-bottom:14px">链接里缺 <code>feature</code> 参数。选一个，或者直接带上 <code>&amp;feature=&lt;rel&gt;</code>。</div>
      ${rows}
    </main>`,
  });
}

// ---------- 图例：形状即语义，随图自动裁剪 ----------

const SWATCH = {
  capsule: '<svg viewBox="0 0 38 18" width="38" height="18"><rect x="1" y="1" width="36" height="16" rx="8" fill="#fff" stroke="#4a4f55"/></svg>',
  diamond: '<svg viewBox="0 0 38 18" width="38" height="18"><path d="M19 1 L37 9 L19 17 L1 9 Z" fill="#fff" stroke="#4a4f55"/></svg>',
  rect: '<svg viewBox="0 0 38 18" width="38" height="18"><rect x="1" y="1" width="36" height="16" rx="2" fill="#fff" stroke="#4a4f55"/></svg>',
  state: '<svg viewBox="0 0 38 18" width="38" height="18"><rect x="1" y="1" width="36" height="16" rx="5" fill="#fff" stroke="#4a4f55"/></svg>',
  dot: '<svg viewBox="0 0 38 18" width="38" height="18"><circle cx="19" cy="9" r="5" fill="#4a4f55"/></svg>',
  final: '<svg viewBox="0 0 38 18" width="38" height="18"><circle cx="19" cy="9" r="6.5" fill="none" stroke="#4a4f55" stroke-width="1.4"/><circle cx="19" cy="9" r="3" fill="#4a4f55"/></svg>',
  note: '<svg viewBox="0 0 38 18" width="38" height="18"><rect x="1" y="2" width="36" height="14" rx="3" fill="#fdf6df" stroke="#d8c69a"/></svg>',
  group: '<svg viewBox="0 0 38 18" width="38" height="18"><rect x="1" y="1" width="36" height="16" rx="2" fill="none" stroke="#9aa1a8" stroke-dasharray="3 3"/></svg>',
  line: '<svg viewBox="0 0 38 18" width="38" height="18"><line x1="1" y1="9" x2="31" y2="9" stroke="#4a4f55"/><path d="M29 4.5 L36 9 L29 13.5" fill="none" stroke="#4a4f55"/></svg>',
  dashed: '<svg viewBox="0 0 38 18" width="38" height="18"><line x1="1" y1="9" x2="29" y2="9" stroke="#4a4f55" stroke-dasharray="3.5 3.5"/><path d="M27 4.5 L34 9 L27 13.5" fill="none" stroke="#4a4f55"/></svg>',
  bold: '<svg viewBox="0 0 38 18" width="38" height="18"><line x1="1" y1="9" x2="30" y2="9" stroke="#4a4f55" stroke-width="2.6"/><path d="M27 3.8 L36 9 L27 14.2" fill="none" stroke="#4a4f55" stroke-width="2.6"/></svg>',
};

/**
 * 按图里实际出现的形状裁剪图例：没画的东西不解释，画了没登记就露馅。
 * 判形状只看源码语法，不看渲染结果。
 */
function legendItems(classId, src) {
  const t = String(src || '');
  const flat = t.replace(/\(\[/g, '('); // 胶囊的 [ 不算矩形
  const rectish = /[A-Za-z0-9_]\s*\[/.test(flat);
  const out = [];
  const add = (k, name, desc) => out.push({ k, name, desc });

  if (classId === 'state-transition-diagram') {
    if (/\[\*\]\s*-->/.test(t)) add('dot', '初态', '[*]，流程唯一的入口');
    if (/-->\s*\[\*\]/.test(t)) add('final', '终态', '[*]，走到这里流程终结');
    add('state', '状态', '能阻断或放行后续操作的里程碑，不是字段快照');
    if (/-->/.test(t)) add('line', '迁移', '边上写「触发事件 / 守卫条件」，只写事件不合格');
    if (/-\.->/.test(t)) add('dashed', '推断迁移', '没有代码或原文依据，只在 assumptions 里登记');
    if (/^\s*note\b/m.test(t)) add('note', '约束说明', '写清不允许的迁移、超时或锁定规则');
  } else if (classId === 'user-flow') {
    if (/^\s*subgraph\b/m.test(t)) add('group', '页面 / 场景', '按用户所在界面圈定范围');
    if (rectish) add('rect', '用户看到的元素', '节点写界面文案，不写接口名');
    if (/-->/.test(t)) add('line', '用户动作', '边上写动词，例如「点击登录」');
    if (/==>/.test(t)) add('bold', '关键成功路径', '主旅程，一条就够');
    if (/-\.->/.test(t)) add('dashed', '推断衔接', '没有证据的补充路径');
  } else {
    if (/\(\[/.test(t)) add('capsule', '入口 / 出口', '([开始：…]) 与 ([结束：结局])，终点必须写明结局');
    if (/\{/.test(t)) add('diamond', '判定', '每个判定都要有「否」分支，只画顺利路径不合格');
    if (rectish) add('rect', '处理 / 系统返回', '失败、拒绝、提示语都画在这里');
    if (/^\s*subgraph\b/m.test(t)) add('group', '范围分组', '按模块圈定，节点仍写业务语言');
    if (/-->/.test(t)) add('line', '正常流转', '有代码或原文依据');
    if (/-\.->/.test(t)) add('dashed', '推断流转', '无依据，虚线就是「待确认」的信号');
    if (/==>/.test(t)) add('bold', '主成功路径', '强调关键链路');
  }
  return out;
}

function legendHtml(classId, src) {
  const items = legendItems(classId, src);
  if (!items.length) return '';
  const cells = items
    .map(
      (i) =>
        `<button type="button" class="lg" data-k="${esc(i.k)}" aria-pressed="false" title="点一下只亮这一类"><span class="lg-s">${
          SWATCH[i.k] || ''
        }</span><span class="lg-t"><b>${esc(i.name)}</b><i>${esc(i.desc)}</i></span></button>`
    )
    .join('');
  return `<div class="legend"><span class="lg-h">图例 <span class="dim">· 静态展示；开「交互模式」后点图中任意一个形状，查它调的接口、表与函数</span></span>${cells}</div>`;
}

/** 单页视图：只留产物本身；图只渲染 SVG，文档只留正文与目录，渲染沿用 pageShell 里的脚本。 */
function renderFocus(node, activeClass) {
  const c = CLASSES.find((x) => x.id === activeClass);
  const src = node.artifacts[activeClass];
  const focusBody = !src
    ? '<div class="missing">该产物不存在</div>'
    : c.kind === 'diagram'
    ? `<pre class="mermaid" id="mmd-${activeClass}">${esc(src)}</pre>`
    : `<div class="doc-layout"><article class="doc" id="doc-${activeClass}"></article>
       <aside class="toc" id="toc-${activeClass}"></aside></div>
       <script type="application/json" id="md-${activeClass}">${JSON.stringify(src).replace(/<\/script/gi, '<\\/script')}</script>`;
  return pageShell({
    title: `${node.title} · ${c ? c.label : '规格架构'}`,
    view: 'focus',
    body: `<div class="focus-wrap">${focusBody}</div>`
  });
}

function renderFeature(node, activeClass, port, focus = false) {
  if (focus) return renderFocus(node, activeClass);
  const [modeText, modeColor, modeBg] = badgeMode(node.manifest.mode);
  const tabs = [...CLASSES]
    .map((c) => {
      const present = Boolean(node.artifacts[c.id]);
      const na = node.notApplicable[c.id];
      return `<a class="tab ${activeClass === c.id ? 'active' : ''} ${present || na ? '' : 'empty'}" href="/?class=${c.id}&feature=${encodeURIComponent(
        node.rel
      )}${ACTIVE_QS}">${esc(c.label)}${present ? '' : na ? ' <i class="nai">N/A</i>' : ' <i>缺</i>'}</a>`;
    })
    .join('');

  const panes = CLASSES.map((c) => {
    const src = node.artifacts[c.id];
    const visible = activeClass === c.id;
    if (!visible) return '';
    if (!src) {
      const na = node.notApplicable[c.id];
      if (na) {
        return `<section class="pane" data-class="${c.id}">
          <div class="pane-h"><h2>${esc(c.label)}</h2><span class="tag na">不适用</span></div>
          <div class="na-box">已登记为不适用：${esc(na)}</div>
        </section>`;
      }
      return `<section class="pane" data-class="${c.id}">
        <div class="pane-h"><h2>${esc(c.label)}</h2><span class="tag warn">未生成</span></div>
        <div class="missing">该产物不存在：<code>${esc(path.join(node.dir, c.file))}</code><br/>
        生成后刷新本页即可。</div>
      </section>`;
    }
    return c.kind === 'diagram'
      ? `<section class="pane" data-class="${c.id}">
          <div class="pane-h">
            <h2>${esc(c.label)}</h2>
            <span class="dim mono">${esc(c.file)}</span>
            <div class="spacer"></div>
            <span class="ub-chip" data-unbound="${c.id}" hidden></span>
            <button class="btn" data-act="copy" data-target="src-${c.id}">复制 Mermaid</button>
            <button class="btn" data-act="svg" data-class="${c.id}">下载 SVG</button>
            <button class="btn" data-act="focus" data-class="${c.id}">在新标签页中单独打开</button>
            <button class="btn" data-act="mode" data-class="${c.id}" aria-pressed="false">交互模式</button>
          </div>
          <div class="canvas" data-canvas="${c.id}"><pre class="mermaid" id="mmd-${c.id}">${esc(src)}</pre></div>
          ${legendHtml(c.id, src)}
          <script type="application/json" id="bind-${c.id}">${JSON.stringify({
            mode: node.manifest.mode || 'forward',
            bindings: parseBindings(src),
            notes: parseNotes(src),
            evidence: node.evidence || null,
          }).replace(/<\/script/gi, '<\\/script')}</script>
          <details class="src" id="src-${c.id}"><summary>查看 Mermaid 源码</summary><pre>${esc(src)}</pre></details>
        </section>`
      : `<section class="pane" data-class="${c.id}">
          <div class="pane-h"><h2>${esc(c.label)}</h2><span class="dim mono">${esc(c.file)}</span><div class="spacer"></div><button class="btn" data-act="focus" data-class="${c.id}">在新标签页中单独打开</button></div>
          <div class="doc-layout">
            <article class="doc" id="doc-${c.id}"></article>
            <aside class="toc" id="toc-${c.id}"><div class="toc-h">目录</div></aside>
          </div>
          <script type="application/json" id="md-${c.id}">${JSON.stringify(src).replace(/<\/script/gi, '<\\/script')}</script>
        </section>`;
  }).join('');

  const m = node.manifest || {};
  const list = (arr) =>
    Array.isArray(arr) && arr.length
      ? `<ul>${arr.map((x) => `<li>${esc(typeof x === 'string' ? x : JSON.stringify(x))}</li>`).join('')}</ul>`
      : '<div class="dim">—</div>';

  const verBlock = (mf) => {
    if (!mf.version) {
      return '<div class="ver ver-miss">没有版本号 · 出到第三版也分不清哪版是哪版<span class="dim">（node version.mjs --dir ' +
        esc(node.dir) + ' --note "改了什么"）</span></div>';
    }
    const hist = (mf.revisions || []).slice().reverse();
    return `<div class="ver"><span class="ver-tag">版本 ${esc(humanStamp(mf.version))}</span>` +
      (hist.length > 1
        ? `<details class="ver-hist"><summary>共 ${hist.length} 版</summary><ul>${hist
            .map((r) => `<li>${r.version === mf.version ? '<b>' : ''}${esc(humanStamp(r.version))}${r.version === mf.version ? ' ← 当前</b>' : ''}<span class="dim">${esc(r.note || '')}</span></li>`)
            .join('')}</ul></details>`
        : '') +
      '</div>';
  };
  const crumb = node.parent
    ? `<div class="crumb"><a href="/">索引</a> / <a href="/?class=program-flowchart&feature=${encodeURIComponent(node.parent)}${ACTIVE_QS}">${esc(
        node.parent
      )}</a> / <span>${esc(node.title)}</span></div>`
    : `<div class="crumb"><a href="/">索引</a> / <span>${esc(node.kind === 'product' ? '产品' : '功能')}：${esc(node.title)}</span></div>`;

  const childrenBlock =
    node.kind === 'product' && node.children && node.children.length
      ? `<section><h3>下钻功能（${node.children.length}）</h3>${node.children
          .map(
            (c) =>
              `<div class="sub-line"><a class="sub-name" href="/?class=program-flowchart&feature=${encodeURIComponent(c.rel)}${ACTIVE_QS}">${esc(c.title)}</a></div>`
          )
          .join('')}</section>`
      : node.kind === 'product'
      ? '<section><h3>下钻功能</h3><div class="dim">还没有功能目录</div></section>'
      : '';

  return pageShell({
    title: `${node.title} · 规格架构`,
    body: `
    <header class="top">
      <a class="brand" href="/">规格 · 架构 <span class="dim">/ local</span></a>
      <div class="spacer"></div>
      <span class="badge" style="color:${modeColor};background:${modeBg}">${
        node.kind === 'product' ? '产品 · ' : '功能 · '
      }${modeText}</span>
      <span class="dim">端口 ${port}</span>
    </header>
    ${crumb}
    <div class="titlebar">
      <h1>${esc(node.title)}</h1>
      <div class="dim">${esc(node.rel)}${m.sourceText ? ' · ' + esc(m.sourceText) : ''}</div>
      ${verBlock(m)}
    </div>
    <nav class="tabs">${tabs}</nav>
    <div class="body">
      <main class="main">${panes || '<div class="empty">没有可展示的产物。</div>'}</main>
      <aside class="side">
        <section><h3>落盘位置</h3><div class="mono dim">${esc(node.dir)}</div></section>
        ${childrenBlock}
        <section><h3>假设</h3>${list(m.assumptions)}</section>
        <section><h3>待确认</h3>${list(m.openQuestions)}</section>
        <section><h3>证据来源</h3>${list(
          (m.sources || []).map((s) => (typeof s === 'string' ? s : `${s.path || ''}${s.note ? ' — ' + s.note : ''}`))
        )}</section>
      </aside>
    </div>`,
  });
}

function pageShell({ title, body, view = 'all' }) {
  return `<!doctype html>
<html lang="zh-CN" data-view="${esc(view)}"><head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${esc(title)}</title>
<style>
:root{--bg:#fbfbfa;--fg:#1d2126;--dim:#6b737d;--line:#e5e6e4;--card:#fff;--accent:#2f5d50;--warn:#b4422a}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.65 -apple-system,BlinkMacSystemFont,"SF Pro SC","PingFang SC","Helvetica Neue",Arial,sans-serif}
a{color:inherit;text-decoration:none}
code,.mono{font-family:"SF Mono",ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;overflow-wrap:anywhere;word-break:break-word}
.dim{color:var(--dim)}
.top{display:flex;align-items:center;gap:12px;padding:14px 22px;border-bottom:1px solid var(--line);background:#fff;position:sticky;top:0;z-index:20}
.brand{font-weight:600;letter-spacing:.2px}
.spacer{flex:1}
.badge{padding:2px 8px;border-radius:999px;font-size:12px}
.crumb{padding:12px 26px 0;font-size:12.5px;color:var(--dim)}
.crumb a{color:var(--accent)}
.titlebar{padding:10px 26px 6px}
.titlebar h1{margin:0 0 4px;font-size:22px;font-weight:650}
.tabs{display:flex;gap:4px;padding:10px 22px 0;border-bottom:1px solid var(--line);flex-wrap:wrap}
.tab{padding:8px 14px;border:1px solid transparent;border-bottom:none;border-radius:8px 8px 0 0;color:var(--dim);font-size:13.5px}
.tab:hover{background:#f2f3f1;color:var(--fg)}
.tab.active{background:#fff;border-color:var(--line);color:var(--fg);font-weight:600;margin-bottom:-1px}
.tab.empty i{font-style:normal;color:var(--warn);font-size:11px}
.tab.empty i.nai{color:var(--dim)}
.body{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:0;align-items:start}
.main{padding:18px 22px 60px;min-width:0}
.side{min-width:0;border-left:1px solid var(--line);padding:18px 18px 60px;font-size:13px;overflow-wrap:anywhere}
.side h3{margin:16px 0 6px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);font-weight:600}
.side ul{margin:0;padding-left:16px}
.side li{margin:3px 0}
.wrap{max-width:980px;margin:0 auto;padding:24px 22px 80px}
h2.sec{font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:var(--dim);font-weight:650;margin:10px 0 10px}
.root-sec{margin:0 0 30px}
.root-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:9px 2px 9px;border-bottom:1px solid var(--line);margin-bottom:14px}
.root-name{font-weight:650;font-size:14px}
.root-head .path{font-size:11.5px;word-break:break-all}
h3.sub-h{font-size:11.5px;letter-spacing:.1em;text-transform:uppercase;color:var(--dim);font-weight:600;margin:14px 0 8px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:12px}
.card-h{display:flex;align-items:center;gap:10px}
.card-title{font-weight:600;font-size:15.5px}
.card-sub{color:var(--dim);font-size:12.5px;margin-top:2px}
.chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}
.chip{font-size:12px;padding:3px 9px;border-radius:999px;border:1px solid var(--line);color:var(--dim);background:#fafafa}
.chip.on{color:#17453a;background:#eef6f1;border-color:#cfe3d8}
.chip.off{color:#9a9a9a;background:#fbfbfb;border-style:dashed}
.chip.na{color:#6b6373;background:#f6f4f8;border-style:dotted}
.subs{margin-top:12px;border-top:1px solid var(--line);padding-top:8px}
.sub-line{display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px dashed var(--line);flex-wrap:wrap}
.sub-line:last-child{border-bottom:none}
.sub-name{font-weight:600;font-size:13px}
.sub-slug{font-size:11.5px}
.sub-chips{display:flex;gap:4px;flex-wrap:wrap;margin-left:auto}
.sub-chips .chip{font-size:11px;padding:1px 7px}
.pick{display:flex;gap:12px;align-items:baseline;padding:10px 12px;border:1px solid var(--line);border-radius:10px;margin-bottom:8px;background:#fff}
.pick a{font-weight:600}
.pane{background:#fff;border:1px solid var(--line);border-radius:12px;padding:18px 20px;margin-bottom:18px}
.pane-h{display:flex;align-items:baseline;gap:12px;margin-bottom:12px;flex-wrap:wrap}
.pane-h h2{margin:0;font-size:16px;font-weight:650}
.tag{font-size:11.5px;padding:1px 7px;border-radius:999px}
.tag.warn{color:var(--warn);background:#fdeeea}
.tag.na{color:#6b6373;background:#f2eff5}
.na-box{color:#4a4456;background:#f8f6fa;border:1px solid #e6e0ec;border-radius:8px;padding:12px 14px;font-size:13px}
.btn{font:inherit;font-size:12.5px;padding:4px 10px;border-radius:7px;border:1px solid var(--line);background:#fff;color:#3c444c;cursor:pointer}
.btn:hover{background:#f4f5f3}
.canvas{border:1px dashed var(--line);border-radius:10px;padding:18px;background:
  linear-gradient(0deg,rgba(0,0,0,.02) 1px,transparent 1px) 0 0/24px 24px,
  linear-gradient(90deg,rgba(0,0,0,.02) 1px,transparent 1px) 0 0/24px 24px,#fff;text-align:center}
.canvas svg{max-width:100%;height:auto}
.legend{display:flex;flex-wrap:wrap;gap:11px 24px;margin-top:12px;padding:12px 14px;border:1px solid var(--line);border-radius:10px;background:#fcfcfb;text-align:left}
.legend .lg-h{flex:1 0 100%;font-size:11.5px;letter-spacing:.4px;color:var(--dim);margin-bottom:-2px}
.lg{display:flex;align-items:flex-start;gap:8px;max-width:330px}
.lg-s{flex:0 0 auto;line-height:0;margin-top:2px}
.lg-t{display:block;font-size:12.5px;line-height:1.45}
.lg-t b{display:block;font-weight:600}
.lg-t i{display:block;font-style:normal;color:var(--dim);font-size:11.5px}
.legend .lg{font:inherit;text-align:left;background:none;border:0;padding:4px 6px;margin:-4px -6px;border-radius:8px;cursor:default;transition:background .12s}
.pane.is-interactive .legend .lg{cursor:pointer}
.pane.is-interactive .legend .lg:hover{background:#f3f6f3}
.pane.is-interactive .legend .lg:hover .lg-t b{color:var(--accent)}
.legend .lg[aria-pressed="true"]{background:#eaf2ec;box-shadow:inset 0 0 0 1px #c7dccd}
svg .lg-hit{filter:drop-shadow(0 0 3px rgba(180,66,42,.7))}
svg .lg-off{opacity:.15}
.pane.is-interactive svg g.node{cursor:pointer}
.btn[aria-pressed="true"]{border-color:#c7dccd;background:#eaf2ec;color:var(--accent)}
.drawer{position:fixed;top:0;right:0;height:100vh;width:400px;max-width:92vw;background:#fff;border-left:1px solid var(--line);box-shadow:-18px 0 40px rgba(20,25,22,.10);transform:translateX(103%);transition:transform .22s ease;z-index:60;display:flex;flex-direction:column}
.drawer.open{transform:none}
.drawer-h{display:flex;align-items:center;gap:10px;padding:15px 18px;border-bottom:1px solid var(--line)}
.drawer-h h3{margin:0;font-size:14px;font-weight:650}
.drawer-x{margin-left:auto;border:0;background:none;font-size:20px;line-height:1;cursor:pointer;color:var(--dim);padding:0 2px}
.drawer-x:hover{color:var(--fg)}
/* 内容区一律不出现内滚动条：整页随浏览器滚，图要完整看得见，不能被截断在框里。
   这里显式写死，是给以后改 CSS 的人立的规矩——别再给 .canvas 加 max-height 或 overflow-x，
   改个属性名绕过断言不等于没回归。
   overflow 放开后 SVG 会按自身像素宽渲染，必须再把宽度按容器钳住，否则整页被撑出横向滚动条。 */
html[data-view="all"] .canvas{max-height:none;overflow:visible}
html[data-view="all"] .canvas svg{max-width:100%;width:100%;height:auto}
html[data-view="all"] .side{max-height:none;overflow:visible}
/* 单页视图：只展示产物本身，宽度 61.8% 水平居中，没有导航、侧栏与操作按钮 */
html[data-view="focus"] body{background:#fff}
html[data-view="focus"] .focus-wrap{width:61.8%;margin:4vh auto}
html[data-view="focus"] .focus-wrap pre.mermaid{margin:0}
html[data-view="focus"] .focus-wrap svg{display:block;width:100%;height:auto}
html[data-view="focus"] .focus-wrap .doc{max-width:none}
.drawer-b{overflow:auto;padding:4px 0 28px}
.dw-sec{padding:12px 18px 4px}
.dw-sec h4{margin:6px 0 9px;font-size:11.5px;letter-spacing:.4px;color:var(--dim);font-weight:600}
.dw-node{background:#fbfcfb;border:1px solid var(--line);border-radius:9px;padding:10px 12px;margin-bottom:8px}
.dw-node b{display:block;font-size:13px;font-weight:600;margin-bottom:6px}
.dw-row{display:flex;gap:8px;font-size:12px;line-height:1.7}
.dw-k{flex:0 0 58px;color:var(--dim);white-space:nowrap}
.g.node.lg-unbound path,.g.node.lg-unbound rect,.g.node.lg-unbound polygon,.g.node.lg-unbound circle,.g.node.lg-unbound ellipse{stroke:#d97706!important;stroke-dasharray:5 3;stroke-width:1.6px!important}
.ver{display:flex;align-items:center;gap:10px;margin:6px 0 2px;font-size:13px}
.ver-tag{padding:2px 10px;border-radius:999px;background:#eef2ff;color:#3730a3;border:1px solid #c7d2fe;font-variant-numeric:tabular-nums}
.ver-miss{color:#b45309;background:#fff7ed;border:1px solid #fed7aa;border-radius:8px;padding:6px 10px;display:block}
.ver-hist summary{cursor:pointer;color:#3730a3}
.ver-hist ul{margin:6px 0 0;padding-left:16px;line-height:1.7}
.ver-hist li span{margin-left:8px}
.ub-chip{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:12px;background:#fff7ed;color:#b45309;border:1px solid #fed7aa}
.ub-chip[hidden]{display:none}
.ub-chip button{border:0;background:none;padding:0;color:inherit;text-decoration:underline;cursor:pointer;font:inherit}
.dw-v{flex:1;min-width:0;word-break:break-word}
.dw-v code{background:#eef1ee;border-radius:4px;padding:1px 5px;font-size:11.5px}
.dw-none{color:#6b6f64;font-size:12px;background:#fafaf8;border:1px dashed var(--line);border-radius:8px;padding:12px}
.dw-note{margin:8px 0 0;font-size:12.5px;line-height:1.65;color:#3f423c}
.dw-missing{margin:8px 0 0;padding:7px 9px;border:1px dashed #d59a2a;border-radius:7px;background:#fff8e8;color:#8a5a00;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.dw-grp{display:inline-block;margin:0 0 6px;font-size:11px;color:var(--dim);background:#f2f4f1;border:1px solid var(--line);border-radius:999px;padding:0 8px}
.dw-read{margin:0;font-size:12.5px;line-height:1.75;color:#3f423c}
.dw-read code{background:#eef1ee;border-radius:4px;padding:1px 5px;font-size:11.5px}
.dw-route{font-size:12px;display:flex;gap:8px;align-items:baseline;padding:5px 0;border-bottom:1px dotted var(--line);flex-wrap:wrap}
.dw-route:last-child{border-bottom:0}
.dw-route>span:nth-child(2){flex:1 1 auto;min-width:0;word-break:break-word}
.dw-route .dw-src{flex:1 1 100%;margin-left:52px;white-space:normal;word-break:break-all;text-align:left}
.dw-m{flex:0 0 44px;color:var(--accent);font-weight:600}
.dw-src{margin-left:auto;color:var(--dim);font-size:11px;white-space:nowrap}
.dw-api{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap;margin-bottom:3px}
.dw-api:last-child{margin-bottom:0}
details.src{margin-top:12px;font-size:13px}
details.src summary{cursor:pointer;color:var(--dim)}
details.src pre{background:#f7f8f6;border:1px solid var(--line);border-radius:8px;padding:12px;font-size:12.5px;white-space:pre-wrap;word-break:break-word}
.doc-layout{display:grid;grid-template-columns:minmax(0,1fr) 190px;gap:24px;align-items:start}
.doc{min-width:0;max-width:74ch}
.doc h1,.doc h2,.doc h3{line-height:1.35;margin:1.5em 0 .5em}
.doc h1{font-size:21px}.doc h2{font-size:17px;padding-bottom:6px;border-bottom:1px solid var(--line)}.doc h3{font-size:15px}
.doc p{margin:.7em 0}
.doc ul,.doc ol{padding-left:22px}
.doc code{background:#f2f4f1;padding:1px 5px;border-radius:4px}
.doc pre{background:#f7f8f6;border:1px solid var(--line);border-radius:8px;padding:12px;white-space:pre-wrap;word-break:break-word}
.doc pre.mermaid{background:#fff;border:1px dashed var(--line);text-align:center}
.doc table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13px}
.doc th,.doc td{border:1px solid var(--line);padding:6px 9px;text-align:left;vertical-align:top;word-break:keep-all}
.doc th{background:#f7f8f6;font-weight:600}
.doc blockquote{margin:12px 0;padding:6px 14px;border-left:3px solid #cfe3d8;color:#4a5550;background:#f7faf8}
.toc{position:sticky;top:80px;font-size:12.5px;border-left:1px solid var(--line);padding-left:14px}
.toc-h{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--dim);margin-bottom:6px}
.toc a{display:block;color:var(--dim);padding:2px 0}
.toc a:hover{color:var(--fg)}
.toc a.lv3{padding-left:12px;font-size:12px}
.missing{color:var(--warn);background:#fdf6f4;border:1px solid #f3ddd6;border-radius:8px;padding:12px 14px;font-size:13px}
.err{border:1px solid #f0c8bd;background:#fdf3f0;border-radius:8px;padding:12px 14px;text-align:left;color:#8f2f19;font-size:13px}
.err pre{white-space:pre-wrap;font-size:12px;color:#6d3a2c;margin:8px 0 0}
.empty{color:var(--dim);padding:40px 4px;text-align:center}
@media (max-width:900px){.body{grid-template-columns:1fr}.side{position:static;border-left:none;border-top:1px solid var(--line)}.doc-layout{grid-template-columns:1fr}.toc{display:none}}
</style>
</head><body>
${body}
<script src="/assets/mermaid.min.js"></script>
<script src="/assets/marked.umd.js"></script>
<script>
(function(){
  var rendered = 0;
  function errBox(target, src, e){
    var d = document.createElement('div');
    d.className = 'err';
    d.innerHTML = '<strong>渲染失败</strong>：' + (e && e.message ? String(e.message).replace(/</g,'&lt;') : '未知错误') +
      '<pre>' + String(src).replace(/</g,'&lt;') + '</pre>';
    target.innerHTML = '';
    target.appendChild(d);
  }
  async function renderAll(){
    if (!window.mermaid) return;
    mermaid.initialize({startOnLoad:false, theme:'neutral', securityLevel:'loose',
      fontFamily:'-apple-system,"PingFang SC",sans-serif',
      themeVariables:{noteBkgColor:'#fffdf5', noteTextColor:'#4a3f2a', noteBorderColor:'#e6dcc0',
        primaryColor:'#eef3ef', primaryTextColor:'#20272b', primaryBorderColor:'#9fb3aa',
        lineColor:'#7b8b84'},
      flowchart:{htmlLabels:true, curve:'basis', nodeSpacing:36, rankSpacing:52, padding:12},
      state:{nodeSpacing:40, rankSpacing:50}, sequence:{mirrorActors:false}});
    var blocks = Array.prototype.slice.call(document.querySelectorAll('pre.mermaid'));
    for (var i=0;i<blocks.length;i++){
      var b = blocks[i], src = b.textContent;
      if (!src || !src.trim()) { b.innerHTML = '<span class="dim">（空图）</span>'; continue; }
      try {
        var out = await mermaid.render('m' + (rendered++), src);
        b.innerHTML = out.svg;
        if (out.bindFunctions) out.bindFunctions(b);
      } catch(e) { errBox(b.parentElement || b, src, e); }
    }
    // 图没渲染出来，图例点了也没意义：直接收起来，别让人对着一排点不动的按钮
    Array.prototype.slice.call(document.querySelectorAll('.legend')).forEach(function(lg){
      var pane = paneOf(lg);
      var canvas = pane && pane.querySelector('.canvas');
      var broken = canvas && canvas.querySelector('.err');
      if (broken) lg.style.display = 'none';
    });
    Array.prototype.slice.call(document.querySelectorAll('body > svg[id^="dm"], body > div[id^="dm"]')).forEach(function(n){n.remove();});
  }
  async function renderDocs(){
    if (!window.marked) return;
    var nodes = document.querySelectorAll('script[type="application/json"][id^="md-"]');
    nodes.forEach(function(n){
      var id = n.id.slice(3);
      var md = JSON.parse(n.textContent || '""');
      var el = document.getElementById('doc-' + id);
      if (!el) return;
      el.innerHTML = marked.parse(md, {gfm:true, breaks:false});
      el.querySelectorAll('pre > code.language-mermaid').forEach(function(code){
        var pre = document.createElement('pre');
        pre.className = 'mermaid';
        pre.textContent = code.textContent;
        code.parentElement.replaceWith(pre);
      });
      var toc = document.getElementById('toc-' + id);
      el.querySelectorAll('h2,h3').forEach(function(h, idx){
        if (!h.id) h.id = id + '-h' + idx;
        var a = document.createElement('a');
        a.href = '#' + h.id; a.textContent = h.textContent;
        if (h.tagName === 'H3') a.className = 'lv3';
        toc.appendChild(a);
      });
      if (toc.querySelectorAll('a').length === 0) toc.style.display = 'none';
    });
  }
  // ---- 抽屉：图例/节点背后的接口、表与技术栈 ----
  function esc2(s){
    return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&quot;';
    });
  }
  function bindData(pane){
    var cls = pane.getAttribute('data-class');
    var el = document.getElementById('bind-' + cls);
    if (!el) return {};
    try { return JSON.parse(el.textContent || '{}'); } catch (e) { return {}; }
  }
  function mmdId(g){
    var id = g.getAttribute('id') || '';
    var m = id.match(/^(?:flowchart|state)-(.+?)-\\d+$/);
    return m ? m[1] : id;
  }
  function nodeLabel(g){
    var t = (g.textContent || '').replace(/\\s+/g, ' ').trim();
    return t.length > 46 ? t.slice(0, 46) + '…' : t;
  }
  function nodeText(g){
    return (g.textContent || '').replace(/\\s+/g, ' ').trim();
  }
  function labelOfNode(svg, id){
    var nodes = Array.prototype.slice.call(svg.querySelectorAll('g.node'));
    for (var i = 0; i < nodes.length; i++) if (mmdId(nodes[i]) === id) return nodeText(nodes[i]);
    return id;
  }
  /** 流程图的边：from/to 取自 mermaid 渲染出的 LS-/LE- class，边标签与边按渲染顺序一一对应 */
  function flowEdges(svg){
    var paths = Array.prototype.slice.call(svg.querySelectorAll('path.flowchart-link'));
    var labels = Array.prototype.slice.call(svg.querySelectorAll('g.edgeLabel'));
    return paths.map(function(p, i){
      var cls = ' ' + (p.getAttribute('class') || '') + ' ';
      var ms = cls.match(/\\sLS-([^\\s]+)\\s/);
      var me = cls.match(/\\sLE-([^\\s]+)\\s/);
      if (!ms || !me) return null;
      var lb = labels[i] ? labels[i].textContent.replace(/\\s+/g, ' ').trim() : '';
      return { from: ms[1], to: me[1], label: lb };
    }).filter(Boolean);
  }
  function ensureDrawer(){
    var d = document.getElementById('fad-drawer');
    if (d) return d;
    d = document.createElement('aside');
    d.id = 'fad-drawer';
    d.className = 'drawer';
    d.innerHTML = '<div class="drawer-h"><h3 id="fad-drawer-title">接口与表</h3><button class="drawer-x" data-act="drawer-close" aria-label="关闭">×</button></div><div class="drawer-b" id="fad-drawer-body"></div>';
    document.body.appendChild(d);
    return d;
  }
  function closeDrawer(){
    var d = document.getElementById('fad-drawer');
    if (d) d.classList.remove('open');
  }
  function rowHtml(k, vals){
    if (!vals || !vals.length) return '';
    return '<div class="dw-row"><span class="dw-k">' + esc2(k) + '</span><span class="dw-v">' +
      vals.map(function(v){ return '<code>' + esc2(v) + '</code>'; }).join(' ') + '</span></div>';
  }
  /** 接口逐条带上证据出处：同一条接口在 evidence 里是什么方法、哪一行 */
  function apiRowHtml(b, ev){
    var apis = (b && b.api) || [];
    if (!apis.length) return '';
    var html = apis.map(function(a){
      var hit = null;
      if (ev && ev.routes){
        var mm = String(a).match(/^([A-Z]+)\\s+(\\/\\S*)$/);
        if (mm) hit = ev.routes.filter(function(r){ return r.method === mm[1] && r.path === mm[2]; })[0];
      }
      var tail = hit ? '<span class="dw-src">' + esc2(hit.file) + ':' + esc2(hit.line) + '</span>'
        : '<span class="dw-src dim">' + (ev ? '证据里没有' : '未接入证据包') + '</span>';
      return '<div class="dw-api"><code>' + esc2(a) + '</code>' + tail + '</div>';
    }).join('');
    return '<div class="dw-row"><span class="dw-k">接口</span><span class="dw-v">' + html + '</span></div>';
  }
  /** 图里的源码：解释以源码为准，渲染结果只作兜底（mermaid 渲染会吃掉 pre，源码块还在） */
  function mmdSource(pane){
    var cls = pane.getAttribute('data-class');
    var pre = document.querySelector('#src-' + cls + ' pre');
    if (pre) return pre.textContent;
    var raw = document.getElementById('mmd-' + cls);
    return raw ? raw.textContent : '';
  }
  /** 单个端点：A[文本] / A(文本) / A{文本} / [*] */
  function nodeRef(tok){
    var t = String(tok || '').trim();
    if (!t) return null;
    if (t === '[*]') return { id: '[*]', text: '' };
    var r = t.match(/^([A-Za-z0-9_.]+)\\s*(?:\\[+([^\\]]*)\\]*|\\(+([^)]*)\\)*|\\{+([^}]*)\\}|>([^\\]]*)\\])?$/);
    if (!r) return null;
    // 括号里的文字可能还裹着一层引号或方括号（A([文本])、B{"文本"}），一并剥掉
    var text = String(r[2] || r[3] || r[4] || r[5] || '').trim();
    text = text.replace(/^["']+|["']+$/g, '').replace(/^\\[+|\\]+$/g, '').replace(/^["']+|["']+$/g, '').trim();
    text = text.replace(/<br\\s*\\/?>/gi, ' ').trim();
    return { id: r[1], text: text };
  }
  /** 一条边：流程图 A[文本] -->|条件| B、A -- 条件 --> B，状态图 A --> B: 条件 */
  function parseEdge(line){
    // 流程图的另一种条件写法：B -- 普通开发者 --> C
    var lm = line.match(/^([A-Za-z0-9_.]+)\\s*--\\s*(.+?)\\s*-->\\s*(.+)$/);
    if (lm){
      var la = nodeRef(lm[1]), lb = nodeRef(lm[3]);
      if (la && lb) return { from: la.id, fromText: la.text, to: lb.id, toText: lb.text, label: lm[2].trim() };
    }
    var am = line.match(/<-->|->>|==>|-\\.->|-->|---|--o|--x/);
    if (!am) return null;
    var left = line.slice(0, am.index).trim();
    var right = line.slice(am.index + am[0].length).trim();
    var label = '';
    var bm = right.match(/^\\|([^|]*)\\|/);
    if (bm){ label = bm[1].trim(); right = right.slice(bm[0].length).trim(); }
    var cm = right.match(/^([^:]*?)\\s*:\\s*([\\s\\S]+)$/);
    if (!label && cm && !/[\\[\\(\\{]/.test(cm[1])){ label = cm[2].trim(); right = cm[1].trim(); }
    var a = nodeRef(left), b = nodeRef(right);
    if (!a || !b) return null;
    return { from: a.id, fromText: a.text, to: b.id, toText: b.text, label: label };
  }
  /**
   * 从源码还原节点、分组与迁移条件。状态图的迁移边在渲染结果里没有起止信息，
   * 只有源码能稳定给出「谁在什么条件下到谁」；抽屉的解释全部基于这份结构，不猜。
   */
  function graphOf(src){
    var nodes = {}, groups = {}, groupOf = {}, edges = [];
    var stack = [], inNote = false;
    function decl(id, text){
      if (!id || id === '[*]') return;
      if (!nodes[id] || nodes[id] === id) nodes[id] = text || id;
      if (stack.length && !groupOf[id]) groupOf[id] = stack[stack.length - 1];
    }
    String(src || '').split(/\\r?\\n/).forEach(function(raw){
      var line = String(raw).replace(/%%.*$/, '').trim();
      if (!line) return;
      if (inNote){ if (/^end\\s+note$/i.test(line)) inNote = false; return; }
      if (/^note\\b/i.test(line)){ inNote = true; return; }
      if (/^(stateDiagram(-v2)?|flowchart|graph)\\b/i.test(line)) return;
      if (/^(direction|classDef|class|style|linkStyle|click|accTitle|accDescr|title)\\b/i.test(line)) return;
      // 复合状态的 } 与子图的 end 都要出栈，否则后面顶层节点会被算进上一组
      if (/^end$/i.test(line) || /^\\}$/.test(line)){ stack.pop(); return; }
      var comp = line.match(/^state\\s+"([^"]*)"\\s+as\\s+([A-Za-z0-9_.]+)\\s*\\{$/);
      if (comp){ groups[comp[2]] = comp[1]; stack.push(comp[2]); return; }
      comp = line.match(/^state\\s+([A-Za-z0-9_.]+)\\s*\\{$/);
      if (comp){ groups[comp[1]] = comp[1]; stack.push(comp[1]); return; }
      var sg = line.match(/^subgraph\\s+([A-Za-z0-9_.]+)\\s*(?:\\[\\s*"?([^"\\]]*)"?\\s*\\])?$/i);
      if (sg){ groups[sg[1]] = sg[2] || sg[1]; stack.push(sg[1]); return; }
      var dec = line.match(/^state\\s+"([^"]*)"\\s+as\\s+([A-Za-z0-9_.]+)$/);
      if (dec){ decl(dec[2], dec[1]); return; }
      var e = parseEdge(line);
      if (e){ decl(e.from, e.fromText); decl(e.to, e.toText); edges.push(e); return; }
      var solo = nodeRef(line);
      if (solo) decl(solo.id, solo.text);
    });
    return { nodes: nodes, groups: groups, groupOf: groupOf, edges: edges };
  }
  /** 用入边/出边拼一句人话：从哪来、什么条件走向哪、是不是起终点 */
  function readAloud(prev, next, nameOf, stepWord, note){
    var q = function(n){ return '「' + esc2(nameOf(n)) + '」'; };
    var fromStart = prev.some(function(e){ return e.from === '[*]'; });
    var toEnd = next.some(function(e){ return e.to === '[*]'; });
    var ins = prev.filter(function(e){ return e.from !== '[*]'; });
    var outs = next.filter(function(e){ return e.to !== '[*]'; });
    if (!prev.length && !next.length){
      return note ? '图上没有连到它的迁移，它的职责只有上面这一句。' : '图上没有连到它的迁移，也没给说明。';
    }
    var parts = [];
    if (fromStart || (!ins.length && outs.length)) parts.push(stepWord === '这个状态' ? '流程从这个状态开始' : '流程从这一步开始');
    if (ins.length){
      parts.push((fromStart ? '也会从' : '从') + ins.map(function(e){
        return q(e.from) + (e.label ? '（' + esc2(e.label) + '）' : '');
      }).join('、') + '过来');
    }
    if (outs.length){
      parts.push('之后' + outs.map(function(e){
        return (e.label ? '「' + esc2(e.label) + '」时' : '') + '走向' + q(e.to);
      }).join('、'));
    }
    if (toEnd) parts.push('也可以在这里结束');
    if (!outs.length && !toEnd) parts.push('之后没有出边，停在这一处');
    return parts.join('；') + '。';
  }
  /** 上下游两行：上一步从哪来、下一步去哪，条件跟在后面 */
  function positionRows(prev, next, nameOf){
    var rows = [];
    var fromStart = prev.some(function(e){ return e.from === '[*]'; });
    var toEnd = next.some(function(e){ return e.to === '[*]'; });
    var ins = prev.filter(function(e){ return e.from !== '[*]'; });
    var outs = next.filter(function(e){ return e.to !== '[*]'; });
    if (!ins.length) rows.push('<div class="dw-row"><span class="dw-k">位置</span><span class="dw-v dim">' + (fromStart ? '流程起点（[*] 进入）' : '没有入边') + '</span></div>');
    else rows.push('<div class="dw-row"><span class="dw-k">上一步</span><span class="dw-v">' + ins.map(function(e){
      return '<code>' + esc2(nameOf(e.from)) + '</code>' + (e.label ? ' <span class="dw-src">' + esc2(e.label) + '</span>' : '');
    }).join('<br/>') + '</span></div>');
    if (!outs.length) rows.push('<div class="dw-row"><span class="dw-k">位置</span><span class="dw-v dim">' + (toEnd ? '流程终态（走到 [*]）' : '没有出边') + '</span></div>');
    else rows.push('<div class="dw-row"><span class="dw-k">下一步</span><span class="dw-v">' + outs.map(function(e){
      return (e.label ? '<span class="dw-src">' + esc2(e.label) + '</span> ' : '') + '<code>' + esc2(nameOf(e.to)) + '</code>';
    }).join('<br/>') + '</span></div>');
    return rows;
  }
  function showDrawer(title, html){
    var d = ensureDrawer();
    document.getElementById('fad-drawer-title').textContent = title;
    document.getElementById('fad-drawer-body').innerHTML = html;
    d.classList.add('open');
  }
  /** 只认这一个节点自己的绑定；正文先把这一步/这个状态讲清楚，再给实现细节 */
  function drawerForNode(pane, g){
    var data = bindData(pane) || {};
    var binds = data.bindings || {};
    var notes = data.notes || {};
    var ev = data.evidence;
    // 和 validate 同一套标准：反推/正推+反推才强制绑形状，纯正推（代码未落地）不判不合格
    var needBind = ['reverse', 'both'].includes(String(data.mode || 'forward'));
    var id = mmdId(g);
    var b = binds[id] || {};
    var label = nodeText(g) || nodeLabel(g);
    var svg = g.ownerSVGElement;
    var isState = pane.getAttribute('data-class') === 'state-transition-diagram';
    var stepWord = isState ? '这个状态' : '这一步';
    var html = [];

    // 图上的说明小方块：框里的字就是解释本身，不再追上下游
    if (g.querySelector('rect.note')){
      showDrawer('图上的说明', '<div class="dw-sec"><h4>图上的说明</h4><div class="dw-node"><p class="dw-note">' + esc2(label) + '</p></div></div>');
      return;
    }

    var gsrc = graphOf(mmdSource(pane));
    /** 节点显示名：源码里的文字 > 渲染出来的文字 > id；英文 id 有中文说明时补个括号 */
    var nameOf = function(nid){
      var raw = (gsrc.nodes[nid] && gsrc.nodes[nid] !== nid) ? gsrc.nodes[nid] : '';
      if (!raw && svg){
        var lb = labelOfNode(svg, nid);
        if (lb && lb !== nid) raw = lb;
      }
      if (!raw) raw = nid;
      var cn = notes[nid] && notes[nid].match(/^([^：:，,；;。]{2,16})[：:，,；;。]/);
      if (cn && /^[A-Za-z0-9_.]+$/.test(raw)) return raw + '（' + cn[1] + '）';
      return raw;
    };

    // 状态机的黑色起止点：mermaid 合成出来的标记，不是业务状态，说清它连到哪即可
    var mark = id.match(/^(.*)_(start|end)$/);
    if (isState && mark){
      var scope = mark[1], isStart = mark[2] === 'start';
      var all = gsrc.edges.filter(function(e){
        if (isStart) return e.from === '[*]' && e.to !== '[*]';
        return e.to === '[*]' && e.from !== '[*]';
      });
      var scoped = all.filter(function(e){ return gsrc.groupOf[isStart ? e.to : e.from] === scope; });
      var rel = scoped.length ? scoped : all;
      var target = isStart ? '第一个状态' : '最后一个状态';
      var body = '<div class="dw-sec"><h4>' + (isStart ? '起点标记' : '结束标记') + '</h4><div class="dw-node"><b>' +
        (isStart ? '[*] 起点' : '[*] 结束') + '</b><p class="dw-note">这是 mermaid 画出来的' + (isStart ? '起点' : '终态') +
        '圆点，不是业务状态，' + target + '在它旁边。</p></div></div>';
      if (rel.length){
        body += '<div class="dw-sec"><h4>在流程里的位置</h4>' + rel.map(function(e){
          return '<div class="dw-row"><span class="dw-k">' + (isStart ? '指向' : '来自') + '</span><span class="dw-v"><code>' +
            esc2(nameOf(isStart ? e.to : e.from)) + '</code>' + (e.label ? ' <span class="dw-src">' + esc2(e.label) + '</span>' : '') + '</span></div>';
        }).join('') + '</div>';
      }
      showDrawer(isStart ? '起点标记' : '结束标记', body);
      return;
    }

    var name = nameOf(id);
    var grp = gsrc.groupOf[id] ? gsrc.groups[gsrc.groupOf[id]] : '';
    html.push('<div class="dw-sec"><h4>' + stepWord + '</h4><div class="dw-node"><b>' + esc2(name) + '</b>' +
      (grp ? '<span class="dw-grp">' + esc2(grp) + '</span>' : '') +
      (notes[id]
        ? '<p class="dw-note">' + esc2(notes[id]) + '</p>'
        : '<p class="dw-missing">缺少职责说明：在对应 .mmd 末尾补 <code>%% @note ' + esc2(id) + ' "这一步做什么、产出什么或失败时怎么办"</code></p>') + '</div></div>');

    // 上下游以源码为准；源码认不出来再用渲染结果的边兜底
    var prev = gsrc.edges.filter(function(e){ return e.to === id; });
    var next = gsrc.edges.filter(function(e){ return e.from === id; });
    if (!prev.length && !next.length && svg){
      var fe = flowEdges(svg);
      prev = fe.filter(function(e){ return e.to === id; });
      next = fe.filter(function(e){ return e.from === id; });
    }
    html.push('<div class="dw-sec"><h4>这段在讲什么</h4><p class="dw-read">' + readAloud(prev, next, nameOf, stepWord, notes[id]) + '</p></div>');
    var pos = positionRows(prev, next, nameOf);
    if (pos.length) html.push('<div class="dw-sec"><h4>在流程里的位置</h4>' + pos.join('') + '</div>');

    var rows = apiRowHtml(b, ev) + rowHtml('表', b.table) + rowHtml('技术栈', b.stack) + rowHtml('关键函数', b.func);

    if (rows){
      html.push('<div class="dw-sec"><h4>实现细节</h4><div class="dw-node">' + rows + '</div></div>');
    } else {
      var none = needBind
        ? stepWord + '还没登记实现细节（接口 / 表 / 函数）。补的时候在 <code>' + esc2(pane.getAttribute('data-class')) + '</code> 对应文件里加一行 <code>%% @bind ' + esc2(id) + ' …</code>，纯展示节点写 <code>none="原因"</code>。'
        : '代码还没落地，' + stepWord + '的接口 / 表 / 函数等实现细节暂未登记。';
      html.push('<div class="dw-sec"><h4>实现细节</h4><div class="dw-none">' + none + '</div></div>');
    }
    // 函数定位：绑定里没写文件行，就从证据包里按同名 handler 反查，不猜
    var funcs = (b.func || []).slice();
    var picked = [];
    funcs.forEach(function(f){
      var at = String(f).lastIndexOf(' @ ');
      if (at > 0) picked.push({ name: String(f).slice(0, at).trim(), where: String(f).slice(at + 3).trim() });
      else if (ev && ev.handlers){
        var hit = ev.handlers.filter(function(h){ return h.name === f; })[0];
        picked.push({ name: f, where: hit ? hit.file + ':' + hit.line : '' });
      } else picked.push({ name: f, where: '' });
    });
    if (picked.length){
      html.push('<div class="dw-sec"><h4>函数位置</h4>' + picked.map(function(p){
        return '<div class="dw-route"><span class="dw-m">fn</span><span><code>' + esc2(p.name) + '</code></span>' +
          '<span class="dw-src">' + (p.where ? esc2(p.where) : '未标注位置') + '</span></div>';
      }).join('') + '</div>');
    }
    showDrawer(name, html.join(''));
  }
  /** 判断一个形状算不算交代清楚：和 validate 用同一套标准 */
  function bindOk(b){
    if (!b) return false;
    if (b.none && b.none.length) return true;
    var has源 = (b.api && b.api.length) || (b.table && b.table.length);
    return !!(has源 && b.stack && b.stack.length && b.func && b.func.length);
  }
  /** 没有绑定的形状打虚线并计数：一眼看到哪块没交代 */
  function markUnbound(svg, pane){
    var data = bindData(pane) || {};
    var binds = data.bindings || {};
    var chipPre = pane.querySelector('[data-unbound]');
    // 正推产物代码未落地，没绑定属正常：不标橙色虚线、不弹计数，和 validate 口径一致
    if (!['reverse', 'both'].includes(String(data.mode || 'forward'))) {
      if (chipPre) { chipPre.hidden = true; chipPre.innerHTML = ''; }
      return;
    }
    var miss = [];
    Array.prototype.slice.call(svg.querySelectorAll('g.node')).forEach(function(g){
      if (!bindOk(binds[mmdId(g)])) { g.classList.add('lg-unbound'); miss.push(nodeLabel(g)); }
    });
    var chip = pane.querySelector('[data-unbound]');
    if (!chip) return;
    if (!miss.length){ chip.hidden = true; chip.innerHTML = ''; return; }
    chip.hidden = false;
    chip.innerHTML = '<b>' + miss.length + ' 个形状没交代</b><button type="button">看是哪些</button>';
    chip.querySelector('button').addEventListener('click', function(){
      var btn = pane.querySelector('[data-act="mode"]');
      if (btn && !pane.classList.contains('is-interactive')) btn.click();
      var first = null;
      Array.prototype.slice.call(svg.querySelectorAll('g.node.lg-unbound')).forEach(function(g){
        g.classList.remove('lg-off'); if (!first) first = g;
      });
      if (first){
        paintSingle(svg, first);
        pane.__sel = first;
        drawerForNode(pane, first);
      }
    });
  }
  /** 只亮这一个节点，别的全压暗：点谁就看谁 */
  function paintSingle(svg, target){
    clearPaint(svg);
    Array.prototype.slice.call(svg.querySelectorAll('g.node, g.cluster')).forEach(function(g){
      g.classList.add(g === target ? 'lg-hit' : 'lg-off');
    });
    Array.prototype.slice.call(svg.querySelectorAll('path.flowchart-link, path.transition, g.edgePaths > path, g.edgePath > path')).forEach(function(p){
      p.classList.add('lg-off');
    });
  }
  document.addEventListener('keydown', function(ev){
    if (ev.key === 'Escape') closeDrawer();
  });

  // ---- 图例 ↔ 图形：点图例亮同类，点图回指图例 ----
  function legKeys(legendEl){
    return Array.prototype.slice.call(legendEl.querySelectorAll('[data-k]')).map(function(b){ return b.getAttribute('data-k'); });
  }
  function norm(k, ks){
    if (!k) return null;
    if (ks.indexOf(k) >= 0) return k;
    if (k === 'capsule' && ks.indexOf('state') >= 0) return 'state';
    if (k === 'state' && ks.indexOf('capsule') >= 0) return 'capsule';
    return null;
  }
  function keyOfNode(g, ks){
    if (g.classList && g.classList.contains('cluster')) return norm('group', ks);
    var id = g.getAttribute('id') || '';
    if (g.querySelector('rect.note') || /note/i.test(id)) return norm('note', ks);
    if (g.querySelector('polygon')) return norm('diamond', ks);
    var circ = g.querySelectorAll('circle, ellipse');
    if (circ.length >= 2) return norm('final', ks);
    if (circ.length === 1) return norm('dot', ks);
    var r = g.querySelector('rect');
    if (r){
      var rx = parseFloat(r.getAttribute('rx') || '0') || 0;
      var h = parseFloat(r.getAttribute('height') || '0') || 0;
      var round = rx >= 8 && (!h || rx >= h / 2 - 1.5);
      return norm(round ? 'capsule' : 'rect', ks) || norm('state', ks);
    }
    return norm('rect', ks) || norm('state', ks);
  }
  function keyOfEdge(p, ks){
    var st = window.getComputedStyle(p);
    var dash = st.strokeDasharray || '';
    var w = parseFloat(st.strokeWidth || '1') || 1;
    if (dash && dash !== 'none') return norm('dashed', ks) || norm('line', ks);
    if (w >= 3.2) return norm('bold', ks) || norm('line', ks);
    return norm('line', ks) || norm('bold', ks);
  }
  function clearPaint(svg){
    Array.prototype.slice.call(svg.querySelectorAll('.lg-hit, .lg-off')).forEach(function(n){
      n.classList.remove('lg-hit'); n.classList.remove('lg-off');
    });
  }
  function paint(svg, ks, key){
    clearPaint(svg);
    if (!key) return;
    Array.prototype.slice.call(svg.querySelectorAll('g.node, g.cluster')).forEach(function(g){
      g.classList.add(keyOfNode(g, ks) === key ? 'lg-hit' : 'lg-off');
    });
    Array.prototype.slice.call(svg.querySelectorAll('path.flowchart-link, path.transition, g.edgePaths > path, g.edgePath > path')).forEach(function(p){
      p.classList.add(keyOfEdge(p, ks) === key ? 'lg-hit' : 'lg-off');
    });
  }
  function paneOf(el){ return el && el.closest ? el.closest('.pane') : null; }
  function pressOnly(legendEl, cell){
    Array.prototype.slice.call(legendEl.querySelectorAll('[data-k]')).forEach(function(b){ b.setAttribute('aria-pressed', 'false'); });
    if (cell) cell.setAttribute('aria-pressed', 'true');
  }
  document.addEventListener('click', function(ev){
    var pane, legendEl, svg, ks, key;
    var cell = ev.target.closest && ev.target.closest('.legend [data-k]');
    if (cell){
      legendEl = cell.closest('.legend'); pane = paneOf(legendEl);
      if (!pane || !pane.classList.contains('is-interactive')) return;
      svg = pane.querySelector('.canvas svg');
      if (!svg) return;
      ks = legKeys(legendEl); key = cell.getAttribute('data-k');
      var on = cell.getAttribute('aria-pressed') === 'true';
      pressOnly(legendEl, on ? null : cell);
      pane.__sel = null; // 类别筛选和单形状选中不共存
      closeDrawer();
      if (on) clearPaint(svg); else paint(svg, ks, key);
      return;
    }
    var g = ev.target.closest && ev.target.closest('g.node, g.cluster');
    if (!g) {
      // 点是空白、抽屉、源码块、侧栏：抽屉收起来，选中态也一起清掉
      var drawer = ev.target.closest && ev.target.closest('#fad-drawer');
      var btnHit = ev.target.closest && ev.target.closest('button, a, summary, input, select, textarea, details');
      if (drawer || btnHit) return;
      var openDrawer = document.getElementById('fad-drawer');
      if (!openDrawer) return;
      closeDrawer();
      Array.prototype.slice.call(document.querySelectorAll('.pane')).forEach(function(p){
        if (!p.__sel) return;
        var svgP = p.querySelector('.canvas svg');
        p.__sel = null;
        if (svgP) clearPaint(svgP);
      });
      return;
    }
    pane = paneOf(g); legendEl = pane && pane.querySelector('.legend');
    svg = g.closest ? g.closest('svg') : null;
    if (!legendEl || !svg || !pane.classList.contains('is-interactive')) return;
    ks = legKeys(legendEl); key = keyOfNode(g, ks);
    // 图例里没有的形状（起点椭圆、复合状态等）也照样能点开：解释不该因为图例缺项就消失
    // 选中哪个形状只看它自己，和"按类别筛选"互不覆盖
    if (pane.__sel === g){ pane.__sel = null; clearPaint(svg); closeDrawer(); return; }
    pane.__sel = g;
    pressOnly(legendEl, null);
    paintSingle(svg, g);
    drawerForNode(pane, g);
  });
  document.addEventListener('click', function(ev){
    var btn = ev.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.getAttribute('data-act');
    if (act === 'drawer-close'){ closeDrawer(); return; }
    if (act === 'focus'){
      var focusUrl = new URL(window.location.href);
      focusUrl.searchParams.set('focus', '1');
      window.open(focusUrl.toString(), '_blank');
      return;
    }
    if (act === 'mode'){
      var cls = btn.getAttribute('data-class');
      var paneM = document.querySelector('.pane[data-class="' + cls + '"]');
      if (!paneM) return;
      var on = paneM.classList.toggle('is-interactive');
      btn.textContent = on ? '退出交互' : '交互模式';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      try { localStorage.setItem('fad.interactive', on ? '1' : '0'); } catch (e0) {}
      if (!on){
        var svgM = paneM.querySelector('.canvas svg');
        if (svgM) clearPaint(svgM);
        var legM = paneM.querySelector('.legend');
        if (legM) pressOnly(legM, null);
      }
      return;
    }
    if (act === 'copy'){
      var src = document.getElementById(btn.getAttribute('data-target'));
      var text = src ? (src.querySelector('pre') || src).textContent : '';
      navigator.clipboard.writeText(text).then(function(){ btn.textContent = '已复制'; setTimeout(function(){btn.textContent='复制 Mermaid';}, 1400); });
    }
    if (act === 'svg'){
      var cls = btn.getAttribute('data-class');
      var canvas = document.querySelector('[data-canvas="' + cls + '"]');
      var svg = canvas && canvas.querySelector('svg');
      if (!svg) return;
      var clone = svg.cloneNode(true);
      Array.prototype.slice.call(clone.querySelectorAll('.lg-hit, .lg-off')).forEach(function(n){
        n.classList.remove('lg-hit'); n.classList.remove('lg-off');
      });
      // 导出的是独立 SVG 文件，浏览器按 XML 解析：HTML 序列化留下的 <br> 会报标签不匹配。
      // 先去掉 foreignObject 里显式的 xmlns，让 XMLSerializer 统一补一次命名空间声明，避免重复属性。
      Array.prototype.slice.call(clone.querySelectorAll('foreignObject [xmlns]')).forEach(function(n){
        n.removeAttribute('xmlns');
      });
      var markup = new XMLSerializer().serializeToString(clone);
      var blob = new Blob([markup], {type:'image/svg+xml;charset=utf-8'});
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = cls + '.svg'; a.click();
      setTimeout(function(){URL.revokeObjectURL(a.href);}, 2000);
    }
  });
  (async function(){
    var pref = '0';
    try { pref = localStorage.getItem('fad.interactive') || '0'; } catch (e1) {}
    if (pref === '1'){
      Array.prototype.slice.call(document.querySelectorAll('.pane')).forEach(function(p){
        var b = p.querySelector('[data-act="mode"]');
        if (!b) return;
        p.classList.add('is-interactive');
        b.textContent = '退出交互'; b.setAttribute('aria-pressed', 'true');
      });
    }
    await renderDocs(); await renderAll();
    Array.prototype.slice.call(document.querySelectorAll('.pane[data-class] .canvas svg')).forEach(function(svg){
      var pane = svg.closest('.pane');
      if (pane) markUnbound(svg, pane);
    });
  })();
})();
</script>
</body></html>`;
}

function humanStamp(v) {
  const m = String(v || '').match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}` : String(v || '');
}

function send(res, status, body, type = 'text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function serveStatic(res, baseDir, rel) {
  const p = path.resolve(baseDir, '.' + rel);
  if (!p.startsWith(baseDir + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
  fs.readFile(p, (err, buf) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    const ext = path.extname(p).toLowerCase();
    const type =
      ext === '.js' ? 'text/javascript; charset=utf-8' :
      ext === '.css' ? 'text/css; charset=utf-8' :
      ext === '.svg' ? 'image/svg+xml' :
      ext === '.mmd' || ext === '.md' || ext === '.json' ? 'text/plain; charset=utf-8' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  try {
    if (pathname.startsWith('/assets/')) return serveStatic(res, ASSETS_DIR, pathname.slice('/assets'.length));
    if (pathname.startsWith('/raw/')) return serveStatic(res, ACTIVE_ROOT, pathname.slice('/raw'.length));

    const port = server.address().port;

    if (pathname === '/api/index.json') {
      const sections = [];
      for (const [key, dir] of ROOTS) {
        const nodes = await listNodes(dir);
        sections.push({ key, dir, isDefault: dir === ROOT, nodes });
      }
      const slim = sections.map((s) => ({
        key: s.key,
        dir: s.dir,
        default: s.isDefault,
        nodes: s.nodes.map((n) => ({ rel: n.rel, title: n.title, kind: n.kind, mode: n.mode, parent: n.parent })),
      }));
      const flat = sections.flatMap((s) => s.nodes.map((n) => ({ ...n, root: s.key })));
      return send(
        res,
        200,
        // host 必须上报：别的进程要靠它判断「这个端口上的实例监听的是不是我要的地址」
        JSON.stringify({ root: ROOT, pid: process.pid, host: args.host, roots: slim, nodes: flat, features: flat }, (k, v) => (k === 'manifest' ? undefined : v), 2),
        'application/json; charset=utf-8'
      );
    }

    if (pathname === '/' || pathname === '/index.html') {
      const cls = url.searchParams.get('class');
      const slug = url.searchParams.get('feature');
      const parent = url.searchParams.get('parent');
      const wantRoot = url.searchParams.get('root');
      const rootDir = wantRoot ? ROOTS.get(wantRoot) : ROOT;

      if (wantRoot && !rootDir) return send(res, 404, `未知产物根：${esc(wantRoot)}<br/><a href="/">回到索引</a>`);
      ACTIVE_ROOT = rootDir;
      ACTIVE_QS = rootDir === ROOT ? '' : `&root=${wantRoot}`;

      // 旧链接兼容：全览与已下线的「技术实现链路图」都跳到程序流程图，别让外部引用失效
      if (cls === 'all' || cls === 'tech-pipeline') {
        const rel = resolveRel(slug, parent);
        return redirect(res, `/?class=program-flowchart${rel ? `&feature=${encodeURIComponent(rel)}${ACTIVE_QS}` : ''}`);
      }
      // 只给 feature 不给 class：直接进该节点的程序流程图
      if (!cls && slug) {
        const rel = resolveRel(slug, parent);
        if (rel) return redirect(res, `/?class=program-flowchart&feature=${encodeURIComponent(rel)}${ACTIVE_QS}`);
      }

      if (cls) {
        if (!CLASS_IDS.has(cls)) return send(res, 404, `未知产物类型：${esc(cls)}`);
        let rel = resolveRel(slug, parent);

        // 没指定节点：在当前根里挑，挑不出来给选择页
        if (!rel) {
          const nodes = await listNodes(rootDir);
          if (nodes.length === 1) rel = nodes[0].rel;
          else {
            const leaves = nodes.filter((n) => n.kind === 'feature');
            if (leaves.length === 1) rel = leaves[0].rel;
            else return send(res, 200, renderPicker(nodes, cls, port));
          }
        }

        let node = await loadNode(rel, rootDir);

        // 当前根没有这个 rel：如果本机别的根有，就在这个端口里渲染它，不跳端口
        if (!node) {
          for (const [key, dir] of ROOTS) {
            if (dir === rootDir) continue;
            const alt = await loadNode(rel, dir);
            if (alt) {
              ACTIVE_ROOT = dir;
              ACTIVE_QS = dir === ROOT ? '' : `&root=${key}`;
              node = alt;
              break;
            }
          }
        }

        if (!node) {
          return send(
            res,
            404,
            `未找到产物：${esc(rel)}<br/><a href="/">回到索引</a>（索引页列出本机所有产物根）`
          );
        }
        return send(res, 200, renderFeature(node, cls, port, url.searchParams.get('focus') === '1'));
      }

      const sections = [];
      for (const [key, dir] of ROOTS) {
        sections.push({ key, dir, isDefault: dir === ROOT, nodes: await listNodes(dir) });
      }
      return send(res, 200, renderIndex(sections, port));
    }

    return send(res, 404, `not found：${esc(pathname)}<br/><a href="/">回到索引</a>`);
  } catch (e) {
    console.error(e);
    return send(res, 500, `内部错误：${esc(e.message)}`, 'text/plain');
  }
});

function pickPort() {
  return 40000 + Math.floor(Math.random() * 19000);
}

async function listen(port) {
  return new Promise((resolve, reject) => {
    const onErr = (e) => {
      server.off('listening', onOk);
      reject(e);
    };
    const onOk = () => {
      server.off('error', onErr);
      resolve(server.address().port);
    };
    server.once('error', onErr);
    server.once('listening', onOk);
    server.listen(port, args.host);
  });
}

async function tryListen(port) {
  try {
    return await listen(port);
  } catch {
    return null;
  }
}

// ---------- 端口与产物根记录：一个进程、一个端口、挂所有根 ----------

const CACHE_DIR = path.resolve(__dirname, '..', '.cache');
const GLOBAL_FILE = path.join(CACHE_DIR, 'serve.json');
const HISTORY_DIR = path.join(CACHE_DIR, 'ports'); // 旧版按目录记录，只用来捡回历史产物根

function loadGlobal() {
  if (args.ephemeral) return null;
  try {
    const j = JSON.parse(fs.readFileSync(GLOBAL_FILE, 'utf8'));
    return j && j.port ? j : null;
  } catch {
    return null;
  }
}

function saveGlobal(g) {
  if (args.ephemeral) return;
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(GLOBAL_FILE, JSON.stringify(g, null, 2) + '\n');
  } catch {}
}

function dropGlobal() {
  if (args.ephemeral) return;
  const g = loadGlobal();
  if (g && g.pid === process.pid) {
    try {
      fs.unlinkSync(GLOBAL_FILE);
    } catch {}
  }
}

/** 以前起过服务的其它产物根，一并挂上来，省得为每个根源各起一个进程 */
function adoptHistoryRoots() {
  if (args.ephemeral || args.noAdopt) return [];
  const adopted = [];
  try {
    for (const f of fs.readdirSync(HISTORY_DIR)) {
      if (!f.endsWith('.json')) continue;
      try {
        const j = JSON.parse(fs.readFileSync(path.join(HISTORY_DIR, f), 'utf8'));
        if (j && typeof j.dir === 'string' && fs.existsSync(j.dir) && !ROOTS.has(rootKeyOf(j.dir))) {
          registerRoot(j.dir);
          adopted.push(j.dir);
        }
      } catch {}
    }
  } catch {}
  return adopted;
}
const adopted = adoptHistoryRoots();

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function probe(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/index.json`, { signal: AbortSignal.timeout(900) });
    if (!r.ok) return { mine: false, busy: true };
    const j = await r.json();
    if (Array.isArray(j?.nodes) && typeof j?.root === 'string') {
      // host 一并取回：没有 host 字段的旧实例一律按回环算（它当时候印的就是 127.0.0.1 链接）
      return { mine: true, root: j.root, pid: j.pid, host: typeof j?.host === 'string' ? j.host : '127.0.0.1', roots: (j.roots || []).map((x) => x.dir), busy: true };
    }
    return { mine: false, busy: true };
  } catch {
    return { mine: false, busy: false };
  }
}

/** 这个端口上的服务是不是"我们这套产物根" */
function isOurService(pr) {
  if (!pr || !pr.mine) return false;
  const ours = [...ROOTS.values()];
  if (pr.root === ROOT) return true;
  if (!pr.roots || !pr.roots.length) return false;
  return ours.every((d) => pr.roots.includes(d));
}

/** 实例监听范围是否覆盖本次请求：全网卡覆盖一切，其余地址只覆盖自身 */
function hostCovers(running, want) {
  return running === '0.0.0.0' || running === want;
}

const global = loadGlobal();
let prevPort = null;

function announceReuse(port, pid, startedAt) {
  const base0 = `http://${args.host === '0.0.0.0' ? '127.0.0.1' : args.host}:${port}`;
  console.log(`\n✔ 复用已在运行的服务  ${base0}`);
  console.log(`  挂载产物根  ${ROOTS.size} 个`);
  for (const d of ROOTS.values()) console.log(`    · ${d}`);
  if (pid) console.log(`  进程        PID ${pid}（${startedAt || '启动时间未知'}）`);
  console.log(`  索引        ${base0}/`);
  for (const ip of lanAddresses()) console.log(`  局域网      http://${ip}:${port}/`);
  console.log('\n  没有新起进程，也没占用新端口。要重启请加 --force 或 --kill-old。\n');
  if (args.open) exec(`open "${base0}/"`);
  process.exit(0);
}

if (global && !args.force && !args.killOld && (args.port === null || args.port === global.port)) {
  if (alive(global.pid) || true) {
    const pr = await probe(global.port);
    if (isOurService(pr) && hostCovers(pr.host || '127.0.0.1', args.host)) announceReuse(global.port, pr.pid, global.startedAt);
    prevPort = global.port;
  }
}

if (args.killOld) {
  const scan = [...new Set([global?.port, ...Array.from({ length: 12 }, (_, i) => 4567 + i)].filter(Boolean))];
  const killed = [];
  for (const p of scan) {
    const pr = await probe(p);
    if (isOurService(pr)) {
      if (pr.pid) {
        try {
          process.kill(pr.pid, 'SIGTERM');
        } catch {}
      }
      killed.push(p);
    }
  }
  if (killed.length) {
    await new Promise((r) => setTimeout(r, 700));
    console.log(`  已关闭旧实例：${killed.join(', ')}`);
  }
  prevPort = null;
}

// 候选端口：上次的先用，其次 4567 起的连续段，最后随机
const candidates = [];
if (args.port !== null) candidates.push(args.port);
else {
  if (global?.port) candidates.push(global.port);
  for (let p = 4567; p <= 4578; p++) candidates.push(p);
  candidates.push(pickPort());
}

let actualPort = null;
for (const p of [...new Set(candidates)]) {
  // 端口被占但占它的正是我们这套根 → 监听范围覆盖本次请求就直接复用；
  // 盖不住（比如旧版回环实例）就静默替换它，保证端口上的一定按本次请求监听
  if (!args.force && p !== 0) {
    const pr = await probe(p);
    if (isOurService(pr)) {
      if (hostCovers(pr.host || '127.0.0.1', args.host)) announceReuse(p, pr.pid, '之前启动');
      if (pr.pid) {
        try {
          process.kill(pr.pid, 'SIGTERM');
          await new Promise((r) => setTimeout(r, 700));
        } catch {}
      }
    }
  }
  const got = await tryListen(p);
  if (got !== null) {
    actualPort = got;
    break;
  }
}

if (actualPort === null) {
  console.error('✘ 找不到可用端口。用 --port 指定一个，或先关掉旧进程。');
  process.exit(1);
}

saveGlobal({ port: actualPort, pid: process.pid, startedAt: new Date().toISOString(), roots: [...ROOTS.values()] });

const base = `http://${args.host === '0.0.0.0' ? '127.0.0.1' : args.host}:${actualPort}`;

function lanAddresses() {
  const out = [];
  const nets = os.networkInterfaces();
  for (const arr of Object.values(nets)) {
    for (const a of arr || []) {
      if (a.family === 'IPv4' && !a.internal) out.push(a.address);
    }
  }
  return out;
}
const nodes = await listNodes();
const products = nodes.filter((n) => n.kind === 'product');
const leaves = nodes.filter((n) => n.kind === 'feature');

console.log(`\n✔ 规格·架构 渲染服务已启动  ${base}`);
console.log(`  产物根目录  ${ROOT}`);
console.log(`  索引        ${base}/`);
console.log(`  资产        ${ROOTS.size} 个产物根 · ${products.length} 个产品 · ${leaves.length} 个功能`);
for (const d of ROOTS.values()) console.log(`    · ${d}`);
console.log(`  端口        ${actualPort}（${String(prevPort) === String(actualPort) ? '沿用上次的' : '固定用这个'}，下次启动直接复用）`);
if (args.host === '0.0.0.0') {
  for (const ip of lanAddresses()) console.log(`  局域网      http://${ip}:${actualPort}/`);
}
for (const n of nodes.slice(0, 10)) {
  console.log(`  · ${n.kind === 'product' ? '[产品]' : '  └ '} ${String(n.title).padEnd(16, ' ')} ${base}/?class=program-flowchart&feature=${encodeURIComponent(n.rel)}${ACTIVE_QS}`);
}
if (nodes.length > 10) console.log(`  … 其余 ${nodes.length - 10} 个见索引页`);
console.log('');

if (args.open) exec(`open "${base}/"`);

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    console.log('\n已停止。');
    server.close(() => process.exit(0));
  });
}
