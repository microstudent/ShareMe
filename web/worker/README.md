# ShareMe Sync — Cloudflare Workers + Durable Objects

用 Cloudflare Workers + SQLite Durable Objects（支持免费版套餐）托管 ShareMe Web 的跨公网/跨设备实时信令服务。

## 部署步骤

```bash
cd /home/leavesgeek/shareme-web/worker
npx wrangler login
npx wrangler deploy
```

部署成功后会得到类似下面的地址：
```text
https://shareme-sync.<your-subdomain>.workers.dev
```

检查健康状态：
```bash
curl https://shareme-sync.<your-subdomain>.workers.dev/health
```

## 前端接入

将 WebSocket 地址指向 `wss://shareme-sync.<your-subdomain>.workers.dev/ws`：

1. **快速测试**：打开 `https://microstudent.github.io/playground/shareme/?ws=wss://shareme-sync.<your-subdomain>.workers.dev/ws`
2. **默认写死**：修改 `public/app.js` 顶部 `DEFAULT_CLOUD_WS_URL` 并重新部署静态站即可。

## 说明
- 每个 4 位数字房间口令通过 `env.SHAREME_ROOM.idFromName(roomPin)` 映射到同一个 Durable Object 实例。
- 使用 WebSocket Hibernation API，空闲时零计费。
- 内置演示曲目可直接在跨公网两台手机间同步；若需跨公网共享用户上传的 MP3 文件，可进一步接入 Cloudflare R2。
