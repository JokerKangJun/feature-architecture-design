/**
 * 形状索引：从 .mmd 里抽出"每一个具体形状"的 id 与标签，并把 %% @bind 的绑定挂上去。
 * validate 与 serve 用同一套解析，避免"体检说绑了、页面上却是未登记"。
 */

const SHAPE_HEAD = '(\\[\\[|\\[\\(|\\[\\/|\\(\\[|\\(\\(|\\{\\{|\\[|\\(|\\{)'; // 各种形状开括号

/** flowchart / graph 的节点定义：行首 id + 形状开括号，或箭头后紧跟的定义 */
function flowchartNodes(src) {
  const out = new Map();
  const defs = [];
  for (const line of src.split('\n')) {
    const t = line.trim();
    if (!t || t.startsWith('%%') || t.startsWith('subgraph') || /^end\b/.test(t)) continue;
    // 一行里可能既有定义又有引用：把每个 "<id><shape>" 都抓出来
    const re = new RegExp(`([A-Za-z_][\\w-]*)\\s*` + SHAPE_HEAD, 'g');
    let m;
    while ((m = re.exec(t))) {
      const id = m[1];
      // 排除关键字误判
      if (/^(subgraph|end|style|classDef|class|linkStyle|click|direction|flowchart|graph)$/.test(id)) continue;
      // 形状后面的标签：到配对的闭括号为止（够用即可，取到 ] 或 ) 前）
      const rest = t.slice(m.index + m[0].length);
      const label = (rest.match(/^["']?([^\]\)\}\|"]{0,60})/) || [, ''])[1].trim();
      defs.push({ id, label });
    }
  }
  for (const d of defs) if (!out.has(d.id)) out.set(d.id, d.label);
  // 标签统一成人类可读：去掉 <br/> 与包裹的引号
  for (const [k, v] of out) out.set(k, cleanLabel(v));
  return out;
}

/** stateDiagram-v2 的状态名（排除 [*]） */
function stateNodes(src) {
  const out = new Map();
  const alias = new Map();
  for (const m of src.matchAll(/^\s*state\s+"([^"]+)"\s+as\s+([A-Za-z_][\w-]*)/gm)) alias.set(m[2], m[1]);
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
  return out;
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

/** 返回 Map<id, {label, binds:{api:[],table:[],stack:[],func:[],none:[]}}> */
export function shapeIndex(src) {
  const kind = diagramKind(src);
  const nodes = kind === 'state' ? stateNodes(src) : kind === 'flow' ? flowchartNodes(src) : new Map();
  const binds = new Map();
  for (const m of src.matchAll(/%%\s*@bind\s+([\w.:-]+)\s+(.+)$/gm)) {
    const id = m[1];
    const kv = binds.get(id) || { api: [], table: [], stack: [], func: [], none: [] };
    for (const p of m[2].matchAll(/(api|table|stack|func|none)\s*=\s*"([^"]*)"/g)) {
      const v = p[2].trim();
      if (v && kv[p[1]]) kv[p[1]].push(v);
    }
    binds.set(id, kv);
  }
  const out = new Map();
  for (const [id, label] of nodes) {
    out.set(id, { label, binds: binds.get(id) || null });
  }
  // @bind 指向了图里不存在的 id：单独暴露，validate 要报
  const dangling = [...binds.keys()].filter((k) => !nodes.has(k));
  return { kind, nodes: out, dangling, binds };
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
