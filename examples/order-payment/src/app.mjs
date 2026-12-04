import http from 'node:http';

function sendJSON(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

async function readJSON(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Error('请求体不是合法 JSON');
  }
}

/** 极简路由表，只为示例可独立运行；生产请用成熟框架 */
export function createApp() {
  const routes = [];
  const add = (method) => (path, handler) => routes.push({ method, path, handler });
  return {
    routes,
    get: add('GET'),
    post: add('POST'),
    put: add('PUT'),
    delete: add('DELETE'),
  };
}

function match(routePath, pathname) {
  const a = routePath.split('/').filter(Boolean);
  const b = pathname.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i += 1) {
    if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
    else if (a[i] !== b[i]) return null;
  }
  return params;
}

/**
 * 挂载订单相关接口。失败一律走统一错误映射，用户可见文案在 message 里。
 */
export function buildApp({ service }) {
  const app = createApp();

  app.post('/api/orders', async (req, res) => {
    const body = await readJSON(req);
    const order = service.create(body);
    sendJSON(res, 201, { order });
  });

  app.get('/api/orders/:id', async (req, res, params) => {
    sendJSON(res, 200, { order: service.get(params.id) });
  });

  app.post('/api/orders/:id/pay', async (req, res, params) => {
    const body = await readJSON(req);
    const result = await service.pay(params.id, { idempotencyKey: body.idempotencyKey });
    sendJSON(res, 200, result);
  });

  app.post('/api/orders/:id/ship', async (req, res, params) => {
    const body = await readJSON(req);
    const order = service.ship(params.id, { trackingNo: body.trackingNo });
    sendJSON(res, 200, { order });
  });

  app.post('/api/orders/:id/confirm', async (req, res, params) => {
    const order = service.confirm(params.id);
    sendJSON(res, 200, { order });
  });

  app.post('/api/orders/:id/refund', async (req, res, params) => {
    const body = await readJSON(req);
    const order = await service.refund(params.id, { reason: body.reason });
    sendJSON(res, 200, { order });
  });

  app.post('/api/orders/:id/cancel', async (req, res, params) => {
    const body = await readJSON(req);
    const order = service.cancel(params.id, { reason: body.reason });
    sendJSON(res, 200, { order });
  });

  app.handler = async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    for (const route of app.routes) {
      if (route.method !== req.method) continue;
      const params = match(route.path, pathname);
      if (!params) continue;
      try {
        await route.handler(req, res, params);
      } catch (err) {
        const status = err.status || 500;
        sendJSON(res, status, { error: { code: err.code || 'INTERNAL', message: err.message } });
      }
      return;
    }
    sendJSON(res, 404, { error: { code: 'NOT_FOUND', message: `没有这个接口：${pathname}` } });
  };

  app.listen = (port = 0) =>
    new Promise((resolve) => {
      const server = http.createServer(app.handler);
      server.listen(port, '127.0.0.1', () => resolve(server));
    });

  return app;
}
