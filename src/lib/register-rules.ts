export type RegisterLine = { id: string; kind: 'phone' | 'accessory' | 'custom'; name: string; price: number; quantity: number; discount: number; added: string; stock: number; detail?: string; imei?: string; carrier?: string | null; tracking?: string | null; /** shop's selling price when added; staff may raise the price but not go below it (discount button instead) */ list?: number };
/** card = which card terminal (SMBC / KPay) for method Card; saved inside receipts.payment_breakdown. */
export type Tender = { method: 'Cash' | 'Card' | 'PayPay' | 'Bank' | 'COD'; amount: number; card?: string };
/**
 * Owner rule (2026-12-18): credit card and PayPay (barcode/QR) payments pay 5% extra on the part paid that way.
 * A Card/PayPay amount INCLUDES its fee: ¥10,000 of goods by card → amount ¥10,500, fee ¥500.
 * complete_pos_sale checks each `fee` with the same formula and adds one receipt line "Credit card / PayPay fee (5%)".
 */
export const SURCHARGE_PERCENT = 5;
export const SURCHARGE_LABEL = 'Credit card / PayPay fee (5%)';
export function isSurcharged(method: string) { return method === 'Card' || method === 'PayPay'; }
/** goods amount → what the customer pays by card/PayPay for it */
export function withSurcharge(base: number) { return base + Math.round(base * SURCHARGE_PERCENT / 100); }
/** fee part inside an amount paid by card/PayPay (inverse of withSurcharge) */
export function surchargeIn(amount: number) { return amount - Math.round(amount * 100 / (100 + SURCHARGE_PERCENT)); }
export function surchargeTotal(payments: Tender[]) { return payments.reduce((s, p) => s + (isSurcharged(p.method) ? surchargeIn(p.amount) : 0), 0); }
/** goods part of a payment (amount without its fee) */
export function goodsPart(p: Tender) { return isSurcharged(p.method) ? p.amount - surchargeIn(p.amount) : p.amount; }
/** payments as sent to complete_pos_sale: Card/PayPay rows carry their fee */
export function withFees<T extends { method: string; amount: number }>(payments: T[]) { return payments.map((p) => (isSurcharged(p.method) ? { ...p, fee: surchargeIn(p.amount) } : p)); }
export function inclusiveTax(total: number) { return Math.floor(total * 10 / 110); }
export function discountAmount(base: number, value: number, percent: boolean) {
  if (!Number.isFinite(value) || value < 0 || (percent && value > 100)) throw new Error('Invalid discount');
  const amount = percent ? Math.floor(base * value / 100) : value;
  if (!Number.isSafeInteger(amount) || amount > base) throw new Error('Discount exceeds item amount');
  return amount;
}
/** Staff (not owner/manager) may only raise a phone/accessory price; lowering is done with a discount. */
export function staffPriceFloor(line: RegisterLine) { return line.kind === 'custom' ? 0 : line.list ?? line.price; }
export function registerTotals(lines: RegisterLine[], orderDiscount: number, privileged = true, staffLimit = 0) {
  let subtotal = 0, lineDiscount = 0, count = 0;
  for (const line of lines) {
    if (!Number.isSafeInteger(line.quantity) || line.quantity < 1 || (line.kind === 'phone' && line.quantity !== 1) || (line.kind === 'accessory' && line.quantity > line.stock)) throw new Error('Quantity exceeds available stock');
    if (!Number.isSafeInteger(line.price) || line.price < 0) throw new Error('Enter a valid price');
    const base = line.quantity * line.price;
    discountAmount(base, line.discount, false);
    subtotal += base; lineDiscount += line.discount; count += line.quantity;
  }
  discountAmount(subtotal - lineDiscount, orderDiscount, false);
  const discount = lineDiscount + orderDiscount;
  if (!privileged && discount > Math.floor(subtotal * staffLimit / 100)) throw new Error(`Staff discount limit is ${staffLimit}%`);
  const total = subtotal - discount;
  return { subtotal, discount, total, tax: inclusiveTax(total), count };
}
export function tenderTotals(total: number, payments: Tender[]) {
  if (!payments.length || new Set(payments.map(p => p.method)).size !== payments.length || payments.some(p => !Number.isSafeInteger(p.amount) || p.amount < 0)) throw new Error('Enter valid payment amounts');
  const received = payments.reduce((a, p) => a + p.amount, 0);
  const noncash = payments.filter(p => p.method !== 'Cash').reduce((a, p) => a + p.amount, 0);
  if (received < total) throw new Error('Amount received must cover the total');
  if (noncash > total) throw new Error('Change can only be returned from cash');
  return { received, change: received - total };
}