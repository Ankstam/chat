import { getLang, cycleLang, t } from "./i18n.js";
import {
  dom,
  initTheme,
  applyTheme,
  applyStaticI18n,
  showView,
  resetMessages,
  setComposerEnabled,
  autoResizeInput,
  scrollToBottom,
  addSysPill,
  addMessage,
  updateReceipt,
  attachTranslation,
  setTypingIndicator,
  renderWaitBadges,
  renderSubBar,
  renderTimerDisplay,
  showEndedCard,
} from "./ui.js";

const isDesktopPointer = window.matchMedia && window.matchMedia("(pointer: fine)").matches;

function loadSavedEngine() {
  try {
    const saved = localStorage.getItem("whisper_engine");
    if (["google", "deepseek", "off"].includes(saved)) return saved;
  } catch {}
  return "google";
}

function saveEnginePref(eng) {
  try {
    localStorage.setItem("whisper_engine", eng);
  } catch {}
}

let roomId = "";
let clientId = "";
let selectedDur = 0;
let selectedEngine = loadSavedEngine();
let roomTopic = "";
let roomDurationMin = 0;
let roomExpiresAt = null;
let peerLang = null;

let ws = null;
let pingTimer = null;
let reconnectTimer = null;
let typingTimer = null;
let endConfirmTimer = null;
let countdownTimer = null;

let state = "home";
let endConfirming = false;
let hasGreeted = false;
let intentionalClose = false;
let unreadIncomingIds = [];
let messageHistory = [];

function historyKey(r) {
  return "whisper_hist_" + r;
}

function persistHistory() {
  if (!roomId) return;
  try {
    sessionStorage.setItem(historyKey(roomId), JSON.stringify(messageHistory.slice(-200)));
  } catch {}
}

function clearHistory(r) {
  messageHistory = [];
  if (!r) return;
  try {
    sessionStorage.removeItem(historyKey(r));
  } catch {}
}

function restoreHistory(r) {
  try {
    const raw = sessionStorage.getItem(historyKey(r));
    if (!raw) return false;
    const list = JSON.parse(raw);
    if (!Array.isArray(list) || list.length === 0) return false;
    messageHistory = list;
    for (const item of list) {
      addMessage({
        id: item.id,
        text: item.text,
        who: item.who,
        ts: item.ts,
        translating: false,
      });
      if (item.who === "me" && item.receipt) {
        updateReceipt(item.id, item.receipt);
      }
      if (item.translatedText) {
        attachTranslation(item.id, item.translatedText, item.transEngine || "google");
      }
    }
    return true;
  } catch {
    return false;
  }
}

function recordHistoryMessage(entry) {
  messageHistory.push(entry);
  persistHistory();
}

function updateHistoryField(msgId, patch) {
  const item = messageHistory.find((m) => m.id === msgId);
  if (!item) return;
  Object.assign(item, patch);
  persistHistory();
}

function randomId(len) {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => chars[b % chars.length]).join("");
}

function getClientId(r) {
  const key = "whisper_cid_" + r;
  try {
    const saved = sessionStorage.getItem(key);
    if (saved) return saved;
  } catch {}
  const id = "c_" + randomId(10);
  try {
    sessionStorage.setItem(key, id);
  } catch {}
  return id;
}

function resetEndConfirm() {
  endConfirming = false;
  clearTimeout(endConfirmTimer);
  dom.endBtn.classList.remove("confirming");
  dom.endBtnText.textContent = state === "waiting" ? t("closeRoom") : t("endChat");
}

function setStatus(newState, label) {
  state = newState;
  if (newState === "home") {
    dom.statusPill.classList.remove("visible");
    dom.endBtn.classList.remove("visible");
    resetEndConfirm();
    return;
  }
  dom.statusPill.classList.add("visible");
  dom.statusPill.setAttribute("data-state", newState);
  dom.statusText.textContent = label;

  if (newState === "waiting" || newState === "connected" || newState === "away") {
    dom.endBtn.classList.add("visible");
  } else {
    dom.endBtn.classList.remove("visible");
    resetEndConfirm();
  }
}

function refreshI18n() {
  applyStaticI18n();
  if (state === "waiting") {
    dom.statusText.textContent = t("statusWaiting");
    if (!endConfirming) dom.endBtnText.textContent = t("closeRoom");
  } else if (state === "connected") {
    dom.statusText.textContent = t("statusConnected");
    if (!endConfirming) dom.endBtnText.textContent = t("endChat");
  } else if (state === "away") {
    dom.statusText.textContent = t("statusAway");
  } else if (state === "ended") {
    dom.statusText.textContent = t("statusEnded");
  }
  renderTimerDisplay(roomDurationMin, roomExpiresAt);
}

function cleanupSocket() {
  clearInterval(pingTimer);
  clearTimeout(reconnectTimer);
  if (ws) {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try { ws.close(); } catch {}
    ws = null;
  }
}

function startCountdownLoop() {
  clearInterval(countdownTimer);
  renderTimerDisplay(roomDurationMin, roomExpiresAt);
  if (!roomExpiresAt) return;
  countdownTimer = setInterval(() => {
    renderTimerDisplay(roomDurationMin, roomExpiresAt);
  }, 1000);
}

function goHome() {
  cleanupSocket();
  clearInterval(countdownTimer);
  clearHistory(roomId);
  if (history.replaceState) {
    history.replaceState(null, "", location.pathname);
  }
  setStatus("home", "");
  showView(dom.viewHome);
}

function showNoticeScreen(title, desc) {
  clearInterval(countdownTimer);
  clearHistory(roomId);
  setStatus("home", "");
  dom.noticeTitle.textContent = title;
  dom.noticeDesc.textContent = desc;
  showView(dom.viewNotice);
}

function showEndedInChat(title, desc) {
  clearInterval(countdownTimer);
  clearHistory(roomId);
  setTypingIndicator(false);
  setComposerEnabled(false, false);
  setStatus("ended", t("statusEnded"));
  showEndedCard(title, desc, goHome);
}

function handleEndedReason(reason) {
  if (reason === "already_closed") {
    showNoticeScreen(t("noticeClosedTitle"), t("noticeClosedDesc"));
    return;
  }
  if (!hasGreeted) {
    showNoticeScreen(t("noticeRoomClosedTitle"), t("noticeRoomClosedDesc"));
    return;
  }
  const map = {
    self_ended: [t("endSelfTitle"), t("endSelfDesc")],
    peer_ended: [t("endPeerTitle"), t("endPeerDesc")],
    peer_left: [t("endLeftTitle"), t("endLeftDesc")],
    peer_timeout: [t("endTimeoutTitle"), t("endTimeoutDesc")],
    time_up: [t("endTimeUpTitle"), t("endTimeUpDesc")],
  };
  const [title, desc] = map[reason] || [t("noticeClosedTitle"), t("noticeClosedDesc")];
  showEndedInChat(title, desc);
}

function flushReadReceipts() {
  if (document.visibilityState !== "visible" || unreadIncomingIds.length === 0) return;
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: "read", ids: unreadIncomingIds.slice() }));
  }
  unreadIncomingIds = [];
}

function connectWebSocket(isCreator) {
  cleanupSocket();
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  let q =
    `room=${encodeURIComponent(roomId)}` +
    `&cid=${encodeURIComponent(clientId)}` +
    `&lang=${encodeURIComponent(getLang())}` +
    `&engine=${encodeURIComponent(selectedEngine)}`;
  if (isCreator) {
    q +=
      `&dur=${encodeURIComponent(roomDurationMin)}` +
      `&topic=${encodeURIComponent(roomTopic)}`;
  }

  ws = new WebSocket(`${proto}//${location.host}/ws?${q}`);

  ws.onopen = () => {
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === 1) ws.send("ping");
    }, 15000);
  };

  ws.onmessage = (ev) => {
    if (ev.data === "pong") return;
    let data;
    try { data = JSON.parse(ev.data); } catch { return; }

    if (data.type === "waiting") {
      if (typeof data.topic === "string") roomTopic = data.topic;
      if (typeof data.durationMin === "number") roomDurationMin = data.durationMin;
      if (data.engine) selectedEngine = data.engine;
      renderWaitBadges(roomTopic, roomDurationMin, selectedEngine);
      if (data.peerAway) {
        dom.waitTitle.textContent = t("peerAwayWaitTitle");
        dom.waitSub.textContent = t("peerAwayWaitSub");
        setStatus("away", t("statusAway"));
      } else {
        setStatus("waiting", t("statusWaiting"));
      }
      if (!hasGreeted) showView(dom.viewWait);
    } else if (data.type === "connected") {
      if (typeof data.topic === "string") roomTopic = data.topic;
      if (typeof data.durationMin === "number") roomDurationMin = data.durationMin;
      if (data.engine) selectedEngine = data.engine;
      if (data.expiresAt) roomExpiresAt = data.expiresAt;
      peerLang = data.peerLang || null;

      renderSubBar(roomTopic, selectedEngine, roomDurationMin, roomExpiresAt);
      showView(dom.viewChat);
      setStatus("connected", t("statusConnected"));
      dom.endBtnText.textContent = t("endChat");
      setComposerEnabled(true, true);
      startCountdownLoop();

      if (!hasGreeted) {
        hasGreeted = true;
        const restored = restoreHistory(roomId);
        addSysPill(restored ? t("sysReconnected") : t("sysConnected"));
        if (!restored && peerLang && peerLang !== getLang() && selectedEngine !== "off") {
          addSysPill(t("sysDiffLang"));
        }
      } else {
        addSysPill(t("sysReconnected"));
      }
    } else if (data.type === "chat") {
      setTypingIndicator(false);
      addMessage({
        id: data.id,
        text: data.text,
        who: "other",
        ts: data.ts,
        translating: Boolean(data.translating),
      });
      recordHistoryMessage({ id: data.id, text: data.text, who: "other", ts: data.ts });
      unreadIncomingIds.push(data.id);
      flushReadReceipts();
    } else if (data.type === "translation") {
      attachTranslation(data.id, data.translatedText, data.engine, {
        fallbackFrom: data.fallbackFrom,
        warning: data.warning,
        error: data.error,
      });
      if (data.translatedText) {
        updateHistoryField(data.id, {
          translatedText: data.translatedText,
          transEngine: data.engine,
        });
      }
    } else if (data.type === "ack") {
      const st = data.status || "delivered";
      updateReceipt(data.id, st);
      updateHistoryField(data.id, { receipt: st });
    } else if (data.type === "read_receipt") {
      for (const id of data.ids || []) {
        updateReceipt(id, "read");
        updateHistoryField(id, { receipt: "read" });
      }
    } else if (data.type === "engine_changed") {
      selectedEngine = data.engine;
      saveEnginePref(selectedEngine);
      dom.liveEngine.value = selectedEngine;
      const label =
        selectedEngine === "off"
          ? t("engineOff")
          : selectedEngine === "deepseek"
          ? "DeepSeek AI"
          : "Google";
      addSysPill(t("sysEngineChanged") + label);
    } else if (data.type === "peer_lang") {
      peerLang = data.lang;
    } else if (data.type === "typing") {
      setTypingIndicator(Boolean(data.isTyping));
    } else if (data.type === "peer_away") {
      setTypingIndicator(false);
      setStatus("away", t("statusAway"));
      setComposerEnabled(false, false);
      addSysPill(t("sysPeerAway"));
    } else if (data.type === "ended") {
      intentionalClose = true;
      cleanupSocket();
      handleEndedReason(data.reason);
    } else if (data.type === "room_full") {
      intentionalClose = true;
      cleanupSocket();
      showNoticeScreen(t("noticeFullTitle"), t("noticeFullDesc"));
    }
  };

  ws.onclose = () => {
    clearInterval(pingTimer);
    if (intentionalClose || state === "ended" || state === "home") return;
    setStatus("away", t("statusReconnecting"));
    setComposerEnabled(false, false);
    reconnectTimer = setTimeout(() => {
      if (!intentionalClose && state !== "ended") connectWebSocket(false);
    }, 1800);
  };
}

function enterRoom(id, isCreator) {
  cleanupSocket();
  clearInterval(countdownTimer);
  roomId = id;
  clientId = getClientId(roomId);
  hasGreeted = false;
  intentionalClose = false;
  roomExpiresAt = null;
  peerLang = null;
  unreadIncomingIds = [];
  messageHistory = [];
  resetMessages();

  if (history.replaceState) {
    history.replaceState(null, "", `${location.pathname}?r=${roomId}`);
  }

  dom.linkDisplay.textContent = `${location.origin}${location.pathname}?r=${roomId}`;
  dom.shareBtn.style.display = navigator.share ? "inline-flex" : "none";

  if (isCreator) {
    roomTopic = dom.topicInput.value.trim().slice(0, 50);
    roomDurationMin = selectedDur;
    dom.waitTitle.textContent = t("waitTitle");
    dom.waitSub.textContent = t("waitSub");
    renderWaitBadges(roomTopic, roomDurationMin, selectedEngine);
    setStatus("waiting", t("statusWaiting"));
    dom.endBtnText.textContent = t("closeRoom");
    showView(dom.viewWait);
  } else {
    dom.waitTitle.textContent = t("connectingTitle");
    dom.waitSub.textContent = t("connectingSub");
    dom.waitMeta.innerHTML = "";
    setStatus("waiting", t("statusConnecting"));
    showView(dom.viewWait);
  }

  connectWebSocket(isCreator);
}

function sendMessage() {
  const text = dom.input.value.trim();
  if (!text || state !== "connected") return;

  const msgId = "m_" + randomId(8);
  const ts = Date.now();
  addMessage({ id: msgId, text, who: "me", ts });
  recordHistoryMessage({ id: msgId, text, who: "me", ts, receipt: "sent" });
  dom.input.value = "";
  autoResizeInput(state === "connected");

  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: "typing", isTyping: false }));
    ws.send(JSON.stringify({ type: "chat", id: msgId, text }));
  }
}

// ===== 事件绑定 =====
dom.langBtn.addEventListener("click", () => {
  const next = cycleLang();
  refreshI18n();
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: "set_lang", lang: next }));
  }
});

dom.themeBtn.addEventListener("click", () => {
  const cur = document.documentElement.getAttribute("data-theme");
  applyTheme(cur === "dark" ? "light" : "dark");
});

dom.durGroup.addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  selectedDur = parseInt(btn.getAttribute("data-dur"), 10) || 0;
  dom.durGroup.querySelectorAll(".seg-btn").forEach((el) => el.classList.remove("active"));
  btn.classList.add("active");
});

dom.engineGroup.addEventListener("click", (e) => {
  const btn = e.target.closest(".seg-btn");
  if (!btn) return;
  selectedEngine = btn.getAttribute("data-engine") || "google";
  saveEnginePref(selectedEngine);
  dom.engineGroup.querySelectorAll(".seg-btn").forEach((el) => el.classList.remove("active"));
  btn.classList.add("active");
});

dom.liveEngine.addEventListener("change", () => {
  selectedEngine = dom.liveEngine.value;
  saveEnginePref(selectedEngine);
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: "set_engine", engine: selectedEngine }));
  }
});

dom.createBtn.addEventListener("click", () => enterRoom(randomId(10), true));
dom.noticeNewBtn.addEventListener("click", goHome);

dom.copyBtn.addEventListener("click", () => {
  const text = dom.linkDisplay.textContent;
  const done = () => {
    dom.copyBtn.textContent = t("copiedBtn");
    setTimeout(() => (dom.copyBtn.textContent = t("copyBtn")), 1800);
  };
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  } else {
    fallbackCopy(text, done);
  }
});

function fallbackCopy(text, done) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand("copy"); } catch {}
  document.body.removeChild(ta);
  done();
}

dom.shareBtn.addEventListener("click", () => {
  if (navigator.share) {
    navigator.share({ title: "Whisper", url: dom.linkDisplay.textContent }).catch(() => {});
  }
});

dom.sendBtn.addEventListener("click", sendMessage);

dom.input.addEventListener("input", () => {
  autoResizeInput(state === "connected");
  if (state !== "connected" || !ws || ws.readyState !== 1) return;
  ws.send(JSON.stringify({ type: "typing", isTyping: true }));
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    if (ws && ws.readyState === 1) {
      ws.send(JSON.stringify({ type: "typing", isTyping: false }));
    }
  }, 1400);
});

dom.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && isDesktopPointer) {
    e.preventDefault();
    sendMessage();
  }
});

dom.endBtn.addEventListener("click", () => {
  if (!endConfirming) {
    endConfirming = true;
    dom.endBtn.classList.add("confirming");
    dom.endBtnText.textContent = t("confirmEnd");
    clearTimeout(endConfirmTimer);
    endConfirmTimer = setTimeout(resetEndConfirm, 3000);
    return;
  }
  resetEndConfirm();
  intentionalClose = true;
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify({ type: "end" }));
  } else {
    handleEndedReason("self_ended");
  }
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") flushReadReceipts();
});

window.addEventListener("pagehide", () => {
  if (ws && ws.readyState === 1 && state !== "ended") {
    try { ws.send(JSON.stringify({ type: "leave" })); } catch {}
  }
});

if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => {
    if (dom.viewChat.classList.contains("active")) setTimeout(scrollToBottom, 60);
  });
}

// ===== 启动初始化 =====
initTheme();
dom.engineGroup.querySelectorAll(".seg-btn").forEach((el) => {
  el.classList.toggle("active", el.getAttribute("data-engine") === selectedEngine);
});
refreshI18n();

const urlRoom = (new URLSearchParams(location.search).get("r") || "").trim();
if (urlRoom) {
  enterRoom(urlRoom, false);
} else {
  setStatus("home", "");
  showView(dom.viewHome);
}
