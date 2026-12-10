import { useUILanguage, t as translate } from "../../lib/i18n"
import { cn } from "../../lib/utils"

/** Label + control + hint/error, the standard form row. The label is
 *  translated here, so callers may pass either the English key or an
 *  already-translated string. */
export function Field(props: {
  label?: string
  hint?: string
  error?: string
  required?: boolean
  className?: string
  children: React.ReactNode
}) {
  useUILanguage()
  return (
    <label className={cn("block min-w-0", props.className)}>
      {props.label && (
        <span className="mb-1.5 block text-sm font-medium text-zinc-600">
          {translate(props.label)}
          {props.required && <span className="text-danger" aria-hidden> *</span>}
        </span>
      )}
      {props.children}
      {props.error && (
        <span role="alert" className="mt-1 block text-xs text-danger">
          {props.error}
        </span>
      )}
      {!props.error && props.hint && (
        <span className="mt-1 block text-xs text-zinc-500">{translate(props.hint)}</span>
      )}
    </label>
  )
}
