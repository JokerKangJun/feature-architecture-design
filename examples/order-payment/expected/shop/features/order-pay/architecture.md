# 订单支付 技术架构设计

> 反推产物。证据来源：`examples/order-payment`（5 个文件 / 19 KB），逐条对应 `evidence/evidence.md` 的 `file:line`。

## 1. 概览

- **目标**：让一笔订单从"待支付"安全走到"已支付/已关闭"，钱只扣一次，超时能自动回收库存。
- **非目标**：不做商品目录、不做履约轨迹、不做风控评分；退款只到"已退款"状态，不对接财务对账。
- **关键约束**：支付必须幂等；状态只能按 `ALLOWED_TRANSITIONS` 表迁移；支付时限 30 分钟。

## 2. 上下文与边界

| 外部依赖 | 方向 | 用途 | 失败时的影响 |
|---|---|---|---|
| 支付网关 | 调用 | 扣款、退款 | 扣款失败累计 3 次关单；退款失败回滚状态 |
| 库存服务 | 调用 | 占用/释放库存 | 占用失败直接拒绝下单；关单时释放 |
| 定时调度 | 被调用 | 触发超时关单 | 不触发则订单一直挂着，库存被占死 |

- **本功能边界**：从"提交订单参数"到"订单进入已支付或已关闭"，外加退款状态推进。
- **不在边界内**：购物车、优惠计算、物流轨迹、发票。

## 3. 组件与职责

| 组件 | 职责（一句话） | 所在位置 | 依赖 |
|---|---|---|---|
| 状态定义 | 定义状态集合与允许迁移表 | `src/order-status.mjs` | 无 |
| 订单编排 | 创建、支付、关单、发货、签收、退款、取消 | `src/order-service.mjs` | 状态定义、库存、网关、时钟 |
| 接口层 | 把 HTTP 请求映射到编排方法并统一错误出口 | `src/app.mjs` | 订单编排 |
| 进程入口 | 组装依赖并监听端口、挂定时关单 | `src/server.mjs` | 接口层、编排 |

> 职责边界的关键点：状态迁移判断只在编排层做一次（`assertTransition`），接口层不重复判断。

## 4. 关键流程

1. 下单：`POST /api/orders` → 参数校验 → 库存占用 → 写入待支付单（`expiresAt = now + 30min`）→ 返回 201。
2. 支付：`POST /api/orders/:id/pay` → 查幂等键 → 状态校验 → 超时判断 → 网关扣款 → 置已支付 → 写幂等结果。
3. 失败路径：网关抛错时 `payAttempts + 1`，达到 3 次调用 `close()` 关单并释放库存，返回 502。
4. 超时回收：定时调用 `closeExpired()`，把 `expiresAt` 已过的待支付单关闭并释放库存。
5. 退款：先置 `REFUNDING`，网关成功置 `REFUNDED`；网关失败写回 `previous` 状态并抛 502。

与 `program-flowchart.mmd` 一一对应：图里的每个判定都能在 `order-service.mjs` 找到对应 `if`。

## 5. 数据模型

| 实体 | 关键字段 | 说明 |
|---|---|---|
| Order | `id / userId / skuId / qty / amount / status` | 内存 Map，键为订单号 `O{n}` |
| Order | `expiresAt / paidAt / shippedAt / completedAt / refundedAt` | 各阶段时间戳，用于审计与超时判断 |
| Order | `payAttempts / lastPayError` | 失败计数与最后一次失败原因，决定是否关单 |
| Order | `tradeNo / trackingNo / refundNo` | 外部凭证，便于对账 |

- **状态字段**：`status`，取值见 `ORDER_STATUS`，共 7 个。
- **迁移规则**：见 `state-transition.mmd`。落库时机是每次状态赋值之后；当前实现无事务，真实项目必须把"改状态 + 释放库存"放进同一事务或补偿队列。
- **幂等表**：进程内 `Map<idempotencyKey, result>`，重启即失效。

## 6. 接口契约

| 方法 | 路径 | 入参要点 | 出参要点 | 错误码 |
|---|---|---|---|---|
| POST | `/api/orders` | `userId / skuId / qty / amount` | `order` | 400 参数、409 库存 |
| GET | `/api/orders/:id` | 路径参数 | `order` | 404 |
| POST | `/api/orders/:id/pay` | `idempotencyKey` 必填 | `ok / order` | 400、404、409、502 |
| POST | `/api/orders/:id/ship` | `trackingNo` 必填 | `order` | 400、409 |
| POST | `/api/orders/:id/confirm` | 无 | `order` | 409 |
| POST | `/api/orders/:id/refund` | `reason` 必填 | `order` | 400、409、502 |
| POST | `/api/orders/:id/cancel` | `reason` 可选 | `order` | 409 |

- **鉴权**：示例无鉴权；真实项目需在接口层前置用户身份，并校验 `order.userId` 与当前用户一致（当前实现**缺**这条校验，见第 9 节）。
- **幂等**：仅支付接口强制幂等，靠 `idempotencyKey`；发货/退款不幂等，重复调用会被状态机挡住。

## 7. 状态机

- **状态集合**：`PENDING_PAYMENT / PAID / SHIPPED / COMPLETED / CLOSED / REFUNDING / REFUNDED`。
- **触发源**：用户动作（创建、支付、取消、签收、退款申请）、卖家动作（发货）、定时任务（超时关单）。
- **非法迁移的处理**：抛 `StateConflictError`（HTTP 409），不静默忽略。
- **终态**：`CLOSED`、`REFUNDED`，迁移表为空数组。

## 8. 失败与降级

| 场景 | 表现 | 处理 | 用户可见 |
|---|---|---|---|
| 网关扣款超时 | 支付接口 502 | 失败计数 +1，未达上限保持待支付 | "支付失败，请重试" |
| 网关连续失败 3 次 | 订单被关闭 | 关单 + 释放库存 | "订单已关闭，请重新下单" |
| 超过 30 分钟未支付 | 定时关单 | 状态置已关闭、库存回补 | "订单已超时关闭" |
| 支付时已超时 | 409 | 先关单再拒绝 | "订单已超时，请重新下单" |
| 退款通道不可用 | 退款接口 502 | 状态回滚到发起前 | "退款失败，稍后再试" |
| 库存不足 | 409 | 不建单 | "库存不足" |

## 9. 风险与技术债

- **内存存储**：重启即丢单，且多实例之间不可见。上线前必须换数据库，并把状态写入做成带版本号的条件更新（`WHERE status = ?`）。
- **幂等键只在进程内**：重启或多实例会重复扣款，属于资金风险，优先级最高。
- **无用户归属校验**：任何人都能用别人订单号发起支付/退款，必须补 `order.userId === 当前用户`。
- **库存与状态非原子**：关单释放库存失败会出现"单关了、货没回"，需要补偿任务对账。
- **定时关单是单实例 setInterval**：多实例会重复关单（幂等上无害，但会重复释放库存）。

## 附：证据对照

| 结论 | 证据 |
|---|---|
| 7 个状态 | `src/order-status.mjs:5` |
| 迁移白名单 | `src/order-status.mjs:16` |
| 关单释放库存 | `src/order-service.mjs:76` |
| 支付幂等 | `src/order-service.mjs:113` |
| 超时关单扫描 | `src/order-service.mjs:155` |
| 7 条路由 | `src/app.mjs:51-84` |
