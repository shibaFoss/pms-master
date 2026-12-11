
import { useCallback, useEffect, useState } from "react"
import { Columns3, Download, MoonStar, Wallet } from "lucide-react"
import { useNavigate } from "react-router-dom"
import { call, getCurrentProperty, serverError } from "../lib/api"
import { listResource, type Row } from "../lib/resource"
import { auditHistory, type RunRow } from "../lib/eod"
import { Badge } from "../components/ui/badge"
import { Button } from "../components/ui/button"
import { cur, fmtMoney, moneyLocale, fmtAmount } from "../lib/money"
import { DataTable } from "../components/ui/data-table"
import { useT, uiDateLocale } from "../lib/i18n"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "../components/ui/card"
import { PageHeader } from "../components/ui/page-header"
import { Input, SearchInput, Select } from "../components/ui/input"
import { Banner } from "../components/ui/toast"
import { downloadCsv } from "../lib/csv"

const inr = (n: unknown) =>
  fmtAmount(n ?? 0)

const fmtDate = (d: unknown) =>
  d
    ? new Date(String(d) + "T00:00:00").toLocaleDateString(uiDateLocale(moneyLocale()), {
        day: "2-digit",
        month: "short",
        year: "numeric",
      })
    : "-"
const fmtWhen = (d: unknown) =>
  d
    ? new Date(String(d).replace(" ", "T").slice(0, 19)).toLocaleString(
        uiDateLocale(moneyLocale()),
        { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" },
      )
    : ""

type GuestOwing = {
  folio: string; guest_name: string; balance: number; reservation: string
  status: string; check_in_date: string; check_out_date: string
}

// Folios table columns: picker + CSV share this; the header shows currency.
const FOLIO_COLUMNS = [
  { id: "name", label: "Folio", csv: (f: Row) => f.name },
  { id: "guest_name", label: "Guest", csv: (f: Row) => (f.guest_name as string) ?? "" },
  { id: "folio_type", label: "Type", csv: (f: Row) => (f.folio_type as string) ?? "" },
  { id: "status", label: "Status", csv: (f: Row) => (f.status as string) ?? "" },
  { id: "invoice_number", label: "Invoice", csv: (f: Row) => (f.invoice_number as string) ?? "" },
  { id: "grand_total", label: "Total", csv: (f: Row) => (f.grand_total as number) ?? "" },
  { id: "payments_total", label: "Paid", csv: (f: Row) => (f.payments_total as number) ?? "" },
  { id: "balance", label: "Balance", csv: (f: Row) => (f.balance as number) ?? "" },
] as const
type FolioColId = (typeof FOLIO_COLUMNS)[number]["id"]

// per browser, like Guests/ResourceScreen; default shows every column
const FOLIO_COLS_KEY = "pms_master:cols:Folio"
const FOLIO_PAGE = 25
const FOLIO_FIELDS = [
  "name", "guest_name", "reservation", "status", "folio_type", "invoice_number",
  "grand_total", "payments_total", "balance", "opened_on",
]

// the day after a YYYY-MM-DD picker value, for an opened_on < bound
const dayAfter = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number)
  const n = new Date(y, m - 1, dd + 1)
  const p2 = (x: number) => String(x).padStart(2, "0")
  return `${n.getFullYear()}-${p2(n.getMonth() + 1)}-${p2(n.getDate())}`
}

export default function Billing() {
  const { t, tn } = useT()
  const [folios, setFolios] = useState<Row[]>([])
  const [auditRuns, setAuditRuns] = useState<RunRow[]>([])
  const [owing, setOwing] = useState<GuestOwing[]>([])
  const [search, setSearch] = useState("")
  const [debounced, setDebounced] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [balanceFilter, setBalanceFilter] = useState("")
  const [typeFilter, setTypeFilter] = useState("")
  const [openedFrom, setOpenedFrom] = useState("")
  const [openedTo, setOpenedTo] = useState("")
  const [page, setPage] = useState(0)
  const [folioError, setFolioError] = useState<string | null>(null)
  const [folioColsOpen, setFolioColsOpen] = useState(false)
  const [hiddenFolioCols, setHiddenFolioCols] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(FOLIO_COLS_KEY) || "[]"))
    } catch {
      return new Set()
    }
  })
  const navigate = useNavigate()

  const load = useCallback(() => {
    // departed guests who still owe: the desk chases these, not credit control
    call<GuestOwing[]>("pms_master.receivables.guests_owing", { property: getCurrentProperty() })
      .then(setOwing).catch(() => setOwing([]))
    auditHistory(getCurrentProperty(), 8)
      .then(setAuditRuns)
      .catch(() => setAuditRuns([]))
  }, [])

  useEffect(load, [load])

  // Folios list: same server-side search/filter/page pattern as
  // Reservations (ResourceScreen) - search the guest, folio id,
  // invoice number and booking ref; filter status/balance/type/opened.
  const toggleFolioCol = (id: string) =>
    setHiddenFolioCols((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else if (next.size < FOLIO_COLUMNS.length - 1) next.add(id)
      try {
        localStorage.setItem(FOLIO_COLS_KEY, JSON.stringify([...next]))
      } catch {
        /* private window: the choice lasts for this visit */
      }
      return next
    })
  const folioShown = FOLIO_COLUMNS.filter((c) => !hiddenFolioCols.has(c.id))
  const folioOn = (id: FolioColId) => !hiddenFolioCols.has(id)
  const folioHead = (id: FolioColId) =>
    id === "grand_total"
      ? t("Total {cur}", { cur: cur() })
      : id === "payments_total"
        ? t("Paid {cur}", { cur: cur() })
        : id === "balance"
          ? t("Balance {cur}", { cur: cur() })
          : t(FOLIO_COLUMNS.find((c) => c.id === id)?.label ?? id)

  function folioFilters(): (string | number)[][] {
    const filters: (string | number)[][] = [["property", "=", getCurrentProperty()]]
    if (statusFilter) filters.push(["status", "=", statusFilter])
    if (balanceFilter === "due") filters.push(["balance", ">", 0])
    else if (balanceFilter === "settled") filters.push(["balance", "=", 0])
    else if (balanceFilter === "credit") filters.push(["balance", "<", 0])
    if (typeFilter) filters.push(["folio_type", "=", typeFilter])
    if (openedFrom) filters.push(["opened_on", ">=", openedFrom])
    if (openedTo) filters.push(["opened_on", "<", dayAfter(openedTo)])
    return filters
  }
  const folioOrFilters = debounced
    ? ["guest_name", "name", "invoice_number", "reservation"].map(
        (f) => [f, "like", `%${debounced}%`],
      )
    : undefined

  // debounce the search box; any search/filter change resets the page
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(search.trim()), 300)
    return () => clearTimeout(timer)
  }, [search])
  useEffect(
    () => setPage(0),
    [debounced, statusFilter, balanceFilter, typeFilter, openedFrom, openedTo],
  )

  const loadFolios = useCallback(() => {
    listResource("Folio", {
      fields: FOLIO_FIELDS,
      filters: folioFilters(),
      orFilters: folioOrFilters,
      orderBy: "modified desc",
      limit: FOLIO_PAGE,
      start: page * FOLIO_PAGE,
    })
      .then((r) => {
        setFolios(r)
        setFolioError(null)
      })
      .catch((e) => {
        setFolios([])
        setFolioError(serverError(e))
      })
    // folioFilters/folioOrFilters follow the same state listed here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debounced, statusFilter, balanceFilter, typeFilter, openedFrom, openedTo, page])

  useEffect(loadFolios, [loadFolios])

  async function exportFolios() {
    const all = await listResource("Folio", {
      fields: FOLIO_FIELDS,
      filters: folioFilters(),
      orFilters: folioOrFilters,
      orderBy: "modified desc",
      limit: 2000,
    }).catch(() => [] as Row[])
    downloadCsv(
      `folios-${new Date().toISOString().slice(0, 10)}`,
      folioShown.map((c) => t(c.label)),
      all.map((f) => folioShown.map((c) => c.csv(f) as string | number | null)),
    )
  }

  return (
    <>
      <PageHeader
        title="Billing"
        description="Night audit status, the cashier till and guests who left owing."
        className="mb-4"
      />
      <div className="space-y-4">
      <Card>
        <CardHeader>
          <div>
            <CardTitle>{t("Night Audit")}</CardTitle>
            <p className="mt-0.5 text-sm text-zinc-400">
              {t("Clear what is open, post room and tax, roll the business date and print the audit pack. Runs automatically every night at the time set in Settings.")}
            </p>
          </div>
          <Button onClick={() => navigate(`/end-of-day/${encodeURIComponent(getCurrentProperty())}`)}>
            <MoonStar className="size-4" aria-hidden />
            {t("Open Night Audit")}
          </Button>
        </CardHeader>
        {auditRuns.length > 0 && (
          <CardContent className="pt-0">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                {t("Recent runs")}
              </span>
              <button type="button" className="text-xs text-brand-700 hover:underline" onClick={() => navigate("/end-of-day")}>
                {t("All audits")}
              </button>
            </div>
            <ul className="divide-y divide-zinc-100 text-sm">
              {auditRuns.map((r) => (
                <li
                  key={r.name}
                  className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 py-1.5"
                >
                  <span className="w-28 font-medium">
                    {fmtDate(r.business_date)}
                  </span>
                  <span className="flex-1 text-zinc-500">
                    {tn(Number(r.room_charges_posted) || 0, "{n} night", "{n} nights")}
                    {` · ${cur()}${inr(r.amount_posted)} · `}
                    {tn(Number(r.folios_opened) || 0, "{n} folio", "{n} folios")}
                    {" · "}
                    {tn(Number(r.no_shows_flagged) || 0, "{n} no-show", "{n} no-shows")}
                    {Number(r.late_arrivals_held) > 0 &&
                      ` · ${t("{n} late arrival(s) held", { n: Number(r.late_arrivals_held) })}`}
                    {Number(r.exceptions) > 0 &&
                      ` · ${t("{n} exception(s)", { n: Number(r.exceptions) })}`}
                  </span>
                  <span className="text-xs text-zinc-400">
                    {t("ran {when}", { when: fmtWhen(r.creation) })}
                  </span>
                  {r.has_pack ? (
                    <button
                      type="button"
                      className="text-xs text-brand-700 hover:underline"
                      onClick={() => navigate(`/end-of-day/pack/${encodeURIComponent(r.name)}`)}
                    >
                      {t("View audit pack")}
                    </button>
                  ) : (
                    <span className="text-xs text-zinc-300">{t("No pack")}</span>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader className="pb-4">
          <div>
            <CardTitle>{t("Cashier till")}</CardTitle>
            <p className="mt-0.5 text-sm text-zinc-400">
              {t("Open your till, reconcile cash and close the session under Finance → Cashier. Collections live there now.")}
            </p>
          </div>
          <Button variant="outline" onClick={() => navigate("/cashier")}>
            <Wallet className="size-4" aria-hidden />
            {t("Open My Till")}
          </Button>
        </CardHeader>
      </Card>

      {owing.length ? (
        <Card>
          <CardHeader>
            <div>
              <CardTitle>{t("Guests left owing")}</CardTitle>
              <p className="mt-0.5 text-sm text-zinc-400">{t("Departed stays with a balance. Open the folio to take the payment or move it to a company.")}</p>
            </div>
          </CardHeader>
          <CardContent>
            <DataTable<GuestOwing>
              id="billing.guests_owing" exportName="guests-left-owing" rows={owing} rowKey={(g) => g.folio}
              onRowClick={(g) => navigate(`/billing/${encodeURIComponent(g.folio)}`)}
              columns={[
                { key: "guest_name", label: t("Guest"), render: (g) => <span className="font-medium">{g.guest_name}</span> },
                { key: "reservation", label: t("Booking"), render: (g) => <span className="font-mono text-xs">{g.reservation}</span> },
                { key: "check_in_date", label: t("Stay"), render: (g) => <span className="text-xs text-zinc-500">{g.check_in_date} → {g.check_out_date}</span> },
                { key: "status", label: t("Status"), render: (g) => <span className="text-xs">{t(g.status)}</span> },
                { key: "balance", label: t("Owed"), align: "right", render: (g) => <span className="font-medium">{fmtMoney(g.balance)}</span> },
              ]}
            />
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <div>
            <CardTitle>{t("Folios")}</CardTitle>
            <p className="mt-0.5 text-sm text-zinc-400">
              {t("Click a folio to post charges, settle and print the GST invoice")}
            </p>
          </div>
        </CardHeader>
        <CardContent>
          {folioError && (
            <Banner kind="error" className="mb-3">
              {folioError}
            </Banner>
          )}
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <SearchInput density="sm" className="w-56"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("Guest, folio or invoice…")}
            />
            <Select density="sm" fluid value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Status") })}</option>
              <option value="Open">{t("Open")}</option>
              <option value="Closed">{t("Closed")}</option>
            </Select>
            <Select density="sm" fluid value={balanceFilter}
              onChange={(e) => setBalanceFilter(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Balance") })}</option>
              <option value="due">{t("With balance due")}</option>
              <option value="settled">{t("Settled")}</option>
              <option value="credit">{t("Credit balance")}</option>
            </Select>
            <Select density="sm" fluid value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Type") })}</option>
              <option value="Guest">{t("Guest")}</option>
              <option value="Extra">{t("Extra")}</option>
              <option value="Company">{t("Company")}</option>
              <option value="Group">{t("Group")}</option>
              <option value="Account">{t("Account")}</option>
            </Select>
            <div className="flex items-center gap-1.5 text-sm text-zinc-500">
              <span className="text-xs">{t("Opened")}</span>
              <Input density="sm" fluid
                type="date"
                aria-label={`${t("Opened")} ${t("from")}`}
                value={openedFrom}
                onChange={(e) => setOpenedFrom(e.target.value)}
              />
              <span className="text-xs">{t("to")}</span>
              <Input density="sm" fluid
                type="date"
                aria-label={`${t("Opened")} ${t("to")}`}
                value={openedTo}
                onChange={(e) => setOpenedTo(e.target.value)}
              />
              {(openedFrom || openedTo) && (
                <button
                  className="text-xs text-zinc-400 hover:text-zinc-600"
                  onClick={() => {
                    setOpenedFrom("")
                    setOpenedTo("")
                  }}
                >
                  {t("Clear")}
                </button>
              )}
            </div>
            <div className="relative ml-auto flex items-center gap-2">
              <button
                onClick={exportFolios}
                disabled={folios.length === 0}
                title={t("Download the current view as CSV (Excel-ready)")}
                aria-label={t("Export as CSV")}
                className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700 disabled:opacity-50"
              >
                <Download className="size-4" aria-hidden />
                {t("Export")}
              </button>
              <div className="relative">
                <button
                  onClick={() => setFolioColsOpen((o) => !o)}
                  title={t("Choose which columns this table shows")}
                  aria-label={t("Configure table columns")}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700"
                >
                  <Columns3 className="size-4" aria-hidden />
                  {t("Columns")}
                </button>
                {folioColsOpen && (
                  <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-zinc-200 bg-white p-2 shadow-xl">
                    {FOLIO_COLUMNS.map((c) => (
                      <label
                        key={c.id}
                        className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-zinc-50"
                      >
                        <input
                          type="checkbox"
                          className="size-4 accent-brand-600"
                          checked={!hiddenFolioCols.has(c.id)}
                          onChange={() => toggleFolioCol(c.id)}
                        />
                        {t(c.label)}
                      </label>
                    ))}
                    <button
                      className="mt-1 w-full rounded-lg px-2 py-1 text-left text-xs text-zinc-400 hover:text-zinc-600"
                      onClick={() => setFolioColsOpen(false)}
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
                <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                  {folioShown.map((c) => (
                    <th key={c.id} className="py-2 pr-4">{folioHead(c.id)}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {folios.map((f) => {
                  const bal = Number(f.balance)
                  return (
                  <tr
                    key={f.name}
                    className="cursor-pointer hover:bg-zinc-50"
                    onClick={() => navigate(`/billing/${encodeURIComponent(f.name)}`)}
                  >
                    {folioOn("name") && <td className="py-2.5 pr-4 font-medium">{f.name}</td>}
                    {folioOn("guest_name") && <td className="py-2.5 pr-4">{String(f.guest_name ?? "-")}</td>}
                    {folioOn("folio_type") && (
                      <td className="py-2.5 pr-4 text-zinc-500">
                        {f.folio_type ? t(String(f.folio_type)) : "-"}
                      </td>
                    )}
                    {folioOn("status") && (
                      <td className="py-2.5 pr-4">
                        <Badge tone={f.status === "Open" ? "amber" : "green"}>
                          {t(String(f.status))}
                        </Badge>
                      </td>
                    )}
                    {folioOn("invoice_number") && (
                      <td className="py-2.5 pr-4 text-zinc-500">
                        {String(f.invoice_number ?? "-")}
                      </td>
                    )}
                    {folioOn("grand_total") && (
                      <td className="py-2.5 pr-4 text-right tabular-nums">{cur()}{inr(f.grand_total)}</td>
                    )}
                    {folioOn("payments_total") && (
                      <td className="py-2.5 pr-4 text-right tabular-nums">{cur()}{inr(f.payments_total)}</td>
                    )}
                    {folioOn("balance") && (
                      <td className="py-2.5 pr-4 text-right font-medium tabular-nums">
                        {bal > 0 ? (
                          <span className="text-amber-600">{cur()}{inr(bal)}</span>
                        ) : (
                          <span className="text-emerald-600">{cur()}{inr(bal)}</span>
                        )}
                      </td>
                    )}
                  </tr>
                  )
                })}
                {folios.length === 0 && (
                  <tr>
                    <td colSpan={folioShown.length} className="py-6 text-center text-zinc-400">
                      {t("No folios yet - they open automatically at check-in.")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {(page > 0 || folios.length >= FOLIO_PAGE) && (
            <div className="mt-3 flex items-center justify-between text-sm text-zinc-500">
              <span>{t("Page {n}", { n: page + 1 })}</span>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  disabled={page === 0}
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                >
                  {t("Prev")}
                </Button>
                <Button
                  variant="outline"
                  disabled={folios.length < FOLIO_PAGE}
                  onClick={() => setPage((p) => p + 1)}
                >
                  {t("Next")}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      </div>
    </>
  )
}
