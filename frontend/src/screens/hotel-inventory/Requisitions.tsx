import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { ActBanners, DeptInput, F, Form, LineEditor, LocSelect, SectionHead, Table, emptyLine, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function Requisitions(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const { f, setF, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.requisitions", { page: 1, page_length: 100 })
    setDocs(r.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canCreate = ctx.allowed("Inventory Purchase Order", "create_requisition", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])
  const canApprove = ctx.allowed("Inventory Purchase Order", "approve_requisition", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])
  const canConvert = ctx.allowed("Inventory Purchase Order", "create_purchase_order", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Purchase requisitions">
        {t("Departments ask for stock here. Finance approves, then it becomes a purchase order.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={docs}
        actions={(r) => {
          const name = String(r.name)
          if (r.status === "Draft" && canCreate)
            return (
              <Button
                variant="outline"
                className="px-2 py-1 text-sm"
                disabled={busy}
                onClick={() =>
                  void act(() => ctx.post("pms_master.hotel_inventory.submit_requisition", { requisition: name }))
                }
              >
                {t("Submit")}
              </Button>
            )
          if (r.status === "Submitted" && canApprove)
            return (
              <Button
                variant="outline"
                className="px-2 py-1 text-sm"
                disabled={busy}
                onClick={() =>
                  void act(() => ctx.post("pms_master.hotel_inventory.approve_requisition", { requisition: name }))
                }
              >
                {t("Approve")}
              </Button>
            )
          if (r.status === "Approved" && canConvert)
            return (
              <span className="flex gap-1">
                <Select density="sm" fluid className="w-44" defaultValue=""
                  aria-label={t("Supplier")}
                  onChange={(e) => {
                    if (e.target.value) setF((s) => ({ ...s, [`convert_${name}`]: e.target.value }))
                  }}
                >
                  <option value="">{t("Supplier…")}</option>
                  {ctx.vendors.map((v) => (
                    <option key={String(v.name)} value={String(v.name)}>
                      {String(v.vendor_name)}
                    </option>
                  ))}
                </Select>
                <Button
                  variant="outline"
                  className="px-2 py-1 text-sm"
                  disabled={busy || !f[`convert_${name}`]}
                  onClick={() =>
                    void act(() =>
                      ctx.post("pms_master.hotel_inventory.convert_requisition", {
                        requisition: name,
                        supplier: f[`convert_${name}`],
                      }),
                    )
                  }
                >
                  {t("Create PO")}
                </Button>
              </span>
            )
          return null
        }}
        emptyText={t("No requisitions yet.")}
      />
      {canCreate && (
        <Form
          title={t("New purchase requisition")}
          submit={t("Create draft")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.create_requisition", {
                department: f.req_dept,
                location: f.req_loc || null,
                required_date: f.req_date || null,
                reason: f.req_reason || null,
                rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty_requested: l.qty })),
              }),
            )
          }
        >
          <DeptInput locations={ctx.locations} value={f.req_dept ?? ""} onChange={set("req_dept")} label={t("Department")} required />
          <LocSelect locations={ctx.locations} value={f.req_loc ?? ""} onChange={set("req_loc")} label={t("Requesting location")} />
          <F label={t("Required by")}>
            <Input density="sm" fluid type="date" value={f.req_date ?? ""} onChange={set("req_date")} />
          </F>
          <F label={t("Reason")}>
            <Input density="sm" fluid value={f.req_reason ?? ""} onChange={set("req_reason")} />
          </F>
          <LineEditor items={ctx.items} lines={lines} setLines={setLines} />
        </Form>
      )}
    </div>
  )
}
