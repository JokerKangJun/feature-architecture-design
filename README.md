# 功能架构设计

把一个功能或产品交给它，出成五张图：程序流程图、状态流转图、用户交互流转图、技术实现链路图，加一份技术架构设计。每张图的节点都能点开看它调什么接口、落哪张表、关键函数在哪；反推出来的每一条边都能回指代码行号。

![Node](https://img.shields.io/badge/Node-18%2B-7c5cff) ![协议](https://img.shields.io/badge/%E5%8D%8F%E8%AE%AE-MIT-7c5cff) ![产物](https://img.shields.io/badge/%E4%BA%A7%E7%89%A9-%E4%BA%94%E4%BB%B6%E5%A5%97-7c5cff)

## 亮点

- **五件套，一页一个页签**：运行时怎么走、状态怎么变、用户怎么点、这套东西怎么造出来的、有哪些组件——五个问题五张图，不把不同视角硬塞进一张大杂烩。
- **正推、反推、两者对照**：只有一句话描述就正推；手上有代码就反推取证，每一条边都带 `file:line`，指不到证据的画虚线标"推断"；两边都给就走 `--mode both`，先定目标再核实差异。
- **图上的形状能点开**：点「交互模式」再点任意节点，右侧抽屉列出这个节点调的接口、落的表、用的技术栈、关键函数在哪——数据只认图里的绑定注释，不靠猜。
- **体检挡住糊弄**：少一件产物、形状没交代、节点名和文档对不上、关键函数行号写错，体检直接 FAIL。反推要求每一个形状都有 `%% @bind`。
- **断网照样跑**：mermaid 和 marked 都在 `assets/` 里，渲染服务零依赖，不装任何包。

## 安装

需要 Node 18+，不用 `npm install`。把整个目录放进你的技能目录即可，入口是 `SKILL.md`。

放进 DSH：

```bash
cp -R feature-architecture-design ~/.dsh/skills/
```

放进 Claude / Codex / Copilot 等工具，换对应的技能目录即可，用法一样。

## 使用

**直接说人话就行**：「把支付这条业务线整理一下」「按现有代码反推这个模块的架构」「生成一个技术架构设计」。点名本技能无条件触发；说「功能」「产品」「需求」但没动作词的不接，避免闲聊被误判成需求。

几个常用命令：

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

服务起好后，五个页签分别看：

| 链接 | 看什么 |
|---|---|
| `/?class=program-flowchart&feature=<rel>` | 程序流程图 |
| `/?class=state-transition-diagram&feature=<rel>` | 状态流转图 |
| `/?class=user-flow&feature=<rel>` | 用户交互流转图 |
| `/?class=tech-pipeline&feature=<rel>` | 技术实现链路图 |
| `/?class=architecture&feature=<rel>` | 技术架构设计（内嵌图 + 目录） |

每张图下方自动生成图例，只列这张图里真实出现的形状。默认静态、纯 SVG，可直接截图、可下载；点「交互模式」后可以高亮同类形状，点节点则反指回图例。

**形状绑定**写成这样，抽屉里就能看到出处：

```mermaid
%% @bind <节点id> api="POST /api/orders" table="orders" stack="Express 4 + MySQL" func="createOrder @ src/app.mjs:51"
```

`spec.json` 的 `version` 形如 `20261204-211724`，页面标题旁显示，点开可看历史版本与每版改了什么。用 `scripts/version.mjs` 打版本，缺版本号体检直接 FAIL。

仓库自带一条可跑的最小订单支付链路，验一下环境是否正常：

```bash
node scripts/validate.mjs --dir examples/order-payment/expected/shop
# ✔ 失败 0 · 警告 0

node scripts/selftest.mjs
# ✔ 37/37 通过
```

## 要求

- Node 18+，无第三方依赖。
- 反推要给代码目录或单测；只给个名字也能出图，但那是正推，推测会写进 `spec.json.assumptions`。
- 图用 mermaid 语法。图例识别与交互高亮基于 mermaid 渲染出的 SVG，手写 HTML 画布不认。
- 渲染页为了换行跑在 `securityLevel: 'loose'`。它渲染的是你自己仓库里的 `.mmd`；拿它渲染来源不明的图之前先想想 XSS。
- `--host 0.0.0.0` 会把产物根暴露到局域网，公网别这么用。
- 分享给同事不是改链接 IP：默认只监听 `127.0.0.1`，只把链接里的 IP 换成自己的，同事那边仍是连接被拒。要分享先停掉再 `--host 0.0.0.0` 重启（旧实例在跑需加 `--kill-old`），终端打印的局域网链接才是发给同事的。
- 一张图超过 30 个节点就该下钻到功能级，硬塞成 40 个节点的大杂烩是本技能明确反对的画法。

## 许可证

MIT
