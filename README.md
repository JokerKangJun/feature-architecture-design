# feature-architecture-design

给 AI Agent 用的一个技能：把一个**功能**或一个**产品**，出成四件产物——程序流程图、状态流转图、技术架构设计文档、用户交互流转图。既能**正推**（按你的描述生成），也能**反推**（按现有代码、注释、单元测试倒推）。

大多数"帮我画个流程图"的工具，产出的是一张能看不能用的图：只画顺利路径、节点名和代码对不上、换个版本就失真。这个技能反过来做——**图和文档必须同名同物，反推的每条边都要能回指代码行号**，过不了体检不算交付。

## 产出什么

两种粒度 × 四件套，**四件必须齐**；确实不适用（纯后端无界面、无状态的一次性任务）要在 `spec.json.notApplicable` 登记理由，静默少一件算不合格。

| 产物 | 文件名 | 功能级画什么 | 产品级画什么 |
|---|---|---|---|
| 程序流程图 | `program-flowchart.mmd` | 单功能的判定与失败分支 | 跨功能主干编排（谁调谁、哪里分岔） |
| 状态流转图 | `state-transition.mmd` | 本功能对象的状态机 | 核心业务对象生命周期（订单/账户/工单） |
| 技术架构设计 | `architecture.md` | 九节：概览 → 风险 | 九节 + 功能清单 + 分层依赖 |
| 用户交互流转图 | `user-flow.mmd` | 页面/元素级操作流 | 用户旅程（跨页、跨功能） |

落盘结构固定。产品图里出现的功能节点，必须在 `features/` 下有同名目录，否则视为编造：

```
docs/spec-arch/
├── <product-slug>/
│   ├── program-flowchart.mmd
│   ├── state-transition.mmd
│   ├── user-flow.mmd
│   ├── architecture.md
│   ├── spec.json
│   └── features/
│       ├── <feature-a>/
│       └── <feature-b>/
└── <standalone-feature-slug>/
```

## 两个方向

**正推（forward）**：你只有一句话描述。先定状态集合，再画状态图，再画流程图，最后写架构文档和交互图；推测的部分写进 `spec.json.assumptions`，不假装知道。

**反推（reverse）**：你手上只有代码。先圈范围（覆盖 A/B/C，不含 D），跑取证扫出路由、状态枚举、迁移写入点、单测名、注释，列成"候选状态 / 证据(file:line) / 保留·剔除·存疑"三列表，再动笔画。每条边带 `%% @evidence service.js:39`，指不到证据的画虚线并标"推断"。

同一轮里既给了描述又给了代码，就走 `--mode both`：先正推定目标，再反推核实差异，冲突单开一节。

## 快速开始

零依赖，只要 Node 18+，不装任何包。

```bash
# 建骨架（产品 / 挂在产品下的功能 / 独立功能）
node scripts/scaffold.mjs --dir docs/spec-arch --slug shop --title "商城" --mode product
node scripts/scaffold.mjs --dir docs/spec-arch --slug order-pay --title "订单支付" --mode reverse --parent shop

# 反推取证：扫代码出证据包
node scripts/extract.mjs --root . --out docs/spec-arch/shop/features/order-pay

# 体检：缺件、编造、图与文档对不上，全部报出来
node scripts/validate.mjs --dir docs/spec-arch/shop

# 起本地渲染服务
node scripts/serve.mjs --dir docs/spec-arch
```

服务默认监听 `0.0.0.0`，局域网内可直接访问，启动时会打印局域网地址；只本机用加 `--host 127.0.0.1`。一个进程一个端口挂本机所有产物根，已在跑就复用，不再占新端口；换绑到更大的监听范围时会替换掉盖不住的旧实例。

| 链接 | 看什么 |
|---|---|
| `/?class=program-flowchart&feature=<rel>` | 程序流程图 |
| `/?class=state-transition-diagram&feature=<rel>` | 状态流转图 |
| `/?class=architecture&feature=<rel>` | 架构文档（内嵌图 + 目录） |
| `/?class=user-flow&feature=<rel>` | 用户交互流转图 |
| `/` | 索引：产品 → 功能，标出缺哪件 |

每个产物都能点「在新标签页中单独打开」，或直接加 `&focus=1` 看无导航、61.8% 居中的单页视图；旧书签 `?class=tech-pipeline` 会 302 到程序流程图。

**图例与交互**：每张图下方自动生成图例，只列这张图里真实出现的形状（胶囊=入口/出口、菱形=判定、矩形=处理、实线=有证据、虚线=推断、`[*]`=状态图初/终态、note=约束说明）。默认静态，纯 SVG，可截图、可「下载 SVG」；点右上「交互模式」后可点图例只高亮这一类形状，点图中节点则反指回对应图例。导出 SVG 时会剥掉高亮态，不污染文件。

**形状绑定与说明**：三张图里每一个业务形状都要写 `%% @note <id> "这一步做什么、产出什么、失败怎么办"`，缺了 `validate` 会 WARN、抽屉会显示橙色提示让你补。交付门禁加 `--strict` 会把**所有 WARN 一律升为 FAIL**（缺 `@note`、虚构接口在证据包/架构文档里找不到、架构文档小节不足等都算），不是只 gate `@note` 一项。反推（代码已存在）还要逐个写 `%% @bind`（接口 / 表 / 技术栈 / 关键函数），少一个 `validate` 就 FAIL。页面上没绑的形状是橙色虚线框，面板头显示「N 个形状没交代」；正推代码未落地，不标虚线、不弹计数，但 `@note` 仍然必写。纯展示节点写 `%% @bind <id> none="原因"`。

**版本号**：`spec.json` 的 `version` 形如 `20261204-211724`（年月日-时分秒），页面标题旁显示，点开可看历史版本与每版改了什么。用 `scripts/version.mjs` 打版本，缺版本号 `validate` 直接 FAIL。

**接口抽屉**：交互模式下点图中**某一个具体的形状**，右侧滑出抽屉，先解释这一步在流程里做什么，再讲它自己的实现细节——调哪个接口（带 `file:line` 出处）、落哪张表、什么技术栈、关键函数在哪。点图例只做同类高亮，不汇总。数据只认图里的注释，不靠猜：

```mermaid
%% @bind <节点id> api="POST /api/orders" table="orders" stack="Express 4 + MySQL" func="createOrder @ src/app.mjs:51"
%% @note <节点id> "这一步做什么、产出什么或失败时怎么办"
```

抽屉固定四段：`这一步`（标题 + 分组 + `@note`）→ `这段在讲什么`（一句人话：从哪来、什么条件走向哪、是不是起终点）→ `在流程里的位置`（上一步 / 下一步与分支条件）→ `实现细节`（接口 / 表 / 技术栈 / 关键函数）。上下游和条件从 .mmd 源码还原，状态图一样能看；节点名用图里的文字，英文 id 会用 `@note` 的中文前缀补成 `Public（公开）`。`@note` 缺了 `validate` 会 WARN，抽屉会显示橙色提示，不会静默只剩标题。

状态机的黑色 `[*]` 圆点单独解释成「起点标记 / 结束标记，不是业务状态」，并列出它连到的第一个 / 最后一个状态。同一张图里节点 id 必须唯一，同一状态 id 不能重复声明（mermaid 会合并成跨分组节点），`validate` 对这两种情况直接 FAIL。状态图要显示中文，用 `state "待支付" as Pending`；函数位置一行名字、一行路径，长路径不会把名字挤成竖排。

没写绑定的节点会被明确标成「未登记」，`validate` 还会检查这些接口能否在证据包或架构文档里找到——写了个代码里根本没有的接口，会被当成编造警告出来。正推产物不标橙色虚线、不弹「N 个形状没交代」，抽屉里如实写「代码还没落地，实现细节暂未登记」。

离线可用：mermaid 与 marked 已内置在 `assets/`，断网照样渲染。

## 自带示例

`examples/order-payment/` 是一条可跑的最小订单支付链路（源码 + 单测 + 期望产物）。仓库里的期望产物是能过自己体检的：

```bash
node scripts/validate.mjs --dir examples/order-payment/expected/shop
# ✔ 失败 0 · 警告 0
```

一条命令把整条链路自检一遍：单测 → 建目录 → 取证 → 落产物 → 体检 → 起服务 → 抓页面。

```bash
node scripts/selftest.mjs
# ✔ 45/45 通过
```

## 作为 Agent 技能安装

把整个目录放进你的技能目录即可，入口是 `SKILL.md`（含 frontmatter 与触发判定）。

触发分四档，避免"我有个需求"这类闲聊也被接走：

| 级别 | 条件 | 动作 |
|---|---|---|
| L0 | 点名本技能 | 无条件触发 |
| L1 | 技术架构设计、状态流转图、按代码反推架构、按单测出流程图等强词 | 直接开工 |
| L2 | 「功能/产品/需求/交互/流程/状态」+ 动作词（生成/画/梳理/反推/拆解） | 触发 |
| L3 | 只有「功能」「产品」「需求」且无动作词 | 不接 |

## 目录结构

```
SKILL.md                 技能入口：触发判定、工作流、交付前自检清单
scripts/                 全部零依赖 Node 脚本
  scaffold.mjs           建产物骨架 + spec.json
  extract.mjs            反推取证：路由/状态/迁移/单测/注释 → evidence
  validate.mjs           体检：缺件、编造、图文档一致性
  serve.mjs              本地渲染服务（图例、交互模式、SVG 导出）
  selftest.mjs           整链路自检 45 项（含 @note / 重名门禁）
references/              四类产物的验收标准、正推/反推/产品级协议
templates/               四件套模板（mmd + md）
assets/                  离线的 mermaid 与 marked
examples/order-payment/  可跑示例：源码 + 单测 + 期望产物
```

## 已知边界

- **只画 mermaid 能表达的东西**。图例识别与交互高亮基于 mermaid 渲染出的 SVG 结构，手写 HTML 画布不认。
- **渲染页为了支持换行，mermaid 跑在 `securityLevel: 'loose'`**。它渲染的是你自己仓库里的 `.mmd`；拿它去渲染来源不明的图之前，先想想 XSS。
- **默认监听 `0.0.0.0` 会把产物根暴露到局域网**（`/raw/` 限定在该根之内，有路径校验），公网环境请显式 `--host 127.0.0.1`。
- **反推是取证，不是通灵**。代码里没有的分支不会画出来；注释和代码打架时以代码为准，并在文档里记一笔冲突。
- 一张图超过 30 个节点就该下钻到功能级，硬塞成 40 个节点的大杂烩是本技能明确反对的画法。

## License

MIT
