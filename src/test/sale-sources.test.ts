import { describe, expect, it } from "vitest";
import {
  emptySourceChoice,
  salesBySource,
  sourceIssue,
  sourcePayload,
  UPGRADE18,
  type TradeIn,
} from "@/lib/sale-sources";

const active = [{ code: "instagram" }, { code: "walk_in" }, { code: "other" }];
const trade: TradeIn = {
  id: "t1",
  product_code: "P1",
  imei: "356000000000002",
  model: "Apple iPhone 15 Pro 1TB",
  status: "in_stock",
  shop: "Shop A",
};

describe("sourceIssue (payment screen blocks Save until this is null)", () => {
  it("requires a source", () => {
    expect(sourceIssue(emptySourceChoice(), active)).toMatch(/どこで知りましたか/);
  });
  it("rejects a source that is not active", () => {
    expect(sourceIssue({ ...emptySourceChoice(), code: "line" }, active)).toMatch(
      /どこで知りましたか/,
    );
  });
  it("accepts an active source", () => {
    expect(sourceIssue({ ...emptySourceChoice(), code: "instagram" }, active)).toBeNull();
  });
  it("needs details for other", () => {
    expect(sourceIssue({ ...emptySourceChoice(), code: "other", note: "  " }, active)).toMatch(
      /詳細/,
    );
    expect(
      sourceIssue({ ...emptySourceChoice(), code: "other", note: "YouTube" }, active),
    ).toBeNull();
  });
  it("needs a trade-in phone for the iPhone 18 campaign", () => {
    expect(
      sourceIssue({ ...emptySourceChoice(), code: "instagram", upgrade18: true }, active),
    ).toMatch(/先に下取り端末を登録してください/);
    expect(
      sourceIssue(
        { ...emptySourceChoice(), code: "instagram", upgrade18: true, tradeIn: trade },
        active,
      ),
    ).toBeNull();
  });
  it("the trade-in phone can't be a phone in the cart", () => {
    expect(
      sourceIssue(
        { ...emptySourceChoice(), code: "instagram", upgrade18: true, tradeIn: trade },
        active,
        ["t1"],
      ),
    ).toMatch(/cannot be the phone being sold/);
  });
});

describe("sourcePayload (_source of complete_pos_sale_tracked)", () => {
  it("sends campaign and trade-in only when ticked", () => {
    expect(sourcePayload({ code: "walk_in", note: "", upgrade18: false, tradeIn: trade })).toEqual({
      code: "walk_in",
      note: null,
      campaign: null,
      trade_in_product_id: null,
    });
    expect(sourcePayload({ code: "instagram", note: "", upgrade18: true, tradeIn: trade })).toEqual(
      { code: "instagram", note: null, campaign: UPGRADE18, trade_in_product_id: "t1" },
    );
  });
  it("trims the details", () => {
    expect(
      sourcePayload({ code: "other", note: "  flyer ", upgrade18: false, tradeIn: null }).note,
    ).toBe("flyer");
  });
});

describe("salesBySource (owner dashboard)", () => {
  const sources = [
    { code: "instagram", label_en: "Instagram", label_ja: "Instagram" },
    { code: "walk_in", label_en: "Walk-in", label_ja: "通りがかり" },
  ];
  it("counts receipts per source, old rows as Unknown, with % of the amount", () => {
    const rows = salesBySource(
      [
        { receipt_id: "a", source_code: "instagram", total: 200000 },
        { receipt_id: "b", source_code: "instagram", total: 50000 },
        { receipt_id: "c", source_code: "walk_in", total: 150000 },
        { receipt_id: "d", source_code: null, total: 100000 },
      ],
      sources,
    );
    expect(rows).toEqual([
      { code: "instagram", label: "Instagram", sales: 2, amount: 250000, percent: 50 },
      { code: "walk_in", label: "通りがかり / Walk-in", sales: 1, amount: 150000, percent: 30 },
      { code: "unknown", label: "Unknown / 不明", sales: 1, amount: 100000, percent: 20 },
    ]);
  });
  it("handles no sales", () => {
    expect(salesBySource([], sources)).toEqual([]);
  });
});
