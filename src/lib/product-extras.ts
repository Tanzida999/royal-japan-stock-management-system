export const CARRIERS = ["Japan Post", "EMS", "Yamato", "Sagawa", "Other"] as const;
export const MAX_PHOTOS = 6;

/** Official carrier tracking page with the number filled in; null when there is no official page. */
export function trackingUrl(carrier: string | null | undefined, number: string | null | undefined): string | null {
  const n = encodeURIComponent((number ?? "").replace(/\s/g, ""));
  if (!n) return null;
  if (carrier === "Japan Post") return `https://trackings.post.japanpost.jp/services/srv/search/?requestNo1=${n}&search.x=1&locale=ja`;
  if (carrier === "EMS") return `https://trackings.post.japanpost.jp/services/srv/search/?requestNo1=${n}&search.x=1&locale=en`;
  if (carrier === "Yamato") return `https://toi.kuronekoyamato.co.jp/cgi-bin/tneko?number01=${n}`;
  if (carrier === "Sagawa") return `https://k2k.sagawa-exp.co.jp/p/web/okurijosearch.do?okurijoNo=${n}`;
  // unknown carrier: a tracking site that finds the carrier by itself
  return `https://t.17track.net/en#nums=${n}`;
}

const LAST_CARRIER = "rj-last-carrier";
export function rememberCarrier(c: string) { try { if (c) localStorage.setItem(LAST_CARRIER, c); } catch { /* ignore */ } }

/**
 * Carrier from the tracking number, so staff only type the number:
 * EA123456789JP → EMS, other xx123456789JP → Japan Post (international), 11 or 13 digits → Japan Post,
 * 10 digits → Sagawa; 12 digits are used by Yamato, Sagawa and Japan Post, so the carrier used last on this device is taken (or "Other": its Track link finds the carrier itself).
 */
export function guessCarrier(number: string): string {
  const n = number.replace(/[\s-]/g, "").toUpperCase();
  if (/^E[A-Z]\d{9}JP$/.test(n)) return "EMS";
  if (/^[A-Z]{2}\d{9}JP$/.test(n)) return "Japan Post";
  if (/^\d{11}$|^\d{13}$/.test(n)) return "Japan Post";
  if (/^\d{10}$/.test(n)) return "Sagawa";
  let last = "";
  try { last = localStorage.getItem(LAST_CARRIER) ?? ""; } catch { /* ignore */ }
  if (/^\d{12}$/.test(n)) return last && last !== "EMS" ? last : "Other";
  return last || "Other";
}

/** EMS numbers look like EA123456789JP (2 letters, 9 digits, JP). */
export const EMS_NUMBER = /^[A-Z]{2}\d{9}JP$/;

/** "" when the photo count is fine for this condition, otherwise the problem. */
export function photoProblem(condition: string, count: number): string {
  if (count > MAX_PHOTOS) return `At most ${MAX_PHOTOS} photos`;
  if ((condition === "Used B" || condition === "Used C") && count < 2) return `${condition} needs at least 2 photos`;
  if (count < 1) return "Add at least 1 photo";
  return "";
}

/** Resize to max 1600px on the long side and encode as JPG ~80%. Browser only. */
export async function compressImage(file: File, max = 1600, quality = 0.8): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("Could not read image"))), "image/jpeg", quality));
}

/**
 * Tidy a typed or scanned tracking number (2026-12-18: staff got "Tracking number looks wrong" for correct numbers):
 * full-width ０-９/Ａ-Ｚ (Japanese keyboard) → normal, every dash form (－ ー ‐ – —) → "-", spaces and other marks removed,
 * capital letters. Barcode start/stop letters stay (17track and the carriers accept them).
 */
export function cleanTracking(raw: string): string {
  return (raw ?? "")
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\u2010-\u2015\u2212\u30FC\uFF70]/g, "-")
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .replace(/-{2,}/g, "-")
    .replace(/^-|-$/g, "");
}
