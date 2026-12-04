import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createOrderService,
  createMemoryRepo,
  createMemoryStock,
  createFakeGateway,
  ValidationError,
  NoStockError,
  StateConflictError,
  PaymentError,
} from '../src/order-service.mjs';
import { ORDER_STATUS } from '../src/order-status.mjs';
import { buildApp } from '../src/app.mjs';

const TTL = 30 * 60 * 1000;

function setup(opts = {}) {
  let now = 1_700_000_000_000;
  const clock = () => now;
  const advance = (ms) => {
    now += ms;
  };
  const repo = createMemoryRepo();
  const stock = createMemoryStock({ SKU_A: 5, SKU_B: 1 });
  const gateway = createFakeGateway(opts);
  const events = [];
  const service = createOrderService({
    repo,
    stock,
    gateway,
    clock,
    ttlMs: TTL,
    maxPayAttempts: 3,
    onEvent: (name, order) => events.push([name, order.id]),
  });
  return { service, repo, stock, gateway, events, advance };
}

const goodOrder = { userId: 'u1', skuId: 'SKU_A', qty: 1, amount: 9900 };

test('创建订单：参数非法直接拒绝', () => {
  const { service } = setup();
  assert.throws(() => service.create({ ...goodOrder, qty: 0 }), ValidationError);
  assert.throws(() => service.create({ ...goodOrder, amount: -1 }), ValidationError);
  assert.throws(() => service.create({ ...goodOrder, userId: '' }), ValidationError);
});

test('创建订单：库存不足返回冲突', () => {
  const { service } = setup();
  assert.throws(() => service.create({ ...goodOrder, skuId: 'SKU_B', qty: 2 }), NoStockError);
});

test('创建订单：成功后进入待支付并占用库存', () => {
  const { service, stock } = setup();
  const order = service.create(goodOrder);
  assert.equal(order.status, ORDER_STATUS.PENDING_PAYMENT);
  assert.equal(order.expiresAt - order.createdAt, TTL);
  assert.equal(stock.snapshot().SKU_A, 4);
});

test('支付：成功后进入已支付并记录交易号', async () => {
  const { service, events } = setup();
  const order = service.create(goodOrder);
  const result = await service.pay(order.id, { idempotencyKey: 'k1' });
  assert.equal(result.ok, true);
  assert.equal(result.order.status, ORDER_STATUS.PAID);
  assert.match(result.order.tradeNo, /^T\d+$/);
  assert.deepEqual(events.map((e) => e[0]), ['order.created', 'order.paid']);
});

test('支付：同一幂等键重复提交只扣一次款', async () => {
  const { service, gateway } = setup();
  const order = service.create(goodOrder);
  const first = await service.pay(order.id, { idempotencyKey: 'k1' });
  const second = await service.pay(order.id, { idempotencyKey: 'k1' });
  assert.equal(first, second);
  assert.equal(gateway.chargeCalls, 1);
});

test('支付：缺少幂等键被拒绝', async () => {
  const { service } = setup();
  const order = service.create(goodOrder);
  await assert.rejects(() => service.pay(order.id, {}), ValidationError);
});

test('支付：网关连续失败达到上限后关单并释放库存', async () => {
  const { service, stock } = setup({ failTimes: 3 });
  const order = service.create(goodOrder);
  assert.equal(stock.snapshot().SKU_A, 4);

  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(() => service.pay(order.id, { idempotencyKey: `k${i}` }), PaymentError);
  }
  await assert.rejects(() => service.pay(order.id, { idempotencyKey: 'k3' }), PaymentError);

  assert.equal(service.get(order.id).status, ORDER_STATUS.CLOSED);
  assert.equal(stock.snapshot().SKU_A, 5);
});

test('超时关单：超过 30 分钟的待支付单被关闭并释放库存', () => {
  const { service, stock, advance } = setup();
  const order = service.create(goodOrder);
  advance(TTL + 1);
  const closed = service.closeExpired();
  assert.equal(closed.length, 1);
  assert.equal(closed[0].status, ORDER_STATUS.CLOSED);
  assert.equal(stock.snapshot().SKU_A, 5);
});

test('支付：订单已超时后再支付被拒绝', async () => {
  const { service, advance } = setup();
  const order = service.create(goodOrder);
  advance(TTL + 1);
  await assert.rejects(() => service.pay(order.id, { idempotencyKey: 'late' }), StateConflictError);
});

test('发货：待支付订单不允许发货', () => {
  const { service } = setup();
  const order = service.create(goodOrder);
  assert.throws(() => service.ship(order.id, { trackingNo: 'SF1' }), StateConflictError);
});

test('履约：发货后签收进入已完成', async () => {
  const { service } = setup();
  const order = service.create(goodOrder);
  await service.pay(order.id, { idempotencyKey: 'k1' });
  service.ship(order.id, { trackingNo: 'SF1' });
  const done = service.confirm(order.id);
  assert.equal(done.status, ORDER_STATUS.COMPLETED);
  assert.ok(done.completedAt);
});

test('退款：已支付订单退款成功后进入已退款', async () => {
  const { service } = setup();
  const order = service.create(goodOrder);
  await service.pay(order.id, { idempotencyKey: 'k1' });
  const refunded = await service.refund(order.id, { reason: '七天无理由' });
  assert.equal(refunded.status, ORDER_STATUS.REFUNDED);
  assert.match(refunded.refundNo, /^R\d+$/);
});

test('退款：网关失败回滚到退款前状态', async () => {
  const { service } = setup({ refundFailTimes: 1 });
  const order = service.create(goodOrder);
  await service.pay(order.id, { idempotencyKey: 'k1' });
  await assert.rejects(() => service.refund(order.id, { reason: '重复下单' }), PaymentError);
  assert.equal(service.get(order.id).status, ORDER_STATUS.PAID);
});

test('取消：只有待支付订单能取消', async () => {
  const { service, stock } = setup();
  const order = service.create(goodOrder);
  const canceled = service.cancel(order.id, { reason: '用户取消' });
  assert.equal(canceled.status, ORDER_STATUS.CLOSED);
  assert.equal(stock.snapshot().SKU_A, 5);

  const paid = service.create(goodOrder);
  await service.pay(paid.id, { idempotencyKey: 'k2' });
  assert.throws(() => service.cancel(paid.id), StateConflictError);
});

test('接口契约：订单路由已全部挂载', () => {
  const { service } = setup();
  const app = buildApp({ service });
  const paths = app.routes.map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(paths, [
    'POST /api/orders',
    'GET /api/orders/:id',
    'POST /api/orders/:id/pay',
    'POST /api/orders/:id/ship',
    'POST /api/orders/:id/confirm',
    'POST /api/orders/:id/refund',
    'POST /api/orders/:id/cancel',
  ]);
});
