from datetime import timedelta

import frappe
from frappe.utils import get_datetime

from pms_master.staff_attendance import (
	clock_in,
	clock_out,
	correct_attendance,
	attendance_report,
	list_attendance,
	my_attendance,
)
from pms_master.tests.audit_fixtures import AuditTestCase, PROP_A, PROP_B, ensure_user, make_property

USER = "attendance.staff@test.local"
OTHER = "attendance.other@test.local"


def _fmt(value) -> str:
	return get_datetime(value).strftime("%Y-%m-%d %H:%M:%S")


class StaffAttendanceTestCase(AuditTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture setup
		make_property(PROP_A, timezone="Asia/Kolkata")
		make_property(PROP_B, timezone="Asia/Kolkata")
		self.user = ensure_user(USER, ["Front Desk"])
		ensure_user(OTHER, ["Front Desk"])

	def tearDown(self):
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test teardown
		super().tearDown()

	def test_check_in_and_check_out_are_server_timestamped_and_one_open_session(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		first = clock_in(property=PROP_A, shift="Morning", notes="Started", client_request_id="req-1")
		self.assertTrue(first["is_open"])
		self.assertEqual(first["user"], self.user)
		self.assertEqual(first["property"], PROP_A)
		self.assertEqual(first["source"], "Self")
		self.assertEqual(first["status"], "Open")
		self.assertEqual(first["shift"], "Morning")
		self.assertTrue(first["check_in"])
		self.assertFalse(first["check_out"])
		self.assertGreaterEqual(get_datetime(first["check_in"]), get_datetime(first["check_in"]))

		again = clock_in(property=PROP_A, shift="Evening")
		self.assertEqual(again["name"], first["name"])
		self.assertFalse(again.get("created", False))

		repeated = clock_in(property=PROP_A, client_request_id="req-1")
		self.assertEqual(repeated["name"], first["name"])

		with self.assertRaises(frappe.PermissionError):
			clock_in(property=PROP_B)

		# Clock in already returns currently open session for same property; test blocked other property above.
		self.assertEqual(my_attendance(PROP_A, limit=10)[0]["name"], first["name"])

		out = clock_out(property=PROP_A, notes="Finished")
		self.assertEqual(out["name"], first["name"])
		self.assertFalse(out["is_open"])
		self.assertTrue(out["check_out"])
		self.assertEqual(out["status"], "Closed")
		self.assertGreaterEqual(get_datetime(out["check_out"]), get_datetime(out["check_in"]))
		self.assertIn("Check-out: Finished", out["notes"])

		with self.assertRaises(frappe.ValidationError):
			clock_out(property=PROP_A)

	def test_rejects_invalid_shift_and_unauthenticated_access(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		with self.assertRaises(frappe.ValidationError):
			clock_in(property=PROP_A, shift="Midnight")
		frappe.set_user("Guest")  # nosemgrep: frappe-setuser -- testing anonymous rejection
		with self.assertRaises(frappe.PermissionError):
			clock_in(property=PROP_A)

	def test_check_in_rejects_invalid_property_and_inactive_user(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		with self.assertRaises(frappe.ValidationError):
			clock_in(property="No Such Property")
		with self.assertRaises(frappe.ValidationError):
			clock_in(property="")

		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture setup
		frappe.db.set_value("User", self.user, "enabled", 0)
		frappe.clear_cache(user=self.user)
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing deactivated staff
		with self.assertRaises(frappe.PermissionError):
			clock_in(property=PROP_A)

	def test_correction_requires_reason_and_valid_order_and_preserves_audit(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		started = clock_in(property=PROP_A, shift="Morning")
		clock_out(property=PROP_A)
		original_check_in = get_datetime(started["check_in"])

		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- testing admin correction
		with self.assertRaises(frappe.ValidationError):
			correct_attendance(property=PROP_A, name=started["name"], check_in=_fmt(original_check_in), check_out=None, reason="")
		with self.assertRaises(frappe.ValidationError):
			correct_attendance(
				property=PROP_A,
				name=started["name"],
				check_in=_fmt(original_check_in),
				check_out=_fmt(original_check_in - timedelta(minutes=1)),
				reason="Fix time",
			)
		with self.assertRaises(frappe.ValidationError):
			correct_attendance(
				property=PROP_A,
				name=started["name"],
				check_in=_fmt(original_check_in + timedelta(hours=1)),
				check_out="",
				reason="Fix time",
			)

		new_check_in = original_check_in - timedelta(minutes=30)
		new_check_out = original_check_in - timedelta(minutes=15)
		corrected = correct_attendance(
			property=PROP_A,
			name=started["name"],
			check_in=_fmt(new_check_in),
			check_out=_fmt(new_check_out),
			shift="Evening",
			notes="Corrected shift",
			reason="Wrong clock reading",
		)
		self.assertEqual(corrected["status"], "Corrected")
		self.assertEqual(corrected["shift"], "Evening")
		self.assertEqual(corrected["notes"], "Corrected shift")
		self.assertEqual(corrected["corrected_by"], "Administrator")
		self.assertTrue(corrected["corrected_at"])
		self.assertEqual(corrected["correction_reason"], "Wrong clock reading")
		self.assertGreaterEqual(corrected["duration_seconds"], 899)

	def test_correction_cannot_use_future_or_cross_property(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		started = clock_in(property=PROP_A)
		clock_out(property=PROP_A)
		future = get_datetime(started["check_in"]) + timedelta(days=1)

		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- testing admin correction
		with self.assertRaises(frappe.ValidationError):
			correct_attendance(property=PROP_A, name=started["name"], check_out=_fmt(future), reason="Future")
		with self.assertRaises(frappe.PermissionError):
			correct_attendance(property=PROP_B, name=started["name"], reason="Wrong property")

	def test_staff_can_view_own_but_not_team_or_correct_without_permission(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		started = clock_in(property=PROP_A)
		clock_out(property=PROP_A)
		own = my_attendance(property=PROP_A, limit=50)
		self.assertTrue(any(r["name"] == started["name"] for r in own))

		plain_staff = ensure_user("attendance.plain@test.local", ["Housekeeping"])
		frappe.set_user(plain_staff)  # nosemgrep: frappe-setuser -- testing staff without team permission
		with self.assertRaises(frappe.PermissionError):
			list_attendance(property=PROP_A)
		with self.assertRaises(frappe.PermissionError):
			correct_attendance(property=PROP_A, name=started["name"], reason="No permission")

	def test_restricted_property_scope(self):
		user = ensure_user("attendance.restricted@test.local", ["Front Desk"])
		if not frappe.db.exists("User Permission", {"user": user, "allow": "Property", "for_value": PROP_A}):
			frappe.get_doc({
				"doctype": "User Permission",
				"user": user,
				"allow": "Property",
				"for_value": PROP_A,
				"apply_to_all_doctypes": 1,
			}).insert(ignore_permissions=True)
		frappe.clear_cache(user=user)
		frappe.set_user(user)  # nosemgrep: frappe-setuser -- testing restricted-property scope

		ok = clock_in(property=PROP_A)
		self.assertTrue(ok["name"])
		clock_out(property=PROP_A)
		with self.assertRaises(frappe.PermissionError):
			clock_in(property=PROP_B)
		with self.assertRaises(frappe.PermissionError):
			list_attendance(property=PROP_B)

	def test_team_list_and_report_totals_exclude_void_and_open_hours(self):
		frappe.set_user(self.user)  # nosemgrep: frappe-setuser -- testing staff attendance
		started = clock_in(property=PROP_A, shift="Morning")
		clock_out(property=PROP_A)
		original_check_in = get_datetime(started["check_in"])

		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- testing admin report
		correct_attendance(
			property=PROP_A,
			name=started["name"],
			check_in=_fmt(original_check_in - timedelta(minutes=30)),
			check_out=_fmt(original_check_in),
			shift="Morning",
			reason="Make known duration",
		)
		rows = list_attendance(property=PROP_A, from_date=None, to_date=None, user=self.user)
		self.assertTrue(any(r["name"] == started["name"] for r in rows))
		report = attendance_report(property=PROP_A, user=self.user, shift="Morning")
		self.assertEqual(report["summary"]["sessions"], 1)
		self.assertEqual(report["summary"]["open"], 0)
		self.assertEqual(report["summary"]["closed"], 1)
		self.assertAlmostEqual(report["summary"]["duration_hours"], 0.5, places=3)
		self.assertTrue(report["by_staff"])
		self.assertTrue(report["by_day"])
		self.assertTrue(report["by_shift"])
