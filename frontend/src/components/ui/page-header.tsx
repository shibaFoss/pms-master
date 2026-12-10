import { cn } from "../../lib/utils"
import { t, useUILanguage } from "../../lib/i18n"

/** Standard screen heading row: display-font title, optional muted
 *  description, primary actions at the end. Every screen starts with
 *  this so headers sit in the same place with the same hierarchy. */
export function PageHeader(props: {
  title: string
  description?: string
  actions?: React.ReactNode
  className?: string
}) {
  useUILanguage()
  return (
    <div className={cn("mb-4 flex flex-wrap items-start justify-between gap-3", props.className)}>
      <div className="min-w-0">
        <h1 className="font-display text-2xl font-semibold text-ink">{t(props.title)}</h1>
        {props.description && (
          <p className="mt-0.5 text-sm text-zinc-500">{t(props.description)}</p>
        )}
      </div>
      {props.actions && <div className="flex flex-wrap items-center gap-2">{props.actions}</div>}
    </div>
  )
}

/** Titled content block under a PageHeader. */
export function Section(props: {
  title?: string
  actions?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  useUILanguage()
  return (
    <section className={cn("rounded-xl border border-zinc-200 bg-white p-4", props.className)}>
      {(props.title || props.actions) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {props.title
            ? <h2 className="text-sm font-semibold text-ink">{t(props.title)}</h2>
            : <span />}
          {props.actions}
        </div>
      )}
      {props.children}
    </section>
  )
}
