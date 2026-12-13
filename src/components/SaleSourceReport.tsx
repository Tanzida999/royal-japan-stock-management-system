import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Download } from "lucide-react";
import { db } from "@/lib/catalog";
import { jstDate, jstDateTime, yen } from "@/lib/app";
import { paged } from "@/lib/register-data";
import { allSaleSourcesQuery, downloadCsv, salesBySource, UPGRADE18 } from "@/lib/sale-sources";
import { Button } from "@/components/ui/button";

type ReceiptRow = {
  id: string;
  receipt_no: string;
  created_at: string;
  shop_id: string;
  total: number;
  staff_name: string | null;
  staff_code: string | null;
  source_code: string | null;
  source_note: string | null;
  campaign: string | null;
  trade_in_product_id: string | null;
};
type PhoneInfo = {
  id: string;
  imei: string;
  storage: string | null;
  models: { brand: string; model: string } | null;
};
type CampaignRow = {
  receipt: ReceiptRow;
  shop: string;
  staff: string;
  tradeIn: string;
  tradeInImei: string;
  newModel: string;
  salePrice: number;
  tradeInCost: number | null;
  difference: number | null;
};

const monthStart = () => `${jstDate(new Date()).slice(0, 8)}01`;
const phoneName = (p?: PhoneInfo | null) =>
  p
    ? `${p.models?.brand ?? ""} ${p.models?.model ?? ""} ${p.storage ?? ""}`
        .replace(/\s+/g, " ")
        .trim()
    : "—";

/**
 * Owner dashboard: "Sales by source" and "iPhone 18 campaign" (receipts table: one row per sale, so accessory /
 * repair-only sales count too). Only rendered on the owner-only dashboard; receipts and product_costs RLS also
 * limit the data to the owner.
 */
export function SaleSourceReport({
  shops,
  defaultShop,
}: {
  shops: { id: string; name: string }[];
  defaultShop: string;
}) {
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(() => jstDate(new Date()));
  const [shop, setShop] = useState(defaultShop);
  const { data: sources = [] } = useQuery({ ...allSaleSourcesQuery, retry: false });

  const { data, error, isLoading } = useQuery({
    queryKey: ["sale-source-report", from, to, shop],
    enabled: Boolean(from && to && from <= to),
    retry: false,
    queryFn: async () => {
      const receipts = await paged(async (start) => {
        let q = db
          .from("receipts")
          .select(
            "id, receipt_no, created_at, shop_id, total, staff_name, staff_code, source_code, source_note, campaign, trade_in_product_id",
          )
          .gte("created_at", `${from}T00:00:00+09:00`)
          .lt("created_at", `${nextDay(to)}T00:00:00+09:00`)
          .order("created_at")
          .order("id")
          .range(start, start + 999);
        if (shop) q = q.eq("shop_id", shop);
        const { data: rows, error: e } = await q;
        if (e) throw e;
        return (rows ?? []) as ReceiptRow[];
      });
      const camp = receipts.filter((r) => r.campaign === UPGRADE18);
      let campaign: CampaignRow[] = [];
      if (camp.length) {
        const ids = camp.map((r) => r.id);
        const tradeIds = [
          ...new Set(camp.map((r) => r.trade_in_product_id).filter(Boolean)),
        ] as string[];
        const [sales, trades, costs] = await Promise.all([
          db
            .from("sales")
            .select(
              "receipt_id, sale_price, returned_at, products!sales_product_id_fkey(id, imei, storage, models(brand, model))",
            )
            .in("receipt_id", ids),
          tradeIds.length
            ? db
                .from("products")
                .select("id, imei, storage, models(brand, model)")
                .in("id", tradeIds)
            : Promise.resolve({ data: [], error: null }),
          tradeIds.length
            ? db
                .from("product_costs")
                .select("product_id, purchase_price")
                .in("product_id", tradeIds)
            : Promise.resolve({ data: [], error: null }),
        ]);
        for (const x of [sales, trades, costs]) if (x.error) throw x.error;
        const saleRows = (sales.data ?? []) as unknown as {
          receipt_id: string;
          sale_price: number;
          returned_at: string | null;
          products: PhoneInfo | null;
        }[];
        const tradeMap = new Map(
          ((trades.data ?? []) as unknown as PhoneInfo[]).map((p) => [p.id, p]),
        );
        const costMap = new Map(
          ((costs.data ?? []) as { product_id: string; purchase_price: number }[]).map((c) => [
            c.product_id,
            c.purchase_price,
          ]),
        );
        campaign = camp.map((r) => {
          const phones = saleRows.filter((s) => s.receipt_id === r.id && !s.returned_at);
          const salePrice = phones.length ? phones.reduce((s, p) => s + p.sale_price, 0) : r.total;
          const t = r.trade_in_product_id ? tradeMap.get(r.trade_in_product_id) : null;
          const tradeInCost = r.trade_in_product_id
            ? (costMap.get(r.trade_in_product_id) ?? null)
            : null;
          return {
            receipt: r,
            shop: shops.find((s) => s.id === r.shop_id)?.name ?? "?",
            staff: [r.staff_name, r.staff_code].filter(Boolean).join(" · "),
            tradeIn: phoneName(t),
            tradeInImei: t?.imei ?? "—",
            newModel: phones.map((p) => phoneName(p.products)).join(", ") || "—",
            salePrice,
            tradeInCost,
            difference: tradeInCost == null ? null : salePrice - tradeInCost,
          };
        });
      }
      return { receipts, campaign };
    },
  });

  const stats = data
    ? salesBySource(
        data.receipts.map((r) => ({
          receipt_id: r.id,
          source_code: r.source_code,
          total: r.total,
        })),
        sources,
      )
    : [];
  const total = stats.reduce((s, x) => s + x.amount, 0);
  const count = stats.reduce((s, x) => s + x.sales, 0);
  const camp = data?.campaign ?? [];
  const campTotal = camp.reduce((s, c) => s + c.salePrice, 0);
  const shopLabel = shop ? (shops.find((s) => s.id === shop)?.name ?? "") : "all-shops";
  const file = (kind: string) => `${kind}_${from}_${to}_${shopLabel}.csv`.replace(/\s+/g, "-");

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-3">
        <span className="mr-auto font-semibold">Sales by source · iPhone 18 campaign</span>
        <label className="text-xs">
          From
          <input
            type="date"
            className="field block"
            value={from}
            max={to}
            onChange={(e) => setFrom(e.target.value)}
            aria-label="Source report from"
          />
        </label>
        <label className="text-xs">
          To
          <input
            type="date"
            className="field block"
            value={to}
            min={from}
            onChange={(e) => setTo(e.target.value)}
            aria-label="Source report to"
          />
        </label>
        <label className="text-xs">
          Shop
          <select
            className="field block"
            value={shop}
            onChange={(e) => setShop(e.target.value)}
            aria-label="Source report shop"
          >
            <option value="">All shops</option>
            {shops.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      {error && (
        <p className="text-sm text-destructive">
          Can't load the source report
          {/source_code|campaign|sale_sources/.test((error as Error).message)
            ? ": the database update 20261213090000_sale_sources.sql is not applied yet"
            : `: ${(error as Error).message}`}
          .
        </p>
      )}

      {data && (
        <div className="rounded-xl border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <span className="mr-auto font-semibold">
              Sales by source ({count} sales · {yen(total)})
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={!stats.length}
              onClick={() =>
                downloadCsv(file("sales-by-source"), [
                  ["Source", "Code", "Sales", "Amount (JPY)", "% of sales"],
                  ...stats.map((s) => [s.label, s.code, s.sales, s.amount, s.percent]),
                  ["Total", "", count, total, total ? 100 : 0],
                ])
              }
            >
              <Download /> CSV
            </Button>
          </div>
          {stats.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">No sales in this period.</p>
          ) : (
            <table className="w-full text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  <th className="p-2">Source</th>
                  <th className="p-2 text-right">Sales</th>
                  <th className="p-2 text-right">Amount</th>
                  <th className="p-2 text-right">% of sales</th>
                </tr>
              </thead>
              <tbody>
                {stats.map((s) => (
                  <tr
                    key={s.code}
                    className={`border-t ${s.code === "unknown" ? "text-muted-foreground" : ""}`}
                  >
                    <td className="p-2">{s.label}</td>
                    <td className="p-2 text-right">{s.sales}</td>
                    <td className="p-2 text-right">{yen(s.amount)}</td>
                    <td className="p-2 text-right">
                      <span className="inline-flex items-center gap-2">
                        <span className="hidden h-2 w-20 overflow-hidden rounded bg-muted sm:inline-block">
                          <span
                            className="block h-full bg-primary"
                            style={{ width: `${Math.min(100, s.percent)}%` }}
                          />
                        </span>
                        {s.percent}%
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="border-t p-2 text-xs text-muted-foreground">
            One sale = one receipt. % is the share of the amount. Sales from before source tracking
            show as Unknown.
          </p>
        </div>
      )}

      {data && (
        <div className="rounded-xl border bg-card">
          <div className="flex flex-wrap items-center gap-2 border-b p-3">
            <span className="mr-auto font-semibold">
              iPhone 18 campaign ({camp.length} sales · {yen(campTotal)})
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={!camp.length}
              onClick={() =>
                downloadCsv(file("iphone18-campaign"), [
                  [
                    "Date",
                    "Receipt",
                    "Shop",
                    "Staff",
                    "Trade-in model",
                    "Trade-in IMEI",
                    "New model",
                    "Sale price",
                    "Trade-in purchase price",
                    "Difference paid",
                    "Source",
                  ],
                  ...camp.map((c) => [
                    jstDateTime(c.receipt.created_at),
                    c.receipt.receipt_no,
                    c.shop,
                    c.staff,
                    c.tradeIn,
                    c.tradeInImei,
                    c.newModel,
                    c.salePrice,
                    c.tradeInCost ?? "",
                    c.difference ?? "",
                    c.receipt.source_code ?? "",
                  ]),
                ])
              }
            >
              <Download /> CSV
            </Button>
          </div>
          {camp.length === 0 ? (
            <p className="p-3 text-sm text-muted-foreground">
              No iPhone 18 campaign sales in this period.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted text-left">
                  <tr>
                    <th className="p-2">Date</th>
                    <th className="p-2">Shop</th>
                    <th className="p-2">Staff</th>
                    <th className="p-2">Trade-in</th>
                    <th className="p-2">New model</th>
                    <th className="p-2 text-right">Sale price</th>
                    <th className="p-2 text-right">Trade-in cost</th>
                    <th className="p-2 text-right">Difference paid</th>
                  </tr>
                </thead>
                <tbody>
                  {camp.map((c) => (
                    <tr key={c.receipt.id} className="border-t">
                      <td className="p-2 whitespace-nowrap">
                        {jstDateTime(c.receipt.created_at)}
                        <div className="font-mono text-xs text-muted-foreground">
                          {c.receipt.receipt_no}
                        </div>
                      </td>
                      <td className="p-2">{c.shop}</td>
                      <td className="p-2">{c.staff}</td>
                      <td className="p-2">
                        {c.tradeIn}
                        <div className="font-mono text-xs text-muted-foreground">
                          {c.receipt.trade_in_product_id ? (
                            <Link
                              to="/product/$id"
                              params={{ id: c.receipt.trade_in_product_id }}
                              className="text-primary"
                            >
                              {c.tradeInImei}
                            </Link>
                          ) : (
                            c.tradeInImei
                          )}
                        </div>
                      </td>
                      <td className="p-2">{c.newModel}</td>
                      <td className="p-2 text-right">{yen(c.salePrice)}</td>
                      <td className="p-2 text-right">
                        {c.tradeInCost == null ? (
                          <span className="text-amber-700">not entered</span>
                        ) : (
                          yen(c.tradeInCost)
                        )}
                      </td>
                      <td className="p-2 text-right font-semibold">
                        {c.difference == null ? "—" : yen(c.difference)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="border-t p-2 text-xs text-muted-foreground">
            Difference paid = sale price of the new phone − purchase price entered for the trade-in
            phone (Add Product).
          </p>
        </div>
      )}
    </div>
  );
}

function nextDay(d: string) {
  const t = new Date(`${d}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
}
