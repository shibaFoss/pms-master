import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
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

export default function GoodsReceipt(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [bills, setBills] = useState<Row[]>([])
  const [pos, setPos] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const { f, setF, set } = useFormState()

  const load = useCallback(async () => {
    const [grns, poRows] = await Promise.all([
      ctx.post("pms_master.hotel_inventory.goods_receipts", { page: 1, page_length: 100 }),
      ctx.post("pms_master.hotel_inventory.purchase_orders", { page: 1, page_length: 100 }).catch(() => ({ rows: [] })),
    ])
    setDocs(grns.rows ?? [])
    setPos(poRows.rows ?? [])
    const bl = await ctx
      .post("pms_master.payables.vendor_bills", { status: "open" })
      .then((r) => r.bills ?? [])
      .catch(() => [])
    setBills(bl)
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canReceive = ctx.allowed("Inventory Purchase Order", "receive_goods", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Goods received (GRN)">
        {t("Stock increases only here, when goods arrive. Link the supplier bill so Finance can pay it.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={docs}
        cols={[
          { key: "name", label: "GRN" },
          { key: "purchase_order", label: "PO" },
          { key: "supplier", label: "Supplier" },
          { key: "invoice_no", label: "Invoice no" },
          { key: "vendor_bill", label: "Vendor bill" },
          { key: "destination_location", label: "Destination" },
          { key: "receipt_date", label: "Received", format: "date" },
        ]}
        actions={
          canReceive
            ? (r) => {
                const name = String(r.name)
                return (
                  <span className="flex gap-1">
                    <select
                      className={`${box} w-44`}
                      defaultValue=""
                      aria-label={t("Vendor bill")}
                      onChange={(e) => {
                        if (e.target.value) setF((s) => ({ ...s, [`bill_${name}`]: e.target.value }))
                      }}
                    >
                      <option value="">{t("Link bill…")}</option>
                      {bills.map((b) => (
                        <option key={String(b.name)} value={String(b.name)}>
                          {String(b.vendor_name)} · {String(b.bill_number ?? b.name)}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="outline"
                      className="px-2 py-1 text-sm"
                      disabled={busy}
                      onClick={() =>
                        void act(() =>
                          ctx.post("pms_master.hotel_inventory.link_vendor_bill", {
                            grn: name,
                            vendor_bill: f[`bill_${name}`],
                          }),
                        )
                      }
                    >
                      {t("Link")}
                    </Button>
                  </span>
                )
              }
            : undefined
        }
        emptyText={t("No goods received yet.")}
      />
      {canReceive && (
        <Form
          title={t("Receive goods (GRN) — stock increases only here")}
          submit={t("Post GRN")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.post_goods_receipt", {
                destination_location: f.grn_loc,
                purchase_order: f.grn_po || null,
                invoice_no: f.grn_inv || null,
                idempotency_key: `ui-${Date.now()}`,
                rows: lines.filter((l) => l.item).map((l) => ({
                  item: l.item,
                  qty_received: l.qty,
                  qty_accepted: l.qty2 ?? l.qty,
                  unit_cost: l.price ?? null,
                  batch_no: l.text || null,
                  expiry_date: l.expiry || null,
                })),
              }),
            )
          }
        >
          <LocSelect locations={ctx.locations} value={f.grn_loc ?? ""} onChange={set("grn_loc")} label={t("Destination location")} />
          <F label={t("Purchase order (optional if allowed)")}>
            <select className={box} value={f.grn_po ?? ""} onChange={set("grn_po")}>
              <option value="">{t("No PO")}</option>
              {pos.map((po) => (
                <option key={String(po.name)} value={String(po.name)}>
                  {String(po.name)} · {String(po.supplier ?? "")} · {String(po.status ?? "")}
                </option>
              ))}
            </select>
          </F>
          <F label={t("Supplier invoice no")}>
            <input className={box} value={f.grn_inv ?? ""} onChange={set("grn_inv")} />
          </F>
          <LineEditor
            items={ctx.items}
            lines={lines}
            setLines={setLines}
            secondLabel={t("Accepted")}
            priceLabel={t("Cost / stock unit")}
            expiry
          />
        </Form>
      )}
    </div>
  )
}
