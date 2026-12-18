import { logEvent } from "@/lib/audit";
import { pageMeta } from "@/lib/metadata";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { jstDate, meQuery, modelsQuery, shopsQuery, shopLabelCode, PRODUCT_SELECT, yen, type ProductRow } from "@/lib/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PrintLabel, type LabelData, printLabels } from "@/components/PrintLabel";
import { CameraScan } from "@/components/CameraScan";
import { ColorSelect, OptionSelect } from "@/components/ProductFields";
import { useCurrentShop } from "@/lib/shop-context";
import { imeiProblem } from "@/lib/pos";
import { extractImei, guessFromImei, toHalfWidth, isValidImei, beep, isJanCode, isStoreCode, lookupSku, learnSku } from "@/lib/imei-scan";
import { LoggedInStaff } from "@/components/LoggedInStaff";
import { validateBulkRows, type BulkRow, SUPPLIER_PAYMENTS } from "@/lib/bulk";
import { PhotoPicker, type PickedPhoto } from "@/components/PhotoPicker";
import { TrackingFields } from "@/components/TrackingEditor";
import { photoProblem } from "@/lib/product-extras";
import { uploadProductPhotos } from "@/lib/product-photos";
import { SupplierSelect } from "@/components/SupplierSelect";
import { activeSuppliersQuery, supplierProblem } from "@/lib/supplier-directory";
import { categoriesQuery, db, PHONE_COLORS, COMPUTER_COLORS, PHONE_STORAGE, COMPUTER_DISK, COMPUTER_PROCESSORS, COMPUTER_GENERATIONS, COMPUTER_RAM, COMPUTER_DISPLAY, SERIAL_RE, BATTERY_OPTIONS, BATTERY_STATUSES, isBatteryStatus, PHONE_RAM, emptySpecs, type CategoryKind, type ComputerSpecs } from "@/lib/catalog";
import { readInvoiceText, parseInvoice, matchPrices, yenList, type InvoicePrices } from "@/lib/invoice-ocr";
import { compressImage } from "@/lib/product-extras";
import { ModelPicker, type PickerModel } from "@/components/ModelPicker";
import { ImeiPhotoButton } from "@/components/ImeiPhotoButton";
import { cleanTracking } from "@/lib/product-extras";

type StockKey = { id: string; product_code: string; imei: string; imei2?: string | null; model_id: string; storage: string | null; color: string | null; shop_id: string; status: string };

export const Route = createFileRoute("/_authenticated/add")({
  head: () => pageMeta("Add Product — Mobile Shop Manager", "Register individual phones or bulk purchases with verified staff badges."),
  component: AddProduct,
});

const CONDITIONS = ["New", "Used A", "Used B", "Used C"] as const;

const schema = z.object({
  shop_id: z.string().uuid("Pick a shop"),
  model_id: z.string().uuid("Pick a model"),
  imei: z.string().regex(/^(\d{15}|[A-Z0-9][A-Z0-9-]{4,29})$/, "Enter a 15-digit IMEI (or a serial number for computers)"),
  color: z.string().trim().min(1, "Color is required").max(50),
  storage: z.string().trim().min(1, "Storage is required").max(20),
  condition: z.enum(CONDITIONS),
  purchase_price: z.number().int().min(1, "Enter the purchase price (required)"),
  selling_price: z.number().int().min(1, "Enter the selling price (required)"),
  supplier: z.string().uuid("Pick an active supplier"),
});

const emptyRow = (): BulkRow => ({
  model_id: "",
  imei: "",
  color: "",
  storage: "",
  condition: "New",
  purchase_price: "",
  selling_price: "",
});

function AddProduct() {
  const qc = useQueryClient();
  const { data: me } = useQuery(meQuery);
  const { data: shops = [] } = useQuery(shopsQuery);
  const { data: models = [] } = useQuery(modelsQuery);
  const { data: activeSuppliers = [] } = useQuery(activeSuppliersQuery);

  const [bulk, setBulk] = useState(false);
  const { shopId, setShopId, isOwner } = useCurrentShop();
  const imeiRef = useRef<HTMLInputElement>(null);
  const brandRef = useRef<HTMLInputElement>(null);
  const purchaseRef = useRef<HTMLInputElement>(null);
  const invoiceInput = useRef<HTMLInputElement>(null);
  const [autoFilled, setAutoFilled] = useState<string[]>([]);
  const [jan, setJan] = useState("");
  const [janKnown, setJanKnown] = useState(false);
  const bulkImeiRefs = useRef<(HTMLInputElement | null)[]>([]);
  const [brand, setBrand] = useState("");
  const [modelId, setModelId] = useState("");
  const [imei, setImei] = useState("");
  const [color, setColor] = useState("");
  const [storage, setStorage] = useState("");
  const [condition, setCondition] = useState<string>("New");
  const [battery, setBattery] = useState("");
  const [ram, setRam] = useState("");
  const [purchase, setPurchase] = useState("");
  const [selling, setSelling] = useState("");
  const [supplier, setSupplier] = useState("");
  const [supPay, setSupPay] = useState<string>("Cash");
  const [paid, setPaid] = useState("");
  const [staffCode, setStaffCode] = useState("");
  useEffect(() => { if (me?.staff_code) setStaffCode((c) => c || me.staff_code || ""); }, [me?.staff_code]);
  const [rows, setRows] = useState<BulkRow[]>([emptyRow()]);
  // latest rows for the camera/photo callbacks (they can run before the next render)
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  /** row index that already has this IMEI (as IMEI 1 or IMEI 2), or -1 */
  const rowWithImei = (v: string, except = -1) => rowsRef.current.findIndex((r, k) => k !== except && Boolean(v) && (r.imei === v || r.imei2 === v));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<LabelData[] | null>(null);
  const [photos, setPhotos] = useState<PickedPhoto[]>([]);
  const [rowPhotos, setRowPhotos] = useState<PickedPhoto[][]>([[]]);
  const [carrier, setCarrier] = useState("");
  const [tracking, setTracking] = useState("");
  const [postError, setPostError] = useState("");
  const { data: categories = [] } = useQuery(categoriesQuery);
  const [category, setCategory] = useState("");
  const [specs, setSpecs] = useState<ComputerSpecs>(emptySpecs());
  const [invoiceFile, setInvoiceFile] = useState<File | null>(null);
  // prices read from the invoice: every purchase price typed must be on it
  const [invoiceScan, setInvoiceScan] = useState<{ state: "idle" | "reading" | "ok" | "fail"; prices?: InvoicePrices; msg?: string }>({ state: "idle" });
  const scanId = useRef(0);
  function pickInvoice(f: File | null) {
    setInvoiceFile(f);
    const id = ++scanId.current;
    if (!f) return setInvoiceScan({ state: "idle" });
    setInvoiceScan({ state: "reading" });
    readInvoiceText(f).then((text) => {
      if (id !== scanId.current) return;
      const prices = parseInvoice(text);
      setInvoiceScan(prices.amounts.length ? { state: "ok", prices } : { state: "fail", msg: "No prices could be read on this invoice." });
    }).catch((e) => { if (id === scanId.current) setInvoiceScan({ state: "fail", msg: e instanceof Error ? e.message : "Could not read the invoice." }); });
  }
  const [scanProblem, setScanProblem] = useState("");
  const [scanNote, setScanNote] = useState("");
  const [already, setAlready] = useState<ProductRow | null>(null);
  const [imei2, setImei2] = useState("");
  const [sameOk, setSameOk] = useState(false);
  const [oneImei, setOneImei] = useState(false);
  // camera: which IMEI is being scanned (single form uses imei/imei2; bulk uses row + step)
  const imeiNow = useRef({ i1: "", i2: "" });
  imeiNow.current = { i1: imei, i2: imei2 };
  const [camStep, setCamStepState] = useState<{ row: number; step: 1 | 2 }>({ row: -1, step: 1 });
  const camStepRef = useRef(camStep);
  const setCamStep = (v: { row: number; step: 1 | 2 }) => { camStepRef.current = v; setCamStepState(v); };

  // Keep the unfinished entry if the page reloads (e.g. iPhone reloads the tab after checking Settings → About)
  const draftKey = me?.id ? `add-product-draft:${me.id}` : "";
  const draftRestored = useRef(false);
  useEffect(() => {
    if (!draftKey || draftRestored.current) return;
    draftRestored.current = true;
    try {
      const d = JSON.parse(localStorage.getItem(draftKey) ?? "null");
      if (!d || Date.now() - d.t > 12 * 3600_000) return;
      setBulk(Boolean(d.bulk)); setCategory(d.category ?? ""); setBrand(d.brand ?? ""); setModelId(d.modelId ?? "");
      setColor(d.color ?? ""); setStorage(d.storage ?? ""); setCondition(d.condition ?? "New"); setBattery(d.battery ?? ""); setRam(d.ram ?? "");
      setPurchase(d.purchase ?? ""); setSelling(d.selling ?? ""); setSupplier(d.supplier ?? ""); setSupPay(d.supPay ?? "Cash"); setPaid(d.paid ?? "");
      setCarrier(d.carrier ?? ""); setTracking(d.tracking ?? ""); setSpecs({ ...emptySpecs(), ...(d.specs ?? {}) }); setJan(d.jan ?? ""); setJanKnown(Boolean(d.janKnown));
      if (Array.isArray(d.rows) && d.rows.length) { setRows(d.rows); setRowPhotos(d.rows.map(() => [])); }
      resolvedImei.current = d.imei ?? ""; setImei(d.imei ?? "");
      if (d.imei || (Array.isArray(d.rows) && d.rows.some((r: BulkRow) => r.imei))) setScanNote("Your unsaved entry was restored. Photos and the invoice file must be added again.");
    } catch { /* storage unavailable */ }
  }, [draftKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!draftKey || !draftRestored.current) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ t: Date.now(), bulk, category, brand, modelId, imei, color, storage, condition, battery, ram, purchase, selling, supplier, supPay, paid, carrier, tracking, specs, jan, janKnown, rows }));
    } catch { /* storage unavailable */ }
  }, [draftKey, bulk, category, brand, modelId, imei, color, storage, condition, battery, ram, purchase, selling, supplier, supPay, paid, carrier, tracking, specs, jan, janKnown, rows]);
  const resolvedImei = useRef("");

  const focusImei = () => setTimeout(() => (bulk ? bulkImeiRefs.current[rows.length - 1] : imeiRef.current)?.focus(), 0);
  useEffect(() => { if (!bulk && !saved && staffCode) imeiRef.current?.focus(); }, [bulk, saved, staffCode]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (bulk && !saved && staffCode) bulkImeiRefs.current[rows.length - 1]?.focus(); }, [bulk, rows.length, saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const activeCategories = categories.filter((c) => c.active);
  const modelKind = (id: string): CategoryKind => {
    const cid = (models.find((m) => m.id === id) as { category_id?: string | null } | undefined)?.category_id;
    return categories.find((c) => c.id === cid)?.kind ?? "phone";
  };
  const kind: CategoryKind = modelId ? modelKind(modelId) : (categories.find((c) => c.id === category)?.kind ?? "phone");
  const isComputer = kind === "computer";
  const catName = (id: string) => categories.find((c) => c.id === id)?.name ?? "";
  const modelCategory = (id: string) => ((models.find((m) => m.id === id) as { category_id?: string | null } | undefined)?.category_id ?? "");
  /** RAM is asked for Android phones (and Android tablets): anything in a category called Android. */
  const isAndroidModel = (id: string) => /android/i.test(catName(modelCategory(id)));
  const isAndroid = modelId ? isAndroidModel(modelId) : /android/i.test(catName(category));
  const idLabel = kind === "phone" ? "IMEI" : isComputer ? "Serial number" : "IMEI or serial number";
  const cleanId = (raw: string) => {
    const v = toHalfWidth(raw).toUpperCase();
    return kind === "phone" ? v.replace(/\D/g, "").slice(0, 32) : v.replace(/[^A-Z0-9-]/g, "").slice(0, 32);
  };

  /** Box barcode (JAN): fills model, storage and colour exactly if this box was added before. */
  async function acceptJan(code: string) {
    setJan(code); setImei(""); resolvedImei.current = ""; setScanProblem(""); setAutoFilled([]);
    const sku = await lookupSku(code);
    beep(true);
    if (!sku) {
      setJanKnown(false);
      setScanNote(`New box barcode ${code}: pick the model, storage and colour once — next time this box fills in by itself. Now scan the IMEI.`);
      setTimeout(() => imeiRef.current?.focus(), 0);
      return;
    }
    const m = models.find((x) => x.id === sku.model_id);
    if (m) { setBrand(m.brand); setModelId(m.id); const cid = (m as { category_id?: string | null }).category_id; if (cid) setCategory(cid); }
    setStorage(sku.storage); setColor(sku.color); setJanKnown(true);
    setScanNote(`Box ${code}: ${m ? `${m.brand} ${m.model}` : "model"} ${sku.storage} ${sku.color}. Now scan the IMEI.`);
    setTimeout(() => imeiRef.current?.focus(), 0);
  }

  /** Read a scanned/typed IMEI, then fill model (and storage/colour if known) from earlier phones. */
  async function acceptImei(raw: string) {
    const digits = toHalfWidth(raw).trim().replace(/\s/g, "");
    if (isJanCode(digits)) return acceptJan(digits);
    if (/^(\d{8}|\d{12}|\d{13})$/.test(digits) && isStoreCode(digits)) {
      setScanProblem(`${digits} is a shop / price-sticker barcode, not the product's box barcode. Scan the IMEI, or the box JAN barcode (usually starts with 45 or 49).`);
      resolvedImei.current = raw; beep(false); return;
    }
    const plain = toHalfWidth(raw).trim().toUpperCase();
    const serial = plain.replace(/\s/g, "");
    const digitsOnly = /^\d+$/.test(serial);
    if (kind !== "phone" && SERIAL_RE.test(serial) && (!digitsOnly || (isComputer && ![15, 16, 30].includes(serial.length)))) {
      setScanProblem(""); setScanNote(""); resolvedImei.current = serial; setImei(serial); return;
    }
    const { imei: v, problem, warning } = extractImei(raw);
    if (v && v === resolvedImei.current && v === imei && !problem) return;
    setScanNote("");
    if (problem) { setScanProblem(problem); resolvedImei.current = raw; beep(false); return; }
    setScanProblem("");
    resolvedImei.current = v;
    setImei(v);
    { const both = (toHalfWidth(raw).match(/\d+/g) ?? []).find((r) => r.length === 30 && r.startsWith(v)); if (both && isValidImei(both.slice(15))) setImei2(both.slice(15)); }
    if (existing.has(v)) {
      beep(false);
      // Already in the system: show what it is and fill the fields so staff can see it
      let { data: found, error: findErr } = await supabase.from("products").select(PRODUCT_SELECT).or(`imei.eq.${v},imei2.eq.${v}`).limit(1).maybeSingle();
      if (findErr) ({ data: found } = await supabase.from("products").select(PRODUCT_SELECT).eq("imei", v).maybeSingle());
      const f = found as unknown as ProductRow | null;
      setAlready(f);
      if (f) {
        const m = models.find((x) => x.id === f.model_id);
        if (m) { setBrand(m.brand); setModelId(m.id); }
        setColor(f.color ?? ""); setStorage(f.storage ?? "");
        if (f.battery_health) setBattery(String(f.battery_health));
      }
      return;
    }
    setAlready(null);
    beep(true);
    if (jan && janKnown && modelId) { setScanNote(""); setTimeout(() => purchaseRef.current?.focus(), 0); return; }
    setAutoFilled([]);
    const g = await guessFromImei(v);
    if (warning) { setScanNote(warning); if (!g) { brandRef.current?.focus(); return; } }
    if (!g) { setScanNote("New model code: type the model below and tap it once (or add it if it is missing). Next time this model fills in automatically."); brandRef.current?.focus(); return; }
    const m = models.find((x) => x.id === g.model_id);
    if (m && m.id !== modelId) { setColor(""); setStorage(""); } // different model: don't keep the last phone's colour/storage
    if (m) { setBrand(m.brand); setModelId(m.id); const cid = (m as { category_id?: string | null }).category_id; if (cid) setCategory(cid); }
    setAutoFilled(["model"]);
    setScanNote(`${warning ? warning + " " : ""}Model detected from the IMEI (${g.matches} earlier phone${g.matches > 1 ? "s" : ""} with the same model code). Now pick colour and storage — or scan the box JAN barcode to fill them exactly.`);
  }
  useEffect(() => {
    if (bulk || imei === resolvedImei.current) return;
    const janLike = isJanCode(imei) && (imei.length === 13 || imei.length === 12 || imei.length === 8);
    if (!janLike && (kind !== "phone" || imei.length < 15)) return;
    const t = setTimeout(() => void acceptImei(imei), janLike ? 600 : imei.length === 15 && isValidImei(imei) ? 0 : 300);
    return () => clearTimeout(t);
  }, [imei, bulk]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Bulk mode: check the scanned IMEI for row i and fill an empty row from earlier phones. */
  async function acceptRowImei(i: number, raw: string) {
    const plain = toHalfWidth(raw).trim().toUpperCase().replace(/\s/g, "");
    if (isJanCode(plain)) {
      // Box barcode: fill this row's model/storage/colour, then the IMEI goes in the same row
      const sku = await lookupSku(plain);
      beep(true);
      setRows((rs) => rs.map((r, j) => j === i ? { ...r, imei: "", jan: plain, ...(sku ? { model_id: sku.model_id, storage: sku.storage, color: sku.color } : {}) } : r));
      setError(sku ? "" : `Row ${i + 1}: new box barcode — pick model, storage and colour once, then scan the IMEI.`);
      return false;
    }
    if (rows[i] && modelKind(rows[i]!.model_id) !== "phone" && /[A-Z]/.test(plain) && SERIAL_RE.test(plain)) { setError(""); setRow(i, { imei: plain }); return true; }
    const { imei: v, problem } = extractImei(raw);
    if (problem) { setError(`Row ${i + 1}: ${problem}`); beep(false); return false; }
    beep(!existing.has(v));
    setError("");
    setRow(i, { imei: v });
    const g = existing.has(v) ? null : await guessFromImei(v);
    if (g) setRows((rs) => rs.map((r, j) => j === i ? { ...r, model_id: r.model_id || g.model_id } : r));
    return true;
  }


  // Existing IMEIs, for duplicate checks in bulk mode
  const { data: existingImeis = [] } = useQuery({
    queryKey: ["stock", "imeis"],

    queryFn: async () => {
      const all: StockKey[] = [];
      let cols = "id, product_code, imei, imei2, model_id, storage, color, shop_id, status";
      for (let from = 0; ; from += 1000) {
        const res = await db.from("products").select(cols).range(from, from + 999);
        if (res.error && cols.includes("imei2")) { cols = cols.replace("imei2, ", ""); from -= 1000; continue; } // before the IMEI 2 update
        if (res.error) throw res.error;
        all.push(...(res.data as StockKey[]));
        if ((res.data ?? []).length < 1000) break;
      }
      return all;
    },
  });
  const existing = new Set(existingImeis.flatMap((d) => (d.imei2 ? [d.imei, d.imei2] : [d.imei])));
  /** Same shop + model + storage + colour + IMEI model code, not sold: maybe the same dual-SIM phone entered with its other IMEI. */
  const lookalikes = (row: { imei: string; model_id: string; storage: string; color: string }) =>
    !/^\d{15}$/.test(row.imei) || !row.model_id ? [] : existingImeis.filter((d) =>
      d.status !== "sold" && d.shop_id === shopId && d.model_id === row.model_id && d.imei !== row.imei && d.imei.slice(0, 8) === row.imei.slice(0, 8)
      && (d.storage ?? "").toLowerCase() === (row.storage ?? "").toLowerCase() && (d.color ?? "").toLowerCase() === (row.color ?? "").toLowerCase());
  const imei2Error = !imei2 ? "" : !/^\d{15}$/.test(imei2) ? "IMEI 2 must be 15 digits" : imei2 === imei ? "IMEI 2 is the same as IMEI 1" : existing.has(imei2) ? "IMEI 2 is already in the system — this phone was already added. Don't add it again." : "";
  const similar = !bulk && kind === "phone" && !imei2 ? lookalikes({ imei, model_id: modelId, storage, color }) : [];
  const bulkSimilar = bulk ? rows.map((r) => (r.imei2 ? [] : lookalikes(r))) : [];
  const imeiError = !imei ? "" : kind !== "phone" && SERIAL_RE.test(imei) && !/^\d+$/.test(imei)
    ? (existing.has(imei) ? "This serial number already exists" : "")
    : imeiProblem(imei, existing);
  const rowStatus = validateBulkRows(rows, existing, (mid) => modelKind(mid) !== "phone").map((st, i) => {
    const r = rows[i]; const v = r?.imei2 ?? "";
    // the same phone read twice: this row's IMEI 1 is another row's IMEI 2
    const twin = r?.imei ? rows.findIndex((o, k) => k !== i && o.imei2 === r.imei) : -1;
    if (twin >= 0) return `Same phone as row ${twin + 1} (this IMEI is its IMEI 2) — remove this row`;
    if (st !== "OK") return st;
    if (r && modelKind(r.model_id) === "phone") {
      if (!r.battery) return "Pick battery health (from the phone)";
      if (!v && !r.oneImei) return "Add IMEI 2 from *#06# (or tick 1 IMEI)";
    }
    if (v && !/^\d{15}$/.test(v)) return "IMEI 2 must be 15 digits";
    if (v && v === r.imei) return "IMEI 2 is the same as IMEI 1 — scan the other barcode";
    if (v && existing.has(v)) return "IMEI 2 is already in the system — this phone was already added";
    if (v) { const k = rows.findIndex((o, j) => j !== i && (o.imei === v || o.imei2 === v)); if (k >= 0) return rows[k]!.imei === v ? `IMEI 2 is row ${k + 1}'s IMEI 1 — same phone read twice, remove row ${k + 1}` : `IMEI 2 is also in row ${k + 1} — check both phones with *#06#`; }
    return photoProblem(r?.condition ?? "New", rowPhotos[i]?.length ?? 0) || "OK";
  });
  const photoError = photoProblem(condition, photos.length);

  function trackingOk() {
    if (tracking.trim() && !carrier) return "Pick a carrier for the tracking number";
    if (tracking.trim() && !/^[A-Z0-9-]{4,40}$/.test(cleanTracking(tracking))) return "Tracking number looks too short — check it (4 to 40 letters/numbers)";
    // EMS: usually EA123456789JP, but only block clearly broken input (same rule as New Sale)
    if (carrier === "EMS" && tracking.trim() && !/^[A-Z0-9-]{8,40}$/.test(tracking.replace(/\s/g, "").toUpperCase())) return "Check the EMS number (letters and numbers only, from the EMS label)";
    return "";
  }

  /** Photos + tracking after the product exists; returns problems (product is already saved). */
  async function afterSave(productId: string, blobs: Blob[], batteryPct = "", phoneRam = "", secondImei = "") {
    const problems: string[] = [];
    if (secondImei) {
      const { error } = await db.rpc("set_product_imei2", { _product_id: productId, _imei2: secondImei });
      if (error) problems.push(`IMEI 2 not saved: ${error.message}`);
    }
    const extra: Record<string, string> = {};
    if (isBatteryStatus(batteryPct)) extra.battery = batteryPct;
    if (phoneRam) extra.ram = phoneRam;
    if (batteryPct && !isBatteryStatus(batteryPct)) {
      const { error } = await db.rpc("set_product_battery", { _product_id: productId, _battery: Number(batteryPct) });
      if (error) problems.push(`Battery health not saved: ${error.message}`);
    }
    try { await uploadProductPhotos(productId, blobs); } catch (e) { problems.push(e instanceof Error ? e.message : "Photos not saved"); }
    const allSpecs = { ...(isComputer && !bulk ? specs : {}), ...extra };
    if (Object.values(allSpecs).some(Boolean)) {
      const { error } = await db.rpc("set_product_specs", { _product_id: productId, _specs: allSpecs });
      if (error) problems.push(`${isComputer ? "Computer details" : "RAM / battery"} not saved: ${error.message}`);
    }
    if (tracking.trim()) {
      const { error } = await supabase.rpc("set_product_tracking", { _product_id: productId, _carrier: carrier, _tracking_number: tracking });
      if (error) problems.push(`Tracking not saved: ${error.message}`);
    }
    return problems;
  }

  /** purchase prices entered (one per phone) and whether each is on the invoice */
  function invoiceMatch(): { prices: number[]; ok: boolean[] } {
    const prices = bulk ? rows.map((r) => Number(r.purchase_price) || 0) : [Number(purchase) || 0];
    return { prices, ok: invoiceScan.state === "ok" && invoiceScan.prices ? matchPrices(prices, invoiceScan.prices) : prices.map(() => false) };
  }

  /** The invoice is optional. If one is added, only its file is checked here; the price check is shown as a hint. */
  function invoiceOk() {
    if (!invoiceFile) return "";
    if (invoiceFile.size > 10 * 1024 * 1024) return "Invoice file is too big (max 10 MB)";
    if (!/^(application\/pdf|image\/)/.test(invoiceFile.type)) return "Invoice must be a PDF or a photo";
    return "";
  }

  function invoiceMismatch() {
    if (invoiceScan.state !== "ok") return "";
    const { prices, ok } = invoiceMatch();
    const bad = prices.map((p, i) => ({ p, i })).filter((x) => x.p > 0 && !ok[x.i]);
    if (!bad.length) return "";
    return bulk
      ? `Purchase price does not match the invoice: ${bad.map((x) => `row ${x.i + 1} ¥${x.p.toLocaleString("ja-JP")}`).join(", ")}`
      : `Purchase price does not match the invoice: ¥${(prices[0] ?? 0).toLocaleString("ja-JP")} is not on the invoice`;
  }

  /** Upload the supplier invoice and link it to the saved products; returns problems. */
  async function saveInvoice(productIds: string[]): Promise<string[]> {
    if (!invoiceFile || !productIds.length || !me?.id) return [];
    try {
      const isPdf = invoiceFile.type === "application/pdf";
      const blob: Blob = isPdf ? invoiceFile : await compressImage(invoiceFile, 2200, 0.85);
      const path = `${me.id}/${crypto.randomUUID()}.${isPdf ? "pdf" : "jpg"}`;
      const up = await db.storage.from("invoices").upload(path, blob, { contentType: isPdf ? "application/pdf" : "image/jpeg" });
      if (up.error) throw up.error;
      const { error } = await db.rpc("add_purchase_invoice", {
        _shop: shopId || null, _supplier: supplier || null, _invoice_no: "", _invoice_date: null,
        _total: invoiceMatch().prices.reduce((a, b) => a + b, 0), _t_number: "", _file_path: path, _file_name: invoiceFile.name, _product_ids: productIds, _partial: false,
      });
      if (error) throw error;
      setInvoiceFile(null); setInvoiceScan({ state: "idle" });
      if (invoiceInput.current) invoiceInput.current.value = "";
      return [];
    } catch (e) {
      return [`Invoice not saved: ${e instanceof Error ? e.message : "upload failed"}`];
    }
  }

  const modelName = (id: string) => {
    const m = models.find((x) => x.id === id);
    return m ? `${m.brand} ${m.model}` : "";
  };

  function paymentOk() {
    if (supPay === "Partial" && paid === "") return "Enter the paid amount";
    return "";
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!staffCode) return setError("Your account has no staff code. Ask the owner to set one.");
    const supplierError = supplierProblem(supplier, activeSuppliers);
    if (supplierError) return setError(supplierError);
    if (!imei.trim()) return setError(kind === "phone" ? "Scan or type the IMEI first (at the top of the form)." : "Scan or type the IMEI / serial number first.");
    if (imeiError) return setError(`IMEI: ${imeiError}`);
    if (imei2Error) return setError(imei2Error);
    if (kind === "phone" && !battery) return setError("Pick the battery health shown on the phone (Settings → Battery). Don't guess 100%.");
    if (kind === "phone" && !imei2 && !oneImei) return setError("Type IMEI 2 from *#06#, or tick \"This phone has only one IMEI\".");
    if (similar.length && !sameOk) return setError("Check the warning about a possible double entry first");
    if (photoError) return setError(photoError);
    const te = trackingOk();
    if (te) return setError(te);
    const pe = paymentOk();
    if (pe) return setError(pe);
    const ie = invoiceOk();
    if (ie) return setError(ie);
    if (isComputer && (!specs.processor || !specs.ram)) return setError("Pick the processor and RAM for the computer");
    const parsed = schema.safeParse({
      shop_id: shopId,
      model_id: modelId,
      imei: imei.trim(),
      color,
      storage,
      condition,
      purchase_price: purchase === "" ? -1 : Number(purchase),
      selling_price: selling === "" ? -1 : Number(selling),
      supplier,
    });
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "Invalid input");
    const v = parsed.data;
    setBusy(true);
    const { data, error } = await supabase.rpc("add_product_with_supplier", {
      _shop_id: v.shop_id,
      _model_id: v.model_id,
      _imei: v.imei,
      _color: v.color,
      _storage: v.storage,
      _condition: v.condition,
      _purchase_price: v.purchase_price,
      _selling_price: v.selling_price,
      _supplier_id: v.supplier,
      _staff_code: staffCode,
      _supplier_payment: supPay,
      _paid_amount: supPay === "Partial" ? Number(paid) : (null as unknown as number),
    });
    if (error) {
      setBusy(false);
      return setError(error.message.includes("duplicate") ? "This IMEI or product code already exists" : error.message);
    }
    const problems = [...(await afterSave(data.id, photos.map((x) => x.blob), battery, isAndroid ? ram : "", imei2)), ...(await saveInvoice([data.id]))];
    setImei2(""); setSameOk(false); setOneImei(false);
    if (jan) void learnSku(jan, v.model_id, v.storage, v.color);
    setJan(""); setJanKnown(false);
    setSpecs(emptySpecs());
    setBattery("");
    setRam("");
    setBusy(false);
    setPostError(problems.length ? `Phone saved, but: ${problems.join("; ")}. Add them from the phone's details page.` : "");
    photos.forEach((x) => URL.revokeObjectURL(x.url));
    setPhotos([]);
    setTracking("");
    setCarrier("");
    setSaved([
      { product_code: data.product_code, model: modelName(v.model_id), storage: v.storage, selling_price: v.selling_price, imei: data.imei, color: data.color, condition: data.condition, purchase_date: jstDate(data.created_at), shop: shopLabelCode(shops, data.shop_id), battery: isBatteryStatus(battery) ? battery : battery ? Number(battery) : null, ram: isAndroid ? ram : isComputer ? specs.ram : "", cpu: isComputer ? [specs.processor, specs.generation].filter(Boolean).join(" ") : "" },
    ]);
    qc.invalidateQueries({ queryKey: ["stock"] });
    qc.invalidateQueries({ queryKey: ["suppliers"] });
    setImei("");
    setColor("");
    setPurchase("");
    setSelling("");
    setPaid("");
  }

  async function saveAll() {
    setError("");
    if (!shopId) return setError("Pick a shop");
    if (!staffCode) return setError("Your account has no staff code. Ask the owner to set one.");
    const supplierError = supplierProblem(supplier, activeSuppliers);
    if (supplierError) return setError(supplierError);
    const pe = paymentOk() || trackingOk() || invoiceOk();
    if (pe) return setError(pe);
    if (rows.length === 0) return setError("Add at least one phone");
    if (rowStatus.some((s) => s !== "OK")) return setError("Fix every row first — all rows must be OK");
    if (bulkSimilar.some((x) => x.length) && !sameOk) return setError("Check the warning about possible double entries first");
    setBusy(true);
    const items = rows.map((r) => ({
      ...r,
      imei: r.imei.trim(),
      purchase_price: Number(r.purchase_price),
      selling_price: Number(r.selling_price),
    }));
    const { data, error } = await supabase.rpc("add_products_bulk_with_supplier", {
      _shop_id: shopId,
      _supplier_id: supplier,
      _staff_code: staffCode,
      _supplier_payment: supPay,
      _paid_amount: supPay === "Partial" ? Number(paid) : (null as unknown as number),
      _items: items,
    });
    if (error) { setBusy(false); return setError(`Nothing was saved: ${error.message}`); }
    const problems: string[] = [];
    for (const [i, p] of (data ?? []).entries()) {
      const idx = rows.findIndex((r) => r.imei.trim() === p.imei);
      problems.push(...(await afterSave(p.id, (rowPhotos[idx >= 0 ? idx : i] ?? []).map((x) => x.blob), rows[idx >= 0 ? idx : i]?.battery ?? "", isAndroidModel(p.model_id) ? rows[idx >= 0 ? idx : i]?.ram ?? "" : "", rows[idx >= 0 ? idx : i]?.imei2 ?? "")).map((m) => `${p.product_code}: ${m}`));
    }
    problems.push(...(await saveInvoice((data ?? []).map((p) => p.id))));
    for (const r of rows) if (r.jan && r.model_id) void learnSku(r.jan, r.model_id, r.storage, r.color);
    setBusy(false);
    setPostError(problems.length ? `Products saved, but: ${problems.join("; ")}. Add them from each phone's details page.` : "");
    rowPhotos.flat().forEach((x) => URL.revokeObjectURL(x.url));
    setRowPhotos([[]]);
    setTracking("");
    setCarrier("");
    setSaved(
      (data ?? []).map((p) => ({
        product_code: p.product_code,
        model: modelName(p.model_id),
        storage: p.storage,
        selling_price: p.selling_price, imei: p.imei, color: p.color, condition: p.condition, purchase_date: jstDate(p.created_at), shop: shopLabelCode(shops, p.shop_id),
        battery: ((b) => isBatteryStatus(b) ? b! : Number(b) || null)(rows.find((r) => r.imei === p.imei)?.battery),
        ram: isAndroidModel(p.model_id) ? rows.find((r) => r.imei === p.imei)?.ram ?? "" : "",
      })),
    );
    qc.invalidateQueries({ queryKey: ["stock"] });
    qc.invalidateQueries({ queryKey: ["suppliers"] });
    setRows([emptyRow()]);
    setPaid("");
  }

  const setRow = (i: number, patch: Partial<BulkRow>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  if (saved) {
    return (
      <div className="space-y-4">
        <div className="no-print">
          <h1 className="text-2xl font-bold">{saved.length > 1 ? `${saved.length} products saved` : "Product saved"}</h1>
          {saved.length === 1 && (
            <p className="text-muted-foreground">
              Product code: <span className="font-mono font-semibold text-foreground">{saved[0]?.product_code}</span>
            </p>
          )}
          {postError && <p role="alert" className="font-semibold text-destructive">{postError}</p>}
        </div>
        {saved.length === 1 && saved[0] ? (
          <PrintLabel data={saved[0]} />
        ) : (
          <div className="print-area labels-sheet flex flex-wrap gap-2">
            {saved.map((l) => (
              <div key={l.product_code} className="labels-sheet-item">
                <PrintLabel data={l} />
              </div>
            ))}
          </div>
        )}
        <div className="no-print flex gap-2">
          <Button onClick={() => { printLabels(); for (const l of saved) logEvent("label_printed", "products", l.product_code, { product_code: l.product_code, imei: l.imei }); }}>{saved.length > 1 ? "Print all labels" : "Print Label"}</Button>
          <Button variant="outline" onClick={() => { setSaved(null); setPostError(""); }}>
            Add another
          </Button>
        </div>
      </div>
    );
  }

  const shared = (
    <>
      <Field label="Shop">
        <select aria-label="Purchase shop" className="field" value={shopId} disabled={!isOwner} onChange={(e) => setShopId(e.target.value)}>
          <option value="">Select shop</option>
          {shops.map((s) => (
            <option key={s.id} value={s.id}>{s.name}</option>
          ))}
        </select>
      </Field>
      <Field label="Supplier">
        <SupplierSelect value={supplier} onChange={setSupplier} />
      </Field>
      <Field label="Supplier payment">
        <select className="field" value={supPay} onChange={(e) => setSupPay(e.target.value)}>
          {SUPPLIER_PAYMENTS.map((p) => <option key={p}>{p}</option>)}
        </select>
      </Field>
      {supPay === "Partial" && (
        <Field label={bulk ? "Paid amount for all (¥)" : "Paid amount (¥)"}>
          <Input inputMode="numeric" value={paid} onChange={(e) => setPaid(e.target.value.replace(/\D/g, ""))} />
        </Field>
      )}
      <Field label="Shipping (optional)">
        <TrackingFields carrier={carrier} number={tracking} onCarrier={setCarrier} onNumber={setTracking} />
      </Field>
      <div className="space-y-2 rounded-md border p-3 sm:col-span-2">
        <Label htmlFor="invoice-file">Supplier invoice (optional — photo or PDF)</Label>
        <Input ref={invoiceInput} id="invoice-file" type="file" accept="application/pdf,image/*" onChange={(e) => pickInvoice(e.target.files?.[0] ?? null)} />
        <p className="text-xs text-muted-foreground">Optional. If you add it, the app reads the prices on it and shows whether the purchase prices are on the invoice.</p>
        {invoiceScan.state === "reading" && <p className="text-sm font-medium">Reading the prices on the invoice…</p>}
        {invoiceScan.state === "fail" && <p className="text-sm text-amber-700">Could not read the prices on this invoice. It will still be saved with the phones.</p>}
        {invoiceScan.state === "ok" && invoiceScan.prices && (() => {
          const { prices, ok } = invoiceMatch(); const filled = prices.filter((p) => p > 0).length;
          const shown = invoiceScan.prices.items.length ? invoiceScan.prices.items : [...new Set(invoiceScan.prices.amounts)];
          return (
            <div className="space-y-1 text-sm">
              <p className="text-xs text-muted-foreground">Prices on the invoice: {yenList(shown)}</p>
              {filled === 0 ? null : ok.every(Boolean)
                ? <p className="font-semibold text-emerald-700">✓ Purchase price{prices.length > 1 ? "s match" : " matches"} the invoice</p>
                : <p className="font-semibold text-amber-700">⚠ {invoiceMismatch()} (you can still save)</p>}
            </div>
          );
        })()}
        {bulk && invoiceFile && <p className="text-xs text-muted-foreground">This invoice will be linked to every product in this batch.</p>}
      </div>
    </>
  );

  return (
    <div className="space-y-4">
      <div className="page-toolbar">
        <h1 className="mr-auto text-2xl font-bold">Add Product</h1>
        <label className="flex items-center gap-2 text-sm font-medium">
          <input type="checkbox" checked={bulk} onChange={(e) => { setBulk(e.target.checked); setError(""); }} />
          Bulk mode
        </label>
      </div>
      <LoggedInStaff me={me} value={staffCode} onChange={(c) => setStaffCode(c)} onVerified={focusImei} />

      {!bulk ? (
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {shared}
            {activeCategories.length > 0 && (
              <Field label="Category">
                <select aria-label="Category" className="field" value={category} onChange={(e) => { setCategory(e.target.value); setBrand(""); setModelId(""); setStorage(""); setColor(""); }}>
                  <option value="">All categories</option>
                  {activeCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Field>
            )}
            <Field label={`${idLabel} (scan or type)`}>
              <Input
                ref={imeiRef}
                aria-label="IMEI"
                inputMode={kind === "phone" ? "numeric" : "text"}
                maxLength={40}
                autoComplete="off"
                lang="en"
                value={imei}
                onChange={(e) => { setImei(cleanId(e.target.value)); setScanProblem(""); setScanNote(""); setAutoFilled([]); setAlready(null); }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); void acceptImei(imei); } }}
                onPaste={(e) => { e.preventDefault(); void acceptImei(e.clipboardData.getData("text")); }}
                placeholder={kind === "phone" ? "Scan the IMEI barcode" : isComputer ? "Scan the serial number" : "Scan IMEI or serial"}
              />
              {scanProblem ? <p role="alert" className="text-xs font-semibold text-destructive">{scanProblem}</p> : imeiError && imei.length >= 15 && <p role="alert" className="text-xs text-destructive">{imeiError}</p>}
              {already && (
                <div role="alert" className="space-y-2 rounded-md border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
                  <p className="font-semibold">This IMEI is already in the system — it can't be added twice.</p>
                  <p>{already.models?.brand} {already.models?.model} · {already.storage} · {already.color} · {already.condition}{already.battery_health ? ` · Battery ${already.battery_health}%` : ""}</p>
                  <p>{already.product_code} · {yen(already.selling_price)} · Status: <strong>{already.status === "in_stock" ? "In stock" : already.status}</strong> · {already.shops?.name} · Added {jstDate(already.created_at)}</p>
                  <Link to="/product/$id" params={{ id: already.id }} className="inline-block font-semibold text-primary underline">Open this product (edit details / print label)</Link>
                </div>
              )}
              {scanNote && !scanProblem && <p className="text-xs text-primary">{scanNote}</p>}
              {kind === "phone" && (
                <div className="space-y-1 pt-1">
                  <Input aria-label="IMEI 2" className="font-mono" inputMode="numeric" maxLength={15} autoComplete="off" placeholder="IMEI 2 (dual-SIM phones — see *#06#)"
                    value={imei2} onChange={(e) => { setImei2(toHalfWidth(e.target.value).replace(/\D/g, "").slice(0, 15)); setSameOk(false); }} />
                  {imei2Error && <p role="alert" className="text-xs font-semibold text-destructive">{imei2Error}</p>}
                  {!imei2 && (
                    <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={oneImei} onChange={(e) => setOneImei(e.target.checked)} /> This phone has only one IMEI (*#06# shows one number)</label>
                  )}
                </div>
              )}
              {kind === "phone" && (
                <ImeiPhotoButton
                  onError={(m) => setScanProblem(m)}
                  onRead={async (found) => {
                    if (!found.length) return;
                    setScanProblem("");
                    await acceptImei(found[0]!);
                    if (found[1]) { setImei2(found[1]); setOneImei(false); }
                    setScanNote(found[1] ? `Read from photo: IMEI ${found[0]} and IMEI 2 ${found[1]}. Check they match the phone.` : `Read IMEI ${found[0]} from the photo. IMEI 2 was not found — type it, or tick "only one IMEI" if the phone has one.`);
                  }}
                />
              )}
              <CameraScan
                title={kind !== "phone" ? "Scanning for serial / IMEI" : !imei ? "Scanning for IMEI 1" : !imei2 ? "Scanning for IMEI 2" : "IMEI 1 and IMEI 2 scanned ✓"}
                actions={(close) => kind === "phone" && imei && !imei2 ? <Button type="button" variant="secondary" onClick={() => { setOneImei(true); close(); }}>This phone has only one IMEI</Button> : null}
                onScan={(c) => {
                  const t = toHalfWidth(c).trim().toUpperCase();
                  if (isJanCode(t)) { void acceptImei(c); return imeiNow.current.i1 ? "✓ Box barcode read. Now scan IMEI 2." : "✓ Box barcode read (model filled). Now scan IMEI 1."; }
                  if (kind !== "phone") { void acceptImei(c); return; }
                  const both = (t.match(/\d+/g) ?? []).find((r) => r.length === 30 && isValidImei(r.slice(0, 15)) && isValidImei(r.slice(15)));
                  if (both) { void acceptImei(both); setScanNote(`✓ Scanned IMEI 1 ${both.slice(0, 15)} and IMEI 2 ${both.slice(15)}.`); return; }
                  const v = extractImei(t).imei;
                  const cur = imeiNow.current;
                  if (!cur.i1 || cur.i2) {
                    if (cur.i2) setImei2("");
                    imeiNow.current = { i1: v, i2: "" };
                    void acceptImei(v);
                    if (existing.has(v)) return; // already in the system: close and show the warning
                    return `✓ Scanned IMEI 1: ${v}. Now scan IMEI 2 (the second IMEI barcode).`;
                  }
                  if (v === cur.i1) return `That is IMEI 1 again (${v}). Scan the other barcode: IMEI 2.`;
                  setImei2(v); setOneImei(false);
                  imeiNow.current = { ...cur, i2: v };
                  setScanNote(`✓ Scanned IMEI 1 ${cur.i1} and IMEI 2 ${v}.`);
                }}
                accept={(c) => { const t = toHalfWidth(c).trim().toUpperCase(); if (/^\d{8,13}$/.test(t) && isStoreCode(t)) return "That is a shop price-sticker barcode — scan the IMEI or the box JAN"; if (isJanCode(t)) return t === jan ? "Box barcode already read — now hold the IMEI barcode in the frame (cover the big box barcode with your finger)" : true; if (extractImei(t).imei) return true; if (kind !== "phone" && SERIAL_RE.test(t.replace(/\s/g, ""))) return true; return extractImei(t).problem || "Not an IMEI — keep scanning"; }} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Model (type a few letters or tap a brand)">
                <ModelPicker
                  ref={brandRef}
                  models={models as PickerModel[]}
                  categories={activeCategories}
                  categoryId={category}
                  value={modelId}
                  highlight={autoFilled.includes("model")}
                  onChange={(m) => {
                    if (m && m.id !== modelId) { setColor(""); setStorage(""); }
                    setBrand(m?.brand ?? ""); setModelId(m?.id ?? "");
                    if (m?.category_id && !category) setCategory(m.category_id);
                    setAutoFilled((a) => a.filter((x) => x !== "model"));
                  }}
                />
              </Field>
            </div>
            <Field label="Color">
              <div className={autoFilled.includes("color") ? "rounded-md ring-2 ring-amber-400" : ""}><ColorSelect value={color} onChange={(v) => { setColor(v); setAutoFilled((a) => a.filter((x) => x !== "color")); }} options={isComputer ? COMPUTER_COLORS : PHONE_COLORS} /></div>
            </Field>
            <Field label={isComputer ? "Storage (SSD / HDD)" : "Storage"}>
              <div className={autoFilled.includes("storage") ? "rounded-md ring-2 ring-amber-400" : ""}><OptionSelect label="Storage" value={storage} onChange={(v) => { setStorage(v); setAutoFilled((a) => a.filter((x) => x !== "storage")); }} options={isComputer ? COMPUTER_DISK : PHONE_STORAGE} placeholder="Select storage" /></div>
            </Field>
            {isComputer && (
              <>
                <Field label="Processor">
                  <OptionSelect label="Processor" value={specs.processor} onChange={(v) => setSpecs((s) => ({ ...s, processor: v }))} options={COMPUTER_PROCESSORS} placeholder="Select processor" />
                </Field>
                <Field label="Generation">
                  <OptionSelect label="Generation" value={specs.generation} onChange={(v) => setSpecs((s) => ({ ...s, generation: v }))} options={COMPUTER_GENERATIONS} placeholder="Select generation" />
                </Field>
                <Field label="RAM">
                  <OptionSelect label="RAM" value={specs.ram} onChange={(v) => setSpecs((s) => ({ ...s, ram: v }))} options={COMPUTER_RAM} placeholder="Select RAM" />
                </Field>
                <Field label="Display size">
                  <OptionSelect label="Display size" value={specs.display} onChange={(v) => setSpecs((s) => ({ ...s, display: v }))} options={COMPUTER_DISPLAY} placeholder="Select display size" />
                </Field>
              </>
            )}
            <Field label="Condition">
              <select className="field" value={condition} onChange={(e) => setCondition(e.target.value)}>
                {CONDITIONS.map((c) => <option key={c}>{c}</option>)}
              </select>
            </Field>
            {isAndroid && (
              <Field label="RAM">
                <OptionSelect label="RAM" value={ram} onChange={setRam} options={PHONE_RAM} placeholder="Select RAM" />
              </Field>
            )}
            <Field label="Battery health">
              <select className="field" aria-label="Battery health" value={battery} onChange={(e) => setBattery(e.target.value)}>
                <option value="">{kind === "phone" ? "Select (required)…" : "Not checked"}</option>
                {BATTERY_STATUSES.map((b) => <option key={b} value={b}>{b}</option>)}
                {BATTERY_OPTIONS.map((n) => <option key={n} value={n}>{n}%</option>)}
              </select>
            </Field>
            <Field label="Purchase price (¥) — required">
              <Input ref={purchaseRef} inputMode="numeric" value={purchase} onChange={(e) => setPurchase(e.target.value.replace(/\D/g, ""))} />
            </Field>
            <Field label="Selling price (¥) — required">
              <Input inputMode="numeric" value={selling} onChange={(e) => setSelling(e.target.value.replace(/\D/g, ""))} />
            </Field>
          </div>
          <Field label={`Condition photos (1–6${condition === "Used B" || condition === "Used C" ? ", at least 2 for " + condition : ""})`}>
            <PhotoPicker photos={photos} onChange={setPhotos} />
            {photoError && <p className="text-xs text-destructive">{photoError}</p>}
          </Field>
          {similar.length > 0 && (
            <div role="alert" className="space-y-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
              <p className="font-semibold">Is this the same phone as one already in stock?</p>
              <ul className="list-disc pl-5">{similar.map((d) => <li key={d.id}><Link className="font-semibold underline" to="/product/$id" params={{ id: d.id }}>{d.product_code}</Link> · IMEI {d.imei}</li>)}</ul>
              <p>Same model, storage, colour and IMEI model code in this shop. Dual-SIM phones have <strong>two IMEIs</strong>. Dial <strong>*#06#</strong> on this phone: if one of its IMEIs is listed above, it is <strong>already added — don't save</strong>. Otherwise type its IMEI 2 above, or tick the box.</p>
              <label className="flex items-center gap-2 font-semibold"><input type="checkbox" className="size-5" checked={sameOk} onChange={(e) => setSameOk(e.target.checked)} /> I checked with *#06# — this is a different phone</label>
            </div>
          )}
          {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm font-semibold text-destructive">{error}</p>}
          <Button type="submit" disabled={busy} className="w-full sm:w-auto">
            {busy ? "Saving…" : "Save Product"}
          </Button>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">{shared}</div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="keep-table w-full text-sm">
              <thead className="bg-muted text-left">
                <tr>
                  <th className="p-2">#</th>
                  <th className="p-2">Model</th>
                  <th className="p-2">IMEI / Serial</th>
                  <th className="p-2">Color</th>
                  <th className="p-2">Storage</th>
                  <th className="p-2">Cond.</th>
                  <th className="p-2">Battery</th>
                  <th className="p-2">RAM</th>
                  <th className="p-2">Purchase ¥</th>
                  <th className="p-2">Selling ¥</th>
                  <th className="p-2">Photos</th>
                  <th className="p-2">Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className="border-t align-top">
                    <td className="p-2">{i + 1}</td>
                    <td className="p-1">
                      <ModelPicker compact models={models as PickerModel[]} categories={activeCategories} value={r.model_id} onChange={(m) => setRow(i, { model_id: m?.id ?? "" })} />
                    </td>
                    <td className="p-1">
                      <Input
                        ref={el => { bulkImeiRefs.current[i] = el; }}
                        aria-label={`IMEI row ${i + 1}`}
                        className="min-w-40 font-mono"
                        inputMode="numeric"
                        maxLength={40}
                        autoComplete="off"
                        lang="en"
                        value={r.imei}
                        onChange={(e) => { const v = toHalfWidth(e.target.value).toUpperCase(); setRow(i, { imei: modelKind(r.model_id) === "phone" ? v.replace(/\D/g, "").slice(0, 32) : v.replace(/[^A-Z0-9-]/g, "").slice(0, 32) }); }}
                        onKeyDown={async (e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            if (!(await acceptRowImei(i, r.imei))) return;
                            if (i === rows.length - 1) setRows((rs) => [...rs, { ...emptyRow(), model_id: r.model_id, color: r.color, storage: r.storage, condition: r.condition, ram: r.ram, jan: r.jan, purchase_price: r.purchase_price, selling_price: r.selling_price }]);
                            else bulkImeiRefs.current[i + 1]?.focus();
                          }
                        }}
                      />
                      {modelKind(r.model_id) === "phone" && (
                        <Input aria-label={`IMEI 2 row ${i + 1}`} className="mt-1 min-w-40 font-mono text-xs" inputMode="numeric" maxLength={15} autoComplete="off" placeholder="IMEI 2 (dual SIM)"
                          value={r.imei2 ?? ""} onChange={(e) => setRow(i, { imei2: toHalfWidth(e.target.value).replace(/\D/g, "").slice(0, 15) })} />
                      )}
                      {modelKind(r.model_id) === "phone" && !r.imei2 && (
                        <label className="mt-1 flex items-center gap-1 text-xs"><input type="checkbox" checked={Boolean(r.oneImei)} onChange={(e) => setRow(i, { oneImei: e.target.checked })} /> 1 IMEI</label>
                      )}
                      {(bulkSimilar[i]?.length ?? 0) > 0 && <p className="mt-1 max-w-48 text-xs font-semibold text-amber-700">Maybe the same phone as {bulkSimilar[i]!.map((d) => d.product_code).join(", ")}</p>}
                    </td>
                    <td className="p-1"><div className="min-w-32"><ColorSelect value={r.color} onChange={(v) => setRow(i, { color: v })} options={modelKind(r.model_id) === "computer" ? COMPUTER_COLORS : PHONE_COLORS} /></div></td>
                    <td className="p-1"><select className="field min-w-24" aria-label="Storage" value={r.storage} onChange={(e) => setRow(i, { storage: e.target.value })}><option value="">—</option>{(modelKind(r.model_id) === "computer" ? COMPUTER_DISK : PHONE_STORAGE).map((o) => <option key={o} value={o}>{o}</option>)}{r.storage && !(modelKind(r.model_id) === "computer" ? COMPUTER_DISK : PHONE_STORAGE).includes(r.storage) && <option value={r.storage}>{r.storage}</option>}</select></td>
                    <td className="p-1">
                      <select className="field min-w-24" value={r.condition} onChange={(e) => setRow(i, { condition: e.target.value })}>
                        {CONDITIONS.map((c) => <option key={c}>{c}</option>)}
                      </select>
                    </td>
                    <td className="p-1"><select className="field min-w-28" aria-label="Battery health" value={r.battery ?? ""} onChange={(e) => setRow(i, { battery: e.target.value })}><option value="">Select…</option>{BATTERY_STATUSES.map((b) => <option key={b} value={b}>{b}</option>)}{BATTERY_OPTIONS.map((n) => <option key={n} value={n}>{n}%</option>)}</select></td>
                    <td className="p-1">{isAndroidModel(r.model_id) ? <select className="field min-w-20" aria-label={`RAM row ${i + 1}`} value={r.ram ?? ""} onChange={(e) => setRow(i, { ram: e.target.value })}><option value="">—</option>{PHONE_RAM.map((o) => <option key={o} value={o}>{o}</option>)}</select> : <span className="block p-2 text-xs text-muted-foreground">—</span>}</td>
                    <td className="p-1"><Input className="min-w-24" inputMode="numeric" value={r.purchase_price} onChange={(e) => setRow(i, { purchase_price: e.target.value.replace(/\D/g, "") })} /></td>
                    <td className="p-1"><Input className="min-w-24" inputMode="numeric" value={r.selling_price} onChange={(e) => setRow(i, { selling_price: e.target.value.replace(/\D/g, "") })} /></td>
                    <td className="p-1"><div className="min-w-32"><PhotoPicker compact photos={rowPhotos[i] ?? []} onChange={(ps) => setRowPhotos((all) => { const next = [...all]; next[i] = ps; return next; })} /></div></td>
                    <td className={`p-2 font-semibold whitespace-nowrap ${rowStatus[i] === "OK" ? "text-primary" : "text-destructive"}`}>
                      {rowStatus[i]}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ImeiPhotoButton
            multiple
            label="Add phones from IMEI photos (one photo per phone)"
            onError={(m) => setError(m)}
            onRead={async (found) => {
              if (!found.length) return;
              const [a, b0] = found;
              if (rowWithImei(a!) >= 0 || existing.has(a!)) { setError(`IMEI ${a} is already in this list or in the system — skipped.`); return; }
              const b = b0 && (rowWithImei(b0) >= 0 || existing.has(b0)) ? undefined : b0;
              if (b0 && !b) setError(`IMEI 2 ${b0} read from the photo is already used — left empty for IMEI ${a}. Type it from *#06#.`);
              setRows((rs) => {
                const idx = rs.findIndex((r) => !r.imei);
                const prev = [...rs].reverse().find((r) => r.imei);
                const base = idx >= 0 ? rs[idx]! : emptyRow();
                const row = { ...base, ...(prev && !base.model_id ? { model_id: prev.model_id, color: prev.color, storage: prev.storage, condition: prev.condition, ram: prev.ram, purchase_price: prev.purchase_price, selling_price: prev.selling_price } : {}), imei: a!, imei2: b ?? "", battery: "" };
                return idx >= 0 ? rs.map((r, j) => (j === idx ? row : r)) : [...rs, row];
              });
              const g = await guessFromImei(a!);
              if (g) setRows((rs) => rs.map((r) => (r.imei === a && r.model_id !== g.model_id ? { ...r, model_id: g.model_id, color: "", storage: "" } : r)));
            }}
          />
          <CameraScan
            label="Scan phones with camera"
            title={camStep.step === 2 && camStep.row >= 0 ? `Row ${camStep.row + 1}: scanning for IMEI 2` : `Row ${(rows.findIndex((r) => !r.imei) + 1) || rows.length + 1}: scanning for IMEI 1`}
            actions={() => camStep.step === 2 && camStep.row >= 0 ? (
              <Button type="button" variant="secondary" onClick={() => { setRow(camStep.row, { oneImei: true }); setCamStep({ row: -1, step: 1 }); }}>Only one IMEI — next phone</Button>
            ) : null}
            accept={(c) => { const t = toHalfWidth(c).trim().toUpperCase(); if (isJanCode(t) && rows.some((r) => r.jan === t && !r.imei)) return "Box barcode already read — now hold the IMEI barcode in the frame"; return isJanCode(t) || Boolean(extractImei(t).imei) || SERIAL_RE.test(t) || (extractImei(t).problem || "Not an IMEI — keep scanning"); }}
            onScan={(c) => {
              const t = toHalfWidth(c).trim().toUpperCase();
              const st = camStepRef.current;
              const v = extractImei(t).imei;
              const both = (t.match(/\d+/g) ?? []).find((r) => r.length === 30 && isValidImei(r.slice(0, 15)) && isValidImei(r.slice(15)));
              if (st.step === 2 && st.row >= 0 && v && !isJanCode(t)) {
                if (v === rowsRef.current[st.row]?.imei) return `Row ${st.row + 1}: that is IMEI 1 again. Scan the other barcode: IMEI 2.`;
                const k = rowWithImei(v, st.row);
                if (k >= 0) return `Already scanned in row ${k + 1}. Row ${st.row + 1}: scan this phone's IMEI 2.`;
                setRow(st.row, { imei2: v, oneImei: false });
                setCamStep({ row: -1, step: 1 });
                return `✓ Row ${st.row + 1}: IMEI 2 scanned (${v}). Next phone: scan IMEI 1.`;
              }
              // the camera keeps seeing the last phone's barcodes: never start a new row with an IMEI already in the list
              const first = both ? both.slice(0, 15) : v;
              if (first && rowWithImei(first) >= 0) return `Already scanned (row ${rowWithImei(first) + 1}). Hold the next phone's IMEI 1 barcode in the frame.`;
              if (both && rowWithImei(both.slice(15)) >= 0) return `Already scanned (row ${rowWithImei(both.slice(15)) + 1}). Hold the next phone's barcode in the frame.`;
              let i = rowsRef.current.findIndex((r) => !r.imei);
              if (i < 0) { i = rowsRef.current.length; setRows((rs) => [...rs, emptyRow()]); }
              const row = i;
              setTimeout(() => void acceptRowImei(row, both ? both.slice(0, 15) : c), 0);
              if (isJanCode(t)) return `✓ Row ${row + 1}: box barcode read. Now scan IMEI 1.`;
              if (both) { setTimeout(() => setRow(row, { imei2: both.slice(15) }), 0); return `✓ Row ${row + 1}: IMEI 1 and IMEI 2 scanned. Next phone: scan IMEI 1.`; }
              if (!v) return; // serial number (computer): one code per row
              setCamStep({ row, step: 2 });
              return `✓ Row ${row + 1}: IMEI 1 scanned (${v}). Now scan IMEI 2.`;
            }} />
          {bulkSimilar.some((x) => x.length) && (
            <div role="alert" className="space-y-2 rounded-lg border border-amber-400 bg-amber-50 p-3 text-sm text-amber-950">
              <p className="font-semibold">Possible double entry: some phones look like phones already in stock (same model, storage, colour and IMEI model code).</p>
              <p>Dual-SIM phones have two IMEIs. Dial <strong>*#06#</strong> on each phone: if the other IMEI shown is already in stock, it is the same phone — remove that row. Or type IMEI 2 in the row.</p>
              <label className="flex items-center gap-2 font-semibold"><input type="checkbox" className="size-5" checked={sameOk} onChange={(e) => setSameOk(e.target.checked)} /> I checked with *#06# — these are different phones</label>
            </div>
          )}
          {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm font-semibold text-destructive">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={() => setRows((rs) => [...rs, emptyRow()])}>Add row</Button>
            <Button variant="outline" disabled={rows.length <= 1} onClick={() => { setRows((rs) => rs.slice(0, -1)); setRowPhotos((all) => { all[rows.length - 1]?.forEach((x) => URL.revokeObjectURL(x.url)); return all.slice(0, rows.length - 1); }); }}>Remove last row</Button>
            <Button onClick={saveAll} disabled={busy}>{busy ? "Saving…" : `Save all (${rows.length})`}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <Label>{label}</Label>
      {children}
    </div>
  );
}
