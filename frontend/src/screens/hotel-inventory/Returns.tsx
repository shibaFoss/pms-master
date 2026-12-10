import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { ActBanners, DeptInput, F, Form, LineEditor, LocSelect, SectionHead, Table, emptyLine, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input } from "../../components/ui/input"

export default function Returns(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.returns_list", { page: 1, page_length: 100 })
    setDocs(r.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canReturn = ctx.allowed("Inventory Stock Return", "receive_returns", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Stock returns">
        {t("Unused or damaged stock comes back here. Damaged goes to Quarantine — never back to the shelves.")}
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
          if (!canReturn) return null
          if (r.status === "Draft")
            return btn("Approve", () => ctx.post("pms_master.hotel_inventory.approve_return", { return_doc: name }))
          if (r.status === "Approved")
            return btn("Post return", () => ctx.post("pms_master.hotel_inventory.post_return", { return_doc: name }))
          return null
        }}
        emptyText={t("No returns yet.")}
      />
      {canReturn && (
        <Form
          title={t("Return stock")}
          submit={t("Create return")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.create_return", {
                from_location: f.rt_from,
                to_location: f.rt_to,
                department: f.rt_dept || null,
                reason: f.rt_reason || null,
                rows: lines.filter((l) => l.item).map((l) => ({
                  item: l.item,
                  qty_returned: l.qty,
                  condition: l.text || "Usable",
                })),
              }),
            )
          }
        >
          <LocSelect locations={ctx.locations} value={f.rt_from ?? ""} onChange={set("rt_from")} label={t("Returning from")} />
          <LocSelect locations={ctx.locations} value={f.rt_to ?? ""} onChange={set("rt_to")} label={t("Back to")} />
          <DeptInput locations={ctx.locations} value={f.rt_dept ?? ""} onChange={set("rt_dept")} label={t("Department")} />
          <F label={t("Reason")}>
            <Input density="sm" fluid value={f.rt_reason ?? ""} onChange={set("rt_reason")} />
          </F>
          <LineEditor items={ctx.items} lines={lines} setLines={setLines} condition />
        </Form>
      )}
    </div>
  )
}
