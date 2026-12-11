/** Recreation desk (#632): gym, pool and spa access for in-house guests,
 *  plus memberships for external customers. Paid in-house access posts to
 *  the guest folio. A membership or a complimentary visit does not.
 *  Walk-in and membership money goes in the till, with a receipt that is
 *  not a tax invoice. Spa treatments and pool sessions are booked here,
 *  never double-booked; members and guests can show a QR pass. */

import { useCallback, useEffect, useState } from "react"
import { fmtMoney, locale } from "../lib/money"
import { todayPlus } from "../lib/stay"
import { call, getCurrentProperty, serverError } from "../lib/api"
import { listResource } from "../lib/resource"
import { useAuth } from "../lib/auth"
import { useT } from "../lib/i18n"
import { Input, Select } from "../components/ui/input"
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card"
import { Button } from "../components/ui/button"
import { PageHeader } from "../components/ui/page-header"
import { Banner } from "../components/ui/toast"
import { cn } from "../lib/utils"
import {
  BarChart3, CalendarCheck, CloudFog, CreditCard, Dumbbell, Flame,
  Flower2, LayoutDashboard, LogIn, LogOut, MapPin, Plus, Printer, QrCode,
  RefreshCw, Sparkles, Trophy, UserX, Users, Waves, X,
} from "lucide-react"

const ADMIN = ["Hotel Admin", "System Manager", "Administrator"]

const CATEGORY_ICON: Record<string, typeof Dumbbell> = {
  Gym: Dumbbell, Pool: Waves, Spa: Sparkles, Sauna: Flame,
  Steam: CloudFog, Yoga: Flower2, Court: Trophy, Other: MapPin,
}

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
  open_now?: boolean
}
interface Visit {
  name: string
  facility_name: string
  who: string
  payment_mode: string
  amount: number
}
interface Plan { name: string; plan_name: string; period: string; price: number; visit_limit: number }
interface Customer { name: string; full_name: string; phone: string | null }
interface Desk {
  facilities: Facility[]
  visits: Visit[]
  plans: Plan[]
  customers: Customer[]
}
interface Stay { name: string; guest_name: string }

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
  const [customerName, setCustomerName] = useState("")
  const [plan, setPlan] = useState("")
  const [customer, setCustomer] = useState("")
  const [facName, setFacName] = useState("")
  const [facPrice, setFacPrice] = useState("0")
  const [planName, setPlanName] = useState("")
  const [planPrice, setPlanPrice] = useState("0")
  const [planPeriod, setPlanPeriod] = useState("Month")
  const [planFacilities, setPlanFacilities] = useState<string[]>([])
  const [facCategory, setFacCategory] = useState("Gym")
  const [facSlot, setFacSlot] = useState("0")
  const [mode, setMode] = useState("Cash")
  const [scan, setScan] = useState("")
  const [receipt, setReceipt] = useState<string | null>(null)
  const [tab, setTab] = useState<"desk" | "bookings" | "members" | "report">("desk")
  const payModes = ["Cash", "Card", ...locale().instant_payment_modes]

  const load = useCallback(() => {
    call<Desk>("pms_master.recreation.desk", { property })
      .then((d) => {
        setDesk(d)
        setFacility((cur) => cur || d.facilities[0]?.name || "")
        setPlan((cur) => cur || d.plans[0]?.name || "")
        setCustomer((cur) => cur || d.customers[0]?.name || "")
      })
      .catch((e) => setError(serverError(e)))
    listResource("Reservation", {
      fields: ["name", "guest_name"],
      filters: [["property", "=", property], ["status", "=", "Checked In"]],
      orderBy: "guest_name asc",
      limit: 100,
    }).then((rows) => setStays(rows as unknown as Stay[])).catch(() => {})
  }, [property])
  useEffect(() => { load() }, [load])

  async function act(run: () => Promise<unknown>) {
    setBusy(true)
    setError("")
    try {
      const out = await run() as { receipt?: string | null } | undefined
      if (out && typeof out === "object" && out.receipt) setReceipt(out.receipt)
      load()
    } catch (e) {
      setError(serverError(e))
    } finally {
      setBusy(false)
    }
  }

  const guest = who.startsWith("res:")
  const TABS = [
    { id: "desk", label: "Desk", icon: LayoutDashboard },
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
      {receipt && <Receipt name={receipt} onClose={() => setReceipt(null)} />}
      {error && <Banner kind="error">{error}</Banner>}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" role="tablist">
        {TABS.map((x) => (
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
        <Bookings property={property} facilities={desk.facilities} stays={stays}
          customers={desk.customers} admin={admin} onError={setError} onReceipt={setReceipt} />
      )}
      {tab === "members" && desk && (
        <Members customers={desk.customers} onError={setError} onReceipt={setReceipt} />
      )}
      {tab === "report" && <Report property={property} onError={setError} />}
      {tab === "desk" && <>
      <div className="grid gap-2 sm:grid-cols-2">
        {(desk?.facilities ?? []).map((f) => {
          const Icon = CATEGORY_ICON[f.category] ?? MapPin
          return (
          <button type="button" key={f.name} onClick={() => setFacility(f.name)}
            className={cn(
              "rounded-xl border px-3 py-2 text-start transition-colors",
              facility === f.name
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
                  {f.price ? ` · ${f.price}` : ""}
                  {f.status !== "Open"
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
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t("Check in")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Select density="md" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">{t("Who is coming in?")}</option>
            {stays.map((s) => (
              <option key={s.name} value={`res:${s.name}`}>{s.guest_name}</option>
            ))}
            {(desk?.customers ?? []).map((c) => (
              <option key={c.name} value={`cus:${c.name}`}>{c.full_name}</option>
            ))}
          </Select>
          {guest ? (
            <label className="flex items-center gap-2 text-sm text-zinc-700">
              <input type="checkbox" checked={comp} onChange={(e) => setComp(e.target.checked)} />
              {t("Complimentary")}
            </label>
          ) : (
            <Select density="md" value={mode} onChange={(e) => setMode(e.target.value)}
              aria-label={t("A walk-in pays by")}>
              {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
            </Select>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="solid" disabled={busy || !facility || !who}
              onClick={() => act(() => call("pms_master.recreation.check_in", {
                facility,
                reservation: guest ? who.slice(4) : undefined,
                customer: guest ? undefined : who.slice(4),
                complimentary: comp ? 1 : 0,
                mode,
              }))}>
              <LogIn className="size-4" aria-hidden />
              {t("Check in")}
            </Button>
            <div className="min-w-44 flex-1">
              <Input density="md" value={scan} placeholder={t("Scan a pass (or type its code) and press Enter")}
                aria-label={t("Scan a pass")}
                onChange={(e) => setScan(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" || !scan.trim() || !facility) return
                  const code = scan.trim()
                  setScan("")
                  void act(() => call("pms_master.recreation.check_in_by_pass", { facility, code }))
                }}/>
            </div>
          </div>
        </CardContent>
      </Card>
      {(desk?.visits?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{`${t("Inside now")} (${desk!.visits.length})`}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {desk!.visits.map((v) => (
                <li key={v.name} className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 px-3 py-2 text-sm">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{v.who}</div>
                    <div className="text-zinc-500">{v.facility_name} · {v.payment_mode}{v.amount ? ` · ${v.amount}` : ""}</div>
                  </div>
                  <Button variant="outline" size="sm" disabled={busy}
                    onClick={() => act(() => call("pms_master.recreation.check_out", { visit: v.name }))}>
                    <LogOut className="size-4" aria-hidden />
                    {t("Check out")}
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{t("Membership")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <div className="min-w-52 flex-1">
              <Input density="md" placeholder={t("Customer name")} value={customerName}
                onChange={(e) => setCustomerName(e.target.value)}/>
            </div>
            <Button variant="outline" disabled={busy || !customerName}
              onClick={() => act(async () => {
                await call("pms_master.recreation.register_customer", { property, full_name: customerName })
                setCustomerName("")
              })}>
              <Plus className="size-4" aria-hidden />
              {t("Add customer")}
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <Select density="md" value={customer} onChange={(e) => setCustomer(e.target.value)}>
              <option value="">{t("Customer")}</option>
              {(desk?.customers ?? []).map((c) => (
                <option key={c.name} value={c.name}>{c.full_name}</option>
              ))}
            </Select>
            <Select density="md" value={plan} onChange={(e) => setPlan(e.target.value)}>
              <option value="">{t("Plan")}</option>
              {(desk?.plans ?? []).map((p) => (
                <option key={p.name} value={p.name}>{p.plan_name} · {p.period} · {p.price}</option>
              ))}
            </Select>
            <Select density="md" value={mode} onChange={(e) => setMode(e.target.value)}
              aria-label={t("Paid by")}>
              {payModes.map((m) => <option key={m} value={m}>{t(m)}</option>)}
            </Select>
          </div>
          <Button variant="solid" disabled={busy || !customer || !plan}
            onClick={() => act(() => call("pms_master.recreation.sell_membership", { customer, plan, paid: 1, mode }))}>
            <CreditCard className="size-4" aria-hidden />
            {t("Sell membership")}
          </Button>
        </CardContent>
      </Card>
      {admin && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Add a facility or a plan")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-2">
              <Input density="md" placeholder={t("Facility name")} value={facName}
                onChange={(e) => setFacName(e.target.value)}/>
              <Select density="md" value={facCategory} onChange={(e) => setFacCategory(e.target.value)}
                aria-label={t("Category")}>
                {["Gym", "Pool", "Spa", "Sauna", "Steam", "Yoga", "Court", "Other"].map((c) =>
                  <option key={c} value={c}>{t(c)}</option>)}
              </Select>
              <Input density="md" placeholder={t("Session price")} value={facPrice}
                onChange={(e) => setFacPrice(e.target.value)}/>
              <Input density="md" placeholder={t("Session minutes (pool or court slots, 0 for none)")}
                value={facSlot} onChange={(e) => setFacSlot(e.target.value)}/>
            </div>
            <Button variant="outline" disabled={busy || !facName}
              onClick={() => act(async () => {
                await call("pms_master.recreation.save_facility", {
                  property, facility_name: facName, category: facCategory,
                  capacity: facCategory === "Spa" ? 1 : 20,
                  access: "Both", price: Number(facPrice) || 0, slot_minutes: Number(facSlot) || 0,
                })
                setFacName("")
              })}>
              <Plus className="size-4" aria-hidden />
              {t("Add facility")}
            </Button>
            <div className="grid gap-2 sm:grid-cols-3">
              <Input density="md" placeholder={t("Plan name")} value={planName}
                onChange={(e) => setPlanName(e.target.value)}/>
              <Select density="md" value={planPeriod} onChange={(e) => setPlanPeriod(e.target.value)}
                aria-label={t("Plan period")}>
                <option value="Day">{t("Day")}</option>
                <option value="Week">{t("Week")}</option>
                <option value="Month">{t("Month")}</option>
                <option value="Year">{t("Year")}</option>
              </Select>
              <Input density="md" placeholder={t("Plan price")} value={planPrice}
                onChange={(e) => setPlanPrice(e.target.value)}/>
            </div>
            <fieldset className="flex flex-wrap gap-3 text-sm">
              <legend className="mb-1 text-zinc-500">{t("Opens (none ticked: every facility)")}</legend>
              {(desk?.facilities ?? []).map((f) => (
                <label key={f.name} className="flex items-center gap-1.5">
                  <input type="checkbox" checked={planFacilities.includes(f.name)}
                    onChange={(e) => setPlanFacilities((cur) => e.target.checked
                      ? [...cur, f.name] : cur.filter((x) => x !== f.name))} />
                  {f.facility_name}
                </label>
              ))}
            </fieldset>
            <Button variant="outline" disabled={busy || !planName}
              onClick={() => act(async () => {
                await call("pms_master.recreation.save_plan", {
                  property, plan_name: planName, period: planPeriod, price: Number(planPrice) || 0,
                  facilities: JSON.stringify(planFacilities),
                })
                setPlanName("")
                setPlanFacilities([])
              })}>
              <Plus className="size-4" aria-hidden />
              {t("Add plan")}
            </Button>
          </CardContent>
        </Card>
      )}
      </>}
      </div>
    </>
  )
}

interface Booking {
  name: string; facility_name: string; treatment: string | null; therapist: string | null
  starts_at: string; ends_at: string; who: string; status: string; price: number
}
interface Spa {
  treatments: { name: string; treatment_name: string; duration: number; price: number; facility: string | null }[]
  therapists: { name: string; therapist_name: string }[]
}
interface Slot { starts_at: string; ends_at: string; free: number }

/** Spa treatments (a therapist in a treatment room) and pool / court
 *  sessions. The server refuses a double booking. */
function Bookings({ property, facilities, stays, customers, admin, onError, onReceipt }: {
  property: string
  facilities: Facility[]
  stays: Stay[]
  customers: Customer[]
  admin: boolean
  onError: (e: string) => void
  onReceipt: (name: string) => void
}) {
  const { t } = useT()
  const [day, setDay] = useState(() => todayPlus(0))
  const [rows, setRows] = useState<Booking[]>([])
  const [spa, setSpa] = useState<Spa>({ treatments: [], therapists: [] })
  const [facility, setFacility] = useState(facilities[0]?.name ?? "")
  const [treatment, setTreatment] = useState("")
  const [therapist, setTherapist] = useState("")
  const [time, setTime] = useState("10:00")
  const [who, setWho] = useState("")
  const [slots, setSlots] = useState<Slot[]>([])
  const [newTreatment, setNewTreatment] = useState("")
  const [newMinutes, setNewMinutes] = useState("60")
  const [newPrice, setNewPrice] = useState("0")
  const [newTherapist, setNewTherapist] = useState("")
  const fac = facilities.find((f) => f.name === facility)

  const load = useCallback(() => {
    call<Booking[]>("pms_master.recreation.bookings", { property, day }).then(setRows).catch((e) => onError(serverError(e)))
    call<Spa>("pms_master.recreation.spa_setup", { property }).then(setSpa).catch(() => {})
    if (facility && fac?.slot_minutes)
      call<Slot[]>("pms_master.recreation.facility_slots", { facility, day }).then(setSlots).catch(() => setSlots([]))
    else setSlots([])
  }, [property, day, facility, fac?.slot_minutes, onError])
  useEffect(load, [load])

  async function run(fn: () => Promise<unknown>) {
    onError("")
    try {
      const out = await fn() as { receipt?: string | null } | undefined
      if (out?.receipt) onReceipt(out.receipt)
      load()
    } catch (e) {
      onError(serverError(e))
    }
  }

  const book = (startsAt: string) => run(() => call("pms_master.recreation.book", {
    facility, starts_at: startsAt,
    reservation: who.startsWith("res:") ? who.slice(4) : undefined,
    customer: who.startsWith("cus:") ? who.slice(4) : undefined,
    treatment: treatment || undefined, therapist: therapist || undefined,
  }))

  return (
    <div className="space-y-4">
      <Card>
        <CardContent className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Input density="md" type="date" value={day} onChange={(e) => setDay(e.target.value)} aria-label={t("Day")}/>
            <Select density="md" value={facility} onChange={(e) => setFacility(e.target.value)} aria-label={t("Facility")}>
              {facilities.map((f) => <option key={f.name} value={f.name}>{f.facility_name}</option>)}
            </Select>
            <Select density="md" value={who} onChange={(e) => setWho(e.target.value)} aria-label={t("For")}>
              <option value="">{t("Who is it for?")}</option>
              {stays.map((s) => <option key={s.name} value={`res:${s.name}`}>{s.guest_name}</option>)}
              {customers.map((c) => <option key={c.name} value={`cus:${c.name}`}>{c.full_name}</option>)}
            </Select>
            <Select density="md" value={treatment} onChange={(e) => {
              setTreatment(e.target.value)
              const room = spa.treatments.find((x) => x.name === e.target.value)?.facility
              if (room) setFacility(room)
            }} aria-label={t("Treatment")}>
              <option value="">{t("No treatment (a session)")}</option>
              {spa.treatments.map((x) => (
                <option key={x.name} value={x.name}>{x.treatment_name} · {x.duration} min · {fmtMoney(x.price)}</option>
              ))}
            </Select>
            <Select density="md" value={therapist} onChange={(e) => setTherapist(e.target.value)} aria-label={t("Therapist")}>
              <option value="">{t("No therapist")}</option>
              {spa.therapists.map((x) => <option key={x.name} value={x.name}>{x.therapist_name}</option>)}
            </Select>
            {!slots.length && (
              <Input density="md" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label={t("Time")}/>
            )}
          </div>
          {slots.length ? (
            <div className="flex flex-wrap gap-2">
              {slots.map((sl) => (
                <Button key={sl.starts_at} variant="outline" size="sm" disabled={!who || sl.free <= 0}
                  onClick={() => void book(sl.starts_at)}>
                  {sl.starts_at.slice(11, 16)} · {t("{n} free", { n: sl.free })}
                </Button>
              ))}
            </div>
          ) : (
            <Button variant="solid" disabled={!who || !facility}
              onClick={() => void book(`${day} ${time}:00`)}>
              <CalendarCheck className="size-4" aria-hidden />
              {t("Book")}
            </Button>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("Bookings")}</CardTitle>
        </CardHeader>
        <CardContent>
          {rows.length ? (
            <ul>
              {rows.map((b) => (
                <li key={b.name} className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 py-2.5 text-sm last:border-0">
                  <div className="min-w-0">
                    <div className="font-medium">{b.starts_at.slice(11, 16)}-{b.ends_at.slice(11, 16)} · {b.who}</div>
                    <div className="truncate text-zinc-500">
                      {b.facility_name}
                      {b.treatment ? ` · ${spa.treatments.find((x) => x.name === b.treatment)?.treatment_name ?? b.treatment}` : ""}
                      {b.therapist ? ` · ${spa.therapists.find((x) => x.name === b.therapist)?.therapist_name ?? b.therapist}` : ""}
                      {" · "}{t(b.status)}
                    </div>
                  </div>
                  {b.status === "Booked" && (
                    <span className="flex flex-wrap gap-1">
                      <Button variant="ghost" size="sm" onClick={() => void run(() => call("pms_master.recreation.arrive", { booking: b.name }))}>
                        <LogIn className="size-4" aria-hidden />{t("Arrived")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void run(() => call("pms_master.recreation.cancel_booking", { booking: b.name, no_show: 1 }))}>
                        <UserX className="size-4" aria-hidden />{t("No show")}
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => void run(() => call("pms_master.recreation.cancel_booking", { booking: b.name }))}>
                        <X className="size-4" aria-hidden />{t("Cancel")}
                      </Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-zinc-400">{t("No bookings this day.")}</p>
          )}
        </CardContent>
      </Card>
      {admin && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Treatments and therapists")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-2 sm:grid-cols-3">
              <Input density="md" placeholder={t("Treatment name")} value={newTreatment} onChange={(e) => setNewTreatment(e.target.value)}/>
              <Input density="md" placeholder={t("Minutes")} value={newMinutes} onChange={(e) => setNewMinutes(e.target.value)}/>
              <Input density="md" placeholder={t("Price")} value={newPrice} onChange={(e) => setNewPrice(e.target.value)}/>
            </div>
            <Button variant="outline" disabled={!newTreatment}
              onClick={() => void run(async () => {
                await call("pms_master.recreation.save_treatment", {
                  property, treatment_name: newTreatment, duration: Number(newMinutes) || 60,
                  price: Number(newPrice) || 0, facility: facility || undefined,
                })
                setNewTreatment("")
              })}>
              <Plus className="size-4" aria-hidden />
              {t("Add treatment (booked in the facility picked above)")}
            </Button>
            <div className="flex flex-wrap gap-2">
              <div className="min-w-52 flex-1">
                <Input density="md" placeholder={t("Therapist name")} value={newTherapist} onChange={(e) => setNewTherapist(e.target.value)}/>
              </div>
              <Button variant="outline" disabled={!newTherapist}
                onClick={() => void run(async () => {
                  await call("pms_master.recreation.save_therapist", { property, therapist_name: newTherapist })
                  setNewTherapist("")
                })}>
                <Plus className="size-4" aria-hidden />
                {t("Add therapist")}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  )
}

interface LedgerRow {
  at: string; kind: string; ref: string; detail: string; status?: string
  charged: number; paid: number; visits_left?: number
}
interface Ledger { full_name: string; entries: LedgerRow[]; charged: number; paid: number; owed: number }

/** One member: their QR pass, renewal and the membership ledger. */
function Members({ customers, onError, onReceipt }: {
  customers: Customer[]
  onError: (e: string) => void
  onReceipt: (name: string) => void
}) {
  const { t } = useT()
  const [customer, setCustomer] = useState("")
  const [ledger, setLedger] = useState<Ledger | null>(null)
  const [pass, setPass] = useState<{ code: string; qr: string } | null>(null)

  const load = useCallback(() => {
    setPass(null)
    if (!customer) { setLedger(null); return }
    call<Ledger>("pms_master.recreation.membership_ledger", { customer }).then(setLedger).catch((e) => onError(serverError(e)))
  }, [customer, onError])
  useEffect(load, [load])

  const latest = [...(ledger?.entries ?? [])].reverse().find((e) => e.kind !== "Visit")
  return (
    <Card>
      <CardContent className="space-y-3 text-sm">
        <Select density="md" value={customer} onChange={(e) => setCustomer(e.target.value)} aria-label={t("Customer")}>
          <option value="">{t("Customer")}</option>
          {customers.map((c) => <option key={c.name} value={c.name}>{c.full_name}</option>)}
        </Select>
        {ledger && (
          <>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline"
                onClick={() => call<{ code: string; qr: string }>("pms_master.recreation.entry_pass", { customer })
                  .then(setPass).catch((e) => onError(serverError(e)))}>
                <QrCode className="size-4" aria-hidden />
                {t("Show pass")}
              </Button>
              {latest && (
                <Button variant="outline"
                  onClick={() => call<{ receipt?: string }>("pms_master.recreation.renew_membership", { membership: latest.ref })
                    .then((out) => { if (out.receipt) onReceipt(out.receipt); load() })
                    .catch((e) => onError(serverError(e)))}>
                  <RefreshCw className="size-4" aria-hidden />
                  {t("Renew {v0}", { v0: latest.detail })}
                </Button>
              )}
            </div>
            {pass && (
              <div className="flex items-center gap-3">
                <img src={pass.qr} alt={t("Recreation pass")} className="size-40" />
                <code className="break-all text-xs text-zinc-500">{pass.code}</code>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-4">{t("Date")}</th>
                    <th className="py-2 pr-4">{t("What")}</th>
                    <th className="py-2 pr-4 text-right">{t("Charged")}</th>
                    <th className="py-2 pr-4 text-right">{t("Paid")}</th>
                    <th className="py-2 pr-4" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {ledger.entries.map((e) => (
                    <tr key={e.ref} className="hover:bg-zinc-50">
                      <td className="whitespace-nowrap py-2.5 pr-4">{e.at.slice(0, 10)}</td>
                      <td className="py-2.5 pr-4">
                        {t(e.kind)} · {e.detail}
                        {e.visits_left != null ? ` · ${t("{n} visits left", { n: e.visits_left })}` : ""}
                        {e.status && e.status !== "Active" ? ` · ${t(e.status)}` : ""}
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{e.charged ? fmtMoney(e.charged) : "-"}</td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{e.paid ? fmtMoney(e.paid) : "-"}</td>
                      <td className="py-2.5 pr-4 text-right">
                        {e.paid > 0 && (
                          <Button variant="ghost" size="sm" onClick={() => onReceipt(e.ref)}>
                            <Printer className="size-4" aria-hidden />{t("Receipt")}
                          </Button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-zinc-600">
              {t("Charged {v0} · paid {v1} · owed {v2}", {
                v0: String(fmtMoney(ledger.charged)), v1: String(fmtMoney(ledger.paid)), v2: String(fmtMoney(ledger.owed)),
              })}
            </p>
          </>
        )}
      </CardContent>
    </Card>
  )
}

interface ReportData {
  from_date: string; to_date: string
  attendance: { total: number; by_day: Record<string, number> }
  by_facility: Record<string, { visits: number; revenue: number }>
  use: { guest: number; external: number }
  revenue: { guest: number; external: number; membership: number; external_total: number }
  memberships: { active: number; expired: number; expiring_soon: { name: string; customer_name: string; plan_name: string; ends_on: string }[] }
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
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <Figure label={t("Visits")} value={String(data.attendance.total)} />
              <Figure label={t("Hotel guests / outside")} value={`${data.use.guest} / ${data.use.external}`} />
              <Figure label={t("Active memberships")} value={String(data.memberships.active)} />
              <Figure label={t("Expired memberships")} value={String(data.memberships.expired)} />
              <Figure label={t("Revenue from guests (folio)")} value={String(fmtMoney(data.revenue.guest))} />
              <Figure label={t("Walk-in payments")} value={String(fmtMoney(data.revenue.external))} />
              <Figure label={t("Membership fees")} value={String(fmtMoney(data.revenue.membership))} />
              <Figure label={t("Outside customers in all")} value={String(fmtMoney(data.revenue.external_total))} />
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-zinc-200 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">
                    <th className="py-2 pr-4">{t("Facility")}</th>
                    <th className="py-2 pr-4 text-right">{t("Visits")}</th>
                    <th className="py-2 pr-4 text-right">{t("Revenue")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100">
                  {Object.entries(data.by_facility).map(([name, f]) => (
                    <tr key={name} className="hover:bg-zinc-50">
                      <td className="py-2.5 pr-4">{name}</td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{f.visits}</td>
                      <td className="py-2.5 pr-4 text-right tabular-nums">{fmtMoney(f.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {data.memberships.expiring_soon.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium uppercase tracking-wider text-zinc-400">{t("Ending in the next 7 days")}</p>
                <ul className="space-y-0.5">
                  {data.memberships.expiring_soon.map((m) => (
                    <li key={m.name}>{m.customer_name} · {m.plan_name} · {m.ends_on}</li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-zinc-400">
              {t("Attendance by day")}: {Object.entries(data.attendance.by_day).map(([d, n]) => `${d.slice(5)} ${n}`).join(" · ") || "-"}
            </p>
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

interface ReceiptData {
  number: string; who: string; item: string; date: string; amount: number; paid_by: string; note: string
  property: { property_name?: string; address?: string; city?: string }
}

/** A walk-in's or a membership's receipt, to print. Not a tax invoice. */
function Receipt({ name, onClose }: { name: string; onClose: () => void }) {
  const { t } = useT()
  const [r, setR] = useState<ReceiptData | null>(null)
  useEffect(() => { call<ReceiptData>("pms_master.recreation.receipt", { name }).then(setR).catch(() => setR(null)) }, [name])
  if (!r) return null
  return (
    <div className="rounded-2xl border border-zinc-300 bg-white p-4 text-sm print:border-0">
      <div className="font-semibold">{r.property.property_name}</div>
      <div className="text-xs text-zinc-500">{[r.property.address, r.property.city].filter(Boolean).join(", ")}</div>
      <div className="mt-2 flex justify-between"><span>{t("Receipt")} {r.number}</span><span>{r.date}</span></div>
      <div className="mt-1">{r.who}</div>
      <div className="mt-1 flex justify-between"><span>{r.item}</span><b className="tabular-nums">{fmtMoney(r.amount)}</b></div>
      <div className="text-zinc-500">{t("Paid by {v0}", { v0: t(r.paid_by) })}</div>
      <p className="mt-2 text-xs text-zinc-500">{r.note}</p>
      <div className="mt-3 flex gap-2 print:hidden">
        <Button variant="ghost" size="sm" onClick={() => window.print()}>
          <Printer className="size-4" aria-hidden />{t("Print")}
        </Button>
        <Button variant="ghost" size="sm" onClick={onClose}>
          <X className="size-4" aria-hidden />{t("Close")}
        </Button>
      </div>
    </div>
  )
}
