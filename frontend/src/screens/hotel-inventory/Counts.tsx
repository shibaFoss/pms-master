import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { ActBanners, F, Form, LineEditor, LocSelect, SectionHead, Table, emptyLine, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Select } from "../../components/ui/input"

export default function Counts(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.stock_counts", { page: 1, page_length: 100 })
    setDocs(r.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canCount = ctx.allowed("Inventory Stock Count", "conduct_stock_audit", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canApprove = ctx.allowed("Inventory Stock Count", "approve_stock_audit", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Stock audits">
        {t("Count what is really on the shelf. Starting a count only snapshots expectations — no stock moves until the count is posted.")}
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
          return (
            <>
              {(r.status === "Draft" || r.status === "Counting") &&
                canCount &&
                btn("Submit", () => ctx.post("pms_master.hotel_inventory.submit_stock_count", { count: name }))}
              {r.status === "Submitted" &&
                canApprove &&
                btn("Approve", () => ctx.post("pms_master.hotel_inventory.approve_stock_count", { count: name }))}
              {r.status === "Approved" &&
                canApprove &&
                btn("Post count", () => ctx.post("pms_master.hotel_inventory.post_stock_count", { count: name }))}
              {r.status !== "Posted" &&
                canCount &&
                btn("Recount", () => ctx.post("pms_master.hotel_inventory.recount_stock_count", { count: name }))}
            </>
          )
        }}
        emptyText={t("No stock counts yet.")}
      />
      {canCount && (
        <>
          <Form
            title={t("Start a stock count (snapshot taken now — counting moves no stock)")}
            submit={t("Start count")}
            onSubmit={() =>
              void act(() =>
                ctx.post("pms_master.hotel_inventory.create_stock_count", {
                  location: f.ct_loc,
                  category: f.ct_cat || null,
                  blind_count: f.ct_blind === "1" ? 1 : 0,
                }),
              )
            }
          >
            <LocSelect locations={ctx.locations} value={f.ct_loc ?? ""} onChange={set("ct_loc")} label={t("Location")} />
            <F label={t("Category (blank = all)")}>
              <Select density="sm" fluid value={f.ct_cat ?? ""} onChange={set("ct_cat")}>
                <option value="">{t("All items")}</option>
                {ctx.categories.map((c) => (
                  <option key={String(c.name)} value={String(c.name)}>
                    {String(c.category_name)}
                  </option>
                ))}
              </Select>
            </F>
            <F label={t("Blind counting")}>
              <Select density="sm" fluid value={f.ct_blind ?? "0"} onChange={set("ct_blind")}>
                <option value="0">{t("Counters see expected")}</option>
                <option value="1">{t("Blind")}</option>
              </Select>
            </F>
          </Form>
          <Form
            title={t("Enter counted quantities")}
            submit={t("Enter count")}
            onSubmit={() =>
              void act(() =>
                ctx.post("pms_master.hotel_inventory.enter_count", {
                  count: f.ct_name,
                  rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, counted_qty: l.qty })),
                }),
              )
            }
          >
            <F label={t("Count")}>
              <Select density="sm" fluid required value={f.ct_name ?? ""} onChange={set("ct_name")}>
                <option value="">{t("Choose a count…")}</option>
                {docs.map((d) => (
                  <option key={String(d.name)} value={String(d.name)}>
                    {String(d.name)} · {String(d.status ?? "")}
                  </option>
                ))}
              </Select>
            </F>
            <LineEditor items={ctx.items} lines={lines} setLines={setLines} />
          </Form>
        </>
      )}
    </div>
  )
}
