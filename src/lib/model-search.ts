/**
 * Stock search by model, the way staff type it: "13" → only iPhone 13 (not 13 Pro / 13 mini),
 * "13 pro" → only iPhone 13 Pro (not 13 Pro Max), "13 pro max 256" → 13 Pro Max 256GB.
 * Brand words (Apple, iPhone, Samsung, Galaxy) and spaces are ignored ("13promax" works too).
 */
const BRAND_WORDS = /\b(apple|iphone|samsung|galaxy)\b/g;

/** "Apple iPhone 13 Pro Max" → "13promax" */
export const modelKey = (s: string) =>
  s
    .toLowerCase()
    .replace(BRAND_WORDS, "")
    .replace(/[^a-z0-9]/g, "");

/** "256", "256gb", "1tb", "512 GB" → GB number */
function storageToken(w: string): number | null {
  const m = /^(\d+(?:\.\d+)?)(gb|g|tb|t)?$/i.exec(w);
  if (!m) return null;
  const n = Number(m[1]);
  if (/^t/i.test(m[2] ?? "")) return n * 1024;
  return [16, 32, 64, 128, 256, 512].includes(n) ? n : null;
}
export const storageGbOf = (x: string | null | undefined) => {
  const m = /([\d.]+)\s*(TB|GB)/i.exec(x ?? "");
  return m ? Number(m[1]) * (m[2]!.toUpperCase() === "TB" ? 1024 : 1) : 0;
};

export type ModelQuery = { models: string[]; storageGb: number | null } | null;

/**
 * If the text is a model name (optionally with a storage size), return the exact model(s) it means.
 * null = not a model name: use the normal text search (IMEI, code, colour, staff …).
 */
export function parseModelQuery(text: string, modelNames: string[]): ModelQuery {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  let gb: number | null = null;
  const rest: string[] = [];
  for (const w of words) {
    const s = storageToken(w);
    if (s != null && gb == null && rest.length > 0) gb = s;
    else rest.push(w);
  }
  const key = modelKey(rest.join(" "));
  if (!key || /^\d{5,}$/.test(key)) return null; // IMEI / product code digits → normal search
  const models = [...new Set(modelNames)].filter((m) => modelKey(m) === key);
  return models.length ? { models, storageGb: gb } : null;
}
