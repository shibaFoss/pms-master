/* Hotel Inventory shared pieces: the smart table (human labels, money/date/
   quantity formatting, status pills), forms, the line editor, per-section
   action feedback and the context every section receives from the shell. */

import { useCallback, useId, useState, type ReactNode } from "react"
import { Plus, X } from "lucide-react"

import { Button } from "../../components/ui/button"
import { useT, t as translate, uiDateLocale } from "../../lib/i18n"
import { fmtAmount, fmtMoney } from "../../lib/money"
import { serverError } from "../../lib/resource"
import { cn } from "../../lib/utils"

export type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

export const box = "rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm"
export const lbl = "block text-sm font-semibold uppercase tracking-wide text-zinc-500 mb-1"

export interface InventoryCtx {
  property: string
  items: Row[]
  locations: Row[]
  categories: Row[]
  uoms: Row[]
  vendors: Row[]
  canManage: boolean
  canView: boolean
  allowed: (doctype: string, ptype: string, fallbackRoles?: string[]) => boolean
  post: (method: string, params?: Record<string, unknown>) => Promise<any> // eslint-disable-line @typescript-eslint/no-explicit-any
  refreshTick: number
  reloadMasters: () => void
}

export function useFormState() {
  const [f, setF] = useState<Record<string, string>>({})
  const set = useCallback(
    (k: string) =>
      (e: { target: { value: string } }) =>
        setF((s) => ({ ...s, [k]: e.target.value })),
    [],
  )
  return { f, setF, set }
}

/** One action runner per section: busy flag, translated server errors, and a
 *  reload of the section's own lists after success. */
export function useAct(reload: () => Promise<void> | void) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const act = useCallback(
    async (fn: () => Promise<unknown>, ok = "Done.") => {
      setBusy(true)
      setErr(null)
      try {
        await fn()
        setMsg(ok)
        await reload()
      } catch (e) {
        setErr(translate(serverError(e)))
      } finally {
        setBusy(false)
      }
    },
    [reload],
  )
  return { busy, msg, err, act, setMsg, setErr }
}

export function ActBanners({ msg, err }: { msg: string | null; err: string | null }) {
  return (
    <>
      {msg && (
        <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">{msg}</div>
      )}
      {err && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-sm text-rose-700">{err}</div>
      )}
    </>
  )
}

export function SectionHead({ title, children }: { title: string; children?: ReactNode }) {
  const { t } = useT()
  return (
    <div>
      <h2 className="text-lg font-semibold text-zinc-900">{t(title)}</h2>
      {children && <p className="mt-0.5 text-sm text-zinc-600">{children}</p>}
    </div>
  )
}

const ACRONYMS = new Set(["sku", "uom", "id", "po", "grn", "erpnext", "min"])

export function humanLabel(key: string): string {
  const words = key.replace(/_/g, " ").split(" ").filter(Boolean)
  return words
    .map((w, i) => {
      const lw = w.toLowerCase()
      if (ACRONYMS.has(lw)) return lw.toUpperCase()
      return i === 0 ? lw.charAt(0).toUpperCase() + lw.slice(1) : lw
    })
    .join(" ")
}

function fmtDate(value: string): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleDateString(uiDateLocale(), { day: "numeric", month: "short", year: "numeric" })
}

export type ColFormat = "money" | "amount" | "qty" | "signed" | "date" | "bool" | "status" | "text"
export type Col = string | { key: string; label?: string; format?: ColFormat }

function badgeTone(s: string): string {
  return s === "Posted" || s === "Approved" || s === "Completed" || s === "Fully Received" || s === "OK"
    ? "bg-emerald-100 text-emerald-800"
    : s === "LOW" || s === "REORDER" || s === "Partially Received" || s === "In Transit" || s === "Submitted"
      ? "bg-amber-100 text-amber-800"
      : s === "OUT" || s === "NEGATIVE" || s === "Rejected" || s === "Cancelled" || s === "Disposed"
        ? "bg-rose-100 text-rose-800"
        : "bg-zinc-100 text-zinc-700"
}

function Cell({ value, col }: { value: unknown; col: { key: string; format?: ColFormat } }) {
  if (value == null || value === "") return null
  const key = col.key
  let format = col.format
  if (!format) {
    if (key === "status") format = "status"
    else if (key === "disabled" || key.startsWith("is_") || key.startsWith("track_")) format = "bool"
    else if (/(^|_)(date|at)$/.test(key) && typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) format = "date"
    else if (key === "qty_change") format = "signed"
    else if (typeof value === "number" && /(cost|price|value|amount|total)/.test(key)) format = "money"
    else if (typeof value === "number") format = "amount"
    else format = "text"
  }
  if (format === "status") {
    return (
      <span className={cn("rounded-full px-2 py-0.5 text-xs font-semibold", badgeTone(String(value)))}>
        {String(value)}
      </span>
    )
  }
  if (format === "bool") return <>{value === 1 || value === true || value === "1" ? "Yes" : "No"}</>
  if (format === "date") return <>{fmtDate(String(value))}</>
  if (format === "money") return <>{fmtMoney(Number(value))}</>
  if (format === "signed") {
    const n = Number(value)
    return <>{`${n > 0 ? "+" : ""}${fmtAmount(n)}`}</>
  }
  if (format === "amount" || format === "qty") return <>{fmtAmount(value)}</>
  return <>{String(value)}</>
}

export function Table({
  rows,
  cols,
  actions,
  emptyText,
}: {
  rows: Row[]
  cols?: Col[]
  actions?: (r: Row) => ReactNode
  emptyText?: string
}) {
  const { t } = useT()
  if (!rows.length) {
    return (
      <p className="rounded-2xl border border-dashed border-zinc-300 p-8 text-center text-zinc-400">
        {t(emptyText ?? "Nothing here yet.")}
      </p>
    )
  }
  const norm: { key: string; label?: string; format?: ColFormat }[] = (
    cols ?? Object.keys(rows[0]).filter((k) => !k.startsWith("_"))
  ).map((c) => (typeof c === "string" ? { key: c } : c))
  return (
    <div className="overflow-x-auto rounded-2xl border border-zinc-200 bg-white">
      <table className="w-full text-sm">
        <thead className="border-b border-zinc-200 bg-zinc-50 text-left text-xs uppercase tracking-wide text-zinc-500">
          <tr>
            {norm.map((c) => (
              <th key={c.key} className="px-3 py-2">
                {t(c.label ?? humanLabel(c.key))}
              </th>
            ))}
            {actions && <th className="px-3 py-2">{t("Actions")}</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {rows.map((r, i) => (
            <tr key={String(r.name ?? i)} className="align-top">
              {norm.map((c) => (
                <td key={c.key} className="px-3 py-2 tabular-nums">
                  <Cell value={r[c.key]} col={c} />
                </td>
              ))}
              {actions && (
                <td className="px-3 py-2">
                  <div className="flex flex-wrap gap-1">{actions(r)}</div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function Form({
  title,
  children,
  onSubmit,
  submit = "Save",
}: {
  title: string
  children: ReactNode
  onSubmit: () => void
  submit?: string
}) {
  const { t } = useT()
  return (
    <form
      className="rounded-2xl border border-zinc-200 bg-white p-4"
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
    >
      <h3 className="mb-3 font-semibold text-zinc-800">{t(title)}</h3>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
      <div className="mt-4">
        <Button type="submit">{t(submit)}</Button>
      </div>
    </form>
  )
}

export const F = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="block">
    <span className={lbl}>{label}</span>
    {children}
  </label>
)

export interface Line {
  item: string
  qty: number
  qty2?: number
  price?: number
  text?: string
  expiry?: string
}

export const emptyLine = (): Line[] => [{ item: "", qty: 0 }]

export function LineEditor({
  items,
  lines,
  setLines,
  secondLabel,
  priceLabel,
  condition = false,
  expiry = false,
}: {
  items: Row[]
  lines: Line[]
  setLines: (lines: Line[]) => void
  secondLabel?: string
  priceLabel?: string
  condition?: boolean
  expiry?: boolean
}) {
  const patch = (i: number, p: Partial<Line>) =>
    setLines(lines.map((l, j) => (j === i ? { ...l, ...p } : l)))
  return (
    <div className="space-y-2 sm:col-span-2 lg:col-span-3">
      {lines.map((l, i) => (
        <div key={i} className="flex flex-wrap gap-2">
          <select
            className={box}
            value={l.item}
            required
            aria-label="Item"
            onChange={(e) => patch(i, { item: e.target.value })}
          >
            <option value="">Item…</option>
            {items.map((it) => (
              <option key={String(it.name)} value={String(it.name)}>
                {String(it.item_name)} ({String(it.item_code)})
              </option>
            ))}
          </select>
          <input
            className={cn(box, "w-28")}
            type="number"
            step="any"
            min="0"
            required
            placeholder="Qty"
            value={l.qty || ""}
            aria-label="Quantity"
            onChange={(e) => patch(i, { qty: Number(e.target.value) })}
          />
          {secondLabel && (
            <input
              className={cn(box, "w-28")}
              type="number"
              step="any"
              min="0"
              placeholder={secondLabel}
              aria-label={secondLabel}
              value={l.qty2 ?? ""}
              onChange={(e) => patch(i, { qty2: Number(e.target.value) })}
            />
          )}
          {priceLabel && (
            <input
              className={cn(box, "w-32")}
              type="number"
              step="any"
              min="0"
              placeholder={priceLabel}
              aria-label={priceLabel}
              value={l.price ?? ""}
              onChange={(e) => patch(i, { price: Number(e.target.value) })}
            />
          )}
          {condition ? (
            <select
              className={box}
              value={l.text || "Usable"}
              aria-label="Condition"
              onChange={(e) => patch(i, { text: e.target.value })}
            >
              {["Usable", "Damaged", "For Supplier Return"].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          ) : (
            <input
              className={cn(box, "w-36")}
              placeholder="Batch / note (optional)"
              value={l.text ?? ""}
              aria-label="Batch or note"
              onChange={(e) => patch(i, { text: e.target.value })}
            />
          )}
          {expiry && (
            <input
              className={cn(box, "w-40")}
              type="date"
              value={l.expiry ?? ""}
              aria-label="Expiry date"
              onChange={(e) => patch(i, { expiry: e.target.value })}
            />
          )}
          <Button
            type="button"
            variant="outline"
            className="px-2 py-1 text-sm"
            aria-label="Remove line"
            onClick={() => setLines(lines.filter((_, j) => j !== i))}
          >
            <X className="size-4" />
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        className="px-2 py-1 text-sm"
        onClick={() => setLines([...lines, { item: "", qty: 0 }])}
      >
        <Plus className="size-4" /> Add line
      </Button>
    </div>
  )
}

/** Department free-text with suggestions from department locations. */
export function DeptInput({
  locations,
  value,
  onChange,
  label,
  required = false,
}: {
  locations: Row[]
  value: string
  onChange: (e: { target: { value: string } }) => void
  label: string
  required?: boolean
}) {
  const listId = useId()
  const depts = [...new Set(locations.map((l) => String(l.department ?? "")).filter(Boolean))]
  return (
    <F label={label}>
      <input
        className={box}
        required={required}
        list={listId}
        value={value}
        onChange={onChange}
        placeholder="Department…"
      />
      <datalist id={listId}>
        {depts.map((d) => (
          <option key={d} value={d} />
        ))}
      </datalist>
    </F>
  )
}

export function LocSelect({
  locations,
  value,
  onChange,
  label,
  includeSystem = true,
}: {
  locations: Row[]
  value: string
  onChange: (e: { target: { value: string } }) => void
  label: string
  includeSystem?: boolean
}) {
  const opts = includeSystem ? locations : locations.filter((l) => !l.is_system)
  return (
    <F label={label}>
      <select className={box} value={value} onChange={onChange}>
        <option value="">Location…</option>
        {opts.map((l) => (
          <option key={String(l.name)} value={String(l.name)}>
            {String(l.location_name)}
          </option>
        ))}
      </select>
    </F>
  )
}
