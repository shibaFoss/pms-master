"""Gym desk and memberships (#632).

In-house complimentary access posts nothing. Paid access posts to the
guest folio. A membership covers an external customer until its visit
limit. Capacity and a property the desk isn't allowed into are refused.
"""

from __future__ import annotations

import frappe
from frappe.utils import get_datetime

from pms_master import recreation
from pms_master.tests.audit_fixtures import (
	PROP_A,
	PROP_B,
	TODAY,
	AuditTestCase,
	charges,
	d,
	ensure_user,
	make_guest,
	make_property,
	make_reservation,
	make_room,
	make_room_type,
)


class RecreationBase(AuditTestCase):
	properties = (PROP_A, PROP_B)

	def setUp(self):
		super().setUp()
		self.at(TODAY, "pms_master.folio", "pms_master.business_date", "pms_master.ledger",
		        "pms_master.recreation")
		self._stack.enter_context(patch_now())
		make_property(PROP_A, business_date=TODAY)
		make_property(PROP_B, business_date=TODAY)
		rt = make_room_type(PROP_A)
		room = make_room(PROP_A, rt, "G1")
		self.stay = make_reservation(
			PROP_A, rt, TODAY, d(2), status="Checked In",
			room=room, guest=make_guest("Gym Guest"))
		self.gym = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Gym", "category": "Gym", "capacity": 1,
			"access": "Both", "price": 200, "status": "Open",
		}).insert(ignore_permissions=True)
		self.other = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_B,
			"facility_name": "UT Other Gym", "category": "Gym", "capacity": 5,
			"access": "Paid", "price": 100, "status": "Open",
		}).insert(ignore_permissions=True)



class RecreationTest(RecreationBase):

	def test_complimentary_posts_nothing_and_paid_posts_to_the_folio(self):
		free = recreation.check_in(self.gym.name, reservation=self.stay.name,
		                           complimentary=1)
		self.assertEqual(free["payment_mode"], "Complimentary")
		self.assertEqual(charges(self.stay.name, "Misc"), [])
		recreation.check_out(free["name"])
		paid = recreation.check_in(self.gym.name, reservation=self.stay.name)
		self.assertEqual(paid["payment_mode"], "Folio")
		posted = charges(self.stay.name, "Misc")
		self.assertEqual(len(posted), 1)
		self.assertEqual(float(posted[0].amount), 200)

	def test_capacity_and_closed_hours_are_refused(self):
		recreation.check_in(self.gym.name, reservation=self.stay.name, complimentary=1)
		with self.assertRaisesRegex(frappe.ValidationError, "capacity"):
			recreation.check_in(self.gym.name, reservation=self.stay.name, complimentary=1)
		self.gym.opens = "01:00:00"
		self.gym.closes = "02:00:00"
		self.gym.capacity = 5
		self.gym.save(ignore_permissions=True)
		with self.assertRaisesRegex(frappe.ValidationError, "not open"):
			recreation.check_in(self.gym.name, reservation=self.stay.name, complimentary=1)

	def test_a_membership_covers_visits_until_its_limit(self):
		customer = recreation.register_customer(PROP_A, "Walk In", "+91 90000 00001")["name"]
		plan = frappe.get_doc({
			"doctype": "Recreation Plan", "property": PROP_A,
			"plan_name": "UT Day", "period": "Day", "price": 500, "visit_limit": 1,
		}).insert(ignore_permissions=True)
		sold = recreation.sell_membership(customer, plan.name, starts_on=TODAY, paid=1)
		self.assertEqual(str(sold["ends_on"]), TODAY)
		first = recreation.check_in(self.gym.name, customer=customer)
		self.assertEqual(first["payment_mode"], "Membership")
		self.assertEqual(charges(self.stay.name, "Misc"), [])
		recreation.check_out(first["name"])
		second = recreation.check_in(self.gym.name, customer=customer)
		self.assertEqual(second["payment_mode"], "Cash")
		self.assertEqual(second["amount"], 200)
		day = recreation.revenue(PROP_A, TODAY)
		self.assertEqual(day["cash"], 200)
		self.assertEqual(day["membership"], 500)
		self.assertEqual(day["folio"], 0)

	def test_guest_can_collect_payment_now_instead_of_the_folio(self):
		with self.assertRaisesRegex(frappe.ValidationError, "last 4 digits"):
			recreation.check_in(self.gym.name, reservation=self.stay.name, collect=1,
			                    mode="Card", card_network="Visa", card_last4="12")
		self.assertEqual(frappe.db.count("Recreation Visit", {"reservation": self.stay.name}), 0)
		visit = recreation.check_in(self.gym.name, reservation=self.stay.name, collect=1,
		                            mode="Card", card_network="visa", card_last4="4242",
		                            payment_reference="slip-7")
		self.assertEqual((visit["payment_mode"], visit["amount"]), ("Cash", 200.0))
		self.assertEqual(charges(self.stay.name, "Misc"), [])  # nothing on the folio
		self.assertEqual(frappe.db.get_value("Recreation Visit", visit["name"], "paid_by"), "Card")
		self.assertEqual(recreation.receipt(visit["name"])["paid_by"], "Card")
		recreation.check_out(visit["name"])
		# without collect, the same visit charges the folio as before
		visit = recreation.check_in(self.gym.name, reservation=self.stay.name)
		self.assertEqual(visit["payment_mode"], "Folio")
		self.assertEqual(len(charges(self.stay.name, "Misc")), 1)

	def test_guest_partial_collect_splits_the_folio_balance(self):
		with self.assertRaisesRegex(frappe.ValidationError, "Collect between"):
			recreation.check_in(self.gym.name, reservation=self.stay.name, collect=1,
			                    collect_amount=0)
		with self.assertRaisesRegex(frappe.ValidationError, "Collect between"):
			recreation.check_in(self.gym.name, reservation=self.stay.name, collect=1,
			                    collect_amount=201)
		self.assertEqual(frappe.db.count("Recreation Visit", {"reservation": self.stay.name}), 0)
		visit = recreation.check_in(self.gym.name, reservation=self.stay.name, collect=1,
		                            collect_amount=50, mode="Cash")
		self.assertEqual((visit["payment_mode"], visit["amount"]), ("Cash", 200.0))
		self.assertEqual(float(frappe.db.get_value("Recreation Visit", visit["name"],
		                                         "collected_amount")), 50.0)
		posted = charges(self.stay.name, "Misc")
		self.assertEqual([(p.description, float(p.amount)) for p in posted],
		                 [("UT Gym access", 150.0)])
		r = recreation.receipt(visit["name"])
		self.assertEqual(r["amount"], 50.0)
		self.assertIn("guest folio", r["note"])
		recreation.check_out(visit["name"])

	def test_tax_split_at_sale_and_guest_folio_match(self):
		rate = recreation._recreation_tax_rate(PROP_A)
		plan = recreation.save_plan(PROP_A, "UT Tax Plan", "Month", 1000,
		                            facilities=[self.gym.name])["name"]
		cust = recreation.register_customer(PROP_A, "UT Tax", "+91 90000 42424")["name"]
		sold = recreation.sell_membership(cust, plan, starts_on=TODAY)
		self.assertEqual(float(sold["tax_amount"]), round(1000 * rate / 100, 2))
		self.assertEqual(float(sold["gross_amount"]),
		                 round(1000 + round(1000 * rate / 100, 2), 2))
		self.assertEqual(float(frappe.db.get_value("Recreation Membership", sold["name"],
		                                           "tax_amount")), round(1000 * rate / 100, 2))
		# the same gym visit: folio guest and walk-in cash carry the same tax
		guest_visit = recreation.check_in(self.gym.name, reservation=self.stay.name)
		recreation.check_out(guest_visit["name"])
		charged = charges(self.stay.name, "Misc")
		self.assertEqual(float(charged[0].gst_amount or 0), round(200 * rate / 100, 2))
		walkin = recreation.check_in(self.gym.name, customer=cust)
		self.assertEqual(float(frappe.db.get_value("Recreation Visit", walkin["name"],
		                                           "tax_amount")), round(200 * rate / 100, 2))

	def test_guest_partial_collect_gross_amount_splits_tax(self):
		frappe.db.set_value("Property", PROP_A, "services_gst_rate", 18)
		self.assertEqual(recreation._recreation_tax_rate(PROP_A), 18.0)
		visit = recreation.check_in(self.gym.name, reservation=self.stay.name, collect=1,
		                            collect_amount=118, mode="Cash")
		self.assertEqual(float(frappe.db.get_value("Recreation Visit", visit["name"],
		                                           "collected_amount")), 100.0)
		self.assertEqual(float(frappe.db.get_value("Recreation Visit", visit["name"],
		                                           "tax_amount")), 18.0)
		posted = charges(self.stay.name, "Misc")
		self.assertEqual([float(p.amount) for p in posted], [100.0])
		self.assertEqual(float(frappe.db.get_value(
			"Folio Charge", {"reservation": self.stay.name, "charge_type": "Misc"},
			"gst_amount") or 0), 18.0)
		r = recreation.receipt(visit["name"])
		self.assertEqual(r["amount"], 100.0)
		self.assertEqual(r["tax_amount"], 18.0)

	def test_a_desk_limited_to_one_property_cannot_check_in_the_other(self):
		desk = ensure_user("ut.rec.desk@example.com", ["Front Desk"])
		frappe.get_doc({
			"doctype": "User Permission", "user": desk,
			"allow": "Property", "for_value": PROP_A,
		}).insert(ignore_permissions=True)
		frappe.clear_cache(user=desk)
		rt = make_room_type(PROP_B, code="GYM")
		room = make_room(PROP_B, rt, "G9")
		stay = make_reservation(
			PROP_B, rt, TODAY, d(2), status="Checked In",
			room=room, guest=make_guest("Other Gym"))
		frappe.set_user(desk)  # nosemgrep: frappe-setuser -- test fixture
		try:
			with self.assertRaises(frappe.PermissionError):
				recreation.check_in(self.other.name, reservation=stay.name)
		finally:
			frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- test fixture

	def test_facility_edit_and_maintenance_blocks_entry(self):
		recreation.save_facility(PROP_A, "UT Gym", category="Gym", capacity=5,
		                         access="Both", price=350, opens="06:00:00",
		                         closes="22:00:00", slot_minutes=30, name=self.gym.name)
		row = frappe.db.get_value("Recreation Facility", self.gym.name,
		                          ["price", "capacity", "slot_minutes"], as_dict=True)
		self.assertEqual((float(row.price), row.capacity, row.slot_minutes), (350.0, 5, 30))
		recreation.save_facility(PROP_A, "UT Gym", status="Maintenance", name=self.gym.name)
		with self.assertRaisesRegex(frappe.ValidationError, "not open"):
			recreation.check_in(self.gym.name, reservation=self.stay.name, complimentary=1)
		recreation.save_facility(PROP_A, "UT Gym", status="Open", name=self.gym.name)
		self.assertEqual(
			recreation.check_in(self.gym.name, reservation=self.stay.name,
			                    complimentary=1)["payment_mode"], "Complimentary")

	def test_customer_phone_required_unique_and_editable(self):
		with self.assertRaisesRegex(frappe.ValidationError, "phone number is required"):
			recreation.register_customer(PROP_A, "No Phone")
		who = recreation.register_customer(PROP_A, "Phone Person", "+91 90000 77777")["name"]
		with self.assertRaisesRegex(frappe.ValidationError, "phone number already exists"):
			recreation.register_customer(PROP_A, "Phone Twin", "+91 90000 77777")
		out = recreation.register_customer(PROP_A, "Phone Person Renamed",
		                                   "+91 90000 77778", name=who)
		self.assertEqual(out["phone"], "+91 90000 77778")
		self.assertEqual(frappe.db.get_value("Recreation Customer", who, "full_name"),
		                 "Phone Person Renamed")
		other = recreation.register_customer(PROP_B, "Other Person", "+91 90000 77779")["name"]
		with self.assertRaises(frappe.PermissionError):
			recreation.register_customer(PROP_A, "Hijack", "+91 90000 77780", name=other)

	def test_customer_id_verification_fields(self):
		from pms_master.localization import id_types, pack_for
		kinds = id_types(pack_for(PROP_A))
		self.assertTrue(kinds)
		with self.assertRaisesRegex(frappe.ValidationError, "Pick the ID type too"):
			recreation.register_customer(PROP_A, "UT No Type", "+91 90000 77781",
			                             id_number="X12345")
		with self.assertRaisesRegex(frappe.ValidationError, "Unknown ID type"):
			recreation.register_customer(PROP_A, "UT Bad Type", "+91 90000 77782",
			                             id_type="Library Card", id_number="X12345")
		out = recreation.register_customer(
			PROP_A, "UT Id Person", "+91 90000 77783",
			id_type=kinds[0], id_number="AB 1234 5678", nationality="Indian")
		stored = frappe.db.get_value("Recreation Customer", out["name"],
		                             ["id_type", "id_number", "nationality"], as_dict=True)
		self.assertEqual(stored.id_type, kinds[0])
		self.assertEqual(stored.nationality, "Indian")
		self.assertTrue(stored.id_number)
		# desk payload carries the ID for the edit sheet and wizard detail
		row = [c for c in recreation.desk(PROP_A)["customers"]
		       if c["name"] == out["name"]][0]
		self.assertEqual(row["id_type"], kinds[0])
		# edit can clear it again
		recreation.register_customer(PROP_A, "UT Id Person", "+91 90000 77783",
		                             name=out["name"])
		self.assertFalse(frappe.db.get_value("Recreation Customer", out["name"], "id_type"))

	def test_plan_edit_duplicate_name_and_disabled_cannot_be_sold(self):
		plan = recreation.save_plan(PROP_A, "UT Edit Plan", "Month", 1000,
		                            visit_limit=2, facilities=[self.gym.name])["name"]
		with self.assertRaisesRegex(frappe.ValidationError, "already exists"):
			recreation.save_plan(PROP_A, "UT Edit Plan", "Month", 1000)
		recreation.save_plan(PROP_A, "UT Edit Plan", "Month", 1200, visit_limit=3,
		                     facilities=[self.gym.name], name=plan)
		row = frappe.db.get_value("Recreation Plan", plan,
		                          ["price", "visit_limit"], as_dict=True)
		self.assertEqual((float(row.price), row.visit_limit), (1200.0, 3))
		cust = recreation.register_customer(PROP_A, "Plan Buyer", "+91 90000 55551")["name"]
		sold = recreation.sell_membership(cust, plan, starts_on=TODAY)
		self.assertEqual(sold["amount"], 1200.0)
		recreation.save_plan(PROP_A, "UT Edit Plan", "Month", 1200, disabled=1, name=plan)
		with self.assertRaisesRegex(frappe.ValidationError, "not available"):
			recreation.sell_membership(cust, plan, starts_on=TODAY)
		# a membership sold before disabling still covers entry
		visit = recreation.check_in(self.gym.name, customer=cust)
		self.assertEqual(visit["payment_mode"], "Membership")



class RecreationPhaseTwoTest(RecreationBase):
	"""Plans per facility, renewals, passes, spa and pool bookings,
	receipts, the report and the membership ledger."""

	def spa(self):
		room = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Spa Room", "category": "Spa", "capacity": 1,
			"access": "Paid", "price": 0, "status": "Open",
			"opens": "09:00:00", "closes": "21:00:00",
		}).insert(ignore_permissions=True)
		massage = recreation.save_treatment(PROP_A, "UT Massage", 60, 1500, room.name)["name"]
		ana = recreation.save_therapist(PROP_A, "UT Ana")["name"]
		return room, massage, ana

	def customer(self, name="UT Member"):
		self._cust_seq = getattr(self, "_cust_seq", 0) + 1
		return recreation.register_customer(
			PROP_A, name, f"+91 90000 100{self._cust_seq:02d}")["name"]

	def test_rules_for_time_fields_and_month_ends(self):
		from datetime import time, timedelta
		self.assertEqual(recreation.as_time(timedelta(hours=6)), time(6, 0))
		self.assertTrue(recreation.within_hours(time(10), time(6), time(22)))
		self.assertTrue(recreation.within_hours(time(1), time(22), time(2)))
		self.assertFalse(recreation.within_hours(time(5), time(6), time(22)))
		self.assertEqual(str(recreation._end("2026-01-31", "Month")), "2026-02-28")
		self.assertEqual(str(recreation._end("2026-01-15", "Month")), "2026-02-14")
		# a 06:00 opening read from the database as a timedelta is before 10:00
		self.gym.opens, self.gym.closes = "06:00:00", "22:00:00"
		self.gym.save(ignore_permissions=True)
		self.assertTrue(recreation._open_now(frappe.get_doc("Recreation Facility", self.gym.name)))
		# nowtime() carries fractional seconds; they must still parse
		self.assertEqual(recreation.as_time("13:55:58.564549"), time(13, 55, 58))
		self.assertTrue(recreation.within_hours(
			recreation.as_time("13:55:58.564549"), time(6), time(22)))

	def test_a_second_facility_with_the_same_name_is_refused(self):
		with self.assertRaisesRegex(frappe.ValidationError, "already exists"):
			recreation.save_facility(PROP_A, "UT Gym")
		# saving the same facility under its own name is fine
		out = recreation.save_facility(PROP_A, "UT Gym", name=self.gym.name)
		self.assertEqual(out["name"], self.gym.name)
		# the same name at another property is a different facility
		self.assertTrue(recreation.save_facility(PROP_B, "UT Gym")["name"])
		# session minutes from the desk form are stored (the UI sends them)
		slotty = recreation.save_facility(PROP_A, "UT Court", category="Court",
		                                  slot_minutes=45)["name"]
		self.assertEqual(frappe.db.get_value("Recreation Facility", slotty, "slot_minutes"), 45)

	def test_a_plan_opens_only_its_facilities_and_renews_from_its_end(self):
		pool = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Pool", "category": "Pool", "capacity": 5,
			"access": "Both", "price": 300, "status": "Open",
		}).insert(ignore_permissions=True)
		plan = recreation.save_plan(PROP_A, "UT Pool Month", "Month", 900,
		                            facilities=[pool.name])["name"]
		who = self.customer()
		sold = recreation.sell_membership(who, plan, starts_on=TODAY)
		gym = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(gym["payment_mode"], "Cash")  # the plan doesn't open the gym
		self.assertEqual(gym["receipt"], gym["name"])
		recreation.check_out(gym["name"])  # one active visit at a time
		swim = recreation.check_in(pool.name, customer=who)
		self.assertEqual(swim["payment_mode"], "Membership")
		again = recreation.renew_membership(sold["name"])
		self.assertEqual(again["starts_on"], str(frappe.utils.add_days(sold["ends_on"], 1)))
		self.assertEqual(frappe.db.get_value("Recreation Membership", again["name"],
		                                     "renewed_from"), sold["name"])
		ledger = recreation.membership_ledger(who)
		self.assertEqual([e["kind"] for e in ledger["entries"]].count("Renewal"), 1)
		# Charged is before GST (project standard); Collected is gross
		# (net + GST snapshot), like the receipt total
		mem_tax = sum(float(r.tax_amount or 0) for r in frappe.get_all(
			"Recreation Membership", filters={"customer": who, "paid": 1},
			fields=["tax_amount"]))
		visit_tax = float(frappe.db.get_value("Recreation Visit", gym["name"],
		                                       "tax_amount") or 0)
		self.assertEqual(ledger["charged"], 900 + 900 + 200)
		self.assertEqual(ledger["collected"],
		                 900 + 900 + 200 + mem_tax + visit_tax)
		self.assertEqual(ledger["owed"], 0.0)

	def test_expiry_marks_lapsed_memberships(self):
		who = self.customer()
		plan = recreation.save_plan(PROP_A, "UT Day", "Day", 100)["name"]
		# backdated sales are refused at the desk; seed the lapsed row directly
		with self.assertRaisesRegex(frappe.ValidationError, "cannot start in the past"):
			recreation.sell_membership(who, plan, starts_on=d(-3))
		sold = frappe.get_doc({
			"doctype": "Recreation Membership", "property": PROP_A, "customer": who,
			"customer_name": "UT Member", "plan": plan, "plan_name": "UT Day",
			"starts_on": d(-3), "ends_on": d(-3), "status": "Active", "visits_used": 0,
			"amount": 100, "paid": 1, "payment_mode": "Cash", "visit_limit": 0,
			"facilities_snapshot": 1,
		}).insert(ignore_permissions=True)
		recreation.expire_memberships()
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold.name,
		                                     "status"), "Expired")

	def test_a_signed_pass_checks_in_and_a_forged_one_is_refused(self):
		who = self.customer()
		plan = recreation.save_plan(PROP_A, "UT Pass Plan", "Month", 100,
		                            facilities=[self.gym.name])["name"]
		recreation.sell_membership(who, plan, starts_on=TODAY)
		code = recreation.entry_pass(customer=who)["code"]
		self.assertTrue(recreation.entry_pass(reservation=self.stay.name)["qr"]
		                .startswith("data:image/svg+xml"))
		visit = recreation.check_in_by_pass(self.gym.name, code)
		self.assertEqual(visit["who"], "UT Member")
		recreation.check_out(visit["name"])
		forged = code[:-1] + ("0" if code[-1] != "0" else "1")
		with self.assertRaisesRegex(frappe.ValidationError, "not a recreation pass"):
			recreation.check_in_by_pass(self.gym.name, forged)
		guest = recreation.entry_pass(reservation=self.stay.name)["code"]
		self.assertEqual(recreation.check_in_by_pass(self.gym.name, guest, 1)["payment_mode"],
		                 "Complimentary")

	def test_spa_never_double_books_a_room_or_a_therapist(self):
		room, massage, ana = self.spa()
		at = f"{d(1)} 10:00:00"
		first = recreation.book(room.name, at, reservation=self.stay.name,
		                        treatment=massage, therapist=ana)
		self.assertEqual(first["ends_at"], f"{d(1)} 11:00:00")
		with self.assertRaisesRegex(frappe.ValidationError, "fully booked"):
			recreation.book(room.name, f"{d(1)} 10:30:00", customer=self.customer(),
			                treatment=massage)
		other = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Spa Room 2", "category": "Spa", "capacity": 1,
			"access": "Paid", "price": 0, "status": "Open",
		}).insert(ignore_permissions=True)
		with self.assertRaisesRegex(frappe.ValidationError, "therapist"):
			recreation.book(other.name, f"{d(1)} 10:30:00", customer=self.customer("UT B"),
			                treatment=massage, therapist=ana)
		with self.assertRaisesRegex(frappe.ValidationError, "closed"):
			recreation.book(room.name, f"{d(1)} 20:30:00", reservation=self.stay.name,
			                treatment=massage)
		# arrival posts the treatment to the guest folio
		arrived = recreation.arrive(first["name"])
		# the guest booking was charged to the folio at booking time, so
		# arrival checks in as Prepaid with no second charge
		self.assertEqual(arrived["payment_mode"], "Prepaid")
		posted = charges(self.stay.name, "Spa")
		self.assertEqual([(p.description, float(p.amount)) for p in posted],
		                 [("UT Massage", 1500.0)])
		self.assertEqual(frappe.db.get_value("Recreation Booking", first["name"], "status"),
		                 "Arrived")

	def test_booking_paid_at_booking_cash_and_prepaid_arrival(self):
		room, massage, ana = self.spa()
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Prepaid"),
		                      treatment=massage, therapist=ana,
		                      collect=1, mode="Cash")
		self.assertEqual((out["paid"], out["payment_mode"]), (1, "Cash"))
		row = frappe.db.get_value("Recreation Booking", out["name"],
		                          ["tax_amount", "price"], as_dict=True)
		self.assertEqual(float(row.price), 1500)
		self.assertEqual(float(out["tax_amount"]), float(row.tax_amount))
		self.assertEqual(float(out["gross_amount"]), 1500 + float(row.tax_amount))
		visit = recreation.arrive(out["name"])
		self.assertEqual(visit["payment_mode"], "Prepaid")  # no second charge
		self.assertEqual(float(visit["collected_amount"]), 1500)
		recreation.check_out(visit["name"])
		with self.assertRaisesRegex(frappe.ValidationError, "already arrived"):
			recreation.arrive(out["name"])

	def test_booking_guest_folio_at_booking_and_refund_voids(self):
		room, massage, ana = self.spa()
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      reservation=self.stay.name,
		                      treatment=massage, therapist=ana)
		self.assertEqual((out["paid"], out["payment_mode"]), (1, "Folio"))
		posted = charges(self.stay.name, "Spa")  # on the bill before arrival
		self.assertEqual([(p.description, float(p.amount)) for p in posted],
		                 [("UT Massage", 1500.0)])
		keyed = frappe.get_all("Folio Charge",
		                       filters={"idempotency_key": out["name"]},
		                       fields=["name"])
		self.assertEqual(len(keyed), 1)
		cancelled = recreation.cancel_booking(out["name"], refund=1)
		self.assertEqual(float(cancelled["refunded_amount"]),
		                 round(1500 + float(out["tax_amount"]), 2))
		self.assertEqual(frappe.db.get_value("Recreation Booking", out["name"],
		                                      "refunded"), 1)
		# the void pair nets the folio charge to zero
		self.assertEqual(sum(float(p.amount) for p in charges(self.stay.name, "Spa")),
		                 0.0)

	def test_booking_cash_refund_on_cancel(self):
		room, massage, ana = self.spa()
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Refund Booking"),
		                      treatment=massage, therapist=ana,
		                      collect=1, mode="Cash")
		cancelled = recreation.cancel_booking(out["name"], refund=1)
		self.assertEqual(float(cancelled["refunded_amount"]),
		                 round(1500 + float(out["tax_amount"]), 2))
		self.assertEqual(cancelled["status"], "Cancelled")
		self.assertEqual(frappe.db.get_value("Recreation Booking", out["name"],
		                                      "refunded"), 1)

	def test_paid_booking_reschedule_cannot_change_service(self):
		room, massage, ana = self.spa()
		other = recreation.save_treatment(PROP_A, "UT Short Massage", 30, 900,
		                                  room.name)["name"]
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Move Me"),
		                      treatment=massage, therapist=ana, collect=1)
		cust = frappe.db.get_value("Recreation Booking", out["name"], "customer")
		with self.assertRaisesRegex(frappe.ValidationError, "already paid"):
			recreation.reschedule_booking(out["name"], room.name, f"{d(1)} 12:00:00",
			                              customer=cust,
			                              treatment=other, therapist=ana)
		moved = recreation.reschedule_booking(
			out["name"], room.name, f"{d(1)} 12:00:00",
			customer=cust, treatment=massage, therapist=ana)
		self.assertEqual(moved["starts_at"], f"{d(1)} 12:00:00")

	def test_therapist_requires_a_treatment_and_keeps_hours(self):
		room, massage, ana = self.spa()
		with self.assertRaisesRegex(frappe.ValidationError, "therapist needs a treatment"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT NoTreat"), therapist=ana)
		recreation.save_therapist(PROP_A, "UT Ana", name=ana,
		                          opens="09:00:00", closes="12:00:00")
		with self.assertRaisesRegex(frappe.ValidationError, "not working"):
			recreation.book(room.name, f"{d(1)} 13:00:00",
			                customer=self.customer("UT Late"), treatment=massage,
			                therapist=ana)
		ok = recreation.book(room.name, f"{d(1)} 10:00:00",
		                     customer=self.customer("UT Morning"),
		                     treatment=massage, therapist=ana)
		self.assertEqual(ok["name"], ok["bookings"][0])

	def test_group_treatment_with_therapist_takes_people_times_duration(self):
		room = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Duo Room", "category": "Spa", "capacity": 4,
			"access": "Paid", "price": 0, "status": "Open",
			"opens": "09:00:00", "closes": "21:00:00",
		}).insert(ignore_permissions=True)
		massage = recreation.save_treatment(PROP_A, "UT Duo Massage", 60, 1500, room.name)["name"]
		ana = recreation.save_therapist(PROP_A, "UT Duo Ana")["name"]
		duo = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Duo"), treatment=massage,
		                      therapist=ana, people=2)
		self.assertEqual(duo["ends_at"], f"{d(1)} 12:00:00")  # sequential
		self.assertEqual(len(duo["bookings"]), 2)
		with self.assertRaisesRegex(frappe.ValidationError, "therapist"):
			recreation.book(room.name, f"{d(1)} 11:00:00",
			                customer=self.customer("UT Overlap"), treatment=massage,
			                therapist=ana)
		solo = recreation.book(room.name, f"{d(1)} 14:00:00",
		                       customer=self.customer("UT Pair"), treatment=massage,
		                       people=2)
		self.assertEqual(solo["ends_at"], f"{d(1)} 15:00:00")  # simultaneous

	def test_guest_partial_collect_at_booking(self):
		frappe.db.set_value("Property", PROP_A, "services_gst_rate", 18)
		room, massage, ana = self.spa()
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      reservation=self.stay.name, treatment=massage,
		                      therapist=ana, collect=1, mode="Cash",
		                      collect_amount=1180)  # 1000 net + 180 GST now
		self.assertEqual((out["paid"], out["payment_mode"]), (1, "Cash"))
		self.assertEqual(float(out["collected_amount"]), 1000)
		self.assertEqual(float(out["tax_amount"]), 180)
		self.assertEqual(float(out["gross_amount"]), 1180)
		# the remaining net 500 is on the folio already, keyed by booking
		self.assertEqual(sum(float(p.amount) for p in charges(self.stay.name, "Spa")),
		                 500.0)
		rcpt = recreation.receipt(out["name"])
		self.assertEqual((float(rcpt["amount"]), float(rcpt["tax_amount"])),
		                 (1000.0, 180.0))
		visit = recreation.arrive(out["name"])
		self.assertEqual(visit["payment_mode"], "Prepaid")
		self.assertEqual(float(visit["collected_amount"]), 1000)
		self.assertEqual(float(visit["tax_amount"]), 180)
		recreation.check_out(visit["name"])

	def test_undo_arrival_and_refund_cancel_after_arrival(self):
		room, massage, ana = self.spa()
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Undo"),
		                      treatment=massage, therapist=ana, collect=1)
		visit = recreation.arrive(out["name"])
		undone = recreation.undo_arrival(out["name"])
		self.assertEqual(undone["status"], "Booked")
		self.assertEqual(frappe.db.get_value("Recreation Visit", visit["name"],
		                                      "status"), "Out")
		visit2 = recreation.arrive(out["name"])
		recreation.check_out(visit2["name"])
		with self.assertRaisesRegex(frappe.ValidationError, "already checked out"):
			recreation.undo_arrival(out["name"])
		# a second paid booking: cancel after arrival refunds and closes the visit
		out2 = recreation.book(room.name, f"{d(1)} 13:00:00",
		                       customer=self.customer("UT Undo2"),
		                       treatment=massage, therapist=ana, collect=1)
		visit3 = recreation.arrive(out2["name"])
		cancelled = recreation.cancel_booking(out2["name"], refund=1)
		self.assertEqual(cancelled["status"], "Cancelled")
		self.assertEqual(float(cancelled["refunded_amount"]),
		                 round(1500 + float(out2["tax_amount"]), 2))
		self.assertEqual(frappe.db.get_value("Recreation Visit", visit3["name"],
		                                      "status"), "Out")

	def test_frontend_endpoints_are_whitelisted(self):
		# direct Python calls in tests bypass the HTTP whitelist, which is
		# how a missing decorator once shipped unnoticed: pin the registry
		for fn in (recreation.save_therapist, recreation.report,
		           recreation.save_treatment, recreation.book):
			self.assertIn(fn, frappe.whitelisted)
		self.assertNotIn(recreation.commission_for_period, frappe.whitelisted)

	def test_therapist_treatment_mapping_is_enforced_when_set(self):
		room, massage, ana = self.spa()
		other = recreation.save_treatment(PROP_A, "UT Unmapped Massage", 45, 1100,
		                                  room.name)["name"]
		recreation.save_therapist(PROP_A, "UT Ana", name=ana, treatments=[massage])
		self.assertEqual(recreation.therapist_treatments(ana), [massage])
		setup = recreation.spa_setup(PROP_A)
		row = [x for x in setup["therapists"] if x["name"] == ana][0]
		self.assertEqual(row["treatments"], [massage])
		with self.assertRaisesRegex(frappe.ValidationError, "does not offer"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT WrongTherapist"),
			                treatment=other, therapist=ana)
		ok = recreation.book(room.name, f"{d(1)} 10:00:00",
		                     customer=self.customer("UT RightTherapist"),
		                     treatment=massage, therapist=ana)
		self.assertEqual(ok["name"], ok["bookings"][0])
		# a therapist with no mapping yet (legacy) can still do any treatment
		bob = recreation.save_therapist(PROP_A, "UT Bob")["name"]
		ok2 = recreation.book(room.name, f"{d(1)} 12:00:00",
		                      customer=self.customer("UT Legacy"),
		                      treatment=other, therapist=bob)
		self.assertEqual(ok2["name"], ok2["bookings"][0])

	def test_service_therapist_required_and_buffers(self):
		room, massage, ana = self.spa()
		needed = recreation.save_treatment(
			PROP_A, "UT Needed Therapist", 60, 1500, room.name,
			therapist_required=1, prep_minutes=10, cleanup_minutes=10)["name"]
		with self.assertRaisesRegex(frappe.ValidationError, "needs a therapist"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT NoTherapist"),
			                treatment=needed)
		first = recreation.book(room.name, f"{d(1)} 10:00:00",
		                        customer=self.customer("UT Buffered"),
		                        treatment=needed, therapist=ana)
		self.assertEqual(first["ends_at"], f"{d(1)} 11:00:00")
		# cleanup blocks the room until 11:10, prep blocks from 09:50
		bob = recreation.save_therapist(PROP_A, "UT Bob")["name"]
		with self.assertRaisesRegex(frappe.ValidationError, "fully booked"):
			recreation.book(room.name, f"{d(1)} 11:05:00",
			                customer=self.customer("UT TooSoon"),
			                treatment=massage, therapist=bob)
		ok = recreation.book(room.name, f"{d(1)} 11:10:00",
		                     customer=self.customer("UT JustInTime"),
		                     treatment=massage, therapist=bob)
		self.assertEqual(ok["name"], ok["bookings"][0])

	def test_therapist_working_days_and_breaks(self):
		room, massage, ana = self.spa()
		wd = frappe.utils.getdate(d(1)).weekday()
		others = ",".join(str(x) for x in range(7) if x != wd)
		recreation.save_therapist(PROP_A, "UT Ana", name=ana, working_days=others)
		with self.assertRaisesRegex(frappe.ValidationError, "does not work"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT OffDay"),
			                treatment=massage, therapist=ana)
		recreation.save_therapist(PROP_A, "UT Ana", name=ana,
		                          working_days="0,1,2,3,4,5,6", breaks="10:30-10:45")
		with self.assertRaisesRegex(frappe.ValidationError, "on a break"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT BreakTime"),
			                treatment=massage, therapist=ana)

	def test_booking_modes_and_operating_days(self):
		room, massage, ana = self.spa()
		# appointment-only facility refuses a plain session booking
		recreation.save_facility(PROP_A, room.facility_name, category="Spa",
		                         capacity=1, access="Paid", price=0, status="Open",
		                         opens="09:00:00", closes="21:00:00",
		                         name=room.name, booking_mode="Appointment")
		with self.assertRaisesRegex(frappe.ValidationError, "appointments only"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT SessionOnly"))
		with self.assertRaisesRegex(frappe.ValidationError, "appointments only"):
			recreation.check_in(room.name, customer=self.customer("UT WalkInSpa"))
		# timed-session-only facility refuses a treatment booking
		pool = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Session Pool", "category": "Pool", "capacity": 4,
			"access": "Both", "price": 300, "status": "Open",
			"opens": "07:00:00", "closes": "21:00:00", "slot_minutes": 60,
			"booking_mode": "Timed Session",
		}).insert(ignore_permissions=True)
		with self.assertRaisesRegex(frappe.ValidationError, "timed sessions only"):
			recreation.book(pool.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT TreatPool"),
			                treatment=massage)
		# operating days: exclude the booking weekday
		wd = frappe.utils.getdate(d(1)).weekday()
		others = ",".join(str(x) for x in range(7) if x != wd)
		recreation.save_facility(PROP_A, pool.facility_name, category="Pool",
		                         capacity=4, access="Both", price=300, status="Open",
		                         opens="07:00:00", closes="21:00:00", slot_minutes=60,
		                         name=pool.name, booking_mode="Hybrid",
		                         operating_days=others)
		with self.assertRaisesRegex(frappe.ValidationError, "closed on that day"):
			recreation.book(pool.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT ClosedDay"))
		self.assertEqual(recreation.slots(pool.name, d(1)), [])

	def test_undo_arrival_restores_membership_credit(self):
		plan = recreation.save_plan(PROP_A, "UT Credit Gym", "Month", 800,
		                            visit_limit=2, facilities=[self.gym.name])["name"]
		who = self.customer("UT Credit")
		recreation.sell_membership(who, plan, starts_on=TODAY)
		out = recreation.book(self.gym.name, f"{d(1)} 10:00:00", customer=who,
		                      ends_at=f"{d(1)} 11:00:00")
		visit = recreation.arrive(out["name"])
		self.assertEqual(visit["payment_mode"], "Membership")
		mem = frappe.db.get_value("Recreation Membership",
		                          filters={"customer": who}, fieldname="visits_used")
		self.assertEqual(mem, 1)
		recreation.undo_arrival(out["name"])
		mem = frappe.db.get_value("Recreation Membership",
		                          filters={"customer": who}, fieldname="visits_used")
		self.assertEqual(mem, 0)
		# arrive again and complete: credit stays consumed
		visit2 = recreation.arrive(out["name"])
		recreation.start_service(out["name"])
		self.assertEqual(frappe.db.get_value("Recreation Booking", out["name"],
		                                      "status"), "In Progress")
		done = recreation.complete_service(out["name"])
		self.assertEqual(done["status"], "Completed")
		self.assertEqual(frappe.db.get_value("Recreation Visit", visit2["name"],
		                                      "status"), "Out")
		mem = frappe.db.get_value("Recreation Membership",
		                          filters={"customer": who}, fieldname="visits_used")
		self.assertEqual(mem, 1)

	def test_treatment_package_membership_covers_booking(self):
		room, massage, ana = self.spa()
		other = recreation.save_treatment(PROP_A, "UT Uncovered", 45, 1100,
		                                  room.name)["name"]
		plan = recreation.save_plan(PROP_A, "UT Spa Package", "Month", 5000,
		                            visit_limit=3, facilities=[room.name],
		                            treatments=[massage])["name"]
		who = self.customer("UT Package Member")
		recreation.sell_membership(who, plan, starts_on=TODAY)
		out = recreation.book(room.name, f"{d(1)} 10:00:00", customer=who,
		                      treatment=massage, therapist=ana)
		self.assertEqual((out["paid"], out["payment_mode"]), (0, "Membership"))
		visit = recreation.arrive(out["name"])
		self.assertEqual(visit["payment_mode"], "Membership")
		mem = frappe.db.get_value("Recreation Membership",
		                          filters={"customer": who}, fieldname="visits_used")
		self.assertEqual(mem, 1)
		recreation.check_out(visit["name"])
		# a treatment the package does not list is paid on arrival as before
		out2 = recreation.book(room.name, f"{d(1)} 12:00:00", customer=who,
		                       treatment=other, therapist=ana)
		self.assertEqual(out2["payment_mode"], None)
		visit2 = recreation.arrive(out2["name"])
		self.assertEqual(visit2["payment_mode"], "Cash")

	def test_therapist_leave_blocks_booking(self):
		room, massage, ana = self.spa()
		recreation.save_therapist(PROP_A, "UT Ana", name=ana,
		                          leave=[{"leave_from": d(1), "leave_to": d(2),
		                                  "reason": "Holiday"}])
		self.assertEqual(len(recreation.therapist_leave(ana)), 1)
		with self.assertRaisesRegex(frappe.ValidationError, "on leave"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT LeaveTest"),
			                treatment=massage, therapist=ana)
		ok = recreation.book(room.name, f"{d(3)} 10:00:00",
		                     customer=self.customer("UT Back"), treatment=massage,
		                     therapist=ana)
		self.assertEqual(ok["name"], ok["bookings"][0])

	def test_resource_auto_assign_and_conflict(self):
		room = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Resource Spa", "category": "Spa", "capacity": 3,
			"access": "Paid", "price": 0, "status": "Open",
			"opens": "09:00:00", "closes": "21:00:00",
		}).insert(ignore_permissions=True)
		massage = recreation.save_treatment(PROP_A, "UT Res Massage", 60, 1500,
		                                   room.name)["name"]
		ra = recreation.save_resource(PROP_A, "UT Room A", facility=room.name)["name"]
		rb = recreation.save_resource(PROP_A, "UT Room B", facility=room.name)["name"]
		at = f"{d(1)} 10:00:00"
		first = recreation.book(room.name, at, customer=self.customer("UT R1"),
		                        treatment=massage)
		self.assertEqual(frappe.db.get_value("Recreation Booking", first["name"],
		                                      "resource"), ra)
		second = recreation.book(room.name, at, customer=self.customer("UT R2"),
		                         treatment=massage)
		self.assertEqual(frappe.db.get_value("Recreation Booking", second["name"],
		                                      "resource"), rb)
		with self.assertRaisesRegex(frappe.ValidationError, "No resource is available"):
			recreation.book(room.name, at, customer=self.customer("UT R3"),
			                treatment=massage)
		at2 = f"{d(1)} 13:00:00"
		recreation.book(room.name, at2, customer=self.customer("UT R4"),
		                treatment=massage, resource=ra)
		with self.assertRaisesRegex(frappe.ValidationError, "resource is booked"):
			recreation.book(room.name, at2, customer=self.customer("UT R5"),
			                treatment=massage, resource=ra)

	def test_treatment_outside_only_and_guest_complimentary_flags(self):
		room = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Both Spa", "category": "Spa", "capacity": 2,
			"access": "Both", "price": 0, "status": "Open",
			"opens": "09:00:00", "closes": "21:00:00",
		}).insert(ignore_permissions=True)
		guests_only = recreation.save_treatment(
			PROP_A, "UT Guests Only", 60, 1500, room.name,
			allow_outside=0)["name"]
		with self.assertRaisesRegex(frappe.ValidationError, "hotel guests only"):
			recreation.book(room.name, f"{d(1)} 10:00:00",
			                customer=self.customer("UT Outsider"),
			                treatment=guests_only)
		# without the complimentary flag, a guest booking charges the folio
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      reservation=self.stay.name, treatment=guests_only,
		                      complimentary=1)
		self.assertEqual(out["payment_mode"], "Folio")
		# with the flag, complimentary works
		comp_ok = recreation.save_treatment(
			PROP_A, "UT Comp Ok", 60, 1500, room.name,
			guest_complimentary=1)["name"]
		out2 = recreation.book(room.name, f"{d(1)} 12:00:00",
		                       reservation=self.stay.name, treatment=comp_ok,
		                       complimentary=1)
		self.assertEqual(out2["payment_mode"], "Complimentary")

	def test_member_treatment_discount_applies_at_booking(self):
		room, massage, ana = self.spa()
		plan = recreation.save_plan(PROP_A, "UT Half Price", "Month", 5000,
		                            facilities=[room.name],
		                            treatment_discount_percent=50)["name"]
		who = self.customer("UT Half Member")
		recreation.sell_membership(who, plan, starts_on=TODAY)
		out = recreation.book(room.name, f"{d(1)} 10:00:00", customer=who,
		                      treatment=massage, therapist=ana, collect=1)
		self.assertEqual(float(out["price"]), 750.0)
		self.assertEqual(float(frappe.db.get_value(
			"Recreation Booking", out["name"], "price")), 750.0)
		full = recreation.book(room.name, f"{d(1)} 12:00:00",
		                       customer=self.customer("UT Full Price"),
		                       treatment=massage, therapist=ana, collect=1)
		self.assertEqual(float(full["price"]), 1500.0)

	def test_suspend_and_resume_membership(self):
		plan = recreation.save_plan(PROP_A, "UT Suspendable", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		who = self.customer("UT Suspend Me")
		sold = recreation.sell_membership(who, plan, starts_on=TODAY)
		recreation.suspend_membership(sold["name"])
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold["name"],
		                                      "status"), "Suspended")
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Cash")  # suspended: not covered
		recreation.check_out(visit["name"])
		recreation.resume_membership(sold["name"])
		visit2 = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit2["payment_mode"], "Membership")
		recreation.check_out(visit2["name"])
		with self.assertRaisesRegex(frappe.ValidationError, "suspended membership can be resumed"):
			recreation.resume_membership(sold["name"])

	def test_daily_and_weekly_membership_caps(self):
		daily_plan = recreation.save_plan(PROP_A, "UT Daily Cap", "Month", 800,
		                                  visit_limit=0, daily_limit=1,
		                                  facilities=[self.gym.name])["name"]
		who = self.customer("UT Daily Cap Member")
		recreation.sell_membership(who, daily_plan, starts_on=TODAY)
		first = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(first["payment_mode"], "Membership")
		recreation.check_out(first["name"])
		second = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(second["payment_mode"], "Cash")  # daily cap reached
		recreation.check_out(second["name"])
		weekly_plan = recreation.save_plan(PROP_A, "UT Weekly Cap", "Month", 800,
		                                   visit_limit=0, weekly_limit=1,
		                                   facilities=[self.gym.name])["name"]
		who2 = self.customer("UT Weekly Cap Member")
		recreation.sell_membership(who2, weekly_plan, starts_on=TODAY)
		first2 = recreation.check_in(self.gym.name, customer=who2)
		self.assertEqual(first2["payment_mode"], "Membership")
		recreation.check_out(first2["name"])
		second2 = recreation.check_in(self.gym.name, customer=who2)
		self.assertEqual(second2["payment_mode"], "Cash")  # weekly cap reached

	def test_therapist_commission_payout_figure(self):
		room, massage, ana = self.spa()
		recreation.save_therapist(PROP_A, "UT Ana", name=ana, commission_percent=10)
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Commission"),
		                      treatment=massage, therapist=ana, collect=1)
		recreation.arrive(out["name"])
		recreation.start_service(out["name"])
		recreation.complete_service(out["name"])
		rep = recreation.report(PROP_A, TODAY, TODAY)
		rows = [c for c in rep["commission"] if c["therapist"] == ana]
		self.assertEqual(len(rows), 1)
		self.assertEqual((rows[0]["bookings"], rows[0]["percent"]), (1, 10.0))
		self.assertEqual(float(rows[0]["base"]), 1500.0)
		self.assertEqual(float(rows[0]["amount"]), 150.0)

	def test_commission_flows_into_profit_and_loss(self):
		from pms_master import books
		room, massage, ana = self.spa()
		recreation.save_therapist(PROP_A, "UT Ana", name=ana, commission_percent=10)
		out = recreation.book(room.name, f"{d(1)} 10:00:00",
		                      customer=self.customer("UT Commission P&L"),
		                      treatment=massage, therapist=ana, collect=1)
		# nothing earned until the service completes
		pnl0 = books.profit_and_loss(PROP_A, TODAY, TODAY)
		self.assertEqual(float(pnl0["commission_total"]), 0.0)
		recreation.arrive(out["name"])
		recreation.start_service(out["name"])
		recreation.complete_service(out["name"])
		pnl = books.profit_and_loss(PROP_A, TODAY, TODAY)
		self.assertEqual(float(pnl["commission_total"]), 150.0)
		self.assertEqual([float(c["amount"]) for c in pnl["commission"]], [150.0])
		# the P&L line and the Recreation Report figure are the same number
		rep = recreation.report(PROP_A, TODAY, TODAY)
		self.assertEqual(float(rep["commission"][0]["amount"]),
		                 float(pnl["commission_total"]))
		# revenue counted the sale once (cash booking query), commission
		# is only the expense side: net already reflects both via books
		self.assertEqual(float(pnl["revenue_total"]) - float(pnl["expense_total"]),
		                 float(pnl["net"]))

	def test_pool_sessions_fill_to_capacity(self):
		pool = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Lap Pool", "category": "Pool", "capacity": 2,
			"access": "Both", "price": 0, "status": "Open",
			"opens": "07:00:00", "closes": "09:00:00", "slot_minutes": 60,
		}).insert(ignore_permissions=True)
		sessions = recreation.slots(pool.name, d(1))
		self.assertEqual([s["starts_at"][11:16] for s in sessions], ["07:00", "08:00"])
		at = sessions[0]["starts_at"]
		recreation.book(pool.name, at, customer=self.customer("UT P1"))
		recreation.book(pool.name, at, customer=self.customer("UT P2"))
		with self.assertRaisesRegex(frappe.ValidationError, "fully booked"):
			recreation.book(pool.name, at, customer=self.customer("UT P3"))
		self.assertEqual(recreation.slots(pool.name, d(1))[0]["free"], 0)

	def test_group_booking_makes_one_row_per_person(self):
		room = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Duo Suite", "category": "Spa", "capacity": 2,
			"access": "Paid", "price": 0, "status": "Open",
			"opens": "09:00:00", "closes": "21:00:00",
		}).insert(ignore_permissions=True)
		massage = recreation.save_treatment(PROP_A, "UT Duo Massage", 60, 1500, room.name)["name"]
		ana = recreation.save_therapist(PROP_A, "UT Duo Ana")["name"]
		at = f"{d(1)} 10:00:00"
		group = recreation.book(room.name, at, reservation=self.stay.name,
		                        treatment=massage, therapist=ana, people=2)
		self.assertEqual(group["people"], 2)
		self.assertEqual(len(group["bookings"]), 2)
		for name in group["bookings"]:
			row = frappe.db.get_value("Recreation Booking", name,
			                          ["therapist", "status"], as_dict=True)
			self.assertEqual((row.therapist, row.status), (ana, "Booked"))
		with self.assertRaisesRegex(frappe.ValidationError, "fully booked"):
			recreation.book(room.name, at, customer=self.customer("UT Third"),
			                treatment=massage, therapist=ana)

	def test_folio_charge_links_back_to_the_visit(self):
		visit = recreation.check_in(self.gym.name, reservation=self.stay.name)
		recreation.check_out(visit["name"])
		rows = frappe.get_all("Folio Charge",
		                      filters={"reservation": self.stay.name,
		                               "charge_type": "Misc"},
		                      fields=["idempotency_key"])
		self.assertEqual([r.idempotency_key for r in rows], [visit["name"]])

	def test_cancel_membership_stops_covering_and_cannot_renew(self):
		who = self.customer("UT Cancel")
		plan = recreation.save_plan(PROP_A, "UT Cancel Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, plan, starts_on=TODAY)
		recreation.cancel_membership(sold["name"])
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold["name"], "status"),
		                 "Cancelled")
		with self.assertRaisesRegex(frappe.ValidationError, "already cancelled"):
			recreation.cancel_membership(sold["name"])
		with self.assertRaisesRegex(frappe.ValidationError, "cancelled"):
			recreation.renew_membership(sold["name"])
		# entry is no longer covered: the walk-in price applies
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Cash")
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold["name"],
		                                     "visits_used"), 0)

	def test_selling_an_already_active_plan_is_refused(self):
		who = self.customer("UT Dup")
		gym_plan = recreation.save_plan(PROP_A, "UT Dup Gym", "Month", 800,
		                                facilities=[self.gym.name])["name"]
		spa_room, _massage, _ana = self.spa()
		spa_plan = recreation.save_plan(PROP_A, "UT Dup Spa", "Month", 2000,
		                                facilities=[spa_room.name])["name"]
		recreation.sell_membership(who, gym_plan, starts_on=TODAY)
		with self.assertRaisesRegex(frappe.ValidationError, "already has an active"):
			recreation.sell_membership(who, gym_plan, starts_on=TODAY)
		# a different plan (another facility) can be sold alongside it
		self.assertTrue(recreation.sell_membership(who, spa_plan, starts_on=TODAY)["name"])
		# desk() reports both active subscriptions for the sell card warning
		active = [m for m in recreation.desk(PROP_A)["memberships"] if m["customer"] == who]
		self.assertEqual({m["plan"] for m in active}, {gym_plan, spa_plan})

	def test_sell_card_payment_details_are_validated(self):
		who = self.customer("UT Card")
		plan = recreation.save_plan(PROP_A, "UT Card Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		with self.assertRaisesRegex(frappe.ValidationError, "Card network must be one of"):
			recreation.sell_membership(who, plan, starts_on=TODAY, mode="Card",
			                           card_network="NonsenseCard")
		with self.assertRaisesRegex(frappe.ValidationError, "last 4 digits"):
			recreation.sell_membership(who, plan, starts_on=TODAY, mode="Card",
			                           card_network="Visa", card_last4="12")
		sold = recreation.sell_membership(who, plan, starts_on=TODAY, mode="Card",
		                                  card_network="visa", card_last4="4242",
		                                  payment_reference="slip-99")
		self.assertTrue(sold["name"])

	def test_unpaid_membership_does_not_cover_and_pass_scan_refuses(self):
		room, _massage, _ana = self.spa()
		plan = recreation.save_plan(PROP_A, "UT Unpaid Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		unpaid = self.customer("UT Unpaid")
		recreation.sell_membership(unpaid, plan, starts_on=TODAY, paid=0)
		visit = recreation.check_in(self.gym.name, customer=unpaid)
		self.assertEqual(visit["payment_mode"], "Cash")  # not covered: walk-in price
		recreation.check_out(visit["name"])
		code = recreation.entry_pass(customer=unpaid)["code"]
		with self.assertRaisesRegex(frappe.ValidationError, "No active membership"):
			recreation.check_in_by_pass(self.gym.name, code)
		paid_who = self.customer("UT Paid")
		recreation.sell_membership(paid_who, plan, starts_on=TODAY)
		code = recreation.entry_pass(customer=paid_who)["code"]
		scanned = recreation.check_in_by_pass(self.gym.name, code)
		self.assertEqual(scanned["payment_mode"], "Membership")
		# ledger membership rows carry visits used/left
		ledger = recreation.membership_ledger(paid_who)
		row = [e for e in ledger["entries"] if e["kind"] == "Membership"][0]
		self.assertEqual((row["visits_used"], row["visits_left"]), (1, None))

	def test_future_membership_visible_on_desk_but_not_counted_active(self):
		who = self.customer("UT Future")
		plan = recreation.save_plan(PROP_A, "UT Future Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		before = recreation.report(PROP_A, TODAY, TODAY)["memberships"]["active"]
		recreation.sell_membership(who, plan, starts_on=d(5))
		desk_rows = [m for m in recreation.desk(PROP_A)["memberships"] if m["customer"] == who]
		self.assertEqual(len(desk_rows), 1)
		self.assertEqual(recreation.report(PROP_A, TODAY, TODAY)["memberships"]["active"], before)

	def test_one_active_visit_per_person_across_facilities(self):
		room, _massage, _ana = self.spa()
		who = self.customer("UT OneVisit")
		plan = recreation.save_plan(PROP_A, "UT OneVisit Plan", "Month", 100,
		                            facilities=[self.gym.name, room.name])["name"]
		recreation.sell_membership(who, plan, starts_on=TODAY)
		v1 = recreation.check_in(self.gym.name, customer=who)
		with self.assertRaisesRegex(frappe.ValidationError, "already inside"):
			recreation.check_in(room.name, customer=who)
		code = recreation.entry_pass(customer=who)["code"]
		with self.assertRaisesRegex(frappe.ValidationError, "already inside"):
			recreation.check_in_by_pass(room.name, code)
		recreation.check_out(v1["name"])
		v2 = recreation.check_in(room.name, customer=who)
		recreation.check_out(v2["name"])
		frappe.db.set_value("Reservation", self.stay.name, {"adults": 1, "children": 0})
		gv = recreation.check_in(room.name, reservation=self.stay.name)
		with self.assertRaisesRegex(frappe.ValidationError, "already inside"):
			recreation.check_in(self.gym.name, reservation=self.stay.name)
		recreation.check_out(gv["name"])

	def test_coverage_snapshot_survives_plan_edits(self):
		pool = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Snap Pool", "category": "Pool", "capacity": 5,
			"access": "Both", "price": 300, "status": "Open",
		}).insert(ignore_permissions=True)
		who = self.customer("UT Snap")
		plan = recreation.save_plan(PROP_A, "UT Snap Plan", "Month", 800, visit_limit=1,
		                            facilities=[self.gym.name])["name"]
		recreation.sell_membership(who, plan, starts_on=TODAY)
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Membership")
		recreation.check_out(visit["name"])
		# editing the plan afterwards must not rewrite the sold membership:
		# snapshot limit (1, now used up) still applies at the gym...
		recreation.save_plan(PROP_A, "UT Snap Plan", "Month", 800, visit_limit=99,
		                     facilities=[pool.name], name=plan)
		again = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(again["payment_mode"], "Cash")
		recreation.check_out(again["name"])
		# ...and the snapshot facility list is still gym-only, not the pool
		swim = recreation.check_in(pool.name, customer=who)
		self.assertEqual(swim["payment_mode"], "Cash")

	def test_future_start_sale_respects_existing_coverage_window(self):
		who = self.customer("UT Fut")
		day = recreation.save_plan(PROP_A, "UT Fut Day", "Day", 100, visit_limit=1,
		                           facilities=[self.gym.name])["name"]
		month = recreation.save_plan(PROP_A, "UT Fut Month", "Month", 800,
		                             facilities=[self.gym.name])["name"]
		recreation.sell_membership(who, day, starts_on=TODAY)
		# a monthly starting tomorrow does not overlap today's day pass
		self.assertTrue(recreation.sell_membership(who, month, starts_on=d(1))["name"])
		# but a second monthly starting tomorrow overlaps the future one
		with self.assertRaisesRegex(frappe.ValidationError, "already has an active"):
			recreation.sell_membership(who, month, starts_on=d(1))

	def test_guest_party_may_check_in_up_to_party_size(self):
		pool = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Party Pool", "category": "Pool", "capacity": 5,
			"access": "Both", "price": 100, "status": "Open",
		}).insert(ignore_permissions=True)
		frappe.db.set_value("Reservation", self.stay.name, {"adults": 2, "children": 1})
		v1 = recreation.check_in(pool.name, reservation=self.stay.name)
		v2 = recreation.check_in(pool.name, reservation=self.stay.name)
		v3 = recreation.check_in(pool.name, reservation=self.stay.name)
		with self.assertRaisesRegex(frappe.ValidationError, "already inside"):
			recreation.check_in(pool.name, reservation=self.stay.name)
		recreation.check_out(v1["name"])
		self.assertTrue(recreation.check_in(pool.name, reservation=self.stay.name)["name"])
		recreation.check_out(v2["name"])
		recreation.check_out(v3["name"])

	def test_exhausted_monthly_allows_day_pass_but_not_another_long_pack(self):
		who = self.customer("UT Ov")
		month = recreation.save_plan(PROP_A, "UT Ov Month", "Month", 800, visit_limit=1,
		                             facilities=[self.gym.name])["name"]
		day = recreation.save_plan(PROP_A, "UT Ov Day", "Day", 100, visit_limit=1,
		                           facilities=[self.gym.name])["name"]
		month2 = recreation.save_plan(PROP_A, "UT Ov Month2", "Month", 900,
		                              facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, month, starts_on=TODAY)
		visit = recreation.check_in(self.gym.name, customer=who)  # uses the only visit
		recreation.check_out(visit["name"])
		# exhausted: a day top-up is allowed, another long pack is not
		day_sold = recreation.sell_membership(who, day, starts_on=TODAY)
		with self.assertRaises(frappe.ValidationError):
			recreation.sell_membership(who, month2, starts_on=TODAY)
		# cancel both (no refund), then the long pack sells again
		recreation.cancel_membership(sold["name"])
		recreation.cancel_membership(day_sold["name"])
		self.assertTrue(recreation.sell_membership(who, month2, starts_on=TODAY)["name"])

	def test_covering_monthly_blocks_day_pass_for_same_facility(self):
		room, _massage, _ana = self.spa()
		who = self.customer("UT Cov")
		month = recreation.save_plan(PROP_A, "UT Cov Gym Month", "Month", 800,
		                             facilities=[self.gym.name])["name"]
		day = recreation.save_plan(PROP_A, "UT Cov Gym Day", "Day", 100,
		                           facilities=[self.gym.name])["name"]
		spa_month = recreation.save_plan(PROP_A, "UT Cov Spa Month", "Month", 2000,
		                                 facilities=[room.name])["name"]
		recreation.sell_membership(who, month, starts_on=TODAY)
		with self.assertRaisesRegex(frappe.ValidationError, "already has an active"):
			recreation.sell_membership(who, day, starts_on=TODAY)
		self.assertTrue(recreation.sell_membership(who, spa_month, starts_on=TODAY)["name"])

	def test_sell_and_check_in_rolls_back_when_facility_full(self):
		room, _massage, _ana = self.spa()  # capacity 1
		plan = recreation.save_plan(PROP_A, "UT BuyIn Spa", "Month", 500,
		                            facilities=[room.name])["name"]
		buyer = self.customer("UT BuyIn")
		guest_visit = recreation.check_in(room.name, reservation=self.stay.name)
		with self.assertRaisesRegex(frappe.ValidationError, "capacity"):
			recreation.sell_and_check_in(buyer, plan, room.name)
		self.assertEqual(frappe.db.count("Recreation Membership", {"customer": buyer}), 0)
		recreation.check_out(guest_visit["name"])
		out = recreation.sell_and_check_in(buyer, plan, room.name)
		self.assertEqual(out["visit"]["payment_mode"], "Membership")
		self.assertEqual(frappe.db.get_value("Recreation Visit", out["visit"]["name"],
		                                     "membership"), out["name"])

	def test_party_check_in_guest_one_folio_line_and_limits(self):
		pool = frappe.get_doc({
			"doctype": "Recreation Facility", "property": PROP_A,
			"facility_name": "UT Party Pool", "category": "Pool", "capacity": 5,
			"access": "Both", "price": 100, "status": "Open",
		}).insert(ignore_permissions=True)
		frappe.db.set_value("Reservation", self.stay.name, {"adults": 2, "children": 1})
		with self.assertRaisesRegex(frappe.ValidationError, "booking is for 3 people"):
			recreation.check_in_party(pool.name, passes=4, reservation=self.stay.name)
		self.assertEqual(frappe.db.count("Recreation Visit", {"reservation": self.stay.name}), 0)
		out = recreation.check_in_party(pool.name, passes=2, reservation=self.stay.name)
		self.assertEqual(len(out["visits"]), 2)
		posted = charges(self.stay.name, "Spa")  # Pool maps to the Spa charge type
		self.assertEqual([(p.description, float(p.amount)) for p in posted],
		                 [("UT Party Pool access ×2", 200.0)])
		# one more fits (party of 3), the next does not
		recreation.check_in(pool.name, reservation=self.stay.name)
		with self.assertRaisesRegex(frappe.ValidationError, "already inside"):
			recreation.check_in(pool.name, reservation=self.stay.name)

	def test_sell_and_check_in_party_beyond_limit_rolls_back(self):
		plan = recreation.save_plan(PROP_A, "UT Party Plan", "Day", 500, visit_limit=1,
		                            facilities=[self.gym.name])["name"]
		buyer = self.customer("UT PartyBuy")
		with self.assertRaisesRegex(frappe.ValidationError, "does not cover 2 people"):
			recreation.sell_and_check_in(buyer, plan, self.gym.name, passes=2)
		self.assertEqual(frappe.db.count("Recreation Membership", {"customer": buyer}), 0)
		out = recreation.sell_and_check_in(buyer, plan, self.gym.name, passes=1)
		self.assertEqual(out["visit"]["payment_mode"], "Membership")

	def test_refund_membership_stops_covering_and_marks_refunded(self):
		who = self.customer("UT Refund")
		plan = recreation.save_plan(PROP_A, "UT Refund Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, plan, starts_on=TODAY)
		out = recreation.refund_membership(sold["name"])
		self.assertEqual(out["receipt"], sold["name"])
		row = frappe.db.get_value("Recreation Membership", sold["name"],
		                          ["status", "refunded", "refunded_on", "cancelled_on"],
		                          as_dict=True)
		self.assertEqual((row.status, int(row.refunded or 0)), ("Cancelled", 1))
		self.assertTrue(row.refunded_on and row.cancelled_on)
		with self.assertRaisesRegex(frappe.ValidationError, "already refunded"):
			recreation.refund_membership(sold["name"])
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Cash")  # no longer covered

	def test_freeze_unfreeze_and_transfer(self):
		plan = recreation.save_plan(PROP_A, "UT Freeze Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		who = self.customer("UT Freeze")
		sold = recreation.sell_membership(who, plan, starts_on=TODAY)
		orig_end = frappe.db.get_value("Recreation Membership", sold["name"], "ends_on")
		frozen = recreation.freeze_membership(sold["name"], d(2))
		self.assertEqual(frozen["frozen_until"], d(2))
		self.assertEqual(frozen["ends_on"],
		                 str(frappe.utils.add_days(orig_end, 3)))
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Cash")  # frozen: not covered
		recreation.check_out(visit["name"])
		recreation.unfreeze_membership(sold["name"])
		self.assertEqual(str(frappe.db.get_value("Recreation Membership", sold["name"],
		                                         "ends_on")), str(orig_end))
		other = self.customer("UT Freeze2")
		recreation.transfer_membership(sold["name"], other)
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold["name"],
		                                     "customer"), other)
		visit = recreation.check_in(self.gym.name, customer=other)
		self.assertEqual(visit["payment_mode"], "Membership")

	def test_upgrade_credits_unused_days(self):
		who = self.customer("UT Up")
		old_plan = recreation.save_plan(PROP_A, "UT Up Old", "Month", 800,
		                                facilities=[self.gym.name])["name"]
		new_plan = recreation.save_plan(PROP_A, "UT Up New", "Month", 1000,
		                                facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, old_plan, starts_on=TODAY)
		out = recreation.upgrade_membership(sold["name"], new_plan)
		self.assertEqual(float(out["credit_amount"]), 800.0)  # upgraded on day one
		self.assertEqual(float(out["due_amount"]), 200.0)
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold["name"],
		                                     "status"), "Cancelled")
		self.assertEqual(float(frappe.db.get_value("Recreation Membership", out["name"],
		                                           "amount")), 200.0)
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Membership")

	def test_expired_pass_code_is_refused(self):
		code = recreation.pass_code("C", "RC-UT", "20000101")
		with self.assertRaisesRegex(frappe.ValidationError, "expired"):
			recreation.read_pass(code)
		fresh = recreation.pass_code("C", "RC-UT", "29990101")
		self.assertEqual(recreation.read_pass(fresh), ("C", "RC-UT"))

	def test_stale_visit_flagged_on_desk(self):
		who = self.customer("UT Stale")
		visit = recreation.check_in(self.gym.name, customer=who)
		frappe.db.set_value("Recreation Visit", visit["name"], "started_at", f"{d(-1)} 10:00:00")
		row = [v for v in recreation.desk(PROP_A)["visits"] if v["name"] == visit["name"]][0]
		self.assertTrue(row["stale"])
		recreation.check_out(visit["name"])

	def test_upgrade_credits_unused_days(self):
		who = self.customer("UT Up")
		old_plan = recreation.save_plan(PROP_A, "UT Up Old", "Month", 800,
		                                facilities=[self.gym.name])["name"]
		new_plan = recreation.save_plan(PROP_A, "UT Up New", "Month", 1000,
		                                facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, old_plan, starts_on=TODAY)
		out = recreation.upgrade_membership(sold["name"], new_plan)
		self.assertEqual(float(out["credit_amount"]), 800.0)  # upgraded on day one
		self.assertEqual(float(out["due_amount"]), 200.0)
		self.assertEqual(frappe.db.get_value("Recreation Membership", sold["name"],
		                                     "status"), "Cancelled")
		self.assertEqual(float(frappe.db.get_value("Recreation Membership", out["name"],
		                                           "amount")), 200.0)
		visit = recreation.check_in(self.gym.name, customer=who)
		self.assertEqual(visit["payment_mode"], "Membership")
		with self.assertRaisesRegex(frappe.ValidationError, "already on this plan"):
			recreation.upgrade_membership(out["name"], new_plan)

	def test_treatment_and_therapist_edit_and_disable(self):
		room, massage, ana = self.spa()
		recreation.save_treatment(PROP_A, "UT Massage Deluxe", 90, 1800,
		                          facility=room.name, name=massage)
		row = frappe.db.get_value("Recreation Treatment", massage,
		                          ["treatment_name", "duration", "price"], as_dict=True)
		self.assertEqual((row.treatment_name, row.duration, float(row.price)),
		                 ("UT Massage Deluxe", 90, 1800.0))
		recreation.save_treatment(PROP_A, "UT Massage Deluxe", 90, 1800,
		                          facility=room.name, disabled=1, name=massage)
		setup = recreation.spa_setup(PROP_A)
		self.assertEqual([x["disabled"] for x in setup["treatments"] if x["name"] == massage], [1])
		with self.assertRaisesRegex(frappe.ValidationError, "not offered"):
			recreation.book(room.name, f"{d(1)} 10:00:00", customer=self.customer("UT T"),
			                treatment=massage, therapist=ana)
		recreation.save_therapist(PROP_A, "UT Ana", disabled=1, name=ana)
		setup = recreation.spa_setup(PROP_A)
		self.assertEqual([x["disabled"] for x in setup["therapists"] if x["name"] == ana], [1])

	def test_reschedule_booking(self):
		room, massage, ana = self.spa()
		first = recreation.book(room.name, f"{d(1)} 10:00:00",
		                        customer=self.customer("UT R1"),
		                        treatment=massage, therapist=ana)
		other = recreation.book(room.name, f"{d(1)} 12:00:00",
		                        customer=self.customer("UT R2"),
		                        treatment=massage, therapist=ana)
		with self.assertRaises(frappe.ValidationError):
			recreation.reschedule_booking(first["name"], room.name, f"{d(1)} 11:30:00",
			                              customer=first and frappe.db.get_value(
				                              "Recreation Booking", first["name"], "customer"),
			                              treatment=massage, therapist=ana)
		moved = recreation.reschedule_booking(
			first["name"], room.name, f"{d(1)} 14:00:00",
			customer=frappe.db.get_value("Recreation Booking", first["name"], "customer"),
			treatment=massage, therapist=ana)
		self.assertEqual(moved["starts_at"][:16], f"{d(1)} 14:00")
		recreation.arrive(first["name"])
		with self.assertRaisesRegex(frappe.ValidationError, "arrived"):
			recreation.reschedule_booking(
				first["name"], room.name, f"{d(1)} 16:00:00",
				customer=frappe.db.get_value("Recreation Booking", first["name"], "customer"),
				treatment=massage, therapist=ana)
		self.assertEqual(frappe.db.get_value("Recreation Booking", other["name"], "status"),
		                 "Booked")

	def test_deletes_refuse_when_referenced_and_succeed_when_unused(self):
		room, massage, ana = self.spa()
		who = self.customer("UT Del")
		plan = recreation.save_plan(PROP_A, "UT Del Plan", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, plan, starts_on=TODAY)
		booking = recreation.book(room.name, f"{d(1)} 10:00:00", customer=who,
		                          treatment=massage, therapist=ana)
		for fn, arg in ((recreation.delete_facility, room.name),
		                (recreation.delete_plan, plan),
		                (recreation.delete_treatment, massage),
		                (recreation.delete_therapist, ana),
		                (recreation.delete_customer, who)):
			with self.assertRaisesRegex(frappe.ValidationError, "cannot be deleted"):
				fn(arg)
		free_fac = recreation.save_facility(PROP_A, "UT Temp Gym")["name"]
		free_plan = recreation.save_plan(PROP_A, "UT Temp Plan", "Day", 100)["name"]
		free_treat = recreation.save_treatment(PROP_A, "UT Temp Treat", 30, 100)["name"]
		free_ther = recreation.save_therapist(PROP_A, "UT Temp Ther")["name"]
		free_cust = recreation.register_customer(PROP_A, "UT Temp Cust", "+91 90000 31337")["name"]
		for fn, arg, dt in ((recreation.delete_facility, free_fac, "Recreation Facility"),
		                    (recreation.delete_plan, free_plan, "Recreation Plan"),
		                    (recreation.delete_treatment, free_treat, "Recreation Treatment"),
		                    (recreation.delete_therapist, free_ther, "Recreation Therapist"),
		                    (recreation.delete_customer, free_cust, "Recreation Customer")):
			self.assertEqual(fn(arg)["deleted"], arg)
			self.assertFalse(frappe.db.exists(dt, arg))
		self.assertTrue(frappe.db.exists("Recreation Booking", booking["name"]))
		self.assertTrue(frappe.db.exists("Recreation Membership", sold["name"]))

	def test_receipts_and_the_report(self):
		who = self.customer()
		plan = recreation.save_plan(PROP_A, "UT Gym Month", "Month", 800,
		                            facilities=[self.gym.name])["name"]
		sold = recreation.sell_membership(who, plan, starts_on=TODAY, mode="Card")
		walk = recreation.check_in(self.gym.name, customer=self.customer("UT Walk"))
		recreation.check_out(walk["name"])
		guest = recreation.check_in(self.gym.name, reservation=self.stay.name)
		self.assertEqual(recreation.receipt(sold["name"])["paid_by"], "Card")
		self.assertEqual(recreation.receipt(walk["name"])["amount"], 200)
		with self.assertRaises(frappe.ValidationError):  # a folio charge has the bill
			recreation.receipt(guest["name"])
		out = recreation.report(PROP_A, TODAY, TODAY)
		self.assertEqual(out["use"], {"guest": 1, "external": 1})
		self.assertEqual(out["revenue"]["guest"], 200)
		self.assertEqual(out["revenue"]["membership"], 800)
		self.assertEqual(out["by_facility"]["UT Gym"]["visits"], 2)
		self.assertEqual(out["by_facility"]["UT Gym"]["revenue"], 200 + 200 + 800)
		# per-facility GST: the walk-in's cash tax + the membership sale tax
		# (the guest's folio visit carries no visit tax)
		walk_tax = float(frappe.db.get_value("Recreation Visit", walk["name"],
		                                      "tax_amount") or 0)
		self.assertEqual(out["by_facility"]["UT Gym"]["tax"],
		                 round(walk_tax + float(sold["tax_amount"]), 2))
		self.assertEqual(out["revenue"]["tax_collected"],
		                 out["by_facility"]["UT Gym"]["tax"])
		self.assertEqual(out["memberships"]["active"], 1)

def patch_now():
	from unittest.mock import patch
	from contextlib import ExitStack
	stack = ExitStack()
	stack.enter_context(patch("pms_master.recreation.now_datetime",
	                          return_value=get_datetime(f"{TODAY} 10:00:00")))
	stack.enter_context(patch("pms_master.recreation.nowtime", return_value="10:00:00"))
	return stack
