import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { ActBanners, DeptInput, F, Form, LineEditor, LocSelect, SectionHead, Table, emptyLine, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function Issues(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const [lines2, setLines2] = useState(emptyLine())
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.issues", { page: 1, page_length: 100 })
    setDocs(r.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canIssue = ctx.allowed("Inventory Stock Issue", "issue_stock", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Stock issues & consumption">
        {t("Issue stock from a store to a department, then record what was actually used — the expense lands on consumption.")}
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
          if (!canIssue) return null
          if (r.status === "Draft")
            return btn("Dispatch", () => ctx.post("pms_master.hotel_inventory.dispatch_issue", { issue: name }))
          if (r.status === "Dispatched")
            return btn("Confirm receipt", () =>
              ctx.post("pms_master.hotel_inventory.receive_issue", { issue: name, rows: [] }),
            )
          return null
        }}
        emptyText={t("No issues yet.")}
      />
      {canIssue && (
        <>
          <Form
            title={t("Issue stock to a department location")}
            submit={t("Create issue")}
            onSubmit={() =>
              void act(() =>
                ctx.post("pms_master.hotel_inventory.create_issue", {
                  source_location: f.is_src,
                  destination_location: f.is_dst,
                  department: f.is_dept || null,
                  purpose: f.is_purpose || null,
                  rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty_issued: l.qty })),
                }),
              )
            }
          >
            <LocSelect locations={ctx.locations} value={f.is_src ?? ""} onChange={set("is_src")} label={t("From store")} />
            <LocSelect locations={ctx.locations} value={f.is_dst ?? ""} onChange={set("is_dst")} label={t("To department location")} />
            <DeptInput locations={ctx.locations} value={f.is_dept ?? ""} onChange={set("is_dept")} label={t("Department")} />
            <F label={t("Purpose")}>
              <Input density="sm" fluid value={f.is_purpose ?? ""} onChange={set("is_purpose")} />
            </F>
            <LineEditor items={ctx.items} lines={lines} setLines={setLines} />
          </Form>
          <Form
            title={t("Record actual consumption (expense lands here, per policy)")}
            submit={t("Record consumption")}
            onSubmit={() =>
              void act(() =>
                ctx.post("pms_master.hotel_inventory.record_consumption", {
                  location: f.co_loc,
                  department: f.co_dept || null,
                  issue: f.co_issue || null,
                  rows: lines2.filter((l) => l.item).map((l) => ({ item: l.item, qty: l.qty })),
                }),
              )
            }
          >
            <LocSelect locations={ctx.locations} value={f.co_loc ?? ""} onChange={set("co_loc")} label={t("Consumed at")} />
            <DeptInput locations={ctx.locations} value={f.co_dept ?? ""} onChange={set("co_dept")} label={t("Department")} />
            <F label={t("Issue ref (optional)")}>
              <Select density="sm" fluid value={f.co_issue ?? ""} onChange={set("co_issue")}>
                <option value="">{t("None")}</option>
                {docs.map((d) => (
                  <option key={String(d.name)} value={String(d.name)}>
                    {String(d.name)} · {String(d.status ?? "")}
                  </option>
                ))}
              </Select>
            </F>
            <LineEditor items={ctx.items} lines={lines2} setLines={setLines2} />
          </Form>
        </>
      )}
    </div>
  )
}
