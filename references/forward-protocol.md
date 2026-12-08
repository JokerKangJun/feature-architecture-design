# 正推协议：从描述到四件套

适用于：用户口述需求、贴 PRD、贴会议记录、贴一段聊天，还没有代码或代码不是依据。

## 第 0 步：判定产物组合（先判，再动手）

| 用户说的 | 产物 | 粒度 |
|---|---|---|
| "功能需求 / 这个功能怎么做 / 技术方案" | 流程图 + 状态图 + 架构文档 | feature |
| "产品需求 / 整个产品 / 从 0 到 1 / 多模块" | 先功能清单，再四件套；功能逐个下钻 | product，走 `product-protocol.md` |
| 明确提到"用户怎么操作 / 页面怎么走 / 交互" | 在上面基础上再加用户交互图 | 不变 |

粒度判错是最大返工源：一句话里有"整个/全站/从 0 到 1"就是 product，别按 feature 画一张塞满的图。

判不准就问一句，别猜。判完把组合写在回复第一行，用户好纠正。

## 第 1 步：需求澄清（最多 3 问）

只问会改变图结构的问题：
1. 谁会触发这个功能，触发入口是什么？
2. 成功和失败分别长什么样（用户看到什么）？
3. 有没有明确不做的部分？

信息已经够（用户描述里含入口、结果、边界）就**不要问**，直接进第 2 步，把推测写进 `assumptions`。

## 第 2 步：先定状态，再定流程

顺序不能反。流程图的判定点大量来自状态迁移，先定状态能省一半返工。

- 列状态集合：能阻断/放行后续操作的里程碑才算状态（如 `待支付 → 已支付 → 已发货`）
- 列迁移：`源状态 --事件/守卫--> 目标状态`
- 标出：哪些迁移是定时触发，哪些是人工触发，哪些不允许

## 第 3 步：写状态流转图

```bash
node <skill>/scripts/scaffold.mjs --dir docs/spec-arch --slug <slug> --title "<功能名>" --mode forward
# 归属某个产品时加 --parent：
node <skill>/scripts/scaffold.mjs --dir docs/spec-arch --slug <slug> --title "<功能名>" --mode forward --parent <product-slug>
```

按 `templates/state-transition.mmd` 的密度写。每条边都要有事件，不许出现裸迁移。状态用 `state "中文名" as Id` 声明别名，画布不要只剩英文 id；每个状态在文件末尾写一行 `%% @note <id> "这个状态是什么意思"`。

## 第 4 步：写程序流程图

按 `templates/program-flowchart.mmd`：主流程一条线，判定带否决分支，终点标 `[结束：xxx]`，至少一条异常路径。每个形状都要写 `%% @note <id> "这一步做什么、产出什么、失败怎么办"`；正推没有代码，`@bind` 不强制，但职责说明不能省。

判定节点优先对齐第 2 步的状态迁移条件，保持两图一致。

## 第 5 步：写架构文档

按 `templates/architecture.md` 九节写。正推时最容易空的是"失败与降级"和"风险"——但这两节恰恰是评审重点，宁可写"待验证 + 验证方式"，也不要写"无"。

## 第 6 步（按需）：写用户交互图

只在这两种情况下写：需求里明确描述了界面/操作；或用户点名要"交互流转图"。纯后端就在 `spec.json.notApplicable` 登记 `{"user-flow": "纯后端，无界面"}`，别硬画一个假页面流，也别静默少一件。

## 第 7 步：自检 + 起服务

```bash
node <skill>/scripts/validate.mjs --dir docs/spec-arch/<slug>
node <skill>/scripts/serve.mjs --dir docs/spec-arch   # 已有实例会直接复用，不新占端口
```

validate 有 FAIL 就先改，别急着交付。服务起来后把 URL 给用户：

```
流程图：http://127.0.0.1:<port>/?class=program-flowchart&feature=<slug>
状态图：http://127.0.0.1:<port>/?class=state-transition-diagram&feature=<slug>
架构：http://127.0.0.1:<port>/?class=architecture&feature=<slug>
```

## 第 8 步：交付话术

三句话讲完：
1. 生成了哪几个产物、在哪；
2. **哪些是推测的**（对应 `assumptions`）；
3. 哪几个点需要用户拍板（对应 `openQuestions`）。

不要复述图里的内容——用户自己会看。

## 正推的常见错法

- 一上来就画图，状态没定，画到一半发现判定点对不上
- 把所有字段当状态，画出 20 个状态的"状态图"，实际没有任何迁移约束
- 架构文档写成技术栈清单，没有职责边界
- 用户只说了"做个导出功能"，却自作主张补了权限、审计、限流——补可以，但要进 `assumptions` 让用户确认，不能当既定需求
