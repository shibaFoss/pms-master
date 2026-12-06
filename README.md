<p align="center">
  <img src="branding/png/pms-master-512.png" width="96" alt="PMS Master" />
</p>

<h1 align="center">PMS Master</h1>

<p align="center">
  Open-source, AI-native hotel PMS built on Frappe v16 with a React front end.
</p>

## Branding

**PMS Master** is the product name. The Frappe app and Python package are `pms_master`; the public route is `/pms-master`; repository, image, environment, and asset slugs are `pms-master` or `pms_master` as appropriate. Brand assets live in `branding/`.

## Quickstart

```bash
bench get-app pms_master <repository-url> --branch main
bench --site pms.yourhotel.com install-app pms_master
```

Then open `/pms-master`, sign in as `Administrator`, and finish `/pms-master/setup`.

## Development

```bash
cd apps/pms_master
cd frontend && npm install && npm run build
cd ..
bench --site pms.yourhotel.com migrate
```

Frontend output is committed in `pms_master/public/frontend`.

## One write path

The desk UI, REST, MCP, and in-app assistant call the same whitelisted Frappe functions. Prices, tax, availability, and cancellation fees are computed in `pms_master/pricing.py`, folio, and night audit. No model invents a rate; missing roles or out-of-guardrail numbers are refused.

## Checks

```bash
cd frontend && npm run build
```

Backend checks run in `bench --site <site> console`:

```python
from pms_master.scripts.eval_harness import execute
execute()
```

See `AGENTS.md` for repository instructions.
