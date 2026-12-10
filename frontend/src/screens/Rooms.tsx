/*  Room Board: every room today. Every room as a tile by floor, with what is
    happening in it today. Tap a room for its full story (RoomDrawer);
    Insights shows which rooms sell, earn and get cleaned, and how fast.
    For the desk and housekeeping supervisors; sized for a tablet. */

import { useCallback, useEffect, useMemo, useState } from "react"
import { useOutletContext, useSearchParams } from "react-router-dom"
import { BedDouble, CheckCircle2, LayoutGrid, ListChecks, Lock, LogIn, LogOut, RefreshCw, Trash2, Wrench } from "lucide-react"
import type { ShellContext } from "../AppShell"
import { getRoomsBoard, type BoardRoom, type RoomsBoard } from "../lib/rooms"
import { serverError } from "../lib/resource"
import { useT, t as translate } from "../lib/i18n"
import { cn } from "../lib/utils"
import { Button } from "../components/ui/button"
import RoomDrawer, { HK_TONE } from "../components/RoomDrawer"
import RoomInsights from "../components/RoomInsights"
import CheckOutDialog from "../components/CheckOutDialog"
import CheckInDialog from "../components/CheckInDialog"
import RoomChangeDialog from "../components/RoomChangeDialog"
import { sortFloors } from "../lib/floors"
import { Select } from "../components/ui/input"
import { Banner } from "../components/ui/toast"
import { SearchInput } from "../components/ui/input"
import { PageHeader } from "../components/ui/page-header"

const NO_FLOOR = "__none__"

type StatusFilter =
  | "all"
  | "vacant_ready"
  | "dirty"
  | "occupied"
  | "arriving"
  | "departing"
  | "out"
  | "task"

function matches(r: BoardRoom, f: StatusFilter) {
  switch (f) {
    case "vacant_ready":
      return (
        r.occupancy_status !== "Occupied" &&
        !r.block &&
        ["Clean", "Inspected", "Ready"].includes(r.housekeeping_status)
      )
    case "dirty":
      return r.housekeeping_status === "Dirty"
    case "occupied":
      return r.occupancy_status === "Occupied"
    case "arriving":
      return !!r.arrival
    case "departing":
      return !!r.stay?.departing_today
    case "out":
      return !!r.block || r.housekeeping_status === "Out of Order"
    case "task":
      return !!r.task
    default:
      return true
  }
}

export default function Rooms() {
  const { t } = useT()
  const { refreshKey } = useOutletContext<ShellContext>()
  const [params, setParams] = useSearchParams()
  const view = params.get("view") === "insights" ? "insights" : "board"
  const open = params.get("room")
  const [board, setBoard] = useState<RoomsBoard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [q, setQ] = useState("")
  const [floor, setFloor] = useState("all")
  const [type, setType] = useState("all")
  const [status, setStatus] = useState<StatusFilter>("all")
  // dialogs the drawer hands off to (the drawer hides while one is open)
  const [checkingOut, setCheckingOut] = useState<string | null>(null)
  const [checkingIn, setCheckingIn] = useState<string | null>(null)
  const [moving, setMoving] = useState<{ res: string; number: string } | null>(null)
  const [drawerKey, setDrawerKey] = useState(0)

  const load = useCallback(() => {
    getRoomsBoard()
      .then((b) => {
        setBoard(b)
        setError(null)
      })
      .catch((e) => setError(serverError(e)))
  }, [])

  useEffect(() => {
    load()
    let id: ReturnType<typeof setInterval> | null = null
    const arm = () => {
      if (id) clearInterval(id)
      id = null
      if (document.visibilityState === "hidden") return
      id = setInterval(load, 60_000)
    }
    const onVis = () => {
      arm()
      if (document.visibilityState === "visible") load()
    }
    arm()
    document.addEventListener("visibilitychange", onVis)
    return () => {
      if (id) clearInterval(id)
      document.removeEventListener("visibilitychange", onVis)
    }
  }, [load, refreshKey])

  const setParam = (k: string, v: string | null) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p)
        if (v === null) n.delete(k)
        else n.set(k, v)
        return n
      },
      { replace: k !== "room" },
    )

  const rooms = board?.rooms ?? []
  const floorOf = (r: BoardRoom) => (r.floor || "").trim() || NO_FLOOR
  const floors = useMemo(() => {
    const names = Array.from(new Set(rooms.map(floorOf)))
    return [
      ...sortFloors(names.filter((n) => n !== NO_FLOOR), board?.floors),
      ...names.filter((n) => n === NO_FLOOR),
    ]
  }, [rooms, board?.floors])
  const shown = rooms.filter(
    (r) =>
      (floor === "all" || floorOf(r) === floor) &&
      (type === "all" || r.room_type === type) &&
      matches(r, status) &&
      (!q.trim() ||
        r.room_number.toLowerCase().includes(q.trim().toLowerCase()) ||
        (r.stay?.guest_name ?? "").toLowerCase().includes(q.trim().toLowerCase()) ||
        (r.arrival?.guest_name ?? "").toLowerCase().includes(q.trim().toLowerCase())),
  )
  const count = (f: StatusFilter) => rooms.filter((r) => matches(r, f)).length
  const chips: { id: StatusFilter; label: string; icon: typeof BedDouble }[] = [
    { id: "all", label: t("All rooms"), icon: LayoutGrid },
    { id: "vacant_ready", label: t("Ready to sell"), icon: CheckCircle2 },
    { id: "dirty", label: t("Dirty"), icon: Trash2 },
    { id: "occupied", label: t("Occupied"), icon: BedDouble },
    { id: "arriving", label: t("Arriving today"), icon: LogIn },
    { id: "departing", label: t("Departing today"), icon: LogOut },
    { id: "out", label: t("Out of service"), icon: Wrench },
    { id: "task", label: t("Open task"), icon: ListChecks },
  ]
  const floorLabel = (f: string) =>
    f === NO_FLOOR ? t("No floor set") : /floor/i.test(f) ? f : t("Floor {f}", { f })
  const dialogOpen = !!(checkingOut || checkingIn || moving)

  return (
    <div className="min-w-0">
      <PageHeader
        title="Room Board"
        description="Tap a room to change its status, see who is in it, who stayed and who cleaned it."
        className="mb-4"
        actions={(
        <div className="flex items-center gap-2">
          <div role="tablist" className="flex rounded-lg border border-zinc-200 bg-white p-0.5">
            {(["board", "insights"] as const).map((v) => (
              <button
                key={v}
                role="tab"
                aria-selected={view === v}
                onClick={() => setParam("view", v === "board" ? null : v)}
                className={cn(
                  "rounded-md px-4 py-1.5 text-sm font-medium",
                  view === v ? "bg-brand-600 text-white" : "text-zinc-600 hover:bg-zinc-50",
                )}
              >
                {v === "board" ? t("Board") : t("Insights")}
              </button>
            ))}
          </div>
          <Button variant="outline" onClick={load} aria-label={t("Refresh")}>
            <RefreshCw className="size-4" />
          </Button>
        </div>
        )}
      />

      {error && (
        <Banner kind="error" className="mb-4">
          {translate(error)}
        </Banner>
      )}

      {view === "insights" ? (
        <RoomInsights onOpenRoom={(r) => setParam("room", r)} />
      ) : (
        <>
          <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
            <label className="block min-w-0">
              <SearchInput density="md"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder={t("Room number or guest")}
                aria-label={t("Room number or guest")}
              />
            </label>
            <Select density="md" className="min-w-0"
              value={floor}
              onChange={(e) => setFloor(e.target.value)}
              aria-label={t("Floor")} >
              <option value="all">{t("All floors")}</option>
              {floors.map((f) => (
                <option key={f} value={f}>
                  {floorLabel(f)}
                </option>
              ))}
            </Select>
            <Select density="md" className="min-w-0"
              value={type}
              onChange={(e) => setType(e.target.value)}
              aria-label={t("Room type")} >
              <option value="all">{t("All room types")}</option>
              {(board?.room_types ?? []).map((rt) => (
                <option key={rt.name} value={rt.name}>
                  {rt.room_type_name}
                </option>
              ))}
            </Select>
          </div>
          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {chips.map((c) => (
              <button
                key={c.id}
                onClick={() => setStatus(c.id)}
                aria-pressed={status === c.id}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-start transition-colors",
                  status === c.id
                    ? "border-brand-600 bg-brand-50 text-brand-800"
                    : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span className={cn("grid size-5 shrink-0 place-items-center rounded-md", status === c.id ? "bg-brand-600 text-white" : "bg-brand-50 text-brand-700")}>
                    <c.icon className="size-3.5" aria-hidden />
                  </span>
                  <span className="truncate text-sm font-medium">{translate(c.label)}</span>
                </span>
                <span className={cn("text-base font-semibold tabular-nums", status === c.id ? "text-brand-800" : "text-zinc-900")}>{count(c.id)}</span>
              </button>
            ))}
          </div>

          {!board ? (
            !error && <p className="text-sm text-zinc-400">{t("Loading…")}</p>
          ) : shown.length === 0 ? (
            <p className="rounded-xl border border-dashed border-zinc-300 p-8 text-center text-sm text-zinc-500">
              {t("No room matches these filters.")}
            </p>
          ) : (
            <div className="space-y-5">
              {floors
                .filter((f) => shown.some((r) => floorOf(r) === f))
                .map((f) => (
                  <section key={f} className="min-w-0">
                    <h2 className="mb-2 text-sm font-semibold text-zinc-600">{floorLabel(f)}</h2>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2.5">
                      {shown
                        .filter((r) => floorOf(r) === f)
                        .map((r) => (
                          <RoomTile key={r.name} r={r} onOpen={() => setParam("room", r.name)} />
                        ))}
                    </div>
                  </section>
                ))}
            </div>
          )}
          <Legend />
        </>
      )}

      {open && !dialogOpen && (
        <RoomDrawer
          room={open}
          reloadKey={drawerKey}
          onClose={() => setParam("room", null)}
          onChanged={load}
          onCheckOut={setCheckingOut}
          onCheckIn={setCheckingIn}
          onMove={(res, number) => setMoving({ res, number })}
        />
      )}
      {checkingOut && (
        <CheckOutDialog
          reservation={checkingOut}
          onClose={() => setCheckingOut(null)}
          onDone={() => {
            setCheckingOut(null)
            setDrawerKey((k) => k + 1)
            load()
          }}
          onOpenReservation={(name) => setCheckingOut(name)}
        />
      )}
      {checkingIn && (
        <CheckInDialog
          reservation={checkingIn}
          onClose={() => setCheckingIn(null)}
          onDone={() => {
            setCheckingIn(null)
            setDrawerKey((k) => k + 1)
            load()
          }}
        />
      )}
      {moving && (
        <RoomChangeDialog
          reservation={moving.res}
          currentRoomNumber={moving.number}
          onClose={() => setMoving(null)}
          onMoved={() => {
            setMoving(null)
            setDrawerKey((k) => k + 1)
            load()
          }}
        />
      )}
    </div>
  )
}

function RoomTile({ r, onOpen }: { r: BoardRoom; onOpen: () => void }) {
  const { t } = useT()
  const occupied = r.occupancy_status === "Occupied"
  const out = !!r.block || r.housekeeping_status === "Out of Order"
  const who = r.stay?.surname ?? r.arrival?.surname
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={t("Room {n}", { n: r.room_number })}
      className={cn(
        "flex min-h-[6.5rem] w-full min-w-0 flex-col rounded-xl border-2 p-2.5 text-start transition-transform",
        "hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600",
        occupied
          ? "border-brand-600 bg-brand-600 text-white"
          : out
            ? "border-accent-500 bg-accent-500 text-accent-foreground"
            : HK_TONE[r.housekeeping_status],
      )}
    >
      <div className="flex w-full items-start justify-between gap-1">
        <span className="text-xl font-bold leading-none tabular-nums">{r.room_number}</span>
        <span className="flex shrink-0 items-center gap-1">
          {out && <Lock className="size-4" aria-label={t("Out of service")} />}
          {occupied && <BedDouble className="size-4" aria-label={t("Occupied")} />}
        </span>
      </div>
      <div className="mt-1 w-full truncate text-xs opacity-80">{r.room_type_name}</div>
      <div className="mt-auto w-full pt-1">
        {who && <div className="truncate text-sm font-semibold">{who}</div>}
        <div className="flex flex-wrap items-center gap-1">
          <span className="truncate text-xs font-medium uppercase tracking-wide opacity-90">
            {r.block ? t("Out of service") : t(r.housekeeping_status)}
          </span>
          {r.stay?.departing_today && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 rounded px-1 text-xs font-semibold",
                occupied
                  ? "bg-accent-500 text-accent-foreground"
                  : "bg-accent-50 text-brand-800",
              )}
            >
              <LogOut className="size-3" aria-hidden />
              {t("Dep")}
            </span>
          )}
          {r.arrival && (
            <span
              className={cn(
                "inline-flex items-center gap-0.5 rounded px-1 text-xs font-semibold",
                occupied
                  ? "bg-accent-500 text-accent-foreground"
                  : "bg-accent-50 text-brand-800",
              )}
            >
              <LogIn className="size-3" aria-hidden />
              {t("Arr")}
            </span>
          )}
        </div>
      </div>
    </button>
  )
}

function Legend() {
  const { t } = useT()
  const items: [string, string][] = [
    [t("Clean"), "bg-white border-brand-100"],
    [t("Inspected"), "bg-accent-50 border-accent-400"],
    [t("Dirty"), "bg-accent-100 border-accent-500"],
    [t("Out of service"), "bg-accent-500 border-accent-500"],
    [t("Occupied"), "bg-brand-600 border-brand-600"],
  ]
  return (
    <div className="mt-5 flex flex-wrap items-center gap-3 text-xs text-zinc-500">
      {items.map(([label, cls]) => (
        <span key={label} className="inline-flex items-center gap-1.5">
          <span className={cn("size-3.5 rounded border", cls)} />
          {translate(label)}
        </span>
      ))}
      <span className="inline-flex items-center gap-1">
        <LogIn className="size-3.5 text-accent-strong" /> {t("Arr = arriving today")}
      </span>
      <span className="inline-flex items-center gap-1">
        <LogOut className="size-3.5 text-accent-strong" /> {t("Dep = leaving today")}
      </span>
    </div>
  )
}
