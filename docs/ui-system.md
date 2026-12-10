# UI system — one look, everywhere

PMS Master’s screens share one token set and one set of primitives, so a
screen built today looks like a screen built next year, and upstream merges
stop fighting local class strings. This is the checklist new screens follow
and the target migrating screens move to.

## Principles

- **Compact, calm, easy on the eyes.** Operators use these screens all day:
  density comes from spacing tokens, never from shrinking type. Minimum
  text is `text-xs` (12px). Primary data loud, secondary muted, tertiary
  barely there. Flat surfaces over gradients/shadows.
- **Feature parity when migrating.** Redesigning a screen changes its
  presentation, never its features. Inventory the screen’s actions first
  (see the pilot inventories below); demote to a menu if crowded, never delete.
- **Status is never color-alone** — always color + label/icon.
- **Numbers are tabular** (`font-feature-settings "tnum"` is global).
- **Light + dark + print** all work from the same tokens; print is always
  on paper-white. Motion respects `prefers-reduced-motion`.
- **Multi-script safe:** Inter (body) + Outfit (display) with Noto
  fallbacks for SC/Devanagari/Kannada/Tamil/Arabic; per-language leading
  overrides live in `index.css` (`html[lang=…]`).

## Tokens (`frontend/src/index.css`, Tailwind v4 `@theme`)

| What | Tokens |
|---|---|
| Brand | `brand-*` (Midnight Navy), `accent-*` (Amber) — do not add new brand hexes |
| Neutrals | `zinc-*` (warm remap), `ink` for primary text |
| Semantic | `success`, `warning`, `danger`, `info` (+ `-foreground`) — prefer over raw emerald/amber/rose/sky in new work |
| Fonts | `font-sans` = Inter Variable (UI/body), `font-display` = Outfit Variable (wordmark, page titles) |
| Type scale | `text-xs`…`text-3xl` with measured leading; never `text-[11px]` etc. |

Guarded by `npm run ui-tokens:check` (CI frontend job): no arbitrary pixel
text sizes, no hex colors inside `className`, raw form elements banned in
migrated (pilot-listed) files, raw `<button>` counts ratchet down only.

## Primitives (`frontend/src/components/ui/`)

| Primitive | Use |
|---|---|
| `Button` | `solid` = the one main action; `primary` = standard brand-tint; `outline`, `ghost`, `danger`; sizes `sm/md/lg` |
| `Input`, `Select`, `Textarea`, `SearchInput` | Every form control. `density` sm/md/lg, `fluid` for inline/grid widths, `error` for invalid. Native chevron for `Select` comes from `index.css`. |
| `controlClass(density)` | Class string for custom wrappers (TimeSelect, CountInput) that embed a native control |
| `Field` | Label + hint + error row around any control |
| `Dialog` | Centered modal (focus trap, Esc, backdrop). Edge-to-edge forms use `Sheet` |
| `Sheet` | Right drawer for create/edit forms |
| `ToastProvider` / `useToast`, `Banner` | Outcome feedback (toast) vs inline notices (Banner kinds keyed to semantic colors) |
| `PageHeader`, `Section` | Screen title row (display font) + titled content blocks |
| `Badge` | Status pills; tones incl. semantic `success/warning/danger/info` |
| `Card`, `DataTable`, `StatCard`, `Avatar`, `Switch`, `Sparkline` | Existing shared surfaces — prefer over hand-rolled tables/cards |

Exceptions that stay custom (documented in the guard script): POS/HK
touch-dense controls (40px+ targets), calendar/tape grids, room-board
tiles, canvas paint (SignaturePad), ghost header pickers (`bg-transparent`),
the amber-tinted cancel-reason field in FolioView. Native checkbox/radio/
file inputs are fine anywhere (style with `accent-brand-600`).

## Migrating a screen (checklist)

1. Inventory its features/actions/states first — write them down.
2. Swap local `inputCls`/label markup for `Field` + controls; raw buttons
   for `Button` variants; banners/messages for `Banner`/toast.
3. Delete local class-string constants.
4. Add the file to `PILOT_FILES` + a button baseline in
   `frontend/scripts/ui-tokens-check.mjs`; lower the baseline as you migrate.
5. Verify: `npm run build`, all `npm run *:check`, light + dark, keyboard
   walk (Tab, focus visible, Esc), tablet width, long translated strings.

## Pilot migration (Dec 2026, `feat/ui-system`)

Migrated and feature-checked: AppShell (wordmark, property switcher,
toast host), Login, UpdatePassword, BookingDialog, CheckInDialog,
CheckOutDialog, FolioView, ReservationDetail, CalendarView (date jump),
TapeChart, ResourceScreen (search/filters/date filters — upgrades every
configured screen), plus global token/hex cleanups (AllProperties,
RoomAssets, BanquetFunction).

Feature inventories verified intact (build + check scripts + bench):
Today board/menus (controls reviewed — checkboxes only, board untouched);
booking night-prices/day-use/multi-room/guardrails/levy/extras + live
quote; check-in steps + OTA offer; check-out group-bill override,
room-items, multi-mode payment, refunds; folio charges/payments/void/
discount/print/PDF; auth sign-in + reset + language picker.

Remaining families (same primitives, in order): POS + Cashier touch
screens, Housekeeping phone app, Reports + remaining raw tables
(`DataTable` migration), Settings/Admin, guest public pages
(BookingEngine/PublicBooking/PublicCheckin — simpler, larger type).

## Dev loop

Bench (native, on this machine): site `pms-master.localhost` on
`http://localhost:8000/pms-master` (bench start), or Vite HMR:
`PMS_MASTER_API_TARGET=http://localhost:8000 npm run dev` in `frontend/`
→ `http://localhost:5173/pms-master`. Stop `bench start` before running
the backend eval harness (concurrent scheduler writes can deadlock it).
