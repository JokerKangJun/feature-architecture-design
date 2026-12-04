# 反推证据包

- 代码根：`examples/order-payment`
- 生成时间：2026-12-04T12:32:55.892Z
- 扫描：5 个文件 / 19 KB / 跳过超限 0
- 语言分布：.mjs:5

## 1. 入口与部署
- `node src/server.mjs` — npm run start
- `node --test test/*.test.mjs` — npm run test

## 2. 接口/路由（7）
- `src/app.mjs:51` POST /api/orders
- `src/app.mjs:57` GET /api/orders/:id
- `src/app.mjs:61` POST /api/orders/:id/pay
- `src/app.mjs:67` POST /api/orders/:id/ship
- `src/app.mjs:73` POST /api/orders/:id/confirm
- `src/app.mjs:78` POST /api/orders/:id/refund
- `src/app.mjs:84` POST /api/orders/:id/cancel

## 3. 状态枚举（1）
- `src/order-status.mjs:5` ORDER_STATUS → PENDING_PAYMENT | PAID | SHIPPED | COMPLETED | CLOSED | REFUNDING | REFUNDED

## 4. 状态字面量（按出现次数）
- 未识别到

## 5. 状态迁移写入点（7）
- `src/order-service.mjs:79` order.status = ORDER_STATUS.CLOSED（写入 → CLOSED）
- `src/order-service.mjs:136` order.status = ORDER_STATUS.PAID（写入 → PAID）
- `src/order-service.mjs:166` order.status = ORDER_STATUS.SHIPPED（写入 → SHIPPED）
- `src/order-service.mjs:176` order.status = ORDER_STATUS.COMPLETED（写入 → COMPLETED）
- `src/order-service.mjs:188` order.status = ORDER_STATUS.REFUNDING（写入 → REFUNDING）
- `src/order-service.mjs:191` order.status = ORDER_STATUS.REFUNDED（写入 → REFUNDED）
- `src/order-service.mjs:197` order.status = previous（写入 → previous）

## 6. 关键注释（13）
- `src/app.mjs:46` 挂载订单相关接口。失败一律走统一错误映射，用户可见文案在 message 里。
- `src/order-service.mjs:49` 订单服务：创建、支付、超时关单、发货、签收、退款、取消。
- `src/order-service.mjs:50` 依赖注入 repo / stock / gateway / clock，便于单测覆盖超时与网关故障。
- `src/order-service.mjs:76` * 关闭待支付订单并释放库存；非待支付状态不动 */
- `src/order-service.mjs:113` 支付。同一个幂等键重复提交只扣一次款，直接返回首次结果。
- `src/order-service.mjs:114` 网关失败累计到 maxPayAttempts 次时关闭订单并释放库存。
- `src/order-service.mjs:182` * 退款：先进入退款中，网关成功才落已退款；网关失败回到退款前状态 */
- `src/order-service.mjs:217` * 内存仓储，示例用；真实项目换成数据库并保证状态写入的原子性 */
- `src/order-service.mjs:241` * 假支付网关，可设定前 N 次失败，用于覆盖降级分支 */
- `src/order-status.mjs:2` 订单状态定义。
- `src/order-status.mjs:3` 状态是能阻断或放行后续操作的里程碑，不是每个字段的变化。
- `src/order-status.mjs:16` 允许的状态流转。表里没有的组合一律拒绝（非法迁移）。
- `src/order-status.mjs:17` 退款失败允许从 REFUNDING 回到原状态，见 order-service 的补偿逻辑。

## 7. 测试用例（15）
- `test/order.test.mjs:43` 创建订单：参数非法直接拒绝
- `test/order.test.mjs:50` 创建订单：库存不足返回冲突
- `test/order.test.mjs:55` 创建订单：成功后进入待支付并占用库存
- `test/order.test.mjs:63` 支付：成功后进入已支付并记录交易号
- `test/order.test.mjs:73` 支付：同一幂等键重复提交只扣一次款
- `test/order.test.mjs:82` 支付：缺少幂等键被拒绝
- `test/order.test.mjs:88` 支付：网关连续失败达到上限后关单并释放库存
- `test/order.test.mjs:102` 超时关单：超过 30 分钟的待支付单被关闭并释放库存
- `test/order.test.mjs:112` 支付：订单已超时后再支付被拒绝
- `test/order.test.mjs:119` 发货：待支付订单不允许发货
- `test/order.test.mjs:125` 履约：发货后签收进入已完成
- `test/order.test.mjs:135` 退款：已支付订单退款成功后进入已退款
- `test/order.test.mjs:144` 退款：网关失败回滚到退款前状态
- `test/order.test.mjs:152` 取消：只有待支付订单能取消
- `test/order.test.mjs:164` 接口契约：订单路由已全部挂载

## 8. 功能线索（按路由首段 / 测试名归组）
- **orders** ×7
  - `POST /api/orders @ src/app.mjs:51`
  - `GET /api/orders/:id @ src/app.mjs:57`
  - `POST /api/orders/:id/pay @ src/app.mjs:61`
  - `POST /api/orders/:id/ship @ src/app.mjs:67`
- **支付** ×5
  - `支付：成功后进入已支付并记录交易号 @ test/order.test.mjs:63`
  - `支付：同一幂等键重复提交只扣一次款 @ test/order.test.mjs:73`
  - `支付：缺少幂等键被拒绝 @ test/order.test.mjs:82`
  - `支付：网关连续失败达到上限后关单并释放库存 @ test/order.test.mjs:88`
- **创建订单** ×3
  - `创建订单：参数非法直接拒绝 @ test/order.test.mjs:43`
  - `创建订单：库存不足返回冲突 @ test/order.test.mjs:50`
  - `创建订单：成功后进入待支付并占用库存 @ test/order.test.mjs:55`
- **退款** ×2
  - `退款：已支付订单退款成功后进入已退款 @ test/order.test.mjs:135`
  - `退款：网关失败回滚到退款前状态 @ test/order.test.mjs:144`
- **超时关单** ×1
  - `超时关单：超过 30 分钟的待支付单被关闭并释放库存 @ test/order.test.mjs:102`
- **发货** ×1
  - `发货：待支付订单不允许发货 @ test/order.test.mjs:119`
- **履约** ×1
  - `履约：发货后签收进入已完成 @ test/order.test.mjs:125`
- **取消** ×1
  - `取消：只有待支付订单能取消 @ test/order.test.mjs:152`
- **接口契约** ×1
  - `接口契约：订单路由已全部挂载 @ test/order.test.mjs:164`

> 使用规则：图上每个节点/每条边若来自代码，必须能回指到本文某个 `file:line`；指不到的写进 assumptions，不许当事实。
