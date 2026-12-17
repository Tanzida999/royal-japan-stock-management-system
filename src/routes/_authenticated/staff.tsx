import { pageMeta } from "@/lib/metadata";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { db } from "@/lib/catalog";
import { meQuery, shopsQuery } from "@/lib/app";
import { inviteStaff, resendInvite, sendStaffReset, setStaffDisabled, setStaffPassword, updateStaff } from "@/lib/staff.functions";
import { normalizeStaffCode, STAFF_CODE_RE } from "@/lib/accounts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Barcode } from "@/components/Barcode";

export const Route = createFileRoute("/_authenticated/staff")({
  head: () => pageMeta("Staff — Mobile Shop Manager", "Invite and manage shop staff and print barcode ID cards."),
  beforeLoad: async ({ context }) => {
    const me = await context.queryClient.ensureQueryData(meQuery);
    if (me?.role !== "owner") throw redirect({ to: "/sell" });
  },
  component: StaffPage,
});

type Role = "owner" | "manager" | "staff";
type StaffRow = { id: string; name: string; email: string | null; staff_code: string; shop_id: string | null; disabled: boolean; role: Role | "—"; employment_type?: string; extra_shops: string[] };

function StaffPage() {
  const qc = useQueryClient();
  const invite = useServerFn(inviteStaff);
  const resend = useServerFn(resendInvite);
  const reset = useServerFn(sendStaffReset);
  const update = useServerFn(updateStaff);
  const disable = useServerFn(setStaffDisabled);
  const setPassword = useServerFn(setStaffPassword);
  const [pwFor, setPwFor] = useState<{ id: string; name: string } | null>(null);
  const [tempPw, setTempPw] = useState("");
  const [pwMsg, setPwMsg] = useState("");
  const { data: me } = useQuery(meQuery);
  const { data: shops = [] } = useQuery(shopsQuery);
  const shopName = (id: string | null) => shops.find((s) => s.id === id)?.name ?? "—";
  const { data: staff = [] } = useQuery({
    queryKey: ["staff"],
    queryFn: async (): Promise<StaffRow[]> => {
      const [p, r, t, ss] = await Promise.all([
        supabase.from("profiles").select("id, name, email, staff_code, shop_id, disabled").order("staff_code"),
        supabase.from("user_roles").select("user_id, role"),
        db.rpc("staff_names"),
        db.from("staff_shops").select("staff_id, shop_id"),
      ]);
      // shops each person may switch to (besides the home shop)
      const extra = new Map<string, string[]>();
      for (const x of (ss.data ?? []) as { staff_id: string; shop_id: string }[]) extra.set(x.staff_id, [...(extra.get(x.staff_id) ?? []), x.shop_id]);
      const types = new Map(((t.data ?? []) as { id: string; employment_type?: string }[]).map((x) => [x.id, x.employment_type ?? "full_time"]));
      if (p.error) throw p.error;
      const roles = new Map<string, string[]>();
      for (const x of r.data ?? []) roles.set(x.user_id, [...(roles.get(x.user_id) ?? []), x.role]);
      return p.data.map((x) => {
        const rs = roles.get(x.id) ?? [];
        return { ...x, extra_shops: (extra.get(x.id) ?? []).filter((id) => id !== x.shop_id), employment_type: types.get(x.id) ?? "full_time", role: rs.includes("owner") ? "owner" : rs.includes("manager") ? "manager" : rs.includes("staff") ? "staff" : "—" };
      });
    },
  });

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [newType, setNewType] = useState("full_time");
  const [role, setRole] = useState<Role>("staff");
  const [shopId, setShopId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [card, setCard] = useState<StaffRow | null>(null);
  const [find, setFind] = useState("");
  const fq = find.trim().toLowerCase();
  const shown = !fq ? staff : staff.filter((s) => [s.name, s.staff_code, s.email, s.role, s.employment_type === "part_time" ? "part time" : "full time", shopName(s.shop_id), ...s.extra_shops.map(shopName)].join(" ").toLowerCase().includes(fq));
  type Edit = { id: string; name: string; email: string; staff_code: string; shop_id: string; role: Role; employment_type: string; extra_shops: string[] };
  const [edit, setEdit] = useState<Edit | null>(null);
  const [editOrig, setEditOrig] = useState<Edit | null>(null);
  const [editMsg, setEditMsg] = useState("");
  function openEdit(s: StaffRow) {
    const e: Edit = { id: s.id, name: s.name, email: s.email ?? "", staff_code: s.staff_code, shop_id: s.shop_id ?? shops[0]?.id ?? "", role: s.role === "—" ? "staff" : s.role, employment_type: s.employment_type ?? "full_time", extra_shops: s.extra_shops };
    setEdit(e); setEditOrig(e); setEditMsg("");
  }
  async function saveEdit(ev: React.FormEvent) {
    ev.preventDefault();
    if (!edit || !editOrig) return;
    const code = normalizeStaffCode(edit.staff_code);
    if (!edit.name.trim()) return setEditMsg("Name is required");
    if (!/^\S+@\S+\.\S+$/.test(edit.email.trim())) return setEditMsg("Enter a valid email");
    if (!STAFF_CODE_RE.test(code)) return setEditMsg("Staff code: 3–20 letters, numbers or -");
    if (staff.some((x) => x.id !== edit.id && x.staff_code === code)) return setEditMsg("That staff code is already used");
    if (edit.email.trim().toLowerCase() !== editOrig.email.toLowerCase() && !confirm(`Change the sign-in email to ${edit.email.trim()}? From now on ${edit.name.trim()} signs in with the new email (same password).`)) return;
    setEditMsg(""); setBusy(true);
    try {
      await update({ data: { id: edit.id, shop_id: edit.shop_id, role: edit.role, name: edit.name.trim(), email: edit.email.trim(), staff_code: code } });
      if (edit.employment_type !== editOrig.employment_type) {
        const { error } = await db.rpc("set_employment_type", { _staff_id: edit.id, _type: edit.employment_type });
        if (error) throw error;
      }
      // shops they can switch between (home shop is always included by the database)
      const extras = edit.extra_shops.filter((id) => id !== edit.shop_id);
      if ([...extras].sort().join() !== editOrig.extra_shops.filter((id) => id !== edit.shop_id).sort().join() || edit.shop_id !== editOrig.shop_id) {
        const { error } = await db.rpc("set_staff_shops", { _staff: edit.id, _shops: extras });
        if (error) throw error;
      }
      setNotice(`Saved ${edit.name.trim()}${code !== editOrig.staff_code ? ". The staff code changed, so print a new ID card." : ""}`);
      setEdit(null); setEditOrig(null);
      qc.invalidateQueries({ queryKey: ["staff"] }); qc.invalidateQueries({ queryKey: ["staff-types"] }); qc.invalidateQueries({ queryKey: ["me"] });
    } catch (err) { setEditMsg(err instanceof Error ? err.message : "Could not save"); }
    finally { setBusy(false); }
  }
  const nextCode = `STF-${String(staff.length + 1).padStart(3, "0")}`;

  async function run(label: string, fn: () => Promise<unknown>) {
    setError(""); setNotice(""); setBusy(true);
    try { await fn(); setNotice(label); qc.invalidateQueries({ queryKey: ["staff"] }); }
    catch (err) { setError(err instanceof Error ? err.message : "Something went wrong"); }
    finally { setBusy(false); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const staffCode = normalizeStaffCode(code || nextCode);
    if (!name.trim()) return setError("Name is required");
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a valid email");
    if (!shopId) return setError("Pick a shop");
    if (!STAFF_CODE_RE.test(staffCode)) return setError("Staff code: 3–20 letters, numbers or -");
    if (staff.some((s) => s.staff_code === staffCode)) return setError("That staff code is already used");
    await run(`Invite sent to ${email.trim()}`, async () => {
      const s = await invite({ data: { name, email, role, shop_id: shopId, staff_code: staffCode } });
      if (newType !== "full_time") await db.rpc("set_employment_type", { _staff_id: s.id, _type: newType });
      setName(""); setEmail(""); setCode(""); setNewType("full_time");
      setCard({ ...s, email, disabled: false, employment_type: newType, extra_shops: [] });
    });
  }

  if (card) {
    return (
      <div className="space-y-4">
        {notice && <p className="no-print text-sm font-semibold text-primary">{notice}</p>}
        <div className="print-area staff-card inline-block space-y-2 rounded-xl border bg-card p-4 text-card-foreground">
          <div className="text-xs uppercase tracking-wide text-muted-foreground">Staff ID</div>
          <div className="text-xl font-bold">{card.name}</div>
          <div className="text-sm">{card.role} · {shopName(card.shop_id)}</div>
          <Barcode value={card.staff_code} height={50} />
        </div>
        <div className="no-print flex gap-2">
          <Button onClick={() => window.print()}>Print ID card</Button>
          <Button variant="outline" onClick={() => { setCard(null); setNotice(""); }}>Back to staff</Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold">Staff</h1>
      <form onSubmit={submit} className="space-y-4 border-b pb-6">
        <h2 className="text-lg font-semibold">Invite staff</h2>
        <p className="text-sm text-muted-foreground">They get an email link to set their own password.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <F label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} /></F>
          <F label="Email"><Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></F>
          <F label="Shop">
            <select className="field" value={shopId} onChange={(e) => setShopId(e.target.value)}>
              <option value="">Select shop</option>
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </F>
          <F label="Role">
            <select className="field" value={role} onChange={(e) => setRole(e.target.value as Role)}>
              <option value="staff">staff</option>
              <option value="manager">manager</option>
              <option value="owner">owner</option>
            </select>
          </F>
          <F label="Staff code"><Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder={nextCode} maxLength={20} className="font-mono" /></F>
          <F label="Type">
            <select className="field" value={newType} onChange={(e) => setNewType(e.target.value)}>
              <option value="full_time">Full time</option>
              <option value="part_time">Part time</option>
            </select>
          </F>
        </div>
        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
        {notice && <p className="text-sm font-semibold text-primary">{notice}</p>}
        <Button type="submit" disabled={busy}>{busy ? "Sending…" : "Invite staff"}</Button>
      </form>

      {pwFor && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true">
        <form className="w-full max-w-md space-y-3 rounded-xl border-2 border-primary/30 bg-card p-5 shadow-xl" onSubmit={async (e) => {
          e.preventDefault(); const t = pwFor; setPwMsg(""); setBusy(true);
          try { await setPassword({ data: { id: t.id, password: tempPw } }); setPwFor(null); setTempPw(""); setNotice(`Password set for ${t.name}. Tell them in person; they can change it in My account.`); window.scrollTo({ top: 0, behavior: "smooth" }); }
          catch (err) { setPwMsg(err instanceof Error ? err.message : "Could not set the password"); }
          finally { setBusy(false); }
        }}>
          <p className="font-semibold">Set a temporary password for {pwFor.name}</p>
          <p className="text-sm text-muted-foreground">Use this when the reset email does not work. Give the password to them in person (not in a group chat); they sign in with their email and this password, then change it in My account.</p>
          <div className="flex flex-wrap gap-2">
            <Input autoFocus className="w-full" type="text" autoComplete="off" minLength={8} maxLength={72} placeholder="At least 8 characters" value={tempPw} onChange={(e) => { setTempPw(e.target.value); setPwMsg(""); }} />
            <Button type="submit" disabled={busy || tempPw.length < 8}>Set password</Button>
            <Button type="button" variant="ghost" onClick={() => { setPwFor(null); setTempPw(""); setPwMsg(""); }}>Cancel</Button>
          </div>
          {tempPw.length > 0 && tempPw.length < 8 && <p className="text-xs text-muted-foreground">{8 - tempPw.length} more character{8 - tempPw.length > 1 ? "s" : ""} needed</p>}
          {pwMsg && <p role="alert" className="text-sm font-semibold text-destructive">{pwMsg}</p>}
        </form>
        </div>
      )}
      {edit && editOrig && (
        <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={`Edit ${editOrig.name}`}>
          <form onSubmit={saveEdit} className="w-full max-w-lg space-y-4 rounded-xl border-2 border-primary/30 bg-card p-5 shadow-xl">
            <div className="flex items-start justify-between gap-2">
              <p className="text-lg font-semibold">Edit {editOrig.name}</p>
              <span className="font-mono text-xs text-muted-foreground">{editOrig.staff_code}</span>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <F label="Name"><Input autoFocus value={edit.name} maxLength={100} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></F>
              <F label="Sign-in email"><Input type="email" value={edit.email} onChange={(e) => setEdit({ ...edit, email: e.target.value })} /></F>
              <F label="Staff code"><Input className="font-mono" value={edit.staff_code} maxLength={20} onChange={(e) => setEdit({ ...edit, staff_code: e.target.value.toUpperCase() })} /></F>
              <F label="Home shop">
                <select className="field" value={edit.shop_id} onChange={(e) => setEdit({ ...edit, shop_id: e.target.value })}>
                  {shops.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </F>
              <F label="Role">
                <select className="field" value={edit.role} disabled={edit.id === me?.id} onChange={(e) => setEdit({ ...edit, role: e.target.value as Role })}>
                  <option value="staff">staff</option><option value="manager">manager</option><option value="owner">owner</option>
                </select>
              </F>
              <F label="Type">
                <select className="field" value={edit.employment_type} onChange={(e) => setEdit({ ...edit, employment_type: e.target.value })}>
                  <option value="full_time">Full time</option><option value="part_time">Part time</option>
                </select>
              </F>
            </div>
            {edit.role !== "owner" && (
              <fieldset className="space-y-2 rounded-lg border p-3">
                <legend className="px-1 text-sm font-semibold">Also works at (can switch shop)</legend>
                <div className="flex flex-wrap gap-2">
                  {shops.filter((x) => x.id !== edit.shop_id).map((x) => {
                    const on = edit.extra_shops.includes(x.id);
                    return (
                      <label key={x.id} className={`flex cursor-pointer items-center gap-2 rounded-full border px-3 py-1.5 text-sm ${on ? "border-primary bg-primary/10 font-semibold" : ""}`}>
                        <input type="checkbox" checked={on} onChange={(e) => setEdit({ ...edit, extra_shops: e.target.checked ? [...edit.extra_shops, x.id] : edit.extra_shops.filter((id) => id !== x.id) })} />
                        {x.name}
                      </label>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground">They switch with the shop name at the top of the app. Clocking in also switches them to that shop. One shop per day for attendance.</p>
              </fieldset>
            )}
            {edit.email.trim().toLowerCase() !== editOrig.email.toLowerCase() && <p className="text-xs text-muted-foreground">They will sign in with the new email. Their password stays the same.</p>}
            {normalizeStaffCode(edit.staff_code) !== editOrig.staff_code && <p className="text-xs text-muted-foreground">A new staff code means their old ID card barcode stops working. Print a new card after saving.</p>}
            <p className="text-xs text-muted-foreground">Old receipts keep the name and code they were printed with.</p>
            {editMsg && <p role="alert" className="text-sm font-semibold text-destructive">{editMsg}</p>}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save changes"}</Button>
              <Button type="button" variant="ghost" onClick={() => { setEdit(null); setEditOrig(null); }}>Cancel</Button>
            </div>
          </form>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-full sm:w-72" placeholder="Search name, staff code, email, shop…" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Search staff" />
        {find && <span className="text-sm text-muted-foreground">{shown.length} of {staff.length}</span>}
      </div>
      <div className="overflow-x-auto rounded-xl border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-muted text-left">
            <tr><th className="p-2">Code</th><th className="p-2">Name</th><th className="p-2">Role</th><th className="p-2">Type</th><th className="p-2">Shop</th><th className="p-2">Status</th><th className="p-2"></th></tr>
          </thead>
          <tbody>
            {shown.length === 0 && <tr><td className="p-4 text-muted-foreground" colSpan={7}>No staff match "{find}".</td></tr>}
            {shown.map((s) => (
              <tr key={s.id} className={`border-t ${s.disabled ? "opacity-60" : ""}`}>
                <td className="p-2 font-mono">{s.staff_code}</td>
                <td className="p-2">{s.name}<div className="text-xs text-muted-foreground">{s.email}</div></td>
                <td className="p-2">{s.role}</td><td className="p-2"><TypeSelect s={s} /></td><td className="p-2">{shopName(s.shop_id)}{s.extra_shops.length > 0 && <span className="block text-xs text-muted-foreground">+ {s.extra_shops.map(shopName).join(", ")}</span>}</td>
                <td className="p-2">{s.disabled ? <span className="font-semibold text-destructive">Disabled</span> : "Active"}</td>
                <td className="p-2">
                  <div className="flex flex-wrap gap-1">
                    {(
                      <>
                        <Button size="sm" onClick={() => openEdit(s)}>✎ Edit</Button>
                        <Button size="sm" variant="outline" onClick={() => setCard(s)}>ID card</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(`Invite re-sent to ${s.email ?? s.name}`, () => resend({ data: { id: s.id } }))}>Resend invite</Button>
                        <Button size="sm" variant="outline" disabled={busy} onClick={() => run(`Reset email sent to ${s.email ?? s.name}. Only the newest email's link works, for 1 hour.`, () => reset({ data: { id: s.id } }))}>Send reset</Button>
                        {s.id !== me?.id && !s.disabled && <Button size="sm" variant="outline" disabled={busy} onClick={() => { setPwFor({ id: s.id, name: s.name }); setTempPw(""); }}>Set password</Button>}
                        {s.id !== me?.id && (
                          <Button size="sm" variant={s.disabled ? "default" : "destructive"} disabled={busy}
                            onClick={() => { if (s.disabled || confirm(`Disable ${s.name}? They will be signed out and cannot log in.`)) run(s.disabled ? `${s.name} enabled` : `${s.name} disabled`, () => disable({ data: { id: s.id, disabled: !s.disabled } })); }}>
                            {s.disabled ? "Enable" : "Disable"}
                          </Button>
                        )}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function F({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="space-y-1"><Label>{label}</Label>{children}</div>;
}

/** Full time / part time, saved straight away (owner only). */
function TypeSelect({ s }: { s: StaffRow }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div>
      <select className="field w-32" disabled={busy} value={s.employment_type ?? "full_time"} aria-label={`Full or part time for ${s.name}`}
        onChange={async (e) => {
          setBusy(true); setErr("");
          const { error } = await db.rpc("set_employment_type", { _staff_id: s.id, _type: e.target.value });
          setBusy(false);
          if (error) setErr(/set_employment_type/.test(error.message) ? "Database update needed" : error.message);
          await qc.invalidateQueries({ queryKey: ["staff"] });
          await qc.invalidateQueries({ queryKey: ["staff-types"] });
        }}>
        <option value="full_time">Full time</option>
        <option value="part_time">Part time</option>
      </select>
      {err && <div className="text-xs text-destructive">{err}</div>}
    </div>
  );
}
