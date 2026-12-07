import frappe
from frappe import _
from frappe.model.document import Document


class InventoryUOM(Document):
	def validate(self):
		self.uom_code = (self.uom_code or "").strip()
		if not self.uom_code:
			frappe.throw(_("A unit needs a code."))
		clash = frappe.db.get_value("Inventory UOM", {
			"property": self.property, "uom_code": self.uom_code,
			"name": ("!=", self.name or "")}, "name")
		if clash:
			frappe.throw(_("Unit code {0} already exists at this property.").format(self.uom_code))
