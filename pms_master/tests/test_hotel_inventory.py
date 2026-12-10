"""General hotel inventory: masters, procurement, movements, counts,
assets, tenant isolation and the finance-event layer. Runs alongside the
kitchen-stock suite, which must keep passing untouched (see the F&B smoke
test at the end)."""

from __future__ import annotations

import frappe
from frappe.utils import flt, nowdate

from pms_master import hotel_inventory as hi
from pms_master import inventory as kitchen
from pms_master import payables
from pms_master.settings import clear_cache, write_kv
from pms_master.tests.audit_fixtures import PROP_A, PROP_B, AuditTestCase, ensure_user, make_property

STOREKEEPER = "hotel.inventory.storekeeper@test.local"


class HotelInventoryCase(AuditTestCase):
    def setUp(self):
        super().setUp()
        make_property(PROP_A)
        make_property(PROP_B)
        hi.seed_defaults(PROP_A)
        hi.seed_defaults(PROP_B)
        self._set(PROP_A, "inventory_allow_self_approval", 1)
        self._set(PROP_B, "inventory_allow_self_approval", 1)
        self.main = self.location("MAIN", "Main Store", PROP_A)
        self.hk_store = self.location("HK", "Housekeeping Store", PROP_A, "Department")
        self.bottle = self.uom("bottle", "Bottles", PROP_A)
        self.carton = self.uom("carton", "Cartons", PROP_A)
        self.pc = self.uom("pc", "Pieces", PROP_A)
        hi.save_uom_conversion(PROP_A, self.carton, self.bottle, 24)
        self.shampoo = self.item("SHAMPOO", "Shampoo 250ml", self.bottle, self.carton, 10)
        self.soap = self.item("SOAP", "Soap Bar", self.pc, self.pc, 5)
        self.vendor = payables.save_vendor(PROP_A, "UT General Supplier")["vendor"]

    def _set(self, prop, key, val):
        write_kv(prop, key, val)
        clear_cache(prop)

    def location(self, code, name, prop=PROP_A, ltype="Store"):
        existing = frappe.db.get_value("Inventory Location",
                                       {"property": prop, "location_code": code}, "name")
        if existing:
            return existing
        return frappe.get_doc({"doctype": "Inventory Location", "property": prop,
                               "location_code": code, "location_name": name,
                               "location_type": ltype}).insert(ignore_permissions=True).name

    def uom(self, code, name, prop=PROP_A):
        existing = frappe.db.get_value("Inventory UOM",
                                       {"property": prop, "uom_code": code}, "name")
        if existing:
            return existing
        return frappe.get_doc({"doctype": "Inventory UOM", "property": prop,
                               "uom_code": code, "uom_name": name}).insert(ignore_permissions=True).name

    def item(self, code, name, base, purchase=None, cost=0, prop=PROP_A):
        return hi.save_item(prop, code, name, base, purchase_uom=purchase,
                            default_purchase_cost=cost)["name"]

    def balance(self, location, item, prop=PROP_A):
        return hi.stock_balance(prop, location, item)["qty_on_hand"]

    def receive(self, qty, item=None, location=None, cost=10, prop=PROP_A, supplier=None):
        """Receive through a real PO -> approve -> GRN, in purchase units."""
        item = item or self.shampoo
        location = location or self.main
        supplier = supplier or self.vendor
        base_uom = hi.check_item(prop, item)["base_uom"]
        po = hi.create_purchase_order(prop, supplier, [
            {"item": item, "qty_ordered": qty, "purchase_uom": base_uom,
             "unit_price": cost, "tax_rate": 0}])["name"]
        hi.approve_purchase_order(prop, po)
        grn = hi.post_goods_receipt(prop, location, [
            {"item": item, "qty_received": qty, "qty_accepted": qty, "purchase_uom": base_uom,
             "unit_cost": cost, "cost_per_purchase_unit": 1}], purchase_order=po,
            supplier=supplier, idempotency_key=f"UT-{po}")
        return grn["name"]


class TestItemMaster(HotelInventoryCase):
    def test_duplicate_item_code_refused(self):
        with self.assertRaises(frappe.ValidationError):
            self.item("SHAMPOO", "Another Shampoo", self.bottle)

    def test_seed_defaults_are_idempotent(self):
        before = frappe.db.count("Inventory Category", {"property": PROP_A})
        hi.seed_defaults(PROP_A)
        self.assertEqual(frappe.db.count("Inventory Category", {"property": PROP_A}), before)

    def test_item_with_history_cannot_be_deleted(self):
        self.receive(2, self.soap, cost=5)
        with self.assertRaises(frappe.ValidationError):
            hi.delete_item(self.soap)


class TestPurchaseFlow(HotelInventoryCase):
    def test_po_creation_moves_no_stock_and_no_money(self):
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.shampoo, "qty_ordered": 10, "unit_price": 240}])["name"]
        self.assertEqual(self.balance(self.main, self.shampoo), 0)
        self.assertEqual(frappe.db.count("Inventory Financial Event",
                                         {"source_name": po}), 0)

    def test_partial_then_full_receipt_with_conversion(self):
        # 10 cartons of 24 bottles, at 240 per carton -> 240 bottles @ 10
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.shampoo, "qty_ordered": 10, "purchase_uom": self.carton,
             "unit_price": 240}])["name"]
        hi.approve_purchase_order(PROP_A, po)
        hi.post_goods_receipt(PROP_A, self.main, [
            {"item": self.shampoo, "qty_received": 4, "qty_accepted": 4,
             "unit_cost": 240, "cost_per_purchase_unit": 1, "purchase_uom": self.carton}],
            purchase_order=po, idempotency_key="UT-PART-1")
        self.assertEqual(self.balance(self.main, self.shampoo), 96)
        self.assertEqual(frappe.db.get_value("Inventory Purchase Order", po, "status"),
                         "Partially Received")
        hi.post_goods_receipt(PROP_A, self.main, [
            {"item": self.shampoo, "qty_received": 6, "qty_accepted": 6,
             "unit_cost": 240, "cost_per_purchase_unit": 1, "purchase_uom": self.carton}],
            purchase_order=po, idempotency_key="UT-PART-2")
        self.assertEqual(self.balance(self.main, self.shampoo), 240)
        self.assertEqual(frappe.db.get_value("Inventory Purchase Order", po, "status"),
                         "Fully Received")
        self.assertAlmostEqual(frappe.db.get_value("Inventory Item", self.shampoo,
                                                   "default_purchase_cost"), 10)

    def test_receiving_more_than_ordered_refused(self):
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.soap, "qty_ordered": 5, "unit_price": 5}])["name"]
        hi.approve_purchase_order(PROP_A, po)
        with self.assertRaises(frappe.ValidationError):
            hi.post_goods_receipt(PROP_A, self.main, [
                {"item": self.soap, "qty_received": 6, "qty_accepted": 6, "unit_cost": 5}],
                purchase_order=po, idempotency_key="UT-OVER")

    def test_grn_idempotent_retry_does_not_double_stock(self):
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.soap, "qty_ordered": 5, "unit_price": 5}])["name"]
        hi.approve_purchase_order(PROP_A, po)
        rows = [{"item": self.soap, "qty_received": 5, "qty_accepted": 5, "unit_cost": 5}]
        first = hi.post_goods_receipt(PROP_A, self.main, rows, purchase_order=po,
                                      idempotency_key="UT-DUP")
        again = hi.post_goods_receipt(PROP_A, self.main, rows, purchase_order=po,
                                      idempotency_key="UT-DUP")
        self.assertTrue(again.get("duplicate"))
        self.assertEqual(again["name"], first["name"])
        self.assertEqual(self.balance(self.main, self.soap), 5)

    def test_rejected_and_damaged_never_enter_stock(self):
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.soap, "qty_ordered": 10, "unit_price": 5}])["name"]
        hi.approve_purchase_order(PROP_A, po)
        hi.post_goods_receipt(PROP_A, self.main, [
            {"item": self.soap, "qty_received": 10, "qty_accepted": 7,
             "qty_rejected": 2, "qty_damaged": 1, "unit_cost": 5}],
            purchase_order=po, idempotency_key="UT-REJ")
        self.assertEqual(self.balance(self.main, self.soap), 7)

    def test_requisition_to_po(self):
        req = hi.create_requisition(PROP_A, "Housekeeping", [
            {"item": self.shampoo, "qty_requested": 48, "uom": self.bottle}],
            location=self.main)["name"]
        hi.submit_requisition(PROP_A, req)
        hi.approve_requisition(PROP_A, req)
        po = hi.convert_requisition(PROP_A, req, self.vendor)["name"]
        self.assertEqual(frappe.db.get_value("Inventory Requisition", req, "status"), "Converted")
        self.assertEqual(frappe.db.get_value("Inventory Purchase Order", po, "supplier"), self.vendor)

    def test_cancel_purchase_order_requires_reason(self):
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.soap, "qty_ordered": 5, "unit_price": 5}])["name"]
        with self.assertRaises(frappe.ValidationError):
            hi.cancel_purchase_order(PROP_A, po, "")
        hi.cancel_purchase_order(PROP_A, po, "UT duplicate order")
        self.assertEqual(frappe.db.get_value("Inventory Purchase Order", po, "status"), "Cancelled")

    def test_po_over_approval_limit_needs_hotel_admin(self):
        self._set(PROP_A, "inventory_po_approval_limit", 100)
        po = hi.create_purchase_order(PROP_A, self.vendor, [
            {"item": self.soap, "qty_ordered": 5, "unit_price": 30}])["name"]
        ensure_user("ut.hi.finance@test.local", ["Finance"])
        frappe.set_user("ut.hi.finance@test.local")  # nosemgrep: frappe-setuser -- limit test
        try:
            with self.assertRaises(frappe.PermissionError):
                hi.approve_purchase_order(PROP_A, po)
        finally:
            frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- restore
        hi.approve_purchase_order(PROP_A, po)
        self.assertEqual(frappe.db.get_value("Inventory Purchase Order", po, "status"), "Approved")

    def test_send_po_emails_supplier_and_detail_has_lines(self):
        from unittest.mock import patch

        supplier = payables.save_vendor(PROP_A, "UT Email Supplier", email="po@supplier.test")["vendor"]
        po = hi.create_purchase_order(PROP_A, supplier, [
            {"item": self.soap, "qty_ordered": 4, "unit_price": 25}])["name"]
        hi.approve_purchase_order(PROP_A, po)
        detail = hi.purchase_order_detail(PROP_A, po)
        self.assertEqual(detail["supplier_email"], "po@supplier.test")
        self.assertEqual(detail["grand_total"], 100)
        self.assertEqual(detail["items"][0]["amount"], 100)
        with patch("frappe.sendmail") as sendmail:
            sent = hi.send_purchase_order(PROP_A, po)
        self.assertEqual(sent["email_sent_to"], "po@supplier.test")
        self.assertEqual(sent["status"], "Sent")
        self.assertEqual(sendmail.call_args.kwargs["recipients"], ["po@supplier.test"])

    def test_self_approval_refused_unless_allowed(self):
        self._set(PROP_A, "inventory_allow_self_approval", 0)
        req = hi.create_requisition(PROP_A, "Housekeeping", [
            {"item": self.soap, "qty_requested": 5}])["name"]
        hi.submit_requisition(PROP_A, req)
        with self.assertRaises(frappe.PermissionError):
            hi.approve_requisition(PROP_A, req)


class TestTransfersIssuesReturns(HotelInventoryCase):
    def test_transfer_moves_stock_never_creates_it(self):
        self.receive(100, self.shampoo, cost=10)
        tr = hi.create_transfer(PROP_A, self.main, self.hk_store, [
            {"item": self.shampoo, "qty_requested": 20}])["name"]
        hi.approve_transfer(PROP_A, tr)
        hi.dispatch_transfer(PROP_A, tr)
        self.assertEqual(self.balance(self.main, self.shampoo), 80)
        self.assertEqual(self.balance(self.hk_store, self.shampoo), 0)
        transit = hi.in_transit_location(PROP_A)
        self.assertEqual(self.balance(transit, self.shampoo), 20)
        hi.receive_transfer(PROP_A, tr)
        self.assertEqual(self.balance(self.hk_store, self.shampoo), 20)
        self.assertEqual(self.balance(transit, self.shampoo), 0)
        reasons = set(frappe.get_all("Inventory Ledger Entry",
                                     filters={"reference_name": tr}, pluck="reason"))
        self.assertEqual(reasons, {"Transfer Out", "Transfer In"})
        # a transfer creates no financial event
        self.assertEqual(frappe.db.count("Inventory Financial Event",
                                         {"source_name": tr}), 0)

    def test_transfer_more_than_available_refused(self):
        self.receive(5, self.soap, cost=5)
        tr = hi.create_transfer(PROP_A, self.main, self.hk_store, [
            {"item": self.soap, "qty_requested": 50}])["name"]
        hi.approve_transfer(PROP_A, tr)
        with self.assertRaises(frappe.ValidationError):
            hi.dispatch_transfer(PROP_A, tr)

    def test_cancel_draft_transfer_requires_reason(self):
        tr = hi.create_transfer(PROP_A, self.main, self.hk_store, [
            {"item": self.soap, "qty_requested": 5}])["name"]
        with self.assertRaises(frappe.ValidationError):
            hi.cancel_transfer(PROP_A, tr, "")
        hi.cancel_transfer(PROP_A, tr, "UT no longer needed")
        self.assertEqual(frappe.db.get_value("Inventory Stock Transfer", tr, "status"), "Cancelled")

    def test_issue_consumption_and_return(self):
        self.receive(50, self.shampoo, cost=10)
        issue = hi.create_issue(PROP_A, self.main, self.hk_store, [
            {"item": self.shampoo, "qty_issued": 20}],
            department="Housekeeping")["name"]
        hi.dispatch_issue(PROP_A, issue)
        hi.receive_issue(PROP_A, issue)
        self.assertEqual(self.balance(self.hk_store, self.shampoo), 20)
        hi.record_consumption(PROP_A, self.hk_store, [
            {"item": self.shampoo, "qty": 15}], department="Housekeeping", issue=issue)
        self.assertEqual(self.balance(self.hk_store, self.shampoo), 5)
        ret = hi.create_return(PROP_A, self.hk_store, self.main, [
            {"item": self.shampoo, "qty_returned": 5, "condition": "Usable"}],
            original_issue=issue, department="Housekeeping")["name"]
        hi.approve_return(PROP_A, ret)
        hi.post_return(PROP_A, ret)
        self.assertEqual(self.balance(self.hk_store, self.shampoo), 0)
        self.assertEqual(self.balance(self.main, self.shampoo), 35)

    def test_damaged_return_lands_in_quarantine_not_stock(self):
        self.receive(10, self.soap, cost=5)
        ret = hi.create_return(PROP_A, self.main, self.main, [
            {"item": self.soap, "qty_returned": 3, "condition": "Damaged"}])["name"]
        hi.approve_return(PROP_A, ret)
        hi.post_return(PROP_A, ret)
        q = hi.quarantine_location(PROP_A)
        self.assertEqual(self.balance(q, self.soap), 3)
        self.assertEqual(self.balance(self.main, self.soap), 7)


class TestAdjustCountWastage(HotelInventoryCase):
    def test_adjustment_posts_difference_with_reason(self):
        self.receive(10, self.soap, cost=5)
        adj = hi.create_adjustment(PROP_A, self.main, [
            {"item": self.soap, "actual_qty": 8}], "Lost Items",
            notes="UT count found 8")["name"]
        hi.approve_adjustment(PROP_A, adj)
        hi.post_adjustment(PROP_A, adj)
        self.assertEqual(self.balance(self.main, self.soap), 8)
        with self.assertRaises(frappe.ValidationError):
            hi.post_adjustment(PROP_A, adj)

    def test_stock_count_snapshot_and_posting(self):
        self.receive(10, self.soap, cost=5)
        count = hi.create_stock_count(PROP_A, self.main)["name"]
        detail = hi.stock_count_detail(PROP_A, count)
        line = next(r for r in detail["items"] if r["item"] == self.soap)
        self.assertEqual(line["expected_qty"], 10)
        self.assertEqual(self.balance(self.main, self.soap), 10)  # counting moves nothing
        hi.enter_count(PROP_A, count, [{"item": self.soap, "counted_qty": 1000}])
        # fill the rest so submit is allowed
        rest = [{"item": r["item"], "counted_qty": r["expected_qty"]}
                for r in hi.stock_count_detail(PROP_A, count)["items"]
                if r["item"] != self.soap]
        hi.enter_count(PROP_A, count, rest)
        hi.submit_stock_count(PROP_A, count)
        hi.approve_stock_count(PROP_A, count)
        hi.post_stock_count(PROP_A, count)
        self.assertEqual(self.balance(self.main, self.soap), 1000)

    def test_set_stock_levels_drive_low_stock_status(self):
        self.receive(5, self.soap, cost=5)
        hi.set_stock_levels(PROP_A, self.main, self.soap, min_level=10,
                            reorder_level=8, reorder_qty=20)
        bal = hi.stock_balance(PROP_A, self.main, self.soap)
        self.assertEqual(bal["min_level"], 10)
        self.assertEqual(bal["status"], "REORDER")

    def test_recount_starts_a_fresh_count(self):
        self.receive(10, self.soap, cost=5)
        count = hi.create_stock_count(PROP_A, self.main)["name"]
        again = hi.recount_stock_count(PROP_A, count)["name"]
        self.assertNotEqual(again, count)
        self.assertEqual(frappe.db.get_value("Inventory Stock Count", again, "status"), "Draft")
        self.assertEqual(frappe.db.get_value("Inventory Stock Count", again, "notes"), "Recount")

    def test_wastage_reduces_stock(self):
        self.receive(10, self.soap, cost=5)
        wastage = hi.create_wastage(PROP_A, self.main, [
            {"item": self.soap, "qty": 2}], "Broken bars")["name"]
        hi.approve_wastage(PROP_A, wastage)
        hi.post_wastage(PROP_A, wastage)
        self.assertEqual(self.balance(self.main, self.soap), 8)


class TestAssets(HotelInventoryCase):
    def test_register_assign_reassign_maintain_dispose(self):
        asset = hi.register_asset(PROP_A, "UT Television", serial_number="SN-1",
                                  purchase_cost=1000)["name"]
        with self.assertRaises(frappe.ValidationError):
            hi.register_asset(PROP_A, "UT Television 2", serial_number="SN-1")
        hi.assign_asset(PROP_A, asset, assigned_department="Housekeeping",
                        assigned_location=self.hk_store)
        self.assertEqual(frappe.db.get_value("Inventory Asset", asset, "status"), "Assigned")
        hi.assign_asset(PROP_A, asset, assigned_department="Front Desk",
                        assigned_location=self.main)
        history = hi.asset_history(PROP_A, asset)
        self.assertEqual(len(history["assignments"]), 2)
        self.assertTrue(history["assignments"][1]["released_on"])
        self.assertFalse(history["assignments"][0]["released_on"])
        hi.record_asset_maintenance(PROP_A, asset, "UT panel check", cost=50)
        self.assertEqual(len(hi.asset_history(PROP_A, asset)["maintenance"]), 1)
        hi.dispose_asset(PROP_A, asset, proceeds=1200, reason="UT sold")
        self.assertEqual(frappe.db.get_value("Inventory Asset", asset, "status"), "Disposed")
        lines = frappe.get_all("Inventory Financial Event Line",
                               filters={"parenttype": "Inventory Financial Event",
                                        "parent": ("in", frappe.get_all(
                                            "Inventory Financial Event",
                                            filters={"source_name": asset}, pluck="name"))},
                               fields=["account_key", "debit", "credit"])
        gain = [l for l in lines if l.account_key == "asset_disposal_gain"]
        self.assertEqual(gain and gain[0].credit, 200)


class TestFinanceLayer(HotelInventoryCase):
    def test_grn_event_and_bill_link_once(self):
        grn_name = self.receive(10, self.soap, cost=5)
        events = frappe.get_all("Inventory Financial Event",
                                filters={"source_name": grn_name, "event_type": "Goods Receipt"},
                                pluck="name")
        self.assertEqual(len(events), 1)
        bill = payables.create_vendor_bill(PROP_A, self.vendor, nowdate(), 45,
                                           bill_number="UT-BILL-1")
        hi.link_vendor_bill(PROP_A, grn_name, bill["name"])
        hi.link_vendor_bill(PROP_A, grn_name, bill["name"])
        linked = frappe.get_all("Inventory Financial Event",
                                filters={"event_type": "Supplier Invoice Recognised",
                                         "source_name": bill["name"]}, pluck="name")
        self.assertEqual(len(linked), 1)

    def test_consumption_memo_under_legacy_posted_on_consumption(self):
        self.receive(20, self.soap, cost=5)
        hi.record_consumption(PROP_A, self.main, [{"item": self.soap, "qty": 4}],
                              department="Housekeeping")
        memo = frappe.db.get_value("Inventory Financial Event",
                                   {"event_type": "Department Consumption"}, "status")
        self.assertEqual(memo, "Memo")
        self._set(PROP_A, "inventory_expense_policy", "On consumption")
        hi.record_consumption(PROP_A, self.main, [{"item": self.soap, "qty": 1}],
                              department="Housekeeping")
        posted = frappe.get_all("Inventory Financial Event",
                                filters={"event_type": "Department Consumption",
                                         "status": "Posted"}, pluck="name")
        self.assertTrue(posted)

    def test_books_exclude_linked_bill_only_on_consumption(self):
        from pms_master import books
        grn_name = self.receive(10, self.soap, cost=5)
        bill = payables.create_vendor_bill(PROP_A, self.vendor, nowdate(), 45,
                                           bill_number="UT-BILL-2")
        payables.approve_vendor_bill(bill["name"])
        hi.link_vendor_bill(PROP_A, grn_name, bill["name"])
        today = nowdate()
        included = books._bills_in(PROP_A, today, today)
        self.assertTrue(any(flt(b.amount) >= 45 for b in included))
        self._set(PROP_A, "inventory_expense_policy", "On consumption")
        excluded = books._bills_in(PROP_A, today, today)
        self.assertFalse(any(flt(b.amount) == 45 for b in excluded))

    def test_reversal_appends_and_refuses_second(self):
        self.receive(6, self.soap, cost=5)
        entry = frappe.db.get_value("Inventory Ledger Entry",
                                    {"item": self.soap, "reason": "Purchase Receipt"}, "name")
        hi.reverse_entry(PROP_A, entry, "UT wrong receipt")
        self.assertEqual(self.balance(self.main, self.soap), 0)
        self.assertEqual(frappe.db.get_value("Inventory Ledger Entry", entry, "qty_change"), 6)
        with self.assertRaises(frappe.ValidationError):
            hi.reverse_entry(PROP_A, entry, "again")


class TestIsolation(HotelInventoryCase):
    def test_cross_property_item_and_location_refused(self):
        other_item = self.item("OTHER-1", "Other Hotel Soap", self.pc, prop=PROP_B) \
            if False else frappe.get_doc({
                "doctype": "Inventory Item", "property": PROP_B, "item_code": "OTHER-1",
                "item_name": "Other Hotel Soap",
                "base_uom": self.uom("pc", "Pieces", PROP_B)}).insert(
                    ignore_permissions=True).name
        with self.assertRaises(frappe.ValidationError):
            hi.stock_balance(PROP_A, self.main, other_item)
        with self.assertRaises(frappe.ValidationError):
            hi.stock_balance(PROP_A, self.location("MAIN", "Main Store", PROP_B), self.soap)

    def test_restricted_user_cannot_read_other_property(self):
        ensure_user(STOREKEEPER, ["Storekeeper"])
        if not frappe.db.exists("User Permission", {"user": STOREKEEPER,
                                                     "allow": "Property", "for_value": PROP_A}):
            frappe.get_doc({"doctype": "User Permission", "user": STOREKEEPER,
                            "allow": "Property", "for_value": PROP_A}).insert(
                                ignore_permissions=True)
        frappe.clear_cache(user=STOREKEEPER)
        frappe.set_user(STOREKEEPER)  # nosemgrep: frappe-setuser -- isolation test
        try:
            with self.assertRaises(frappe.PermissionError):
                hi.stock_list(PROP_B)
            hi.stock_list(PROP_A)  # own hotel is fine
        finally:
            frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- restore

    def test_blind_count_hides_expected_from_counter(self):
        ensure_user(STOREKEEPER, ["Storekeeper"])
        self.receive(10, self.soap, cost=5)
        count = hi.create_stock_count(PROP_A, self.main, blind_count=1)["name"]
        frappe.set_user(STOREKEEPER)  # nosemgrep: frappe-setuser -- blind test
        try:
            detail = hi.stock_count_detail(PROP_A, count)
            self.assertTrue(detail["blind"])
            self.assertNotIn("expected_qty", detail["items"][0])
        finally:
            frappe.set_user("Administrator")  # nosemgrep: frappe-setuser -- restore


class TestFBFSmoke(HotelInventoryCase):
    """The kitchen module is untouched by this feature: receiving and
    counting ingredients still work exactly as before."""

    def test_kitchen_receive_and_count_still_work(self):
        outlet = frappe.get_doc({
            "doctype": "POS Outlet", "property": PROP_A,
            "outlet_name": "UT HI Kitchen", "outlet_type": "Restaurant",
            "gst_rate": 5}).insert(ignore_permissions=True).name
        ing = frappe.get_doc({
            "doctype": "Ingredient", "property": PROP_A, "ingredient_name": "UT HI Milk",
            "uom": "L", "cost_per_unit": 20, "is_active": 1}).insert(ignore_permissions=True).name
        kitchen.receive_stock(PROP_A, outlet, [{"ingredient": ing, "qty": 3}])
        self.assertEqual(float(frappe.db.get_value(
            "Ingredient Stock", f"{outlet}::{ing}", "qty_on_hand")), 3)
        kitchen.adjust_stock(PROP_A, outlet, [{"ingredient": ing, "counted_qty": 2}],
                             "UT smoke count")
        self.assertEqual(float(frappe.db.get_value(
            "Ingredient Stock", f"{outlet}::{ing}", "qty_on_hand")), 2)
