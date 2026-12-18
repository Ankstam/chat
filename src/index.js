// 必须从入口导出 Durable Object 类，否则 Wrangler 部署会报错
export { ChatRoomDO } from "./room.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected WebSocket", { status: 426 });
      }
      const room = (url.searchParams.get("room") || "").trim();
      if (!room || room.length > 64) {
        return new Response("Invalid room", { status: 400 });
      }
      const id = env.CHAT_ROOM.idFromName(room);
      const stub = env.CHAT_ROOM.get(id);
      return stub.fetch(request);
    }

    return env.ASSETS.fetch(request);
  },
};
