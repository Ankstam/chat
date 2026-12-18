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

async function translateWithGoogle(text, targetLang) {
  const tl = GOOGLE_LANG_CODES[targetLang] || "en";
  const url =
    "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=" +
    encodeURIComponent(tl) +
    "&dt=t&q=" +
    encodeURIComponent(text);

  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!res.ok) throw new Error("Google Translate HTTP " + res.status);

  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Unexpected Google Translate payload");
  }
  return data[0].map((part) => (Array.isArray(part) ? part[0] : "")).join("").trim();
}

async function translateWithDeepSeek(env, text, targetLang) {
  if (!env || !env.AI) {
    throw new Error("Workers AI binding (AI) is missing");
  }
  const targetName = LANG_NAMES[targetLang] || "English";
  // 优先使用快速模型，也可在 wrangler.toml 的 [vars] 中自定义 DEEPSEEK_MODEL
  const model = env.DEEPSEEK_MODEL || "@cf/deepseek-ai/deepseek-v4.1-flash-1017";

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
  }

  // 兼容 R1 推理模型可能带有的完整或半截 <think>...</think> 标签
  let cleaned = raw.replace(/<think>[\s\S]*?<\/think>/gi, "");
  if (cleaned.includes("</think>")) {
    cleaned = cleaned.split("</think>").pop();
  }
  return cleaned.trim();
}

export async function performTranslation(env, text, targetLang, engine) {
  if (!text || engine === "off") return null;

  if (engine === "deepseek") {
    try {
      const out = await translateWithDeepSeek(env, text, targetLang);
      if (out) return { translatedText: out, engine: "deepseek" };
    } catch (err) {
      // 可在 Cloudflare Dashboard -> Workers -> Logs 中直接查看具体报错原因
      console.error("[DeepSeek Translate Failed]", err?.message || err);
    }
  }

  try {
    const out = await translateWithGoogle(text, targetLang);
    if (out && out.toLowerCase() !== text.toLowerCase()) {
      return { translatedText: out, engine: "google" };
    }
  } catch (err) {
    console.error("[Google Translate Failed]", err?.message || err);
  }

  return null;
}
