/*  All properties (#713): today's arrivals, departures and in-house guests,
    a searchable reservation list, housekeeping / room board, availability
    calendar grouped by property, and side-by-side reports across every
    property the signed-in admin may access, optionally for one unit owner.
    Read only: a row opens the booking at its own property. */

import { useEffect, useState } from "react"
import { call, setCurrentProperty } from "../lib/api"
import { fmtAmount } from "../lib/money"
import { toFullPath } from "../lib/routing"
import { serverError } from "../lib/resource"
import { useT, uiDateLocale } from "../lib/i18n"
import { cn } from "../lib/utils"
import { Input, SearchInput, Select } from "../components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card"
import { Button } from "../components/ui/button"
import { Columns3, Download } from "lucide-react"
import { downloadCsv } from "../lib/csv"
import { BarChart3, BedDouble, CalendarCheck, CalendarDays, LayoutDashboard } from "lucide-react"
import { PageHeader } from "../components/ui/page-header"

interface Row {
  name: string
  property: string
  property_name: string
  guest_name: string | null
  room_number: string | null
  status: string
  check_in_date: string
  check_out_date: string
}
interface Board {
  arrivals: Row[]
  departures: Row[]
  in_house: Row[]
}
interface RoomBoardRow {
  name: string
  property: string
  property_name: string
  room_number: string | null
  room_type: string | null
  occupancy_status: string | null
  owners: string[]
}
interface CalendarBooking {
  name: string
  guest_name: string
  status: string
  check_in_date: string
  check_out_date: string
}
interface CalendarBlock {
  name: string
  reason: string
  from_date: string
  to_date: string
}
interface CalendarData {
  from_date: string
  to_date: string
  dates: string[]
  properties: {
    property: string
    property_name: string
    rooms: {
      room: string
      room_number: string
      room_type: string | null
      occupancy_status: string | null
      owners: string[]
      bookings: CalendarBooking[]
      blocks: CalendarBlock[]
    }[]
  }[]
}
interface ReportsData {
  from_date: string
  to_date: string
  properties: {
    property: string
    property_name: string
    currency: string
    currency_symbol: string
    units: number
    room_nights: number
    occupancy_pct: number
    revenue: number
  }[]
  totals: {
    units: number
    room_nights: number
    occupancy_pct: number
    currency: string | null
    revenue: number | null
  }
}

type PortfolioTab = "today" | "reservations" | "rooms" | "calendar" | "reports"

function iso(offset: number) {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return z.toISOString().slice(0, 10)
}

const short = (d: string) =>
  new Date(d + "T00:00:00").toLocaleDateString(uiDateLocale(undefined), {
    day: "numeric",
    month: "short",
  })

function open(row: Row) {
  setCurrentProperty(row.property)
  window.location.assign(toFullPath(`/reservations?open=${encodeURIComponent(row.name)}`))
}

// Table columns per list, Guests-style: id, label, CSV value; the cell
// renders in the table below. The picker persists per browser.
const ROW_COLUMNS = [
  { id: "property", label: "Property", csv: (r: Row) => r.property_name },
  { id: "guest", label: "Guest", csv: (r: Row) => r.guest_name || r.name },
  { id: "room", label: "Room", csv: (r: Row) => r.room_number || "" },
  { id: "check_in", label: "Check-in", csv: (r: Row) => r.check_in_date },
  { id: "check_out", label: "Check-out", csv: (r: Row) => r.check_out_date },
  { id: "status", label: "Status", csv: (r: Row) => r.status },
] as const
const ROOM_COLUMNS = [
  { id: "property", label: "Property", csv: (r: RoomBoardRow) => r.property_name },
  { id: "room", label: "Room", csv: (r: RoomBoardRow) => r.room_number || r.name },
  { id: "room_type", label: "Room type", csv: (r: RoomBoardRow) => r.room_type || "" },
  { id: "status", label: "Status", csv: (r: RoomBoardRow) => r.occupancy_status || "" },
  { id: "owner", label: "Owner", csv: (r: RoomBoardRow) => r.owners.join(", ") },
] as const
const REPORT_COLUMNS = [
  { id: "property", label: "Property", csv: (r: ReportsData["properties"][number]) => r.property_name },
  { id: "units", label: "Rooms", csv: (r: ReportsData["properties"][number]) => r.units },
  { id: "room_nights", label: "Room nights", csv: (r: ReportsData["properties"][number]) => r.room_nights },
  { id: "occupancy", label: "Occupancy", csv: (r: ReportsData["properties"][number]) => r.occupancy_pct },
  { id: "revenue", label: "Room revenue", csv: (r: ReportsData["properties"][number]) => r.revenue },
] as const

type ColDef = { id: string; label: string }
const ROW_COLS_KEY = "pms_master:cols:PortfolioReservations"
const ROOM_COLS_KEY = "pms_master:cols:PortfolioRooms"
const REPORT_COLS_KEY = "pms_master:cols:PortfolioReports"
const PAGE = 25

function loadColSet(key: string): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) || "[]"))
  } catch {
    return new Set()
  }
}

function toggleColIn(
  setter: React.Dispatch<React.SetStateAction<Set<string>>>,
  key: string, total: number, id: string,
) {
  setter((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id)
    else if (next.size < total - 1) next.add(id)
    try {
      localStorage.setItem(key, JSON.stringify([...next]))
    } catch {
      /* private window: the choice lasts for this visit */
    }
    return next
  })
}

/** Guests Export + Columns buttons, verbatim: raw buttons, right-aligned,
 *  picker persists via the caller's hidden set. One instance per table. */
function ExportColumns({ onExport, exportDisabled, open, onToggleOpen, columns, hidden, onToggleCol }: {
  onExport: () => void
  exportDisabled: boolean
  open: boolean
  onToggleOpen: () => void
  columns: readonly ColDef[]
  hidden: Set<string>
  onToggleCol: (id: string) => void
}) {
  const { t } = useT()
  return (
    <div className="relative ml-auto flex items-center gap-2">
      <button
        onClick={onExport}
        disabled={exportDisabled}
        title={t("Download the current view as CSV (Excel-ready)")}
        className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700 disabled:opacity-50"
      >
        <Download className="size-4" aria-hidden />
        {t("Export")}
      </button>
      <div className="relative">
        <button
          onClick={onToggleOpen}
          title={t("Choose which columns this table shows")}
          aria-label={t("Configure table columns")}
          className="flex items-center gap-1.5 rounded-lg border border-zinc-200 px-2.5 py-1.5 text-sm text-zinc-500 hover:bg-zinc-50 hover:text-zinc-700"
        >
          <Columns3 className="size-4" aria-hidden />
          {t("Columns")}
        </button>
        {open && (
          <div className="absolute right-0 z-30 mt-1 w-56 rounded-xl border border-zinc-200 bg-white p-2 shadow-xl">
            {columns.map((c) => (
              <label
                key={c.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-zinc-50"
              >
                <input
                  type="checkbox"
                  className="size-4 accent-brand-600"
                  checked={!hidden.has(c.id)}
                  onChange={() => onToggleCol(c.id)}
                />
                {t(c.label)}
              </label>
            ))}
            <button
              className="mt-1 w-full rounded-lg px-2 py-1 text-left text-xs text-zinc-400 hover:text-zinc-600"
              onClick={onToggleOpen}
            >
              {t("Done")}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function RowsTable({ rows, hidden }: { rows: Row[]; hidden: Set<string> }) {
  const { t } = useT()
  const shown = ROW_COLUMNS.filter((c) => !hidden.has(c.id))
  const on = (id: string) => !hidden.has(id)
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
            {shown.map((c) => (
              <th key={c.id} className="py-2 pr-4">{t(c.label)}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {rows.map((r) => (
            <tr key={r.name} className="hover:bg-zinc-50">
              {on("property") && <td className="py-2.5 pr-4">{r.property_name}</td>}
              {on("guest") && (
                <td className="py-2.5 pr-4">
                  <button type="button" className="text-start font-medium text-brand-700 hover:underline"
                    onClick={() => open(r)}>
                    {r.guest_name || r.name}
                  </button>
                </td>
              )}
              {on("room") && <td className="py-2.5 pr-4">{r.room_number || "-"}</td>}
              {on("check_in") && <td className="whitespace-nowrap py-2.5 pr-4">{short(r.check_in_date)}</td>}
              {on("check_out") && <td className="whitespace-nowrap py-2.5 pr-4">{short(r.check_out_date)}</td>}
              {on("status") && <td className="whitespace-nowrap py-2.5 pr-4">{t(r.status)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function AllProperties() {
  const { t } = useT()
  const [tab, setTab] = useState<PortfolioTab>("today")
  const [owners, setOwners] = useState<string[]>([])
  const [owner, setOwner] = useState("")
  const [query, setQuery] = useState("")
  const [status, setStatus] = useState("")
  const [roomStatus, setRoomStatus] = useState("")
  const [fromDate, setFromDate] = useState(iso(0))
  const [toDate, setToDate] = useState(iso(30))
  const [board, setBoard] = useState<Board | null>(null)
  const [list, setList] = useState<Row[] | null>(null)
  const [roomRows, setRoomRows] = useState<RoomBoardRow[] | null>(null)
  const [cal, setCal] = useState<CalendarData | null>(null)
  const [rep, setRep] = useState<ReportsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [roomQuery, setRoomQuery] = useState("")
  const [resPage, setResPage] = useState(0)
  const [roomPage, setRoomPage] = useState(0)
  const [hiddenRowCols, setHiddenRowCols] = useState<Set<string>>(() => loadColSet(ROW_COLS_KEY))
  const [hiddenRoomCols, setHiddenRoomCols] = useState<Set<string>>(() => loadColSet(ROOM_COLS_KEY))
  const [hiddenRepCols, setHiddenRepCols] = useState<Set<string>>(() => loadColSet(REPORT_COLS_KEY))
  const [openCols, setOpenCols] = useState<string | null>(null)

  useEffect(() => {
    call<string[]>("pms_master.portfolio.owners").then(setOwners).catch((e) => setError(serverError(e)))
  }, [])

  useEffect(() => {
    // a late answer for an earlier filter must not overwrite the current one
    let live = true
    setError(null)
    setBoard(null)
    setList(null)
    setRoomRows(null)
    setCal(null)
    setRep(null)
    const fail = (e: unknown) => live && setError(serverError(e))
    const timer = setTimeout(() => {
      if (tab === "today") {
        call<Board>("pms_master.portfolio.today", { owner })
          .then((b) => live && setBoard(b))
          .catch(fail)
      } else if (tab === "reservations") {
        call<Row[]>("pms_master.portfolio.reservations", { owner, query, status })
          .then((r) => live && setList(r))
          .catch(fail)
      } else if (tab === "rooms") {
        call<RoomBoardRow[]>("pms_master.portfolio.rooms", { owner, status: roomStatus })
          .then((r) => live && setRoomRows(r))
          .catch(fail)
      } else if (tab === "calendar") {
        call<CalendarData>("pms_master.portfolio.calendar", { from_date: fromDate, days: 14, owner })
          .then((r) => live && setCal(r))
          .catch(fail)
      } else if (tab === "reports") {
        call<ReportsData>("pms_master.portfolio.reports", { from_date: fromDate, to_date: toDate, owner })
          .then((r) => live && setRep(r))
          .catch(fail)
      }
    }, 250)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [tab, owner, query, status, roomStatus, fromDate, toDate])

  const sections = board
    ? [
        { key: "arrivals", title: t("Arrivals"), rows: board.arrivals },
        { key: "in-house", title: t("In house"), rows: board.in_house },
        { key: "departures", title: t("Departures"), rows: board.departures },
      ]
    : []

  // any search/filter change resets to the first page
  useEffect(() => setResPage(0), [query, status, owner, tab])
  useEffect(() => setRoomPage(0), [roomQuery, roomStatus, owner, tab])

  const filteredRooms = (roomRows ?? []).filter((r) => {
    const q = roomQuery.trim().toLowerCase()
    if (!q) return true
    return [r.property_name, r.room_number ?? "", r.room_type ?? "", r.occupancy_status ?? "", r.owners.join(" ")]
      .some((v) => v.toLowerCase().includes(q))
  })
  const visibleRes = (list ?? []).slice(resPage * PAGE, resPage * PAGE + PAGE)
  const visibleRooms = filteredRooms.slice(roomPage * PAGE, roomPage * PAGE + PAGE)

  const rowShown = ROW_COLUMNS.filter((c) => !hiddenRowCols.has(c.id))
  const roomShown = ROOM_COLUMNS.filter((c) => !hiddenRoomCols.has(c.id))
  const repShown = REPORT_COLUMNS.filter((c) => !hiddenRepCols.has(c.id))
  const toggleOpen = (key: string) => setOpenCols((o) => (o === key ? null : key))

  function exportRows(key: string, rows: Row[]) {
    downloadCsv(
      `portfolio-${key}-${new Date().toISOString().slice(0, 10)}`,
      rowShown.map((c) => t(c.label)),
      rows.map((r) => rowShown.map((c) => c.csv(r) as string | number | null)),
    )
  }
  function pager(page: number, setPage: (n: number) => void, total: number) {
    if (page === 0 && total <= PAGE) return null
    return (
      <div className="mt-3 flex items-center justify-between text-sm text-zinc-500">
        <span>{t("Page {n}", { n: page + 1 })}</span>
        <div className="flex gap-2">
          <Button variant="outline" disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}>
            {t("Prev")}
          </Button>
          <Button variant="outline" disabled={(page + 1) * PAGE >= total} onClick={() => setPage(page + 1)}>
            {t("Next")}
          </Button>
        </div>
      </div>
    )
  }

  const tabs: { id: PortfolioTab; label: string; icon: typeof BedDouble }[] = [
    { id: "today", label: "Today", icon: LayoutDashboard },
    { id: "reservations", label: "Reservations", icon: CalendarCheck },
    { id: "rooms", label: "Rooms", icon: BedDouble },
    { id: "calendar", label: "Calendar", icon: CalendarDays },
    { id: "reports", label: "Reports", icon: BarChart3 },
  ]

  const loading =
    (tab === "today" && !board) ||
    (tab === "reservations" && !list) ||
    (tab === "rooms" && !roomRows) ||
    (tab === "calendar" && !cal) ||
    (tab === "reports" && !rep)

  return (
    <>
      <PageHeader
        title="All properties"
        description="Every property you have access to, in one list."
        className="mb-4"
      />
      <div className="space-y-4">
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" role="tablist">
          {tabs.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={tab === x.id}
              onClick={() => setTab(x.id)}
              className={cn(
                "flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start transition-colors",
                tab === x.id
                  ? "border-brand-600 bg-brand-50 text-brand-800"
                  : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
              )}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                  <x.icon className="size-3.5" aria-hidden />
                </span>
                <span className="truncate text-sm font-medium">{t(x.label)}</span>
              </span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <Select density="md" fluid aria-label={t("Owner")}  value={owner}
          onChange={(e) => setOwner(e.target.value)}>
          <option value="">{t("All owners")}</option>
          {owners.map((o) => <option key={o} value={o}>{o}</option>)}
        </Select>
        {(tab === "calendar") && (
          <Input density="md" fluid type="date" aria-label={t("From")}  value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}/>
        )}
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {!error && loading && <p className="text-sm text-zinc-500">{t("Loading…")}</p>}
      {tab === "today" && sections.map((sec) => (
        <Card key={sec.key}>
          <CardHeader className="flex-wrap gap-x-4 gap-y-2">
            <CardTitle>{`${sec.title} (${sec.rows.length})`}</CardTitle>
            <ExportColumns
              onExport={() => exportRows(`today-${sec.key}`, sec.rows)}
              exportDisabled={sec.rows.length === 0}
              open={openCols === sec.key}
              onToggleOpen={() => toggleOpen(sec.key)}
              columns={ROW_COLUMNS}
              hidden={hiddenRowCols}
              onToggleCol={(id) => toggleColIn(setHiddenRowCols, ROW_COLS_KEY, ROW_COLUMNS.length, id)}
            />
          </CardHeader>
          <CardContent>
            {sec.rows.length ? (
              <RowsTable rows={sec.rows} hidden={hiddenRowCols} />
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
          </CardContent>
        </Card>
      ))}
      {tab === "reservations" && list && (
        <Card>
          <CardContent>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("Guest, room or reference")}
              />
              <Select density="sm" fluid value={status}
                onChange={(e) => setStatus(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Status") })}</option>
                {["Confirmed", "Checked In", "Checked Out", "Cancelled", "No Show"].map((s) => (
                  <option key={s} value={s}>{t(s)}</option>
                ))}
              </Select>
              <ExportColumns
                onExport={() => exportRows("reservations", list)}
                exportDisabled={list.length === 0}
                open={openCols === "reservations"}
                onToggleOpen={() => toggleOpen("reservations")}
                columns={ROW_COLUMNS}
                hidden={hiddenRowCols}
                onToggleCol={(id) => toggleColIn(setHiddenRowCols, ROW_COLS_KEY, ROW_COLUMNS.length, id)}
              />
            </div>
            {list.length ? (
              <RowsTable rows={visibleRes} hidden={hiddenRowCols} />
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {list.length >= 200 && (
              <p className="py-2 text-xs text-zinc-500">{t("Showing the first 200. Search to narrow the list.")}</p>
            )}
            {pager(resPage, setResPage, list.length)}
          </CardContent>
        </Card>
      )}
      {tab === "rooms" && roomRows && (
        <Card>
          <CardContent>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={roomQuery}
                onChange={(e) => setRoomQuery(e.target.value)}
                placeholder={t("Property, room or type…")}
              />
              <Select density="sm" fluid value={roomStatus}
                onChange={(e) => setRoomStatus(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Status") })}</option>
                {["Vacant Clean", "Vacant Dirty", "Occupied", "Blocked"].map((s) => (
                  <option key={s} value={s}>{t(s)}</option>
                ))}
              </Select>
              <ExportColumns
                onExport={() => downloadCsv(
                  `portfolio-rooms-${new Date().toISOString().slice(0, 10)}`,
                  roomShown.map((c) => t(c.label)),
                  filteredRooms.map((r) => roomShown.map((c) => c.csv(r) as string | number | null)),
                )}
                exportDisabled={filteredRooms.length === 0}
                open={openCols === "rooms"}
                onToggleOpen={() => toggleOpen("rooms")}
                columns={ROOM_COLUMNS}
                hidden={hiddenRoomCols}
                onToggleCol={(id) => toggleColIn(setHiddenRoomCols, ROOM_COLS_KEY, ROOM_COLUMNS.length, id)}
              />
            </div>
            {filteredRooms.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {roomShown.map((c) => (
                        <th key={c.id} className="py-2 pr-4">{t(c.label)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {visibleRooms.map((r) => (
                      <tr key={r.name} className="hover:bg-zinc-50">
                        {!hiddenRoomCols.has("property") && <td className="py-2.5 pr-4">{r.property_name}</td>}
                        {!hiddenRoomCols.has("room") && <td className="py-2.5 pr-4 font-medium">{r.room_number || r.name}</td>}
                        {!hiddenRoomCols.has("room_type") && <td className="py-2.5 pr-4 text-zinc-500">{r.room_type || "-"}</td>}
                        {!hiddenRoomCols.has("status") && <td className="py-2.5 pr-4">{r.occupancy_status ? t(r.occupancy_status) : "-"}</td>}
                        {!hiddenRoomCols.has("owner") && <td className="py-2.5 pr-4 text-zinc-500">{r.owners.join(", ") || "-"}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {pager(roomPage, setRoomPage, filteredRooms.length)}
          </CardContent>
        </Card>
      )}
      {tab === "calendar" && cal && (
        <div className="space-y-4">
          {!cal.properties.length ? (
            <section className="rounded-lg border border-zinc-200 bg-white">
              <p className="px-3 py-3 text-sm text-zinc-500">{t("Nothing to show.")}</p>
            </section>
          ) : (
            cal.properties.map((group) => (
              <section key={group.property} className="rounded-lg border border-zinc-200 bg-white">
                <h2 className="px-3 pt-3 text-sm font-semibold text-zinc-900">{group.property_name}</h2>
                <div className="overflow-x-auto p-3">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-zinc-200 text-zinc-500">
                        <th className="py-1.5 pe-3 text-start font-medium">{t("Room")}</th>
                        {cal.dates.map((d) => (
                          <th key={d} className="px-1.5 py-1.5 text-center font-medium">{short(d)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {group.rooms.map((rm) => (
                        <tr key={rm.room} className="border-t border-zinc-100">
                          <td className="whitespace-nowrap py-1.5 pe-3 font-medium">
                            {rm.room_number}
                            {rm.owners.length > 0 && (
                              <span className="ms-1 text-xs font-normal text-zinc-400">
                                ({rm.owners.join(", ")})
                              </span>
                            )}
                          </td>
                          {cal.dates.map((day) => {
                            const stay = rm.bookings.find(
                              (b) => b.check_in_date <= day && day < b.check_out_date,
                            )
                            const blk = rm.blocks.find(
                              (b) => b.from_date <= day && day < b.to_date,
                            )
                            return (
                              <td
                                key={day}
                                className={cn(
                                  "px-1.5 py-1.5 text-center",
                                  stay
                                    ? "bg-brand-50 text-brand-800"
                                    : blk
                                      ? "bg-amber-50 text-amber-800"
                                      : "text-zinc-300",
                                )}
                                title={stay ? `${stay.guest_name} (${stay.status})` : blk ? blk.reason : undefined}
                              >
                                {stay ? (
                                  <button
                                    type="button"
                                    className="max-w-20 truncate font-medium hover:underline"
                                    onClick={() => open({
                                      name: stay.name,
                                      property: group.property,
                                      property_name: group.property_name,
                                      guest_name: stay.guest_name,
                                      room_number: rm.room_number,
                                      status: stay.status,
                                      check_in_date: stay.check_in_date,
                                      check_out_date: stay.check_out_date,
                                    })}
                                  >
                                    {stay.guest_name}
                                  </button>
                                ) : blk ? (
                                  <span className="max-w-20 truncate">{t(blk.reason)}</span>
                                ) : (
                                  "·"
                                )}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ))
          )}
        </div>
      )}
      {tab === "reports" && rep && (
        <Card>
          <CardContent>
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-sm text-zinc-500">
                <span className="text-xs">{t("From")}</span>
                <Input density="sm" fluid type="date" aria-label={t("From")} value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)} />
                <span className="text-xs">{t("to")}</span>
                <Input density="sm" fluid type="date" aria-label={t("To")} value={toDate}
                  onChange={(e) => setToDate(e.target.value)} />
                <button
                  className="text-xs text-zinc-400 hover:text-zinc-600"
                  onClick={() => {
                    setFromDate(iso(0))
                    setToDate(iso(30))
                  }}
                >
                  {t("Clear")}
                </button>
              </div>
              <ExportColumns
                onExport={() => downloadCsv(
                  `portfolio-reports-${new Date().toISOString().slice(0, 10)}`,
                  repShown.map((c) => t(c.label)),
                  rep.properties.map((r) => repShown.map((c) => c.csv(r) as string | number | null)),
                )}
                exportDisabled={rep.properties.length === 0}
                open={openCols === "reports"}
                onToggleOpen={() => toggleOpen("reports")}
                columns={REPORT_COLUMNS}
                hidden={hiddenRepCols}
                onToggleCol={(id) => toggleColIn(setHiddenRepCols, REPORT_COLS_KEY, REPORT_COLUMNS.length, id)}
              />
            </div>
            {rep.properties.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {repShown.map((c) => (
                        <th key={c.id} className="py-2 pr-4">{t(c.label)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {rep.properties.map((p) => (
                      <tr key={p.property} className="hover:bg-zinc-50">
                        {!hiddenRepCols.has("property") && <td className="py-2.5 pr-4 font-medium">{p.property_name}</td>}
                        {!hiddenRepCols.has("units") && <td className="py-2.5 pr-4 text-right tabular-nums">{p.units}</td>}
                        {!hiddenRepCols.has("room_nights") && <td className="py-2.5 pr-4 text-right tabular-nums">{p.room_nights}</td>}
                        {!hiddenRepCols.has("occupancy") && <td className="py-2.5 pr-4 text-right tabular-nums">{p.occupancy_pct}%</td>}
                        {!hiddenRepCols.has("revenue") && (
                          <td className="py-2.5 pr-4 text-right tabular-nums">
                            {`${p.currency_symbol}${fmtAmount(p.revenue, p.currency)}`}
                          </td>
                        )}
                      </tr>
                    ))}
                    <tr className="border-t border-zinc-200 bg-zinc-50 font-semibold">
                      {!hiddenRepCols.has("property") && <td className="px-3 py-2.5">{t("Total")}</td>}
                      {!hiddenRepCols.has("units") && <td className="py-2.5 pr-4 text-right tabular-nums">{rep.totals.units}</td>}
                      {!hiddenRepCols.has("room_nights") && <td className="py-2.5 pr-4 text-right tabular-nums">{rep.totals.room_nights}</td>}
                      {!hiddenRepCols.has("occupancy") && <td className="py-2.5 pr-4 text-right tabular-nums">{rep.totals.occupancy_pct}%</td>}
                      {!hiddenRepCols.has("revenue") && (
                        <td className="py-2.5 pr-4 text-right tabular-nums">
                          {rep.totals.revenue == null
                            ? t("Mixed currencies")
                            : `${rep.properties.find((p) => p.currency === rep.totals.currency)?.currency_symbol ?? ""}${fmtAmount(rep.totals.revenue, rep.totals.currency)}`}
                        </td>
                      )}
                    </tr>
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
          </CardContent>
        </Card>
      )}
      </div>
    </>
  )
}
