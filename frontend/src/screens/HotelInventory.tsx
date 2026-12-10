/* Hotel Inventory shell: the section comes from the URL
   (/hotel-inventory/<section>, like Settings' /settings/<module>) so the left
   sidebar, deep links, refresh and back/forward all agree. Legacy ?t= links
   redirect once. Each section loads its own lists and owns its form state;
   this shell only loads the shared masters (items, locations, units…) once
   per hotel and renders the page header. */

import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import { RefreshCw } from "lucide-react"

import { Button } from "../components/ui/button"
import { call, getCurrentProperty, hotelInventory } from "../lib/api"
import { useAuth } from "../lib/auth"
import { useT } from "../lib/i18n"
import { serverError } from "../lib/resource"
import { ActBanners, type InventoryCtx, type Row } from "./hotel-inventory/shared"
import Dashboard from "./hotel-inventory/Dashboard"
import Items from "./hotel-inventory/Items"
import Masters from "./hotel-inventory/Masters"
import Suppliers from "./hotel-inventory/Suppliers"
import Requisitions from "./hotel-inventory/Requisitions"
import PurchaseOrders from "./hotel-inventory/PurchaseOrders"
import GoodsReceipt from "./hotel-inventory/GoodsReceipt"
import Transfers from "./hotel-inventory/Transfers"
import Issues from "./hotel-inventory/Issues"
import Returns from "./hotel-inventory/Returns"
import Adjustments from "./hotel-inventory/Adjustments"
import Counts from "./hotel-inventory/Counts"
import Assets from "./hotel-inventory/Assets"
import Ledger from "./hotel-inventory/Ledger"
import FinanceEvents from "./hotel-inventory/FinanceEvents"
import Reports from "./hotel-inventory/Reports"

const SECTIONS: Record<string, ComponentType<InventoryCtx>> = {
  dashboard: Dashboard,
  items: Items,
  masters: Masters,
  suppliers: Suppliers,
  requisitions: Requisitions,
  "purchase-orders": PurchaseOrders,
  grn: GoodsReceipt,
  transfers: Transfers,
  issues: Issues,
  returns: Returns,
  adjustments: Adjustments,
  counts: Counts,
  assets: Assets,
  ledger: Ledger,
  finance: FinanceEvents,
  reports: Reports,
}

export default function HotelInventory() {
  const { t } = useT()
  const { allowed, roles } = useAuth()
  const property = getCurrentProperty()
  const { section } = useParams()
  const location = useLocation()
  const navigate = useNavigate()
  const [refreshTick, setRefreshTick] = useState(0)
  const [items, setItems] = useState<Row[]>([])
  const [locations, setLocations] = useState<Row[]>([])
  const [categories, setCategories] = useState<Row[]>([])
  const [uoms, setUoms] = useState<Row[]>([])
  const [vendors, setVendors] = useState<Row[]>([])
  const [seedMsg, setSeedMsg] = useState<string | null>(null)
  const [seedErr, setSeedErr] = useState<string | null>(null)

  const legacy = new URLSearchParams(location.search).get("t")
  const valid = !!section && section in SECTIONS

  useEffect(() => {
    if (legacy && !section) {
      navigate(`/hotel-inventory/${legacy in SECTIONS ? legacy : "dashboard"}`, { replace: true })
    } else if (!valid) {
      navigate("/hotel-inventory/dashboard", { replace: true })
    }
  }, [legacy, section, valid, navigate])

  useEffect(() => {
    let live = true
    Promise.all([
      hotelInventory.items(property, ""),
      hotelInventory.locations(property),
      hotelInventory.categories(property),
      hotelInventory.uoms(property),
      call<{ vendors: Row[] }>("pms_master.payables.vendors", { property })
        .then((r) => r.vendors)
        .catch(() => []),
    ])
      .then(([it, lc, ct, um, vd]) => {
        if (!live) return
        setItems(it.rows)
        setLocations(lc)
        setCategories(ct)
        setUoms(um)
        setVendors(vd)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [property, refreshTick])

  const post = useCallback(
    (method: string, params?: Record<string, unknown>) => call(method, { property, ...(params ?? {}) }),
    [property],
  )

  const canManage = allowed("Inventory Item", "manage_items", ["Hotel Admin", "System Manager", "Storekeeper"])
  const canView = allowed("Inventory Item", "view_inventory", ["Finance", "Hotel Admin", "System Manager"])

  const ctx = useMemo<InventoryCtx>(
    () => ({
      property,
      items,
      locations,
      categories,
      uoms,
      vendors,
      canManage,
      canView,
      allowed,
      post,
      refreshTick,
      reloadMasters: () => setRefreshTick((n) => n + 1),
    }),
    [property, items, locations, categories, uoms, vendors, canManage, canView, allowed, post, refreshTick],
  )

  const seedDefaults = async () => {
    setSeedErr(null)
    try {
      await post("pms_master.hotel_inventory.seed_defaults", {})
      setSeedMsg(t("Defaults ready."))
      setRefreshTick((n) => n + 1)
    } catch (e) {
      setSeedErr(t(serverError(e)))
    }
  }

  const Section = valid && section ? SECTIONS[section] : null

  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-xl font-bold text-zinc-900">{t("Hotel Inventory")}</h1>
        <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
          {t("General stores. Kitchen stock stays under F&B → Kitchen Inventory.")}
        </span>
        <div className="ms-auto flex gap-2">
          <Button variant="outline" onClick={() => setRefreshTick((n) => n + 1)}>
            <RefreshCw className="size-4" /> {t("Refresh")}
          </Button>
          {canManage && (
            <Button
              variant="outline"
              onClick={() => void seedDefaults()}
            >
              {t("Setup defaults")}
            </Button>
          )}
        </div>
      </div>

      <ActBanners msg={seedMsg} err={seedErr} />

      {!canView && !canManage && roles.length > 0 && (
        <p className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {t(
            "Your role can open this module as far as your permissions allow. If a button is missing, ask your Hotel Admin in Staff & Access.",
          )}
        </p>
      )}

      {Section ? <Section {...ctx} /> : null}
    </div>
  )
}
