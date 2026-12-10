import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { hotelInventory } from "../../lib/api"
import { useT } from "../../lib/i18n"
import { ActBanners, SectionHead, Table, useAct, type InventoryCtx, type Row } from "./shared"

export default function Ledger(ctx: InventoryCtx) {
  const { t } = useT()
  const [rows, setRows] = useState<Row[]>([])

  const load = useCallback(async () => {
    const r = await hotelInventory.ledger(ctx.property)
    setRows((r as unknown as { rows?: Row[] }).rows ?? [])
  }, [ctx.property])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canReverse = ctx.allowed("Inventory Stock Adjustment", "approve_adjustment", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Inventory ledger">
        {t("Every stock movement, in posting order. Corrections are reversal entries — history is never edited.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={rows}
        cols={[
          { key: "posted_at", label: "Posted", format: "date" },
          { key: "item_name", label: "Item" },
          { key: "location_name", label: "Location" },
          { key: "qty_change", label: "Change", format: "signed" },
          { key: "balance_after", label: "Balance after" },
          { key: "unit_cost", label: "Unit cost", format: "money" },
          { key: "reason", label: "Reason" },
          { key: "reference_name", label: "Reference" },
        ]}
        actions={
          canReverse
            ? (r) =>
                !r.reversal_of ? (
                  <Button
                    variant="outline"
                    className="px-2 py-1 text-sm"
                    disabled={busy}
                    onClick={() => {
                      const reason = window.prompt(t("Reason for reversing this entry"))
                      if (reason?.trim())
                        void act(() =>
                          ctx.post("pms_master.hotel_inventory.reverse_entry", {
                            ledger_entry: String(r.name),
                            reason,
                          }),
                        )
                    }}
                  >
                    {t("Reverse")}
                  </Button>
                ) : null
            : undefined
        }
        emptyText={t("No movements yet.")}
      />
    </div>
  )
}
