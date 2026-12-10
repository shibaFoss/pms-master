# Hotel Inventory (General Stores) — design, schema and operations

General (non-kitchen) inventory for PMS Master: housekeeping supplies, amenities,
linen, cleaning, maintenance spares, office and guest supplies, furniture and
equipment — plus hotel-wide procurement (requisition → purchase order → goods
receipt) and a finance link to the management books and, optionally, ERPNext.

Kitchen (F&B) inventory is unchanged and keeps its own screen
(**F&B → Kitchen Inventory**, `/inventory`). Hotel Inventory lives at
`/hotel-inventory` under its own launcher tile, like Front Desk / Finance.

## Architecture in one paragraph

One write path (AGENTS.md): UI, REST, MCP and the in-app assistant call the same
whitelisted functions in `pms_master/hotel_inventory.py`, each gated by
`@require_perm(...)` below `@frappe.whitelist()`. A single writer
(`_apply_move`) owns every balance change: sorted `for_update` locks, one
append-only ledger row per move, balance projection at `{location}::{item}`.
Corrections are reversal rows — posted history is never edited. Property is the
isolation unit (site = customer, as everywhere in PMS Master): every endpoint
takes `property` and refuses another property's items, locations and documents.

## What was reused vs. built

| Reused as-is | New |
|---|---|
| Kitchen costing rule `cost_after_receipt()` + `stock_cost_method` setting | `Inventory Ledger Entry`, `Inventory Stock` (append-only; reversals instead of kitchen backdating/cancel-mutation) |
| `Vendor` / `Vendor Bill` (`payables.py`) as suppliers — extended with code/address only | Item master, categories, UOMs + conversion graph, storage locations (hierarchy), supplier-item mapping |
| Management books (`books.py`), ERPNext bridge (`erpnext_bridge.py`) | Requisition / PO / GRN workflow, transfers (via In-Transit location), issues + consumption, returns, adjustments, stock counts, wastage |
| `authz.require_perm`, property scope, notifications bell, settings registry, MCP `ToolSpec` | Asset register + assignments + maintenance, `Inventory Financial Event` layer, dashboard + reports |

Deliberate differences from kitchen stock: the general ledger never backdates
(posting order is creation order; corrections reverse), transfers/issues may
not take a location below zero, and cost is per item (one figure, like
ingredients).

## Schema (DocTypes, all property-scoped)

Masters: `Inventory Category` (parent link), `Inventory UOM`,
`Inventory UOM Conversion` (factor graph, item-specific rows allowed),
`Inventory Location` (parent, type Store/Department/Floor Store, plus system
In Transit and Quarantine), `Inventory Item` (code unique per property, 6 item
types, base/purchase/issue units, barcode, track batch/expiry/serial flags),
`Inventory Supplier Item`.

Procurement: `Inventory Requisition (+Item)`, `Inventory Purchase Order (+Item)`
(server totals, received counters in base units), `Inventory Goods Receipt
(+Item)` (accepted/rejected/damaged, batch/expiry, invoice, linked Vendor Bill).

Movements: `Inventory Stock Transfer (+Item)`, `Inventory Stock Issue (+Item)`,
`Inventory Stock Return (+Item)`, `Inventory Stock Adjustment (+Item)`,
`Inventory Stock Count (+Item)` (snapshot + optional blind counting),
`Inventory Wastage (+Item)`.

Core: `Inventory Ledger Entry` (signed base-unit qty, balance-after, unit/total
cost, reason, reference, batch, `reversal_of`, unique `idempotency_key`),
`Inventory Stock` (projection; min/reorder levels live on this row, like the
kitchen `par_level`).

Assets: `Inventory Asset` (serial unique per property), `Inventory Asset
Assignment`, `Inventory Asset Maintenance`.

Finance: `Inventory Financial Event (+Line)` — one idempotent event per source
document + type (§8), statuses Draft/Pending Approval/Posted/Reversed/Failed/
Memo, ERPNext journal reference.

## Stock rules worth knowing

- A PO never moves stock or money. Only a posted GRN does.
- Transfers dispatch source → In Transit → destination; the property total
  never changes in transit. Damaged-in-transit goes to Quarantine (Wastage).
- Issues move store → department location (no expense). Consumption recorded
  at the department location is the expense event.
- Damaged returns land in Quarantine, never back on usable shelves.
- Counts snapshot expected quantities; posting approved counts applies
  adjustments under lock. Blind counts hide expected quantities from counters
  who cannot approve.
- Low stock notifies once, on the crossing move only.

## Finance integration

`Inventory Financial Event` records, per source document: Goods Receipt
(Dr Inventory / Cr GRNI), Supplier Invoice Recognised on linking a Vendor Bill
(Dr GRNI + input tax / Cr AP, once — bill numbers already dedupe in payables),
Supplier Return, Department Consumption, Stock Wastage, Stock Adjustment
Gain/Loss, Asset Acquisition/Disposal, and (opt-in, off by default) F&B Cost
of Goods Sold mirrored from kitchen consumption. Transfers emit nothing.

Property setting **Inventory expense policy** (`inventory_expense_policy`):

- **On purchase (default)** — today's books unchanged: approved supplier bills
  are the expense in the management P&L; consumption/wastage events are
  recorded as `Memo`.
- **On consumption** — bills matched to a posted GRN are excluded from the
  books expense path (`books._bills_in`), and consumption/wastage/adjustment
  events post as expenses.

Account keys (`inventory_asset`, `grni_clearing`, `accounts_payable`,
`input_tax`, `department_consumption_expense`, `wastage_expense`,
`stock_adjustment_gain/loss`, `fixed_asset`, `cash`, `asset_disposal_gain/
loss`, `fnb_cogs`) resolve from the **Hotel Inventory account map** setting.
With **Post inventory journals to ERPNext** on (and ERPNext installed), an
event posts once via the bridge's journal helper; unmapped accounts refuse
rather than posting in part. The reconciliation report flags ledger-vs-account
differences without changing either side.

## Permissions

Custom permission types (Role Permission Manager can edit them, as everywhere):
`view_inventory`, `manage_items`, `manage_categories`, `manage_locations`,
`view_valuation`, `export_inventory_reports` (Inventory Item);
`create/approve_requisition`, `create/approve_purchase_order`, `receive_goods`
(Inventory Purchase Order); `transfer_stock`, `approve_transfer`;
`issue_stock`; `receive_returns`; `adjust_stock`, `approve_adjustment`;
`conduct_stock_audit`, `approve_stock_audit`; `record_wastage`,
`approve_wastage`; `view_assets`, `manage_assets`, `assign_assets`,
`record_maintenance`, `dispose_assets`; `view/post_financial_events`.

The **Storekeeper** staff role is assignable in Staff & Access like every other
business role. Nobody approves their
own requisition/transfer/return/adjustment/count/wastage unless the
`inventory_allow_self_approval` setting is on.

## API (whitelisted, all in `pms_master/hotel_inventory.py`)

Masters: `seed_defaults`, `save_category/categories`, `save_uom/uoms`,
`save_uom_conversion/uom_conversions`, `save_location/locations`, `save_item/
items/item_detail/delete_item`, `save_supplier_item/supplier_items_list`.
Balances: `stock_list`, `stock_balance`, `set_stock_levels`, `ledger`,
`low_stock`, `reverse_entry`. Procurement: `create_requisition`,
`submit_requisition`, `approve_requisition`, `convert_requisition`,
`create_purchase_order`, `approve_purchase_order`, `send_purchase_order`,
`cancel_purchase_order`, `purchase_orders`, `post_goods_receipt`,
`link_vendor_bill`, `goods_receipts`. Movements: `create_transfer`,
`approve_transfer`, `dispatch_transfer`, `receive_transfer`, `cancel_transfer`,
`transfers`, `create_issue`, `dispatch_issue`, `receive_issue`,
`record_consumption`, `issues`, `create_return`, `approve_return`,
`post_return`, `returns_list`, `create_adjustment`, `approve_adjustment`,
`post_adjustment`, `adjustments`, `create_stock_count`, `stock_count_detail`,
`enter_count`, `submit_stock_count`, `approve_stock_count`,
`post_stock_count`, `recount_stock_count`, `stock_counts`, `create_wastage`,
`approve_wastage`, `post_wastage`, `wastages`. Assets: `register_asset`,
`assign_asset`, `record_asset_maintenance`, `dispose_asset`, `assets`,
`asset_history`. Finance/reports: `financial_events`,
`post_financial_event_to_erpnext`, `reverse_financial_event`,
`dashboard_stats`, `expiring_items`, `inventory_report` (all §23 reports +
reconciliation). MCP read tools: `hotel_inventory_dashboard`,
`hotel_stock_list`, `hotel_low_stock`, `hotel_inventory_ledger`.

## Install / upgrade / rollback

- Fresh site: `bench --site <site> install-app pms_master` creates the tables.
  Existing site: **backup first** (`bench --site <site> backup --with-files`),
  then `bench migrate`. Patch `v49.hotel_inventory_defaults` writes the old
  module list onto properties that had none, so Hotel Inventory stays
  **switched off** for existing hotels until enabled in Settings → Hotel
  Inventory. New properties get it (permission-gated).
- First use per hotel: open Hotel Inventory → **Setup defaults** (categories,
  units, Main Store), or call `seed_defaults`.
- Rollback: switch the module off in Settings. Tables and data sit inert;
  F&B, Front Desk and Finance are untouched (no F&B migration exists).

## Tests

`pms_master/tests/test_hotel_inventory.py` (26 tests: masters, UOM conversion,
partial receipt, idempotent GRN, transfers, issue/consume/return, damaged
quarantine, adjustments, counts incl. blind, wastage, assets, finance events,
books exclusion under both policies, reversals, cross-property and
restricted-user isolation, F&B smoke). Regression suites that must stay green:
`test_kitchen_stock`, `test_stock_corrections`, `test_stock_cost`,
`test_stock_summary`, `test_menu_item_stock`, `test_payable_totals`,
`test_finance_books`, `test_notifications`, `test_apps`, `test_mcp_registry`
(plain functions — run directly, `run-tests` discovers none of them).

Known pre-existing failures on the base branch (unrelated): `test_rbac`
`test_no_endpoint_uses_a_fixed_role_list` and
`test_mcp_and_copilot_follow_the_permissions` fail at HEAD because
`api.correct_folio_charge` and others still use legacy `@require_roles`.

## Known limitations / future work

Batch-wise balances/FEFO picking (batch/expiry are captured on GRN + ledger,
balances are per item+location); serial tracking for consumables (assets only);
cross-property transfers; shared cross-property item catalogue; minibar folio
charges auto-deducting stock (manual charges unchanged, by design); native
general ledger (events + ERPNext bridge instead, matching `books.py`);
depreciation accounting (asset cost fields only).
