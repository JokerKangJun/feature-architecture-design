# 反推协议：从代码/注释/单测到四件套

适用于：已有代码，要补文档；接手老项目；按某条业务线（如"当前单元测试覆盖的那条线"）生成流程图。

**核心纪律：先取证，再画图。没有 `file:line` 支撑的节点，要么删掉，要么标成推断（虚线）。**

## 第 0 步：界定范围

- 用户指了模块/目录：直接用
- 用户指了业务线/测试：先用测试名或路由前缀圈定文件范围
- 用户指了整仓或说"整个产品"：先在仓库根跑一次 `extract`，用 `featureHints` 归出 3–7 个功能域，报给用户确认后再逐域下钻（走 `product-protocol.md` 第 6 步）
- 用户没指：按"一个可独立讲清的功能"圈定，别一上来扫全仓

圈完先报一句："本次只覆盖 A、B、C 三个目录，D 不在范围内"，让用户有机会纠正。

## 第 1 步：跑取证

```bash
node <skill>/scripts/scaffold.mjs --dir docs/spec-arch --slug <slug> --title "<功能名>" --mode reverse
node <skill>/scripts/extract.mjs --root <代码根> --out docs/spec-arch/<slug>
# 归属产品时，out 要指到 features 下：
node <skill>/scripts/scaffold.mjs --dir docs/spec-arch --slug <slug> --title "<功能名>" --mode reverse --parent <product>
node <skill>/scripts/extract.mjs --root <代码根> --out docs/spec-arch/<product>/features/<slug>
```

产出 `evidence/evidence.md`（人读）与 `evidence.json`（结构化）。它给的是**事实**：

- 入口与部署文件
- 路由/接口清单（带 `file:line`）
- 状态枚举、状态字面量（按出现次数排序）
- 状态写入点（`x.status = …`、`setStatus(…)` 等）
- 关键注释、测试用例名
- 按路由首段/测试名归组的功能线索

## 第 2 步：读证据，先列"事实表"再画图

动手画之前，先在 `architecture.md` 或草稿里写三列：

| 候选状态 | 支持证据（file:line） | 判定 |
|---|---|---|
| `PAID` | `order.ts:88` 写入、`order.ts:120` 读取 | 保留 |
| `DEBUG` | 只在一处常量定义 | 剔除（是开关不是状态） |

判定标准：
- **保留**：既有写入点、又有读取点（读的地方往往就是"它影响了什么"）
- **剔除**：只有定义没有读写；或读写都发生在同一函数内部（是局部变量）
- **存疑**：只有一处写入、没有读取 → 标存疑，进 `openQuestions`

## 第 3 步：画状态流转图

- 状态集合用第 2 步"保留"的那批
- 每条边来自一个**真实的写入点**，图里用注释留证据（**不要写进边标签**——`stateDiagram-v2` 的标签里出现第二个冒号会直接解析失败）：

```mermaid
stateDiagram-v2
  %% @evidence order.ts:88 (支付回调写入 PAID)
  Pending --> Paid: 支付成功回调
```

- 定时/异步触发的迁移单独标注
- 代码里没有终态的，不要硬造 `[*] -->` 收尾；写进 `openQuestions`
- 每个状态写一行 `%% @note <id> "这个状态是什么意思、什么条件下进入"`；两个复合状态里不要复用同一个状态 id，否则 mermaid 会合并成跨分组节点

## 第 4 步：画程序流程图

- 以**入口**为起点（路由 handler / 事件消费 / 定时任务）
- 判定节点来自真实 `if/switch/三元` 分支；提取时看 `evidence.json` 的 `handlers` 与 `comments`
- 失败分支必须来自真实错误处理（`catch`、`res.status(4xx)`、`throw`），不要凭"应该有"补
- 推断出来的分支：虚线 `-.->` 并标 `推断：`
- 每个形状写一行 `%% @note <id> "这一步做什么、失败时怎么办"`；抽屉没有它就只剩上下游，评审看不出职责

## 第 5 步：写架构文档

按 `templates/architecture.md` 九节，但每一节都要落到证据：

- 组件与职责 → 目录/模块路径（`evidence.json` 的文件分布）
- 接口契约 → `routes` 列表（方法 + 路径 + 所在文件）
- 状态机 → 第 3 步的结论 + 不允许的迁移
- 失败与降级 → 代码里真实存在的 catch/降级分支；没有就写"当前无降级，风险见第 9 节"

**冲突要记，不要私自裁决**：代码与注释不一致、测试断言与实现不一致时，单开一节"冲突与存疑"，写清两边证据。

## 第 6 步：按需补用户交互图

只有在代码里存在前端页面/路由（`pages/`、`views/`、`.vue`/`.tsx` 组件目录）时才画；纯后端功能不画，在 `spec.json.notApplicable` 登记 `{"user-flow": "纯后端，无界面"}`。

## 第 7 步：自检 + 起服务 + 交付

```bash
node <skill>/scripts/validate.mjs --dir docs/spec-arch/<slug>
node <skill>/scripts/serve.mjs --dir docs/spec-arch   # 已有实例会直接复用，不新占端口
```

反推交付话术必须包含三句：
1. 覆盖了哪些目录/文件，**没覆盖**什么；
2. 哪些结论是代码直接支撑的，哪些是推断（列出来）；
3. 冲突与存疑各几条，需要用户裁决什么。

## 反推的常见错法

- 没跑取证就凭印象画图（这是幻觉的主要来源）
- 把 `enum` 里所有值都当状态（大多只是类型标记）
- 把日志、注释当成事实（注释会过期，代码不会；冲突时以代码为准并记录）
- 只画 happy path（代码里的 `catch` 分支恰恰是最值钱的部分）
- 画完不校验语法，交付一个渲染报错的页面
