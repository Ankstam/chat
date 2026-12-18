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


whisper-anon-chat/
├── wrangler.toml          # 配置文件（新增 [assets] 指向 public/）
├── src/                   # 【后端：Wrangler 自动打包】
│   ├── index.js           # 入口路由（~20 行，仅转发 /ws 请求）
│   ├── room.js            # ChatRoomDO 核心逻辑（连接、倒计时、回执、离线检测）
│   └── translate.js       # 翻译模块（Google 翻译 + Cloudflare DeepSeek AI）
└── public/                # 【前端：静态托管，免费且不消耗 Worker 请求数】
    ├── index.html         # 纯页面骨架（不再混写大段 CSS 和 JS）
    ├── css/
    │   └── style.css      # 主题配色、布局与全部动画
    └── js/
        ├── i18n.js        # 中/日/英三语字典与语言检测
        ├── ui.js          # 气泡渲染、译文展开、已读回执与动效操作
        └── app.js         # WebSocket 通信、状态机与本地预览逻辑
