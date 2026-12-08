"""Marketplace is restricted to site Administration."""

import frappe
from frappe.tests import IntegrationTestCase

from pms_master import marketplace


PROPERTY = "TEST Marketplace Administration"
DENIED_ROLES = (
	"Front Desk",
	"Finance",
	"Revenue Manager",
	"Housekeeping",
	"Housekeeping Supervisor",
	"F&B Manager",
	"PMS Master Agent",
	"Hotel Admin",
	"Owner",
)


def _user(email: str, *roles: str) -> str:
	if not frappe.db.exists("User", email):
		frappe.get_doc({
			"doctype": "User",
			"email": email,
			"first_name": email.split("@")[0],
			"enabled": 1,
			"user_type": "System User",
			"send_welcome_email": 0,
			"roles": [{"role": role} for role in roles],
		}).insert(ignore_permissions=True)
	frappe.clear_cache(user=email)
	return email


def _property(name: str) -> str:
	if frappe.db.exists("Property", name):
		return name
	doc = frappe.get_doc({"doctype": "Property", "property_name": name})
	doc.insert(ignore_permissions=True)
	return doc.name


class MarketplaceAdministrationOnlyTestCase(IntegrationTestCase):
	def setUp(self):
		self.original_user = frappe.session.user
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture setup
		self.property = _property(PROPERTY)

	def tearDown(self):
		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture teardown
		frappe.db.rollback()
		frappe.clear_cache()
		frappe.set_user(self.original_user)  # nosemgrep: frappe-setuser -- restore caller

	def test_registry_is_administration_only(self):
		self.assertEqual(marketplace.registry._pms_master_perm, ("Property", "view_marketplace"))
		self.assertIn("Administrator", marketplace.registry._pms_master_roles)
		self.assertIn("System Manager", marketplace.registry._pms_master_roles)
		self.assertNotIn("Hotel Admin", marketplace.registry._pms_master_roles)

		frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test role under check
		self.assertIsInstance(marketplace.registry(property=self.property), list)

		for role in ("System Manager", *DENIED_ROLES):
			with self.subTest(role=role):
				email = f"marketplace.{role.lower().replace(' ', '').replace('&', '')}@test.local"
				frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- create test role
				user = _user(email, role)
				frappe.set_user(user)  # nosemgrep: frappe-setuser -- test role under check
				if role == "System Manager":
					self.assertIsInstance(marketplace.registry(property=self.property), list)
				else:
					with self.assertRaises(frappe.PermissionError):
						marketplace.registry(property=self.property)

	def test_enterprise_enquiry_requires_view_marketplace(self):
		self.assertEqual(
			marketplace.enterprise_enquiry._pms_master_perm,
			("Property", "view_marketplace"),
		)
		self.assertNotIn("Hotel Admin", marketplace.enterprise_enquiry._pms_master_roles)
		self.assertNotIn("Front Desk", marketplace.enterprise_enquiry._pms_master_roles)
		self.assertIn("Administrator", marketplace.enterprise_enquiry._pms_master_roles)
		self.assertIn("System Manager", marketplace.enterprise_enquiry._pms_master_roles)
