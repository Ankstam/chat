# Whisper · Cloudflare 匿名私聊（中日英 + 自动翻译）

## 快速部署

1. 解压压缩包，进入项目目录。
2. 运行：
   ```bash
   npx wrangler@latest deploy
   ```
   或直接将 `wrangler.toml` 与 `src/index.js` 推送至 GitHub，在 Cloudflare Dashboard 的 **Workers & Pages -> Create -> Import a repository** 中关联自动部署。
3. 建议在 Worker 的 **Settings -> Domains & Routes** 中绑定自定义域名，避免部分地区运营商阻断默认 `workers.dev`。

## 翻译引擎说明
- **Google 翻译**：默认开启，零配置、低延迟。
- **Cloudflare DeepSeek**：通过 `wrangler.toml` 中的 `[ai]` 绑定调用 Workers AI，自动清洗 `<think>` 推理过程；如未绑定 AI 或模型超时会自动降级到 Google 翻译。
