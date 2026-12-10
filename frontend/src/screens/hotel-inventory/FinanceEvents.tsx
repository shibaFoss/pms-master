import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { hotelInventory } from "../../lib/api"
import { useT } from "../../lib/i18n"
import { ActBanners, SectionHead, Table, useAct, type InventoryCtx, type Row } from "./shared"

export default function FinanceEvents(ctx: InventoryCtx) {
  const { t } = useT()
  const [events, setEvents] = useState<Row[]>([])
  const [policy, setPolicy] = useState("")

  const load = useCallback(async () => {
    const [ev, dash] = await Promise.all([
      ctx
        .post("pms_master.hotel_inventory.financial_events", { page: 1, page_length: 100 })
        .then((r) => r.rows ?? [])
        .catch(() => []),
      hotelInventory.dashboard(ctx.property).catch(() => null),
    ])
    setEvents(ev)
    setPolicy(String((dash as Row | null)?.policy ?? ""))
  }, [ctx.post, ctx.property])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act } = useAct(load)
  const canPost = ctx.allowed("Inventory Financial Event", "post_financial_events", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  return (
    <div className="space-y-4">
      <SectionHead title="Finance events">
        {t("Every money event references its stock document. Transfers create no event.")}
        {policy && (
          <>
            {" "}
            {t("Policy")}: <strong>{policy}</strong> — {t("change it in Settings → Hotel Inventory.")}
          </>
        )}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={events}
        cols={[
          { key: "name", label: "Event" },
          { key: "event_type", label: "Type" },
          { key: "source_name", label: "Source document" },
          { key: "amount", label: "Amount", format: "money" },
          { key: "status", label: "Status", format: "status" },
          { key: "erpnext_journal_entry", label: "ERPNext journal" },
        ]}
        actions={
          canPost
            ? (r) =>
                ["Posted", "Failed"].includes(String(r.status)) && !r.erpnext_journal_entry ? (
                  <Button
                    variant="outline"
                    className="px-2 py-1 text-sm"
                    disabled={busy}
                    onClick={() =>
                      void act(() =>
                        ctx.post("pms_master.hotel_inventory.post_financial_event_to_erpnext", {
                          event: String(r.name),
                        }),
                      )
                    }
                  >
                    {t("Post to ERPNext")}
                  </Button>
                ) : null
            : undefined
        }
        emptyText={t("No finance events yet.")}
      />
    </div>
  )
}
