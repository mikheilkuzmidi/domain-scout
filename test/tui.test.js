"use strict";

const test = require("node:test");
const assert = require("node:assert");
const keys = require("../src/keys.js");
const tui = require("../src/tui.js");

// Colour off, so the assertions are about layout rather than about escapes.
process.env.NO_COLOR = "1";

function fakeOut(columns, rows) {
  return {
    columns,
    rows,
    isTTY: false,
    written: [],
    write(text) {
      this.written.push(text);
      return true;
    },
    on() {},
    removeListener() {},
  };
}

function view(columns = 100, rows = 30, extra = {}) {
  return new tui.View({
    term: "earlystay",
    wantedTld: "com",
    tldList: ["com", "net", "io", "app", "dev", "xyz"],
    candidates: [
      { label: "earlyrest", reads: "early + rest", why: "rest means much the same as stay", pattern: "synonym swap" },
      { label: "earlystayhotels", reads: "early + stay + hotels", why: "", pattern: "theme" },
      { label: "getearlystay", reads: "get + early + stay", why: "call to action", pattern: "prefix" },
    ],
    stdout: fakeOut(columns, rows),
    stdin: { isTTY: false, resume() {}, pause() {}, setEncoding() {}, on() {}, removeListener() {} },
    ...extra,
  });
}

/** The rendered frame as plain lines, which is what a reader would see. */
function frame(v) {
  v.out.written.length = 0;
  v.render();
  return v.out.written
    .join("")
    .replace(/\u001b\[[0-9;?]*[a-zA-Z]/g, "")
    .split("\r\n");
}

test("the asked for domain is not repeated inside the TLD sweep", () => {
  // It has its own block at the top. Listed twice, the one row that matters
  // looks like one row of thirty.
  const v = view();
  assert.deepStrictEqual(
    v.tlds.map((r) => r.domain),
    ["earlystay.net", "earlystay.io", "earlystay.app", "earlystay.dev", "earlystay.xyz"]
  );
});

test("the verdict is on screen before any answer has arrived", () => {
  const lines = frame(view());
  assert.ok(lines[2].includes("earlystay.com"), "the asked domain leads: " + lines[2]);
  assert.ok(lines[2].includes("checking"), "and says it is still being checked");
});

test("a row shows its verdict once the answer lands", () => {
  const v = view();
  v.absorb({
    domain: "earlystay.com",
    status: "taken",
    registered: "2018-07-07T00:00:00Z",
    registrar: "Infomaniak Network SA",
    source: "https://rdap.verisign.com/com/v1/domain/earlystay.com",
  });
  const lines = frame(v);
  assert.ok(lines[2].includes("TAKEN"), lines[2]);
  assert.ok(lines[3].includes("registered 2018-07-07"), lines[3]);
  assert.ok(lines[3].includes("Infomaniak Network SA"), "nothing is cut from the registration line");
  assert.ok(lines[4].includes("rdap.verisign.com"), lines[4]);
});

test("no rendered line is wider than the terminal", () => {
  for (const [columns, rows] of [[58, 20], [72, 24], [100, 30], [120, 40]]) {
    const v = view(columns, rows);
    v.absorb({ domain: "earlystay.net", status: "likely_available" });
    v.absorb({
      domain: "earlystay.io",
      status: "taken",
      registrar: "A registrar with a deliberately very long trading name indeed",
      registered: "2011-02-03T00:00:00Z",
    });
    for (const line of frame(v)) {
      assert.ok(
        line.length <= columns,
        columns + " columns: " + line.length + " wide: " + JSON.stringify(line)
      );
    }
  }
});

test("a name never collides with its status column", () => {
  // At 58 columns a nineteen character name used to run straight into LIKELY AVAILABLE,
  // because the column width was a fraction of the terminal rather than a
  // measurement of the names actually on screen.
  const v = view(58, 20);
  v.absorb({ domain: "earlystayhotels.com", status: "likely_available" });
  const row = frame(v).find((line) => line.includes("earlystayhotels.com"));
  assert.ok(row, "the row should be on screen");
  assert.ok(/earlystayhotels\.com [ .]*LIKELY AVAILABLE/.test(row), "no collision with the verdict: " + row);
});

test("the frame never exceeds the terminal height", () => {
  for (const [columns, rows] of [[58, 14], [100, 30], [100, 60]]) {
    assert.ok(frame(view(columns, rows)).length <= rows, rows + " rows");
  }
});

test("the hints line always fits, and always mentions how to quit", () => {
  for (const columns of [40, 58, 72, 100, 140]) {
    const v = view(columns, 24);
    const hints = frame(v).pop();
    assert.ok(hints.length <= columns, columns + ": " + hints);
    assert.ok(/\bq\b/i.test(hints), "no way out shown at " + columns + ": " + hints);
  }
});

test("left, right, tab and shift-tab move between all three panes", () => {
  const v = view();
  assert.strictEqual(v.pane, 0);
  v.handle("right");
  assert.strictEqual(v.pane, 1);
  const lines = frame(v);
  const tabs = lines.findIndex(line => line.includes("Alternatives") && line.includes("Extensions"));
  const under = lines[tabs + 1].indexOf("\u2501");
  assert.strictEqual(under, lines[tabs].indexOf("Extensions"), "the accent rule should follow the tab");
  v.handle("left");
  assert.strictEqual(v.pane, 0);
  v.handle("tab");
  v.handle("tab");
  assert.strictEqual(v.pane, 2, "tab reaches Favorites");
  v.handle("tab");
  assert.strictEqual(v.pane, 0, "and wraps around");
  v.handle("backtab");
  assert.strictEqual(v.pane, 2);
});

test("escape steps back before it quits", async () => {
  const v = view();
  await v.handle("f");
  await v.handle("escape");
  assert.strictEqual(v.filter, false, "first it clears the filter");
  await v.handle("b");
  await v.handle("escape");
  assert.strictEqual(v.pane, 0, "then it leaves Favorites");
  assert.strictEqual(v.finished, false);
  await v.handle("escape");
  assert.strictEqual(v.finished, true);
});

test("keys a terminal sends but the tool does not bind are ignored, never read as escape", () => {
  for (const sequence of ["\u001b[1;2B", "\u001b[15~", "\u001bx", "\u001b[200~", "\u001b[1;5C"]) {
    assert.deepStrictEqual(keys.decode(sequence + "j"), ["j"], JSON.stringify(sequence));
  }
  assert.deepStrictEqual(keys.decode("\u001b"), ["escape"]);
  assert.deepStrictEqual(keys.decode("\u001b[Z"), ["backtab"]);
  assert.deepStrictEqual(keys.decode("\u001b[1~\u001b[4~\u001bOH\u001bOF"), ["home", "end", "home", "end"]);
});

test("a row keeps its word breakdown in place when the answer arrives", () => {
  const v = view();
  const before = frame(v).find(line => line.includes("earlyrest.com"));
  v.absorb({ domain: "earlyrest.com", status: "taken", registered: "2019-10-08T00:00:00Z" });
  const after = frame(v).find(line => line.includes("earlyrest.com"));
  assert.strictEqual(after.indexOf("early + rest"), before.indexOf("early + rest"));
  assert.ok(after.includes("registered 2019-10-08"));
});

test("each pane keeps its own cursor", () => {
  const v = view();
  v.move(2);
  assert.strictEqual(v.cursor[0], 2);
  v.handle("right");
  assert.strictEqual(v.cursor[1], 0, "switching panes should not carry the cursor over");
  v.handle("left");
  assert.strictEqual(v.cursor[0], 2, "and coming back should restore it");
});

test("the cursor cannot leave the list", () => {
  const v = view();
  v.move(-5);
  assert.strictEqual(v.cursor[0], 0);
  v.move(500);
  assert.strictEqual(v.cursor[0], v.alternatives.length - 1);
});

test("a long list scrolls to keep the cursor visible", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    label: "name" + i,
    reads: "name + " + i,
    why: "",
    pattern: "suffix",
  }));
  const v = view(100, 24, { candidates: many });
  v.handle("end");
  const lines = frame(v);
  assert.ok(lines.some((l) => l.includes("name59")), "the last row should be on screen");
  assert.ok(!lines.some((l) => l.includes("name0 ")), "the first should have scrolled away");
  assert.ok(lines.some((l) => /\d+ to \d+ of 60/.test(l)), "and the position should be stated");
});

test("enter refuses to open a registrar for a domain that is taken", async () => {
  const v = view();
  v.absorb({ domain: "earlyrest.com", status: "taken", registrar: "Someone Else" });
  v.cursor[0] = v.alternatives.findIndex((r) => r.domain === "earlyrest.com");
  let opened = false;
  v.opener = { command: "false", args: [] };
  const original = tui.openUrl;
  await v.register();
  assert.strictEqual(opened, false);
  assert.match(v.message, /taken/);
  void original;
});

test("enter says so while a row is still being checked", async () => {
  const v = view();
  await v.register();
  assert.match(v.message, /still checking/);
});

test("s hands back the highlighted name as a fresh term", () => {
  const v = view();
  v.cursor[0] = 1;
  v.rescout();
  assert.deepStrictEqual(v.outcome, {
    action: "scout",
    term: "earlystayhotels",
    wantedTld: "com",
  });
  assert.strictEqual(v.finished, true);
});

test("q, escape and ctrl-c all leave", async () => {
  for (const key of ["q", "escape", "ctrl-c", "ctrl-d"]) {
    const v = view();
    await v.handle(key);
    assert.strictEqual(v.finished, true, key + " should quit");
    assert.strictEqual(v.outcome.action, "quit");
  }
});

test("one chunk carrying several arrow keys decodes to several keys", () => {
  // Holding a key glues the sequences together. Decoded one at a time, the
  // list moved a single row per chunk no matter how long the key was held.
  assert.deepStrictEqual(keys.decode("\u001b[B\u001b[B\u001b[A"), ["down", "down", "up"]);
  assert.deepStrictEqual(keys.decode("\u001b[5~\u001b[6~"), ["pageup", "pagedown"]);
  assert.deepStrictEqual(keys.decode("Q"), ["q"], "capitals are folded");
  assert.deepStrictEqual(keys.decode("\u001bOB"), ["down"], "application cursor mode too");
});

test("a pending row does not shift the columns as the spinner animates", () => {
  const v = view();
  const columns = [];
  for (let spin = 0; spin < 8; spin += 1) {
    v.spin = spin;
    const row = frame(v).find((line) => line.includes("earlyrest.com"));
    columns.push(row.indexOf("early + rest"));
  }
  assert.strictEqual(new Set(columns).size, 1, "the detail column moved: " + columns.join(","));
});

test("filter preserves focus when earlier answers arrive and excludes unknown and restricted", async () => {
  const v = view();
  await v.handle("f");
  assert.strictEqual(v.selected(), null);
  assert.ok(frame(v).some(s => s.includes("No likely results")));
  await v.handle("space");
  assert.strictEqual(v.favorites.size, 0);
  v.absorb({ domain: "getearlystay.com", status: "likely_available" });
  v.absorb({ domain: "earlyrest.com", status: "likely_available" });
  assert.strictEqual(v.selected().domain, "getearlystay.com");
  v.absorb({ domain: "earlystayhotels.com", status: "restricted" });
  assert.strictEqual(v.rows().length, 2);
  await v.handle("right");
  v.absorb({ domain: "earlystay.net", status: "unknown" });
  assert.strictEqual(v.rows().length, 0);
  await v.handle("f");
  assert.strictEqual(v.rows().length, 5);
});

test("Space and B keep favorites across searches and restore the previous pane", async () => {
  const first = view();
  await first.handle("space");
  assert.strictEqual(first.favorites.size, 0);
  first.absorb({ domain: "earlyrest.com", status: "likely_available" });
  await first.handle("space");
  const next = view(80, 24, { term: "another", candidates: [], favorites: first.favorites });
  await next.handle("b");
  assert.strictEqual(next.selected().domain, "earlyrest.com");
  assert.ok(frame(next).some(s => s.includes("Favorites 1")));
  await next.handle("space");
  assert.strictEqual(next.selected(), null);
  await next.handle("b");
  assert.strictEqual(next.pane, 1);
  assert.strictEqual(first.favorites.size, 0);
});

test("E writes completed results or favorites to distinct Markdown files", async t => {
  const fs = require("node:fs");
  const path = require("node:path");
  const directory = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "scout-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const v = view(80, 24, { directory });
  await v.handle("e");
  assert.match(v.message, /No completed/);
  v.absorb({ domain: "earlyrest.com", status: "likely_available", source: "https://rdap.example/" });
  v.absorb({ domain: "earlystay.net", status: "restricted", reason: "reserved" });
  await v.handle("e");
  const [first] = fs.readdirSync(directory);
  const original = fs.readFileSync(path.join(directory, first), "utf8");
  assert.match(original, /earlystay.net.*RESTRICTED.*reserved/);
  assert.doesNotMatch(original, /pending/);
  await v.handle("space");
  await v.handle("b");
  await v.handle("e");
  const files = fs.readdirSync(directory);
  assert.strictEqual(files.length, 2);
  assert.strictEqual(fs.readFileSync(path.join(directory, first), "utf8"), original);
  const saved = fs.readFileSync(path.join(directory, files.find(file => file !== first)), "utf8");
  assert.match(saved, /earlyrest.com.*LIKELY AVAILABLE.*rdap.example/);
  assert.doesNotMatch(saved, /earlystay.net/);
});

test("? help, prompt editing, invalid input and escape are separate modes", async () => {
  const v = view();
  await v.handle("?");
  assert.ok(frame(v).join(" ").includes("Recheck") || frame(v).join(" ").includes("recheck"));
  await v.handle("escape");
  assert.strictEqual(v.finished, false);
  for (const key of keys.decode("/a..com\r")) await v.handle(key);
  assert.match(v.message, /Invalid/);
  await v.handle("escape");
  for (const key of keys.decode("/quickstay.nex\x7ft\r")) await v.handle(key);
  assert.deepStrictEqual(v.outcome, { action: "scout", term: "quickstay", wantedTld: "net" });
});

test("Enter only opens for likely results, C copies without opening anything", async () => {
  const v = view();
  v.opener = { command: process.execPath, args: ["-e", "process.exit(0)"] };
  for (const status of ["taken", "restricted", "unknown"]) {
    v.absorb({ domain: "earlyrest.com", status });
    await v.handle("enter");
    assert.match(v.message, new RegExp(status));
  }
  v.absorb({ domain: "earlyrest.com", status: "likely_available" });
  await v.handle("enter");
  assert.match(v.message, /search requested/);
  v.clipboard = { command: process.execPath, args: ["-e",
    "if(require('fs').readFileSync(0,'utf8')!=='earlyrest.com') process.exit(1)"] };
  await v.handle("c");
  assert.match(v.message, /Copied earlyrest.com/);
});

test("the requested name is reachable from the list and with no other results", async () => {
  const v = view();
  await v.handle("up");
  assert.strictEqual(v.selected(), v.asked);
  await v.handle("down");
  assert.strictEqual(v.selected(), v.alternatives[0]);
  const single = view(80, 24, { tldList: ["com"], candidates: [] });
  assert.strictEqual(single.selected(), single.asked);
});

test("narrow view, resize and long names fit without losing the verdict", async () => {
  const v = view(110, 30, { term: "t".repeat(63) });
  v.absorb({ domain: v.asked.domain, status: "likely_available" });
  for (const [columns, rows] of [[37, 11], [70, 14], [18, 5], [40, 20], [100, 36]]) {
    Object.assign(v.out, { columns, rows });
    const lines = frame(v);
    assert.ok(lines.length <= rows && lines.every(line => line.length <= columns));
    if (columns >= 30) assert.ok(lines.some(line => line.includes("LIKELY AVAILABLE")));
    assert.match(lines.join(" "), /Q quit/);
  }
});
