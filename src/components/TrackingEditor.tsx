import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CARRIERS, EMS_NUMBER, guessCarrier, rememberCarrier, trackingUrl } from "@/lib/product-extras";

export function TrackButton({ carrier, number }: { carrier: string | null; number: string | null }) {
  const url = trackingUrl(carrier, number);
  if (!url) return null;
  return <Button asChild size="sm" variant="outline"><a href={url} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" />Track</a></Button>;
}

/** Carrier + tracking number inputs (controlled). EMS = Japan Post international (any country, chosen in New Sale). */
export function TrackingFields({ carrier, number, onCarrier, onNumber, noEms }: { carrier: string; number: string; onCarrier: (v: string) => void; onNumber: (v: string) => void; noEms?: boolean }) {
  const ems = carrier === "EMS";
  const n = number.replace(/\s/g, "").toUpperCase();
  const [auto, setAuto] = useState(false);
  // staff only type the number: the carrier is picked from it (they can still change it)
  useEffect(() => {
    if (n.length < 10) { if (auto && carrier) { onCarrier(""); setAuto(false); } return; }
    if (carrier && !auto) return;
    let g = guessCarrier(n);
    if (noEms && g === "EMS") g = "Japan Post";
    if (g !== carrier) onCarrier(g);
    setAuto(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [n]);
  const pick = (c: string) => { setAuto(false); rememberCarrier(c); onCarrier(c); };
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <select aria-label="Carrier" className="field" value={carrier} onChange={(e) => pick(e.target.value)}>
          <option value="">No shipping</option>
          {CARRIERS.filter((c) => !noEms || c !== "EMS").map((c) => <option key={c} value={c}>{c === "EMS" ? "EMS (international)" : c === "Japan Post" ? "JP Post (日本郵便)" : c}</option>)}
        </select>
        <Input aria-label="Tracking number" placeholder={ems ? "EMS number e.g. EA123456789JP" : "Tracking number"} value={number} maxLength={40}
          className={ems ? "font-mono uppercase" : undefined} onChange={(e) => onNumber(ems ? e.target.value.toUpperCase().replace(/\s/g, "") : e.target.value)} />
      </div>
      {auto && carrier && <p className="text-xs text-muted-foreground">Carrier picked from the number{carrier === "Other" ? " (Track finds it automatically)" : ""} — change it above if it is wrong.</p>}
      {ems && n && !EMS_NUMBER.test(n) && <p className="text-xs font-semibold text-amber-700">An EMS number is usually 2 letters, 9 digits, then JP (e.g. EA123456789JP). Check the label — you can still save.</p>}
      {ems && !n && <p className="text-xs text-muted-foreground">Type the number on the EMS label (e.g. EA123456789JP).</p>}
    </div>
  );
}

export function TrackingEditor({ productId, carrier, number }: { productId: string; carrier: string | null; number: string | null }) {
  const qc = useQueryClient();
  const [c, setC] = useState(carrier ?? "");
  const [n, setN] = useState(number ?? "");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setMsg(null);
    const { error } = await supabase.rpc("set_product_tracking", { _product_id: productId, _carrier: c, _tracking_number: n });
    setBusy(false);
    if (error) return setMsg({ ok: false, text: error.message });
    setMsg({ ok: true, text: "Shipping saved" });
    ["product", "stock", "dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  }
  return (
    <div className="space-y-2">
      <TrackingFields carrier={c} number={n} onCarrier={setC} onNumber={setN} />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save shipping"}</Button>
        <TrackButton carrier={carrier} number={number} />
        {msg && <span className={`text-sm font-semibold ${msg.ok ? "text-primary" : "text-destructive"}`}>{msg.text}</span>}
      </div>
    </div>
  );
}
