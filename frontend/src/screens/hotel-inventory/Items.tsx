import { useCallback, useEffect, useRef, useState } from "react"

import { Barcode, Search } from "lucide-react"

import { hotelInventory } from "../../lib/api"
import { useT } from "../../lib/i18n"
import { serverError } from "../../lib/resource"
import { cn } from "../../lib/utils"
import { Button } from "../../components/ui/button"
import { Sheet } from "../../components/ui/sheet"
import {
  ActBanners,
  F,
  Form,
  LineEditor,
  LocSelect,
  SectionHead,
  Table,
  box,
  emptyLine,
  useAct,
  useFormState,
  type InventoryCtx,
  type Row,
} from "./shared"

export default function Items(ctx: InventoryCtx) {
  const { t } = useT()
  const [search, setSearch] = useState("")
  const [rows, setRows] = useState<Row[]>(ctx.items)
  const [stock, setStock] = useState<Row[]>([])
  const [openingLines, setOpeningLines] = useState(emptyLine())
  const { f, setF, set } = useFormState()

  const load = useCallback(async () => {
    const [it, st] = await Promise.all([
      hotelInventory.items(ctx.property, search),
      hotelInventory.stockList(ctx.property, null, search),
    ])
    setRows(it.rows)
    setStock(st.rows)
  }, [ctx.property, search])

  useEffect(() => {
    const timer = setTimeout(() => void load(), search ? 300 : 0)
    return () => clearTimeout(timer)
  }, [load])

  useEffect(() => {
    if (!search) setRows(ctx.items)
  }, [ctx.items, search])

  const { busy, msg, err, act, setMsg, setErr } = useAct(load)

  const [historyFor, setHistoryFor] = useState<Row | null>(null)
  const [history, setHistory] = useState<Row | null>(null)
  const openHistory = async (r: Row) => {
    setHistoryFor(r)
    setHistory(null)
    try {
      setHistory((await ctx.post("pms_master.hotel_inventory.item_detail", { item: String(r.name) })) as Row)
    } catch (e) {
      setErr(t(serverError(e)))
    }
  }

  const canRequisition = ctx.allowed("Inventory Purchase Order", "create_requisition", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])
  const createFromLow = async () => {
    try {
      const rows = (await ctx.post("pms_master.hotel_inventory.low_stock", {})) as Row[]
      const list = (Array.isArray(rows) ? rows : []).filter((r) => r.status !== "OK")
      if (!list.length) {
        setMsg(t("Nothing is below its reorder level."))
        return
      }
      const byLoc = new Map<string, Row[]>()
      for (const r of list) {
        const loc = String(r.location ?? "")
        byLoc.set(loc, [...(byLoc.get(loc) ?? []), r])
      }
      let created = 0
      for (const [loc, locRows] of byLoc) {
        const locRow = ctx.locations.find((l) => String(l.name) === loc)
        const dept = String(locRow?.department ?? "") || "General Store"
        await ctx.post("pms_master.hotel_inventory.create_requisition", {
          department: dept,
          location: loc || null,
          reason: "Auto-reorder from low stock",
          rows: locRows.map((r) => {
            const suggested =
              Number(r.reorder_qty || 0) > 0
                ? Number(r.reorder_qty)
                : Number(r.min_level || 0) - Number(r.qty_on_hand || 0)
            return { item: String(r.item), qty_requested: suggested > 0 ? suggested : 1 }
          }),
        })
        created++
      }
      setMsg(t("{n} requisition draft(s) created from low stock.", { n: created }))
    } catch (e) {
      setErr(t(serverError(e)))
    }
  }

  const [scanning, setScanning] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const stopScan = useCallback(() => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop())
    streamRef.current = null
    setScanning(false)
  }, [])
  useEffect(() => () => streamRef.current?.getTracks().forEach((tr) => tr.stop()), [])
  const startScan = async () => {
    const Detector = (
      window as unknown as {
        BarcodeDetector?: new (o: { formats: string[] }) => {
          detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]>
        }
      }
    ).BarcodeDetector
    if (!Detector || !navigator.mediaDevices?.getUserMedia) {
      const code = window.prompt(t("Scan or enter a barcode"))
      if (code?.trim()) setSearch(code.trim())
      return
    }
    setScanning(true)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      streamRef.current = stream
      for (let i = 0; i < 20 && !videoRef.current; i++) await new Promise((r) => setTimeout(r, 50))
      const video = videoRef.current
      if (!video) throw new Error("camera unavailable")
      video.srcObject = stream
      await video.play().catch(() => undefined)
      const detector = new Detector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "qr_code"] })
      const loop = async (): Promise<void> => {
        if (!streamRef.current) return
        try {
          const codes = await detector.detect(video)
          const code = codes[0]?.rawValue
          if (code) {
            setSearch(code)
            stopScan()
            return
          }
        } catch {
          /* keep trying until the camera is closed */
        }
        if (streamRef.current) setTimeout(() => void loop(), 250)
      }
      void loop()
    } catch (e) {
      stopScan()
      setErr(t(serverError(e)))
    }
  }

  const editItem = (r: Row) =>
    setF({
      item_code: String(r.item_code ?? ""),
      item_name: String(r.item_name ?? ""),
      item_type: String(r.item_type ?? "Consumable"),
      base_uom: String(r.base_uom ?? ""),
      purchase_uom: String(r.purchase_uom ?? ""),
      category: String(r.category ?? ""),
      default_supplier: String(r.default_supplier ?? ""),
      default_purchase_cost: String(r.default_purchase_cost ?? ""),
      barcode: String(r.barcode ?? ""),
      brand: String(r.brand ?? ""),
      tax_rate: r.tax_rate == null ? "" : String(r.tax_rate),
      track_expiry: r.track_expiry ? "1" : "0",
      track_batch: r.track_batch ? "1" : "0",
      is_active: r.is_active ? "1" : "0",
      name_doc: String(r.name ?? ""),
      item_name_doc: String(r.item_name ?? ""),
    })

  return (
    <div className="space-y-4">
      <SectionHead title="Items">
        {t(
          "Everything the general stores stock. Set minimum and reorder levels per location below, after the first receipt.",
        )}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <div className="relative w-64">
        <Search
          className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-zinc-400"
          aria-hidden
        />
        <input
          className={cn(box, "w-full ps-9")}
          placeholder={t("Search items…")}
          value={search}
          aria-label={t("Search items")}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <Button variant="outline" onClick={() => void startScan()}>
        <Barcode className="size-4" /> {t("Scan")}
      </Button>
      <Table
        rows={rows}
        cols={[
          { key: "item_code", label: "Code / SKU" },
          { key: "item_name", label: "Item" },
          { key: "item_type", label: "Type" },
          { key: "category", label: "Category" },
          { key: "base_uom", label: "Base unit" },
          { key: "default_purchase_cost", label: "Default cost", format: "money" },
          { key: "is_active", label: "Active", format: "bool" },
        ]}
        actions={(r) => (
          <>
            <Button variant="outline" className="px-2 py-1 text-sm" onClick={() => void openHistory(r)}>
              {t("History")}
            </Button>
            {ctx.canManage && (
              <Button variant="outline" className="px-2 py-1 text-sm" disabled={busy} onClick={() => editItem(r)}>
                {t("Edit")}
              </Button>
            )}
          </>
        )}
        emptyText={t("No items yet. Add the first store item below.")}
      />
      {ctx.canManage && (
        <Form
          title={f.item_name_doc ? t("Edit item") : t("New item")}
          submit={t("Save item")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.save_item", {
                item_code: f.item_code,
                item_name: f.item_name,
                base_uom: f.base_uom,
                category: f.category || null,
                item_type: f.item_type || "Consumable",
                default_supplier: f.default_supplier || null,
                purchase_uom: f.purchase_uom || null,
                issue_uom: f.issue_uom || null,
                default_purchase_cost: Number(f.default_purchase_cost || 0),
                barcode: f.barcode || null,
                brand: f.brand || null,
                tax_rate: f.tax_rate ? Number(f.tax_rate) : null,
                track_expiry: f.track_expiry === "1" ? 1 : 0,
                track_batch: f.track_batch === "1" ? 1 : 0,
                is_active: f.is_active === "0" ? 0 : 1,
                name: f.name_doc || null,
              }),
            )
          }
        >
          <F label={t("Item code / SKU")}>
            <input className={box} required value={f.item_code ?? ""} onChange={set("item_code")} />
          </F>
          <F label={t("Item name")}>
            <input className={box} required value={f.item_name ?? ""} onChange={set("item_name")} />
          </F>
          <F label={t("Type")}>
            <select className={box} value={f.item_type ?? "Consumable"} onChange={set("item_type")}>
              {["Consumable", "Non-consumable", "Durable Asset", "Linen", "Equipment", "Maintenance Spare Part"].map(
                (x) => (
                  <option key={x}>{x}</option>
                ),
              )}
            </select>
          </F>
          <F label={t("Base unit")}>
            <select className={box} required value={f.base_uom ?? ""} onChange={set("base_uom")}>
              <option value="">{t("Unit…")}</option>
              {ctx.uoms.map((u) => (
                <option key={String(u.name)} value={String(u.name)}>
                  {String(u.uom_name)}
                </option>
              ))}
            </select>
          </F>
          <F label={t("Purchase unit")}>
            <select className={box} value={f.purchase_uom ?? ""} onChange={set("purchase_uom")}>
              <option value="">{t("Same as base")}</option>
              {ctx.uoms.map((u) => (
                <option key={String(u.name)} value={String(u.name)}>
                  {String(u.uom_name)}
                </option>
              ))}
            </select>
          </F>
          <F label={t("Category")}>
            <select className={box} value={f.category ?? ""} onChange={set("category")}>
              <option value="">{t("None")}</option>
              {ctx.categories.map((c) => (
                <option key={String(c.name)} value={String(c.name)}>
                  {String(c.category_name)}
                </option>
              ))}
            </select>
          </F>
          <F label={t("Default supplier")}>
            <select className={box} value={f.default_supplier ?? ""} onChange={set("default_supplier")}>
              <option value="">{t("None")}</option>
              {ctx.vendors.map((v) => (
                <option key={String(v.name)} value={String(v.name)}>
                  {String(v.vendor_name)}
                </option>
              ))}
            </select>
          </F>
          <F label={t("Default cost")}>
            <input
              className={box}
              type="number"
              step="any"
              min="0"
              value={f.default_purchase_cost ?? ""}
              onChange={set("default_purchase_cost")}
            />
          </F>
          <F label={t("Barcode")}>
            <input className={box} value={f.barcode ?? ""} onChange={set("barcode")} />
          </F>
          <F label={t("Brand")}>
            <input className={box} value={f.brand ?? ""} onChange={set("brand")} />
          </F>
          <F label={t("Tax rate %")}>
            <input className={box} type="number" step="any" value={f.tax_rate ?? ""} onChange={set("tax_rate")} />
          </F>
          <F label={t("Track expiry")}>
            <select className={box} value={f.track_expiry ?? "0"} onChange={set("track_expiry")}>
              <option value="0">{t("No")}</option>
              <option value="1">{t("Yes")}</option>
            </select>
          </F>
          <F label={t("Track batch")}>
            <select className={box} value={f.track_batch ?? "0"} onChange={set("track_batch")}>
              <option value="0">{t("No")}</option>
              <option value="1">{t("Yes")}</option>
            </select>
          </F>
          <F label={t("Active")}>
            <select className={box} value={f.is_active ?? "1"} onChange={set("is_active")}>
              <option value="1">{t("Yes")}</option>
              <option value="0">{t("No")}</option>
            </select>
          </F>
        </Form>
      )}
      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{t("Stock by location")}</h3>
          {canRequisition && (
            <Button variant="outline" className="px-2 py-1 text-sm" disabled={busy} onClick={() => void createFromLow()}>
              {t("Create requisition from low stock")}
            </Button>
          )}
        </div>
        <Table
          rows={stock}
          cols={[
            { key: "item_name", label: "Item" },
            { key: "location_name", label: "Location" },
            { key: "qty_on_hand", label: "Qty on hand" },
            { key: "min_level", label: "Minimum" },
            { key: "reorder_level", label: "Reorder at" },
            { key: "reorder_qty", label: "Reorder qty" },
            { key: "status", label: "Status", format: "status" },
            { key: "value", label: "Value", format: "money" },
          ]}
          emptyText={t("No stock yet — it appears after the first goods receipt.")}
        />
      </div>
      {ctx.canManage && (
        <>
          <Form
            title={t("Set stock levels")}
            submit={t("Save levels")}
            onSubmit={() =>
              void act(() =>
                ctx.post("pms_master.hotel_inventory.set_stock_levels", {
                  location: f.lvl_loc,
                  item: f.lvl_item,
                  min_level: f.lvl_min === "" || f.lvl_min == null ? null : Number(f.lvl_min),
                  reorder_level: f.lvl_reorder === "" || f.lvl_reorder == null ? null : Number(f.lvl_reorder),
                  reorder_qty: f.lvl_qty === "" || f.lvl_qty == null ? null : Number(f.lvl_qty),
                }),
              )
            }
          >
            <LocSelect locations={ctx.locations} value={f.lvl_loc ?? ""} onChange={set("lvl_loc")} label={t("Location")} />
            <F label={t("Item")}>
              <select className={box} required value={f.lvl_item ?? ""} onChange={set("lvl_item")}>
                <option value="">{t("Item…")}</option>
                {ctx.items.map((i) => (
                  <option key={String(i.name)} value={String(i.name)}>
                    {String(i.item_name)} ({String(i.item_code)})
                  </option>
                ))}
              </select>
            </F>
            <F label={t("Minimum level")}>
              <input className={box} type="number" step="any" min="0" value={f.lvl_min ?? ""} onChange={set("lvl_min")} />
            </F>
            <F label={t("Reorder at")}>
              <input className={box} type="number" step="any" min="0" value={f.lvl_reorder ?? ""} onChange={set("lvl_reorder")} />
            </F>
            <F label={t("Reorder qty")}>
              <input className={box} type="number" step="any" min="0" value={f.lvl_qty ?? ""} onChange={set("lvl_qty")} />
            </F>
          </Form>
          <Form
            title={t("Opening stock (creates an adjustment draft for approval)")}
            submit={t("Record opening stock")}
            onSubmit={() =>
              void act(() =>
                ctx.post("pms_master.hotel_inventory.create_adjustment", {
                  location: f.open_loc,
                  reason_code: "Opening Stock",
                  notes: "Opening stock",
                  rows: openingLines
                    .filter((l) => l.item)
                    .map((l) => ({ item: l.item, actual_qty: l.qty })),
                }),
              )
            }
          >
            <LocSelect locations={ctx.locations} value={f.open_loc ?? ""} onChange={set("open_loc")} label={t("Location")} />
            <LineEditor items={ctx.items} lines={openingLines} setLines={setOpeningLines} />
          </Form>
        </>
      )}

      {historyFor && (
        <Sheet
          wide
          title={String(historyFor.item_name ?? "")}
          description={`${String(historyFor.item_code ?? "")} · ${String(historyFor.item_type ?? "")}`}
          onClose={() => {
            setHistoryFor(null)
            setHistory(null)
          }}
        >
          {!history ? (
            <p className="text-sm text-zinc-500">{t("Loading…")}</p>
          ) : (
            <div className="space-y-5">
              <div>
                <h3 className="mb-2 font-semibold">{t("Stock by location")}</h3>
                <Table
                  rows={(history.stock as Row[]) ?? []}
                  cols={[
                    { key: "location_name", label: "Location" },
                    { key: "qty_on_hand", label: "Qty on hand" },
                    { key: "min_level", label: "Minimum" },
                    { key: "reorder_level", label: "Reorder at" },
                    { key: "reorder_qty", label: "Reorder qty" },
                  ]}
                  emptyText={t("No stock recorded yet.")}
                />
              </div>
              <div>
                <h3 className="mb-2 font-semibold">{t("Suppliers & pricing")}</h3>
                <Table
                  rows={(history.suppliers as Row[]) ?? []}
                  cols={[
                    { key: "supplier_name", label: "Supplier" },
                    { key: "purchase_uom", label: "Unit" },
                    { key: "unit_price", label: "Unit price", format: "money" },
                    { key: "lead_time_days", label: "Lead time (days)" },
                    { key: "is_preferred", label: "Preferred", format: "bool" },
                  ]}
                  emptyText={t("No supplier pricing yet.")}
                />
              </div>
              <div>
                <h3 className="mb-2 font-semibold">{t("Recent movements")}</h3>
                <Table
                  rows={
                    ((history.ledger as Row)?.rows as Row[] | undefined) ??
                    ((history.ledger as Row[]) ?? [])
                  }
                  cols={[
                    { key: "posted_at", label: "Posted", format: "date" },
                    { key: "location_name", label: "Location" },
                    { key: "qty_change", label: "Change", format: "signed" },
                    { key: "unit_cost", label: "Unit cost", format: "money" },
                    { key: "reason", label: "Reason" },
                    { key: "reference_name", label: "Reference" },
                  ]}
                  emptyText={t("No movements yet.")}
                />
              </div>
            </div>
          )}
        </Sheet>
      )}

      {scanning && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-black/70 p-4">
          <video ref={videoRef} autoPlay playsInline muted className="max-h-[70vh] w-full max-w-lg rounded-xl bg-black" />
          <p className="text-sm text-white">{t("Point the camera at the item barcode…")}</p>
          <Button variant="outline" onClick={stopScan}>
            {t("Cancel")}
          </Button>
        </div>
      )}
    </div>
  )
}
