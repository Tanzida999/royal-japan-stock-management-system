import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Fingerprint, LogIn, LogOut, MapPin } from "lucide-react";
import { meQuery, shopsQuery } from "@/lib/app";
import { db } from "@/lib/catalog";
import { pageMeta } from "@/lib/metadata";
import {
  fingerprintSupported, friendlyError, getPosition, jstTime, KIND_LABEL, myAttendanceQuery, registerFingerprint, savedCredential, verifyFingerprint,
  type AttEvent,
} from "@/lib/attendance";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/attendance")({
  head: () => pageMeta("Attendance — Mobile Shop Manager", "Clock in and out with GPS and fingerprint."),
  component: Attendance,
});

function Attendance() {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: shops = [] } = useQuery(shopsQuery);
  const { data: att, error: loadError, isLoading } = useQuery(myAttendanceQuery);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  const state = att?.state ?? "off";
  const devices = att?.devices ?? [];
  const thisPhone = savedCredential();
  // the fingerprint key was made on another phone/browser (or this browser's data was cleared)
  const otherPhone = devices.length > 0 && !devices.includes(thisPhone);
  const hasDevice = devices.length > 0;
  // iPhone + Chrome/Edge/Firefox saves the fingerprint key in Google Password Manager and asks for a Google PIN.
  // Safari uses Face ID / Touch ID directly. Laptops have no GPS, so their location can be hundreds of metres off.
  const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
  const iphoneNotSafari = /iPhone|iPad/.test(ua) && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
  const computer = typeof navigator !== "undefined" && !/Android|iPhone|iPad|Mobile/.test(ua) && !(navigator.maxTouchPoints > 1 && /Macintosh/.test(ua));
  const shopName = (id: string | null) => shops.find((s) => s.id === id)?.name ?? "";

  async function setup() {
    if (!me) return;
    setBusy("setup"); setError("");
    try { await registerFingerprint(me); await qc.invalidateQueries({ queryKey: ["my-attendance"] }); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(""); }
  }

  async function punch(kind: AttEvent["kind"]) {
    setBusy(kind); setError("");
    try {
      // fingerprint first (so the GPS reading is fresh), then location
      const credential = await verifyFingerprint(thisPhone && devices.includes(thisPhone) ? [thisPhone] : devices);
      const pos = await getPosition();
      const { data, error: e } = await db.rpc("attendance_punch", {
        _kind: kind, _lat: pos.coords.latitude, _lng: pos.coords.longitude, _accuracy: pos.coords.accuracy, _credential_id: credential, _reason: "",
      });
      if (e) throw new Error(e.message);
      qc.setQueryData(["my-attendance"], data);
      // clock-in also switches the app to that shop
      if (kind === "clock_in") await qc.invalidateQueries();
    } catch (e) {
      const m = friendlyError(e);
      setError(otherPhone && /cancel|timed out|NotAllowed/i.test(m)
        ? "No fingerprint key for this site on this phone. Your fingerprint was set up on another phone or browser. Use that phone, or ask the owner/manager to reset it (Attendance report → Fingerprint phones), then set it up again here."
        : m);
    }
    finally { setBusy(""); }
  }

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (loadError) return <p role="alert" className="text-destructive">{(loadError as Error).message}</p>;

  const badge = state === "off" ? "bg-muted-foreground" : "bg-emerald-600";
  const label = state === "off" ? "Not clocked in" : `At work${att?.shop_id ? ` · ${shopName(att.shop_id)}` : ""}`;

  return (
    <div className="mx-auto max-w-lg space-y-5">
      <h1 className="text-2xl font-bold">Attendance</h1>

      <div className="flex items-center gap-3 rounded-xl border bg-card p-4">
        <span className={`size-4 shrink-0 rounded-full ${badge}`} aria-hidden />
        <div className="mr-auto">
          <div className="text-lg font-semibold">{label}</div>
          {att?.since && state !== "off" && <div className="text-sm text-muted-foreground">since {jstTime(att.since)}</div>}
        </div>
        <div className="text-right text-sm text-muted-foreground">{me?.name}</div>
      </div>

      {iphoneNotSafari && (
        <p role="alert" className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
          <strong>Please open this page in Safari.</strong> On iPhone, Chrome asks for a Google Password Manager PIN. In Safari it uses Face ID. Copy the address, open Safari, log in, and use Attendance there.
        </p>
      )}
      {computer && (
        <p className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
          <strong>Use your own phone for attendance.</strong> A computer has no GPS, so its location can be hundreds of metres wrong and clock-in may fail.
        </p>
      )}
      {!fingerprintSupported() ? (
        <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">This browser can't use fingerprint / Face ID. Open the app in Chrome (Android) or Safari (iPhone) on your own phone.</p>
      ) : !hasDevice ? (
        <div className="space-y-3 rounded-xl border border-primary/40 bg-primary/5 p-4">
          <p className="font-semibold">First time: set up fingerprint on your phone</p>
          <p className="text-sm text-muted-foreground">Do this on your own phone. Your fingerprint / Face ID stays on the phone — the app only checks that it is you.</p>
          <Button className="h-14 w-full text-base" disabled={busy !== ""} onClick={() => void setup()}><Fingerprint /> {busy === "setup" ? "Waiting for fingerprint…" : "Set up fingerprint"}</Button>
        </div>
      ) : (
        <div className="space-y-3">
          {att?.day_shop_id && (
            <p className="flex items-start gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm"><MapPin className="mt-0.5 size-4 shrink-0" />
              <span>Today you work at <strong>{shopName(att.day_shop_id)}</strong>. {state === "off" ? "Clock in again only at this shop (one shop per day)." : "Clock out at this shop."}</span>
            </p>
          )}
          {state === "off" && (
            <Button className="h-20 w-full text-xl" disabled={busy !== ""} onClick={() => void punch("clock_in")}><LogIn className="size-6" /> {busy === "clock_in" ? "Checking…" : "Clock in"}</Button>
          )}
          {state !== "off" && (
            <>
              <Button variant="destructive" className="h-20 w-full text-xl" disabled={busy !== ""} onClick={() => void punch("clock_out")}><LogOut className="size-6" /> {busy === "clock_out" ? "Checking…" : "Clock out"}</Button>
              <p className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3 text-sm"><MapPin className="mt-0.5 size-4 shrink-0" /> While you are clocked in, the app saves your location about every 2 minutes whenever it is open (any page).</p>
            </>
          )}
          {otherPhone && (
            <p className="rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
              Your fingerprint is set up on <strong>another phone or browser</strong>. If your phone says "no passkey / no key for this site", use the phone you set it up on (same browser), or ask the owner/manager to reset it in <strong>Attendance report → Fingerprint phones</strong>, then press "Set up fingerprint" here.
            </p>
          )}
        </div>
      )}

      {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">{error}</p>}

      <div className="space-y-2">
        <h2 className="font-semibold">Today</h2>
        {(att?.today ?? []).length === 0 ? <p className="text-sm text-muted-foreground">Nothing yet today.</p> : (
          <ul className="divide-y rounded-lg border">
            {att!.today.map((e, i) => (
              <li key={i} className="flex items-center gap-3 p-3 text-sm">
                <span className="w-14 font-mono">{jstTime(e.at)}</span>
                <span className="mr-auto font-medium">{KIND_LABEL[e.kind]}{e.reason ? ` · ${e.reason}` : ""}{e.manual ? " (added by manager)" : ""}</span>
                {e.in_fence === false && <span className="text-xs text-amber-600">{e.distance_m} m from shop</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="text-xs text-muted-foreground">Your location is recorded only while you are clocked in and the app is open. The owner and managers can see your hours and time outside the shop.</p>
    </div>
  );
}
