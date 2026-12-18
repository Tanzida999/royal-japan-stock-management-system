import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plane } from "lucide-react";
import { db } from "@/lib/catalog";
import { meQuery, yen } from "@/lib/app";
import { isSurcharged, withFees, withSurcharge } from "@/lib/register-rules";
import { useCurrentShop } from "@/lib/shop-context";
import { CameraScan } from "@/components/CameraScan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cleanTracking } from "@/lib/product-extras";

const METHODS = [["Cash", "Cash"], ["Card:SMBC", "Credit card · SMBC"], ["Card:KPay", "Credit card · KPay"], ["PayPay", "PayPay"], ["Bank", "Bank"]] as const;
export const EMS_SERVICE_PLATFORM = "EMS service";

/**
 * EMS service: a customer brings THEIR OWN parcel/phone and we only send it by EMS.
 * Not our stock. Saved as a receipt with one line "EMS service" (the charge) + a shipment (carrier EMS) so it is
 * in Sales History, Shipments and the cash count. Required: EMS number and charge. Customer details are optional.
 */
export function EmsServiceButton({ className = "h-12" }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" className={className} onClick={() => setOpen(true)}><Plane />EMS service</Button>
      {open && <EmsServiceDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function EmsServiceDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { shopId, shopName } = useCurrentShop();
  const [tracking, setTracking] = useState("");
  const [charge, setCharge] = useState("");
  const [method, setMethod] = useState<string>("Cash");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [contents, setContents] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ receipt_no: string; total: number } | null>(null);
  const [key] = useState(() => crypto.randomUUID());

  const number = cleanTracking(tracking).replace(/-/g, "");
  const amount = Number(charge);
  // credit card / PayPay: the customer pays 5% more
  const surcharged = isSurcharged(method.startsWith("Card:") ? "Card" : method);
  const payAmount = surcharged && amount > 0 ? withSurcharge(amount) : amount;
  const numberOk = /^[A-Z0-9]{8,40}$/.test(number);
  const looksEms = /^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number);

  async function save() {
    setError("");
    if (!shopId) return setError("Pick your shop at the top of the page first.");
    if (!me?.staff_code) return setError("Your account has no staff code. Ask the owner.");
    if (number && !numberOk) return setError("Check the EMS number (letters and numbers only) — or leave it empty and add it later.");
    if (!Number.isSafeInteger(amount) || amount <= 0) return setError("Enter the EMS charge (¥).");
    setBusy(true);
    try {
      const { data: r, error: e } = await db.rpc("complete_pos_sale", {
        _shop: shopId, _staff_code: me.staff_code,
        _items: [{ id: crypto.randomUUID(), kind: "custom", name: "EMS service", price: amount, quantity: 1, discount: 0 }],
        _discount: 0, _payments: withFees([method.startsWith("Card:") ? { method: "Card", card: method.slice(5), amount: payAmount } : { method, amount: payAmount }]),
        _customer: null, _customer_name: name.trim(), _customer_phone: phone.trim(), _key: key,
        _channel: "online",
        _shipping: { platform: EMS_SERVICE_PLATFORM, cod: false, fee: 0, carrier: "EMS", tracking_number: number || null, recipient_name: name.trim(), recipient_phone: phone.trim(), postal_code: "", address: address.trim() },
      });
      if (e) throw new Error(/Custom items are turned off/.test(e.message) ? "Custom items are turned off for this shop. Ask the owner to turn them on (Settings)." : e.message);
      const note = ["EMS service (customer's own parcel)", contents.trim() && `Contents: ${contents.trim()}`].filter(Boolean).join(" · ").slice(0, 500);
      await db.rpc("set_receipt_note", { _receipt_id: r.id, _note: note });
      setDone({ receipt_no: r.receipt_no, total: r.total });
      await Promise.all(["sales-list", "shipments", "register", "dashboard", "receipts"].map((k) => qc.invalidateQueries({ queryKey: [k] })));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Not saved");
    } finally { setBusy(false); }
  }

  const dirty = Boolean(tracking || charge || name || phone || address || contents);
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy && (done || !dirty || window.confirm("Close without saving this EMS?"))) onClose(); }}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto">
        <DialogTitle className="flex items-center gap-2"><Plane className="size-5 text-primary" />EMS service</DialogTitle>
        {done ? (
          <div className="space-y-3">
            <p className="rounded-lg bg-emerald-50 p-3 font-semibold text-emerald-800">✓ Saved {done.receipt_no} · {yen(done.total)} · EMS {number}</p>
            <p className="text-sm text-muted-foreground">It is in Sales History and on Shipments (live tracking).</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline"><Link to="/shipments" onClick={onClose}>Open Shipments</Link></Button>
              <Button onClick={onClose}>Done</Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">A customer's own parcel or phone that we only send by EMS (not our stock). Shop: <strong className="text-foreground">{shopName}</strong></p>

            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2"><span className="text-sm font-semibold">1 · EMS number <span className="font-normal text-muted-foreground">(optional — add it later in Sales History when you have it)</span></span>
                <CameraScan label="Scan" title="Scan the EMS barcode" onScan={(c) => setTracking(cleanTracking(c).replace(/-/g, ""))} />
              </div>
              <Input aria-label="EMS number" className={`h-12 font-mono text-lg uppercase tracking-wider ${number && !numberOk ? "border-destructive" : looksEms ? "border-emerald-600" : ""}`} placeholder="EA123456789JP" maxLength={40} value={tracking} onChange={(e) => setTracking(e.target.value)} />
              {number && !looksEms && numberOk && <p className="text-xs text-amber-700">Usually 2 letters + 9 digits + JP — check it, but you can save.</p>}
            </div>

            <div className="space-y-1">
              <span className="text-sm font-semibold">2 · EMS charge <span className="text-destructive">*</span></span>
              <Input aria-label="EMS charge" inputMode="numeric" className="h-12 text-right text-2xl" placeholder="¥" value={charge} onChange={(e) => setCharge(e.target.value.replace(/\D/g, "").slice(0, 7))} />
              <div className="flex flex-wrap gap-1.5">
                {METHODS.map(([v, label]) => <Button key={v} type="button" size="sm" variant={method === v ? "default" : "outline"} onClick={() => setMethod(v)}>{label}</Button>)}
              </div>
              {surcharged && amount > 0 && <p className="text-sm">+5% card/PayPay fee {yen(payAmount - amount)} · customer pays <strong>{yen(payAmount)}</strong></p>}
            </div>

            <details className="rounded-lg border px-3 py-2">
              <summary className="cursor-pointer text-sm text-muted-foreground">Customer details (optional)</summary>
              <div className="mt-2 space-y-2">
                <Input aria-label="Customer name" placeholder="Customer name" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
                <Input aria-label="Customer phone" type="tel" placeholder="Phone" maxLength={50} value={phone} onChange={(e) => setPhone(e.target.value)} />
                <Input aria-label="Send to (address)" placeholder="Send to: country, city, address" maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
                <Input aria-label="Contents" placeholder="Contents, e.g. iPhone 12 + charger (IMEI …)" maxLength={300} value={contents} onChange={(e) => setContents(e.target.value)} />
              </div>
            </details>

            {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
            <div className="sticky bottom-0 flex justify-end gap-2 bg-background pt-2">
              <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button disabled={busy || (Boolean(number) && !numberOk) || !(amount > 0)} onClick={() => void save()}>{busy ? "Saving…" : `Save EMS${amount > 0 ? ` · ${yen(payAmount)}` : ""}`}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
