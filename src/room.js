import { DurableObject } from "cloudflare:workers";
import { LANG_NAMES, detectTextLang, performTranslation } from "./translate.js";

const VALID_ENGINES = ["google", "deepseek", "off"];

export class ChatRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong")
    );
  }

  async getMeta() {
    const saved = await this.ctx.storage.get("meta");
    if (saved) {
      if (!saved.engines) saved.engines = {};
      return saved;
    }
    return {
      slots: [],
      langs: {},
      engines: {},
      topic: "",
      durationMin: 0,
      matched: false,
      expiresAt: null,
      awayDeadline: null,
      closed: false,
    };
  }

  async saveMeta(meta) {
    await this.ctx.storage.put("meta", meta);
  }

  async scheduleNextAlarm(meta) {
    if (meta.closed) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    const candidates = [];
    if (meta.expiresAt) candidates.push(meta.expiresAt);
    if (meta.awayDeadline) candidates.push(meta.awayDeadline);
    if (candidates.length === 0) {
      await this.ctx.storage.deleteAlarm();
    } else {
      await this.ctx.storage.setAlarm(Math.min(...candidates));
    }
  }

  findPeerSocket(excludeWs, myCid) {
    for (const s of this.ctx.getWebSockets()) {
      if (s === excludeWs || s.readyState !== 1) continue;
      const att = s.deserializeAttachment();
      if (att && att.cid && att.cid !== myCid) return s;
    }
    return null;
  }

  hasOtherActiveSocketForCid(excludeWs, cid) {
    for (const s of this.ctx.getWebSockets()) {
      if (s === excludeWs || s.readyState !== 1) continue;
      const att = s.deserializeAttachment();
      if (att && att.cid === cid) return true;
    }
    return false;
  }

  safeSend(ws, data) {
    try {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(data));
    } catch {}
  }

  async fetch(request) {
    const url = new URL(request.url);
    const cid = (url.searchParams.get("cid") || "").trim() || crypto.randomUUID();
    const rawLang = (url.searchParams.get("lang") || "en").trim();
    const lang = LANG_NAMES[rawLang] ? rawLang : "en";
    const rawEngine = (url.searchParams.get("engine") || "").trim();
    const reqEngine = VALID_ENGINES.includes(rawEngine) ? rawEngine : null;

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);

    const meta = await this.getMeta();

    if (meta.closed || (meta.expiresAt && Date.now() >= meta.expiresAt)) {
      meta.closed = true;
      await this.saveMeta(meta);
      this.safeSend(server, { type: "ended", reason: "already_closed" });
      server.close(1000, "closed");
      return new Response(null, { status: 101, webSocket: client });
    }

    if (!meta.slots.includes(cid)) {
      if (meta.slots.length >= 2) {
        this.safeSend(server, { type: "room_full" });
        server.close(1000, "full");
        return new Response(null, { status: 101, webSocket: client });
      }
      if (meta.slots.length === 0) {
        const dur = parseInt(url.searchParams.get("dur") || "0", 10);
        meta.durationMin = Number.isFinite(dur) && dur > 0 ? Math.min(dur, 240) : 0;
        meta.topic = (url.searchParams.get("topic") || "").trim().slice(0, 50);
      }
      meta.slots.push(cid);
      if (meta.slots.length === 2) {
        meta.matched = true;
        if (meta.durationMin > 0 && !meta.expiresAt) {
          meta.expiresAt = Date.now() + meta.durationMin * 60000;
        }
      }
    }

    meta.langs[cid] = lang;
    if (reqEngine) {
      meta.engines[cid] = reqEngine;
    } else if (!meta.engines[cid]) {
      meta.engines[cid] = "google";
    }

    for (const s of this.ctx.getWebSockets()) {
      if (s === server) continue;
      const att = s.deserializeAttachment();
      if (att && att.cid === cid) {
        try {
          s.serializeAttachment({ cid: null });
          s.close(1000, "replaced");
        } catch {}
      }
    }

    server.serializeAttachment({ cid, lang });

    const peer = this.findPeerSocket(server, cid);
    if (peer) {
      meta.awayDeadline = null;
      await this.saveMeta(meta);
      await this.scheduleNextAlarm(meta);

      const peerAtt = peer.deserializeAttachment();
      const peerCid = peerAtt?.cid;
      const peerLang = (peerCid && meta.langs[peerCid]) || peerAtt?.lang || "en";
      const peerEngine = (peerCid && meta.engines[peerCid]) || "google";

      const common = {
        type: "connected",
        topic: meta.topic,
        durationMin: meta.durationMin,
        expiresAt: meta.expiresAt,
      };
      // 各自只接收自己的翻译引擎配置
      this.safeSend(server, { ...common, engine: meta.engines[cid], peerLang });
      this.safeSend(peer, { ...common, engine: peerEngine, peerLang: lang });
    } else {
      await this.saveMeta(meta);
      await this.scheduleNextAlarm(meta);
      this.safeSend(server, {
        type: "waiting",
        peerAway: meta.matched,
        topic: meta.topic,
        durationMin: meta.durationMin,
        engine: meta.engines[cid],
      });
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, rawMessage) {
    if (typeof rawMessage !== "string") return;
    let msg;
    try {
      msg = JSON.parse(rawMessage);
    } catch {
      return;
    }

    const att = ws.deserializeAttachment();
    if (!att || !att.cid) return;

    const meta = await this.getMeta();
    if (meta.closed) return;

    const peer = this.findPeerSocket(ws, att.cid);

    if (msg.type === "chat") {
      const text = typeof msg.text === "string" ? msg.text.trim().slice(0, 4000) : "";
      const id = typeof msg.id === "string" ? msg.id.slice(0, 40) : crypto.randomUUID();
      if (!text || !peer) return;

      const peerAtt = peer.deserializeAttachment();
      const peerCid = peerAtt?.cid;
      const peerLang = (peerCid && meta.langs[peerCid]) || peerAtt?.lang || "en";
      const peerEngine = (peerCid && meta.engines[peerCid]) || "google";

      // 以消息实际文本语种与接收方界面语言比较，纯数字/emoji 不翻译
      const textLang = detectTextLang(text);
      const willTranslate = peerEngine !== "off" && Boolean(textLang) && textLang !== peerLang;
      const ts = Date.now();

      this.safeSend(peer, { type: "chat", id, text, ts, translating: willTranslate });
      this.safeSend(ws, { type: "ack", id, status: "delivered", ts });

      if (willTranslate) {
        const result = await performTranslation(this.env, text, peerLang, peerEngine, textLang);
        const latestPeer = this.findPeerSocket(ws, att.cid);
        if (latestPeer && result) {
          this.safeSend(latestPeer, {
            type: "translation",
            id,
            translatedText: result.translatedText,
            engine: result.engine,
            fallbackFrom: result.fallbackFrom,
            warning: result.warning,
            error: result.error,
          });
        }
      }
    } else if (msg.type === "read") {
      if (!peer || !Array.isArray(msg.ids)) return;
      this.safeSend(peer, { type: "read_receipt", ids: msg.ids.slice(0, 50) });
    } else if (msg.type === "typing") {
      if (!peer) return;
      this.safeSend(peer, { type: "typing", isTyping: Boolean(msg.isTyping) });
    } else if (msg.type === "set_lang") {
      const newLang = LANG_NAMES[msg.lang] ? msg.lang : "en";
      meta.langs[att.cid] = newLang;
      ws.serializeAttachment({ cid: att.cid, lang: newLang });
      await this.saveMeta(meta);
      if (peer) this.safeSend(peer, { type: "peer_lang", lang: newLang });
    } else if (msg.type === "set_engine") {
      if (!VALID_ENGINES.includes(msg.engine)) return;
      // 仅更新操作者自己的引擎，不广播给对方
      meta.engines[att.cid] = msg.engine;
      await this.saveMeta(meta);
      this.safeSend(ws, { type: "engine_changed", engine: msg.engine });
    } else if (msg.type === "end") {
      meta.closed = true;
      await this.saveMeta(meta);
      await this.ctx.storage.deleteAlarm();
      this.safeSend(ws, { type: "ended", reason: "self_ended" });
      if (peer) {
        this.safeSend(peer, { type: "ended", reason: "peer_ended" });
        try { peer.close(1000, "ended"); } catch {}
      }
      try { ws.close(1000, "ended"); } catch {}
    } else if (msg.type === "leave") {
      if (meta.matched) {
        meta.closed = true;
        await this.saveMeta(meta);
        await this.ctx.storage.deleteAlarm();
        if (peer) {
          this.safeSend(peer, { type: "ended", reason: "peer_left" });
          try { peer.close(1000, "peer_left"); } catch {}
        }
      }
      try { ws.close(1000, "left"); } catch {}
    }
  }

  async webSocketClose(ws) {
    await this.handleSocketDrop(ws);
  }

  async webSocketError(ws) {
    await this.handleSocketDrop(ws);
  }

  async handleSocketDrop(ws) {
    const att = ws.deserializeAttachment();
    if (!att || !att.cid) return;
    if (this.hasOtherActiveSocketForCid(ws, att.cid)) return;

    const meta = await this.getMeta();
    if (meta.closed) return;

    if (meta.matched) {
      const peer = this.findPeerSocket(ws, att.cid);
      if (peer) this.safeSend(peer, { type: "peer_away" });
      meta.awayDeadline = Date.now() + 30000;
      await this.saveMeta(meta);
      await this.scheduleNextAlarm(meta);
    }
  }

  async alarm() {
    const meta = await this.getMeta();
    if (meta.closed) return;
    const now = Date.now();

    const activeSockets = [];
    const activeCids = new Set();
    for (const s of this.ctx.getWebSockets()) {
      if (s.readyState !== 1) continue;
      const att = s.deserializeAttachment();
      if (att && att.cid) {
        activeCids.add(att.cid);
        activeSockets.push(s);
      }
    }

    if (meta.expiresAt && now >= meta.expiresAt) {
      meta.closed = true;
      await this.saveMeta(meta);
      await this.ctx.storage.deleteAlarm();
      for (const s of activeSockets) {
        this.safeSend(s, { type: "ended", reason: "time_up" });
        try { s.close(1000, "time_up"); } catch {}
      }
      return;
    }

    if (meta.awayDeadline && now >= meta.awayDeadline) {
      if (activeCids.size < 2) {
        meta.closed = true;
        await this.saveMeta(meta);
        await this.ctx.storage.deleteAlarm();
        for (const s of activeSockets) {
          this.safeSend(s, { type: "ended", reason: "peer_timeout" });
          try { s.close(1000, "timeout"); } catch {}
        }
        return;
      } else {
        meta.awayDeadline = null;
        await this.saveMeta(meta);
      }
    }

    await this.scheduleNextAlarm(meta);
  }
}
