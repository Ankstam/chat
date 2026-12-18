import { getLang, t } from "./i18n.js";

export const dom = {
  viewHome: document.getElementById("view-home"),
  viewWait: document.getElementById("view-wait"),
  viewChat: document.getElementById("view-chat"),
  viewNotice: document.getElementById("view-notice"),
  statusPill: document.getElementById("status-pill"),
  statusText: document.getElementById("status-text"),
  endBtn: document.getElementById("end-btn"),
  endBtnText: document.getElementById("end-btn-text"),
  langBtn: document.getElementById("lang-btn"),
  themeBtn: document.getElementById("theme-btn"),
  iconSun: document.getElementById("icon-sun"),
  iconMoon: document.getElementById("icon-moon"),
  subBar: document.getElementById("sub-bar"),
  topicChip: document.getElementById("topic-chip"),
  timerChip: document.getElementById("timer-chip"),
  liveEngine: document.getElementById("live-engine"),
  topicInput: document.getElementById("topic-input"),
  durGroup: document.getElementById("dur-group"),
  engineGroup: document.getElementById("engine-group"),
  createBtn: document.getElementById("create-btn"),
  linkDisplay: document.getElementById("link-display"),
  waitMeta: document.getElementById("wait-meta"),
  copyBtn: document.getElementById("copy-btn"),
  shareBtn: document.getElementById("share-btn"),
  waitTitle: document.getElementById("wait-title"),
  waitSub: document.getElementById("wait-sub"),
  messages: document.getElementById("messages"),
  typingBar: document.getElementById("typing-bar"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  sendBtn: document.getElementById("send-btn"),
  noticeTitle: document.getElementById("notice-title"),
  noticeDesc: document.getElementById("notice-desc"),
  noticeNewBtn: document.getElementById("notice-new-btn"),
};

let msgNodes = {};

export function resetMessages() {
  msgNodes = {};
  dom.messages.innerHTML = "";
  setTypingIndicator(false);
}

export function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme);
  dom.iconSun.style.display = theme === "dark" ? "block" : "none";
  dom.iconMoon.style.display = theme === "light" ? "block" : "none";
  try {
    localStorage.setItem("whisper_theme", theme);
  } catch {}
}

export function initTheme() {
  try {
    const saved = localStorage.getItem("whisper_theme");
    if (saved === "light" || saved === "dark") applyTheme(saved);
  } catch {}
}

export function applyStaticI18n() {
  const lang = getLang();
  document.documentElement.lang = lang === "zh" ? "zh-CN" : lang;
  dom.langBtn.textContent = t("codeLabel");

  const textMap = {
    "t-hero-tag": "heroTag",
    "t-hero-title": "heroTitle",
    "t-hero-desc": "heroDesc",
    "t-trust-1": "trust1",
    "t-trust-2": "trust2",
    "t-trust-3": "trust3",
    "t-step-1": "step1",
    "t-step-2": "step2",
    "t-step-3": "step3",
    "t-card-title": "cardTitle",
    "t-card-badge": "cardBadge",
    "t-topic-label": "topicLabel",
    "t-optional": "optional",
    "t-dur-label": "durLabel",
    "t-dur-0": "durUnlimited",
    "t-engine-label": "engineLabel",
    "t-engine-off": "engineOff",
    "t-create-btn": "createBtn",
    "t-features-title": "featuresTitle",
    "t-features-sub": "featuresSub",
    "t-feat-1-title": "feat1Title",
    "t-feat-1-desc": "feat1Desc",
    "t-feat-2-title": "feat2Title",
    "t-feat-2-desc": "feat2Desc",
    "t-feat-3-title": "feat3Title",
    "t-feat-3-desc": "feat3Desc",
    "t-feat-4-title": "feat4Title",
    "t-feat-4-desc": "feat4Desc",
    "t-feat-5-title": "feat5Title",
    "t-feat-5-desc": "feat5Desc",
    "t-feat-6-title": "feat6Title",
    "t-feat-6-desc": "feat6Desc",
    "t-footer-note": "footerNote",
    "t-footer-by": "footerBy",
    "trans-label": "transLabel",
  };

  for (const [elId, key] of Object.entries(textMap)) {
    const el = document.getElementById(elId);
    if (el) el.textContent = t(key);
  }

  dom.topicInput.placeholder = t("topicPlaceholder");
  dom.copyBtn.textContent = t("copyBtn");
  dom.shareBtn.textContent = t("shareBtn");
  dom.input.placeholder = t("inputPlaceholder");
  dom.liveEngine.options[2].text = t("engineOff");
  dom.noticeNewBtn.textContent = t("newChatBtn");
}

export function showView(target) {
  dom.viewHome.classList.remove("active");
  dom.viewWait.classList.remove("active");
  dom.viewChat.classList.remove("active");
  dom.viewNotice.classList.remove("active");
  target.classList.add("active");
  dom.subBar.classList.toggle("visible", target === dom.viewChat);
}

export function setComposerEnabled(enabled, isConnected) {
  if (enabled) {
    dom.composer.classList.remove("disabled");
    dom.input.disabled = false;
    updateSendButton(isConnected);
  } else {
    dom.composer.classList.add("disabled");
    dom.input.disabled = true;
    dom.sendBtn.disabled = true;
  }
}

export function updateSendButton(isConnected) {
  dom.sendBtn.disabled = !isConnected || dom.input.value.trim().length === 0;
}

export function autoResizeInput(isConnected) {
  dom.input.style.height = "auto";
  dom.input.style.height = Math.min(dom.input.scrollHeight, 120) + "px";
  updateSendButton(isConnected);
}

export function scrollToBottom() {
  dom.messages.scrollTop = dom.messages.scrollHeight;
}

function formatTime(ts) {
  const d = ts ? new Date(ts) : new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function receiptSvg(status) {
  if (status === "sent") {
    return '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  }
  return '<svg width="15" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/></svg>';
}

export function addSysPill(text) {
  const div = document.createElement("div");
  div.className = "sys-pill";
  div.textContent = text;
  dom.messages.appendChild(div);
  scrollToBottom();
}

export function addMessage({ id, text, who, ts, translating }) {
  const row = document.createElement("div");
  row.className = "msg-row " + who;

  const bubble = document.createElement("div");
  bubble.className = "bubble";

  const orig = document.createElement("div");
  orig.className = "orig-text";
  orig.textContent = text;
  bubble.appendChild(orig);

  let transEl = null;
  if (translating) {
    transEl = document.createElement("div");
    transEl.className = "trans-block";
    transEl.innerHTML = `<div class="trans-loading">${t("translating")}</div>`;
    bubble.appendChild(transEl);
  }

  const meta = document.createElement("div");
  meta.className = "msg-meta";

  const timeSpan = document.createElement("span");
  timeSpan.textContent = formatTime(ts);
  meta.appendChild(timeSpan);

  let receiptSpan = null;
  if (who === "me") {
    receiptSpan = document.createElement("span");
    receiptSpan.className = "receipt";
    receiptSpan.innerHTML = receiptSvg("sent") + `<span>${t("sent")}</span>`;
    meta.appendChild(receiptSpan);
  }

  row.appendChild(bubble);
  row.appendChild(meta);
  dom.messages.appendChild(row);
  scrollToBottom();

  if (id) {
    msgNodes[id] = { bubble, transEl, receiptSpan };
  }
}

export function updateReceipt(msgId, status) {
  const node = msgNodes[msgId];
  if (!node || !node.receiptSpan) return;
  node.receiptSpan.className = "receipt " + status;
  const label = status === "read" ? t("read") : status === "delivered" ? t("delivered") : t("sent");
  node.receiptSpan.innerHTML = receiptSvg(status) + `<span>${label}</span>`;
}

export function attachTranslation(msgId, translatedText, engine, extra = {}) {
  const node = msgNodes[msgId];
  if (!node) return;
  if (!translatedText && !extra.error) {
    if (node.transEl) {
      node.transEl.remove();
      node.transEl = null;
    }
    return;
  }
  if (!node.transEl) {
    node.transEl = document.createElement("div");
    node.transEl.className = "trans-block";
    node.bubble.appendChild(node.transEl);
  }
  node.transEl.innerHTML = "";

  const lang = getLang();
  const failPrefix = lang === "ja" ? "翻訳失敗: " : lang === "en" ? "Translate failed: " : "翻译失败: ";

  if (!translatedText && extra.error) {
    const errEl = document.createElement("div");
    errEl.className = "trans-tag";
    errEl.style.color = "var(--danger)";
    errEl.textContent = failPrefix + extra.error;
    node.transEl.appendChild(errEl);
    scrollToBottom();
    return;
  }

  const labelMap = {
    deepseek: t("transByDeepSeek"),
    glm: "Workers AI · GLM-4.7",
    gemma: "Workers AI · Gemma 4",
    m2m100: "Workers AI · M2M100",
    "workers-ai": "Workers AI",
    google: t("transByGoogle"),
    mymemory: "MyMemory",
  };

  let engineLabel = labelMap[engine] || t("transByGoogle");

  if (extra.fallbackFrom === "google" && engine !== "google") {
    engineLabel +=
      lang === "ja"
        ? " (Google制限のため代替)"
        : lang === "en"
        ? " (Google fallback)"
        : " (Google 限流，已自动切换)";
  } else if (extra.fallbackFrom === "deepseek" && engine !== "deepseek") {
    engineLabel +=
      lang === "ja"
        ? " (DeepSeek代替)"
        : lang === "en"
        ? " (DeepSeek fallback)"
        : " (DeepSeek 降级)";
  }

  const tag = document.createElement("div");
  tag.className = "trans-tag";
  tag.textContent = engineLabel;
  if (extra.warning) tag.title = extra.warning;

  const body = document.createElement("div");
  body.textContent = translatedText;

  node.transEl.appendChild(tag);
  node.transEl.appendChild(body);
  scrollToBottom();
}

export function setTypingIndicator(show) {
  if (!show) {
    dom.typingBar.innerHTML = "";
    return;
  }
  dom.typingBar.innerHTML =
    `<span class="typing-dots"><span></span><span></span><span></span></span><span>${t("typing")}</span>`;
}

export function renderWaitBadges(topic, durationMin, engine) {
  dom.waitMeta.innerHTML = "";
  if (topic) {
    const b1 = document.createElement("span");
    b1.className = "meta-badge";
    b1.textContent = "# " + topic;
    dom.waitMeta.appendChild(b1);
  }
  const b2 = document.createElement("span");
  b2.className = "meta-badge";
  b2.textContent = durationMin ? `${durationMin} min` : t("durUnlimited");
  dom.waitMeta.appendChild(b2);

  const b3 = document.createElement("span");
  b3.className = "meta-badge";
  b3.textContent =
    engine === "off" ? t("engineOff") : engine === "deepseek" ? "DeepSeek AI" : "Google Translate";
  dom.waitMeta.appendChild(b3);
}

export function renderSubBar(topic, engine, durationMin, expiresAt) {
  if (topic) {
    dom.topicChip.textContent = "# " + topic;
    dom.topicChip.classList.add("visible");
  } else {
    dom.topicChip.classList.remove("visible");
  }
  dom.liveEngine.value = engine;
  renderTimerDisplay(durationMin, expiresAt);
}

export function renderTimerDisplay(durationMin, expiresAt) {
  if (!durationMin) {
    dom.timerChip.textContent = "∞ " + t("durUnlimited");
    dom.timerChip.classList.remove("urgent");
    return;
  }
  if (!expiresAt) {
    dom.timerChip.textContent = `${durationMin}:00`;
    dom.timerChip.classList.remove("urgent");
    return;
  }
  const remainMs = Math.max(0, expiresAt - Date.now());
  const totalSec = Math.ceil(remainMs / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  dom.timerChip.textContent = `${String(min).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  dom.timerChip.classList.toggle("urgent", totalSec > 0 && totalSec <= 60);
}

export function showEndedCard(title, desc, onNewChat) {
  const card = document.createElement("div");
  card.className = "ended-card";

  const tEl = document.createElement("div");
  tEl.className = "ended-title";
  tEl.textContent = title;

  const dEl = document.createElement("div");
  dEl.className = "ended-desc";
  dEl.textContent = desc;

  const btn = document.createElement("button");
  btn.className = "btn btn-primary";
  btn.type = "button";
  btn.textContent = t("newChatBtn");
  btn.addEventListener("click", onNewChat);

  card.appendChild(tEl);
  card.appendChild(dEl);
  card.appendChild(btn);
  dom.messages.appendChild(card);
  scrollToBottom();
}
