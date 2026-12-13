import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { db } from "@/lib/catalog";
import { normalizeScan } from "@/lib/imei-scan";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CameraScan } from "@/components/CameraScan";
import { sourceLabel, type SaleSource, type SourceChoice, type TradeIn } from "@/lib/sale-sources";

/**
 * Payment screen: "どこで知りましたか？ / How did the customer find us?" (required), 詳細 for "other",
 * and the iPhone 18 trade-in campaign with the trade-in phone (scan with a USB scanner or the camera, or type).
 */
export function SaleSourceFields({
  sources,
  value,
  onChange,
}: {
  sources: SaleSource[];
  value: SourceChoice;
  onChange: (v: SourceChoice) => void;
}) {
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ notFound?: boolean; text: string } | null>(null);
  const [hits, setHits] = useState<TradeIn[]>([]);

  async function find(raw: string) {
    const c = normalizeScan(raw) || raw.trim();
    if (!c) return;
    setMsg({ text: "Searching…" });
    setHits([]);
    const { data, error } = await db.rpc("lookup_product", { _code: c });
    if (error) return setMsg({ text: error.message });
    const list = (data ?? []) as TradeIn[];
    if (list.length === 1) {
      setMsg(null);
      setCode("");
      onChange({ ...value, tradeIn: list[0]! });
      return;
    }
    setHits(list);
    setMsg(
      list.length
        ? { text: "Pick the trade-in phone" }
        : { notFound: true, text: `${c}: 先に下取り端末を登録してください` },
    );
  }

  return (
    <div className="space-y-3 rounded-xl border bg-card p-4">
      <label className="block space-y-1">
        <span className="text-sm font-semibold">
          どこで知りましたか？ / How did the customer find us?{" "}
          <span className="text-destructive">*</span>
        </span>
        <select
          aria-label="How did the customer find us"
          className={`field h-12 w-full ${value.code ? "" : "border-amber-500"}`}
          value={value.code}
          onChange={(e) => onChange({ ...value, code: e.target.value })}
        >
          <option value="">— 選んでください / Choose —</option>
          {sources.map((s) => (
            <option key={s.code} value={s.code}>
              {sourceLabel(s)}
            </option>
          ))}
        </select>
      </label>

      {value.code === "other" && (
        <label className="block space-y-1">
          <span className="text-sm font-semibold">
            詳細 / Details <span className="text-destructive">*</span>
          </span>
          <Input
            aria-label="Source details"
            maxLength={200}
            placeholder="e.g. YouTube video, flyer at the station…"
            value={value.note}
            onChange={(e) => onChange({ ...value, note: e.target.value })}
          />
        </label>
      )}

      <label className="flex items-center gap-2 text-sm font-semibold">
        <input
          type="checkbox"
          className="size-5"
          checked={value.upgrade18}
          onChange={(e) => {
            onChange({
              ...value,
              upgrade18: e.target.checked,
              tradeIn: e.target.checked ? value.tradeIn : null,
            });
            setMsg(null);
            setHits([]);
          }}
        />
        iPhone 18 下取りキャンペーン
      </label>

      {value.upgrade18 && (
        <div className="space-y-2 border-l-4 border-primary/40 pl-3">
          <span className="block text-sm font-medium">
            下取り端末 / Trade-in phone (IMEI or product code){" "}
            <span className="text-destructive">*</span>
          </span>
          {value.tradeIn ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-emerald-600 bg-emerald-50 p-2 text-sm dark:bg-emerald-950">
              <span className="min-w-0 flex-1">
                ✓ {value.tradeIn.model} · IMEI {value.tradeIn.imei}
                {value.tradeIn.product_code ? ` · ${value.tradeIn.product_code}` : ""}
                {value.tradeIn.shop ? ` · ${value.tradeIn.shop}` : ""}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => onChange({ ...value, tradeIn: null })}
              >
                Change
              </Button>
            </div>
          ) : (
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void find(code);
              }}
            >
              <Input
                aria-label="Trade-in IMEI"
                className="h-12 flex-1 font-mono"
                inputMode="numeric"
                placeholder="Scan or type the IMEI"
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                  const n = normalizeScan(e.target.value);
                  if (/^\d{15}$/.test(n)) void find(n);
                }}
              />
              <Button type="submit" variant="outline" className="h-12">
                Find
              </Button>
              <CameraScan
                label="Scan"
                title="Scan the trade-in phone's IMEI"
                onScan={(c) => {
                  void find(c);
                }}
              />
            </form>
          )}
          {msg && (
            <p
              className={`text-sm ${msg.notFound ? "font-semibold text-destructive" : "text-muted-foreground"}`}
            >
              {msg.text}
              {msg.notFound && (
                <>
                  {" "}
                  —{" "}
                  <Link to="/add" target="_blank" className="underline">
                    Add Product を開く →
                  </Link>{" "}
                  (opens a new tab; add the phone there, then press Find here again)
                </>
              )}
            </p>
          )}
          {hits.length > 1 && !value.tradeIn && (
            <ul className="rounded-md border text-sm">
              {hits.map((h) => (
                <li key={h.id}>
                  <button
                    type="button"
                    className="w-full p-2 text-left hover:bg-muted"
                    onClick={() => {
                      onChange({ ...value, tradeIn: h });
                      setHits([]);
                      setMsg(null);
                      setCode("");
                    }}
                  >
                    {h.product_code} · {h.model} · IMEI {h.imei} · {h.status.replace("_", " ")}
                    {h.shop ? ` · ${h.shop}` : ""}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
