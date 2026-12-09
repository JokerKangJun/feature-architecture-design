/**
 * 形状索引与图模型：从 .mmd 里抽出每一个形状、@note、@bind、边与分组。
 * validate（门禁）、serve（抽屉解释）、selftest（fixture）共用这一份解析，
 * 避免"门禁认出 27 个、抽屉只认 17 个"这种两套解析器各自理解同一份源码的问题。
 *
 * 同时暴露三类结构错误：@bind/@note 悬空、同 id 多标签、状态 id 重复声明。
 */

const SHAPE_HEAD = '(\\[\\[|\\[\\(|\\[\\/|\\(\\[|\\(\\(|\\{\\{|\\[|\\(|\\{)';

/** flowchart / graph 的节点定义：行首 id + 形状开括号，或箭头后紧跟的定义 */
function flowchartNodes(src) {
  const out = new Map();
  const defs = [];
  const conflicts = [];
  for (const line of src.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('%%') || t.startsWith('subgraph') || /^end\b/.test(t)) continue;
    // 一行里可能既有定义又有引用：把每个 "<id><shape>" 都抓出来
    const re = new RegExp(`([A-Za-z_][\\w-]*)\\s*` + SHAPE_HEAD, 'g');
    let m;
    while ((m = re.exec(t))) {
      const id = m[1];
      // 排除关键字误判
      if (/^(subgraph|end|style|classDef|class|linkStyle|click|direction)$/.test(id)) continue;
      // 形状后面的标签：到配对的闭括号为止（够用即可，取到 ] 或 ) 前）
      const rest = t.slice(m.index + m[0].length);
      const label = cleanLabel((rest.match(/^["']?([^\]\)\}\|"]{0,60})/) || [, ''])[1]);
      defs.push({ id, label });
    }
  }
  for (const d of defs) {
    if (!out.has(d.id)) out.set(d.id, d.label);
    else if (d.label && out.get(d.id) && d.label !== out.get(d.id)) {
      conflicts.push({ id: d.id, first: out.get(d.id), second: d.label });
    }
  }
  return { nodes: out, conflicts };
}

/** stateDiagram-v2 的状态名（排除 [*]） */
function stateNodes(src) {
  const out = new Map();
  const alias = new Map();
  const aliasDecls = new Map();
  const duplicateAliases = [];
  for (const m of src.matchAll(/^\s*state\s+"([^"]+)"\s+as\s+([A-Za-z_][\w-]*)/gm)) {
    const id = m[2];
    const label = m[1];
    if (aliasDecls.has(id)) duplicateAliases.push({ id, first: aliasDecls.get(id), second: label });
    else aliasDecls.set(id, label);
    alias.set(id, label);
  }
  for (const line of src.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('%%') || t.startsWith('note') || /^end\b/.test(t)) continue;
    // 这一层只取边两侧的状态名；stateDiagram 头、别名声明、样式声明都不是状态
    if (/^(state\s|stateDiagram|direction|classDef|class\s|style\s)/.test(t)) continue;
    const arrow = t.split('-->');
    const sides = [arrow[0], arrow[1] ?? ''];
    sides.forEach((side, i) => {
      if (!side) return;
      let s = side.trim();
      if (i === 1) s = s.split(':')[0].trim(); // 去掉边标签
      s = (s.match(/^([A-Za-z_][\w-]*)/) || [])[1];
      if (!s || s === '[*]') return;
      if (!out.has(s)) out.set(s, cleanLabel(alias.get(s) || s));
    });
  }
  return { nodes: out, duplicateAliases };
}

function cleanLabel(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/["']/g, '')
    .trim();
}

export function diagramKind(src) {
  const head = (src.match(/^\s*(?:%\%.*\n\s*)*([A-Za-z][\w-]*)/) || [, ''])[1];
  if (/^stateDiagram/.test(head)) return 'state';
  if (/^(flowchart|graph)$/.test(head)) return 'flow';
  return 'other';
}

/**
 * 解析 @bind / @note 注释。正则边界只有这一处，门禁与页面共用。
 * 不要求注释在行首——SKILL 里两种缩进都出现过，双标从这里根除。
 */
export function parseMarks(src) {
  const binds = new Map();
  for (const m of String(src || '').matchAll(/%%\s*@bind\s+([\w.:-]+)\s+(.+)$/gm)) {
    const id = m[1];
    const kv = binds.get(id) || { api: [], table: [], stack: [], func: [], none: [] };
    for (const p of m[2].matchAll(/(api|table|stack|func|none)\s*=\s*"([^"]*)"/g)) {
      const v = p[2].trim();
      if (v && kv[p[1]]) kv[p[1]].push(v);
    }
    binds.set(id, kv);
  }
  const notes = new Map();
  const duplicateNotes = [];
  for (const m of String(src || '').matchAll(/%%\s*@note\s+([\w.:-]+)\s+(.+)$/gm)) {
    const id = m[1];
    const text = m[2].replace(/^["'「]|["'」]$/g, '').trim();
    if (notes.has(id)) duplicateNotes.push({ id, first: notes.get(id), second: text });
    else notes.set(id, text);
  }
  return { binds, notes, duplicateNotes };
}

/** 返回 Map<id, {label, note, binds:{api:[],table:[],stack:[],func:[],none:[]}}> */
export function shapeIndex(src) {
  const kind = diagramKind(src);
  const parsed = kind === 'state' ? stateNodes(src) : kind === 'flow' ? flowchartNodes(src) : { nodes: new Map(), conflicts: [], duplicateAliases: [] };
  const nodes = parsed.nodes;
  const { binds, notes, duplicateNotes } = parseMarks(src);
  const out = new Map();
  for (const [id, label] of nodes) {
    out.set(id, { label, note: notes.get(id) || '', binds: binds.get(id) || null });
  }
  // @bind / @note 指向了图里不存在的 id：单独暴露，validate 要报
  const dangling = [...binds.keys()].filter((k) => !nodes.has(k));
  const danglingNotes = [...notes.keys()].filter((k) => !nodes.has(k));
  return {
    kind,
    nodes: out,
    dangling,
    binds,
    notes,
    danglingNotes,
    duplicateNotes,
    conflicts: parsed.conflicts || [],
    duplicateAliases: parsed.duplicateAliases || [],
  };
}

// ===================== 图模型：抽屉与 fixture 的单一事实来源 =====================

/** 单个端点：A[文本] / A(文本) / A{文本} / [*]；id 允许连字符 */
function nodeRef(tok) {
  const t = String(tok || '').trim();
  if (!t) return null;
  if (t === '[*]') return { id: '[*]', text: '' };
  const r = t.match(/^([A-Za-z_][\w-]*)\s*(?:\[+([^\]]*)\]+|\(+([^)]*)\)+|\{+([^}]*)\}+)?$/);
  if (!r) return null;
  let text = String(r[2] || r[3] || r[4] || '');
  text = text.replace(/^["']+|["']+$/g, '').replace(/^\[+|\]+$/g, '').replace(/^["']+|["']+$/g, '').replace(/<br\s*\/?>/gi, ' ').trim();
  return { id: r[1], text };
}

/** 按箭头切段；引号内的 - / > 不当箭头。产出严格 node/arrow 交替的 token 序列。 */
function tokenizeArrows(s) {
  const parts = [];
  let buf = '', i = 0, quote = '';
  while (i < s.length) {
    const ch = s[i];
    if (quote) {
      if (ch === quote) quote = '';
      buf += ch; i++; continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; i++; continue; }
    const rest = s.slice(i);
    const am = rest.match(/^(<-->|==>|-\.->|-\.-|-{3,}>|-->|--o|--x|->>|===)/);
    if (am) {
      if (buf.trim()) parts.push({ t: 'node', v: buf.trim() });
      buf = '';
      let label = '', after = rest.slice(am[0].length);
      const lm = after.match(/^\|([^|]*)\|/);
      if (lm) { label = lm[1].trim(); after = after.slice(lm[0].length); }
      parts.push({ t: 'arrow', v: am[0], label });
      i += am[0].length + (lm ? lm[0].length : 0);
      continue;
    }
    buf += ch; i++;
  }
  if (buf.trim()) parts.push({ t: 'node', v: buf.trim() });
  return parts;
}

/**
 * 一行 → 多条边。支持一行多跳：
 *   C -- 否 --> C1["直接拒绝"] --> Z1([结束])   →  C→C1(否) + C1→Z1
 *   D1 -.->|"异步：30 分钟超时"| D2 --> Z2        →  D1→D2(异步) + D2→Z2
 *   状态图 [*] --> Pending: 创建订单              →  [*]→Pending(创建订单)
 * 旧实现一行只认一条边，链式写法整行丢弃，抽屉因此吞掉整条否决分支。
 */
function parseEdges(line, kind) {
  let s = String(line).replace(/%%.*$/, '').trim();
  if (!s) return [];
  // -- 条件 --> 统一成 -->|条件|
  s = s.replace(/--\s+([^>]+?)\s+-->/g, (_, t) => `-->|${t.trim()}|`);
  const parts = tokenizeArrows(s);
  // 状态图尾标签只从最后一个箭头后的节点段剥离。
  // 不能对整行做括号判断：[*] --> Pending: 创建订单 的左半段含 [，
  // 旧实现因此把整行当 tokenize 失败，起点/终态边全部丢失。
  let tailLabel = '';
  if (kind === 'state' && parts.length && parts[parts.length - 1].t === 'node') {
    const last = parts.length - 1;
    const cm = parts[last].v.match(/^(.*?)\s*:\s*([^:]+)$/);
    if (cm && (cm[1].trim() === '[*]' || !/[\[\(\{]/.test(cm[1]))) {
      tailLabel = cm[2].trim();
      parts[last] = { t: 'node', v: cm[1].trim() };
    }
  }
  const edges = [];
  for (let i = 0; i + 2 < parts.length; i += 2) {
    const a = parts[i], ar = parts[i + 1], b = parts[i + 2];
    if (a.t !== 'node' || ar.t !== 'arrow' || b.t !== 'node') continue;
    const from = nodeRef(a.v), to = nodeRef(b.v);
    if (!from || !to) continue;
    let label = ar.label.replace(/^["']+|["']+$/g, '').trim();
    if (!label && i + 2 === parts.length - 1) label = tailLabel;
    edges.push({ from: from.id, fromText: from.text, to: to.id, toText: to.text, label });
  }
  return edges;
}

/**
 * 从 .mmd 还原图结构：{ kind, nodes:{id:label}, groups:{id:title}, groupOf:{id:groupId}, edges:[] }
 * nodes 直接复用 shapeIndex 的节点集，保证"门禁认出的形状 = 抽屉能解释的形状"。
 */
export function graphModel(src) {
  const kind = diagramKind(src);
  const parsed = kind === 'state' ? stateNodes(src) : kind === 'flow' ? flowchartNodes(src) : { nodes: new Map() };
  const nodes = {};
  for (const [id, label] of parsed.nodes) nodes[id] = label;
  const groups = {}, groupOf = {}, edges = [];
  const stack = [];
  let inNote = false;
  for (const raw of String(src || '').split(/\r?\n/)) {
    const line = String(raw).replace(/%%.*$/, '').trim();
    if (!line) continue;
    if (inNote) { if (/^end\s+note$/i.test(line)) inNote = false; continue; }
    if (/^note\b/i.test(line)) { inNote = true; continue; }
    if (/^(stateDiagram(-v2)?|flowchart|graph)\b/i.test(line)) continue;
    if (/^(direction|classDef|class|style|linkStyle|click|accTitle|accDescr|title)\b/i.test(line)) continue;
    if (/^end$/i.test(line) || /^}$/.test(line)) { stack.pop(); continue; }
    // 复合状态
    let m = line.match(/^state\s+"([^"]*)"\s+as\s+([A-Za-z_][\w-]*)\s*\{$/);
    if (m) { groups[m[2]] = m[1]; stack.push(m[2]); continue; }
    m = line.match(/^state\s+([A-Za-z_][\w-]*)\s*\{$/);
    if (m) { groups[m[1]] = m[1]; stack.push(m[1]); continue; }
    // 子图：subgraph id[标题] 与 subgraph 标题 两种写法都支持
    if (/^subgraph\b/i.test(line)) {
      const raw2 = line.replace(/^subgraph\s+/i, '').trim();
      const bm = raw2.match(/^([^\s\[]+)\s*\[\s*"?([^"\]]*)"?\s*\]$/);
      const gid = bm ? bm[1] : raw2.replace(/\s+/g, '_');
      groups[gid] = (bm ? bm[2] || bm[1] : raw2).trim();
      stack.push(gid);
      continue;
    }
    // 状态别名声明
    m = line.match(/^state\s+"([^"]*)"\s+as\s+([A-Za-z_][\w-]*)$/);
    if (m) { if (stack.length) groupOf[m[2]] = stack[stack.length - 1]; continue; }
    // 边：一行多跳
    const es = parseEdges(line, kind);
    if (es.length) {
      for (const e of es) {
        if (stack.length) {
          if (!groupOf[e.from]) groupOf[e.from] = stack[stack.length - 1];
          if (!groupOf[e.to]) groupOf[e.to] = stack[stack.length - 1];
        }
        edges.push(e);
      }
      continue;
    }
  }
  return { kind, nodes, groups, groupOf, edges };
}

/** 一个节点是否算"交代清楚了"：要么 none，要么 stack+func 齐全 */
export function bindGaps(b) {
  if (!b) return ['没有任何 @bind'];
  if (b.none.length) return [];
  const gaps = [];
  if (!b.api.length && !b.table.length) gaps.push('缺 api 或 table');
  if (!b.stack.length) gaps.push('缺 stack');
  if (!b.func.length) gaps.push('缺 func');
  return gaps;
}
