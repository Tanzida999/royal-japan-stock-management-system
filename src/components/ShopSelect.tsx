import { useQuery } from "@tanstack/react-query";
import { shopsQuery } from "@/lib/app";
import { useCurrentShop } from "@/lib/shop-context";
export function ShopSelect({ className = "field w-full sm:w-56" }: { className?: string }) {
  const { shopId, setShopId, isOwner, shopName, myShops, switching, switchError } = useCurrentShop();
  const { data: shops = [] } = useQuery(shopsQuery);
  if (!isOwner) {
    // staff who work in more than one shop switch here (only the shops the owner assigned)
    if (myShops.length < 2) return <span className="text-sm font-semibold">{shopName}</span>;
    return (
      <span className="inline-flex min-w-0 flex-col">
        <select aria-label="Switch shop" title="Switch shop" className={className} value={shopId} disabled={switching}
          onChange={e => { const s = shops.find(x => x.id === e.target.value); if (s && window.confirm(`Switch to ${s.name}? Sales, stock and shipments will be for ${s.name}.`)) void setShopId(s.id); }}>
          {myShops.map(id => <option key={id} value={id}>{shops.find(s => s.id === id)?.name ?? "…"}</option>)}
        </select>
        {switchError && <span role="alert" className="max-w-64 text-xs font-semibold text-destructive">{switchError}</span>}
      </span>
    );
  }
  return <select aria-label="Current shop" className={className} value={shopId} onChange={e => void setShopId(e.target.value)}><option value="">All shops</option>{shops.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select>;
}
