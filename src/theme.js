"use strict";

// Shared terminal palette and screen control. Plain streams stay unstyled.
const CODES = {
  ok: "32",
  warn: "33",
  policy: "35",
  bad: "31",
  accent: "36",
  muted: "2",
  heading: "1",
  selected: "1;36",
  rule: "2",
  tab: "36",
};

/**
 * Decided once per process. Read from a function rather than a constant so a
 * test can flip the environment and ask again.
 */
function enabled(stream) {
  const out = stream || process.stdout;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  if (process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== "") return false;
  if (process.env.TERM === "dumb") return false;
  return Boolean(out && out.isTTY);
}

/** Wrap text in a named style, or return it untouched when colour is off. */
function paint(name, text, stream) {
  const body = String(text);
  const code = CODES[name];
  if (!code || !body || !enabled(stream)) return body;
  return "\u001b[" + code + "m" + body + "\u001b[0m";
}

/** The status word for a verdict, already coloured and padded to one width. */
const VERDICT_STYLE = { likely_available: "ok", taken: "warn", restricted: "policy", unknown: "muted" };
const VERDICT_WORD = {
  likely_available: "LIKELY AVAILABLE", taken: "TAKEN", restricted: "RESTRICTED", unknown: "UNKNOWN",
};

function verdict(status, stream) {
  const word = (VERDICT_WORD[status] || "UNKNOWN").padEnd(16);
  return paint(VERDICT_STYLE[status] || "muted", word, stream);
}

/**
 * How wide a string is on screen, which is not its length once it carries
 * escape sequences. Every alignment decision in the interactive view goes
 * through this, because padding a coloured string by its length pushes the
 * column right by the invisible bytes.
 */
function cell(code) {
  // Combining marks take no column, wide East Asian characters take two.
  if ((code >= 0x300 && code <= 0x36f) || (code >= 0x200b && code <= 0x200f) || code === 0xfe0f) return 0;
  if ((code >= 0x1100 && code <= 0x115f) || (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) || (code >= 0x1f300 && code <= 0x1faff) ||
      (code >= 0x20000 && code <= 0x3fffd)) return 2;
  return 1;
}

function width(text) {
  let total = 0;
  for (const char of String(text).replace(/\u001b\[[0-9;]*m/g, "")) total += cell(char.codePointAt(0));
  return total;
}

/** Pad to a visible width, ignoring escape sequences. */
function pad(text, to) {
  const short = to - width(text);
  return short > 0 ? String(text) + " ".repeat(short) : String(text);
}

/** Cut to a visible width without slicing an escape sequence in half. */
function truncate(text, to) {
  const body = String(text);
  if (width(body) <= to) return body;
  let out = "";
  let seen = 0;
  let index = 0;
  while (index < body.length) {
    if (body[index] === "\u001b") {
      const end = body.indexOf("m", index);
      if (end === -1) break;
      out += body.slice(index, end + 1);
      index = end + 1;
      continue;
    }
    const char = String.fromCodePoint(body.codePointAt(index));
    const size = cell(char.codePointAt(0));
    if (seen + size > to) break;
    out += char;
    index += char.length;
    seen += size;
  }
  return out + (enabled() ? "\u001b[0m" : "");
}

// Screen control. Grouped here for the same reason as the colours: one module
// owns the escapes. The alternate screen buffer is what lets the interactive
// view take over the terminal and then hand it back with the scrollback intact,
// which is the difference between a tool you can run twice and one that eats
// your history.
const SCREEN = {
  enter: "\u001b[?1049h",
  leave: "\u001b[?1049l",
  hideCursor: "\u001b[?25l",
  showCursor: "\u001b[?25h",
  clear: "\u001b[2J\u001b[H",
  home: "\u001b[H",
  clearLine: "\u001b[2K",
  clearBelow: "\u001b[J",
};

module.exports = {
  paint,
  verdict,
  enabled,
  width,
  pad,
  truncate,
  SCREEN,
  CODES,
  VERDICT_WORD,
};
