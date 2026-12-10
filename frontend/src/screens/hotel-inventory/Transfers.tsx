import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import {
  ActBanners,
  Form,
  LineEditor,
  LocSelect,
  SectionHead,
  Table,
  emptyLine,
  useAct,
  useFormState,
  type InventoryCtx,
  type Row,
} from "./shared"

export default function Transfers(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.transfers", { page: 1, page_length: 100 })
    setDocs(r.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canTransfer = ctx.allowed("Inventory Stock Transfer", "transfer_stock", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canApprove = ctx.allowed("Inventory Stock Transfer", "approve_transfer", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Stock transfers">
        {t("Move stock between stores and departments. Approved transfers go in transit until the destination receives them.")}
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
              {r.status === "Draft" &&
                canApprove &&
                btn("Approve", () => ctx.post("pms_master.hotel_inventory.approve_transfer", { transfer: name }))}
              {r.status === "Approved" &&
                canTransfer &&
                btn("Dispatch", () => ctx.post("pms_master.hotel_inventory.dispatch_transfer", { transfer: name }))}
              {(r.status === "In Transit" || r.status === "Partially Received") &&
                canTransfer &&
                btn("Receive all", () =>
                  ctx.post("pms_master.hotel_inventory.receive_transfer", { transfer: name, rows: [] }),
                )}
              {(r.status === "Draft" || r.status === "Approved") && canApprove && (
                <Button
                  variant="outline"
                  className="px-2 py-1 text-sm"
                  disabled={busy}
                  onClick={() => {
                    const reason = window.prompt(t("Reason for cancelling this transfer"))
                    if (reason?.trim())
                      void act(() =>
                        ctx.post("pms_master.hotel_inventory.cancel_transfer", { transfer: name, reason }),
                      )
                  }}
                >
                  {t("Cancel")}
                </Button>
              )}
            </>
          )
        }}
        emptyText={t("No transfers yet.")}
      />
      {canTransfer && (
        <Form
          title={t("New stock transfer")}
          submit={t("Create transfer")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.create_transfer", {
                source_location: f.tr_src,
                destination_location: f.tr_dst,
                rows: lines.filter((l) => l.item).map((l) => ({ item: l.item, qty_requested: l.qty })),
              }),
            )
          }
        >
          <LocSelect locations={ctx.locations} value={f.tr_src ?? ""} onChange={set("tr_src")} label={t("From")} />
          <LocSelect locations={ctx.locations} value={f.tr_dst ?? ""} onChange={set("tr_dst")} label={t("To")} />
          <LineEditor items={ctx.items} lines={lines} setLines={setLines} />
        </Form>
      )}
    </div>
  )
}
