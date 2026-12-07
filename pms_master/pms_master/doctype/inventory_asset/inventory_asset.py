import frappe
from frappe import _
from frappe.model.document import Document


class InventoryAsset(Document):
	def validate(self):
		self.serial_number = (self.serial_number or "").strip() or None
		if self.serial_number:
			clash = frappe.db.get_value("Inventory Asset", {
				"property": self.property, "serial_number": self.serial_number,
				"name": ("!=", self.name or "")}, "name")
			if clash:
				frappe.throw(_("Serial number {0} is already registered here.").format(self.serial_number))
