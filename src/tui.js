"use strict";

const { spawn } = require("child_process");
const theme = require("./theme.js");
const keys = require("./keys.js");
const rdap = require("./rdap.js");

const report = require("./report.js");
const { parseTerm } = require("./domain.js");
const { describeTaken } = report;

// A growing ellipsis rather than a rotating slash. A slash or a pipe sitting in
// the verdict column reads as a stray character in a still frame, where an
// ellipsis reads as "not answered yet" even when nothing is moving.
const SPINNER = [".", "..", "...", ".."];
const FRAME_MS = 110;

const DEFAULT_REGISTRAR =
  "https://www.namecheap.com/domains/registration/results/?domain={domain}";

const PANES = ["Alternatives", "Extensions", "Favorites"];
const HELP = [
  ["Up / Down", "Move, or up to the exact name"],
  ["Left / Right", "Previous or next pane"],
  ["Tab / Shift+Tab", "Cycle Alternatives, Extensions and Favorites"],
  ["Home / End", "First or last result"],
  ["PgUp / PgDn", "Move one page"],
  ["F", "Likely available only, or show all"],
  ["Space", "Add or remove a favorite"],
  ["B", "Favorites, and back"],
  ["R", "Stop the sweep and recheck one name"],
  ["Enter", "Registrar search, likely available only"],
  ["C", "Copy the highlighted name"],
  ["E", "Export results or favorites"],
  ["S", "Scout the highlighted name"],
  ["A", "Wider extension list"],
  ["/", "New search"],
  ["Esc", "Clear the filter, leave Favorites, or quit"],
  ["? / Esc", "Close this help"],
  ["Q / Ctrl+C", "Quit"],
];
const RULE = "\u2500";
const ACTIVE_RULE = "\u2501";

function pendingRow(domain, extra = {}) {
  return { domain, status: "pending", ...extra };
}

/** The opener for this platform, or null when there is nothing to open with. */
function opener() {
  if (process.platform === "darwin") return { command: "open", args: [] };
  if (process.platform === "win32") return { command: "rundll32.exe", args: ["url.dll,FileProtocolHandler"] };
  return { command: "xdg-open", args: [] };
}

/** The clipboard command for this platform, or null when there is none. */
function clipboard() {
  if (process.platform === "darwin") return { command: "pbcopy", args: [] };
  if (process.platform === "win32") return { command: "clip", args: [] };
  if (process.env.WAYLAND_DISPLAY) return { command: "wl-copy", args: [] };
  return { command: "xclip", args: ["-selection", "clipboard"] };
}

function missing(tool, error) {
  return error.code === "ENOENT" ? tool.command + " is not installed" : error.message;
}

/**
 * Hand a URL to the platform's browser. Detached and with its output discarded,
 * because a browser that writes to stdout draws over the interface, and one
 * that outlives this process should not hold it open.
 *
 * Nothing useful comes back from a detached opener, so "ok" here means handed
 * over without an error, which is all that can honestly be claimed.
 */
function openUrl(url, tool = opener()) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(tool.command, tool.args.concat([url]), {
        stdio: "ignore",
        detached: true,
      });
    } catch (error) {
      resolve({ ok: false, reason: missing(tool, error) });
      return;
    }
    child.once("error", error => resolve({ ok: false, reason: missing(tool, error) }));
    child.once("spawn", () => {
      child.unref();
      resolve({ ok: true });
    });
  });
}

/** Put text on the clipboard, waiting for the helper so failure is reportable. */
function copyText(text, tool = clipboard(), signal) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(tool.command, tool.args, { stdio: ["pipe", "ignore", "ignore"], timeout: 4000, signal });
    } catch (error) {
      resolve({ ok: false, reason: missing(tool, error) });
      return;
    }
    child.on("error", (error) => resolve({ ok: false, reason: missing(tool, error) }));
    child.on("close", (code) =>
      resolve(code === 0 ? { ok: true } : { ok: false, reason: tool.command + " failed" })
    );
    child.stdin.on("error", () => {});
    child.stdin.end(text);
  });
}

function shorten(name, width) {
  if (name.length <= width) return name;
  if (width < 9) return name.slice(0, width);
  const tail = Math.min(8, Math.floor(width / 3));
  return name.slice(0, width - tail - 3) + "..." + name.slice(-tail);
}

class View {
  constructor(options) {
    this.term = options.term;
    this.wantedTld = options.wantedTld;
    this.registrarTemplate = options.registrar || DEFAULT_REGISTRAR;
    this.out = options.stdout || process.stdout;
    this.input = options.stdin || process.stdin;
    this.favorites = options.favorites || new Map();
    this.directory = options.directory;
    this.lookupOptions = options.lookupOptions || {};
    this.asked = pendingRow(this.term + "." + this.wantedTld);
    this.alternatives = options.candidates.map(({ label, reads, why, pattern }) =>
      pendingRow(label + ".com", { reads, why, pattern }));
    this.tlds = options.tldList.filter(tld => tld !== this.wantedTld)
      .map(tld => pendingRow(this.term + "." + tld));
    this.results = [this.asked, ...this.alternatives, ...this.tlds];
    this.pane = this.alternatives.length ? 0 : 1;
    this.previousPane = this.pane;
    this.cursor = [0, 0, 0];
    this.scroll = [0, 0, 0];
    this.filter = false;
    this.exact = !this.alternatives.length && !this.tlds.length;
    this.message = "";
    this.spin = 0;
    this.dirty = true;
    this.finished = false;
    this.session = new AbortController();
    this.pending = new Set();
    this.exit = new Promise(resolve => { this.resolve = resolve; });
  }

  rows(index = this.pane) {
    const list = [this.alternatives, this.tlds, Array.from(this.favorites.values())][index];
    return this.filter ? list.filter(row => row.status === "likely_available") : list;
  }

  selected() {
    if (this.exact) return this.asked;
    return this.rows()[this.cursor[this.pane]] || null;
  }

  size() {
    return { columns: this.out.columns || 100, rows: this.out.rows || 30 };
  }

  spinner() {
    return SPINNER[this.spin % SPINNER.length];
  }

  header(columns) {
    const total = this.results.length;
    const checked = this.results.filter(row => row.status !== "pending").length;
    const left = "  " + theme.paint("heading", "domain-scout") + theme.paint("muted", "  ·  ") + this.asked.domain;
    const right = (checked < total ? "checking " + checked + " of " + total : total + " checked") + "  ";
    if (theme.width(left) + right.length + 2 > columns) return theme.truncate(left, columns);
    return theme.pad(left, columns - right.length) + theme.paint("muted", right);
  }

  rule(columns) {
    return theme.paint("rule", "  " + RULE.repeat(Math.max(0, columns - 4)));
  }

  status(row) {
    if (row.status !== "pending") return theme.verdict(row.status);
    const dots = ".".repeat(1 + (this.spin % 3));
    return theme.paint("muted", ("checking" + dots).padEnd(16));
  }

  leaders(name, width) {
    const gap = width - theme.width(name);
    return gap > 1 ? " " + theme.paint("rule", ".".repeat(gap - 1)) + " " : " ".repeat(Math.max(1, gap + 1));
  }

  verdictLines(columns) {
    const row = this.asked;
    const room = columns - 2;
    const name = shorten(row.domain, Math.max(5, room - 22));
    const prefix = this.exact ? theme.paint("accent", ">") : " ";
    const star = this.favorites.has(row.domain) ? theme.paint("warn", "*") : " ";
    const styled = theme.paint(this.exact ? "selected" : "heading", name);
    const line = " " + prefix + star + " " + styled + this.leaders(name, theme.width(name) + 3) + this.status(row);
    const detail = row.status === "taken" ? describeTaken(row).replace(/, /g, " · ") :
      row.status === "pending" ? "asking the registry" : row.reason || "";
    const evidence = report.evidence(row);
    return [line, theme.paint("muted", "    " + detail), theme.paint("muted", "    " + evidence)];
  }

  tabs(columns) {
    const titles = columns < 66 ? ["Names", "Zones", "Saved"] : PANES;
    const labels = titles.map((name, i) => name + " " + this.rows(i).length);
    let start = 0;
    let line = "  ";
    labels.forEach((label, i) => {
      if (i) line += "   ";
      if (i === this.pane) start = theme.width(line) - 2;
      line += i === this.pane ? theme.paint("selected", label) : theme.paint("muted", label);
    });
    const filter = this.filter ? theme.paint("ok", "likely only") + theme.paint("muted", "  F shows all") : "";
    if (filter && theme.width(line) + theme.width(filter) + 4 <= columns) {
      line = theme.pad(line, columns - theme.width(filter) - 2) + filter;
    } else if (filter) {
      line = theme.truncate(line, columns - 14) + "  " + theme.paint("ok", "likely only");
    }
    const span = labels[this.pane].length;
    const room = Math.max(0, columns - 4);
    const under = Math.min(span, Math.max(0, room - start));
    const rule = "  " + theme.paint("rule", RULE.repeat(Math.min(start, room))) +
      theme.paint("tab", ACTIVE_RULE.repeat(under)) +
      theme.paint("rule", RULE.repeat(Math.max(0, room - start - under)));
    return [line, rule];
  }

  info(row, index) {
    const pane = index === 2 ? (row.reads ? 0 : 1) : index;
    if (pane === 0) {
      const extra = row.status === "taken" && row.registered ? "registered " + row.registered.slice(0, 10) :
        ["restricted", "unknown"].includes(row.status) ? row.reason || "" : "";
      return [row.reads, extra].filter(Boolean).join("  ·  ");
    }
    if (row.status === "pending") return "";
    if (row.status === "likely_available") return row.source ? new URL(row.source).hostname : row.reason || "";
    return report.detail(row);
  }

  rowLine(row, selected, columns, nameWidth) {
    const marker = selected ? theme.paint("accent", ">") : " ";
    const star = this.favorites.has(row.domain) ? theme.paint("warn", "*") : " ";
    const label = shorten(row.domain, nameWidth);
    const name = selected ? theme.paint("selected", label) : label;
    const head = " " + marker + star + " " + name + this.leaders(label, nameWidth) + this.status(row);
    return head + theme.paint("muted", "  " + this.info(row, this.pane));
  }

  summary(columns) {
    const results = this.pane === 2 ? Array.from(this.favorites.values()) : this.results;
    const counts = report.summary(results);
    const names = columns >= 72 ? ["likely available", "taken", "restricted", "unknown"] :
      ["likely", "taken", "restr.", "unk."];
    const scope = this.pane === 2 ? "favorites " + results.length : "all " + results.length;
    return "  " + theme.paint("muted", scope + "   ") + Object.entries(counts).map(([key, count], i) =>
      theme.paint(["ok", "warn", "policy", "muted"][i], count + " " + names[i])
    ).join(columns >= 72 ? "   " : "  ");
  }

  hints(columns) {
    const row = this.selected();
    const pairs = [
      ["Enter", "registrar", row && row.status === "likely_available" ? 1 : 9],
      ["C", "copy", 2], ["Space", "star", 2], ["Tab", "pane", 3],
      ["F", this.filter ? "show all" : "likely only", 3], ["/", "search", 3],
      ["R", "recheck", 5], ["E", "export", 5], ["S", "scout", 6], ["A", "wider", 7],
      ["?", "help", 0], ["Q", "quit", 0],
    ].map((pair, order) => [...pair, order]).filter(pair => pair[2] < 9);
    const line = list => list.map(([key, label]) => key + " " + theme.paint("muted", label)).join("   ");
    while (pairs.length && theme.width(line(pairs)) > columns) {
      const drop = pairs.reduce((worst, pair) => (pair[2] > worst[2] || (pair[2] === worst[2] && pair[3] > worst[3]) ? pair : worst));
      pairs.splice(pairs.indexOf(drop), 1);
    }
    return line(pairs);
  }

  clampScroll(visible) {
    const i = this.pane;
    const list = this.rows();
    this.cursor[i] = Math.max(0, Math.min(this.cursor[i], list.length - 1));
    const cursor = this.cursor[i];
    const first = Math.max(cursor - visible + 1, Math.min(this.scroll[i], cursor));
    this.scroll[i] = Math.max(0, Math.min(first, list.length - visible));
  }

  helpLines(columns, rows) {
    const visible = Math.max(1, rows - 5);
    this.helpOffset = Math.max(0, Math.min(this.helpOffset, HELP.length - visible));
    const keyWidth = Math.max(...HELP.map(([key]) => key.length)) + 3;
    return [
      "  " + theme.paint("heading", "domain-scout") + theme.paint("muted", "  ·  keyboard"),
      this.rule(columns),
      ...HELP.slice(this.helpOffset, this.helpOffset + visible).map(([key, text]) =>
        "  " + key.padEnd(keyWidth) + theme.paint("muted", text)),
      ...Array(Math.max(0, visible - HELP.length)).fill(""),
      this.rule(columns),
      "  Up/Down " + theme.paint("muted", "scroll") + "   ? " + theme.paint("muted", "back") +
        "   Esc " + theme.paint("muted", "back") + "   Q " + theme.paint("muted", "quit"),
    ];
  }

  render() {
    const { columns, rows } = this.size();
    let lines = [];
    if (this.help) {
      lines = this.helpLines(columns, rows);
    } else if (columns < 30 || rows < 10) {
      lines = [this.hints(columns), "Resize for results"];
    } else {
      const asked = this.verdictLines(columns);
      const top = [this.header(columns), this.rule(columns), asked[0]];
      if (rows >= 14) top.push(asked[1]);
      if (rows >= 20) top.push(asked[2]);
      if (rows >= 16) top.push("");
      top.push(...this.tabs(columns));
      const bottom = rows >= 16 ? 4 : 3;
      const visible = Math.max(1, rows - top.length - bottom);
      this.page = visible;
      this.clampScroll(visible);
      const list = this.rows();
      const start = this.scroll[this.pane];
      const slice = list.slice(start, start + visible);
      const width = Math.min(columns - 26, Math.max(14, ...list.map(row => theme.width(row.domain) + 2)));
      lines = top;
      if (!slice.length) {
        const empty = this.filter ? "No likely results yet. F shows all." :
          this.pane === 2 ? "No favorites yet. Space on any name saves it here." :
          "No results here. Tab changes pane.";
        lines.push(theme.paint("muted", "    " + empty));
      }
      slice.forEach((row, i) => lines.push(this.rowLine(row,
        !this.exact && start + i === this.cursor[this.pane], columns, width)));
      while (lines.length < rows - bottom) lines.push("");
      if (rows >= 16) lines.push(this.rule(columns));
      let counts = this.summary(columns);
      if (list.length > visible) {
        const range = (start + 1) + " to " + (start + slice.length) + " of " + list.length + "  ";
        if (columns - theme.width(counts) > range.length + 2) {
          counts = theme.pad(counts, columns - range.length) + theme.paint("muted", range);
        }
      }
      lines.push(counts);
      const current = this.selected();
      const source = current && (report.evidence(current) || current.reason);
      const info = current && [current.why, source].filter(Boolean).join("   ");
      lines.push("  " + (this.message || theme.paint("muted", info || "")));
      lines.push("  " + this.hints(columns - 2));
    }
    if (this.prompt !== undefined) {
      const tail = this.prompt.slice(-Math.max(1, columns - 14));
      lines = lines.slice(0, Math.max(0, rows - 2));
      lines.push("  " + (this.message || "Enter " + theme.paint("muted", "search") + "   Esc " +
        theme.paint("muted", "cancel")), "  " + theme.paint("muted", "search  ") + theme.paint("selected", tail + "_"));
    }
    const body = lines.slice(0, rows).map(line =>
      theme.SCREEN.clearLine + theme.truncate(line, columns)).join("\r\n");
    this.out.write(theme.SCREEN.home + body + theme.SCREEN.clearBelow);
  }

  move(delta) {
    const i = this.pane;
    if (this.exact && delta > 0) {
      this.exact = false;
      this.cursor[i] = 0;
    } else if (!this.cursor[i] && delta === -1 && i !== 2 &&
        (!this.filter || this.asked.status === "likely_available")) {
      this.exact = true;
    } else {
      this.cursor[i] = Math.max(0, Math.min(this.rows().length - 1, this.cursor[i] + delta));
    }
    this.dirty = true;
  }

  switchTo(index) {
    if (index === 2 && this.pane !== 2) this.previousPane = this.pane;
    this.pane = index;
    this.exact = false;
    this.clampScroll(this.page || 1);
  }

  finish(outcome = { action: "quit" }) {
    if (this.finished) return;
    this.finished = true;
    this.outcome = outcome;
    this.cancelChecks();
    this.session.abort();
    this.resolve(outcome);
  }

  async handle(key) {
    if (this.finished) return;
    this.dirty = true;
    this.message = "";
    if (key === "ctrl-c" || key === "ctrl-d") return this.finish();
    if (this.prompt !== undefined) {
      if (key === "escape") this.prompt = undefined;
      else if (key === "backspace") this.prompt = Array.from(this.prompt).slice(0, -1).join("");
      else if (key === "enter") {
        try {
          this.finish({ action: "scout", ...parseTerm(this.prompt) });
        } catch (error) {
          this.message = theme.paint("bad", error.message);
        }
      } else if (key.length === 1 && this.prompt.length < 2048) this.prompt += key;
      return;
    }
    if (key === "q") return this.finish();
    if (this.help) {
      if (["escape", "?"].includes(key)) this.help = false;
      if (key === "up") this.helpOffset--;
      if (key === "down") this.helpOffset++;
      return;
    }
    if (key === "escape") {
      // Step back one level before leaving: the filter, then Favorites.
      if (this.filter) return this.handle("f");
      if (this.pane === 2) return this.switchTo(this.previousPane);
      return this.finish();
    }
    const row = this.selected();
    switch (key) {
      case "up": return this.move(-1);
      case "down": return this.move(1);
      case "pageup": return this.move(-(this.page || 1));
      case "pagedown": return this.move(this.page || 1);
      case "home": this.exact = false; this.cursor[this.pane] = 0; return;
      case "end": this.exact = false; this.cursor[this.pane] = Math.max(0, this.rows().length - 1); return;
      case "left": return this.switchTo(Math.max(0, this.pane - 1));
      case "right": return this.switchTo(Math.min(2, this.pane + 1));
      case "tab": return this.switchTo((this.pane + 1) % 3);
      case "backtab": return this.switchTo((this.pane + 2) % 3);
      case "enter": return this.register();
      case "c": return this.copy();
      case "s": return this.rescout();
      case "a": return this.finish({ action: "all", term: this.term, wantedTld: this.wantedTld });
      case "?": this.help = true; this.helpOffset = 0; return;
      case "f": {
        const selected = PANES.map((_, i) => this.rows(i)[this.cursor[i]]);
        this.filter = !this.filter;
        this.cursor = selected.map((item, i) => Math.max(0, this.rows(i).indexOf(item)));
        this.exact = this.exact && (!this.filter || this.asked.status === "likely_available");
        return;
      }
      case "space":
        if (!row) return;
        if (this.favorites.has(row.domain)) this.favorites.delete(row.domain);
        else if (row.status === "pending") this.message = "Still checking " + row.domain;
        else this.favorites.set(row.domain, { ...row });
        this.clampScroll(this.page || 1);
        return;
      case "b":
        if (this.pane === 2) return this.switchTo(this.previousPane);
        this.previousPane = this.pane;
        return this.switchTo(2);
      case "e":
        try {
          const saved = this.pane === 2;
          const list = saved ? Array.from(this.favorites.values()) : this.results;
          const file = report.exportRows(list, saved, this.directory);
          this.message = theme.paint("ok", "Exported " + file);
        } catch (error) {
          this.message = theme.paint("bad", error.code || error.message);
        }
        return;
      case "/":
        this.cancelChecks();
        this.prompt = "";
        return;
      case "r":
        if (!row) return;
        this.cancelChecks();
        this.filter = false;
        this.cursor[this.pane] = Math.max(0, this.rows().findIndex(item => item.domain === row.domain));
        this.replace(row.domain, { status: "pending" });
        this.check([row.domain]);
        return;
    }
  }

  async register() {
    const row = this.selected();
    if (!row) return;
    if (row.status !== "likely_available") {
      this.message = row.status === "pending" ? "still checking " + row.domain :
        row.domain + " is " + row.status + ". Only likely available names can be opened.";
      return;
    }
    const url = this.registrarTemplate.replace("{domain}", encodeURIComponent(row.domain));
    const result = await openUrl(url, this.opener);
    this.message = result.ok ? theme.paint("ok", "Registrar search requested for " + row.domain) :
      theme.paint("bad", "Could not open a browser: " + result.reason);
    this.dirty = true;
  }

  async copy() {
    const row = this.selected();
    if (!row) return;
    const result = await copyText(row.domain, this.clipboard, this.session.signal);
    this.message = result.ok ? theme.paint("ok", "Copied " + row.domain) :
      theme.paint("bad", "Could not copy: " + result.reason + ". The name is " + row.domain);
    this.dirty = true;
  }

  rescout() {
    const row = this.selected();
    if (row) this.finish({ action: "scout", ...parseTerm(row.domain) });
  }

  // Preserve the word breakdown, but never carry dates, source or a registrar
  // over from a previous answer. Keep focus stable as filtered rows arrive.
  replace(domain, answer) {
    const focus = this.selected();
    const update = row => {
      const { reads, why, pattern } = row;
      for (const key of Object.keys(row)) delete row[key];
      Object.assign(row, { domain, reads, why, pattern }, answer);
    };
    for (const row of this.results) if (row.domain === domain) update(row);
    const saved = this.favorites.get(domain);
    if (saved) update(saved);
    if (focus && !this.exact) {
      const index = this.rows().indexOf(focus);
      if (index >= 0) this.cursor[this.pane] = index;
    }
    this.dirty = true;
  }

  absorb(answer) {
    if (!this.finished) this.replace(answer.domain, answer);
  }

  cancelChecks() {
    this.controller?.abort();
    for (const domain of this.checking || []) {
      this.replace(domain, { status: "unknown", reason: "check stopped" });
    }
    this.checking = new Set();
  }

  check(domains) {
    const controller = new AbortController();
    const { signal } = controller;
    this.controller = controller;
    this.checking = new Set(domains);
    const job = rdap.lookupMany(domains, {
      ...this.lookupOptions, signal,
      onResult: answer => {
        if (signal.aborted || controller !== this.controller || this.finished) return;
        this.checking.delete(answer.domain);
        this.absorb(answer);
      },
    }).catch(() => {
      if (signal.aborted) return;
      for (const domain of this.checking) this.absorb({ domain, status: "unknown", reason: "lookup failed" });
      this.checking.clear();
    });
    this.pending.add(job);
    job.finally(() => this.pending.delete(job));
  }

  start() {
    this.wasRaw = Boolean(this.input.isRaw);
    this.out.write(theme.SCREEN.enter + theme.SCREEN.hideCursor + theme.SCREEN.clear);
    if (this.input.isTTY) this.input.setRawMode(true);
    this.input.setEncoding("utf8");
    this.onEnd = () => this.finish();
    this.onResize = () => { this.dirty = true; };
    this.onData = chunk => {
      for (const key of keys.decode(chunk)) {
        if (this.finished) break;
        this.handle(key).catch(error => {
          this.message = theme.paint("bad", error.message);
          this.dirty = true;
        });
      }
    };
    this.input.on("data", this.onData);
    this.input.on("end", this.onEnd);
    this.input.on("close", this.onEnd);
    this.out.on("resize", this.onResize);
    this.input.resume();

    this.timer = setInterval(() => {
      if (this.checking?.size) {
        this.spin++;
        this.dirty = true;
      }
      if (this.dirty) {
        this.dirty = false;
        this.render();
      }
    }, FRAME_MS);
    this.render();
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    this.finish();
    clearInterval(this.timer);
    if (this.onData) {
      this.input.removeListener("data", this.onData);
      this.input.removeListener("end", this.onEnd);
      this.input.removeListener("close", this.onEnd);
      this.out.removeListener("resize", this.onResize);
    }
    if (this.input.isTTY) this.input.setRawMode(this.wasRaw);
    this.input.pause();
    this.out.write(theme.SCREEN.showCursor + theme.SCREEN.leave);
  }
}

async function run(options) {
  const view = new View(options);
  const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129, exit: 0 };
  const handlers = new Map();
  try {
    for (const [event, code] of Object.entries(signals)) {
      const stop = () => {
        if (code) process.exitCode = code;
        view.stop();
      };
      handlers.set(event, stop);
      process.once(event, stop);
    }
    view.start();
    // Interleave the two panes. The .com host is serialized, so queuing
    // every suggestion first would leave many independent registries idle.
    const queue = [view.asked.domain];
    for (let i = 0; i < Math.max(view.alternatives.length, view.tlds.length); i++) {
      if (view.tlds[i]) queue.push(view.tlds[i].domain);
      if (view.alternatives[i]) queue.push(view.alternatives[i].domain);
    }
    view.check(queue);
    return await view.exit;
  } finally {
    for (const [event, handler] of handlers) process.removeListener(event, handler);
    view.stop();
    await Promise.allSettled(view.pending);
  }
}

module.exports = { run, View, DEFAULT_REGISTRAR, describeTaken, opener, clipboard, openUrl, copyText };
