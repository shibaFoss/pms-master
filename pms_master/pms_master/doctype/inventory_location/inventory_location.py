import frappe
from frappe import _
from frappe.model.document import Document


class InventoryLocation(Document):
	def validate(self):
		self.location_code = (self.location_code or "").strip()
		if self.is_system:
			return
		if not self.location_code:
			frappe.throw(_("A location needs a code."))
		clash = frappe.db.get_value("Inventory Location", {
			"property": self.property, "location_code": self.location_code,
			"name": ("!=", self.name or "")}, "name")
		if clash:
			frappe.throw(_("Location code {0} already exists at this property.").format(self.location_code))
		if self.parent_location == self.name:
			frappe.throw(_("A location cannot be its own parent."))
		if self.parent_location and frappe.db.get_value(
				"Inventory Location", self.parent_location, "property") != self.property:
			frappe.throw(_("That parent location belongs to another property."))
