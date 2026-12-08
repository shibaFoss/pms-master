/** Booking-page accent. The admin picks any colour (a hex); the full
 * 50/100/600/700/900 ramp the UI needs is derived from it. A few presets are
 * offered as quick swatches, and older named values (Emerald, Ocean…) still
 * resolve for backward compatibility. */

export const PRESETS: { name: string; hex: string }[] = [
  { name: "Midnight Navy", hex: "#102F56" },
  { name: "Ocean", hex: "#0369a1" },
  { name: "Royal", hex: "#4f46e5" },
  { name: "Amber Orange", hex: "#FF9818" },
  { name: "Burgundy", hex: "#be123c" },
  { name: "Slate", hex: "#334155" },
]
const PRESET_HEX: Record<string, string> = Object.fromEntries(
  PRESETS.map((p) => [p.name, p.hex]),
)
// Older saved named values keep resolving after palette renames.
PRESET_HEX.Emerald = "#078E89"
PRESET_HEX.Sunset = "#c2410c"

const DEFAULT = "#FF9818"

function toRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "")
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h
  const v = parseInt(n, 16)
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255]
}
function toHex([r, g, b]: number[]): string {
  return "#" + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")
}
function luminance(hex: string): number {
  const [r, g, b] = toRgb(hex).map((x) => x / 255)
  const linear = [r, g, b].map((c) => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}
function contrastRatio(a: string, b: string): number {
  const x = luminance(a)
  const y = luminance(b)
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
function readableForeground(hex: string): string {
  const navy = "#102F56"
  const white = "#FFFFFF"
  return contrastRatio(hex, white) >= contrastRatio(hex, navy) ? white : navy
}
/** Blend a colour toward white (ratio>0) or black; ratio 0..1. */
function mix(hex: string, target: number, ratio: number): string {
  const [r, g, b] = toRgb(hex)
  return toHex([r, g, b].map((c) => c + (target - c) * ratio))
}

/** Resolve any stored value (hex, preset name, or empty) to a hex. */
export function accentHex(value: string | null | undefined): string {
  if (!value) return DEFAULT
  if (value.startsWith("#")) return value
  return PRESET_HEX[value] ?? DEFAULT
}

/** The 5-stop ramp the app's --color-brand-* variables expect. */
export function accentRamp(value: string | null | undefined) {
  const base = accentHex(value)
  return {
    50: mix(base, 255, 0.92),
    100: mix(base, 255, 0.82),
    600: base,
    700: mix(base, 0, 0.16),
    900: mix(base, 0, 0.45),
    accent600: mix(base, 0, 0.1),
    accentStrong: mix(base, 0, 0.35),
    accentForeground: readableForeground(base),
  }
}

/** Inline style that re-points the brand CSS variables for a subtree. */
export function accentVars(value: string | null | undefined) {
  const a = accentRamp(value)
  return {
    "--color-brand-50": a[50],
    "--color-brand-100": a[100],
    "--color-brand-600": a[600],
    "--color-brand-700": a[700],
    "--color-brand-900": a[900],
    "--color-accent-500": a[600],
    "--color-accent-600": a.accent600,
    "--color-accent-strong": a.accentStrong,
    "--color-accent-foreground": a.accentForeground,
  } as React.CSSProperties
}
