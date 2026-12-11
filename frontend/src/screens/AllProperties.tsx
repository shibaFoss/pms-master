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
import { Input, Select } from "../components/ui/input"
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

function Rows({ rows }: { rows: Row[] }) {
  const { t } = useT()
  if (!rows.length) return <p className="px-3 py-3 text-sm text-zinc-500">{t("Nothing to show.")}</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-zinc-500">
          <tr>
            {[t("Property"), t("Guest"), t("Room"), t("Dates"), t("Status")].map((h) => (
              <th key={h} className="px-3 py-2 text-start font-medium">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-zinc-100">
              <td className="px-3 py-2">{r.property_name}</td>
              <td className="px-3 py-2">
                <button type="button" className="text-start font-medium text-brand-700 hover:underline"
                  onClick={() => open(r)}>
                  {r.guest_name || r.name}
                </button>
              </td>
              <td className="px-3 py-2">{r.room_number || "-"}</td>
              <td className="whitespace-nowrap px-3 py-2">{short(r.check_in_date)} - {short(r.check_out_date)}</td>
              <td className="whitespace-nowrap px-3 py-2">{t(r.status)}</td>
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

  const sections: [string, Row[]][] = board
    ? [[t("Arrivals"), board.arrivals], [t("In house"), board.in_house], [t("Departures"), board.departures]]
    : []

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
        {tab === "reservations" && (
          <>
            <Input density="md" fluid type="search"  value={query} aria-label={t("Search")}
              placeholder={t("Guest, room or reference")} onChange={(e) => setQuery(e.target.value)}/>
            <Select density="md" fluid aria-label={t("Status")}  value={status}
              onChange={(e) => setStatus(e.target.value)}>
              <option value="">{t("All statuses")}</option>
              {["Confirmed", "Checked In", "Checked Out", "Cancelled", "No Show"].map((s) => (
                <option key={s} value={s}>{t(s)}</option>
              ))}
            </Select>
          </>
        )}
        {tab === "rooms" && (
          <Select density="md" fluid aria-label={t("Status")}  value={roomStatus}
            onChange={(e) => setRoomStatus(e.target.value)}>
            <option value="">{t("All statuses")}</option>
            {["Vacant Clean", "Vacant Dirty", "Occupied", "Blocked"].map((s) => (
              <option key={s} value={s}>{t(s)}</option>
            ))}
          </Select>
        )}
        {(tab === "calendar" || tab === "reports") && (
          <Input density="md" fluid type="date" aria-label={t("From")}  value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}/>
        )}
        {tab === "reports" && (
          <Input density="md" fluid type="date" aria-label={t("To")}  value={toDate}
            onChange={(e) => setToDate(e.target.value)}/>
        )}
        </div>
      </div>
      {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
      {!error && loading && <p className="text-sm text-zinc-500">{t("Loading…")}</p>}
      {tab === "today" && sections.map(([title, rows]) => (
        <section key={title} className="rounded-lg border border-zinc-200 bg-white">
          <h2 className="px-3 pt-3 text-sm font-semibold text-zinc-900">{title} ({rows.length})</h2>
          <Rows rows={rows} />
        </section>
      ))}
      {tab === "reservations" && list && (
        <section className="rounded-lg border border-zinc-200 bg-white">
          <Rows rows={list} />
          {list.length >= 200 && (
            <p className="px-3 py-2 text-xs text-zinc-500">{t("Showing the first 200. Search to narrow the list.")}</p>
          )}
        </section>
      )}
      {tab === "rooms" && roomRows && (
        <section className="rounded-lg border border-zinc-200 bg-white">
          {!roomRows.length ? (
            <p className="px-3 py-3 text-sm text-zinc-500">{t("Nothing to show.")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    {[t("Property"), t("Room"), t("Room type"), t("Status"), t("Owner")].map((h) => (
                      <th key={h} className="px-3 py-2 text-start font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {roomRows.map((r) => (
                    <tr key={r.name} className="border-t border-zinc-100">
                      <td className="px-3 py-2">{r.property_name}</td>
                      <td className="px-3 py-2 font-medium">{r.room_number || r.name}</td>
                      <td className="px-3 py-2 text-zinc-500">{r.room_type || "-"}</td>
                      <td className="px-3 py-2">{r.occupancy_status ? t(r.occupancy_status) : "-"}</td>
                      <td className="px-3 py-2 text-zinc-500">{r.owners.join(", ") || "-"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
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
                      <tr className="text-zinc-500">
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
        <section className="rounded-lg border border-zinc-200 bg-white">
          {!rep.properties.length ? (
            <p className="px-3 py-3 text-sm text-zinc-500">{t("Nothing to show.")}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-xs text-zinc-500">
                  <tr>
                    {[t("Property"), t("Rooms"), t("Room nights"), t("Occupancy"), t("Room revenue")].map((h) => (
                      <th key={h} className="px-3 py-2 text-start font-medium">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rep.properties.map((p) => (
                    <tr key={p.property} className="border-t border-zinc-100">
                      <td className="px-3 py-2 font-medium">{p.property_name}</td>
                      <td className="px-3 py-2 tabular-nums">{p.units}</td>
                      <td className="px-3 py-2 tabular-nums">{p.room_nights}</td>
                      <td className="px-3 py-2 tabular-nums">{p.occupancy_pct}%</td>
                      <td className="px-3 py-2 tabular-nums">
                        {`${p.currency_symbol}${fmtAmount(p.revenue, p.currency)}`}
                      </td>
                    </tr>
                  ))}
                  <tr className="border-t border-zinc-200 bg-zinc-50 font-semibold">
                    <td className="px-3 py-2">{t("Total")}</td>
                    <td className="px-3 py-2 tabular-nums">{rep.totals.units}</td>
                    <td className="px-3 py-2 tabular-nums">{rep.totals.room_nights}</td>
                    <td className="px-3 py-2 tabular-nums">{rep.totals.occupancy_pct}%</td>
                    <td className="px-3 py-2 tabular-nums">
                      {rep.totals.revenue == null
                        ? t("Mixed currencies")
                        : `${rep.properties.find((p) => p.currency === rep.totals.currency)?.currency_symbol ?? ""}${fmtAmount(rep.totals.revenue, rep.totals.currency)}`}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
      </div>
    </>
  )
}
