import { buildApp } from './app.mjs';
import { createOrderService, createMemoryRepo, createMemoryStock, createFakeGateway } from './order-service.mjs';

const repo = createMemoryRepo();
const stock = createMemoryStock({ SKU_BOOK: 100, SKU_CUP: 3 });
const gateway = createFakeGateway();

const service = createOrderService({
  repo,
  stock,
  gateway,
  onEvent: (name, order) => console.log(`[event] ${name} ${order.id} ${order.status}`),
});

const app = buildApp({ service });
const server = await app.listen(Number(process.env.PORT || 3021));
console.log(`订单支付示例已启动 http://127.0.0.1:${server.address().port}`);

// 定时关单：生产环境应放到调度器里，这里仅演示
setInterval(() => {
  const closed = service.closeExpired();
  if (closed.length) console.log(`[cron] 关闭超时订单 ${closed.length} 笔`);
}, 60 * 1000).unref();
