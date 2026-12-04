/**
 * 订单状态定义。
 * 状态是能阻断或放行后续操作的里程碑，不是每个字段的变化。
 */
export const ORDER_STATUS = {
  PENDING_PAYMENT: 'PENDING_PAYMENT',
  PAID: 'PAID',
  SHIPPED: 'SHIPPED',
  COMPLETED: 'COMPLETED',
  CLOSED: 'CLOSED',
  REFUNDING: 'REFUNDING',
  REFUNDED: 'REFUNDED',
};

/**
 * 允许的状态流转。表里没有的组合一律拒绝（非法迁移）。
 * 退款失败允许从 REFUNDING 回到原状态，见 order-service 的补偿逻辑。
 */
export const ALLOWED_TRANSITIONS = {
  PENDING_PAYMENT: ['PAID', 'CLOSED'],
  PAID: ['SHIPPED', 'REFUNDING'],
  SHIPPED: ['COMPLETED', 'REFUNDING'],
  COMPLETED: ['REFUNDING'],
  REFUNDING: ['REFUNDED', 'PAID', 'SHIPPED', 'COMPLETED'],
  CLOSED: [],
  REFUNDED: [],
};

export const TERMINAL_STATUS = ['CLOSED', 'REFUNDED'];

export function canTransition(from, to) {
  return (ALLOWED_TRANSITIONS[from] || []).includes(to);
}
