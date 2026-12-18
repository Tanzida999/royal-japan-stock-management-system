import { logEvent } from "@/lib/audit";
import { useKeepScroll, useSessionState } from "@/lib/back";
import { parseModelQuery, storageGbOf } from "@/lib/model-search";
import { pageMeta } from "@/lib/metadata";
import { useCurrentShop, settingsQuery } from "@/lib/shop-context";
import { createFileRoute, Link } from "@tanstack/react-router";
import { PhoneLookup } from "@/components/PhoneLookup";
import { bookedText, bookingsQuery } from "@/lib/bookings";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { db } from "@/lib/catalog";
import { supabase } from "@/integrations/supabase/client";
import { jstDate, meQuery, PRODUCT_SELECT, shopsQuery, shopLabelCode, yen, type ProductRow } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PrintLabel, type LabelData, printLabels } from "@/components/PrintLabel";
import { RepairBox } from "@/components/ReturnsRepairs";
import { StockToday } from "@/components/TodaySummary";
import { SendToShop } from "@/components/SendToShop";
import { fetchAll } from "@/lib/fetch-all";

export const Route = createFileRoute("/_authenticated/stock")({
  head: () => pageMeta("Stock — Mobile Shop Manager", "View available and in-transit phone inventory at the current shop."),
  component: Stock,
});

function Stock() {
  const { data: me } = useQuery(meQuery);
  const isOwner = me?.role === "owner";
  const { data: shops = [] } = useQuery(shopsQuery);
  // filters are remembered in this tab, so Back from a phone shows the same list (src/lib/back.ts)
  const [search, setSearch] = useSessionState("stock.search", "");
  const { shopId: shop } = useCurrentShop();
  const [hasTracking, setHasTracking] = useSessionState("stock.hasTracking", false);
  const [bookedOnly, setBookedOnly] = useSessionState("stock.bookedOnly", false);
  // model filter: "s:iPhone 18" = the whole series, "m:iPhone 18 Pro Max" = that model only
  const [modelPick, setModelPick] = useSessionState("stock.modelPick", "");
  const [storagePick, setStoragePick] = useSessionState("stock.storagePick", "");
  const [label, setLabel] = useState<LabelData | null>(null);

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ["stock"],
    queryFn: async () => {
      // in pages of 1000 (src/lib/fetch-all.ts): one request stops at 1000 phones
      const data = await fetchAll((from, to) => supabase
        .from("products")
        .select(PRODUCT_SELECT)
        .in("status", ["in_stock", "in_transit", "in_repair"])
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to));
      return data as unknown as ProductRow[];
    },
  });
  // draw 100 phones at a time: hundreds of cards at once made phones lag; remembered so Back returns to the same place
  const [shown, setShown] = useSessionState("stock.shown", 100);
  useKeepScroll("stock", !isLoading && rows.length > 0);

  const { data: bookings = {} } = useQuery(bookingsQuery);
  // who added each phone (names only, every shop can see them)
  const { data: names = {} } = useQuery({
    queryKey: ["staff-names"],
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await db.rpc("staff_names");
      if (error) return {} as Record<string, string>;
      return Object.fromEntries(((data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])) as Record<string, string>;
    },
  });
  const addedBy = (r: ProductRow) => {
    const x = r as ProductRow & { created_by?: string | null; staff_code?: string | null };
    return (x.created_by && names[x.created_by]) || x.staff_code || "—";
  };

  // Costs are only readable by owners (enforced in the database); staff get nothing back.
  const { data: costs = {} } = useQuery({
    queryKey: ["stock-costs"],
    enabled: isOwner,
    queryFn: async () => {
      const data = await fetchAll((from, to) => supabase.from("product_costs").select("product_id, purchase_price").order("product_id").range(from, to));
      return Object.fromEntries(data.map((c) => [c.product_id, c.purchase_price])) as Record<string, number>;
    },
  });

  const q = search.trim().toLowerCase();
  const inScope = (r: ProductRow) => bookedOnly || !shop || r.current_shop_id === shop;
  const modelName = (r: ProductRow) => (r.models?.model ?? "").trim();
  const seriesOf = (m: string) => m.split(/\s+/).slice(0, 2).join(" ");
  const scoped = rows.filter((r) => inScope(r) && r.status === "in_stock");
  const modelList = [...new Set(scoped.map(modelName).filter(Boolean))].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const seriesList = [...new Set(modelList.map(seriesOf))].filter((x) => modelList.filter((m) => seriesOf(m) === x).length > 1);
  const modelOk = (r: ProductRow) => {
    if (!modelPick) return true;
    const m = modelName(r);
    return modelPick.startsWith("s:") ? seriesOf(m) === modelPick.slice(2) : m === modelPick.slice(2);
  };
  // "13" → only iPhone 13, "13 pro" → only 13 Pro, "13 pro max 256" → 13 Pro Max 256GB (src/lib/model-search.ts)
  const modelQuery = parseModelQuery(search, rows.map(modelName).filter(Boolean));
  const textOk = (r: ProductRow) =>
    !q ||
    (modelQuery
      ? modelQuery.models.includes(modelName(r)) && (modelQuery.storageGb == null || storageGbOf(r.storage) === modelQuery.storageGb)
      : [r.product_code, r.imei, r.models?.brand, r.models?.model, r.color, r.storage, addedBy(r)].join(" ").toLowerCase().includes(q));
  const storageList = [...new Set(scoped.filter(modelOk).map((r) => r.storage).filter(Boolean))].sort((a, b) => storageGb(a) - storageGb(b));
  const matches = rows.filter(
    (r) =>
      (bookedOnly || !shop || r.current_shop_id === shop) && // booked list: every shop, so staff see all holds
      (!hasTracking || Boolean(r.tracking_number)) &&
      modelOk(r) &&
      (!storagePick || r.storage === storagePick) &&
      (!bookedOnly || Boolean(bookings[r.id])) &&
      textOk(r),
  );
  const filtered = matches.filter((r) => r.status === "in_stock");
  const transit = matches.filter((r) => r.status === "in_transit");
  const repair = matches.filter((r) => r.status === "in_repair");
  const canActOn = (r: ProductRow) => isOwner || Boolean(me?.manager) || (me?.shop_id != null && me.shop_id === r.current_shop_id);

  if (label) {
    return (
      <div className="space-y-4">
        <PrintLabel data={label} />
        <div className="no-print flex gap-2">
          <Button onClick={() => { printLabels(); logEvent("label_printed", "products", label.product_code, { product_code: label.product_code, imei: label.imei }); }}>Print Label</Button>
          <Button variant="outline" onClick={() => setLabel(null)}>Back to stock</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="page-toolbar">
        <h1 className="mr-auto text-2xl font-bold">Stock ({filtered.length})</h1>
        <Input className="w-full sm:w-64" placeholder="Search: 13 · 13 pro · 13 pro max 256 · IMEI · code" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="Filter by model" className="h-9 rounded-md border bg-background px-2 text-sm" value={modelPick} onChange={(e) => { setModelPick(e.target.value); setStoragePick(""); }}>
          <option value="">All models</option>
          {seriesList.length > 0 && <optgroup label="Whole series">{seriesList.map((x) => <option key={x} value={`s:${x}`}>{x} — all</option>)}</optgroup>}
          <optgroup label="Model">{modelList.map((m) => <option key={m} value={`m:${m}`}>{m}</option>)}</optgroup>
        </select>
        {modelPick && (
          <select aria-label="Filter by storage" className="h-9 rounded-md border bg-background px-2 text-sm" value={storagePick} onChange={(e) => setStoragePick(e.target.value)}>
            <option value="">All storage</option>
            {storageList.map((x) => <option key={x} value={x}>{x}</option>)}
          </select>
        )}
        {(modelPick || storagePick) && <Button type="button" size="sm" variant="ghost" onClick={() => { setModelPick(""); setStoragePick(""); }}>✕ Clear</Button>}
        <PhoneLookup />
        <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={hasTracking} onChange={(e) => setHasTracking(e.target.checked)} />Has tracking</label>
        <Button type="button" size="sm" variant={bookedOnly ? "default" : "outline"} onClick={() => setBookedOnly(!bookedOnly)}>📅 On hold — all shops ({rows.filter((r) => bookings[r.id]).length})</Button>

      </div>
      <StockToday rows={rows} shopId={shop ?? ""} costs={costs} isOwner={isOwner} />
      {modelPick && <ModelSummary rows={filtered} />}
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr>
              <th className="p-2">Code</th>
              <th className="p-2">Model</th>
              <th className="p-2">Storage</th>
              <th className="p-2">Color</th>
              <th className="p-2">Cond.</th>
              <th className="p-2">Shop</th>
              <th className="p-2">Added by</th>
              <th className="p-2 text-right">Price</th>
              {isOwner && <th className="p-2 text-right">Cost</th>}
              <th className="p-2"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr><td className="p-4 text-muted-foreground" colSpan={10}>Loading…</td></tr>
            )}
            {!isLoading && filtered.length === 0 && (
              <tr><td className="p-4 text-muted-foreground" colSpan={10}>No phones in stock.</td></tr>
            )}
            {filtered.slice(0, shown).map((r) => (
              <tr key={r.id} className="border-t">
                <td className="p-2 font-mono">
                  <Link to="/product/$id" params={{ id: r.id }} className="text-primary underline-offset-2 hover:underline">{r.product_code}</Link>
                  {r.tracking_number && <span className="ml-1 rounded bg-accent px-1.5 py-0.5 font-sans text-xs font-semibold">Shipping</span>}
                  {bookings[r.id] && <div className="mt-1 inline-block rounded bg-amber-100 px-1.5 py-0.5 font-sans text-xs font-semibold text-amber-900" title={bookedText(bookings[r.id]!)}>📅 {bookings[r.id]!.customer} · till {new Date(bookings[r.id]!.booked_until).toLocaleDateString("en-GB", { timeZone: "Asia/Tokyo", day: "numeric", month: "numeric" })}{bookings[r.id]!.advance_amount ? ` · ¥${bookings[r.id]!.advance_amount!.toLocaleString("ja-JP")} paid` : ""}</div>}
                  <div className="text-xs text-muted-foreground">{r.imei}</div>
                </td>
                <td className="p-2">{r.models?.brand} {r.models?.model}</td>
                <td className="p-2">{r.storage}</td>
                <td className="p-2">{r.color}</td>
                <td className="p-2">{r.condition}{r.battery_health ? <div className="text-xs text-muted-foreground">Battery {r.battery_health}%</div> : null}</td>
                <td className="p-2">{r.shops?.name}</td>
                <td className="p-2">{addedBy(r)}<div className="text-xs text-muted-foreground">{jstDate(r.created_at)}</div></td>
                <td className="p-2 text-right">{yen(r.selling_price)}</td>
                {isOwner && <td className="p-2 text-right">{costs[r.id] != null ? yen(costs[r.id]) : "—"}</td>}
                <td className="p-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setLabel({
                        product_code: r.product_code,
                        model: `${r.models?.brand} ${r.models?.model}`,
                        storage: r.storage,
                        selling_price: r.selling_price, imei: r.imei, color: r.color, condition: r.condition, purchase_date: jstDate(r.created_at), shop: shopLabelCode(shops, r.shop_id), battery: r.battery_health ?? ((r as { specs?: Record<string, unknown> | null }).specs?.battery as string | undefined) ?? null, ram: String((r as { specs?: Record<string, unknown> | null }).specs?.ram ?? ""), cpu: [(r as { specs?: Record<string, unknown> | null }).specs?.processor, (r as { specs?: Record<string, unknown> | null }).specs?.generation].filter(Boolean).join(" "),
                      })
                    }
                  >
                    Label
                  </Button>
                  {canActOn(r) && r.status === "in_stock" && <div className="mt-1"><SendToShop productId={r.id} code={r.product_code} fromShopId={r.current_shop_id} /></div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {filtered.length > shown && (
        <Button type="button" variant="outline" className="h-12 w-full" onClick={() => setShown(shown + 100)}>Show more ({filtered.length - shown} more phones)</Button>
      )}
      {repair.length > 0 && (
        <div className="overflow-x-auto rounded-xl border-2 border-amber-500/40 bg-card">
          <div className="border-b bg-amber-50 p-2 text-sm font-semibold text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">In repair ({repair.length}) — cannot be sold until "Repair done"</div>
          <table className="w-full text-sm">
            <tbody>
              {repair.map((r) => (
                <tr key={r.id} className="border-t align-top">
                  <td className="p-2 font-mono"><Link to="/product/$id" params={{ id: r.id }} className="text-primary underline-offset-2 hover:underline">{r.product_code}</Link><div className="text-xs text-muted-foreground">{r.imei}</div></td>
                  <td className="p-2">{r.models?.brand} {r.models?.model} {r.storage}<div className="text-xs font-semibold text-amber-800 dark:text-amber-300">{(r as ProductRow & { repair_reason?: string | null }).repair_reason ?? ""}</div></td>
                  <td className="p-2">{r.shops?.name}</td>
                  <td className="p-2 text-right">{yen(r.selling_price)}</td>
                  {isOwner && <td className="p-2 text-right">{costs[r.id] != null ? yen(costs[r.id]) : "—"}</td>}
                  <td className="p-2"><RepairBox productId={r.id} status={r.status} reason={(r as ProductRow & { repair_reason?: string | null }).repair_reason} price={r.selling_price} canAct={canActOn(r)} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {transit.length > 0 && (
        <div className="overflow-x-auto rounded-xl border bg-card">
          <div className="border-b bg-muted p-2 text-sm font-semibold">In transit ({transit.length}) — cannot be sold</div>
          <table className="w-full text-sm">
            <tbody>
              {transit.map((r) => (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono"><Link to="/product/$id" params={{ id: r.id }} className="text-primary underline-offset-2 hover:underline">{r.product_code}</Link>{r.tracking_number && <span className="ml-1 rounded bg-accent px-1.5 py-0.5 font-sans text-xs font-semibold">Shipping</span>}{bookings[r.id] && <span className="ml-1 rounded bg-amber-100 px-1.5 py-0.5 font-sans text-xs font-semibold text-amber-900" title={bookedText(bookings[r.id]!)}>📅 {bookings[r.id]!.customer} · till {new Date(bookings[r.id]!.booked_until).toLocaleDateString("en-GB", { timeZone: "Asia/Tokyo", day: "numeric", month: "numeric" })}{bookings[r.id]!.advance_amount ? ` · ¥${bookings[r.id]!.advance_amount!.toLocaleString("ja-JP")} paid` : ""}</span>}<div className="text-xs text-muted-foreground">{r.imei}</div></td>
                  <td className="p-2">{r.models?.brand} {r.models?.model}</td>
                  <td className="p-2">{r.storage}</td>
                  <td className="p-2">{r.color}</td>
                  <td className="p-2">From {r.shops?.name}</td>
                  <td className="p-2 text-right">{yen(r.selling_price)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

const storageGb = (x: string | null | undefined) => { const m = /([\d.]+)\s*(TB|GB)/i.exec(x ?? ""); return m ? Number(m[1]) * (m[2].toUpperCase() === "TB" ? 1024 : 1) : 0; };

/** Units in stock for the chosen model, grouped by model, storage, condition and selling price. */
function ModelSummary({ rows }: { rows: ProductRow[] }) {
  const groups = new Map<string, { model: string; storage: string; condition: string; price: number; n: number }>();
  for (const r of rows) {
    const g = { model: r.models?.model ?? "", storage: r.storage ?? "", condition: r.condition ?? "", price: r.selling_price ?? 0 };
    const k = [g.model, g.storage, g.condition, g.price].join("|");
    const cur = groups.get(k); if (cur) cur.n += 1; else groups.set(k, { ...g, n: 1 });
  }
  const list = [...groups.values()].sort((a, b) => a.model.localeCompare(b.model, "en", { numeric: true }) || storageGb(a.storage) - storageGb(b.storage) || a.price - b.price);
  if (!list.length) return null;
  return (
    <div className="rounded-xl border bg-card p-3 text-sm">
      <div className="mb-2 font-semibold">{rows.length} in stock</div>
      <div className="flex flex-wrap gap-2">
        {list.map((g) => (
          <span key={[g.model, g.storage, g.condition, g.price].join("|")} className="rounded-full border px-3 py-1">
            {g.model} {g.storage} · {g.condition} · {yen(g.price)} <b>×{g.n}</b>
          </span>
        ))}
      </div>
    </div>
  );
}
