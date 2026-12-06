# Copyright (c) 2026, PMS Master and contributors
# For license information, please see license.txt

from frappe.model.document import Document


class DailyKPISnapshot(Document):
	"""One business date's closing figures, written once by the night audit
	(pms_master.reports.write_kpi_snapshot). Read it with pms_master.reports.kpi_snapshots."""
