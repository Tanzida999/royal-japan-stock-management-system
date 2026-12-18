import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { MapPin } from "lucide-react";
import { db } from "@/lib/catalog";
import { myAttendanceQuery } from "@/lib/attendance";

const EVERY_MS = 120_000;

/**
 * While the signed-in person is clocked in, any open page of the app saves the phone's location about every 2 minutes.
 * The server decides inside / outside the shop. Nothing is sent when clocked out, and browsers stop it while the phone
 * is locked or the app is closed (that time shows as "not tracked" in the report).
 */
export function AttendanceTracker() {
  const { data } = useQuery(myAttendanceQuery);
  const onDuty = Boolean(data && data.state !== "off");
  const last = useRef(0);

  useEffect(() => {
    if (!onDuty || typeof navigator === "undefined" || !navigator.geolocation) return;
    const send = (pos: GeolocationPosition) => {
      if (Date.now() - last.current < EVERY_MS - 5_000) return;
      last.current = Date.now();
      void db.rpc("attendance_track", { _lat: pos.coords.latitude, _lng: pos.coords.longitude, _accuracy: pos.coords.accuracy });
    };
    // One reading every 2 minutes while the app is visible. A constant high-accuracy watchPosition kept the GPS on
    // all day, which heated phones and slowed the app (2026-12-18); the report only needs a point every 2 minutes.
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      navigator.geolocation.getCurrentPosition(send, () => undefined, { enableHighAccuracy: true, maximumAge: 60_000, timeout: 30_000 });
    };
    ask();
    const timer = window.setInterval(ask, EVERY_MS);
    const onVis = () => { if (document.visibilityState === "visible") ask(); };
    document.addEventListener("visibilitychange", onVis);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", onVis); };
  }, [onDuty]);

  if (!onDuty) return null;
  return (
    <span className="hidden items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-800 sm:inline-flex" title="You are clocked in. Your location is saved while the app is open.">
      <MapPin className="size-3" aria-hidden="true" /> At work
    </span>
  );
}
