#!/usr/bin/env node
/** UI system guardrails (docs/ui-system.md): one token/primitive look.
 *  - no arbitrary pixel text sizes (text-[11px]) anywhere in src
 *  - no raw hex colors inside className values (tokens only)
 *  - form controls are the ui/input primitives everywhere: no raw
 *    <input>/<select>/<textarea> outside documented wrapper components
 *    (checkbox/radio/file/color inputs and ghost/amber exceptions below)
 *  - no local inputCls-style class constants
 *  - raw <button> counts may only ratchet down (custom grid/board/tile
 *    buttons stay raw by design; standard actions use ui/button Button)
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")

// Wrapper components that render a native control internally with the
// shared controlClass look (TimeSelect/CountInput) or a local Select
// (banquet/shared). They are the rendering point, not consumers.
const WRAPPER_FILES = new Set([
  "components/TimeSelect.tsx",
  "components/CountInput.tsx",
  "components/PhoneInput.tsx",
  "components/ChildAges.tsx",
  "screens/banquet/shared.tsx",
])

// Raw <button> ceilings per file (Dec 2026 full rollout). Lower these as
// custom buttons migrate to <Button>; never raise.
const BUTTON_BASELINE = {
  "AppShell.tsx": 13,
  "components/AlertSettings.tsx": 2,
  "components/BillingRulesEditor.tsx": 3,
  "components/BookingDialog.tsx": 11,
  "components/CalendarView.tsx": 1,
  "components/CameraCapture.tsx": 1,
  "components/CashierPinDialog.tsx": 1,
  "components/ChangeGuestDialog.tsx": 3,
  "components/CheckInDialog.tsx": 3,
  "components/CheckInGuests.tsx": 1,
  "components/CheckOutDialog.tsx": 5,
  "components/CommandPalette.tsx": 1,
  "components/ConnectApp.tsx": 1,
  "components/ConnectionBanner.tsx": 1,
  "components/CountInput.tsx": 2,
  "components/CustomizeToday.tsx": 2,
  "components/DepositPanel.tsx": 1,
  "components/EditableNationality.tsx": 2,
  "components/GroupBookingDialog.tsx": 4,
  "components/GroupControl.tsx": 4,
  "components/GuestDocuments.tsx": 5,
  "components/HelpPanel.tsx": 3,
  "components/HkMedia.tsx": 5,
  "components/IdScan.tsx": 1,
  "components/ImageField.tsx": 1,
  "components/InfoTip.tsx": 1,
  "components/LinkedRecords.tsx": 5,
  "components/MadeRecipe.tsx": 1,
  "components/NotificationBell.tsx": 4,
  "components/NotificationHost.tsx": 1,
  "components/PinPad.tsx": 2,
  "components/PrivacyNotice.tsx": 1,
  "components/RateOptions.tsx": 4,
  "components/ResourceScreen.tsx": 5,
  "components/RoomChangeDialog.tsx": 3,
  "components/RoomCount.tsx": 7,
  "components/RoomDrawer.tsx": 4,
  "components/RoomInsights.tsx": 4,
  "components/RoomItemsCheck.tsx": 1,
  "components/RoomTypeMedia.tsx": 1,
  "components/SecurityDepositPanel.tsx": 1,
  "components/SetupNag.tsx": 1,
  "components/SignaturePad.tsx": 1,
  "components/StayInstructions.tsx": 1,
  "components/StayRates.tsx": 1,
  "components/StepFlow.tsx": 1,
  "components/TagPills.tsx": 2,
  "components/UpdateNag.tsx": 2,
  "components/VoiceButton.tsx": 2,
  "screens/Agents.tsx": 2,
  "screens/AllProperties.tsx": 3,
  "screens/AllowanceApprovals.tsx": 1,
  "screens/AppLauncher.tsx": 2,
  "screens/Assistant.tsx": 13,
  "screens/AuditPack.tsx": 1,
  "screens/Banquet.tsx": 4,
  "screens/BanquetCatalogue.tsx": 5,
  "screens/BanquetDiary.tsx": 2,
  "screens/BanquetFunction.tsx": 5,
  "screens/BanquetMonth.tsx": 1,
  "screens/BanquetRegisters.tsx": 1,
  "screens/Billing.tsx": 6,
  "screens/BookingEngine.tsx": 3,
  "screens/CRS.tsx": 2,
  "screens/CashForecast.tsx": 1,
  "screens/CashierTill.tsx": 1,
  "screens/Dashboard.tsx": 2,
  "screens/Developers.tsx": 1,
  "screens/EndOfDay.tsx": 1,
  "screens/EndOfDayWizard.tsx": 1,
  "screens/FolioView.tsx": 11,
  "screens/GoLiveImport.tsx": 1,
  "screens/GuestJourney.tsx": 1,
  "screens/Guests.tsx": 4,
  "screens/HkApp.tsx": 32,
  "screens/HkLaundry.tsx": 14,
  "screens/HkRoomAssets.tsx": 1,
  "screens/HousekeepingBoard.tsx": 4,
  "screens/InHouse.tsx": 4,
  "screens/Inventory.tsx": 6,
  "screens/Kitchen.tsx": 11,
  "screens/Laundry.tsx": 7,
  "screens/Ledgers.tsx": 2,
  "screens/Login.tsx": 2,
  "screens/Marketplace.tsx": 1,
  "screens/ModifierManager.tsx": 5,
  "screens/Owner.tsx": 1,
  "screens/POS.tsx": 60,
  "screens/Payables.tsx": 1,
  "screens/PublicBooking.tsx": 31,
  "screens/PublicCheckin.tsx": 3,
  "screens/RateCalendar.tsx": 3,
  "screens/Receivables.tsx": 5,
  "screens/RecipeManager.tsx": 3,
  "screens/Recreation.tsx": 20,
  "screens/RegistrationCard.tsx": 6,
  "screens/Reports.tsx": 2,
  "screens/ReservationDetail.tsx": 2,
  "screens/RoomAssets.tsx": 7,
  "screens/Rooms.tsx": 3,
  "screens/Setup.tsx": 5,
  "screens/StockSummary.tsx": 1,
  "screens/TapeChart.tsx": 6,
  "screens/Tickets.tsx": 4,
  "screens/Today.tsx": 14,
  "screens/UnitOwners.tsx": 14,
  "screens/VoidAllowanceReport.tsx": 2,
  "screens/WhatsAppChat.tsx": 1,
  "screens/banquet/MenuComposer.tsx": 1,
  "screens/banquet/Steps.tsx": 1,
  "screens/laundry/GuestLaundryCard.tsx": 1,
  "screens/laundry/shared.tsx": 1,
  "screens/pos/ModifierSheet.tsx": 2,
  "screens/pos/MoveRoomBill.tsx": 2,
  "screens/pos/OpenBillsPopup.tsx": 4,
  "screens/pos/OrderHistory.tsx": 4,
  "screens/pos/PosSidePanel.tsx": 8,
  "screens/pos/RefundDialog.tsx": 1,
  "screens/pos/SettleSheet.tsx": 1,
  "screens/settings/AccessPages.tsx": 2,
  "screens/settings/ModulePage.tsx": 4,
  "screens/settings/SettingsHub.tsx": 2,
  "screens/settings/WebhooksPage.tsx": 2,
  "screens/settings/cards.tsx": 4
}

let failures = 0
const fail = (msg) => { failures++; console.error(`FAIL ${msg}`) }

function* walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) yield* walk(full)
    else if (/\.tsx?$/.test(entry.name)) yield full
  }
}

function tagSpans(text, tag) {
  const spans = []
  const re = new RegExp(`<${tag}\\b`, "g")
  let m
  while ((m = re.exec(text))) {
    let depth = 0
    let quote = null
    let j = m.index
    while (j < text.length) {
      const c = text[j]
      if (quote) {
        if (c === "\\") j++
        else if (c === quote) quote = null
      } else if (c === '"' || c === "'" || c === "`") quote = c
      else if (c === "{") depth++
      else if (c === "}") depth--
      else if (c === ">" && depth === 0) break
      j++
    }
    spans.push(text.slice(m.index, j + 1))
    re.lastIndex = j + 1
  }
  return spans
}

for (const file of walk(SRC)) {
  const rel = path.relative(SRC, file).split(path.sep).join("/")
  if (rel.startsWith("components/ui/")) continue
  const text = fs.readFileSync(file, "utf8")
  text.split("\n").forEach((line, idx) => {
    if (/text-\[\d+px\]/.test(line)) fail(`${rel}:${idx + 1} arbitrary text size (use the type scale)`)
  })
  if (/className\s*=\s*\{[^}]*#[0-9a-fA-F]{6}/s.test(text) || /className="[^"]*#[0-9a-fA-F]{6}/.test(text)) {
    fail(`${rel} hex color inside className (use theme tokens)`)
  }
  if (WRAPPER_FILES.has(rel)) continue
  if (/const inputCls\b/.test(text)) fail(`${rel} local inputCls definition (use ui/input primitives)`)
  const scanText = text.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map((l) => l.replace(/\s\/\/.*$/, "")).join("\n")
  for (const span of tagSpans(scanText, "input")) {
    if (/type="(checkbox|radio|file|color)"/.test(span)) continue
    if (span.includes("border-amber-300")) continue // FolioView amber cancel-reason field
    if (span.includes("bg-transparent")) continue // ghost search/palette/composer fields
    fail(`${rel} raw <input> (use <Input> from ui/input): ${span.slice(0, 80)}…`)
  }
  for (const span of tagSpans(scanText, "select")) {
    if (span.includes("bg-transparent")) continue // ghost header/language pickers
    fail(`${rel} raw <select> (use <Select> from ui/input): ${span.slice(0, 80)}…`)
  }
  for (const span of tagSpans(scanText, "textarea")) {
    fail(`${rel} raw <textarea> (use <Textarea> from ui/input): ${span.slice(0, 80)}…`)
  }
  const buttons = (text.match(/<button\b/g) || []).length
  const ceiling = BUTTON_BASELINE[rel] ?? 0
  if (buttons > ceiling) {
    fail(`${rel} raw <button> count ${buttons} > baseline ${ceiling} (use ui/button Button)`)
  }
}

if (failures) {
  console.error(`\nui-tokens-check: ${failures} violation(s) — see docs/ui-system.md`)
  process.exit(1)
}
console.log("ui-tokens-check: ok (tokens, primitives everywhere, button ratchet)")
