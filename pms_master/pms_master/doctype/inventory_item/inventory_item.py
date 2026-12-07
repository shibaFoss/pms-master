import frappe
from frappe import _
from frappe.model.document import Document


class InventoryItem(Document):
	def validate(self):
		self.item_code = (self.item_code or "").strip()
		if not self.item_code:
			frappe.throw(_("An item needs a code."))
		clash = frappe.db.get_value("Inventory Item", {
			"property": self.property, "item_code": self.item_code,
			"name": ("!=", self.name or "")}, "name")
		if clash:
			frappe.throw(_("Item code {0} already exists at this property.").format(self.item_code))
		for field in ("base_uom", "purchase_uom", "issue_uom"):
			value = self.get(field)
			if value and frappe.db.get_value("Inventory UOM", value, "property") != self.property:
				frappe.throw(_("{0} belongs to another property.").format(value))
		if self.category and frappe.db.get_value("Inventory Category", self.category, "property") != self.property:
			frappe.throw(_("That category belongs to another property."))
		if self.default_supplier and frappe.db.get_value("Vendor", self.default_supplier, "property") != self.property:
			frappe.throw(_("That supplier belongs to another property."))
