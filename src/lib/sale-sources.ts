import { queryOptions } from "@tanstack/react-query";
import { db } from "@/lib/catalog";
import { toCsv } from "@/lib/accounts";

/** A row of public.sale_sources (migration 20261213090000_sale_sources.sql). */
export type SaleSource = {
  id: string;
  code: string;
  label_en: string;
  label_ja: string;
  active: boolean;
  sort_order: number;
};

/** Campaign code saved on sales / receipts when the iPhone 18 trade-in box is ticked. */
export const UPGRADE18 = "upgrade18";

/** The trade-in phone found by IMEI / product code (lookup_product). */
export type TradeIn = {
  id: string;
  product_code: string | null;
  imei: string;
  model: string;
  status: string;
  shop: string | null;
};

/** What staff picked on the payment screen. */
export type SourceChoice = {
  code: string;
  note: string;
  upgrade18: boolean;
  tradeIn: TradeIn | null;
};
export const emptySourceChoice = (): SourceChoice => ({
  code: "",
  note: "",
  upgrade18: false,
  tradeIn: null,
});

/**
 * Active sources for the sale screen (everyone). `available` is false when the database update is not applied yet:
 * then the sale screen does not ask (sales must never stop because of this feature).
 */
export const activeSaleSourcesQuery = queryOptions({
  queryKey: ["sale-sources", "active"],
  staleTime: 5 * 60_000,
  queryFn: async (): Promise<{ available: boolean; list: SaleSource[] }> => {
    const { data, error } = await db
      .from("sale_sources")
      .select("*")
      .eq("active", true)
      .order("sort_order")
      .order("label_en");
    if (error) return { available: false, list: [] };
    return { available: true, list: (data ?? []) as SaleSource[] };
  },
});

/** Every source, inactive ones included (owner: Sources page, dashboard labels). */
export const allSaleSourcesQuery = queryOptions({
  queryKey: ["sale-sources", "all"],
  queryFn: async (): Promise<SaleSource[]> => {
    const { data, error } = await db
      .from("sale_sources")
      .select("*")
      .order("sort_order")
      .order("label_en");
    if (error) throw error;
    return (data ?? []) as SaleSource[];
  },
});

export const sourceLabel = (s: Pick<SaleSource, "label_ja" | "label_en">) =>
  s.label_ja === s.label_en ? s.label_en : `${s.label_ja} / ${s.label_en}`;

/** Why the sale can't be saved yet (null = fine). Same rules as complete_pos_sale_tracked. */
export function sourceIssue(
  c: SourceChoice,
  active: Pick<SaleSource, "code">[],
  soldPhoneIds: string[] = [],
): string | null {
  if (!c.code || !active.some((s) => s.code === c.code))
    return "どこで知りましたか？ — pick how the customer found us";
  if (c.code === "other" && !c.note.trim())
    return "詳細 / Details: write how the customer found us";
  if (c.note.trim().length > 200) return "詳細 / Details: up to 200 characters";
  if (c.upgrade18 && !c.tradeIn)
    return "iPhone 18 下取りキャンペーン: scan the trade-in phone (先に下取り端末を登録してください)";
  if (c.tradeIn && soldPhoneIds.includes(c.tradeIn.id))
    return "The trade-in phone cannot be the phone being sold";
  return null;
}

/** The _source argument of complete_pos_sale_tracked. */
export function sourcePayload(c: SourceChoice) {
  return {
    code: c.code,
    note: c.code === "other" ? c.note.trim() : c.note.trim() || null,
    campaign: c.upgrade18 ? UPGRADE18 : null,
    trade_in_product_id: c.upgrade18 ? (c.tradeIn?.id ?? null) : null,
  };
}

export type SourceSaleRow = { receipt_id: string; source_code: string | null; total: number };
export type SourceStat = {
  code: string;
  label: string;
  sales: number;
  amount: number;
  percent: number;
};

/** Sales by source: one row per receipt; receipts without a source are "Unknown". Sorted by amount. */
export function salesBySource(
  rows: SourceSaleRow[],
  sources: Pick<SaleSource, "code" | "label_en" | "label_ja">[],
): SourceStat[] {
  const total = rows.reduce((s, r) => s + r.total, 0);
  const byCode = new Map<string, { sales: number; amount: number }>();
  for (const r of rows) {
    const k = r.source_code ?? "";
    const cur = byCode.get(k) ?? { sales: 0, amount: 0 };
    cur.sales += 1;
    cur.amount += r.total;
    byCode.set(k, cur);
  }
  return [...byCode.entries()]
    .map(([code, v]) => {
      const s = sources.find((x) => x.code === code);
      return {
        code: code || "unknown",
        label: code ? (s ? sourceLabel(s) : code) : "Unknown / 不明",
        sales: v.sales,
        amount: v.amount,
        percent: total > 0 ? Math.round((v.amount / total) * 1000) / 10 : 0,
      };
    })
    .sort((a, b) => b.amount - a.amount || b.sales - a.sales);
}

/** Download rows as CSV (same format as Activity / Returns: BOM so Excel reads Japanese). */
export function downloadCsv(name: string, rows: (string | number | null | undefined)[][]) {
  const url = URL.createObjectURL(
    new Blob(["\ufeff" + toCsv(rows)], { type: "text/csv;charset=utf-8" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
