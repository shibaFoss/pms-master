import { useEffect, useRef } from "react"
import { X } from "lucide-react"
import { cn } from "../../lib/utils"
import { t, useUILanguage } from "../../lib/i18n"

/** The one centered modal (UI system: docs/ui-system.md). Esc/backdrop
 *  close, initial focus inside, Tab stays in the panel. For forms that
 *  slide over the page edge-to-edge, use Sheet instead. */
export function Dialog(props: {
  open: boolean
  onClose: () => void
  title?: string
  description?: string
  footer?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  useUILanguage()
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!props.open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") props.onClose()
    }
    document.addEventListener("keydown", onKey)
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    const panel = panelRef.current
    const focusable = panel?.querySelector<HTMLElement>(
      "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabIndex]:not([tabIndex='-1'])",
    )
    focusable?.focus()
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !panel) return
      const items = Array.from(panel.querySelectorAll<HTMLElement>(
        "button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabIndex]:not([tabIndex='-1'])",
      )).filter((el) => el.offsetParent !== null)
      if (!items.length) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault(); last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault(); first.focus()
      }
    }
    document.addEventListener("keydown", onTab)
    return () => {
      document.removeEventListener("keydown", onKey)
      document.removeEventListener("keydown", onTab)
      document.body.style.overflow = prevOverflow
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open])

  if (!props.open) return null
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label={props.title}>
      <div className="absolute inset-0 bg-black/40 animate-fade-in" onClick={props.onClose} aria-hidden />
      <div
        ref={panelRef}
        className={cn(
          "relative flex max-h-[92vh] w-full flex-col rounded-t-2xl bg-white shadow-2xl animate-fade-in sm:rounded-2xl sm:max-w-lg",
          props.className,
        )}
      >
        {(props.title || props.description) && (
          <div className="flex items-start justify-between border-b border-zinc-100 px-5 py-4">
            <div>
              {props.title && <h2 className="font-display text-lg font-semibold text-ink">{props.title}</h2>}
              {props.description && <p className="mt-0.5 text-sm text-zinc-500">{props.description}</p>}
            </div>
            <button
              type="button"
              onClick={props.onClose}
              aria-label={t("Close")}
              className="-me-1 rounded-lg p-1.5 text-zinc-500 hover:bg-zinc-100 hover:text-ink"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
        )}
        <div className="overflow-y-auto px-5 py-4">{props.children}</div>
        {props.footer && (
          <div className="flex items-center justify-end gap-2 border-t border-zinc-100 px-5 py-3">
            {props.footer}
          </div>
        )}
      </div>
    </div>
  )
}
