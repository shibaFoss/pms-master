import { useCallback, useEffect, useMemo, useState } from "react"
import { Clock, Download, LogIn, LogOut, Pencil } from "lucide-react"

import { Button } from "../components/ui/button"
import { Card } from "../components/ui/card"
import { Sheet } from "../components/ui/sheet"
import { call, getCurrentProperty } from "../lib/api"
import { useAuth } from "../lib/auth"
import { useT, type Vars } from "../lib/i18n"
import { serverError } from "../lib/resource"

const API = "pms_master.staff_attendance"
const SHIFTS = ["", "Morning", "Evening", "Night"]
const STATUSES = ["", "Open", "Closed", "Corrected", "Void"]
const ADMIN_ROLES = ["Hotel Admin", "System Manager", "Administrator"]

interface AttendanceRow {
  name: string
  property: string
  user: string
  staff_name: string
  work_date: string
  shift: string
  check_in: string
  check_out: string
  status: string
  source: string
  notes: string
  corrected_by?: string
  corrected_at?: string
  correction_reason?: string
  duration_seconds: number
  duration_hours: number
  is_open: boolean
  property_name: string
  timezone: string
  created?: string
  modified?: string
}

interface StaffOption {
  user: string
  full_name: string
}

interface Presence {
  checked_in: StaffOption[]
  checked_out: StaffOption[]
  not_checked_in: StaffOption[]
}

const inputCls =
  "w-full rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-800 " +
  "focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-100"

function localDate(offset = 0): string {
  const d = new Date()
  d.setDate(d.getDate() + offset)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, "0")
  const day = String(d.getDate()).padStart(2, "0")
  return `${y}-${m}-${day}`
}

function fmtWhen(value: string | null | undefined): string {
  if (!value) return "-"
  const d = new Date(value.replace(" ", "T"))
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
}

function fmtDuration(seconds: number): string {
  if (!seconds) return "-"
  const h = Math.floor(seconds / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  return h ? `${h}h ${m}m` : `${m}m`
}

function inputDateTime(value: string | null | undefined): string {
  if (!value) return ""
  return value.replace(" ", "T").slice(0, 16)
}

function outputDateTime(value: string): string {
  if (!value) return ""
  const normalized = value.replace("T", " ")
  return normalized.length === 16 ? `${normalized}:00` : normalized
}

function csvEscape(value: unknown): string {
  const s = value == null ? "" : String(value)
  return `"${s.replace(/"/g, '""')}"`
}

function downloadCsv(rows: AttendanceRow[]) {
  const columns: (keyof AttendanceRow)[] = [
    "name", "work_date", "staff_name", "user", "property_name", "shift", "check_in", "check_out",
    "duration_hours", "status", "source", "notes", "corrected_by", "corrected_at", "correction_reason",
  ]
  const lines = [columns.map(csvEscape).join(",")]
  for (const row of rows) lines.push(columns.map((c) => csvEscape(row[c])).join(","))
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = `staff-attendance-${localDate()}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export default function StaffAttendance() {
  const { t } = useT()
  const { allowed } = useAuth()
  const property = getCurrentProperty()
  const canViewAll = allowed("Staff Attendance", "view_all", [...ADMIN_ROLES, "Finance", "Night Auditor", "Front Desk", "Housekeeping Supervisor", "F&B Manager", "PMS Master Agent"])
  const canCorrect = allowed("Staff Attendance", "correct", ADMIN_ROLES)
  const canReport = allowed("Staff Attendance", "report", ADMIN_ROLES)

  const [mine, setMine] = useState<AttendanceRow[]>([])
  const [team, setTeam] = useState<AttendanceRow[]>([])
  const [presence, setPresence] = useState<Presence>({ checked_in: [], checked_out: [], not_checked_in: [] })
  const [staff, setStaff] = useState<StaffOption[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [shift, setShift] = useState("")
  const [checkInNotes, setCheckInNotes] = useState("")
  const [checkOutNotes, setCheckOutNotes] = useState("")
  const [fromDate, setFromDate] = useState(localDate(-30))
  const [toDate, setToDate] = useState(localDate())
  const [userFilter, setUserFilter] = useState("")
  const [shiftFilter, setShiftFilter] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [correcting, setCorrecting] = useState<AttendanceRow | null>(null)

  const myOpen = useMemo(() => mine.find((r) => r.is_open) || null, [mine])

  const loadMine = useCallback(async () => {
    const rows = await call<AttendanceRow[]>(`${API}.my_attendance`, { property, limit: 100 })
    setMine(rows)
  }, [property])

  const loadTeam = useCallback(async () => {
    if (!property || !canViewAll) return
    const filters = {
      property,
      from_date: fromDate || null,
      to_date: toDate || null,
      user: userFilter || null,
      shift: shiftFilter || null,
      status: statusFilter || null,
      limit: 500,
    }
    const [rows, people, present] = await Promise.all([
      call<AttendanceRow[]>(`${API}.list_attendance`, filters),
      call<StaffOption[]>(`${API}.staff_options`, { property }).catch(() => []),
      call<Presence>(`${API}.staff_presence`, { property }).catch(() => ({ checked_in: [], checked_out: [], not_checked_in: [] })),
    ])
    setTeam(rows)
    setStaff(people)
    setPresence(present)
  }, [property, canViewAll, fromDate, toDate, userFilter, shiftFilter, statusFilter])

  const reload = useCallback(async () => {
    try {
      setError(null)
      await Promise.all([loadMine(), canViewAll ? loadTeam() : Promise.resolve()])
    } catch (e) {
      setError(serverError(e))
    }
  }, [loadMine, loadTeam, canViewAll])

  useEffect(() => { void reload() }, [reload])

  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await action()
      setNotice(message)
      await reload()
      return true
    } catch (e) {
      setError(serverError(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  async function checkIn() {
    await run(
      () => call(`${API}.clock_in`, { property, shift: shift || null, notes: checkInNotes || null }),
      t("Checked in."),
    ).then((ok) => { if (ok) { setCheckInNotes(""); setShift("") } })
  }

  async function checkOut() {
    await run(
      () => call(`${API}.clock_out`, { property, notes: checkOutNotes || null }),
      t("Checked out."),
    ).then((ok) => { if (ok) setCheckOutNotes("") })
  }

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div>
          <div className="flex items-center gap-2">
            <Clock className="size-5 text-brand-600" aria-hidden />
            <h1 className="text-xl font-semibold tracking-tight">{t("Staff Attendance")}</h1>
          </div>
          <p className="mt-0.5 text-sm text-zinc-500">
            {t("Server-timestamped check in/out, team presence, corrections and attendance reports.")}
          </p>
        </div>
      </header>

      {error && <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      {notice && <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{notice}</p>}

      <Card className="p-4">
        <h2 className="text-sm font-semibold text-zinc-900">{t("My Attendance")}</h2>
        <div className="mt-3 grid gap-3 md:grid-cols-[1fr_1fr_1fr_auto]">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-zinc-500">{t("Shift")}</span>
            <select className={inputCls} value={shift} onChange={(e) => setShift(e.target.value)} disabled={Boolean(myOpen)}>
              <option value="">{t("No shift")}</option>
              {SHIFTS.filter(Boolean).map((s) => <option key={s} value={s}>{t(s)}</option>)}
            </select>
          </label>
          <label className="block md:col-span-2">
            <span className="mb-1 block text-xs font-medium text-zinc-500">{t("Check-in notes")}</span>
            <input className={inputCls} value={checkInNotes} onChange={(e) => setCheckInNotes(e.target.value)} disabled={Boolean(myOpen)} />
          </label>
          <div className="flex items-end">
            <Button className="w-full" disabled={busy || Boolean(myOpen)} onClick={checkIn}>
              <LogIn className="size-4" aria-hidden />
              {myOpen ? t("Checked in") : t("Check in")}
            </Button>
          </div>
        </div>

        <div className="mt-3 grid gap-3 md:grid-cols-[1fr_1fr_auto]">
          <div className="rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm">
            <p className="text-xs text-zinc-500">{t("Currently")}</p>
            <p className="font-medium">{myOpen ? t("Checked in") : t("Checked out")}</p>
            <p className="text-xs text-zinc-500">{myOpen ? fmtWhen(myOpen.check_in) : t("Not checked in")}</p>
          </div>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-zinc-500">{t("Check-out notes")}</span>
            <input className={inputCls} value={checkOutNotes} onChange={(e) => setCheckOutNotes(e.target.value)} disabled={!myOpen} />
          </label>
          <div className="flex items-end">
            <Button variant="outline" className="w-full" disabled={busy || !myOpen} onClick={checkOut}>
              <LogOut className="size-4" aria-hidden />
              {t("Check out")}
            </Button>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="border-b border-zinc-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-zinc-900">{t("My Recent Attendance")}</h2>
        </div>
        <AttendanceTable rows={mine} t={t} />
      </Card>

      {canViewAll && (
        <>
          <Card className="p-4">
            <h2 className="text-sm font-semibold text-zinc-900">{t("Team Presence")}</h2>
            <div className="mt-3 grid gap-3 md:grid-cols-3">
              <PresenceList title={t("Checked in")} rows={presence.checked_in} />
              <PresenceList title={t("Checked out")} rows={presence.checked_out} />
              <PresenceList title={t("Not checked in")} rows={presence.not_checked_in} />
            </div>
          </Card>

          <Card className="overflow-hidden">
            <div className="space-y-3 border-b border-zinc-100 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-zinc-900">{t("Team Attendance")}</h2>
                <Button variant="outline" className="ms-auto" disabled={!canReport || team.length === 0} onClick={() => downloadCsv(team)}>
                  <Download className="size-4" aria-hidden />
                  {t("Export CSV")}
                </Button>
              </div>
              <div className="grid gap-2 md:grid-cols-5">
                <input className={inputCls} type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} aria-label={t("From")} />
                <input className={inputCls} type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} aria-label={t("To")} />
                <select className={inputCls} value={userFilter} onChange={(e) => setUserFilter(e.target.value)} aria-label={t("Filter by staff")}>
                  <option value="">{t("All staff")}</option>
                  {staff.map((s) => <option key={s.user} value={s.user}>{s.full_name || s.user}</option>)}
                </select>
                <select className={inputCls} value={shiftFilter} onChange={(e) => setShiftFilter(e.target.value)} aria-label={t("Filter by shift")}>
                  <option value="">{t("All shifts")}</option>
                  {SHIFTS.filter(Boolean).map((s) => <option key={s} value={s}>{t(s)}</option>)}
                </select>
                <select className={inputCls} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label={t("Filter by status")}>
                  {STATUSES.map((s) => <option key={s} value={s}>{s ? t(s) : t("All statuses")}</option>)}
                </select>
              </div>
            </div>
            <AttendanceTable rows={team} t={t} onCorrect={canCorrect ? setCorrecting : undefined} />
          </Card>
        </>
      )}

      {correcting && (
        <CorrectionSheet
          row={correcting}
          busy={busy}
          onClose={() => setCorrecting(null)}
          onSaved={() => setCorrecting(null)}
          run={run}
          t={t}
        />
      )}
    </div>
  )
}

function PresenceList({ title, rows }: { title: string; rows: StaffOption[] }) {
  return (
    <div className="rounded-lg border border-zinc-200 p-3">
      <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">{title}</p>
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-zinc-400">-</p>
      ) : (
        <ul className="mt-2 space-y-1 text-sm">
          {rows.slice(0, 30).map((s) => <li key={s.user}>{s.full_name || s.user}</li>)}
        </ul>
      )}
    </div>
  )
}

function AttendanceTable({
  rows,
  t,
  onCorrect,
}: {
  rows: AttendanceRow[]
  t: (key: string, vars?: Vars) => string
  onCorrect?: (row: AttendanceRow) => void
}) {
  if (rows.length === 0) return <p className="px-4 py-8 text-center text-sm text-zinc-400">{t("No attendance recorded yet.")}</p>
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-100 text-xs uppercase tracking-wide text-zinc-500">
            <th className="px-3 py-2 text-start">{t("When")}</th>
            <th className="px-3 py-2 text-start">{t("Staff")}</th>
            <th className="px-3 py-2 text-start">{t("Shift")}</th>
            <th className="px-3 py-2 text-start">{t("Check in")}</th>
            <th className="px-3 py-2 text-start">{t("Check out")}</th>
            <th className="px-3 py-2 text-start">{t("Duration")}</th>
            <th className="px-3 py-2 text-start">{t("Status")}</th>
            {onCorrect && <th className="px-3 py-2 text-end">{t("Correct")}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {rows.map((r) => (
            <tr key={r.name}>
              <td className="whitespace-nowrap px-3 py-2 text-xs text-zinc-500">{r.work_date}</td>
              <td className="px-3 py-2"><span className="font-medium">{r.staff_name || r.user}</span><span className="ms-1 text-xs text-zinc-400">{r.user}</span></td>
              <td className="px-3 py-2">{r.shift ? t(r.shift) : "-"}</td>
              <td className="whitespace-nowrap px-3 py-2 text-xs">{fmtWhen(r.check_in)}</td>
              <td className="whitespace-nowrap px-3 py-2 text-xs">{fmtWhen(r.check_out)}</td>
              <td className="whitespace-nowrap px-3 py-2 text-xs">{r.is_open ? t("Still checked in") : fmtDuration(r.duration_seconds)}</td>
              <td className="px-3 py-2"><span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs">{t(r.status)}</span></td>
              {onCorrect && (
                <td className="px-3 py-2 text-end">
                  <button type="button" className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800" onClick={() => onCorrect(r)} aria-label={t("Correct")}>
                    <Pencil className="size-4" aria-hidden />
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function CorrectionSheet({
  row,
  busy,
  onClose,
  onSaved,
  run,
  t,
}: {
  row: AttendanceRow
  busy: boolean
  onClose: () => void
  onSaved: () => void
  run: (action: () => Promise<unknown>, message: string) => Promise<boolean>
  t: (key: string, vars?: Vars) => string
}) {
  const property = getCurrentProperty()
  const [checkIn, setCheckIn] = useState(inputDateTime(row.check_in))
  const [checkOut, setCheckOut] = useState(inputDateTime(row.check_out))
  const [shift, setShift] = useState(row.shift || "")
  const [notes, setNotes] = useState(row.notes || "")
  const [reason, setReason] = useState("")

  async function submit() {
    const ok = await run(
      () => call(`${API}.correct_attendance`, {
        property,
        name: row.name,
        check_in: outputDateTime(checkIn),
        check_out: outputDateTime(checkOut),
        shift: shift || "",
        notes,
        reason,
      }),
      t("Correction saved."),
    )
    if (ok) onSaved()
  }

  return (
    <Sheet
      title={t("Correct attendance")}
      description={`${row.staff_name || row.user} · ${row.work_date}`}
      onClose={onClose}
      footer={
        <div className="flex w-full items-center gap-2">
          <Button variant="ghost" className="ms-auto" onClick={onClose}>{t("Cancel")}</Button>
          <Button disabled={busy || !reason.trim() || !checkIn} onClick={submit}>{t("Save correction")}</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <label className="block">
          <span className="mb-1 block text-sm font-medium">{t("Check in")}</span>
          <input className={inputCls} type="datetime-local" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">{t("Check out")}</span>
          <input className={inputCls} type="datetime-local" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} />
          <span className="mt-1 block text-xs text-zinc-500">{t("Blank check out leaves the session open.")}</span>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">{t("Shift")}</span>
          <select className={inputCls} value={shift} onChange={(e) => setShift(e.target.value)}>
            <option value="">{t("No shift")}</option>
            {SHIFTS.filter(Boolean).map((s) => <option key={s} value={s}>{t(s)}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">{t("Notes")}</span>
          <textarea className={inputCls} value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
        </label>
        <label className="block">
          <span className="mb-1 block text-sm font-medium">{t("Correction reason")}</span>
          <textarea className={inputCls} value={reason} onChange={(e) => setReason(e.target.value)} rows={3} required />
        </label>
      </div>
    </Sheet>
  )
}
