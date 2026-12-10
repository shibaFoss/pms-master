# UI system — one look, everywhere

PMS Master's screens share one token set and one set of primitives, so a
screen built today looks like a screen built next year, and upstream merges
stop fighting local class strings. This is the checklist new screens follow
and the target migrating screens move to.

## Principles

- **Compact, calm, easy on the eyes.** Operators use these screens all day:
  density comes from spacing tokens, never from shrinking type. Minimum
  text is `text-xs` (12px). Primary data loud, secondary muted, tertiary
  barely there. Flat surfaces over gradients/shadows.
- **Feature parity when migrating.** Redesigning a screen changes its
  presentation, never its features. Inventory the screen's actions first
  (see the rollout notes below); demote to a menu if crowded, never delete.
- **Status is never color-alone** — always color + label/icon.
- **Numbers are tabular** (`font-feature-settings "tnum"` is global).
- **Light + dark + print** all work from the same tokens; print is always
  on paper-white. Motion respects `prefers-reduced-motion`.
- **Multi-script safe:** Outfit for Latin + Vietnamese, Noto fallbacks for
  SC/Devanagari/Kannada/Tamil/Arabic, per-language leading overrides in
  `index.css` (`html[lang=…]`).

## Tokens (`frontend/src/index.css`, Tailwind v4 `@theme`)

| What | Tokens |
|---|---|
| Brand | `brand-*` (Midnight Navy), `accent-*` (Amber) — do not add new brand hexes |
| Neutrals | `zinc-*` (warm remap), `ink` for primary text |
| Semantic | `success`, `warning`, `danger`, `info`, `neutral` (+ `-foreground`) — prefer over raw emerald/amber/rose/sky in new work |
| Fonts | `font-sans` = Outfit Variable (UI/body, all scripts via Noto fallbacks), `font-display` = same family for wordmarks/page titles |
| Type scale | `text-xs`…`text-3xl` with measured leading; never `text-[11px]` etc. |

Guarded by `npm run ui-tokens:check` (CI frontend job): no arbitrary pixel
text sizes, no hex colors inside `className`, no raw form controls or local
`inputCls`-style constants anywhere (documented exceptions below), raw
`<button>` counts ratchet down only.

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

Documented exceptions (guard-enforced allowlist, keep small):
wrapper components that render a native control internally
(`TimeSelect`, `CountInput`, `PhoneInput`, `ChildAges`, banquet `Select`
in `screens/banquet/shared.tsx`); ghost/header pickers and search fields
(`bg-transparent`); the amber-tinted cancel-reason field in FolioView;
native checkbox/radio/file/color inputs; POS touch grids, room-board
tiles, calendar/tape cells and other custom-grid buttons (raw `<button>`
under a per-file ratchet baseline in the guard script — standard action
buttons use `Button`).

## Migrating a screen (checklist)

1. Inventory its features/actions/states first — write them down.
2. Swap local class constants/raw controls for `Field` + controls; raw
   buttons for `Button` variants; alert boxes for `Banner`; modals for
   `Dialog` where centered.
3. Delete local class-string constants.
4. Verify: `npm run build`, `npm run ui-tokens:check` + all `*:check`,
   light + dark, keyboard walk (Tab, focus visible, Esc), tablet width,
   long translated strings. Lower the guard's button baseline if you
   migrated buttons.

## Rollout status (Dec 2026, `feat/ui-system`)

Done everywhere:
- **Form controls** — every screen's inputs/selects/textareas are the
  ui/input primitives at their original densities; all local
  `inputCls`/`field`/`box`/`selectCls`-style constants are gone
  (POS, HK phone, guest pages, settings, inventory, reports included).
- **Banners** — alert boxes are `Banner` (success/error/warning/info/
  neutral); conditional-tone notices keep their conditionals.
- **Dialog** adopted in NoShowDialog and ChangeGuestDialog; POS sheets,
  PIN pad, camera, command palette and step wizards stay custom by design.
- **Shell** — ToastProvider at the root; display-font wordmarks;
  semantic tokens remapped for dark/print.

Deliberately not forced: `DataTable` migration for bespoke grids
(folio charge grids, calendar/tape matrices stay custom tables),
`PageHeader` mass-adoption (headers were already consistent; adopt per
screen when touched), toast *calls* in legacy screens (inline banners
remain where they were), and custom grid/board/tile buttons (ratchet).

## Dev loop

Bench (native, on this machine): site `pms-master.localhost` on
`http://localhost:8000/pms-master` (bench start), or Vite HMR:
`PMS_MASTER_API_TARGET=http://localhost:8000 npm run dev` in `frontend/`
→ `http://localhost:5173/pms-master`. Stop `bench start` before running
the backend eval harness (concurrent scheduler writes can deadlock it).
