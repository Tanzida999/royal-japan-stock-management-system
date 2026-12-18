import { CARD_TYPES, payLabel } from '@/lib/pos';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Wallet, CreditCard, QrCode, Landmark, Users, Store, Truck, PackageCheck, Plane } from 'lucide-react';
import { cleanTracking, EMS_NUMBER, guessCarrier, rememberCarrier } from '@/lib/product-extras';
import { CameraScan } from '@/components/CameraScan';
import { SaleSourceFields } from '@/components/SaleSourceFields';
import { activeSaleSourcesQuery, emptySourceChoice, sourceIssue, sourcePayload, type SourceChoice } from '@/lib/sale-sources';

const CARRIER_CHIPS = [['Japan Post', 'JP Post 日本郵便'], ['Yamato', 'Yamato ヤマト'], ['Sagawa', 'Sagawa 佐川'], ['Other', 'Other']] as const;
import { readExchangeCredit, clearExchangeCredit } from '@/components/ReturnsRepairs';
import { useRegister } from '@/lib/register-store';
import { goodsPart, isSurcharged, registerTotals, SURCHARGE_PERCENT, surchargeIn, surchargeTotal, tenderTotals, withFees, withSurcharge, type Tender } from '@/lib/register-rules';
import { registerQuery } from '@/lib/register-data';
import { useCurrentShop } from '@/lib/shop-context';
import { meQuery, yen } from '@/lib/app';
import { db, PLATFORMS, COD_FEES } from '@/lib/catalog';
import { receiptView } from '@/lib/receipt';
import { pageMeta } from '@/lib/metadata';
import { RegisterShell, RegisterLabel } from '@/components/RegisterShell';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LoggedInStaff } from '@/components/LoggedInStaff';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';

const EMS_PLATFORM = 'EMS (international)';

export const Route = createFileRoute('/_authenticated/payment')({
  head: () => pageMeta('Payment — Royal Japan Register', 'Cash, card, PayPay, bank and COD payments for in-store and online sales.'),
  component: Payment,
});

type Method = Tender['method'];

function Payment() {
  const cart = useRegister();
  const { shopId } = useCurrentShop();
  const { data: me } = useQuery(meQuery);
  const { data } = useQuery(registerQuery(me?.id ?? '', shopId));
  const qc = useQueryClient();
  const navigate = useNavigate();

  const [payments, setPayments] = useState<Tender[]>([{ method: 'Cash', amount: 0 }]);
  const [staff, setStaff] = useState('');
  const [customer, setCustomer] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [customerOpen, setCustomerOpen] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // in-store / online
  const [channel, setChannel] = useState<'in_store' | 'online'>('in_store');
  const [platform, setPlatform] = useState('');
  const [cod, setCod] = useState(false);
  const [fee, setFee] = useState(0);
  const [carrier, setCarrier] = useState('');
  const [tracking, setTracking] = useState('');
  const [postal, setPostal] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [carrierManual, setCarrierManual] = useState(false);
  // how the customer found us (required once the sale_sources database update is applied)
  const { data: sources } = useQuery(activeSaleSourcesQuery);
  const [source, setSource] = useState<SourceChoice>(emptySourceChoice);
  // the carrier follows the tracking number unless staff picked one
  useEffect(() => {
    const n = tracking.replace(/[\s-]/g, '');
    if (channel !== 'online' || platform === EMS_PLATFORM || carrierManual) return;
    if (n.length < 10) { setCarrier(''); return; }
    setCarrier(guessCarrier(n));
  }, [tracking, channel, platform, carrierManual]);
  // 〒 postal code → address (Japan Post data, public)
  function onPostal(v: string) {
    setPostal(v);
    const z = v.replace(/[^0-9]/g, '');
    if (z.length !== 7) return;
    fetch(`https://jp-postal-code-api.ttskch.com/api/v1/${z}.json`).then((r) => r.ok ? r.json() : null).then((j: { addresses?: { ja?: { prefecture?: string; address1?: string; address2?: string } }[] } | null) => {
      const a = j?.addresses?.[0]?.ja;
      if (a) setAddress((cur) => cur.trim() ? cur : `${a.prefecture ?? ''}${a.address1 ?? ''}${a.address2 ?? ''}`);
    }).catch(() => { /* offline: type it */ });
  }

  const lines = cart.shop === shopId && cart.owner === me?.id ? cart.lines : [];
  const privileged = me?.role === 'owner' || Boolean(me?.manager);
  let totals = { subtotal: 0, discount: 0, total: 0, tax: 0, count: 0 };
  let issue = '';
  const online = channel === 'online';
  // EMS (any country): an online/post sale with carrier EMS and the EMS number from the label
  const ems = online && platform === EMS_PLATFORM;
  const shippingFee = online ? fee : 0;
  try {
    totals = registerTotals(lines, cart.discount, privileged, data?.settings?.staff_discount_percent ?? 0);
  } catch (e) { issue = e instanceof Error ? e.message : 'Invalid cart'; }
  // goods + shipping, before the card/PayPay fee
  const base = totals.total + shippingFee;
  // credit card / PayPay pay 5% more on the part paid that way (owner 2026-12-18; COD, cash and bank don't)
  const cardFee = online && cod ? 0 : surchargeTotal(payments);
  const grand = base + cardFee;
  // exchange: the returned phone's price was booked as a cash refund; the customer pays only the difference
  const [exchange, setExchange] = useState(() => readExchangeCredit());
  let tender = { received: 0, change: 0 };
  if (!issue) {
    try { tender = tenderTotals(grand, payments); } catch (e) { issue = e instanceof Error ? e.message : 'Invalid payment'; }
  }
  if (!issue && online && cod && !fee) issue = 'Pick the COD shipping fee';
  if (!issue && payments.some((p) => p.method === 'Card' && !p.card)) issue = 'Credit card: pick the card machine (SMBC or KPay)';
  const askSource = Boolean(sources?.available && sources.list.length);
  if (!issue && askSource) issue = sourceIssue(source, sources!.list, lines.filter((l) => l.kind === 'phone').map((l) => l.id)) ?? '';
  // EMS numbers are usually EA123456789JP, but receipts from other post offices / countries differ: only block clearly broken input
  if (!issue && ems && tracking.trim() && !/^[A-Z0-9-]{8,40}$/.test(tracking.replace(/\s/g, '').toUpperCase())) issue = 'Check the EMS number (letters and numbers only, from the EMS receipt)';

  const methods = [
    { name: 'Cash', label: 'Cash', icon: Wallet },
    { name: 'Card', label: 'Credit card', icon: CreditCard },
    { name: 'PayPay', label: 'PayPay', icon: QrCode },
    { name: 'Bank', label: 'Bank transfer', icon: Landmark },
    ...(online && cod ? [{ name: 'COD', label: 'COD (paid on delivery)', icon: PackageCheck }] : []),
  ] as { name: Method; label: string; icon: typeof Wallet }[];

  useEffect(() => {
    setStaff(me?.staff_code ?? '');
    setCustomer('');
    setPayments([{ method: 'Cash', amount: 0 }]);
  }, [me?.id, me?.staff_code, shopId]);

  // Online sale: fill tracking from a phone that already has one (entered in Add Product)
  useEffect(() => {
    if (!online || tracking) return;
    const withTracking = lines.find((l) => l.tracking);
    if (withTracking) {
      setCarrierManual(Boolean(withTracking.carrier)); setCarrier(withTracking.carrier ?? ''); setTracking(withTracking.tracking ?? '');
      // EMS number entered in Add Product → this is an EMS (international) sale
      if (withTracking.carrier === 'EMS') { setPlatform(EMS_PLATFORM); setCod(false); setFee(0); }
    }
  }, [online]); // eslint-disable-line react-hooks/exhaustive-deps

  // COD: the courier collects everything, so payment = COD for the full amount
  useEffect(() => {
    if (online && cod) setPayments([{ method: 'COD', amount: base }]);
    else setPayments((prev) => {
      const rest = prev.filter((p) => p.method !== 'COD');
      return rest.length ? rest : [{ method: 'Cash', amount: 0 }];
    });
  }, [online, cod, base]);

  function toggleMethod(m: Method) {
    setPayments((prev) => prev.some((p) => p.method === m)
      ? prev.filter((p) => p.method !== m)
      : [...prev, (() => { const rest = Math.max(0, base - prev.reduce((s, x) => s + goodsPart(x), 0)); return { method: m, amount: isSurcharged(m) ? withSurcharge(rest) : rest }; })()]);
  }

  async function pay() {
    if (busy || issue || !staff || !lines.length) return;
    setBusy(true);
    setError('');
    try {
      const shipping = online ? {
        platform, cod, fee,
        carrier: tracking.trim() ? (carrier || 'Other') : carrier, tracking_number: tracking,
        recipient_name: name || data?.customers.find((c) => c.id === customer)?.name || '',
        recipient_phone: phone, postal_code: postal, address,
      } : null;
      const args = {
        _shop: shopId, _staff_code: staff,
        _items: lines.map((l) => ({ id: l.id, kind: l.kind, name: l.name, price: l.price, quantity: l.quantity, discount: l.discount })),
        _discount: cart.discount, _payments: withFees(payments),
        _customer: customer || null, _customer_name: name, _customer_phone: phone, _key: cart.key,
      };
      const missing = (x: { code?: string; message: string } | null) => Boolean(x && (x.code === 'PGRST202' || /function .*complete_pos_sale/i.test(x.message)));
      let res = askSource
        // same checkout + how the customer found us, in one transaction (complete_pos_sale_tracked)
        ? await db.rpc('complete_pos_sale_tracked', { ...args, _channel: channel, _shipping: shipping, _source: sourcePayload(source) })
        : null;
      if (res && missing(res.error)) { console.warn('complete_pos_sale_tracked is not in the database yet: sale saved without the source'); res = null; }
      res ??= await db.rpc('complete_pos_sale', { ...args, _channel: channel, _shipping: shipping });
      let { data: r, error: e } = res;
      // Database not updated yet: in-store sales still work with the older checkout
      if (missing(e)) {
        if (online) throw new Error('Online sales need the latest database update. Ask the owner to run the new SQL in Supabase.');
        ({ data: r, error: e } = await db.rpc('complete_pos_sale', args));
      }
      if (e) throw e;
      const cleanNote = note.trim().slice(0, 500);
      if (cleanNote) {
        // Save the note on the receipt (needs the receipt-notes database update; the printed receipt shows it either way)
        const { error: ne } = await db.rpc('set_receipt_note', { _receipt_id: r.id, _note: cleanNote });
        if (ne) console.warn('Receipt note not saved:', ne.message);
        r.note = cleanNote;
      }
      setNote('');
      setSource(emptySourceChoice());
      if (useRegister.getState().shop === shopId && useRegister.getState().owner === me?.id) cart.completed(receiptView(r), r.share_token);
      await Promise.all(['register', 'stock', 'dashboard', 'sales-list', 'receipts', 'find-products', 'stock-check-products', 'shipments'].map((key) => qc.invalidateQueries({ queryKey: [key] })));
      if (exchange) { clearExchangeCredit(); setExchange(null); }
      await navigate({ to: '/completed' });
    } catch (e) {
      setError(e instanceof Error ? e.message : (e as { message?: string })?.message ?? 'Payment was not saved');
    } finally { setBusy(false); }
  }

  return (
    <RegisterShell
      title="Payment"
      actions={<>
        <Button asChild variant="outline"><Link to="/cart">Cancel</Link></Button>
        <Button variant="outline" onClick={() => setCustomerOpen(true)}><Users /><RegisterLabel en="Customer" /></Button>
      </>}
      footer={<Button className="h-16 w-full text-xl" disabled={busy || !!issue || !staff || !lines.length} onClick={() => void pay()}><RegisterLabel en={busy ? 'Saving…' : `Pay ${yen(grand)}`} /></Button>}
    >
      {!lines.length ? <p>No active order. <Link to="/sell" className="text-primary underline">New Sale</Link></p> : <>
        <div className="space-y-2 border-b py-5 text-center">
          <p className="text-sm text-muted-foreground">Subtotal {yen(totals.subtotal)} · Discount −{yen(totals.discount)}{shippingFee > 0 && ` · Shipping +${yen(shippingFee)}`}{cardFee > 0 && ` · Card/PayPay fee ${SURCHARGE_PERCENT}% +${yen(cardFee)}`}</p>
          <p className="text-5xl font-semibold">{yen(grand)}</p>
          <p className="text-sm text-muted-foreground">Incl. consumption tax {yen(Math.floor(grand * 10 / 110))} · 10%</p>
        </div>
        {exchange && (
          <div className="space-y-1 rounded-xl border-2 border-emerald-600/40 bg-emerald-50 p-3 text-sm dark:bg-emerald-950/30">
            <p className="font-semibold">Exchange · credit {yen(exchange.credit)} from {exchange.receipt}</p>
            <p>{grand >= exchange.credit ? <>Customer pays only <strong className="text-base">{yen(grand - exchange.credit)}</strong> more.</> : <>Give the customer <strong className="text-base">{yen(exchange.credit - grand)}</strong> back.</>} Record this sale as <strong>Cash {yen(grand)}</strong> — the credit was already booked as a cash refund, so the drawer stays right.</p>
            <button type="button" className="text-xs underline" onClick={() => { clearExchangeCredit(); setExchange(null); }}>Not an exchange — remove credit</button>
          </div>
        )}
        {customer && <p className="text-sm">Customer: {data?.customers.find((c) => c.id === customer)?.name}</p>}
        <LoggedInStaff me={me} value={staff} onChange={setStaff} />

        {/* Sale type */}
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          {([
            { key: 'in_store', on: channel === 'in_store', icon: Store, label: 'In store', sub: 'Customer is here', go: () => { setChannel('in_store'); setCod(false); } },
            { key: 'online', on: online && !ems, icon: Truck, label: 'Online / post', sub: 'Japan delivery', go: () => { setChannel('online'); if (ems) { setPlatform(''); setCarrier(''); setTracking(''); } } },
            { key: 'ems', on: ems, icon: Plane, label: 'EMS', sub: 'International', go: () => { setChannel('online'); setPlatform(EMS_PLATFORM); setCarrier('EMS'); setCod(false); setFee(0); if (carrier !== 'EMS') setTracking(''); } },
          ] as const).map((t) => (
            <button key={t.key} type="button" aria-pressed={t.on} onClick={t.go}
              className={`flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border-2 px-1 py-2 text-center transition-colors ${t.on ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border bg-background hover:border-primary/50'}`}>
              <t.icon className="size-6" />
              <span className="text-sm font-semibold leading-tight">{t.label}</span>
              <span className={`text-[11px] leading-tight ${t.on ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>{t.sub}</span>
            </button>
          ))}
        </div>

        {ems && (
          <div className="overflow-hidden rounded-xl border-2 border-primary/30">
            <div className="flex items-center gap-3 bg-primary/10 px-4 py-3">
              <span className="grid size-10 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"><Plane className="size-5" /></span>
              <div>
                <p className="font-semibold">EMS parcel (international)</p>
                <p className="text-xs text-muted-foreground">Any country · just type or scan the EMS number · tracked on the Shipments page</p>
                <p className="text-xs text-muted-foreground">Sending a <strong>customer's own parcel</strong> (not our stock)? Use <strong>✈ EMS service</strong> at the top of New Sale instead.</p>
              </div>
            </div>
            <div className="space-y-4 p-4">
              <div className="block space-y-1">
                <span className="flex items-center gap-2 text-sm font-semibold"><span className="grid size-5 place-items-center rounded-full bg-primary text-[11px] text-primary-foreground">1</span>EMS number <span className="font-normal text-muted-foreground">(scan or type it from the label — can be added later)</span></span>
                <div className="flex gap-2">
                <Input aria-label="EMS number" className={`h-12 flex-1 font-mono text-lg uppercase tracking-wider ${tracking && !EMS_NUMBER.test(tracking) ? 'border-amber-500' : tracking ? 'border-emerald-600' : ''}`} placeholder="EA123456789JP" maxLength={30} value={tracking}
                  onChange={(e) => setTracking(cleanTracking(e.target.value).replace(/-/g, ''))} />
                  <CameraScan label="Scan" title="Scan the EMS barcode" onScan={(c) => setTracking(cleanTracking(c).replace(/-/g, ''))} />
                </div>
                {tracking && !EMS_NUMBER.test(tracking) && <span className="block text-xs font-semibold text-amber-700">Usually 2 letters + 9 digits + JP (e.g. EA123456789JP) — check it, but you can still save</span>}
                {tracking && EMS_NUMBER.test(tracking) && <span className="block text-xs font-semibold text-emerald-700">✓ EMS number looks right</span>}
              </div>
              <details className="rounded-lg border px-3 py-2">
                <summary className="cursor-pointer text-sm text-muted-foreground">Recipient details (optional)</summary>
                <div className="mt-2 space-y-2">
                  <Input aria-label="Recipient name" className="h-12" placeholder="Recipient name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
                  <Input aria-label="Recipient phone" className="h-12" type="tel" placeholder="Phone (with country code)" value={phone} maxLength={50} onChange={(e) => setPhone(e.target.value)} />
                  <Input aria-label="Address" className="h-12" placeholder="Address (country, city)" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
                </div>
              </details>
              <p className="flex items-center gap-2 text-sm"><span className="grid size-5 place-items-center rounded-full bg-primary text-[11px] text-primary-foreground">2</span><span>Choose the payment below and tap <strong>Pay</strong>.</span></p>
            </div>
          </div>
        )}
        {online && !ems && (
          <div className="divide-y rounded-xl border bg-card">
            {/* 1. tracking number: everything else about the carrier is filled in from it */}
            <div className="space-y-2 p-4">
              <p className="text-sm font-semibold">Tracking number <span className="font-normal text-muted-foreground">— type or scan; can also be added later</span></p>
              <div className="flex gap-2">
                <Input aria-label="Tracking number" inputMode="text" className="h-12 flex-1 font-mono text-lg tracking-wide" placeholder="e.g. 1234-5678-9012" maxLength={40} value={tracking}
                  onChange={(e) => { setTracking(cleanTracking(e.target.value)); }} />
                <CameraScan label="Scan" title="Scan the tracking barcode" onScan={(c) => { setTracking(cleanTracking(c)); }} />
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {CARRIER_CHIPS.map(([v, label]) => (
                  <button key={v} type="button" aria-pressed={carrier === v} onClick={() => { setCarrierManual(true); setCarrier(v); rememberCarrier(v); }}
                    className={`rounded-full border px-3 py-1 text-sm ${carrier === v ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/60"}`}>{label}</button>
                ))}
                {tracking.trim() && carrier && !carrierManual && <span className="text-xs text-muted-foreground">picked from the number</span>}
              </div>
            </div>
            {/* 2. where it was sold */}
            <div className="space-y-2 p-4">
              <p className="text-sm font-semibold">Sold on</p>
              <div className="flex flex-wrap gap-1.5">
                {PLATFORMS.map((p) => (
                  <button key={p} type="button" aria-pressed={platform === p} onClick={() => setPlatform(platform === p ? "" : p)}
                    className={`rounded-full border px-3 py-1 text-sm ${platform === p ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/60"}`}>{p}</button>
                ))}
              </div>
            </div>
            {/* 3. how the customer pays */}
            <div className="space-y-2 p-4">
              <p className="text-sm font-semibold">Payment</p>
              <div className="grid grid-cols-2 gap-2">
                <Button type="button" variant={cod ? "default" : "outline"} className="h-11" onClick={() => { setCod(true); if (!fee) setFee(COD_FEES[0]!); }}>Cash on delivery (COD)</Button>
                <Button type="button" variant={!cod ? "default" : "outline"} className="h-11" onClick={() => { setCod(false); setFee(0); }}>Paid already</Button>
              </div>
              {cod && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="text-muted-foreground">COD fee (added to the total):</span>
                  {COD_FEES.map((f) => (
                    <button key={f} type="button" aria-pressed={fee === f} onClick={() => setFee(f)}
                      className={`rounded-full border px-3 py-1 font-medium ${fee === f ? "border-primary bg-primary text-primary-foreground" : "hover:border-primary/60"}`}>{yen(f)}</button>
                  ))}
                </div>
              )}
            </div>
            {/* 4. recipient (optional): the postal code fills the address */}
            <details className="group p-4" open={Boolean(name || phone || postal || address)}>
              <summary className="cursor-pointer list-none text-sm font-semibold">
                <span className="mr-1 inline-block transition-transform group-open:rotate-90">›</span>Recipient {name ? `· ${name}` : <span className="font-normal text-muted-foreground">(optional)</span>}
              </summary>
              <div className="mt-3 grid gap-2 sm:grid-cols-3">
                <Input aria-label="Recipient name" placeholder="Name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
                <Input aria-label="Recipient phone" type="tel" placeholder="Phone" value={phone} maxLength={50} onChange={(e) => setPhone(e.target.value)} />
                <Input aria-label="Postal code" inputMode="numeric" placeholder="〒 Postal code (fills the address)" value={postal} maxLength={10} onChange={(e) => onPostal(e.target.value)} />
                <Input aria-label="Address" className="sm:col-span-3" placeholder="Address" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} />
              </div>
            </details>
          </div>
        )}

        {online && cod ? (
          <div className="rounded-xl border bg-muted/40 p-4 text-center">
            <p className="text-sm text-muted-foreground">The courier collects the money</p>
            <p className="text-2xl font-semibold">{yen(grand)} on delivery</p>
          </div>
        ) : (
        <>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {methods.map((m) => (
            <Button key={m.name} variant={payments.some((p) => p.method === m.name) ? 'default' : 'outline'} className="h-24 flex-col [&_svg]:size-6" disabled={online && cod && m.name !== 'COD'} onClick={() => toggleMethod(m.name)}>
              <m.icon /><RegisterLabel en={m.label} />
            </Button>
          ))}
        </div>
        <div className="space-y-4">
          {payments.map((p) => (
            <div key={p.method} className="space-y-2">
              <label className="flex items-center justify-between gap-4">
                <span>{payLabel(p.method)} amount</span>
                <Input aria-label={`${p.method} amount`} type="number" min={0} readOnly={p.method === 'COD'} className="h-14 max-w-52 text-right text-xl" value={p.amount || ''}
                  onChange={(e) => setPayments(payments.map((v) => v.method === p.method ? { ...v, amount: Number(e.target.value) } : v))} />
              </label>
              {isSurcharged(p.method) && p.amount > 0 && (
                <p className="text-right text-sm text-muted-foreground">incl. {SURCHARGE_PERCENT}% fee {yen(surchargeIn(p.amount))}</p>
              )}
              {p.method === 'Card' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">Card machine:</span>
                  {CARD_TYPES.map((c) => (
                    <Button key={c} type="button" variant={p.card === c ? 'default' : 'outline'} className="h-11 min-w-24" onClick={() => setPayments(payments.map((v) => v.method === 'Card' ? { ...v, card: c } : v))}>{c}</Button>
                  ))}
                  {!p.card && <span className="text-sm font-semibold text-amber-700">pick one</span>}
                </div>
              )}
              {p.method === 'Cash' && (
                <div className="grid grid-cols-4 gap-2">
                  {[0, 1000, 5000, 10000].map((n) => (
                    <Button key={n} variant="outline" className="h-12 px-1"
                      onClick={() => setPayments(payments.map((v) => v.method === 'Cash' ? { ...v, amount: n === 0 ? Math.max(0, grand - payments.filter((x) => x.method !== 'Cash').reduce((s, x) => s + x.amount, 0)) : n } : v))}>
                      {n === 0 ? 'Exact' : yen(n)}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
        <div className="flex items-center justify-between border-t py-4"><RegisterLabel en="Change" /><strong className="text-3xl text-primary">{yen(tender.change)}</strong></div>
        </>
        )}
        <label className="block space-y-1">
          <span className="text-sm font-medium">Notes on the receipt (optional)</span>
          <textarea aria-label="Receipt notes" className="field min-h-20 w-full py-2" maxLength={500} placeholder="e.g. Warranty 3 months · Screen protector included · Customer will pick up case tomorrow" value={note} onChange={(e) => setNote(e.target.value)} />
          <span className="block text-right text-xs text-muted-foreground">{note.length}/500</span>
        </label>
        {askSource && <SaleSourceFields sources={sources!.list} value={source} onChange={setSource} />}
        {(error || issue) && <p role="alert" className="text-destructive">{error || issue}</p>}
      </>}
      <Dialog open={customerOpen} onOpenChange={setCustomerOpen}>
        <DialogContent>
          <DialogTitle>Customer</DialogTitle>
          <select className="field" aria-label="Select customer" value={customer} onChange={(e) => setCustomer(e.target.value)}>
            <option value="">Walk-in / Optional</option>
            {data?.customers.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.phone}</option>)}
          </select>
          {!customer && <>
            <Input aria-label="Customer name" placeholder="Customer name (optional)" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
            <Input aria-label="Customer phone" placeholder="Phone (optional)" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={50} />
          </>}
          <p>Staff: {me?.name}</p>
          <Button onClick={() => setCustomerOpen(false)}>Done</Button>
        </DialogContent>
      </Dialog>
    </RegisterShell>
  );
}
