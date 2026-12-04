---
name: feature-architecture-design
description: 功能/产品需求与技术架构设计（正推 + 反推，功能级 + 产品级）。用户提到「功能需求」「产品需求」「技术架构设计」「技术方案」「这个功能怎么做」「用户交互」「状态流转」「产品架构」「功能地图」「从 0 到 1」，或点名本 skill，或要求把某个功能/产品/业务线出成流程图、状态流转图与架构文档，或按现有代码/注释/单元测试反推时使用。产出四件套：程序流程图、状态流转图、技术架构设计文档、用户交互流转图；落盘 docs/spec-arch/，起本地服务用 ?class= 直接看。
allowed-tools: Bash, Read, Write, Edit, Glob, Grep
---

# 功能 / 产品 · 需求与技术架构设计（正推 + 反推）

一个入口，两个方向（正推/反推），两种粒度（功能/产品），四类产物。

## 1. 触发判定

按顺序判，命中即停。

| 级别 | 条件 | 动作 |
|---|---|---|
| **L0 点名** | 用户说出本 skill 名、或"用架构设计那个 skill""按 feature-architecture-design 来" | **无条件触发**，连问都不问，直接选方向开工 |
| **L1 强触发** | 技术架构设计、技术方案、功能需求、产品需求、产品架构、功能地图、状态流转图、程序流程图、用户交互流转图、用户旅程、从 0 到 1、按代码反推架构、按单测出流程图 | 直接开工 |
| **L2 组合触发** | 出现「功能」「产品」「业务线」「需求」「交互」「架构」「流程」「状态」之一，**同时**出现动作词：生成/设计/画/梳理/反推/拆解/出/补/分析/整理 | 触发 |
| **L3 不触发** | 只有「功能」「产品」「业务线」「需求」之一且没有动作词（如"我有个需求"、"这个功能挺好用"、"这产品不错"、"这条业务线归张三"） | 不接，正常对话 |

三条补充：

- **「功能」「产品」「业务线」三者同档（L2）**，都必须配动作词，单独出现一律不接。
  差别只在命中后的默认粒度：说「产品」按 product 走，说「功能」或「业务线」按 feature 走；说得含糊就问一句。
  - 用户同时给了代码路径 / 单测 / 接口 → 直接按反推走，四件套落到 `docs/spec-arch/<slug>/`。
  - 用户只说了名字（如"把支付那条业务线整理一下"、"这个功能出个图"）→ 只问一句"代码在哪个目录"（或"按现在已有代码反推"），拿到就开工，不问需求细节。
- 用户只要给了**代码目录或单测**并要"出图/反推"，也算 L1。
- 用户在同一轮里既描述需求又给了代码 → `--mode both`：先正推定目标，再反推核实差异。

## 2. 产物：两种粒度 × 四件套

| 产物 | 文件名 | 功能级画什么 | 产品级画什么 |
|---|---|---|---|
| 程序流程图 | `program-flowchart.mmd` | 单功能的判定与失败分支 | 跨功能主干编排（谁调谁、哪里分岔） |
| 状态流转图 | `state-transition.mmd` | 本功能对象的状态机 | 核心业务对象生命周期（订单/账户/工单） |
| 技术架构设计 | `architecture.md` | 九节：概览→风险 | 九节 + 功能清单 + 分层依赖 |
| 用户交互流转图 | `user-flow.mmd` | 页面/元素级操作流 | 用户旅程（跨页、跨功能） |

**四件必须齐。** 确实不适用（纯后端无界面、无状态的一次性任务）不是"少一件"，而是在 `spec.json` 的 `notApplicable` 里登记理由，交付时说明。悄悄少一件 = 不合格。

## 3. 落盘结构

```
docs/spec-arch/
├── <product-slug>/                      ← 产品级四件
│   ├── program-flowchart.mmd
│   ├── state-transition.mmd
│   ├── user-flow.mmd
│   ├── architecture.md
│   ├── spec.json
│   └── features/
│       ├── <feature-a>/                 ← 功能级四件
│       └── <feature-b>/
└── <standalone-feature-slug>/           ← 不属于任何产品的单功能
```

产品图里出现的功能节点，必须在 `features/` 下有同名目录；否则视为编造。

## 4. 铁律

1. **先判方向**：有代码且以代码为依据 = reverse；否则 forward；两者都要 = both。
2. **先判粒度**：用户说的是"整个产品/全站/从 0 到 1/多模块" = product；说"这个功能/这个接口/这条业务线" = feature。判不准就问一句。
3. **状态先于流程**：先定状态集合与迁移，再画流程图。
4. **不许编**：反推的节点/边要能回指 `evidence/evidence.md` 的 `file:line`；正推的补充进 `spec.json.assumptions`；指不到也没确认的画虚线 `-.->` 并标"推断"。
5. **图与文档同名同物**：图里的组件名、状态名必须和 `architecture.md` 完全一致。
6. **不许说"应该能跑"**：交付前必须 `validate` 无 FAIL、`serve` 起得来、四个 `?class=` 链接实际抓过一遍（`selftest.mjs` 就是干这个的）。
7. **接口与表要能回指**：图里写了 `%% @bind` 的接口，必须在 `evidence/evidence.json` 的路由里、或 `architecture.md` 的接口契约里找得到；找不到就是编造，`validate` 会警告。

## 5. 快速开始

```bash
S="<本 skill 绝对路径>"
D=docs/spec-arch

# 产品
node "$S/scripts/scaffold.mjs" --dir $D --slug shop --title "商城" --mode product

# 功能（挂在产品下）
node "$S/scripts/scaffold.mjs" --dir $D --slug order-pay --title "订单支付" --mode reverse --parent shop

# 独立功能
node "$S/scripts/scaffold.mjs" --dir $D --slug export --title "数据导出" --mode forward

# 反推取证
node "$S/scripts/extract.mjs" --root . --out $D/shop/features/order-pay

# 写产物（模板见 templates/）

# 体检
node "$S/scripts/validate.mjs" --dir $D/shop
node "$S/scripts/validate.mjs" --dir $D/shop/features/order-pay

# 起服务（后台；已有的实例会被复用，不会再多占一个端口）
node "$S/scripts/serve.mjs" --dir $D

# 一条命令自检整条链路：单测→建目录→取证→落产物→体检→起服务→抓页面
node "$S/scripts/selftest.mjs"
```

## 6. 工作流

### 6.1 正推（描述 → 产物）

1. 一句话报"判为 X 粒度 + 出哪几件"，让用户能纠正
2. 最多问 3 个会改变图结构的问题：谁触发、成功/失败各长什么样、明确不做什么
3. 信息够就别问，推测写进 `assumptions`
4. 定状态集合 → 写 `state-transition` → `program-flowchart` → `architecture` → `user-flow`
5. `validate` → `serve` → 发链接 + 三句话（产物在哪 / 哪些是推测 / 哪些要拍板）

### 6.2 反推（代码/注释/单测 → 产物）

1. 圈范围，先声明"覆盖 A/B/C，不含 D"
2. `scaffold --mode reverse` → `extract` 取证
3. 读 `evidence.md`，先列三列表：候选状态 / 证据(file:line) / 保留·剔除·存疑
4. 画状态图（每条边带 `%% @evidence file:line`）→ 流程图（失败分支必须来自真实 `catch`/`4xx`/`throw`）
5. 写架构文档：组件落目录、接口落路由、失败落真实降级分支、冲突单开一节
6. `validate` + `serve`，交付时说清：覆盖什么、没覆盖什么、哪些是推断、几处冲突待裁决

### 6.3 产品级（forward 或 reverse）

1. 先出**功能清单**（3–7 个；超过 7 个先分批，别一次性铺）
2. 定功能间编排：入口、串行/并行、共享状态、失败回退到哪
3. 画产品级 `program-flowchart`（节点=功能）与 `state-transition`（节点=业务对象状态）
4. 每个功能下钻成 `features/<slug>/`，功能级四件各写各的
5. 产品级 `architecture.md` 必含"功能清单"与"分层与依赖方向"，其余小节与功能级同构
6. 一致性校验：产品图里的功能名 ↔ `features/` 目录名 ↔ 各功能 `spec.json.title`，三处必须对得上

细则见 `references/product-protocol.md`。

## 7. 服务与验收

零依赖 Node 脚本，图和文档全本地渲染（`assets/mermaid.min.js` + `assets/marked.umd.js`），断网可用。

| 链接 | 看什么 |
|---|---|
| `/?class=program-flowchart&feature=<rel>` | 程序流程图 |
| `/?class=state-transition-diagram&feature=<rel>` | 状态流转图 |
| `/?class=architecture&feature=<rel>` | 架构文档（内嵌图 + 目录） |
| `/?class=user-flow&feature=<rel>` | 用户交互流转图 |
| `/` | 索引：产品 → 功能，标出缺哪件 |

**图例与交互**：每张图下方自动生成图例，只列这张图里真实出现的形状（胶囊=入口/出口、菱形=判定、矩形=处理、实线=有证据、虚线=推断、`[*]`=状态图初/终态、note=约束说明）。默认静态，纯 SVG，可直接截图、可「下载 SVG」；点右上「交互模式」后，点图例只高亮这一类形状、其余压暗，点图中节点则反指回对应图例，再点一次还原。导出 SVG 时会剥掉高亮态，不污染文件。

**接口抽屉**：交互模式下点图中**某一个具体的形状**，右侧滑出抽屉，只讲这一个形状自己的事——调用了哪个接口（附 `file:line` 出处）、落在哪张表、用的什么技术栈、关键函数在哪。数据只认图里的绑定注释，不靠猜；点图例只做同类高亮，不汇总：

```mermaid
%% @bind <节点id> api="POST /api/orders" table="orders" stack="Express 4 + MySQL" func="createOrder @ src/app.mjs:51"
```

- `api` / `table` / `stack` / `func` 都可以重复写多个，同一节点也可拆成多行 `@bind`
- `func` 写成 `函数名 @ 文件:行`；只写函数名也行，抽屉会去证据包里按同名 handler 反查位置
- 没写绑定的节点在抽屉里明确标「未登记」，并给出该节点该写什么，不留白、不臆造
- 状态图用状态 id（`Pending`），流程图用节点 id（`B`、`C1`）；产品级图绑到功能粒度即可

`<rel>` 的写法：独立功能就是 slug；产品下的功能用 `&feature=<feature>&parent=<product>`，或直接用 `&feature=<product>/features/<feature>`。

- 端口：**一个进程、一个端口，挂本机所有产物根**。默认复用上次的端口与根集合，已在跑就直接打印地址退出。
  - 多根：`--dir` 可重复，或 `--roots a,b`；不加也会自动带上以前记录过的根（`--no-adopt` 关掉）。
  - 索引页按根分节，一页看全部产物；点进去仍留在同一端口，URL 只多一个 `&root=<key>`。
  - 在 A 根访问只属于 B 根的 `?feature=`，会直接在 B 根渲染，不跳端口、不 404。
  - `--port N` 固定；`--port 0` 纯随机（自检用）；`--force` 强制新起；`--kill-old` 关掉旧实例；`--ephemeral` 不读写账本。
  - 账本在 `<skill>/.cache/serve.json`，记录端口和根集合。
- host：默认 `127.0.0.1`。要给手机/局域网看才加 `--host 0.0.0.0`，此时终端会额外打印局域网地址。
- 只有一个产物树时，`?class=x` 不带 `feature` 会自动选中它；有多棵会给选择页，不报 404。
- 页面渲染失败会在图上红字标出错误与源码——看到红字就是语法错，改 `.mmd` 刷新即可。

## 8. 自检清单（交付前逐条过）

- [ ] `validate.mjs` 无 FAIL
- [ ] 状态图有 `[*]` 初态与终态，每条边有事件/守卫
- [ ] 流程图有判定、有否决分支、有异常路径
- [ ] 架构文档九节齐全，非目标与风险不是"无"
- [ ] 图里的节点名与文档里的组件名一致
- [ ] 四件齐，或缺的那件在 `notApplicable` 里有理由
- [ ] 产品级：功能清单一节存在，功能名与 `features/` 目录一一对得上
- [ ] 反推产物：抽查 3 个节点能在 `evidence.md` 找到 `file:line`
- [ ] 服务能开，四个链接都出图（不是红字）
- [ ] 交付话术写清了"哪些是推断"

## 9. 常见坑

- **触发过宽**：只在 L0/L1/L2 命中时接；单个"需求"、"功能"、"产品"、"业务线"都不接，都要配动作词，见 L2。
- **粒度混用**：把产品级图画成 40 个节点的大杂烩。超过 30 个节点就下钻到功能级。
- **状态膨胀**：把每个字段当状态。只保留能阻断/放行后续操作的里程碑。
- **注释当事实**：注释会过期，代码不会；冲突以代码为准并记录。
- **只画 happy path**：失败分支才是评审要看的部分。
- **端口泛滥**：每次交付都新起一个服务、占一个新端口是错的。`serve.mjs` 不带 `--port` 时会自动复用；确实要换端口才 `--kill-old`。
- **产物漂移**：改了图没改文档（或反之）。两处不一致比缺产物更糟。
