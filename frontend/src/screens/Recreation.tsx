/** Recreation desk (#632): gym, pool and spa access for in-house guests,
 *  plus memberships for external customers. Paid in-house access posts to
 *  the guest folio. A membership or a complimentary visit does not.
 *  Walk-in and membership money goes in the till, with a receipt that is
 *  not a tax invoice. Spa treatments and pool sessions are booked here,
 *  never double-booked; members and guests can show a QR pass. */

import { useCallback, useEffect, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { cur, fmtMoney, locale, useLocale } from "../lib/money"
import { todayPlus } from "../lib/stay"
import { call, getCurrentProperty, serverError } from "../lib/api"
import { useAuth } from "../lib/auth"
import { useT } from "../lib/i18n"
import { Input, SearchInput, Select } from "../components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card"
import { Button } from "../components/ui/button"
import { PageHeader } from "../components/ui/page-header"
import { Banner } from "../components/ui/toast"
import { CardNetworkPicker } from "../components/CardNetworkPicker"
import { StepFlow, useStepFlow, type FlowStep } from "../components/StepFlow"
import { cardArgs, cardProblem, isCard } from "../lib/cardNetwork"
import { Sheet } from "../components/ui/sheet"
import { Dialog } from "../components/ui/dialog"
import { Field } from "../components/ui/field"
import { cn } from "../lib/utils"
import { downloadCsv } from "../lib/csv"
import {
  Ban, BarChart3, BedDouble, CalendarCheck, Check, CheckCircle2, CloudFog, Columns3, Copy, CreditCard, Download, Dumbbell, Eye, Flame,
  ArrowRightLeft, Flower2, LayoutDashboard, LogIn, LogOut, MapPin, Minus, MoreHorizontal, Pencil, Pause, Play, Plus, Printer, QrCode,
  RefreshCw, RotateCcw, Snowflake, Sparkles, Ticket, Trash2, TrendingUp, TriangleAlert, Trophy, Undo2, UserX, Users, Waves, X,
} from "lucide-react"

const ADMIN = ["Hotel Admin", "System Manager", "Administrator"]

const CATEGORY_ICON: Record<string, typeof Dumbbell> = {
  Gym: Dumbbell, Pool: Waves, Spa: Sparkles, Sauna: Flame,
  Steam: CloudFog, Yoga: Flower2, Court: Trophy, Other: MapPin,
}

const WEEKDAYS = [
  { d: 0, label: "Mon" }, { d: 1, label: "Tue" }, { d: 2, label: "Wed" },
  { d: 3, label: "Thu" }, { d: 4, label: "Fri" }, { d: 5, label: "Sat" }, { d: 6, label: "Sun" },
] as const
const parseDays = (v?: string | null): number[] =>
  (v ?? "").split(",").map((x) => Number(x.trim())).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)
interface Facility {
  name: string
  facility_name: string
  category: string
  capacity: number
  access: string
  price: number
  status: string
  inside: number
  slot_minutes?: number | null
  booking_mode?: string | null
  description?: string | null
  operating_days?: string | null
  open_now?: boolean
  opens?: string | null
  closes?: string | null
}
interface Visit {
  name: string
  membership?: string | null
  facility_name: string
  who: string
  payment_mode: string
  amount: number
  stale?: boolean
  reservation?: string | null
  customer?: string | null
  started_at?: string
}
interface Plan {
  treatments?: string[]
  treatment_discount_percent?: number
  daily_limit?: number; weekly_limit?: number
  name: string; plan_name: string; period: string; price: number; visit_limit: number
  disabled?: number; facilities?: string[]; facility?: string | null
}
interface Customer { name: string; full_name: string; phone: string | null; creation?: string | null; id_type?: string | null; id_number?: string | null; nationality?: string | null }
interface ActiveMembership {
  name: string; customer: string; plan: string; plan_name: string
  starts_on: string; ends_on: string; visits_used: number
  status: string; paid: number; amount: number
  visit_limit?: number; facilities_snapshot?: number; facilities?: string[]
  frozen_until?: string | null; refunded?: number; tax_amount?: number; treatments?: string[]
  daily_limit?: number; weekly_limit?: number
}
interface SaleInfo {
  customerLabel: string; planLabel: string; amount: number
  starts: string; ends: string; mode: string
  cardNetwork?: string; cardLast4?: string; reference?: string
  taxAmount?: number; grossAmount?: number
}
interface Desk {
  facilities: Facility[]
  visits: Visit[]
  plans: Plan[]
  customers: Customer[]
  memberships?: ActiveMembership[]
  stays?: Stay[]
  services_gst_rate?: number
}
interface Stay {
  name: string; guest_name: string; guest?: string | null; phone?: string | null
  room?: string | null; check_in_date: string; check_out_date: string
  adults: number; children: number
}

// dropdown labels that tell similar names apart: stays carry their
// booking reference, customers their (mandatory) phone number
const stayLabel = (s: Stay) => `${s.guest_name} · ${s.name}`

/** Last valid day for a sale starting today (mirrors backend _end). */
function periodEnd(start: string, period: string): string {
  const d = new Date(`${start}T00:00:00`)
  const iso = (x: Date) =>
    `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`
  if (period === "Week") { d.setDate(d.getDate() + 6); return iso(d) }
  if (period === "Month" || period === "Year") {
    const day = d.getDate()
    d.setMonth(d.getMonth() + (period === "Month" ? 1 : 12))
    if (d.getDate() === day) d.setDate(d.getDate() - 1)
    return iso(d)
  }
  return start
}
const customerLabel = (c: Customer) => (c.phone ? `${c.full_name} · ${c.phone}` : c.full_name)

/** Snapshot-first coverage helpers: sold memberships keep the limit and
 *  facilities they were sold with; legacy rows fall back to the live plan. */
const membershipLimit = (m: ActiveMembership, plans: Plan[]) =>
  m.visit_limit ?? plans.find((pl) => pl.name === m.plan)?.visit_limit ?? 0
const isExhaustedM = (m: ActiveMembership, plans: Plan[]) => {
  const lim = membershipLimit(m, plans)
  return !!lim && m.visits_used >= lim
}
const isCoveringNow = (m: ActiveMembership, plans: Plan[], today: string) =>
  m.status === "Active" && !!m.paid && m.starts_on <= today && m.ends_on >= today && !isExhaustedM(m, plans)

const FACILITY_COLUMNS = [
  { id: "facility", label: "Facility", csv: (f: Facility) => f.facility_name },
  { id: "category", label: "Category", csv: (f: Facility) => f.category },
  { id: "access", label: "Access", csv: (f: Facility) => f.access },
  { id: "capacity", label: "Capacity", csv: (f: Facility) => f.capacity },
  { id: "price", label: "Price", csv: (f: Facility) => f.price },
  { id: "hours", label: "Hours", csv: (f: Facility) => (f.opens && f.closes ? `${f.opens.slice(0, 5)}-${f.closes.slice(0, 5)}` : "") },
  { id: "inside", label: "Inside", csv: (f: Facility) => f.inside },
  { id: "status", label: "Status", csv: (f: Facility) => (f.status === "Open" ? (f.open_now ? "Open now" : "Closed now") : "Maintenance") },
] as const
const PLAN_COLUMNS = [
  { id: "plan", label: "Plan", csv: (pl: Plan) => pl.plan_name },
  { id: "period", label: "Period", csv: (pl: Plan) => pl.period },
  { id: "price", label: "Price", csv: (pl: Plan) => pl.price },
  { id: "visit_limit", label: "Visit limit", csv: (pl: Plan) => pl.visit_limit },
  { id: "facilities", label: "Facilities", csv: (_pl: Plan) => "" },
  { id: "status", label: "Status", csv: (pl: Plan) => (pl.disabled ? "Disabled" : "Active") },
] as const
const MEMBER_COLUMNS = [
  { id: "customer", label: "Customer", csv: (c: Customer) => c.full_name },
  { id: "phone", label: "Phone", csv: (c: Customer) => c.phone || "" },
  { id: "membership", label: "Membership", csv: (_c: Customer) => "" },
  { id: "price", label: "Price", csv: (_c: Customer) => 0 },
  { id: "visits", label: "Visits used", csv: (_c: Customer) => 0 },
  { id: "visits_left", label: "Visits left", csv: (_c: Customer) => "" },
  { id: "valid_until", label: "Valid until", csv: (_c: Customer) => "" },
  { id: "paid", label: "Paid", csv: (_c: Customer) => 0 },
  { id: "since", label: "Member since", csv: (c: Customer) => (c.creation || "").slice(0, 10) },
  { id: "count", label: "Memberships", csv: (_c: Customer) => 0 },
] as const
const MEMBER_COLS_KEY = "pms_master:cols:RecreationMembers"
const HISTORY_COLUMNS = [
  { id: "date", label: "Date" },
  { id: "type", label: "Type" },
  { id: "detail", label: "Detail" },
  { id: "visits_left", label: "Visits left" },
  { id: "status", label: "Status" },
  { id: "charged", label: "Charged" },
  { id: "gst", label: "GST" },
  { id: "collected", label: "Collected" },
] as const
const HISTORY_COLS_KEY = "pms_master:cols:RecreationHistory"
const BOOKING_COLUMNS = [
  { id: "no", label: "Booking No." },
  { id: "time", label: "Time" },
  { id: "person", label: "Person" },
  { id: "people", label: "People" },
  { id: "facility", label: "Facility" },
  { id: "treatment", label: "Treatment" },
  { id: "therapist", label: "Therapist" },
  { id: "price", label: "Price" },
  { id: "gst", label: "GST" },
  { id: "status", label: "Status" },
] as const
const BOOKING_COLS_KEY = "pms_master:cols:RecreationBookings"
const THERAPIST_COLUMNS = [
  { id: "therapist", label: "Therapist" },
  { id: "status", label: "Status" },
] as const
const THERAPIST_COLS_KEY = "pms_master:cols:RecreationTherapists"
const RESOURCE_COLUMNS = [
  { id: "resource", label: "Resource" },
  { id: "facility", label: "Facility" },
  { id: "category", label: "Category" },
  { id: "capacity", label: "Simultaneous bookings" },
  { id: "status", label: "Status" },
] as const
const RESOURCE_COLS_KEY = "pms_master:cols:RecreationResources"
const TREATMENT_COLUMNS = [
  { id: "treatment", label: "Treatment" },
  { id: "duration", label: "Duration" },
  { id: "price", label: "Price" },
  { id: "facility", label: "Facility" },
  { id: "status", label: "Status" },
] as const
const TREATMENT_COLS_KEY = "pms_master:cols:RecreationTreatments"
const FAC_COLS_KEY = "pms_master:cols:RecreationFacilities"
const PLAN_COLS_KEY = "pms_master:cols:RecreationPlans"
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
  columns: readonly { id: string; label: string }[]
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

/** One customer's memberships at a glance: current, upcoming and past,
 *  with validity, visits used and (on Members) per-membership actions. */
function MembershipSummary({ memberships, customer, plans, onRenew, onCancel, onFreeze, onUnfreeze, onTransfer, onRefund, onUpgrade, onSuspend, onResume }: {
  memberships: ActiveMembership[]
  customer: string
  plans: Plan[]
  onRenew?: (m: ActiveMembership) => void
  onCancel?: (m: ActiveMembership) => void
  onUpgrade?: (m: ActiveMembership) => void
  onFreeze?: (m: ActiveMembership) => void
  onUnfreeze?: (m: ActiveMembership) => void
  onTransfer?: (m: ActiveMembership) => void
  onRefund?: (m: ActiveMembership) => void
  onSuspend?: (m: ActiveMembership) => void
  onResume?: (m: ActiveMembership) => void
}) {
  const { t } = useT()
  const today = todayPlus(0)
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  useEffect(() => {
    if (!openMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenMenu(null) }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [openMenu])
  const rows = memberships.filter((m) => m.customer === customer)
  if (!customer || !rows.length) return null
  const limitOf = (m: ActiveMembership) => membershipLimit(m, plans)
  const fmtDate = (iso: string) => {
    const d = new Date(`${iso}T00:00:00`)
    if (Number.isNaN(d.getTime())) return iso
    const opts: Intl.DateTimeFormatOptions = d.getFullYear() === new Date().getFullYear()
      ? { day: "numeric", month: "short" } : { day: "numeric", month: "short", year: "numeric" }
    return d.toLocaleDateString(undefined, opts)
  }
  const usedUp = (m: ActiveMembership) =>
    m.status === "Active" && m.paid && m.starts_on <= today && m.ends_on >= today && isExhaustedM(m, plans)
  const groups = [
    {
      key: "current", label: t("Current membership"),
      items: rows.filter((m) => isCoveringNow(m, plans, today)),
    },
    {
      key: "usedup", label: t("Used up"),
      items: rows.filter(usedUp),
    },
    {
      key: "upcoming", label: t("Upcoming"),
      items: rows.filter((m) => m.status === "Active" && m.starts_on > today),
    },
    {
      key: "past", label: t("Past"),
      items: rows.filter((m) => !isCoveringNow(m, plans, today) && !usedUp(m)
        && !(m.status === "Active" && m.starts_on > today)).slice(0, 3),
    },
  ]
  return (
    <div className="space-y-3">
      {groups.filter((g) => g.items.length).map((g) => (
        <div key={g.key}>
          <p className="mb-1 text-xs font-medium uppercase tracking-wider text-zinc-400">{g.label}</p>
          <ul className="space-y-2">
            {g.items.map((m) => {
              const limit = limitOf(m)
              const hasActions = Boolean(
                (onRenew && m.status !== "Cancelled")
                || (onUpgrade && m.status === "Active")
                || (onCancel && m.status === "Active")
                || (onFreeze && m.status === "Active" && !(m.frozen_until && m.frozen_until >= today))
                || (onUnfreeze && m.frozen_until && m.frozen_until >= today)
                || (onTransfer && m.status === "Active")
                || (onRefund && m.paid && !m.refunded)
                || (onSuspend && m.status === "Active")
                || (onResume && m.status === "Suspended"))
              const planPeriod = plans.find((pl) => pl.name === m.plan)?.period
              const hasMore = Boolean(
                (onTransfer && m.status === "Active")
                || (onRefund && m.paid && !m.refunded)
                || (onCancel && m.status === "Active")
                || (onSuspend && m.status === "Active")
                || (onResume && m.status === "Suspended"))
              return (
              <li key={m.name} className="space-y-2.5 rounded-xl border border-zinc-200 px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-semibold">{m.plan_name}</span>
                  {!m.paid && <span className="rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-danger">{t("Unpaid")}</span>}
                  {limit && m.visits_used >= limit && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">{t("Visits used up")}</span>}
                  {m.frozen_until && m.frozen_until >= today && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">{t("Frozen until")} {fmtDate(m.frozen_until)}</span>}
                  {m.refunded ? <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600">{t("Refunded")}</span> : null}
                  {g.key === "past" && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600">{m.status === "Active" ? t("Expired") : t(m.status)}</span>}
                  <span className="ms-auto text-sm font-semibold tabular-nums">{fmtMoney(m.amount)}</span>
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <div className="min-w-0">
                    <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Valid")}</p>
                    <p className="mt-0.5 whitespace-nowrap text-xs font-medium">{fmtDate(m.starts_on)} – {fmtDate(m.ends_on)}</p>
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Visits used")}</p>
                    <p className="mt-0.5 whitespace-nowrap text-xs font-medium tabular-nums">{limit ? `${m.visits_used} / ${limit}` : t("Unlimited")}</p>
                  </div>
                  {planPeriod && (
                    <div className="min-w-0">
                      <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Period")}</p>
                      <p className="mt-0.5 whitespace-nowrap text-xs font-medium">{t(planPeriod)}</p>
                    </div>
                  )}
                </div>
                {hasActions && (
                  <div className="flex items-center gap-1 border-t border-zinc-100 pt-2">
                    {onRenew && m.status !== "Cancelled" && (
                      <Button variant="ghost" size="sm" onClick={() => onRenew(m)}>
                        <RefreshCw className="size-4" aria-hidden />{t("Renew")}
                      </Button>
                    )}
                    {onUpgrade && m.status === "Active" && (
                      <Button variant="ghost" size="sm" onClick={() => onUpgrade(m)}>
                        <TrendingUp className="size-4" aria-hidden />{t("Upgrade")}
                      </Button>
                    )}
                    {onFreeze && m.status === "Active" && !(m.frozen_until && m.frozen_until >= today) && (
                      <Button variant="ghost" size="sm" onClick={() => onFreeze(m)}>
                        <Snowflake className="size-4" aria-hidden />{t("Freeze")}
                      </Button>
                    )}
                    {onUnfreeze && m.frozen_until && m.frozen_until >= today && (
                      <Button variant="ghost" size="sm" onClick={() => onUnfreeze(m)}>
                        <Play className="size-4" aria-hidden />{t("Unfreeze")}
                      </Button>
                    )}
                    {hasMore && (
                      <div className="relative ms-auto">
                        <Button variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={openMenu === m.name}
                          onClick={() => setOpenMenu((cur) => (cur === m.name ? null : m.name))}>
                          <MoreHorizontal className="size-4" aria-hidden />{t("More")}
                        </Button>
                        {openMenu === m.name && (
                          <>
                            <div className="fixed inset-0 z-30 bg-zinc-900/30 sm:z-10 sm:bg-transparent"
                              aria-hidden onClick={() => setOpenMenu(null)} />
                            <div role="menu" aria-label={m.plan_name}
                              className="fixed inset-x-4 bottom-4 z-40 overflow-hidden rounded-xl border border-zinc-200 bg-white text-base shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:end-0 sm:top-full sm:z-20 sm:mt-1 sm:w-56 sm:rounded-lg sm:text-sm sm:shadow-lg">
                              <div className="flex items-start gap-2 border-b border-zinc-100 px-3 py-2.5">
                                <span className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-900">{m.plan_name}</span>
                                <Button variant="ghost" size="sm" className="-me-1 px-1.5" aria-label={t("Close")}
                                  onClick={() => setOpenMenu(null)}>
                                  <X className="size-4" aria-hidden />
                                </Button>
                              </div>
                              <div className="py-1">
                                {onTransfer && m.status === "Active" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); onTransfer(m) }}>
                                    <ArrowRightLeft className="size-4" aria-hidden />{t("Transfer")}
                                  </Button>
                                )}
                                {onRefund && m.paid && !m.refunded && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start text-danger hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); onRefund(m) }}>
                                    <Undo2 className="size-4" aria-hidden />{t("Refund")}
                                  </Button>
                                )}
                                {onSuspend && m.status === "Active" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); onSuspend(m) }}>
                                    <Pause className="size-4" aria-hidden />{t("Suspend")}
                                  </Button>
                                )}
                                {onResume && m.status === "Suspended" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); onResume(m) }}>
                                    <Play className="size-4" aria-hidden />{t("Resume")}
                                  </Button>
                                )}
                                {onCancel && m.status === "Active" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start text-danger hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); onCancel(m) }}>
                                    <Ban className="size-4" aria-hidden />{t("Cancel")}
                                  </Button>
                                )}
                              </div>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </li>
              )
            })}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** Sell a membership: searchable customer picker, existing-subscription
 *  warning, payment extras for Card/UPI like the other money screens.
 *  One component, used on the Desk and on the Members tab. */
function SellMembershipForm({ customers, plans, memberships, facilities, payModes, customer, onSold, servicesRate }: {
  customers: Customer[]
  plans: Plan[]
  memberships: ActiveMembership[]
  facilities: Facility[]
  payModes: string[]
  customer: string
  onSold: (receipt: string, info: SaleInfo) => void
  servicesRate?: number
}) {
  const { t } = useT()
  const [planSel, setPlanSel] = useState("")
  const [mode, setMode] = useState("Cash")
  const [network, setNetwork] = useState("")
  const [last4, setLast4] = useState("")
  const [reference, setReference] = useState("")
  const [sellStart, setSellStart] = useState(todayPlus(0))
  const [busy, setBusy] = useState(false)
  const [soldMsg, setSoldMsg] = useState(false)
  const [err, setErr] = useState("")

  const enabledPlans = plans.filter((pl) => !pl.disabled)
  const planNow = planSel
  const selectedCustomer = customers.find((c) => c.name === customer)
  const selectedPlan = plans.find((pl) => pl.name === planNow)
  const blockers: { m: ActiveMembership; reason: "covering" | "exhausted" }[] = []
  if (customer && selectedPlan) {
    const newEnd = periodEnd(sellStart, selectedPlan.period)
    const isLong = (per?: string) => ["Week", "Month", "Year"].includes(per ?? "")
    const newFacs = new Set(selectedPlan.facilities ?? [])
    for (const m of memberships) {
      if (m.customer !== customer || m.status !== "Active" || !m.paid) continue
      if (m.starts_on > newEnd || m.ends_on < sellStart) continue
      const cand = plans.find((pl) => pl.name === m.plan)
      if (!cand) continue
      const candFacs = new Set(m.facilities ?? cand.facilities ?? [])
      if (newFacs.size && candFacs.size && ![...newFacs].some((f) => candFacs.has(f))) continue
      if (!isExhaustedM(m, plans)) blockers.push({ m, reason: "covering" })
      else if (isLong(cand.period) && isLong(selectedPlan.period)) blockers.push({ m, reason: "exhausted" })
    }
  }
  const coveringBlocker = blockers.find((b) => b.reason === "covering")
  const exhaustedBlocker = blockers.find((b) => b.reason === "exhausted")
  const cardBad = cardProblem(mode, network, last4)

  async function sell() {
    setBusy(true)
    setSoldMsg(false)
    setErr("")
    const refValue = reference.trim()
    try {
      const out = await call<{ name: string; starts_on: string; ends_on: string; amount: number; tax_amount?: number; gross_amount?: number; receipt?: string }>(
        "pms_master.recreation.sell_membership", {
          customer, plan: planNow, starts_on: sellStart, paid: 1, mode,
          ...(refValue ? { payment_reference: refValue } : {}),
          ...cardArgs(mode, network, last4),
        })
      setNetwork("")
      setLast4("")
      setReference("")
      setPlanSel("")
      setSellStart(todayPlus(0))
      setSoldMsg(true)
      onSold(out.receipt ?? out.name, {
        customerLabel: selectedCustomer ? customerLabel(selectedCustomer) : customer,
        planLabel: selectedPlan ? `${selectedPlan.plan_name} · ${t(selectedPlan.period)}` : planNow,
        amount: out.amount, starts: out.starts_on, ends: out.ends_on, mode,
        taxAmount: out.tax_amount, grossAmount: out.gross_amount,
        cardNetwork: isCard(mode) ? network : undefined,
        cardLast4: isCard(mode) ? last4 || undefined : undefined,
        reference: refValue || undefined,
      })
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      {err && <Banner kind="error">{err}</Banner>}
      {selectedCustomer && (
        <p className="text-sm">
          <span className="text-zinc-500">{t("Customer")} </span>
          <span className="font-medium">{customerLabel(selectedCustomer)}</span>
        </p>
      )}
      {coveringBlocker && (
        <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          {t("Already covered by {plan} until {date}.", { plan: coveringBlocker.m.plan_name, date: coveringBlocker.m.ends_on })}
        </p>
      )}
      {exhaustedBlocker && (
        <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
          <TriangleAlert className="size-4 shrink-0" aria-hidden />
          {t("{plan} has no visits left. Cancel it (no refund) before selling another long pack for this service.", { plan: exhaustedBlocker.m.plan_name })}
        </p>
      )}
      <Field label={t("Starts on")}>
        <Input density="md" type="date" value={sellStart} min={todayPlus(0)}
          onChange={(e) => setSellStart(e.target.value)} />
      </Field>
      <div className="grid gap-2 sm:grid-cols-2">
        <Select density="md" value={planNow} onChange={(e) => setPlanSel(e.target.value)}>
          <option value="">{t("Plan")}</option>
          {enabledPlans.map((pl) => (
            <option key={pl.name} value={pl.name}>{pl.plan_name} · {pl.period} · {fmtMoney(pl.price)}</option>
          ))}
        </Select>
        <Select density="md" value={mode} onChange={(e) => setMode(e.target.value)}
          aria-label={t("Paid by")}>
          {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
        </Select>
      </div>
      {selectedPlan && servicesRate != null && (
        <p className="text-sm font-medium text-zinc-800">
          {t("{net} + {tax} GST = {gross} payable", {
            net: fmtMoney(selectedPlan.price),
            tax: fmtMoney(Math.round(selectedPlan.price * servicesRate) / 100),
            gross: fmtMoney(selectedPlan.price + Math.round(selectedPlan.price * servicesRate) / 100),
          })}
        </p>
      )}
      {selectedPlan && (
        <p className="text-sm text-zinc-600">
          {fmtMoney(selectedPlan.price)} · {t(selectedPlan.period)} · {selectedPlan.visit_limit ? `${selectedPlan.visit_limit} ${t("visits")}` : t("Unlimited")}
          {selectedPlan.facilities?.length
            ? ` · ${selectedPlan.facilities.map((fname) => facilities.find((x) => x.name === fname)?.facility_name ?? fname).join(", ")}`
            : ` · ${t("Every facility")}`}
        </p>
      )}
      {isCard(mode) && (
        <CardNetworkPicker size="md" network={network} last4={last4}
          onChange={(patch) => {
            if (patch.network !== undefined) setNetwork(patch.network)
            if (patch.last4 !== undefined) setLast4(patch.last4)
          }} />
      )}
      <Field label={t("Remark")}>
        <Input density="md" value={reference}
          onChange={(e) => setReference(e.target.value)}
          placeholder={mode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
      </Field>
      {soldMsg && (
        <p className="flex items-center gap-1.5 text-sm font-medium text-emerald-700">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden />{t("Membership sold")}
        </p>
      )}
      <Button variant="solid" disabled={busy || !customer || !planNow || blockers.length > 0 || !!cardBad}
        onClick={sell}>
        <CreditCard className="size-4" aria-hidden />
        {t("Sell membership")}
      </Button>
    </div>
  )
}

export default function Recreation() {
  const { t } = useT()
  const { roles } = useAuth()
  const admin = roles.some((r) => ADMIN.includes(r))
  const property = getCurrentProperty()
  const [desk, setDesk] = useState<Desk | null>(null)
  const [stays, setStays] = useState<Stay[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [facility, setFacility] = useState("")
  const [who, setWho] = useState("")
  const [comp, setComp] = useState(false)
  const [customer, setCustomer] = useState("")
  const [facQuery, setFacQuery] = useState("")
  const [facCategory, setFacCategory] = useState("")
  const [facStatus, setFacStatus] = useState("")
  const [facPage, setFacPage] = useState(0)
  const [hiddenFacCols, setHiddenFacCols] = useState<Set<string>>(() => loadColSet(FAC_COLS_KEY))
  const [facColsOpen, setFacColsOpen] = useState(false)
  const [planQuery, setPlanQuery] = useState("")
  const [planStatus, setPlanStatus] = useState("")
  const [planPage, setPlanPage] = useState(0)
  const [hiddenPlanCols, setHiddenPlanCols] = useState<Set<string>>(() => loadColSet(PLAN_COLS_KEY))
  const [planColsOpen, setPlanColsOpen] = useState(false)
  const [spaAll, setSpaAll] = useState<Spa>({ treatments: [], therapists: [], resources: [] })
  const [therQuery, setTherQuery] = useState("")
  const [therStatus, setTherStatus] = useState("")
  const [therPage, setTherPage] = useState(0)
  const [hiddenTherCols, setHiddenTherCols] = useState<Set<string>>(() => loadColSet(THERAPIST_COLS_KEY))
  const [therColsOpen, setTherColsOpen] = useState(false)
  const [therSheet, setTherSheet] = useState<Spa["therapists"][number] | "new" | null>(null)
  const [resQuery, setResQuery] = useState("")
  const [resFacF, setResFacF] = useState("")
  const [resPage, setResPage] = useState(0)
  const [hiddenResCols, setHiddenResCols] = useState<Set<string>>(() => loadColSet(RESOURCE_COLS_KEY))
  const [resColsOpen, setResColsOpen] = useState(false)
  const [resSheet, setResSheet] = useState<NonNullable<Spa["resources"]>[number] | "new" | null>(null)
  const [bkToday, setBkToday] = useState({ booked: 0, arrived: 0, inprogress: 0, completed: 0, closed: 0 })
  const [bkStartMode, setBkStartMode] = useState<"appointment" | "session">("appointment")
  const [bkWizardKey, setBkWizardKey] = useState(0)
  const [treatQuery, setTreatQuery] = useState("")
  const [treatStatus, setTreatStatus] = useState("")
  const [treatFacFilter, setTreatFacFilter] = useState("")
  const [treatPage, setTreatPage] = useState(0)
  const [hiddenTreatCols, setHiddenTreatCols] = useState<Set<string>>(() => loadColSet(TREATMENT_COLS_KEY))
  const [treatColsOpen, setTreatColsOpen] = useState(false)
  const [treatSheet, setTreatSheet] = useState<Spa["treatments"][number] | "new" | null>(null)
  const [facSheet, setFacSheet] = useState<Facility | "new" | null>(null)
  const [planSheet, setPlanSheet] = useState<Plan | "new" | null>(null)
  const [customerSheet, setCustomerSheet] = useState<Customer | "new" | null>(null)
  const [mode, setMode] = useState("Cash")
  const [scan, setScan] = useState("")
  const scanRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()
  const [tab, setTab] = useState<"desk" | "facilities" | "plans" | "bookings" | "members" | "report">("desk")
  const [personKind, setPersonKind] = useState<"guest" | "customer">("guest")
  const [wizQuery, setWizQuery] = useState("")
  const [collect, setCollect] = useState(false)
  const [passes, setPasses] = useState(1)
  const [guestPayKind, setGuestPayKind] = useState<"full" | "partial">("full")
  const [collectAmt, setCollectAmt] = useState("")
  const [payChoice, setPayChoice] = useState<"walkin" | "sell">("walkin")
  const [sellPlan, setSellPlan] = useState("")
  const [payNetwork, setPayNetwork] = useState("")
  const [payLast4, setPayLast4] = useState("")
  const [payReference, setPayReference] = useState("")
  const [wizBusy, setWizBusy] = useState(false)
  useEffect(() => {
    if (tab === "desk") scanRef.current?.focus()
  }, [tab])
  useEffect(() => {
    if (tab !== "desk" || facSheet || planSheet || customerSheet) return
    let buffer = ""
    let lastAt = 0
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target?.closest?.("input, select, textarea, [contenteditable]")) {
        buffer = ""
        return
      }
      const now = Date.now()
      if (now - lastAt > 100) buffer = ""
      lastAt = now
      if (e.key === "Enter") {
        const code = buffer.trim()
        buffer = ""
        if (code.length >= 4) {
          e.preventDefault()
          void doScan(code)
        }
        return
      }
      if (e.key.length === 1) buffer += e.key
    }
    document.addEventListener("keydown", onKey, true)
    return () => document.removeEventListener("keydown", onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, facility, wizBusy, facSheet, planSheet, customerSheet])
  const [wizError, setWizError] = useState("")
  const [result, setResult] = useState<{ who: string; facility: string; outcome: string; passes?: number; receipt?: string | null } | null>(null)
  const payModes = ["Cash", "Card", ...locale().instant_payment_modes]

  const load = useCallback(() => {
    call<Spa>("pms_master.recreation.spa_setup", { property }).then(setSpaAll).catch(() => {})
    call<Booking[]>("pms_master.recreation.bookings", { property, day: todayPlus(0) })
      .then((rows) => setBkToday({
        booked: rows.filter((r) => r.status === "Booked").length,
        arrived: rows.filter((r) => r.status === "Arrived").length,
        inprogress: rows.filter((r) => r.status === "In Progress").length,
        completed: rows.filter((r) => r.status === "Completed").length,
        closed: rows.filter((r) => r.status === "Cancelled" || r.status === "No Show").length,
      })).catch(() => {})
    call<Desk>("pms_master.recreation.desk", { property })
      .then((d) => {
        setDesk(d)
        setStays(d.stays ?? [])
        setFacility((cur) =>
          d.facilities.some((f) => f.name === cur && f.status === "Open" && f.inside < f.capacity)
            ? cur
            : d.facilities.find((f) => f.status === "Open" && f.inside < f.capacity)?.name
              || d.facilities.find((f) => f.status === "Open")?.name || "")
        setCustomer((cur) => cur || d.customers[0]?.name || "")
      })
      .catch((e) => setError(serverError(e)))
  }, [property])
  useEffect(() => { load() }, [load])

  async function act(run: () => Promise<unknown>) {
    setBusy(true)
    setError("")
    try {
      await run()
      load()
    } catch (e) {
      setError(serverError(e))
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => setFacPage(0), [facQuery, facCategory, facStatus])
  useEffect(() => setPlanPage(0), [planQuery, planStatus])
  useEffect(() => setTherPage(0), [therQuery, therStatus])
  useEffect(() => setTreatPage(0), [treatQuery, treatStatus, treatFacFilter])
  useEffect(() => setResPage(0), [resQuery, resFacF])

  const facsAll = desk?.facilities ?? []
  const filteredFacs = facsAll.filter((f) => {
    const q = facQuery.trim().toLowerCase()
    return (!q || `${f.facility_name} ${f.category}`.toLowerCase().includes(q))
      && (!facCategory || f.category === facCategory)
      && (!facStatus || f.status === facStatus)
  })
  const visibleFacs = filteredFacs.slice(facPage * PAGE, facPage * PAGE + PAGE)
  const facShown = FACILITY_COLUMNS.filter((c) => !hiddenFacCols.has(c.id))
  const facCategories = [...new Set(facsAll.map((f) => f.category))]

  const plansAll = desk?.plans ?? []
  const planFacNames = (pl: Plan) =>
    pl.facilities?.length
      ? pl.facilities.map((fname) => facsAll.find((x) => x.name === fname)?.facility_name ?? fname).join(", ")
      : ""
  const filteredPlans = plansAll.filter((pl) => {
    const q = planQuery.trim().toLowerCase()
    return (!q || `${pl.plan_name} ${planFacNames(pl)}`.toLowerCase().includes(q))
      && (planStatus === "" || (planStatus === "disabled" ? !!pl.disabled : !pl.disabled))
  })
  const visiblePlans = filteredPlans.slice(planPage * PAGE, planPage * PAGE + PAGE)
  const filteredTherapists = spaAll.therapists.filter((x) => {
    const q = therQuery.trim().toLowerCase()
    return (!q || x.therapist_name.toLowerCase().includes(q))
      && (therStatus === "" || (therStatus === "disabled" ? !!x.disabled : !x.disabled))
  })
  const therShown = THERAPIST_COLUMNS.filter((c) => !hiddenTherCols.has(c.id))
  const visibleTherapists = filteredTherapists.slice(therPage * PAGE, therPage * PAGE + PAGE)
  const filteredTreatments = spaAll.treatments.filter((x) => {
    const q = treatQuery.trim().toLowerCase()
    const facName = x.facility ? (facsAll.find((f) => f.name === x.facility)?.facility_name ?? x.facility) : ""
    return (!q || `${x.treatment_name} ${facName}`.toLowerCase().includes(q))
      && (treatStatus === "" || (treatStatus === "disabled" ? !!x.disabled : !x.disabled))
      && (!treatFacFilter || x.facility === treatFacFilter)
  })
  const treatShown = TREATMENT_COLUMNS.filter((c) => !hiddenTreatCols.has(c.id))
  const visibleTreatments = filteredTreatments.slice(treatPage * PAGE, treatPage * PAGE + PAGE)
  const filteredResources = (spaAll.resources ?? []).filter((r) => {
    const q = resQuery.trim().toLowerCase()
    const facName = r.facility ? (facsAll.find((f) => f.name === r.facility)?.facility_name ?? r.facility) : ""
    return (!q || `${r.resource_name} ${r.category ?? ""} ${facName}`.toLowerCase().includes(q))
      && (!resFacF || r.facility === resFacF)
  })
  const resShown = RESOURCE_COLUMNS.filter((c) => !hiddenResCols.has(c.id))
  const visibleResources = filteredResources.slice(resPage * PAGE, resPage * PAGE + PAGE)
  function exportResources() {
    downloadCsv(
      `resources-${new Date().toISOString().slice(0, 10)}`,
      resShown.map((c) => t(c.label)),
      filteredResources.map((r) => resShown.map((col) =>
        (col.id === "resource" ? r.resource_name
          : col.id === "facility" ? (r.facility ? (facsAll.find((f) => f.name === r.facility)?.facility_name ?? r.facility) : "")
          : col.id === "category" ? (r.category ?? "")
          : col.id === "capacity" ? r.capacity
          : r.disabled ? t("Disabled") : t("Active")) as string | number | null)),
    )
  }
  function exportTherapists() {
    downloadCsv(
      `therapists-${new Date().toISOString().slice(0, 10)}`,
      therShown.map((c) => t(c.label)),
      filteredTherapists.map((x) => therShown.map((col) =>
        (col.id === "therapist" ? x.therapist_name
          : x.disabled ? t("Disabled") : t("Active")) as string | number | null)),
    )
  }
  function exportTreatments() {
    downloadCsv(
      `treatments-${new Date().toISOString().slice(0, 10)}`,
      treatShown.map((c) => t(c.label)),
      filteredTreatments.map((x) => treatShown.map((col) =>
        (col.id === "treatment" ? x.treatment_name
          : col.id === "duration" ? `${x.duration} min`
          : col.id === "price" ? x.price
          : col.id === "facility" ? (x.facility ? (facsAll.find((f) => f.name === x.facility)?.facility_name ?? x.facility) : "")
          : x.disabled ? t("Disabled") : t("Active")) as string | number | null)),
    )
  }
  const planShown = PLAN_COLUMNS.filter((c) => !hiddenPlanCols.has(c.id))

  function exportFacilities() {
    downloadCsv(
      `facilities-${new Date().toISOString().slice(0, 10)}`,
      facShown.map((c) => t(c.label)),
      filteredFacs.map((f) => facShown.map((c) => c.csv(f) as string | number | null)),
    )
  }
  function exportPlans() {
    downloadCsv(
      `membership-plans-${new Date().toISOString().slice(0, 10)}`,
      planShown.map((c) => t(c.label)),
      filteredPlans.map((pl) => planShown.map((c) =>
        (c.id === "facilities" ? planFacNames(pl) : c.csv(pl)) as string | number | null)),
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

  const memberIds = new Set((desk?.memberships ?? [])
    .filter((m) => m.status === "Active" && m.starts_on <= todayPlus(0) && m.ends_on >= todayPlus(0))
    .map((m) => m.customer))

  const wizFac = (desk?.facilities ?? []).find((f) => f.name === facility)
  const wizCustId = who.startsWith("cus:") ? who.slice(4) : ""
  const wizGuestName = stays.find((s) => s.name === who.slice(4))?.guest_name ?? ""
  const wizCustName = (desk?.customers ?? []).find((c) => c.name === wizCustId)
  const wizFilteredCustomers = (desk?.customers ?? []).filter((c) => {
    const q = wizQuery.trim().toLowerCase()
    return !q || `${c.full_name} ${c.phone ?? ""}`.toLowerCase().includes(q)
  })
  const wizCovering = (() => {
    if (!wizCustId || !wizFac) return null
    const today = todayPlus(0)
    const cand = (desk?.memberships ?? []).filter((m) => {
      if (m.customer !== wizCustId || m.status !== "Active" || !m.paid) return false
      if (!(m.starts_on <= today && m.ends_on >= today)) return false
      const pl = (desk?.plans ?? []).find((x) => x.name === m.plan)
      if (!pl) return false
      if (isExhaustedM(m, desk?.plans ?? [])) return false
      if (m.daily_limit || m.weekly_limit) {
        const mine = (desk?.visits ?? []).filter((v) => v.membership === m.name)
        if (m.daily_limit && mine.filter((v) => (v.started_at ?? "").slice(0, 10) === today).length + Math.max(passes, 1) > m.daily_limit) return false
        if (m.weekly_limit) {
          const d0 = new Date(`${today}T00:00:00`)
          const monday = new Date(d0)
          monday.setDate(d0.getDate() - ((d0.getDay() + 6) % 7))
          const mondayISO = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, "0")}-${String(monday.getDate()).padStart(2, "0")}`
          if (mine.filter((v) => (v.started_at ?? "").slice(0, 10) >= mondayISO).length + Math.max(passes, 1) > m.weekly_limit) return false
        }
      }
      const facs = m.facilities ?? pl.facilities ?? []
      return !facs.length || facs.includes(wizFac.name)
    })
    cand.sort((a, b) => {
      const aSpec = ((desk?.plans ?? []).find((p) => p.name === a.plan)?.facilities?.length) ? 0 : 1
      const bSpec = ((desk?.plans ?? []).find((p) => p.name === b.plan)?.facilities?.length) ? 0 : 1
      return aSpec - bSpec || a.ends_on.localeCompare(b.ends_on)
    })
    return cand[0] ?? null
  })()
  const wizSellBlockers: { m: ActiveMembership; reason: "covering" | "exhausted" }[] = []
  if (wizCustId && sellPlan) {
    const sel = (desk?.plans ?? []).find((p) => p.name === sellPlan)
    if (sel) {
      const today = todayPlus(0)
      const newEnd = periodEnd(today, sel.period)
      const isLong = (per?: string) => ["Week", "Month", "Year"].includes(per ?? "")
      const newFacs = new Set(sel.facilities ?? [])
      for (const m of desk?.memberships ?? []) {
        if (m.customer !== wizCustId || m.status !== "Active" || !m.paid) continue
        if (m.starts_on > newEnd || m.ends_on < today) continue
        const cand = (desk?.plans ?? []).find((p) => p.name === m.plan)
        if (!cand) continue
        const candFacs = new Set(m.facilities ?? cand.facilities ?? [])
        if (newFacs.size && candFacs.size && ![...newFacs].some((f) => candFacs.has(f))) continue
        const exhausted = isExhaustedM(m, desk?.plans ?? [])
        if (!exhausted) wizSellBlockers.push({ m, reason: "covering" })
        else if (isLong(cand.period) && isLong(sel.period)) wizSellBlockers.push({ m, reason: "exhausted" })
      }
    }
  }

  const wizSellPlanObj = (desk?.plans ?? []).find((p) => p.name === sellPlan)
  const wizCompEff = !!wizFac && who.startsWith("res:") && comp && wizFac.access === "Both"
  const wizCardSuffix = isCard(mode) && payNetwork
    ? ` · ${payNetwork}${payLast4 ? ` ····${payLast4}` : ""}` : ""

  const wizInsideVisit = who.startsWith("res:")
    ? (desk?.visits ?? []).find((v) => v.reservation === who.slice(4))
    : wizCustId ? (desk?.visits ?? []).find((v) => v.customer === wizCustId) : undefined
  const wizSteps: FlowStep[] = [
    { key: "facility", label: t("Facility"), status: facility ? "done" : undefined },
    { key: "person", label: t("Who is coming in"), status: who ? "done" : undefined },
    { key: "payment", label: t("Payment") },
    { key: "done", label: t("Done"), hidden: !result },
  ]
  const flow = useStepFlow(wizSteps)

  function resetWizard() {
    setWho("")
    setPersonKind("guest")
    setComp(false)
    setCollect(false)
    setPasses(1)
    setGuestPayKind("full")
    setCollectAmt("")
    setPayChoice("walkin")
    setSellPlan("")
    setPayNetwork("")
    setPayLast4("")
    setPayReference("")
    setWizQuery("")
    setWizError("")
    setResult(null)
    flow.goTo("facility")
  }

  const wizExtras = () => ({
    ...cardArgs(mode, payNetwork, payLast4),
    ...(payReference.trim() ? { payment_reference: payReference.trim() } : {}),
  })

  async function doWizardCheckIn() {
    if (!wizFac) return
    setWizBusy(true)
    setWizError("")
    try {
      let whoName = ""
      let outcome = ""
      let receiptName: string | null = null
      type VisitOut = { name: string; payment_mode: string; amount: number; who: string; receipt?: string | null; collected_amount?: number; tax_amount?: number; gross_amount?: number; passes?: number }
      const wizRateNow = desk?.services_gst_rate ?? 0
      const taxOnNow = (net: number) => Math.round(net * wizRateNow) / 100
      if (who.startsWith("res:")) {
        const out = await call<VisitOut>("pms_master.recreation.check_in_party", {
          facility, passes: passesNow, reservation: who.slice(4),
          complimentary: wizCompEff ? 1 : 0,
          collect: !wizCompEff && collect ? 1 : 0,
        ...(collect && !wizCompEff && guestPayKind === "partial" ? { collect_amount: Number(collectAmt) || 0 } : {}),
          mode: collect && !wizCompEff ? mode : "Cash",
          ...(!wizCompEff && collect ? wizExtras() : {}),
        })
        whoName = out.who
        receiptName = out.receipt ?? null
        outcome = out.payment_mode === "Folio"
          ? `${fmtMoney(out.amount * passesNow + taxOnNow(out.amount * passesNow))}${taxOnNow(out.amount * passesNow) ? ` ${t("(incl. GST)")}` : ""} ${t("added to the folio")}`
          : out.payment_mode === "Cash"
            ? guestPayKind === "partial" && collect
              ? `${fmtMoney(Number(collectAmt) || 0)}${out.tax_amount ? ` ${t("(incl. GST)")}` : ""} ${t("paid now by")} ${t(mode)}${wizCardSuffix} · ${fmtMoney(Math.max(out.amount * passesNow + taxOnNow(out.amount * passesNow) - (Number(collectAmt) || 0), 0))}${wizRateNow ? ` ${t("(incl. GST)")}` : ""} ${t("added to the folio")}`
              : `${fmtMoney(out.gross_amount ?? out.amount * passesNow)}${out.tax_amount ? ` ${t("(incl. GST)")}` : ""} ${t("paid now by")} ${t(mode)}${wizCardSuffix}`
            : t("Free — complimentary")
      } else if (wizCovering) {
        const out = await call<VisitOut>("pms_master.recreation.check_in_party", {
          facility, passes: passesNow, customer: wizCustId,
        })
        const pl = (desk?.plans ?? []).find((p) => p.name === wizCovering.plan)
        const left = pl?.visit_limit ? pl.visit_limit - (wizCovering.visits_used + passesNow) : null
        whoName = out.who
        outcome = `${t("Covered by")} ${wizCovering.plan_name}${passesNow > 1 ? ` · ${passesNow} ${t("passes")}` : ""}${left != null ? ` · ${left} ${t("visits left")}` : ""}`
      } else if (payChoice === "sell") {
        const out = await call<{ name: string; receipt?: string | null; visit: VisitOut }>(
          "pms_master.recreation.sell_and_check_in", {
            customer: wizCustId, plan: sellPlan, facility, passes: passesNow, mode, ...wizExtras(),
          })
        whoName = out.visit.who
        receiptName = out.receipt ?? null
        outcome = `${t("Membership sold")} · ${wizSellPlanObj?.plan_name ?? sellPlan} · ${t("covered entry")}`
      } else {
        const out = await call<VisitOut>("pms_master.recreation.check_in_party", {
          facility, passes: passesNow, customer: wizCustId, mode, ...wizExtras(),
        })
        whoName = out.who
        receiptName = out.receipt ?? null
        outcome = `${fmtMoney(out.gross_amount ?? out.amount * passesNow)}${out.tax_amount ? ` ${t("(incl. GST)")}` : ""} ${t("paid now by")} ${t(mode)}${wizCardSuffix}`
      }
      setResult({ who: whoName, facility: wizFac.facility_name, outcome, passes: passesNow, receipt: receiptName })
      load()
      flow.goTo("done")
    } catch (e) {
      setWizError(serverError(e))
    } finally {
      setWizBusy(false)
    }
  }

  async function doScan(codeRaw: string) {
    const code = codeRaw.trim()
    if (!code || wizBusy) return
    if (!facility) {
      setWizError(t("Choose a facility first, then scan the pass."))
      return
    }
    setScan("")
    setWizBusy(true)
    setWizError("")
    try {
      const out = await call<{ name: string; payment_mode: string; amount: number; who: string; receipt?: string | null; tax_amount?: number; gross_amount?: number }>(
        "pms_master.recreation.check_in_by_pass", { facility, code })
      const facName = (desk?.facilities ?? []).find((f) => f.name === facility)?.facility_name ?? facility
      const scanRate = desk?.services_gst_rate ?? 0
      const outcome = out.payment_mode === "Folio"
        ? `${fmtMoney(out.amount + Math.round(out.amount * scanRate) / 100)}${scanRate ? ` ${t("(incl. GST)")}` : ""} ${t("added to the folio")}`
        : out.payment_mode === "Cash"
          ? `${fmtMoney(out.gross_amount ?? out.amount + Math.round(out.amount * scanRate) / 100)}${out.tax_amount ? ` ${t("(incl. GST)")}` : ""} ${t("paid now by")} ${t(mode)}`
          : out.payment_mode === "Membership"
            ? t("Covered by membership")
            : t("Free — complimentary")
      setResult({ who: out.who, facility: facName, outcome, receipt: out.receipt ?? null })
      load()
      flow.goTo("done")
    } catch (e) {
      setWizError(serverError(e))
    } finally {
      setWizBusy(false)
      scanRef.current?.focus()
    }
  }

  let wizContinueLabel: string | undefined
  let wizContinueDisabled = false
  let wizDisabledReason: string | undefined
  let wizOnContinue: (() => void) | undefined = flow.next
  if (flow.current === "facility") {
    wizContinueDisabled = !facility
    wizDisabledReason = facility ? undefined : t("Choose a facility to continue.")
  } else if (flow.current === "person") {
    wizContinueDisabled = !who
    wizDisabledReason = who ? undefined : t("Choose who is coming in.")
  } else if (flow.current === "payment") {
    if (who.startsWith("res:")) {
      wizContinueLabel = !wizCompEff && collect ? t("Collect & check in") : t("Check in")
      if (!wizCompEff && collect && guestPayKind === "partial") {
        const amt = Number(collectAmt)
        const grossCap = wizFac ? wizFac.price * Math.max(passes, 1) * (1 + (desk?.services_gst_rate ?? 0) / 100) : 0
        const badAmt = !(amt > 0 && wizFac && amt <= grossCap)
        wizContinueDisabled = badAmt || !!cardProblem(mode, payNetwork, payLast4)
        wizDisabledReason = badAmt
          ? t("Enter an amount collected now, up to the full price.")
          : cardProblem(mode, payNetwork, payLast4) || undefined
      } else {
        wizContinueDisabled = !wizCompEff && collect && !!cardProblem(mode, payNetwork, payLast4)
        wizDisabledReason = wizContinueDisabled ? cardProblem(mode, payNetwork, payLast4) : undefined
      }
    } else if (wizCovering) {
      wizContinueLabel = t("Check in")
    } else if (payChoice === "sell") {
      wizContinueLabel = t("Sell membership & check in")
      const blocker = wizSellBlockers[0]
      const sellOverLimit = !!wizSellPlanObj?.visit_limit && passes > wizSellPlanObj.visit_limit
      wizContinueDisabled = !sellPlan || !!blocker || sellOverLimit || !!cardProblem(mode, payNetwork, payLast4)
      wizDisabledReason = !sellPlan
        ? t("Choose a plan to continue.")
        : sellOverLimit
          ? t("{plan} covers {limit} visits. Reduce the passes or choose another plan.", { plan: wizSellPlanObj?.plan_name ?? "", limit: wizSellPlanObj?.visit_limit ?? 0 })
        : blocker?.reason === "exhausted"
          ? t("{plan} has no visits left. Cancel it (no refund) before selling another long pack for this service.", { plan: blocker.m.plan_name })
          : blocker
            ? t("Already covered by {plan} until {date}.", { plan: blocker.m.plan_name, date: blocker.m.ends_on })
            : cardProblem(mode, payNetwork, payLast4) || undefined
    } else {
      wizContinueLabel = t("Check in")
      wizContinueDisabled = !!cardProblem(mode, payNetwork, payLast4)
      wizDisabledReason = wizContinueDisabled ? cardProblem(mode, payNetwork, payLast4) : undefined
    }
    wizOnContinue = () => void doWizardCheckIn()
  } else if (flow.current === "done") {
    wizContinueLabel = t("Check in another")
    wizOnContinue = resetWizard
  }

  const wizFilteredStays = stays.filter((s) => {
    const q = wizQuery.trim().toLowerCase()
    return !q || `${s.guest_name} ${s.phone ?? ""} ${s.room ?? ""} ${s.name}`.toLowerCase().includes(q)
  })
  const wizStay = stays.find((s) => s.name === who.slice(4))
  const wizStayNights = wizStay
    ? Math.max(0, Math.round((Date.parse(wizStay.check_out_date) - Date.parse(wizStay.check_in_date)) / 86400000))
    : 0
  const wizPartySize = wizStay ? Math.max((wizStay.adults || 0) + (wizStay.children || 0), 1) : 0
  const wizInsideCount = who.startsWith("res:")
    ? (desk?.visits ?? []).filter((v) => v.reservation === who.slice(4)).length
    : wizCustId ? (desk?.visits ?? []).filter((v) => v.customer === wizCustId).length : 0
  const wizCapLeft = wizFac ? Math.max(wizFac.capacity - wizFac.inside, 0) : 0
  const wizCovLeft = (() => {
    if (!wizCovering) return null
    const lim = membershipLimit(wizCovering, desk?.plans ?? [])
    return lim ? Math.max(lim - wizCovering.visits_used, 0) : null
  })()
  const wizPassMax = who.startsWith("res:")
    ? Math.min(Math.max(wizPartySize - wizInsideCount, 0), wizCapLeft)
    : wizCovering
      ? Math.min(wizCovLeft ?? wizCapLeft, wizCapLeft)
      : wizCapLeft
  const passesNow = Math.min(Math.max(passes, 1), Math.max(wizPassMax, 1))
  const insideGroups: { key: string; who: string; facility_name: string; payment_mode: string; amount: number; stale: boolean; visits: Visit[] }[] = []
  for (const v of desk?.visits ?? []) {
    const key = `${v.who}|${v.facility_name}|${(v.started_at ?? "").slice(0, 16)}`
    const g = insideGroups.find((x) => x.key === key)
    if (g) { g.visits.push(v); g.amount += v.amount || 0 }
    else insideGroups.push({ key, who: v.who, facility_name: v.facility_name, payment_mode: v.payment_mode, amount: v.amount || 0, stale: !!v.stale, visits: [v] })
  }

  const wizTaxRate = desk?.services_gst_rate ?? 0
  const wizTaxOn = (net: number) => Math.round(net * wizTaxRate) / 100
  const payExtras = (
    <div className="space-y-3">
      <Select density="md" value={mode} onChange={(e) => setMode(e.target.value)}
        aria-label={t("Paid by")}>
        {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
      </Select>
      {isCard(mode) && (
        <CardNetworkPicker size="md" network={payNetwork} last4={payLast4}
          onChange={(patch) => {
            if (patch.network !== undefined) setPayNetwork(patch.network)
            if (patch.last4 !== undefined) setPayLast4(patch.last4)
          }} />
      )}
      <Field label={t("Remark")}>
        <Input density="md" value={payReference}
          onChange={(e) => setPayReference(e.target.value)}
          placeholder={mode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
      </Field>
    </div>
  )

  const guest = who.startsWith("res:")
  const wizFree = !!wizFac && ((guest && (wizFac.access === "Complimentary" || !wizFac.price || wizCompEff)) || !!wizCovering)
  const wizNet = (() => {
    if (!wizFac || wizFree) return 0
    if (!guest && payChoice === "sell") return wizSellPlanObj?.price ?? 0
    return wizFac.price * passesNow
  })()
  const wizGstAmt = wizNet && wizTaxRate ? wizTaxOn(wizNet) : 0
  const wizTotalAmt = wizNet + wizGstAmt
  const TABS = [
    { id: "desk", label: "Desk", icon: LayoutDashboard },
    { id: "facilities", label: "Facilities", icon: BedDouble },
    { id: "plans", label: "Plans", icon: Ticket },
    { id: "bookings", label: "Spa and sessions", icon: CalendarCheck },
    { id: "members", label: "Members", icon: Users },
    { id: "report", label: "Report", icon: BarChart3 },
  ] as const

  return (
    <>
      <PageHeader
        title="Recreation"
        description="In-house guests can use the gym free or on the folio. External customers come in on a membership or pay cash at the desk. Cash is not a hotel invoice."
        className="mb-4"
      />
      <div className="space-y-4">
      {error && <Banner kind="error">{error}</Banner>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6" role="tablist">
        {TABS.filter((x) => admin || (x.id !== "facilities" && x.id !== "plans")).map((x) => (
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
      {tab === "bookings" && desk && (
        <Bookings key={bkWizardKey} startMode={bkStartMode} property={property} facilities={desk.facilities} stays={stays}
          customers={desk.customers} memberships={desk.memberships ?? []}
          onError={setError} servicesRate={desk.services_gst_rate} plans={desk.plans}
          onAddCustomer={() => setCustomerSheet("new")} />
      )}
      {tab === "members" && desk && (
        <Members customers={desk.customers} property={property} plans={desk.plans} servicesRate={desk.services_gst_rate}
          memberships={desk.memberships ?? []} facilities={desk.facilities} payModes={payModes}
          customer={customer} onCustomerChange={setCustomer}
          onError={setError} onChanged={load} />
      )}
      {tab === "report" && <Report property={property} onError={setError} />}
      {tab === "facilities" && admin && (<>
        <Card>
          <CardHeader className="flex-wrap gap-x-4 gap-y-2">
            <CardTitle>{t("Facilities")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={facQuery}
                onChange={(e) => setFacQuery(e.target.value)}
                placeholder={t("Name or category…")}
              />
              <Select density="sm" fluid value={facCategory}
                onChange={(e) => setFacCategory(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Category") })}</option>
                {facCategories.map((c) => (
                  <option key={c} value={c}>{t(c)}</option>
                ))}
              </Select>
              <Select density="sm" fluid value={facStatus}
                onChange={(e) => setFacStatus(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Status") })}</option>
                <option value="Open">{t("Open")}</option>
                <option value="Maintenance">{t("Maintenance")}</option>
              </Select>
              <ExportColumns
                onExport={exportFacilities}
                exportDisabled={filteredFacs.length === 0}
                open={facColsOpen}
                onToggleOpen={() => setFacColsOpen((o) => !o)}
                columns={FACILITY_COLUMNS}
                hidden={hiddenFacCols}
                onToggleCol={(id) => toggleColIn(setHiddenFacCols, FAC_COLS_KEY, FACILITY_COLUMNS.length, id)}
              />
              <Button onClick={() => setFacSheet("new")}>
                <Plus className="size-4" aria-hidden />{t("Add facility")}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {filteredFacs.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {facShown.map((c) => (
                        <th key={c.id} className={`py-2 pr-4${["capacity", "price", "inside"].includes(c.id) ? " text-right" : ""}`}>{c.id === "price" ? t("Price {cur}", { cur: cur() }) : t(c.label)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {visibleFacs.map((f) => (
                      <tr key={f.name} className="cursor-pointer hover:bg-zinc-50" onClick={() => setFacSheet(f)}>
                        {!hiddenFacCols.has("facility") && <td className="py-2.5 pr-4 font-medium">{f.facility_name}</td>}
                        {!hiddenFacCols.has("category") && <td className="py-2.5 pr-4">{t(f.category)}</td>}
                        {!hiddenFacCols.has("access") && <td className="py-2.5 pr-4">{t(f.access)}</td>}
                        {!hiddenFacCols.has("capacity") && <td className="py-2.5 pr-4 text-right tabular-nums">{f.capacity}</td>}
                        {!hiddenFacCols.has("price") && <td className="py-2.5 pr-4 text-right tabular-nums">{f.price ? fmtMoney(f.price) : "-"}</td>}
                        {!hiddenFacCols.has("hours") && (
                          <td className="whitespace-nowrap py-2.5 pr-4">
                            {f.opens && f.closes ? `${f.opens.slice(0, 5)} – ${f.closes.slice(0, 5)}` : t("Always open")}
                          </td>
                        )}
                        {!hiddenFacCols.has("inside") && <td className="py-2.5 pr-4 text-right tabular-nums">{f.inside}</td>}
                        {!hiddenFacCols.has("status") && (
                          <td className="whitespace-nowrap py-2.5 pr-4">
                            {f.status === "Open" ? (f.open_now ? t("Open now") : t("Closed now")) : t("Maintenance")}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {pager(facPage, setFacPage, filteredFacs.length)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-wrap gap-x-4 gap-y-2">
            <CardTitle>{t("Therapists")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={therQuery}
                onChange={(e) => setTherQuery(e.target.value)}
                placeholder={t("Therapist name…")}
              />
              <Select density="sm" fluid value={therStatus}
                onChange={(e) => setTherStatus(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Status") })}</option>
                <option value="active">{t("Active")}</option>
                <option value="disabled">{t("Disabled")}</option>
              </Select>
              <ExportColumns
                onExport={exportTherapists}
                exportDisabled={filteredTherapists.length === 0}
                open={therColsOpen}
                onToggleOpen={() => setTherColsOpen((o) => !o)}
                columns={THERAPIST_COLUMNS}
                hidden={hiddenTherCols}
                onToggleCol={(id) => toggleColIn(setHiddenTherCols, THERAPIST_COLS_KEY, THERAPIST_COLUMNS.length, id)}
              />
              <Button onClick={() => setTherSheet("new")}>
                <Plus className="size-4" aria-hidden />{t("Add therapist")}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {filteredTherapists.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {therShown.map((c) => (
                        <th key={c.id} className="py-2 pr-4">{t(c.label)}</th>
                      ))}
                      <th className="py-2 pr-4"><span className="sr-only">{t("Edit")}</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {visibleTherapists.map((x) => (
                      <tr key={x.name} className="hover:bg-zinc-50">
                        {!hiddenTherCols.has("therapist") && <td className="py-2.5 pr-4 font-medium">{x.therapist_name}</td>}
                        {!hiddenTherCols.has("status") && (
                          <td className="py-2.5 pr-4">
                            {x.disabled
                              ? <span className="font-medium text-amber-700">{t("Disabled")}</span>
                              : <span className="text-zinc-500">{t("Active")}</span>}
                          </td>
                        )}
                        <td className="py-2.5 pr-4 text-right">
                          <Button variant="ghost" onClick={() => setTherSheet(x)}>
                            <Pencil className="size-4" aria-hidden />{t("Edit")}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {pager(therPage, setTherPage, filteredTherapists.length)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-wrap gap-x-4 gap-y-2">
            <CardTitle>{t("Resources")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={resQuery}
                onChange={(e) => setResQuery(e.target.value)}
                placeholder={t("Name or category…")}
              />
              <Select density="sm" fluid value={resFacF}
                onChange={(e) => setResFacF(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Facility") })}</option>
                {facsAll.filter((f) => f.status === "Open").map((f) => (
                  <option key={f.name} value={f.name}>{f.facility_name}</option>
                ))}
              </Select>
              <ExportColumns
                onExport={exportResources}
                exportDisabled={filteredResources.length === 0}
                open={resColsOpen}
                onToggleOpen={() => setResColsOpen((o) => !o)}
                columns={RESOURCE_COLUMNS}
                hidden={hiddenResCols}
                onToggleCol={(id) => toggleColIn(setHiddenResCols, RESOURCE_COLS_KEY, RESOURCE_COLUMNS.length, id)}
              />
              <Button onClick={() => setResSheet("new")}>
                <Plus className="size-4" aria-hidden />{t("Add resource")}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {filteredResources.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {resShown.map((c) => (
                        <th key={c.id} className={`py-2 pr-4${c.id === "capacity" ? " text-right" : ""}`}>{t(c.label)}</th>
                      ))}
                      <th className="py-2 pr-4"><span className="sr-only">{t("Edit")}</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {visibleResources.map((r) => (
                      <tr key={r.name} className="hover:bg-zinc-50">
                        {!hiddenResCols.has("resource") && <td className="py-2.5 pr-4 font-medium">{r.resource_name}</td>}
                        {!hiddenResCols.has("facility") && (
                          <td className="py-2.5 pr-4">
                            {r.facility ? (facsAll.find((f) => f.name === r.facility)?.facility_name ?? r.facility) : "—"}
                          </td>
                        )}
                        {!hiddenResCols.has("category") && <td className="py-2.5 pr-4 text-zinc-500">{r.category || "—"}</td>}
                        {!hiddenResCols.has("capacity") && <td className="py-2.5 pr-4 text-right tabular-nums">{r.capacity}</td>}
                        {!hiddenResCols.has("status") && (
                          <td className="py-2.5 pr-4">
                            {r.disabled
                              ? <span className="font-medium text-amber-700">{t("Disabled")}</span>
                              : <span className="text-zinc-500">{t("Active")}</span>}
                          </td>
                        )}
                        <td className="py-2.5 pr-4 text-right">
                          <Button variant="ghost" onClick={() => setResSheet(r)}>
                            <Pencil className="size-4" aria-hidden />{t("Edit")}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {pager(resPage, setResPage, filteredResources.length)}
          </CardContent>
        </Card>
      </>)}
      {tab === "plans" && admin && (<>
        <Card>
          <CardHeader className="flex-wrap gap-x-4 gap-y-2">
            <CardTitle>{t("Membership plans")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={planQuery}
                onChange={(e) => setPlanQuery(e.target.value)}
                placeholder={t("Name or facility…")}
              />
              <Select density="sm" fluid value={planStatus}
                onChange={(e) => setPlanStatus(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Status") })}</option>
                <option value="active">{t("Active")}</option>
                <option value="disabled">{t("Disabled")}</option>
              </Select>
              <ExportColumns
                onExport={exportPlans}
                exportDisabled={filteredPlans.length === 0}
                open={planColsOpen}
                onToggleOpen={() => setPlanColsOpen((o) => !o)}
                columns={PLAN_COLUMNS}
                hidden={hiddenPlanCols}
                onToggleCol={(id) => toggleColIn(setHiddenPlanCols, PLAN_COLS_KEY, PLAN_COLUMNS.length, id)}
              />
              <Button onClick={() => setPlanSheet("new")}>
                <Plus className="size-4" aria-hidden />{t("Add plan")}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {filteredPlans.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {planShown.map((c) => (
                        <th key={c.id} className={`py-2 pr-4${["price", "visit_limit"].includes(c.id) ? " text-right" : ""}`}>{c.id === "price" ? t("Price {cur}", { cur: cur() }) : t(c.label)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {visiblePlans.map((pl) => (
                      <tr key={pl.name} className="cursor-pointer hover:bg-zinc-50" onClick={() => setPlanSheet(pl)}>
                        {!hiddenPlanCols.has("plan") && <td className="py-2.5 pr-4 font-medium">{pl.plan_name}</td>}
                        {!hiddenPlanCols.has("period") && <td className="py-2.5 pr-4">{t(pl.period)}</td>}
                        {!hiddenPlanCols.has("price") && <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(pl.price)}</td>}
                        {!hiddenPlanCols.has("visit_limit") && (
                          <td className="py-2.5 pr-4 text-right tabular-nums">
                            {pl.visit_limit ? pl.visit_limit : t("Unlimited")}
                          </td>
                        )}
                        {!hiddenPlanCols.has("facilities") && (
                          <td className="py-2.5 pr-4 text-zinc-500">{planFacNames(pl) || t("Every facility")}</td>
                        )}
                        {!hiddenPlanCols.has("status") && (
                          <td className="whitespace-nowrap py-2.5 pr-4">
                            {pl.disabled ? t("Disabled") : t("Active")}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {pager(planPage, setPlanPage, filteredPlans.length)}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex-wrap gap-x-4 gap-y-2">
            <CardTitle>{t("Treatments")}</CardTitle>
            <div className="flex flex-wrap items-center gap-2">
              <SearchInput density="sm" className="w-56"
                value={treatQuery}
                onChange={(e) => setTreatQuery(e.target.value)}
                placeholder={t("Name or facility…")}
              />
              <Select density="sm" fluid value={treatStatus}
                onChange={(e) => setTreatStatus(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Status") })}</option>
                <option value="active">{t("Active")}</option>
                <option value="disabled">{t("Disabled")}</option>
              </Select>
              <Select density="sm" fluid value={treatFacFilter}
                onChange={(e) => setTreatFacFilter(e.target.value)}
              >
                <option value="">{t("{label}: all", { label: t("Facility") })}</option>
                {facsAll.filter((f) => f.status === "Open").map((f) => (
                  <option key={f.name} value={f.name}>{f.facility_name}</option>
                ))}
              </Select>
              <ExportColumns
                onExport={exportTreatments}
                exportDisabled={filteredTreatments.length === 0}
                open={treatColsOpen}
                onToggleOpen={() => setTreatColsOpen((o) => !o)}
                columns={TREATMENT_COLUMNS}
                hidden={hiddenTreatCols}
                onToggleCol={(id) => toggleColIn(setHiddenTreatCols, TREATMENT_COLS_KEY, TREATMENT_COLUMNS.length, id)}
              />
              <Button onClick={() => setTreatSheet("new")}>
                <Plus className="size-4" aria-hidden />{t("Add treatment")}
              </Button>
            </div>
          </CardHeader>
          <CardContent>
            {filteredTreatments.length ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                      {treatShown.map((c) => (
                        <th key={c.id} className={`py-2 pr-4${c.id === "price" ? " text-right" : ""}`}>{t(c.label)}</th>
                      ))}
                      <th className="py-2 pr-4"><span className="sr-only">{t("Edit")}</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100">
                    {visibleTreatments.map((x) => (
                      <tr key={x.name} className="hover:bg-zinc-50">
                        {!hiddenTreatCols.has("treatment") && <td className="py-2.5 pr-4 font-medium">{x.treatment_name}</td>}
                        {!hiddenTreatCols.has("duration") && <td className="py-2.5 pr-4 tabular-nums">{x.duration} min</td>}
                        {!hiddenTreatCols.has("price") && <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(x.price)}</td>}
                        {!hiddenTreatCols.has("facility") && (
                          <td className="py-2.5 pr-4 text-zinc-500">
                            {x.facility ? (facsAll.find((f) => f.name === x.facility)?.facility_name ?? x.facility) : "—"}
                          </td>
                        )}
                        {!hiddenTreatCols.has("status") && (
                          <td className="py-2.5 pr-4">
                            {x.disabled
                              ? <span className="font-medium text-amber-700">{t("Disabled")}</span>
                              : <span className="text-zinc-500">{t("Active")}</span>}
                          </td>
                        )}
                        <td className="py-2.5 pr-4 text-right">
                          <Button variant="ghost" onClick={() => setTreatSheet(x)}>
                            <Pencil className="size-4" aria-hidden />{t("Edit")}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
            )}
            {pager(treatPage, setTreatPage, filteredTreatments.length)}
          </CardContent>
        </Card>
      </>)}
      {tab === "desk" && <>
      <Card>
        <CardContent className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3">
          <span className="text-sm">
            <span className="text-zinc-400">{t("Booked today")} </span>
            <span className="font-semibold tabular-nums">{bkToday.booked}</span>
          </span>
          <span className="text-sm">
            <span className="text-zinc-400">{t("Arrived")} </span>
            <span className="font-semibold tabular-nums">{bkToday.arrived}</span>
          </span>
          <span className="text-sm">
            <span className="text-zinc-400">{t("In progress")} </span>
            <span className="font-semibold tabular-nums">{bkToday.inprogress}</span>
          </span>
          <span className="text-sm">
            <span className="text-zinc-400">{t("Completed")} </span>
            <span className="font-semibold tabular-nums">{bkToday.completed}</span>
          </span>
          <span className="text-sm">
            <span className="text-zinc-400">{t("Cancelled / no-show")} </span>
            <span className="font-semibold tabular-nums">{bkToday.closed}</span>
          </span>
          <span className="text-sm">
            <span className="text-zinc-400">{t("Inside now")} </span>
            <span className="font-semibold tabular-nums">{desk?.visits?.length ?? 0}</span>
          </span>
          <span className="ms-auto flex flex-wrap gap-2">
            <Button variant="outline" size="sm"
              onClick={() => { setBkStartMode("appointment"); setBkWizardKey((k) => k + 1); setTab("bookings") }}>
              <CalendarCheck className="size-4" aria-hidden />{t("New appointment")}
            </Button>
            <Button variant="outline" size="sm"
              onClick={() => { setBkStartMode("session"); setBkWizardKey((k) => k + 1); setTab("bookings") }}>
              <Ticket className="size-4" aria-hidden />{t("Book session")}
            </Button>
            <Button variant="outline" size="sm"
              onClick={() => scanRef.current?.focus()}>
              <LogIn className="size-4" aria-hidden />{t("Walk-in access")}
            </Button>
            {admin && (
              <Button variant="outline" size="sm" onClick={() => setTab("facilities")}>
                <BedDouble className="size-4" aria-hidden />{t("Manage facilities")}
              </Button>
            )}
          </span>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex items-center gap-1.5 text-sm font-medium">
              <QrCode className="size-4" aria-hidden />{t("Have a pass? Scan it below")}
            </span>
            <div className="min-w-44 flex-1">
              <Input ref={scanRef} density="md" value={scan} placeholder={t("Scan a pass (or type its code) and press Enter")}
                aria-label={t("Scan a pass")}
                onChange={(e) => setScan(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return
                  void doScan(scan)
                }}/>
            </div>
          </div>
          <StepFlow
            steps={wizSteps}
            current={flow.current}
            onSelect={(k) => { if (wizSteps.findIndex((s) => s.key === k) < flow.index) flow.goTo(k) }}
            start={(
              <Button variant="ghost" onClick={resetWizard}>
                <X className="size-4" aria-hidden />{t("Cancel")}
              </Button>
            )}
            error={wizError || undefined}
            busy={wizBusy}
            onBack={!flow.isFirst && flow.current !== "done" ? flow.back : undefined}
            onContinue={wizOnContinue}
            continueLabel={wizContinueLabel}
            continueDisabled={wizContinueDisabled}
            disabledReason={wizDisabledReason}
          >
            {flow.current === "facility" && (
              <div className="grid gap-2 sm:grid-cols-2">
                {(desk?.facilities ?? []).filter((f) => f.status === "Open" && f.booking_mode !== "Appointment").map((f) => {
                  const Icon = CATEGORY_ICON[f.category] ?? MapPin
                  return (
                  <button type="button" key={f.name} disabled={f.inside >= f.capacity || f.open_now === false}
                    onClick={() => setFacility(f.name)}
                    className={cn(
                      "rounded-xl border px-3 py-2 text-start transition-colors",
                      f.inside >= f.capacity || f.open_now === false
                        ? "cursor-not-allowed border-zinc-200 bg-white text-zinc-400 opacity-60"
                        : facility === f.name
                          ? "border-brand-600 bg-brand-50 text-brand-800"
                          : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                    )}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                        <Icon className="size-3.5" aria-hidden />
                      </span>
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium text-zinc-900">{f.facility_name}</span>
                        <span className="block truncate text-xs text-zinc-500">
                          {f.category} · {f.inside}/{f.capacity} · {t(f.access)}
                          {f.price ? ` · ${fmtMoney(f.price)} + ${t("GST")}` : ""}
                          {f.inside >= f.capacity ? ` · ${t("Full")}` : f.status !== "Open"
                            ? ` · ${t(f.status)}`
                            : f.open_now != null
                              ? ` · ${f.open_now ? t("Open now") : t("Closed now")}`
                              : ""}
                        </span>
                      </span>
                    </span>
                  </button>
                  )
                })}
                {(desk?.facilities ?? []).filter((f) => f.status === "Open" && f.booking_mode !== "Appointment").length === 0 && (
                  <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
                )}
              </div>
            )}
            {flow.current === "person" && (
              <div className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Who is coming in?")}>
                  <button type="button" role="radio" aria-checked={personKind === "guest"}
                    onClick={() => { setPersonKind("guest"); setWho(""); setWizQuery("") }}
                    className={cn(
                      "rounded-xl border px-3 py-2 text-start transition-colors",
                      personKind === "guest"
                        ? "border-brand-600 bg-brand-50 text-brand-800"
                        : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                    )}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                        <BedDouble className="size-3.5" aria-hidden />
                      </span>
                      <span className="truncate text-sm font-medium">{t("Hotel guest")}</span>
                    </span>
                  </button>
                  <button type="button" role="radio" aria-checked={personKind === "customer"}
                    onClick={() => { setPersonKind("customer"); setWho(""); setWizQuery("") }}
                    className={cn(
                      "rounded-xl border px-3 py-2 text-start transition-colors",
                      personKind === "customer"
                        ? "border-brand-600 bg-brand-50 text-brand-800"
                        : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                    )}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                        <Users className="size-3.5" aria-hidden />
                      </span>
                      <span className="truncate text-sm font-medium">{t("Outside customer")}</span>
                    </span>
                  </button>
                </div>
                {personKind === "guest" ? (
                  <div className="space-y-2">
                    <SearchInput density="md" className="w-full"
                      value={wizQuery}
                      placeholder={t("Guest, room or reference")}
                      onChange={(e) => {
                        setWizQuery(e.target.value)
                        const needle = e.target.value.trim().toLowerCase()
                        if (who.startsWith("res:") && !stays.some(
                          (s) => `res:${s.name}` === who && `${s.guest_name} ${s.phone ?? ""} ${s.room ?? ""} ${s.name}`.toLowerCase().includes(needle))) {
                          setWho("")
                        }
                      }}
                    />
                    <Select density="md" value={who} onChange={(e) => setWho(e.target.value)}>
                      <option value="">{t("Who is coming in?")}</option>
                      {wizFilteredStays.map((s) => (
                        <option key={s.name} value={`res:${s.name}`}>{stayLabel(s)}</option>
                      ))}
                    </Select>
                    {wizStay && (
                      <p className="text-xs text-zinc-500">
                        {wizStay.phone ? `${t("Phone")} ${wizStay.phone}` : t("No phone on profile")} · {t("Room")} {wizStay.room || "-"} · {wizStay.check_in_date} → {wizStay.check_out_date} ({wizStayNights} {t("nights")}) · {wizStay.adults} {t("adults")}{wizStay.children ? ` · ${wizStay.children} ${t("children")}` : ""}
                      </p>
                    )}
                    {wizInsideVisit && wizInsideCount >= Math.max(wizPartySize, 1) && (
                      <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                        <TriangleAlert className="size-4 shrink-0" aria-hidden />
                        {t("Already inside {facility}. Check them out first.", { facility: wizInsideVisit.facility_name })}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <SearchInput density="md" className="w-full"
                      value={wizQuery}
                      placeholder={t("Name or phone…")}
                      onChange={(e) => {
                        setWizQuery(e.target.value)
                        const needle = e.target.value.trim().toLowerCase()
                        if (who.startsWith("cus:") && !(desk?.customers ?? []).some(
                          (c) => `cus:${c.name}` === who && `${c.full_name} ${c.phone ?? ""}`.toLowerCase().includes(needle))) {
                          setWho("")
                        }
                      }}
                    />
                    <Select density="md" value={who} onChange={(e) => setWho(e.target.value)}>
                      <option value="">{t("Who is coming in?")}</option>
                      {wizFilteredCustomers.map((c) => (
                        <option key={c.name} value={`cus:${c.name}`}>{customerLabel(c)}{memberIds.has(c.name) ? ` · ${t("member")}` : ""}</option>
                      ))}
                    </Select>
                    {wizCustName && (
                      <p className="text-xs text-zinc-500">
                        {t("Phone")} {wizCustName.phone || "-"}{wizCustName.id_number ? ` · ${wizCustName.id_type ? `${t(wizCustName.id_type)} ` : ""}${wizCustName.id_number}` : ""} · {wizCovering ? `${t("Covered by")} ${wizCovering.plan_name}` : t("No active membership — will pay per visit")}
                      </p>
                    )}
                    {wizInsideVisit && (
                      <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                        <TriangleAlert className="size-4 shrink-0" aria-hidden />
                        {t("Already inside {facility}. Check them out first.", { facility: wizInsideVisit.facility_name })}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => setCustomerSheet("new")}>
                        <Plus className="size-4" aria-hidden />{t("Add customer")}
                      </Button>
                      <span className="text-xs text-zinc-500">
                        {t("New here? Add the customer first — name and phone are required.")}
                      </span>
                    </div>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{t("How many people?")}</span>
                  <Button variant="outline" size="sm" disabled={passesNow <= 1}
                    onClick={() => setPasses((p) => Math.max(1, p - 1))}
                    aria-label={t("Fewer passes")}>
                    <Minus className="size-4" aria-hidden />
                  </Button>
                  <span className="min-w-8 text-center font-semibold tabular-nums">{passesNow}</span>
                  <Button variant="outline" size="sm" disabled={passesNow >= wizPassMax}
                    onClick={() => setPasses((p) => Math.min(p + 1, Math.max(wizPassMax, 1)))}
                    aria-label={t("More passes")}>
                    <Plus className="size-4" aria-hidden />
                  </Button>
                  <span className="text-xs text-zinc-500">
                    {personKind === "guest"
                      ? `${wizPartySize} ${t("people on this booking")} · ${wizInsideCount} ${t("already inside")}`
                      : wizCovering
                        ? `${t("Covered by")} ${wizCovering.plan_name}`
                        : `${fmtMoney(wizFac?.price ?? 0)} ${t("per person")}`}
                  </span>
                </div>
              </div>
            )}
            {flow.current === "payment" && wizFac && (
              <div className="space-y-3">
                <div className="overflow-x-auto rounded-xl border border-zinc-200">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-zinc-200 bg-zinc-50 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                        <th className="px-3 py-2 whitespace-nowrap">{t("Facility")}</th>
                        <th className="px-3 py-2 whitespace-nowrap">{t("Person")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("Passes")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("Charge")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("GST")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("Total")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td className="px-3 py-2.5 font-medium whitespace-nowrap">{wizFac.facility_name}</td>
                        <td className="px-3 py-2.5">
                          {guest ? (wizGuestName || who.slice(4)) : (wizCustName ? customerLabel(wizCustName) : "")}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{passesNow}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {wizCovering
                            ? `${t("Covered by")} ${wizCovering.plan_name}`
                            : wizFree ? t("Free — complimentary") : fmtMoney(wizNet)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">{wizGstAmt ? fmtMoney(wizGstAmt) : "-"}</td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap">{wizFree ? "-" : fmtMoney(wizTotalAmt)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                {guest && (
                  <div className="space-y-3">
                    {wizFac.access === "Complimentary" ? (
                      <p className="text-sm text-zinc-600">{t("Free for guests at this facility.")}</p>
                    ) : wizFac.access === "Paid" ? (
                      <>
                        <label className="flex items-center gap-2 text-sm text-zinc-400">
                          <input type="checkbox" checked={false} disabled />
                          {t("Complimentary")}
                        </label>
                        <p className="text-xs text-zinc-500">{t("Paid facility — complimentary is not available.")}</p>
                      </>
                    ) : (
                      <label className="flex items-center gap-2 text-sm text-zinc-700">
                        <input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} />
                        {t("Complimentary")}
                      </label>
                    )}
                    {!wizCompEff && !!wizFac.price && (
                      <>
                        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("How does the guest pay?")}>
                          <button type="button" role="radio" aria-checked={!collect}
                            onClick={() => setCollect(false)}
                            className={cn(
                              "rounded-xl border px-3 py-2 text-start transition-colors",
                              !collect
                                ? "border-brand-600 bg-brand-50 text-brand-800"
                                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                            )}>
                            <span className="block text-sm font-medium">{t("Charge to folio")}</span>
                            <span className="block text-xs text-zinc-500">{fmtMoney(wizFac.price * passesNow + wizTaxOn(wizFac.price * passesNow))}</span>
                          </button>
                          <button type="button" role="radio" aria-checked={collect}
                            onClick={() => setCollect(true)}
                            className={cn(
                              "rounded-xl border px-3 py-2 text-start transition-colors",
                              collect
                                ? "border-brand-600 bg-brand-50 text-brand-800"
                                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                            )}>
                            <span className="block text-sm font-medium">{t("Collect payment now")}</span>
                            <span className="block text-xs text-zinc-500">{t("paid now by")} {t(mode)}</span>
                          </button>
                        </div>
                        {collect && (
                          <div className="space-y-3">
                            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("How much is collected now?")}>
                              <button type="button" role="radio" aria-checked={guestPayKind === "full"}
                                onClick={() => setGuestPayKind("full")}
                                className={cn(
                                  "rounded-xl border px-3 py-2 text-start transition-colors",
                                  guestPayKind === "full"
                                    ? "border-brand-600 bg-brand-50 text-brand-800"
                                    : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                                )}>
                                <span className="block text-sm font-medium">{t("Full payment")}</span>
                                <span className="block text-xs text-zinc-500">{fmtMoney(wizFac.price * passesNow + wizTaxOn(wizFac.price * passesNow))}</span>
                              </button>
                              <button type="button" role="radio" aria-checked={guestPayKind === "partial"}
                                onClick={() => setGuestPayKind("partial")}
                                className={cn(
                                  "rounded-xl border px-3 py-2 text-start transition-colors",
                                  guestPayKind === "partial"
                                    ? "border-brand-600 bg-brand-50 text-brand-800"
                                    : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                                )}>
                                <span className="block text-sm font-medium">{t("Partial payment")}</span>
                                <span className="block text-xs text-zinc-500">{t("Rest added to folio")}</span>
                              </button>
                            </div>
                            {guestPayKind === "partial" && (
                              <>
                                <Field label={t("Cash received now (incl. GST)")}>
                                  <Input density="md" type="number" min={0} step="0.01" inputMode="decimal"
                                    value={collectAmt} onChange={(e) => setCollectAmt(e.target.value)}
                                    placeholder={String(Math.round(wizFac.price * passesNow * (1 + wizTaxRate / 100) * 100) / 100)} />
                                </Field>
                                <p className="text-sm text-zinc-600">
                                  {t("{collected} now · {remaining} added to the folio", { collected: fmtMoney(Number(collectAmt) || 0), remaining: fmtMoney(Math.max(wizFac.price * passesNow + wizTaxOn(wizFac.price * passesNow) - (Number(collectAmt) || 0), 0)) })}
                                </p>
                              </>
                            )}
                            {payExtras}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                )}
                {!guest && wizCovering && (
                  <p className="text-xs text-zinc-500">
                    {t("Memberships cover facility entry. Treatments are paid separately.")}
                  </p>
                )}
                {!guest && !wizCovering && (
                  <div className="space-y-3">
                    <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Pay now or sell a membership?")}>
                      <button type="button" role="radio" aria-checked={payChoice === "walkin"}
                        onClick={() => setPayChoice("walkin")}
                        className={cn(
                          "rounded-xl border px-3 py-2 text-start transition-colors",
                          payChoice === "walkin"
                            ? "border-brand-600 bg-brand-50 text-brand-800"
                            : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                        )}>
                        <span className="block text-sm font-medium">{t("Pay for this visit")}</span>
                        <span className="block text-xs text-zinc-500">{fmtMoney(wizFac.price * passesNow + wizTaxOn(wizFac.price * passesNow))}</span>
                      </button>
                      <button type="button" role="radio" aria-checked={payChoice === "sell"}
                        onClick={() => setPayChoice("sell")}
                        className={cn(
                          "rounded-xl border px-3 py-2 text-start transition-colors",
                          payChoice === "sell"
                            ? "border-brand-600 bg-brand-50 text-brand-800"
                            : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                        )}>
                        <span className="block text-sm font-medium">{t("Sell a membership first")}</span>
                        <span className="block text-xs text-zinc-500">{t("Plan paid now, entry covered")}</span>
                      </button>
                    </div>
                    {payChoice === "sell" && (
                      <div className="space-y-2">
                        <Select density="md" value={sellPlan} onChange={(e) => setSellPlan(e.target.value)}>
                          <option value="">{t("Plan")}</option>
                          {(desk?.plans ?? []).filter((pl) => !pl.disabled).map((pl) => (
                            <option key={pl.name} value={pl.name}>{pl.plan_name} · {pl.period} · {fmtMoney(pl.price)}</option>
                          ))}
                        </Select>
                        {wizSellPlanObj && (
                          <p className="text-sm text-zinc-600">
                            {fmtMoney(wizSellPlanObj.price)} · {t(wizSellPlanObj.period)} · {wizSellPlanObj.visit_limit ? `${wizSellPlanObj.visit_limit} ${t("visits")}` : t("Unlimited")}
                            {wizSellPlanObj.facilities?.length
                              ? ` · ${wizSellPlanObj.facilities.map((fname) => (desk?.facilities ?? []).find((x) => x.name === fname)?.facility_name ?? fname).join(", ")}`
                              : ` · ${t("Every facility")}`}
                          </p>
                        )}
                        {wizSellBlockers[0]?.reason === "covering" && (
                          <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                            <TriangleAlert className="size-4 shrink-0" aria-hidden />
                            {t("Already covered by {plan} until {date}.", { plan: wizSellBlockers[0].m.plan_name, date: wizSellBlockers[0].m.ends_on })}
                          </p>
                        )}
                        {wizSellPlanObj?.visit_limit && passesNow > wizSellPlanObj.visit_limit && (
                          <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                            <TriangleAlert className="size-4 shrink-0" aria-hidden />
                            {t("{plan} covers {limit} visits. Reduce the passes or choose another plan.", { plan: wizSellPlanObj.plan_name, limit: wizSellPlanObj.visit_limit })}
                          </p>
                        )}
                        {wizSellBlockers[0]?.reason === "exhausted" && (
                          <p className="flex items-center gap-1.5 text-xs font-medium text-amber-700">
                            <TriangleAlert className="size-4 shrink-0" aria-hidden />
                            {t("{plan} has no visits left. Cancel it (no refund) before selling another long pack for this service.", { plan: wizSellBlockers[0].m.plan_name })}
                          </p>
                        )}
                      </div>
                    )}
                    {payExtras}
                  </div>
                )}
              </div>
            )}
            {flow.current === "done" && result && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-base font-semibold">
                  <CheckCircle2 className="size-5 text-emerald-600" aria-hidden />
                  {t("Checked in")}
                </div>
                <div className="space-y-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-sm">
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    <span>
                      <span className="text-zinc-400">{t("Person")} </span>
                      <span className="font-medium">{result.who}</span>
                    </span>
                    <span>
                      <span className="text-zinc-400">{t("Facility")} </span>
                      <span className="font-medium">{result.facility}</span>
                    </span>
                    {(result.passes ?? 1) > 1 && (
                      <span>
                        <span className="text-zinc-400">{t("Passes")} </span>
                        <span className="font-medium tabular-nums">{result.passes}</span>
                      </span>
                    )}
                  </div>
                  <p>
                    <span className="text-zinc-400">{t("Charge")} </span>
                    <span className="font-medium">{result.outcome}</span>
                  </p>
                </div>
                {result.receipt && (
                  <Button variant="outline" onClick={() => navigate(`/recreation/receipt/${encodeURIComponent(result.receipt!)}`)}>
                    <Printer className="size-4" aria-hidden />{t("Receipt")}
                  </Button>
                )}
              </div>
            )}
          </StepFlow>
        </CardContent>
      </Card>
      {(desk?.visits?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{`${t("Inside now")} (${desk!.visits.length})`}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {insideGroups.map((g) => (
                <li key={g.key} className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{g.who}{g.visits.length > 1 ? ` ×${g.visits.length}` : ""}</div>
                    <div className="truncate text-zinc-500">
                      {g.facility_name} · {g.payment_mode}{g.amount ? ` · ${fmtMoney(g.amount)}` : ""}
                      {g.stale && <span className="font-medium text-amber-700"> · {t("Still open")}</span>}
                    </div>
                  </div>
                  {g.visits.length > 1 ? (
                    <Button variant="outline" size="sm" className="shrink-0" disabled={busy}
                      onClick={() => act(async () => {
                        for (const gv of g.visits) {
                          await call("pms_master.recreation.check_out", { visit: gv.name })
                        }
                      })}>
                      <LogOut className="size-4" aria-hidden />
                      {t("Check out all")}
                    </Button>
                  ) : (
                    <Button variant="outline" size="sm" className="shrink-0" disabled={busy}
                      onClick={() => act(() => call("pms_master.recreation.check_out", { visit: g.visits[0].name }))}>
                      <LogOut className="size-4" aria-hidden />
                      {t("Check out")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      </>}
      {resSheet && (
        <ResourceSheet
          key={resSheet === "new" ? "new" : resSheet.name}
          resource={resSheet === "new" ? null : resSheet}
          property={property}
          facilities={facsAll.filter((f) => f.status === "Open")}
          onClose={() => setResSheet(null)}
          onSaved={() => { setResSheet(null); load() }}
        />
      )}
      {therSheet && (
        <TherapistSheet
          key={therSheet === "new" ? "new" : therSheet.name}
          therapist={therSheet === "new" ? null : therSheet}
          property={property}
          treatments={spaAll.treatments}
          onClose={() => setTherSheet(null)}
          onSaved={() => { setTherSheet(null); load() }}
        />
      )}
      {treatSheet && (
        <TreatmentSheet
          key={treatSheet === "new" ? "new" : treatSheet.name}
          treatment={treatSheet === "new" ? null : treatSheet}
          property={property}
          facilities={facsAll.filter((f) => f.status === "Open")}
          defaultFacility=""
          onClose={() => setTreatSheet(null)}
          onSaved={() => { setTreatSheet(null); load() }}
        />
      )}
      {facSheet && (
        <FacilitySheet
          key={facSheet === "new" ? "new" : facSheet.name}
          facility={facSheet === "new" ? null : facSheet}
          property={property}
          onClose={() => setFacSheet(null)}
          onSaved={() => { setFacSheet(null); load() }}
        />
      )}
      {planSheet && (
        <PlanSheet
          key={planSheet === "new" ? "new" : planSheet.name}
          plan={planSheet === "new" ? null : planSheet}
          property={property}
          treatments={spaAll.treatments}
          facilities={desk?.facilities ?? []}
          onClose={() => setPlanSheet(null)}
          onSaved={() => { setPlanSheet(null); load() }}
        />
      )}
      {customerSheet && (
        <CustomerSheet
          key={customerSheet === "new" ? "new" : customerSheet.name}
          customer={customerSheet === "new" ? null : customerSheet}
          property={property}
          onClose={() => setCustomerSheet(null)}
          onSaved={(savedName) => {
            const wasNew = customerSheet === "new"
            setCustomerSheet(null)
            load()
            if (wasNew) setCustomer(savedName)
          }}
        />
      )}
      </div>
    </>
  )
}

interface Booking {
  name: string; facility: string; facility_name: string; treatment: string | null; therapist: string | null
  starts_at: string; ends_at: string; who: string; status: string; price: number
  reservation: string | null; customer: string | null; visit?: string | null; resource?: string | null
  paid?: number; payment_mode?: string | null; tax_amount?: number; refunded?: number
  collected_amount?: number; visit_status?: string | null; phone?: string | null; room?: string | null
  service_started_at?: string | null; service_completed_at?: string | null
}
interface Spa {
  treatments: { name: string; treatment_name: string; duration: number; price: number; facility: string | null; disabled: number; category?: string | null; description?: string | null; therapist_required?: number; prep_minutes?: number; cleanup_minutes?: number; max_people?: number; allow_outside?: number; guest_complimentary?: number }[]
  therapists: { name: string; therapist_name: string; disabled: number; opens?: string | null; closes?: string | null; treatments?: string[]; working_days?: string | null; breaks?: string | null; phone?: string | null; email?: string | null; default_facility?: string | null; commission_percent?: number; leave?: { leave_from: string; leave_to: string; reason?: string | null }[] }[]
  resources?: { name: string; resource_name: string; facility: string | null; category?: string | null; capacity: number; disabled: number }[]
}
interface Slot { starts_at: string; ends_at: string; free: number }

/** Spa treatments (a therapist in a treatment room) and pool / court
 *  sessions. The server refuses a double booking. */
function Bookings({ property, facilities, stays, customers, memberships, onError, servicesRate, onAddCustomer, startMode, plans }: {
  property: string
  facilities: Facility[]
  stays: Stay[]
  customers: Customer[]
  memberships: ActiveMembership[]
  onError: (e: string) => void
  servicesRate?: number
  onAddCustomer?: () => void
  startMode?: "appointment" | "session"
  plans?: Plan[]
}) {
  const { t } = useT()
  const navigate = useNavigate()
  const [day, setDay] = useState(() => todayPlus(0))
  const [rows, setRows] = useState<Booking[]>([])
  const [spa, setSpa] = useState<Spa>({ treatments: [], therapists: [], resources: [] })
  const [facility, setFacility] = useState("")
  const [treatment, setTreatment] = useState("")
  const [therapist, setTherapist] = useState("")
  const [time, setTime] = useState("10:00")
  const [who, setWho] = useState("")
  const [whoQuery, setWhoQuery] = useState("")
  const [slots, setSlots] = useState<Slot[]>([])
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null)
  const [editing, setEditing] = useState<string | null>(null)
  const [bookPeople, setBookPeople] = useState(1)
  const [bkCollect, setBkCollect] = useState(false)
  const [bkComp, setBkComp] = useState(false)
  const [bkMode, setBkMode] = useState("Cash")
  const [bkNetwork, setBkNetwork] = useState("")
  const [bkLast4, setBkLast4] = useState("")
  const [bkReference, setBkReference] = useState("")
  const [bkPersonKind, setBkPersonKind] = useState<"guest" | "customer">("guest")
  const [bkBookingMode, setBkBookingMode] = useState<"appointment" | "session">(startMode ?? "appointment")
  const [bkPayKind, setBkPayKind] = useState<"full" | "partial">("full")
  const [bkResource, setBkResource] = useState("")
  const [bkUsePackage, setBkUsePackage] = useState(true)
  const [bkViewMode, setBkViewMode] = useState<"list" | "day" | "week" | "therapist" | "resource">("list")
  const [weekRows, setWeekRows] = useState<Booking[]>([])
  const [bkCollectAmt, setBkCollectAmt] = useState("")
  const [bkQuery, setBkQuery] = useState("")
  const [bkStatusF, setBkStatusF] = useState("")
  const [bkFacF, setBkFacF] = useState("")
  const [bkTypeF, setBkTypeF] = useState("")
  const [hiddenBkCols, setHiddenBkCols] = useState<Set<string>>(() => loadColSet(BOOKING_COLS_KEY))
  const [bkColsOpen, setBkColsOpen] = useState(false)
  const [bkBusy, setBkBusy] = useState(false)
  const [bkError, setBkError] = useState("")
  const [bkResult, setBkResult] = useState<{ who: string; facility: string; when: string; outcome: string; edited?: boolean; receipt?: string | null } | null>(null)
  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const [bkView, setBkView] = useState<Booking | null>(null)
  const [bkDrag, setBkDrag] = useState<string | null>(null)
  const [bkDropCol, setBkDropCol] = useState<string | null>(null)
  const [refundTarget, setRefundTarget] = useState<Booking | null>(null)
  const [refundMode, setRefundMode] = useState("Cash")
  const [refundNetwork, setRefundNetwork] = useState("")
  const [refundLast4, setRefundLast4] = useState("")
  const [refundReference, setRefundReference] = useState("")
  const [refundBusy, setRefundBusy] = useState(false)
  const formRef = useRef<HTMLDivElement>(null)
  const refundRef = useRef<HTMLDivElement>(null)
  const fac = facilities.find((f) => f.name === facility)
  const openFacilities = facilities.filter((f) => f.status === "Open")
  const memberIds = new Set(memberships
    .filter((m) => m.status === "Active" && m.starts_on <= todayPlus(0) && m.ends_on >= todayPlus(0))
    .map((m) => m.customer))
  const bkGuest = who.startsWith("res:")
  const bkStay = stays.find((s) => s.name === who.slice(4))
  const bkCust = customers.find((c) => c.name === who.slice(4))
  const bkWhoName = bkGuest ? (bkStay?.guest_name ?? "") : (bkCust ? customerLabel(bkCust) : "")
  const bkTreatObj = spa.treatments.find((x) => x.name === treatment)
  const bkTherObj = spa.therapists.find((x) => x.name === therapist)
  // appointments book treatments in facilities that offer them (mode
  // Appointment/Hybrid); sessions book timed facilities (Timed Session/
  // Hybrid). Unlinked treatments keep appointment facilities bookable.
  const bkModeOf = (f: Facility) => f.booking_mode || "Hybrid"
  const bkApptFacilities = (() => {
    const elig = openFacilities.filter((f) => bkModeOf(f) !== "Timed Session" && bkModeOf(f) !== "Walk-in Access"
      && spa.treatments.some((x) => !x.disabled && x.facility === f.name))
    return elig.length ? elig
      : spa.treatments.some((x) => !x.disabled && !x.facility)
        ? openFacilities.filter((f) => bkModeOf(f) !== "Timed Session" && bkModeOf(f) !== "Walk-in Access")
        : elig
  })()
  const bkFacilities = bkBookingMode === "session"
    ? openFacilities.filter((f) => bkModeOf(f) !== "Appointment" && bkModeOf(f) !== "Walk-in Access")
    : bkApptFacilities
  const bkTreatments = facility
    ? spa.treatments.filter((x) => !x.disabled && (x.facility === facility || !x.facility))
    : []
  const bkAnyMapped = spa.therapists.some((x) => (x.treatments?.length ?? 0) > 0)
  const bkTherapists = spa.therapists.filter((x) => !x.disabled
    && (!treatment || !bkAnyMapped || (x.treatments ?? []).includes(treatment)))
  const bkResourcesAtFac = (spa.resources ?? []).filter((r) => !r.disabled && r.facility === facility)
  const bkPackageCover = !bkGuest && bkBookingMode === "appointment" && !!treatment && !!bkCust
    && memberships.some((m) => m.customer === bkCust.name && m.status === "Active" && m.paid
      && m.starts_on <= todayPlus(0) && m.ends_on >= todayPlus(0)
      && !(m.frozen_until && m.frozen_until >= todayPlus(0))
      && (m.treatments ?? []).includes(treatment)
      && (!bkTreatObj?.facility || !(m.facilities?.length) || m.facilities.includes(bkTreatObj.facility))
      && (!m.visit_limit || m.visits_used < m.visit_limit))
  const bkUsePackageEff = bkPackageCover && bkUsePackage
  const bkBasePrice = bkTreatObj ? bkTreatObj.price : (fac?.price ?? 0)
  const bkDiscountPct = !bkGuest && bkCust && treatment
    ? Math.max(0, ...memberships
        .filter((m) => m.customer === bkCust.name && m.status === "Active" && m.paid
          && m.starts_on <= todayPlus(0) && m.ends_on >= todayPlus(0)
          && !(m.frozen_until && m.frozen_until >= todayPlus(0)))
        .map((m) => plans?.find((pl) => pl.name === m.plan)?.treatment_discount_percent ?? 0))
    : 0
  const bkPrice = bkDiscountPct ? Math.round(bkBasePrice * (1 - bkDiscountPct / 100) * 100) / 100 : bkBasePrice
  const bkNet = bkPrice * bookPeople
  const bkRate = servicesRate ?? 0
  const bkTax = Math.round(bkNet * bkRate) / 100
  const bkGross = bkNet + bkTax
  const bkFree = !!fac && ((fac.access === "Complimentary" && !treatment) || bkPrice === 0
    || (bkGuest && bkComp && fac.access === "Both"))
  const bkCollectEff = !editing && !bkFree && !bkUsePackageEff && (!bkGuest || bkCollect)
  const editingPaid = editing ? !!rows.find((r) => r.name === editing)?.paid : false
  const bkCardSuffix = isCard(bkMode) && bkNetwork
    ? ` · ${bkNetwork}${bkLast4 ? ` ····${bkLast4}` : ""}` : ""
  const bkMinutes = bkTreatObj ? bkTreatObj.duration * (therapist ? bookPeople : 1) : (fac?.slot_minutes ?? 0)
  const bkStartStr = slots.length ? selectedSlot : `${day} ${time}:00`
  const bkEndStr = (() => {
    if (!bkStartStr || !bkMinutes) return ""
    const d = new Date(bkStartStr.replace(" ", "T"))
    d.setMinutes(d.getMinutes() + bkMinutes)
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
  })()
  const bkShown = BOOKING_COLUMNS.filter((c) => !hiddenBkCols.has(c.id))
  const bkFiltered = rows.filter((b) => {
    const q = bkQuery.trim().toLowerCase()
    const hay = `${b.name} ${b.who} ${b.phone ?? ""} ${b.room ?? ""} ${b.facility_name} ${spa.treatments.find((x) => x.name === b.treatment)?.treatment_name ?? ""} ${spa.therapists.find((x) => x.name === b.therapist)?.therapist_name ?? ""}`.toLowerCase()
    return (!q || hay.includes(q)) && (!bkStatusF || b.status === bkStatusF)
      && (!bkFacF || b.facility === bkFacF)
      && (!bkTypeF || (bkTypeF === "appointment" ? !!b.treatment
        : bkTypeF === "session" ? !b.treatment
        : bkTypeF === "guest" ? !!b.reservation : !b.reservation))
  })
  const bkGroupKey = (b: Booking) =>
    `${b.starts_at}|${b.who}|${b.facility}|${b.treatment ?? ""}|${b.therapist ?? ""}`
  const bkGroupCounts = new Map<string, number>()
  for (const b of rows) bkGroupCounts.set(bkGroupKey(b), (bkGroupCounts.get(bkGroupKey(b)) ?? 0) + 1)
  function exportBookings() {
    downloadCsv(
      `bookings-${day}`,
      bkShown.map((c) => t(c.label)),
      bkFiltered.map((b) => bkShown.map((col) =>
        (col.id === "no" ? b.name
          : col.id === "people" ? (bkGroupCounts.get(bkGroupKey(b)) ?? 1)
          : col.id === "time" ? `${b.starts_at.slice(11, 16)}-${b.ends_at.slice(11, 16)}`
          : col.id === "person" ? b.who
          : col.id === "facility" ? b.facility_name
          : col.id === "treatment" ? (spa.treatments.find((x) => x.name === b.treatment)?.treatment_name ?? "")
          : col.id === "therapist" ? (spa.therapists.find((x) => x.name === b.therapist)?.therapist_name ?? "")
          : col.id === "price" ? b.price
          : col.id === "gst" ? (b.tax_amount ?? 0)
          : t(b.status)) as string | number | null)),
    )
  }

  const load = useCallback(() => {
    call<Booking[]>("pms_master.recreation.bookings", { property, day }).then(setRows).catch((e) => onError(serverError(e)))
    call<Spa>("pms_master.recreation.spa_setup", { property }).then(setSpa).catch(() => {})
    if (facility && fac?.slot_minutes)
      call<Slot[]>("pms_master.recreation.facility_slots", { facility, day }).then(setSlots).catch(() => setSlots([]))
    else setSlots([])
  }, [property, day, facility, fac?.slot_minutes, onError])
  useEffect(load, [load])
  useEffect(() => {
    if (!openMenu) return
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenMenu(null) }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [openMenu])
  useEffect(() => {
    if (selectedSlot && slots.length && !slots.some((s) => s.starts_at === selectedSlot)) {
      setSelectedSlot(null)
    }
  }, [slots, selectedSlot])
  useEffect(() => {
    if (bkViewMode !== "week") return
    const base = new Date(`${day}T00:00:00`)
    const monday = new Date(base)
    monday.setDate(base.getDate() - ((base.getDay() + 6) % 7))
    const days = Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday)
      d.setDate(monday.getDate() + i)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    })
    Promise.all(days.map((d) => call<Booking[]>("pms_master.recreation.bookings", { property, day: d })
      .catch(() => [] as Booking[])))
      .then((all) => setWeekRows(all.flat()))
  }, [bkViewMode, day, property])
  useEffect(() => {
    if (refundTarget) {
      refundRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
    }
  }, [refundTarget])

  async function run(fn: () => Promise<unknown>) {
    onError("")
    try {
      await fn()
      load()
    } catch (e) {
      onError(serverError(e))
    }
  }

  const whoStays = stays.filter((s) => {
    const q = whoQuery.trim().toLowerCase()
    return !q || `${s.guest_name} ${s.phone ?? ""} ${s.room ?? ""} ${s.name}`.toLowerCase().includes(q)
  })
  const whoCustomers = customers.filter((c) => {
    const q = whoQuery.trim().toLowerCase()
    return !q || `${c.full_name} ${c.phone ?? ""}`.toLowerCase().includes(q)
  })

  const bkSteps: FlowStep[] = [
    { key: "service", label: t("Service"), status: facility ? "done" : undefined },
    { key: "person", label: t("Who is coming in"), status: who ? "done" : undefined },
    { key: "datetime", label: t("Day & time") },
    { key: "payment", label: t("Payment") },
    { key: "done", label: t("Done"), hidden: !bkResult },
  ]
  const flow = useStepFlow(bkSteps)

  function resetBkWizard() {
    setEditing(null)
    setWho("")
    setWhoQuery("")
    setTreatment("")
    setTherapist("")
    setSelectedSlot(null)
    setBookPeople(1)
    setBkCollect(false)
    setBkComp(false)
    setBkPayKind("full")
    setBkCollectAmt("")
    setBkResource("")
    setBkUsePackage(true)
    setBkMode("Cash")
    setBkNetwork("")
    setBkLast4("")
    setBkReference("")
    setBkError("")
    setBkResult(null)
    flow.goTo("service")
  }

  const bkExtras = () => ({
    ...cardArgs(bkMode, bkNetwork, bkLast4),
    ...(bkReference.trim() ? { payment_reference: bkReference.trim() } : {}),
  })

  async function submitBk() {
    const startsAt = slots.length ? selectedSlot : `${day} ${time}:00`
    if (!startsAt) return
    setBkBusy(true)
    setBkError("")
    try {
      if (editing) {
        await call("pms_master.recreation.reschedule_booking", {
          booking: editing, facility, starts_at: startsAt,
          resource: bkResource || undefined,
          reservation: bkGuest ? who.slice(4) : undefined,
          customer: !bkGuest ? who.slice(4) : undefined,
          treatment: treatment || undefined, therapist: therapist || undefined,
        })
        setBkResult({
          who: bkWhoName, facility: fac?.facility_name ?? "",
          when: startsAt, outcome: t("Booking updated"), edited: true,
        })
        setEditing(null)
      } else {
        const out = await call<{ name: string; paid: number; payment_mode: string | null; gross_amount: number }>(
          "pms_master.recreation.book", {
            facility, starts_at: startsAt,
            reservation: bkGuest ? who.slice(4) : undefined,
            customer: !bkGuest ? who.slice(4) : undefined,
            treatment: treatment || undefined, therapist: therapist || undefined,
            people: bookPeople,
            resource: bkResource || undefined,
            collect: bkCollectEff ? 1 : 0,
            complimentary: bkGuest && bkComp ? 1 : 0,
            mode: bkCollectEff ? bkMode : "Cash",
            ...(bkCollectEff ? bkExtras() : {}),
            ...(bkGuest && bkCollect && bkPayKind === "partial" ? { collect_amount: Number(bkCollectAmt) || 0 } : {}),
          })
        const outcome = bkFree
          ? t("Free — complimentary")
          : out.payment_mode === "Membership"
            ? t("Covered by membership")
            : out.payment_mode === "Folio"
            ? `${fmtMoney(out.gross_amount)} ${t("(incl. GST)")} ${t("charged to the folio")}`
            : bkGuest && bkPayKind === "partial"
              ? `${fmtMoney(out.gross_amount)} ${t("(incl. GST)")} ${t("paid now by")} ${t(bkMode)}${bkCardSuffix} · ${fmtMoney(Math.max(bkGross - (Number(bkCollectAmt) || 0), 0))} ${t("(incl. GST)")} ${t("charged to the folio")}`
              : `${fmtMoney(out.gross_amount)} ${t("(incl. GST)")} ${t("paid now by")} ${t(bkMode)}${bkCardSuffix}`
        setBkResult({
          who: bkWhoName, facility: fac?.facility_name ?? "",
          when: startsAt, outcome,
          receipt: bkCollectEff ? out.name : null,
        })
      }
      setSelectedSlot(null)
      load()
      flow.goTo("done")
    } catch (e) {
      setBkError(serverError(e))
    } finally {
      setBkBusy(false)
    }
  }

  const startEdit = (b: Booking) => {
    setEditing(b.name)
    setFacility(b.facility)
    setTime(b.starts_at.slice(11, 16))
    setSelectedSlot(b.starts_at)
    setWho(b.reservation ? `res:${b.reservation}` : b.customer ? `cus:${b.customer}` : "")
    setBkPersonKind(b.reservation ? "guest" : "customer")
    setWhoQuery("")
    setTreatment(b.treatment ?? "")
    setTherapist(b.therapist ?? "")
    setBkResult(null)
    setBkError("")
    setBkBookingMode(b.treatment ? "appointment" : "session")
    setBkResource(b.resource ?? "")
    setBkUsePackage(true)
    setOpenMenu(null)
    flow.goTo("service")
    formRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  const moveBooking = (b: Booking, startsAt: string, facility: string,
    therapist: string | undefined, resource: string | undefined) =>
    run(() => call("pms_master.recreation.reschedule_booking", {
      booking: b.name, facility, starts_at: startsAt,
      reservation: b.reservation || undefined, customer: b.customer || undefined,
      treatment: b.treatment || undefined, therapist, resource,
    }))
  const handleBkDrop = (e: React.DragEvent, colKey: string, colDay?: string) => {
    e.preventDefault()
    setBkDropCol(null)
    const name = e.dataTransfer.getData("text/plain") || bkDrag
    setBkDrag(null)
    const b = rows.find((r) => r.name === name) ?? weekRows.find((r) => r.name === name)
    if (!b || b.status !== "Booked") return
    let startsAt = b.starts_at
    let facility = b.facility
    let therapist: string | undefined = b.therapist || undefined
    let resource: string | undefined = b.resource || undefined
    if (bkViewMode === "day") {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
      const mins = 360 + Math.round(((e.clientY - rect.top) / (44 / 60)) / 15) * 15
      const hh = String(Math.floor(mins / 60) % 24).padStart(2, "0")
      const mm = String(mins % 60).padStart(2, "0")
      startsAt = `${day} ${hh}:${mm}:00`
      facility = colKey
      const resFac = spa.resources?.find((r) => r.name === b.resource)?.facility
      if (b.resource && resFac && resFac !== colKey) resource = undefined
    } else if (bkViewMode === "therapist") {
      therapist = colKey === "none" ? undefined : colKey
    } else if (bkViewMode === "resource") {
      resource = colKey === "none" ? undefined : colKey
    } else if (bkViewMode === "week" && colDay) {
      startsAt = `${colDay} ${b.starts_at.slice(11, 16)}:00`
    }
    void moveBooking(b, startsAt, facility, therapist, resource)
  }
  const startRefund = (b: Booking) => {
    setRefundTarget(b)
    setRefundMode(b.payment_mode && b.payment_mode !== "Folio" ? b.payment_mode : "Cash")
    setRefundNetwork("")
    setRefundLast4("")
    setRefundReference("")
    setOpenMenu(null)
  }
  async function confirmRefund() {
    if (!refundTarget) return
    setRefundBusy(true)
    try {
      await call("pms_master.recreation.cancel_booking", {
        booking: refundTarget.name, refund: 1, mode: refundMode,
        ...(refundReference.trim() ? { payment_reference: refundReference.trim() } : {}),
        ...cardArgs(refundMode, refundNetwork, refundLast4),
      })
      setRefundTarget(null)
      load()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setRefundBusy(false)
    }
  }

  let bkContinueLabel: string | undefined
  let bkContinueDisabled = false
  let bkDisabledReason: string | undefined
  let bkOnContinue: (() => void) | undefined = flow.next
  if (flow.current === "service") {
    bkContinueDisabled = bkBookingMode === "session"
      ? !facility
      : !facility || !treatment || (!!bkTreatObj?.therapist_required && !therapist)
    bkDisabledReason = !facility
      ? t("Choose a facility to continue.")
      : bkBookingMode === "appointment" && !treatment
        ? t("Pick a treatment to continue.")
        : bkBookingMode === "appointment" && bkTreatObj?.therapist_required && !therapist
          ? t("Pick a therapist to continue.")
          : undefined
  } else if (flow.current === "person") {
    const bkOutsideBlocked = bkPersonKind === "customer" && !!treatment && bkTreatObj?.allow_outside === 0
    bkContinueDisabled = !who || bkOutsideBlocked
    bkDisabledReason = bkOutsideBlocked
      ? t("This treatment is for hotel guests only.")
      : who ? undefined : t("Choose who is coming in.")
  } else if (flow.current === "datetime") {
    bkContinueDisabled = slots.length > 0 && !selectedSlot
    bkDisabledReason = bkContinueDisabled ? t("Pick a time to continue.") : undefined
  } else if (flow.current === "payment") {
    bkContinueLabel = editing ? t("Save changes") : t("Book")
    const bkBadAmt = !editing && bkGuest && bkCollect && bkPayKind === "partial"
      && !(Number(bkCollectAmt) > 0 && Number(bkCollectAmt) <= bkGross)
    bkContinueDisabled = (!editing && bkCollectEff && !!cardProblem(bkMode, bkNetwork, bkLast4)) || bkBadAmt
    bkDisabledReason = bkBadAmt
      ? t("Enter an amount collected now, up to the full price.")
      : bkContinueDisabled ? cardProblem(bkMode, bkNetwork, bkLast4) : undefined
    bkOnContinue = () => void submitBk()
  } else if (flow.current === "done") {
    bkContinueLabel = t("Book another")
    bkOnContinue = resetBkWizard
  }

  const bkPayExtras = (
    <div className="space-y-3">
      <Select density="md" value={bkMode} onChange={(e) => setBkMode(e.target.value)}
        aria-label={t("Paid by")}>
        {payModesOfBooking.map((m) => <option key={m} value={m}>{t(m)}</option>)}
      </Select>
      {isCard(bkMode) && (
        <CardNetworkPicker size="md" network={bkNetwork} last4={bkLast4}
          onChange={(patch) => {
            if (patch.network !== undefined) setBkNetwork(patch.network)
            if (patch.last4 !== undefined) setBkLast4(patch.last4)
          }} />
      )}
      <Field label={t("Remark")}>
        <Input density="md" value={bkReference}
          onChange={(e) => setBkReference(e.target.value)}
          placeholder={bkMode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
      </Field>
    </div>
  )

  const bkDayCols: { key: string; label: string; items: Booking[] }[] = (() => {
    if (bkViewMode === "therapist") {
      const keys = [...new Set(bkFiltered.map((b) => b.therapist ?? ""))].sort()
      return keys.map((k) => ({
        key: k || "none",
        label: k ? (spa.therapists.find((x) => x.name === k)?.therapist_name ?? k) : t("No therapist"),
        items: bkFiltered.filter((b) => (b.therapist ?? "") === k),
      }))
    }
    if (bkViewMode === "resource") {
      const keys = [...new Set(bkFiltered.map((b) => b.resource ?? ""))].sort()
      return keys.map((k) => ({
        key: k || "none",
        label: k ? (spa.resources?.find((x) => x.name === k)?.resource_name ?? k) : t("No resource"),
        items: bkFiltered.filter((b) => (b.resource ?? "") === k),
      }))
    }
    return openFacilities.map((f) => ({
      key: f.name, label: f.facility_name,
      items: bkFiltered.filter((b) => b.facility === f.name),
    }))
  })()
  const bkToneBg: Record<string, string> = {
    Booked: "bg-brand-50 border-brand-200 text-brand-800",
    Arrived: "bg-emerald-50 border-emerald-200 text-emerald-800",
    "In Progress": "bg-amber-50 border-amber-200 text-amber-800",
    Completed: "bg-zinc-100 border-zinc-200 text-zinc-500",
    Cancelled: "bg-zinc-50 border-zinc-200 text-zinc-400 line-through opacity-60",
    "No Show": "bg-rose-50 border-rose-200 text-rose-700 opacity-70",
  }
  const bkWeekDays = (() => {
    const base = new Date(`${day}T00:00:00`)
    const monday = new Date(base)
    monday.setDate(base.getDate() - ((base.getDay() + 6) % 7))
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday)
      d.setDate(monday.getDate() + i)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
    })
  })()
  const bkWeekFiltered = weekRows.filter((b) => (!bkStatusF || b.status === bkStatusF)
    && (!bkFacF || b.facility === bkFacF)
    && (!bkTypeF || (bkTypeF === "appointment" ? !!b.treatment : !b.treatment)))
  const statusTone: Record<string, string> = {
    Booked: "bg-brand-50 text-brand-700",
    Arrived: "bg-emerald-50 text-emerald-700",
    "No Show": "bg-rose-50 text-rose-700",
    Cancelled: "bg-zinc-100 text-zinc-600",
    "In Progress": "bg-amber-50 text-amber-700",
    Completed: "bg-emerald-50 text-emerald-700",
  }

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-4">
          <div ref={formRef} className="scroll-mt-4">
          <StepFlow
            steps={bkSteps}
            current={flow.current}
            onSelect={(k) => { if (bkSteps.findIndex((s) => s.key === k) < flow.index) flow.goTo(k) }}
            start={(
              <Button variant="ghost" onClick={resetBkWizard}>
                <X className="size-4" aria-hidden />{editing ? t("Cancel edit") : t("Cancel")}
              </Button>
            )}
            error={bkError || undefined}
            busy={bkBusy}
            onBack={!flow.isFirst && flow.current !== "done" ? flow.back : undefined}
            onContinue={bkOnContinue}
            continueLabel={bkContinueLabel}
            continueDisabled={bkContinueDisabled}
            disabledReason={bkDisabledReason}
          >
            {flow.current === "service" && (
              <div className="space-y-3">
                {!editing && (
                  <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Booking type")}>
                    <Button variant="ghost" role="radio" aria-checked={bkBookingMode === "appointment"}
                      onClick={() => { setBkBookingMode("appointment"); setSelectedSlot(null) }}
                      className={cn(
                        "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                        bkBookingMode === "appointment"
                          ? "border-brand-600 bg-brand-50 text-brand-800"
                          : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                      )}>
                      <span className="flex min-w-0 items-center gap-2">
                        <CalendarCheck className="size-4 shrink-0" aria-hidden />
                        <span className="truncate text-sm font-medium">{t("New appointment")}</span>
                      </span>
                    </Button>
                    <Button variant="ghost" role="radio" aria-checked={bkBookingMode === "session"}
                      onClick={() => { setBkBookingMode("session"); setTreatment(""); setTherapist(""); setSelectedSlot(null); setBkResource("") }}
                      className={cn(
                        "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                        bkBookingMode === "session"
                          ? "border-brand-600 bg-brand-50 text-brand-800"
                          : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                      )}>
                      <span className="flex min-w-0 items-center gap-2">
                        <Ticket className="size-4 shrink-0" aria-hidden />
                        <span className="truncate text-sm font-medium">{t("Book session")}</span>
                      </span>
                    </Button>
                  </div>
                )}
                <div className="grid gap-2 sm:grid-cols-2">
                  {bkFacilities.map((f) => {
                    const Icon = CATEGORY_ICON[f.category] ?? MapPin
                    return (
                      <Button key={f.name} variant="ghost" onClick={() => { setFacility(f.name); setSelectedSlot(null); setTreatment(""); setTherapist(""); setBkResource("") }}
                        className={cn(
                          "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                          facility === f.name
                            ? "border-brand-600 bg-brand-50 text-brand-800"
                            : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                        )}>
                        <span className="flex w-full min-w-0 items-center gap-2">
                          <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                            <Icon className="size-3.5" aria-hidden />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium text-zinc-900">{f.facility_name}</span>
                            <span className="block truncate text-xs text-zinc-500">
                              {f.category} · {t(f.access)}
                              {f.price ? ` · ${fmtMoney(f.price)} + ${t("GST")}` : ""}
                            </span>
                          </span>
                        </span>
                      </Button>
                    )
                  })}
                  {bkFacilities.length === 0 && (
                    <p className="text-sm text-zinc-500">{t("Nothing to show.")}</p>
                  )}
                </div>
                {bkBookingMode === "appointment" && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label={t("Treatment")}>
                    <Select density="md" value={treatment} onChange={(e) => {
                      setTreatment(e.target.value)
                      setTherapist("")
                      setSelectedSlot(null)
                    }}>
                      <option value="">{t("Select")}</option>
                      {bkTreatments.map((x) => (
                        <option key={x.name} value={x.name}>{x.treatment_name} · {x.duration} min · {fmtMoney(x.price)}</option>
                      ))}
                    </Select>
                  </Field>
                  <Field label={t("Therapist")}>
                    <Select density="md" value={therapist} onChange={(e) => setTherapist(e.target.value)}>
                      <option value="">{t("No therapist")}</option>
                      {/* hours shown in each option label */}
                      {bkTherapists.map((x) => (
                        <option key={x.name} value={x.name}>
                          {x.therapist_name}{x.opens ? ` · ${x.opens.slice(0, 5)}–${(x.closes ?? "").slice(0, 5)}` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
                )}
                {bkBookingMode === "appointment" && !!treatment && bkTherapists.length === 0 && (
                  <p className="text-xs font-medium text-amber-700">
                    {t("No therapist offers this treatment yet. Add one in Facilities.")}
                  </p>
                )}
                {bkBookingMode === "session" && (
                  <p className="text-xs text-zinc-500">{t("Session booking — no treatment or therapist.")}</p>
                )}
                {bkResourcesAtFac.length > 0 && (
                  <Field label={t("Resource")} hint={t("Auto-assign picks the first free one.")}>
                    <Select density="md" value={bkResource} onChange={(e) => setBkResource(e.target.value)}>
                      <option value="">{t("Auto-assign")}</option>
                      {bkResourcesAtFac.map((r) => (
                        <option key={r.name} value={r.name}>
                          {r.resource_name}{r.category ? ` · ${r.category}` : ""}{r.capacity > 1 ? ` · ×${r.capacity}` : ""}
                        </option>
                      ))}
                    </Select>
                  </Field>
                )}
              </div>
            )}
            {flow.current === "person" && (
              <div className="space-y-3">
                <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("Who is it for?")}>
                  <Button variant="ghost" role="radio" aria-checked={bkPersonKind === "guest"}
                    onClick={() => { setBkPersonKind("guest"); setWho(""); setWhoQuery("") }}
                    className={cn(
                      "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                      bkPersonKind === "guest"
                        ? "border-brand-600 bg-brand-50 text-brand-800"
                        : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                    )}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                        <BedDouble className="size-3.5" aria-hidden />
                      </span>
                      <span className="truncate text-sm font-medium">{t("Hotel guest")}</span>
                    </span>
                  </Button>
                  <Button variant="ghost" role="radio" aria-checked={bkPersonKind === "customer"}
                    onClick={() => { setBkPersonKind("customer"); setWho(""); setWhoQuery("") }}
                    className={cn(
                      "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                      bkPersonKind === "customer"
                        ? "border-brand-600 bg-brand-50 text-brand-800"
                        : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                    )}>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="grid size-5 shrink-0 place-items-center rounded-md bg-brand-50 text-brand-700">
                        <Users className="size-3.5" aria-hidden />
                      </span>
                      <span className="truncate text-sm font-medium">{t("Outside customer")}</span>
                    </span>
                  </Button>
                </div>
                <Field label={t("Who is it for?")} required>
                  <div className="space-y-2">
                    <SearchInput density="md" className="w-full"
                      value={whoQuery}
                      placeholder={t("Name, phone or room…")}
                      onChange={(e) => {
                        setWhoQuery(e.target.value)
                        const needle = e.target.value.trim().toLowerCase()
                        if (who.startsWith("res:") && !stays.some(
                          (s) => `res:${s.name}` === who && `${s.guest_name} ${s.phone ?? ""} ${s.room ?? ""} ${s.name}`.toLowerCase().includes(needle))) {
                          setWho("")
                        }
                        if (who.startsWith("cus:") && !customers.some(
                          (c) => `cus:${c.name}` === who && `${c.full_name} ${c.phone ?? ""}`.toLowerCase().includes(needle))) {
                          setWho("")
                        }
                      }}
                    />
                    <Select density="md" value={who} onChange={(e) => setWho(e.target.value)}>
                      <option value="">{t("Who is it for?")}</option>
                      {bkPersonKind === "guest"
                        ? whoStays.map((s) => <option key={s.name} value={`res:${s.name}`}>{stayLabel(s)}</option>)
                        : whoCustomers.map((c) => <option key={c.name} value={`cus:${c.name}`}>{customerLabel(c)}{memberIds.has(c.name) ? ` · ${t("member")}` : ""}</option>)}
                    </Select>
                  </div>
                </Field>
                {bkPersonKind === "customer" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => onAddCustomer?.()}>
                      <Plus className="size-4" aria-hidden />{t("Add customer")}
                    </Button>
                    <span className="text-xs text-zinc-500">
                      {t("New here? Add the customer first — name and phone are required.")}
                    </span>
                  </div>
                )}
                {bkGuest && bkStay && (
                  <p className="text-xs text-zinc-500">
                    {bkStay.phone ? `${t("Phone")} ${bkStay.phone}` : t("No phone on profile")} · {t("Room")} {bkStay.room || "-"} · {bkStay.check_in_date} → {bkStay.check_out_date}
                  </p>
                )}
                {bkPersonKind === "customer" && bkTreatObj?.allow_outside === 0 && (
                  <p className="text-xs font-medium text-amber-700">
                    {t("This treatment is for hotel guests only.")}
                  </p>
                )}
                {!bkGuest && bkCust && (
                  <p className="text-xs text-zinc-500">
                    {t("Phone")} {bkCust.phone || "-"}{bkCust.id_number ? ` · ${bkCust.id_type ? `${t(bkCust.id_type)} ` : ""}${bkCust.id_number}` : ""}
                  </p>
                )}
                {!editing && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">{t("How many people?")}</span>
                    <Button variant="outline" size="sm" disabled={bookPeople <= 1}
                      onClick={() => setBookPeople((n) => Math.max(1, n - 1))}
                      aria-label={t("Fewer people")}>
                      <Minus className="size-4" aria-hidden />
                    </Button>
                    <span className="min-w-8 text-center font-semibold tabular-nums">{bookPeople}</span>
                    <Button variant="outline" size="sm" disabled={!fac || bookPeople >= fac.capacity}
                      onClick={() => setBookPeople((n) => Math.min(n + 1, fac?.capacity ?? n))}
                      aria-label={t("More people")}>
                      <Plus className="size-4" aria-hidden />
                    </Button>
                    <span className="text-xs text-zinc-500">{t("One booking per person, same slot.")}</span>
                  </div>
                )}
              </div>
            )}
            {flow.current === "datetime" && (
              <div className="space-y-3">
                <Field label={t("Day")}>
                  <Input density="md" type="date" value={day}
                    onChange={(e) => { setDay(e.target.value); setSelectedSlot(null) }} />
                </Field>
                {slots.length > 0 ? (
                  <div>
                    <p className="mb-1.5 text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Pick a time")}</p>
                    <div className="flex flex-wrap gap-2">
                      {slots.map((sl) => {
                        const slEnd = (() => {
                          const d = new Date(sl.starts_at.replace(" ", "T"))
                          d.setMinutes(d.getMinutes() + bkMinutes)
                          return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`
                        })()
                        const therOut = !!bkTherObj?.opens && (sl.starts_at.slice(11, 16) < bkTherObj.opens.slice(0, 5)
                          || (!!bkTherObj.closes && slEnd > bkTherObj.closes.slice(0, 5)))
                        return (
                        <Button key={sl.starts_at}
                          variant={selectedSlot === sl.starts_at ? "solid" : "outline"} size="sm"
                          disabled={sl.free < (editing ? 1 : bookPeople) || therOut}
                          aria-pressed={selectedSlot === sl.starts_at}
                          onClick={() => setSelectedSlot(sl.starts_at)}>
                          {sl.starts_at.slice(11, 16)} · {sl.free} {t("free")}
                        </Button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <Field label={t("Time")}>
                    <Input density="md" type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                  </Field>
                )}
                {bkEndStr && (
                  <p className="text-sm text-zinc-600">
                    {t("Ends")} <span className="font-medium tabular-nums">{bkEndStr}</span>
                  </p>
                )}
              </div>
            )}
            {flow.current === "payment" && fac && (
              <div className="space-y-3">
                <div className="overflow-x-auto rounded-xl border border-zinc-200">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-zinc-200 bg-zinc-50 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                        <th className="px-3 py-2 whitespace-nowrap">{t("Facility")}</th>
                        <th className="px-3 py-2 whitespace-nowrap">{t("Person")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("People")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("Charge")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("GST")}</th>
                        <th className="px-3 py-2 text-right whitespace-nowrap">{t("Total")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td className="px-3 py-2.5 font-medium whitespace-nowrap">{fac.facility_name}</td>
                        <td className="px-3 py-2.5 whitespace-nowrap">{bkWhoName}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{editing ? 1 : bookPeople}</td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
                          {bkFree ? t("Free — complimentary") : fmtMoney(bkNet)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">{!bkFree && bkTax ? fmtMoney(bkTax) : "-"}</td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums whitespace-nowrap">{bkFree ? "-" : fmtMoney(bkGross)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-zinc-500">
                  {[bkTreatObj ? `${bkTreatObj.treatment_name} · ${bkTreatObj.duration} min` : t("Session"),
                    bkTherObj ? bkTherObj.therapist_name : null,
                    `${day} ${slots.length ? (selectedSlot ?? "").slice(11, 16) : time}`]
                    .filter(Boolean).join(" · ")}
                </p>
                {bkUsePackageEff && (
                  <p className="text-sm text-zinc-600">{t("Covered by membership — no charge today.")}</p>
                )}
                {!bkUsePackageEff && bkDiscountPct > 0 && (
                  <p className="text-xs text-zinc-500">{t("Member discount {pct}% applied.", { pct: bkDiscountPct })}</p>
                )}
                {editing ? (
                  <p className="text-sm text-zinc-600">
                    {editingPaid
                      ? t("Already paid — rescheduling keeps the payment.")
                      : t("Payment will be taken on arrival.")}
                  </p>
                ) : bkGuest ? (
                  <div className="space-y-3">
                    {fac.access === "Complimentary" ? (
                      <p className="text-sm text-zinc-600">{t("Free for guests at this facility.")}</p>
                    ) : fac.access === "Paid" ? (
                      <>
                        <label className="flex items-center gap-2 text-sm text-zinc-400">
                          <input type="checkbox" checked={false} disabled />
                          {t("Complimentary")}
                        </label>
                        <p className="text-xs text-zinc-500">{t("Paid facility — complimentary is not available.")}</p>
                      </>
                    ) : bkTreatObj && !bkTreatObj.guest_complimentary ? (
                      <>
                        <label className="flex items-center gap-2 text-sm text-zinc-400">
                          <input type="checkbox" checked={false} disabled />
                          {t("Complimentary")}
                        </label>
                        <p className="text-xs text-zinc-500">{t("Complimentary is not available for this treatment.")}</p>
                      </>
                    ) : (
                      <label className="flex items-center gap-2 text-sm text-zinc-700">
                        <input type="checkbox" checked={bkComp} onChange={(e) => setBkComp(e.target.checked)} />
                        {t("Complimentary")}
                      </label>
                    )}
                    {!bkFree && fac.access !== "Complimentary" && (
                      <>
                        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("How does the guest pay?")}>
                          <Button variant="ghost" role="radio" aria-checked={!bkCollect}
                            onClick={() => setBkCollect(false)}
                            className={cn(
                              "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                              !bkCollect
                                ? "border-brand-600 bg-brand-50 text-brand-800"
                                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                            )}>
                            <span className="block text-sm font-medium">{t("Charge to folio")}</span>
                            <span className="block text-xs text-zinc-500">{fmtMoney(bkGross)}</span>
                          </Button>
                          <Button variant="ghost" role="radio" aria-checked={bkCollect}
                            onClick={() => setBkCollect(true)}
                            className={cn(
                              "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                              bkCollect
                                ? "border-brand-600 bg-brand-50 text-brand-800"
                                : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                            )}>
                            <span className="block text-sm font-medium">{t("Collect payment now")}</span>
                            <span className="block text-xs text-zinc-500">{t("paid now by")} {t(bkMode)}</span>
                          </Button>
                        </div>
                        {bkCollect && (
                          <div className="space-y-3">
                            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("How much is collected now?")}>
                              <Button variant="ghost" role="radio" aria-checked={bkPayKind === "full"}
                                onClick={() => setBkPayKind("full")}
                                className={cn(
                                  "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                                  bkPayKind === "full"
                                    ? "border-brand-600 bg-brand-50 text-brand-800"
                                    : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                                )}>
                                <span className="block text-sm font-medium">{t("Full payment")}</span>
                                <span className="block text-xs text-zinc-500">{fmtMoney(bkGross)}</span>
                              </Button>
                              <Button variant="ghost" role="radio" aria-checked={bkPayKind === "partial"}
                                onClick={() => setBkPayKind("partial")}
                                className={cn(
                                  "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                                  bkPayKind === "partial"
                                    ? "border-brand-600 bg-brand-50 text-brand-800"
                                    : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                                )}>
                                <span className="block text-sm font-medium">{t("Partial payment")}</span>
                                <span className="block text-xs text-zinc-500">{t("Rest added to folio")}</span>
                              </Button>
                            </div>
                            {bkPayKind === "partial" && (
                              <>
                                <Field label={t("Cash received now (incl. GST)")}>
                                  <Input density="md" type="number" min={0} step="0.01" inputMode="decimal"
                                    value={bkCollectAmt} onChange={(e) => setBkCollectAmt(e.target.value)}
                                    placeholder={String(Math.round(bkGross * 100) / 100)} />
                                </Field>
                                <p className="text-sm text-zinc-600">
                                  {t("{collected} now · {remaining} added to the folio", { collected: fmtMoney(Number(bkCollectAmt) || 0), remaining: fmtMoney(Math.max(bkGross - (Number(bkCollectAmt) || 0), 0)) })}
                                </p>
                              </>
                            )}
                            {bkPayExtras}
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ) : bkPackageCover ? (
                  <div className="space-y-3">
                    <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("How does the customer pay?")}>
                      <Button variant="ghost" role="radio" aria-checked={bkUsePackage}
                        onClick={() => setBkUsePackage(true)}
                        className={cn(
                          "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                          bkUsePackage
                            ? "border-brand-600 bg-brand-50 text-brand-800"
                            : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                        )}>
                        <span className="block text-sm font-medium">{t("Use membership credit")}</span>
                        <span className="block text-xs text-zinc-500">{t("Covered by membership")}</span>
                      </Button>
                      <Button variant="ghost" role="radio" aria-checked={!bkUsePackage}
                        onClick={() => setBkUsePackage(false)}
                        className={cn(
                          "h-auto w-full justify-start rounded-xl border px-3 py-2 text-start",
                          !bkUsePackage
                            ? "border-brand-600 bg-brand-50 text-brand-800"
                            : "border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300",
                        )}>
                        <span className="block text-sm font-medium">{t("Collect payment now")}</span>
                        <span className="block text-xs text-zinc-500">{t("paid now by")} {t(bkMode)}</span>
                      </Button>
                    </div>
                    {!bkUsePackage && bkPayExtras}
                  </div>
                ) : (
                  bkFree
                    ? <p className="text-sm text-zinc-600">{t("Free — complimentary")}</p>
                    : bkPayExtras
                )}
              </div>
            )}
            {flow.current === "done" && bkResult && (
              <div className="space-y-3">
                <div className="flex items-center gap-2 text-base font-semibold">
                  <CheckCircle2 className="size-5 text-emerald-600" aria-hidden />
                  {bkResult.edited ? t("Booking updated") : t("Booked")}
                </div>
                <div className="space-y-1.5 rounded-xl border border-zinc-200 px-3 py-2 text-sm">
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    <span>
                      <span className="text-zinc-400">{t("Person")} </span>
                      <span className="font-medium">{bkResult.who}</span>
                    </span>
                    <span>
                      <span className="text-zinc-400">{t("Facility")} </span>
                      <span className="font-medium">{bkResult.facility}</span>
                    </span>
                    <span>
                      <span className="text-zinc-400">{t("When")} </span>
                      <span className="font-medium tabular-nums">{bkResult.when}</span>
                    </span>
                  </div>
                  <p>
                    <span className="text-zinc-400">{t("Charge")} </span>
                    <span className="font-medium">{bkResult.outcome}</span>
                  </p>
                </div>
                {bkResult.receipt && (
                  <Button variant="outline" onClick={() => navigate(`/recreation/receipt/${encodeURIComponent(bkResult.receipt!)}`)}>
                    <Printer className="size-4" aria-hidden />{t("Receipt")}
                  </Button>
                )}
              </div>
            )}
          </StepFlow>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader className="flex-wrap gap-x-4 gap-y-2">
          <CardTitle>{t("Bookings")}</CardTitle>
          <span className="text-sm text-zinc-500">{day}</span>
          <div className="flex flex-wrap items-center gap-2">
            <SearchInput density="sm" className="w-56"
              value={bkQuery}
              onChange={(e) => setBkQuery(e.target.value)}
              placeholder={t("Who, facility or treatment…")}
            />
            <Select density="sm" fluid value={bkStatusF}
              onChange={(e) => setBkStatusF(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Status") })}</option>
              {["Booked", "Arrived", "Cancelled", "No Show"].map((s) => (
                <option key={s} value={s}>{t(s)}</option>
              ))}
            </Select>
            <Select density="sm" fluid value={bkFacF}
              onChange={(e) => setBkFacF(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Facility") })}</option>
              {openFacilities.map((f) => <option key={f.name} value={f.name}>{f.facility_name}</option>)}
            </Select>
            <Select density="sm" fluid value={bkTypeF}
              onChange={(e) => setBkTypeF(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Type") })}</option>
              <option value="appointment">{t("Appointment")}</option>
              <option value="session">{t("Session")}</option>
              <option value="guest">{t("Hotel guests")}</option>
              <option value="outside">{t("Outside customers")}</option>
            </Select>
            <span className="flex gap-1" role="group" aria-label={t("View")}>
              <Button variant={bkViewMode === "list" ? "solid" : "ghost"} size="sm" aria-pressed={bkViewMode === "list"}
                onClick={() => setBkViewMode("list")}>{t("List")}</Button>
              <Button variant={bkViewMode === "day" ? "solid" : "ghost"} size="sm" aria-pressed={bkViewMode === "day"}
                onClick={() => setBkViewMode("day")}>{t("Day")}</Button>
              <Button variant={bkViewMode === "week" ? "solid" : "ghost"} size="sm" aria-pressed={bkViewMode === "week"}
                onClick={() => setBkViewMode("week")}>{t("Week")}</Button>
              <Button variant={bkViewMode === "therapist" ? "solid" : "ghost"} size="sm" aria-pressed={bkViewMode === "therapist"}
                onClick={() => setBkViewMode("therapist")}>{t("Therapist")}</Button>
              <Button variant={bkViewMode === "resource" ? "solid" : "ghost"} size="sm" aria-pressed={bkViewMode === "resource"}
                onClick={() => setBkViewMode("resource")}>{t("Resource")}</Button>
            </span>
            <ExportColumns
              onExport={exportBookings}
              exportDisabled={bkFiltered.length === 0}
              open={bkColsOpen}
              onToggleOpen={() => setBkColsOpen((o) => !o)}
              columns={BOOKING_COLUMNS}
              hidden={hiddenBkCols}
              onToggleCol={(id) => toggleColIn(setHiddenBkCols, BOOKING_COLS_KEY, BOOKING_COLUMNS.length, id)}
            />
          </div>
        </CardHeader>
        <CardContent>
          {bkViewMode === "day" || bkViewMode === "therapist" || bkViewMode === "resource" ? (
            <div className="overflow-x-auto">
              <div className="flex min-w-max">
                <div className="w-12 shrink-0">
                  <div className="h-9 border-b border-zinc-200" />
                  <div className="relative" style={{ height: 704 }}>
                    {Array.from({ length: 17 }, (_, i) => 6 + i).map((h) => (
                      <span key={h} className="absolute right-1 text-xs text-zinc-400" style={{ top: (h - 6) * 44 - 6 }}>
                        {String(h).padStart(2, "0")}:00
                      </span>
                    ))}
                  </div>
                </div>
                {bkDayCols.map((c) => (
                  <div key={c.key} className="w-44 shrink-0 border-l border-zinc-100">
                    <div className="h-9 truncate border-b border-zinc-200 px-2 py-2 text-xs font-medium">{c.label}</div>
                    <div className={cn("relative", bkDropCol === c.key && "bg-brand-50/60")}
                      style={{ height: 704 }}
                      onDragOver={(e) => { if (bkDrag) { e.preventDefault(); setBkDropCol(c.key) } }}
                      onDragLeave={() => setBkDropCol((cur) => (cur === c.key ? null : cur))}
                      onDrop={(e) => handleBkDrop(e, c.key)}>
                      {Array.from({ length: 17 }, (_, i) => 6 + i).map((h) => (
                        <div key={h} className="absolute inset-x-0 border-t border-zinc-100" style={{ top: (h - 6) * 44 }} />
                      ))}
                      {c.items.map((b) => {
                        const mins = (ts: string) => { const [h, m] = ts.slice(11, 16).split(":").map(Number); return h * 60 + m }
                        const top = Math.max((mins(b.starts_at) - 360) * 44 / 60, 0)
                        const height = Math.max((mins(b.ends_at) - mins(b.starts_at)) * 44 / 60, 26)
                        return (
                          <Button key={b.name} variant="ghost"
                            draggable={b.status === "Booked"}
                            onDragStart={(e) => { setBkDrag(b.name); e.dataTransfer.setData("text/plain", b.name); e.dataTransfer.effectAllowed = "move" }}
                            onDragEnd={() => { setBkDrag(null); setBkDropCol(null) }}
                            onClick={() => setBkView(b)}
                            className={cn("absolute inset-x-1 h-auto justify-start whitespace-normal rounded-md border px-1.5 py-1 text-left leading-tight", bkToneBg[b.status] ?? "bg-zinc-50 border-zinc-200 text-zinc-700")}
                            style={{ top, height }}>
                            <span className="min-w-0">
                              <span className="block truncate text-xs font-medium">{b.starts_at.slice(11, 16)}–{b.ends_at.slice(11, 16)} · {b.who}</span>
                              <span className="block truncate text-xs opacity-70">
                                {spa.treatments.find((x) => x.name === b.treatment)?.treatment_name ?? "Session"}
                                {b.therapist ? ` · ${spa.therapists.find((x) => x.name === b.therapist)?.therapist_name ?? ""}` : ""}
                              </span>
                            </span>
                          </Button>
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : bkViewMode === "week" ? (
            <div className="flex min-w-max gap-2 overflow-x-auto">
              {bkWeekDays.map((d) => (
                <div key={d} className={cn("w-40 shrink-0 rounded-lg", bkDropCol === `week:${d}` && "bg-brand-50/60")}
                  onDragOver={(e) => { if (bkDrag) { e.preventDefault(); setBkDropCol(`week:${d}`) } }}
                  onDragLeave={() => setBkDropCol((cur) => (cur === `week:${d}` ? null : cur))}
                  onDrop={(e) => handleBkDrop(e, `week:${d}`, d)}>
                  <p className="mb-1 text-xs font-medium uppercase tracking-wider text-zinc-400">
                    {new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short" })} · {d.slice(5)}
                  </p>
                  <div className="space-y-1">
                    {bkWeekFiltered.filter((b) => b.starts_at.slice(0, 10) === d).map((b) => (
                      <Button key={b.name} variant="ghost"
                        draggable={b.status === "Booked"}
                        onDragStart={(e) => { setBkDrag(b.name); e.dataTransfer.setData("text/plain", b.name); e.dataTransfer.effectAllowed = "move" }}
                        onDragEnd={() => { setBkDrag(null); setBkDropCol(null) }}
                        onClick={() => setBkView(b)}
                        className={cn("h-auto w-full justify-start whitespace-normal rounded-md border px-2 py-1 text-left leading-tight", bkToneBg[b.status] ?? "bg-zinc-50 border-zinc-200 text-zinc-700")}>
                        <span className="min-w-0">
                          <span className="block truncate text-xs font-medium">{b.starts_at.slice(11, 16)} · {b.who}</span>
                          <span className="block truncate text-xs opacity-70">
                            {b.facility_name}{b.treatment ? ` · ${spa.treatments.find((x) => x.name === b.treatment)?.treatment_name ?? ""}` : ""}
                          </span>
                        </span>
                      </Button>
                    ))}
                    {!bkWeekFiltered.some((b) => b.starts_at.slice(0, 10) === d) && (
                      <p className="text-xs text-zinc-400">—</p>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : bkFiltered.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                    {bkShown.map((c) => (
                      <th key={c.id} className={`py-2 pr-4${["price", "gst", "people"].includes(c.id) ? " text-right" : ""}`}>{t(c.label)}</th>
                    ))}
                    <th className="py-2 pr-4"><span className="sr-only">{t("Actions")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {bkFiltered.map((b) => (
                    <tr key={b.name} className="hover:bg-zinc-50">
                      {!hiddenBkCols.has("no") && (
                        <td className="whitespace-nowrap py-2.5 pr-4 text-zinc-500">{b.name}</td>
                      )}
                      {!hiddenBkCols.has("time") && (
                        <td className="whitespace-nowrap py-2.5 pr-4 tabular-nums">
                          {b.starts_at.slice(11, 16)}–{b.ends_at.slice(11, 16)}
                        </td>
                      )}
                      {!hiddenBkCols.has("person") && (
                        <td className="py-2.5 pr-4 font-medium">
                          {b.who}
                          {(b.phone || b.room) && (
                            <span className="block text-xs font-normal text-zinc-500">
                              {[b.phone, b.room ? `${t("Room")} ${b.room}` : null].filter(Boolean).join(" · ")}
                            </span>
                          )}
                        </td>
                      )}
                      {!hiddenBkCols.has("people") && (
                        <td className="py-2.5 pr-4 text-right tabular-nums">{bkGroupCounts.get(bkGroupKey(b)) ?? 1}</td>
                      )}
                      {!hiddenBkCols.has("facility") && <td className="py-2.5 pr-4">{b.facility_name}</td>}
                      {!hiddenBkCols.has("treatment") && (
                        <td className="py-2.5 pr-4">
                          {spa.treatments.find((x) => x.name === b.treatment)?.treatment_name ?? "—"}
                        </td>
                      )}
                      {!hiddenBkCols.has("therapist") && (
                        <td className="py-2.5 pr-4">
                          {spa.therapists.find((x) => x.name === b.therapist)?.therapist_name ?? "—"}
                        </td>
                      )}
                      {!hiddenBkCols.has("price") && (
                        <td className="py-2.5 pr-4 text-right tabular-nums">{b.price ? fmtMoney(b.price) : "-"}</td>
                      )}
                      {!hiddenBkCols.has("gst") && (
                        <td className="py-2.5 pr-4 text-right tabular-nums">{b.tax_amount ? fmtMoney(b.tax_amount) : "-"}</td>
                      )}
                      {!hiddenBkCols.has("status") && (
                        <td className="py-2.5 pr-4">
                          <span className="flex flex-wrap gap-1">
                            <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", statusTone[b.status] ?? "bg-zinc-100 text-zinc-600")}>
                              {t(b.status)}
                            </span>
                            {b.paid && !b.refunded && (
                              <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700">{t("Paid")}</span>
                            )}
                            {!!b.refunded && (
                              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600">{t("Refunded")}</span>
                            )}
                          </span>
                        </td>
                      )}
                      <td className="py-2.5 pr-4 text-right">
                        {true && (
                          <span className="flex shrink-0 items-center justify-end gap-1">
                            {b.status === "Booked" && (
                              <Button variant="ghost" size="sm" onClick={() => void run(() => call("pms_master.recreation.arrive", { booking: b.name }))}>
                                <LogIn className="size-4" aria-hidden />{t("Arrived")}
                              </Button>
                            )}
                            <div className="relative">
                              <Button variant="ghost" size="sm" aria-haspopup="menu" aria-expanded={openMenu === b.name}
                                onClick={() => setOpenMenu((cur) => (cur === b.name ? null : b.name))}>
                                <MoreHorizontal className="size-4" aria-hidden />{t("More")}
                              </Button>
                              {openMenu === b.name && (
                                <>
                                  <div className="fixed inset-0 z-30 bg-zinc-900/30 sm:z-10 sm:bg-transparent"
                                    aria-hidden onClick={() => setOpenMenu(null)} />
                                  <div role="menu" aria-label={b.who}
                                    className="fixed inset-x-4 bottom-4 z-40 overflow-hidden rounded-xl border border-zinc-200 bg-white text-base shadow-2xl sm:absolute sm:inset-x-auto sm:bottom-auto sm:end-0 sm:top-full sm:z-20 sm:mt-1 sm:w-56 sm:rounded-lg sm:text-sm sm:shadow-lg">
                                    <div className="flex items-start gap-2 border-b border-zinc-100 px-3 py-2.5">
                                      <span className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-900">
                                        {b.starts_at.slice(11, 16)} · {b.who}
                                      </span>
                                      <Button variant="ghost" size="sm" className="-me-1 px-1.5" aria-label={t("Close")}
                                        onClick={() => setOpenMenu(null)}>
                                        <X className="size-4" aria-hidden />
                                      </Button>
                                    </div>
                                                                  <div className="py-1">
                                <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                  onClick={() => { setBkView(b); setOpenMenu(null) }}>
                                  <Eye className="size-4" aria-hidden />{t("View")}
                                </Button>
                                {b.status === "Booked" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => startEdit(b)}>
                                    <Pencil className="size-4" aria-hidden />{t("Edit")}
                                  </Button>
                                )}
                                {b.status === "Arrived" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); void run(() => call("pms_master.recreation.start_service", { booking: b.name })) }}>
                                    <Play className="size-4" aria-hidden />{t("Start service")}
                                  </Button>
                                )}
                                {b.status === "Arrived" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); void run(() => call("pms_master.recreation.undo_arrival", { booking: b.name })) }}>
                                    <RotateCcw className="size-4" aria-hidden />{t("Undo arrival")}
                                  </Button>
                                )}
                                {b.status === "In Progress" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); void run(() => call("pms_master.recreation.complete_service", { booking: b.name })) }}>
                                    <Check className="size-4" aria-hidden />{t("Complete")}
                                  </Button>
                                )}
                                {(b.status === "Arrived" || b.status === "In Progress") && b.visit && b.visit_status === "In" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); void run(() => call("pms_master.recreation.check_out", { visit: b.visit })) }}>
                                    <LogOut className="size-4" aria-hidden />{t("Check out")}
                                  </Button>
                                )}
                                {b.paid && b.payment_mode && b.payment_mode !== "Folio" && b.payment_mode !== "Complimentary" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); navigate(`/recreation/receipt/${encodeURIComponent(b.name)}`) }}>
                                    <Printer className="size-4" aria-hidden />{t("Receipt")}
                                  </Button>
                                )}
                                {b.paid && !b.refunded && (b.status === "Booked" || b.status === "Arrived" || b.status === "In Progress") && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start text-danger hover:bg-zinc-50"
                                    onClick={() => startRefund(b)}>
                                    <Undo2 className="size-4" aria-hidden />{t("Refund & cancel")}
                                  </Button>
                                )}
                                {b.status === "Booked" && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); void run(() => call("pms_master.recreation.cancel_booking", { booking: b.name, no_show: 1 })) }}>
                                    <UserX className="size-4" aria-hidden />{t("No show")}
                                  </Button>
                                )}
                                {(b.status === "Booked" || b.status === "Arrived" || b.status === "In Progress") && (
                                  <Button variant="ghost" role="menuitem" className="w-full justify-start rounded-none px-3 py-2.5 text-start text-danger hover:bg-zinc-50"
                                    onClick={() => { setOpenMenu(null); void run(() => call("pms_master.recreation.cancel_booking", { booking: b.name })) }}>
                                    <X className="size-4" aria-hidden />{t("Cancel")}
                                  </Button>
                                )}
                              </div>
                                  </div>
                                </>
                              )}
                            </div>
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-zinc-400">{rows.length ? t("Nothing to show.") : t("No bookings this day.")}</p>
          )}
          {refundTarget && (
            <div ref={refundRef} className="mt-3 scroll-mt-4 space-y-2 rounded-xl border border-brand-300 bg-brand-50/40 px-3 py-2">
              <p className="text-sm font-medium">
                {t("Refund booking")} · {refundTarget.who} · {refundTarget.starts_at.slice(0, 16)}
              </p>
              <p className="text-sm text-zinc-600">
                {refundTarget.tax_amount ? t("Refund (incl. GST)") : t("Refund")} {fmtMoney((refundTarget.price || 0) + (refundTarget.tax_amount || 0))}
              </p>
              {refundTarget.payment_mode !== "Folio" && (
                <>
                  <Select density="md" value={refundMode} onChange={(e) => setRefundMode(e.target.value)}
                    aria-label={t("Paid by")}>
                    {payModesOfBooking.map((m) => <option key={m} value={m}>{t(m)}</option>)}
                  </Select>
                  {isCard(refundMode) && (
                    <CardNetworkPicker size="md" network={refundNetwork} last4={refundLast4}
                      onChange={(patch) => {
                        if (patch.network !== undefined) setRefundNetwork(patch.network)
                        if (patch.last4 !== undefined) setRefundLast4(patch.last4)
                      }} />
                  )}
                  <Field label={t("Remark")}>
                    <Input density="md" value={refundReference}
                      onChange={(e) => setRefundReference(e.target.value)}
                      placeholder={refundMode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
                  </Field>
                </>
              )}
              {refundTarget.payment_mode === "Folio" && (
                <p className="text-xs text-zinc-500">{t("The folio charge will be voided.")}</p>
              )}
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setRefundTarget(null)}>
                  <X className="size-4" aria-hidden />{t("Cancel")}
                </Button>
                <Button variant="danger" size="sm" disabled={refundBusy || !!cardProblem(refundMode, refundNetwork, refundLast4)}
                  onClick={() => void confirmRefund()}>
                  <Undo2 className="size-4" aria-hidden />{t("Refund & cancel")}
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
      {bkView && (
        <Sheet
          title={t("Booking")}
          description={`${bkView.who} · ${bkView.starts_at.slice(0, 16)}`}
          onClose={() => setBkView(null)}
          footer={(
            <div className="flex justify-end">
              <Button variant="outline" onClick={() => setBkView(null)}>
                <X className="size-4" aria-hidden />{t("Close")}
              </Button>
            </div>
          )}
        >
          <div className="space-y-1.5 text-sm">
            {([
              [t("Booking No."), bkView.name],
              [t("Person"), bkView.who],
              [t("Facility"), bkView.facility_name],
              [t("Treatment"), bkView.treatment
                ? (spa.treatments.find((x) => x.name === bkView.treatment)?.treatment_name ?? bkView.treatment)
                : t("Session")],
              [t("Therapist"), bkView.therapist
                ? (spa.therapists.find((x) => x.name === bkView.therapist)?.therapist_name ?? bkView.therapist)
                : "—"],
              [t("Day & time"), `${bkView.starts_at.slice(0, 16)} – ${bkView.ends_at.slice(11, 16)}`],
              [t("Price"), fmtMoney(bkView.price)],
              [t("GST"), fmtMoney(bkView.tax_amount ?? 0)],
              [t("Status"), t(bkView.status)],
              [t("Payment"), bkView.paid
                ? `${bkView.payment_mode ? t(bkView.payment_mode) : ""} · ${bkView.refunded ? t("Refunded") : t("Paid")}`
                : t("Unpaid")],
              [t("Visit"), bkView.visit_status ?? "—"],
              ...((bkView.phone || bkView.room) ? [[t("Contact"),
                [bkView.phone, bkView.room ? `${t("Room")} ${bkView.room}` : null].filter(Boolean).join(" · ")]] : []),
              ...(bkView.resource ? [[t("Resource"),
                spa.resources?.find((x) => x.name === bkView.resource)?.resource_name ?? bkView.resource]] : []),
              ...(bkView.service_started_at ? [[t("Service started"), bkView.service_started_at.slice(0, 16)]] : []),
              ...(bkView.service_completed_at ? [[t("Completed"), bkView.service_completed_at.slice(0, 16)]] : []),
            ] as [string, string][]).map(([k, v]) => (
              <div key={k} className="flex items-baseline justify-between gap-3">
                <span className="text-zinc-500">{k}</span>
                <span className="text-right font-medium">{v}</span>
              </div>
            ))}
          </div>
        </Sheet>
      )}
    </div>
  )
}

const payModesOfBooking = ["Cash", "Card", "UPI", "Bank Transfer"]


function ResourceSheet({ resource, property, facilities, onClose, onSaved }: {
  resource: NonNullable<Spa["resources"]>[number] | null
  property: string
  facilities: Facility[]
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [name, setName] = useState(resource?.resource_name ?? "")
  const [facId, setFacId] = useState(resource?.facility ?? "")
  const [category, setCategory] = useState(resource?.category ?? "")
  const [capacity, setCapacity] = useState(String(resource?.capacity ?? 1))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [confirmDel, setConfirmDel] = useState(false)

  async function runSave(disabled: number) {
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.save_resource", {
        property, resource_name: name.trim(), facility: facId || undefined,
        category: category.trim(), capacity: Number(capacity) || 1,
        disabled, name: resource?.name,
      })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () => runSave(resource?.disabled ? 1 : 0)
  const toggleDisabled = () => runSave(resource?.disabled ? 0 : 1)
  async function doDelete() {
    if (!resource) return
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.delete_resource", { name: resource.name })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  return (
    <>
    <Sheet
      title={resource ? t("Edit resource") : t("New resource")}
      onClose={onClose}
      footer={(
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {resource && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmDel(true)}>
                <Trash2 className="size-4 text-rose-500" aria-hidden />{t("Delete")}
              </Button>
            )}
            {resource && (
              <Button variant="ghost" disabled={busy} onClick={toggleDisabled}>
                {resource.disabled
                  ? <><Check className="size-4" aria-hidden />{t("Enable")}</>
                  : <><Ban className="size-4" aria-hidden />{t("Disable")}</>}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              <X className="size-4" aria-hidden />{t("Cancel")}
            </Button>
            <Button disabled={busy || !name.trim()} onClick={save}>
              {busy ? t("Saving…") : <><Check className="size-4" aria-hidden />{t("Save")}</>}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        {err && <Banner kind="error">{err}</Banner>}
        <Field label={t("Resource name")} required>
          <Input density="md" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("Facility")} required>
          <Select density="md" value={facId} onChange={(e) => setFacId(e.target.value)}>
            <option value="">{t("Select")}</option>
            {facilities.map((f) => <option key={f.name} value={f.name}>{f.facility_name}</option>)}
          </Select>
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Category")}>
            <Input density="md" value={category} onChange={(e) => setCategory(e.target.value)} />
          </Field>
          <Field label={t("Simultaneous bookings")} hint={t("How many bookings can hold this resource at once.")}>
            <Input density="md" type="number" min={1} value={capacity}
              onChange={(e) => setCapacity(e.target.value)} />
          </Field>
        </div>
      </div>
    </Sheet>
    {resource && confirmDel && (
      <ConfirmAction
        title={`${t("Delete")} ${resource.resource_name}`}
        description={t("This cannot be undone. If it is used by existing bookings, the server will refuse — disable it instead.")}
        confirmLabel={t("Delete")}
        busy={busy}
        onClose={() => setConfirmDel(false)}
        onConfirm={doDelete}
      />
    )}
    </>
  )
}

function TreatmentSheet({ treatment, property, facilities, defaultFacility, onClose, onSaved }: {
  treatment: Spa["treatments"][number] | null
  property: string
  facilities: Facility[]
  defaultFacility: string
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [name, setName] = useState(treatment?.treatment_name ?? "")
  const [minutes, setMinutes] = useState(String(treatment?.duration ?? 60))
  const [price, setPrice] = useState(String(treatment?.price ?? 0))
  const [facId, setFacId] = useState(treatment?.facility ?? defaultFacility ?? "")
  const [category, setCategory] = useState(treatment?.category ?? "")
  const [description, setDescription] = useState(treatment?.description ?? "")
  const [therapistRequired, setTherapistRequired] = useState(!!treatment?.therapist_required)
  const [prep, setPrep] = useState(String(treatment?.prep_minutes ?? 0))
  const [cleanup, setCleanup] = useState(String(treatment?.cleanup_minutes ?? 0))
  const [maxPeople, setMaxPeople] = useState(String(treatment?.max_people ?? 0))
  const [allowOutside, setAllowOutside] = useState(treatment?.allow_outside !== 0)
  const [guestComp, setGuestComp] = useState(!!treatment?.guest_complimentary)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [confirmDel, setConfirmDel] = useState(false)

  async function runSave(disabled: number) {
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.save_treatment", {
        property, treatment_name: name.trim(), duration: Number(minutes) || 60,
        price: Number(price) || 0, facility: facId || undefined,
        disabled, name: treatment?.name,
        category: category.trim(), description: description.trim(),
        therapist_required: therapistRequired ? 1 : 0,
        prep_minutes: Number(prep) || 0, cleanup_minutes: Number(cleanup) || 0,
        max_people: Number(maxPeople) || 0,
        allow_outside: allowOutside ? 1 : 0,
        guest_complimentary: guestComp ? 1 : 0,
      })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () => runSave(treatment?.disabled ? 1 : 0)
  const toggleDisabled = () => runSave(treatment?.disabled ? 0 : 1)
  async function doDelete() {
    if (!treatment) return
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.delete_treatment", { name: treatment.name })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  return (
    <>
    <Sheet
      title={treatment ? t("Edit treatment") : t("New treatment")}
      onClose={onClose}
      footer={(
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {treatment && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmDel(true)}>
                <Trash2 className="size-4 text-rose-500" aria-hidden />{t("Delete")}
              </Button>
            )}
            {treatment && (
              <Button variant="ghost" disabled={busy} onClick={toggleDisabled}>
                {treatment.disabled
                  ? <><Check className="size-4" aria-hidden />{t("Enable")}</>
                  : <><Ban className="size-4" aria-hidden />{t("Disable")}</>}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              <X className="size-4" aria-hidden />{t("Cancel")}
            </Button>
            <Button disabled={busy || !name.trim()} onClick={save}>
              {busy ? t("Saving…") : <><Check className="size-4" aria-hidden />{t("Save")}</>}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        {err && <Banner kind="error">{err}</Banner>}
        <Field label={t("Treatment name")} required>
          <Input density="md" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Minutes")} required>
            <Input density="md" type="number" min={5} value={minutes}
              onChange={(e) => setMinutes(e.target.value)} />
          </Field>
          <Field label={t("Price {cur} (excl. GST)", { cur: cur() })} required>
            <Input density="md" type="number" min={0} value={price}
              onChange={(e) => setPrice(e.target.value)} />
          </Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Category")}>
            <Input density="md" value={category} onChange={(e) => setCategory(e.target.value)} />
          </Field>
          <Field label={t("Maximum participants")} hint={t("0 = facility capacity decides.")}>
            <Input density="md" type="number" min={0} value={maxPeople}
              onChange={(e) => setMaxPeople(e.target.value)} />
          </Field>
        </div>
        <Field label={t("Description")}>
          <Input density="md" value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm text-zinc-700">
          <input type="checkbox" checked={therapistRequired} onChange={(e) => setTherapistRequired(e.target.checked)} />
          {t("Therapist required")}
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-700">
          <input type="checkbox" checked={allowOutside} onChange={(e) => setAllowOutside(e.target.checked)} />
          {t("Outside customers may book")}
        </label>
        <label className="flex items-center gap-2 text-sm text-zinc-700">
          <input type="checkbox" checked={guestComp} onChange={(e) => setGuestComp(e.target.checked)} />
          {t("Hotel guests may be complimentary")}
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Preparation minutes")} hint={t("Blocked before the appointment.")}>
            <Input density="md" type="number" min={0} value={prep}
              onChange={(e) => setPrep(e.target.value)} />
          </Field>
          <Field label={t("Cleanup minutes")} hint={t("Blocked after the appointment.")}>
            <Input density="md" type="number" min={0} value={cleanup}
              onChange={(e) => setCleanup(e.target.value)} />
          </Field>
        </div>
        <Field label={t("Facility")} hint={t("The room this treatment is booked in.")}
        >
          <Select density="md" value={facId} onChange={(e) => setFacId(e.target.value)}>
            <option value="">{t("No specific facility")}</option>
            {facilities.map((f) => <option key={f.name} value={f.name}>{f.facility_name}</option>)}
          </Select>
        </Field>
      </div>
    </Sheet>
    {treatment && confirmDel && (
      <ConfirmAction
        title={`${t("Delete")} ${treatment.treatment_name}`}
        description={t("This cannot be undone. If it is used by existing bookings, the server will refuse — disable it instead.")}
        confirmLabel={t("Delete")}
        busy={busy}
        onClose={() => setConfirmDel(false)}
        onConfirm={doDelete}
      />
    )}
    </>
  )
}

function TherapistSheet({ therapist, property, treatments, onClose, onSaved }: {
  therapist: Spa["therapists"][number] | null
  property: string
  treatments: Spa["treatments"]
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [name, setName] = useState(therapist?.therapist_name ?? "")
  const [picked, setPicked] = useState<string[]>(therapist?.treatments ?? [])
  const [opens, setOpens] = useState((therapist?.opens ?? "").slice(0, 5))
  const [closes, setCloses] = useState((therapist?.closes ?? "").slice(0, 5))
  const [workDays, setWorkDays] = useState<number[]>(() => parseDays(therapist?.working_days))
  const [breaks, setBreaks] = useState(therapist?.breaks ?? "")
  const [phone, setPhone] = useState(therapist?.phone ?? "")
  const [email, setEmail] = useState(therapist?.email ?? "")
  const [commission, setCommission] = useState(String(therapist?.commission_percent ?? 0))
  const [leaveRows, setLeaveRows] = useState<{ leave_from: string; leave_to: string; reason: string }[]>(
    () => (therapist?.leave ?? []).map((x) => ({ leave_from: x.leave_from, leave_to: x.leave_to, reason: x.reason ?? "" })))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [confirmDel, setConfirmDel] = useState(false)

  async function runSave(disabled: number) {
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.save_therapist", {
        property, therapist_name: name.trim(), disabled, name: therapist?.name,
        opens: opens || undefined, closes: closes || undefined,
        treatments: JSON.stringify(picked),
        working_days: workDays.join(","), breaks: breaks.trim(),
        phone: phone.trim(), email: email.trim(),
        commission_percent: Number(commission) || 0,
        leave: leaveRows.filter((r) => r.leave_from && r.leave_to),
      })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () => runSave(therapist?.disabled ? 1 : 0)
  const toggleDisabled = () => runSave(therapist?.disabled ? 0 : 1)
  async function doDelete() {
    if (!therapist) return
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.delete_therapist", { name: therapist.name })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  return (
    <>
    <Sheet
      title={therapist ? t("Edit therapist") : t("New therapist")}
      onClose={onClose}
      footer={(
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {therapist && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmDel(true)}>
                <Trash2 className="size-4 text-rose-500" aria-hidden />{t("Delete")}
              </Button>
            )}
            {therapist && (
              <Button variant="ghost" disabled={busy} onClick={toggleDisabled}>
                {therapist.disabled
                  ? <><Check className="size-4" aria-hidden />{t("Enable")}</>
                  : <><Ban className="size-4" aria-hidden />{t("Disable")}</>}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              <X className="size-4" aria-hidden />{t("Cancel")}
            </Button>
            <Button disabled={busy || !name.trim()} onClick={save}>
              {busy ? t("Saving…") : <><Check className="size-4" aria-hidden />{t("Save")}</>}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        {err && <Banner kind="error">{err}</Banner>}
        <Field label={t("Therapist name")} required>
          <Input density="md" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Phone")}>
            <Input density="md" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label={t("Email")}>
            <Input density="md" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <Field label={t("Commission %")}>
          <Input density="md" type="number" min={0} step="0.1" value={commission}
            onChange={(e) => setCommission(e.target.value)} />
        </Field>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-1 text-zinc-500">{t("Treatments offered (none ticked: any treatment)")}</legend>
          {treatments.map((x) => (
            <label key={x.name} className="flex items-center gap-1.5">
              <input type="checkbox" checked={picked.includes(x.name)}
                onChange={(e) => setPicked((cur) => e.target.checked
                  ? [...cur, x.name] : cur.filter((y) => y !== x.name))} />
              {x.treatment_name}
            </label>
          ))}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Opens")}>
            <Input density="md" type="time" value={opens} onChange={(e) => setOpens(e.target.value)} />
          </Field>
          <Field label={t("Closes")}>
            <Input density="md" type="time" value={closes} onChange={(e) => setCloses(e.target.value)} />
          </Field>
        </div>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-1 text-zinc-500">{t("Working days (none ticked: every day)")}</legend>
          {WEEKDAYS.map((w) => (
            <label key={w.d} className="flex items-center gap-1.5">
              <input type="checkbox" checked={workDays.includes(w.d)}
                onChange={(e) => setWorkDays((cur) => e.target.checked
                  ? [...cur, w.d] : cur.filter((x) => x !== w.d))} />
              {t(w.label)}
            </label>
          ))}
        </fieldset>
        <Field label={t("Breaks")} hint={t("Example: 13:00-14:00, 18:00-18:30")}>
          <Input density="md" value={breaks} onChange={(e) => setBreaks(e.target.value)}
            placeholder="13:00-14:00" />
        </Field>
        <div className="space-y-2">
          <p className="text-sm font-medium">{t("Leave")}</p>
          {leaveRows.map((r, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Input density="md" type="date" className="w-36" value={r.leave_from}
                aria-label={t("Leave from")}
                onChange={(e) => setLeaveRows((cur) => cur.map((x, j) => (j === i ? { ...x, leave_from: e.target.value } : x)))} />
              <Input density="md" type="date" className="w-36" value={r.leave_to}
                aria-label={t("Leave to")}
                onChange={(e) => setLeaveRows((cur) => cur.map((x, j) => (j === i ? { ...x, leave_to: e.target.value } : x)))} />
              <div className="min-w-32 flex-1">
                <Input density="md" value={r.reason} placeholder={t("Reason")}
                  onChange={(e) => setLeaveRows((cur) => cur.map((x, j) => (j === i ? { ...x, reason: e.target.value } : x)))} />
              </div>
              <Button variant="ghost" size="sm" aria-label={t("Remove")}
                onClick={() => setLeaveRows((cur) => cur.filter((_, j) => j !== i))}>
                <Trash2 className="size-4" aria-hidden />
              </Button>
            </div>
          ))}
          <Button variant="outline" size="sm"
            onClick={() => setLeaveRows((cur) => [...cur, { leave_from: "", leave_to: "", reason: "" }])}>
            <Plus className="size-4" aria-hidden />{t("Add leave")}
          </Button>
        </div>
      </div>
    </Sheet>
    {therapist && confirmDel && (
      <ConfirmAction
        title={`${t("Delete")} ${therapist.therapist_name}`}
        description={t("This cannot be undone. If it is used by existing bookings, the server will refuse — disable it instead.")}
        confirmLabel={t("Delete")}
        busy={busy}
        onClose={() => setConfirmDel(false)}
        onConfirm={doDelete}
      />
    )}
    </>
  )
}

interface LedgerRow {
  at: string; kind: string; ref: string; detail: string; status?: string
  charged: number; tax_amount?: number; collected: number; visits_left?: number
}
interface Ledger { full_name: string; entries: LedgerRow[]; charged: number; collected: number; owed: number }

/** One member: their QR pass, renewal and the membership ledger. */
function Members({ customers, property, plans, memberships, facilities, payModes, customer,
  onCustomerChange, onError, onChanged, servicesRate }: {
  customers: Customer[]
  property: string
  facilities: Facility[]
  servicesRate?: number
  plans: Plan[]
  memberships: ActiveMembership[]
  payModes: string[]
  customer: string
  onCustomerChange: (id: string) => void
  onError: (e: string) => void
  onChanged?: () => void
}) {
  const { t } = useT()
  const [ledger, setLedger] = useState<Ledger | null>(null)
  const [pass, setPass] = useState<{ code: string; qr: string; expires_on?: string | null } | null>(null)
  const [passCopied, setPassCopied] = useState(false)
  const [custSheet, setCustSheet] = useState<Customer | "new" | null>(null)
  const [renewTarget, setRenewTarget] = useState<ActiveMembership | null>(null)
  const [renewMode, setRenewMode] = useState("Cash")
  const [renewNetwork, setRenewNetwork] = useState("")
  const [renewLast4, setRenewLast4] = useState("")
  const [renewReference, setRenewReference] = useState("")
  const [renewBusy, setRenewBusy] = useState(false)
  const [freezeTarget, setFreezeTarget] = useState<ActiveMembership | null>(null)
  const [freezeUntil, setFreezeUntil] = useState("")
  const [freezeBusy, setFreezeBusy] = useState(false)
  const [transferTarget, setTransferTarget] = useState<ActiveMembership | null>(null)
  const [transferCustId, setTransferCustId] = useState("")
  const [transferBusy, setTransferBusy] = useState(false)
  const [refundTarget, setRefundTarget] = useState<ActiveMembership | null>(null)
  const [refundMode, setRefundMode] = useState("Cash")
  const [refundNetwork, setRefundNetwork] = useState("")
  const [refundLast4, setRefundLast4] = useState("")
  const [refundReference, setRefundReference] = useState("")
  const [refundBusy, setRefundBusy] = useState(false)
  const [upTarget, setUpTarget] = useState<ActiveMembership | null>(null)
  const [upPlanId, setUpPlanId] = useState("")
  const [upMode, setUpMode] = useState("Cash")
  const [upNetwork, setUpNetwork] = useState("")
  const [upLast4, setUpLast4] = useState("")
  const [upReference, setUpReference] = useState("")
  const [upBusy, setUpBusy] = useState(false)
  const [memberStatus, setMemberStatus] = useState("")
  const [hiddenMemberCols, setHiddenMemberCols] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(MEMBER_COLS_KEY)
      return raw ? new Set(JSON.parse(raw)) : new Set(["paid", "since", "count"])
    } catch {
      return new Set(["paid", "since", "count"])
    }
  })
  const [memberColsOpen, setMemberColsOpen] = useState(false)
  const [histQuery, setHistQuery] = useState("")
  const [histKind, setHistKind] = useState("")
  const [histStatus, setHistStatus] = useState("")
  const [hiddenHistCols, setHiddenHistCols] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(HISTORY_COLS_KEY)
      return raw ? new Set(JSON.parse(raw)) : new Set()
    } catch {
      return new Set()
    }
  })
  const [histColsOpen, setHistColsOpen] = useState(false)
  const navigate = useNavigate()
  const [panelOpen, setPanelOpen] = useState(false)
  const [memberPage, setMemberPage] = useState(0)
  const [histPage, setHistPage] = useState(0)
  const [memberQuery, setMemberQuery] = useState("")
  const [confirmCancelM, setConfirmCancelM] = useState<ActiveMembership | null>(null)
  const [acting, setActing] = useState(false)

  const load = useCallback(() => {
    setPass(null)
    if (!customer) { setLedger(null); return }
    call<Ledger>("pms_master.recreation.membership_ledger", { customer }).then(setLedger).catch((e) => onError(serverError(e)))
  }, [customer, onError])
  useEffect(load, [load])
  useEffect(() => setMemberPage(0), [memberQuery, memberStatus])
  useEffect(() => setHistPage(0), [customer, histQuery, histKind, histStatus])

  const selected = customers.find((c) => c.name === customer)
  const todayStr = todayPlus(0)
  const memberList = customers.filter((c) => {
    const q = memberQuery.trim().toLowerCase()
    if (q && !`${c.full_name} ${c.phone ?? ""}`.toLowerCase().includes(q)) return false
    if (!memberStatus) return true
    const rows = memberships.filter((m) => m.customer === c.name)
    const hasCurrent = rows.some((m) => isCoveringNow(m, plans, todayStr))
    const hasUpcoming = rows.some((m) => m.status === "Active" && m.paid && m.starts_on > todayStr)
    return memberStatus === "active" ? hasCurrent
      : memberStatus === "none" ? rows.length === 0
      : memberStatus === "upcoming" ? hasUpcoming && !hasCurrent
      : !hasCurrent && !hasUpcoming
  })
  const memberShown = MEMBER_COLUMNS.filter((c) => !hiddenMemberCols.has(c.id))
  const visitsOf = (custId: string) =>
    memberships.filter((m) => m.customer === custId).reduce((sum, m) => sum + (m.visits_used || 0), 0)
  const currentPlansOf = (custId: string) =>
    memberships
      .filter((m) => m.customer === custId && isCoveringNow(m, plans, todayStr))
      .map((m) => m.plan_name)
  const priceOf = (custId: string) =>
    memberships
      .filter((m) => m.customer === custId && isCoveringNow(m, plans, todayStr))
      .reduce((sum, m) => sum + (m.amount || 0), 0)
  const priceLabelOf = (custId: string) => {
    const suffix: Record<string, string> = { Day: t("/day"), Week: t("/week"), Month: t("/month"), Year: t("/year") }
    return memberships
      .filter((m) => m.customer === custId && isCoveringNow(m, plans, todayStr))
      .map((m) => {
        const per = plans.find((pl) => pl.name === m.plan)?.period ?? ""
        return `${fmtMoney(m.amount)}${suffix[per] ?? ""}`
      })
      .join(", ")
  }
  const visitsLeftOf = (custId: string): number | "Unlimited" | null => {
    const cur = memberships.filter((m) => m.customer === custId && isCoveringNow(m, plans, todayStr))
    if (!cur.length) return null
    if (cur.some((m) => !membershipLimit(m, plans))) return "Unlimited"
    return cur.reduce((sum, m) => sum + Math.max(membershipLimit(m, plans) - m.visits_used, 0), 0)
  }
  const validUntilOf = (custId: string) => {
    const cur = memberships.filter((m) => m.customer === custId && isCoveringNow(m, plans, todayStr))
    return cur.length ? cur.map((m) => m.ends_on).sort()[0] : ""
  }
  const paidOf = (custId: string) =>
    memberships.filter((m) => m.customer === custId && m.paid).reduce((sum, m) => sum + (m.amount || 0), 0)
  const countOf = (custId: string) => memberships.filter((m) => m.customer === custId).length

  function exportMembers() {
    downloadCsv(
      `members-${new Date().toISOString().slice(0, 10)}`,
      memberShown.map((c) => t(c.label)),
      memberList.map((c) => memberShown.map((col) =>
        (col.id === "price" ? priceOf(c.name)
          : col.id === "membership" ? currentPlansOf(c.name).join(", ")
          : col.id === "visits" ? visitsOf(c.name)
          : col.id === "visits_left" ? (visitsLeftOf(c.name) ?? "")
          : col.id === "valid_until" ? validUntilOf(c.name)
          : col.id === "paid" ? paidOf(c.name)
          : col.id === "count" ? countOf(c.name)
          : col.csv(c)) as string | number | null)),
    )
  }
  const visibleMembers = memberList.slice(memberPage * 10, memberPage * 10 + 10)
  const histShown = HISTORY_COLUMNS.filter((c) => !hiddenHistCols.has(c.id))
  const histKinds = [...new Set((ledger?.entries ?? []).map((e) => e.kind))]
  const histStatuses = [...new Set((ledger?.entries ?? []).map((e) => e.status).filter(Boolean))] as string[]
  const histEntries = (ledger?.entries ?? []).filter((e) => {
    const q = histQuery.trim().toLowerCase()
    if (q && !`${e.at} ${t(e.kind)} ${e.detail} ${e.status ?? ""}`.toLowerCase().includes(q)) return false
    if (histKind && e.kind !== histKind) return false
    if (histStatus && (e.status ?? "") !== histStatus) return false
    return true
  })
  function exportHistory() {
    downloadCsv(
      `history-${new Date().toISOString().slice(0, 10)}`,
      histShown.map((c) => t(c.label)),
      histEntries.map((e) => histShown.map((col) =>
        (col.id === "date" ? e.at.slice(0, 10)
          : col.id === "type" ? t(e.kind)
          : col.id === "detail" ? e.detail
          : col.id === "visits_left" ? (e.visits_left ?? "")
          : col.id === "status" ? (e.status ? t(e.status) : "")
          : col.id === "charged" ? e.charged
          : col.id === "gst" ? (e.tax_amount ?? 0)
          : e.collected) as string | number | null)),
    )
  }
  const visibleEntries = histEntries.slice(histPage * 20, histPage * 20 + 20)
  function pagerRow(page: number, setPage: (n: number) => void, total: number, size: number) {
    if (page === 0 && total <= size) return null
    return (
      <div className="mt-3 flex items-center justify-between text-sm text-zinc-500">
        <span>{t("Page {n}", { n: page + 1 })}</span>
        <div className="flex gap-2">
          <Button variant="outline" disabled={page === 0} onClick={() => setPage(Math.max(0, page - 1))}>
            {t("Prev")}
          </Button>
          <Button variant="outline" disabled={(page + 1) * size >= total} onClick={() => setPage(page + 1)}>
            {t("Next")}
          </Button>
        </div>
      </div>
    )
  }

  const actionPanelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (renewTarget || freezeTarget || transferTarget || refundTarget || upTarget) {
      actionPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" })
    }
  }, [renewTarget, freezeTarget, transferTarget, refundTarget, upTarget])
  const clearActionPanels = () => {
    setRenewTarget(null)
    setFreezeTarget(null)
    setTransferTarget(null)
    setRefundTarget(null)
    setUpTarget(null)
  }
  const startRenew = (m: ActiveMembership) => {
    clearActionPanels()
    setRenewTarget(m)
    setRenewMode("Cash")
    setRenewNetwork("")
    setRenewLast4("")
    setRenewReference("")
  }
  async function confirmRenew() {
    if (!renewTarget) return
    setRenewBusy(true)
    try {
      await call("pms_master.recreation.renew_membership", {
        membership: renewTarget.name, mode: renewMode,
        ...(renewReference.trim() ? { payment_reference: renewReference.trim() } : {}),
        ...cardArgs(renewMode, renewNetwork, renewLast4),
      })
      setRenewTarget(null)
      load()
      onChanged?.()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setRenewBusy(false)
    }
  }
  const startFreeze = (m: ActiveMembership) => {
    clearActionPanels()
    setFreezeTarget(m)
    setFreezeUntil(todayPlus(7))
  }
  async function confirmFreeze() {
    if (!freezeTarget || !freezeUntil) return
    setFreezeBusy(true)
    try {
      await call("pms_master.recreation.freeze_membership", {
        membership: freezeTarget.name, until: freezeUntil,
      })
      setFreezeTarget(null)
      load()
      onChanged?.()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setFreezeBusy(false)
    }
  }
  const startUnfreeze = (m: ActiveMembership) =>
    call("pms_master.recreation.unfreeze_membership", { membership: m.name })
      .then(() => { load(); onChanged?.() })
      .catch((e) => onError(serverError(e)))
  const startTransfer = (m: ActiveMembership) => {
    clearActionPanels()
    setTransferTarget(m)
    setTransferCustId("")
  }
  async function confirmTransfer() {
    if (!transferTarget || !transferCustId) return
    setTransferBusy(true)
    try {
      await call("pms_master.recreation.transfer_membership", {
        membership: transferTarget.name, customer: transferCustId,
      })
      setTransferTarget(null)
      load()
      onChanged?.()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setTransferBusy(false)
    }
  }
  const startRefund = (m: ActiveMembership) => {
    clearActionPanels()
    setRefundTarget(m)
    setRefundMode("Cash")
    setRefundNetwork("")
    setRefundLast4("")
    setRefundReference("")
  }
  async function confirmRefund() {
    if (!refundTarget) return
    setRefundBusy(true)
    try {
      await call("pms_master.recreation.refund_membership", {
        membership: refundTarget.name, mode: refundMode,
        ...(refundReference.trim() ? { payment_reference: refundReference.trim() } : {}),
        ...cardArgs(refundMode, refundNetwork, refundLast4),
      })
      setRefundTarget(null)
      load()
      onChanged?.()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setRefundBusy(false)
    }
  }
  const startUpgrade = (m: ActiveMembership) => {
    clearActionPanels()
    setUpTarget(m)
    setUpPlanId("")
    setUpMode("Cash")
    setUpNetwork("")
    setUpLast4("")
    setUpReference("")
  }
  const upPlanObj = plans.find((pl) => pl.name === upPlanId)
  const upCredit = (() => {
    if (!upTarget) return 0
    const total = (Date.parse(upTarget.ends_on) - Date.parse(upTarget.starts_on)) / 86400000 + 1
    const remaining = (Date.parse(upTarget.ends_on) - Date.parse(todayPlus(0))) / 86400000 + 1
    return total > 0 ? Math.round(((upTarget.amount || 0) * remaining / total) * 100) / 100 : 0
  })()
  async function confirmUpgrade() {
    if (!upTarget || !upPlanId) return
    setUpBusy(true)
    try {
      await call("pms_master.recreation.upgrade_membership", {
        membership: upTarget.name, new_plan: upPlanId, mode: upMode,
        ...(upReference.trim() ? { payment_reference: upReference.trim() } : {}),
        ...cardArgs(upMode, upNetwork, upLast4),
      })
      setUpTarget(null)
      load()
      onChanged?.()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setUpBusy(false)
    }
  }
  async function doCancelM() {
    if (!confirmCancelM) return
    setActing(true)
    try {
      await call("pms_master.recreation.cancel_membership", { membership: confirmCancelM.name })
      load()
      onChanged?.()
    } catch (e) {
      onError(serverError(e))
    } finally {
      setActing(false)
      setConfirmCancelM(null)
    }
  }
  return (
    <div className="space-y-4">
    <Card>
      <CardHeader className="flex-wrap gap-x-4 gap-y-2">
        <CardTitle>{t("Members")}</CardTitle>
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput density="sm" className="w-56"
            value={memberQuery}
            placeholder={t("Name or phone…")}
            onChange={(e) => {
              setMemberQuery(e.target.value)
              const needle = e.target.value.trim().toLowerCase()
              if (customer && !customers.some(
                (c) => c.name === customer && `${c.full_name} ${c.phone ?? ""}`.toLowerCase().includes(needle))) {
                onCustomerChange("")
              }
            }}
          />
          <Select density="sm" fluid value={memberStatus}
            onChange={(e) => setMemberStatus(e.target.value)}
          >
            <option value="">{t("{label}: all", { label: t("Membership") })}</option>
            <option value="active">{t("With active membership")}</option>
            <option value="upcoming">{t("Upcoming only")}</option>
            <option value="none">{t("No membership")}</option>
            <option value="past">{t("Past membership only")}</option>
          </Select>
          <ExportColumns
            onExport={exportMembers}
            exportDisabled={memberList.length === 0}
            open={memberColsOpen}
            onToggleOpen={() => setMemberColsOpen((o) => !o)}
            columns={MEMBER_COLUMNS}
            hidden={hiddenMemberCols}
            onToggleCol={(id) => toggleColIn(setHiddenMemberCols, MEMBER_COLS_KEY, MEMBER_COLUMNS.length, id)}
          />
          <Button onClick={() => setCustSheet("new")}>
            <Plus className="size-4" aria-hidden />{t("Add customer")}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {memberList.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                  {memberShown.map((c) => (
                    <th key={c.id} className={`py-2 pr-4${["price", "visits", "visits_left", "paid", "count"].includes(c.id) ? " text-right" : ""}`}>{t(c.label)}</th>
                  ))}
                  <th className="sticky right-0 border-l border-zinc-100 bg-white py-2 pr-4 pl-2"><span className="sr-only">{t("Edit")}</span></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100">
                {visibleMembers.map((c) => (
                  <tr key={c.name} onClick={() => onCustomerChange(c.name)}
                    className={cn("cursor-pointer hover:bg-zinc-50", customer === c.name && "bg-brand-50")}>
                    {!hiddenMemberCols.has("customer") && <td className="py-2.5 pr-4 font-medium">{c.full_name}</td>}
                    {!hiddenMemberCols.has("phone") && <td className="py-2.5 pr-4 text-zinc-500">{c.phone || "-"}</td>}
                    {!hiddenMemberCols.has("membership") && <td className="py-2.5 pr-4 text-zinc-500">{currentPlansOf(c.name).join(", ") || "—"}</td>}
                    {!hiddenMemberCols.has("price") && <td className="whitespace-nowrap py-2.5 pr-4 text-right tabular-nums">{priceLabelOf(c.name) || "—"}</td>}
                    {!hiddenMemberCols.has("visits") && <td className="py-2.5 pr-4 text-right tabular-nums">{visitsOf(c.name)}</td>}
                    {!hiddenMemberCols.has("visits_left") && <td className="py-2.5 pr-4 text-right tabular-nums">{visitsLeftOf(c.name) ?? "—"}</td>}
                    {!hiddenMemberCols.has("valid_until") && <td className="whitespace-nowrap py-2.5 pr-4">{validUntilOf(c.name) || "—"}</td>}
                    {!hiddenMemberCols.has("paid") && <td className="py-2.5 pr-4 text-right tabular-nums">{paidOf(c.name) ? fmtMoney(paidOf(c.name)) : "-"}</td>}
                    {!hiddenMemberCols.has("since") && <td className="whitespace-nowrap py-2.5 pr-4 text-zinc-500">{(c.creation || "").slice(0, 10) || "-"}</td>}
                    {!hiddenMemberCols.has("count") && <td className="py-2.5 pr-4 text-right tabular-nums">{countOf(c.name)}</td>}
                    <td className="sticky right-0 border-l border-zinc-100 bg-inherit py-2.5 pr-4 pl-2 text-right">
                      <Button variant="ghost"
                        onClick={() => { onCustomerChange(c.name); setPanelOpen(true) }}>
                        <Pencil className="size-4" aria-hidden />{t("Edit")}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-zinc-500">{t("No matching customer. Add a new customer or clear the search.")}</p>
        )}
        {pagerRow(memberPage, setMemberPage, memberList.length, 10)}
        {!customer && (
          <p className="text-sm text-zinc-500">{t("Select a customer from the list.")}</p>
        )}
      </CardContent>
    </Card>
    <Card>
      <CardHeader className="flex-wrap gap-x-4 gap-y-2">
        <CardTitle>{t("History")}</CardTitle>
        {selected && (
          <span className="text-sm text-zinc-500">{selected.full_name} · {selected.phone || "-"}</span>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput density="sm" className="w-56"
            value={histQuery}
            placeholder={t("Search history…")}
            onChange={(e) => setHistQuery(e.target.value)}
          />
          <Select density="sm" fluid value={histKind}
            onChange={(e) => setHistKind(e.target.value)}
          >
            <option value="">{t("{label}: all", { label: t("Type") })}</option>
            {histKinds.map((k) => <option key={k} value={k}>{t(k)}</option>)}
          </Select>
          {histStatuses.length > 0 && (
            <Select density="sm" fluid value={histStatus}
              onChange={(e) => setHistStatus(e.target.value)}
            >
              <option value="">{t("{label}: all", { label: t("Status") })}</option>
              {histStatuses.map((s) => <option key={s} value={s}>{t(s)}</option>)}
            </Select>
          )}
          <ExportColumns
            onExport={exportHistory}
            exportDisabled={histEntries.length === 0}
            open={histColsOpen}
            onToggleOpen={() => setHistColsOpen((o) => !o)}
            columns={HISTORY_COLUMNS}
            hidden={hiddenHistCols}
            onToggleCol={(id) => toggleColIn(setHiddenHistCols, HISTORY_COLS_KEY, HISTORY_COLUMNS.length, id)}
          />
        </div>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {customer ? (
          ledger ? (
            <>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                    {histShown.map((c) => (
                      <th key={c.id} className={`py-2 pr-4${["charged", "gst", "collected", "visits_left"].includes(c.id) ? " text-right" : ""}`}>{t(c.label)}</th>
                    ))}
                    <th className="py-2 pr-4"><span className="sr-only">{t("Receipt")}</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {visibleEntries.map((e) => (
                    <tr key={e.ref} className="hover:bg-zinc-50">
                      {!hiddenHistCols.has("date") && <td className="whitespace-nowrap py-2.5 pr-4">{e.at.slice(0, 10)}</td>}
                      {!hiddenHistCols.has("type") && <td className="whitespace-nowrap py-2.5 pr-4 font-medium">{t(e.kind)}</td>}
                      {!hiddenHistCols.has("detail") && <td className="py-2.5 pr-4">{e.detail}</td>}
                      {!hiddenHistCols.has("visits_left") && <td className="py-2.5 pr-4 text-right tabular-nums">{e.visits_left ?? "—"}</td>}
                      {!hiddenHistCols.has("status") && <td className="whitespace-nowrap py-2.5 pr-4">{e.status ? t(e.status) : "—"}</td>}
                      {!hiddenHistCols.has("charged") && <td className="py-2.5 pr-4 text-right tabular-nums">{e.charged ? fmtMoney(e.charged) : "-"}</td>}
                      {!hiddenHistCols.has("gst") && <td className="py-2.5 pr-4 text-right tabular-nums">{e.tax_amount ? fmtMoney(e.tax_amount) : "-"}</td>}
                      {!hiddenHistCols.has("collected") && <td className="py-2.5 pr-4 text-right tabular-nums">{e.collected ? fmtMoney(e.collected) : "-"}</td>}
                      <td className="py-2.5 pr-4 text-right">
                        {e.collected > 0 && (
                          <Button variant="ghost" onClick={() => navigate(`/recreation/receipt/${encodeURIComponent(e.ref)}`)}>
                            <Printer className="size-4" aria-hidden />{t("Receipt")}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {histEntries.length === 0 && (
              <p className="text-sm text-zinc-500">{t("No matching history.")}</p>
            )}
            <p className="text-zinc-600">
              {t("Charged {v0} · collected {v1} · owed {v2}", {
                v0: String(fmtMoney(ledger.charged)), v1: String(fmtMoney(ledger.collected)), v2: String(fmtMoney(ledger.owed)),
              })}
            </p>
              {pagerRow(histPage, setHistPage, histEntries.length, 20)}
            </>
          ) : (
            <p className="text-sm text-zinc-500">{t("Loading…")}</p>
          )
        ) : (
          <p className="text-sm text-zinc-500">{t("Select a customer from the list.")}</p>
        )}
      </CardContent>
    </Card>
    {panelOpen && selected && (
      <Sheet
        title={selected.full_name}
        description={`${t("Phone")} ${selected.phone || "-"}`}
        onClose={() => setPanelOpen(false)}
        footer={(
          <div className="flex justify-end">
            <Button variant="outline" onClick={() => setPanelOpen(false)}>
              <X className="size-4" aria-hidden />{t("Close")}
            </Button>
          </div>
        )}
      >
        <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline"
                onClick={() => {
                  if (pass) { setPass(null); setPassCopied(false); return }
                  call<{ code: string; qr: string; expires_on?: string | null }>("pms_master.recreation.entry_pass", { customer })
                    .then(setPass).catch((e) => onError(serverError(e)))
                }}>
                <QrCode className="size-4" aria-hidden />
                {pass ? t("Hide pass") : t("Show pass")}
              </Button>
              {selected && (
                <Button variant="outline" onClick={() => setCustSheet(selected)}>
                  <Pencil className="size-4" aria-hidden />
                  {t("Edit customer")}
                </Button>
              )}
            </div>
            {pass && (
              <div className="flex items-start gap-4 rounded-xl border border-zinc-200 px-3 py-3">
                <img src={pass.qr} alt={t("Recreation pass")} className="size-36 shrink-0" />
                <div className="min-w-0 space-y-2">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Pass code")}</p>
                    <p className="mt-1 flex flex-wrap items-center gap-2">
                      <code className="break-all text-sm font-medium text-zinc-800">{pass.code}</code>
                      <Button variant="outline" size="sm"
                        onClick={() => {
                          navigator.clipboard.writeText(pass.code)
                          setPassCopied(true)
                          setTimeout(() => setPassCopied(false), 1500)
                        }}>
                        {passCopied
                          ? <><Check className="size-3.5" aria-hidden />{t("Copied")}</>
                          : <><Copy className="size-3.5" aria-hidden />{t("Copy")}</>}
                      </Button>
                    </p>
                  </div>
                  {pass.expires_on && (
                    <p className="text-sm">
                      <span className="text-zinc-500">{t("Valid until")} </span>
                      <span className="font-medium tabular-nums">{pass.expires_on}</span>
                    </p>
                  )}
                  <p className="text-xs text-zinc-500">{t("Scan this pass at the facility desk to check in.")}</p>
                </div>
              </div>
            )}
            <MembershipSummary
              memberships={memberships}
              customer={customer}
              plans={plans}
              onRenew={startRenew}
              onCancel={setConfirmCancelM}
              onFreeze={startFreeze}
              onUnfreeze={startUnfreeze}
              onTransfer={startTransfer}
              onRefund={startRefund}
              onUpgrade={startUpgrade}
              onSuspend={(m) => { call("pms_master.recreation.suspend_membership", { membership: m.name }).then(() => { load(); onChanged?.() }).catch((e) => onError(serverError(e))) }}
              onResume={(m) => { call("pms_master.recreation.resume_membership", { membership: m.name }).then(() => { load(); onChanged?.() }).catch((e) => onError(serverError(e))) }}
            />
            <div ref={actionPanelRef} className="scroll-mt-4 space-y-4">
            {renewTarget && (
              <div className="space-y-2 rounded-xl border border-brand-300 bg-brand-50/40 px-3 py-2">
                <p className="text-sm font-medium">
                  {t("Renew {plan}", { plan: renewTarget.plan_name })}
                </p>
                {servicesRate != null && (
                  <p className="text-sm font-medium text-zinc-800">
                    {t("{net} + {tax} GST = {gross} payable", {
                      net: fmtMoney(plans.find((pl) => pl.name === renewTarget.plan)?.price ?? renewTarget.amount),
                      tax: fmtMoney(Math.round((plans.find((pl) => pl.name === renewTarget.plan)?.price ?? renewTarget.amount) * servicesRate) / 100),
                      gross: fmtMoney((plans.find((pl) => pl.name === renewTarget.plan)?.price ?? renewTarget.amount) + Math.round((plans.find((pl) => pl.name === renewTarget.plan)?.price ?? renewTarget.amount) * servicesRate) / 100),
                    })}
                  </p>
                )}
                <Select density="md" value={renewMode} onChange={(e) => setRenewMode(e.target.value)}
                  aria-label={t("Paid by")}>
                  {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
                </Select>
                {isCard(renewMode) && (
                  <CardNetworkPicker size="md" network={renewNetwork} last4={renewLast4}
                    onChange={(patch) => {
                      if (patch.network !== undefined) setRenewNetwork(patch.network)
                      if (patch.last4 !== undefined) setRenewLast4(patch.last4)
                    }} />
                )}
                <Field label={t("Remark")}>
                  <Input density="md" value={renewReference}
                    onChange={(e) => setRenewReference(e.target.value)}
                    placeholder={renewMode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
                </Field>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setRenewTarget(null)}>
                    <X className="size-4" aria-hidden />{t("Cancel")}
                  </Button>
                  <Button size="sm" disabled={renewBusy || !!cardProblem(renewMode, renewNetwork, renewLast4)}
                    onClick={confirmRenew}>
                    <RefreshCw className="size-4" aria-hidden />{t("Renew")}
                  </Button>
                </div>
              </div>
            )}
          {freezeTarget && (
            <div className="space-y-2 rounded-xl border border-brand-300 bg-brand-50/40 px-3 py-2">
              <p className="text-sm font-medium">{t("Freeze {plan}", { plan: freezeTarget.plan_name })}</p>
              <Field label={t("Frozen until")}>
                <Input density="md" type="date" value={freezeUntil} min={todayPlus(1)}
                  onChange={(e) => setFreezeUntil(e.target.value)} />
              </Field>
              <p className="text-xs text-zinc-500">
                {t("Entry pauses until this date. The end date extends by the frozen days.")}
              </p>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setFreezeTarget(null)}><X className="size-4" aria-hidden />{t("Cancel")}</Button>
                <Button size="sm" disabled={freezeBusy || !freezeUntil} onClick={confirmFreeze}>
                  <Snowflake className="size-4" aria-hidden />{t("Freeze")}
                </Button>
              </div>
            </div>
          )}
          {transferTarget && (
            <div className="space-y-2 rounded-xl border border-brand-300 bg-brand-50/40 px-3 py-2">
              <p className="text-sm font-medium">{t("Transfer {plan}", { plan: transferTarget.plan_name })}</p>
              <Select density="md" value={transferCustId} onChange={(e) => setTransferCustId(e.target.value)}
                aria-label={t("Customer")}>
                <option value="">{t("Customer")}</option>
                {customers.filter((c) => c.name !== transferTarget.customer).map((c) => (
                  <option key={c.name} value={c.name}>{customerLabel(c)}</option>
                ))}
              </Select>
              <p className="text-xs text-zinc-500">{t("Usage history stays with the original customer.")}</p>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setTransferTarget(null)}><X className="size-4" aria-hidden />{t("Cancel")}</Button>
                <Button size="sm" disabled={transferBusy || !transferCustId} onClick={confirmTransfer}>
                  <ArrowRightLeft className="size-4" aria-hidden />{t("Transfer")}
                </Button>
              </div>
            </div>
          )}
          {refundTarget && (
            <div className="space-y-2 rounded-xl border border-brand-300 bg-brand-50/40 px-3 py-2">
              <p className="text-sm font-medium">{t("Refund {plan}", { plan: refundTarget.plan_name })}</p>
              <p className="text-sm text-zinc-600">
                {refundTarget.tax_amount ? t("Refund (incl. GST)") : t("Refund")} {fmtMoney((refundTarget.amount || 0) + (refundTarget.tax_amount || 0))}
              </p>
              <Select density="md" value={refundMode} onChange={(e) => setRefundMode(e.target.value)}
                aria-label={t("Paid by")}>
                {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
              </Select>
              {isCard(refundMode) && (
                <CardNetworkPicker size="md" network={refundNetwork} last4={refundLast4}
                  onChange={(patch) => {
                    if (patch.network !== undefined) setRefundNetwork(patch.network)
                    if (patch.last4 !== undefined) setRefundLast4(patch.last4)
                  }} />
              )}
              <Field label={t("Remark")}>
                <Input density="md" value={refundReference}
                  onChange={(e) => setRefundReference(e.target.value)}
                  placeholder={refundMode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
              </Field>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setRefundTarget(null)}><X className="size-4" aria-hidden />{t("Cancel")}</Button>
                <Button variant="danger" size="sm" disabled={refundBusy || !!cardProblem(refundMode, refundNetwork, refundLast4)}
                  onClick={confirmRefund}>
                  <Undo2 className="size-4" aria-hidden />{t("Refund")}
                </Button>
              </div>
            </div>
          )}
          {upTarget && (
            <div className="space-y-2 rounded-xl border border-brand-300 bg-brand-50/40 px-3 py-2">
              <p className="text-sm font-medium">{t("Upgrade {plan}", { plan: upTarget.plan_name })}</p>
              <Select density="md" value={upPlanId} onChange={(e) => setUpPlanId(e.target.value)}
                aria-label={t("Plan")}>
                <option value="">{t("Plan")}</option>
                {plans.filter((pl) => !pl.disabled && pl.name !== upTarget.plan).map((pl) => (
                  <option key={pl.name} value={pl.name}>{pl.plan_name} · {pl.period} · {fmtMoney(pl.price)}</option>
                ))}
              </Select>
              {upPlanObj && (
                <p className="text-sm text-zinc-600">
                  {servicesRate != null
                    ? t("Credit {credit} · Due {due} + {tax} GST = {gross} payable", {
                        credit: fmtMoney(upCredit),
                        due: fmtMoney(Math.max(upPlanObj.price - upCredit, 0)),
                        tax: fmtMoney(Math.round(Math.max(upPlanObj.price - upCredit, 0) * servicesRate) / 100),
                        gross: fmtMoney(Math.max(upPlanObj.price - upCredit, 0) + Math.round(Math.max(upPlanObj.price - upCredit, 0) * servicesRate) / 100),
                      })
                    : t("Credit {credit} · Due {due}", {
                        credit: fmtMoney(upCredit),
                        due: fmtMoney(Math.max(upPlanObj.price - upCredit, 0)),
                      })}
                </p>
              )}
              <Select density="md" value={upMode} onChange={(e) => setUpMode(e.target.value)}
                aria-label={t("Paid by")}>
                {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
              </Select>
              {isCard(upMode) && (
                <CardNetworkPicker size="md" network={upNetwork} last4={upLast4}
                  onChange={(patch) => {
                    if (patch.network !== undefined) setUpNetwork(patch.network)
                    if (patch.last4 !== undefined) setUpLast4(patch.last4)
                  }} />
              )}
              <Field label={t("Remark")}>
                <Input density="md" value={upReference}
                  onChange={(e) => setUpReference(e.target.value)}
                  placeholder={upMode === "Cash" ? t("Remark (optional)") : t("Card slip / transfer ref (optional)")} />
              </Field>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setUpTarget(null)}><X className="size-4" aria-hidden />{t("Cancel")}</Button>
                <Button size="sm" disabled={upBusy || !upPlanId || !!cardProblem(upMode, upNetwork, upLast4)}
                  onClick={confirmUpgrade}>
                  <TrendingUp className="size-4" aria-hidden />{t("Upgrade")}
                </Button>
              </div>
            </div>
          )}
            </div>
          <div className="space-y-2 border-t border-zinc-100 pt-3">
            <h3 className="text-sm font-semibold">{t("Sell membership")}</h3>
            <SellMembershipForm
              servicesRate={servicesRate}
              customers={customers}
              plans={plans}
              memberships={memberships}
              facilities={facilities}
              payModes={payModes}
              customer={customer}
              onSold={() => load()}
            />
          </div>
        </div>
      </Sheet>
    )}
    {custSheet && (
      <CustomerSheet
        key={custSheet === "new" ? "new" : custSheet.name}
        customer={custSheet === "new" ? null : custSheet}
        property={property}
        onClose={() => setCustSheet(null)}
        onSaved={(savedName) => {
          const wasNew = custSheet === "new"
          setCustSheet(null)
          load()
          onChanged?.()
          if (wasNew) { onCustomerChange(savedName); setPanelOpen(true) }
        }}
        onDeleted={() => { setCustSheet(null); onCustomerChange(""); load(); onChanged?.() }}
      />
    )}
    {confirmCancelM && (
      <ConfirmAction
        title={t("Cancel membership?")}
        description={t("The pass stops working from now on. Visits and payments stay in the history, and a new membership can be sold instead.")}
        confirmLabel={t("Cancel membership")}
        busy={acting}
        onClose={() => setConfirmCancelM(null)}
        onConfirm={doCancelM}
      />
    )}
    </div>
  )
}

interface ReportData {
  from_date: string; to_date: string
  attendance: { total: number; by_day: Record<string, number> }
  by_facility: Record<string, { visits: number; revenue: number; tax?: number }>
  use: { guest: number; external: number }
  revenue: { guest: number; external: number; membership: number; external_total: number; tax_collected?: number }
  commission?: { therapist: string; therapist_name: string | null; percent: number; bookings: number; base: number; amount: number }[]
  memberships: { active: number; expired: number; cancelled_amount: number; cancelled_count: number; advance_amount: number; unearned_amount: number; expiring_soon: { name: string; customer_name: string; plan_name: string; ends_on: string }[] }
}

function Report({ property, onError }: { property: string; onError: (e: string) => void }) {
  const { t } = useT()
  const today = todayPlus(0)
  const [from, setFrom] = useState(today.slice(0, 8) + "01")
  const [to, setTo] = useState(today)
  const [data, setData] = useState<ReportData | null>(null)
  useEffect(() => {
    call<ReportData>("pms_master.recreation.report", { property, from_date: from, to_date: to })
      .then(setData).catch((e) => onError(serverError(e)))
  }, [property, from, to, onError])
  const facRows = Object.entries(data?.by_facility ?? {})
  const facTotals = facRows.reduce(
    (a, [, f]) => ({ visits: a.visits + f.visits, revenue: a.revenue + f.revenue, tax: a.tax + (f.tax ?? 0) }),
    { visits: 0, revenue: 0, tax: 0 })
  return (
    <Card>
      <CardContent className="space-y-4 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-sm text-zinc-500">
            <span className="text-xs">{t("From")}</span>
            <Input density="sm" fluid type="date" aria-label={t("From")} value={from} onChange={(e) => setFrom(e.target.value)} />
            <span className="text-xs">{t("to")}</span>
            <Input density="sm" fluid type="date" aria-label={t("To")} value={to} onChange={(e) => setTo(e.target.value)} />
            {(from !== today.slice(0, 8) + "01" || to !== today) && (
              <button
                className="text-xs text-zinc-400 hover:text-zinc-600"
                onClick={() => {
                  setFrom(today.slice(0, 8) + "01")
                  setTo(today)
                }}
              >
                {t("Clear")}
              </button>
            )}
          </div>
        </div>
        {data && (
          <>
            <div className="space-y-1">
              <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Attendance & memberships")}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <Figure label={t("Visits")} value={String(data.attendance.total)} />
                <Figure label={t("Hotel guests / outside")} value={`${data.use.guest} / ${data.use.external}`} />
                <Figure label={t("Active memberships")} value={String(data.memberships.active)} />
                <Figure label={t("Expired memberships")} value={String(data.memberships.expired)} />
                <Figure label={t("Ending in 7 days")} value={String(data.memberships.expiring_soon.length)} />
              </div>
            </div>
            <div className="space-y-1">
              <p className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Money")}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <Figure label={t("Revenue from guests (folio)")} value={String(fmtMoney(data.revenue.guest))} />
                <Figure label={t("Walk-in cash sales")} value={String(fmtMoney(data.revenue.external))} />
                <Figure label={t("Membership fees")} value={String(fmtMoney(data.revenue.membership))} />
                <Figure label={t("Outside customers — total")} value={String(fmtMoney(data.revenue.external_total))} />
                <Figure label={t("GST collected")} value={String(fmtMoney(data.revenue.tax_collected ?? 0))} />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-brand-50 px-3 py-2.5">
              <span className="font-medium">{t("Total incl. GST")}</span>
              <span className="text-base font-semibold tabular-nums">
                {fmtMoney(data.revenue.guest + data.revenue.external_total + (data.revenue.tax_collected ?? 0))}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-4">{t("Facility")}</th>
                    <th className="py-2 pr-4 text-right">{t("Visits")}</th>
                    <th className="py-2 pr-4 text-right">{t("Revenue")}</th>
                    <th className="py-2 pr-4 text-right">{t("GST")}</th>
                    <th className="py-2 pr-4 text-right">{t("Total")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {facRows.map(([name, f]) => (
                    <tr key={name} className="hover:bg-zinc-50">
                      <td className="py-2.5 pr-4">{name}</td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{f.visits}</td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(f.revenue)}</td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(f.tax ?? 0)}</td>
                      <td className="py-2.5 pr-4 text-right font-medium tabular-nums">{fmtMoney(f.revenue + (f.tax ?? 0))}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-zinc-200 font-semibold">
                    <td className="py-2.5 pr-4">{t("Total")}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">{facTotals.visits}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(facTotals.revenue)}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(facTotals.tax)}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(facTotals.revenue + facTotals.tax)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {data.commission && data.commission.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Therapist commission")}</p>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                        <th className="py-2 pr-4">{t("Therapist")}</th>
                        <th className="py-2 pr-4 text-right">{t("Completed")}</th>
                        <th className="py-2 pr-4 text-right">{t("Base")}</th>
                        <th className="py-2 pr-4 text-right">{t("Rate")}</th>
                        <th className="py-2 pr-4 text-right">{t("Commission")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100">
                      {data.commission.map((c) => (
                        <tr key={c.therapist} className="hover:bg-zinc-50">
                          <td className="py-2.5 pr-4 font-medium">{c.therapist_name ?? c.therapist}</td>
                          <td className="py-2.5 pr-4 text-right tabular-nums">{c.bookings}</td>
                          <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(c.base)}</td>
                          <td className="py-2.5 pr-4 text-right tabular-nums">{c.percent}%</td>
                          <td className="py-2.5 pr-4 text-right font-medium tabular-nums">{fmtMoney(c.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                    <tfoot>
                      <tr className="border-t border-zinc-200 font-semibold">
                        <td className="py-2.5 pr-4">{t("Total")}</td>
                        <td className="py-2.5 pr-4 text-right tabular-nums">
                          {data.commission.reduce((a, c) => a + c.bookings, 0)}
                        </td>
                        <td className="py-2.5 pr-4 text-right tabular-nums">
                          {fmtMoney(data.commission.reduce((a, c) => a + c.base, 0))}
                        </td>
                        <td className="py-2.5 pr-4" />
                        <td className="py-2.5 pr-4 text-right tabular-nums">
                          {fmtMoney(data.commission.reduce((a, c) => a + c.amount, 0))}
                        </td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}
            {(data.memberships.cancelled_amount ?? 0) > 0 && (
            <p className="text-sm text-zinc-600">
              {t("Cancelled membership sales (kept, no refund)")} ({data.memberships.cancelled_count}): {fmtMoney(data.memberships.cancelled_amount)}
            </p>
          )}
          {(data.memberships.advance_amount ?? 0) > 0 && (
            <p className="text-sm text-zinc-600">
              {t("Paid memberships not yet started (advance)")}: {fmtMoney(data.memberships.advance_amount)}
            </p>
          )}
          {(data.memberships.unearned_amount ?? 0) > 0 && (
            <p className="text-sm text-zinc-600">
              {t("Unearned membership income")}: {fmtMoney(data.memberships.unearned_amount)}
            </p>
          )}
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Visits by day")}</p>
                {Object.entries(data.attendance.by_day).length ? (
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                        <th className="py-1.5 pr-4">{t("Day")}</th>
                        <th className="py-1.5 pr-4 text-right">{t("Visits")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100">
                      {Object.entries(data.attendance.by_day).map(([d, n]) => (
                        <tr key={d}>
                          <td className="py-1.5 pr-4">{d}</td>
                          <td className="py-1.5 pr-4 text-right tabular-nums">{n}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <p className="text-sm text-zinc-500">—</p>
                )}
              </div>
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Ending in the next 7 days")}</p>
                {data.memberships.expiring_soon.length ? (
                  <ul className="space-y-0.5 text-sm">
                    {data.memberships.expiring_soon.map((m) => (
                      <li key={m.name}>{m.customer_name} · {m.plan_name} · {m.ends_on}</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-zinc-500">—</p>
                )}
              </div>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-zinc-200 px-3 py-2">
      <div className="text-xs font-medium uppercase tracking-wider text-zinc-500">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums text-zinc-900">{value}</div>
    </div>
  )
}

function FacilitySheet({ facility, property, onClose, onSaved }: {
  facility: Facility | null
  property: string
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [name, setName] = useState(facility?.facility_name ?? "")
  const [category, setCategory] = useState(facility?.category ?? "Gym")
  const [capacity, setCapacity] = useState(String(facility?.capacity ?? 20))
  const [access, setAccess] = useState(facility?.access ?? "Both")
  const [price, setPrice] = useState(String(facility?.price ?? 0))
  const [opens, setOpens] = useState((facility?.opens ?? "").slice(0, 5))
  const [closes, setCloses] = useState((facility?.closes ?? "").slice(0, 5))
  const [slot, setSlot] = useState(String(facility?.slot_minutes ?? 0))
  const [bookingMode, setBookingMode] = useState(facility?.booking_mode ?? "")
  const [description, setDescription] = useState(facility?.description ?? "")
  const [opDays, setOpDays] = useState<number[]>(() => parseDays(facility?.operating_days))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [confirmDel, setConfirmDel] = useState(false)

  const payload = (status: string) => ({
    property, facility_name: name.trim(), category,
    capacity: Number(capacity) || 1, access, price: Number(price) || 0,
    status, opens: opens || undefined, closes: closes || undefined,
    slot_minutes: Number(slot) || 0, name: facility?.name,
    booking_mode: bookingMode, description: description.trim(),
    operating_days: opDays.join(","),
  })

  async function runSave(status: string) {
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.save_facility", payload(status))
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () => runSave(facility?.status ?? "Open")
  const toggleStatus = () =>
    runSave(facility?.status === "Open" ? "Maintenance" : "Open")
  async function doDelete() {
    if (!facility) return
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.delete_facility", { name: facility.name })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  return (
    <>
    <Sheet
      title={facility ? t("Edit facility") : t("New facility")}
      onClose={onClose}
      footer={(
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {facility && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmDel(true)}>
                <Trash2 className="size-4 text-rose-500" aria-hidden />{t("Delete")}
              </Button>
            )}
            {facility && (
              <Button variant="ghost" disabled={busy} onClick={toggleStatus}>
                {facility.status === "Open"
                  ? <><Ban className="size-4" aria-hidden />{t("Deactivate")}</>
                  : <><Check className="size-4" aria-hidden />{t("Enable")}</>}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              <X className="size-4" aria-hidden />{t("Cancel")}
            </Button>
            <Button disabled={busy || !name.trim()} onClick={save}>
              {busy ? t("Saving…") : <><Check className="size-4" aria-hidden />{t("Save")}</>}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        {err && <Banner kind="error">{err}</Banner>}
        <Field label={t("Facility name")} required>
          <Input density="md" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Category")}>
            <Select density="md" value={category} onChange={(e) => setCategory(e.target.value)}>
              {["Gym", "Pool", "Spa", "Sauna", "Steam", "Yoga", "Court", "Other"].map((c) =>
                <option key={c} value={c}>{t(c)}</option>)}
            </Select>
          </Field>
          <Field label={t("Access")}>
            <Select density="md" value={access} onChange={(e) => setAccess(e.target.value)}>
              {["Both", "Complimentary", "Paid"].map((a) =>
                <option key={a} value={a}>{t(a)}</option>)}
            </Select>
          </Field>
          <Field label={t("Capacity")} required>
            <Input density="md" type="number" min={1} value={capacity}
              onChange={(e) => setCapacity(e.target.value)} />
          </Field>
          <Field label={t("Price {cur} (excl. GST)", { cur: cur() })}>
            <Input density="md" type="number" min={0} value={price}
              onChange={(e) => setPrice(e.target.value)} />
          </Field>
          <Field label={t("Opens")}>
            <Input density="md" type="time" value={opens} onChange={(e) => setOpens(e.target.value)} />
          </Field>
          <Field label={t("Closes")}>
            <Input density="md" type="time" value={closes} onChange={(e) => setCloses(e.target.value)} />
          </Field>
          <Field label={t("Session minutes")} hint={t("Pool, court or yoga sessions in this many minutes (0 = book any time).")}>
            <Input density="md" type="number" min={0} value={slot}
              onChange={(e) => setSlot(e.target.value)} />
          </Field>
          <Field label={t("Booking mode")}>
            <Select density="md" value={bookingMode} onChange={(e) => setBookingMode(e.target.value)}>
              <option value="">{t("Hybrid (all)")}</option>
              <option value="Appointment">{t("Appointment")}</option>
              <option value="Timed Session">{t("Timed Session")}</option>
              <option value="Walk-in Access">{t("Walk-in Access")}</option>
              <option value="Hybrid">{t("Hybrid")}</option>
            </Select>
          </Field>
          <Field label={t("Description")}>
            <Input density="md" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <fieldset className="flex flex-wrap gap-3 text-sm sm:col-span-2">
            <legend className="mb-1 text-zinc-500">{t("Operating days (none ticked: every day)")}</legend>
            {WEEKDAYS.map((w) => (
              <label key={w.d} className="flex items-center gap-1.5">
                <input type="checkbox" checked={opDays.includes(w.d)}
                  onChange={(e) => setOpDays((cur) => e.target.checked
                    ? [...cur, w.d] : cur.filter((x) => x !== w.d))} />
                {t(w.label)}
              </label>
            ))}
          </fieldset>
        </div>
      </div>
    </Sheet>
    {facility && confirmDel && (
      <ConfirmAction
        title={`${t("Delete")} ${facility.facility_name}`}
        description={t("This cannot be undone. If it is used by visits, bookings or treatments, the server will refuse — deactivate it instead.")}
        confirmLabel={t("Delete")}
        busy={busy}
        onClose={() => setConfirmDel(false)}
        onConfirm={doDelete}
      />
    )}
    </>
  )
}

function PlanSheet({ plan, property, facilities, treatments, onClose, onSaved }: {
  plan: Plan | null
  property: string
  facilities: Facility[]
  treatments: Spa["treatments"]
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useT()
  const [name, setName] = useState(plan?.plan_name ?? "")
  const [period, setPeriod] = useState(plan?.period ?? "Month")
  const [price, setPrice] = useState(String(plan?.price ?? 0))
  const [limit, setLimit] = useState(String(plan?.visit_limit ?? 0))
  const [picked, setPicked] = useState<string[]>(
    plan?.facilities ?? (plan?.facility ? [plan.facility] : []))
  const [pickedTreatments, setPickedTreatments] = useState<string[]>(plan?.treatments ?? [])
  const [treatDiscount, setTreatDiscount] = useState(String(plan?.treatment_discount_percent ?? 0))
  const [dailyLimit, setDailyLimit] = useState(String(plan?.daily_limit ?? 0))
  const [weeklyLimit, setWeeklyLimit] = useState(String(plan?.weekly_limit ?? 0))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [confirmDel, setConfirmDel] = useState(false)

  const payload = (disabled: number) => ({
    property, plan_name: name.trim(), period, price: Number(price) || 0,
    visit_limit: Number(limit) || 0, facilities: JSON.stringify(picked),
    treatments: JSON.stringify(pickedTreatments),
    treatment_discount_percent: Number(treatDiscount) || 0,
    daily_limit: Number(dailyLimit) || 0, weekly_limit: Number(weeklyLimit) || 0,
    disabled, name: plan?.name,
  })

  async function runSave(disabled: number) {
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.save_plan", payload(disabled))
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }
  const save = () => runSave(plan?.disabled ? 1 : 0)
  const toggleDisabled = () => runSave(plan?.disabled ? 0 : 1)
  async function doDelete() {
    if (!plan) return
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.delete_plan", { name: plan.name })
      onSaved()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  return (
    <>
    <Sheet
      title={plan ? t("Edit plan") : t("New plan")}
      onClose={onClose}
      footer={(
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {plan && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmDel(true)}>
                <Trash2 className="size-4 text-rose-500" aria-hidden />{t("Delete")}
              </Button>
            )}
            {plan && (
              <Button variant="ghost" disabled={busy} onClick={toggleDisabled}>
                {plan.disabled
                  ? <><Check className="size-4" aria-hidden />{t("Enable")}</>
                  : <><Ban className="size-4" aria-hidden />{t("Disable")}</>}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              <X className="size-4" aria-hidden />{t("Cancel")}
            </Button>
            <Button disabled={busy || !name.trim()} onClick={save}>
              {busy ? t("Saving…") : <><Check className="size-4" aria-hidden />{t("Save")}</>}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        {err && <Banner kind="error">{err}</Banner>}
        <Field label={t("Plan name")} required>
          <Input density="md" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("Period")}>
            <Select density="md" value={period} onChange={(e) => setPeriod(e.target.value)}>
              {["Day", "Week", "Month", "Year"].map((p) =>
                <option key={p} value={p}>{t(p)}</option>)}
            </Select>
          </Field>
          <Field label={t("Price {cur} (excl. GST)", { cur: cur() })} required>
            <Input density="md" type="number" min={0} value={price}
              onChange={(e) => setPrice(e.target.value)} />
          </Field>
          <Field label={t("Treatment discount %")} hint={t("Members pay this much less on treatments not covered by the plan.")}>
            <Input density="md" type="number" min={0} max={100} value={treatDiscount}
              onChange={(e) => setTreatDiscount(e.target.value)} />
          </Field>
          <Field label={t("Visit limit")} hint={t("0 means unlimited visits in the period.")}>
            <Input density="md" type="number" min={0} value={limit}
              onChange={(e) => setLimit(e.target.value)} />
          </Field>
          <Field label={t("Daily limit")} hint={t("0 = no daily cap.")}>
            <Input density="md" type="number" min={0} value={dailyLimit}
              onChange={(e) => setDailyLimit(e.target.value)} />
          </Field>
          <Field label={t("Weekly limit")} hint={t("0 = no weekly cap.")}>
            <Input density="md" type="number" min={0} value={weeklyLimit}
              onChange={(e) => setWeeklyLimit(e.target.value)} />
          </Field>
        </div>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-1 text-zinc-500">{t("Treatments covered (none ticked: treatments paid separately)")}</legend>
          {treatments.map((x) => (
            <label key={x.name} className="flex items-center gap-1.5">
              <input type="checkbox" checked={pickedTreatments.includes(x.name)}
                onChange={(e) => setPickedTreatments((cur) => e.target.checked
                  ? [...cur, x.name] : cur.filter((y) => y !== x.name))} />
              {x.treatment_name}
            </label>
          ))}
        </fieldset>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-1 text-zinc-500">{t("Opens (none ticked: every facility)")}</legend>
          {facilities.map((f) => (
            <label key={f.name} className="flex items-center gap-1.5">
              <input type="checkbox" checked={picked.includes(f.name)}
                onChange={(e) => setPicked((cur) => e.target.checked
                  ? [...cur, f.name] : cur.filter((x) => x !== f.name))} />
              {f.facility_name}
            </label>
          ))}
        </fieldset>
      </div>
    </Sheet>
    {plan && confirmDel && (
      <ConfirmAction
        title={`${t("Delete")} ${plan.plan_name}`}
        description={t("This cannot be undone. If memberships were sold on this plan, the server will refuse — disable it instead.")}
        confirmLabel={t("Delete")}
        busy={busy}
        onClose={() => setConfirmDel(false)}
        onConfirm={doDelete}
      />
    )}
    </>
  )
}

function CustomerSheet({ customer, property, onClose, onSaved, onDeleted }: {
  customer: Customer | null
  property: string
  onClose: () => void
  onSaved: (name: string) => void
  onDeleted?: () => void
}) {
  const { t } = useT()
  const loc = useLocale()
  const [fullName, setFullName] = useState(customer?.full_name ?? "")
  const [phone, setPhone] = useState(customer?.phone ?? "")
  const [idType, setIdType] = useState(customer?.id_type ?? "")
  const [idNumber, setIdNumber] = useState(customer?.id_number ?? "")
  const [nationality, setNationality] = useState(customer?.nationality ?? "")
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState("")
  const [confirmDel, setConfirmDel] = useState(false)

  async function save() {
    setBusy(true)
    setErr("")
    try {
      const out = await call<{ name: string }>("pms_master.recreation.register_customer", {
        property, full_name: fullName.trim(), phone: phone.trim(), name: customer?.name,
        id_type: idType || undefined, id_number: idNumber.trim() || undefined,
        nationality: nationality.trim() || undefined,
      })
      onSaved(out.name)
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
    }
  }
  async function doDelete() {
    if (!customer) return
    setBusy(true)
    setErr("")
    try {
      await call("pms_master.recreation.delete_customer", { name: customer.name })
      onDeleted?.()
    } catch (e) {
      setErr(serverError(e))
    } finally {
      setBusy(false)
      setConfirmDel(false)
    }
  }

  return (
    <>
    <Sheet
      title={customer ? t("Edit customer") : t("New customer")}
      onClose={onClose}
      footer={(
        <div className="flex items-center justify-between">
          <div className="flex gap-2">
            {customer && (
              <Button variant="ghost" disabled={busy} onClick={() => setConfirmDel(true)}>
                <Trash2 className="size-4 text-rose-500" aria-hidden />{t("Delete")}
              </Button>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>
              <X className="size-4" aria-hidden />{t("Cancel")}
            </Button>
            <Button disabled={busy || !fullName.trim() || !phone.trim() || (!!idNumber.trim() && !idType)} onClick={save}>
              {busy ? t("Saving…") : <><Check className="size-4" aria-hidden />{t("Save")}</>}
            </Button>
          </div>
        </div>
      )}
    >
      <div className="space-y-3">
        {err && <Banner kind="error">{err}</Banner>}
        <Field label={t("Customer name")} required>
          <Input density="md" value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </Field>
        <Field label={t("Phone")} required
          hint={t("Required — staff use the phone number to tell customers with similar names apart.")}>
          <Input density="md" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("ID type")}>
            <Select density="md" value={idType} onChange={(e) => setIdType(e.target.value)}>
              <option value="">{t("Select")}</option>
              {loc.id_types.map((x) => (
                <option key={x} value={x}>{t(x)}</option>
              ))}
            </Select>
          </Field>
          <Field label={t("ID number")}>
            <Input density="md" value={idNumber} onChange={(e) => setIdNumber(e.target.value)}
              autoComplete="off" />
            {!!idNumber.trim() && !idType && (
              <p className="mt-1.5 text-sm text-rose-600">{t("Pick the ID type too.")}</p>
            )}
          </Field>
          <Field label={t("Nationality")}>
            <Input density="md" value={nationality} onChange={(e) => setNationality(e.target.value)} />
          </Field>
        </div>
      </div>
    </Sheet>
    {customer && confirmDel && (
      <ConfirmAction
        title={`${t("Delete")} ${customer.full_name}`}
        description={t("This cannot be undone. If the customer has memberships, visits or bookings, the server will refuse.")}
        confirmLabel={t("Delete")}
        busy={busy}
        onClose={() => setConfirmDel(false)}
        onConfirm={doDelete}
      />
    )}
    </>
  )
}

function ConfirmAction({ title, description, confirmLabel, busy, onClose, onConfirm }: {
  title: string
  description: string
  confirmLabel: string
  busy: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  const { t } = useT()
  return (
    <Dialog
      open
      onClose={onClose}
      title={title}
      description={description}
      footer={(
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
          <Button variant="danger" disabled={busy} onClick={onConfirm}>
            <Trash2 className="size-4" aria-hidden />{confirmLabel}
          </Button>
        </div>
      )}
    >
      <span />
    </Dialog>
  )
}
