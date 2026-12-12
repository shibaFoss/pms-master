/*  The paper a recreation sale produces.

    A membership or a walk-in payment, printed on its own page so the
    customer's copy is the receipt and nothing else: property header,
    GSTIN/SAC when tax was taken, and the Amount / GST / Total breakup.
    Everything outside the article is print:hidden, like the banquet
    documents. */

import { useEffect, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { ArrowLeft, Printer } from "lucide-react"

import { call } from "../lib/api"
import { serverError } from "../lib/resource"
import { fmtMoney } from "../lib/money"
import { useT, useUILanguage } from "../lib/i18n"
import { Banner } from "../components/ui/toast"
import { Button } from "../components/ui/button"

interface ReceiptData {
  number: string
  who: string
  item: string
  date: string
  amount: number
  paid_by: string
  note: string
  tax_amount?: number
  gstin?: string | null
  sac?: string | null
  property: { property_name?: string; address?: string; city?: string }
}

export default function RecreationReceipt() {
  const { name = "" } = useParams()
  const { t } = useT()
  useUILanguage()
  const [r, setR] = useState<ReceiptData | null>(null)
  const [err, setErr] = useState("")

  useEffect(() => {
    call<ReceiptData>("pms_master.recreation.receipt", { name })
      .then(setR)
      .catch((e) => setErr(serverError(e)))
  }, [name])

  const row = (label: string, value: string, strong = false) => (
    <div key={label} className="flex items-baseline justify-between gap-3">
      <span className="text-zinc-500">{label}</span>
      <span className={strong ? "font-semibold tabular-nums" : "font-medium tabular-nums"}>{value}</span>
    </div>
  )

  return (
    <div className="mx-auto max-w-sm">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Link
          to="/recreation"
          className="inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-800"
        >
          <ArrowLeft className="size-4" />{t("Back to Recreation")}
        </Link>
        <Button onClick={() => window.print()}>
          <Printer className="size-4" />{t("Print")}
        </Button>
      </div>
      {err && <Banner kind="error" className="print:hidden">{err}</Banner>}
      {!r && !err && <p className="text-sm text-zinc-500">{t("Loading…")}</p>}
      {r && (
        <article className="rounded-lg border border-zinc-200 bg-white p-5 text-sm leading-snug print:border-0 print:p-0">
          <div className="text-center">
            {r.property.property_name && (
              <p className="text-sm font-semibold text-zinc-900">{r.property.property_name}</p>
            )}
            {r.property.address && <p className="mt-0.5 text-xs text-zinc-600">{r.property.address}</p>}
            {r.property.city && <p className="text-xs text-zinc-600">{r.property.city}</p>}
            {r.gstin && (
              <p className="mt-1 text-xs text-zinc-600">{t("GSTIN")} {r.gstin}</p>
            )}
          </div>

          <h1 className="mt-4 text-center text-base font-semibold uppercase tracking-wider text-zinc-900">
            {t("Receipt")}
          </h1>

          <div className="mt-3 space-y-1 border-y border-dashed border-zinc-300 py-2">
            {row(t("Receipt No."), r.number)}
            {row(t("Date"), r.date)}
            {row(t("Who"), r.who)}
            {row(t("Item"), r.item)}
            {r.sac && row(t("SAC"), r.sac)}
          </div>

          <div className="mt-2 space-y-1">
            {row(r.tax_amount ? t("Amount (excl. GST)") : t("Amount"), fmtMoney(r.amount))}
            {!!r.tax_amount && row(t("GST"), fmtMoney(r.tax_amount))}
            <div className="border-t border-zinc-300 pt-1">
              {row(r.tax_amount ? t("Total (incl. GST)") : t("Total"), fmtMoney(r.amount + (r.tax_amount || 0)), true)}
            </div>
            {row(t("Paid by"), t(r.paid_by))}
          </div>

          <p className="mt-4 text-center text-xs text-zinc-500">{r.note}</p>
        </article>
      )}
    </div>
  )
}
