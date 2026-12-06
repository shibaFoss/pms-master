# Copyright (c) 2026, PMS Master and contributors
# For license information, please see license.txt

from frappe.model.document import Document


class ERPNextSyncLog(Document):
	"""What PMS Master posted to ERPNext, one row per business date, supplier
	bill or supplier payment: pms_master.erpnext_bridge keys on it so nothing
	posts twice."""
