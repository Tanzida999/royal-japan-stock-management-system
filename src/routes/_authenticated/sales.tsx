import { payLabel } from "@/lib/pos";
import { useKeepScroll, useSessionState } from "@/lib/back";
import { SalesToday, receiptMoney, saleKind, type ReceiptMoney, type SummaryPick } from "@/components/TodaySummary";
import { ShopScope } from "@/components/ShopScope";
import { FixSaleBox } from "@/components/FixSaleBox";
import { OwnerSaleEditor } from "@/components/OwnerSaleEditor";
import { LiveStatus, useParcelLive } from "@/components/LiveStatus";
import { UpdateShipment, type ShipmentEdit } from "@/components/UpdateShipment";
import { pageMeta } from "@/lib/metadata";
import { useCurrentShop, settingsQuery } from "@/lib/shop-context";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { jstDate, jstDateTime, meQuery, yen } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { receiptView } from "@/lib/receipt";
import { logEvent } from "@/lib/audit";
import { ReceiptActions } from "@/components/ReceiptActions";
import { Receipt, type ReceiptData } from "@/components/Receipt";
import { salesRowsQuery } from "@/lib/sales-history";
import { db, SHIPMENT_STATUSES } from "@/lib/catalog";
import { TrackButton } from "@/components/TrackingEditor";
import { ReturnSaleBox, type ReturnableSale } from "@/components/ReturnsRepairs";
import { CameraScan } from "@/components/CameraScan";
import { fetchAll } from "@/lib/fetch-all";

export const Route = createFileRoute("/_authenticated/sales")({
  head: () => pageMeta("Sales History — Mobile Shop Manager", "Review shop sales and reprint complete customer receipts."),
  component: Sales,
});

type SaleRow = {
  id: string;
  receipt_id: string | null;
  receipt_no: string;
  product_id: string;
  sale_price: number;
  returned_at?: string | null;
  customer_name: string | null;
  payment: string;
  shop_id: string;
  sold_by: string;
  staff_code: string | null;
  created_at: string;
  shops: { name: string } | null;
  products: {
    product_code: string;
    imei: string;
    color: string;
    storage: string;
    condition: string;
    carrier?: string | null;
    tracking_number?: string | null;
    models: { brand: string; model: string } | null;
  } | null;
};

function Sales() {
  const { data: me } = useQuery(meQuery);
  const qc = useQueryClient();
  const isOwner = me?.role === "owner";
  // remembered in this tab, so Back from a phone / receipt shows the same list (src/lib/back.ts)
  const [search, setSearch] = useSessionState("sales.search", "");
  const [from, setFrom] = useSessionState("sales.from", "");
  const [to, setTo] = useSessionState("sales.to", "");
  const { shopId: currentShop } = useCurrentShop();
  const shop = currentShop; // follows the shop picker at the top (owner: a shop or All shops)
  const [receipt, setReceipt] = useState<ReceiptData | null>(null);
  const [fixInfo, setFixInfo] = useState<{ pays: { method: string; amount: number }[]; total: number; customer: string; phone: string; staff: string; no: string; payment: string; ems: boolean; cod: boolean } | null>(null);
  const [receiptId, setReceiptId] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [noteMsg, setNoteMsg] = useState("");
  const canFixDate = isOwner || Boolean(me?.manager);
  const [dateDraft, setDateDraft] = useState("");
  const [dateReason, setDateReason] = useState("");
  const [dateMsg, setDateMsg] = useState("");
  const [format, setFormat] = useState<"thermal" | "a4">("thermal");
  const [reprintError, setReprintError] = useState("");
  const [channel, setChannel] = useSessionState("sales.channel", "");
  const [returning, setReturning] = useState<ReturnableSale | null>(null);
  const [finding, setFinding] = useState(false);
  const [findCode, setFindCode] = useState("");
  const [findMsg, setFindMsg] = useState("");
  const [choices, setChoices] = useState<SaleRow[]>([]);
  const [shipEdit, setShipEdit] = useState<ShipmentEdit | null>(null);
  const [shipMsg, setShipMsg] = useState("");
  const [openLive, setOpenLive] = useState<string | null>(null);
  const [pick, setPick] = useState<{ kind?: string; money?: string } | null>(null);
  const [autoEdit, setAutoEdit] = useState(false);
  // payments of each receipt (split payments, change, COD) for "Money received" in the summary
  const { data: receiptsMoney = [] } = useQuery({
    queryKey: ["sales-list", "receipt-money", me?.id ?? "", shop],
    enabled: Boolean(me?.id),
    queryFn: async () => {
      const out: ReceiptMoney[] = [];
      for (let start = 0; ; start += 1000) {
        let q = db.from("receipts").select("id, shop_id, created_at, total, change_due, payment, payment_breakdown, cod").order("created_at", { ascending: false }).range(start, start + 999);
        if (shop) q = q.eq("shop_id", shop);
        const { data, error } = await q;
        if (error) return out;
        out.push(...(data as ReceiptMoney[]));
        if ((data ?? []).length < 1000) break;
      }
      return out;
    },
  });
  const { data: shipments = {} } = useQuery({
    queryKey: ["shipments", "by-receipt"],
    queryFn: async () => {
      const { data, error } = await db.from("shipments").select("id, receipt_id, status, carrier, tracking_number, platform, cod, note");
      if (error) return {}; // database update not run yet
      return Object.fromEntries((data ?? []).map((x) => [x.receipt_id, x])) as Record<string, { id: string; note: string | null; status: string; carrier: string | null; tracking_number: string | null; platform: string | null; cod: boolean }>;
    },
  });

  const { data: rows = [], isLoading, error: salesError } = useQuery(salesRowsQuery(me?.id ?? "", shop));
  // draw 100 rows at a time: hundreds of cards at once made phones lag; remembered so Back returns to the same place
  const [shown, setShown] = useSessionState("sales.shown", 100);
  useKeepScroll("sales", !isLoading && rows.length > 0);
  const { data: people = {} } = useQuery({
    queryKey: ["people"],
    queryFn: async () => {
      const { data } = await supabase.from("profiles").select("id, name, staff_code");
      const m: Record<string, string> = {};
      for (const p of data ?? []) {
        m[p.id] = p.name;
        m[p.staff_code] = p.name;
      }
      return m;
    },
  });
  const { data: costs = {} } = useQuery({
    queryKey: ["stock-costs"],
    enabled: isOwner,
    queryFn: async () => {
      const data = await fetchAll((from, to) => supabase.from("product_costs").select("product_id, purchase_price").order("product_id").range(from, to));
      return Object.fromEntries(data.map((c) => [c.product_id, c.purchase_price])) as Record<string, number>;
    },
  });

  // quick date ranges (JST): today, this month 1st → today, last month 1st → last day
  const todayStr = jstDate(new Date());
  const ym = todayStr.slice(0, 7);
  const [yy, mm] = ym.split("-").map(Number);
  const prev = mm === 1 ? `${yy - 1}-12` : `${yy}-${String(mm - 1).padStart(2, "0")}`;
  const prevLast = new Date(Date.UTC(Number(prev.slice(0, 4)), Number(prev.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const periods = [
    { label: "Today", from: todayStr, to: todayStr },
    { label: "Last 7 days", from: jstDate(new Date(Date.now() - 6 * 86_400_000)), to: todayStr },
    { label: "Last 30 days", from: jstDate(new Date(Date.now() - 29 * 86_400_000)), to: todayStr },
    { label: "This month", from: `${ym}-01`, to: todayStr },
    { label: "Last month", from: `${prev}-01`, to: prevLast },
  ];
  // receipt id → money per label, for clicking "Money received" rows
  const moneyOf: Record<string, Record<string, number>> = {};
  for (const rc of receiptsMoney) moneyOf[rc.id] = receiptMoney(rc, shipments[rc.id]);
  function choosePick(p: SummaryPick) {
    const same = pick && pick.kind === p.kind && pick.money === p.money;
    setPick(same ? null : { kind: p.kind, money: p.money });
    if (!same) { setFrom(p.from === "0000-01-01" ? "" : p.from); setTo(p.to); }
    setTimeout(() => document.getElementById("sales-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }
  const staffName = (r: SaleRow) => (r.staff_code && people[r.staff_code]) || people[r.sold_by] || "";
  const q = search.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    const d = jstDate(r.created_at);
    if (from && d < from) return false;
    if (to && d > to) return false;
    if (shop && r.shop_id !== shop) return false;
    const online = Boolean(r.receipt_id && shipments[r.receipt_id]);
    if (channel === "online" && !online) return false;
    if (channel === "in_store" && online) return false;
    if (pick?.kind && (r.returned_at || saleKind(r, r.receipt_id ? shipments[r.receipt_id] : undefined) !== pick.kind)) return false;
    if (pick?.money && (r.returned_at || !r.receipt_id || !(moneyOf[r.receipt_id]?.[pick.money] > 0))) return false;
    if (!q) return true;
    const p = r.products;
    return [r.receipt_no, r.customer_name, p?.product_code, p?.imei, p?.models?.brand, p?.models?.model, staffName(r)]
      .join(" ")
      .toLowerCase()
      .includes(q);
  });

  function pickSale(r: SaleRow) {
    const p = r.products;
    setChoices([]);
    setReturning({ id: r.id, receipt_no: r.receipt_no, sale_price: r.sale_price, payment: r.payment, product_id: r.product_id, item: `${p?.models?.brand ?? ""} ${p?.models?.model ?? ""} ${p?.storage ?? ""}`.trim() });
  }
  function findSale(raw: string) {
    const code = raw.trim().toUpperCase().replace(/\s/g, "");
    setChoices([]); setFindMsg("");
    if (code.length < 3) return setFindMsg("Scan or type the IMEI, product code or receipt number");
    const phones = rows.filter((r) => r.product_id);
    const hits = phones.filter((r) => [r.receipt_no, r.products?.product_code, r.products?.imei].some((x) => (x ?? "").toUpperCase() === code));
    const active = hits.filter((r) => !r.returned_at);
    if (!hits.length) return setFindMsg("No phone sale found for this code" + (shop ? " in this shop. Tap Show all shops or check the number." : "."));
    if (!active.length) return setFindMsg("This sale was already returned.");
    if (active.length === 1) return pickSale(active[0]!);
    setChoices(active);
  }

  // live parcel status for the online sales on screen (newest first)
  const shownShipments = [...new Map(filtered.filter((r) => r.receipt_id && shipments[r.receipt_id]?.tracking_number).map((r) => [r.receipt_id!, shipments[r.receipt_id!]])).values()];
  const { live, liveLoading } = useParcelLive(shownShipments.map((x) => ({ id: x.id, carrier: x.carrier, tracking_number: x.tracking_number, status: x.status, note: x.note })));
  async function openReceipt(r: SaleRow, edit: boolean) {
    const p = r.products;
    setAutoEdit(edit);
                        setReprintError("");
                        if (r.receipt_id) {
                          const { data, error } = await supabase.from("receipts").select("*").eq("id", r.receipt_id).single();
                          if (error) return setReprintError(error.message);
                          const view = receiptView(data);
                          setReceipt(view); setReceiptId(data.id); setFixInfo({ pays: Array.isArray(data.payment_breakdown) ? data.payment_breakdown : [], total: data.total, customer: data.customer_name ?? "", phone: data.customer_phone ?? "", staff: data.staff_code ?? "", no: data.receipt_no, payment: Array.isArray(data.payment_breakdown) && data.payment_breakdown.length > 1 ? "Split" : data.payment ?? "", ems: /EMS/.test(data.platform ?? ""), cod: Boolean(data.cod) }); setNoteDraft(view.note ?? ""); setNoteMsg(""); setDateDraft(new Date(new Date(data.created_at).getTime() + 9 * 3600_000).toISOString().slice(0, 10)); setDateReason(""); setDateMsg("");
                        } else {
                          setReceiptId(""); setReceipt({ shop: r.shops?.name ?? "", receipt_no: r.receipt_no, date: jstDateTime(r.created_at), item: `${p?.models?.brand} ${p?.models?.model} ${p?.storage} ${p?.color}`, imei: p?.imei ?? "", price: r.sale_price, payment: r.payment, customer: r.customer_name ?? "", staff: staffName(r) });
                        }
  }
  if (receipt) {
    return (
      <div className="space-y-4">
        <Receipt receipt={receipt} format={format} />
        {receiptId && (
          <div className="no-print mx-auto max-w-md space-y-2 rounded-xl border bg-card p-3">
            <label className="block space-y-1">
              <span className="text-sm font-medium">Notes on this receipt</span>
              <textarea aria-label="Receipt notes" className="field min-h-20 w-full py-2" maxLength={500} value={noteDraft} onChange={(e) => { setNoteDraft(e.target.value); setNoteMsg(""); }} />
            </label>
            <div className="flex items-center justify-end gap-2">
              {noteMsg && <span className="mr-auto text-sm text-muted-foreground">{noteMsg}</span>}
              <Button size="sm" disabled={noteDraft.trim() === (receipt.note ?? "")} onClick={async () => {
                const { data, error } = await db.rpc("set_receipt_note", { _receipt_id: receiptId, _note: noteDraft });
                if (error) return setNoteMsg(/set_receipt_note/.test(error.message) ? "Ask the owner to run the receipt-notes database update." : error.message);
                setReceipt({ ...receipt, note: String(data ?? "") }); setNoteMsg("Saved");
              }}>Save note</Button>
            </div>
          </div>
        )}
        {receiptId && canFixDate && (
          <div className="no-print mx-auto max-w-md space-y-2 rounded-xl border bg-card p-3">
            <p className="text-sm font-medium">Sold on an earlier day?</p>
            <p className="text-xs text-muted-foreground">If this sale was made on an earlier day and entered late, set the real sale date. The time stays the same. The change is saved in the activity log.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="space-y-1 text-sm">Real sale date<Input type="date" value={dateDraft} max={new Date(Date.now() + 9 * 3600_000).toISOString().slice(0, 10)} onChange={(e) => { setDateDraft(e.target.value); setDateMsg(""); }} /></label>
              <label className="min-w-40 flex-1 space-y-1 text-sm">Reason<Input value={dateReason} maxLength={300} placeholder="Sold on this day, entered late" onChange={(e) => { setDateReason(e.target.value); setDateMsg(""); }} /></label>
            </div>
            <div className="flex items-center justify-end gap-2">
              {dateMsg && <span className="mr-auto text-sm text-muted-foreground">{dateMsg}</span>}
              <Button size="sm" disabled={!dateDraft || dateReason.trim().length < 3} onClick={async () => {
                const { data, error } = await db.rpc("set_sale_date", { _receipt_id: receiptId, _day: dateDraft, _reason: dateReason });
                if (error) return setDateMsg(/set_sale_date/.test(error.message) ? "Ask the owner to run the sale-date database update." : error.message);
                setReceipt({ ...receipt, date: jstDateTime(String(data)) }); setDateMsg("Sale date changed"); setDateReason("");
                await qc.invalidateQueries({ queryKey: ["sales-list"] });
              }}>Change date</Button>
            </div>
          </div>
        )}
        {receiptId && canFixDate && fixInfo && <FixSaleBox key={receiptId} receiptId={receiptId} receiptNo={fixInfo.no} payment={fixInfo.payment} isEms={fixInfo.ems} cod={fixInfo.cod} />}
        {receiptId && isOwner && fixInfo && (
          <OwnerSaleEditor key={`ed-${receiptId}-${autoEdit}`} startOpen={autoEdit} payments={fixInfo.pays} receiptTotal={fixInfo.total} cod={fixInfo.cod} receiptId={receiptId} receiptNo={fixInfo.no} customer={fixInfo.customer} phone={fixInfo.phone} staffCode={fixInfo.staff}
            items={rows.filter((r) => r.receipt_id === receiptId && !r.returned_at).map((r) => ({ id: r.id, type: r.product_id ? "phone" as const : "line" as const, price: r.sale_price, productId: r.product_id, cost: r.product_id ? costs[r.product_id] ?? null : null,
              name: `${r.products?.models?.brand ?? ""} ${r.products?.models?.model ?? ""}${r.product_id ? ` ${r.products?.storage ?? ""} · ${r.products?.product_code ?? ""}` : ""}`.trim() }))}
            onDeleted={() => { setReceipt(null); setReceiptId(""); }} />
        )}
        <ReceiptActions format={format} onFormat={setFormat} backLabel="Back to Sales History" onBack={() => setReceipt(null)} onPrint={() => logEvent("receipt_reprinted", "receipts", receipt.receipt_no, { receipt_no: receipt.receipt_no })} />
      </div>
    );
  }

  const counted = filtered.filter((r) => !r.returned_at);
  const total = counted.reduce((a, r) => a + r.sale_price, 0);
  const profit = counted.filter(r => r.product_id).reduce((a, r) => a + r.sale_price - (costs[r.product_id] ?? 0), 0);

  return (
    <div className="space-y-4">
      <div className="page-toolbar">
        <h1 className="mr-auto text-2xl font-bold">Sales History ({filtered.length})</h1>
        <Button variant={finding || returning ? "default" : "outline"} onClick={() => { setFinding((v) => !v); setReturning(null); setChoices([]); setFindMsg(""); setFindCode(""); }}>↩ Return / Exchange</Button>
        <Input className="w-full sm:w-56" placeholder="Search receipt, IMEI, customer…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select className="field w-full sm:w-40" aria-label="Sale type" value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value="">All sale types</option>
          <option value="in_store">In-store</option>
          <option value="online">Online</option>
        </select>
        <div className="flex w-full items-center gap-1.5 sm:w-auto">
          <Input type="date" className="min-w-0 flex-1 sm:w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" />
          <span className="text-sm text-muted-foreground">to</span>
          <Input type="date" className="min-w-0 flex-1 sm:w-40" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" />
          {(from || to) && <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => { setFrom(""); setTo(""); }}>Clear</button>}
        </div>

      </div>
      <ShopScope />
      {shipEdit && <UpdateShipment shipment={shipEdit} onClose={() => setShipEdit(null)} onSaved={setShipMsg} />}
      {shipMsg && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm font-semibold text-emerald-800">✓ {shipMsg}</p>}
      <div className="flex flex-wrap gap-2" role="group" aria-label="Summary dates">
        {periods.map((pr) => (
          <Button key={pr.label} size="sm" variant={from === pr.from && to === pr.to ? "default" : "outline"} onClick={() => { setFrom(pr.from); setTo(pr.to); }}>{pr.label}</Button>
        ))}
      </div>
      <SalesToday rows={rows} shopId={shop} online={(id) => Boolean(id && shipments[id])} costs={costs} isOwner={isOwner} from={from} to={to}
        receiptsMoney={receiptsMoney} shipOf={(id) => (id ? shipments[id] : undefined)} onPick={choosePick} picked={pick} />
      {(() => {
        // Each staff's sales per day (owner/manager: everyone; staff: only their own). Dates: the From–to boxes, else this month.
        const a0 = from || `${ym}-01`, b0 = to || todayStr;
        const mine = rows.filter((r) => !r.returned_at && (!shop || r.shop_id === shop) && (canFixDate || r.sold_by === me?.id || (!!me?.staff_code && r.staff_code === me.staff_code)))
          .filter((r) => { const d = jstDate(r.created_at); return d >= a0 && d <= b0; });
        if (!mine.length) return null;
        const names = [...new Set(mine.map((r) => staffName(r) || r.staff_code || "?"))].sort();
        const days = [...new Set(mine.map((r) => jstDate(r.created_at)))].sort().reverse();
        const cell: Record<string, { amt: number; phones: number; rc: Set<string> }> = {};
        for (const r of mine) {
          const k = `${jstDate(r.created_at)}|${staffName(r) || r.staff_code || "?"}`;
          const c = (cell[k] ??= { amt: 0, phones: 0, rc: new Set() });
          c.amt += r.sale_price; if (r.product_id) c.phones += 1; c.rc.add(r.receipt_id ?? r.receipt_no);
        }
        const tot = (n: string) => days.reduce((x, d) => x + (cell[`${d}|${n}`]?.amt ?? 0), 0);
        return (
          <details className="rounded-xl border bg-card p-3" open={!canFixDate}>
            <summary className="cursor-pointer font-semibold">{canFixDate ? "Each staff — sales per day" : "My sales per day"} <span className="text-xs font-normal text-muted-foreground">({a0} – {b0})</span></summary>
            <div className="mt-2 overflow-x-auto">
              <table className="keep-table w-full text-sm">
                <thead className="bg-muted text-left"><tr><th className="p-2">Day</th>{names.map((n) => <th key={n} className="p-2 text-right">{n}</th>)}</tr></thead>
                <tbody>
                  {days.map((d) => (
                    <tr key={d} className="border-t">
                      <td className="p-2 whitespace-nowrap">{d.slice(5).replace("-", "/")}</td>
                      {names.map((n) => { const c = cell[`${d}|${n}`]; return <td key={n} className="p-2 text-right">{c ? <><b>{yen(c.amt)}</b><div className="text-xs text-muted-foreground">{c.rc.size} receipt{c.rc.size === 1 ? "" : "s"} · {c.phones} phone{c.phones === 1 ? "" : "s"}</div></> : <span className="text-muted-foreground">—</span>}</td>; })}
                    </tr>
                  ))}
                  <tr className="border-t-2 font-semibold"><td className="p-2">Total</td>{names.map((n) => <td key={n} className="p-2 text-right">{yen(tot(n))}</td>)}</tr>
                </tbody>
              </table>
            </div>
          </details>
        );
      })()}
      {finding && !returning && (
        <div className="space-y-3 rounded-xl border-2 border-primary/30 bg-card p-4">
          <p className="font-semibold">Return / exchange — find the sold phone</p>
          <p className="text-sm text-muted-foreground">Scan the phone's IMEI or label, or type the IMEI, product code or receipt number (e.g. R-0057).</p>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); findSale(findCode); }}>
            <Input autoFocus className="min-w-0 flex-1 font-mono" placeholder="IMEI / P-code / R-0057" value={findCode} onChange={(e) => { setFindCode(e.target.value); setFindMsg(""); }} />
            <Button type="submit">Find</Button>
            <CameraScan label="Scan" title="Scan the returned phone" onScan={(c) => { setFindCode(c); findSale(c); }} />
          </form>
          {findMsg && <p role="alert" className="text-sm font-semibold text-destructive">{findMsg}</p>}
          {choices.length > 1 && (
            <div className="space-y-1">
              <p className="text-sm font-medium">This receipt has {choices.length} phones. Which one is coming back?</p>
              {choices.map((r) => (
                <button key={r.id} type="button" onClick={() => pickSale(r)} className="block w-full rounded-lg border p-2 text-left text-sm hover:border-primary">
                  {r.products?.models?.brand} {r.products?.models?.model} {r.products?.storage} · <span className="font-mono text-xs">{r.products?.imei}</span> · {yen(r.sale_price)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {returning && <ReturnSaleBox sale={returning} shopId={currentShop || ""} onClose={() => { setReturning(null); setFinding(false); }} />}
      {salesError && <p role="alert" className="text-destructive">Could not load sales history</p>}
      {reprintError && <p role="alert" className="text-destructive">{reprintError}</p>}
      {pick && (
        <div id="sales-table" className="flex scroll-mt-24 flex-wrap items-center gap-2 rounded-lg border-2 border-primary/40 bg-primary/5 p-2 text-sm">
          <span>Showing only <strong>{pick.kind ?? pick.money}</strong>{from || to ? ` · ${from || "start"} – ${to || "today"}` : ""}</span>
          {(pick.money?.startsWith("COD") || pick.kind === "EMS") && <a href={pick.kind === "EMS" ? "/shipments?type=ems" : "/shipments"} className="font-semibold text-primary underline-offset-2 hover:underline">Open Shipments (live tracking) ›</a>}
          {pick.kind === "EMS" && <span className="text-muted-foreground">New EMS: New Sale → ✈ EMS service tile</span>}
          {pick.kind === "Repair / service" && <span className="text-muted-foreground">New repair: New Sale → Repair/Service tile</span>}
          <Button size="sm" variant="outline" className="ml-auto" onClick={() => setPick(null)}>✕ Show all sales</Button>
        </div>
      )}
      <div className="text-sm text-muted-foreground" {...(pick ? {} : { id: "sales-table" })}>
        Total: <span className="font-semibold text-foreground">{yen(total)}</span>
        {isOwner && <> · Phone profit: <span className="font-semibold text-foreground">{yen(profit)}</span></>}
        {filtered.some((r) => r.returned_at) && <> · <Link to="/returns" className="font-semibold text-amber-700 underline-offset-2 hover:underline">Returned: {filtered.filter((r) => r.returned_at).length} ({yen(filtered.filter((r) => r.returned_at).reduce((a, r) => a + r.sale_price, 0))}) — not in the total</Link></>}
      </div>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr>
              <th className="p-2">Receipt</th>
              <th className="p-2">Date</th>
              <th className="p-2">Item</th>
              <th className="p-2">Shop</th>
              <th className="p-2">Staff</th>
              <th className="p-2">Payment</th>
              <th className="p-2">Type / tracking</th>
              <th className="p-2 text-right">Price</th>
              {isOwner && <th className="p-2 text-right">Profit</th>}
              <th className="p-2"></th>
            </tr>
          </thead>
          <tbody>
            {isLoading && <tr><td className="p-4 text-muted-foreground" colSpan={10}>Loading…</td></tr>}
            {!isLoading && filtered.length === 0 && <tr><td className="p-4 text-muted-foreground" colSpan={10}>No sales.</td></tr>}
            {filtered.slice(0, shown).map((r) => {
              const p = r.products;
              return (
                <tr key={r.id} className="border-t">
                  <td className="p-2 font-mono">{r.receipt_no}</td>
                  <td className="p-2 whitespace-nowrap">{jstDateTime(r.created_at)}</td>
                  <td className="p-2">
                    {p?.models?.brand} {p?.models?.model} {p?.storage}
                    <div className="font-mono text-xs text-muted-foreground">{p?.product_code} · {p?.imei}</div>
                  </td>
                  <td className="p-2">{r.shops?.name}</td>
                  <td className="p-2">{staffName(r)}</td>
                  <td className="p-2">{payLabel(r.payment)}</td>
                  <td className="p-2">
                    {(() => {
                      const sh = r.receipt_id ? shipments[r.receipt_id] : undefined;
                      const carrier = sh?.carrier ?? p?.carrier ?? null;
                      const number = sh?.tracking_number ?? p?.tracking_number ?? null;
                      return (
                        <div className="space-y-1">
                          <div className="text-xs font-semibold">{sh ? ["Online", sh.platform, sh.cod ? "COD" : null].filter(Boolean).join(" · ") : "In-store"}</div>
                          {sh && <div className="text-xs text-muted-foreground">{SHIPMENT_STATUSES.find((x) => x.value === sh.status)?.label ?? sh.status}</div>}
                          {number && <div className="font-mono text-xs">{carrier} {number}</div>}
                          {sh && number && (r.product_id || !rows.some((x) => x.receipt_id === r.receipt_id && x.product_id)) && <LiveStatus r={live[sh.id]} loading={liveLoading} open={openLive === sh.id} onToggle={() => setOpenLive(openLive === sh.id ? null : sh.id)} />}
                          <div className="flex flex-wrap gap-1">
                            {number && <TrackButton carrier={carrier} number={number} />}
                            {sh && !r.returned_at && (r.product_id || !rows.some((x) => x.receipt_id === r.receipt_id && x.product_id)) && (
                              <Button size="sm" variant={sh.tracking_number ? "outline" : "default"} onClick={() => setShipEdit({ id: sh.id, receipt_no: r.receipt_no, status: sh.status, carrier: sh.carrier, tracking_number: sh.tracking_number, note: sh.note })}>
                                {sh.tracking_number ? "Edit tracking" : "+ Add tracking"}
                              </Button>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </td>
                  <td className="p-2 text-right">{r.returned_at ? <><s className="text-muted-foreground">{yen(r.sale_price)}</s><div className="text-xs font-semibold text-amber-700">Returned {jstDate(r.returned_at)}</div></> : yen(r.sale_price)}</td>
                  {isOwner && <td className="p-2 text-right">{r.returned_at ? "—" : costs[r.product_id] != null ? yen(r.sale_price - (costs[r.product_id] ?? 0)) : "—"}</td>}
                  <td className="p-2">
                    <div className="flex flex-wrap justify-end gap-1">
                      <Button size="sm" variant="outline" onClick={() => void openReceipt(r, false)}>Reprint receipt</Button>
                      {isOwner && !r.returned_at && r.receipt_id && <Button size="sm" variant="outline" className="border-red-300 text-red-700 hover:bg-red-50" onClick={() => void openReceipt(r, true)}>✎ Edit</Button>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {filtered.length > shown && (
        <Button type="button" variant="outline" className="h-12 w-full" onClick={() => setShown(shown + 100)}>Show more ({filtered.length - shown} more)</Button>
      )}
    </div>
  );
}
