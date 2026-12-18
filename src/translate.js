export const LANG_NAMES = {
  zh: "Simplified Chinese",
  ja: "Japanese",
  en: "English",
};

const GOOGLE_LANG_CODES = {
  zh: "zh-CN",
  ja: "ja",
  en: "en",
};

const FREE_AI_CHAT_MODELS = [
  "@cf/zai-org/glm-4.7-flash",
  "@cf/google/gemma-4-26b-a4b-it",
];

const M2M_MODEL = "@cf/meta/m2m100-1.2b";

// 按消息文本实际字符判断语种（避免双方 UI 语言相同导致漏译）
export function detectTextLang(text) {
  if (!text || typeof text !== "string") return null;
  const sample = text
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/[\s\d\p{P}\p{S}]+/gu, "");
  if (!sample) return null;

  if (/[\u3040-\u309f\u30a0-\u30ff\uff66-\uff9f]/.test(sample)) {
    return "ja";
  }

  const hanCount = (sample.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) || []).length;
  const latinCount = (sample.match(/[A-Za-z]/g) || []).length;

  if (hanCount > 0 && hanCount >= latinCount / 2) {
    return "zh";
  }
  if (latinCount > 0) {
    return "en";
  }
  return "other";
}

function engineKeyForModel(model) {
  if (model.includes("deepseek")) return "deepseek";
  if (model.includes("glm-4.7")) return "glm";
  if (model.includes("gemma-4")) return "gemma";
  if (model.includes("m2m100")) return "m2m100";
  return "workers-ai";
}

async function fetchGoogle(text, sl, tl) {
  const url =
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=" +
    encodeURIComponent(sl) +
    "&tl=" +
    encodeURIComponent(tl) +
    "&dt=t&q=" +
    encodeURIComponent(text);

  const res = await fetch(url, {
    headers: { Accept: "application/json,text/plain,*/*" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);

  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("返回格式异常");
  }
  return data[0].map((part) => (Array.isArray(part) ? part[0] : "")).join("").trim();
}

async function translateWithGoogle(text, targetLang, sourceLang) {
  const tl = GOOGLE_LANG_CODES[targetLang] || "en";
  let out = await fetchGoogle(text, "auto", tl);
  if (
    (!out || out.toLowerCase() === text.trim().toLowerCase()) &&
    sourceLang &&
    GOOGLE_LANG_CODES[sourceLang] &&
    sourceLang !== targetLang
  ) {
    out = await fetchGoogle(text, GOOGLE_LANG_CODES[sourceLang], tl);
  }
  return out;
}

async function translateWithMyMemory(env, text, sourceLang, targetLang) {
  const src = GOOGLE_LANG_CODES[sourceLang];
  const tl = GOOGLE_LANG_CODES[targetLang] || "en";
  if (!src || src === tl) return "";

  let url =
    "https://api.mymemory.translated.net/get?q=" +
    encodeURIComponent(text) +
    "&langpair=" +
    encodeURIComponent(src + "|" + tl);

  const contactEmail = (env?.MYMEMORY_EMAIL || "").trim();
  if (contactEmail) {
    url += "&de=" + encodeURIComponent(contactEmail);
  }

  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);

  const data = await res.json();
  if (data && data.responseStatus === 200 && data.responseData?.translatedText) {
    return String(data.responseData.translatedText).trim();
  }
  throw new Error(data?.responseDetails || "返回异常");
}

function extractAiText(result) {
  let raw = "";
  if (typeof result === "string") {
    raw = result;
  } else if (result && typeof result.response === "string") {
    raw = result.response;
  } else if (result?.choices?.[0]?.message) {
    raw = result.choices[0].message.content || "";
  } else if (result?.output_text) {
    raw = result.output_text;
  } else {
    throw new Error("未知返回格式: " + JSON.stringify(result).slice(0, 120));
  }

  // 清除推理模型可能携带的 <think>...</think> 标签
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (cleaned.includes("</think>")) {
    cleaned = cleaned.split("</think>").pop();
  }
  cleaned = cleaned.trim();
  if (!cleaned) {
    throw new Error("模型返回正文为空");
  }
  return cleaned;
}

async function runWorkersAiChat(env, model, text, targetLang) {
  const targetName = LANG_NAMES[targetLang] || "English";
  const payload = {
    messages: [
      {
        role: "system",
        content:
          "You are a precise, natural chat translator. Translate the user's chat message (including slang, spaced pinyin, or romaji if present) into " +
          targetName +
          ". Output ONLY the translated text with no explanations, quotes, or extra notes.",
      },
      { role: "user", content: text },
    ],
    max_completion_tokens: 1536,
    temperature: 0.2,
  };

  // deepseek-v4.1-flash 默认开启 high 推理，翻译场景显式关闭以提速并避免空正文
  if (model.includes("deepseek-v4")) {
    payload.reasoning_effort = "none";
  }

  const result = await env.AI.run(model, payload);
  return extractAiText(result);
}

async function runWorkersAiM2M(env, text, sourceLang, targetLang) {
  if (!sourceLang || !LANG_NAMES[sourceLang] || sourceLang === targetLang) {
    return "";
  }
  const result = await env.AI.run(M2M_MODEL, {
    text,
    source_lang: sourceLang,
    target_lang: targetLang,
  });
  const out = (result?.translated_text || result?.response || "").trim();
  if (!out) throw new Error("M2M100 返回为空");
  return out;
}

async function tryWorkersAiChain(env, text, targetLang, detected, preferredModel, errors) {
  if (!env || !env.AI) {
    errors.push("Workers AI: 未绑定 AI");
    return null;
  }

  const candidates = [];
  if (preferredModel) candidates.push(preferredModel);
  for (const m of FREE_AI_CHAT_MODELS) {
    if (!candidates.includes(m)) candidates.push(m);
  }

  for (const model of candidates) {
    try {
      const out = await runWorkersAiChat(env, model, text, targetLang);
      if (out) {
        return {
          translatedText: out,
          engine: engineKeyForModel(model),
          model,
        };
      }
    } catch (err) {
      const msg = err?.message || String(err);
      console.error("[Workers AI Failed]", model, msg);
      errors.push(model.split("/").pop() + ": " + msg);
    }
  }

  try {
    const out = await runWorkersAiM2M(env, text, detected, targetLang);
    if (out) {
      return {
        translatedText: out,
        engine: "m2m100",
        model: M2M_MODEL,
      };
    }
  } catch (err) {
    const msg = err?.message || String(err);
    console.error("[Workers AI M2M Failed]", msg);
    errors.push("m2m100: " + msg);
  }

  return null;
}

export async function performTranslation(env, text, targetLang, engine, sourceLangHint = null) {
  if (!text || engine === "off") return null;

  const detected = sourceLangHint || detectTextLang(text);
  const errors = [];
  const configuredModel = (env?.DEEPSEEK_MODEL || "").trim();

  if (engine === "google") {
    // 1. 先尝试 Google 翻译
    try {
      const out = await translateWithGoogle(text, targetLang, detected);
      if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
        return {
          translatedText: out,
          engine: "google",
          fallbackFrom: null,
          warning: null,
          error: null,
        };
      }
      errors.push("Google: 返回与原文相同");
    } catch (err) {
      const msg = err?.message || String(err);
      console.error("[Google Translate Failed]", msg);
      errors.push("Google: " + msg);
    }

    // 2. Google 被限流(429)或失败时，立即切换 Cloudflare 内网 Workers AI
    const aiRes = await tryWorkersAiChain(env, text, targetLang, detected, null, errors);
    if (aiRes) {
      return {
        translatedText: aiRes.translatedText,
        engine: aiRes.engine,
        fallbackFrom: "google",
        warning: errors.join(" | "),
        error: null,
      };
    }

    // 3. 最后尝试 MyMemory 兜底
    if (detected && GOOGLE_LANG_CODES[detected] && detected !== targetLang) {
      try {
        const out = await translateWithMyMemory(env, text, detected, targetLang);
        if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
          return {
            translatedText: out,
            engine: "mymemory",
            fallbackFrom: "google",
            warning: errors.join(" | "),
            error: null,
          };
        }
      } catch (err) {
        const msg = err?.message || String(err);
        console.error("[MyMemory Translate Failed]", msg);
        errors.push("MyMemory: " + msg);
      }
    }

    return {
      translatedText: "",
      engine: "google",
      fallbackFrom: "google",
      warning: null,
      error: errors.join(" | ") || "翻译服务无响应",
    };
  }

  // DeepSeek / Workers AI 通道：优先跑 Cloudflare 内网模型链
  const aiRes = await tryWorkersAiChain(env, text, targetLang, detected, configuredModel, errors);
  if (aiRes) {
    const fellBack = Boolean(configuredModel && aiRes.model !== configuredModel);
    return {
      translatedText: aiRes.translatedText,
      engine: aiRes.engine,
      fallbackFrom: fellBack ? "deepseek" : null,
      warning: errors.length ? errors.join(" | ") : null,
      error: null,
    };
  }

  // 全部 AI 模型都失败时，再尝试外部 Google / MyMemory 兜底
  try {
    const out = await translateWithGoogle(text, targetLang, detected);
    if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
      return {
        translatedText: out,
        engine: "google",
        fallbackFrom: "deepseek",
        warning: errors.join(" | "),
        error: null,
      };
    }
    errors.push("Google: 返回与原文相同");
  } catch (err) {
    errors.push("Google: " + (err?.message || String(err)));
  }

  if (detected && GOOGLE_LANG_CODES[detected] && detected !== targetLang) {
    try {
      const out = await translateWithMyMemory(env, text, detected, targetLang);
      if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
        return {
          translatedText: out,
          engine: "mymemory",
          fallbackFrom: "deepseek",
          warning: errors.join(" | "),
          error: null,
        };
      }
    } catch (err) {
      errors.push("MyMemory: " + (err?.message || String(err)));
    }
  }

  return {
    translatedText: "",
    engine: "deepseek",
    fallbackFrom: "deepseek",
    warning: null,
    error: errors.join(" | ") || "翻译服务无响应",
  };
}
