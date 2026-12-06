# AGENTS.md

Instructions for AI coding agents working on PMS Master, an open-source hotel PMS built as a Frappe app with a React front end.

## The rule everything follows: one write path

The desk UI, REST, the MCP server and the in-app assistant all call the same `@frappe.whitelist` function. Prices, tax, availability and cancellation fees are computed in code (`pms_master/pricing.py`, folio, night audit). A model never invents a rate. If a role is missing or a number is outside guardrails, the function refuses.

Do not add a second writer: no raw SQL updates that skip the API, no client-trusted amount on a public endpoint, no MCP tool that computes its own price.

## Repo map

| Path | What |
| --- | --- |
| `pms_master/api.py` | Core desk: quote, book, check-in/out, folios, housekeeping, tickets |
| `pms_master/pos.py`, `laundry.py`, `banquet.py`, `banquet_ops.py` | Restaurant POS, laundry, banquets |
| `pms_master/cashier.py`, `ledger.py`, `folio.py`, `pricing.py` | Money |
| `pms_master/mcp_tools.py`, `mcp_http.py`, `mcp_oauth.py` | MCP tool registry and the `/mcp` endpoint |
| `pms_master/assistant.py` | In-app assistant (bring your own OpenAI-compatible key) |
| `pms_master/public_api.py` | Guest endpoints (`allow_guest`): booking page, online check-in, enquiries |
| `pms_master/authz.py` | `@require_roles`, cashier PIN |
| `pms_master/localization/` | Country packs: tax, invoice wording, locale |
| `frontend/src/` | React SPA, served at `/pms-master` |

## Adding a staff action

1. Whitelist a function in the right module. Put `@require_roles(...)` below `@frappe.whitelist()`.
2. Money and rooms go through existing helpers (`get_quote`, `post_stay_charge`, the folio ledger, the overlap guard). Never trust a price from the browser.
3. The frontend calls that function (`frontend/src/lib/api.ts`). Don't fetch doctypes directly in a way that skips PMS Master's role checks.
4. If an agent should be able to do it, add a `ToolSpec` in `pms_master/mcp_tools.py`: set `group`, mark writes `mutating=True`, and inject `property` from the grant instead of asking the model.

Public (`allow_guest`) endpoints must be rate-limited.

## Check your work

- Python touching pricing, folios, availability or roles: run the eval harness in `bench --site <site> console`: `from pms_master.scripts.eval_harness import execute; execute()`
- Frontend: `cd frontend && npm run build` must pass (typecheck and build). Commit the build output in `pms_master/public/frontend` when shipping UI.
- CI runs Semgrep rules on every PR. Fix findings rather than adding `nosemgrep`, unless the reason is written on the same line.

## Pull requests

- Target `develop`. Branches: `feat/<slug>`, `fix/<slug>`, `docs/<slug>`.
- Conventional Commits. Versioning is patch-first.
- New country: one file under `pms_master/localization/`. Don't hardcode `₹` or a GST rate in the UI; use `property_locale`.

## Operations rule: no backup, no update

Any update of a live site (Docker `deploy/install.sh update`, `git pull` + `bench migrate`, an image pin) takes a full backup first: `bench --site <site> backup --with-files`. If the backup fails, stop.

## Do not

- Commit secrets, or screenshots showing API keys.
- Force-push `main` or `develop`.
- Treat Frappe Desk as the product UI; staff use `/pms-master`.
