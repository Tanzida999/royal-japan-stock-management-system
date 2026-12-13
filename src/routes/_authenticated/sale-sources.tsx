import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { meQuery } from "@/lib/app";
import { pageMeta } from "@/lib/metadata";
import { db } from "@/lib/catalog";
import { allSaleSourcesQuery, type SaleSource } from "@/lib/sale-sources";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export const Route = createFileRoute("/_authenticated/sale-sources")({
  head: () =>
    pageMeta(
      "Sources — Mobile Shop Manager",
      "How customers find us: the list staff pick from when they finish a sale.",
    ),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.role !== "owner") throw redirect({ to: "/home" });
  },
  component: SaleSources,
});

/** Owner: add, rename, reorder and turn off sources. Sources are never deleted (old sales keep their source). */
function SaleSources() {
  const qc = useQueryClient();
  const { data: list = [], error, isLoading } = useQuery(allSaleSourcesQuery);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Record<string, { label_en: string; label_ja: string }>>({});
  const [add, setAdd] = useState({ code: "", label_en: "", label_ja: "" });

  async function run(fn: string, args: Record<string, unknown>, ok: string) {
    setMsg(null);
    setBusy(true);
    const { error: e } = await db.rpc(fn, args);
    setBusy(false);
    if (e) {
      setMsg({ ok: false, text: e.message });
      return false;
    }
    await qc.invalidateQueries({ queryKey: ["sale-sources"] });
    setMsg({ ok: true, text: ok });
    return true;
  }
  const save = (s: SaleSource, patch: Partial<SaleSource>, ok: string) => {
    const v = { ...s, ...patch };
    return run(
      "save_sale_source",
      {
        _id: s.id,
        _code: s.code,
        _label_en: v.label_en,
        _label_ja: v.label_ja,
        _active: v.active,
        _sort_order: v.sort_order,
      },
      ok,
    );
  };
  async function move(i: number, d: -1 | 1) {
    const ids = list.map((s) => s.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await run("reorder_sale_sources", { _ids: ids }, "Order saved");
  }

  if (isLoading) return <p className="text-muted-foreground">Loading…</p>;
  if (error)
    return (
      <p className="text-destructive">
        Sources are not set up yet: the database update 20261213090000_sale_sources.sql must be
        applied first. ({error.message})
      </p>
    );

  return (
    <section className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Sources · どこで知りましたか？</h1>
        <p className="text-sm text-muted-foreground">
          Staff pick one of the active sources when they finish a sale. Turn a source off to hide
          it; old sales keep it. Sources can't be deleted.
        </p>
      </div>
      {msg && (
        <p role="status" className={msg.ok ? "text-emerald-700" : "text-destructive"}>
          {msg.text}
        </p>
      )}

      <div className="overflow-x-auto rounded-xl border">
        <table className="w-full text-sm">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="p-2">Order</th>
              <th className="p-2">Japanese</th>
              <th className="p-2">English</th>
              <th className="p-2">Code</th>
              <th className="p-2">Status</th>
              <th className="p-2" />
            </tr>
          </thead>
          <tbody>
            {list.map((s, i) => {
              const e = edit[s.id];
              return (
                <tr key={s.id} className={`border-t ${s.active ? "" : "text-muted-foreground"}`}>
                  <td className="p-2 whitespace-nowrap">
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Move ${s.label_en} up`}
                      disabled={busy || i === 0}
                      onClick={() => void move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={`Move ${s.label_en} down`}
                      disabled={busy || i === list.length - 1}
                      onClick={() => void move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                  </td>
                  <td className="p-2">
                    {e ? (
                      <Input
                        aria-label="Japanese name"
                        value={e.label_ja}
                        maxLength={80}
                        onChange={(x) =>
                          setEdit({ ...edit, [s.id]: { ...e, label_ja: x.target.value } })
                        }
                      />
                    ) : (
                      s.label_ja
                    )}
                  </td>
                  <td className="p-2">
                    {e ? (
                      <Input
                        aria-label="English name"
                        value={e.label_en}
                        maxLength={80}
                        onChange={(x) =>
                          setEdit({ ...edit, [s.id]: { ...e, label_en: x.target.value } })
                        }
                      />
                    ) : (
                      s.label_en
                    )}
                  </td>
                  <td className="p-2 font-mono text-xs">{s.code}</td>
                  <td className="p-2">{s.active ? "Active" : "Off"}</td>
                  <td className="p-2 whitespace-nowrap text-right">
                    {e ? (
                      <>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={async () => {
                            if (await save(s, e, `Renamed ${s.code}`)) {
                              const n = { ...edit };
                              delete n[s.id];
                              setEdit(n);
                            }
                          }}
                        >
                          Save
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const n = { ...edit };
                            delete n[s.id];
                            setEdit(n);
                          }}
                        >
                          Cancel
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            setEdit({
                              ...edit,
                              [s.id]: { label_en: s.label_en, label_ja: s.label_ja },
                            })
                          }
                        >
                          Rename
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() =>
                            void save(
                              s,
                              { active: !s.active },
                              s.active ? `${s.label_en} turned off` : `${s.label_en} turned on`,
                            )
                          }
                        >
                          {s.active ? "Turn off" : "Turn on"}
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <form
        className="space-y-2 rounded-xl border p-4"
        onSubmit={async (ev) => {
          ev.preventDefault();
          if (
            await run(
              "save_sale_source",
              {
                _id: null,
                _code: add.code,
                _label_en: add.label_en,
                _label_ja: add.label_ja,
                _active: true,
                _sort_order: null,
              },
              `Added ${add.label_en}`,
            )
          )
            setAdd({ code: "", label_en: "", label_ja: "" });
        }}
      >
        <h2 className="font-semibold">Add a source</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          <Input
            aria-label="New source Japanese name"
            placeholder="Japanese (e.g. YouTube)"
            value={add.label_ja}
            maxLength={80}
            onChange={(e) => setAdd({ ...add, label_ja: e.target.value })}
          />
          <Input
            aria-label="New source English name"
            placeholder="English (e.g. YouTube)"
            value={add.label_en}
            maxLength={80}
            onChange={(e) => setAdd({ ...add, label_en: e.target.value })}
          />
          <Input
            aria-label="New source code"
            placeholder="code (e.g. youtube)"
            value={add.code}
            maxLength={40}
            onChange={(e) =>
              setAdd({ ...add, code: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })
            }
          />
        </div>
        <p className="text-xs text-muted-foreground">
          The code is saved on each sale and can't be changed later; use lowercase letters, numbers
          and _.
        </p>
        <Button
          type="submit"
          disabled={busy || !add.code || !add.label_en.trim() || !add.label_ja.trim()}
        >
          Add source
        </Button>
      </form>
    </section>
  );
}
