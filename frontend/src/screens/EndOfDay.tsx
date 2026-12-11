/*  Night Audit: one card per property the user can reach, with the
    business date, the property's clock and what is still open, then the
    history of past audits (a date range, exportable) with their packs. */

import { useCallback, useEffect, useState } from "react"
import { CheckCircle2, Columns3, Download, FileText, MoonStar, TriangleAlert } from "lucide-react"
import { Link, useNavigate } from "react-router-dom"
import { getCurrentProperty } from "../lib/api"
import { auditHistory, eodOverview, rebuildAuditPack, recoverStuckBusinessDate, type OverviewRow, type RunRow } from "../lib/eod"
import { serverError } from "../lib/resource"
import { Badge } from "../components/ui/badge"
import { Button } from "../components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card"
import { cur, fmtAmount } from "../lib/money"
import { useT, t as translate } from "../lib/i18n"
import { fmtDay } from "./AuditPack"
import { downloadCsv } from "../lib/csv"
import { Input, SearchInput, Select } from "../components/ui/input"
import { Banner } from "../components/ui/toast"
import { PageHeader } from "../components/ui/page-header"

const amount = (n: unknown) =>
  fmtAmount(n ?? 0)

// Audit history columns: picker + CSV share this; "Posted" shows currency.
const AUDIT_COLUMNS = [
  { id: "business_date", label: "Business date", align: "start" as const, csv: (r: RunRow) => r.business_date },
  { id: "status", label: "Status", align: "start" as const, csv: (r: RunRow) => r.status },
  { id: "run_trigger", label: "Trigger", align: "start" as const, csv: (r: RunRow) => r.run_trigger || "Manual" },
  { id: "room_charges_posted", label: "Room nights", align: "end" as const, csv: (r: RunRow) => r.room_charges_posted },
  { id: "amount_posted", label: "Posted", align: "end" as const, csv: (r: RunRow) => r.amount_posted },
  { id: "no_shows_flagged", label: "No-shows", align: "end" as const, csv: (r: RunRow) => r.no_shows_flagged },
  { id: "exceptions", label: "Exceptions", align: "end" as const, csv: (r: RunRow) => r.exceptions || 0 },
  { id: "pack", label: "Audit pack", align: "end" as const, csv: (r: RunRow) => (r.has_pack ? "Yes" : "No") },
] as const
type AuditColId = (typeof AUDIT_COLUMNS)[number]["id"]

// ponytail: per browser, like Guests; default shows every column
const AUDIT_COLS_KEY = "pms_master:cols:NightAuditHistory"

function Count({ label, n, warn }: { label: string; n: number; warn?: boolean }) {
  const { t } = useT()
  return (
    <div className="rounded-xl border border-zinc-200 px-3 py-2">
      <div className="text-xs uppercase tracking-wider text-zinc-500">{t(label)}</div>
      <div className={`mt-0.5 text-lg font-semibold tabular-nums ${n && warn ? "text-rose-600" : "text-zinc-900"}`}>
        {n}
      </div>
    </div>
  )
}

export default function EndOfDay() {
  const { t } = useT()
  const navigate = useNavigate()
  const [rows, setRows] = useState<OverviewRow[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [histProp, setHistProp] = useState(getCurrentProperty())
  const [history, setHistory] = useState<RunRow[]>([])
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [busy, setBusy] = useState<string | null>(null)
  const [search, setSearch] = useState("")
  const [debouncedSearch, setDebouncedSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [triggerFilter, setTriggerFilter] = useState("")
  const [histColsOpen, setHistColsOpen] = useState(false)
  const [hiddenHistCols, setHiddenHistCols] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(AUDIT_COLS_KEY) || "[]"))
    } catch {
      return new Set()
    }
  })

  const loadOverview = useCallback(() => {
    eodOverview()
      .then((r) => {
        setRows(r)
        if (r.length && !r.some((x) => x.property === histProp)) setHistProp(r[0].property)
      })
      .catch((e) => setErr(serverError(e)))
  }, [histProp])

  useEffect(() => {
    loadOverview()
  }, [loadOverview])

  const limit = from || to ? 400 : 60
  const loadHistory = useCallback(() => {
    if (!histProp) return
    let stale = false
    auditHistory(histProp, limit, from, to, { search: debouncedSearch, status: statusFilter, trigger: triggerFilter })
      .then((r) => { if (!stale) setHistory(r) })
      .catch(() => { if (!stale) setHistory([]) })
    return () => { stale = true }
  }, [histProp, from, to, limit, debouncedSearch, statusFilter, triggerFilter])
  useEffect(loadHistory, [loadHistory])

  // debounce the search box (300ms, like Reservations)
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])

  const toggleHistCol = (id: string) =>
    setHiddenHistCols((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else if (next.size < AUDIT_COLUMNS.length - 1) next.add(id)
      try {
        localStorage.setItem(AUDIT_COLS_KEY, JSON.stringify([...next]))
      } catch {
        /* private window: the choice lasts for this visit */
      }
      return next
    })
  const histShown = AUDIT_COLUMNS.filter((c) => !hiddenHistCols.has(c.id))
  const histOn = (id: AuditColId) => !hiddenHistCols.has(id)
  const histHead = (id: AuditColId) =>
    id === "amount_posted"
      ? t("Posted {cur}", { cur: cur() })
      : t(AUDIT_COLUMNS.find((c) => c.id === id)?.label ?? id)

  async function recover(property: string) {
    setBusy(property)
    setErr(null)
    try {
      await recoverStuckBusinessDate(property)
      loadOverview()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(null)
    }
  }

  async function rebuild(audit: string) {
    setBusy(audit)
    setErr(null)
    try {
      await rebuildAuditPack(audit)
      loadHistory()
      loadOverview()
      navigate(`/end-of-day/pack/${encodeURIComponent(audit)}`)
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(null)
    }
  }

  const exportHistory = () =>
    downloadCsv(
      `night-audits-${histProp}${from ? `-from-${from}` : ""}${to ? `-to-${to}` : ""}`,
      histShown.map((c) => histHead(c.id)),
      history.map((r) => histShown.map((c) => c.csv(r) as string | number | null)),
    )

  return (
    <>
      <PageHeader
        title="Night Audit"
        description="Close each property's business date. The automatic audit does the same at the time set in Settings, Front Desk."
        className="mb-4"
      />
      <div className="space-y-4">
      {err && <Banner kind="error">{translate(err)}</Banner>}
      {!rows && !err && <p className="text-sm text-zinc-400">{t("Loading…")}</p>}
      <div className="grid gap-4 lg:grid-cols-2">
        {(rows ?? []).map((r) => (
          <Card key={r.property}>
            <CardHeader>
              <div>
                <CardTitle>{r.property_name}</CardTitle>
                <p className="mt-0.5 text-xs text-zinc-400">
                  {t("Business date {bd} · property time {now}", {
                    bd: fmtDay(r.business_date),
                    now: r.property_now.slice(11, 16),
                  })}
                  {" · "}
                  {r.next_auto_run
                    ? t("next automatic audit {at}", { at: r.next_auto_run.slice(0, 16) })
                    : t("automatic audit off")}
                </p>
              </div>
              {r.stuck_date ? (
                <Badge tone="rose">
                  <TriangleAlert className="me-1 size-3" aria-hidden />
                  {t("Date stuck")}
                </Badge>
              ) : r.held ? (
                <Badge tone="amber">
                  <TriangleAlert className="me-1 size-3" aria-hidden />
                  {t("Audit held")}
                </Badge>
              ) : r.blockers ? (
                <Badge tone="rose">
                  <TriangleAlert className="me-1 size-3" aria-hidden />
                  {t("{n} blocker(s)", { n: r.blockers })}
                </Badge>
              ) : (
                <Badge tone="green">
                  <CheckCircle2 className="me-1 size-3" aria-hidden />
                  {t("Ready")}
                </Badge>
              )}
            </CardHeader>
            <CardContent>
              {r.stuck_date && (
                <Banner kind="error" className="mb-3">
                  {t("The night audit already closed {d}, but the business date did not move. Advance it without posting again.", {
                    d: fmtDay(r.stuck_date.business_date),
                  })}
                </Banner>
              )}
              {r.held && !r.stuck_date && (
                <Banner kind="warning" className="mb-3">
                  {t("The scheduled audit held the date. Clear the blockers, then close the day.")}
                </Banner>
              )}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Count label={translate("Arrivals pending")} n={r.arrivals_pending} />
                <Count label={translate("Departures pending")} n={r.departures_pending} warn />
                <Count label={translate("Open cashiers")} n={r.open_cashiers} warn />
                <Count label={translate("Open POS bills")} n={r.open_pos_bills} warn />
              </div>
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-zinc-500">
                  {r.last_run
                    ? t("Last closed {d}", { d: fmtDay(r.last_run.business_date) })
                    : t("No audit run yet")}
                  {r.last_run?.run_trigger ? ` · ${t(r.last_run.run_trigger)}` : ""}
                </span>
                <div className="flex flex-wrap gap-2">
                  {r.stuck_date && (
                    <Button
                      variant="outline"
                      disabled={busy === r.property}
                      onClick={() => recover(r.property)}
                    >
                      {busy === r.property ? t("Saving…") : t("Advance date")}
                    </Button>
                  )}
                  {r.last_run?.has_pack && (
                    <Button
                      variant="outline"
                      onClick={() => navigate(`/end-of-day/pack/${encodeURIComponent(r.last_run!.audit)}`)}
                    >
                      <FileText className="size-4" aria-hidden />
                      {t("Print pack")}
                    </Button>
                  )}
                  <Button onClick={() => navigate(`/end-of-day/${encodeURIComponent(r.property)}`)}>
                    <MoonStar className="size-4" aria-hidden />
                    {r.blockers || r.held ? t("Review and close") : t("Close the day")}
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("Audit history")}</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchInput density="sm" className="w-56"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("Date or audit…")}
            />
            {(rows?.length ?? 0) > 1 && (
              <Select density="sm" fluid value={histProp}
                onChange={(e) => setHistProp(e.target.value)}
                aria-label={t("Property")}
              >
                {rows!.map((r) => (
                  <option key={r.property} value={r.property}>{r.property_name}</option>
                ))}
              </Select>
            )}
            <Select density="sm" fluid value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Status") })}</option>
              <option value="Completed">{t("Completed")}</option>
              <option value="Completed with Warnings">{t("Completed with Warnings")}</option>
            </Select>
            <Select density="sm" fluid value={triggerFilter}
              onChange={(e) => setTriggerFilter(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Trigger") })}</option>
              <option value="Manual">{t("Manual")}</option>
              <option value="Scheduled">{t("Scheduled")}</option>
              <option value="System">{t("System")}</option>
            </Select>
            <div className="flex items-center gap-1.5 text-sm text-zinc-500">
              <span className="text-xs">{t("From")}</span>
              <Input density="sm" fluid type="date" aria-label={t("From")} value={from} onChange={(e) => setFrom(e.target.value)} />
              <span className="text-xs">{t("to")}</span>
              <Input density="sm" fluid type="date" aria-label={t("To")} value={to} onChange={(e) => setTo(e.target.value)} />
              {(from || to) && (
                <button
                  className="text-xs text-zinc-400 hover:text-zinc-600"
                  onClick={() => {
                    setFrom("")
                    setTo("")
                  }}
                >
                  {t("Clear")}
                </button>
              )}
            </div>
            <div className="relative ml-auto flex items-center gap-2">
              <button
                onClick={exportHistory}
                disabled={history.length === 0}
                title={t("Download the current view as CSV (Excel-ready)")}
                className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700 disabled:opacity-50"
              >
                <Download className="size-4" aria-hidden />
                {t("Export")}
              </button>
              <div className="relative">
                <button
                  onClick={() => setHistColsOpen((o) => !o)}
                  title={t("Choose which columns this table shows")}
                  aria-label={t("Configure table columns")}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700"
                >
                  <Columns3 className="size-4" aria-hidden />
                  {t("Columns")}
                </button>
                {histColsOpen && (
                  <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-zinc-200 bg-white p-2 shadow-xl">
                    {AUDIT_COLUMNS.map((c) => (
                      <label
                        key={c.id}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-zinc-50"
                      >
                        <input
                          type="checkbox"
                          className="size-4 accent-brand-600"
                          checked={!hiddenHistCols.has(c.id)}
                          onChange={() => toggleHistCol(c.id)}
                        />
                        {t(c.label)}
                      </label>
                    ))}
                    <button
                      className="mt-1 w-full rounded-lg px-2 py-1 text-left text-xs text-zinc-400 hover:text-zinc-600"
                      onClick={() => setHistColsOpen(false)}
                    >
                      {t("Done")}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-start text-xs font-medium uppercase tracking-wider text-zinc-500">
                  {histShown.map((c) => (
                    <th key={c.id} className={`py-2 pe-3 ${c.align === "end" ? "text-end" : "text-start"}`}>
                      {histHead(c.id)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {history.map((r) => (
                  <tr key={r.name}>
                    {histOn("business_date") && (
                      <td className="py-2 pe-3 font-medium">{fmtDay(r.business_date)}</td>
                    )}
                    {histOn("status") && (
                      <td className="py-2 pe-3">
                        <Badge tone={r.status === "Completed" ? "green" : "amber"}>{t(r.status)}</Badge>
                      </td>
                    )}
                    {histOn("run_trigger") && (
                      <td className="py-2 pe-3 text-zinc-500">{t(r.run_trigger || "Manual")}</td>
                    )}
                    {histOn("room_charges_posted") && (
                      <td className="py-2 pe-3 text-end tabular-nums">{r.room_charges_posted}</td>
                    )}
                    {histOn("amount_posted") && (
                      <td className="py-2 pe-3 text-end tabular-nums">{amount(r.amount_posted)}</td>
                    )}
                    {histOn("no_shows_flagged") && (
                      <td className="py-2 pe-3 text-end tabular-nums">{r.no_shows_flagged}</td>
                    )}
                    {histOn("exceptions") && (
                      <td className="py-2 pe-3 text-end tabular-nums">{r.exceptions || 0}</td>
                    )}
                    {histOn("pack") && (
                      <td className="py-2 text-end">
                        {r.has_pack ? (
                          <Link
                            to={`/end-of-day/pack/${encodeURIComponent(r.name)}`}
                            className="inline-flex items-center gap-1 text-brand-700 hover:underline"
                          >
                            <FileText className="size-4" aria-hidden />
                            {t("Print")}
                          </Link>
                        ) : (
                          <Button
                            variant="ghost"
                            className="h-8 px-2 text-xs"
                            disabled={busy === r.name}
                            onClick={() => rebuild(r.name)}
                          >
                            {busy === r.name ? t("Building…") : t("Rebuild pack")}
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
                {history.length === 0 && (
                  <tr>
                    <td colSpan={histShown.length} className="py-6 text-center text-zinc-400">
                      {t("No audits found.")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {history.length >= limit && (
            <p className="mt-2 text-xs text-zinc-500">
              {t("Showing the latest {n}. Pick From and To dates to see others.", { n: limit })}
            </p>
          )}
        </CardContent>
      </Card>
      </div>
    </>
  )
}
