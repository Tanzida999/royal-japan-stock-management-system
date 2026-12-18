import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { db, SHIPMENT_STATUSES } from "@/lib/catalog";
import { TrackingFields } from "@/components/TrackingEditor";
import { CameraScan } from "@/components/CameraScan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cleanTracking } from "@/lib/product-extras";

export type ShipmentEdit = { id: string; receipt_no: string; status: string; carrier: string | null; tracking_number: string | null; note: string | null };

/** Tracking number + delivery status of an online/COD sale. Used on Shipments and in Sales History. */
export function UpdateShipment({ shipment, onClose, onSaved }: { shipment: ShipmentEdit; onClose: () => void; onSaved?: (msg: string) => void }) {
  const qc = useQueryClient();
  const [status, setStatus] = useState(shipment.status);
  const [carrier, setCarrier] = useState(shipment.carrier ?? "");
  const [tracking, setTracking] = useState(shipment.tracking_number ?? "");
  const [note, setNote] = useState(shipment.note ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const clean = tracking.toUpperCase().replace(/\s/g, "");
  const dirty = clean !== (shipment.tracking_number ?? "") || status !== shipment.status || carrier !== (shipment.carrier ?? "") || note !== (shipment.note ?? "");

  function onNumber(raw: string) {
    const v = cleanTracking(raw);
    setTracking(v);
    // a number on a parcel that was still "Preparing" means it has been handed over
    if (status === "preparing" && v.replace(/\D/g, "").length >= 10) setStatus("shipped");
  }
  async function save() {
    if (clean && !carrier) return setError("Pick the carrier (JP Post, Yamato, Sagawa…)");
    setBusy(true); setError("");
    const { error } = await db.rpc("update_shipment", { _id: shipment.id, _status: status, _carrier: carrier || null, _tracking_number: clean, _note: note });
    setBusy(false);
    if (error) return setError(/valid tracking/.test(error.message) ? "Check the tracking number (letters, numbers and - only)" : error.message);
    await qc.invalidateQueries({ queryKey: ["shipments"] });
    onSaved?.(`Saved ${shipment.receipt_no}: ${clean || "no tracking number"} · ${SHIPMENT_STATUSES.find((x) => x.value === status)?.label ?? status}`);
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy && (!dirty || window.confirm("Close without saving the tracking number?"))) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>Shipment {shipment.receipt_no}</DialogTitle>
        <div className="space-y-1 text-sm">
          <div className="flex items-center justify-between gap-2"><span className="font-semibold">Tracking number</span>
            <CameraScan label="Scan" title="Scan the barcode on the label" onScan={(c) => onNumber(c)} />
          </div>
          <TrackingFields carrier={carrier} number={tracking} onCarrier={setCarrier} onNumber={onNumber} />
        </div>
        <label className="space-y-1 text-sm">Status
          <select className="field" aria-label="Shipment status" value={status} onChange={(e) => setStatus(e.target.value)}>
            {SHIPMENT_STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </label>
        <Input aria-label="Note" placeholder="Note (optional)" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
        <div className="sticky bottom-0 flex justify-end gap-2 bg-background pt-2">
          <Button variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
          <Button disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
