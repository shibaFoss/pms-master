import { useCallback, useEffect, useState } from "react"

import { Button } from "../../components/ui/button"
import { Sheet } from "../../components/ui/sheet"
import { useT } from "../../lib/i18n"
import { serverError } from "../../lib/resource"
import { ActBanners, F, Form, LocSelect, SectionHead, Table, useAct, useFormState, type InventoryCtx, type Row } from "./shared"
import { Input, Select } from "../../components/ui/input"

export default function Assets(ctx: InventoryCtx) {
  const { t } = useT()
  const [docs, setDocs] = useState<Row[]>([])
  const { f, set } = useFormState()

  const load = useCallback(async () => {
    const r = await ctx.post("pms_master.hotel_inventory.assets", { property: ctx.property, page: 1, page_length: 100 })
    setDocs(r.rows ?? r ?? [])
  }, [ctx.post, ctx.property])

  useEffect(() => {
    void load()
  }, [load, ctx.refreshTick])

  const { busy, msg, err, act, setErr } = useAct(load)

  const [historyFor, setHistoryFor] = useState<Row | null>(null)
  const [history, setHistory] = useState<{ assignments: Row[]; maintenance: Row[]; events: Row[] } | null>(null)
  const openHistory = async (r: Row) => {
    setHistoryFor(r)
    setHistory(null)
    try {
      const [hist, ev] = await Promise.all([
        ctx.post("pms_master.hotel_inventory.asset_history", { asset: String(r.name) }),
        ctx
          .post("pms_master.hotel_inventory.financial_events", { page: 1, page_length: 100 })
          .then((x) => (x.rows ?? []) as Row[])
          .catch(() => [] as Row[]),
      ])
      setHistory({
        assignments: (hist.assignments ?? []) as Row[],
        maintenance: (hist.maintenance ?? []) as Row[],
        events: ev.filter((e) => String(e.source_name ?? "") === String(r.name)),
      })
    } catch (e) {
      setErr(t(serverError(e)))
    }
  }
  const canManage = ctx.allowed("Inventory Asset", "manage_assets", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canAssign = ctx.allowed("Inventory Asset", "assign_assets", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canMaintain = ctx.allowed("Inventory Asset", "record_maintenance", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
    "Storekeeper",
  ])
  const canDispose = ctx.allowed("Inventory Asset", "dispose_assets", [
    "Finance",
    "Hotel Admin",
    "System Manager",
    "Administrator",
  ])

  const assetOptions = (
    <>
      <option value="">{t("Choose an asset…")}</option>
      {docs.map((a) => (
        <option key={String(a.name)} value={String(a.name)}>
          {String(a.asset_name ?? a.name)} ({String(a.name)}) · {String(a.status ?? "")}
        </option>
      ))}
    </>
  )

  return (
    <div className="space-y-4">
      <SectionHead title="Assets">
        {t("Durable equipment the hotel owns — register it, assign it to a department, and record its maintenance.")}
      </SectionHead>
      <ActBanners msg={msg} err={err} />
      <Table
        rows={docs}
        cols={[
          { key: "name", label: "Asset" },
          { key: "asset_name", label: "Name" },
          { key: "serial_number", label: "Serial number" },
          { key: "status", label: "Status", format: "status" },
          { key: "assigned_department", label: "Department" },
          { key: "purchase_cost", label: "Purchase cost", format: "money" },
          { key: "warranty_expiry", label: "Warranty expiry", format: "date" },
        ]}
        actions={(r) => (
          <>
            <Button variant="outline" className="px-2 py-1 text-sm" onClick={() => void openHistory(r)}>
              {t("History")}
            </Button>
            {canDispose && r.status !== "Disposed" && (
              <Button
                variant="outline"
                className="px-2 py-1 text-sm"
                disabled={busy}
                onClick={() =>
                  void act(() => ctx.post("pms_master.hotel_inventory.dispose_asset", { asset: String(r.name) }))
                }
              >
                {t("Dispose")}
              </Button>
            )}
          </>
        )}
        emptyText={t("No assets registered yet.")}
      />
      {canManage && (
        <Form
          title={t("Register an asset")}
          submit={t("Register")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.register_asset", {
                asset_name: f.as_name,
                serial_number: f.as_serial || null,
                item: f.as_item || null,
                brand_model: f.as_brand || null,
                purchase_reference: f.as_pref || null,
                purchase_date: f.as_date || null,
                purchase_cost: Number(f.as_cost || 0),
                warranty_expiry: f.as_warr || null,
                assigned_department: f.as_dept || null,
                assigned_location: f.as_loc || null,
                assigned_room: f.as_room || null,
                responsible_employee: f.as_emp || null,
                condition: f.as_condition || "Good",
              }),
            )
          }
        >
          <F label={t("Asset name")}>
            <Input density="sm" fluid required value={f.as_name ?? ""} onChange={set("as_name")} />
          </F>
          <F label={t("Serial number")}>
            <Input density="sm" fluid value={f.as_serial ?? ""} onChange={set("as_serial")} />
          </F>
          <F label={t("Item (optional)")}>
            <Select density="sm" fluid value={f.as_item ?? ""} onChange={set("as_item")}>
              <option value="">{t("None")}</option>
              {ctx.items.map((i) => (
                <option key={String(i.name)} value={String(i.name)}>
                  {String(i.item_name)}
                </option>
              ))}
            </Select>
          </F>
          <F label={t("Brand / model")}>
            <Input density="sm" fluid value={f.as_brand ?? ""} onChange={set("as_brand")} />
          </F>
          <F label={t("Purchase reference")}>
            <Input density="sm" fluid value={f.as_pref ?? ""} onChange={set("as_pref")} />
          </F>
          <F label={t("Purchase date")}>
            <Input density="sm" fluid type="date" value={f.as_date ?? ""} onChange={set("as_date")} />
          </F>
          <F label={t("Purchase cost")}>
            <Input density="sm" fluid type="number" step="any" value={f.as_cost ?? ""} onChange={set("as_cost")} />
          </F>
          <F label={t("Warranty expiry")}>
            <Input density="sm" fluid type="date" value={f.as_warr ?? ""} onChange={set("as_warr")} />
          </F>
          <F label={t("Department")}>
            <Input density="sm" fluid value={f.as_dept ?? ""} onChange={set("as_dept")} />
          </F>
          <LocSelect locations={ctx.locations} value={f.as_loc ?? ""} onChange={set("as_loc")} label={t("Location")} />
          <F label={t("Room")}>
            <Input density="sm" fluid placeholder={t("e.g. 204 (optional)")}
              value={f.as_room ?? ""}
              onChange={set("as_room")}
            />
          </F>
          <F label={t("Responsible employee")}>
            <Input density="sm" fluid value={f.as_emp ?? ""} onChange={set("as_emp")} />
          </F>
          <F label={t("Condition")}>
            <Select density="sm" fluid value={f.as_condition ?? "Good"} onChange={set("as_condition")}>
              {["Good", "Working", "Damaged", "Poor"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </F>
        </Form>
      )}
      {canAssign && (
        <Form
          title={t("Assign / reassign an asset")}
          submit={t("Assign")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.assign_asset", {
                asset: f.as_target,
                assigned_department: f.as_dept2 || null,
                assigned_location: f.as_loc2 || null,
                assigned_room: f.as_room2 || null,
                responsible_employee: f.as_emp2 || null,
                condition: f.as_condition2 || null,
              }),
            )
          }
        >
          <F label={t("Asset")}>
            <Select density="sm" fluid required value={f.as_target ?? ""} onChange={set("as_target")}>
              {assetOptions}
            </Select>
          </F>
          <F label={t("Department")}>
            <Input density="sm" fluid value={f.as_dept2 ?? ""} onChange={set("as_dept2")} />
          </F>
          <LocSelect locations={ctx.locations} value={f.as_loc2 ?? ""} onChange={set("as_loc2")} label={t("Location")} />
          <F label={t("Room")}>
            <Input density="sm" fluid placeholder={t("e.g. 204 (optional)")}
              value={f.as_room2 ?? ""}
              onChange={set("as_room2")}
            />
          </F>
          <F label={t("Responsible employee")}>
            <Input density="sm" fluid value={f.as_emp2 ?? ""} onChange={set("as_emp2")} />
          </F>
          <F label={t("Condition (blank = keep current)")}>
            <Select density="sm" fluid value={f.as_condition2 ?? ""} onChange={set("as_condition2")}>
              <option value="">{t("Keep current")}</option>
              {["Good", "Working", "Damaged", "Poor"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </Select>
          </F>
        </Form>
      )}
      {canMaintain && (
        <Form
          title={t("Record maintenance")}
          submit={t("Record")}
          onSubmit={() =>
            void act(() =>
              ctx.post("pms_master.hotel_inventory.record_asset_maintenance", {
                asset: f.mt_asset,
                description: f.mt_desc,
                maintenance_type: f.mt_type || "Routine",
                cost: Number(f.mt_cost || 0),
                maintenance_date: f.mt_date || null,
              }),
            )
          }
        >
          <F label={t("Asset")}>
            <Select density="sm" fluid required value={f.mt_asset ?? ""} onChange={set("mt_asset")}>
              {assetOptions}
            </Select>
          </F>
          <F label={t("What was done")}>
            <Input density="sm" fluid required value={f.mt_desc ?? ""} onChange={set("mt_desc")} />
          </F>
          <F label={t("Type")}>
            <Select density="sm" fluid value={f.mt_type ?? "Routine"} onChange={set("mt_type")}>
              {["Routine", "Repair", "Inspection", "Other"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </Select>
          </F>
          <F label={t("Cost")}>
            <Input density="sm" fluid type="number" step="any" value={f.mt_cost ?? ""} onChange={set("mt_cost")} />
          </F>
          <F label={t("Date")}>
            <Input density="sm" fluid type="date" value={f.mt_date ?? ""} onChange={set("mt_date")} />
          </F>
        </Form>
      )}

      {historyFor && (
        <Sheet
          wide
          title={String(historyFor.asset_name ?? "")}
          description={`${String(historyFor.name ?? "")} · ${String(historyFor.serial_number ?? "—")} · ${String(historyFor.status ?? "")}`}
          onClose={() => {
            setHistoryFor(null)
            setHistory(null)
          }}
        >
          {!history ? (
            <p className="text-sm text-zinc-500">{t("Loading…")}</p>
          ) : (
            <div className="space-y-5">
              <div>
                <h3 className="mb-2 font-semibold">{t("Assignments")}</h3>
                <Table
                  rows={history.assignments}
                  cols={[
                    { key: "assigned_on", label: "Assigned", format: "date" },
                    { key: "assigned_department", label: "Department" },
                    { key: "assigned_location", label: "Location" },
                    { key: "assigned_room", label: "Room" },
                    { key: "responsible_employee", label: "Responsible employee" },
                    { key: "condition_at_assignment", label: "Condition" },
                    { key: "released_on", label: "Released", format: "date" },
                  ]}
                  emptyText={t("No assignments yet.")}
                />
              </div>
              <div>
                <h3 className="mb-2 font-semibold">{t("Maintenance")}</h3>
                <Table
                  rows={history.maintenance}
                  cols={[
                    { key: "maintenance_date", label: "Date", format: "date" },
                    { key: "maintenance_type", label: "Type" },
                    { key: "description", label: "What was done" },
                    { key: "cost", label: "Cost", format: "money" },
                    { key: "next_due_date", label: "Next due", format: "date" },
                    { key: "done_by", label: "Done by" },
                  ]}
                  emptyText={t("No maintenance recorded yet.")}
                />
              </div>
              <div>
                <h3 className="mb-2 font-semibold">{t("Finance & depreciation link")}</h3>
                <p className="mb-2 text-sm text-zinc-600">
                  {t(
                    "Depreciation is calculated in your accounting system (ERPNext) from the acquisition journal. The journals this asset has posted are linked here.",
                  )}
                </p>
                <Table
                  rows={history.events}
                  cols={[
                    { key: "event_type", label: "Type" },
                    { key: "event_date", label: "Date", format: "date" },
                    { key: "amount", label: "Amount", format: "money" },
                    { key: "status", label: "Status", format: "status" },
                    { key: "erpnext_journal_entry", label: "ERPNext journal" },
                  ]}
                  emptyText={t("No finance events yet for this asset.")}
                />
              </div>
            </div>
          )}
        </Sheet>
      )}
    </div>
  )
}
