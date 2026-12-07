"""Hotel Inventory arrives switched off for hotels that already run:
properties with no explicit module list get the old list written down, so
the new module appears only when a hotel turns it on in Settings. New
properties (empty list = all modules) include it, permission-gated."""

import frappe

OLD_MODULES = ("front-desk", "housekeeping", "operations", "fnb", "events",
               "revenue", "finance", "booking-engine", "admin")


def execute():
	for prop in frappe.get_all("Property", filters={"enabled_modules": ("is", "not set")},
	                           pluck="name"):
		frappe.db.set_value("Property", prop, "enabled_modules", ",".join(OLD_MODULES))
	for prop in frappe.get_all("Property", filters={"enabled_modules": ""}, pluck="name"):
		frappe.db.set_value("Property", prop, "enabled_modules", ",".join(OLD_MODULES))
