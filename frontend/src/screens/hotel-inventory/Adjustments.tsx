import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { ActBanners, F, Form, LineEditor, LocSelect, SectionHead, Table, emptyLine, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function Adjustments(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [wastageDocs, setWastageDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const [lines2, setLines2] = useState(emptyLine())
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const [adj, wst] = await Promise.all([
      ctx.post("pms_master.hotel_inventory.adjustments", { page: 1, page_length: 100 }),
      ctx.post("pms_master.hotel_inventory.wastages", { page: 1, page_length: 100 }).catch(() => ({ rows: [] })),
    ])
    setDocs(adj.rows ?? [])
    setWastageDocs(wst.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canAdjust = ctx.allowed("Inventory Stock Adjustment", "adjust_stock", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canApproveAdj = ctx.allowed("Inventory Stock Adjustment", "approve_adjustment", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])
  const canWastage = ctx.allowed("Inventory Wastage", "record_wastage", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canApproveWastage = ctx.allowed("Inventory Wastage", "approve_wastage", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Adjustments & wastage">
        {t("Correct the shelf quantity after a count, and record expired or damaged stock destroyed as wastage.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={docs}
        actions={(r) => {
          const name = String(r.name)
          const btn = (label: string, fn: () => Promise<unknown>) => (
            <Button key={label} variant="outline" className="px-2 py-1 text-sm" disabled={busy} onClick={() => void act(fn)}>
              {t(label)}
            </Button>
          )
          if (r.status === "Draft" && canApproveAdj)
            return btn("Approve", () =>
              ctx.post("pms_master.hotel_inventory.approve_adjustment", { adjustment: name }),
            )
          if (r.status === "Approved" && canAdjust)
            return btn("Post", () =>
              ctx.post("pms_master.hotel_inventory.post_adjustment", { adjustment: name }),
            )
          return null
        }}
        emptyText={t("No adjustments yet.")}
      />
      {canAdjust && (
        <Form
          title={t("Stock adjustment (counted quantity on the shelf)")}
          submit={t("Create adjustment")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.create_adjustment", {
                location: f.adj_loc,
                reason_code: f.adj_reason || "Physical Count Difference",
                notes: f.adj_notes || null,
                rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, actual_qty: l.qty })),
              }),
            )
          }
        >
          <LocSelect locations={ctx.locations} value={f.adj_loc ?? ""} onChange={set("adj_loc")} label={t("Location")} />
          <F label={t("Reason")}>
            <Select density="sm" fluid value={f.adj_reason ?? "Physical Count Difference"} onChange={set("adj_reason")}>
              {["Physical Count Difference", "Damaged Items", "Lost Items", "Expired Items", "Theft", "Data Correction", "Opening Stock", "Other"].map(
                (r) => (
                  <option key={r}>{r}</option>
                ),
              )}
            </Select>
          </F>
          <F label={t("Notes (required when stock changes)")}>
            <Input density="sm" fluid value={f.adj_notes ?? ""} onChange={set("adj_notes")} />
          </F>
          <LineEditor items={ctx.items} lines={lines} setLines={setLines} />
        </Form>
      )}

      <h3 className="font-semibold">{t("Wastage")}</h3>
      <Table
        rows={wastageDocs}
        actions={(r) => {
          const name = String(r.name)
          if (r.status === "Draft" && canApproveWastage)
            return (
              <Button
                variant="outline"
                className="px-2 py-1 text-sm"
                disabled={busy}
                onClick={() => void act(() => ctx.post("pms_master.hotel_inventory.approve_wastage", { wastage: name }))}
              >
                {t("Approve")}
              </Button>
            )
          if (r.status === "Approved" && canWastage)
            return (
              <Button
                variant="outline"
                className="px-2 py-1 text-sm"
                disabled={busy}
                onClick={() => void act(() => ctx.post("pms_master.hotel_inventory.post_wastage", { wastage: name }))}
              >
                {t("Post wastage")}
              </Button>
            )
          return null
        }}
        emptyText={t("No wastage recorded.")}
      />
      {canWastage && (
        <Form
          title={t("Record wastage (expired / damaged stock destroyed)")}
          submit={t("Create wastage")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.create_wastage", {
                location: f.ws_loc,
                reason: f.ws_reason,
                rows: lines2.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty })),
              }),
            )
          }
        >
          <LocSelect locations={ctx.locations} value={f.ws_loc ?? ""} onChange={set("ws_loc")} label={t("Location")} />
          <F label={t("Reason")}>
            <Input density="sm" fluid required value={f.ws_reason ?? ""} onChange={set("ws_reason")} />
          </F>
          <LineEditor items={ctx.items} lines={lines2} setLines={setLines2} />
        </Form>
      )}
    </div>
  )
}
