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

async function fetchGoogle(text, sl, tl) {
  const url =
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=" +
    encodeURIComponent(sl) +
    "&tl=" +
    encodeURIComponent(tl) +
    "&dt=t&q=" +
    encodeURIComponent(text);

  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      Accept: "application/json,text/plain,*/*",
    },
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
  // 短文本 auto 偶尔原样返回，指定识别出的源语言再试一次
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

async function translateWithMyMemory(text, sourceLang, targetLang) {
  const src = GOOGLE_LANG_CODES[sourceLang];
  const tl = GOOGLE_LANG_CODES[targetLang] || "en";
  if (!src || src === tl) return "";
  const url =
    "https://api.mymemory.translated.net/get?q=" +
    encodeURIComponent(text) +
    "&langpair=" +
    encodeURIComponent(src + "|" + tl);
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  if (data && data.responseStatus === 200 && data.responseData?.translatedText) {
    return String(data.responseData.translatedText).trim();
  }
  throw new Error(data?.responseDetails || "返回异常");
}

async function translateWithDeepSeek(env, text, targetLang) {
  if (!env || !env.AI) {
    throw new Error("Workers AI 绑定 (AI) 缺失");
  }
  const model = (env.DEEPSEEK_MODEL || "").trim();
  if (!model) {
    throw new Error("未配置 DEEPSEEK_MODEL 变量");
  }
  const targetName = LANG_NAMES[targetLang] || "English";

  const result = await env.AI.run(model, {
    messages: [
      {
        role: "system",
        content:
          "You are a precise, natural chat translator. Translate the user's chat message into " +
          targetName +
          ". Output ONLY the translated text with no explanations, quotes, or extra notes.",
      },
      { role: "user", content: text },
    ],
    max_tokens: 1024,
    temperature: 0.2,
  });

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

  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (cleaned.includes("</think>")) {
    cleaned = cleaned.split("</think>").pop();
  }
  cleaned = cleaned.trim();
  if (!cleaned) {
    throw new Error("模型返回为空");
  }
  return cleaned;
}

export async function performTranslation(env, text, targetLang, engine, sourceLangHint = null) {
  if (!text || engine === "off") return null;

  const detected = sourceLangHint || detectTextLang(text);
  const errors = [];
  let fallbackFrom = null;

  if (engine === "deepseek") {
    try {
      const out = await translateWithDeepSeek(env, text, targetLang);
      if (out) {
        return {
          translatedText: out,
          engine: "deepseek",
          fallbackFrom: null,
          warning: null,
          error: null,
        };
      }
    } catch (err) {
      const msg = err?.message || String(err);
      console.error("[DeepSeek Translate Failed]", msg);
      errors.push("DeepSeek: " + msg);
      fallbackFrom = "deepseek";
    }
  }

  try {
    const out = await translateWithGoogle(text, targetLang, detected);
    if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
      return {
        translatedText: out,
        engine: "google",
        fallbackFrom,
        warning: errors.length ? errors.join(" | ") : null,
        error: null,
      };
    }
    errors.push("Google: 返回与原文相同");
  } catch (err) {
    const msg = err?.message || String(err);
    console.error("[Google Translate Failed]", msg);
    errors.push("Google: " + msg);
  }

  if (detected && GOOGLE_LANG_CODES[detected] && detected !== targetLang) {
    try {
      const out = await translateWithMyMemory(text, detected, targetLang);
      if (out && out.toLowerCase() !== text.trim().toLowerCase()) {
        return {
          translatedText: out,
          engine: "mymemory",
          fallbackFrom: fallbackFrom || "google",
          warning: errors.length ? errors.join(" | ") : null,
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
    engine,
    fallbackFrom,
    warning: null,
    error: errors.join(" | ") || "翻译服务无响应",
  };
}
