import { detectTextLang, performTranslation } from "./translate.js";
export { ChatRoomDO } from "./room.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/translate-test") {
      const text = (url.searchParams.get("text") || "为什么没翻译").trim().slice(0, 200);
      const rawTo = (url.searchParams.get("to") || "ja").trim();
      const to = ["zh", "ja", "en"].includes(rawTo) ? rawTo : "ja";
      const rawEng = (url.searchParams.get("engine") || "deepseek").trim();
      const engine = ["deepseek", "google"].includes(rawEng) ? rawEng : "deepseek";
      const detected = detectTextLang(text);
      const result = await performTranslation(env, text, to, engine, detected);

      return Response.json({
        hasAiBinding: Boolean(env && env.AI),
        configuredModel: env?.DEEPSEEK_MODEL || null,
        detectedSource: detected,
        targetLang: to,
        requestedEngine: engine,
        result,
      });
    }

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
