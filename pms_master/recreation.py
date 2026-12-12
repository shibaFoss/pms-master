"""Recreation desk (#632), day one: a gym (or pool, spa, …) for in-house
guests and for members.

In-house access posts to the guest folio when it is paid, or is recorded
as complimentary. A membership covers an external customer for a day,
week, month or year, with an optional visit limit. Walk-in cash is
recorded on the visit. It is an operational receipt, not a tax invoice
and not a room folio - registering a recreation customer does not create
a stay.

Then: per-facility plans, renewals and expiry; QR passes for members
and in-house guests; spa treatments booked with a therapist and a room,
and pool or court sessions, never double-booked; walk-in and membership
cash through the till with a printable receipt; the reports and a
membership ledger per customer.
"""

from __future__ import annotations

import hashlib
import hmac
from datetime import datetime, time, timedelta

import frappe
from frappe import _
from frappe.utils import add_days, add_months, cint, flt, get_datetime, get_system_timezone, getdate, now_datetime, nowdate, nowtime

from pms_master.authz import require_perm

CATEGORIES = ("Gym", "Pool", "Spa", "Sauna", "Steam", "Yoga", "Court", "Other")
ACCESS = ("Complimentary", "Paid", "Both")
PERIODS = ("Day", "Week", "Month", "Year")
BOOKING_MODES = ("Appointment", "Timed Session", "Walk-in Access", "Hybrid")


def _booking_mode(fac) -> str:
	"""How a facility is booked; blank (legacy rows) means Hybrid."""
	return (fac.get("booking_mode") if hasattr(fac, "get") else None) or "Hybrid"


def _weekdays(value) -> set[int]:
	"""Weekday numbers 0=Mon..6=Sun from a stored comma list."""
	days = set()
	for part in str(value or "").split(","):
		part = part.strip()
		if part.isdigit() and 0 <= int(part) <= 6:
			days.add(int(part))
	return days


def _operating_on(fac, day) -> bool:
	days = _weekdays(fac.get("operating_days") if hasattr(fac, "get") else None)
	return not days or getdate(day).weekday() in days
SPA_CHARGE = {"Spa", "Sauna", "Steam", "Yoga", "Pool"}
DESK = ("Front Desk", "Hotel Admin", "F&B Manager")


def _end(start, period: str):
	"""Last day the membership is valid, inclusive. A month bought on the
	15th runs through the 14th; when the anniversary day does not exist
	(31 Jan + a month) it runs through the last day of that month."""
	start = getdate(start)
	if period == "Day":
		return start
	if period == "Week":
		return add_days(start, 6)
	if period not in ("Month", "Year"):
		frappe.throw(_("Unknown membership period."))
	anniversary = getdate(add_months(start, 1 if period == "Month" else 12))
	return add_days(anniversary, -1) if anniversary.day == start.day else anniversary


def as_time(value) -> time | None:
	"""A Time field (timedelta from the database, time, or 'HH:MM[:SS]')."""
	if value in (None, ""):
		return None
	if isinstance(value, time):
		return value
	if isinstance(value, timedelta):
		secs = int(value.total_seconds()) % 86400
		return time(secs // 3600, (secs % 3600) // 60, secs % 60)
	parts = str(value).strip().split(":")
	try:
		# seconds may carry fractional digits (nowtime() -> "13:55:58.564549")
		secs = int(float(parts[2])) if len(parts) > 2 else 0
		return time(int(parts[0]), int(parts[1]), secs)
	except (ValueError, IndexError, OverflowError):
		return None


def within_hours(now: time, opens: time | None, closes: time | None) -> bool:
	"""Blank or equal hours: always open. Closing before opening crosses
	midnight (22:00-02:00)."""
	if now is None or opens is None or closes is None or opens == closes:
		return True
	if opens < closes:
		return opens <= now <= closes
	return now >= opens or now <= closes


def _open_now(doc) -> bool:
	return doc.status == "Open" and within_hours(
		_property_now(doc.property).time(), as_time(doc.opens), as_time(doc.closes))


def _inside(facility: str) -> int:
	return frappe.db.count("Recreation Visit", {"facility": facility, "status": "In"})


def _charge_type(category: str) -> str:
	return "Spa" if category in SPA_CHARGE else "Misc"


def plan_facilities(plan: str) -> list[str]:
	"""The facilities a plan opens; empty = every facility at the property."""
	one = frappe.db.get_value("Recreation Plan", plan, "facility")
	rows = frappe.get_all("Recreation Plan Facility", pluck="facility",
	                      filters={"parent": plan, "parenttype": "Recreation Plan"})
	return sorted({*rows, *([one] if one else [])})


def plan_treatments(plan: str) -> list[str]:
	"""Treatments a plan pays for with visits; empty = treatments are
	paid separately (facility-access plans)."""
	return sorted(frappe.get_all(
		"Recreation Plan Treatment", pluck="treatment",
		filters={"parent": plan, "parenttype": "Recreation Plan"}))


def _membership_treatments(membership: str, plan: str) -> list[str]:
	"""Eligible treatments for a membership: sale snapshot when present,
	else the plan's live list (legacy rows)."""
	if frappe.db.get_value("Recreation Membership", membership, "treatments_snapshot"):
		return sorted(frappe.get_all(
			"Recreation Plan Treatment", pluck="treatment",
			filters={"parent": membership, "parenttype": "Recreation Membership"}))
	return plan_treatments(plan)


def _membership_facilities(membership: str, plan: str) -> list[str]:
	"""Facilities a membership opens: the snapshot taken at sale when present,
	else the plan's live facilities (legacy rows before snapshots existed)."""
	if frappe.db.get_value("Recreation Membership", membership, "facilities_snapshot"):
		return sorted(frappe.get_all(
			"Recreation Plan Facility", pluck="facility",
			filters={"parent": membership, "parenttype": "Recreation Membership"}))
	return plan_facilities(plan)


def _membership_caps(membership_row, plan: str) -> tuple[int, int]:
	"""(daily, weekly) visit caps snapshotted at sale, else the plan's
	live caps (legacy rows, where both are 0 = no daily/weekly cap)."""
	if cint(membership_row.get("facilities_snapshot")):
		return (cint(membership_row.get("daily_limit")),
		        cint(membership_row.get("weekly_limit")))
	vals = frappe.db.get_value("Recreation Plan", plan,
	                           ["daily_limit", "weekly_limit"], as_dict=True) or {}
	return cint(vals.get("daily_limit")), cint(vals.get("weekly_limit"))


def _membership_limit(membership_row, plan: str) -> int:
	"""Visit limit for a membership: snapshot at sale when present, else the
	plan's live limit (legacy rows)."""
	if cint(membership_row.get("facilities_snapshot")):
		return cint(membership_row.get("visit_limit"))
	return cint(frappe.db.get_value("Recreation Plan", plan, "visit_limit"))


def _property_now(property: str):
	"""Current wall time at the property (its timezone, else the site's).
	Derived from now_datetime() so tests control it like every other
	recreation clock read."""
	from zoneinfo import ZoneInfo

	tz_name = frappe.db.get_value("Property", property, "timezone") or get_system_timezone()
	try:
		tz = ZoneInfo(tz_name)
	except Exception:
		tz = ZoneInfo(get_system_timezone())
	site_now = now_datetime().replace(tzinfo=ZoneInfo(get_system_timezone()))
	return site_now.astimezone(tz).replace(tzinfo=None)


def _property_today(property: str) -> str:
	return _property_now(property).date().isoformat()


def _recreation_tax_rate(property: str) -> float:
	"""The GST rate on recreation services for this property: its own
	services setting wins, then the country-pack services rate. All
	recreation categories share it, like laundry and taxi services."""
	from pms_master.localization import pack_for, services_tax_rate

	return float(services_tax_rate(pack_for(property), property))


def _tax_on(net: float, rate: float) -> float:
	return flt(flt(net) * rate / 100, 2)


def _covering(customer: str, facility, today: str, passes: int = 1,
              treatment: str | None = None):
	"""The membership this visit uses: a plan for this facility before an
	every-facility plan, then the one ending soonest (a day pass before a
	monthly). Exhausted visit limits don't cover."""
	rows = frappe.get_all(
		"Recreation Membership",
		filters={
			"customer": customer,
			"status": "Active",
			"paid": 1,
			"starts_on": ["<=", today],
			"ends_on": [">=", today],
		},
		fields=["name", "plan", "visits_used", "ends_on", "visit_limit", "facilities_snapshot",
		        "daily_limit", "weekly_limit", "frozen_until"])
	best = []
	for row in rows:
		if row.get("frozen_until") and today <= str(row.frozen_until)[:10]:
			continue
		plan = frappe.db.get_value(
			"Recreation Plan", row.plan, ["visit_limit", "property"], as_dict=True)
		if not plan or plan.property != facility.property:
			continue
		if treatment:
			# a treatment is covered only by a package listing it (at
			# this facility when the treatment names one)
			if treatment not in _membership_treatments(row.name, row.plan):
				continue
			tr_fac = frappe.db.get_value("Recreation Treatment", treatment, "facility")
			if tr_fac and tr_fac != facility.name:
				continue
		opens = _membership_facilities(row.name, row.plan)
		if opens and facility.name not in opens:
			continue
		limit = _membership_limit(row, row.plan)
		if limit and int(row.visits_used or 0) + passes > limit:
			continue
		daily_cap, weekly_cap = _membership_caps(row, row.plan)
		if daily_cap or weekly_cap:
			day = getdate(today)
			if daily_cap and frappe.db.count("Recreation Visit", {
					"membership": row.name,
					"started_at": ["between", [f"{day} 00:00:00", f"{day} 23:59:59"]]}) + passes > daily_cap:
				continue
			if weekly_cap:
				monday = day - timedelta(days=day.weekday())
				sunday = monday + timedelta(days=6)
				if frappe.db.count("Recreation Visit", {
						"membership": row.name,
						"started_at": ["between", [f"{monday} 00:00:00", f"{sunday} 23:59:59"]]}) + passes > weekly_cap:
					continue
		best.append((0 if opens else 1, str(row.ends_on), row.name, row))
	return min(best)[3] if best else None


@frappe.whitelist()
@require_perm("Property", "pms_recreation_desk")
def desk(property: str) -> dict:
	"""Facilities, who is inside, plans and customers for the desk."""
	facilities = frappe.get_all(
		"Recreation Facility", filters={"property": property},
		fields=["name", "facility_name", "category", "capacity", "access",
		        "price", "status", "opens", "closes", "slot_minutes",
		        "booking_mode", "operating_days", "description"],
		order_by="facility_name asc")
	for row in facilities:
		row["inside"] = _inside(row.name)
		row["open_now"] = _open_now(row)
		row["opens"] = str(as_time(row.opens) or "") or None
		row["closes"] = str(as_time(row.closes) or "") or None
	visits = frappe.get_all(
		"Recreation Visit",
		filters={"property": property, "status": "In"},
		fields=["name", "facility", "facility_name", "who", "started_at",
		        "payment_mode", "amount", "reservation", "customer", "membership"],
		order_by="started_at asc")
	property_today = _property_today(property)
	for v in visits:
		v["stale"] = str(v.started_at)[:10] < property_today
	plans = frappe.get_all(
		"Recreation Plan", filters={"property": property},
		fields=["name", "plan_name", "facility", "period", "price", "visit_limit", "disabled"],
		order_by="plan_name asc")
	for row in plans:
		row["facilities"] = plan_facilities(row.name)
		row["treatments"] = plan_treatments(row.name)
	customers = frappe.get_all(
		"Recreation Customer", filters={"property": property},
		fields=["name", "full_name", "phone", "creation",
		        "id_type", "id_number", "nationality"],
		order_by="modified desc", limit=1000)
	memberships = [
		{**m, "starts_on": str(m.starts_on), "ends_on": str(m.ends_on),
		 "facilities": _membership_facilities(m.name, m.plan),
		 "treatments": _membership_treatments(m.name, m.plan)}
		for m in frappe.get_all(
			"Recreation Membership", filters={"property": property},
			fields=["name", "customer", "plan", "plan_name", "starts_on", "ends_on",
			        "visits_used", "status", "paid", "amount", "visit_limit",
			        "facilities_snapshot", "frozen_until", "refunded", "tax_amount",
			        "daily_limit", "weekly_limit"],
			order_by="ends_on desc")
	]
	stay_rows = frappe.get_all(
		"Reservation", filters={"property": property, "status": "Checked In"},
		fields=["name", "guest_name", "guest", "room", "check_in_date",
		        "check_out_date", "adults", "children"],
		order_by="guest_name asc", limit_page_length=500)
	phones = {}
	if any(s.guest for s in stay_rows):
		phones = {g.name: g.phone for g in frappe.get_all(
			"Guest", filters={"name": ["in", [s.guest for s in stay_rows if s.guest]]},
			fields=["name", "phone"])}
	room_numbers = {r.name: r.room_number for r in frappe.get_all(
		"Room", filters={"name": ["in", [s.room for s in stay_rows if s.room]]},
		fields=["name", "room_number"])} if any(s.room for s in stay_rows) else {}
	stays = [{**s, "phone": phones.get(s.guest),
	          "room": room_numbers.get(s.room) or s.room,
	          "check_in_date": str(s.check_in_date),
	          "check_out_date": str(s.check_out_date)} for s in stay_rows]
	return {"facilities": facilities, "visits": visits, "plans": plans,
	        "customers": customers, "memberships": memberships, "stays": stays,
	        "services_gst_rate": _recreation_tax_rate(property)}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_facility", scope={"name": "Recreation Facility"})
def save_facility(property: str, facility_name: str, category: str = "Gym",
                  capacity: int = 1, access: str = "Both", price: float = 0,
                  status: str = "Open", opens: str | None = None,
                  closes: str | None = None, slot_minutes: int | None = None,
                  name: str | None = None, booking_mode: str | None = None,
                  description: str | None = None,
                  operating_days=None) -> dict:
	payload = {
		"property": property,
		"facility_name": (facility_name or "").strip(),
		"category": category if category in CATEGORIES else "Gym",
		"capacity": max(1, cint(capacity)),
		"access": access if access in ACCESS else "Both",
		"price": max(0, flt(price)),
		"status": status if status in ("Open", "Maintenance") else "Open",
		"opens": opens or None,
		"closes": closes or None,
	}
	# the desk sends session minutes for pool/court/yoga slots; omitted
	# leaves an existing facility's setting alone on update
	if slot_minutes is not None:
		payload["slot_minutes"] = max(0, cint(slot_minutes))
	if booking_mode is not None:
		if booking_mode and booking_mode not in BOOKING_MODES:
			frappe.throw(_("Unknown booking mode."))
		payload["booking_mode"] = booking_mode or None
	if description is not None:
		payload["description"] = (description or "").strip() or None
	if operating_days is not None:
		if isinstance(operating_days, str):
			days = sorted(_weekdays(operating_days))
		else:
			days = sorted({cint(d) for d in operating_days if 0 <= cint(d) <= 6})
		payload["operating_days"] = ",".join(str(d) for d in days) or None
	same_name = frappe.db.get_value(
		"Recreation Facility",
		{"property": property, "facility_name": payload["facility_name"]}, "name")
	if same_name and same_name != name:
		frappe.throw(_("A facility with this name already exists for this property."))
	if name and frappe.db.exists("Recreation Facility", name):
		doc = frappe.get_doc("Recreation Facility", name)
		if doc.property != property:
			frappe.throw(_("That facility belongs to another property."), frappe.PermissionError)
		doc.update(payload)
		doc.save()
	else:
		doc = frappe.get_doc({"doctype": "Recreation Facility", **payload})
		doc.insert()
	return {"name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_plan", scope={"name": "Recreation Plan", "facility": "Recreation Facility"})
def save_plan(property: str, plan_name: str, period: str = "Month",
              price: float = 0, visit_limit: int = 0,
              facility: str | None = None, name: str | None = None,
              facilities=None, disabled: int | None = None,
              treatments=None, treatment_discount_percent=None,
              daily_limit=None, weekly_limit=None) -> dict:
	"""`facilities` (a list) is the access the plan gives: those facilities
	only. Leave it and `facility` blank for every facility.
	`treatments` (a list) is the treatments visits pay for instead of
	cash; blank means treatments are always paid separately."""
	if period not in PERIODS:
		frappe.throw(_("Unknown membership period."))
	if isinstance(facilities, str):
		facilities = frappe.parse_json(facilities or "[]")
	picked = sorted({*(facilities or []), *([facility] if facility else [])})
	for f in picked:
		if frappe.db.get_value("Recreation Facility", f, "property") != property:
			frappe.throw(_("That facility belongs to another property."))
	payload = {
		"property": property,
		"plan_name": (plan_name or "").strip(),
		"period": period,
		"price": max(0, flt(price)),
		"visit_limit": max(0, cint(visit_limit)),
		"facility": None,
		"facilities": [{"facility": f} for f in picked],
	}
	if treatments is not None:
		if isinstance(treatments, str):
			treatments = frappe.parse_json(treatments or "[]")
		treat_picked = sorted(set(treatments or []))
		for tr in treat_picked:
			if frappe.db.get_value("Recreation Treatment", tr, "property") != property:
				frappe.throw(_("That treatment belongs to another property."))
		payload["treatments"] = [{"treatment": tr} for tr in treat_picked]
	if disabled is not None:
		payload["disabled"] = cint(disabled)
	if treatment_discount_percent is not None:
		payload["treatment_discount_percent"] = max(
			0.0, min(100.0, flt(treatment_discount_percent)))
	if daily_limit is not None:
		payload["daily_limit"] = max(0, cint(daily_limit))
	if weekly_limit is not None:
		payload["weekly_limit"] = max(0, cint(weekly_limit))
	same_name = frappe.db.get_value(
		"Recreation Plan",
		{"property": property, "plan_name": payload["plan_name"]}, "name")
	if same_name and same_name != name:
		frappe.throw(_("A plan with this name already exists for this property."))
	if name and frappe.db.exists("Recreation Plan", name):
		doc = frappe.get_doc("Recreation Plan", name)
		if doc.property != property:
			frappe.throw(_("That plan belongs to another property."), frappe.PermissionError)
		doc.update(payload)
		doc.save()
	else:
		doc = frappe.get_doc({"doctype": "Recreation Plan", **payload})
		doc.insert()
	return {"name": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_register_customer")
def register_customer(property: str, full_name: str, phone: str | None = None,
                      name: str | None = None, id_type: str | None = None,
                      id_number: str | None = None,
                      nationality: str | None = None) -> dict:
	"""An external customer. This is not a hotel guest and not a stay.

	Phone is required and unique per property: names repeat, so the
	number is how staff tell similar customers apart. Pass `name` to
	edit an existing customer instead of registering a new one.

	ID verification mirrors a room booking's walk-in guest: the type
	must be one the property's country pack accepts, a number without
	a type is refused, and the pack's storage rule applies (India
	keeps only an Aadhaar's last 4 digits)."""
	cust_name = (full_name or "").strip()
	if not cust_name:
		frappe.throw(_("The customer's name is required."))
	number = (phone or "").strip()
	if not number:
		frappe.throw(_("A phone number is required for every customer, so people with similar names can be told apart."))
	id_type_clean = (id_type or "").strip() or None
	id_number_clean = (id_number or "").strip() or None
	if id_number_clean and not id_type_clean:
		frappe.throw(_("Pick the ID type too."))
	if id_type_clean:
		from pms_master.localization import pack_for, store_id_number, validate_id_type
		validate_id_type(property, id_type_clean)
		stored = store_id_number(pack_for(property), id_type_clean, id_number_clean)
		if stored is not None:
			id_number_clean = stored
	nationality_clean = (nationality or "").strip() or None
	dup = frappe.db.get_value(
		"Recreation Customer", {"property": property, "phone": number}, "name")
	if dup and dup != name:
		frappe.throw(_("A customer with this phone number already exists at this property."))
	if name and frappe.db.exists("Recreation Customer", name):
		doc = frappe.get_doc("Recreation Customer", name)
		if doc.property != property:
			frappe.throw(_("That customer belongs to another property."), frappe.PermissionError)
		doc.full_name = cust_name
		doc.phone = number
		doc.id_type = id_type_clean
		doc.id_number = id_number_clean
		doc.nationality = nationality_clean
		doc.save()
		return {"name": doc.name, "full_name": doc.full_name, "phone": doc.phone,
		        "id_type": doc.id_type, "id_number": doc.id_number,
		        "nationality": doc.nationality}
	doc = frappe.get_doc({
		"doctype": "Recreation Customer",
		"property": property,
		"full_name": cust_name,
		"phone": number,
		"id_type": id_type_clean,
		"id_number": id_number_clean,
		"nationality": nationality_clean,
	}).insert()
	return {"name": doc.name, "full_name": doc.full_name, "phone": doc.phone,
	        "id_type": doc.id_type, "id_number": doc.id_number,
	        "nationality": doc.nationality}


def _take(property: str, amount: float, mode: str, reference: str,
          card_network: str | None = None, card_last4: str | None = None) -> None:
	"""Money the desk takes goes in the cashier's till, like any other
	payment, where the property uses tills. It is an operational receipt
	(receipt()), not a room folio and not a tax invoice."""
	if flt(amount) <= 0:
		return
	from pms_master.card_network import clean as clean_card
	from pms_master.cashier import record_cashier_txn, tills_required
	card_network, card_last4 = clean_card(mode, card_network, card_last4)
	if tills_required(property):
		record_cashier_txn(property, "Payment", mode or "Cash", flt(amount),
		                   reference=reference[:140], card_network=card_network,
		                   card_last4=card_last4)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"customer": "Recreation Customer", "plan": "Recreation Plan"})
def sell_membership(customer: str, plan: str, starts_on: str | None = None,
                    paid: int = 1, mode: str = "Cash",
                    payment_reference: str | None = None,
                    card_network: str | None = None,
                    card_last4: str | None = None) -> dict:
	return _sell(customer, plan, starts_on, paid, mode,
	             payment_reference=payment_reference,
	             card_network=card_network, card_last4=card_last4)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_renew_membership", scope={"membership": "Recreation Membership"})
def renew_membership(membership: str, paid: int = 1, mode: str = "Cash",
                     payment_reference: str | None = None,
                     card_network: str | None = None,
                     card_last4: str | None = None) -> dict:
	"""The same plan again, from the day after this one ends (or today,
	when it has already lapsed)."""
	old = frappe.get_doc("Recreation Membership", membership)
	if old.status == "Cancelled":
		frappe.throw(_("A cancelled membership can't be renewed. Sell a new one."))
	start = max(getdate(add_days(old.ends_on, 1)), getdate(nowdate()))
	return _sell(old.customer, old.plan, str(start), paid, mode,
	             renewed_from=old.name, payment_reference=payment_reference,
	             card_network=card_network, card_last4=card_last4)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership"})
def cancel_membership(membership: str) -> dict:
	"""Cancel an active membership. Its visits and payments stay in the
	history; the pass simply stops covering entry from now on."""
	doc = frappe.get_doc("Recreation Membership", membership)
	if doc.status == "Cancelled":
		frappe.throw(_("This membership is already cancelled."))
	if doc.status == "Expired":
		frappe.throw(_("This membership has already expired."))
	doc.status = "Cancelled"
	doc.cancelled_on = _property_now(doc.property)
	doc.save()
	return {"name": doc.name, "status": doc.status}


LONG_PERIODS = ("Week", "Month", "Year")


def _blocking_membership(customer, plan_doc, start, end):
	"""An existing membership that stops this sale: same customer, paid and
	Active, dates overlap, a facility in common, and either it still covers
	(visits left) or both packs are long (Week/Month/Year) - an exhausted
	long pack blocks another long pack until it is cancelled, but never a
	day top-up. Returns (membership, "covering" | "exhausted") or None."""
	new_facs = set(plan_facilities(plan_doc.name))
	for other in frappe.get_all(
			"Recreation Membership",
			filters={"customer": customer, "status": "Active", "paid": 1},
			fields=["name", "plan", "plan_name", "starts_on", "ends_on", "visits_used",
			        "visit_limit", "facilities_snapshot", "frozen_until"]):
		cand_start, cand_end = getdate(other.starts_on), getdate(other.ends_on)
		segments = [(cand_start, cand_end)]
		if other.get("frozen_until") and getdate(other.frozen_until) >= cand_start:
			frozen_end = min(cand_end, getdate(other.frozen_until))
			segments = [(s, e) for s, e in [
				(cand_start, frozen_end),
				(getdate(other.frozen_until) + timedelta(days=1), cand_end)] if s <= e]
		if not any(s <= end and e >= start for s, e in segments):
			continue
		cand = frappe.db.get_value("Recreation Plan", other.plan,
		                           ["period", "visit_limit", "property"], as_dict=True)
		if not cand or cand.property != plan_doc.property:
			continue
		cand_facs = set(_membership_facilities(other.name, other.plan))
		if new_facs and cand_facs and not (new_facs & cand_facs):
			continue
		limit = _membership_limit(other, other.plan)
		exhausted = limit and cint(other.visits_used) >= limit
		if not exhausted:
			return other, "covering"
		if cand.period in LONG_PERIODS and plan_doc.period in LONG_PERIODS:
			return other, "exhausted"
	return None



@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership"})
def suspend_membership(membership: str) -> dict:
	"""Put an active membership on hold indefinitely (distinct from a
	freeze): it stops covering entry and blocking new sales until resumed."""
	doc = frappe.get_doc("Recreation Membership", membership, for_update=True)
	if doc.status != "Active":
		frappe.throw(_("Only an active membership can be suspended."))
	doc.status = "Suspended"
	doc.save()
	return {"name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership"})
def resume_membership(membership: str) -> dict:
	doc = frappe.get_doc("Recreation Membership", membership, for_update=True)
	if doc.status != "Suspended":
		frappe.throw(_("Only a suspended membership can be resumed."))
	doc.status = "Active"
	doc.save()
	return {"name": doc.name, "status": doc.status}

@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership"})
def refund_membership(membership: str, mode: str = "Cash",
                      payment_reference: str | None = None,
                      card_network: str | None = None,
                      card_last4: str | None = None) -> dict:
	"""Refund a paid membership in full (net + tax taken at sale) through
	the till and stop it covering entry. The reversal lands in the refund
	period's reports, not the sale period's. Cancelling alone keeps the
	money; refunding is the explicit give-back path."""
	doc = frappe.get_doc("Recreation Membership", membership, for_update=True)
	if not cint(doc.paid):
		frappe.throw(_("This membership is not paid yet."))
	if cint(doc.get("refunded")):
		frappe.throw(_("This membership was already refunded."))
	from pms_master.card_network import clean as clean_card
	network, last4 = clean_card(mode or "Cash", card_network, card_last4)
	gross = round(flt(doc.amount) + flt(doc.tax_amount), 2)
	doc.refunded = 1
	doc.refunded_on = _property_now(doc.property)
	if doc.status == "Active":
		doc.status = "Cancelled"
	if not doc.get("cancelled_on"):
		doc.cancelled_on = doc.refunded_on
	doc.save()
	if gross:
		from pms_master.cashier import record_cashier_txn, tills_required
		if tills_required(doc.property):
			ref = f"Membership refund {doc.name}"
			if payment_reference:
				ref = f"{ref} · {payment_reference.strip()}"[:140]
			record_cashier_txn(doc.property, "Refund", mode or "Cash", -gross,
			                   reference=ref, card_network=network, card_last4=last4)
	return {"name": doc.name, "refunded_amount": gross,
	        "tax_amount": flt(doc.tax_amount), "receipt": doc.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership"})
def freeze_membership(membership: str, until: str) -> dict:
	"""Pause an active membership until a date. The end date extends by
	the frozen days so no validity is lost; entry is refused while frozen."""
	doc = frappe.get_doc("Recreation Membership", membership, for_update=True)
	if doc.status != "Active":
		frappe.throw(_("Only an active membership can be frozen."))
	today = getdate(_property_today(doc.property))
	until_d = getdate(until)
	if until_d <= today:
		frappe.throw(_("Choose a future date to freeze until."))
	if doc.get("frozen_until") and getdate(doc.frozen_until) >= today:
		frappe.throw(_("This membership is already frozen until {0}.").format(doc.frozen_until))
	doc.frozen_until = until_d
	doc.ends_on = getdate(doc.ends_on) + timedelta(days=(until_d - today).days + 1)
	doc.save()
	return {"name": doc.name, "frozen_until": str(until_d), "ends_on": str(doc.ends_on)}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership"})
def unfreeze_membership(membership: str) -> dict:
	"""End a freeze early: the remaining frozen days come back off the
	end date. Entry works again from today."""
	doc = frappe.get_doc("Recreation Membership", membership, for_update=True)
	today = getdate(_property_today(doc.property))
	if not doc.get("frozen_until") or getdate(doc.frozen_until) < today:
		frappe.throw(_("This membership is not frozen."))
	remaining = (getdate(doc.frozen_until) - today).days + 1
	doc.ends_on = getdate(doc.ends_on) - timedelta(days=remaining)
	doc.frozen_until = None
	doc.save()
	return {"name": doc.name, "ends_on": str(doc.ends_on)}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership",
                                                        "customer": "Recreation Customer"})
def transfer_membership(membership: str, customer: str) -> dict:
	"""Hand an active membership to another customer at the same property.
	Usage history stays with the original customer; the new holder starts
	with the visits already used carried over on the membership record,
	reset here so counters stay honest for the new holder."""
	doc = frappe.get_doc("Recreation Membership", membership, for_update=True)
	if doc.status == "Cancelled":
		frappe.throw(_("A cancelled membership can't be transferred."))
	new_cust = frappe.get_doc("Recreation Customer", customer)
	if new_cust.property != doc.property:
		frappe.throw(_("That customer belongs to another property."), frappe.PermissionError)
	doc.customer = customer
	doc.customer_name = new_cust.full_name
	doc.visits_used = 0
	doc.save()
	return {"name": doc.name, "customer": customer, "customer_name": new_cust.full_name}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership",
                                                        "plan": "Recreation Plan"})
def upgrade_membership(membership: str, new_plan: str, mode: str = "Cash",
                       payment_reference: str | None = None,
                       card_network: str | None = None,
                       card_last4: str | None = None) -> dict:
	"""Move an active membership onto a different plan today: credit for the
	unused remainder of the old pack (net, pro-rata by days) comes off the
	new plan's price, tax applies to the amount due, and the old pack is
	cancelled. One transaction - a refused entry-side check rolls both back."""
	frappe.db.savepoint("recreation_upgrade")
	try:
		old = frappe.get_doc("Recreation Membership", membership, for_update=True)
		if old.status != "Active":
			frappe.throw(_("Only an active membership can be upgraded."))
		new_doc = frappe.get_doc("Recreation Plan", new_plan)
		if cint(new_doc.get("disabled")):
			frappe.throw(_("That plan is not available."))
		if new_plan == old.plan:
			frappe.throw(_("This customer is already on this plan. Use Renew instead."))
		today = getdate(_property_today(old.property))
		if not (getdate(old.starts_on) <= today <= getdate(old.ends_on)):
			frappe.throw(_("Only a membership in date today can be upgraded."))
		total_days = (getdate(old.ends_on) - getdate(old.starts_on)).days + 1
		remaining = (getdate(old.ends_on) - today).days + 1
		credit = round(flt(old.amount) * remaining / total_days, 2) if total_days else 0.0
		due_net = max(flt(new_doc.price) - credit, 0.0)
		old.status = "Cancelled"
		old.cancelled_on = _property_now(old.property)
		old.save()
		sold = _sell(old.customer, new_plan, str(today), 1, mode,
		             renewed_from=old.name, payment_reference=payment_reference,
		             card_network=card_network, card_last4=card_last4,
		             amount_override=due_net)
	except Exception:
		frappe.db.rollback(save_point="recreation_upgrade")
		raise
	frappe.db.release_savepoint("recreation_upgrade")
	return {**sold, "credit_amount": credit, "due_amount": due_net,
	        "previous_membership": old.name}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"membership": "Recreation Membership",
                                                        "plan": "Recreation Plan"})
def upgrade_membership(membership: str, new_plan: str, mode: str = "Cash",
                       payment_reference: str | None = None,
                       card_network: str | None = None,
                       card_last4: str | None = None) -> dict:
	"""Move an active membership onto a different plan today: credit for the
	unused remainder of the old pack (net, pro-rata by days) comes off the
	new plan's price, tax applies to the amount due, and the old pack is
	cancelled. One transaction - a refused sale rolls the cancellation back."""
	frappe.db.savepoint("recreation_upgrade")
	try:
		old = frappe.get_doc("Recreation Membership", membership, for_update=True)
		if old.status != "Active":
			frappe.throw(_("Only an active membership can be upgraded."))
		new_doc = frappe.get_doc("Recreation Plan", new_plan)
		if cint(new_doc.get("disabled")):
			frappe.throw(_("That plan is not available."))
		if new_plan == old.plan:
			frappe.throw(_("This customer is already on this plan. Use Renew instead."))
		today = getdate(_property_today(old.property))
		if not (getdate(old.starts_on) <= today <= getdate(old.ends_on)):
			frappe.throw(_("Only a membership in date today can be upgraded."))
		total_days = (getdate(old.ends_on) - getdate(old.starts_on)).days + 1
		remaining = (getdate(old.ends_on) - today).days + 1
		credit = round(flt(old.amount) * remaining / total_days, 2) if total_days else 0.0
		due_net = max(flt(new_doc.price) - credit, 0.0)
		old.status = "Cancelled"
		old.cancelled_on = _property_now(old.property)
		old.save()
		sold = _sell(old.customer, new_plan, str(today), 1, mode,
		             renewed_from=old.name, payment_reference=payment_reference,
		             card_network=card_network, card_last4=card_last4,
		             amount_override=due_net)
	except Exception:
		frappe.db.rollback(save_point="recreation_upgrade")
		raise
	frappe.db.release_savepoint("recreation_upgrade")
	return {**sold, "credit_amount": credit, "due_amount": due_net,
	        "previous_membership": old.name}


def _sell(customer, plan, starts_on, paid, mode, renewed_from=None,
          payment_reference=None, card_network=None, card_last4=None,
          amount_override=None) -> dict:
	plan_doc = frappe.get_doc("Recreation Plan", plan)
	if cint(plan_doc.get("disabled")):
		frappe.throw(_("That plan is not available."))
	cust = frappe.get_doc("Recreation Customer", customer)
	if cust.property != plan_doc.property:
		frappe.throw(_("That customer is not at this property."))
	# serialize concurrent sales to the same customer so the overlap
	# check below cannot be raced by two desks
	frappe.db.get_value("Recreation Customer", customer, "name", for_update=True)
	start = getdate(starts_on or nowdate())
	if start < getdate(_property_today(plan_doc.property)):
		frappe.throw(_("Memberships cannot start in the past."))
	end = _end(start, plan_doc.period)
	blocking = _blocking_membership(customer, plan_doc, start, end)
	if blocking:
		other, reason = blocking
		if reason == "exhausted":
			frappe.throw(_("This customer's {0} membership has no visits left. Cancel it (no refund) before selling another long pack for this service.").format(
				other.plan_name))
		frappe.throw(_("This customer already has an active {0} membership until {1}.").format(
			other.plan_name, other.ends_on))
	network = last4 = None
	tax_amount = 0.0
	sale_price = flt(amount_override) if amount_override is not None else flt(plan_doc.price)
	if cint(paid):
		# validate card details before anything is recorded
		from pms_master.card_network import clean as clean_card
		network, last4 = clean_card(mode or "Cash", card_network, card_last4)
		tax_amount = _tax_on(sale_price, _recreation_tax_rate(plan_doc.property))
	doc = frappe.get_doc({
		"doctype": "Recreation Membership",
		"property": plan_doc.property,
		"customer": customer,
		"customer_name": cust.full_name,
		"plan": plan,
		"plan_name": plan_doc.plan_name,
		"starts_on": start,
		"ends_on": end,
		"status": "Active",
		"visits_used": 0,
		"amount": sale_price,
		"paid": 1 if cint(paid) else 0,
		"payment_mode": (mode or "Cash") if cint(paid) else None,
		"renewed_from": renewed_from,
		"visit_limit": cint(plan_doc.visit_limit),
		"daily_limit": cint(plan_doc.get("daily_limit")),
		"weekly_limit": cint(plan_doc.get("weekly_limit")),
		"facilities": [{"facility": f} for f in plan_facilities(plan)],
		"facilities_snapshot": 1,
		"treatments": [{"treatment": tr} for tr in plan_treatments(plan)],
		"treatments_snapshot": 1,
		"tax_amount": tax_amount,
	}).insert()
	if doc.paid:
		ref = f"Membership {doc.name}"
		if payment_reference:
			ref = f"{ref} · {payment_reference.strip()}"[:140]
		_take(doc.property, flt(doc.amount) + tax_amount, doc.payment_mode, ref,
		      card_network=network, card_last4=last4)
	return {"name": doc.name, "starts_on": str(doc.starts_on),
	        "ends_on": str(doc.ends_on), "amount": doc.amount,
	        "tax_amount": tax_amount,
	        "gross_amount": round(flt(doc.amount) + tax_amount, 2),
	        "receipt": doc.name}


def expire_memberships() -> int:
	"""Daily: memberships past their last day are Expired."""
	names = frappe.get_all("Recreation Membership", pluck="name",
	                       filters={"status": "Active", "ends_on": ["<", nowdate()]})
	for name in names:
		frappe.db.set_value("Recreation Membership", name, "status", "Expired",
		                    update_modified=False)
	return len(names)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_check_in", scope={"facility": "Recreation Facility", "customer": "Recreation Customer"})
def check_in(facility: str, reservation: str | None = None,
             customer: str | None = None, complimentary: int = 0,
             mode: str = "Cash", collect: int = 0, collect_amount: float | None = None,
             card_network: str | None = None, card_last4: str | None = None,
             payment_reference: str | None = None, passes: int = 1) -> dict:
	"""One person into a facility. In-house guests are a reservation that
	is checked in. External customers are a recreation customer, usually
	on a membership. Capacity and hours are enforced. A walk-in pays by
	`mode` (Cash by default) into the till. A guest normally charges the
	folio; with collect=1 the desk takes the money now instead (Cash,
	Card or UPI, card slip details recorded like any other payment)."""
	return _enter(facility, reservation, customer, complimentary, mode,
	              collect=collect, collect_amount=collect_amount,
	              card_network=card_network,
	              card_last4=card_last4, payment_reference=payment_reference,
	              passes=passes)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_check_in", scope={"facility": "Recreation Facility", "customer": "Recreation Customer"})
def check_in_party(facility: str, passes: int = 1, reservation: str | None = None,
                   customer: str | None = None, complimentary: int = 0,
                   mode: str = "Cash", collect: int = 0, collect_amount: float | None = None,
                   card_network: str | None = None, card_last4: str | None = None,
                   payment_reference: str | None = None) -> dict:
	"""Check in a whole party in one step: `passes` people, one visit row
	each, but one folio line / one till take for the money. All-or-nothing:
	facility capacity, the guest party size and membership visit limits
	are checked for the whole batch before anything is recorded."""
	if cint(passes) < 1:
		frappe.throw(_("Say how many people are coming in."))
	return _enter(facility, reservation, customer, complimentary, mode,
	              collect=collect, collect_amount=collect_amount,
	              card_network=card_network,
	              card_last4=card_last4, payment_reference=payment_reference,
	              passes=cint(passes))


def _enter(facility, reservation=None, customer=None, complimentary=0,
           mode="Cash", booking=None, collect=0, collect_amount=None,
           card_network=None, card_last4=None, payment_reference=None,
           passes=1) -> dict:
	fac = frappe.get_doc("Recreation Facility", facility)
	frappe.db.get_value("Recreation Facility", fac.name, "name", for_update=True)
	passes = max(cint(passes), 1)
	price = flt(booking.price) if booking else flt(fac.price)
	treatment = booking.treatment if booking else None
	pay_by = mode or "Cash"
	if not _open_now(fac):
		frappe.throw(_("{0} is not open.").format(fac.facility_name))
	if _inside(fac.name) + passes > int(fac.capacity or 1):
		frappe.throw(_("{0} is at capacity ({1}).").format(fac.facility_name, fac.capacity))
	if bool(reservation) == bool(customer):
		frappe.throw(_("Say who is coming in: a checked-in guest or an external customer."))
	today = _property_today(fac.property)
	if not _operating_on(fac, getdate(today)):
		frappe.throw(_("{0} is closed on that day.").format(fac.facility_name))
	if not booking and _booking_mode(fac) == "Appointment":
		frappe.throw(_("{0} takes appointments only. Book an appointment first.").format(fac.facility_name))
	who = ""
	guest = None
	membership = None
	covered = None
	mode = "Complimentary"
	amount = 0.0
	collected_net = 0.0
	tax_total = 0.0
	if reservation:
		res = frappe.db.get_value(
			"Reservation", reservation,
			["status", "property", "guest", "guest_name", "adults", "children"], as_dict=True)
		if not res or res.property != fac.property or res.status != "Checked In":
			frappe.throw(_("That guest is not checked in at this property."))
		guest = res.guest
		who = res.guest_name or _("Guest")
		covered = None
	else:
		cust = frappe.db.get_value(
			"Recreation Customer", customer, ["property", "full_name"], as_dict=True)
		if not cust or cust.property != fac.property:
			frappe.throw(_("That customer is not at this property."))
		who = cust.full_name
		# a membership opens the facility; a treatment is paid for
		covered = _covering(customer, fac, today, passes, treatment=treatment)
	# one person, one active visit: already inside anywhere (gym, pool,
	# spa) must check out first - desk, pass scan and arrival alike.
	# Guests may bring their whole party: up to the booking's party size
	# may be inside at once, in total and including this batch.
	already_at = None
	if customer:
		frappe.db.get_value("Recreation Customer", customer, "name", for_update=True)
		already_at = frappe.db.get_value(
			"Recreation Visit", {"customer": customer, "status": "In"}, "facility_name")
	elif reservation:
		if guest:
			frappe.db.get_value("Guest", guest, "name", for_update=True)
		party = max(cint(res.adults) + cint(res.children), 1) if res else 1
		if passes > party:
			frappe.throw(_("This booking is for {0} people.").format(party))
		inside_rows = frappe.get_all(
			"Recreation Visit", filters={"reservation": reservation, "status": "In"},
			fields=["facility_name"], limit_page_length=0)
		if len(inside_rows) + passes > party:
			already_at = inside_rows[0].facility_name
	if already_at:
		frappe.throw(_("{0} is already inside {1}. Check them out first.").format(who, already_at))
	total_net = price * passes
	rate = _recreation_tax_rate(fac.property)
	if booking and cint(booking.get("paid")) and not cint(booking.get("refunded")):
		# taken at booking time (folio posted or cash collected then);
		# arrival just checks in - no second charge. The visit keeps the
		# booking's net+tax split so the member ledger still balances.
		mode = "Complimentary" if booking.get("payment_mode") == "Complimentary" else "Prepaid"
		amount = price
		collected_net = flt(booking.get("collected_amount")) or total_net
		tax_total = flt(booking.get("tax_amount")) if passes == 1 else _tax_on(total_net, rate)
	elif covered:
		membership = covered.name
		mode = "Membership"
	elif reservation and fac.access == "Paid" and cint(complimentary):
		frappe.throw(_("{0} is paid access. Complimentary is not available.").format(fac.facility_name))
	elif (fac.access == "Complimentary" and not treatment) or price == 0 or (
		reservation and cint(complimentary) and fac.access == "Both"
		and (not treatment or cint(frappe.db.get_value(
			"Recreation Treatment", treatment, "guest_complimentary")))
	):
		mode = "Complimentary"
	elif reservation and cint(collect):
		# the guest pays at the desk now; collect_amount (if sent) is the
		# GROSS cash received now - its net part comes off the price and
		# the remaining net still goes on the folio below
		mode = "Cash"
		amount = price
		total_gross = round(total_net + _tax_on(total_net, rate), 2)
		if collect_amount is not None:
			gross_collected = flt(collect_amount)
			if gross_collected <= 0 or gross_collected > total_gross:
				frappe.throw(_("Collect between {0} and {1} for this visit.").format(0, total_gross))
			collected_net = round(gross_collected / (1 + rate / 100), 2) if rate else gross_collected
			tax_total = round(gross_collected - collected_net, 2)
		else:
			collected_net = total_net
			tax_total = _tax_on(total_net, rate)
	elif reservation:
		mode = "Folio"
		amount = price
	else:
		mode = "Cash"
		amount = price
		collected_net = total_net
		tax_total = _tax_on(total_net, rate)
	network = last4 = None
	if mode == "Cash" and amount:
		# validate card details before anything is recorded
		from pms_master.card_network import clean as clean_card
		network, last4 = clean_card(pay_by, card_network, card_last4)
	if mode == "Cash" and not collected_net:
		collected_net = total_net
		tax_total = _tax_on(total_net, rate)
	# split the money totals across the passes' visit rows (last row
	# absorbs rounding so the rows always add up to the totals)
	def _split(total):
		per = round(total / passes, 2)
		return [per] * (passes - 1) + [round(total - per * (passes - 1), 2)]

	collected_parts = _split(collected_net) if mode in ("Cash", "Prepaid") else [0.0] * passes
	tax_parts = _split(tax_total) if mode in ("Cash", "Prepaid") else [0.0] * passes
	visits = []
	for i in range(passes):
		visit = frappe.get_doc({
			"doctype": "Recreation Visit",
			"property": fac.property,
			"facility": fac.name,
			"facility_name": fac.facility_name,
			"reservation": reservation,
			"guest": guest,
			"customer": customer,
			"membership": membership,
			"who": who,
			"status": "In",
			"started_at": now_datetime(),
			"payment_mode": mode,
			"amount": amount,
			"collected_amount": collected_parts[i],
			"tax_amount": tax_parts[i],
			"booking": booking.name if booking and i == 0 else None,
		}).insert()
		visits.append(visit)
	if mode == "Cash":
		for visit in visits:
			frappe.db.set_value("Recreation Visit", visit.name, "paid_by", pay_by)
		ref = f"Recreation {visits[0].name}"
		if passes > 1:
			ref += f" ×{passes}"
		if payment_reference:
			ref = f"{ref} · {payment_reference.strip()}"[:140]
		_take(fac.property, round(collected_net + tax_total, 2), pay_by, ref,
		      card_network=network, card_last4=last4)
	if booking:
		frappe.db.set_value("Recreation Booking", booking.name,
		                    {"status": "Arrived", "visit": visits[0].name})
	folio_amount = total_net if mode == "Folio" else (
		total_net - collected_net
		if reservation and mode == "Cash" and collected_net and collected_net < total_net
		else 0)
	if folio_amount:
		from pms_master.api import _post_folio_charge
		from pms_master.folio import open_folio
		res_doc = frappe.get_doc("Reservation", reservation)
		folio = open_folio(res_doc)
		label = (frappe.db.get_value("Recreation Treatment", treatment, "treatment_name")
		         if treatment else f"{fac.facility_name} access")
		if passes > 1:
			label = f"{label} ×{passes}"
		_post_folio_charge(
			folio, _charge_type(fac.category), label, folio_amount, reservation=res_doc.name,
			gst_rate=_recreation_tax_rate(fac.property), levy=1, key=visits[0].name)
	if membership:
		used = cint(frappe.db.get_value("Recreation Membership", membership, "visits_used"))
		frappe.db.set_value("Recreation Membership", membership, "visits_used", used + passes,
		                    update_modified=False)
	return {"name": visits[0].name, "visits": [v.name for v in visits], "passes": passes,
	        "payment_mode": mode, "amount": amount, "who": who,
	        "collected_amount": collected_net, "tax_amount": tax_total,
	        "gross_amount": round(collected_net + tax_total, 2) if mode == "Cash" else 0,
	        "receipt": visits[0].name if mode == "Cash" else None}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_check_out", scope={"visit": "Recreation Visit"})
def check_out(visit: str) -> dict:
	doc = frappe.get_doc("Recreation Visit", visit)
	if doc.status != "In":
		frappe.throw(_("That visit is already closed."))
	doc.status = "Out"
	doc.ended_at = now_datetime()
	doc.save()
	return {"name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Property", "pms_revenue")
def revenue(property: str, date: str | None = None) -> dict:
	"""What the desk took on one day: folio, cash and membership fees.
	Cash and membership fees are operational totals. Folio amounts are
	also on the guest bill."""
	day = str(getdate(date or nowdate()))
	start = get_datetime(f"{day} 00:00:00")
	end = get_datetime(f"{day} 23:59:59")
	visits = frappe.get_all(
		"Recreation Visit",
		filters={"property": property, "started_at": ["between", [start, end]]},
		fields=["payment_mode", "amount"])
	memberships = frappe.get_all(
		"Recreation Membership",
		filters={"property": property, "starts_on": day, "paid": 1},
		fields=["amount"])
	out = {"folio": 0.0, "cash": 0.0, "membership": 0.0, "visits": len(visits)}
	for row in visits:
		if row.payment_mode == "Folio":
			out["folio"] += float(row.amount or 0)
		elif row.payment_mode == "Cash":
			out["cash"] += float(row.amount or 0)
	out["membership"] = sum(float(m.amount or 0) for m in memberships)
	out["total"] = round(out["folio"] + out["cash"] + out["membership"], 2)
	return out


# ── Spa treatments and pool / court sessions ─────────────────────────────────
# One booking record for both: a facility for a time range, with a
# treatment and a therapist for the spa. A room or a pool never takes more
# overlapping bookings than its capacity (a treatment room is capacity 1),
# and a therapist never has two at once. On arrival the booking becomes a
# visit and is paid like any visit (folio, till, or complimentary).

def _dt(value) -> datetime:
	return get_datetime(value)


_OVERLAP = {
	"facility": """SELECT name FROM `tabRecreation Booking`
		WHERE facility = %(value)s AND status IN ('Booked', 'Arrived')
		  AND starts_at < %(ends)s AND ends_at > %(starts)s""",
	"therapist": """SELECT name FROM `tabRecreation Booking`
		WHERE therapist = %(value)s AND status IN ('Booked', 'Arrived')
		  AND starts_at < %(ends)s AND ends_at > %(starts)s""",
}


def _overlapping_buffered(field: str, value: str, eff_start, eff_end,
                          exclude: str | None = None) -> int:
	"""Bookings whose buffer-expanded window overlaps the new booking's
	buffer-expanded window. Buffers live on each booking's treatment, so
	existing rows expand by their own prep/cleanup in SQL."""
	sql = f"""SELECT b.name FROM `tabRecreation Booking` b
		LEFT JOIN `tabRecreation Treatment` t ON t.name = b.treatment
		WHERE b.{field} = %(value)s AND b.status IN ('Booked', 'Arrived', 'In Progress')
		  AND b.starts_at - INTERVAL COALESCE(t.prep_minutes, 0) MINUTE < %(eff_end)s
		  AND b.ends_at + INTERVAL COALESCE(t.cleanup_minutes, 0) MINUTE > %(eff_start)s"""
	if exclude:
		sql += " AND b.name != %(exclude)s"
	sql += " FOR UPDATE"
	return len(frappe.db.sql(sql, {"value": value, "eff_start": eff_start,
	                               "eff_end": eff_end, "exclude": exclude}))


def _overlapping(field: str, value: str, starts, ends, lock: bool = True,
                 exclude: str | None = None) -> int:
	"""Bookings of this facility (or therapist) that overlap the range,
	read with a lock when booking so two desks can't both take the last
	place. `exclude` ignores one booking (itself, when rescheduling)."""
	sql = _OVERLAP[field]
	if exclude:
		sql += " AND name != %(exclude)s"
	sql += " FOR UPDATE" if lock else ""
	return len(frappe.db.sql(sql, {"value": value, "starts": starts, "ends": ends,
	                               "exclude": exclude}))


def slots(facility: str, day: str | None = None) -> list[dict]:
	"""The sessions of a facility with session minutes, opening to closing
	on one day, with how many places each still has."""
	fac = frappe.get_doc("Recreation Facility", facility)
	step = cint(fac.get("slot_minutes"))
	if step <= 0:
		return []
	day = getdate(day or nowdate())
	if not _operating_on(fac, day):
		return []
	opens = as_time(fac.opens) or time(0, 0)
	closes = as_time(fac.closes) or time(23, 59, 59)
	start = datetime.combine(day, opens)
	end = datetime.combine(day if closes > opens else add_days(day, 1), closes)
	out = []
	while start + timedelta(minutes=step) <= end:
		stop = start + timedelta(minutes=step)
		taken = _overlapping("facility", fac.name, start, stop, lock=False)
		taken += sum(1 for v in frappe.get_all(
			"Recreation Visit", filters={"facility": fac.name, "status": "In",
			                             "started_at": ["<", stop]},
			fields=["booking"], limit_page_length=0) if not v.booking)
		out.append({"starts_at": str(start), "ends_at": str(stop),
		            "free": max(int(fac.capacity or 1) - taken, 0)})
		start = stop
	return out


@frappe.whitelist()
@require_perm("Property", "pms_facility_slots", scope={"facility": "Recreation Facility"})
def facility_slots(facility: str, day: str | None = None) -> list[dict]:
	return slots(facility, day)


def _member_treatment_discount(customer: str, property: str) -> float:
	"""Best treatment discount % across the customer's active paid
	memberships today (frozen ones excluded); 0 when none applies."""
	today = _property_today(property)
	best = 0.0
	for r in frappe.get_all(
			"Recreation Membership",
			filters={"customer": customer, "status": "Active", "paid": 1,
			         "starts_on": ["<=", today], "ends_on": [">=", today]},
			fields=["plan", "frozen_until"]):
		if r.frozen_until and today <= str(r.frozen_until)[:10]:
			continue
		best = max(best, flt(frappe.db.get_value(
			"Recreation Plan", r.plan, "treatment_discount_percent")))
	return best


def _booking_terms(facility: str, starts_at: str, reservation: str | None = None,
                 customer: str | None = None, treatment: str | None = None,
                 therapist: str | None = None, ends_at: str | None = None,
                 exclude: str | None = None, people: int = 1,
                 resource: str | None = None) -> dict:
	"""Validate a booking (or a reschedule) and work out its price. The
	one place booking rules live: book() inserts, reschedule updates."""
	fac = frappe.get_doc("Recreation Facility", facility)
	# one booking at a time per room and per therapist: the overlap counts
	# below run under these locks
	frappe.db.get_value("Recreation Facility", fac.name, "name", for_update=True)
	if bool(reservation) == bool(customer):
		frappe.throw(_("Say who the booking is for: a checked-in guest or an external customer."))
	if fac.status != "Open":
		frappe.throw(_("{0} is not open.").format(fac.facility_name))
	mode = _booking_mode(fac)
	if mode == "Walk-in Access":
		frappe.throw(_("{0} is walk-in only — no advance bookings.").format(fac.facility_name))
	if treatment and mode == "Timed Session":
		frappe.throw(_("{0} is for timed sessions only — book a session instead of a treatment.").format(fac.facility_name))
	if not treatment and mode == "Appointment":
		frappe.throw(_("{0} takes appointments only — pick a treatment.").format(fac.facility_name))
	tr = None
	if treatment:
		tr = frappe.db.get_value("Recreation Treatment", treatment,
		                         ["property", "duration", "price", "treatment_name", "disabled",
		                          "therapist_required", "prep_minutes", "cleanup_minutes", "max_people",
		                          "allow_outside", "guest_complimentary"],
		                         as_dict=True)
		if not tr or tr.property != fac.property or tr.disabled:
			frappe.throw(_("That treatment is not offered here."))
	th = None
	if therapist:
		if not treatment:
			frappe.throw(_("A therapist needs a treatment. Pick a treatment or remove the therapist."))
		th = frappe.db.get_value("Recreation Therapist", therapist,
		                         ["property", "disabled", "opens", "closes", "therapist_name",
		                          "working_days", "breaks"],
		                         as_dict=True, for_update=True)
		if not th or th.property != fac.property or th.disabled:
			frappe.throw(_("That therapist is not at this property."))
		offered = therapist_treatments(therapist)
		if offered and treatment not in offered:
			frappe.throw(_("{0} does not offer {1}.").format(
				th.therapist_name, tr.treatment_name if tr else treatment))
	people = max(cint(people), 1)
	starts = _dt(starts_at)
	# one therapist serves people one at a time: a group treatment with
	# a therapist takes duration x people; without one, or for a plain
	# session, everyone is in together for a single duration/slot
	minutes = (cint(tr.duration) * (people if therapist else 1) if tr
	           else cint(fac.get("slot_minutes")))
	ends = _dt(ends_at) if ends_at else (starts + timedelta(minutes=minutes) if minutes else None)
	if not ends or ends <= starts:
		frappe.throw(_("Give the booking an end time."))
	if not (within_hours(starts.time(), as_time(fac.opens), as_time(fac.closes))
	        and within_hours(ends.time(), as_time(fac.opens), as_time(fac.closes))):
		frappe.throw(_("{0} is closed at that time.").format(fac.facility_name))
	if th and (th.get("opens") or th.get("closes")):
		if not (within_hours(starts.time(), as_time(th.get("opens")), as_time(th.get("closes")))
		        and within_hours(ends.time(), as_time(th.get("opens")), as_time(th.get("closes")))):
			frappe.throw(_("{0} is not working at that time.").format(th.therapist_name))
	if not _operating_on(fac, starts.date()):
		frappe.throw(_("{0} is closed on that day.").format(fac.facility_name))
	if th:
		wdays = _weekdays(th.get("working_days"))
		if wdays and starts.date().weekday() not in wdays:
			frappe.throw(_("{0} does not work on that day.").format(th.therapist_name))
		for part in str(th.get("breaks") or "").split(","):
			lo, _sep, hi = part.strip().partition("-")
			bstart = datetime.combine(starts.date(), as_time(lo)) if as_time(lo) else None
			bend = datetime.combine(starts.date(), as_time(hi)) if as_time(hi) else None
			if bstart and bend and starts < bend and ends > bstart:
				frappe.throw(_("{0} is on a break then.").format(th.therapist_name))
	if tr and customer and tr.get("allow_outside") is not None and not cint(tr.allow_outside):
		frappe.throw(_("This treatment is for hotel guests only."))
	if tr and cint(tr.get("therapist_required")) and not therapist:
		frappe.throw(_("This service needs a therapist. Pick a therapist to continue."))
	if tr and cint(tr.get("max_people")) and people > cint(tr.max_people):
		frappe.throw(_("{0} takes at most {1} people.").format(tr.treatment_name, cint(tr.max_people)))
	# preparation/cleanup block the room (and the therapist) around the
	# appointment itself, without changing the appointment times
	prep = cint(tr.get("prep_minutes")) if tr else 0
	cleanup = cint(tr.get("cleanup_minutes")) if tr else 0
	eff_start = starts - timedelta(minutes=prep)
	eff_end = ends + timedelta(minutes=cleanup)
	if _overlapping_buffered("facility", fac.name, eff_start, eff_end, exclude=exclude) + people > int(fac.capacity or 1):
		frappe.throw(_("{0} is fully booked then.").format(fac.facility_name))
	if therapist and _overlapping_buffered("therapist", therapist, eff_start, eff_end, exclude=exclude):
		frappe.throw(_("That therapist already has a booking then."))
	if th:
		for lv in therapist_leave(therapist):
			if getdate(lv["leave_from"]) <= ends.date() and getdate(lv["leave_to"]) >= starts.date():
				frappe.throw(_("{0} is on leave then.").format(th.therapist_name))
	chosen_resource = None
	resources = frappe.get_all(
		"Recreation Resource",
		filters={"property": fac.property, "facility": fac.name, "disabled": 0},
		fields=["name", "resource_name", "capacity"], order_by="resource_name asc")
	if resource:
		r = frappe.db.get_value("Recreation Resource", resource,
		                        ["facility", "disabled", "capacity"],
		                        as_dict=True, for_update=True)
		if not r or r.facility != fac.name or r.disabled:
			frappe.throw(_("That resource is not available at this facility."))
		if _overlapping_buffered("resource", resource, eff_start, eff_end, exclude=exclude) >= max(cint(r.capacity), 1):
			frappe.throw(_("That resource is booked then."))
		chosen_resource = resource
	elif resources:
		for r in resources:
			if _overlapping_buffered("resource", r.name, eff_start, eff_end, exclude=exclude) < max(cint(r.capacity), 1):
				chosen_resource = r.name
				break
		if not chosen_resource:
			frappe.throw(_("No resource is available then."))
	if reservation:
		res = frappe.db.get_value("Reservation", reservation,
		                          ["property", "status", "guest_name"], as_dict=True)
		if not res or res.property != fac.property or res.status not in (
				"Confirmed", "Checked In"):
			frappe.throw(_("That stay is not booked at this property."))
		who = res.guest_name
	else:
		cust = frappe.db.get_value("Recreation Customer", customer,
		                           ["property", "full_name"], as_dict=True)
		if not cust or cust.property != fac.property:
			frappe.throw(_("That customer is not at this property."))
		who = cust.full_name
	price = flt(tr.price) if tr else flt(fac.price)
	if customer and tr:
		pct = _member_treatment_discount(customer, fac.property)
		if pct:
			price = round(price * (1 - pct / 100), 2)
	return {"facility": fac, "starts_at": starts, "ends_at": ends, "who": who,
	        "price": price, "resource": chosen_resource,
	        "guest_complimentary": cint(tr.get("guest_complimentary")) if tr else 0}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_book", scope={"facility": "Recreation Facility",
                             "customer": "Recreation Customer"})
def book(facility: str, starts_at: str, reservation: str | None = None,
         customer: str | None = None, treatment: str | None = None,
         therapist: str | None = None, ends_at: str | None = None,
         people: int = 1, collect: int = 0, complimentary: int = 0,
         mode: str = "Cash", card_network: str | None = None,
         card_last4: str | None = None,
         payment_reference: str | None = None,
         collect_amount: float | None = None,
         resource: str | None = None) -> dict:
	"""Book a treatment (with a therapist, in a treatment room) or a pool /
	court session. The end comes from the treatment's minutes or the
	facility's session minutes unless given. `people` > 1 makes a group
	booking (a couple's duo treatment): one row per person sharing the
	slot, validated once against capacity - a therapist serves the
	group one at a time, so the slot lengthens by people (see
	_booking_terms), while the rows never block each other.

	Payment is taken at booking when asked, in the same transaction:
	a guest's booking goes on the folio (or is collected now - in full,
	or partly with the remainder net on the folio, like a Desk
	check-in), a customer's is collected now. GST snapshots land per
	row (on the collected part when partial), and arrival then checks
	in as Prepaid with no second charge. Without collect/complimentary
	a customer's booking stays unpaid and is charged on arrival, as
	before. One transaction: a refused payment rolls the booking back."""
	people = max(cint(people), 1)
	terms = _booking_terms(facility, starts_at, reservation, customer,
	                       treatment, therapist, ends_at, people=people,
	                       resource=resource)
	fac = terms["facility"]
	price = flt(terms["price"])
	rate = _recreation_tax_rate(fac.property)
	total_net = price * people
	total_tax = _tax_on(total_net, rate)
	if reservation and fac.access == "Paid" and cint(complimentary):
		frappe.throw(_("{0} is paid access. Complimentary is not available.").format(fac.facility_name))
	comp_eff = ((fac.access == "Complimentary" and not treatment) or price == 0
	            or (reservation and cint(complimentary) and fac.access == "Both"
	                and (not treatment or terms.get("guest_complimentary"))))
	pay_by = mode or "Cash"
	network = last4 = None
	package_cover = None
	if customer and treatment and not cint(collect) and not comp_eff:
		package_cover = _covering(customer, fac, _property_today(fac.property),
		                          people, treatment=treatment)
	collected_net_total = total_net
	tax_snapshot_total = total_tax
	gross_charged = 0.0
	if comp_eff:
		pay_mode = "Complimentary"
	elif package_cover:
		# a package membership pays for this treatment with a visit
		# credit at arrival (deducted there, restored on undo) - no
		# money moves at booking, so paid stays 0
		pay_mode = "Membership"
	elif reservation and cint(collect):
		pay_mode = pay_by
		if collect_amount is not None:
			if not reservation:
				frappe.throw(_("Part payment is available for hotel guests (the rest goes on the folio). Customers pay in full."))
			gross_in = flt(collect_amount)
			total_gross = round(total_net + total_tax, 2)
			if gross_in <= 0 or gross_in > total_gross:
				frappe.throw(_("Collect between {0} and {1} for this booking.").format(0, total_gross))
			collected_net_total = round(gross_in / (1 + rate / 100), 2) if rate else gross_in
			tax_snapshot_total = round(gross_in - collected_net_total, 2)
			gross_charged = gross_in
		else:
			gross_charged = round(total_net + total_tax, 2)
	elif reservation:
		pay_mode = "Folio"
		gross_charged = round(total_net + total_tax, 2)
		res_status = frappe.db.get_value("Reservation", reservation, "status")
		if res_status != "Checked In":
			frappe.throw(_("Charge to folio is available once the guest has checked in. Collect now instead."))
	elif cint(collect):
		if collect_amount is not None:
			frappe.throw(_("Part payment is available for hotel guests (the rest goes on the folio). Customers pay in full."))
		pay_mode = pay_by
		gross_charged = round(total_net + total_tax, 2)
	else:
		pay_mode = None
	if pay_mode and pay_mode not in ("Folio", "Complimentary"):
		from pms_master.card_network import clean as clean_card
		network, last4 = clean_card(pay_by, card_network, card_last4)

	def _split(total):
		per = round(total / people, 2)
		return [per] * (people - 1) + [round(total - per * (people - 1), 2)]

	is_collect = bool(pay_mode and pay_mode not in ("Folio", "Complimentary", "Membership"))
	tax_parts = (_split(tax_snapshot_total) if is_collect or pay_mode == "Folio"
	             else [0.0] * people)
	collected_parts = (_split(collected_net_total) if is_collect else [0.0] * people)
	remainder_total = round(total_net - collected_net_total, 2) if is_collect else 0.0
	frappe.db.savepoint("recreation_book_pay")
	try:
		docs = []
		for i in range(people):
			docs.append(frappe.get_doc({
				"doctype": "Recreation Booking", "property": fac.property,
				"facility": fac.name,
				"facility_name": fac.facility_name,
				"treatment": treatment or None, "therapist": therapist or None,
				"starts_at": terms["starts_at"], "ends_at": terms["ends_at"],
				"reservation": reservation, "customer": customer,
				"who": terms["who"], "status": "Booked", "price": price,
				"paid": 1 if pay_mode and pay_mode != "Membership" else 0,
				"resource": terms.get("resource"),
				"payment_mode": pay_mode,
				"tax_amount": tax_parts[i],
				"collected_amount": collected_parts[i],
			}).insert())
		if pay_mode == "Folio" and total_net or (is_collect and remainder_total > 0):
			from pms_master.api import _post_folio_charge
			from pms_master.folio import open_folio
			res_doc = frappe.get_doc("Reservation", reservation)
			folio = open_folio(res_doc)
			label = (frappe.db.get_value("Recreation Treatment", treatment, "treatment_name")
			         if treatment else f"{fac.facility_name} access")
			for i, doc in enumerate(docs):
				amt = price if pay_mode == "Folio" else round(price - collected_parts[i], 2)
				if amt > 0:
					_post_folio_charge(
						folio, _charge_type(fac.category), label, amt,
						reservation=res_doc.name,
						gst_rate=rate, levy=1, key=doc.name)
		if is_collect and gross_charged:
			ref = f"Recreation booking {docs[0].name}"
			if people > 1:
				ref += f" ×{people}"
			if payment_reference:
				ref = f"{ref} · {payment_reference.strip()}"[:140]
			_take(fac.property, gross_charged, pay_by, ref,
			      card_network=network, card_last4=last4)
	except Exception:
		frappe.db.rollback(save_point="recreation_book_pay")
		raise
	frappe.db.release_savepoint("recreation_book_pay")
	first = docs[0]
	return {"name": first.name, "bookings": [d.name for d in docs], "people": people,
	        "starts_at": str(first.starts_at), "ends_at": str(first.ends_at),
	        "price": first.price, "resource": terms.get("resource"),
	        "paid": 1 if pay_mode and pay_mode != "Membership" else 0,
	        "payment_mode": pay_mode,
	        "tax_amount": round(sum(tax_parts), 2) if pay_mode else 0,
	        "collected_amount": round(sum(collected_parts), 2),
	        "gross_amount": gross_charged}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_book", scope={"booking": "Recreation Booking",
                                             "facility": "Recreation Facility",
                                             "customer": "Recreation Customer"})
def reschedule_booking(booking: str, facility: str, starts_at: str,
                       reservation: str | None = None,
                       customer: str | None = None, treatment: str | None = None,
                       therapist: str | None = None, ends_at: str | None = None,
                       resource: str | None = None) -> dict:
	"""Move a booking that has not happened yet: new time (and optionally
	facility, treatment, therapist or person). Same rules as book(),
	excluding the booking itself from the overlap counts."""
	doc = frappe.get_doc("Recreation Booking", booking, for_update=True)
	if doc.status != "Booked":
		frappe.throw(_("That booking is already {0}.").format(_(doc.status).lower()))
	terms = _booking_terms(facility, starts_at, reservation, customer,
	                       treatment, therapist, ends_at, exclude=booking,
	                       resource=resource if resource is not None else doc.get("resource"))
	if cint(doc.paid) and not cint(doc.refunded) and flt(terms["price"]) != flt(doc.price):
		frappe.throw(_("This booking is already paid. Cancel it (with a refund) and book again for a different service."))
	doc.update({
		"facility": terms["facility"].name,
		"facility_name": terms["facility"].facility_name,
		"treatment": treatment or None, "therapist": therapist or None,
		"starts_at": terms["starts_at"], "ends_at": terms["ends_at"],
		"reservation": reservation, "customer": customer,
		"who": terms["who"], "price": terms["price"],
		"resource": terms.get("resource"),
	})
	doc.save()
	return {"name": doc.name, "starts_at": str(doc.starts_at),
	        "ends_at": str(doc.ends_at), "price": doc.price}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_arrive", scope={"booking": "Recreation Booking"})
def arrive(booking: str, complimentary: int = 0, mode: str = "Cash") -> dict:
	"""The booked guest or customer is here: it becomes a visit, paid like
	one (the treatment's price, else the facility's)."""
	doc = frappe.get_doc("Recreation Booking", booking, for_update=True)
	if doc.status != "Booked":
		frappe.throw(_("That booking is already {0}.").format(_(doc.status).lower()))
	return _enter(doc.facility, doc.reservation, doc.customer, complimentary, mode,
	              booking=doc)


def _close_visit(visit_name: str) -> None:
	visit = frappe.get_doc("Recreation Visit", visit_name)
	if visit.status == "In":
		visit.status = "Out"
		visit.ended_at = now_datetime()
		visit.save()


def _restore_visit_credit(visit_name: str) -> None:
	"""Give back the membership visit an unfinished arrival consumed.
	Only for undo/cancel paths — a normal check-out is consumption."""
	visit = frappe.get_doc("Recreation Visit", visit_name)
	if visit.membership:
		frappe.db.get_value("Recreation Membership", visit.membership,
		                    "name", for_update=True)
		used = cint(frappe.db.get_value("Recreation Membership",
		                                visit.membership, "visits_used"))
		if used:
			frappe.db.set_value("Recreation Membership", visit.membership,
			                    "visits_used", used - 1, update_modified=False)


def _refund_booking(doc, mode: str | None, payment_reference: str | None,
                    card_network: str | None, card_last4: str | None) -> float:
	"""Give a paid booking's money back, in its two possible parts:
	the folio part (a full Folio booking line, or the remainder line
	of a partial collect) reverses by voiding that line while the
	folio is open; the till part goes back as a till Refund. A settled
	(closed) folio cannot be voided, so its part refunds via the till
	too. Returns the total refunded (gross)."""
	rate = _recreation_tax_rate(doc.property)
	charge = frappe.db.get_value(
		"Folio Charge", {"idempotency_key": doc.name, "parenttype": "Folio"},
		["name", "parent", "amount", "gst_amount"], as_dict=True) if doc.reservation else None
	folio_gross = (flt(charge.amount) + flt(charge.gst_amount)) if charge else 0.0
	voided = False
	if charge and frappe.db.get_value("Folio", charge.parent, "status") != "Closed":
		from pms_master.folio import void_charge
		void_charge(charge.parent, charge.name,
		            _("Booking {0} cancelled with refund").format(doc.name))
		voided = True
	refunded = folio_gross if voided else 0.0
	if doc.payment_mode == "Folio":
		till_gross = 0.0 if voided else round(flt(doc.price) + flt(doc.tax_amount), 2)
	elif doc.payment_mode in (None, "Complimentary", "Membership"):
		till_gross = 0.0
	else:
		collected_net = flt(doc.collected_amount) or flt(doc.price)
		till_gross = round(collected_net + flt(doc.tax_amount), 2)
		remainder = round(flt(doc.price) - collected_net, 2)
		if remainder > 0 and not voided:
			till_gross += folio_gross if charge else round(
				remainder + _tax_on(remainder, rate), 2)
	if till_gross:
		from pms_master.card_network import clean as clean_card
		network, last4 = clean_card(mode or "Cash", card_network, card_last4)
		from pms_master.cashier import record_cashier_txn, tills_required
		if tills_required(doc.property):
			ref = f"Booking refund {doc.name}"
			if payment_reference:
				ref = f"{ref} · {payment_reference.strip()}"[:140]
			record_cashier_txn(doc.property, "Refund", mode or "Cash", -till_gross,
			                   reference=ref, card_network=network, card_last4=last4)
		refunded += till_gross
	return round(refunded, 2)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_cancel_booking", scope={"booking": "Recreation Booking"})
def cancel_booking(booking: str, no_show: int = 0, refund: int = 0,
                   mode: str | None = None, payment_reference: str | None = None,
                   card_network: str | None = None,
                   card_last4: str | None = None) -> dict:
	doc = frappe.get_doc("Recreation Booking", booking, for_update=True)
	if doc.status not in ("Booked", "Arrived", "In Progress"):
		frappe.throw(_("That booking is already {0}.").format(_(doc.status).lower()))
	if cint(no_show) and doc.status != "Booked":
		frappe.throw(_("This booking already arrived. Check the visit out instead."))
	refunded_amount = 0.0
	if cint(refund) and cint(doc.paid) and not cint(doc.refunded):
		refunded_amount = _refund_booking(doc, mode, payment_reference,
		                                  card_network, card_last4)
		if refunded_amount:
			doc.refunded = 1
	if doc.status in ("Arrived", "In Progress") and doc.visit:
		was_in = frappe.db.get_value("Recreation Visit", doc.visit, "status") == "In"
		_close_visit(doc.visit)
		if was_in:
			_restore_visit_credit(doc.visit)
	doc.status = "No Show" if cint(no_show) else "Cancelled"
	doc.save()
	return {"name": doc.name, "status": doc.status,
	        "refunded_amount": refunded_amount}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_arrive", scope={"booking": "Recreation Booking"})
def undo_arrival(booking: str) -> dict:
	"""Undo an arrival that has not finished: the visit is checked out
	and the booking goes back to Booked, ready to arrive again. A
	finished (already checked-out) visit cannot be undone."""
	doc = frappe.get_doc("Recreation Booking", booking, for_update=True)
	if doc.status not in ("Arrived", "In Progress"):
		frappe.throw(_("Only an arrived booking can be undone."))
	if doc.visit and frappe.db.get_value("Recreation Visit", doc.visit, "status") == "Out":
		frappe.throw(_("That visit is already checked out. The session is finished."))
	if doc.visit:
		was_in = frappe.db.get_value("Recreation Visit", doc.visit, "status") == "In"
		_close_visit(doc.visit)
		if was_in:
			_restore_visit_credit(doc.visit)
	doc.status = "Booked"
	doc.visit = None
	doc.service_started_at = None
	doc.save()
	return {"name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_arrive", scope={"booking": "Recreation Booking"})
def start_service(booking: str) -> dict:
	"""The booked service is actually starting: Arrived -> In Progress."""
	doc = frappe.get_doc("Recreation Booking", booking, for_update=True)
	if doc.status != "Arrived":
		frappe.throw(_("Only an arrived booking can be started."))
	doc.status = "In Progress"
	doc.service_started_at = now_datetime()
	doc.save()
	return {"name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_arrive", scope={"booking": "Recreation Booking"})
def complete_service(booking: str) -> dict:
	"""The service finished: close the visit (if still in) and complete."""
	doc = frappe.get_doc("Recreation Booking", booking, for_update=True)
	if doc.status not in ("Arrived", "In Progress"):
		frappe.throw(_("Only an arrived or in-progress booking can be completed."))
	if doc.visit:
		_close_visit(doc.visit)
	doc.status = "Completed"
	doc.service_completed_at = now_datetime()
	doc.save()
	return {"name": doc.name, "status": doc.status}


@frappe.whitelist()
@require_perm("Property", "pms_bookings")
def bookings(property: str, day: str | None = None) -> list[dict]:
	day = str(getdate(day or nowdate()))
	rows = frappe.get_all(
		"Recreation Booking",
		filters={"property": property,
		         "starts_at": ["between", [f"{day} 00:00:00", f"{day} 23:59:59"]]},
		fields=["name", "facility", "facility_name", "treatment", "therapist",
		        "starts_at", "ends_at", "who", "status", "price", "visit",
		        "reservation", "customer", "paid", "payment_mode",
		        "tax_amount", "refunded", "collected_amount", "resource",
		        "service_started_at", "service_completed_at"],
		order_by="starts_at asc")
	for r in rows:
		r["visit_status"] = (frappe.db.get_value("Recreation Visit", r.visit, "status")
		                     if r.visit else None)
		r["phone"] = None
		r["room"] = None
		if r.reservation:
			res = frappe.db.get_value("Reservation", r.reservation,
			                          ["room", "guest"], as_dict=True)
			if res:
				r["phone"] = frappe.db.get_value("Guest", res.guest, "phone") if res.guest else None
				r["room"] = (frappe.db.get_value("Room", res.room, "room_number")
				             if res.room else None) or res.room
		elif r.customer:
			r["phone"] = frappe.db.get_value("Recreation Customer", r.customer, "phone")
	return rows


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_treatment")
def save_treatment(property: str, treatment_name: str, duration: int = 60,
                   price: float = 0, facility: str | None = None,
                   name: str | None = None, disabled: int = 0,
                   category: str | None = None, description: str | None = None,
                   therapist_required=None, prep_minutes=None,
                   cleanup_minutes=None, max_people=None,
                   allow_outside=None, guest_complimentary=None) -> dict:
	# the service-configuration fields are only written when sent, so
	# the list's enable/disable toggle keeps them intact
	payload = {
		"treatment_name": (treatment_name or "").strip(),
		"duration": max(5, cint(duration)), "price": max(0, flt(price)),
		"facility": facility or None, "disabled": cint(disabled)}
	if category is not None:
		payload["category"] = (category or "").strip() or None
	if description is not None:
		payload["description"] = (description or "").strip() or None
	if therapist_required is not None:
		payload["therapist_required"] = cint(therapist_required)
	if prep_minutes is not None:
		payload["prep_minutes"] = max(0, cint(prep_minutes))
	if cleanup_minutes is not None:
		payload["cleanup_minutes"] = max(0, cint(cleanup_minutes))
	if max_people is not None:
		payload["max_people"] = max(0, cint(max_people))
	if allow_outside is not None:
		payload["allow_outside"] = cint(allow_outside)
	if guest_complimentary is not None:
		payload["guest_complimentary"] = cint(guest_complimentary)
	return _save("Recreation Treatment", name, property, payload)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_therapist")
def therapist_treatments(therapist: str) -> list[str]:
	"""The treatments a therapist offers; empty = legacy record with no
	mapping yet (can do any treatment until mapped in the editor)."""
	return sorted(frappe.get_all(
		"Recreation Therapist Treatment", pluck="treatment",
		filters={"parent": therapist, "parenttype": "Recreation Therapist"}))


def therapist_leave(therapist: str) -> list[dict]:
	rows = frappe.get_all(
		"Recreation Therapist Leave",
		filters={"parent": therapist, "parenttype": "Recreation Therapist"},
		fields=["leave_from", "leave_to", "reason"])
	return [{"leave_from": str(r.leave_from), "leave_to": str(r.leave_to),
	         "reason": r.reason} for r in rows]


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_therapist")
def save_therapist(property: str, therapist_name: str, name: str | None = None,
                   disabled: int = 0, opens: str | None = None,
                   closes: str | None = None, treatments=None,
                   working_days=None, breaks: str | None = None,
                   leave=None, phone=None, email=None,
                   default_facility=None, commission_percent=None) -> dict:
	"""`treatments` (a list) is what this therapist offers; blank keeps
	the legacy any-treatment behaviour until mapped. `working_days` /
	`breaks` are only written when sent, so list toggles keep them."""
	if isinstance(treatments, str):
		treatments = frappe.parse_json(treatments or "[]")
	picked = sorted(set(treatments or []))
	for tr in picked:
		if frappe.db.get_value("Recreation Treatment", tr, "property") != property:
			frappe.throw(_("That treatment belongs to another property."))
	payload = {
		"therapist_name": (therapist_name or "").strip(), "disabled": cint(disabled),
		"opens": opens or None, "closes": closes or None,
		"treatments": [{"treatment": tr} for tr in picked]}
	if working_days is not None:
		if isinstance(working_days, str):
			days = sorted(_weekdays(working_days))
		else:
			days = sorted({cint(d) for d in working_days if 0 <= cint(d) <= 6})
		payload["working_days"] = ",".join(str(d) for d in days) or None
	if breaks is not None:
		payload["breaks"] = (breaks or "").strip() or None
	if leave is not None:
		if isinstance(leave, str):
			leave = frappe.parse_json(leave or "[]")
		rows = []
		for r in leave or []:
			lf = r.get("leave_from") or r.get("from")
			lt = r.get("leave_to") or r.get("to")
			if not lf or not lt:
				continue
			if getdate(lt) < getdate(lf):
				frappe.throw(_("Leave end must be on or after its start."))
			rows.append({"leave_from": str(getdate(lf)), "leave_to": str(getdate(lt)),
			             "reason": (r.get("reason") or "").strip() or None})
		payload["leave"] = rows
	if phone is not None:
		payload["phone"] = (phone or "").strip() or None
	if email is not None:
		payload["email"] = (email or "").strip() or None
	if default_facility is not None:
		if default_facility and frappe.db.get_value(
				"Recreation Facility", default_facility, "property") != property:
			frappe.throw(_("That facility belongs to another property."))
		payload["default_facility"] = default_facility or None
	if commission_percent is not None:
		payload["commission_percent"] = max(0.0, flt(commission_percent))
	return _save("Recreation Therapist", name, property, payload)


def _save(doctype: str, name, property: str, payload: dict) -> dict:
	from pms_master.authz import assert_property_access
	assert_property_access(property)
	if payload.get("facility") and frappe.db.get_value(
			"Recreation Facility", payload["facility"], "property") != property:
		frappe.throw(_("That facility belongs to another property."))
	if name and frappe.db.exists(doctype, name):
		doc = frappe.get_doc(doctype, name)
		if doc.property != property:
			frappe.throw(_("That belongs to another property."), frappe.PermissionError)
		doc.update(payload)
		doc.save()
	else:
		doc = frappe.get_doc({"doctype": doctype, "property": property, **payload}).insert()
	return {"name": doc.name}


@frappe.whitelist()
@require_perm("Property", "pms_spa_setup")
def spa_setup(property: str) -> dict:
	# disabled rows come back flagged (the desk filters them out of the
	# booking dropdowns but lists them for re-enabling)
	return {
		"treatments": frappe.get_all(
			"Recreation Treatment", filters={"property": property},
			fields=["name", "treatment_name", "duration", "price", "facility", "disabled",
			        "category", "description", "therapist_required",
			        "prep_minutes", "cleanup_minutes", "max_people",
			        "allow_outside", "guest_complimentary"],
			order_by="treatment_name asc"),
		"resources": frappe.get_all(
			"Recreation Resource", filters={"property": property},
			fields=["name", "resource_name", "facility", "category", "capacity", "disabled"],
			order_by="resource_name asc"),
		"therapists": [{**x, "treatments": therapist_treatments(x.name),
		                "leave": therapist_leave(x.name)}
		               for x in frappe.get_all(
			               "Recreation Therapist", filters={"property": property},
			               fields=["name", "therapist_name", "disabled", "opens", "closes",
			                       "working_days", "breaks", "phone", "email",
			                       "default_facility", "commission_percent"],
			               order_by="therapist_name asc")],
	}


def _delete_unused(doctype: str, name: str, references: dict) -> dict:
	"""Delete a master record only when nothing refers to it. Used
	records retire by disable/Maintenance/Cancel instead, so visits,
	bookings and membership history stay intact."""
	used = sum(frappe.db.count(dt, {field: name}) for dt, field in references.items())
	if used:
		frappe.throw(_("{0} is used by existing records and cannot be deleted. Disable it instead.").format(
			frappe.db.get_value(doctype, name, "name") or doctype))
	frappe.delete_doc(doctype, name, ignore_permissions=True)
	return {"deleted": name}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_facility", scope={"name": "Recreation Facility"})
def delete_facility(name: str) -> dict:
	return _delete_unused("Recreation Facility", name, {
		"Recreation Visit": "facility", "Recreation Booking": "facility",
		"Recreation Treatment": "facility", "Recreation Plan Facility": "facility",
		"Recreation Plan": "facility"})


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_plan", scope={"name": "Recreation Plan"})
def delete_plan(name: str) -> dict:
	return _delete_unused("Recreation Plan", name, {
		"Recreation Membership": "plan"})


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_spa_setup", scope={"name": "Recreation Treatment"})
def delete_treatment(name: str) -> dict:
	return _delete_unused("Recreation Treatment", name, {
		"Recreation Booking": "treatment",
		"Recreation Therapist Treatment": "treatment"})


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_spa_setup", scope={"name": "Recreation Therapist"})
def delete_therapist(name: str) -> dict:
	return _delete_unused("Recreation Therapist", name, {
		"Recreation Booking": "therapist"})


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_facility", scope={"facility": "Recreation Facility"})
def save_resource(property: str, resource_name: str, facility: str | None = None,
                  category: str | None = None, capacity: int = 1,
                  name: str | None = None, disabled: int = 0) -> dict:
	"""A bookable thing at a facility (treatment room, court, equipment):
	the allocation layer between a booking and the facility's capacity."""
	return _save("Recreation Resource", name, property, {
		"resource_name": (resource_name or "").strip(),
		"facility": facility or None,
		"category": (category or "").strip() or None,
		"capacity": max(1, cint(capacity)), "disabled": cint(disabled)})


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_save_facility", scope={"name": "Recreation Resource"})
def delete_resource(name: str) -> dict:
	return _delete_unused("Recreation Resource", name, {
		"Recreation Booking": "resource"})


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_register_customer", scope={"name": "Recreation Customer"})
def delete_customer(name: str) -> dict:
	return _delete_unused("Recreation Customer", name, {
		"Recreation Membership": "customer", "Recreation Visit": "customer",
		"Recreation Booking": "customer"})


# ── QR passes ────────────────────────────────────────────────────────────────
# A pass is "KRP-C-<customer>-<sig>" or "KRP-R-<reservation>-<sig>", signed
# with the site's secret so it can't be made up from a name. The desk scans
# it (a scanner types into the box) instead of picking the person.

def _sig(kind: str, name: str, exp: str | None = None) -> str:
	from frappe.utils.password import get_encryption_key
	key = get_encryption_key().encode()
	return hmac.new(key, f"{kind}:{name}:{exp or ''}".encode(), hashlib.sha256).hexdigest()[:16]


def pass_code(kind: str, name: str, exp: str | None = None) -> str:
	"""Signed pass code; `exp` (YYYYMMDD) is embedded when given so member
	passes stop working once the last membership they could use ends."""
	if exp:
		return f"KRP-{kind}-{name}-{exp}-{_sig(kind, name, exp)}"
	return f"KRP-{kind}-{name}-{_sig(kind, name)}"


def read_pass(code: str) -> tuple[str, str]:
	"""('R', reservation) or ('C', customer); refuses anything not signed here,
	and passes whose embedded expiry has passed. Legacy codes without an
	expiry segment still verify."""
	code = (code or "").strip()
	try:
		head, kind, rest = code.split("-", 2)
		name, sig = rest.rsplit("-", 1)
	except ValueError:
		frappe.throw(_("That is not a recreation pass."))
	exp = None
	if len(name) >= 9 and name[-9] == "-" and name[-8:].isdigit():
		exp, name = name[-8:], name[:-9]
	if head != "KRP" or kind not in ("R", "C") or not hmac.compare_digest(sig, _sig(kind, name, exp)):
		frappe.throw(_("That is not a recreation pass."))
	if exp and exp < nowdate().replace("-", ""):
		frappe.throw(_("This pass has expired."))
	return kind, name


@frappe.whitelist()
@require_perm("Property", "pms_entry_pass", scope={"customer": "Recreation Customer", "reservation": "Reservation"})
def entry_pass(customer: str | None = None, reservation: str | None = None) -> dict:
	"""A member's or an in-house guest's pass: the code and its QR (data URI)."""
	if bool(customer) == bool(reservation):
		frappe.throw(_("Pick a customer or a stay."))
	exp = None
	if customer:
		ends = frappe.get_all(
			"Recreation Membership", filters={"customer": customer, "status": "Active", "paid": 1},
			pluck="ends_on")
		exp = max((str(e)[:10].replace("-", "") for e in ends), default=None)
		code = pass_code("C", customer, exp)
	else:
		code = pass_code("R", reservation)
	from pms_master.zatca import qr_svg_data_uri
	return {"code": code, "qr": qr_svg_data_uri(code),
	        "expires_on": f"{exp[:4]}-{exp[4:6]}-{exp[6:]}" if exp else None}


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_check_in_by_pass", scope={"facility": "Recreation Facility"})
def check_in_by_pass(facility: str, code: str, complimentary: int = 0,
                     collect: int = 0, card_network: str | None = None,
                     card_last4: str | None = None,
                     payment_reference: str | None = None) -> dict:
	kind, name = read_pass(code)
	if kind == "R":
		return _enter(facility, reservation=name, complimentary=complimentary,
		              collect=collect, card_network=card_network,
		              card_last4=card_last4, payment_reference=payment_reference)
	fac = frappe.get_doc("Recreation Facility", facility)
	if flt(fac.price) and fac.access != "Complimentary" and not _covering(name, fac, _property_today(fac.property)):
		frappe.throw(_("No active membership covers this facility for this customer. Sell a membership or check in as a walk-in from the Desk."))
	return _enter(facility, customer=name, complimentary=complimentary,
	              card_network=card_network, card_last4=card_last4,
	              payment_reference=payment_reference)


@frappe.whitelist(methods=["POST"])
@require_perm("Property", "pms_sell_membership", scope={"customer": "Recreation Customer",
                                                        "plan": "Recreation Plan",
                                                        "facility": "Recreation Facility"})
def sell_and_check_in(customer: str, plan: str, facility: str,
                      mode: str = "Cash", payment_reference: str | None = None,
                      card_network: str | None = None,
                      card_last4: str | None = None, passes: int = 1) -> dict:
	"""Sell a membership and use it for entry in one step (the Desk wizard's
	sell-first path). One request, one transaction: if entry is then refused
	(full or closed), the sale is rolled back with it."""
	frappe.db.savepoint("recreation_sell_and_check_in")
	try:
		sold = _sell(customer, plan, None, 1, mode,
		             payment_reference=payment_reference,
		             card_network=card_network, card_last4=card_last4)
		fac = frappe.get_doc("Recreation Facility", facility)
		if not _covering(customer, fac, _property_today(fac.property), cint(passes)):
			frappe.throw(_("The new membership does not cover {0} people at this facility.").format(cint(passes)))
		visit = _enter(facility, customer=customer, passes=cint(passes))
	except Exception:
		frappe.db.rollback(save_point="recreation_sell_and_check_in")
		raise
	frappe.db.release_savepoint("recreation_sell_and_check_in")
	return {**sold, "visit": visit}


# ── Receipts, reports and the membership ledger ──────────────────────────────

@frappe.whitelist()
@require_perm("Property", "pms_receipt")
def receipt(name: str) -> dict:
	"""A walk-in's or a membership's receipt: the record's number is the
	receipt number. An operational receipt, not a tax invoice."""
	from pms_master.authz import assert_property_access
	if frappe.db.exists("Recreation Membership", name):
		doctype = "Recreation Membership"
	elif frappe.db.exists("Recreation Booking", name):
		doctype = "Recreation Booking"
	else:
		doctype = "Recreation Visit"
	doc = frappe.get_doc(doctype, name)
	assert_property_access(doc.property)
	if doctype == "Recreation Visit":
		if doc.payment_mode != "Cash":
			frappe.throw(_("Only a walk-in payment has a receipt here; folio charges are on the guest bill."))
		item = doc.facility_name
		if doc.booking:
			tr = frappe.db.get_value("Recreation Booking", doc.booking, "treatment")
			item = frappe.db.get_value("Recreation Treatment", tr, "treatment_name") if tr else item
		collected = flt(doc.get("collected_amount"))
		row = {"who": doc.who, "item": item, "date": str(doc.started_at)[:16],
		       "amount": collected or flt(doc.amount), "paid_by": doc.get("paid_by") or "Cash",
		       "tax_amount": flt(doc.get("tax_amount"))}
		if collected and collected < flt(doc.amount):
			row["note"] = _("Receipt. Not a tax invoice.") + " " + _("Balance of {0} was added to the guest folio.").format(
				flt(doc.amount) - collected)
	elif doctype == "Recreation Booking":
		if not cint(doc.paid) or doc.payment_mode in (None, "Folio", "Complimentary"):
			frappe.throw(_("Only a booking paid at the desk has a receipt here; folio charges are on the guest bill."))
		item = doc.facility_name
		if doc.treatment:
			tn = frappe.db.get_value("Recreation Treatment", doc.treatment, "treatment_name")
			item = tn or item
		collected = flt(doc.get("collected_amount"))
		row = {"who": doc.who, "item": f"{item} ({str(doc.starts_at)[:16]})",
		       "date": str(doc.starts_at)[:16],
		       "amount": collected or flt(doc.price),
		       "paid_by": doc.payment_mode or "Cash",
		       "tax_amount": flt(doc.get("tax_amount"))}
		if collected and collected < flt(doc.price):
			row["note"] = _("Receipt. Not a tax invoice.") + " " + _("Balance of {0} was added to the guest folio.").format(
				flt(doc.price) - collected)
	else:
		if not doc.paid:
			frappe.throw(_("This membership is not paid yet."))
		row = {"who": doc.customer_name,
		       "item": f"{doc.plan_name} ({doc.starts_on} - {doc.ends_on})",
		       "date": str(doc.creation)[:16], "amount": flt(doc.amount),
		       "tax_amount": flt(doc.get("tax_amount")),
		       "paid_by": doc.get("payment_mode") or "Cash"}
	prop = frappe.db.get_value("Property", doc.property,
	                           ["property_name", "address_line", "city"], as_dict=True) or {}
	# GST identity for the receipt when tax was actually charged: the
	# property GSTIN plus the SAC for this kind of supply
	gstin = sac = None
	if flt(row.get("tax_amount")):
		try:
			from pms_master import localization as loc
			prop_doc = frappe.get_doc("Property", doc.property)
			gstin = prop_doc.get("gstin") or None
			if doctype in ("Recreation Visit", "Recreation Booking"):
				charge_type = _charge_type(frappe.db.get_value(
					"Recreation Facility", doc.facility, "category") or "Other")
			else:
				facs = _membership_facilities(doc.name, doc.plan)
				cat = frappe.db.get_value("Recreation Facility", facs[0], "category") if facs else None
				charge_type = _charge_type(cat or "Other")
			code = loc.service_code_for(loc.pack_for(doc.property), prop_doc, charge_type)
			sac = code.get("value") if isinstance(code, dict) else code
		except Exception:
			gstin = sac = None
	if cint(doc.get("refunded")):
		row["note"] = (row.get("note") or _("Receipt. Not a tax invoice.")) + " " + _("Refunded.")
	# receipt UI wants `address`; Property stores it as address_line
	return {"number": doc.name,
	        "property": {
	        	"property_name": prop.get("property_name"),
	        	"address": prop.get("address_line"),
	        	"city": prop.get("city"),
	        },
	        "gstin": gstin, "sac": sac,
	        **row, "note": row.get("note") or _("Receipt. Not a tax invoice.")}


def commission_for_period(property: str, start, end) -> list[dict]:
	"""Therapist commission earned in a period: Completed bookings' net
	price x each therapist's commission %. The one computation behind
	both the Recreation Report figure and the Finance P&L expense line,
	so the two can never disagree."""
	out = []
	for r in frappe.db.sql(
			"""SELECT therapist, COUNT(*) AS bookings,
			      COALESCE(SUM(price), 0) AS base
			   FROM `tabRecreation Booking`
			   WHERE property = %(p)s AND status = 'Completed'
			     AND IFNULL(therapist, '') != ''
			     AND DATE(service_completed_at) BETWEEN %(s)s AND %(e)s
			   GROUP BY therapist""",
			{"p": property, "s": start, "e": end}, as_dict=True):
		pct = flt(frappe.db.get_value("Recreation Therapist", r.therapist,
		                              "commission_percent"))
		if pct:
			out.append({
				"therapist": r.therapist,
				"therapist_name": frappe.db.get_value(
					"Recreation Therapist", r.therapist, "therapist_name"),
				"percent": pct, "bookings": cint(r.bookings),
				"base": round(flt(r.base), 2),
				"amount": round(flt(r.base) * pct / 100, 2)})
	return out


@frappe.whitelist()
@require_perm("Property", "pms_report")
def report(property: str, from_date: str | None = None, to_date: str | None = None) -> dict:
	"""Attendance, memberships, revenue by facility and by customer type,
	and hotel-guest against outside use, for a date range (default: this
	month so far)."""
	from pms_master.authz import assert_property_access
	assert_property_access(property)
	end = getdate(to_date or nowdate())
	start = getdate(from_date or end.replace(day=1))
	if (end - start).days > 366:
		frappe.throw(_("Pick a year or less."))
	visits = frappe.get_all(
		"Recreation Visit",
		filters={"property": property,
		         "started_at": ["between", [f"{start} 00:00:00", f"{end} 23:59:59"]]},
		fields=["facility", "facility_name", "reservation", "customer",
		        "payment_mode", "amount", "tax_amount", "started_at"])
	sold = frappe.get_all(
		"Recreation Membership",
		filters={"property": property, "paid": 1, "starts_on": ["between", [start, end]]},
		fields=["name", "plan", "amount", "tax_amount", "status", "cancelled_on"])
	by_facility: dict[str, dict] = {}
	by_day: dict[str, int] = {}
	use = {"guest": 0, "external": 0}
	revenue = {"guest": 0.0, "external": 0.0, "membership": 0.0}
	for v in visits:
		f = by_facility.setdefault(v.facility_name, {"visits": 0, "revenue": 0.0, "tax": 0.0})
		f["visits"] += 1
		f["revenue"] += flt(v.amount)
		if v.payment_mode == "Cash":
			f["tax"] += flt(v.tax_amount)
		day = str(v.started_at)[:10]
		by_day[day] = by_day.get(day, 0) + 1
		kind = "guest" if v.reservation else "external"
		use[kind] += 1
		revenue[kind] += flt(v.amount)
	names = {f.name: f.facility_name for f in frappe.get_all(
		"Recreation Facility", filters={"property": property}, fields=["name", "facility_name"])}
	cancelled_amount = 0.0
	cancelled_count = 0
	for m in sold:
		if m.status == "Cancelled":
			# the money was taken and kept (no refund flow), but it is not
			# membership revenue; report it separately so the till ties out.
			# Dated cancellations are attributed by the separate query below;
			# legacy rows without cancelled_on fall back to the sale period.
			if not m.get("cancelled_on"):
				cancelled_amount += flt(m.amount)
				cancelled_count += 1
			continue
		revenue["membership"] += flt(m.amount)
		opens = _membership_facilities(m.name, m.plan)
		label = names.get(opens[0]) if len(opens) == 1 else _("Memberships (several facilities)")
		f = by_facility.setdefault(label, {"visits": 0, "revenue": 0.0, "tax": 0.0})
		f["revenue"] += flt(m.amount)
		f["tax"] += flt(m.tax_amount)
	advance_amount = 0.0
	unearned_amount = 0.0
	for m in frappe.get_all(
			"Recreation Membership",
			filters={"property": property, "paid": 1, "status": ["!=", "Cancelled"]},
			fields=["amount", "starts_on", "ends_on"]):
		if getdate(m.starts_on) > end:
			advance_amount += flt(m.amount)
		elif getdate(m.ends_on) > end:
			total_days = (getdate(m.ends_on) - getdate(m.starts_on)).days + 1
			if total_days:
				unearned_amount += flt(m.amount) * (getdate(m.ends_on) - end).days / total_days
	cancelled_rows = frappe.get_all(
		"Recreation Membership",
		filters={"property": property, "paid": 1, "status": "Cancelled",
		         "cancelled_on": ["between", [f"{start} 00:00:00", f"{end} 23:59:59"]]},
		fields=["amount"])
	cancelled_amount += sum(flt(r.amount) for r in cancelled_rows)
	cancelled_count += len(cancelled_rows)
	today = nowdate()
	active = frappe.db.count("Recreation Membership", {
		"property": property, "status": "Active", "starts_on": ["<=", today],
		"ends_on": [">=", today]})
	expired = frappe.db.count("Recreation Membership", {
		"property": property, "status": ["in", ["Active", "Expired"]], "ends_on": ["<", today]})
	expiring = frappe.get_all(
		"Recreation Membership",
		filters={"property": property, "status": "Active",
		         "ends_on": ["between", [today, add_days(today, 7)]]},
		fields=["name", "customer", "customer_name", "plan_name", "ends_on"],
		order_by="ends_on asc")
	for f in by_facility.values():
		f["revenue"] = round(f["revenue"], 2)
		f["tax"] = round(flt(f.get("tax")), 2)
	# GST taken at the desk in the period, on the Finance basis:
	# memberships by sale (creation) date including cancelled-but-kept,
	# cash visits by start time. Revenue above stays before GST.
	membership_tax = flt(frappe.db.sql(
		"""SELECT COALESCE(SUM(tax_amount), 0) FROM `tabRecreation Membership`
		   WHERE property = %(p)s AND paid = 1
		     AND DATE(creation) BETWEEN %(s)s AND %(e)s""",
		{"p": property, "s": start, "e": end})[0][0])
	visit_tax = sum(flt(v.tax_amount) for v in visits if v.payment_mode == "Cash")
	booking_tax = flt(frappe.db.sql(
		"""SELECT COALESCE(SUM(tax_amount), 0) FROM `tabRecreation Booking`
		   WHERE property = %(p)s AND paid = 1 AND IFNULL(refunded, 0) = 0
		     AND payment_mode NOT IN ('Folio', 'Complimentary')
		     AND DATE(creation) BETWEEN %(s)s AND %(e)s""",
		{"p": property, "s": start, "e": end})[0][0])
	tax_collected = round(membership_tax + visit_tax + booking_tax, 2)
	commission = commission_for_period(property, start, end)
	return {
		"from_date": str(start), "to_date": str(end),
		"attendance": {"total": len(visits), "by_day": dict(sorted(by_day.items()))},
		"by_facility": by_facility,
		"use": use,
		"revenue": {**{k: round(v, 2) for k, v in revenue.items()},
		            "external_total": round(revenue["external"] + revenue["membership"], 2),
		            "tax_collected": tax_collected},
		"memberships": {"active": active, "expired": expired, "expiring_soon": expiring,
		                "cancelled_amount": round(cancelled_amount, 2),
		                "cancelled_count": cancelled_count,
		                "advance_amount": round(advance_amount, 2),
		                "unearned_amount": round(unearned_amount, 2)},
		"commission": commission,
	}


@frappe.whitelist()
@require_perm("Property", "pms_membership_ledger", scope={"customer": "Recreation Customer"})
def membership_ledger(customer: str) -> dict:
	"""Everything one customer bought and used, oldest first: each
	membership (and renewal) with its fee, each visit against it with the
	visits left, and what was collected at the desk. Charged and the GST
	snapshot are before-GST (the project-wide basis Finance and the
	Report read); Collected is gross (net + GST actually taken), like
	the receipt total, so it matches the cash received. Owed is the
	gross remainder: charged + tax - collected, per row."""
	cust = frappe.get_doc("Recreation Customer", customer)
	rows = []
	limits = {}
	for m in frappe.get_all(
			"Recreation Membership", filters={"customer": customer},
			fields=["name", "plan", "plan_name", "starts_on", "ends_on", "status",
			        "amount", "tax_amount", "paid", "payment_mode", "renewed_from", "creation", "visits_used",
		        "visit_limit", "facilities_snapshot"]):
		limits[m.name] = _membership_limit(m, m.plan)
		used_count = cint(m.visits_used)
		rows.append({"at": str(m.starts_on), "kind": "Renewal" if m.renewed_from else "Membership",
		             "ref": m.name, "detail": f"{m.plan_name} {m.starts_on} - {m.ends_on}",
		             "status": m.status, "charged": flt(m.amount),
		             "tax_amount": flt(m.tax_amount) if m.paid else 0.0,
		             "collected": round(flt(m.amount) + flt(m.tax_amount), 2) if m.paid else 0.0,
		             "visits_used": used_count,
		             "visits_left": (max(limits[m.name] - used_count, 0)
		                             if limits[m.name] else None)})
	used: dict[str, int] = {}
	for v in frappe.get_all(
			"Recreation Visit", filters={"customer": customer},
			fields=["name", "facility_name", "membership", "payment_mode", "amount",
			        "tax_amount", "collected_amount",
			        "started_at"], order_by="started_at asc"):
		row = {"at": str(v.started_at), "kind": "Visit", "ref": v.name,
		       "detail": v.facility_name, "charged": flt(v.amount),
		       "tax_amount": flt(v.tax_amount) if v.payment_mode in ("Cash", "Prepaid") else 0.0,
		       "collected": (round(flt(v.collected_amount or v.amount)
		                           + flt(v.tax_amount), 2)
		                     if v.payment_mode in ("Cash", "Prepaid") else 0.0)}
		if v.membership:
			used[v.membership] = used.get(v.membership, 0) + 1
			row["membership"] = v.membership
			if limits.get(v.membership):
				row["visits_left"] = max(limits[v.membership] - used[v.membership], 0)
		rows.append(row)
	rows.sort(key=lambda r: r["at"])
	charged = round(sum(r["charged"] for r in rows), 2)
	collected = round(sum(r["collected"] for r in rows), 2)
	owed = round(sum(r["charged"] + r["tax_amount"] - r["collected"]
	                 for r in rows), 2)
	return {"customer": cust.name, "full_name": cust.full_name, "entries": rows,
	        "charged": charged, "collected": collected, "owed": owed}
