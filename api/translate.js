import { GoogleGenerativeAI } from "@google/generative-ai";

// Allow override via env; default to widely available model
const MODEL_NAME = process.env.GEMINI_MODEL || "gemini-1.5-flash-latest";

// 翻訳対象の画像は自サイトの漫画ページ画像に限定する（任意URLを取得させると SSRF・Gemini費用の踏み台になる）
const ALLOWED_IMAGE_HOSTS = new Set(
  (process.env.TRANSLATE_IMAGE_HOSTS || "mangax.fomus.jp,manga-x3.vercel.app")
    .split(",").map((h) => h.trim()).filter(Boolean)
);
const ALLOWED_LANGS = new Set(["en", "ja", "zh", "zh-TW", "ko", "fr", "de", "es", "it", "pt", "th", "vi", "id"]);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(500).json({ error: "GEMINI_API_KEY is not set" });

  try {
    const { imageUrl, targetLang = "en" } = req.body || {};
    if (typeof imageUrl !== "string") return res.status(400).json({ error: "imageUrl is required" });
    if (!ALLOWED_LANGS.has(targetLang)) return res.status(400).json({ error: "unsupported targetLang" });
    let parsedUrl;
    try { parsedUrl = new URL(imageUrl); } catch { return res.status(400).json({ error: "invalid imageUrl" }); }
    if (parsedUrl.protocol !== "https:" || !ALLOWED_IMAGE_HOSTS.has(parsedUrl.hostname)) {
      return res.status(400).json({ error: "imageUrl host not allowed" });
    }

    const imageResponse = await fetch(parsedUrl, { redirect: "error" });
    if (!imageResponse.ok) {
      throw new Error(`Failed to fetch image (${imageResponse.status})`);
    }
    const mimeType = imageResponse.headers.get("content-type") || "image/png";
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mimeType.split(";")[0].trim())) {
      return res.status(400).json({ error: "not an image" });
    }
    const buffer = Buffer.from(await imageResponse.arrayBuffer());
    if (buffer.length > MAX_IMAGE_BYTES) return res.status(413).json({ error: "image too large" });
    const base64Data = buffer.toString("base64");

    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({ model: MODEL_NAME });
    const prompt = `
You are a professional comics translator.
Extract every piece of text visible on this page image and translate it into ${targetLang}.
Return JSON with:
- source_text: the extracted original text (preserve reading order as best as possible)
- translated_text: the translation into ${targetLang}
- language_detected: short code for the source language
Keep it concise and omit stylistic commentary.
`;

    const result = await model.generateContent({
      contents: [
        {
          role: "user",
          parts: [
            { text: prompt.trim() },
            { inlineData: { data: base64Data, mimeType } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: "application/json",
      },
    });

    const responseText = result.response.text();
    let parsed;
    try {
      parsed = JSON.parse(responseText);
    } catch {
      parsed = { translated_text: responseText };
    }

    return res.status(200).json({
      translation: parsed.translated_text || "",
      raw: parsed,
      targetLang,
      source: imageUrl,
    });
  } catch (error) {
    console.error("[vercel translate] error:", error);
    return res.status(500).json({ error: "Translation failed" });
  }
}
