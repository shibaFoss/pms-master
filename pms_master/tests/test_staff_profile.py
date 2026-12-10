"""Add Staff profile fields + creator-set password regression tests."""

from __future__ import annotations

import io
import json
from unittest.mock import patch

import frappe
from frappe.auth import MAX_PASSWORD_SIZE
from frappe.utils.password import check_password

from pms_master import staff
from pms_master.tests.audit_fixtures import AuditTestCase, make_property

PROP = "Staff Profile Test Property"
EMAIL = "staff.profile@test.local"
PASSWORD = "Correct Horse Battery Staple! 42"


def _add(email: str, **extra):
	values = {
		"property": PROP,
		"email": email,
		"full_name": "Ada Lovelace",
		"roles": json.dumps(["Front Desk"]),
		"properties": "all",
		"enabled": 1,
		"send_welcome": 0,
		"job_title": "Receptionist",
		"phone": "",
		"user_image": "",
		"password": None,
	}
	values.update(extra)
	return staff.save_staff(**values)


class StaffProfileTest(AuditTestCase):
	properties = (PROP,)

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture setup
		make_property(PROP)

	def tearDown(self):
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture teardown
		super().tearDown()

	def test_phone_profile_picture_and_creator_password(self):
		secret = PASSWORD
		with patch("pms_master.savings.log_action") as audit:
			result = _add(
				EMAIL,
				phone="+91 98765 43210",
				user_image="/files/ada-profile.png",
				password=secret,
				send_welcome=1,  # a supplied password takes precedence
			)
		user = frappe.get_doc("User", EMAIL)
		self.assertEqual(user.phone, "+91 98765 43210")
		self.assertEqual(user.user_image, "/files/ada-profile.png")
		self.assertTrue(check_password(EMAIL, secret, delete_tracker_cache=False))
		with self.assertRaises(frappe.AuthenticationError):
			check_password(EMAIL, "not-the-created-password", delete_tracker_cache=False)
		self.assertFalse(result.get("password"))
		self.assertNotIn(secret, json.dumps(result))
		audit_text = repr(audit.call_args_list)
		self.assertNotIn(secret, audit_text)
		for keyword in ("password", "new_password", "password_confirm", "reset_password_key"):
			self.assertNotIn(keyword + "=" + repr(secret), audit_text)
		self.assertNotIn(secret, repr(audit.call_args_list[0].kwargs.get("before_snapshot")))
		self.assertNotIn(secret, repr(audit.call_args_list[0].kwargs.get("after_snapshot")))

	def test_blank_password_keeps_invitation_option(self):
		from frappe.core.doctype.user.user import User

		with patch.object(User, "send_welcome_mail_to_user") as send_welcome:
			_add("staff.invite@test.local", password="", send_welcome=1)
		send_welcome.assert_called_once()

	def test_admin_password_does_not_send_invitation(self):
		from frappe.core.doctype.user.user import User

		with patch.object(User, "send_welcome_mail_to_user") as send_welcome:
			_add("staff.admin-password@test.local", password=PASSWORD, send_welcome=1)
		send_welcome.assert_not_called()

	def test_password_policy_and_size_are_not_bypassed(self):
		from frappe.core.doctype.user.user import User

		with patch.object(User, "password_strength_test") as policy:
			with patch.object(frappe, "in_test", False):
				_add("staff.policy@test.local", password=PASSWORD)
		policy.assert_called_once()
		with self.assertRaises(frappe.ValidationError):
			_add("staff.too-long@test.local", password="x" * (MAX_PASSWORD_SIZE + 1))
		self.assertFalse(frappe.db.exists("User", "staff.too-long@test.local"))

	def test_existing_blank_password_preserves_and_nonblank_is_rejected(self):
		_add(EMAIL, password=PASSWORD, phone="+1 415 555 0123", user_image="/files/old.png")
		_add(EMAIL, password="", phone="+1 415 555 0199", user_image="/files/new.png")
		self.assertTrue(check_password(EMAIL, PASSWORD, delete_tracker_cache=False))
		self.assertEqual(frappe.db.get_value("User", EMAIL, "phone"), "+1 415 555 0199")
		self.assertEqual(frappe.db.get_value("User", EMAIL, "user_image"), "/files/new.png")
		with self.assertRaises(frappe.ValidationError):
			_add(EMAIL, password="A Different Strong Password! 43")
		self.assertTrue(check_password(EMAIL, PASSWORD, delete_tracker_cache=False))
		with self.assertRaises(frappe.AuthenticationError):
			check_password(EMAIL, "A Different Strong Password! 43", delete_tracker_cache=False)

	def test_omitted_fields_do_not_clear_and_blank_fields_clear(self):
		_add(EMAIL, phone="+1 415 555 0123", user_image="/files/ada.png", password=PASSWORD)
		values = {
			"property": PROP,
			"email": EMAIL,
			"full_name": "Ada Lovelace",
			"roles": json.dumps(["Front Desk"]),
			"properties": "all",
			"enabled": 1,
			"send_welcome": 0,
		}
		staff.save_staff(**values)
		self.assertEqual(frappe.db.get_value("User", EMAIL, "phone"), "+1 415 555 0123")
		self.assertEqual(frappe.db.get_value("User", EMAIL, "user_image"), "/files/ada.png")
		staff.save_staff(**values, phone="", user_image="")
		self.assertEqual(frappe.db.get_value("User", EMAIL, "phone"), "")
		self.assertFalse(frappe.db.get_value("User", EMAIL, "user_image"))

	def test_storekeeper_role_is_assignable_and_sees_hotel_inventory(self):
		from pms_master import api

		assignable = {r["role"]: r["assignable"] for r in staff.staff_roles()}
		self.assertTrue(assignable.get("Storekeeper"))
		admin = frappe.session.user
		try:
			result = _add("staff.storekeeper@test.local",
			              roles=json.dumps(["Storekeeper"]),
			              properties=json.dumps([PROP]))
			self.assertTrue(result["created"])
			listed = {r["user"]: r["roles"] for r in staff.list_staff(PROP)}
			self.assertIn("Storekeeper", listed.get("staff.storekeeper@test.local", []))
			frappe.set_user("staff.storekeeper@test.local")  # nosemgrep: frappe-setuser -- fixture user
			frappe.clear_cache(user="staff.storekeeper@test.local")
			can = api.my_permissions()
			self.assertIn("app_inventory", can.get("Property", []))
		finally:
			frappe.set_user(admin)  # nosemgrep: frappe-setuser -- restore caller


class StaffImageUploadTest(AuditTestCase):
	properties = (PROP,)

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture setup
		make_property(PROP)

	def tearDown(self):
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture teardown
		super().tearDown()

	@staticmethod
	def _png() -> bytes:
		from PIL import Image

		out = io.BytesIO()
		Image.new("RGB", (4, 4), "white").save(out, format="PNG")
		return out.getvalue()

	def _request_with(self, content: bytes, filename: str):
		from werkzeug.datastructures import FileStorage

		self._old_request = getattr(frappe.local, "request", None)
		self._old_request_ip = getattr(frappe.local, "request_ip", None)
		frappe.local.request_ip = "127.0.0.1"
		frappe.local.request = frappe._dict(files={"file": FileStorage(
			stream=io.BytesIO(content), filename=filename, content_type="image/png",
		)})

	def _restore_request(self):
		frappe.local.request = self._old_request
		frappe.local.request_ip = self._old_request_ip

	def test_verified_png_upload_returns_file_url(self):
		self._request_with(self._png(), "ada profile.png")
		try:
			result = staff.upload_staff_image(property=PROP)
		finally:
			self._restore_request()
		self.assertTrue(result["file_url"].startswith("/files/"))
		self.assertTrue(result["file_name"].endswith(".png"))
		self.assertTrue(frappe.db.exists("File", {"file_url": result["file_url"], "is_private": 0}))

	def test_invalid_disguised_extension_and_content_are_rejected(self):
		for content, filename in (
			(b"not a real image", "bad.png"),
			(self._png(), "bad.svg"),
			(self._png(), "bad.jpg"),  # PNG content with a JPEG extension
		):
			self._request_with(content, filename)
			try:
				with self.assertRaises(frappe.ValidationError):
					staff.upload_staff_image(property=PROP)
			finally:
				self._restore_request()
