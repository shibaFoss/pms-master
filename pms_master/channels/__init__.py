"""Channel-manager seam - provider-agnostic OTA connectivity.

PMS Master never talks to an OTA directly; a channel manager does (Channex,
STAAH, AioSell, ...). Every provider adapter is one module implementing
two functions:

    push_ari(conn, snapshot) -> (ok: bool, detail: str)
        Deliver availability + rates to the provider. `snapshot` is
        PMS Master's normalized shape (see channel_manager.ari_snapshot):
        [{room_type, external_room_id, external_rate_id, days: [
            {date, available, rate}]}]

    parse_webhook(conn, payload) -> list[dict]
        Turn the provider's booking webhook into normalized events:
        [{event: "book"|"modify"|"cancel", ota_ref, channel,
          room_type_external_id, check_in, check_out, adults, children,
          guest_name, phone, email, total, currency, notes}]

A provider whose webhook only announces a booking (Channex) also offers
booking_feed(conn) and ack_booking(conn, revision_id);
channel_manager.pull_bookings reads, saves and acknowledges.

Adapters hold ONLY protocol translation. Booking creation, validation,
availability math and pricing stay in pms_master.channel_manager - an OTA
booking obeys exactly the rules a front-desk booking does.

Like the localization packs, the registry is a plain dict so a future
external app can claim a provider via the pms_master_channel_providers hook.
"""

import importlib

import frappe

_BUILTIN = {
	"Channex": "pms_master.channels.channex",
	"STAAH": "pms_master.channels.staah",
	"AioSell": "pms_master.channels.aiosell",
}


def provider_for(name: str):
	mapping = dict(_BUILTIN)
	for hooked in frappe.get_hooks("pms_master_channel_providers") or []:
		if isinstance(hooked, dict):
			mapping.update(hooked)
	target = mapping.get(name)
	if not target:
		frappe.throw(f"No channel-manager provider registered for {name}.")
	return importlib.import_module(target)
