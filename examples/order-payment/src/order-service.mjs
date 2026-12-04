import { ORDER_STATUS, canTransition } from './order-status.mjs';

export class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.code = 'VALIDATION';
    this.status = 400;
  }
}

export class NotFoundError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotFoundError';
    this.code = 'NOT_FOUND';
    this.status = 404;
  }
}

export class NoStockError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NoStockError';
    this.code = 'NO_STOCK';
    this.status = 409;
  }
}

export class StateConflictError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StateConflictError';
    this.code = 'STATE_CONFLICT';
    this.status = 409;
  }
}

export class PaymentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentError';
    this.code = 'PAYMENT_FAILED';
    this.status = 502;
  }
}

/**
 * 订单服务：创建、支付、超时关单、发货、签收、退款、取消。
 * 依赖注入 repo / stock / gateway / clock，便于单测覆盖超时与网关故障。
 */
export function createOrderService({
  repo,
  stock,
  gateway,
  clock = () => Date.now(),
  ttlMs = 30 * 60 * 1000,
  maxPayAttempts = 3,
  onEvent = () => {},
}) {
  let seq = 0;
  const idempotency = new Map();

  function mustGet(orderId) {
    const order = repo.get(orderId);
    if (!order) throw new NotFoundError(`订单不存在：${orderId}`);
    return order;
  }

  function assertTransition(order, next) {
    if (!canTransition(order.status, next)) {
      throw new StateConflictError(`订单当前为 ${order.status}，不允许迁移到 ${next}`);
    }
  }

  /** 关闭待支付订单并释放库存；非待支付状态不动 */
  function close(order, reason) {
    if (order.status !== ORDER_STATUS.PENDING_PAYMENT) return order;
    order.status = ORDER_STATUS.CLOSED;
    order.closedReason = reason;
    order.closedAt = clock();
    stock.release(order.skuId, order.qty);
    onEvent('order.closed', order);
    return order;
  }

  function create({ userId, skuId, qty, amount }) {
    if (!userId) throw new ValidationError('userId 必填');
    if (!skuId) throw new ValidationError('skuId 必填');
    if (!Number.isInteger(qty) || qty <= 0) throw new ValidationError('数量必须是正整数');
    if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError('金额必须大于 0');
    if (!stock.reserve(skuId, qty)) throw new NoStockError(`库存不足：${skuId}`);

    const now = clock();
    const order = {
      id: `O${++seq}`,
      userId,
      skuId,
      qty,
      amount,
      status: ORDER_STATUS.PENDING_PAYMENT,
      payAttempts: 0,
      tradeNo: null,
      createdAt: now,
      expiresAt: now + ttlMs,
    };
    repo.set(order.id, order);
    onEvent('order.created', order);
    return order;
  }

  /**
   * 支付。同一个幂等键重复提交只扣一次款，直接返回首次结果。
   * 网关失败累计到 maxPayAttempts 次时关闭订单并释放库存。
   */
  async function pay(orderId, { idempotencyKey } = {}) {
    if (!idempotencyKey) throw new ValidationError('幂等键必填');
    const hit = idempotency.get(idempotencyKey);
    if (hit) return hit;

    const order = mustGet(orderId);
    if (order.status === ORDER_STATUS.PAID) {
      const result = { ok: true, order, duplicated: true };
      idempotency.set(idempotencyKey, result);
      return result;
    }
    assertTransition(order, ORDER_STATUS.PAID);

    if (clock() >= order.expiresAt) {
      close(order, '支付超时');
      throw new StateConflictError('订单已超时关闭，请重新下单');
    }

    try {
      const receipt = await gateway.charge(order);
      order.status = ORDER_STATUS.PAID;
      order.tradeNo = receipt.tradeNo;
      order.paidAt = clock();
      const result = { ok: true, order };
      idempotency.set(idempotencyKey, result);
      onEvent('order.paid', order);
      return result;
    } catch (err) {
      order.payAttempts += 1;
      order.lastPayError = err.message;
      if (order.payAttempts >= maxPayAttempts) close(order, '支付失败次数过多');
      throw new PaymentError(`支付失败：${err.message}`);
    }
  }

  /** 定时任务入口：把超过支付时限的待支付单关掉 */
  function closeExpired() {
    const closed = [];
    for (const order of repo.values()) {
      if (order.status === ORDER_STATUS.PENDING_PAYMENT && clock() >= order.expiresAt) {
        closed.push(close(order, '支付超时'));
      }
    }
    return closed;
  }

  function ship(orderId, { trackingNo } = {}) {
    const order = mustGet(orderId);
    if (!trackingNo) throw new ValidationError('运单号必填');
    assertTransition(order, ORDER_STATUS.SHIPPED);
    order.status = ORDER_STATUS.SHIPPED;
    order.trackingNo = trackingNo;
    order.shippedAt = clock();
    onEvent('order.shipped', order);
    return order;
  }

  function confirm(orderId) {
    const order = mustGet(orderId);
    assertTransition(order, ORDER_STATUS.COMPLETED);
    order.status = ORDER_STATUS.COMPLETED;
    order.completedAt = clock();
    onEvent('order.completed', order);
    return order;
  }

  /** 退款：先进入退款中，网关成功才落已退款；网关失败回到退款前状态 */
  async function refund(orderId, { reason } = {}) {
    const order = mustGet(orderId);
    if (!reason) throw new ValidationError('退款原因必填');
    assertTransition(order, ORDER_STATUS.REFUNDING);
    const previous = order.status;
    order.status = ORDER_STATUS.REFUNDING;
    try {
      const receipt = await gateway.refund(order, reason);
      order.status = ORDER_STATUS.REFUNDED;
      order.refundNo = receipt.refundNo;
      order.refundedAt = clock();
      onEvent('order.refunded', order);
      return order;
    } catch (err) {
      order.status = previous;
      throw new PaymentError(`退款失败：${err.message}`);
    }
  }

  function cancel(orderId, { reason = '用户取消' } = {}) {
    const order = mustGet(orderId);
    if (order.status !== ORDER_STATUS.PENDING_PAYMENT) {
      throw new StateConflictError(`只有待支付订单能取消，当前为 ${order.status}`);
    }
    return close(order, reason);
  }

  function get(orderId) {
    return mustGet(orderId);
  }

  return { create, pay, closeExpired, ship, confirm, refund, cancel, get };
}

/** 内存仓储，示例用；真实项目换成数据库并保证状态写入的原子性 */
export function createMemoryRepo() {
  return new Map();
}

/** 内存库存，示例用 */
export function createMemoryStock(initial = {}) {
  const left = { ...initial };
  return {
    reserve(skuId, qty) {
      const cur = left[skuId] ?? 0;
      if (cur < qty) return false;
      left[skuId] = cur - qty;
      return true;
    },
    release(skuId, qty) {
      left[skuId] = (left[skuId] ?? 0) + qty;
    },
    snapshot() {
      return { ...left };
    },
  };
}

/** 假支付网关，可设定前 N 次失败，用于覆盖降级分支 */
export function createFakeGateway({ failTimes = 0, refundFailTimes = 0 } = {}) {
  let charges = 0;
  let refunds = 0;
  return {
    async charge() {
      charges += 1;
      if (charges <= failTimes) throw new Error('网关超时');
      return { tradeNo: `T${charges}` };
    },
    async refund() {
      refunds += 1;
      if (refunds <= refundFailTimes) throw new Error('退款通道不可用');
      return { refundNo: `R${refunds}` };
    },
    get chargeCalls() {
      return charges;
    },
    get refundCalls() {
      return refunds;
    },
  };
}
