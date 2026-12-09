#!/usr/bin/env node
/**
 * 端到端自检：scaffold → extract → 落产物 → validate → serve → 抓四个链接。
 *
 * 用法：
 *   node selftest.mjs            # 跑完自动清理临时目录
 *   node selftest.mjs --keep      # 保留临时目录，便于人工打开看
 *   node selftest.mjs --open      # 用默认浏览器打开索引页（服务保持运行）
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { get as httpGet } from 'node:http';
import { fileURLToPath } from 'node:url';
import { graphModel, shapeIndex } from './lib-shapes.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL = path.resolve(__dirname, '..');
const EXAMPLE = path.join(SKILL, 'examples', 'order-payment');
const EXPECTED = path.join(EXAMPLE, 'expected', 'shop');

const argv = process.argv.slice(2);
const KEEP = argv.includes('--keep');
const OPEN = argv.includes('--open');

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  const mark = ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`  ${mark}  ${name.padEnd(34, ' ')} ${detail}`);
};

async function exists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function copyInto(src, dest) {
  await fs.mkdir(dest, { recursive: true });
  for (const e of await fs.readdir(src, { withFileTypes: true })) {
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) await copyInto(s, d);
    else await fs.copyFile(s, d);
  }
}

function runNode(args, opts = {}) {
  return spawnSync(process.execPath, args, { encoding: 'utf8', ...opts });
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function getJsonOnce(url) {
  return new Promise((resolve, reject) => {
    // agent:false：换绑会关闭旧实例，绝不能复用旧连接池里的 keep-alive 套接字。
    const req = httpGet(url, { agent: false }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error(`HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.setTimeout(1000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

async function fetchJsonReady(url, accept = () => true, attempts = 30) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      const json = await getJsonOnce(url);
      if (accept(json)) return json;
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`等待 JSON 接口就绪失败：${url}${lastError ? `（${lastError.message}）` : ''}`);
}

function waitForExit(proc, timeout = 4000) {
  if (proc.exitCode !== null || proc.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { proc.off('exit', done); resolve(false); }, timeout);
    function done() { clearTimeout(timer); resolve(true); }
    proc.once('exit', done);
  });
}

function startServe(dir, { host = '0.0.0.0', port = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [path.join(SKILL, 'scripts', 'serve.mjs'), '--dir', dir, '--port', String(port), '--host', host, '--ephemeral', '--no-adopt'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`serve 启动超时\n${buf}`)), 10000);
    const onData = (d) => {
      buf += d.toString();
      const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]), log: () => buf });
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`serve 提前退出（code=${code}）\n${buf}`));
    });
  });
}

async function main() {
  console.log(`\n自检：${SKILL}\n`);

  if (!(await exists(EXPECTED))) {
    console.error(`缺少 golden 产物：${EXPECTED}`);
    process.exit(1);
  }

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'fad-selftest-'));
  const D = path.join(tmp, 'docs', 'spec-arch');
  console.log(`临时工作区：${tmp}\n`);

  // 0. 触发说明：关键文案必须写在触发表里，防改文档时被顺手删掉
  const skillMd = await fs.readFile(path.join(SKILL, 'SKILL.md'), 'utf8');
  const l1Line = skillMd.split('\n').find((l) => l.includes('L1 强触发')) || '';
  const l2Line = skillMd.split('\n').find((l) => l.includes('L2 组合触发')) || '';
  check(
    '功能/产品/业务线同档 L2',
    l2Line.includes('功能') && l2Line.includes('产品') && l2Line.includes('业务线') && !l1Line.includes('业务线'),
    '三者都在 L2 组、都不裸触发'
  );

  // 1. 单元测试：样例代码本身要是绿的
  const t = runNode(['--test', path.join(EXAMPLE, 'test', 'order.test.mjs')], { cwd: EXAMPLE });
  const passLine = (String(t.stdout).match(/# pass (\d+)/) || [])[1];
  const failLine = (String(t.stdout).match(/# fail (\d+)/) || [])[1];
  check('样例单测全绿', t.status === 0, `${passLine || '?'} 通过 / ${failLine || '?'} 失败`);

  // 1b. 图模型 fixture：抽屉用的 graphModel 必须和门禁 shapeIndex 认出同一批形状。
  //     #2 review 撤 Approve 的根因：旧浏览器解析器漏 10 个节点、吞掉整条否决分支。
  const graphFixtures = [
    ['产品级流程图', path.join(EXPECTED, 'program-flowchart.mmd'), 27],
    ['order-pay 流程图', path.join(EXPECTED, 'features', 'order-pay', 'program-flowchart.mmd'), 42],
    ['fulfillment 流程图', path.join(EXPECTED, 'features', 'fulfillment', 'program-flowchart.mmd'), 35],
  ];
  for (const [label, file, expectNodes] of graphFixtures) {
    const src = await fs.readFile(file, 'utf8');
    const g = graphModel(src);
    const idx = shapeIndex(src);
    const gNodes = Object.keys(g.nodes).length;
    check(
      `${label}：图模型与门禁节点数一致`,
      gNodes === idx.nodes.size && gNodes === expectNodes,
      `graph=${gNodes} 门禁=${idx.nodes.size} 预期=${expectNodes} 边=${g.edges.length}`
    );
  }
  const stateGraph = graphModel(await fs.readFile(path.join(EXPECTED, 'state-transition.mmd'), 'utf8'));
  const stateEdge = (from, to, label) => stateGraph.edges.find((e) => e.from === from && e.to === to && e.label === label);
  check(
    '状态图起止边与触发事件完整',
    stateGraph.edges.length === 14 &&
      Boolean(stateEdge('[*]', 'Pending', '订单支付 / 创建订单成功')) &&
      Boolean(stateEdge('Closed', '[*]', '终态')) &&
      Boolean(stateEdge('Refunded', '[*]', '终态')),
    `边=${stateGraph.edges.length}，[*]→Pending、Closed/Refunded→[*] 均保留标签`
  );
  check(
    '状态图节点数与门禁一致',
    Object.keys(stateGraph.nodes).length === shapeIndex(await fs.readFile(path.join(EXPECTED, 'state-transition.mmd'), 'utf8')).nodes.size,
    `graph=${Object.keys(stateGraph.nodes).length}`
  );
  const shopGraph = graphModel(await fs.readFile(path.join(EXPECTED, 'program-flowchart.mmd'), 'utf8'));
  const hasEdge = (a, b, label) => shopGraph.edges.some((e) => e.from === a && e.to === b && (!label || e.label.includes(label)));
  check(
    '链式否定分支未被吞掉',
    hasEdge('C', 'C1', '否') && hasEdge('C1', 'Z1') && hasEdge('D2', 'Z2') && hasEdge('E3', 'Z3'),
    'C→C1(否)→Z1、D2→Z2、E3→Z3 都在'
  );
  check(
    '多跳上的中间节点都进了图',
    ['C1', 'Z1', 'D2', 'Z2', 'E3', 'Z3', 'H1', 'Z4', 'M1', 'Z5'].every((id) => id in shopGraph.nodes),
    '旧实现漏的 10 个节点全部识别'
  );
  const hyphenGraph = graphModel('flowchart TD\n  pre-check{检查?} ---> next_node[下一步]\n');
  check(
    '连字符 id 与 ---> 箭头',
    'pre-check' in hyphenGraph.nodes && hyphenGraph.edges.some((e) => e.from === 'pre-check' && e.to === 'next_node'),
    '门禁认、抽屉也认'
  );
  const sgGraph = graphModel('flowchart TD\n  subgraph 阶段一[阶段一 · 下单]\n    A[甲] --> B[乙]\n  end\n');
  check(
    'subgraph 标题写法可识别',
    Object.keys(sgGraph.groups).length === 1 && sgGraph.groupOf['A'],
    '不再只认 subgraph id[标题]'
  );

  // 2. scaffold：产品 + 两个功能
  const s1 = runNode([path.join(SKILL, 'scripts', 'scaffold.mjs'), '--dir', D, '--slug', 'shop', '--title', '商城交易', '--mode', 'product']);
  const s2 = runNode([
    path.join(SKILL, 'scripts', 'scaffold.mjs'), '--dir', D, '--slug', 'order-pay', '--title', '订单支付', '--mode', 'reverse', '--parent', 'shop',
  ]);
  const s3 = runNode([
    path.join(SKILL, 'scripts', 'scaffold.mjs'), '--dir', D, '--slug', 'fulfillment', '--title', '发货履约', '--mode', 'reverse', '--parent', 'shop',
  ]);
  check('scaffold 产品', s1.status === 0 && (await exists(path.join(D, 'shop', 'features'))), '建出 features/ 目录');
  check('scaffold 子功能', s2.status === 0 && (await exists(path.join(D, 'shop', 'features', 'order-pay', 'spec.json'))), '落在 features/ 下');

  const spec2 = JSON.parse(await fs.readFile(path.join(D, 'shop', 'features', 'order-pay', 'spec.json'), 'utf8'));
  check('spec 记录粒度与归属', spec2.kind === 'feature' && spec2.parent === 'shop', `kind=${spec2.kind} parent=${spec2.parent}`);
  check('scaffold 第二个功能', s3.status === 0, 'fulfillment');

  // 3. extract：取证能抓到真实事实（每个反推功能都要各自取证）
  const e1 = runNode([path.join(SKILL, 'scripts', 'extract.mjs'), '--root', EXAMPLE, '--out', path.join(D, 'shop', 'features', 'order-pay')]);
  const e2 = runNode([path.join(SKILL, 'scripts', 'extract.mjs'), '--root', EXAMPLE, '--out', path.join(D, 'shop', 'features', 'fulfillment')]);
  const evidence = JSON.parse(await fs.readFile(path.join(D, 'shop', 'features', 'order-pay', 'evidence', 'evidence.json'), 'utf8'));
  check('extract 路由', evidence.routes.length === 7, `${evidence.routes.length} 条`);
  check('extract 状态集合', evidence.stateCandidates.length >= 7, `${evidence.stateCandidates.length} 个候选`);
  check('extract 迁移点已去噪', evidence.transitions.every((x) => !/\.status\s*=\s*\d{3}\b/.test(x.expr)), `${evidence.transitions.length} 条真实写入`);
  check('extract 单测名', evidence.tests.length === 15, `${evidence.tests.length} 条用例`);
  check('extract 第二个功能', e2.status === 0 && (await exists(path.join(D, 'shop', 'features', 'fulfillment', 'evidence', 'evidence.json'))), 'fulfillment 证据包独立');

  // 4. 落 golden 产物（覆盖 spec，保留 evidence）
  await copyInto(EXPECTED, path.join(D, 'shop'));

  // 4.5 独立功能 + notApplicable 登记（纯后端，不出交互图）
  const s4 = runNode([path.join(SKILL, 'scripts', 'scaffold.mjs'), '--dir', D, '--slug', 'export', '--title', '数据导出', '--mode', 'forward']);
  const exDir = path.join(D, 'export');
  await fs.writeFile(
    path.join(exDir, 'program-flowchart.mmd'),
    [
      'flowchart TD',
      '  A([开始：提交导出]) --> B{"参数校验通过?"}',
      '  B -- 否 --> B1["返回 400<br/>字段级错误"] --> Z1([结束：拒绝])',
      '  B -- 是 --> C{"行数超过 10 万?"}',
      '  C -- 是 --> C1["拒绝并提示缩小范围"] --> Z2([结束：拒绝])',
      '  C -- 否 --> D["异步生成文件"] --> E{"生成成功?"}',
      '  E -- 否 --> E1["标记失败<br/>提示稍后重试"] --> Z3([结束：失败])',
      '  E -- 是 --> F([结束：可下载])',
      '',
      '%% 正推产物，代码还没写，没有接口可绑——按规则用 none 登记原因',
      ...['A','B','B1','Z1','C','C1','Z2','D','E','E1','Z3','F'].map(
        (id) => `%% @bind ${id} none="正推示例，代码未落地"`
      ),
      '',
      '%% 每个形状都要有一句职责说明，抽屉的第一段就是它',
      '%% @note A "用户提交导出参数"',
      '%% @note B "校验筛选条件与列选择"',
      '%% @note B1 "参数不合法时返回 400"',
      '%% @note Z1 "参数被拒，导出未开始"',
      '%% @note C "检查行数是否超过上限"',
      '%% @note C1 "行数超限时拒绝并提示缩小范围"',
      '%% @note Z2 "数据量过大，导出未开始"',
      '%% @note D "异步生成导出文件"',
      '%% @note E "检查文件是否生成成功"',
      '%% @note E1 "生成失败时标记任务失败"',
      '%% @note Z3 "生成失败，提示稍后重试"',
      '%% @note F "文件生成完成，可下载"',
      '',
    ].join('\n')
  );
  await fs.writeFile(
    path.join(exDir, 'state-transition.mmd'),
    [
      'stateDiagram-v2',
      '  state "空闲" as Idle',
      '  state "生成中" as Running',
      '  state "已完成" as Done',
      '  state "已失败" as Failed',
      '  [*] --> Idle',
      '  Idle --> Running: 提交导出 / 参数校验通过',
      '  Running --> Done: 生成成功',
      '  Running --> Failed: 生成异常',
      '  Failed --> Running: 重试 / 未超过 3 次',
      '  Done --> [*]: 产物 24 小时后清理',
      '  Failed --> [*]',
      '',
      '  note right of Running',
      '    同一用户同时只允许一个导出任务，重复提交返回已有任务号。',
      '  end note',
      '',
      ...['Idle','Running','Done','Failed'].map((id) => `%% @bind ${id} none="正推示例，代码未落地"`),
      '',
      '%% @note Idle "还没有导出任务，等待用户提交"',
      '%% @note Running "任务正在生成文件"',
      '%% @note Done "文件已生成，等待下载或过期清理"',
      '%% @note Failed "生成失败，可重试"',
      '',
    ].join('\n')
  );
  const exportArch = [
    '# 数据导出 技术架构设计',
    '',
    '## 1. 概览',
    '',
    '- **目标**：把筛选后的数据异步导出成 CSV 供下载。',
    '- **非目标**：不做定时报表、不做 Excel/PDF 多格式、不做跨用户共享。',
    '- **关键约束**：单次上限 10 万行；产物保留 24 小时；同一用户同时只跑一个任务。',
    '',
    '## 2. 上下文与边界',
    '',
    '| 外部依赖 | 方向 | 用途 | 失败时的影响 |',
    '|---|---|---|---|',
    '| 数据库 | 调用 | 流式读取数据 | 读取失败则任务置失败，可重试 |',
    '| 对象存储 | 调用 | 存放生成的 CSV | 上传失败则任务失败，用户看到“稍后重试” |',
    '',
    '- **本功能边界**：从“提交导出参数”到“产物可下载”。',
    '- **不在边界内**：数据权限过滤（由上层查询服务负责）、产物清理（由存储生命周期规则负责）。',
    '',
    '## 3. 组件与职责',
    '',
    '| 组件 | 职责（一句话） | 所在位置 | 依赖 |',
    '|---|---|---|---|',
    '| 导出任务编排 | 建任务、状态推进、并发去重 | `src/export/service.mjs` | 队列、存储 |',
    '| 数据流式读取 | 按游标分批读并写 CSV | `src/export/writer.mjs` | 数据库 |',
    '| 接口层 | 提交任务与查询状态 | `src/export/routes.mjs` | 任务编排 |',
    '',
    '## 4. 关键流程',
    '',
    '1. 提交：校验参数与行数 → 去重（同用户未完成任务直接返回）→ 建任务 → 入队。',
    '2. 生成：消费者按游标分批读 → 追加写 CSV → 完成后上传对象存储 → 置已完成。',
    '3. 失败：任一步抛错置失败并记录原因；重试次数 < 3 可再次入队。',
    '',
    '## 5. 数据模型',
    '',
    '| 实体 | 关键字段 | 说明 |',
    '|---|---|---|',
    '| ExportJob | `id / userId / filter / rowLimit / status` | 一用户一活跃任务 |',
    '| ExportJob | `objectKey / rowCount / error / createdAt` | 产物定位与失败原因 |',
    '',
    '## 6. 接口契约',
    '',
    '| 方法 | 路径 | 入参要点 | 出参要点 | 错误码 |',
    '|---|---|---|---|---|',
    '| POST | `/api/exports` | 筛选条件、列选择 | `job` | 400、429 |',
    '| GET | `/api/exports/:id` | 路径参数 | `job` | 404 |',
    '',
    '## 7. 状态机',
    '',
    '- 状态：`Idle / Running / Done / Failed`，见 `state-transition.mmd`。',
    '- 同用户重复提交不新建任务，直接返回 Running 中的那个。',
    '',
    '## 8. 失败与降级',
    '',
    '| 场景 | 表现 | 处理 | 用户可见 |',
    '|---|---|---|---|',
    '| 数据库读取超时 | 任务卡在生成中 | 心跳超时后置失败，可重试 | “导出失败，请重试” |',
    '| 对象存储不可用 | 上传失败 | 保留本地临时文件，重试上传 | “文件生成中，稍后查看” |',
    '| 行数超限 | 提交即拒绝 | 提示缩小范围 | “数据量过大，请缩小筛选范围” |',
    '',
    '## 9. 风险与技术债',
    '',
    '- 大结果集占用内存：必须流式读写，禁止一次性 load 全表。',
    '- 并发去重只在应用层：多实例需要分布式锁或数据库唯一约束兜底。',
    '- 产物无加密：含敏感字段的导出需要加访问签名与有效期。',
    '',
  ].join('\n');
  await fs.writeFile(path.join(exDir, 'architecture.md'), exportArch);
  const exSpecPath = path.join(exDir, 'spec.json');
  const exSpec = JSON.parse(await fs.readFile(exSpecPath, 'utf8'));
  exSpec.notApplicable = { 'user-flow': '纯后端，无界面' };
  await fs.writeFile(exSpecPath, JSON.stringify(exSpec, null, 2) + '\n');
  check('scaffold 独立功能', s4.status === 0, 'export（无 parent）');


  // 5. validate：两级都要无 FAIL
  const v1 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', path.join(D, 'shop')]);
  const v2 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', path.join(D, 'shop', 'features', 'order-pay')]);
  const v3 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', path.join(D, 'shop', 'features', 'fulfillment')]);
  check('validate 产品级', v1.status === 0, (String(v1.stdout).trim().split('\n').pop() || '').trim());
  check('validate 功能级 order-pay', v2.status === 0, (String(v2.stdout).trim().split('\n').pop() || '').trim());
  check('validate 功能级 fulfillment', v3.status === 0, (String(v3.stdout).trim().split('\n').pop() || '').trim());

  const v4 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', path.join(D, 'export')]);
  check('validate 独立功能（N/A 登记）', v4.status === 0, '缺交互图但有登记，不算硬伤');

  // 5.0 说明与命名门禁：缺 @note 只警告；悬空/重复 @note、同 id 多标签、状态 id 重复声明必须 FAIL
  const copyExport = async (name) => {
    const dst = path.join(D, name);
    await fs.rm(dst, { recursive: true, force: true });
    await fs.cp(path.join(D, 'export'), dst, { recursive: true });
    return dst;
  };
  const editFile = async (dir, file, fn) => {
    const p = path.join(dir, file);
    await fs.writeFile(p, fn(await fs.readFile(p, 'utf8')));
  };
  // validate 的输出带 ANSI 颜色，断言前先剥掉，否则 WARN/FAIL 后面隔着转义码匹配不上
  const plainOut = (s) => String(s || '').replace(/\x1b\[[0-9;]*m/g, '');

  const noteMissDir = await copyExport('.note-missing');
  await editFile(noteMissDir, 'program-flowchart.mmd', (s) => s.split('\n').filter((l) => !/^%%\s*@note\s+C\b/.test(l)).join('\n'));
  const vNoteMiss = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', noteMissDir]);
  const vNoteMissOut = plainOut(vNoteMiss.stdout);
  check(
    '缺 @note 只警告不误杀',
    vNoteMiss.status === 0 && /WARN\s+形状说明/.test(vNoteMissOut),
    (vNoteMissOut.match(/WARN\s+形状说明[^\n]*/) || ['没提示'])[0].trim().slice(0, 56)
  );
  await fs.rm(noteMissDir, { recursive: true, force: true });

  const noteGhostDir = await copyExport('.note-ghost');
  await editFile(noteGhostDir, 'program-flowchart.mmd', (s) => s + '\n%% @note GHOST "指向了不存在的形状"\n');
  const vNoteGhost = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', noteGhostDir]);
  const vNoteGhostOut = plainOut(vNoteGhost.stdout);
  check(
    '悬空 @note 必须 FAIL',
    vNoteGhost.status !== 0 && /FAIL\s+形状说明/.test(vNoteGhostOut),
    (vNoteGhostOut.match(/FAIL\s+形状说明[^\n]*/) || ['没拦住'])[0].trim().slice(0, 56)
  );
  await fs.rm(noteGhostDir, { recursive: true, force: true });

  const dupNoteDir = await copyExport('.note-dup');
  await editFile(dupNoteDir, 'program-flowchart.mmd', (s) => s + '\n%% @note C "又写了一条说明"\n');
  const vDupNote = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', dupNoteDir]);
  const vDupNoteOut = plainOut(vDupNote.stdout);
  check(
    '同一形状重复 @note 必须 FAIL',
    vDupNote.status !== 0 && /FAIL\s+形状说明/.test(vDupNoteOut),
    (vDupNoteOut.match(/FAIL\s+形状说明[^\n]*/) || ['没拦住'])[0].trim().slice(0, 56)
  );
  await fs.rm(dupNoteDir, { recursive: true, force: true });

  const dupAliasDir = await copyExport('.state-dup');
  await editFile(dupAliasDir, 'state-transition.mmd', (s) => s.replace('  state "空闲" as Idle', '  state "空闲" as Idle\n  state "另一个空闲" as Idle'));
  const vDupAlias = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', dupAliasDir]);
  const vDupAliasOut = plainOut(vDupAlias.stdout);
  check(
    '状态 id 重复声明必须 FAIL',
    vDupAlias.status !== 0 && /FAIL\s+节点命名/.test(vDupAliasOut),
    (vDupAliasOut.match(/FAIL\s+节点命名[^\n]*/) || ['没拦住'])[0].trim().slice(0, 56)
  );
  await fs.rm(dupAliasDir, { recursive: true, force: true });

  const labelClashDir = await copyExport('.label-clash');
  await editFile(labelClashDir, 'program-flowchart.mmd', (s) => s.replace('  B -- 是 --> C{"行数超过 10 万?"}', '  B -- 是 --> C{"行数超过 10 万?"}\n  C{"另一个判定"}'));
  const vLabelClash = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', labelClashDir]);
  const vLabelClashOut = plainOut(vLabelClash.stdout);
  check(
    '同一 id 两个标签必须 FAIL',
    vLabelClash.status !== 0 && /FAIL\s+节点命名/.test(vLabelClashOut),
    (vLabelClashOut.match(/FAIL\s+节点命名[^\n]*/) || ['没拦住'])[0].trim().slice(0, 56)
  );
  await fs.rm(labelClashDir, { recursive: true, force: true });

  // 5.1 反向用例：只要有一个形状没绑定，就必须 FAIL——这条是硬性门禁，不能退化成警告
  const badDir = path.join(D, '.bad-bind');
  await fs.rm(badDir, { recursive: true, force: true });
  await fs.cp(path.join(D, 'export'), badDir, { recursive: true });
  const badMmd = await fs.readFile(path.join(badDir, 'program-flowchart.mmd'), 'utf8');
  await fs.writeFile(
    path.join(badDir, 'program-flowchart.mmd'),
    badMmd.split('\n').filter((l) => !/^%%\s*@bind\s+C\b/.test(l)).join('\n')
  );
  // 反推才有代码可回指，强制绑定；这里把方向改成 reverse 再验拦截
  const badSpec = JSON.parse(await fs.readFile(path.join(badDir, 'spec.json'), 'utf8'));
  badSpec.mode = 'reverse';
  await fs.writeFile(path.join(badDir, 'spec.json'), JSON.stringify(badSpec, null, 2) + '\n');
  const v5 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', badDir]);
  const v5out = plainOut(v5.stdout);
  // 5.2 正推产物（代码没落地）不强制绑定：把 @bind 全删掉也必须通过
  const fwdDir = path.join(D, '.fwd-nobind');
  await fs.rm(fwdDir, { recursive: true, force: true });
  await fs.cp(path.join(D, 'export'), fwdDir, { recursive: true });
  const fwdSpec = JSON.parse(await fs.readFile(path.join(fwdDir, 'spec.json'), 'utf8'));
  fwdSpec.mode = 'forward';
  await fs.writeFile(path.join(fwdDir, 'spec.json'), JSON.stringify(fwdSpec, null, 2) + '\n');
  for (const f of ['program-flowchart.mmd', 'state-transition.mmd']) {
    const t = await fs.readFile(path.join(fwdDir, f), 'utf8');
    await fs.writeFile(path.join(fwdDir, f), t.split('\n').filter((l) => !/^%%\s*@bind/.test(l)).join('\n'));
  }
  const v6 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', fwdDir]);
  const v6out = plainOut(v6.stdout);
  check('正推产物不强制绑定', v6.status === 0 && /正推产物/.test(v6out), (v6out.match(/PASS\s+形状绑定[^\n]*/) || ['没走正推分支'])[0].trim().slice(0, 46));

  // 5.3 缺 @note：默认 WARN，--strict 升 FAIL，堵住"零说明也能交付"
  const noteDir = path.join(D, '.note-strict');
  await fs.rm(noteDir, { recursive: true, force: true });
  await fs.cp(path.join(D, 'export'), noteDir, { recursive: true });
  const noteSpec = JSON.parse(await fs.readFile(path.join(noteDir, 'spec.json'), 'utf8'));
  noteSpec.mode = 'forward';
  await fs.writeFile(path.join(noteDir, 'spec.json'), JSON.stringify(noteSpec, null, 2) + '\n');
  for (const f of ['program-flowchart.mmd', 'state-transition.mmd', 'user-flow.mmd']) {
    const p = path.join(noteDir, f);
    if (!(await exists(p))) continue;
    const t = await fs.readFile(p, 'utf8');
    await fs.writeFile(p, t.split('\n').filter((l) => !/^\s*%%\s*@note\b/.test(l)).join('\n'));
  }
  const v7 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', noteDir]);
  const v7out = plainOut(v7.stdout);
  const v8 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', noteDir, '--strict']);
  const v8out = plainOut(v8.stdout);
  check(
    '--strict 把缺 @note 升为 FAIL',
    v7.status === 0 && /WARN\s+形状说明/.test(v7out) && v8.status !== 0 && /FAIL\s+形状说明/.test(v8out),
    '默认 WARN，交付门禁加 --strict 即 FAIL'
  );
  await fs.rm(noteDir, { recursive: true, force: true });
  await fs.rm(fwdDir, { recursive: true, force: true });

  // --strict 必须覆盖 @note 之外的核心 WARN：虚构接口（反幻觉）默认 WARN、门禁 FAIL
  const ghostApiDir = await copyExport('.ghost-api');
  await editFile(ghostApiDir, 'program-flowchart.mmd', (s) =>
    s + '\n%% @bind Z1 api="POST /api/does-not-exist" table="t" stack="s" func="f @ x:1"\n'
  );
  const ga1 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', ghostApiDir]);
  const ga1out = plainOut(ga1.stdout);
  const ga2 = runNode([path.join(SKILL, 'scripts', 'validate.mjs'), '--dir', ghostApiDir, '--strict']);
  const ga2out = plainOut(ga2.stdout);
  check(
    '--strict 覆盖反幻觉接口 WARN',
    ga1.status === 0 && /WARN\s+图例绑定/.test(ga1out) && ga2.status !== 0 && /FAIL\s+图例绑定/.test(ga2out),
    '默认 WARN，--strict 升 FAIL（不再只 gate @note）'
  );
  await fs.rm(ghostApiDir, { recursive: true, force: true });

  check('未绑形状必须 FAIL', v5.status !== 0 && v5out.includes('形状绑定'), (v5out.match(/FAIL\s+形状绑定[^\n]*/) || ['没拦住'])[0].trim().slice(0, 60));
  await fs.rm(badDir, { recursive: true, force: true });

  // 5b. host 覆盖必须是行为测试：回环实例收到全网卡请求时，不能静默复用。
  //     随机端口 + ephemeral，只操作本次启动的进程，不碰用户的持久服务账本。
  const swapPort = await freePort();
  const loopback = await startServe(D, { host: '127.0.0.1', port: swapPort });
  let replacement = null;
  let swapOk = false;
  let swapDetail = '';
  try {
    const before = await fetchJsonReady(`http://127.0.0.1:${swapPort}/api/index.json`);
    replacement = await startServe(D, { host: '0.0.0.0', port: swapPort });
    const after = await fetchJsonReady(
      `http://127.0.0.1:${swapPort}/api/index.json`,
      (json) => json.host === '0.0.0.0' && json.pid === replacement.proc.pid
    );
    const oldExited = await waitForExit(loopback.proc);
    swapOk = before.host === '127.0.0.1' && after.host === '0.0.0.0' && after.pid === replacement.proc.pid && oldExited;
    swapDetail = `host ${before.host}→${after.host}，旧进程退出=${oldExited}，端口=${swapPort}`;
  } finally {
    loopback.proc.kill('SIGTERM');
    if (replacement) replacement.proc.kill('SIGTERM');
  }
  check('监听范围盖不住时替换旧实例', swapOk, swapDetail);

  // 6. 起服务并抓页面
  const { proc, port, log } = await startServe(D);
  const base = `http://127.0.0.1:${port}`;

  // 端口复用：同一个目录再启一次，必须认出已有实例而不是占新端口
  const again = runNode([path.join(SKILL, 'scripts', 'serve.mjs'), '--dir', D, '--port', String(port), '--ephemeral'], { timeout: 15000 });
  check('同目录再启一次会自动复用', /复用已在运行的服务/.test(String(again.stdout)), `端口 ${port} 不新占`);
  const get = async (u) => {
    const res = await fetch(base + u);
    return { status: res.status, html: await res.text() };
  };

  const apiJson = await (await fetch(base + '/api/index.json')).json();
  check('API 暴露产物根列表', Array.isArray(apiJson.roots) && apiJson.roots.length >= 1, `${(apiJson.roots || []).length} 个根`);

  const idx = await get('/');
  check('索引页', idx.status === 200 && idx.html.includes('产品') && idx.html.includes('订单支付'), '产品→功能两层');

  const flow = await get('/?class=program-flowchart&feature=shop');
  // 抽屉是浮层，允许自己有滚动；正文区（图/文档/侧栏）不许出现独立滚动条。
  // overflow-x / overflow-y 改名也算违规，别让改个属性名就绕过断言。
  const flowBody = flow.html.replace(/\.drawer[^{]*\{[^}]*\}/g, '');
  const scrollRule = /overflow(?:-x|-y)?\s*:\s*(?:auto|scroll)/;
  check(
    '无内容区滚动条',
    !flowBody.includes('max-height:76vh') && !scrollRule.test(flowBody),
    '整页滚动；overflow / overflow-x / overflow-y 都拦'
  );
  check('页面显示版本号', /版本\s*\d{4}-\d{2}-\d{2}\s\d{2}:\d{2}:\d{2}/.test(flow.html), (flow.html.match(/版本[^<]{0,26}/) || ['没显示'])[0]);
  check('抽屉绑定数据已内嵌', flow.html.includes('id="bind-program-flowchart"') && flow.html.includes('"bindings"'), '图例点击可查接口');
  check('抽屉说明数据已内嵌', flow.html.includes('id="bind-program-flowchart"') && flow.html.includes('"notes"'), '@note 可用于解释每一步');
  check(
    '抽屉解释型文案已内置',
    flow.html.includes('这段在讲什么') && flow.html.includes('在流程里的位置') && flow.html.includes('起点标记') && flow.html.includes('结束标记'),
    '不是只报“没交代”'
  );
  check(
    '长文本不撑破布局',
    flow.html.includes('overflow-wrap:anywhere') &&
      /\.side\{[^}]*min-width:0/.test(flow.html) &&
      /html\[data-view="single"\]\s+\.canvas\{[^}]*overflow:visible/.test(flow.html) &&
      !/\.canvas\{[^}]*overflow-x/.test(flow.html),
    '路径/函数名换行，整页随浏览器滚而不是画布自己滚'
  );
  check(
    '抽屉默认不占空间',
    /\.drawer\{[^}]*position:fixed/.test(flow.html) && /\.drawer\{[^}]*translateX/.test(flow.html),
    '默认移出视口，静态模式不影响截图'
  );
  check('没有全览 tab', !flow.html.includes('全览') && (flow.html.match(/class="tab [^"]*"/g) || []).length === 4, '只有四类产物');

  const legacy = await fetch(`${base}/?class=all&feature=shop`, { redirect: 'manual' });
  check('旧 all 链接自动跳转', legacy.status === 302 && String(legacy.headers.get('location')).includes('program-flowchart'), `status=${legacy.status}`);

  const legacyTech = await fetch(`${base}/?class=tech-pipeline&feature=shop`, { redirect: 'manual' });
  check('旧 tech-pipeline 链接自动跳转', legacyTech.status === 302 && String(legacyTech.headers.get('location')).includes('program-flowchart'), `status=${legacyTech.status}`);

  // 主线能力回归：合并四件套时，main 上已有的功能不能被整段覆盖
  const focus = await get('/?class=program-flowchart&feature=shop&focus=1');
  check(
    '单页打开能力',
    flow.html.includes('data-act="focus"') &&
      focus.html.includes('data-view="focus"') &&
      focus.html.includes('focus-wrap') &&
      !focus.html.includes('class="tab '),
    '按钮 + /?focus=1 单页视图，无导航'
  );
  check(
    'SVG 导出用 XMLSerializer',
    flow.html.includes('XMLSerializer().serializeToString') && !flow.html.includes('clone.outerHTML'),
    '独立 .svg 按 XML 解析不会因 <br> 报错'
  );
  check('API 上报 host', apiJson.host === '0.0.0.0', `host=${apiJson.host}`);
  const startLog = log();
  check(
    '默认监听 0.0.0.0 且提示局域网地址',
    startLog.includes('局域网') && /http:\/\/(?:\d{1,3}\.){3}\d{1,3}:/.test(startLog),
    '起服务把链接发给同事的用法还在'
  );
  const classes = ['program-flowchart', 'state-transition-diagram', 'architecture', 'user-flow'];
  const idMap = {
    'program-flowchart': 'mmd-program-flowchart',
    'state-transition-diagram': 'mmd-state-transition-diagram',
    architecture: 'md-architecture',
    'user-flow': 'mmd-user-flow',
  };
  for (const cls of classes) {
    const r = await get(`/?class=${cls}&feature=shop`);
    const hasBlock = r.html.includes(`id="${idMap[cls]}"`);
    check(`产品级 ${cls}`, r.status === 200 && hasBlock, hasBlock ? '产物已内嵌' : '缺产物块');
  }

  const child = await get('/?class=program-flowchart&feature=order-pay&parent=shop');
  check('子功能用 parent 定位', child.status === 200 && child.html.includes('mmd-program-flowchart'), '200 + 图块');

  const direct = await get('/?class=architecture&feature=shop/features/fulfillment');
  check('子功能用 rel 定位', direct.status === 200 && direct.html.includes('md-architecture'), '200 + 文档块');

  const picker = await get('/?class=program-flowchart');
  check('缺 feature 时给选择页', picker.status === 200 && picker.html.includes('要看哪一份'), '不再 404');

  const na = await get('/?class=user-flow&feature=export');
  check(
    'N/A 产物页显示不适用',
    na.status === 200 && na.html.includes('已登记为不适用') && na.html.includes('纯后端'),
    '没有臆造一张假交互图'
  );

  const miss = await get('/?class=program-flowchart&feature=not-exist');
  check('不存在的产物返回 404', miss.status === 404, `status=${miss.status}`);

  const asset = await fetch(`${base}/assets/mermaid.min.js`);
  const assetLen = (await asset.text()).length;
  check('离线渲染库可访问', asset.status === 200 && assetLen > 200000, `${Math.round(assetLen / 1024)} KB`);

  // 7. 收尾
  if (OPEN) {
    console.log(`\n服务保持运行：${base}/   （Ctrl+C 结束）`);
  } else {
    proc.kill('SIGTERM');
  }
  if (!KEEP) await fs.rm(tmp, { recursive: true, force: true });
  else console.log(`\n产物保留在：${D}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? '\x1b[31m✘' : '\x1b[32m✔'}\x1b[0m ${results.length - failed.length}/${results.length} 通过`);
  if (failed.length) {
    for (const f of failed) console.log(`  - ${f.name} ${f.detail}`);
  }
  console.log('');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error('\n自检异常：', e.message);
  process.exit(1);
});
