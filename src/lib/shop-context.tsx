import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient, queryOptions } from "@tanstack/react-query";
import { meQuery, shopsQuery } from "./app";
import { supabase } from "@/integrations/supabase/client";
import { db } from "./catalog";

type ShopContextValue = {
  shopId: string; setShopId: (id: string) => void | Promise<void>; shopName: string; isOwner: boolean;
  /** staff/managers: shops they may switch between (home first); empty for the owner */
  myShops: string[]; switching: boolean; switchError: string;
};
const ShopContext = createContext<ShopContextValue | null>(null);
export function ShopProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: shops = [] } = useQuery(shopsQuery);
  const [selected, setSelected] = useState("");
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState("");
  useEffect(() => { setSelected(localStorage.getItem(`current-shop:${me?.id ?? ""}`) ?? ""); }, [me?.id]);
  const isOwner = me?.role === "owner";
  // staff: the shop saved on their account (set_active_shop) — the database uses the same shop for every check
  const shopId = isOwner ? (shops.some(s => s.id === selected) ? selected : "") : me?.shop_id ?? "";
  const myShops = isOwner ? [] : me?.shop_ids ?? [];
  async function setShopId(id: string) {
    if (isOwner) {
      setSelected(id);
      localStorage.setItem(`current-shop:${me?.id ?? ""}`, id);
      return;
    }
    if (!id || id === shopId || !myShops.includes(id)) return;
    setSwitching(true); setSwitchError("");
    try {
      const { error } = await db.rpc("set_active_shop", { _shop: id });
      if (error) throw new Error(error.message);
      // every list (stock, sales, shipments …) belongs to the new shop now
      await qc.invalidateQueries();
    } catch (e) {
      setSwitchError(e instanceof Error ? e.message : "Could not switch shop");
    } finally { setSwitching(false); }
  }
  return <ShopContext.Provider value={{ shopId, setShopId, isOwner, myShops, switching, switchError, shopName: shops.find(s => s.id === shopId)?.name ?? (isOwner ? "All shops" : "No assigned shop") }}>{children}</ShopContext.Provider>;
}
export function useCurrentShop() {
  const value = useContext(ShopContext);
  if (!value) throw new Error("Current shop is unavailable");
  return value;
}
export const settingsQuery = queryOptions({
  queryKey: ["settings"],
  queryFn: async () => {
    const { data, error } = await supabase.from("app_settings").select("transit_limit_hours").eq("id", true).maybeSingle();
    if (error) throw error;
    return data?.transit_limit_hours ?? 24;
  },
});