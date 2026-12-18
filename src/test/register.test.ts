import { describe,it,expect } from 'vitest';
import { inclusiveTax,discountAmount,registerTotals,tenderTotals,type RegisterLine } from '@/lib/register-rules';
const phone: RegisterLine={id:'p',kind:'phone',name:'Phone',price:1100,quantity:1,discount:0,added:'',stock:1};
describe('register rules',()=>{
 it('extracts standard 10% consumption tax from inclusive prices',()=>{expect(inclusiveTax(1100)).toBe(100);expect(inclusiveTax(1000)).toBe(90);});
 it('keeps IMEI phone quantities fixed at one',()=>{expect(()=>registerTotals([{...phone,quantity:2}],0)).toThrow();expect(registerTotals([phone],0).count).toBe(1);});
 it('limits accessories to shop stock',()=>{expect(()=>registerTotals([{...phone,kind:'accessory',stock:2,quantity:3}],0)).toThrow();expect(registerTotals([{...phone,kind:'accessory',stock:2,quantity:2}],0).total).toBe(2200);});
 it('supports yen and percent discounts per line',()=>{expect(discountAmount(2000,10,true)).toBe(200);expect(discountAmount(2000,500,false)).toBe(500);expect(()=>discountAmount(100,101,false)).toThrow();});
 it('enforces combined staff line and order discount limits',()=>{expect(()=>registerTotals([{...phone,discount:60}],51,false,10)).toThrow();expect(registerTotals([{...phone,discount:60}],50,false,10).total).toBe(990);expect(()=>registerTotals([phone],1,false,0)).toThrow();});
 it('lets owner managers discount within subtotal',()=>{expect(registerTotals([phone],1100,true,0).total).toBe(0);expect(()=>registerTotals([phone],1101,true)).toThrow();});
 it('supports split payments and returns cash change',()=>{expect(tenderTotals(1100,[{method:'Card',amount:600},{method:'Cash',amount:1000}])).toEqual({received:1600,change:500});expect(()=>tenderTotals(1100,[{method:'Card',amount:1200}])).toThrow();expect(()=>tenderTotals(1100,[{method:'Cash',amount:1000}])).toThrow();});
});
import { staffPriceFloor } from '@/lib/register-rules';
describe('staff price floor', () => {
  const base = { id: 'x', name: 'iPhone', quantity: 1, discount: 0, added: '', stock: 1 } as const;
  it('uses the shop price for phones and accessories, none for custom items', () => {
    expect(staffPriceFloor({ ...base, kind: 'phone', price: 250000, list: 248000 })).toBe(248000);
    expect(staffPriceFloor({ ...base, kind: 'accessory', price: 1200 })).toBe(1200);
    expect(staffPriceFloor({ ...base, kind: 'custom', price: 500 })).toBe(0);
  });
});

describe('credit card / PayPay 5% fee', () => {
  it('adds 5% to the part paid by card or PayPay and finds it again from the amount', async () => {
    const { withSurcharge, surchargeIn, surchargeTotal, goodsPart, withFees } = await import('@/lib/register-rules');
    expect(withSurcharge(10000)).toBe(10500);
    expect(surchargeIn(10500)).toBe(500);
    // every goods amount round-trips (rounding never drifts by ¥1)
    for (let b = 0; b <= 300000; b += 7) expect(withSurcharge(b) - surchargeIn(withSurcharge(b))).toBe(b);
    // split: ¥50,000 cash + ¥50,000 of goods by card → card ¥52,500, fee ¥2,500
    const pays = [{ method: 'Cash' as const, amount: 50000 }, { method: 'Card' as const, amount: withSurcharge(50000), card: 'SMBC' }];
    expect(surchargeTotal(pays)).toBe(2500);
    expect(goodsPart(pays[1]!)).toBe(50000);
    expect(withFees(pays)).toEqual([{ method: 'Cash', amount: 50000 }, { method: 'Card', amount: 52500, card: 'SMBC', fee: 2500 }]);
    expect(surchargeTotal([{ method: 'Bank', amount: 10000 }, { method: 'COD', amount: 10000 }])).toBe(0);
    expect(surchargeTotal([{ method: 'PayPay', amount: 21000 }])).toBe(1000);
  });
});
