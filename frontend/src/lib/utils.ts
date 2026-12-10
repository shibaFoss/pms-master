export function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(" ")
}

/** Plain text of a server message that may carry HTML. A single
 *  /<[^>]+>/ pass can leave a tag behind from nested input ("<scr<b>ipt"),
 *  so strip until nothing changes, then drop any stray angle bracket - the
 *  result can never contain markup. It is only ever rendered as text.
 *  Frappe HTML-escapes server messages, so entities are decoded too -
 *  otherwise staff see "Settle &amp; continue stay" instead of "&".
 *  Decoding runs in one pass after tag stripping, so "&amp;lt;" stays
 *  the literal text "&lt;" and a decoded "<" is text, never markup. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
}

export function htmlToText(s: string): string {
  let out = s
  let prev: string
  do {
    prev = out
    out = out.replace(/<[^<>]*>/g, "")
  } while (out !== prev)
  out = out.replace(/[<>]/g, "")
  return out.replace(/&(#(?:[xX][0-9a-fA-F]+|\d+)|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X"
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}
