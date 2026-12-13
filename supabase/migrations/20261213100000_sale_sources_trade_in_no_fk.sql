-- Fix (applied live 2026-12-13): the second foreign key from sales/receipts to products
-- (trade_in_product_id) made PostgREST embeds like sales?select=...,products(...) ambiguous
-- (HTTP 300 PGRST201), so Sales History showed no sales. Keep the column; complete_pos_sale_tracked
-- already checks that the trade-in phone exists. The app now also names the relationship
-- (products!sales_product_id_fkey) so a cached 300 response is not reused.
alter table public.sales drop constraint if exists sales_trade_in_product_id_fkey;
alter table public.receipts drop constraint if exists receipts_trade_in_product_id_fkey;
notify pgrst, 'reload schema';
