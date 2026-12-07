"""Staff attendance — server-owned check in/out, corrections and property reports."""

from __future__ import annotations

from datetime import datetime

import frappe
from frappe import _
from frappe.utils import get_datetime, getdate, now_datetime

from pms_master.authz import assert_property_access, require_perm, restricted_properties

DOCTYPE = "Staff Attendance"
SHIFTS = ("", "Morning", "Evening", "Night")
STATUSES = ("Open", "Closed", "Corrected", "Void")
MAX_NOTES = 5000
MAX_REASON = 2000


def _throw(message: str, permission: bool = False) -> None:
	frappe.throw(_(message), frappe.PermissionError if permission else frappe.ValidationError)


def _clean_text(value, limit: int) -> str:
	return str(value or "").strip()[:limit]


def _property(property: str) -> None:
	if not property or not frappe.db.exists("Property", property):
		_throw("Unknown property.")
	assert_property_access(property)


def _assert_user(user: str, property: str) -> None:
	if not user or not frappe.db.exists("User", user):
		_throw("Unknown staff member.", permission=True)
	row = frappe.db.get_value("User", user, ["enabled", "user_type"], as_dict=True) or {}
	if not row.get("enabled"):
		_throw("That staff member is deactivated.", permission=True)
	if row.get("user_type") not in (None, "", "System User"):
		_throw("That account is not a staff member.", permission=True)
	allowed = restricted_properties(user=user)
	if allowed is not None and property not in allowed:
		_throw("That staff member cannot access this property.", permission=True)


def _user_full_name(user: str) -> str:
	return frappe.db.get_value("User", user, "full_name") or user


def _property_timezone(property: str) -> str:
	return (frappe.db.get_value("Property", property, "timezone") or "").strip()


def _property_local(property: str, value) -> datetime:
	"""Convert a server naive datetime to property-local naive wall time."""
	dt = get_datetime(value)
	tz_name = _property_timezone(property)
	if not tz_name:
		return dt
	try:
		from frappe.utils import get_system_timezone
		from zoneinfo import ZoneInfo

		site = get_system_timezone()
		if not site or site == tz_name:
			return dt
		return (
			dt.replace(tzinfo=ZoneInfo(site))
			.astimezone(ZoneInfo(tz_name))
			.replace(tzinfo=None)
		)
	except Exception:
		return dt


def _work_date(property: str, check_in: datetime) -> str:
	return _property_local(property, check_in).date().isoformat()


def _valid_shift(shift: str) -> str:
	shift = (shift or "").strip()
	if shift not in SHIFTS:
		_throw("Shift must be Morning, Evening, Night, or blank.")
	return shift


def _check_timestamps(check_in: datetime, check_out: datetime | None, now: datetime) -> None:
	if check_in > now:
		_throw("Check in cannot be in the future.")
	if check_out is not None:
		if check_out > now:
			_throw("Check out cannot be in the future.")
		if check_out <= check_in:
			_throw("Check out must be after check in.")


def _open_name(user: str, for_update: bool = False) -> str | None:
	if for_update:
		rows = frappe.db.sql(
			"SELECT name FROM `tabStaff Attendance` WHERE `open_key` = %s FOR UPDATE",
			(user,),
		)
		return rows[0][0] if rows else None
	return frappe.db.get_value(DOCTYPE, {"open_key": user}, "name")


def _open_doc(user: str, for_update: bool = False):
	name = _open_name(user, for_update=for_update)
	return frappe.get_doc(DOCTYPE, name) if name else None


def _record(property: str, name: str):
	if not name:
		_throw("Attendance record is required.")
	doc = frappe.get_doc(DOCTYPE, name)
	if doc.property != property:
		_throw("Attendance record belongs to another property.", permission=True)
	assert_property_access(doc.property)
	return doc


def _snapshot(doc) -> dict:
	return {
		"name": doc.name,
		"property": doc.property,
		"user": doc.user,
		"staff_name": doc.staff_name,
		"work_date": str(doc.work_date or ""),
		"shift": doc.shift or "",
		"check_in": str(doc.check_in or ""),
		"check_out": str(doc.check_out or ""),
		"status": doc.status or "",
		"source": doc.source or "",
		"notes": doc.notes or "",
		"corrected_by": doc.get("corrected_by") or "",
		"corrected_at": str(doc.get("corrected_at") or ""),
		"correction_reason": doc.get("correction_reason") or "",
	}


def _duration_seconds(doc) -> int:
	if not doc.check_in or not doc.check_out:
		return 0
	start = get_datetime(doc.check_in)
	end = get_datetime(doc.check_out)
	return max(0, int((end - start).total_seconds()))


def _payload(doc, created: bool | None = None) -> dict:
	out = _snapshot(doc)
	out["duration_seconds"] = _duration_seconds(doc)
	out["duration_hours"] = round(out["duration_seconds"] / 3600, 4)
	out["is_open"] = bool(doc.check_in and not doc.check_out and doc.status == "Open")
	out["property_name"] = frappe.db.get_value("Property", doc.property, "property_name") or doc.property
	out["timezone"] = _property_timezone(doc.property)
	if created is not None:
		out["created"] = created
	return out


def _log(action: str, doc, before=None, after=None, reason: str = "") -> None:
	from pms_master.savings import log_action

	log_action(
		action,
		DOCTYPE,
		doc.name,
		property=doc.property,
		rationale=reason or f"{action} for {doc.user}",
		before_snapshot=before,
		after_snapshot=after,
	)


def _save(doc, ignore_permissions=True) -> None:
	doc.save(ignore_permissions=ignore_permissions)


@frappe.whitelist(methods=["POST"])
@require_perm(DOCTYPE, "create")
def clock_in(property: str, shift: str | None = None, notes: str | None = None,
             client_request_id: str | None = None) -> dict:
	"""Start one server-timestamped attendance session for the signed-in staff member."""
	_property(property)
	me = frappe.session.user
	_assert_user(me, property)
	shift = _valid_shift(shift or "")
	clean_notes = _clean_text(notes, MAX_NOTES)
	request_id = _clean_text(client_request_id, 140)

	if request_id:
		existing_name = frappe.db.get_value(DOCTYPE, {"client_request_id": request_id}, "name")
		if existing_name:
			existing = frappe.get_doc(DOCTYPE, existing_name)
			if existing.user == me and existing.property == property:
				return _payload(existing, created=False)
			_throw("That request id has already been used.", permission=True)

	already_open = _open_doc(me, for_update=True)
	if already_open:
		if already_open.property == property:
			return _payload(already_open, created=False)
		_throw("You are already checked in at another property.", permission=True)

	now = now_datetime()
	doc = frappe.get_doc({
		"doctype": DOCTYPE,
		"property": property,
		"user": me,
		"staff_name": _user_full_name(me),
		"work_date": _work_date(property, now),
		"shift": shift,
		"check_in": now,
		"check_out": None,
		"status": "Open",
		"source": "Self",
		"notes": clean_notes,
		"client_request_id": request_id,
		"open_key": me,
	})
	try:
		doc.insert(ignore_permissions=True)
	except frappe.exceptions.DuplicateEntryError:
		currently_open = _open_doc(me)
		if currently_open and currently_open.property == property:
			return _payload(currently_open, created=False)
		raise
	_log("staff_attendance_check_in", doc, after=_snapshot(doc))
	return _payload(doc, created=True)


@frappe.whitelist(methods=["POST"])
@require_perm(DOCTYPE, "write")
def clock_out(property: str, notes: str | None = None, client_request_id: str | None = None) -> dict:
	"""Close the signed-in staff member's currently open session."""
	_property(property)
	me = frappe.session.user
	_assert_user(me, property)
	doc = _open_doc(me, for_update=True)
	if not doc:
		_throw("You are not checked in.")
	if doc.property != property:
		_throw("You are checked in at another property.", permission=True)

	before = _snapshot(doc)
	now = now_datetime()
	check_in = get_datetime(doc.check_in)
	_check_timestamps(check_in, now, now)
	doc.check_out = now
	doc.status = "Closed"
	doc.open_key = None
	clean_notes = _clean_text(notes, MAX_NOTES)
	if clean_notes:
		current = (doc.notes or "").strip()
		doc.notes = f"{current}\nCheck-out: {clean_notes}".strip()[:MAX_NOTES]
	if client_request_id:
		doc.client_request_id = doc.client_request_id or _clean_text(client_request_id, 140)
	_save(doc)
	_log("staff_attendance_check_out", doc, before=before, after=_snapshot(doc))
	return _payload(doc, created=False)


@frappe.whitelist(methods=["POST"])
@require_perm(DOCTYPE, "correct")
def correct_attendance(property: str, name: str, check_in: str | None = None,
                       check_out: str | None = None, shift: str | None = None,
                       notes: str | None = None, reason: str = "") -> dict:
	"""Auditable correction; never silently overwrite attendance or delete history."""
	_property(property)
	reason = _clean_text(reason, MAX_REASON)
	if not reason:
		_throw("A correction reason is required.")
	doc = _record(property, name)
	before = _snapshot(doc)
	now = now_datetime()

	new_check_in = get_datetime(check_in) if check_in not in (None, "") else get_datetime(doc.check_in)
	if check_in == "":
		_throw("Check in cannot be blank.")
	if check_out is None:
		new_check_out = get_datetime(doc.check_out) if doc.check_out else None
	elif check_out == "":
		new_check_out = None
	else:
		new_check_out = get_datetime(check_out)

	_check_timestamps(new_check_in, new_check_out, now)
	new_shift = _valid_shift((doc.shift or "") if shift is None else shift)
	doc.check_in = new_check_in
	doc.check_out = new_check_out
	doc.shift = new_shift
	doc.work_date = _work_date(property, new_check_in)
	if notes is not None:
		doc.notes = _clean_text(notes, MAX_NOTES)
	if new_check_out:
		doc.status = "Corrected" if doc.status != "Void" else "Void"
		doc.open_key = None
	else:
		other_open = _open_name(doc.user)
		if other_open and other_open != doc.name:
			_throw("That staff member already has another open session.")
		if doc.status != "Void":
			doc.status = "Open"
		doc.open_key = None if doc.status == "Void" else doc.user

	doc.corrected_by = frappe.session.user
	doc.corrected_at = now
	doc.correction_reason = reason
	_save(doc)
	_log("staff_attendance_corrected", doc, before=before, after=_snapshot(doc), reason=reason)
	return _payload(doc)


def _query(property: str, from_date=None, to_date=None, user: str | None = None,
           shift: str | None = None, status: str | None = None,
           limit: int = 200, start: int = 0) -> list[dict]:
	conditions = [["property", "=", property]]
	if from_date:
		conditions.append(["work_date", ">=", getdate(from_date).isoformat()])
	if to_date:
		conditions.append(["work_date", "<=", getdate(to_date).isoformat()])
	if user:
		conditions.append(["user", "=", user])
	if shift:
		conditions.append(["shift", "=", _valid_shift(shift)])
	if status:
		if status not in STATUSES:
			_throw("Unknown attendance status.")
		conditions.append(["status", "=", status])
	limit = max(1, min(int(limit or 200), 1000))
	start = max(0, int(start or 0))
	rows = frappe.get_all(
		DOCTYPE,
		filters=conditions,
		fields=[
			"name", "property", "user", "staff_name", "work_date", "shift",
			"check_in", "check_out", "status", "source", "notes", "corrected_by",
			"corrected_at", "correction_reason", "creation", "modified",
		],
		order_by="check_in desc",
		limit_start=start,
		limit_page_length=limit,
	)
	return [_payload(frappe.get_doc(DOCTYPE, row.name)) for row in rows]


@frappe.whitelist()
@require_perm(DOCTYPE, "read")
def my_attendance(property: str, from_date=None, to_date=None, shift: str | None = None,
                  status: str | None = None, limit: int = 200, start: int = 0) -> list[dict]:
	"""Signed-in staff member's attendance history for one permitted property."""
	_property(property)
	return _query(
		property,
		from_date=from_date,
		to_date=to_date,
		user=frappe.session.user,
		shift=shift or None,
		status=status or None,
		limit=limit,
		start=start,
	)


@frappe.whitelist()
@require_perm(DOCTYPE, "view_all")
def list_attendance(property: str, from_date=None, to_date=None, user: str | None = None,
                    shift: str | None = None, status: str | None = None,
                    limit: int = 200, start: int = 0) -> list[dict]:
	"""Permitted-property attendance list for admins, supervisors and finance."""
	_property(property)
	return _query(property, from_date, to_date, user or None, shift or None, status or None, limit, start)


@frappe.whitelist()
@require_perm(DOCTYPE, "view_all")
def staff_presence(property: str) -> dict:
	"""Currently checked in, checked out today, and not checked in at this property."""
	_property(property)
	today = _property_local(property, now_datetime()).date().isoformat()
	staff = staff_options(property)
	checked_in_rows = _query(property, status="Open", limit=1000)
	checked_in_names = {r["user"] for r in checked_in_rows if r["is_open"]}
	today_rows = _query(property, from_date=today, to_date=today, limit=1000)
	checked_out_names = {r["user"] for r in today_rows if r["check_out"] and r["status"] != "Void"}
	checked_in = [s for s in staff if s["user"] in checked_in_names]
	not_checked_in = [s for s in staff if s["user"] not in checked_in_names and s["user"] not in checked_out_names]
	checked_out = [s for s in staff if s["user"] in checked_out_names and s["user"] not in checked_in_names]
	return {"checked_in": checked_in, "checked_out": checked_out, "not_checked_in": not_checked_in}


@frappe.whitelist()
@require_perm(DOCTYPE, "view_all")
def staff_options(property: str) -> list[dict]:
	"""Staff names for permitted-property admin filters and corrections."""
	_property(property)
	from pms_master.agents_api import _property_staff

	names = set(_property_staff(property))
	me = frappe.session.user
	if me != "Guest":
		names.add(me)
	out = []
	for user in sorted(names):
		if not user or user in ("Administrator", "Guest"):
			continue
		if not frappe.db.get_value("User", user, "enabled"):
			continue
		allowed = restricted_properties(user=user)
		if allowed is not None and property not in allowed and user != me:
			continue
		out.append({"user": user, "full_name": _user_full_name(user)})
	return out


@frappe.whitelist()
@require_perm(DOCTYPE, "view_all")
def attendance_report(property: str, from_date=None, to_date=None, user: str | None = None,
                      shift: str | None = None) -> dict:
	"""Daily + per-staff + per-shift totals; open sessions are not counted as worked time."""
	_property(property)
	records = _query(property, from_date, to_date, user or None, shift or None, status=None, limit=1000)
	active = [r for r in records if r["status"] != "Void"]
	closed = [r for r in active if r["check_out"]]

	def bucket(key_fn):
		groups: dict[str, dict] = {}
		for row in active:
			key = key_fn(row) or "(blank)"
			group = groups.setdefault(key, {"key": key, "sessions": 0, "open": 0, "duration_seconds": 0})
			group["sessions"] += 1
			group["open"] += int(row["is_open"])
			group["duration_seconds"] += row["duration_seconds"]
		for group in groups.values():
			group["duration_hours"] = round(group.pop("duration_seconds") / 3600, 4)
		return sorted(groups.values(), key=lambda g: g["key"])

	summary = {
		"sessions": len(active),
		"open": len(active) - len(closed),
		"closed": len(closed),
		"void": len(records) - len(active),
		"corrected": len([r for r in active if r["status"] == "Corrected"]),
		"duration_seconds": sum(r["duration_seconds"] for r in active),
	}
	summary["duration_hours"] = round(summary["duration_seconds"] / 3600, 4)
	return {
		"summary": summary,
		"records": records,
		"by_day": bucket(lambda r: r["work_date"]),
		"by_staff": bucket(lambda r: r["staff_name"] or r["user"]),
		"by_shift": bucket(lambda r: r["shift"] or "(blank)"),
	}
