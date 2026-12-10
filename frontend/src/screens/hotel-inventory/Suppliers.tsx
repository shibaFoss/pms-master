import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { useT } from "../../lib/i18n"
import { ActBanners, F, Form, SectionHead, Table, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function Suppliers(ctx: InventoryCtx) {
  const { t } = useT()
  const { f, set, setF } = useFormState()
  const { msg, err, act } = useAct(() => ctx.reloadMasters())
  const [pricingRows, setPricingRows] = useState<Row[]>([])
  const loadPricing = useCallback(async () => {
    const rows = await ctx.post("pms_master.hotel_inventory.supplier_items_list", {})
    setPricingRows(Array.isArray(rows) ? rows : [])
  }, [ctx.post])
  useEffect(() => {
    void loadPricing()
  }, [loadPricing, ctx.refreshTick])
  const pricing = useAct(loadPricing)

  const editPricing = (r: Row) =>
    setF({
      pr_name: String(r.name ?? ""),
      pr_item: String(r.item ?? ""),
      pr_supplier: String(r.supplier ?? ""),
      pr_uom: String(r.purchase_uom ?? ""),
      pr_price: r.unit_price == null ? "" : String(r.unit_price),
      pr_lead: r.lead_time_days == null ? "" : String(r.lead_time_days),
      pr_preferred: r.is_preferred ? "1" : "0",
      pr_notes: String(r.notes ?? ""),
    })
  const canManageVendors = ctx.allowed("Vendor", "manage_vendors", ["Finance", "Hotel Admin", "System Manager"])

  return (
    <div className="space-y-4">
      <SectionHead title="Suppliers">
        {t(
          "Suppliers are the hotel's Vendors — the same list and bills as Finance → Payables. Map items to suppliers from the item's default supplier.",
        )}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={ctx.vendors}
        cols={[
          { key: "vendor_name", label: "Supplier" },
          { key: "supplier_code", label: "Code" },
          { key: "expense_category", label: "Expense category" },
          { key: "payment_terms_days", label: "Payment terms (days)" },
          { key: "tax_id", label: "Tax ID" },
          { key: "disabled", label: "Disabled", format: "bool" },
        ]}
        emptyText={t("No suppliers yet.")}
      />
      {canManageVendors ? (
        <Form
          title={t("New supplier")}
          submit={t("Add supplier")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.payables.save_vendor", {
                vendor_name: f.sup_name,
                expense_category: f.sup_cat || "Housekeeping Supplies",
                payment_terms_days: Number(f.sup_terms || 30),
                tax_id: f.sup_tax || null,
                supplier_code: f.sup_code || null,
                address: f.sup_addr || null,
              }),
            )
          }
        >
          <F label={t("Supplier name")}>
            <Input density="sm" fluid required value={f.sup_name ?? ""} onChange={set("sup_name")} />
          </F>
          <F label={t("Supplier code")}>
            <Input density="sm" fluid value={f.sup_code ?? ""} onChange={set("sup_code")} />
          </F>
          <F label={t("Expense category")}>
            <Select density="sm" fluid value={f.sup_cat ?? "Housekeeping Supplies"} onChange={set("sup_cat")}>
              {["Housekeeping Supplies", "Food & Beverage Supplies", "Linen & Laundry", "Repairs & Maintenance", "Utilities", "Other"].map(
                (c) => (
                  <option key={c}>{c}</option>
                ),
              )}
            </Select>
          </F>
          <F label={t("Payment terms (days)")}>
            <Input density="sm" fluid type="number" value={f.sup_terms ?? "30"} onChange={set("sup_terms")} />
          </F>
          <F label={t("Tax ID")}>
            <Input density="sm" fluid value={f.sup_tax ?? ""} onChange={set("sup_tax")} />
          </F>
          <F label={t("Address")}>
            <Input density="sm" fluid value={f.sup_addr ?? ""} onChange={set("sup_addr")} />
          </F>
        </Form>
      ) : (
        <p className="text-sm text-zinc-500">
          {t("Only Finance and Hotel Admin can add suppliers — see Finance → Payables.")}
        </p>
      )}

      <SectionHead title="Item pricing">
        {t("What each supplier charges per item, and how long delivery takes. The preferred supplier becomes the item's default.")}
      </SectionHead>
      <ActBanners msg={pricing.msg} err={pricing.err} />
      <Table
        rows={pricingRows}
        cols={[
          { key: "item_name", label: "Item" },
          { key: "supplier_name", label: "Supplier" },
          { key: "purchase_uom", label: "Unit" },
          { key: "unit_price", label: "Unit price", format: "money" },
          { key: "lead_time_days", label: "Lead time (days)" },
          { key: "is_preferred", label: "Preferred", format: "bool" },
          { key: "is_active", label: "Active", format: "bool" },
        ]}
        actions={
          ctx.canManage
            ? (r) => (
                <Button variant="outline" className="px-2 py-1 text-sm" disabled={pricing.busy} onClick={() => editPricing(r)}>
                  {t("Edit")}
                </Button>
              )
            : undefined
        }
        emptyText={t("No supplier pricing yet.")}
      />
      {ctx.canManage && (
        <Form
          title={f.pr_name ? t("Edit supplier pricing") : t("Add supplier pricing")}
          submit={f.pr_name ? t("Save pricing") : t("Add pricing")}
          onSubmit={() =>
            void pricing.act(() =>
              ctx.post("pms_master.hotel_inventory.save_supplier_item", {
                item: f.pr_item,
                supplier: f.pr_supplier,
                purchase_uom: f.pr_uom || null,
                unit_price: f.pr_price ? Number(f.pr_price) : null,
                lead_time_days: Number(f.pr_lead || 0),
                is_preferred: f.pr_preferred === "1" ? 1 : 0,
                notes: f.pr_notes || null,
                name: f.pr_name || null,
              }),
            )
          }
        >
          <F label={t("Item")}>
            <Select density="sm" fluid required value={f.pr_item ?? ""} onChange={set("pr_item")}>
              <option value="">{t("Item…")}</option>
              {ctx.items.map((i) => (
                <option key={String(i.name)} value={String(i.name)}>
                  {String(i.item_name)} ({String(i.item_code)})
                </option>
              ))}
            </Select>
          </F>
          <F label={t("Supplier")}>
            <Select density="sm" fluid required value={f.pr_supplier ?? ""} onChange={set("pr_supplier")}>
              <option value="">{t("Supplier…")}</option>
              {ctx.vendors.map((v) => (
                <option key={String(v.name)} value={String(v.name)}>
                  {String(v.vendor_name)}
                </option>
              ))}
            </Select>
          </F>
          <F label={t("Purchase unit")}>
            <Select density="sm" fluid value={f.pr_uom ?? ""} onChange={set("pr_uom")}>
              <option value="">{t("Item's purchase unit")}</option>
              {ctx.uoms.map((u) => (
                <option key={String(u.name)} value={String(u.name)}>
                  {String(u.uom_name)}
                </option>
              ))}
            </Select>
          </F>
          <F label={t("Unit price")}>
            <Input density="sm" fluid type="number" step="any" min="0" value={f.pr_price ?? ""} onChange={set("pr_price")} />
          </F>
          <F label={t("Lead time (days)")}>
            <Input density="sm" fluid type="number" step="any" min="0" value={f.pr_lead ?? ""} onChange={set("pr_lead")} />
          </F>
          <F label={t("Preferred supplier")}>
            <Select density="sm" fluid value={f.pr_preferred ?? "0"} onChange={set("pr_preferred")}>
              <option value="0">{t("No")}</option>
              <option value="1">{t("Yes")}</option>
            </Select>
          </F>
          <F label={t("Notes")}>
            <Input density="sm" fluid value={f.pr_notes ?? ""} onChange={set("pr_notes")} />
          </F>
        </Form>
      )}
    </div>
  )
}
