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
    throw new Error("Workers AI binding not configured");
  }
  const targetName = LANG_NAMES[targetLang] || "English";
  const model = env.DEEPSEEK_MODEL || "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b";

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
    max_tokens: 512,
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

  return raw.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export async function performTranslation(env, text, targetLang, engine) {
  if (!text || engine === "off") return null;

  if (engine === "deepseek") {
    try {
      const out = await translateWithDeepSeek(env, text, targetLang);
      if (out) return { translatedText: out, engine: "deepseek" };
    } catch {
      // Workers AI 未绑定或超时时自动降级到 Google 翻译
    }
  }

  try {
    const out = await translateWithGoogle(text, targetLang);
    if (out && out.toLowerCase() !== text.toLowerCase()) {
      return { translatedText: out, engine: "google" };
    }
  } catch {}

  return null;
}
