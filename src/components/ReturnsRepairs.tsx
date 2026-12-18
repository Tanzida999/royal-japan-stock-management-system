import { payLabel } from "@/lib/pos";
import { isSurcharged, withFees, withSurcharge } from "@/lib/register-rules";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { db } from "@/lib/catalog";
import { meQuery, PRODUCT_SELECT, yen, type ProductRow } from "@/lib/app";
import { useQuery } from "@tanstack/react-query";
import { useRegister } from "@/lib/register-store";
import { receiptView } from "@/lib/receipt";
import { CameraScan } from "@/components/CameraScan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const FAULTS = ["Screen", "Battery", "Not charging", "Camera", "Speaker / mic", "Face ID / Touch ID", "No network / SIM", "Buttons", "Restarts / freezes", "Customer changed mind"];
const METHODS = ["Cash", "Card", "PayPay", "Bank"] as const;
const EXCHANGE_KEY = "rj-exchange-credit";

/** Exchange credit for the next sale (shown on the payment page). */
export function readExchangeCredit(): { credit: number; receipt: string; method: string } | null {
  try { const x = JSON.parse(sessionStorage.getItem(EXCHANGE_KEY) ?? "null"); return x && x.credit > 0 ? x : null; } catch { return null; }
}
export function clearExchangeCredit() { try { sessionStorage.removeItem(EXCHANGE_KEY); } catch { /* ignore */ } }

function ReasonPicker({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {FAULTS.map((f) => (
          <button key={f} type="button" onClick={() => onChange(value.includes(f) ? value : value ? `${value}, ${f}` : f)}
            className={`rounded-full border px-3 py-1 text-xs font-medium ${value.includes(f) ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/60"}`}>{f}</button>
        ))}
      </div>
      <Input aria-label="What is wrong" placeholder="What is wrong? e.g. screen flickers, battery 70%" maxLength={300} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

export type ReturnableSale = { id: string; receipt_no: string; sale_price: number; payment: string; item: string; product_id: string };

/** Customer brings a sold phone back: exchange (money back as credit for another phone) or refund. The phone goes to "In repair". */
export function ReturnSaleBox({ sale, shopId, onClose }: { sale: ReturnableSale; shopId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [kind, setKind] = useState<"exchange" | "refund">("exchange");
  const [reason, setReason] = useState("");
  const [refund, setRefund] = useState(String(sale.sale_price));
  const [method, setMethod] = useState<string>((METHODS as readonly string[]).includes(sale.payment) ? sale.payment : "Cash");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [done, setDone] = useState(false);
  const { data: me } = useQuery(meQuery);
  // exchange: the phone the customer takes instead, all in this one form
  const [newCode, setNewCode] = useState("");
  const [newPhone, setNewPhone] = useState<ProductRow | null>(null);
  const [newPrice, setNewPrice] = useState("");
  const [diffMethod, setDiffMethod] = useState<string>("Cash");
  const [newReceipt, setNewReceipt] = useState("");
  const credit = Number(refund) || 0;
  const agreed = Number(newPrice) || 0;
  const diff = agreed - credit;
  // credit card / PayPay: the difference paid that way gets the 5% fee
  const diffSurcharged = diff > 0 && isSurcharged(diffMethod.startsWith("Card:") ? "Card" : diffMethod);
  const diffPay = diffSurcharged ? withSurcharge(diff) : diff;

  async function findNewPhone(raw: string) {
    const q = raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, "");
    setMsg(""); setNewPhone(null);
    if (q.length < 4) return setMsg("Scan or type the new phone's IMEI or product code");
    const { data, error } = await db.from("products").select(PRODUCT_SELECT).or(`product_code.eq.${q},imei.eq.${q},imei2.eq.${q}`).limit(1);
    if (error) return setMsg(error.message);
    const p = (data?.[0] ?? null) as unknown as ProductRow | null;
    if (!p) return setMsg("That phone is not in the system");
    if (p.id === sale.product_id) return setMsg("That is the phone being returned — scan the phone the customer takes");
    if (p.status !== "in_stock") return setMsg(`That phone is not in stock (${p.status.replace("_", " ")})`);
    if (shopId && p.current_shop_id !== shopId) return setMsg(`That phone is in ${p.shops?.name ?? "another shop"}, not this shop`);
    setNewPhone(p); setNewPrice(String(p.selling_price));
  }

  /** take the old phone back and sell the new one in one go */
  async function exchangeNow() {
    setMsg("");
    if (reason.trim().length < 2) return setMsg("Write what is wrong with the returned phone");
    if (!newPhone) return setMsg("Scan the phone the customer takes");
    if (!(agreed > 0)) return setMsg("Enter the price of the new phone");
    if (agreed > newPhone.selling_price) return setMsg(`The new phone's price is ${yen(newPhone.selling_price)}; enter that or less`);
    if (credit > sale.sale_price) return setMsg(`Credit can't be more than the old sale ${yen(sale.sale_price)}`);
    if (!me?.staff_code) return setMsg("Your account has no staff code");
    setBusy(true);
    const r1 = await db.rpc("return_sale", { _sale_id: sale.id, _kind: "exchange", _reason: reason, _refund: credit, _method: "Cash", _shop: shopId || null });
    if (r1.error) { setBusy(false); return setMsg(r1.error.message); }
    // the credit was booked as a cash refund, so the new sale is paid with that cash plus the difference
    const payments = withFees(diff > 0
      ? (diffMethod === "Cash" ? [{ method: "Cash", amount: agreed }] : [{ method: "Cash", amount: credit }, diffMethod.startsWith("Card:") ? { method: "Card", card: diffMethod.slice(5), amount: diffPay } : { method: diffMethod, amount: diffPay }])
      : [{ method: "Cash", amount: agreed }]);
    const name = `${newPhone.models?.brand ?? ""} ${newPhone.models?.model ?? ""} ${newPhone.storage ?? ""}`.trim();
    const { data: r, error } = await db.rpc("complete_pos_sale", {
      _shop: shopId || newPhone.current_shop_id, _staff_code: me.staff_code,
      _items: [{ id: newPhone.id, kind: "phone", name, price: newPhone.selling_price, quantity: 1, discount: newPhone.selling_price - agreed }],
      _discount: 0, _payments: payments, _customer: null, _customer_name: "", _customer_phone: "", _key: crypto.randomUUID(),
      _channel: "in_store", _shipping: null,
    });
    if (error || !r) {
      try { sessionStorage.setItem(EXCHANGE_KEY, JSON.stringify({ credit, receipt: sale.receipt_no, method: "Cash" })); } catch { /* ignore */ }
      setBusy(false);
      return setMsg(`The old phone was taken back, but the new sale was not saved: ${error?.message ?? "unknown error"}. Sell the new phone in New Sale — the credit is waiting there.`);
    }
    await db.rpc("set_receipt_note", { _receipt_id: r.id, _note: `Exchange for ${sale.receipt_no} (${sale.item}, returned: ${reason})`.slice(0, 500) });
    setNewReceipt(r.receipt_no ?? "");
    const reg = useRegister.getState();
    if (!reg.lines.length) reg.completed(receiptView({ ...r, note: `Exchange for ${sale.receipt_no}` }), r.share_token);
    await Promise.all(["sales-list", "stock", "dashboard", "phone-timeline", "register", "receipts", "returns-report"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    setBusy(false);
    setDone(true);
  }

  async function save() {
    setMsg("");
    if (reason.trim().length < 2) return setMsg("Write what is wrong with the phone");
    const amount = Number(refund) || 0;
    if (amount > sale.sale_price) return setMsg(`Money back can't be more than the sale price ${yen(sale.sale_price)}`);
    setBusy(true);
    const { error } = await db.rpc("return_sale", { _sale_id: sale.id, _kind: kind, _reason: reason, _refund: amount, _method: kind === "exchange" ? "Cash" : method, _shop: shopId || null });
    setBusy(false);
    if (error) return setMsg(/return_sale/.test(error.message) ? "Ask the owner to run the returns database update." : error.message);
    await Promise.all(["sales-list", "stock", "dashboard", "phone-timeline"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    if (kind === "exchange" && amount > 0) {
      try { sessionStorage.setItem(EXCHANGE_KEY, JSON.stringify({ credit: amount, receipt: sale.receipt_no, method: "Cash" })); } catch { /* ignore */ }
    }
    setDone(true);
  }

  if (done) {
    return (
      <div className="space-y-3 rounded-xl border-2 border-emerald-600/40 bg-emerald-50 p-4 text-sm dark:bg-emerald-950/30">
        <p className="font-semibold">✓ {sale.item} taken back. It is now in <strong>Stock → In repair</strong> with the reason "{reason}".</p>
        {kind === "exchange" && newReceipt
          ? <p>New sale <strong>{newReceipt}</strong>: {newPhone ? `${newPhone.models?.brand} ${newPhone.models?.model}` : ""} for {yen(agreed)}. {diff > 0 ? <>Customer paid <strong>{yen(diffPay)}</strong> more{diffSurcharged ? ` (incl. 5% fee ${yen(diffPay - diff)})` : ""} ({diffMethod.startsWith("Card:") ? `Credit card · ${diffMethod.slice(5)}` : payLabel(diffMethod)}).</> : diff < 0 ? <>Give the customer <strong>{yen(-diff)}</strong> back in cash.</> : <>No money changes hands.</>}</p>
          : kind === "exchange"
          ? <p>Now sell the replacement phone in New Sale. The payment screen shows the credit of <strong>{yen(Number(refund) || 0)}</strong>: the customer pays only the difference.</p>
          : <p>Give the customer <strong>{yen(Number(refund) || 0)}</strong> ({method}). It is in today's close report under Refunds.</p>}
        <div className="flex flex-wrap gap-2">
          {kind === "exchange" && newReceipt && !useRegister.getState().lines.length && <Button onClick={() => void navigate({ to: "/completed" })}>Print receipt</Button>}
          {kind === "exchange" && !newReceipt && <Button onClick={() => void navigate({ to: "/sell" })}>Go to New Sale</Button>}
          <Button variant="outline" onClick={onClose}>Close</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 rounded-xl border-2 border-primary/30 bg-card p-4">
      <div>
        <p className="font-semibold">Return / exchange · {sale.receipt_no}</p>
        <p className="text-sm text-muted-foreground">{sale.item} · sold for {yen(sale.sale_price)} ({sale.payment})</p>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {([["exchange", "Exchange", "Customer takes another phone"], ["refund", "Refund", "Money back"]] as const).map(([k, t, s]) => (
          <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
            className={`rounded-xl border-2 p-3 text-left ${kind === k ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/50"}`}>
            <span className="block font-semibold">{t}</span><span className={`text-xs ${kind === k ? "text-primary-foreground/80" : "text-muted-foreground"}`}>{s}</span>
          </button>
        ))}
      </div>
      <div className="space-y-1">
        <span className="text-sm font-semibold">What is wrong with the phone? (required)</span>
        <ReasonPicker value={reason} onChange={setReason} />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="space-y-1 text-sm">
          <span className="font-semibold">{kind === "exchange" ? "Credit for the new phone ¥" : "Money back ¥"}</span>
          <Input inputMode="numeric" value={refund} onChange={(e) => setRefund(e.target.value.replace(/\D/g, ""))} />
        </label>
        {kind === "refund" && (
          <label className="space-y-1 text-sm">
            <span className="font-semibold">Given back by</span>
            <select className="field w-full" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m} value={m}>{payLabel(m)}</option>)}</select>
          </label>
        )}
      </div>
      {kind === "exchange" && (
        <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
          <span className="text-sm font-semibold">New phone the customer takes</span>
          {!newPhone ? (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void findNewPhone(newCode); }}>
              <Input className="min-w-0 flex-1 font-mono" placeholder="Scan / type IMEI or code" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
              <Button type="submit" variant="outline">Find</Button>
              <CameraScan label="Scan" title="Scan the new phone" onScan={(c) => { setNewCode(c); void findNewPhone(c); }} />
            </form>
          ) : (
            <div className="space-y-2">
              <div className="flex items-start justify-between gap-2 text-sm">
                <span><strong>{newPhone.models?.brand} {newPhone.models?.model}</strong> {newPhone.storage} {newPhone.color}<span className="block font-mono text-xs text-muted-foreground">{newPhone.product_code} · {newPhone.imei}</span></span>
                <button type="button" className="text-xs underline" onClick={() => { setNewPhone(null); setNewCode(""); }}>Change</button>
              </div>
              <label className="flex items-center justify-between gap-2 text-sm">Price ¥ <span className="text-xs text-muted-foreground">(list {yen(newPhone.selling_price)})</span>
                <Input inputMode="numeric" className="max-w-36 text-right" value={newPrice} onChange={(e) => setNewPrice(e.target.value.replace(/\D/g, ""))} />
              </label>
              <div className={`rounded-lg p-2 text-center text-base font-semibold ${diff > 0 ? "bg-primary/10" : diff < 0 ? "bg-amber-100 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" : "bg-muted"}`}>
                {diff > 0 ? `Customer pays ${yen(diffPay)} more${diffSurcharged ? ` (incl. 5% card/PayPay fee ${yen(diffPay - diff)})` : ""}` : diff < 0 ? `Give the customer ${yen(-diff)} back (cash)` : "Even exchange — no money"}
              </div>
              {diff > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {["Cash", "Card:SMBC", "Card:KPay", "PayPay", "Bank"].map((m) => (
                    <button key={m} type="button" aria-pressed={diffMethod === m} onClick={() => setDiffMethod(m)}
                      className={`rounded-full border px-3 py-1 text-sm ${diffMethod === m ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/60"}`}>{m.startsWith("Card:") ? `Credit card · ${m.slice(5)}` : payLabel(m)}</button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">The phone goes to <strong>Stock → In repair</strong> at this shop. The sale is marked returned and no longer counts in sales and profit. When the repair is done, tap "Repair done" and the phone is back in stock.</p>
      {msg && <p role="alert" className="text-sm font-semibold text-destructive">{msg}</p>}
      <div className="flex gap-2">
        {kind === "exchange" && newPhone
          ? <Button className="flex-1" disabled={busy} onClick={() => void exchangeNow()}>{busy ? "Saving…" : "Complete exchange"}</Button>
          : <Button className="flex-1" disabled={busy} variant={kind === "exchange" ? "outline" : "default"} onClick={() => void save()}>{busy ? "Saving…" : kind === "exchange" ? "Take back only (sell later)" : "Take back & refund"}</Button>}
        <Button variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
      </div>
    </div>
  );
}

/** Send a phone in stock to repair, or finish a repair (back to stock). */
export function RepairBox({ productId, status, reason, price, canAct, compact = false }: { productId: string; status: string; reason?: string | null; price: number; canAct: boolean; compact?: boolean }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [cost, setCost] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  if (!canAct || (status !== "in_stock" && status !== "in_repair")) return null;

  async function run() {
    setMsg(""); setBusy(true);
    const r = status === "in_stock"
      ? await db.rpc("send_to_repair", { _product_id: productId, _reason: text })
      : await db.rpc("repair_done", { _product_id: productId, _note: text, _repair_cost: Number(cost) || 0, _new_price: newPrice ? Number(newPrice) : null });
    setBusy(false);
    if (r.error) return setMsg(/send_to_repair|repair_done/.test(r.error.message) ? "Ask the owner to run the returns database update." : r.error.message);
    setOpen(false); setText(""); setCost(""); setNewPrice("");
    await Promise.all(["stock", "product", "phone-timeline", "dashboard"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
  }

  if (!open) {
    return status === "in_repair"
      ? <Button size="sm" onClick={() => setOpen(true)}>Repair done</Button>
      : <Button size="sm" variant="outline" onClick={() => setOpen(true)}>{compact ? "Repair" : "Send to repair"}</Button>;
  }
  return (
    <div className="space-y-3 rounded-xl border-2 border-primary/30 bg-card p-3 text-sm">
      {status === "in_stock" ? (
        <>
          <p className="font-semibold">Send to repair</p>
          <ReasonPicker value={text} onChange={setText} />
        </>
      ) : (
        <>
          <p className="font-semibold">Repair done{reason ? ` · was: ${reason}` : ""}</p>
          <Input aria-label="What was repaired" placeholder="What was repaired? e.g. new screen" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="space-y-1">Repair cost ¥ (parts, optional)<Input inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value.replace(/\D/g, ""))} /></label>
            <label className="space-y-1">New selling price ¥ (optional, now {yen(price)})<Input inputMode="numeric" value={newPrice} onChange={(e) => setNewPrice(e.target.value.replace(/\D/g, ""))} /></label>
          </div>
          <p className="text-xs text-muted-foreground">The phone goes back to stock and can be sold again. The repair cost is added to the phone's cost.</p>
        </>
      )}
      {msg && <p role="alert" className="font-semibold text-destructive">{msg}</p>}
      <div className="flex gap-2">
        <Button size="sm" disabled={busy || (status === "in_stock" && text.trim().length < 2)} onClick={() => void run()}>{busy ? "Saving…" : status === "in_stock" ? "Send to repair" : "Back to stock"}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </div>
  );
}
