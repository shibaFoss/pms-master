"""General hotel inventory: everything that is not F&B stock.

One shared idea with the kitchen module (pms_master.inventory), kept apart
deliberately: a single writer (_apply_move) holding sorted locks, one
ledger row per move, balances as a projection keyed {location}::{item}.
The differences from kitchen stock are just as deliberate:

- The ledger here is append-only. Corrections are reversal rows, never a
  rewrite of history (kitchen stock dates entries in the past and ripples
  later balances
  general stock posts in order and reverses).
- Transfers and issues may never take a location below zero. Adjustments
  and reversals may, and say so loudly - the same "stale count" signal the
  kitchen uses, never a silent clamp.
- Cost follows the property's existing stock_cost_method setting and the
  same cost_after_receipt() rule as ingredients. No second costing method.
- Money: every stock-changing posting may emit one Inventory Financial
  Event (idempotent, referencing its source document). Transfers emit
  none. Whether consumption is expensed in the management books is a
  property setting (inventory_expense_policy)
  the default keeps today's
  books exactly as they are - supplier bills expensed on approval.

Authorization is require_perm on the document each action touches, with
property scope enforced by authz plus the checks below (a location or item
from another property is refused even when its name is guessed).
"""

import math
import uuid
from collections import deque

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, nowdate

from pms_master.authz import require_perm
from pms_master.inventory import AVERAGE_COST, cost_after_receipt
from pms_master.settings import get_setting

ITEM_TYPES = ("Consumable", "Non-consumable", "Durable Asset", "Linen",
              "Equipment", "Maintenance Spare Part")
DEFAULT_CATEGORIES = ("Housekeeping", "Room Amenities", "Linen & Bedding",
                      "Laundry", "Cleaning Supplies", "Maintenance", "Electrical",
                      "Plumbing", "Office Supplies", "Guest Supplies",
                      "Furniture", "Equipment", "Miscellaneous")
DEFAULT_UOMS = (("pc", "Pieces"), ("box", "Boxes"), ("ctn", "Cartons"),
                ("kg", "Kilograms"), ("g", "Grams"), ("L", "Litres"),
                ("ml", "Millilitres"), ("pack", "Packs"), ("set", "Sets"),
                ("roll", "Rolls"), ("bottle", "Bottles"), ("dozen", "Dozens"))
_CLOSED_PO = ("Cancelled", "Closed")
_OPEN_PO = ("Approved", "Sent", "Partially Received")


# ------------------------------------------------------------------ helpers

def _rows(rows):
    if isinstance(rows, str):
        return frappe.parse_json(rows) or []
    return rows or []


def _number(value) -> float:
    try:
        out = float(value)
    except (TypeError, ValueError):
        return math.nan
    return out if math.isfinite(out) else math.nan


def _positive(value, label: str) -> float:
    out = _number(value)
    if not out > 0:
        frappe.throw(_("{0} must be above zero.").format(label))
    return out


def _non_negative(value, label: str) -> float:
    out = _number(value if value not in (None, "") else 0)
    if not out >= 0:
        frappe.throw(_("{0} cannot be below zero.").format(label))
    return out


def check_location(property: str, location: str, *, active_only: bool = True) -> dict:
    """A storage location at this property - refuse another hotel's store."""
    loc = frappe.db.get_value("Inventory Location", location,
                              ["name", "property", "location_name", "location_type",
                               "is_active", "is_system"], as_dict=True)
    if not loc or loc.property != property:
        frappe.throw(_("That storage location is not at this property."))
    if active_only and not cint(loc.is_active) and not cint(loc.is_system):
        frappe.throw(_("{0} is inactive.").format(loc.location_name))
    return loc


def check_item(property: str, item: str, *, active_only: bool = False) -> dict:
    row = frappe.db.get_value("Inventory Item", item,
                              ["name", "property", "item_name", "item_code", "base_uom",
                               "purchase_uom", "issue_uom", "category", "item_type",
                               "default_purchase_cost", "is_active", "track_batch",
                               "track_expiry"], as_dict=True)
    if not row or row.property != property:
        frappe.throw(_("That item is not at this property."))
    if active_only and not cint(row.is_active):
        frappe.throw(_("{0} is inactive.").format(row.item_name))
    return row


def _check_uom(property: str, uom: str | None) -> None:
    if uom and frappe.db.get_value("Inventory UOM", uom, "property") != property:
        frappe.throw(_("That unit of measurement belongs to another property."))


def _check_vendor(property: str, vendor: str | None) -> dict | None:
    if not vendor:
        return None
    row = frappe.db.get_value("Vendor", vendor, ["name", "vendor_name", "property",
                                                 "payment_terms_days", "disabled"], as_dict=True)
    if not row or row.property != property:
        frappe.throw(_("That supplier is not at this property."))
    return row


def _stock_name(location: str, item: str) -> str:
    return f"{location}::{item}"


def _stock_row(property: str, location: str, item: str, *, for_update: bool = False) -> str:
    """Balance row created on first touch under its deterministic name -
    the composite key is the primary key, so the database, not a race,
    refuses duplicates (same reasoning as Ingredient Stock)."""
    name = _stock_name(location, item)
    if frappe.db.get_value("Inventory Stock", name, "name", for_update=for_update):
        return name
    try:
        doc = frappe.get_doc({
            "doctype": "Inventory Stock", "name": name, "property": property,
            "location": location, "item": item, "qty_on_hand": 0.0,
        })
        doc.flags.name_set = True
        doc.insert(ignore_permissions=True)
    except frappe.DuplicateEntryError:
        frappe.db.get_value("Inventory Stock", name, "name", for_update=True)
    return name


def _balance(property: str, location: str, item: str) -> float:
    return flt(frappe.db.get_value("Inventory Stock", _stock_name(location, item),
                                   "qty_on_hand") or 0)


def _lock_for_writing(property: str, pairs: list) -> None:
    """Hold items then their balance rows (sorted: one global lock order,
    so two transfers crossing in opposite directions cannot deadlock).
    Nothing is written yet, so the request commits first and every read
    after the lock sees the newest committed stock - the same pattern as
    kitchen stock's manual entries."""
    uniq = sorted(set(pairs))
    if not uniq:
        return
    frappe.db.commit()  # nosemgrep: frappe-manual-commit -- nothing written yet; reads after the lock need a fresh snapshot
    for item in sorted({i for _loc, i in uniq}):
        frappe.db.get_value("Inventory Item", item, "name", for_update=True)
    names = tuple(_stock_name(loc, item) for loc, item in uniq)
    frappe.db.sql(  # nosemgrep: frappe-sql-format-injection -- names are deterministic row ids; values are parameters
        """select name from `tabInventory Stock` where name in %s
           order by name for update""", (names,))


def _log(action: str, doctype: str, name: str, property: str, rationale: str) -> None:
    try:
        from pms_master.savings import log_action
        log_action(action, doctype, name, property, rationale=rationale, channel="API")
    except Exception:
        pass


def _account_map(property: str) -> dict:
    out = {}
    for line in (get_setting(property, "inventory_account_map") or "").splitlines():
        sep = "=" if "=" in line else ":" if ":" in line else None
        if not sep or line.lstrip().startswith("#"):
            continue
        key, account = (p.strip() for p in line.split(sep, 1))
        if key and account:
            out[key] = account
    return out


def expense_policy(property: str) -> str:
    """'On purchase' (legacy books: bills expensed on approval) or
    'On consumption' (inventory asset + consumption expense)."""
    return get_setting(property, "inventory_expense_policy") or "On purchase"


def po_approval_limit(property: str) -> float:
    """0 = anyone holding PO approval permission may approve any order.
    Above the limit only a Hotel Admin (or IT) may approve - set in
    Settings -> Hotel Inventory."""
    return flt(get_setting(property, "inventory_po_approval_limit") or 0)


def emit_financial_event(property: str, event_type: str, source_doctype: str,
                         source_name: str, amount: float, *,
                         lines: list | None = None, department: str | None = None,
                         expense_category: str | None = None,
                         event_date: str | None = None, idempotency_key: str | None = None,
                         source_module: str = "General Hotel Inventory",
                         on_purchase_policy_memo: bool = False) -> str | None:
    """One financial event per source + type, however often retried.
    Lines are {account_key, debit, credit}
    account names resolve from the
    property's inventory account map. In legacy 'On purchase' books,
    consumption-side events are recorded as Memo so the management P&L
    (which expenses the vendor bill) never double-counts."""
    key = idempotency_key or f"{source_doctype}:{source_name}:{event_type}"
    existing = frappe.db.get_value("Inventory Financial Event",
                                   {"idempotency_key": key}, "name")
    if existing:
        return existing
    amount = flt(amount, 2)
    if abs(amount) < 0.005 and not lines:
        return None
    accounts = _account_map(property)
    rows = []
    for ln in lines or []:
        rows.append({
            "account_key": ln.get("account_key"),
            "account": accounts.get(ln.get("account_key") or "") or ln.get("account"),
            "debit": flt(ln.get("debit"), 2), "credit": flt(ln.get("credit"), 2),
            "department": ln.get("department") or department,
        })
    status = "Posted"
    if on_purchase_policy_memo and expense_policy(property) != "On consumption":
        status = "Memo"
    if rows and any(not r["account"] for r in rows) and cint(get_setting(property, "inventory_gl_enabled")):
        status = "Failed"
    currency = frappe.db.get_value("Property", property, "currency")
    doc = frappe.get_doc({
        "doctype": "Inventory Financial Event", "property": property,
        "status": status, "event_type": event_type, "source_module": source_module,
        "source_doctype": source_doctype, "source_name": source_name,
        "event_date": event_date or nowdate(), "amount": amount,
        "currency": currency, "department": department,
        "expense_category": expense_category, "idempotency_key": key,
        "lines": rows,
    }).insert(ignore_permissions=True)
    return doc.name


def reverse_financial_events(property: str, source_doctype: str, source_name: str,
                             event_type: str, reason: str) -> list:
    """Reverse every Posted/Memo event of one source+type: a mirror event
    (signs swapped) plus the original marked Reversed. Corrections never
    edit a posted event."""
    done = []
    for ev in frappe.get_all("Inventory Financial Event",
                             filters={"property": property, "source_doctype": source_doctype,
                                      "source_name": source_name, "event_type": event_type,
                                      "status": ("in", ("Posted", "Memo"))},
                             fields=["name", "amount", "event_date", "department",
                                     "expense_category", "idempotency_key"]):
        lines = [{"account_key": l.account_key, "account": l.account,
                  "debit": l.credit, "credit": l.debit, "department": l.department}
                 for l in frappe.get_all("Inventory Financial Event Line",
                                         filters={"parent": ev.name, "parenttype": "Inventory Financial Event"},
                                         fields=["account_key", "account", "debit", "credit", "department"])]
        new = emit_financial_event(
            property, event_type, source_doctype, source_name, ev.amount,
            lines=lines, department=ev.department, expense_category=ev.expense_category,
            event_date=ev.event_date,
            idempotency_key=f"{ev.idempotency_key}:reversal",
            on_purchase_policy_memo=False)
        if new:
            frappe.db.set_value("Inventory Financial Event", new,
                                {"reversal_of": ev.name, "note": (reason or "")[:500]})
            frappe.db.set_value("Inventory Financial Event", ev.name,
                                {"status": "Reversed", "note": (reason or "")[:500]})
            done.append(new)
    return done


# --------------------------------------------------------------- UOM amounts

def conversion_factor(property: str, from_uom: str, to_uom: str,
                      item: str | None = None) -> float:
    """How many `to_uom` in one `from_uom`, walking the property's
    conversion graph (item-specific rows win at the first hop). 1.0 for the
    same unit
    refusal when no path exists - a guessed factor would
    silently corrupt every balance it touched."""
    if not from_uom or not to_uom or from_uom == to_uom:
        return 1.0
    edges: dict[str, list] = {}

    def add(a, b, f):
        if f and math.isfinite(f) and f > 0:
            edges.setdefault(a, []).append((b, f))

    filters = {"property": property}
    for r in frappe.get_all("Inventory UOM Conversion", filters=filters,
                            fields=["from_uom", "to_uom", "factor", "item"]):
        add(r.from_uom, r.to_uom, flt(r.factor))
        if flt(r.factor) > 0:
            add(r.to_uom, r.from_uom, 1.0 / flt(r.factor))
    seen = {from_uom: 1.0}
    queue = deque([from_uom])
    while queue:
        cur = queue.popleft()
        for nxt, f in edges.get(cur, []):
            if nxt in seen:
                continue
            seen[nxt] = seen[cur] * f
            if nxt == to_uom:
                return seen[nxt]
            queue.append(nxt)
    frappe.throw(_("There is no unit conversion from {0} to {1} at this property.")
                 .format(from_uom, to_uom))


def to_base_qty(property: str, item_row: dict, qty: float, uom: str | None) -> float:
    """A typed quantity in `uom` (default: the item's base unit) as base units."""
    qty = _positive(qty, _("Quantity"))
    src = uom or item_row["base_uom"]
    _check_uom(property, src)
    return round(qty * conversion_factor(property, src, item_row["base_uom"], item_row["name"]), 6)


def _cost_of(item: str, cost: float | None) -> float:
    if cost is not None:
        return flt(cost)
    return flt(frappe.db.get_value("Inventory Item", item, "default_purchase_cost") or 0)


# ------------------------------------------------------------------- writer

def _apply_move(property: str, location: str, item: str, qty_change: float,
                reason: str, *, ref_dt: str | None = None, ref_dn: str | None = None,
                note: str | None = None, supplier: str | None = None,
                invoice_no: str | None = None, batch_id: str | None = None,
                batch_no: str | None = None, expiry_date: str | None = None,
                department: str | None = None, cost: float | None = None,
                idempotency_key: str | None = None,
                reversal_of: str | None = None,
                allow_negative: bool = False) -> tuple:
    """THE only writer of Inventory Stock.qty_on_hand and Inventory Ledger
    Entry. Caller holds the locks (_lock_for_writing). One move = one
    balance update + one append-only ledger row. Returns (on_hand, entry).

    Negative balances are refused here unless allow_negative - transfers
    and issues pass False
    adjustments/reversals pass True and the ledger
    row still records the signed change so the shelf state is visible."""
    if idempotency_key and frappe.db.exists("Inventory Ledger Entry",
                                             {"idempotency_key": idempotency_key}):
        frappe.throw(_("This stock movement was already posted (duplicate refused)."))
    name = _stock_row(property, location, item, for_update=True)
    current = flt(frappe.db.get_value("Inventory Stock", name, "qty_on_hand",
                                      for_update=True) or 0)
    qty_change = round(float(qty_change), 6)
    after = round(current + qty_change, 6)
    if after < -1e-9 and not allow_negative:
        item_name = frappe.db.get_value("Inventory Item", item, "item_name")
        loc_name = frappe.db.get_value("Inventory Location", location, "location_name")
        frappe.throw(_("Not enough {0} at {1}: {2:g} on hand, {3:g} requested.")
                     .format(item_name, loc_name, current, abs(qty_change)))
    unit_cost = _cost_of(item, cost)
    frappe.db.set_value("Inventory Stock", name, "qty_on_hand", after,
                        update_modified=False)
    entry = frappe.get_doc({
        "doctype": "Inventory Ledger Entry", "property": property,
        "location": location, "item": item, "qty_change": qty_change,
        "balance_after": after, "reason": reason, "posted_at": frappe.utils.now(),
        "reference_doctype": ref_dt, "reference_name": ref_dn, "note": note,
        "supplier": supplier, "invoice_no": invoice_no, "batch_id": batch_id,
        "batch_no": batch_no, "expiry_date": expiry_date, "department": department,
        "unit_cost": unit_cost, "total_cost": round(qty_change * unit_cost, 2),
        "idempotency_key": idempotency_key, "reversal_of": reversal_of,
    }).insert(ignore_permissions=True)
    _low_stock_note(property, location, item, qty_change, current, after)
    return after, entry.name


def _low_stock_note(property: str, location: str, item: str,
                    change: float, before: float, after: float) -> None:
    """Tell the bell only on the crossing move - the same rule as kitchen
    low stock, so a shelf already below its minimum stays quiet."""
    if change >= 0:
        return
    row = frappe.db.get_value("Inventory Stock", _stock_name(location, item),
                              ["min_level"], as_dict=True)
    par = flt(row.min_level) if row else 0
    if not par or after > par or before <= par:
        return
    try:
        from pms_master import notifications
        name = frappe.db.get_value("Inventory Item", item, "item_name")
        loc_name = frappe.db.get_value("Inventory Location", location, "location_name")
        notifications.record(property, "inventory",
                             f"Low stock - {name}: {after:g} left at {loc_name} (minimum {par:g})",
                             doctype="Inventory Item", name=item, route="/hotel-inventory/items")
    except Exception:
        pass


def _lock_pairs_checked(property: str, pairs: list) -> list:
    """Validate every (location, item) belongs to this property, then lock."""
    for location, item in pairs:
        check_location(property, location)
        check_item(property, item)
    uniq = sorted(set(pairs))
    _lock_for_writing(property, uniq)
    return uniq


def reverse_stock_entry(property: str, ledger_entry: str, reason: str) -> str:
    """Post the mirror of one ledger row (same item/location, negated qty
    and cost). The original stands; history explains itself."""
    if not (reason or "").strip():
        frappe.throw(_("A reason is required to reverse a stock entry."))
    row = frappe.db.get_value(
        "Inventory Ledger Entry", ledger_entry,
        ["name", "property", "location", "item", "qty_change", "reason",
         "reference_doctype", "reference_name", "batch_id", "batch_no",
         "expiry_date", "supplier", "invoice_no", "department", "unit_cost",
         "reversal_of"], as_dict=True)
    if not row or row.property != property:
        frappe.throw(_("Stock entry not found."))
    if row.reversal_of:
        frappe.throw(_("A reversal entry cannot itself be reversed."))
    if frappe.db.exists("Inventory Ledger Entry", {"reversal_of": ledger_entry}):
        frappe.throw(_("This entry has already been reversed."))
    _lock_pairs_checked(property, [(row.location, row.item)])
    if frappe.db.exists("Inventory Ledger Entry", {"reversal_of": ledger_entry}):
        frappe.throw(_("This entry has already been reversed."))
    _after, new = _apply_move(
        property, row.location, row.item, -flt(row.qty_change), "Reversal",
        ref_dt=row.reference_doctype, ref_dn=row.reference_name,
        note=reason.strip()[:500], batch_id=row.batch_id, batch_no=row.batch_no,
        expiry_date=row.expiry_date, supplier=row.supplier,
        invoice_no=row.invoice_no, department=row.department,
        cost=flt(row.unit_cost), reversal_of=ledger_entry, allow_negative=True)
    _log("hotel_inventory_reversal", "Inventory Ledger Entry", new, property,
         f"Reversed {ledger_entry} - {reason.strip()[:80]}")
    return new


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Adjustment", "approve_adjustment",
              scope={"ledger_entry": "Inventory Ledger Entry"})
def reverse_entry(property: str, ledger_entry: str, reason: str):
    return {"ok": True, "entry": reverse_stock_entry(property, ledger_entry, reason)}


def in_transit_location(property: str) -> str:
    """The per-property in-transit location transfers pass through, so a
    dispatch can decrease the source the moment goods leave while the
    destination only grows when they arrive - totals never change."""
    name = frappe.db.get_value("Inventory Location",
                               {"property": property, "location_type": "In Transit",
                                "is_system": 1}, "name")
    if name:
        return name
    doc = frappe.get_doc({
        "doctype": "Inventory Location", "property": property,
        "location_code": "IN-TRANSIT", "location_name": "In Transit",
        "location_type": "In Transit", "is_system": 1, "is_active": 1,
    }).insert(ignore_permissions=True)
    return doc.name


def quarantine_location(property: str) -> str:
    name = frappe.db.get_value("Inventory Location",
                               {"property": property, "location_type": "Quarantine",
                                "is_system": 1}, "name")
    if name:
        return name
    doc = frappe.get_doc({
        "doctype": "Inventory Location", "property": property,
        "location_code": "QUARANTINE", "location_name": "Quarantine (Damaged)",
        "location_type": "Quarantine", "is_system": 1, "is_active": 1,
    }).insert(ignore_permissions=True)
    return doc.name


# ------------------------------------------------------------------ defaults

@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items")
def seed_defaults(property: str):
    """First-run masters for a hotel: the standard categories, units and a
    Main Store. Idempotent - existing rows are kept, never duplicated."""
    for cat in DEFAULT_CATEGORIES:
        if not frappe.db.exists("Inventory Category", {"property": property, "category_name": cat}):
            frappe.get_doc({"doctype": "Inventory Category", "property": property,
                            "category_name": cat}).insert(ignore_permissions=True)
    for code, label in DEFAULT_UOMS:
        if not frappe.db.exists("Inventory UOM", {"property": property, "uom_code": code}):
            frappe.get_doc({"doctype": "Inventory UOM", "property": property,
                            "uom_code": code, "uom_name": label,
                            "is_base": 1 if code == "pc" else 0}).insert(ignore_permissions=True)
    if not frappe.db.exists("Inventory Location", {"property": property, "location_code": "MAIN"}):
        frappe.get_doc({"doctype": "Inventory Location", "property": property,
                        "location_code": "MAIN", "location_name": "Main Store",
                        "location_type": "Store"}).insert(ignore_permissions=True)
    in_transit_location(property)
    quarantine_location(property)
    return {"ok": True}


# ------------------------------------------------------------------- masters

@frappe.whitelist()
@require_perm("Inventory Item", "manage_categories")
def save_category(property: str, category_name: str, parent_category: str | None = None,
                  is_active: int = 1, description: str | None = None,
                  name: str | None = None):
    if not (category_name or "").strip():
        frappe.throw(_("A category needs a name."))
    if parent_category:
        if frappe.db.get_value("Inventory Category", parent_category, "property") != property:
            frappe.throw(_("That parent category belongs to another property."))
        if name and parent_category == name:
            frappe.throw(_("A category cannot be its own parent."))
    clash = frappe.db.get_value("Inventory Category", {
        "property": property, "category_name": category_name.strip(),
        "parent_category": parent_category or None, "name": ("!=", name or "")}, "name")
    if clash:
        frappe.throw(_("There is already a category called {0} here.").format(category_name))
    values = {"property": property, "category_name": category_name.strip(),
              "parent_category": parent_category or None, "is_active": cint(is_active),
              "description": (description or "").strip() or None}
    if name:
        doc = frappe.get_doc("Inventory Category", name)
        if doc.property != property:
            frappe.throw(_("That category belongs to another property."))
        doc.update(values)
        doc.save(ignore_permissions=True)
    else:
        doc = frappe.get_doc({"doctype": "Inventory Category", **values}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def categories(property: str, include_inactive: int = 0):
    filters = {"property": property}
    if not cint(include_inactive):
        filters["is_active"] = 1
    return frappe.get_all("Inventory Category", filters=filters,
                          fields=["name", "category_name", "parent_category", "description", "is_active"],
                          order_by="category_name asc", limit_page_length=0)


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items")
def save_uom(property: str, uom_code: str, uom_name: str, is_base: int = 0,
             is_active: int = 1, name: str | None = None):
    code = (uom_code or "").strip()
    if not code or not (uom_name or "").strip():
        frappe.throw(_("A unit needs a code and a name."))
    clash = frappe.db.get_value("Inventory UOM", {
        "property": property, "uom_code": code, "name": ("!=", name or "")}, "name")
    if clash:
        frappe.throw(_("Unit code {0} already exists here.").format(code))
    values = {"property": property, "uom_code": code, "uom_name": uom_name.strip(),
              "is_base": cint(is_base), "is_active": cint(is_active)}
    if name:
        doc = frappe.get_doc("Inventory UOM", name)
        if doc.property != property:
            frappe.throw(_("That unit belongs to another property."))
        doc.update(values)
        doc.save(ignore_permissions=True)
    else:
        doc = frappe.get_doc({"doctype": "Inventory UOM", **values}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def uoms(property: str, include_inactive: int = 0):
    filters = {"property": property}
    if not cint(include_inactive):
        filters["is_active"] = 1
    return frappe.get_all("Inventory UOM", filters=filters,
                          fields=["name", "uom_code", "uom_name", "is_base", "is_active"],
                          order_by="uom_name asc", limit_page_length=0)


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items")
def save_uom_conversion(property: str, from_uom: str, to_uom: str, factor: float,
                        item: str | None = None, name: str | None = None):
    _check_uom(property, from_uom)
    _check_uom(property, to_uom)
    if item:
        check_item(property, item)
    factor = _positive(factor, _("Conversion factor"))
    if from_uom == to_uom and abs(factor - 1) > 1e-12:
        frappe.throw(_("A unit converts to itself only by a factor of 1."))
    filters = {"property": property, "from_uom": from_uom, "to_uom": to_uom,
               "item": item or None, "name": ("!=", name or "")}
    if frappe.db.exists("Inventory UOM Conversion", filters):
        frappe.throw(_("That conversion already exists at this property."))
    values = {"property": property, "from_uom": from_uom, "to_uom": to_uom,
              "factor": factor, "item": item or None}
    if name:
        doc = frappe.get_doc("Inventory UOM Conversion", name)
        if doc.property != property:
            frappe.throw(_("That conversion belongs to another property."))
        doc.update(values)
        doc.save(ignore_permissions=True)
    else:
        doc = frappe.get_doc({"doctype": "Inventory UOM Conversion", **values}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def uom_conversions(property: str):
    return frappe.get_all("Inventory UOM Conversion", filters={"property": property},
                          fields=["name", "from_uom", "to_uom", "factor", "item"],
                          order_by="from_uom asc, to_uom asc", limit_page_length=0)


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_locations")
def save_location(property: str, location_name: str, location_code: str,
                  parent_location: str | None = None, location_type: str = "Store",
                  department: str | None = None, responsible_user: str | None = None,
                  description: str | None = None, is_active: int = 1,
                  name: str | None = None):
    if not (location_name or "").strip() or not (location_code or "").strip():
        frappe.throw(_("A location needs a name and a code."))
    if location_type not in ("Store", "Department", "Quarantine", "In Transit", "Floor Store"):
        frappe.throw(_("Unknown location type."))
    code = location_code.strip()
    clash = frappe.db.get_value("Inventory Location", {
        "property": property, "location_code": code, "name": ("!=", name or "")}, "name")
    if clash:
        frappe.throw(_("Location code {0} already exists here.").format(code))
    if parent_location:
        check_location(property, parent_location, active_only=False)
        if name and parent_location == name:
            frappe.throw(_("A location cannot be its own parent."))
    values = {"property": property, "location_name": location_name.strip(),
              "location_code": code, "parent_location": parent_location or None,
              "location_type": location_type, "department": (department or "").strip() or None,
              "responsible_user": responsible_user or None,
              "description": (description or "").strip() or None, "is_active": cint(is_active)}
    if name:
        doc = frappe.get_doc("Inventory Location", name)
        if doc.property != property:
            frappe.throw(_("That location belongs to another property."))
        if cint(doc.is_system):
            frappe.throw(_("System locations (In Transit, Quarantine) cannot be edited here."))
        doc.update(values)
        doc.save(ignore_permissions=True)
    else:
        doc = frappe.get_doc({"doctype": "Inventory Location", **values}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def locations(property: str, include_inactive: int = 0, include_system: int = 1):
    filters = {"property": property}
    if not cint(include_inactive):
        filters["is_active"] = 1
    rows = frappe.get_all(
        "Inventory Location", filters=filters,
        fields=["name", "location_code", "location_name", "parent_location",
                "location_type", "department", "responsible_user", "is_active", "is_system"],
        order_by="location_name asc", limit_page_length=0)
    if not cint(include_system):
        rows = [r for r in rows if not cint(r.is_system)]
    return rows


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items")
def save_item(property: str, item_code: str, item_name: str, base_uom: str,
              category: str | None = None, subcategory: str | None = None,
              item_type: str = "Consumable", barcode: str | None = None,
              description: str | None = None, image: str | None = None,
              brand: str | None = None, default_supplier: str | None = None,
              purchase_uom: str | None = None, issue_uom: str | None = None,
              default_purchase_cost: float | None = None, tax_rate: float | None = None,
              track_expiry: int = 0, track_batch: int = 0, track_serial: int = 0,
              is_active: int = 1, name: str | None = None):
    code = (item_code or "").strip()
    if not code or not (item_name or "").strip():
        frappe.throw(_("An item needs a code and a name."))
    if item_type not in ITEM_TYPES:
        frappe.throw(_("Unknown item type."))
    _check_uom(property, base_uom)
    _check_uom(property, purchase_uom)
    _check_uom(property, issue_uom)
    if category and frappe.db.get_value("Inventory Category", category, "property") != property:
        frappe.throw(_("That category belongs to another property."))
    if subcategory and frappe.db.get_value("Inventory Category", subcategory, "property") != property:
        frappe.throw(_("That subcategory belongs to another property."))
    _check_vendor(property, default_supplier)
    clash = frappe.db.get_value("Inventory Item", {
        "property": property, "item_code": code, "name": ("!=", name or "")}, "name")
    if clash:
        frappe.throw(_("Item code {0} already exists at this property.").format(code))
    values = {
        "property": property, "item_code": code, "item_name": item_name.strip(),
        "base_uom": base_uom, "category": category or None, "subcategory": subcategory or None,
        "item_type": item_type, "barcode": (barcode or "").strip() or None,
        "description": (description or "").strip() or None, "image": image or None,
        "brand": (brand or "").strip() or None,
        "default_supplier": default_supplier or None,
        "purchase_uom": purchase_uom or None, "issue_uom": issue_uom or None,
        "track_expiry": cint(track_expiry), "track_batch": cint(track_batch),
        "track_serial": cint(track_serial), "is_active": cint(is_active),
    }
    if default_purchase_cost not in (None, ""):
        values["default_purchase_cost"] = flt(default_purchase_cost)
    if tax_rate not in (None, ""):
        values["tax_rate"] = flt(tax_rate)
    if name:
        doc = frappe.get_doc("Inventory Item", name)
        if doc.property != property:
            frappe.throw(_("That item belongs to another property."))
        if doc.base_uom != base_uom and frappe.db.exists(
                "Inventory Ledger Entry", {"item": name}):
            frappe.throw(_("This item has stock history, so its base unit stays {0}.")
                         .format(doc.base_uom))
        doc.update(values)
        doc.save(ignore_permissions=True)
    else:
        doc = frappe.get_doc({"doctype": "Inventory Item", **values}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items", scope={"name": "Inventory Item"})
def delete_item(name: str):
    """Refuse when history exists - deactivate instead (the kitchen rule)."""
    if frappe.db.count("Inventory Ledger Entry", {"item": name}):
        frappe.throw(_("This item has stock history. Deactivate it instead."))
    if frappe.db.exists("Inventory Asset", {"item": name}):
        frappe.throw(_("This item is used by an asset. Deactivate it instead."))
    frappe.delete_doc("Inventory Item", name, ignore_permissions=True)
    return {"ok": True}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def items(property: str, search: str | None = None, category: str | None = None,
          item_type: str | None = None, active_only: int = 1,
          page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if cint(active_only):
        filters["is_active"] = 1
    if category:
        filters["category"] = category
    if item_type:
        filters["item_type"] = item_type
    rows = frappe.get_all(
        "Inventory Item", filters=filters,
        fields=["name", "item_code", "item_name", "barcode", "category", "subcategory",
                "item_type", "brand", "default_supplier", "base_uom", "purchase_uom",
                "issue_uom", "default_purchase_cost", "tax_rate", "track_expiry",
                "track_batch", "track_serial", "is_active"],
        order_by="item_name asc", limit_page_length=0)
    wanted = (search or "").strip().lower()
    if wanted:
        rows = [r for r in rows if wanted in (r.item_name or "").lower()
                or wanted in (r.item_code or "").lower()
                or wanted in (r.barcode or "").lower()]
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total,
            "page": int(page or 1), "page_length": int(page_length or 50)}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def item_detail(property: str, item: str):
    row = check_item(property, item)
    row["stock"] = frappe.get_all(
        "Inventory Stock", filters={"property": property, "item": item},
        fields=["name", "location", "qty_on_hand", "min_level", "reorder_level", "reorder_qty"])
    for s in row["stock"]:
        s["location_name"] = frappe.db.get_value("Inventory Location", s.location, "location_name")
    row["ledger"] = ledger_rows(property, item=item, limit=50)
    row["suppliers"] = supplier_items_list(property, item=item)
    return row


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items")
def save_supplier_item(property: str, item: str, supplier: str,
                       purchase_uom: str | None = None, unit_price: float | None = None,
                       lead_time_days: int = 0, is_preferred: int = 0,
                       notes: str | None = None, name: str | None = None, is_active: int = 1):
    check_item(property, item)
    _check_vendor(property, supplier)
    _check_uom(property, purchase_uom)
    values = {"property": property, "item": item, "supplier": supplier,
              "purchase_uom": purchase_uom or None, "unit_price": flt(unit_price or 0),
              "lead_time_days": cint(lead_time_days), "is_preferred": cint(is_preferred),
              "notes": (notes or "").strip() or None, "is_active": cint(is_active)}
    if name:
        doc = frappe.get_doc("Inventory Supplier Item", name)
        if doc.property != property:
            frappe.throw(_("That supplier mapping belongs to another property."))
        doc.update(values)
        doc.save(ignore_permissions=True)
    else:
        doc = frappe.get_doc({"doctype": "Inventory Supplier Item", **values}).insert(ignore_permissions=True)
    if cint(is_preferred):
        frappe.db.set_value("Inventory Item", item, "default_supplier", supplier,
                            update_modified=False)
    return {"ok": True, "name": doc.name}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def supplier_items_list(property: str, item: str | None = None, supplier: str | None = None):
    filters = {"property": property}
    if item:
        filters["item"] = item
    if supplier:
        filters["supplier"] = supplier
    rows = frappe.get_all(
        "Inventory Supplier Item", filters=filters,
        fields=["name", "item", "supplier", "purchase_uom", "unit_price",
                "lead_time_days", "is_preferred", "is_active"],
        order_by="is_preferred desc, item asc", limit_page_length=0)
    if rows:
        names = {i.name: i.item_name for i in frappe.get_all(
            "Inventory Item", filters={"name": ["in", list({r.item for r in rows})]},
            fields=["name", "item_name"])}
        vendors = {v.name: v.vendor_name for v in frappe.get_all(
            "Vendor", filters={"name": ["in", list({r.supplier for r in rows})]},
            fields=["name", "vendor_name"])}
        for r in rows:
            r["item_name"] = names.get(r.item)
            r["supplier_name"] = vendors.get(r.supplier)
    return rows


# ------------------------------------------------------------ stock balances

def _status(qty: float, par: float, reorder: float = 0) -> str:
    if qty < 0:
        return "NEGATIVE"
    if qty == 0:
        return "OUT"
    if reorder and qty <= reorder:
        return "REORDER"
    if par and qty <= par:
        return "LOW"
    return "OK"


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def stock_list(property: str, location: str | None = None, item: str | None = None,
               search: str | None = None, status: str | None = None,
               page: int = 1, page_length: int = 100):
    filters = {"property": property}
    if location:
        check_location(property, location)
        filters["location"] = location
    if item:
        check_item(property, item)
        filters["item"] = item
    rows = frappe.get_all(
        "Inventory Stock", filters=filters,
        fields=["name", "location", "item", "qty_on_hand", "min_level",
                "reorder_level", "reorder_qty", "last_counted_at"],
        limit_page_length=0)
    wanted = (search or "").strip().lower()
    items = {}
    locs = {}
    if rows:
        items = {i.name: i for i in frappe.get_all(
            "Inventory Item", filters={"name": ["in", list({r.item for r in rows})]},
            fields=["name", "item_name", "item_code", "base_uom", "category",
                    "item_type", "default_purchase_cost", "track_expiry"])}
        locs = {l.name: l.location_name for l in frappe.get_all(
            "Inventory Location", filters={"name": ["in", list({r.location for r in rows})]},
            fields=["name", "location_name"])}
    out = []
    for r in rows:
        meta = items.get(r.item) or frappe._dict(item_name=r.item)
        r.update({"item_name": meta.get("item_name"), "item_code": meta.get("item_code"),
                  "base_uom": meta.get("base_uom"), "category": meta.get("category"),
                  "item_type": meta.get("item_type"),
                  "location_name": locs.get(r.location),
                  "value": round(flt(r.qty_on_hand) * flt(meta.get("default_purchase_cost")), 2)})
        r["status"] = _status(flt(r.qty_on_hand), flt(r.min_level), flt(r.reorder_level))
        if wanted and wanted not in (r.item_name or "").lower() \
                and wanted not in (r.item_code or "").lower():
            continue
        if status and r["status"] != status.upper():
            continue
        out.append(r)
    order = {"NEGATIVE": 0, "OUT": 1, "REORDER": 2, "LOW": 3, "OK": 4}
    out.sort(key=lambda r: (order.get(r["status"], 5), (r.get("item_name") or "").lower()))
    total = len(out)
    start = max(0, (int(page or 1) - 1) * int(page_length or 100))
    return {"rows": out[start:start + int(page_length or 100)], "total": total,
            "page": int(page or 1), "page_length": int(page_length or 100)}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def stock_balance(property: str, location: str, item: str):
    check_location(property, location)
    check_item(property, item)
    name = _stock_name(location, item)
    row = frappe.db.get_value("Inventory Stock", name,
                              ["qty_on_hand", "min_level", "reorder_level", "reorder_qty",
                               "last_counted_at", "last_counted_by"], as_dict=True)
    if not row:
        return {"qty_on_hand": 0.0, "min_level": 0.0, "reorder_level": 0.0, "reorder_qty": 0.0}
    row["status"] = _status(flt(row.qty_on_hand), flt(row.min_level), flt(row.reorder_level))
    return row


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Item", "manage_items", scope={"name": "Inventory Stock"})
def set_stock_levels(property: str, location: str, item: str,
                     min_level: float | None = None, reorder_level: float | None = None,
                     reorder_qty: float | None = None):
    check_location(property, location)
    check_item(property, item)
    values = {}
    for key, val in (("min_level", min_level), ("reorder_level", reorder_level),
                     ("reorder_qty", reorder_qty)):
        if val not in (None, ""):
            values[key] = _non_negative(val, key.replace("_", " ").title())
    if values:
        name = _stock_row(property, location, item)
        frappe.db.set_value("Inventory Stock", name, values, update_modified=False)
    return {"ok": True}


def ledger_rows(property: str, item: str | None = None, location: str | None = None,
                reason: str | None = None, from_date: str | None = None,
                to_date: str | None = None, search: str | None = None,
                page: int = 1, page_length: int = 100):
    filters = {"property": property}
    if item:
        filters["item"] = item
    if location:
        filters["location"] = location
    if reason:
        filters["reason"] = reason
    if from_date or to_date:
        filters["posted_at"] = ["between", [
            f"{getdate(from_date or '1900-01-01')} 00:00:00",
            f"{getdate(to_date or nowdate())} 23:59:59.999999"]]
    rows = frappe.get_all(
        "Inventory Ledger Entry", filters=filters,
        fields=["name", "item", "location", "qty_change", "balance_after", "unit_cost",
                "total_cost", "reason", "reference_doctype", "reference_name", "note",
                "supplier", "invoice_no", "batch_no", "expiry_date", "department",
                "reversal_of", "posted_at", "owner"],
        order_by="posted_at desc, creation desc", limit_page_length=0)
    if search:
        w = search.strip().lower()
        rows = [r for r in rows if w in (r.reference_name or "").lower()
                or w in (r.invoice_no or "").lower() or w in (r.batch_no or "").lower()]
    items = {}
    locs = {}
    if rows:
        items = {i.name: i.item_name for i in frappe.get_all(
            "Inventory Item", filters={"name": ["in", list({r.item for r in rows})]},
            fields=["name", "item_name"])}
        locs = {l.name: l.location_name for l in frappe.get_all(
            "Inventory Location", filters={"name": ["in", list({r.location for r in rows})]},
            fields=["name", "location_name"])}
        for r in rows:
            r["item_name"] = items.get(r.item)
            r["location_name"] = locs.get(r.location)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 100))
    return {"rows": rows[start:start + int(page_length or 100)], "total": total,
            "page": int(page or 1), "page_length": int(page_length or 100)}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def ledger(property: str, item: str | None = None, location: str | None = None,
           reason: str | None = None, from_date: str | None = None,
           to_date: str | None = None, search: str | None = None,
           page: int = 1, page_length: int = 100):
    return ledger_rows(property, item, location, reason, from_date, to_date,
                       search, page, page_length)


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def low_stock(property: str, location: str | None = None):
    """At/below minimum, at reorder, out or negative - each with the
    preferred supplier and suggested quantity so the flag is actionable."""
    result = stock_list(property, location=location, page=1, page_length=100000)
    out = []
    for r in result["rows"]:
        if r["status"] == "OK":
            continue
        sup = frappe.db.get_value("Inventory Stock", r.name, "preferred_supplier")
        if not sup:
            sup = frappe.db.get_value("Inventory Item", r.item, "default_supplier")
        r["supplier"] = sup
        r["supplier_name"] = frappe.db.get_value("Vendor", sup, "vendor_name") if sup else None
        out.append(r)
    return out


# --------------------------------------------------------------- requisition

def _doc_row(doc, fields):
    out = {f: doc.get(f) for f in fields}
    if doc.get("items"):
        out["items"] = [{f: row.get(f) for f in row.as_dict() if not f.startswith("_")}
                        for row in doc.items]
    out["name"] = doc.name
    return out


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "create_requisition")
def create_requisition(property: str, department: str, rows,
                       location: str | None = None, required_date: str | None = None,
                       reason: str | None = None):
    if location:
        check_location(property, location)
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"], active_only=True)
        qty = to_base_qty(property, item, r.get("qty_requested") or r.get("qty"), r.get("uom"))
        lines.append({"item": item["name"], "qty_requested": qty, "uom": r.get("uom"),
                      "reason": r.get("reason")})
    if not lines:
        frappe.throw(_("Nothing requested."))
    doc = frappe.get_doc({
        "doctype": "Inventory Requisition", "property": property, "status": "Draft",
        "department": department, "location": location or None,
        "requested_by": frappe.session.user, "requested_date": nowdate(),
        "required_date": required_date or None, "reason": (reason or "").strip() or None,
        "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "create_requisition",
              scope={"requisition": "Inventory Requisition"})
def submit_requisition(property: str, requisition: str):
    doc = frappe.get_doc("Inventory Requisition", requisition)
    if doc.property != property or doc.status != "Draft":
        frappe.throw(_("Only a draft requisition can be submitted."))
    doc.status = "Submitted"
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "approve_requisition",
              scope={"requisition": "Inventory Requisition"})
def approve_requisition(property: str, requisition: str, approve: int = 1,
                        remarks: str | None = None):
    doc = frappe.get_doc("Inventory Requisition", requisition)
    if doc.property != property or doc.status != "Submitted":
        frappe.throw(_("Only a submitted requisition can be approved."))
    if doc.requested_by == frappe.session.user and not cint(
            get_setting(property, "inventory_allow_self_approval")):
        frappe.throw(_("You cannot approve your own requisition."), frappe.PermissionError)
    doc.status = "Approved" if cint(approve) else "Rejected"
    doc.approved_by = frappe.session.user
    doc.approval_remarks = (remarks or "").strip() or None
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def requisitions(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Requisition", filters=filters,
                          fields=["name", "status", "department", "location", "requested_by",
                                  "requested_date", "required_date", "approved_by", "purchase_order"],
                          order_by="requested_date desc, creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# ------------------------------------------------------------- purchase order

def _po_totals(lines: list) -> tuple:
    subtotal = tax = 0.0
    for ln in lines:
        net = flt(ln["qty_ordered"]) * flt(ln["unit_price"]) * (1 - flt(ln.get("discount_pct")) / 100)
        subtotal += net
        tax += net * flt(ln.get("tax_rate")) / 100
    return round(flt(subtotal, 2), 2), round(flt(tax, 2), 2), round(flt(subtotal + tax, 2), 2)


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "create_purchase_order")
def create_purchase_order(property: str, supplier: str, rows,
                          expected_delivery_date: str | None = None,
                          delivery_location: str | None = None,
                          requisition: str | None = None, payment_terms: str | None = None,
                          notes: str | None = None, attachment: str | None = None):
    vendor = _check_vendor(property, supplier)
    if vendor and cint(vendor.disabled):
        frappe.throw(_("{0} is disabled.").format(vendor.vendor_name))
    if delivery_location:
        check_location(property, delivery_location)
    req = None
    if requisition:
        req = frappe.db.get_value("Inventory Requisition", requisition,
                                  ["property", "status", "purchase_order"], as_dict=True)
        if not req or req.property != property:
            frappe.throw(_("That requisition is not at this property."))
        if req.status != "Approved":
            frappe.throw(_("Only an approved requisition can become a purchase order."))
        if req.purchase_order:
            frappe.throw(_("This requisition was already converted to {0}.").format(req.purchase_order))
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"], active_only=True)
        uom = r.get("purchase_uom") or item.get("purchase_uom") or item["base_uom"]
        _check_uom(property, uom)
        # ordered qty is kept in the purchase unit typed; received counters
        # are kept in base units (see goods receipt).
        lines.append({
            "item": item["name"], "qty_ordered": _positive(r.get("qty_ordered") or r.get("qty"), _("Ordered quantity")),
            "purchase_uom": uom, "unit_price": _non_negative(r.get("unit_price"), _("Unit price")),
            "discount_pct": flt(r.get("discount_pct") or 0), "tax_rate": flt(r.get("tax_rate") or 0),
            "requisition_item": r.get("requisition_item")})
    if not lines:
        frappe.throw(_("Nothing ordered."))
    before, tax, total = _po_totals(lines)
    terms = (payment_terms or "").strip() or (
        f"{int(vendor.payment_terms_days)} days" if vendor and vendor.payment_terms_days else None)
    doc = frappe.get_doc({
        "doctype": "Inventory Purchase Order", "property": property, "status": "Draft",
        "supplier": supplier, "requisition": requisition or None,
        "purchase_date": nowdate(), "expected_delivery_date": expected_delivery_date or None,
        "delivery_location": delivery_location or None, "payment_terms": terms,
        "notes": (notes or "").strip() or None, "attachment": attachment or None,
        "amount_before_tax": before, "tax_amount": tax, "grand_total": total,
        "items": lines}).insert(ignore_permissions=True)
    if requisition:
        frappe.db.set_value("Inventory Requisition", requisition,
                            {"status": "Converted", "purchase_order": doc.name},
                            update_modified=False)
    return {"ok": True, "name": doc.name, "grand_total": total}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "create_purchase_order",
              scope={"requisition": "Inventory Requisition"})
def convert_requisition(property: str, requisition: str, supplier: str):
    req = frappe.get_doc("Inventory Requisition", requisition)
    if req.property != property or req.status != "Approved":
        frappe.throw(_("Only an approved requisition can be converted."))
    rows = [{"item": r.item, "qty_ordered": r.qty_requested, "purchase_uom": r.uom,
             "unit_price": 0, "requisition_item": r.name} for r in req.items]
    return create_purchase_order(property, supplier, rows, requisition=requisition,
                                 delivery_location=req.location)


def _po_doc(property: str, po: str):
    doc = frappe.get_doc("Inventory Purchase Order", po)
    if doc.property != property:
        frappe.throw(_("That purchase order is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "approve_purchase_order",
              scope={"purchase_order": "Inventory Purchase Order"})
def approve_purchase_order(property: str, purchase_order: str):
    doc = _po_doc(property, purchase_order)
    if doc.status != "Draft":
        frappe.throw(_("Only a draft purchase order can be approved."))
    limit = po_approval_limit(property)
    if (
        limit
        and flt(doc.grand_total) > limit
        and frappe.session.user != "Administrator"
        and not (set(frappe.get_roles()) & {"Hotel Admin", "System Manager", "Administrator"})
    ):
        frappe.throw(
            _("This purchase order is over the approval limit ({0}) - a Hotel Admin must approve it.").format(limit),
            frappe.PermissionError,
        )
    doc.status = "Approved"
    doc.approved_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "create_purchase_order",
              scope={"purchase_order": "Inventory Purchase Order"})
def send_purchase_order(property: str, purchase_order: str, recipient: str | None = None):
    doc = _po_doc(property, purchase_order)
    if doc.status != "Approved":
        frappe.throw(_("Only an approved purchase order can be sent to the supplier."))
    to = (recipient or "").strip() or frappe.db.get_value("Vendor", doc.supplier, "email")
    sent_to = None
    if to:
        from frappe.utils import escape_html

        supplier_name = frappe.db.get_value("Vendor", doc.supplier, "vendor_name") or doc.supplier
        delivery = (
            frappe.db.get_value("Inventory Location", doc.delivery_location, "location_name")
            if doc.delivery_location
            else None
        ) or doc.delivery_location or "-"
        rows_html = "".join(
            "<tr>"
            f"<td>{escape_html(frappe.db.get_value('Inventory Item', r.item, 'item_name') or r.item)}</td>"
            f"<td>{flt(r.qty_ordered):g} {escape_html(r.purchase_uom or '')}</td>"
            f"<td>{flt(r.unit_price):,.2f}</td>"
            f"<td>{flt(r.qty_ordered) * flt(r.unit_price) * (1 - flt(r.discount_pct or 0) / 100):,.2f}</td>"
            "</tr>"
            for r in doc.items
        )
        html = (
            f"<p>Dear {escape_html(supplier_name)},</p>"
            f"<p>Please supply the following against Purchase Order <strong>{escape_html(doc.name)}</strong> "
            f"for {escape_html(property)}, delivery to {escape_html(delivery)}"
            f"{' by ' + escape_html(str(doc.expected_delivery_date)) if doc.expected_delivery_date else ''}.</p>"
            "<table border='1' cellspacing='0' cellpadding='6'>"
            "<tr><th>Item</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr>"
            f"{rows_html}</table>"
            f"<p><strong>Total: {flt(doc.grand_total):,.2f}</strong></p>"
            "<p>Please quote the purchase order number on your delivery note and invoice.</p>"
        )
        frappe.sendmail(
            recipients=[to],
            subject=_(f"Purchase Order {doc.name} - {property}"),
            message=html,
            reference_doctype="Inventory Purchase Order",
            reference_name=doc.name,
            now=False,
        )
        sent_to = to
    doc.status = "Sent"
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status, "email_sent_to": sent_to}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "approve_purchase_order",
              scope={"purchase_order": "Inventory Purchase Order"})
def cancel_purchase_order(property: str, purchase_order: str, reason: str):
    if not (reason or "").strip():
        frappe.throw(_("Say why this purchase order is cancelled."))
    doc = _po_doc(property, purchase_order)
    if doc.status in _CLOSED_PO:
        frappe.throw(_("This purchase order is already {0}.").format(doc.status.lower()))
    if any(flt(r.qty_received) > 0 for r in doc.items):
        frappe.throw(_("Goods have been received against this order - receive a supplier "
                       "return instead of cancelling."))
    doc.status = "Cancelled"
    doc.save(ignore_permissions=True)
    _log("hotel_inventory_po_cancelled", "Inventory Purchase Order", doc.name, property,
         reason.strip()[:80])
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def purchase_orders(property: str, status: str | None = None, supplier: str | None = None,
                    page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    if supplier:
        filters["supplier"] = supplier
    rows = frappe.get_all("Inventory Purchase Order", filters=filters,
                          fields=["name", "status", "supplier", "purchase_date",
                                  "expected_delivery_date", "delivery_location",
                                  "amount_before_tax", "tax_amount", "grand_total", "requisition"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def purchase_order_detail(property: str, purchase_order: str):
    doc = _po_doc(property, purchase_order)
    items = []
    for r in doc.items:
        items.append({
            "item": r.item,
            "item_name": frappe.db.get_value("Inventory Item", r.item, "item_name") or r.item,
            "qty_ordered": flt(r.qty_ordered),
            "purchase_uom": r.purchase_uom,
            "unit_price": flt(r.unit_price),
            "discount_pct": flt(r.discount_pct or 0),
            "amount": round(flt(r.qty_ordered) * flt(r.unit_price) * (1 - flt(r.discount_pct or 0) / 100), 2),
            "qty_received": flt(r.qty_received),
        })
    return {
        "name": doc.name, "status": doc.status, "supplier": doc.supplier,
        "supplier_name": frappe.db.get_value("Vendor", doc.supplier, "vendor_name") or doc.supplier,
        "supplier_email": frappe.db.get_value("Vendor", doc.supplier, "email"),
        "purchase_date": doc.purchase_date, "expected_delivery_date": doc.expected_delivery_date,
        "delivery_location": doc.delivery_location,
        "delivery_location_name": (
            frappe.db.get_value("Inventory Location", doc.delivery_location, "location_name")
            if doc.delivery_location else None
        ),
        "amount_before_tax": flt(doc.amount_before_tax), "tax_amount": flt(doc.tax_amount),
        "grand_total": flt(doc.grand_total), "requisition": doc.requisition,
        "payment_terms": doc.payment_terms, "notes": doc.notes,
        "items": items,
    }


def _refresh_po_status(doc) -> None:
    """Received/blocked state from the lines: fully received when every
    line's accepted base qty reaches its ordered base qty."""
    if doc.status in _CLOSED_PO:
        return
    fully = True
    any_received = False
    for r in doc.items:
        if flt(r.qty_received) > 0:
            any_received = True
        item = frappe.db.get_value("Inventory Item", r.item, ["base_uom"], as_dict=True)
        ordered_base = to_base_qty(doc.property, {"name": r.item, **dict(item)},
                                   flt(r.qty_ordered), r.purchase_uom)
        if flt(r.qty_received) < ordered_base - 1e-9:
            fully = False
    new = "Fully Received" if fully else "Partially Received" if any_received else doc.status
    if new != doc.status:
        doc.status = new
    doc.save(ignore_permissions=True)


# ---------------------------------------------------------------- goods receipt

@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "receive_goods")
def post_goods_receipt(property: str, destination_location: str, rows,
                       purchase_order: str | None = None, supplier: str | None = None,
                       invoice_no: str | None = None, receipt_date: str | None = None,
                       attachment: str | None = None, idempotency_key: str | None = None):
    """Post a GRN: accepted quantities enter stock at the destination,
    rejected/damaged never do. Prices follow stock_cost_method. With a PO,
    receipts may not exceed what is still outstanding on a line. A GRN
    without a PO needs the property setting switched on. Re-posting the
    same idempotency key returns the first receipt instead of doubling."""
    key = idempotency_key or uuid.uuid4().hex[:24]
    existing = frappe.db.get_value("Inventory Goods Receipt", {"idempotency_key": key}, "name")
    if existing:
        return {"ok": True, "name": existing, "duplicate": True}
    check_location(property, destination_location)
    po = None
    if purchase_order:
        po = _po_doc(property, purchase_order)
        if po.status in _CLOSED_PO:
            frappe.throw(_("This purchase order is {0} and takes no goods.").format(po.status.lower()))
        if po.status not in (*_OPEN_PO, "Pending Approval"):
            frappe.throw(_("Approve this purchase order before receiving against it."))
    elif not cint(get_setting(property, "inventory_allow_grn_without_po")):
        frappe.throw(_("Receiving without a purchase order is switched off for this hotel."))
    supplier_row = _check_vendor(property, supplier) if supplier else None
    if po and supplier and supplier != po.supplier:
        frappe.throw(_("This delivery's supplier does not match the purchase order."))
    supplier = supplier or (po.supplier if po else None)

    prepared = []
    for r in _rows(rows):
        item = check_item(property, r["item"], active_only=True)
        uom = r.get("purchase_uom") or item.get("purchase_uom") or item["base_uom"]
        recv_u = _positive(r.get("qty_received"), _("Received quantity"))
        accepted_u = flt(r.get("qty_accepted") if r.get("qty_accepted") not in (None, "") else recv_u)
        rejected_u = flt(r.get("qty_rejected") or 0)
        damaged_u = flt(r.get("qty_damaged") or 0)
        if accepted_u < 0 or rejected_u < 0 or damaged_u < 0:
            frappe.throw(_("Received quantities cannot be below zero."))
        if abs((accepted_u + rejected_u + damaged_u) - recv_u) > 1e-9:
            frappe.throw(_("Accepted + rejected + damaged must equal the received quantity "
                           "for {0}.").format(item.item_name))
        factor = conversion_factor(property, uom, item["base_uom"], item["name"])
        accepted_base = round(accepted_u * factor, 6)
        cost = r.get("unit_cost")
        unit_cost_base = None
        if cost not in (None, ""):
            unit_cost_base = round(_non_negative(cost, _("Unit cost")) / factor, 6) \
                if cint(r.get("cost_per_purchase_unit")) else flt(cost)
            # Typed cost is per stock (base) unit unless the screen says it
            # typed the price of one purchase unit.
        po_line = None
        if po:
            po_line = next((x for x in po.items if x.item == item["name"]
                            and (not r.get("purchase_order_item") or x.name == r["purchase_order_item"])), None)
            if not po_line:
                frappe.throw(_("{0} is not on purchase order {1}.").format(item.item_name, po.name))
            ordered_base = to_base_qty(property, item, flt(po_line.qty_ordered), po_line.purchase_uom)
            if flt(po_line.qty_received) + accepted_base > ordered_base + 1e-9:
                frappe.throw(_("Receiving {0:g} more {1} would exceed purchase order {2}.")
                             .format(accepted_base, item.item_name, po.name))
        prepared.append({
            "item": item, "po_line": po_line, "uom": uom, "factor": factor,
            "accepted_base": accepted_base, "unit_cost_base": unit_cost_base,
            "batch_no": r.get("batch_no"), "expiry_date": r.get("expiry_date"),
            "serial_no": r.get("serial_no"),
            "row": {"item": item["name"], "purchase_order_item": po_line.name if po_line else None,
                    "qty_received": recv_u, "qty_accepted": accepted_u,
                    "qty_rejected": rejected_u, "qty_damaged": damaged_u,
                    "purchase_uom": uom,
                    "unit_cost": (flt(unit_cost_base) if unit_cost_base is not None else None),
                    "batch_no": r.get("batch_no"), "expiry_date": r.get("expiry_date"),
                    "serial_no": r.get("serial_no")}})
    if not prepared:
        frappe.throw(_("Nothing received."))

    _lock_pairs_checked(property, [(destination_location, p["item"]["name"]) for p in prepared])
    method = get_setting(property, "stock_cost_method") or "Last price paid"
    batch = uuid.uuid4().hex[:12]
    total_value = 0.0
    for idx, p in enumerate(prepared):
        item = p["item"]
        if p["po_line"] is not None:
            # re-read under the locks: another receipt may have landed
            # between the check above and _lock_pairs_checked
            fresh = flt(frappe.db.get_value("Inventory Purchase Order Item",
                                            p["po_line"].name, "qty_received") or 0)
            ordered_base = to_base_qty(property, item, flt(p["po_line"].qty_ordered),
                                        p["po_line"].purchase_uom)
            if fresh + p["accepted_base"] > ordered_base + 1e-9:
                frappe.throw(_("Receiving would now exceed purchase order {0} for {1}.")
                             .format(po.name, item.item_name))
            p["po_line"].qty_received = fresh
        price = p["unit_cost_base"]
        if price is not None and p["accepted_base"] > 0:
            on_hand_all = flt(frappe.db.sql(
                """select coalesce(sum(qty_on_hand),0) from `tabInventory Stock`
                   where property=%s and item=%s""", (property, item["name"]))[0][0])
            old_cost = flt(item.get("default_purchase_cost") or 0)
            new_cost = cost_after_receipt(method, on_hand_all, old_cost,
                                          p["accepted_base"], price)
            frappe.db.set_value("Inventory Item", item["name"],
                                "default_purchase_cost", new_cost, update_modified=False)
            item["default_purchase_cost"] = new_cost
        if p["accepted_base"] > 0:
            _apply_move(property, destination_location, item["name"], p["accepted_base"],
                        "Purchase Receipt", ref_dt="Inventory Goods Receipt",
                        ref_dn=None, batch_id=batch, batch_no=p["batch_no"],
                        expiry_date=p["expiry_date"], supplier=supplier,
                        invoice_no=invoice_no, cost=price,
                        idempotency_key=f"GRN:{key}:{idx}:{item['name']}")
            total_value += p["accepted_base"] * flt(price or item.get("default_purchase_cost") or 0)
        if p["po_line"] is not None:
            frappe.db.set_value("Inventory Purchase Order Item", p["po_line"].name,
                                "qty_received", flt(p["po_line"].qty_received) + p["accepted_base"],
                                update_modified=False)
            p["po_line"].qty_received = flt(p["po_line"].qty_received) + p["accepted_base"]

    doc = frappe.get_doc({
        "doctype": "Inventory Goods Receipt", "property": property, "status": "Posted",
        "purchase_order": purchase_order or None, "supplier": supplier or None,
        "invoice_no": (invoice_no or "").strip() or None,
        "receipt_date": receipt_date or nowdate(),
        "destination_location": destination_location, "attachment": attachment or None,
        "posted_by": frappe.session.user, "idempotency_key": key, "items": [p["row"] for p in prepared],
    }).insert(ignore_permissions=True)
    # point the ledger rows at the receipt document itself
    frappe.db.sql("update `tabInventory Ledger Entry` set reference_name=%s where batch_id=%s",  # nosemgrep: frappe-sql-parameterized-query -- values are parameters
                  (doc.name, batch))
    if po:
        _refresh_po_status(po)
    if total_value:
        emit_financial_event(
            property, "Goods Receipt", "Inventory Goods Receipt", doc.name,
            total_value, event_date=receipt_date or nowdate(),
            lines=[{"account_key": "inventory_asset", "debit": total_value},
                   {"account_key": "grni_clearing", "credit": total_value}])
    _log("hotel_inventory_grn", "Inventory Goods Receipt", doc.name, property,
         f"{len(prepared)} item(s) received from {supplier_row.vendor_name if supplier_row else supplier or 'supplier'}")
    return {"ok": True, "name": doc.name, "batch_id": batch}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Purchase Order", "receive_goods",
              scope={"grn": "Inventory Goods Receipt"})
def link_vendor_bill(property: str, grn: str, vendor_bill: str):
    """Match the supplier's bill to a posted receipt: recognises the
    liability once (Dr GRNI + input tax, Cr AP). The bill-number guard in
    payables stops the same invoice being entered twice."""
    doc = frappe.get_doc("Inventory Goods Receipt", grn)
    if doc.property != property or doc.status != "Posted":
        frappe.throw(_("Only a posted goods receipt can take a vendor bill."))
    bill = frappe.db.get_value("Vendor Bill", vendor_bill,
                               ["property", "vendor", "bill_number", "amount", "tax_amount",
                                "total", "status"], as_dict=True)
    if not bill or bill.property != property:
        frappe.throw(_("That vendor bill is not at this property."))
    if doc.vendor_bill and doc.vendor_bill != vendor_bill:
        frappe.throw(_("Receipt {0} already carries bill {1}. Reverse it before linking another.")
                     .format(doc.name, doc.vendor_bill))
    doc.vendor_bill = vendor_bill
    doc.save(ignore_permissions=True)
    amount = flt(bill.amount)
    lines = [{"account_key": "grni_clearing", "debit": amount}]
    if flt(bill.tax_amount):
        lines.append({"account_key": "input_tax", "debit": flt(bill.tax_amount)})
    lines.append({"account_key": "accounts_payable", "credit": flt(bill.total)})
    emit_financial_event(property, "Supplier Invoice Recognised", "Vendor Bill", vendor_bill,
                         flt(bill.total), lines=lines, expense_category=None,
                         idempotency_key=f"Vendor Bill:{vendor_bill}:Supplier Invoice Recognised")
    return {"ok": True, "name": doc.name, "vendor_bill": vendor_bill}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def goods_receipts(property: str, purchase_order: str | None = None,
                   page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if purchase_order:
        filters["purchase_order"] = purchase_order
    rows = frappe.get_all("Inventory Goods Receipt", filters=filters,
                          fields=["name", "status", "purchase_order", "supplier", "invoice_no",
                                  "vendor_bill", "receipt_date", "destination_location"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# ------------------------------------------------------------------ transfers

def _transfer_doc(property: str, transfer: str):
    doc = frappe.get_doc("Inventory Stock Transfer", transfer)
    if doc.property != property:
        frappe.throw(_("That transfer is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Transfer", "transfer_stock")
def create_transfer(property: str, source_location: str, destination_location: str, rows,
                    notes: str | None = None, transfer_date: str | None = None):
    check_location(property, source_location)
    check_location(property, destination_location)
    if source_location == destination_location:
        frappe.throw(_("Source and destination must be different locations."))
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"], active_only=True)
        lines.append({"item": item["name"],
                      "qty_requested": to_base_qty(property, item, r.get("qty_requested") or r.get("qty"), r.get("uom"))})
    if not lines:
        frappe.throw(_("Nothing to transfer."))
    status = "Draft" if cint(get_setting(property, "inventory_require_transfer_approval", 1)) else "Approved"
    doc = frappe.get_doc({
        "doctype": "Inventory Stock Transfer", "property": property, "status": status,
        "source_location": source_location, "destination_location": destination_location,
        "requested_by": frappe.session.user, "transfer_date": transfer_date or nowdate(),
        "notes": (notes or "").strip() or None, "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Transfer", "approve_transfer",
              scope={"transfer": "Inventory Stock Transfer"})
def approve_transfer(property: str, transfer: str, approve: int = 1):
    doc = _transfer_doc(property, transfer)
    if doc.status != "Draft":
        frappe.throw(_("Only a draft transfer can be approved."))
    if doc.requested_by == frappe.session.user and not cint(
            get_setting(property, "inventory_allow_self_approval")):
        frappe.throw(_("You cannot approve your own transfer."), frappe.PermissionError)
    doc.status = "Approved" if cint(approve) else "Rejected"
    doc.approved_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Transfer", "transfer_stock",
              scope={"transfer": "Inventory Stock Transfer"})
def dispatch_transfer(property: str, transfer: str):
    """Goods leave the source now: out of source, into In Transit. The
    destination gains nothing yet, and the property total does not move."""
    doc = _transfer_doc(property, transfer)
    if doc.status != "Approved":
        frappe.throw(_("Only an approved transfer can be dispatched."))
    transit = in_transit_location(property)
    pairs = ([(doc.source_location, r.item) for r in doc.items]
             + [(transit, r.item) for r in doc.items])
    _lock_pairs_checked(property, pairs)
    for r in doc.items:
        qty = flt(r.qty_requested)
        _apply_move(property, doc.source_location, r.item, -qty, "Transfer Out",
                    ref_dt="Inventory Stock Transfer", ref_dn=doc.name,
                    idempotency_key=f"TRF:{doc.name}:{r.name}:out")
        _apply_move(property, transit, r.item, qty, "Transfer In",
                    ref_dt="Inventory Stock Transfer", ref_dn=doc.name,
                    idempotency_key=f"TRF:{doc.name}:{r.name}:transit-in")
        r.qty_dispatched = qty
    doc.status = "In Transit"
    doc.save(ignore_permissions=True)
    _log("hotel_inventory_transfer_dispatched", "Inventory Stock Transfer", doc.name,
         property, f"{doc.source_location} -> {doc.destination_location}")
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Transfer", "transfer_stock",
              scope={"transfer": "Inventory Stock Transfer"})
def receive_transfer(property: str, transfer: str, rows=None):
    """Receive (fully or partly) what was dispatched. Damaged quantities
    go to Quarantine as wastage - they never become usable stock, and the
    loss is reported, not hidden inside the transfer."""
    doc = _transfer_doc(property, transfer)
    if doc.status not in ("In Transit", "Partially Received"):
        frappe.throw(_("Only a dispatched transfer can be received."))
    given = {r["item"]: r for r in _rows(rows)} if rows else {}
    transit = in_transit_location(property)
    quarantine = quarantine_location(property)
    pairs = []
    plan = []
    for r in doc.items:
        g = given.get(r.item, {})
        received = _non_negative(g.get("qty_received", flt(r.qty_dispatched) - flt(r.qty_received)),
                                 _("Received quantity"))
        damaged = _non_negative(g.get("qty_damaged", 0), _("Damaged quantity"))
        remaining = flt(r.qty_dispatched) - flt(r.qty_received) - flt(r.qty_damaged)
        if received + damaged > remaining + 1e-9:
            frappe.throw(_("Received + damaged exceeds what is still in transit for one item."))
        plan.append((r, received, damaged))
        pairs += [(transit, r.item), (doc.destination_location, r.item), (quarantine, r.item)]
    _lock_pairs_checked(property, pairs)
    wastage_value = 0.0
    for r, received, damaged in plan:
        if received:
            _apply_move(property, transit, r.item, -received, "Transfer Out",
                        ref_dt="Inventory Stock Transfer", ref_dn=doc.name,
                        idempotency_key=f"TRF:{doc.name}:{r.name}:recv-out:{flt(r.qty_received):g}:{received:g}")
            _apply_move(property, doc.destination_location, r.item, received, "Transfer In",
                        ref_dt="Inventory Stock Transfer", ref_dn=doc.name,
                        idempotency_key=f"TRF:{doc.name}:{r.name}:recv-in:{flt(r.qty_received):g}:{received:g}")
        if damaged:
            cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
            _apply_move(property, transit, r.item, -damaged, "Transfer Out",
                        ref_dt="Inventory Stock Transfer", ref_dn=doc.name,
                        idempotency_key=f"TRF:{doc.name}:{r.name}:dmg-out:{flt(r.qty_damaged):g}:{damaged:g}")
            _apply_move(property, quarantine, r.item, damaged, "Wastage",
                        ref_dt="Inventory Stock Transfer", ref_dn=doc.name,
                        idempotency_key=f"TRF:{doc.name}:{r.name}:dmg-in:{flt(r.qty_damaged):g}:{damaged:g}")
            wastage_value += damaged * cost
        r.qty_received = flt(r.qty_received) + received
        r.qty_damaged = flt(r.qty_damaged) + damaged
    complete = all(flt(r.qty_received) + flt(r.qty_damaged) >= flt(r.qty_dispatched) - 1e-9
                   for r in doc.items)
    doc.status = "Completed" if complete else "Partially Received"
    doc.save(ignore_permissions=True)
    if wastage_value:
        emit_financial_event(property, "Stock Wastage", "Inventory Stock Transfer", doc.name,
                             wastage_value,
                             lines=[{"account_key": "wastage_expense", "debit": wastage_value},
                                    {"account_key": "inventory_asset", "credit": wastage_value}],
                             on_purchase_policy_memo=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Transfer", "approve_transfer",
              scope={"transfer": "Inventory Stock Transfer"})
def cancel_transfer(property: str, transfer: str, reason: str):
    if not (reason or "").strip():
        frappe.throw(_("Say why this transfer is cancelled."))
    doc = _transfer_doc(property, transfer)
    if doc.status not in ("Draft", "Approved"):
        frappe.throw(_("A dispatched transfer cannot be cancelled - receive or return the goods."))
    doc.status = "Cancelled"
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def transfers(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Stock Transfer", filters=filters,
                          fields=["name", "status", "source_location", "destination_location",
                                  "requested_by", "transfer_date"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# ---------------------------------------------------------------------- issues

def _issue_doc(property: str, issue: str):
    doc = frappe.get_doc("Inventory Stock Issue", issue)
    if doc.property != property:
        frappe.throw(_("That issue is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Issue", "issue_stock")
def create_issue(property: str, source_location: str, destination_location: str, rows,
                 department: str | None = None, purpose: str | None = None):
    check_location(property, source_location)
    dest = check_location(property, destination_location)
    dept = department or dest.get("department")
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"], active_only=True)
        lines.append({"item": item["name"],
                      "qty_issued": to_base_qty(property, item, r.get("qty_issued") or r.get("qty"), r.get("uom"))})
    if not lines:
        frappe.throw(_("Nothing to issue."))
    doc = frappe.get_doc({
        "doctype": "Inventory Stock Issue", "property": property, "status": "Draft",
        "source_location": source_location, "destination_location": destination_location,
        "department": dept, "issued_by": frappe.session.user, "issue_date": nowdate(),
        "purpose": (purpose or "").strip() or None, "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Issue", "issue_stock",
              scope={"issue": "Inventory Stock Issue"})
def dispatch_issue(property: str, issue: str):
    """Store -> department location. Internal move: no expense yet. The
    expense lands when consumption is recorded at the destination."""
    doc = _issue_doc(property, issue)
    if doc.status != "Draft":
        frappe.throw(_("This issue has already been dispatched."))
    pairs = ([(doc.source_location, r.item) for r in doc.items]
             + [(doc.destination_location, r.item) for r in doc.items])
    _lock_pairs_checked(property, pairs)
    for r in doc.items:
        _apply_move(property, doc.source_location, r.item, -flt(r.qty_issued), "Stock Issue",
                    ref_dt="Inventory Stock Issue", ref_dn=doc.name, department=doc.department,
                    idempotency_key=f"ISS:{doc.name}:{r.name}:out")
        _apply_move(property, doc.destination_location, r.item, flt(r.qty_issued), "Transfer In",
                    ref_dt="Inventory Stock Issue", ref_dn=doc.name, department=doc.department,
                    idempotency_key=f"ISS:{doc.name}:{r.name}:in")
    doc.status = "Dispatched"
    doc.issued_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Issue", "issue_stock",
              scope={"issue": "Inventory Stock Issue"})
def receive_issue(property: str, issue: str, rows=None):
    doc = _issue_doc(property, issue)
    if doc.status not in ("Dispatched", "Partially Received"):
        frappe.throw(_("Only a dispatched issue can be received."))
    given = {r["item"]: r for r in _rows(rows)} if rows else {}
    for r in doc.items:
        if r.item in given:
            received = _non_negative(given[r.item].get("qty_received"), _("Received quantity"))
            if received > flt(r.qty_issued) + 1e-9:
                frappe.throw(_("Received more than was issued for one item. See wastage/returns "
                               "for any difference."))
            r.qty_received = received
    complete = all(abs(flt(r.qty_received) - flt(r.qty_issued)) <= 1e-9 for r in doc.items)
    if not rows:
        for r in doc.items:
            r.qty_received = r.qty_issued
        complete = True
    doc.status = "Received" if complete else "Partially Received"
    doc.received_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Issue", "issue_stock")
def record_consumption(property: str, location: str, rows,
                       department: str | None = None, issue: str | None = None,
                       reason: str | None = None, idempotency_key: str | None = None):
    """Actual use at a department location - the moment the configured
    expense policy recognises the cost. Separate from the issue itself,
    so 'issued to Housekeeping' and 'used by Housekeeping' are different
    facts with different dates."""
    check_location(property, location)
    issue_doc = _issue_doc(property, issue) if issue else None
    prepared = []
    for r in _rows(rows):
        item = check_item(property, r["item"])
        qty = to_base_qty(property, item, r.get("qty") or r.get("qty_consumed"), r.get("uom"))
        prepared.append((item, qty))
    if not prepared:
        frappe.throw(_("Nothing consumed."))
    _lock_pairs_checked(property, [(location, i["name"]) for i, _q in prepared])
    dept = department or (issue_doc.department if issue_doc else None) \
        or frappe.db.get_value("Inventory Location", location, "department")
    total = 0.0
    for item, qty in prepared:
        cost = flt(item.get("default_purchase_cost") or 0)
        _apply_move(property, location, item["name"], -qty, "Department Consumption",
                    ref_dt="Inventory Stock Issue" if issue else None, ref_dn=issue,
                    department=dept, note=(reason or "").strip() or None, cost=cost,
                    idempotency_key=(f"CONS:{idempotency_key}:{item['name']}" if idempotency_key
                                     else f"CONS:{issue or 'direct'}:{location}:{item['name']}:{uuid.uuid4().hex[:12]}"))
        total += qty * cost
        if issue_doc:
            line = next((x for x in issue_doc.items if x.item == item["name"]), None)
            if line:
                line.qty_consumed = flt(line.qty_consumed) + qty
    if issue_doc:
        issue_doc.save(ignore_permissions=True)
    if total:
        emit_financial_event(
            property, "Department Consumption",
            "Inventory Stock Issue" if issue else "Inventory Ledger Entry",
            issue or location, total, department=dept,
            lines=[{"account_key": "department_consumption_expense", "debit": total, "department": dept},
                   {"account_key": "inventory_asset", "credit": total}],
            idempotency_key=(f"Consumption:{idempotency_key}" if idempotency_key
                             else f"Consumption:{location}:{dept}:{uuid.uuid4().hex[:16]}"),
            on_purchase_policy_memo=True)
    _log("hotel_inventory_consumption", "Inventory Location", location, property,
         f"Consumption in {dept or 'department'}")
    refine = "On consumption" if expense_policy(property) == "On consumption" else "Memo (On purchase books)"
    return {"ok": True, "amount": round(total, 2), "policy": refine}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def issues(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Stock Issue", filters=filters,
                          fields=["name", "status", "source_location", "destination_location",
                                  "department", "issued_by", "received_by", "issue_date"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# ---------------------------------------------------------------------- returns

def _return_doc(property: str, ret: str):
    doc = frappe.get_doc("Inventory Stock Return", ret)
    if doc.property != property:
        frappe.throw(_("That return is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Return", "receive_returns")
def create_return(property: str, from_location: str, to_location: str, rows,
                  original_issue: str | None = None, department: str | None = None,
                  reason: str | None = None):
    check_location(property, from_location)
    check_location(property, to_location)
    if original_issue:
        _issue_doc(property, original_issue)
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"], active_only=True)
        condition = r.get("condition") or "Usable"
        if condition not in ("Usable", "Damaged", "For Supplier Return"):
            frappe.throw(_("Unknown return condition."))
        lines.append({"item": item["name"],
                      "qty_returned": to_base_qty(property, item, r.get("qty_returned") or r.get("qty"), r.get("uom")),
                      "condition": condition})
    if not lines:
        frappe.throw(_("Nothing returned."))
    doc = frappe.get_doc({
        "doctype": "Inventory Stock Return", "property": property, "status": "Draft",
        "original_issue": original_issue or None, "from_location": from_location,
        "to_location": to_location, "department": department,
        "returned_by": frappe.session.user, "reason": (reason or "").strip() or None,
        "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Return", "receive_returns",
              scope={"return_doc": "Inventory Stock Return"})
def approve_return(property: str, return_doc: str):
    doc = _return_doc(property, return_doc)
    if doc.status != "Draft":
        frappe.throw(_("Only a draft return can be approved."))
    if doc.returned_by == frappe.session.user and not cint(
            get_setting(property, "inventory_allow_self_approval")):
        frappe.throw(_("You cannot approve your own return."), frappe.PermissionError)
    doc.status = "Approved"
    doc.approved_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Return", "receive_returns",
              scope={"return_doc": "Inventory Stock Return"})
def post_return(property: str, return_doc: str):
    doc = _return_doc(property, return_doc)
    if doc.status != "Approved":
        frappe.throw(_("Only an approved return can be posted."))
    quarantine = quarantine_location(property)
    pairs = [(doc.from_location, r.item) for r in doc.items]
    pairs += [(doc.to_location, r.item) for r in doc.items if r.condition == "Usable"]
    pairs += [(quarantine, r.item) for r in doc.items if r.condition == "Damaged"]
    _lock_pairs_checked(property, pairs)
    supplier_value = wastage_value = 0.0
    for r in doc.items:
        qty = flt(r.qty_returned)
        if r.condition == "For Supplier Return":
            cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
            _apply_move(property, doc.from_location, r.item, -qty, "Supplier Return",
                        ref_dt="Inventory Stock Return", ref_dn=doc.name,
                        department=doc.department,
                        idempotency_key=f"RET:{doc.name}:{r.name}:supplier-out")
            supplier_value += qty * cost
        elif r.condition == "Damaged":
            cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
            _apply_move(property, doc.from_location, r.item, -qty, "Stock Return",
                        ref_dt="Inventory Stock Return", ref_dn=doc.name, department=doc.department,
                        idempotency_key=f"RET:{doc.name}:{r.name}:damaged-out")
            _apply_move(property, quarantine, r.item, qty, "Stock Return",
                        ref_dt="Inventory Stock Return", ref_dn=doc.name, department=doc.department,
                        idempotency_key=f"RET:{doc.name}:{r.name}:damaged-in")
            wastage_value += qty * cost
        else:
            _apply_move(property, doc.from_location, r.item, -qty, "Stock Return",
                        ref_dt="Inventory Stock Return", ref_dn=doc.name, department=doc.department,
                        idempotency_key=f"RET:{doc.name}:{r.name}:out")
            _apply_move(property, doc.to_location, r.item, qty, "Stock Return",
                        ref_dt="Inventory Stock Return", ref_dn=doc.name, department=doc.department,
                        idempotency_key=f"RET:{doc.name}:{r.name}:in")
    doc.status = "Posted"
    doc.save(ignore_permissions=True)
    if supplier_value:
        emit_financial_event(property, "Supplier Return", "Inventory Stock Return", doc.name,
                             supplier_value,
                             lines=[{"account_key": "grni_clearing", "debit": supplier_value},
                                    {"account_key": "inventory_asset", "credit": supplier_value}])
    if wastage_value:
        emit_financial_event(property, "Stock Wastage", "Inventory Stock Return", doc.name,
                             wastage_value,
                             lines=[{"account_key": "wastage_expense", "debit": wastage_value},
                                    {"account_key": "inventory_asset", "credit": wastage_value}],
                             on_purchase_policy_memo=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def returns_list(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Stock Return", filters=filters,
                          fields=["name", "status", "from_location", "to_location",
                                  "department", "original_issue"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# ----------------------------------------------------------------- adjustments

def _adjustment_doc(property: str, adjustment: str):
    doc = frappe.get_doc("Inventory Stock Adjustment", adjustment)
    if doc.property != property:
        frappe.throw(_("That adjustment is not at this property."))
    return doc


def _variance_value(doc, location=None) -> float:
    total = 0.0
    for r in doc.items:
        cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
        total += abs(flt(r.difference)) * cost
    return round(total, 2)


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Adjustment", "adjust_stock")
def create_adjustment(property: str, location: str, rows, reason_code: str,
                      notes: str | None = None, attachment: str | None = None):
    check_location(property, location)
    reasons = ("Physical Count Difference", "Damaged Items", "Lost Items", "Expired Items",
               "Theft", "Data Correction", "Opening Stock", "Other")
    if reason_code not in reasons:
        frappe.throw(_("Pick an adjustment reason."))
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"])
        actual = _non_negative(r.get("actual_qty"), _("Actual quantity"))
        system = _balance(property, location, item["name"])
        lines.append({"item": item["name"], "system_qty": system, "actual_qty": actual,
                      "difference": round(actual - system, 6)})
    if not lines:
        frappe.throw(_("Nothing to adjust."))
    if not (notes or "").strip() and any(abs(l["difference"]) > 1e-9 for l in lines):
        frappe.throw(_("An adjustment that changes stock needs notes saying why."))
    doc = frappe.get_doc({
        "doctype": "Inventory Stock Adjustment", "property": property, "status": "Draft",
        "location": location, "reason_code": reason_code,
        "notes": (notes or "").strip() or None, "attachment": attachment or None,
        "requested_by": frappe.session.user, "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "value": _variance_value(doc)}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Adjustment", "approve_adjustment",
              scope={"adjustment": "Inventory Stock Adjustment"})
def approve_adjustment(property: str, adjustment: str, approve: int = 1,
                       remarks: str | None = None):
    doc = _adjustment_doc(property, adjustment)
    if doc.status != "Draft":
        frappe.throw(_("Only a draft adjustment can be approved."))
    if doc.requested_by == frappe.session.user and not cint(
            get_setting(property, "inventory_allow_self_approval")):
        frappe.throw(_("You cannot approve your own adjustment."), frappe.PermissionError)
    doc.status = "Approved" if cint(approve) else "Rejected"
    doc.approved_by = frappe.session.user
    doc.approval_remarks = (remarks or "").strip() or None
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


def _post_deltas(property: str, location: str, pairs_deltas, ref_dt: str, ref_dn: str,
                 idempotency_prefix: str):
    """Apply counted-vs-current deltas under lock; returns (gain, loss)."""
    _lock_pairs_checked(property, [(location, i) for i, _d in pairs_deltas])
    gain = loss = 0.0
    for item, delta in pairs_deltas:
        if abs(delta) <= 1e-9:
            continue
        cost = flt(frappe.db.get_value("Inventory Item", item, "default_purchase_cost") or 0)
        if delta > 0:
            gain += delta * cost
            reason = "Adjustment In"
        else:
            loss += -delta * cost
            reason = "Adjustment Out"
        _apply_move(property, location, item, delta, reason,
                    ref_dt=ref_dt, ref_dn=ref_dn, cost=cost,
                    idempotency_key=f"{idempotency_prefix}:{item}")
    return round(gain, 2), round(loss, 2)


def _emit_adjustment_events(property: str, ref_dt: str, ref_dn: str,
                            gain: float, loss: float):
    if gain:
        emit_financial_event(property, "Stock Adjustment Gain", ref_dt, ref_dn, gain,
                             lines=[{"account_key": "inventory_asset", "debit": gain},
                                    {"account_key": "stock_adjustment_gain", "credit": gain}])
    if loss:
        emit_financial_event(property, "Stock Adjustment Loss", ref_dt, ref_dn, loss,
                             lines=[{"account_key": "stock_adjustment_loss", "debit": loss},
                                    {"account_key": "inventory_asset", "credit": loss}])


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Adjustment", "adjust_stock",
              scope={"adjustment": "Inventory Stock Adjustment"})
def post_adjustment(property: str, adjustment: str):
    doc = _adjustment_doc(property, adjustment)
    if doc.status == "Posted":
        frappe.throw(_("This adjustment is already posted."))
    threshold = flt(get_setting(property, "inventory_adjustment_approval_amount") or 0)
    if doc.status != "Approved":
        if doc.status != "Draft" or threshold <= 0 or _variance_value(doc) > threshold:
            frappe.throw(_("This adjustment needs approval before it posts."))
        doc.approved_by = frappe.session.user  # small, auto-approved by setting
    pairs = []
    for r in doc.items:
        actual = _non_negative(r.actual_qty, _("Actual quantity"))
        pairs.append((r.item, actual))
    _lock_pairs_checked(property, [(doc.location, i) for i, _a in pairs])
    gain = loss = 0.0
    for r, (_item, actual) in zip(doc.items, pairs, strict=True):
        current = _balance(property, doc.location, r.item)
        delta = round(actual - current, 6)
        r.system_qty = current
        r.difference = delta
        if abs(delta) > 1e-9:
            cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
            reason = "Adjustment In" if delta > 0 else "Adjustment Out"
            if delta > 0:
                gain += delta * cost
            else:
                loss += -delta * cost
            _apply_move(property, doc.location, r.item, delta, reason,
                        ref_dt="Inventory Stock Adjustment", ref_dn=doc.name, cost=cost,
                        idempotency_key=f"ADJ:{doc.name}:{r.name}",
                        note=doc.reason_code)
    doc.status = "Posted"
    doc.save(ignore_permissions=True)
    _emit_adjustment_events(property, "Inventory Stock Adjustment", doc.name, gain, loss)
    _log("hotel_inventory_adjustment", "Inventory Stock Adjustment", doc.name, property,
         f"{doc.reason_code} at {doc.location}")
    return {"ok": True, "name": doc.name, "gain": round(gain, 2), "loss": round(loss, 2)}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def adjustments(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Stock Adjustment", filters=filters,
                          fields=["name", "status", "location", "reason_code", "requested_by", "approved_by"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# --------------------------------------------------------------------- counts

def _count_doc(property: str, count: str):
    doc = frappe.get_doc("Inventory Stock Count", count)
    if doc.property != property:
        frappe.throw(_("That stock count is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Count", "conduct_stock_audit")
def create_stock_count(property: str, location: str, category: str | None = None,
                       blind_count: int = 0, notes: str | None = None):
    """Snapshot expected quantities now. Counting never moves stock; only
    posting the approved count does, as adjustment entries."""
    check_location(property, location)
    if category and frappe.db.get_value("Inventory Category", category, "property") != property:
        frappe.throw(_("That category belongs to another property."))
    known = {s.item: flt(s.qty_on_hand) for s in frappe.get_all(
        "Inventory Stock", filters={"property": property, "location": location},
        fields=["item", "qty_on_hand"], limit_page_length=0)}
    item_filters = {"property": property, "is_active": 1}
    if category:
        item_filters["category"] = category
    lines = []
    for it in frappe.get_all("Inventory Item", filters=item_filters,
                             fields=["name"], order_by="item_name asc", limit_page_length=0):
        lines.append({"item": it.name, "expected_qty": known.get(it.name, 0.0)})
    doc = frappe.get_doc({
        "doctype": "Inventory Stock Count", "property": property, "status": "Draft",
        "location": location, "category": category or None,
        "blind_count": cint(blind_count), "snapshot_at": frappe.utils.now(),
        "counted_by": frappe.session.user, "notes": (notes or "").strip() or None,
        "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "lines": len(lines)}


@frappe.whitelist()
@require_perm("Inventory Stock Count", "conduct_stock_audit",
              scope={"count": "Inventory Stock Count"})
def stock_count_detail(property: str, count: str):
    doc = _count_doc(property, count)
    blind = cint(doc.blind_count) and not frappe.has_permission(
        "Inventory Stock Count", "approve_stock_audit", ignore_share_permissions=True)
    rows = []
    for r in doc.items:
        row = {"item": r.item, "item_name": frappe.db.get_value(
            "Inventory Item", r.item, "item_name"), "counted_qty": r.counted_qty}
        if not blind:
            row.update({"expected_qty": r.expected_qty, "variance": r.variance})
        rows.append(row)
    return {"name": doc.name, "status": doc.status, "location": doc.location,
            "blind_count": cint(doc.blind_count), "blind": bool(blind),
            "snapshot_at": str(doc.snapshot_at) if doc.snapshot_at else None,
            "counted_by": doc.counted_by, "approved_by": doc.approved_by, "items": rows}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Count", "conduct_stock_audit",
              scope={"count": "Inventory Stock Count"})
def enter_count(property: str, count: str, rows):
    doc = _count_doc(property, count)
    if doc.status not in ("Draft", "Counting"):
        frappe.throw(_("This count is {0} and takes no new quantities.").format(doc.status.lower()))
    by_item = {r.item: r for r in doc.items}
    for given in _rows(rows):
        line = by_item.get(given.get("item"))
        if not line:
            frappe.throw(_("That item is not in this count."))
        counted = _non_negative(given.get("counted_qty"), _("Counted quantity"))
        line.counted_qty = counted
        line.variance = round(counted - flt(line.expected_qty or 0), 6)
    doc.status = "Counting"
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Count", "conduct_stock_audit",
              scope={"count": "Inventory Stock Count"})
def submit_stock_count(property: str, count: str):
    doc = _count_doc(property, count)
    if doc.status not in ("Draft", "Counting"):
        frappe.throw(_("Only a count in progress can be submitted."))
    if any(r.counted_qty is None for r in doc.items):
        frappe.throw(_("Every line needs a counted quantity before submitting."))
    doc.status = "Submitted"
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Count", "approve_stock_audit",
              scope={"count": "Inventory Stock Count"})
def approve_stock_count(property: str, count: str, approve: int = 1):
    doc = _count_doc(property, count)
    if doc.status != "Submitted":
        frappe.throw(_("Only a submitted count can be approved."))
    if doc.counted_by == frappe.session.user and not cint(
            get_setting(property, "inventory_allow_self_approval")):
        frappe.throw(_("The counter cannot approve their own count."), frappe.PermissionError)
    doc.status = "Approved" if cint(approve) else "Rejected"
    doc.approved_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Count", "approve_stock_audit",
              scope={"count": "Inventory Stock Count"})
def post_stock_count(property: str, count: str):
    doc = _count_doc(property, count)
    if doc.status != "Approved":
        frappe.throw(_("Only an approved count can post adjustments."))
    pairs = [(r.item, flt(r.counted_qty)) for r in doc.items if r.counted_qty is not None]
    _lock_pairs_checked(property, [(doc.location, i) for i, _a in pairs])
    gain = loss = 0.0
    for r, (_item, actual) in zip([x for x in doc.items if x.counted_qty is not None], pairs, strict=True):
        current = _balance(property, doc.location, r.item)
        delta = round(actual - current, 6)
        if abs(delta) <= 1e-9:
            continue
        cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
        reason = "Adjustment In" if delta > 0 else "Adjustment Out"
        if delta > 0:
            gain += delta * cost
        else:
            loss += -delta * cost
        _apply_move(property, doc.location, r.item, delta, reason,
                    ref_dt="Inventory Stock Count", ref_dn=doc.name, cost=cost,
                    idempotency_key=f"CNT:{doc.name}:{r.name}",
                    note="Physical count")
    doc.status = "Posted"
    doc.save(ignore_permissions=True)
    _emit_adjustment_events(property, "Inventory Stock Count", doc.name, gain, loss)
    _log("hotel_inventory_count_posted", "Inventory Stock Count", doc.name, property,
         f"Count posted at {doc.location}")
    return {"ok": True, "name": doc.name, "gain": round(gain, 2), "loss": round(loss, 2)}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Stock Count", "conduct_stock_audit",
              scope={"count": "Inventory Stock Count"})
def recount_stock_count(property: str, count: str):
    doc = _count_doc(property, count)
    if doc.status == "Posted":
        frappe.throw(_("A posted count is history - start a new count instead."))
    return create_stock_count(property, doc.location, category=doc.category,
                              blind_count=cint(doc.blind_count), notes="Recount")


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def stock_counts(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Stock Count", filters=filters,
                          fields=["name", "status", "location", "category", "blind_count",
                                  "snapshot_at", "counted_by", "approved_by"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# --------------------------------------------------------------------- wastage

def _wastage_doc(property: str, wastage: str):
    doc = frappe.get_doc("Inventory Wastage", wastage)
    if doc.property != property:
        frappe.throw(_("That wastage record is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Wastage", "record_wastage")
def create_wastage(property: str, location: str, rows, reason: str,
                   wastage_date: str | None = None, attachment: str | None = None):
    check_location(property, location)
    if not (reason or "").strip():
        frappe.throw(_("Wastage needs a reason."))
    lines = []
    for r in _rows(rows):
        item = check_item(property, r["item"])
        lines.append({"item": item["name"],
                      "qty": to_base_qty(property, item, r.get("qty"), r.get("uom")),
                      "reason_code": r.get("reason_code")})
    if not lines:
        frappe.throw(_("Nothing wasted."))
    doc = frappe.get_doc({
        "doctype": "Inventory Wastage", "property": property, "status": "Draft",
        "location": location, "wastage_date": wastage_date or nowdate(),
        "reason": reason.strip()[:500], "reported_by": frappe.session.user,
        "attachment": attachment or None, "items": lines}).insert(ignore_permissions=True)
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Wastage", "approve_wastage",
              scope={"wastage": "Inventory Wastage"})
def approve_wastage(property: str, wastage: str, approve: int = 1):
    doc = _wastage_doc(property, wastage)
    if doc.status != "Draft":
        frappe.throw(_("Only a draft wastage record can be approved."))
    if doc.reported_by == frappe.session.user and not cint(
            get_setting(property, "inventory_allow_self_approval")):
        frappe.throw(_("You cannot approve your own wastage record."), frappe.PermissionError)
    doc.status = "Approved" if cint(approve) else "Rejected"
    doc.approved_by = frappe.session.user
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Wastage", "record_wastage",
              scope={"wastage": "Inventory Wastage"})
def post_wastage(property: str, wastage: str):
    doc = _wastage_doc(property, wastage)
    if doc.status != "Approved":
        frappe.throw(_("Only approved wastage posts to stock."))
    _lock_pairs_checked(property, [(doc.location, r.item) for r in doc.items])
    total = 0.0
    for r in doc.items:
        cost = flt(frappe.db.get_value("Inventory Item", r.item, "default_purchase_cost") or 0)
        total += flt(r.qty) * cost
        _apply_move(property, doc.location, r.item, -flt(r.qty), "Wastage",
                    ref_dt="Inventory Wastage", ref_dn=doc.name,
                    note=(doc.reason or "").strip()[:500] or None, cost=cost,
                    idempotency_key=f"WST:{doc.name}:{r.name}")
    doc.status = "Posted"
    doc.save(ignore_permissions=True)
    if total:
        emit_financial_event(property, "Stock Wastage", "Inventory Wastage", doc.name, total,
                             lines=[{"account_key": "wastage_expense", "debit": round(total, 2)},
                                    {"account_key": "inventory_asset", "credit": round(total, 2)}],
                             on_purchase_policy_memo=True)
    return {"ok": True, "name": doc.name, "amount": round(total, 2)}


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def wastages(property: str, status: str | None = None, page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Wastage", filters=filters,
                          fields=["name", "status", "location", "wastage_date", "reported_by", "approved_by"],
                          order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


# ----------------------------------------------------------------------- assets

def _asset_doc(property: str, asset: str):
    doc = frappe.get_doc("Inventory Asset", asset)
    if doc.property != property:
        frappe.throw(_("That asset is not at this property."))
    return doc


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Asset", "manage_assets")
def register_asset(property: str, asset_name: str, serial_number: str | None = None,
                   item: str | None = None, brand_model: str | None = None,
                   purchase_reference: str | None = None, purchase_date: str | None = None,
                   purchase_cost: float | None = None, warranty_expiry: str | None = None,
                   assigned_department: str | None = None, assigned_location: str | None = None,
                   assigned_room: str | None = None, responsible_employee: str | None = None,
                   condition: str = "Good"):
    if not (asset_name or "").strip():
        frappe.throw(_("An asset needs a name."))
    if item:
        check_item(property, item)
    if assigned_location:
        check_location(property, assigned_location)
    serial = (serial_number or "").strip() or None
    if serial and frappe.db.exists("Inventory Asset", {"property": property, "serial_number": serial}):
        frappe.throw(_("Serial number {0} is already registered here.").format(serial))
    doc = frappe.get_doc({
        "doctype": "Inventory Asset", "property": property,
        "status": "Assigned" if (assigned_location or assigned_room or assigned_department) else "In Stock",
        "asset_name": asset_name.strip(), "item": item or None, "serial_number": serial,
        "brand_model": (brand_model or "").strip() or None,
        "purchase_reference": (purchase_reference or "").strip() or None,
        "purchase_date": purchase_date or None, "purchase_cost": flt(purchase_cost or 0),
        "warranty_expiry": warranty_expiry or None,
        "assigned_department": assigned_department or None,
        "assigned_location": assigned_location or None, "assigned_room": assigned_room or None,
        "responsible_employee": responsible_employee or None, "condition": condition,
    }).insert(ignore_permissions=True)
    if assigned_location or assigned_room or assigned_department:
        frappe.get_doc({
            "doctype": "Inventory Asset Assignment", "property": property, "asset": doc.name,
            "assigned_department": assigned_department or None,
            "assigned_location": assigned_location or None, "assigned_room": assigned_room or None,
            "responsible_employee": responsible_employee or None,
            "assigned_on": nowdate(), "condition_at_assignment": condition,
        }).insert(ignore_permissions=True)
    if flt(purchase_cost):
        emit_financial_event(property, "Asset Acquisition", "Inventory Asset", doc.name,
                             flt(purchase_cost, 2),
                             lines=[{"account_key": "fixed_asset", "debit": flt(purchase_cost, 2)},
                                    {"account_key": "accounts_payable", "credit": flt(purchase_cost, 2)}])
    return {"ok": True, "name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Asset", "assign_assets", scope={"asset": "Inventory Asset"})
def assign_asset(property: str, asset: str, assigned_department: str | None = None,
                 assigned_location: str | None = None, assigned_room: str | None = None,
                 responsible_employee: str | None = None, condition: str | None = None,
                 assigned_on: str | None = None):
    doc = _asset_doc(property, asset)
    if doc.status in ("Disposed", "Retired"):
        frappe.throw(_("A {0} asset cannot be assigned.").format(doc.status.lower()))
    if assigned_location:
        check_location(property, assigned_location, active_only=False)
    open_rows = frappe.get_all("Inventory Asset Assignment",
                               filters={"asset": asset, "released_on": ("is", "not set")},
                               pluck="name")
    for row in open_rows:
        frappe.db.set_value("Inventory Asset Assignment", row,
                            {"released_on": assigned_on or nowdate()}, update_modified=False)
    history = frappe.get_doc({
        "doctype": "Inventory Asset Assignment", "property": property, "asset": asset,
        "assigned_department": assigned_department or None,
        "assigned_location": assigned_location or None, "assigned_room": assigned_room or None,
        "responsible_employee": responsible_employee or None,
        "assigned_on": assigned_on or nowdate(),
        "condition_at_assignment": condition or doc.condition,
    }).insert(ignore_permissions=True)
    doc.update({"assigned_department": assigned_department or None,
                "assigned_location": assigned_location or None,
                "assigned_room": assigned_room or None,
                "responsible_employee": responsible_employee or None,
                "status": "In Use" if assigned_room else "Assigned"})
    if condition:
        doc.condition = condition
    doc.save(ignore_permissions=True)
    return {"ok": True, "name": doc.name, "assignment": history.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Asset", "record_maintenance", scope={"asset": "Inventory Asset"})
def record_asset_maintenance(property: str, asset: str, description: str,
                             maintenance_type: str = "Routine",
                             maintenance_date: str | None = None, cost: float | None = None,
                             done_by: str | None = None, next_due_date: str | None = None,
                             mark_under_maintenance: int = 0):
    doc = _asset_doc(property, asset)
    if not (description or "").strip():
        frappe.throw(_("Say what maintenance was done."))
    row = frappe.get_doc({
        "doctype": "Inventory Asset Maintenance", "property": property, "asset": asset,
        "maintenance_date": maintenance_date or nowdate(), "maintenance_type": maintenance_type,
        "description": description.strip()[:1000], "cost": flt(cost or 0),
        "done_by": done_by or frappe.session.user, "next_due_date": next_due_date or None,
    }).insert(ignore_permissions=True)
    if cint(mark_under_maintenance):
        doc.status = "Under Maintenance"
        doc.save(ignore_permissions=True)
    elif doc.status == "Under Maintenance":
        doc.status = "Assigned" if (doc.assigned_location or doc.assigned_room) else "In Stock"
        doc.save(ignore_permissions=True)
    return {"ok": True, "name": row.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Asset", "dispose_assets", scope={"asset": "Inventory Asset"})
def dispose_asset(property: str, asset: str, proceeds: float = 0, reason: str | None = None):
    doc = _asset_doc(property, asset)
    if doc.status in ("Disposed", "Retired"):
        frappe.throw(_("This asset is already {0}.").format(doc.status.lower()))
    proceeds = _non_negative(proceeds, _("Sale proceeds"))
    cost = flt(doc.purchase_cost or 0)
    # close the open assignment
    for row in frappe.get_all("Inventory Asset Assignment",
                              filters={"asset": asset, "released_on": ("is", "not set")}, pluck="name"):
        frappe.db.set_value("Inventory Asset Assignment", row,
                            {"released_on": nowdate()}, update_modified=False)
    doc.status = "Disposed"
    doc.assigned_department = doc.assigned_location = doc.assigned_room = None
    doc.notes = ((doc.notes or "") + (f"\nDisposed: {reason.strip()}" if reason else "")).strip() or None
    doc.save(ignore_permissions=True)
    if cost or proceeds:
        lines = []
        if proceeds:
            lines.append({"account_key": "cash", "debit": round(proceeds, 2)})
        if cost > proceeds:
            lines.append({"account_key": "asset_disposal_loss", "debit": round(cost - proceeds, 2)})
        elif proceeds > cost:
            lines.append({"account_key": "asset_disposal_gain", "credit": round(proceeds - cost, 2)})
        if cost:
            lines.append({"account_key": "fixed_asset", "credit": float(cost)})
        emit_financial_event(property, "Asset Disposal", "Inventory Asset", doc.name,
                             round(max(cost, proceeds), 2), lines=lines)
    return {"ok": True, "name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Inventory Asset", "view_assets")
def assets(property: str, status: str | None = None, search: str | None = None,
           page: int = 1, page_length: int = 50):
    filters = {"property": property}
    if status:
        filters["status"] = status
    rows = frappe.get_all("Inventory Asset", filters=filters,
                          fields=["name", "status", "asset_name", "serial_number", "brand_model",
                                  "purchase_cost", "warranty_expiry", "assigned_department",
                                  "assigned_location", "assigned_room", "responsible_employee",
                                  "condition"],
                          order_by="asset_name asc", limit_page_length=0)
    if search:
        w = search.strip().lower()
        rows = [r for r in rows if w in (r.asset_name or "").lower()
                or w in (r.serial_number or "").lower()]
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 50))
    return {"rows": rows[start:start + int(page_length or 50)], "total": total}


@frappe.whitelist()
@require_perm("Inventory Asset", "view_assets", scope={"asset": "Inventory Asset"})
def asset_history(property: str, asset: str):
    _asset_doc(property, asset)
    return {
        "assignments": frappe.get_all(
            "Inventory Asset Assignment", filters={"property": property, "asset": asset},
            fields=["name", "assigned_department", "assigned_location", "assigned_room",
                    "responsible_employee", "assigned_on", "released_on", "condition_at_assignment"],
            order_by="assigned_on desc, creation desc", limit_page_length=0),
        "maintenance": frappe.get_all(
            "Inventory Asset Maintenance", filters={"property": property, "asset": asset},
            fields=["name", "maintenance_date", "maintenance_type", "description", "cost",
                    "done_by", "next_due_date"],
            order_by="maintenance_date desc", limit_page_length=0),
    }


# ------------------------------------------------------- financial event edges

@frappe.whitelist()
@require_perm("Inventory Financial Event", "view_financial_events")
def financial_events(property: str, status: str | None = None, event_type: str | None = None,
                     page: int = 1, page_length: int = 100):
    filters = {"property": property}
    if status:
        filters["status"] = status
    if event_type:
        filters["event_type"] = event_type
    rows = frappe.get_all(
        "Inventory Financial Event", filters=filters,
        fields=["name", "status", "event_type", "source_module", "source_doctype",
                "source_name", "event_date", "amount", "currency", "department",
                "expense_category", "vendor_bill", "erpnext_journal_entry", "reversal_of"],
        order_by="creation desc", limit_page_length=0)
    total = len(rows)
    start = max(0, (int(page or 1) - 1) * int(page_length or 100))
    return {"rows": rows[start:start + int(page_length or 100)], "total": total,
            "policy": expense_policy(property)}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Financial Event", "post_financial_events",
              scope={"event": "Inventory Financial Event"})
def post_financial_event_to_erpnext(property: str, event: str):
    """Bridge one Posted event into ERPNext (when installed) via the same
    once-per-ref journal helper supplier bills use. Refuses when any line
    has no account - a day never posts in part (the bridge's own rule)."""
    from pms_master.erpnext_bridge import _post_journal, erpnext_installed
    row = frappe.db.get_value("Inventory Financial Event", event,
                              ["property", "status", "event_date", "amount", "event_type",
                               "source_name", "erpnext_journal_entry"], as_dict=True)
    if not row or row.property != property:
        frappe.throw(_("Financial event not found."))
    if row.erpnext_journal_entry:
        return {"ok": True, "journal_entry": row.erpnext_journal_entry, "already_posted": True}
    if row.status not in ("Posted", "Failed"):
        frappe.throw(_("Only a posted event can go to ERPNext (this one is {0}).").format(row.status.lower()))
    if not erpnext_installed():
        frappe.throw(_("ERPNext is not installed on this site."))
    lines = frappe.get_all("Inventory Financial Event Line",
                           filters={"parent": event, "parenttype": "Inventory Financial Event"},
                           fields=["account", "debit", "credit"])
    missing = [l.account_key or "?" for l in
               frappe.get_all("Inventory Financial Event Line",
                              filters={"parent": event, "parenttype": "Inventory Financial Event",
                                       "account": ("is", "not set")}, pluck="account_key")]
    if missing:
        frappe.throw(_("Map these accounts in Settings -> Hotel Inventory first: {0}")
                     .format(", ".join(sorted(set(missing)))))
    je_lines = [{"account": l.account, "debit": flt(l.debit, 2), "credit": flt(l.credit, 2)}
                for l in lines if flt(l.debit) or flt(l.credit)]
    out = _post_journal(property, "Inventory Financial Event", event,
                        str(row.event_date), je_lines,
                        f"PMS Master {row.event_type} {row.source_name}")
    frappe.db.set_value("Inventory Financial Event", event,
                        {"status": "Posted", "erpnext_journal_entry": out.get("journal_entry")},
                        update_modified=False)
    return {"ok": True, **out}


@frappe.whitelist(methods=["POST"])
@require_perm("Inventory Financial Event", "post_financial_events",
              scope={"event": "Inventory Financial Event"})
def reverse_financial_event(property: str, event: str, reason: str):
    if not (reason or "").strip():
        frappe.throw(_("Say why this financial event is reversed."))
    row = frappe.db.get_value("Inventory Financial Event", event,
                              ["property", "status", "event_type", "source_doctype",
                               "source_name", "amount", "event_date", "department",
                               "expense_category", "idempotency_key"], as_dict=True)
    if not row or row.property != property:
        frappe.throw(_("Financial event not found."))
    if row.status not in ("Posted", "Memo"):
        frappe.throw(_("Only a posted event can be reversed."))
    lines = [{"account_key": l.account_key, "account": l.account, "debit": l.credit,
              "credit": l.debit, "department": l.department}
             for l in frappe.get_all("Inventory Financial Event Line",
                                     filters={"parent": event, "parenttype": "Inventory Financial Event"},
                                     fields=["account_key", "account", "debit", "credit", "department"])]
    new = emit_financial_event(property, row.event_type, row.source_doctype, row.source_name,
                               row.amount, lines=lines, department=row.department,
                               expense_category=row.expense_category, event_date=row.event_date,
                               idempotency_key=f"{row.idempotency_key}:reversal")
    frappe.db.set_value("Inventory Financial Event", new,
                        {"reversal_of": event, "note": reason.strip()[:500]}, update_modified=False)
    frappe.db.set_value("Inventory Financial Event", event,
                        {"status": "Reversed", "note": reason.strip()[:500]}, update_modified=False)
    return {"ok": True, "name": new}


def on_ingredient_ledger_insert(doc, method=None):
    """F&B shadow COGS: when the hotel switches it on, each kitchen ledger
    move records a Cost of Goods Sold financial event (memo under legacy
    books). Stock and revenue are untouched - this only mirrors cost.
    Registered in hooks.py next to the low-stock bell."""
    try:
        if not cint(get_setting(doc.property, "inventory_fnb_cogs_shadow")):
            return
        qty = flt(doc.get("qty_change") or 0)
        if not qty or doc.get("reason") not in ("Consumed",):
            return
        amount = round(abs(qty) * flt(doc.get("cost_per_unit") or 0), 2)
        if not amount:
            return
        emit_financial_event(
            doc.property, "Cost of Goods Sold", "Ingredient Ledger Entry", doc.name,
            amount, source_module="F&B Inventory",
            lines=[{"account_key": "fnb_cogs", "debit": amount},
                   {"account_key": "inventory_asset", "credit": amount}],
            idempotency_key=f"Ingredient Ledger Entry:{doc.name}:Cost of Goods Sold",
            on_purchase_policy_memo=True)
    except Exception:
        pass  # best effort, like the bell: stock service never breaks on this


# ------------------------------------------------------------ dashboard/recon

@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def dashboard_stats(property: str, location: str | None = None,
                    from_date: str | None = None, to_date: str | None = None):
    if location:
        check_location(property, location)
    stock = stock_list(property, location=location, page=1, page_length=100000)["rows"]
    total_value = round(sum(flt(r.value) for r in stock), 2)
    low = [r for r in stock if r["status"] in ("LOW", "REORDER")]
    out_count = [r for r in stock if r["status"] in ("OUT", "NEGATIVE")]
    month_start = f"{nowdate()[:8]}01"
    purchases = frappe.db.sql(  # nosemgrep: frappe-sql-parameterized-query -- values are parameters; no interpolation
        """select coalesce(sum(abs(total_cost)),0) from `tabInventory Ledger Entry`
           where property=%s and reason='Purchase Receipt' and posted_at>=%s""",
        (property, month_start))[0][0]
    transit = in_transit_location(property)
    in_transit = flt(frappe.db.sql(
        """select coalesce(sum(qty_on_hand),0) from `tabInventory Stock`
           where property=%s and location=%s""", (property, transit))[0][0])
    dept_rows = {}
    for r in frappe.get_all("Inventory Ledger Entry",
                            filters={"property": property, "reason": "Department Consumption"},
                            fields=["department", "total_cost", "qty_change"], limit_page_length=0):
        d = dept_rows.setdefault(r.department or "Unassigned", {"amount": 0.0, "entries": 0})
        d["amount"] += abs(flt(r.total_cost))
        d["entries"] += 1
    cat_rows = {}
    for r in stock:
        key = r.get("category") or "Uncategorised"
        cat_rows[key] = cat_rows.get(key, 0.0) + flt(r.value)
    monthly = {}
    for r in frappe.get_all("Inventory Ledger Entry",
                            filters={"property": property, "reason": "Purchase Receipt"},
                            fields=["posted_at", "total_cost"], limit_page_length=0):
        m = str(r.posted_at)[:7]
        monthly[m] = monthly.get(m, 0.0) + abs(flt(r.total_cost))
    wastage_trend = {}
    for r in frappe.get_all("Inventory Ledger Entry",
                            filters={"property": property, "reason": "Wastage"},
                            fields=["posted_at", "total_cost"], limit_page_length=0):
        m = str(r.posted_at)[:7]
        wastage_trend[m] = wastage_trend.get(m, 0.0) + abs(flt(r.total_cost))
    return {
        "total_items": cint(frappe.db.count("Inventory Item", {"property": property, "is_active": 1})),
        "stock_value": total_value,
        "purchases_this_month": flt(purchases, 2),
        "low_stock": len(low), "out_of_stock": len(out_count),
        "pending_requisitions": cint(frappe.db.count(
            "Inventory Requisition", {"property": property, "status": "Submitted"})),
        "pending_purchase_orders": cint(frappe.db.count(
            "Inventory Purchase Order", {"property": property,
                                          "status": ("in", ("Approved", "Sent", "Partially Received"))})),
        "in_transit_qty": in_transit,
        "pending_stock_audits": cint(frappe.db.count(
            "Inventory Stock Count", {"property": property,
                                       "status": ("in", ("Draft", "Counting", "Submitted"))})),
        "low_stock_rows": low[:10], "out_rows": out_count[:10],
        "recent": ledger_rows(property, page=1, page_length=10)["rows"],
        "department_consumption": [
            {"department": k, "amount": round(v["amount"], 2), "entries": v["entries"]}
            for k, v in sorted(dept_rows.items(), key=lambda kv: -kv[1]["amount"])],
        "category_value": [{"category": k, "amount": round(v, 2)}
                           for k, v in sorted(cat_rows.items(), key=lambda kv: -kv[1])],
        "monthly_purchases": [{"month": k, "amount": round(v, 2)}
                              for k, v in sorted(monthly.items())][-6:],
        "wastage_trend": [{"month": k, "amount": round(v, 2)}
                          for k, v in sorted(wastage_trend.items())][-6:],
        "policy": expense_policy(property),
    }


@frappe.whitelist()
@require_perm("Inventory Item", "view_inventory")
def expiring_items(property: str, days: int = 30):
    from frappe.utils import add_days
    rows = frappe.get_all(
        "Inventory Ledger Entry",
        filters={"property": property, "expiry_date": ("between", [nowdate(), add_days(nowdate(), int(days or 30))])},
        fields=["item", "location", "batch_no", "expiry_date", "qty_change"],
        order_by="expiry_date asc", limit_page_length=0)
    out = {}
    for r in rows:
        key = (r.item, r.batch_no, str(r.expiry_date))
        g = out.setdefault(key, {"item": r.item, "batch_no": r.batch_no,
                                 "expiry_date": str(r.expiry_date), "qty": 0.0,
                                 "item_name": frappe.db.get_value("Inventory Item", r.item, "item_name")})
        g["qty"] += flt(r.qty_change)
    return sorted(out.values(), key=lambda x: x["expiry_date"])


@frappe.whitelist()
@require_perm("Inventory Item", "export_inventory_reports")
def inventory_report(property: str, report: str, from_date: str | None = None,
                     to_date: str | None = None, location: str | None = None,
                     item: str | None = None, department: str | None = None,
                     supplier: str | None = None, group_by: str | None = None,
                     page: int = 1, page_length: int = 200):
    """All §23 reports through one governed door. Rows are dicts; the UI
    renders tables and CSV from the same payload. Filters always carry the
    property, so a report can never cross hotels."""
    page_length = max(1, min(int(page_length or 200), 2000))
    start = max(0, (int(page or 1) - 1) * page_length)

    def done(rows):
        return {"report": report, "rows": rows[start:start + page_length],
                "total": len(rows), "page": int(page or 1), "page_length": page_length}

    if report == "current_stock":
        return done(stock_list(property, location=location, item=item,
                               page=1, page_length=100000)["rows"])
    if report == "stock_ledger":
        return done(ledger_rows(property, item=item, location=location,
                                from_date=from_date, to_date=to_date,
                                page=1, page_length=100000)["rows"])
    if report == "low_stock":
        return done(low_stock(property, location=location))
    if report == "expiry":
        return done(expiring_items(property))
    if report == "valuation":
        rows = stock_list(property, location=location, page=1, page_length=100000)["rows"]
        if group_by == "location":
            grouped: dict = {}
            for r in rows:
                g = grouped.setdefault(r.get("location_name") or r.location,
                                       {"location": r.get("location_name"), "value": 0.0, "lines": 0})
                g["value"] += flt(r.value)
                g["lines"] += 1
            rows = list(grouped.values())
        elif group_by == "category":
            grouped = {}
            for r in rows:
                g = grouped.setdefault(r.get("category") or "Uncategorised",
                                       {"category": r.get("category"), "value": 0.0, "lines": 0})
                g["value"] += flt(r.value)
                g["lines"] += 1
            rows = list(grouped.values())
        return done(rows)
    if report in ("item_movement", "department_consumption", "purchase_history",
                  "supplier_purchase", "wastage", "consumption"):
        reason = {"department_consumption": "Department Consumption",
                  "consumption": "Department Consumption",
                  "purchase_history": "Purchase Receipt",
                  "wastage": "Wastage"}.get(report)
        rows = ledger_rows(property, item=item, location=location, reason=reason,
                           from_date=from_date, to_date=to_date,
                           page=1, page_length=100000)["rows"]
        if report == "supplier_purchase":
            grouped = {}
            for r in rows:
                g = grouped.setdefault(r.supplier or "(none)",
                                       {"supplier": r.supplier, "receipts": 0, "qty": 0.0, "amount": 0.0})
                g["receipts"] += 1
                g["qty"] += flt(r.qty_change)
                g["amount"] += abs(flt(r.total_cost))
            prices = {}
            for r in rows:
                prices.setdefault((r.supplier, r.item), []).append(flt(r.unit_cost))
            for (sup, _it), vals in prices.items():
                g = grouped.setdefault(sup or "(none)", {"supplier": sup, "receipts": 0, "qty": 0.0, "amount": 0.0})
                g["last_price"] = vals[-1]
                g["avg_price"] = round(sum(vals) / len(vals), 6) if vals else 0
            return done(list(grouped.values()))
        if report == "item_movement":
            grouped = {}
            for r in rows:
                g = grouped.setdefault(r.item, {"item": r.item, "item_name": r.item_name,
                                                "in_qty": 0.0, "out_qty": 0.0, "net": 0.0, "moves": 0})
                if flt(r.qty_change) > 0:
                    g["in_qty"] += flt(r.qty_change)
                else:
                    g["out_qty"] += -flt(r.qty_change)
                g["net"] += flt(r.qty_change)
                g["moves"] += 1
            return done(list(grouped.values()))
        if department:
            rows = [r for r in rows if r.department == department]
        if supplier:
            rows = [r for r in rows if r.supplier == supplier]
        return done(rows)
    if report == "pending_pos":
        return done(purchase_orders(property, page=1, page_length=100000)["rows"])
    if report == "goods_received":
        return done(goods_receipts(property, page=1, page_length=100000)["rows"])
    if report == "stock_transfers":
        return done(transfers(property, page=1, page_length=100000)["rows"])
    if report == "stock_returns":
        return done(returns_list(property, page=1, page_length=100000)["rows"])
    if report == "audit_variance":
        rows = []
        for c in frappe.get_all("Inventory Stock Count", filters={"property": property},
                                fields=["name", "location", "status"], limit_page_length=0):
            doc = frappe.get_doc("Inventory Stock Count", c.name)
            for r in doc.items:
                if r.counted_qty is not None and abs(flt(r.variance)) > 1e-9:
                    rows.append({"count": c.name, "location": c.location, "item": r.item,
                                 "expected_qty": r.expected_qty, "counted_qty": r.counted_qty,
                                 "variance": r.variance})
        return done(rows)
    if report == "asset_register":
        return done(assets(property, page=1, page_length=100000)["rows"])
    if report == "asset_assignments":
        return done(frappe.get_all("Inventory Asset Assignment", filters={"property": property},
                                   fields=["name", "asset", "assigned_department", "assigned_location",
                                           "assigned_room", "responsible_employee", "assigned_on",
                                           "released_on"], order_by="assigned_on desc",
                                   limit_page_length=0))
    if report == "asset_maintenance":
        return done(frappe.get_all("Inventory Asset Maintenance", filters={"property": property},
                                   fields=["name", "asset", "maintenance_date", "maintenance_type",
                                           "description", "cost", "done_by", "next_due_date"],
                                   order_by="maintenance_date desc", limit_page_length=0))
    if report == "reconciliation":
        return done([reconciliation(property)])
    frappe.throw(_("Unknown inventory report: {0}").format(report))


def reconciliation(property: str) -> dict:
    """Flag, never fix: ledger valuation vs the financial inventory-asset
    account, plus the open GRNI clearing balance and the expense totals."""
    stock_value = round(sum(flt(r.value) for r in
                            stock_list(property, page=1, page_length=100000)["rows"]), 2)
    events = frappe.get_all("Inventory Financial Event",
                            filters={"property": property, "status": "Posted"},
                            fields=["event_type", "amount"], limit_page_length=0)
    by_type: dict = {}
    for e in events:
        by_type[e.event_type] = by_type.get(e.event_type, 0.0) + flt(e.amount)
    # inventory-asset account movement from event lines
    net = flt(frappe.db.sql(  # nosemgrep: frappe-sql-parameterized-query -- values are parameters
        """select coalesce(sum(l.debit - l.credit),0) from `tabInventory Financial Event Line` l
           join `tabInventory Financial Event` e on e.name=l.parent
           where e.property=%s and e.status='Posted' and l.account_key='inventory_asset'""",
        (property,))[0][0])
    grni = flt(frappe.db.sql(  # nosemgrep: frappe-sql-parameterized-query -- values are parameters
        """select coalesce(sum(l.debit - l.credit),0) from `tabInventory Financial Event Line` l
           join `tabInventory Financial Event` e on e.name=l.parent
           where e.property=%s and e.status='Posted' and l.account_key='grni_clearing'""",
        (property,))[0][0])
    mismatches = []
    if abs(stock_value - net) > 0.01:
        mismatches.append(
            f"Stock value {stock_value:,.2f} differs from inventory-asset account {net:,.2f} "
            f"by {abs(stock_value - net):,.2f}. Under 'On purchase' books the account only "
            "moves when GL posting is on - see the expense policy setting.")
    return {"stock_value": stock_value, "inventory_account_net": round(net, 2),
            "grni_open": round(grni, 2), "policy": expense_policy(property),
            "events_by_type": {k: round(v, 2) for k, v in sorted(by_type.items())},
            "mismatches": mismatches}
