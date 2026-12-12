"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const theme = require("../src/theme.js");

const SRC = path.join(__dirname, "..", "src");

test("theme.js is the only module that writes a style", () => {
  // The point of a palette is that nothing else invents a colour. This is the
  // assertion that keeps it true, and it is why the first version of this tool
  // printed TAKEN in exactly the same style as FREE.
  //
  // keys.js is the one exception and it is not really one: it contains escape
  // sequences in order to recognise the arrow keys a terminal sends, and never
  // writes one. The rule enforced on it is that none of them are styles.
  const STYLE = /(\\u001b|\\x1b|\\033|\u001b)\[[0-9;]*m/;
  const ANY_ESCAPE = /\\u001b|\\x1b|\\033|\u001b/;
  const offenders = [];
  for (const file of fs.readdirSync(SRC)) {
    if (!file.endsWith(".js")) continue;
    const body = fs.readFileSync(path.join(SRC, file), "utf8");
    if (file === "theme.js") continue;
    if (file === "keys.js") {
      if (STYLE.test(body)) offenders.push(file + " (writes a style)");
      continue;
    }
    if (ANY_ESCAPE.test(body)) offenders.push(file);
  }
  assert.deepStrictEqual(offenders, [], "these write their own escapes");
});

test("colour is off when stdout is not a terminal", () => {
  const saved = { ...process.env };
  delete process.env.FORCE_COLOR;
  delete process.env.NO_COLOR;
  process.env.TERM = "xterm-256color";
  try {
    assert.strictEqual(theme.enabled({ isTTY: false }), false);
    assert.strictEqual(theme.enabled({ isTTY: true }), true);
  } finally {
    Object.assign(process.env, saved);
    if (!("TERM" in saved)) delete process.env.TERM;
  }
});

test("NO_COLOR wins over a terminal, FORCE_COLOR wins over a pipe", () => {
  const saved = { ...process.env };
  try {
    delete process.env.FORCE_COLOR;
    process.env.NO_COLOR = "1";
    assert.strictEqual(theme.enabled({ isTTY: true }), false);
    process.env.FORCE_COLOR = "1";
    assert.strictEqual(theme.enabled({ isTTY: false }), true);
  } finally {
    for (const key of ["NO_COLOR", "FORCE_COLOR"]) delete process.env[key];
    Object.assign(process.env, saved);
  }
});

test("paint returns the text untouched when colour is off", () => {
  assert.strictEqual(theme.paint("ok", "FREE", { isTTY: false }), "FREE");
});

test("a verdict has one style per status and one width", () => {
  const widths = new Set(
    ["likely_available", "taken", "restricted", "unknown"].map((status) =>
      theme.width(theme.verdict(status, { isTTY: false }))
    )
  );
  assert.strictEqual(widths.size, 1, "all verdicts must align in a column");
});

test("width and pad ignore escape sequences", () => {
  const painted = "\u001b[32mFREE\u001b[0m";
  assert.strictEqual(theme.width(painted), 4);
  // Padding by String.length would stop after the invisible bytes and leave
  // the column short, which is the bug this function exists to prevent.
  assert.strictEqual(theme.width(theme.pad(painted, 10)), 10);
});

test("truncate counts visible characters and keeps sequences whole", () => {
  const painted = "\u001b[32mFREENESS\u001b[0m";
  const cut = theme.truncate(painted, 4);
  assert.strictEqual(theme.width(cut), 4);
  // A sequence sliced in half would leak escape bytes into the terminal.
  const fragments = cut.match(/\u001b\[[0-9;]*m/g) || [];
  for (const fragment of fragments) {
    assert.ok(/^\u001b\[[0-9;]*m$/.test(fragment), "sliced a sequence: " + JSON.stringify(cut));
  }
});

test("width counts terminal cells, so wide characters stay aligned", () => {
  const theme = require("../src/theme.js");
  assert.strictEqual(theme.width("日本a"), 5);
  assert.strictEqual(theme.width(theme.truncate("日本語abc", 5)), 4);
  assert.strictEqual(theme.width("e\u0301"), 1);
});
