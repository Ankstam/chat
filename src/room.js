import { DurableObject } from "cloudflare:workers";
import { LANG_NAMES, performTranslation } from "./translate.js";

export class ChatRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(
      new WebSocketRequestResponsePair("ping", "pong")
    );
  }

  async getMeta() {
    const saved = await this.ctx.storage.get("meta");
    return (
      saved || {
        slots: [],
        langs: {},
        topic: "",
        durationMin: 0,
        engine: "google",
        matched: false,
        expiresAt: null,
        awayDeadline: null,
        closed: false,
      }
    );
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
        const eng = url.searchParams.get("engine") || "google";
        meta.engine = ["google", "deepseek", "off"].includes(eng) ? eng : "google";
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
      const peerLang = (peerAtt && peerAtt.lang) || meta.langs[peerAtt?.cid] || "en";

      const common = {
        type: "connected",
        topic: meta.topic,
        durationMin: meta.durationMin,
        engine: meta.engine,
        expiresAt: meta.expiresAt,
      };
      this.safeSend(server, { ...common, peerLang });
      this.safeSend(peer, { ...common, peerLang: lang });
    } else {
      await this.saveMeta(meta);
      await this.scheduleNextAlarm(meta);
      this.safeSend(server, {
        type: "waiting",
        peerAway: meta.matched,
        topic: meta.topic,
        durationMin: meta.durationMin,
        engine: meta.engine,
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
      const myLang = meta.langs[att.cid] || att.lang || "en";
      const peerLang = (peerAtt && meta.langs[peerAtt.cid]) || (peerAtt && peerAtt.lang) || "en";
      const willTranslate = meta.engine !== "off" && myLang !== peerLang;
      const ts = Date.now();

      this.safeSend(peer, { type: "chat", id, text, ts, translating: willTranslate });
      this.safeSend(ws, { type: "ack", id, status: "delivered", ts });

      if (willTranslate) {
        const engineSnapshot = meta.engine;
        const result = await performTranslation(this.env, text, peerLang, engineSnapshot);
        const latestPeer = this.findPeerSocket(ws, att.cid);
        if (latestPeer) {
          this.safeSend(latestPeer, {
            type: "translation",
            id,
            translatedText: result ? result.translatedText : "",
            engine: result ? result.engine : engineSnapshot,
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
      if (!["google", "deepseek", "off"].includes(msg.engine)) return;
      meta.engine = msg.engine;
      await this.saveMeta(meta);
      this.safeSend(ws, { type: "engine_changed", engine: meta.engine });
      if (peer) this.safeSend(peer, { type: "engine_changed", engine: meta.engine });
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
