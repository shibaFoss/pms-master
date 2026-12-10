app_name = "pms_master"
app_title = "PMS Master"
app_publisher = "HeyKoala"
app_description = (
	"Open-source, AI-native hotel PMS — front desk, direct booking, "
	"housekeeping, folios and GST billing, with an MCP tool layer so AI "
	"agents can run the property."
)
app_email = "hello@pms-master.example.com"
app_license = "apache-2.0"

# Branding shown in the Desk navbar, app switcher and marketplace listing.
app_logo_url = "/assets/pms_master/pms-master.svg"
app_icon = "octicon octicon-home"
app_color = "#102f56"

# The product UI is the React SPA at /pms-master; surface it in the Apps launcher
# (and the /apps grid) so users land on it instead of the Desk.
add_to_apps_screen = [
	{
		"name": "pms_master",
		"logo": "/assets/pms_master/pms-master.svg",
		"title": "PMS Master",
		"route": "/pms-master",
	}
]

# Automated end-of-day: post room charges, flag no-shows, per property.
scheduler_events = {
	"cron": {
		"0 * * * *": [
			"pms_master.channel_manager.push_all_ari",
			# custom reports with Daily/Weekly email schedule
			"pms_master.custom_reports.run_scheduled_custom_reports",
			# online exchange rates for the business date (off unless a
			# property turns on fx_auto_fetch; only fills missing rates)
			"pms_master.ledger.auto_fetch_exchange_rates",
		],
		# 09:00 - send self check-in links to upcoming arrivals, for properties
		# that turned the setting on (a plain automation, not an agent)
		# (and company payment reminders, off unless a property turns them on)
		"0 9 * * *": ["pms_master.prearrival.run_prearrival_outreach",
		              "pms_master.statements.run_payment_reminders"],
		# every 15 min - escalate overdue housekeeping tasks up the ladder;
		# also release expired Held / Pending Payment reservations (ADR-006)
		# and, past the property's release time, today's non-guaranteed
		# arrivals (no-show policy, off unless a release time is set)
		# also close the day: the night audit runs per property at its own
		# night_audit_time on its own clock (default 03:00), one date a tick
		"*/15 * * * *": [
			"pms_master.folio.nightly_audit_all_properties",
			"pms_master.housekeeping.escalate_overdue_tasks",
			"pms_master.reservation_state.expire_holds",
			# group blocks past their cutoff give unpicked rooms back to sale
			"pms_master.group_blocks.release_expired_blocks",
			"pms_master.no_show.release_non_guaranteed_arrivals",
			# properties that check arrivals in / departures out by themselves
			# (off unless a property turns it on)
			"pms_master.auto_stay.run_auto_stays",
			# day-use past planned ETD → front-desk bell once per stay
			"pms_master.day_use.alert_overdue_day_use",
		],
		# 08:30 - the banquet team's morning list: follow-ups gone quiet,
		# tentative holds about to lapse, payments due, event orders missing
		"30 8 * * *": ["pms_master.banquet.run_banquet_reminders"],
		# 04:15 - wipe the public demo so it cannot be used as a live PMS
		# (no-op unless pms_master_demo_mode is on and the site is a playground)
		"15 4 * * *": ["pms_master.scripts.reset_demo.scheduled"],
		# 03:20 - Rate calendar prices of nights long past
		"20 3 * * *": ["pms_master.rates.expire_past_night_prices"],
		# 03:30 - storage limitation (DPDP s.8(7)): erase guests idle past
		# their property's retention period
		"30 3 * * *": ["pms_master.privacy.apply_retention",
		               # recreation memberships past their last day (#632)
		               "pms_master.recreation.expire_memberships"],
		# 03:40 - the same for conversations: WhatsApp message text and AI
		# assistant chats past the property's message retention period
		"40 3 * * *": ["pms_master.privacy.apply_message_retention"],
		# 03:50 - finished kitchen print jobs (guest names on the ticket)
		# are kept a week for reprints, then dropped
		"50 3 * * *": ["pms_master.printing.purge_old_jobs"],
		# 03:55 - bell notifications are kept 30 days, then dropped
		"55 3 * * *": ["pms_master.notifications.purge_old"],
		# 04:45 - drop old pms-master.example.com Hosting Enquiry leads (default 24 months;
		# Won / converted stays; site_config hosting_enquiry_retention_months)
		"45 4 * * *": ["pms_master.hosting_enquiry_retention.purge_expired_hosting_enquiries"],
		# 06:00 and 18:00 - warm the GitHub latest-release cache for the update nag
		"0 6,18 * * *": ["pms_master.health.poll_github_releases"],
		# 05:35 - the anonymous install heartbeat (#657); off in Settings,
		# or with PMS_MASTER_TELEMETRY=0 / DO_NOT_TRACK=1 / pms_master_telemetry: 0
		# ponytail: one fixed minute for every install; add jitter if the endpoint sees bursts
		"35 5 * * *": ["pms_master.telemetry.send_heartbeat"],
		# every minute - outbound webhook retries that are due (backoff), and
		# the ARI outbox: what waited for its batch window, pause or retry
		"* * * * *": ["pms_master.webhooks.retry_due", "pms_master.channel_ari.enqueue_ari_flushes"],
		# every 5 min - unacknowledged OTA bookings, in case a webhook was lost
		"*/5 * * * *": ["pms_master.channel_manager.pull_all_bookings"],
		# 06:20 - the ARI outbox's nightly sweep: only differences (the day
		# entering the 500-day horizon, what a trigger missed); never a full
		# sync on a timer
		"20 6 * * *": ["pms_master.channel_ari.nightly_sweep"],
	},
}

# DPDP Rules: keep logs of access to personal data for at least one year
# (Frappe's own defaults are 30 and 90 days).
default_log_clearing_doctypes = {
	"Access Log": [365],
	"Activity Log": [365],
}

# Apps
# ------------------

required_apps = ["payments"]

# Localization packs by country (regional_overrides style). A future
# pms_master_uae APP declares its own to claim "United Arab Emirates".
pms_master_localization = {
	"India": "pms_master.localization.india",
	"Indonesia": "pms_master.localization.indonesia",
	"Thailand": "pms_master.localization.thailand",
	"Malaysia": "pms_master.localization.malaysia",
	"United Arab Emirates": "pms_master.localization.uae",
	"Saudi Arabia": "pms_master.localization.saudi",
	"Brazil": "pms_master.localization.brazil",
	"Brasil": "pms_master.localization.brazil",
	"Nicaragua": "pms_master.localization.nicaragua",
	"Germany": "pms_master.localization.germany",
	"Philippines": "pms_master.localization.philippines",
	"China": "pms_master.localization.china",
}

# Served single-page app
# -----------------------
# The React front-end mounts at /pms-master and owns all client-side routes
# (front desk, booking engine, housekeeping, self check-in). The `pms_master` www
# page (pms_master/www/pms_master.py) serves the built shell with the CSRF token
# injected; every deep link falls through to it so browser refresh works.
website_route_rules = [
	{"from_route": "/pms-master", "to_route": "pms_master"},
	{"from_route": "/pms-master/<path:app_path>", "to_route": "pms_master"},
]

# Clean, shareable guest URLs redirect into the SPA's routes.
website_redirects = [
	{"source": r"/book$", "target": "/pms-master/book"},
	{"source": r"/book/(.*)", "target": r"/pms-master/book/\1"},
	{"source": r"/stay$", "target": "/pms-master/stay"},
	{"source": r"/stay/(.*)", "target": r"/pms-master/stay/\1"},
	{"source": r"/hk$", "target": "/pms-master/hk"},
	{"source": r"/checkin/(.*)", "target": r"/pms-master/checkin/\1"},
	# Frappe password-reset emails land on /update-password?key=… — keep the key
	# and show PMS Master's own set-password screen instead of Desk's HTML form.
	{
		"source": r"/update-password$",
		"target": "/pms-master/update-password",
		"forward_query_parameters": True,
	},
]

# Each item in the list will be shown as an app in the apps page
# add_to_apps_screen = [
# 	{
# 		"name": "pms_master",
# 		"logo": "/assets/pms_master/logo.png",
# 		"title": "PMS Master",
# 		"route": "/pms-master",
# 		"has_permission": "pms_master.api.permission.has_app_permission"
# 	}
# ]

# Includes in <head>
# ------------------

# include js, css files in header of desk.html
# app_include_css = "/assets/pms_master/css/pms_master.css"
# app_include_js = "/assets/pms_master/js/pms_master.js"

# include js, css files in header of web template
# web_include_css = "/assets/pms_master/css/pms_master.css"
# web_include_js = "/assets/pms_master/js/pms_master.js"

# include custom scss in every website theme (without file extension ".scss")
# website_theme_scss = "pms_master/public/scss/website"

# include js, css files in header of web form
# webform_include_js = {"doctype": "public/js/doctype.js"}
# webform_include_css = {"doctype": "public/css/doctype.css"}

# include js in page
# page_js = {"page" : "public/js/file.js"}

# include js in doctype views
# doctype_js = {"doctype" : "public/js/doctype.js"}
# doctype_list_js = {"doctype" : "public/js/doctype_list.js"}
# doctype_tree_js = {"doctype" : "public/js/doctype_tree.js"}
# doctype_calendar_js = {"doctype" : "public/js/doctype_calendar.js"}

# Svg Icons
# ------------------
# include app icons in desk
# app_include_icons = "pms_master/public/icons.svg"

# Home Pages
# ----------

# application home page (will override Website Settings)
# home_page = "login"

# website user home page (by Role)
# role_home_page = {
# 	"Role": "home_page"
# }

# Generators
# ----------

# automatically create page for each record of this doctype
# website_generators = ["Web Page"]

# automatically load and sync documents of this doctype from downstream apps
# importable_doctypes = [doctype_1]

# Jinja
# ----------

# add methods and filters to jinja environment
# jinja = {
# 	"methods": "pms_master.utils.jinja_methods",
# 	"filters": "pms_master.utils.jinja_filters"
# }

# Installation
# ------------

# before_install = "pms_master.install.before_install"
after_install = "pms_master.install.after_install"
after_migrate = ["pms_master.install.after_migrate"]

# Uninstallation
# ------------

# before_uninstall = "pms_master.uninstall.before_uninstall"
# after_uninstall = "pms_master.uninstall.after_uninstall"

# Integration Setup
# ------------------
# To set up dependencies/integrations with other apps
# Name of the app being installed is passed as an argument

# before_app_install = "pms_master.utils.before_app_install"
# after_app_install = "pms_master.utils.after_app_install"

# Integration Cleanup
# -------------------
# To clean up dependencies/integrations with other apps
# Name of the app being uninstalled is passed as an argument

# before_app_uninstall = "pms_master.utils.before_app_uninstall"
# after_app_uninstall = "pms_master.utils.after_app_uninstall"

# Build
# ------------------
# To hook into the build process

# after_build = "pms_master.build.after_build"

# Desk Notifications
# ------------------
# See frappe.core.notifications.get_notification_config

# notification_config = "pms_master.notifications.get_notification_config"

# Permissions
# -----------
# Permissions evaluated in scripted ways

# Guest has no property link, so Property User Permissions can't limit it;
# these apply PMS Master's stay-history rule to Frappe's own REST, Desk and
# private file downloads too (see pms_master.authz.guest_query_conditions).
# Every PMS Master DocType linking a Property fails closed under the opt-in
# pms_master_strict_property_scope site setting; with it off these add nothing.
_PROPERTY_SCOPED = (
	"Agent Action Log", "AI Assistant Settings", "Allowance Request", "Banquet Checklist Template",
	"Banquet Dish", "Banquet Function Task", "Banquet Menu",
	"Banquet Service Item", "Cancelled Invoice", "Cash Transfer", "Cashier", "Cashier Session", "Cashier Terminal",
	"Cashier Transaction", "Channel ARI Outbox", "Channel Manager Connection",
	"Channel Provider Connection", "City Ledger Account", "City Ledger Entry",
	"Company Payment Request",
	"Copilot Conversation", "Credit Note", "Daily KPI Snapshot", "Discount Voucher", "ERPNext Sync Log", "Exchange Rate",
	"Exchange Transaction", "Experience", "External POS Charge", "Floor", "Folio", "Folio Ledger Entry",
	"Folio Reprint", "Group Booking", "Holiday Package", "Housekeeping Task", "Hurdle Rate",
	"Ingredient", "Ingredient Ledger Entry", "Ingredient Stock", "PMS Master Custom Report", "PMS Master Notification", "Kitchen Printer",
	"Inventory Category", "Inventory UOM", "Inventory UOM Conversion", "Inventory Location",
	"Inventory Item", "Inventory Supplier Item", "Inventory Stock", "Inventory Ledger Entry",
	"Inventory Requisition", "Inventory Purchase Order", "Inventory Goods Receipt",
	"Inventory Stock Transfer", "Inventory Stock Issue", "Inventory Stock Return",
	"Inventory Stock Adjustment", "Inventory Stock Count", "Inventory Wastage",
	"Inventory Asset", "Inventory Asset Assignment", "Inventory Asset Maintenance",
	"Inventory Financial Event",
	"Room Asset", "Room Asset Item", "Room Asset Room", "Room Asset Count",
	"Laundry Order", "Laundry Rate", "Lost And Found Item", "MCP OAuth Grant",
	"Meal Plan", "Menu Item", "Menu Modifier Group", "Menu Modifier Option", "Night Audit Log", "Night Audit Run", "Outbound Webhook",
	"Outbound Webhook Delivery", "Payment Gateway Settings",
	"Petty Cash Voucher", "PMS Master Notification Read", "POS Order", "POS Outlet", "POS Refund", "POS Table Reservation",
	"Print Job",
	"Proforma Folio", "Property Setting", "Rate Guardrail", "Rate Plan", "Rate Restriction",
	"Recreation Booking", "Recreation Customer", "Recreation Facility",
	"Recreation Membership", "Recreation Plan", "Recreation Therapist",
	"Recreation Treatment", "Recreation Visit",
	"Reservation",
	"Long Stay Discount", "Revenue Budget", "Room", "Room Block", "Room Discrepancy", "Room Type", "Season",
	"Security Deposit", "Sellable Unit", "Service Ticket", "Shift Handover", "SOP Template", "Ticket Event",
	"Tax Withheld", "Transaction Code", "Turnover Profile", "Unit Owner", "Vendor", "Vendor Bill", "Venue", "Venue Booking",
	"WhatsApp Message", "ZATCA Invoice", "ZATCA Settings",
)

# These hang from a channel connection and have no property field: they are
# scoped through their connection's property, with the strict scope off too
# (pms_master.authz.connection_query_conditions).
_CONNECTION_SCOPED = ("Channel ARI State", "Channel Room Mapping")

permission_query_conditions = {
	"Guest": "pms_master.authz.guest_query_conditions",
	"Itinerary": "pms_master.authz.itinerary_query_conditions",
	**{dt: "pms_master.authz.property_query_conditions" for dt in _PROPERTY_SCOPED},
	**{dt: "pms_master.authz.connection_query_conditions" for dt in _CONNECTION_SCOPED},
	# both apply (Frappe ANDs a doctype's conditions): chats stay their owner's
	"Copilot Conversation": ["pms_master.authz.property_query_conditions",
	                         "pms_master.authz.copilot_query_conditions"],
}

has_permission = {
	"Guest": "pms_master.authz.guest_has_permission",
	"Itinerary": "pms_master.authz.itinerary_has_permission",
	**{dt: "pms_master.authz.property_has_permission" for dt in _PROPERTY_SCOPED},
	**{dt: "pms_master.authz.connection_has_permission" for dt in _CONNECTION_SCOPED},
}

# Document Events
# ---------------
# Hook on document methods and events

doc_events = {
	doctype: {
		"on_update": "pms_master.realtime.notify",
		"after_insert": "pms_master.realtime.notify",
		"on_trash": "pms_master.realtime.notify",
	}
	for doctype in ("Reservation", "Folio", "Room", "Housekeeping Task",
	                "Venue Booking", "Group Booking", "POS Order",
	                "Service Ticket", "Laundry Order", "Agent Action Log")
}

# The notification bell (pms_master.notifications): a short line for the module
# that should know, written next to the realtime ping. The bell itself
# re-fetches when a new PMS Master Notification is pinged.
for _dt, _events in {
	"Folio": {"on_update": "on_folio_update"},
	"Housekeeping Task": {"after_insert": "on_housekeeping_task_insert",
	                      "on_update": "on_housekeeping_task_update"},
	"Ingredient Ledger Entry": {"after_insert": "on_ingredient_ledger_insert"},
	"Laundry Order": {"after_insert": "on_laundry_order_insert"},
	"POS Order": {"after_insert": "on_pos_order_insert",
	              "on_update": "on_pos_order_update"},
	"Rate Plan": {"on_update": "on_rate_plan_update"},
	"Room Type": {"on_update": "on_room_type_update"},
	"Season": {"after_insert": "on_season_change", "on_update": "on_season_change"},
	"Service Ticket": {"after_insert": "on_service_ticket_insert",
	                   "on_update": "on_service_ticket_update"},
	"Venue Booking": {"after_insert": "on_venue_booking_insert",
	                  "on_update": "on_venue_booking_update"},
}.items():
	for _event, _fn in _events.items():
		_have = doc_events.setdefault(_dt, {}).get(_event)
		doc_events[_dt][_event] = ([_have] if _have else []) + [f"pms_master.notifications.{_fn}"]
doc_events["PMS Master Notification"] = {"after_insert": "pms_master.realtime.notify"}
# F&B shadow COGS (off by default): a second after_insert on the kitchen
# ledger, next to the low-stock bell above.
_cogs = doc_events.setdefault("Ingredient Ledger Entry", {}).setdefault("after_insert", [])
if isinstance(_cogs, str):
	_cogs = [_cogs]
if "pms_master.hotel_inventory.on_ingredient_ledger_insert" not in _cogs:
	_cogs.append("pms_master.hotel_inventory.on_ingredient_ledger_insert")
doc_events["Ingredient Ledger Entry"]["after_insert"] = _cogs

# A reservation booked/modified/cancelled moves availability, so fan the new
# numbers out to the channel manager (Pipeline 1). Runs alongside the realtime
# notify; best-effort and after-commit so it never affects the booking itself.
# The same changes are offered to integrators as outbound webhooks
# (reservation.*, guest.checked_in/out): queued in the transaction, sent
# after commit (pms_master.webhooks).
doc_events["Reservation"] = {
	"after_insert": ["pms_master.realtime.notify",
	                 "pms_master.channel_manager.on_reservation_change",
	                 "pms_master.webhooks.on_reservation_insert",
	                 "pms_master.notifications.on_reservation_insert"],
	"on_update": ["pms_master.realtime.notify",
	              "pms_master.channel_manager.on_reservation_change",
	              "pms_master.webhooks.on_reservation_update",
	              "pms_master.notifications.on_reservation_update"],
	"on_trash": "pms_master.realtime.notify",
}

# What moves availability or price queues an ARI change for the connections
# with an outbox (pms_master.channel_ari: only changes, in ranges, under the
# provider's rate limit). Reservations go through on_reservation_change.
for _doctype in ("Season", "Rate Restriction", "Rate Plan", "Room Type", "Hurdle Rate", "Rate Guardrail",
                 "Room", "Room Block", "Channel Room Mapping"):
	_events = doc_events.setdefault(_doctype, {})
	for _event in ("on_update", "after_insert", "on_trash"):
		_current = _events.get(_event) or []
		_events[_event] = ([_current] if isinstance(_current, str) else list(_current)) + [
			"pms_master.channel_ari.on_ari_source_change"]
del _doctype, _events, _event, _current

# a unit added to (or moved between) unit types an owner holds joins
# that owner's scope at once (#639)
_room = doc_events.setdefault("Room", {})
for _event in ("after_insert", "on_update"):
	_current = _room.get(_event) or []
	_room[_event] = ([_current] if isinstance(_current, str) else list(_current)) + [
		"pms_master.owners.on_room_change"]
del _room, _event, _current

# Scheduled Tasks
# ---------------

# scheduler_events = {
# 	"all": [
# 		"pms_master.tasks.all"
# 	],
# 	"daily": [
# 		"pms_master.tasks.daily"
# 	],
# 	"hourly": [
# 		"pms_master.tasks.hourly"
# 	],
# 	"weekly": [
# 		"pms_master.tasks.weekly"
# 	],
# 	"monthly": [
# 		"pms_master.tasks.monthly"
# 	],
# }

# Testing
# -------

# before_tests = "pms_master.install.before_tests"

# Extend DocType Class
# ------------------------------
#
# Specify custom mixins to extend the standard doctype controller.
# extend_doctype_class = {
# 	"Task": "pms_master.custom.task.CustomTaskMixin"
# }

# Overriding Methods
# ------------------------------
#
# Frappe's setup wizard writes settings and a System Manager user; on a PMS Master
# site only a System Manager may call it (see pms_master.setup_guard).
override_whitelisted_methods = {
	"frappe.desk.page.setup_wizard.setup_wizard.setup_complete":
		"pms_master.setup_guard.setup_complete",
	"frappe.desk.page.setup_wizard.setup_wizard.initialize_system_settings_and_user":
		"pms_master.setup_guard.initialize_system_settings_and_user",
}
#
# each overriding function accepts a `data` argument;
# generated from the base implementation of the doctype dashboard,
# along with any modifications made in other Frappe apps
# override_doctype_dashboards = {
# 	"Task": "pms_master.task.get_dashboard_data"
# }

# exempt linked doctypes from being automatically cancelled
#
# auto_cancel_exempted_doctypes = ["Auto Repeat"]

# Ignore links to specified DocTypes when deleting documents
# -----------------------------------------------------------

# ignore_links_on_delete = ["Communication", "ToDo"]

# Door lock connectors (pms_master.door_lock). A vendor app adds its own:
# pms_master_door_lock_adapters = {"acme": "acme_pms_master.locks.AcmeAdapter"}
pms_master_door_lock_adapters = {"manual": "pms_master.door_lock.ManualAdapter"}

# Remote MCP + OAuth live at /mcp and /mcp/oauth/* (not the SPA).
page_renderer = ["pms_master.mcp_http.MCPPageRenderer"]

# Request Events
# ----------------
# Preserve AioSell's Basic-auth header for the channel webhook before Frappe's
# own api-key auth rejects it (see pms_master.channels.aiosell.preserve_webhook_auth).
before_request = [
	"pms_master.channels.aiosell.preserve_webhook_auth",
	# the public demo shows the maintenance page while it rebuilds
	"pms_master.demo_guard.block_while_rebuilding",
]
after_request = [
	"pms_master.mcp_http.after_request",
	# every service account call goes in the Agent Action Log
	"pms_master.service_accounts.after_request",
]

# Job Events
# ----------
# before_job = ["pms_master.utils.before_job"]
# after_job = ["pms_master.utils.after_job"]

# User Data Protection
# --------------------

# user_data_fields = [
# 	{
# 		"doctype": "{doctype_1}",
# 		"filter_by": "{filter_by}",
# 		"redact_fields": ["{field_1}", "{field_2}"],
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_2}",
# 		"filter_by": "{filter_by}",
# 		"partial": 1,
# 	},
# 	{
# 		"doctype": "{doctype_3}",
# 		"strict": False,
# 	},
# 	{
# 		"doctype": "{doctype_4}"
# 	}
# ]

# Authentication and authorization
# --------------------------------

auth_hooks = [
	"pms_master.mcp_http.authenticate",
	# a service account key reaches only its scoped endpoints (after the
	# key has been resolved to its user, before the endpoint runs)
	"pms_master.service_accounts.enforce_scope",
]

# Automatically update python controller files with type annotations for this app.
# export_python_type_annotations = True

# default_log_clearing_doctypes = {
# 	"Logging DocType Name": 30  # days to retain logs
# }

# Translation
# ------------
# List of apps whose translatable strings should be excluded from this app's translations.
# ignore_translatable_strings_from = []

