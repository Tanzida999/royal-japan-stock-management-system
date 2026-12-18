import { createFileRoute, Link, Outlet, redirect, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { meQuery } from "@/lib/app";
import { logEvent, shouldEndSession } from "@/lib/audit";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ArrowUp, Boxes, ChevronDown, House, Menu, PackagePlus, Smartphone, ShoppingCart, X } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ShopSelect } from "@/components/ShopSelect";
import { AttendanceTracker } from "@/components/AttendanceTracker";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/auth" });
    if (shouldEndSession()) {
      await supabase.auth.signOut();
      throw redirect({ to: "/auth" });
    }
  },
  component: Layout,
});

function Layout() {
  const { data: me } = useQuery(meQuery);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: s => s.location.pathname });
  const [menuOpen, setMenuOpen] = useState(false);
  // phones: the menu bar stays on screen; after scrolling down the top row (logo, shop, account) folds away
  // so only the tabs remain, and a "Top" button appears (long lists like Sales History had no way out at the bottom)
  // Only two yes/no values are kept, and React re-draws only when one of them flips — storing the scroll position itself
  // re-drew the whole page on every frame while scrolling, which made phones lag (2026-12-18).
  // fold at 140 px, unfold only near the top again (40 px) so short pages don't flicker
  const [folded, setFolded] = useState(false);
  const [showTop, setShowTop] = useState(false);
  useEffect(() => {
    let raf = 0;
    const read = () => {
      raf = 0;
      const y = window.scrollY;
      setFolded((f) => (f ? y > 40 : y > 140));
      setShowTop(y > 600);
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(read); };
    read();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => { window.removeEventListener("scroll", onScroll); if (raf) cancelAnimationFrame(raf); };
  }, []);
  const compact = folded && !menuOpen;

  useEffect(() => { setMenuOpen(false); }, [pathname]);
  // phones show tables as cards: give every cell the name of its column (read by styles.css).
  // Only rows without labels are touched, and only when rows are added — re-scanning every table on any text change
  // (e.g. a clock or a live total) made long lists slow on phones.
  useEffect(() => {
    const main = document.querySelector("main");
    if (!main || !window.matchMedia("(max-width: 639px)").matches) return;
    let raf = 0;
    const label = () => {
      raf = 0;
      main.querySelectorAll("table:not(.keep-table)").forEach((t) => {
        const rows = t.querySelectorAll("tbody tr:not([data-labelled])");
        if (!rows.length) return;
        const heads = [...t.querySelectorAll("thead th")].map((th) => (th.textContent ?? "").trim());
        rows.forEach((tr) => {
          let i = 0;
          for (const td of [...tr.children]) {
            const span = Number(td.getAttribute("colspan") || 1);
            const l = span > 1 ? "" : heads[i] ?? "";
            if (td.getAttribute("data-label") !== l) td.setAttribute("data-label", l);
            i += span;
          }
          tr.setAttribute("data-labelled", "");
        });
      });
    };
    label();
    const mo = new MutationObserver((list) => {
      // a row whose cells changed gets its labels again
      for (const m of list) if (m.target instanceof HTMLTableRowElement) m.target.removeAttribute("data-labelled");
      if (!raf) raf = requestAnimationFrame(label);
    });
    mo.observe(main, { childList: true, subtree: true });
    return () => { mo.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, []);

  useEffect(() => {
    if (!me?.disabled) return;
    (async () => {
      await qc.cancelQueries();
      qc.clear();
      await supabase.auth.signOut();
      navigate({ to: "/auth", replace: true });
    })();
  }, [me?.disabled, qc, navigate]);

  async function signOut() {
    await logEvent("logout", "auth", me?.id ?? "");
    await qc.cancelQueries();
    qc.clear();
    await supabase.auth.signOut();
    navigate({ to: "/auth", replace: true });
  }

  const owner = me?.role === "owner";
  const priv = owner || Boolean(me?.manager);
  type NavLink = { to: string; label: string };
  // the menu in a few groups instead of one long row of links
  const groups: { label: string; items: NavLink[] }[] = [
    { label: "Sales", items: [
      { to: "/sales", label: "Sales History" }, { to: "/returns", label: "Returns & exchanges" }, { to: "/shipments", label: "Shipments" },
      { to: "/web-requests", label: "Website requests" }, { to: "/customers", label: "Customers" },
    ] },
    { label: "Stock", items: [
      { to: "/stock", label: "Stock" }, { to: "/add", label: "Add Product" }, { to: "/transfers", label: "Transfers" },
      { to: "/find", label: "Find in other shops" }, { to: "/double-entries", label: "Double entries" },
      ...(owner ? [{ to: "/stock-check", label: "Stock Check" }] : []), { to: "/suppliers", label: "Suppliers" },
    ] },
    { label: "Team", items: [
      { to: "/attendance", label: "Attendance" }, ...(priv ? [{ to: "/attendance-report", label: "Attendance report" }] : []),
      ...(owner ? [{ to: "/staff", label: "Staff" }, { to: "/activity", label: "Activity" }] : []),
    ] },
    ...(priv ? [{ label: "Admin", items: [
      ...(owner ? [{ to: "/dashboard", label: "Dashboard" }] : []), { to: "/pos-settings", label: "Settings" }, { to: "/categories", label: "Categories" },
      { to: "/buyback-prices", label: "Buyback prices" }, ...(owner ? [{ to: "/shops", label: "Shops" }, { to: "/sale-sources", label: "Sources" }] : []),
    ] }] : []),
  ];
  const quick: NavLink[] = [{ to: "/home", label: "Home" }, { to: "/sell", label: "New Sale" }, { to: "/stock", label: "Stock" }, { to: "/add", label: "Add Product" }];
  const isActive = (to: string) => pathname === to || pathname.startsWith(`${to}/`);

  return (
    <div className="app-layout min-h-screen bg-background">
      <header className="no-print z-40 border-b bg-card max-sm:sticky max-sm:top-0 max-sm:shadow-sm">
        <div className={`app-container grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-3 sm:gap-4 ${compact ? "max-sm:hidden" : ""}`}>
          <div className="flex min-w-0 items-center gap-2 sm:gap-4">
            <Link to="/home" className="flex shrink-0 items-center gap-2 font-bold text-primary" aria-label="Royal Japan Home">
              <Smartphone className="size-6 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">Royal Japan</span>
            </Link>
            <div className="min-w-0 flex-1 sm:max-w-64">
              <ShopSelect className="field min-w-0 truncate" />
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 text-sm sm:gap-4">
            <AttendanceTracker />
            <Link to="/account" className="hidden min-w-0 max-w-48 hover:underline sm:block">
              <span className="block truncate font-medium">{me?.name}</span>
              <span className="block text-xs capitalize text-muted-foreground">{me?.manager ? "manager" : me?.role}</span>
            </Link>
            <Link to="/account" aria-label="My account" className="grid size-9 place-items-center rounded-full bg-primary/10 text-sm font-semibold text-primary sm:hidden">{(me?.name ?? "?").trim().charAt(0).toUpperCase()}</Link>
            <Button size="sm" variant="outline" className="hidden sm:inline-flex" onClick={signOut}>Logout</Button>
          </div>
        </div>
        <div className="border-t">
          <div className="app-container flex items-center gap-1 py-1.5">
            {/* phones: five big tabs */}
            <nav aria-label="Main navigation" className="grid flex-1 grid-cols-5 gap-1 sm:hidden">
              {([["/home", "Home", House], ["/sell", "Sale", ShoppingCart], ["/stock", "Stock", Boxes], ["/add", "Add", PackagePlus]] as const).map(([to, label, Icon]) => (
                <Link key={to} to={to} className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium ${isActive(to) ? "bg-primary text-primary-foreground" : to === "/sell" ? "text-primary" : "text-muted-foreground"}`}>
                  <Icon className="size-5" aria-hidden="true" />{label}
                </Link>
              ))}
              <button type="button" aria-expanded={menuOpen} aria-controls="app-navigation" onClick={() => setMenuOpen(!menuOpen)}
                className={`flex flex-col items-center gap-0.5 rounded-lg py-1.5 text-[11px] font-medium ${menuOpen ? "bg-muted text-foreground" : "text-muted-foreground"}`}>
                {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}More
              </button>
            </nav>
            <nav aria-label="Main navigation" className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto sm:flex">
              {quick.map((l) => (
                <Link key={l.to} to={l.to}
                  className={`flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm font-medium transition-colors ${l.to === "/sell"
                    ? (isActive(l.to) ? "bg-primary text-primary-foreground" : "bg-primary/10 text-primary hover:bg-primary/15")
                    : (isActive(l.to) ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground")}`}>
                  {l.to === "/sell" && <ShoppingCart className="size-4" aria-hidden="true" />}{l.label}
                </Link>
              ))}
              <span className="mx-1 hidden h-5 w-px shrink-0 bg-border lg:block" />
              {groups.map((g) => {
                const on = g.items.some((x) => isActive(x.to)) && !quick.some((q) => isActive(q.to));
                return (
                  <DropdownMenu key={g.label}>
                    <DropdownMenuTrigger className={`hidden h-9 shrink-0 items-center gap-1 rounded-lg px-3 text-sm font-medium outline-none lg:flex ${on ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground"}`}>
                      {g.label}<ChevronDown className="size-3.5 opacity-60" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="min-w-52">
                      {g.items.map((x) => (
                        <DropdownMenuItem key={x.to} asChild className={isActive(x.to) ? "bg-muted font-semibold" : ""}>
                          <Link to={x.to}>{x.label}</Link>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                );
              })}
            </nav>
            <Button variant="ghost" className="hidden h-9 shrink-0 sm:inline-flex lg:hidden" aria-label={menuOpen ? "Close menu" : "Open menu"} aria-expanded={menuOpen} aria-controls="app-navigation" onClick={() => setMenuOpen(!menuOpen)}>
              {menuOpen ? <X /> : <Menu />}<span>More</span>
            </Button>
          </div>
          {menuOpen && (
            <div id="app-navigation" className="app-container grid max-h-[70dvh] gap-4 overflow-y-auto overscroll-contain border-t py-3 sm:grid-cols-2 lg:hidden">
              {groups.map((g) => (
                <div key={g.label}>
                  <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{g.label}</p>
                  <div className="grid grid-cols-2 gap-1">
                    {g.items.map((x) => (
                      <Link key={x.to} to={x.to} className={`rounded-lg px-2 py-2 text-sm ${isActive(x.to) ? "bg-primary text-primary-foreground" : "hover:bg-muted"}`}>{x.label}</Link>
                    ))}
                  </div>
                </div>
              ))}
              <Button variant="outline" className="sm:hidden" onClick={signOut}>Logout</Button>
            </div>
          )}
        </div>
      </header>
      <main className="app-container min-w-0 py-4 sm:py-6">
        <Outlet />
      </main>
      {showTop && (
        <button type="button" aria-label="Back to top" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="no-print fixed bottom-[calc(env(safe-area-inset-bottom)+5.5rem)] left-3 z-30 flex items-center gap-1 rounded-full border bg-card px-4 py-2.5 text-sm font-semibold shadow-lg sm:hidden">
          <ArrowUp className="size-4" />Top
        </button>
      )}
    </div>
  );
}
