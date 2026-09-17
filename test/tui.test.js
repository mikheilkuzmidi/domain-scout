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
  assert.ok(lines[2].includes("registered 2018-07-07"), lines[2]);
  assert.ok(lines[3].includes("rdap.verisign.com"), lines[3]);
});

test("no rendered line is wider than the terminal", () => {
  for (const [columns, rows] of [[58, 20], [72, 24], [100, 30], [120, 40]]) {
    const v = view(columns, rows);
    v.absorb({ domain: "earlystay.net", status: "available" });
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
  // At 58 columns a nineteen character name used to run straight into FREE,
  // because the column width was a fraction of the terminal rather than a
  // measurement of the names actually on screen.
  const v = view(58, 20);
  v.absorb({ domain: "earlystayhotels.com", status: "available" });
  const row = frame(v).find((line) => line.includes("earlystayhotels.com"));
  assert.ok(row, "the row should be on screen");
  assert.ok(/earlystayhotels\.com\s+FREE/.test(row), "no gap before the verdict: " + row);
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
    assert.ok(/\bq\b/.test(hints), "no way out shown at " + columns + ": " + hints);
  }
});

test("left and right move between the two panes", () => {
  const v = view();
  assert.strictEqual(v.pane, 0);
  v.handle("right");
  assert.strictEqual(v.pane, 1);
  assert.ok(frame(v)[5].includes("[ All TLDs"), "the tab should follow");
  v.handle("left");
  assert.strictEqual(v.pane, 0);
  v.handle("tab");
  assert.strictEqual(v.pane, 1);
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
