import { createFileRoute,Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Trash2,ArrowRight } from 'lucide-react';
import { useRegister } from '@/lib/register-store';
import { registerTotals,discountAmount,staffPriceFloor,type RegisterLine } from '@/lib/register-rules';
import { meQuery,yen } from '@/lib/app';
import { useCurrentShop } from '@/lib/shop-context';
import { registerQuery } from '@/lib/register-data';
import { pageMeta } from '@/lib/metadata';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RegisterShell,RegisterLabel } from '@/components/RegisterShell';
import { HoldSale } from '@/components/HoldSale';
import { ProductPhotos } from '@/components/ProductPhotos';
import { Dialog,DialogContent,DialogTitle } from '@/components/ui/dialog';
export const Route=createFileRoute('/_authenticated/cart')({head:()=>pageMeta('Order List — Royal Japan Register','Review items, quantities and discounts before payment.'),component:Cart});
function Cart(){const cart=useRegister();const {shopId}=useCurrentShop();const {data:me}=useQuery(meQuery);const {data}=useQuery(registerQuery(me?.id??'',shopId));const privileged=me?.role==='owner'||me?.manager;const lines=cart.shop===shopId&&cart.owner===me?.id?cart.lines:[];const [selected,setSelected]=useState<string[]>([]);const [target,setTarget]=useState<string|null>(null);const [amount,setAmount]=useState('');const [percent,setPercent]=useState(false);const [error,setError]=useState('');const [dialogError,setDialogError]=useState('');const staffLimit=data?.settings?.staff_discount_percent??0;let problem='';let totals={subtotal:0,discount:0,total:0,tax:0,count:0};try{totals=registerTotals(lines,cart.discount,privileged,data?.settings?.staff_discount_percent??0);}catch(e){problem=e instanceof Error?e.message:'Invalid order';}
 function update(id:string,change:Partial<typeof lines[number]>){cart.setLines(lines.map(l=>l.id===id?{...l,...change}:l));}
 return <RegisterShell title="Order List" actions={<Button variant="outline" className="h-12" disabled={!lines.length} onClick={()=>{setTarget('order');setAmount('');setDialogError('');}}>{cart.discount>0?`Order discount −${yen(cart.discount)}`:'Order discount'}</Button>} footer={<><HoldSale onError={setError}/><Button asChild className="h-14 flex-1 max-w-lg" disabled={!lines.length||!!problem}><Link to="/payment" onClick={e=>{if(!lines.length||problem)e.preventDefault();}}><RegisterLabel en={`Go to payment · ${yen(totals.total)}`}/><ArrowRight/></Link></Button></>}>
 <div className="flex flex-wrap items-center justify-between gap-2"><Button asChild variant="outline"><Link to="/sell">Add items</Link></Button><Button variant="ghost" disabled={!selected.length} onClick={()=>{cart.setLines(lines.filter(l=>!selected.includes(l.id)));setSelected([]);}}><Trash2/>Remove selected</Button></div>
 {(error||problem)&&<p role="alert" className="text-destructive">{error||problem}</p>}{!lines.length&&<p className="py-12 text-center text-muted-foreground">Order is empty</p>}
 {lines.map(l=><article key={l.id} className="flex gap-3 border-b py-4"><input type="checkbox" aria-label={`Select ${l.name}`} checked={selected.includes(l.id)} onChange={e=>setSelected(e.target.checked?[...selected,l.id]:selected.filter(id=>id!==l.id))} className="mt-1 size-5"/><div className="min-w-0 flex-1"><div className="flex flex-wrap justify-between gap-3"><div><h2 className="font-semibold">{l.name}</h2><p className="text-xs text-muted-foreground">{l.detail}</p>{l.imei&&<p className="break-all font-mono text-xs">IMEI {l.imei}</p>}<p className="mt-1 text-xs text-muted-foreground">{new Date(l.added).toLocaleTimeString('en-GB',{timeZone:'Asia/Tokyo'})} · Standard tax rate (10%) applied</p></div><div className="flex items-center gap-2"><Input type="number" aria-label={`Quantity ${l.name}`} className="h-12 w-16" min={1} max={l.kind==='phone'?1:l.stock} disabled={l.kind==='phone'} value={l.quantity} onChange={e=>update(l.id,{quantity:Number(e.target.value)})}/><span>×</span><PriceInput line={l} privileged={Boolean(privileged)} onSave={price=>update(l.id,l.kind==='custom'||l.list!==undefined?{price}:{price,list:l.price})}/></div></div>{l.kind==='phone'&&<div className="mt-2"><ProductPhotos productId={l.id} size="sm"/></div>}<div className="mt-2 flex items-center justify-between"><Button variant="outline" size="sm" className="h-10" onClick={()=>{setTarget(l.id);setAmount('');setDialogError('');}}>{l.discount>0?`Discount −${yen(l.discount)} · change`:'Add discount'}</Button><strong>{yen(l.price*l.quantity-l.discount)}</strong></div></div></article>)}
 <div className="space-y-2 text-right"><p>Subtotal {yen(totals.subtotal)}</p><p>Discount −{yen(totals.discount)}</p><p className="text-2xl font-semibold">{totals.count} items {yen(totals.total)}</p></div>
 <Dialog open={target!==null} onOpenChange={open=>{if(!open)setTarget(null);}}><DialogContent><DialogTitle>{target==='order'?'Discount on the whole order':`Discount · ${lines.find(l=>l.id===target)?.name??''}`}</DialogTitle>
 {(()=>{const l=lines.find(x=>x.id===target);const base=target==='order'?lines.reduce((s,x)=>s+x.price*x.quantity-x.discount,0):(l?.price??0)*(l?.quantity??1);const current=target==='order'?cart.discount:(l?.discount??0);
 function apply(value:number,pct:boolean){setDialogError('');try{const discount=discountAmount(base,value,pct);const next=target==='order'?lines:lines.map(x=>x.id===target?{...x,discount}:x);registerTotals(next,target==='order'?discount:cart.discount,privileged,staffLimit);if(target==='order')cart.setDiscount(discount);else cart.setLines(next);setTarget(null);setError('');}catch(e){const m=e instanceof Error?e.message:'Invalid discount';setDialogError(/Staff discount limit/.test(m)?(staffLimit===0?'Staff accounts cannot give discounts yet. The owner can allow it in POS Settings (staff discount %), or an owner/manager can apply it.':`That is more than the staff limit of ${staffLimit}% of the order. Ask the owner or a manager.`):m);}}
 return <form className="space-y-3" onSubmit={e=>{e.preventDefault();apply(Number(amount),percent);}}>
  <p className="text-sm text-muted-foreground">Amount: {yen(base)}{current>0&&` · current discount −${yen(current)}`}</p>
  {!privileged&&<p className="text-xs text-muted-foreground">{staffLimit>0?`Staff can discount up to ${staffLimit}% of the order.`:'Staff discounts are turned off (owner can change this in POS Settings).'}</p>}
  <div className="flex gap-2"><Button type="button" variant={!percent?'default':'outline'} onClick={()=>setPercent(false)}>¥ amount</Button><Button type="button" variant={percent?'default':'outline'} onClick={()=>setPercent(true)}>% percent</Button></div>
  <Input autoFocus aria-label="Discount value" inputMode="numeric" className="h-14 text-right text-2xl" placeholder={percent?'e.g. 10':'e.g. 1000'} value={amount} onChange={e=>{setAmount(e.target.value.replace(/\D/g,''));setDialogError('');}}/>
  <div className="grid grid-cols-4 gap-2">{(percent?[5,10,15,20]:[500,1000,3000,5000]).map(v=><Button key={v} type="button" variant="outline" className="h-11 px-1" onClick={()=>apply(v,percent)}>{percent?`${v}%`:`−${yen(v)}`}</Button>)}</div>
  {amount&&<p className="text-sm">New price: <strong>{(()=>{try{return yen(base-discountAmount(base,Number(amount),percent));}catch{return '—';}})()}</strong></p>}
  {dialogError&&<p role="alert" className="text-sm font-semibold text-destructive">{dialogError}</p>}
  <div className="flex flex-wrap justify-end gap-2">{current>0&&<Button type="button" variant="ghost" onClick={()=>apply(0,false)}>Remove discount</Button>}<Button type="submit" className="h-12" disabled={!amount}>Apply discount</Button></div>
 </form>;})()}
 </DialogContent></Dialog>
 </RegisterShell>;}

/** Price box: owner/manager any price; staff can raise it but not lower it below the shop price (use Add discount for that). */
function PriceInput({line,privileged,onSave}:{line:RegisterLine;privileged:boolean;onSave:(price:number)=>void}){
  const [text,setText]=useState(String(line.price));
  const [msg,setMsg]=useState('');
  const [prev,setPrev]=useState(line.price);
  if(prev!==line.price){setPrev(line.price);setText(String(line.price));}
  const floor=staffPriceFloor(line);
  function commit(){
    const n=Math.round(Number(text.replace(/[^0-9]/g,'')));
    if(!text.trim()||!Number.isSafeInteger(n)){setText(String(line.price));return;}
    if(!privileged&&n<floor){setText(String(line.price));setMsg(`Price can't go below ${yen(floor)}. To give a lower price use "Add discount".`);return;}
    setMsg('');if(n!==line.price)onSave(n);
  }
  return <span className="inline-flex flex-col items-end gap-1">
    <Input inputMode="numeric" aria-label={`Price ${line.name}`} className="h-12 w-28" value={text}
      onChange={e=>{setText(e.target.value.replace(/[^0-9]/g,'').slice(0,9));setMsg('');}}
      onBlur={commit} onKeyDown={e=>{if(e.key==='Enter')(e.target as HTMLInputElement).blur();}}/>
    {!privileged&&line.kind!=='custom'&&!msg&&<span className="text-[11px] text-muted-foreground">Can raise · min {yen(floor)}</span>}
    {msg&&<span role="alert" className="max-w-48 text-right text-xs font-semibold text-destructive">{msg}</span>}
  </span>;
}
