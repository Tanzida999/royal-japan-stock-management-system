import { describe, expect, it } from "vitest";
import { parseModelQuery } from "@/lib/model-search";

const models = [
  "iPhone 13",
  "iPhone 13 mini",
  "iPhone 13 Pro",
  "iPhone 13 Pro Max",
  "iPhone 18 Pro",
  "iPhone 18 Pro Max",
  "13 Pro Max",
  "Galaxy S24 Ultra",
];

describe("parseModelQuery (Stock search)", () => {
  it("13 finds only iPhone 13", () => {
    expect(parseModelQuery("13", models)).toEqual({ models: ["iPhone 13"], storageGb: null });
  });
  it("13 pro finds only 13 Pro, not 13 Pro Max", () => {
    expect(parseModelQuery("13 pro", models)?.models).toEqual(["iPhone 13 Pro"]);
  });
  it("13 pro max includes the model saved without 'iPhone'", () => {
    expect(parseModelQuery("13 Pro Max", models)?.models).toEqual([
      "iPhone 13 Pro Max",
      "13 Pro Max",
    ]);
  });
  it("ignores iPhone/Apple and spaces", () => {
    expect(parseModelQuery("iphone 18 promax", models)?.models).toEqual(["iPhone 18 Pro Max"]);
  });
  it("reads a storage size", () => {
    expect(parseModelQuery("13 pro max 256", models)).toEqual({
      models: ["iPhone 13 Pro Max", "13 Pro Max"],
      storageGb: 256,
    });
    expect(parseModelQuery("18 pro 1tb", models)).toEqual({
      models: ["iPhone 18 Pro"],
      storageGb: 1024,
    });
  });
  it("other text falls back to the normal search", () => {
    expect(parseModelQuery("356373412557523", models)).toBeNull();
    expect(parseModelQuery("P12557523", models)).toBeNull();
    expect(parseModelQuery("pro", models)).toBeNull();
    expect(parseModelQuery("256", models)).toBeNull();
    expect(parseModelQuery("", models)).toBeNull();
  });
  it("works for other brands", () => {
    expect(parseModelQuery("s24 ultra", models)?.models).toEqual(["Galaxy S24 Ultra"]);
  });
});
