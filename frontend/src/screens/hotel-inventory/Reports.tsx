import { useCallback, useEffect, useState } from "react"
import { Download, RefreshCw } from "lucide-react"

import { Button } from "../../components/ui/button"
import { downloadCsv } from "../../lib/csv"
import { useT } from "../../lib/i18n"
import { hotelInventory } from "../../lib/api"
import { ActBanners, SectionHead, Table, useAct, type InventoryCtx, type Row } from "./shared"
import { Select } from "../../components/ui/input"

const REPORTS: [string, string][] = [
  ["current_stock", "Current stock"],
  ["valuation", "Stock valuation"],
  ["item_movement", "Item movement"],
  ["department_consumption", "Department consumption"],
  ["location_stock", "Location-wise stock"],
  ["purchase_history", "Purchase history"],
  ["supplier_purchase", "Supplier-wise purchases"],
  ["pending_pos", "Pending purchase orders"],
  ["goods_received", "Goods received"],
  ["stock_transfers", "Stock transfers"],
  ["stock_returns", "Stock returns"],
  ["wastage", "Wastage"],
  ["audit_variance", "Stock audit variance"],
  ["low_stock", "Low stock"],
  ["expiry", "Expiry"],
  ["asset_register", "Asset register"],
  ["asset_assignments", "Asset assignments"],
  ["asset_maintenance", "Asset maintenance"],
  ["reconciliation", "Inventory ↔ Finance reconciliation"],
]

export default function Reports(ctx: InventoryCtx) {
  const { t } = useT()
  const [reportName, setReportName] = useState("current_stock")
  const [reportRows, setReportRows] = useState<Row[]>([])

  const load = useCallback(async () => {
    const r = await hotelInventory.report(ctx.property, reportName)
    setReportRows(r.rows ?? [])
  }, [ctx.property, reportName])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err } = useAct(load)

  const exportReport = () => {
    if (!reportRows.length) return
    const cols = Object.keys(reportRows[0]).filter((k) => !k.startsWith("_"))
    downloadCsv(
      `hotel-inventory-${reportName}`,
      cols,
      reportRows.map((r) => cols.map((c) => (r[c] == null ? "" : String(r[c])))),
    )
  }

  return (
    <div className="space-y-3">
      <SectionHead title="Inventory reports">
        {t("Stock, movement, purchasing and asset reports. Export the current report as CSV.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <div className="flex flex-wrap items-center gap-2">
        <Select density="sm" fluid value={reportName} onChange={(e) => setReportName(e.target.value)} aria-label={t("Report")}>
          {REPORTS.map(([v, label]) => (
            <option key={v} value={v}>
              {t(label)}
            </option>
          ))}
        </Select>
        <Button variant="outline" disabled={!reportRows.length} onClick={exportReport}>
          <Download className="size-4" /> {t("Export CSV")}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void load()}>
          <RefreshCw className="size-4" /> {t("Run again")}
        </Button>
      </div>
      <Table rows={reportRows} emptyText={t("No rows for this report yet.")} />
    </div>
  )
}
