/*  The PMS Master app suite. One PMS, several apps - like a workspace suite:
    Front Desk is where the day happens; Housekeeping, Operations, Events,
    Revenue, Finance and Admin are their own rooms. The switcher in the top
    bar and the /apps launcher move between them; Search (Ctrl/Cmd+K) jumps
    anywhere and the sidebar follows.

    Every app is open and included - PMS Master is fully open source. */

import {
  Truck,
  Undo2,
  Wrench,
  Warehouse,
  Send,
  Monitor,
  BadgePercent,
  Share2,
  Network,
  MessageCircle,
  PhoneCall,
  BedDouble,
  Briefcase,
  Building2,
  CalendarDays,
  CalendarRange,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Code2,
  ExternalLink,
  FileSpreadsheet,
  HeartPulse,
  Dumbbell,
  Home,
  Landmark,
  Layers,
  LayoutGrid,
  ListChecks,
  ListTodo,
  Package,
  PackageSearch,
  Boxes,
  Printer,
  Plus,
  Receipt,
  ScrollText,
  Settings as SettingsIcon,
  Shirt,
  Smartphone,
  Sparkles,
  Store,
  Tags,
  Ticket,
  Compass,
  TrendingUp,
  UserCog,
  Users,
  UtensilsCrossed,
  ConciergeBell,
  BarChart3,
  ChartLine,
  ShieldCheck,
  Globe,
  Camera,
  HelpCircle,
  Search,
  Lock,
  LayoutDashboard,
  Wallet,
  BookOpen,
  History,
  Banknote,
  Calculator,
  MoonStar,
  FileUp,
  DoorOpen,
  Hash,
  ListOrdered,
  HandCoins,
  CalendarClock,
  Scale,
  Link2,
} from "lucide-react"
import { useEffect, useState } from "react"

import { call } from "./api"

import { hasPerm, type Can } from "./can"

/** "Night audit" is what most hotels call End of Day; EOD is what they type. */
const EOD_KEYWORDS = ["End of day", "EOD", "Close the day", "Roll the date"]

/** Shared tile treatment for switcher and launcher. One quiet system, not a rainbow. */
export const APP_TILE =
  "border border-zinc-200 bg-zinc-50 text-zinc-700"

/** Marketplace is reserved for site Administration, not hotel-level admins. */
export const ADMINISTRATION_ROLES = ["Administrator", "System Manager"]

export function canViewMarketplace(roles: string[], can: Can = null): boolean {
  return hasPerm(
    can,
    roles,
    "Property",
    "view_marketplace",
    ADMINISTRATION_ROLES,
  )
}

export interface AppNavItem {
  to?: string
  href?: string // external (Frappe Desk, HK mobile app) - opens a new tab
  label: string
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>
  roles?: string[] // per-item gate on top of the app's gate (fallback when `perm` is set)
  /** [doctype, permission type] that shows this item (Role Permission Manager) */
  perm?: [string, string]
  /** Sidebar section label within an app (e.g. Cashier / Billing / Books). */
  group?: string
  /** Other words search (Ctrl/Cmd+K) finds this page by. */
  keywords?: string[]
  /** Drawn as a highlighted entry in the sidebar (PMS Master Agent). */
  featured?: boolean
}

export interface AppDef {
  id: string
  name: string
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>
  /** @deprecated kept for callers; all apps share APP_TILE */
  tint: string
  description: string
  /** fallback only: the app shows when the user holds Property: app_<id>
   *  (Role Permission Manager); these were its defaults */
  roles: string[]
  items: AppNavItem[]
  /** extra route prefixes that belong to this app (detail pages etc.) */
  extraPrefixes?: string[]
  /** Shown even when the property's module list does not name this app.
   *  Unit owners are not a module a hotel turns off. */
  always?: boolean
}

const DESK = import.meta.env.PROD ? "" : "http://localhost:8000"

export const APPS: AppDef[] = [
  {
    id: "front-desk",
    name: "Front Desk Operator",
    icon: Building2,
    tint: APP_TILE,
    description: "Arrivals, departures, bookings, guests and billing - the day's front desk work.",
    roles: ["Front Desk", "Night Auditor", "Hotel Admin", "System Manager", "Administrator"],
    items: [
      { to: "/", label: "Today", icon: Home },
      { to: "/assistant", label: "PMS Master Agent", icon: Sparkles, featured: true,
        keywords: ["AI", "Assistant", "Copilot", "Ask"] },
      { to: "/in-house", label: "In House", icon: BedDouble,
        keywords: ["Arrivals", "Departures", "In-house guests", "Who is in", "Due out"] },
      { to: "/reservations", label: "Reservations", icon: ClipboardList },
      { to: "/tape", label: "Tape Chart", icon: LayoutGrid, perm: ["Room", "view_tape"] },
      { to: "/room-board", label: "Room Board", icon: DoorOpen,
        keywords: ["Rooms", "Room status", "Out of order", "Room history"] },
      { to: "/guests", label: "Guest History", icon: Users, perm: ["Guest", "handle_guests"],
        keywords: ["Guests", "Guest profiles", "Past guests"] },
      { to: "/billing", label: "Billing", icon: Receipt,
        keywords: ["Folios", "Bills", "Invoices"] },
      { to: "/end-of-day", label: "Night Audit", icon: MoonStar,
        keywords: EOD_KEYWORDS },
      { to: "/calendar", label: "Calendar", icon: CalendarDays , perm: ["Room", "view_tape"] },
      { to: "/crs", label: "Central Reservations", icon: Search , perm: ["Itinerary", "view_trips"] },
      { to: "/all-properties", label: "All properties", icon: Building2, perm: ["Unit Owner", "read"],
        roles: ["Hotel Admin", "System Manager", "Administrator"],
        keywords: ["Owner", "Portfolio", "Arrivals", "Reservations"] },
      { to: "/room-blocks", label: "Room Blocks", icon: Lock , perm: ["Room Block", "manage_blocks"] },
      { to: "/recreation", label: "Recreation", icon: Dumbbell,
        keywords: ["Gym", "Pool", "Spa", "Membership", "Walk-in"] },
      { to: "/groups", label: "Group Booking", icon: Users, perm: ["Group Booking", "book_group"],
        keywords: ["Groups", "Group bookings", "Rooming list", "Blocks"] },
      { to: "/reports", label: "Reports", icon: ChartLine },
      { to: "/settings/front-desk", label: "Settings", icon: SettingsIcon,
        roles: ["Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: ["/grc", "/cancelled", "/agents"],
  },
  {
    id: "housekeeping",
    name: "Housekeeping Services",
    icon: ClipboardCheck,
    tint: APP_TILE,
    description: "Room cleaning board, housekeeping tasks, lost and found, laundry and the phone app.",
    roles: [
      "Housekeeping", "Housekeeping Supervisor", "Front Desk", "Hotel Admin",
      "System Manager", "Administrator",
    ],
    items: [
      // the board is oversight - supervisors and the desk; attendants work
      // from their task list and the phone app
      { to: "/housekeeping-board", label: "Housekeeping Board", icon: LayoutGrid,
        perm: ["Room", "view_board"],
        keywords: ["Room status", "Dirty rooms", "Assign rooms", "HK board"],
        roles: ["Housekeeping Supervisor", "Front Desk", "Hotel Admin",
                "System Manager", "Administrator"] },
      { to: "/room-board", label: "Room Board", icon: DoorOpen,
        perm: ["Room", "view_board"],
        roles: ["Housekeeping Supervisor", "Front Desk", "Hotel Admin",
                "System Manager", "Administrator"],
        keywords: ["Rooms", "Room history", "Who cleaned", "Room insights"] },
      { to: "/housekeeping", label: "Tasks", icon: ListChecks },
      // the admin's list per room: housekeeping views it and ticks a room once
      // a guest has checked in; only Admin > Room Assets changes it
      { to: "/hk-room-assets", label: "Room Assets", icon: Boxes,
        perm: ["Housekeeping Task", "do_housekeeping"],
        keywords: ["Room items", "Check room items", "Missing items", "Asset check"] },
      { to: "/laundry", label: "Laundry", icon: Shirt },
      { to: "/lost-found", label: "Lost & Found", icon: PackageSearch },
      { to: "/reports", label: "Reports", icon: ChartLine },
      { href: "/pms-master/hk", label: "Phone App", icon: Smartphone },
      { to: "/settings/housekeeping", label: "Settings", icon: SettingsIcon,
        roles: ["Housekeeping Supervisor", "Hotel Admin", "System Manager", "Administrator"] },
    ],
  },
  {
    id: "operations",
    name: "Guest Services & Operations",
    icon: ListTodo,
    tint: APP_TILE,
    description: "Guest requests and tickets, WhatsApp chat, channels and daily operations work.",
    roles: ["Front Desk", "Hotel Admin", "System Manager", "Administrator"],
    items: [
      { to: "/tickets", label: "Guest Requests (Tickets)", icon: Ticket, keywords: ["tickets", "service ticket", "complaint", "sla", "request"] },
      { to: "/whatsapp", label: "WhatsApp", icon: MessageCircle },
      { to: "/channels", label: "Channels", icon: PhoneCall,
        roles: ["Hotel Admin", "System Manager", "Administrator"] },
      { to: "/reports", label: "Reports", icon: ChartLine },
      { to: "/settings/operations", label: "Settings", icon: SettingsIcon,
        roles: ["Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: ["/ops-sla"],
  },
  {
    id: "fnb",
    name: "Food & Beverage",
    icon: UtensilsCrossed,
    tint: APP_TILE,
    description: "Restaurant POS, kitchen display, menus, recipes, ingredients and kitchen stock.",
    roles: ["Front Desk", "Finance", "F&B Manager", "Hotel Admin", "System Manager", "Administrator"],
    items: [
      { to: "/pos", label: "Restaurant POS", icon: UtensilsCrossed },
      { to: "/pos-dashboard", label: "F&B Dashboard", icon: TrendingUp },
      { to: "/kitchen", label: "Kitchen Display", icon: ConciergeBell },
      { to: "/menu-items", label: "Menu", icon: ClipboardList },
      { to: "/ingredients", label: "Ingredients", icon: Boxes,
        keywords: ["Store cupboard", "UOM", "Recipes", "Stock"] },
      { to: "/inventory", label: "Kitchen Inventory", icon: PackageSearch },
      { to: "/outlets", label: "Outlets", icon: Store },
      { to: "/printers", label: "Printers", icon: Printer,
        keywords: ["Kitchen printers", "KOT", "Print station", "Thermal"] },
      { to: "/reports", label: "Reports", icon: ChartLine },
      { to: "/settings/fnb", label: "Settings", icon: SettingsIcon,
        roles: ["Finance", "F&B Manager", "Hotel Admin", "System Manager", "Administrator"] },
    ],
  },
  {
    id: "inventory",
    name: "Hotel Inventory",
    icon: Warehouse,
    tint: APP_TILE,
    description: "General-store items, suppliers and orders, transfers, stock counts and assets.",
    roles: ["Finance", "Storekeeper", "Housekeeping Supervisor", "Hotel Admin",
            "System Manager", "Administrator"],
    items: [
      { to: "/hotel-inventory/dashboard", label: "Inventory Dashboard", icon: PackageSearch,
        perm: ["Inventory Item", "view_inventory"] },
      { to: "/hotel-inventory/items", label: "Items", icon: Boxes,
        perm: ["Inventory Item", "view_inventory"], keywords: ["Store cupboard", "Shampoo", "Linen", "SKU"] },
      { to: "/hotel-inventory/masters", label: "Categories, Units & Locations", icon: ListChecks,
        perm: ["Inventory Item", "view_inventory"] },
      { to: "/hotel-inventory/suppliers", label: "Suppliers", icon: Building2,
        perm: ["Vendor Bill", "view_payables"], keywords: ["Vendors", "Suppliers", "Payables"] },
      { to: "/hotel-inventory/requisitions", label: "Purchase Requisitions", icon: ClipboardList,
        perm: ["Inventory Purchase Order", "create_requisition"] },
      { to: "/hotel-inventory/purchase-orders", label: "Purchase Orders", icon: Receipt,
        perm: ["Inventory Purchase Order", "create_purchase_order"], keywords: ["PO", "Supplier order"] },
      { to: "/hotel-inventory/grn", label: "Goods Received (GRN)", icon: Truck,
        perm: ["Inventory Purchase Order", "receive_goods"], keywords: ["Delivery", "Receiving"] },
      { to: "/hotel-inventory/transfers", label: "Stock Transfers", icon: Undo2,
        perm: ["Inventory Stock Transfer", "transfer_stock"] },
      { to: "/hotel-inventory/issues", label: "Stock Issues & Consumption", icon: Send,
        perm: ["Inventory Stock Issue", "issue_stock"] },
      { to: "/hotel-inventory/returns", label: "Stock Returns", icon: Undo2,
        perm: ["Inventory Stock Return", "receive_returns"] },
      { to: "/hotel-inventory/adjustments", label: "Adjustments & Wastage", icon: Wrench,
        perm: ["Inventory Stock Adjustment", "adjust_stock"] },
      { to: "/hotel-inventory/counts", label: "Stock Audits", icon: ClipboardCheck,
        perm: ["Inventory Stock Count", "conduct_stock_audit"], keywords: ["Physical count", "Stock take"] },
      { to: "/hotel-inventory/assets", label: "Assets", icon: Monitor,
        perm: ["Inventory Asset", "view_assets"], keywords: ["TV", "AC", "Serial number"] },
      { to: "/hotel-inventory/ledger", label: "Inventory Ledger", icon: BookOpen,
        perm: ["Inventory Item", "view_inventory"] },
      { to: "/hotel-inventory/finance", label: "Finance Events", icon: Landmark,
        perm: ["Inventory Financial Event", "view_financial_events"], keywords: ["Journals", "ERPNext", "Consumption expense"] },
      { to: "/hotel-inventory/reports", label: "Inventory Reports", icon: BarChart3,
        perm: ["Inventory Item", "export_inventory_reports"] },
      { to: "/settings/inventory", label: "Settings", icon: SettingsIcon,
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: ["/hotel-inventory"],
  },
  {
    id: "events",
    name: "Banquets & Groups",
    icon: CalendarRange,
    tint: APP_TILE,
    description:
      "Banquet menus and quotations, function bookings, group rooms and pickup lists.",
    roles: ["Front Desk", "Revenue Manager", "Hotel Admin", "System Manager", "Administrator"],
    items: [
      { to: "/banquet", label: "Banquets", icon: CalendarRange },
      { to: "/banquet-month", label: "Month Availability", icon: CalendarRange },
      { to: "/banquet-diary", label: "Function Diary", icon: CalendarDays },
      { to: "/banquet-registers", label: "Registers", icon: ScrollText },
      { to: "/banquet-catalogue", label: "Menus & Services", icon: UtensilsCrossed },
      { to: "/events", label: "All Functions", icon: ListChecks, perm: ["Venue", "read"] },
      { to: "/groups", label: "Groups & Blocks", icon: Users },
      { to: "/venues", label: "Halls & Venues", icon: Landmark, perm: ["Venue", "read"] },
      { to: "/settings/events", label: "Settings", icon: SettingsIcon,
        roles: ["Revenue Manager", "Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: ["/banquet"],
  },
  {
    id: "revenue",
    name: "Revenue Management",
    icon: BarChart3,
    tint: APP_TILE,
    description: "Room rates, seasons, offers, rate plans and the travel partners who bring you bookings.",
    roles: ["Revenue Manager", "Hotel Admin", "System Manager", "Administrator"],
    items: [
      { to: "/dashboard", label: "Revenue Dashboard", icon: LayoutDashboard,
        keywords: ["Dashboard", "KPIs", "ADR", "RevPAR", "Portfolio"] },
      { to: "/owner", label: "Owner view", icon: Smartphone,
        keywords: ["Phone", "Mobile", "Owner", "Flash", "MTD"] },
      { to: "/reports", label: "Reports", icon: ChartLine },
      { to: "/channel-manager", label: "Channel Manager", icon: Share2 },
      { to: "/ota-mappings", label: "OTA Room Mappings", icon: Network },
      { to: "/rate-calendar", label: "Rate Calendar", icon: CalendarDays,
        keywords: ["bar", "best available rate", "base rate", "rack rate", "tariff", "pricing", "price by date"] },
      { to: "/rate-plans", label: "Rate Plans", icon: Tags },
      { to: "/seasons", label: "Seasons", icon: CalendarDays },
      { to: "/rate-restrictions", label: "Stay restrictions", icon: CalendarDays,
        keywords: ["min stay", "max stay", "closed to arrival", "CTA", "CTD", "stop sell", "restriction", "LOS"] },
      { to: "/packages", label: "Packages", icon: Package,
        keywords: ["holiday package", "pacote", "carnaval", "reveillon", "special offer", "feriado", "closed package"] },
      { to: "/guardrails", label: "Guardrails", icon: ShieldCheck },
      { to: "/vouchers", label: "Vouchers", icon: BadgePercent },
      { to: "/long-stay", label: "Long-stay Discounts", icon: BadgePercent,
        keywords: ["length of stay", "LOS", "weekly", "monthly", "extended stay"] },
      { to: "/meal-plans", label: "Meal Plans", icon: UtensilsCrossed },
      { to: "/experiences", label: "Experiences", icon: Compass },
      // also in Admin: Room Types hold the base rates revenue works from
      { to: "/room-types", label: "Room Types", icon: LayoutGrid },
      { to: "/travel-agents", label: "Travel Agents", icon: Briefcase },
      { to: "/companies", label: "Accounts Receivable", icon: Building2,
        keywords: ["Companies", "Corporate accounts", "Credit", "AR"] },
      { to: "/settings/revenue", label: "Settings", icon: SettingsIcon,
        roles: ["Revenue Manager", "Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: ["/revenue-reports"],
  },
  {
    id: "finance",
    name: "Finance & Accounting",
    icon: Landmark,
    tint: APP_TILE,
    description: "Cashier tills, guest bills, payment ledgers, supplier bills, night audit and accounting export.",
    roles: [
      "Finance", "Front Desk", "Night Auditor", "Hotel Admin", "System Manager",
      "Administrator",
    ],
    items: [
      // Cashier
      { to: "/cashier", label: "My Till", icon: Wallet, group: "Cashier" },
      { to: "/cashier/board", label: "All Tills", icon: Landmark, group: "Cashier" },
      { to: "/cashier/sessions", label: "Sessions", icon: Clock, group: "Cashier" },
      { to: "/cashier/petty-cash", label: "Petty Cash", icon: Banknote, group: "Cashier" },
      { to: "/shifts", label: "Shift Handover", icon: Clock, group: "Cashier" },
      { to: "/cashier/fx", label: "Currency Desk", icon: Calculator, group: "Cashier",
        perm: ["Exchange Rate", "use_currency_desk"] },
      // Billing
      { to: "/end-of-day", label: "Night Audit", icon: MoonStar, group: "Billing",
        keywords: EOD_KEYWORDS },
      { to: "/owner", label: "Owner view", icon: Smartphone, group: "Billing",
        keywords: ["Phone", "Mobile", "Owner", "Flash", "MTD"],
        roles: ["Finance", "Night Auditor", "Hotel Admin", "System Manager", "Administrator"] },
      { to: "/billing", label: "Billing", icon: Receipt, group: "Billing" },
      { to: "/folio-history", label: "Folio History", icon: History, group: "Billing" },
      { to: "/allowances", label: "Allowances to approve", icon: ListChecks, group: "Billing",
        perm: ["Folio", "bill"],
        keywords: ["Allowance approval", "Write-off", "Manager approval"] },
      // Books
      { to: "/receivables", label: "Receivables", icon: Building2, group: "Books",
        perm: ["City Ledger Account", "view_account"],
        keywords: ["AR", "Accounts receivable", "City ledger", "Direct bill", "Company invoice"] },
      { to: "/ledgers", label: "Books check", icon: BookOpen, group: "Books",
        keywords: ["Ledgers", "Trial balance", "Journal", "Reconciliation"] },
      { to: "/payables", label: "Payables", icon: HandCoins, group: "Books",
        keywords: ["Accounts payable", "Vendors", "Suppliers", "Supplier bills"],
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
      { to: "/cash-forecast", label: "Cash outlook", icon: CalendarClock, group: "Books",
        keywords: ["Cash flow", "Working capital", "Cash forecast", "Next 5 days"],
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
      { to: "/profit-and-loss", label: "Profit and loss", icon: Scale, group: "Books",
        keywords: ["P&L", "Balance sheet", "Expenses"],
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
      { to: "/transaction-codes", label: "Transaction Codes", icon: Hash, group: "Books",
        keywords: ["Txn codes", "Revenue group", "Chart of accounts"],
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
      { to: "/reason-codes", label: "Reason Codes", icon: ListOrdered, group: "Books",
        keywords: ["Void reason", "Refund reason", "Allowance"],
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
      { to: "/reports", label: "Reports", icon: ChartLine, group: "Books" },
      { to: "/accounting-export", label: "Accounting Export", icon: FileSpreadsheet, group: "Books",
        perm: ["Folio Ledger Entry", "export_books"] },
      { to: "/settings/finance", label: "Settings", icon: SettingsIcon, group: "Books",
        roles: ["Finance", "Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: [
      "/billing/", "/cashier/", "/ledgers", "/receivables", "/folio-history",
      "/end-of-day", "/night-audit", "/reason-codes", "/transaction-codes",
      "/voids-allowances", "/balance-sheet", "/allowances",
    ],
  },
  {
    id: "booking-engine",
    name: "Booking Engine",
    icon: Globe,
    tint: APP_TILE,
    description: "Your direct booking page: property profile, photos, FAQs, SEO and online payments.",
    roles: ["Revenue Manager", "Hotel Admin", "System Manager", "Administrator"],
    items: [
      { to: "/booking-settings/profile", label: "Hotel Profile", icon: Home },
      { to: "/booking-settings/amenities", label: "Amenities", icon: ClipboardList },
      { to: "/booking-settings/photos", label: "Photos", icon: Camera },
      { to: "/booking-settings/policies", label: "Policies", icon: ScrollText },
      { to: "/booking-settings/payments", label: "Payments", icon: Receipt },
      { to: "/booking-settings/faq", label: "FAQ", icon: HelpCircle },
      { to: "/booking-settings/seo", label: "SEO", icon: Search },
      { to: "/booking-settings/links", label: "Booking links", icon: Link2 },
      { to: "/settings/booking-engine", label: "Settings", icon: SettingsIcon,
        roles: ["Revenue Manager", "Hotel Admin", "System Manager", "Administrator"] },
    ],
    extraPrefixes: ["/booking-settings"],
  },
  {
    id: "admin",
    name: "System Administration",
    icon: SettingsIcon,
    tint: APP_TILE,
    description: "Hotel settings, staff roles and access, rooms setup, activity audit and the Marketplace.",
    roles: ["Hotel Admin", "System Manager", "Administrator"],
    // every other settings page belongs here unless a module app claims it
    extraPrefixes: ["/settings"],
    items: [
      { to: "/settings/general", label: "Settings", icon: SettingsIcon },
      { to: "/health", label: "System Health", icon: HeartPulse },
      // the setup trio, in the order you set a property up
      { to: "/floors", label: "Floors", icon: Layers,
        keywords: ["Floor order", "Storeys", "Levels"] },
      { to: "/room-types", label: "Room Types", icon: LayoutGrid },
      { to: "/rooms", label: "Rooms", icon: BedDouble,
        keywords: ["Add rooms", "Room setup", "Floors", "Room numbers"] },
      { to: "/room-assets", label: "Room Assets", icon: Boxes,
        perm: ["Property", "configure"],
        keywords: ["Room inventory", "Room items", "Asset count", "Missing items", "Checklist"] },
      { to: "/unit-owners", label: "Unit owners", icon: Building2,
        keywords: ["Owner", "Landlord", "Owner login", "Owner portal"] },
      { to: "/activity", label: "Activity Log", icon: ScrollText },
      { to: "/marketplace", label: "Marketplace", icon: Store,
        perm: ["Property", "view_marketplace"], roles: ADMINISTRATION_ROLES },
      {
        to: "/developers",
        label: "Developers",
        icon: Code2,
        roles: ["System Manager", "Administrator"],
      },
      {
        to: "/go-live",
        label: "Go-live Import",
        icon: FileUp,
      },
      {
        to: "/setup",
        label: "New Property",
        icon: Plus,
        roles: ["System Manager", "Administrator"],
      },
      { to: "/settings/staff", label: "Staff & Access", icon: UserCog },
      { to: "/finish-setup", label: "Finish setup", icon: ListChecks, keywords: ["onboarding", "checklist", "getting started", "setup wizard"] },
      {
        href: `${DESK}/app/build`,
        label: "Frappe Desk",
        icon: ExternalLink,
        roles: ["Administrator", "System Manager"],
      },
    ],
  },
  {
    id: "unit-owners",
    name: "Unit Owner Portfolio",
    icon: Building2,
    tint: APP_TILE,
    description: "Occupancy, bookings and earnings for the units you own, in one simple view.",
    roles: ["Owner"],
    always: true,
    items: [
      { to: "/unit-owners", label: "My units", icon: Building2,
        keywords: ["Owner portal", "My units", "Occupancy"] },
    ],
  },
]

/** Which app owns a path? Longest matching item route wins; "/" only exact.
 *  A page listed in two apps (End of Day, Room Types) belongs to
 *  the first one *among* the apps given - pass the user's visible apps so
 *  the page opens inside an app they can actually see. */
export function appForPath(pathname: string, among: AppDef[] = APPS, keep?: string): AppDef {
  const pool = among.length ? among : APPS
  // The app you are in stays put: a page it lists (Rooms from Housekeeping,
  // Reports from Finance) or a drill-in (a folio, a GRC, a guest) opens
  // inside it. Only another app's own menu page switches apps.
  const kept = keep ? pool.find((a) => a.id === keep) : undefined
  if (kept) {
    const owns = (a: AppDef) =>
      [...a.items.filter((i) => i.to).map((i) => i.to!), ...(a.extraPrefixes ?? [])].some(
        (p) => (p === "/" ? pathname === "/" : pathname === p || pathname.startsWith(p.endsWith("/") ? p : p + "/")),
      )
    if (owns(kept)) return kept
    const menuApp = pool.find((a) => a.items.some((i) => i.to === pathname))
    return menuApp ?? kept
  }
  let best: { app: AppDef; len: number } | null = null
  for (const app of pool) {
    const prefixes = [
      ...app.items.filter((i) => i.to).map((i) => i.to!),
      ...(app.extraPrefixes ?? []),
    ]
    for (const p of prefixes) {
      const hit =
        p === "/" ? pathname === "/" : pathname === p || pathname.startsWith(p + "/") || pathname.startsWith(p)
      if (hit && (!best || p.length > best.len))
        best = { app, len: p.length }
    }
  }
  return best?.app ?? APPS[0]
}

/** The apps this user can reach: their roles must allow it AND the
 *  property must actually run it. Roles alone were never enough - Front
 *  Desk unlocks both F&B and Banquets, so a serviced-apartment operator
 *  had no way to not see them. */
export function visibleApps(roles: string[], modules?: string[], can: Can = null): AppDef[] {
  return APPS.filter(
    (a) =>
      hasPerm(can, roles, "Property", appPerm(a.id), a.roles) &&
      (!modules?.length || modules.includes(a.id)),
  )
}

/** The Property permission type that opens an app: app_front_desk, ... */
export const appPerm = (id: string) => `app_${id.replace(/-/g, "_")}`

/** Is this menu item for this user? Its permission, else its role list. */
export function itemVisible(item: AppNavItem, roles: string[], can: Can = null): boolean {
  if (item.perm) return hasPerm(can, roles, item.perm[0], item.perm[1], item.roles)
  return !item.roles || item.roles.some((r) => roles.includes(r))
}

/** A connected app from the App Registry (pms_master.apps.my_apps): an add-on on
 *  its own site, paired in Marketplace. The server already filtered it to
 *  the roles its manifest names. */
export interface ConnectedApp {
  app_id: string
  name: string
  icon?: string | null
  url: string
}

/** The connected apps this person may open. Empty until it answers, and on
 *  any error: the built-in apps never wait on it. */
export function useConnectedApps(): ConnectedApp[] {
  const [apps, setApps] = useState<ConnectedApp[]>([])
  useEffect(() => {
    let live = true
    call<ConnectedApp[]>("pms_master.apps.my_apps")
      .then((rows) => live && setApps(rows ?? []))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  return apps
}
