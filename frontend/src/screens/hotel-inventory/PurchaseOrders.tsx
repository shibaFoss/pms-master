import { useCallback, useEffect, useState } from "react"

import { Printer } from "lucide-react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { fmtMoney } from "../../lib/money"
import { serverError } from "../../lib/resource"
import { ActBanners, F, Form, LineEditor, LocSelect, SectionHead, Table, emptyLine, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function PurchaseOrders(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const [lines, setLines] = useState(emptyLine())
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.purchase_orders", { page: 1, page_length: 100 })
    setDocs(r.rows ?? [])
  }, [ctx.post])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act, setErr } = useAct(load)
  const [printPo, setPrintPo] = useState<Row | null>(null)

  const loadPrint = async (name: string) => {
    try {
      setPrintPo((await ctx.post("pms_master.hotel_inventory.purchase_order_detail", { purchase_order: name })) as Row)
    } catch (e) {
      setErr(t(serverError(e)))
    }
  }

  const sendPo = (r: Row) => {
    const vendor = ctx.vendors.find((v) => String(v.name) === String(r.supplier))
    const recipient = window.prompt(t("Send purchase order to"), String(vendor?.email ?? ""))
    if (recipient === null) return
    void act(() =>
      ctx.post("pms_master.hotel_inventory.send_purchase_order", {
        purchase_order: String(r.name),
        recipient: recipient.trim() || undefined,
      }),
    )
  }
  const canCreate = ctx.allowed("Inventory Purchase Order", "create_purchase_order", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canApprove = ctx.allowed("Inventory Purchase Order", "approve_purchase_order", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  if (printPo) {
    return (
      <div className="space-y-4 p-4">
        <div className="flex gap-2 print:hidden">
          <Button onClick={() => window.print()}>
            <Printer className="size-4" /> {t("Print purchase order")}
          </Button>
          <Button variant="outline" onClick={() => setPrintPo(null)}>
            {t("Back to purchase orders")}
          </Button>
        </div>
        <article className="rounded-xl border border-zinc-200 bg-white p-8 text-sm print:border-0 print:p-0">
          <h1 className="text-xl font-bold text-zinc-900">{ctx.property}</h1>
          <p className="mt-1 text-zinc-600">
            {t("Purchase Order")} {String(printPo.name)} · {String(printPo.status ?? "")}
          </p>
          <div className="mt-4 grid gap-2 sm:grid-cols-2">
            <p>
              <strong>{t("Supplier")}:</strong> {String(printPo.supplier_name ?? "")}
              {printPo.supplier_email ? ` · ${String(printPo.supplier_email)}` : ""}
            </p>
            <p>
              <strong>{t("Delivery to")}:</strong> {String(printPo.delivery_location_name ?? printPo.delivery_location ?? "—")}
            </p>
            <p>
              <strong>{t("Purchase date")}:</strong> {String(printPo.purchase_date ?? "—")}
            </p>
            <p>
              <strong>{t("Expected delivery")}:</strong> {String(printPo.expected_delivery_date ?? "—")}
            </p>
            {printPo.requisition ? (
              <p>
                <strong>{t("Requisition")}:</strong> {String(printPo.requisition)}
              </p>
            ) : null}
            {printPo.payment_terms ? (
              <p>
                <strong>{t("Payment terms")}:</strong> {String(printPo.payment_terms)}
              </p>
            ) : null}
          </div>
          <div className="mt-4">
            <Table
              rows={(printPo.items as Row[]) ?? []}
              cols={[
                { key: "item_name", label: "Item" },
                { key: "qty_ordered", label: "Qty ordered" },
                { key: "purchase_uom", label: "Unit" },
                { key: "unit_price", label: "Unit price", format: "money" },
                { key: "amount", label: "Amount", format: "money" },
                { key: "qty_received", label: "Received" },
              ]}
            />
          </div>
          <div className="mt-4 space-y-1 text-right">
            <p>
              {t("Subtotal")}: {fmtMoney(Number(printPo.amount_before_tax ?? 0))}
            </p>
            <p>
              {t("Tax")}: {fmtMoney(Number(printPo.tax_amount ?? 0))}
            </p>
            <p className="text-base font-bold">
              {t("Total")}: {fmtMoney(Number(printPo.grand_total ?? 0))}
            </p>
          </div>
          {printPo.notes ? <p className="mt-4 text-zinc-600">{String(printPo.notes)}</p> : null}
        </article>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <SectionHead title="Purchase orders">
        {t("Approved requisitions become purchase orders. Nothing is spent until goods are received.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={docs}
        cols={[
          { key: "name", label: "PO" },
          { key: "status", label: "Status", format: "status" },
          { key: "supplier", label: "Supplier" },
          { key: "expected_delivery_date", label: "Expected delivery", format: "date" },
          { key: "grand_total", label: "Total", format: "money" },
        ]}
        actions={(r) => {
          const name = String(r.name)
          const btn = (label: string, fn: () => Promise<unknown>) => (
            <Button key={label} variant="outline" className="px-2 py-1 text-sm" disabled={busy} onClick={() => void act(fn)}>
              {t(label)}
            </Button>
          )
          const cancel = () => {
            const reason = window.prompt(t("Reason for cancelling this purchase order"))
            if (reason?.trim())
              void act(() =>
                ctx.post("pms_master.hotel_inventory.cancel_purchase_order", { purchase_order: name, reason }),
              )
          }
          return (
            <>
              {r.status === "Draft" &&
                canApprove &&
                btn("Approve", () =>
                  ctx.post("pms_master.hotel_inventory.approve_purchase_order", { purchase_order: name }),
                )}
              {r.status === "Approved" && canCreate && (
                <Button variant="outline" className="px-2 py-1 text-sm" disabled={busy} onClick={() => sendPo(r)}>
                  {t("Send")}
                </Button>
              )}
              <Button
                variant="outline"
                className="px-2 py-1 text-sm"
                disabled={busy}
                onClick={() => void loadPrint(name)}
              >
                <Printer className="size-4" /> {t("Print")}
              </Button>
              {["Draft", "Approved", "Sent"].includes(String(r.status)) && canApprove && (
                <Button variant="outline" className="px-2 py-1 text-sm" disabled={busy} onClick={cancel}>
                  {t("Cancel")}
                </Button>
              )}
            </>
          )
        }}
        emptyText={t("No purchase orders yet.")}
      />
      {canCreate && (
        <Form
          title={t("New purchase order (draft — no stock, no money yet)")}
          submit={t("Create PO")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.create_purchase_order", {
                supplier: f.po_supplier,
                delivery_location: f.po_loc || null,
                expected_delivery_date: f.po_date || null,
                rows: lines.filter((l) => l.item).map((l) => ({
                  item: l.item,
                  qty_ordered: l.qty,
                  unit_price: l.price || 0,
                })),
              }),
            )
          }
        >
          <F label={t("Supplier")}>
            <Select density="sm" fluid required value={f.po_supplier ?? ""} onChange={set("po_supplier")}>
              <option value="">{t("Supplier…")}</option>
              {ctx.vendors.map((v) => (
                <option key={String(v.name)} value={String(v.name)}>
                  {String(v.vendor_name)}
                </option>
              ))}
            </Select>
          </F>
          <LocSelect locations={ctx.locations} value={f.po_loc ?? ""} onChange={set("po_loc")} label={t("Delivery location")} />
          <F label={t("Expected delivery")}>
            <Input density="sm" fluid type="date" value={f.po_date ?? ""} onChange={set("po_date")} />
          </F>
          <LineEditor items={ctx.items} lines={lines} setLines={setLines} priceLabel={t("Unit price")} />
        </Form>
      )}
    </div>
  )
}
