/* Hotel Inventory: general stores (housekeeping, linen, amenities,
   maintenance...). The kitchen keeps its own Inventory screen; this one
   follows the same conventions - server decides, screen shows stock
   before the move, one history ledger behind everything. */

import { useCallback, useEffect, useState, type ReactNode } from "react"
import { Download, Plus, RefreshCw, X } from "lucide-react"
import { call, getCurrentProperty, hotelInventory } from "../lib/api"
import { serverError } from "../lib/resource"
import { useAuth } from "../lib/auth"
import { downloadCsv } from "../lib/csv"
import { Button } from "../components/ui/button"
import { cn } from "../lib/utils"

type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any -- server rows vary by tab

const box = "rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
const lbl = "block text-xs font-semibold uppercase tracking-wide text-zinc-500 mb-1"
const badge = (s: string) =>
  s === "Posted" || s === "Approved" || s === "Completed" || s === "Fully Received" || s === "OK"
    ? "bg-emerald-100 text-emerald-800"
    : s === "LOW" || s === "REORDER" || s === "Partially Received" || s === "In Transit" || s === "Submitted"
      ? "bg-amber-100 text-amber-800"
      : s === "OUT" || s === "NEGATIVE" || s === "Rejected" || s === "Cancelled" || s === "Disposed"
        ? "bg-rose-100 text-rose-800"
        : "bg-zinc-100 text-zinc-700"

function Table({ rows, cols, actions }: {
  rows: Row[]; cols?: string[]; actions?: (r: Row) => ReactNode
}) {
  if (!rows.length) return <p className="rounded-2xl border border-dashed border-zinc-300 p-8 text-center text-zinc-400">Nothing here yet.</p>
  const keys = cols ?? Object.keys(rows[0]).filter((k) => !k.startsWith("_"))
  return (
    <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white">
      <table className="w-full text-sm">
        <thead className="border-b border-zinc-200 bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
          <tr>{keys.map((k) => <th key={k} className="px-3 py-2">{k.replace(/_/g, " ")}</th>)}{actions && <th className="px-3 py-2">Actions</th>}</tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {rows.map((r, i) => (
            <tr key={String(r.name ?? i)} className="align-top">
              {keys.map((k) => (
                <td key={k} className="px-3 py-2 tabular-nums">
                  {k === "status" && r[k] != null
                    ? <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", badge(String(r[k])))}>{String(r[k])}</span>
                    : k === "qty_on_hand" || k === "qty_change"
                      ? <span className={cn("font-semibold", Number(r[k]) < 0 ? "text-rose-600" : "")}>{String(r[k])}</span>
                      : String(r[k] ?? "")}
                </td>
              ))}
              {actions && <td className="px-3 py-2"><div className="flex flex-wrap gap-1">{actions(r)}</div></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Form({ title, children, onSubmit, submit = "Save" }: {
  title: string; children: ReactNode; onSubmit: () => void; submit?: string
}) {
  return (
    <form className="rounded-2xl border border-zinc-200 bg-white p-4" onSubmit={(e) => { e.preventDefault(); onSubmit() }}>
      <h3 className="mb-3 font-semibold text-zinc-800">{title}</h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
      <div className="mt-4"><Button type="submit">{submit}</Button></div>
    </form>
  )
}

const F = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block"><span className={lbl}>{label}</span>{children}</label>
)

interface Line { item: string; qty: number; qty2?: number; price?: number; text?: string; expiry?: string }

function LineEditor({ items, lines, setLines, secondLabel, priceLabel }: {
  items: Row[]; lines: Line[]; setLines: (l: Line[]) => void
  secondLabel?: string; priceLabel?: string
}) {
  const set = (i: number, patch: Partial<Line>) =>
    setLines(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  return (
    <div className="space-y-2 sm:col-span-2 lg:col-span-3">
      {lines.map((l, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2">
          <select className={box} value={l.item} required onChange={(e) => set(i, { item: e.target.value })}>
            <option value="">Item…</option>
            {items.map((it) => <option key={String(it.name)} value={String(it.name)}>{String(it.item_name)} ({String(it.item_code)})</option>)}
          </select>
          <input className={cn(box, "w-28")} type="number" step="any" min="0" required placeholder="Qty"
            value={l.qty || ""} onChange={(e) => set(i, { qty: Number(e.target.value) })} aria-label="Quantity" />
          {secondLabel && (
            <input className={cn(box, "w-28")} type="number" step="any" min="0" placeholder={secondLabel}
              value={l.qty2 ?? ""} onChange={(e) => set(i, { qty2: Number(e.target.value) })} aria-label={secondLabel} />
          )}
          {priceLabel && (
            <input className={cn(box, "w-32")} type="number" step="any" min="0" placeholder={priceLabel}
              value={l.price ?? ""} onChange={(e) => set(i, { price: Number(e.target.value) })} aria-label={priceLabel} />
          )}
          <input className={cn(box, "w-36")} placeholder="Batch / note (optional)" value={l.text ?? ""}
            onChange={(e) => set(i, { text: e.target.value })} aria-label="Batch or note" />
          <Button type="button" variant="outline" onClick={() => setLines(lines.filter((_, j) => j !== i))}>
            <X className="size-4" /></Button>
        </div>
      ))}
      <Button type="button" variant="outline" className="px-2 py-1 text-xs"
        onClick={() => setLines([...lines, { item: "", qty: 0 }])}>
        <Plus className="size-4" /> Add line</Button>
    </div>
  )
}

const emptyLine = (): Line[] => [{ item: "", qty: 0 }]

export default function HotelInventory() {
  const { allowed, roles } = useAuth()
  const property = getCurrentProperty()
  const initialTab = new URLSearchParams(window.location.search).get("t") || "dashboard"
  const [tab, setTab] = useState(initialTab)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dash, setDash] = useState<Row | null>(null)
  const [items, setItems] = useState<Row[]>([])
  const [locations, setLocations] = useState<Row[]>([])
  const [categories, setCategories] = useState<Row[]>([])
  const [uoms, setUoms] = useState<Row[]>([])
  const [vendors, setVendors] = useState<Row[]>([])
  const [stock, setStock] = useState<Row[]>([])
  const [ledger, setLedger] = useState<Row[]>([])
  const [docs, setDocs] = useState<Row[]>([])
  const [wastageDocs, setWastageDocs] = useState<Row[]>([])
  const [search, setSearch] = useState("")
  const [reportName, setReportName] = useState("current_stock")
  const [reportRows, setReportRows] = useState<Row[]>([])
  const [events, setEvents] = useState<Row[]>([])
  const [bills, setBills] = useState<Row[]>([])

  const act = async (fn: () => Promise<unknown>, ok = "Done.") => {
    setBusy(true); setErr(null)
    try { await fn(); setMsg(ok); await reload() }
    catch (e) { setErr(serverError(e)) } finally { setBusy(false) }
  }
  const post = (method: string, params: Record<string, unknown>) =>
    call(method, { property, ...params })

  const reload = useCallback(async () => {
    try {
      const [it, lc, ct, um, vd, st, ld, ev, bl, wst] = await Promise.all([
        hotelInventory.items(property, search),
        hotelInventory.locations(property),
        hotelInventory.categories(property),
        hotelInventory.uoms(property),
        call<{ vendors: Row[] }>("pms_master.payables.vendors", { property }).then((r) => r.vendors).catch(() => []),
        hotelInventory.stockList(property, null, search),
        hotelInventory.ledger(property),
        call<{ rows: Row[] }>("pms_master.hotel_inventory.financial_events", { property, page: 1, page_length: 100 }).catch(() => ({ rows: [] })),
        call<{ bills: Row[] }>("pms_master.payables.vendor_bills", { property, status: "open" }).catch(() => ({ bills: [] })),
        call<{ rows: Row[] }>("pms_master.hotel_inventory.wastages", { property, page: 1, page_length: 100 }).catch(() => ({ rows: [] })),
      ])
      setItems(it.rows); setLocations(lc); setCategories(ct); setUoms(um); setVendors(vd)
      setStock(st.rows); setLedger(ld.rows); setEvents((ev as Row).rows as Row[]); setBills(bl.bills); setWastageDocs(wst.rows)
      setDash(await hotelInventory.dashboard(property) as Row)
      const listFor: Record<string, string> = {
        requisitions: "pms_master.hotel_inventory.requisitions",
        "purchase-orders": "pms_master.hotel_inventory.purchase_orders",
        grn: "pms_master.hotel_inventory.goods_receipts",
        transfers: "pms_master.hotel_inventory.transfers",
        issues: "pms_master.hotel_inventory.issues",
        returns: "pms_master.hotel_inventory.returns_list",
        adjustments: "pms_master.hotel_inventory.adjustments",
        counts: "pms_master.hotel_inventory.stock_counts",
        wastage: "pms_master.hotel_inventory.wastages",
        assets: "pms_master.hotel_inventory.assets",
      }
      if (listFor[tab]) {
        const r = await call<{ rows: Row[] }>(listFor[tab], { property, page: 1, page_length: 100 })
        setDocs(r.rows)
      }
    } catch (e) { setErr(serverError(e)) }
  }, [property, search, tab])

  useEffect(() => { void reload() }, [reload])

  useEffect(() => {
    if (tab !== "reports") return
    hotelInventory.report(property, reportName)
      .then((r) => setReportRows(r.rows)).catch((e) => setErr(serverError(e)))
  }, [tab, reportName, property])

  const locOpts = (includeSystem = true) => locations.filter((l) => includeSystem || !l.is_system)
  const locSelect = (value: string, onChange: (v: string) => void, label: string) => (
    <F label={label}><select className={box} value={value} required onChange={(e) => onChange(e.target.value)}>
      <option value="">Location…</option>
      {locOpts().map((l) => <option key={String(l.name)} value={String(l.name)}>{String(l.location_name)}</option>)}
    </select></F>
  )

  const [f, setF] = useState<Record<string, string>>({})
  const set = (k: string) => (v: string) => setF((s) => ({ ...s, [k]: v }))
  const [lines, setLines] = useState<Line[]>(emptyLine())
  const [lines2, setLines2] = useState<Line[]>(emptyLine())

  const canManage = allowed("Inventory Item", "manage_items", ["Hotel Admin", "System Manager", "Storekeeper"])
  const canView = allowed("Inventory Item", "view_inventory", ["Finance", "Hotel Admin", "System Manager"])

  const tabs = [
    ["dashboard", "Dashboard"], ["items", "Items"], ["masters", "Categories · Units · Locations"],
    ["suppliers", "Suppliers"], ["requisitions", "Requisitions"], ["purchase-orders", "Purchase Orders"],
    ["grn", "Goods Received"], ["transfers", "Transfers"], ["issues", "Issues & Consumption"],
    ["returns", "Returns"], ["adjustments", "Adjustments & Wastage"], ["counts", "Stock Audits"],
    ["assets", "Assets"], ["ledger", "Ledger"], ["finance", "Finance Events"], ["reports", "Reports"],
  ] as const

  const docActions = (kind: string) => (r: Row) => {
    const name = String(r.name)
    const btn = (label: string, fn: () => Promise<unknown>) => (
      <Button key={label} variant="outline" className="px-2 py-1 text-xs" disabled={busy} onClick={() => void act(fn)}>{label}</Button>
    )
    if (kind === "requisitions") return r.status === "Draft"
      ? btn("Submit", () => post("pms_master.hotel_inventory.submit_requisition", { requisition: name }))
      : r.status === "Submitted" ? btn("Approve", () => post("pms_master.hotel_inventory.approve_requisition", { requisition: name }))
        : null
    if (kind === "purchase-orders") return r.status === "Draft"
      ? btn("Approve", () => post("pms_master.hotel_inventory.approve_purchase_order", { purchase_order: name }))
      : r.status === "Approved" ? btn("Send", () => post("pms_master.hotel_inventory.send_purchase_order", { purchase_order: name }))
        : null
    if (kind === "transfers") return r.status === "Draft"
      ? btn("Approve", () => post("pms_master.hotel_inventory.approve_transfer", { transfer: name }))
      : r.status === "Approved" ? btn("Dispatch", () => post("pms_master.hotel_inventory.dispatch_transfer", { transfer: name }))
        : r.status === "In Transit" || r.status === "Partially Received"
          ? btn("Receive all", () => post("pms_master.hotel_inventory.receive_transfer", { transfer: name, rows: [] }))
          : null
    if (kind === "issues") return r.status === "Draft"
      ? btn("Dispatch", () => post("pms_master.hotel_inventory.dispatch_issue", { issue: name }))
      : r.status === "Dispatched" ? btn("Confirm receipt", () => post("pms_master.hotel_inventory.receive_issue", { issue: name, rows: [] }))
        : null
    if (kind === "returns") return r.status === "Draft"
      ? btn("Approve", () => post("pms_master.hotel_inventory.approve_return", { return_doc: name }))
      : r.status === "Approved" ? btn("Post return", () => post("pms_master.hotel_inventory.post_return", { return_doc: name }))
        : null
    if (kind === "adjustments") return r.status === "Draft"
      ? btn("Approve", () => post("pms_master.hotel_inventory.approve_adjustment", { adjustment: name }))
      : r.status === "Approved" ? btn("Post", () => post("pms_master.hotel_inventory.post_adjustment", { adjustment: name }))
        : null
    if (kind === "counts") return r.status === "Draft" || r.status === "Counting"
      ? btn("Submit", () => post("pms_master.hotel_inventory.submit_stock_count", { count: name }))
      : r.status === "Submitted" ? btn("Approve", () => post("pms_master.hotel_inventory.approve_stock_count", { count: name }))
        : r.status === "Approved" ? btn("Post count", () => post("pms_master.hotel_inventory.post_stock_count", { count: name }))
        : null
    return null
  }

  const wastageActions = (r: Row) => {
    const name = String(r.name)
    return r.status === "Draft" ? (
      <Button variant="outline" className="px-2 py-1 text-xs" disabled={busy}
        onClick={() => void act(() => post("pms_master.hotel_inventory.approve_wastage", { wastage: name }))}>Approve</Button>
    ) : r.status === "Approved" ? (
      <Button variant="outline" className="px-2 py-1 text-xs" disabled={busy}
        onClick={() => void act(() => post("pms_master.hotel_inventory.post_wastage", { wastage: name }))}>Post wastage</Button>
    ) : null
  }

  const exportReport = () => {
    if (!reportRows.length) return
    const cols = Object.keys(reportRows[0]).filter((k) => !k.startsWith("_"))
    downloadCsv(`hotel-inventory-${reportName}`, cols,
      reportRows.map((r) => cols.map((c) => (r[c] == null ? "" : String(r[c])))))
  }

  const stat = (label: string, value: unknown) => (
    <div className="rounded-2xl border border-zinc-200 bg-white p-4">
      <div className="text-xs uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-900">{String(value ?? "—")}</div>
    </div>
  )

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold text-zinc-900">Hotel Inventory</h1>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
          General stores — kitchen stock stays under F&amp;B · Kitchen Inventory</span>
        <input className={cn(box, "ms-auto w-52")} placeholder="Search items…" value={search}
          onChange={(e) => setSearch(e.target.value)} aria-label="Search items" />
        <Button variant="outline" onClick={() => void reload()}><RefreshCw className="size-4" /> Refresh</Button>
        {canManage && (
          <Button variant="outline" onClick={() => void act(() => post("pms_master.hotel_inventory.seed_defaults", {}), "Defaults ready.")}>
            Setup defaults</Button>
        )}
      </div>
      {msg && <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{msg}</div>}
      {err && <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-sm text-rose-700">{err}</div>}

      <div className="flex flex-wrap gap-1">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" onClick={() => setTab(id)}
            className={cn("rounded-full px-3 py-1.5 text-sm", tab === id ? "bg-zinc-900 text-white" : "bg-zinc-100 text-zinc-700 hover:bg-zinc-200")}>
            {label}</button>
        ))}
      </div>

      {!canView && !canManage && roles.length > 0 && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          Your role can open this module as far as your permissions allow. If a button is missing, ask your Hotel Admin in Staff &amp; Access.
        </p>
      )}

      {tab === "dashboard" && dash && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {stat("Registered items", dash.total_items)}
            {stat("Stock value", dash.stock_value)}
            {stat("Purchases this month", dash.purchases_this_month)}
            {stat("In transit (qty)", dash.in_transit_qty)}
            {stat("Low stock", dash.low_stock)}
            {stat("Out / negative", dash.out_of_stock)}
            {stat("Pending requisitions", dash.pending_requisitions)}
            {stat("Pending purchase orders", dash.pending_purchase_orders)}
            {stat("Pending stock audits", dash.pending_stock_audits)}
            {stat("Expense policy", dash.policy)}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div><h3 className="mb-2 font-semibold">Needs attention</h3>
              <Table rows={[...(dash.low_stock_rows ?? []), ...(dash.out_rows ?? [])]}
                cols={["item_name", "location_name", "qty_on_hand", "status"]} /></div>
            <div><h3 className="mb-2 font-semibold">Department consumption</h3>
              <Table rows={dash.department_consumption ?? []} /></div>
            <div><h3 className="mb-2 font-semibold">Category value</h3>
              <Table rows={dash.category_value ?? []} /></div>
            <div><h3 className="mb-2 font-semibold">Recent movement</h3>
              <Table rows={dash.recent ?? []}
                cols={["posted_at", "item_name", "location_name", "qty_change", "reason", "reference_name"]} /></div>
          </div>
        </div>
      )}

      {tab === "items" && (
        <div className="space-y-4">
          <Table rows={items} cols={["item_code", "item_name", "item_type", "category", "base_uom", "default_purchase_cost", "is_active"]} />
          {canManage && (
            <Form title={f.item_name_doc ? "Edit item" : "New item"} submit="Save item"
              onSubmit={() => void act(() => post("pms_master.hotel_inventory.save_item", {
                item_code: f.item_code, item_name: f.item_name, base_uom: f.base_uom,
                category: f.category || null, item_type: f.item_type || "Consumable",
                default_supplier: f.default_supplier || null,
                purchase_uom: f.purchase_uom || null, issue_uom: f.issue_uom || null,
                default_purchase_cost: Number(f.default_purchase_cost || 0),
                barcode: f.barcode || null, brand: f.brand || null,
                tax_rate: f.tax_rate ? Number(f.tax_rate) : null,
                track_expiry: f.track_expiry === "1" ? 1 : 0,
                track_batch: f.track_batch === "1" ? 1 : 0,
                is_active: f.is_active === "0" ? 0 : 1,
                name: f.name_doc || null,
              }))}>
              <F label="Item code / SKU"><input className={box} required value={f.item_code ?? ""} onChange={(e) => set("item_code")(e.target.value)} /></F>
              <F label="Item name"><input className={box} required value={f.item_name ?? ""} onChange={(e) => set("item_name")(e.target.value)} /></F>
              <F label="Type"><select className={box} value={f.item_type ?? "Consumable"} onChange={(e) => set("item_type")(e.target.value)}>
                {["Consumable", "Non-consumable", "Durable Asset", "Linen", "Equipment", "Maintenance Spare Part"].map((t) => <option key={t}>{t}</option>)}
              </select></F>
              <F label="Base unit"><select className={box} required value={f.base_uom ?? ""} onChange={(e) => set("base_uom")(e.target.value)}>
                <option value="">Unit…</option>{uoms.map((u) => <option key={String(u.name)} value={String(u.name)}>{String(u.uom_name)}</option>)}</select></F>
              <F label="Purchase unit"><select className={box} value={f.purchase_uom ?? ""} onChange={(e) => set("purchase_uom")(e.target.value)}>
                <option value="">Same as base</option>{uoms.map((u) => <option key={String(u.name)} value={String(u.name)}>{String(u.uom_name)}</option>)}</select></F>
              <F label="Category"><select className={box} value={f.category ?? ""} onChange={(e) => set("category")(e.target.value)}>
                <option value="">None</option>{categories.map((c) => <option key={String(c.name)} value={String(c.name)}>{String(c.category_name)}</option>)}</select></F>
              <F label="Default supplier"><select className={box} value={f.default_supplier ?? ""} onChange={(e) => set("default_supplier")(e.target.value)}>
                <option value="">None</option>{vendors.map((v) => <option key={String(v.name)} value={String(v.name)}>{String(v.vendor_name)}</option>)}</select></F>
              <F label="Default cost"><input className={box} type="number" step="any" min="0" value={f.default_purchase_cost ?? ""} onChange={(e) => set("default_purchase_cost")(e.target.value)} /></F>
              <F label="Barcode"><input className={box} value={f.barcode ?? ""} onChange={(e) => set("barcode")(e.target.value)} /></F>
              <F label="Brand"><input className={box} value={f.brand ?? ""} onChange={(e) => set("brand")(e.target.value)} /></F>
              <F label="Tax rate %"><input className={box} type="number" step="any" value={f.tax_rate ?? ""} onChange={(e) => set("tax_rate")(e.target.value)} /></F>
              <F label="Track expiry / batch"><select className={box} value={f.track_expiry ?? "0"} onChange={(e) => { set("track_expiry")(e.target.value); set("track_batch")(e.target.value) }}>
                <option value="0">No</option><option value="1">Yes</option></select></F>
            </Form>
          )}
          <div><h3 className="mb-2 font-semibold">Stock by location</h3>
            <Table rows={stock} cols={["item_name", "location_name", "qty_on_hand", "min_level", "reorder_level", "reorder_qty", "status", "value"]} /></div>
        </div>
      )}

      {tab === "masters" && (
        <div className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <div><h3 className="mb-2 font-semibold">Categories</h3><Table rows={categories} cols={["category_name", "parent_category", "is_active"]} /></div>
            <div><h3 className="mb-2 font-semibold">Units of measurement</h3><Table rows={uoms} cols={["uom_code", "uom_name", "is_base"]} /></div>
            <div><h3 className="mb-2 font-semibold">Storage locations</h3><Table rows={locations} cols={["location_code", "location_name", "location_type", "department"]} /></div>
          </div>
          {canManage && (
            <>
              <Form title="New category" submit="Add category" onSubmit={() => void act(() =>
                post("pms_master.hotel_inventory.save_category", { category_name: f.cat_name, parent_category: f.cat_parent || null }))}>
                <F label="Category name"><input className={box} required value={f.cat_name ?? ""} onChange={(e) => set("cat_name")(e.target.value)} /></F>
                <F label="Parent"><select className={box} value={f.cat_parent ?? ""} onChange={(e) => set("cat_parent")(e.target.value)}>
                  <option value="">None</option>{categories.map((c) => <option key={String(c.name)} value={String(c.name)}>{String(c.category_name)}</option>)}</select></F>
              </Form>
              <Form title="New unit + conversion (e.g. 1 Carton = 24 Bottles)" submit="Save unit"
                onSubmit={() => void act(async () => {
                  const u = await post("pms_master.hotel_inventory.save_uom", { uom_code: f.uom_code, uom_name: f.uom_name }) as Row
                  if (f.conv_from && f.conv_to && f.conv_factor) {
                    await post("pms_master.hotel_inventory.save_uom_conversion", {
                      from_uom: f.conv_from, to_uom: f.conv_to, factor: Number(f.conv_factor) })
                  }
                  return u
                })}>
                <F label="Unit code"><input className={box} required value={f.uom_code ?? ""} onChange={(e) => set("uom_code")(e.target.value)} /></F>
                <F label="Unit name"><input className={box} required value={f.uom_name ?? ""} onChange={(e) => set("uom_name")(e.target.value)} /></F>
                <F label="Conversion from"><select className={box} value={f.conv_from ?? ""} onChange={(e) => set("conv_from")(e.target.value)}>
                  <option value="">None</option>{uoms.map((u) => <option key={String(u.name)} value={String(u.name)}>{String(u.uom_name)}</option>)}</select></F>
                <F label="Conversion to"><select className={box} value={f.conv_to ?? ""} onChange={(e) => set("conv_to")(e.target.value)}>
                  <option value="">None</option>{uoms.map((u) => <option key={String(u.name)} value={String(u.name)}>{String(u.uom_name)}</option>)}</select></F>
                <F label="1 From = … To"><input className={box} type="number" step="any" value={f.conv_factor ?? ""} onChange={(e) => set("conv_factor")(e.target.value)} /></F>
              </Form>
              <Form title="New storage location" submit="Add location" onSubmit={() => void act(() =>
                post("pms_master.hotel_inventory.save_location", {
                  location_name: f.loc_name, location_code: f.loc_code,
                  parent_location: f.loc_parent || null, location_type: f.loc_type || "Store",
                  department: f.loc_dept || null }))}>
                <F label="Location name"><input className={box} required value={f.loc_name ?? ""} onChange={(e) => set("loc_name")(e.target.value)} /></F>
                <F label="Location code"><input className={box} required value={f.loc_code ?? ""} onChange={(e) => set("loc_code")(e.target.value)} /></F>
                <F label="Type"><select className={box} value={f.loc_type ?? "Store"} onChange={(e) => set("loc_type")(e.target.value)}>
                  {["Store", "Department", "Floor Store"].map((t) => <option key={t}>{t}</option>)}</select></F>
                <F label="Parent location"><select className={box} value={f.loc_parent ?? ""} onChange={(e) => set("loc_parent")(e.target.value)}>
                  <option value="">None</option>{locOpts(false).map((l) => <option key={String(l.name)} value={String(l.name)}>{String(l.location_name)}</option>)}</select></F>
                <F label="Department"><input className={box} value={f.loc_dept ?? ""} onChange={(e) => set("loc_dept")(e.target.value)} /></F>
              </Form>
            </>
          )}
        </div>
      )}

      {tab === "suppliers" && (
        <div className="space-y-4">
          <p className="text-sm text-zinc-600">Suppliers are the hotel&apos;s Vendors — the same list and bills as Finance → Payables. Add a supplier there (or below), then map items to suppliers from the item&apos;s default supplier.</p>
          <Table rows={vendors} cols={["vendor_name", "supplier_code", "expense_category", "payment_terms_days", "tax_id", "disabled"]} />
          <Form title="New supplier" submit="Add supplier" onSubmit={() => void act(() =>
            call("pms_master.payables.save_vendor", {
              property, vendor_name: f.sup_name, expense_category: f.sup_cat || "Housekeeping Supplies",
              payment_terms_days: Number(f.sup_terms || 30), tax_id: f.sup_tax || null,
              supplier_code: f.sup_code || null, address: f.sup_addr || null }))}>
            <F label="Supplier name"><input className={box} required value={f.sup_name ?? ""} onChange={(e) => set("sup_name")(e.target.value)} /></F>
            <F label="Supplier code"><input className={box} value={f.sup_code ?? ""} onChange={(e) => set("sup_code")(e.target.value)} /></F>
            <F label="Expense category"><select className={box} value={f.sup_cat ?? "Housekeeping Supplies"} onChange={(e) => set("sup_cat")(e.target.value)}>
              {["Housekeeping Supplies", "Food & Beverage Supplies", "Linen & Laundry", "Repairs & Maintenance", "Utilities", "Other"].map((c) => <option key={c}>{c}</option>)}</select></F>
            <F label="Payment terms (days)"><input className={box} type="number" value={f.sup_terms ?? "30"} onChange={(e) => set("sup_terms")(e.target.value)} /></F>
            <F label="Tax ID"><input className={box} value={f.sup_tax ?? ""} onChange={(e) => set("sup_tax")(e.target.value)} /></F>
            <F label="Address"><input className={box} value={f.sup_addr ?? ""} onChange={(e) => set("sup_addr")(e.target.value)} /></F>
          </Form>
        </div>
      )}

      {tab === "requisitions" && (
        <div className="space-y-4">
          <Table rows={docs} actions={docActions("requisitions")} />
          <Form title="New purchase requisition" submit="Create draft" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_requisition", {
              department: f.req_dept, location: f.req_loc || null, required_date: f.req_date || null,
              reason: f.req_reason || null,
              rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty_requested: l.qty })) }))}>
            <F label="Department"><input className={box} required value={f.req_dept ?? ""} onChange={(e) => set("req_dept")(e.target.value)} /></F>
            {locSelect(f.req_loc ?? "", set("req_loc"), "Requesting location")}
            <F label="Required by"><input className={box} type="date" value={f.req_date ?? ""} onChange={(e) => set("req_date")(e.target.value)} /></F>
            <F label="Reason"><input className={box} value={f.req_reason ?? ""} onChange={(e) => set("req_reason")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines} setLines={setLines} />
          </Form>
        </div>
      )}

      {tab === "purchase-orders" && (
        <div className="space-y-4">
          <Table rows={docs} cols={["name", "status", "supplier", "expected_delivery_date", "grand_total"]}
            actions={docActions("purchase-orders")} />
          <Form title="New purchase order (draft — no stock, no money yet)" submit="Create PO" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_purchase_order", {
              supplier: f.po_supplier, delivery_location: f.po_loc || null,
              expected_delivery_date: f.po_date || null,
              rows: lines.filter((l) => l.item).map((l) => ({
                item: l.item, qty_ordered: l.qty, unit_price: l.price || 0 })) }))}>
            <F label="Supplier"><select className={box} required value={f.po_supplier ?? ""} onChange={(e) => set("po_supplier")(e.target.value)}>
              <option value="">Supplier…</option>{vendors.map((v) => <option key={String(v.name)} value={String(v.name)}>{String(v.vendor_name)}</option>)}</select></F>
            {locSelect(f.po_loc ?? "", set("po_loc"), "Delivery location")}
            <F label="Expected delivery"><input className={box} type="date" value={f.po_date ?? ""} onChange={(e) => set("po_date")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines} setLines={setLines} priceLabel="Unit price" />
          </Form>
        </div>
      )}

      {tab === "grn" && (
        <div className="space-y-4">
          <Table rows={docs} cols={["name", "purchase_order", "supplier", "invoice_no", "vendor_bill", "destination_location", "receipt_date"]}
            actions={(r) => {
              const name = String(r.name)
              return (
                <span className="flex gap-1">
                  <select className={cn(box, "w-40")} defaultValue="" aria-label="Vendor bill"
                    onChange={(e) => { if (e.target.value) setF((s) => ({ ...s, [`bill_${name}`]: e.target.value })) }}>
                    <option value="">Link bill…</option>
                    {bills.map((b) => <option key={String(b.name)} value={String(b.name)}>{String(b.vendor_name)} · {String(b.bill_number ?? b.name)}</option>)}
                  </select>
                  <Button variant="outline" className="px-2 py-1 text-xs" disabled={busy}
                    onClick={() => void act(() => post("pms_master.hotel_inventory.link_vendor_bill",
                      { grn: name, vendor_bill: f[`bill_${name}`] }))}>Link</Button>
                </span>
              )
            }} />
          <Form title="Receive goods (GRN) — stock increases only here" submit="Post GRN" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.post_goods_receipt", {
              destination_location: f.grn_loc, purchase_order: f.grn_po || null,
              invoice_no: f.grn_inv || null, idempotency_key: `ui-${Date.now()}`,
              rows: lines.filter((l) => l.item).map((l) => ({
                item: l.item, qty_received: l.qty, qty_accepted: l.qty2 ?? l.qty,
                unit_cost: l.price ?? null, batch_no: l.text || null, expiry_date: l.expiry || null })) }))}>
            {locSelect(f.grn_loc ?? "", set("grn_loc"), "Destination location")}
            <F label="Purchase order (optional if allowed)"><input className={box} value={f.grn_po ?? ""} onChange={(e) => set("grn_po")(e.target.value)} placeholder="HPO-2026-00001" /></F>
            <F label="Supplier invoice no"><input className={box} value={f.grn_inv ?? ""} onChange={(e) => set("grn_inv")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines} setLines={setLines} secondLabel="Accepted" priceLabel="Cost / stock unit" />
          </Form>
        </div>
      )}

      {tab === "transfers" && (
        <div className="space-y-4">
          <Table rows={docs} actions={docActions("transfers")} />
          <Form title="New stock transfer" submit="Create transfer" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_transfer", {
              source_location: f.tr_src, destination_location: f.tr_dst,
              rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty_requested: l.qty })) }))}>
            {locSelect(f.tr_src ?? "", set("tr_src"), "From")}
            {locSelect(f.tr_dst ?? "", set("tr_dst"), "To")}
            <LineEditor items={items} lines={lines} setLines={setLines} />
          </Form>
        </div>
      )}

      {tab === "issues" && (
        <div className="space-y-4">
          <Table rows={docs} actions={docActions("issues")} />
          <Form title="Issue stock to a department location" submit="Create issue" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_issue", {
              source_location: f.is_src, destination_location: f.is_dst, department: f.is_dept || null,
              purpose: f.is_purpose || null,
              rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty_issued: l.qty })) }))}>
            {locSelect(f.is_src ?? "", set("is_src"), "From store")}
            {locSelect(f.is_dst ?? "", set("is_dst"), "To department location")}
            <F label="Department"><input className={box} value={f.is_dept ?? ""} onChange={(e) => set("is_dept")(e.target.value)} /></F>
            <F label="Purpose"><input className={box} value={f.is_purpose ?? ""} onChange={(e) => set("is_purpose")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines} setLines={setLines} />
          </Form>
          <Form title="Record actual consumption (expense lands here, per policy)" submit="Record consumption" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.record_consumption", {
              location: f.co_loc, department: f.co_dept || null, issue: f.co_issue || null,
              rows: lines2.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty })) }))}>
            {locSelect(f.co_loc ?? "", set("co_loc"), "Consumed at")}
            <F label="Department"><input className={box} value={f.co_dept ?? ""} onChange={(e) => set("co_dept")(e.target.value)} /></F>
            <F label="Issue ref (optional)"><input className={box} value={f.co_issue ?? ""} onChange={(e) => set("co_issue")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines2} setLines={setLines2} />
          </Form>
        </div>
      )}

      {tab === "returns" && (
        <div className="space-y-4">
          <Table rows={docs} actions={docActions("returns")} />
          <Form title="Return stock (damaged goes to Quarantine, never back to shelves)" submit="Create return" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_return", {
              from_location: f.rt_from, to_location: f.rt_to, department: f.rt_dept || null,
              reason: f.rt_reason || null,
              rows: lines.filter((l) => l.item).map((l) => ({
                item: l.item, qty_returned: l.qty, condition: l.text || "Usable" })) }))}>
            {locSelect(f.rt_from ?? "", set("rt_from"), "Returning from")}
            {locSelect(f.rt_to ?? "", set("rt_to"), "Back to")}
            <F label="Department"><input className={box} value={f.rt_dept ?? ""} onChange={(e) => set("rt_dept")(e.target.value)} /></F>
            <F label="Reason"><input className={box} value={f.rt_reason ?? ""} onChange={(e) => set("rt_reason")(e.target.value)} /></F>
            <p className="text-xs text-zinc-500 sm:col-span-2 lg:col-span-3">
              In the line note write the condition: Usable, Damaged, or For Supplier Return.</p>
            <LineEditor items={items} lines={lines} setLines={setLines} />
          </Form>
        </div>
      )}

      {tab === "adjustments" && (
        <div className="space-y-4">
          <Table rows={docs} actions={docActions("adjustments")} />
          <Form title="Stock adjustment (counted quantity on the shelf)" submit="Create adjustment" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_adjustment", {
              location: f.adj_loc, reason_code: f.adj_reason || "Physical Count Difference",
              notes: f.adj_notes || null,
              rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, actual_qty: l.qty })) }))}>
            {locSelect(f.adj_loc ?? "", set("adj_loc"), "Location")}
            <F label="Reason"><select className={box} value={f.adj_reason ?? "Physical Count Difference"} onChange={(e) => set("adj_reason")(e.target.value)}>
              {["Physical Count Difference", "Damaged Items", "Lost Items", "Expired Items", "Theft", "Data Correction", "Opening Stock", "Other"].map((r) => <option key={r}>{r}</option>)}</select></F>
            <F label="Notes (required when stock changes)"><input className={box} value={f.adj_notes ?? ""} onChange={(e) => set("adj_notes")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines} setLines={setLines} />
          </Form>
          <h3 className="font-semibold">Wastage</h3>
          <Table rows={wastageDocs} actions={wastageActions} />
          <Form title="Record wastage (expired / damaged stock destroyed)" submit="Create wastage" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_wastage", {
              location: f.ws_loc, reason: f.ws_reason,
              rows: lines2.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty })) }))}>
            {locSelect(f.ws_loc ?? "", set("ws_loc"), "Location")}
            <F label="Reason"><input className={box} required value={f.ws_reason ?? ""} onChange={(e) => set("ws_reason")(e.target.value)} /></F>
            <LineEditor items={items} lines={lines2} setLines={setLines2} />
          </Form>
        </div>
      )}

      {tab === "counts" && (
        <div className="space-y-4">
          <Table rows={docs} actions={docActions("counts")} />
          <Form title="Start a stock count (snapshot taken now — counting moves no stock)" submit="Start count" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.create_stock_count", {
              location: f.ct_loc, category: f.ct_cat || null, blind_count: f.ct_blind === "1" ? 1 : 0 }))}>
            {locSelect(f.ct_loc ?? "", set("ct_loc"), "Location")}
            <F label="Category (blank = all)"><select className={box} value={f.ct_cat ?? ""} onChange={(e) => set("ct_cat")(e.target.value)}>
              <option value="">All items</option>{categories.map((c) => <option key={String(c.name)} value={String(c.name)}>{String(c.category_name)}</option>)}</select></F>
            <F label="Blind counting"><select className={box} value={f.ct_blind ?? "0"} onChange={(e) => set("ct_blind")(e.target.value)}>
              <option value="0">Counters see expected</option><option value="1">Blind</option></select></F>
          </Form>
          <Form title="Enter counted quantities" submit="Enter count" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.enter_count", {
              count: f.ct_name,
              rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, counted_qty: l.qty })) }))}>
            <F label="Count reference"><input className={box} required value={f.ct_name ?? ""} onChange={(e) => set("ct_name")(e.target.value)} placeholder="HCNT-2026-00001" /></F>
            <LineEditor items={items} lines={lines} setLines={setLines} />
          </Form>
        </div>
      )}

      {tab === "assets" && (
        <div className="space-y-4">
          <Table rows={docs} cols={["name", "asset_name", "serial_number", "status", "assigned_department", "purchase_cost", "warranty_expiry"]} />
          <Form title="Register an asset" submit="Register" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.register_asset", {
              asset_name: f.as_name, serial_number: f.as_serial || null, item: f.as_item || null,
              brand_model: f.as_brand || null, purchase_reference: f.as_pref || null,
              purchase_date: f.as_date || null, purchase_cost: Number(f.as_cost || 0),
              warranty_expiry: f.as_warr || null, assigned_department: f.as_dept || null,
              assigned_location: f.as_loc || null }))}>
            <F label="Asset name"><input className={box} required value={f.as_name ?? ""} onChange={(e) => set("as_name")(e.target.value)} /></F>
            <F label="Serial number"><input className={box} value={f.as_serial ?? ""} onChange={(e) => set("as_serial")(e.target.value)} /></F>
            <F label="Item (optional)"><select className={box} value={f.as_item ?? ""} onChange={(e) => set("as_item")(e.target.value)}>
              <option value="">None</option>{items.map((i) => <option key={String(i.name)} value={String(i.name)}>{String(i.item_name)}</option>)}</select></F>
            <F label="Brand / model"><input className={box} value={f.as_brand ?? ""} onChange={(e) => set("as_brand")(e.target.value)} /></F>
            <F label="Purchase reference"><input className={box} value={f.as_pref ?? ""} onChange={(e) => set("as_pref")(e.target.value)} /></F>
            <F label="Purchase date"><input className={box} type="date" value={f.as_date ?? ""} onChange={(e) => set("as_date")(e.target.value)} /></F>
            <F label="Purchase cost"><input className={box} type="number" step="any" value={f.as_cost ?? ""} onChange={(e) => set("as_cost")(e.target.value)} /></F>
            <F label="Warranty expiry"><input className={box} type="date" value={f.as_warr ?? ""} onChange={(e) => set("as_warr")(e.target.value)} /></F>
            <F label="Department"><input className={box} value={f.as_dept ?? ""} onChange={(e) => set("as_dept")(e.target.value)} /></F>
          </Form>
          <Form title="Assign / reassign an asset" submit="Assign" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.assign_asset", {
              asset: f.as_target, assigned_department: f.as_dept2 || null,
              assigned_location: f.as_loc2 || null }))}>
            <F label="Asset reference"><input className={box} required value={f.as_target ?? ""} onChange={(e) => set("as_target")(e.target.value)} placeholder="HAST-00001" /></F>
            <F label="Department"><input className={box} value={f.as_dept2 ?? ""} onChange={(e) => set("as_dept2")(e.target.value)} /></F>
            {locSelect(f.as_loc2 ?? "", set("as_loc2"), "Location")}
          </Form>
          <Form title="Record maintenance" submit="Record" onSubmit={() => void act(() =>
            post("pms_master.hotel_inventory.record_asset_maintenance", {
              asset: f.mt_asset, description: f.mt_desc, maintenance_type: f.mt_type || "Routine",
              cost: Number(f.mt_cost || 0), maintenance_date: f.mt_date || null }))}>
            <F label="Asset reference"><input className={box} required value={f.mt_asset ?? ""} onChange={(e) => set("mt_asset")(e.target.value)} /></F>
            <F label="What was done"><input className={box} required value={f.mt_desc ?? ""} onChange={(e) => set("mt_desc")(e.target.value)} /></F>
            <F label="Type"><select className={box} value={f.mt_type ?? "Routine"} onChange={(e) => set("mt_type")(e.target.value)}>
              {["Routine", "Repair", "Inspection", "Other"].map((t) => <option key={t}>{t}</option>)}</select></F>
            <F label="Cost"><input className={box} type="number" step="any" value={f.mt_cost ?? ""} onChange={(e) => set("mt_cost")(e.target.value)} /></F>
            <F label="Date"><input className={box} type="date" value={f.mt_date ?? ""} onChange={(e) => set("mt_date")(e.target.value)} /></F>
          </Form>
        </div>
      )}

      {tab === "ledger" && <Table rows={ledger} />}
      {tab === "finance" && (
        <div className="space-y-3">
          <p className="text-sm text-zinc-600">
            Every money event references its stock document. Transfers create no event. Policy:{" "}
            <strong>{String(dash?.policy ?? "")}</strong> — change it in Settings → Hotel Inventory.</p>
          <Table rows={events} cols={["name", "event_type", "source_name", "amount", "status", "erpnext_journal_entry"]}
            actions={(r) => ["Posted", "Failed"].includes(String(r.status)) && !r.erpnext_journal_entry ? (
              <Button variant="outline" className="px-2 py-1 text-xs" disabled={busy}
                onClick={() => void act(() => post("pms_master.hotel_inventory.post_financial_event_to_erpnext", { event: String(r.name) }))}>
                Post to ERPNext</Button>
            ) : null} />
        </div>
      )}
      {tab === "reports" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select className={box} value={reportName} onChange={(e) => setReportName(e.target.value)} aria-label="Report">
              {[
                ["current_stock", "Current stock"], ["valuation", "Stock valuation"],
                ["item_movement", "Item movement"], ["department_consumption", "Department consumption"],
                ["location_stock", "Location-wise stock"], ["purchase_history", "Purchase history"],
                ["supplier_purchase", "Supplier-wise purchases"], ["pending_pos", "Pending purchase orders"],
                ["goods_received", "Goods received"], ["stock_transfers", "Stock transfers"],
                ["stock_returns", "Stock returns"], ["wastage", "Wastage"],
                ["audit_variance", "Stock audit variance"], ["low_stock", "Low stock"],
                ["expiry", "Expiry"], ["asset_register", "Asset register"],
                ["asset_assignments", "Asset assignments"], ["asset_maintenance", "Asset maintenance"],
                ["reconciliation", "Inventory ↔ Finance reconciliation"],
              ].map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            <Button variant="outline" disabled={!reportRows.length} onClick={exportReport}>
              <Download className="size-4" /> Export CSV</Button>
            <Button variant="outline" onClick={() => void reload()}><RefreshCw className="size-4" /> Run again</Button>
          </div>
          <Table rows={reportRows} />
        </div>
      )}

      {tab === "items" && (
        <p className="text-xs text-zinc-500">Tip: stock minimums and reorder levels are set per location — see Stock by location above the item form after the first receipt, or ask Finance to set levels.</p>
      )}
    </div>
  )
}
