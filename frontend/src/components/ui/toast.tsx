import { createContext, useCallback, useContext, useRef, useState } from "react"
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react"
import { cn } from "../../lib/utils"

export type ToastKind = "success" | "error" | "info" | "warning" | "neutral"

const KIND_ICON = {
  success: CheckCircle2,
  error: XCircle,
  info: Info,
  warning: AlertTriangle,
  neutral: Info,
} as const

const KIND_BAR: Record<ToastKind, string> = {
  success: "border-success text-success",
  error: "border-danger text-danger",
  info: "border-info text-info",
  warning: "border-warning text-warning",
  neutral: "border-zinc-300 text-zinc-500",
}

const KIND_SOFT: Record<ToastKind, string> = {
  success: "border-emerald-200 bg-emerald-50 text-emerald-800",
  error: "border-rose-200 bg-rose-50 text-rose-800",
  info: "border-sky-200 bg-sky-50 text-sky-800",
  warning: "border-accent-400/50 bg-accent-50 text-accent-strong",
  neutral: "border-zinc-200 bg-zinc-50 text-zinc-700",
}

/** Inline alert band (form errors, notices). Toasts are for outcomes. */
export function Banner(props: {
  kind?: ToastKind
  className?: string
  children: React.ReactNode
}) {
  const Icon = KIND_ICON[props.kind ?? "info"]
  return (
    <div role={props.kind === "error" ? "alert" : "status"} className={cn(
      "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
      KIND_SOFT[props.kind ?? "info"],
      props.className,
    )}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0">{props.children}</div>
    </div>
  )
}

interface ToastItem {
  id: number
  kind: ToastKind
  message: string
}

const ToastContext = createContext<(message: string, kind?: ToastKind) => void>(() => {})

/** Short outcome feedback ("Saved", "Payment posted"), bottom corner,
 *  auto-dismiss. Wire once in AppShell via <ToastProvider>. */
export function useToast() {
  return useContext(ToastContext)
}

export function ToastProvider(props: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const nextId = useRef(1)

  const push = useCallback((message: string, kind: ToastKind = "success") => {
    const id = nextId.current++
    setItems((prev) => [...prev.slice(-3), { id, kind, message }])
    window.setTimeout(() => {
      setItems((prev) => prev.filter((t) => t.id !== id))
    }, 4500)
  }, [])

  return (
    <ToastContext.Provider value={push}>
      {props.children}
      <div className="pointer-events-none fixed end-4 bottom-4 z-[100] flex w-[min(92vw,22rem)] flex-col gap-2" aria-live="polite">
        {items.map((t) => {
          const Icon = KIND_ICON[t.kind]
          return (
            <div key={t.id} className={cn(
              "pointer-events-auto flex items-start gap-2 rounded-lg border border-zinc-200 border-s-4 bg-white px-3 py-2.5 text-sm text-ink shadow-lg animate-fade-in",
              KIND_BAR[t.kind].split(" ")[0],
            )}>
              <Icon className={cn("mt-0.5 size-4 shrink-0", KIND_BAR[t.kind].split(" ")[1])} aria-hidden />
              <div className="min-w-0 flex-1">{t.message}</div>
              <button
                type="button"
                aria-label="Close"
                className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-ink"
                onClick={() => setItems((prev) => prev.filter((x) => x.id !== t.id))}
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}
