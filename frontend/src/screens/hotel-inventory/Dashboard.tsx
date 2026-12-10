import { useCallback, useEffect, useState } from "react"
import { Link } from "react-router-dom"

import { hotelInventory } from "../../lib/api"
import { useT } from "../../lib/i18n"
import { fmtMoney } from "../../lib/money"
import { ActBanners, SectionHead, Table, useAct, type InventoryCtx, type Row } from "./shared"

export default function Dashboard(ctx: InventoryCtx) {
  const { t } = useT()
  const [dash, setDash] = useState<Row | null>(null)

  const load = useCallback(async () => {
    setDash((await hotelInventory.dashboard(ctx.property)) as Row)
  }, [ctx.property])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { msg, err } = useAct(load)

  const stat = (label: string, value: unknown, to?: string) => {
    const body = (
      <>
        <div className="text-xs uppercase tracking-wide text-zinc-500">{t(label)}</div>
        <div className="mt-1 text-2xl font-bold tabular-nums text-zinc-900">{String(value ?? "—")}</div>
      </>
    )
    const cls = "rounded-2xl border border-zinc-200 bg-white p-4"
    return to ? (
      <Link to={to} className={`${cls} block transition-colors hover:border-zinc-300 hover:bg-zinc-50`}>
        {body}
      </Link>
    ) : (
      <div className={cls}>{body}</div>
    )
  }

  return (
    <div className="space-y-4">
      <SectionHead title="Dashboard">
        {t("Stock on hand, what needs attention, and what is waiting for approval.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      {dash && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {stat("Registered items", dash.total_items, "/hotel-inventory/items")}
            {stat("Stock value", fmtMoney(Number(dash.stock_value ?? 0)), "/hotel-inventory/items")}
            {stat("Purchases this month", fmtMoney(Number(dash.purchases_this_month ?? 0)), "/hotel-inventory/purchase-orders")}
            {stat("In transit (qty)", dash.in_transit_qty, "/hotel-inventory/transfers")}
            {stat("Low stock", dash.low_stock, "/hotel-inventory/items")}
            {stat("Out / negative", dash.out_of_stock, "/hotel-inventory/items")}
            {stat("Pending requisitions", dash.pending_requisitions, "/hotel-inventory/requisitions")}
            {stat("Pending purchase orders", dash.pending_purchase_orders, "/hotel-inventory/purchase-orders")}
            {stat("Pending stock audits", dash.pending_stock_audits, "/hotel-inventory/counts")}
            {stat("Expense policy", dash.policy)}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <h3 className="mb-2 font-semibold">{t("Needs attention")}</h3>
              <Table
                rows={[...(dash.low_stock_rows ?? []), ...(dash.out_rows ?? [])]}
                cols={[
                  { key: "item_name", label: "Item" },
                  { key: "location_name", label: "Location" },
                  { key: "qty_on_hand", label: "Qty on hand" },
                  { key: "status", label: "Status", format: "status" },
                ]}
                emptyText="Nothing needs attention."
              />
            </div>
            <div>
              <h3 className="mb-2 font-semibold">{t("Department consumption")}</h3>
              <Table rows={dash.department_consumption ?? []} emptyText="No consumption recorded yet." />
            </div>
            <div>
              <h3 className="mb-2 font-semibold">{t("Category value")}</h3>
              <Table rows={dash.category_value ?? []} emptyText="No stock value by category yet." />
            </div>
            <div>
              <h3 className="mb-2 font-semibold">{t("Recent movement")}</h3>
              <Table
                rows={dash.recent ?? []}
                cols={[
                  { key: "posted_at", label: "Posted", format: "date" },
                  { key: "item_name", label: "Item" },
                  { key: "location_name", label: "Location" },
                  { key: "qty_change", label: "Change", format: "signed" },
                  { key: "reason", label: "Reason" },
                  { key: "reference_name", label: "Reference" },
                ]}
                emptyText="No movements yet."
              />
            </div>
          </div>
        </>
      )}
    </div>
  )
}
