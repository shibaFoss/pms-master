#!/usr/bin/env node
/** UI system guardrails (docs/ui-system.md): one token/primitive look.
 *  - no arbitrary pixel text sizes (text-[11px]) anywhere in src
 *  - no raw hex colors inside className values (tokens only)
 *  - pilot screens use the form primitives: no raw <input>/<select>/
 *    <textarea> (checkbox/radio/file inputs exempt), no local inputCls,
 *    and raw <button> counts may only ratchet down
 */
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")

const PILOT_FILES = [
  "AppShell.tsx",
  "components/BookingDialog.tsx",
  "components/CalendarView.tsx",
  "components/CheckInDialog.tsx",
  "components/CheckOutDialog.tsx",
  "components/ResourceScreen.tsx",
  "screens/FolioView.tsx",
  "screens/Login.tsx",
  "screens/ReservationDetail.tsx",
  "screens/TapeChart.tsx",
  "screens/Today.tsx",
  "screens/UpdatePassword.tsx",
]

// Raw <button> ceilings per pilot file (2026-12 pilot migration). Lower
// these as families migrate their custom buttons to <Button>; never raise.
const BUTTON_BASELINE = {
  "AppShell.tsx": 13,
  "components/BookingDialog.tsx": 11,
  "components/CalendarView.tsx": 1,
  "components/CheckInDialog.tsx": 3,
  "components/CheckOutDialog.tsx": 5,
  "components/ResourceScreen.tsx": 5,
  "screens/FolioView.tsx": 11,
  "screens/Login.tsx": 2,
  "screens/ReservationDetail.tsx": 2,
  "screens/TapeChart.tsx": 6,
  "screens/Today.tsx": 14,
  "screens/UpdatePassword.tsx": 0,
}

// Documented exceptions: tag text containing the marker is allowed raw.
const RAW_ALLOW = [
  "bg-transparent", // AppShell ghost header language picker
  "border-amber-300", // FolioView amber cancel-reason field (warning tint)
]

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
    let i = m.index
    let depth = 0
    let quote = null
    let j = i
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
    spans.push(text.slice(i, j + 1))
    re.lastIndex = j + 1
  }
  return spans
}

const pilot = new Set(PILOT_FILES)
for (const file of walk(SRC)) {
  const rel = path.relative(SRC, file).split(path.sep).join("/")
  if (rel.startsWith("components/ui/")) continue
  const text = fs.readFileSync(file, "utf8")
  const lines = text.split("\n")
  lines.forEach((line, idx) => {
    if (/text-\[\d+px\]/.test(line)) fail(`${rel}:${idx + 1} arbitrary text size (use the type scale)`)
  })
  if (/className\s*=\s*\{[^}]*#[0-9a-fA-F]{6}/s.test(text) || /className="[^"]*#[0-9a-fA-F]{6}/.test(text)) {
    fail(`${rel} hex color inside className (use theme tokens)`)
  }
  if (!pilot.has(rel)) continue
  if (/const inputCls\b/.test(text)) fail(`${rel} local inputCls definition (use ui/input primitives)`)
  for (const span of tagSpans(text, "input")) {
    if (/type="(checkbox|radio|file)"/.test(span)) continue
    if (RAW_ALLOW.some((a) => span.includes(a))) continue
    fail(`${rel} raw <input> (use <Input> from ui/input): ${span.slice(0, 80)}…`)
  }
  for (const span of tagSpans(text, "select")) {
    if (RAW_ALLOW.some((a) => span.includes(a))) continue
    fail(`${rel} raw <select> (use <Select> from ui/input): ${span.slice(0, 80)}…`)
  }
  for (const span of tagSpans(text, "textarea")) {
    fail(`${rel} raw <textarea> (use <Textarea> from ui/input): ${span.slice(0, 80)}…`)
  }
  const buttons = (text.match(/<button\b/g) || []).length
  const ceiling = BUTTON_BASELINE[rel]
  if (ceiling !== undefined && buttons > ceiling) {
    fail(`${rel} raw <button> count ${buttons} > baseline ${ceiling} (use ui/button Button)`)
  }
}

if (failures) {
  console.error(`\nui-tokens-check: ${failures} violation(s) — see docs/ui-system.md`)
  process.exit(1)
}
console.log("ui-tokens-check: ok (tokens, pilot primitives, button ratchet)")
