-- Speed (2026-12-18, applied live): row security rules checked "who is logged in / is owner / my shop" again for EVERY row.
-- Wrapped in (SELECT …) Postgres runs each check once per query. Same rules, same meaning
-- (checked: staff still see only their shop's sales and no costs/audit log; owner sees everything).
ALTER POLICY "read own or manager devices" ON public.attendance_devices USING (((staff_id = (SELECT auth.uid() AS uid)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role))));
ALTER POLICY "read own or manager attendance" ON public.attendance_events USING (((staff_id = (SELECT auth.uid() AS uid)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role))));
ALTER POLICY "read own or manager points" ON public.attendance_points USING (((staff_id = (SELECT auth.uid() AS uid)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role))));
ALTER POLICY "owner reads audit log" ON public.audit_log USING ((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)));
ALTER POLICY "own shop held orders" ON public.held_sales USING ((pos_shop_access(shop_id) AND ((created_by = (SELECT auth.uid() AS uid)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role)))));
ALTER POLICY "owner read costs" ON public.product_costs USING ((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)));
ALTER POLICY "read returns" ON public.product_returns USING (((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role)) OR works_at_shop(shop_id)));
ALTER POLICY "read own, same shop or owner profiles" ON public.profiles USING (((id = (SELECT auth.uid() AS uid)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR ((shop_id IS NOT NULL) AND (shop_id = (SELECT my_shop_id())))));
ALTER POLICY "owners read invoices" ON public.purchase_invoices USING (((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role))));
ALTER POLICY "read receipts own shop or owner" ON public.receipts USING (((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (((SELECT has_role((SELECT auth.uid() AS uid), 'staff'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role))) AND (shop_id = (SELECT my_shop_id())))));
ALTER POLICY "owner inserts sale sources" ON public.sale_sources WITH CHECK ((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)));
ALTER POLICY "owner updates sale sources" ON public.sale_sources USING ((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role))) WITH CHECK ((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)));
ALTER POLICY "read sale sources" ON public.sale_sources USING ((active OR (SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role))));
ALTER POLICY "read sales own shop or owner" ON public.sales USING (((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (((SELECT has_role((SELECT auth.uid() AS uid), 'staff'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role))) AND (shop_id = (SELECT my_shop_id())))));
ALTER POLICY "signed in supplier details" ON public.suppliers USING (((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'manager'::app_role)) OR (SELECT has_role((SELECT auth.uid() AS uid), 'staff'::app_role))));
ALTER POLICY "read transfers own shop or owner" ON public.transfers USING (((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)) OR (from_shop_id = (SELECT my_shop_id())) OR (to_shop_id = (SELECT my_shop_id()))));
ALTER POLICY "owner read all roles" ON public.user_roles USING ((SELECT has_role((SELECT auth.uid() AS uid), 'owner'::app_role)));
ALTER POLICY "read own roles" ON public.user_roles USING ((user_id = (SELECT auth.uid() AS uid)));
