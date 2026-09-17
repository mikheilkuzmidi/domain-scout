"use strict";

/**
 * The interactive view.
 *
 * Three things it does that the printed report cannot.
 *
 * It answers the first question first and loudly. The domain you typed, free or
 * taken, in green or yellow, before anything else is on screen. That reading is
 * the reason anyone runs this tool, and in the printed report it was one line of
 * grey text above a thirty row table.
 *
 * It streams. rdap.lookupMany has always accepted an onResult callback and
 * nothing ever passed one, so a sweep of thirty TLDs and twenty four
 * alternatives showed a blank screen for its whole duration and then printed
 * everything at once. Here every row is on screen from the start, marked as
 * being checked, and each one resolves in place.
 *
 * And it lets you act on an answer. A free domain is only useful if you can go
 * and register it, which is what enter does.
 *
 * Deliberately no dependencies, like the rest of the tool. Raw mode, a handful
 * of escape sequences from src/theme.js, and a redraw. Also deliberately no
 * characters outside ASCII: rules are dashes and the spinner is a rotating
 * slash, because box drawing and block elements are exactly the glyphs a
 * subsetted monospace font tends not to carry.
 */

const { spawn } = require("child_process");
const theme = require("./theme.js");
const keys = require("./keys.js");
const rdap = require("./rdap.js");

const MIN_WIDE = 60;
// A growing ellipsis rather than a rotating slash. A slash or a pipe sitting in
// the verdict column reads as a stray character in a still frame, where an
// ellipsis reads as "not answered yet" even when nothing is moving.
const SPINNER = [".", "..", "...", ".."];
const FRAME_MS = 110;

const DEFAULT_REGISTRAR =
  "https://www.namecheap.com/domains/registration/results/?domain={domain}";

const PANES = [
  { id: "alternatives", title: "Alternatives" },
  { id: "tlds", title: "All TLDs" },
];

/**
 * One row on screen. Starts as pending and is filled in by onResult, which is
 * why the whole list can be drawn before a single answer has come back.
 */
function pendingRow(domain, extra = {}) {
  return { domain, status: "pending", ...extra };
}

function describeTaken(row) {
  const bits = [];
  if (row.registered) bits.push("registered " + String(row.registered).slice(0, 10));
  if (row.registrar) bits.push("via " + row.registrar);
  if (row.expires) bits.push("expires " + String(row.expires).slice(0, 10));
  return bits.join(", ");
}

/** The opener for this platform, or null when there is nothing to open with. */
function opener() {
  if (process.platform === "darwin") return { command: "open", args: [] };
  if (process.platform === "win32") return { command: "cmd", args: ["/c", "start", ""] };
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
    let settled = false;
    child.on("error", (error) => {
      settled = true;
      resolve({ ok: false, reason: missing(tool, error) });
    });
    child.unref();
    setTimeout(() => {
      if (!settled) resolve({ ok: true });
    }, 80);
  });
}

/** Put text on the clipboard, waiting for the helper so failure is reportable. */
function copyText(text, tool = clipboard()) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(tool.command, tool.args, { stdio: ["pipe", "ignore", "ignore"] });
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

class View {
  constructor(options) {
    this.term = options.term;
    this.wantedTld = options.wantedTld;
    this.registrarTemplate = options.registrar || DEFAULT_REGISTRAR;
    this.out = options.stdout || process.stdout;
    this.input = options.stdin || process.stdin;

    this.asked = pendingRow(options.term + "." + options.wantedTld);
    this.alternatives = options.candidates.map((candidate) =>
      pendingRow(candidate.label + ".com", {
        reads: candidate.reads,
        why: candidate.why,
        pattern: candidate.pattern,
      })
    );
    // The asked for domain has its own block at the top of the screen, so it is
    // kept out of the sweep. Left in, the one row that matters looked like one
    // row of thirty, which is the problem this whole view exists to fix.
    this.tlds = options.tldList
      .filter((tld) => tld !== options.wantedTld)
      .map((tld) => pendingRow(options.term + "." + tld));

    // Measured once: every row is known before a single answer comes back, so
    // the columns never shift as the list fills in.
    this.nameWidth = [this.asked, ...this.alternatives, ...this.tlds].reduce(
      (widest, row) => Math.max(widest, row.domain.length),
      0
    );

    this.pane = 0;
    this.cursor = [0, 0];
    this.scroll = [0, 0];
    this.message = "";
    this.spin = 0;
    this.dirty = true;
    this.outcome = { action: "quit" };
    this.finished = false;
    this.done = { alternatives: false, tlds: false };
  }

  rows(paneIndex) {
    return paneIndex === 0 ? this.alternatives : this.tlds;
  }

  /** Counts for the pane titles: answered so far out of how many. */
  progress(paneIndex) {
    const rows = this.rows(paneIndex);
    const answered = rows.filter((r) => r.status !== "pending").length;
    const free = rows.filter((r) => r.status === "available").length;
    return { answered, total: rows.length, free };
  }

  size() {
    const columns = this.out.columns || 100;
    const rows = this.out.rows || 30;
    return { columns: Math.max(30, columns), rows: Math.max(12, rows), wide: columns >= MIN_WIDE };
  }

  // ---------------------------------------------------------------------
  // Drawing
  // ---------------------------------------------------------------------

  header(columns) {
    const left =
      theme.paint("heading", "domain-scout") +
      theme.paint("muted", " / ") +
      this.term +
      theme.paint("muted", "." + this.wantedTld);
    const alt = this.progress(0);
    const tld = this.progress(1);
    const right = theme.paint(
      "muted",
      tld.answered + "/" + tld.total + " TLDs   " + alt.answered + "/" + alt.total + " names"
    );
    const gap = columns - theme.width(left) - theme.width(right);
    return gap > 1 ? left + " ".repeat(gap) + right : theme.truncate(left, columns);
  }

  verdictLines(columns) {
    const row = this.asked;
    const lines = [];
    if (row.status === "pending") {
      lines.push("  " + theme.pad(row.domain, 24) + theme.paint("muted", this.spinner() + " checking"));
      lines.push(theme.paint("muted", "  asking the registry"));
      return lines;
    }
    const detail =
      row.status === "taken" ? describeTaken(row) : row.status === "unknown" ? row.reason || "" : "";
    const name = theme.pad(theme.paint("heading", row.domain), this.nameWidth + 2);
    lines.push(
      theme.truncate("  " + name + theme.verdict(row.status) + "  " + detail, columns)
    );
    const provenance =
      row.status === "unknown"
        ? "no claim is made: the registry would not answer"
        : "answered by " + (row.source || "nobody");
    lines.push(theme.paint("muted", theme.truncate("  " + provenance, columns)));
    return lines;
  }

  tabs(columns) {
    const parts = PANES.map((pane, index) => {
      const counts = this.progress(index);
      const label = pane.title + " " + counts.total;
      if (index === this.pane) return theme.paint("selected", "[ " + label + " ]");
      return theme.paint("muted", "  " + label + "  ");
    });
    return theme.truncate("  " + parts.join("   "), columns);
  }

  spinner() {
    return SPINNER[this.spin % SPINNER.length];
  }

  /**
   * One list row, selected or not.
   *
   * The name column is as wide as the longest name actually on screen, plus a
   * space, rather than a guessed fraction of the terminal. Guessing gave
   * "earlystayhotels.comFREE" at fifty eight columns, because a nineteen
   * character name does not fit an eighteen character column and padding to a
   * width shorter than the string is a no-op.
   */
  rowLine(row, selected, columns) {
    const nameWidth = Math.min(this.nameWidth + 1, Math.max(12, columns - 22));
    const marker = selected ? theme.paint("accent", ">") : " ";
    const name = selected ? theme.paint("selected", row.domain) : row.domain;
    let status;
    if (row.status === "pending") {
      // Padded to the width of the widest verdict word, so a growing ellipsis
      // cannot shift the detail column left and right as it animates.
      status = theme.paint("muted", theme.pad(this.spinner(), 5));
    } else {
      status = theme.verdict(row.status);
    }
    let detail = "";
    if (row.status === "taken") detail = describeTaken(row);
    else if (row.status === "unknown") detail = row.reason || "";
    else if (row.why) detail = row.why;
    else if (row.reads) detail = row.reads;
    const head = " " + marker + " " + theme.pad(name, nameWidth) + status + "  ";
    return theme.truncate(head + theme.paint("muted", detail), columns);
  }

  render() {
    const { columns, rows } = this.size();
    const lines = [];
    lines.push(this.header(columns));
    lines.push("");
    for (const line of this.verdictLines(columns)) lines.push(line);
    lines.push("");
    lines.push(this.tabs(columns));
    lines.push(theme.paint("rule", "  " + "-".repeat(Math.max(10, columns - 4))));

    // Everything above and below the list is fixed height, so the list gets
    // what is left. Two lines are reserved at the bottom for the rule and the
    // key hints, and one for the message line.
    const chrome = lines.length + 3;
    const visible = Math.max(3, rows - chrome);
    const list = this.rows(this.pane);
    this.clampScroll(visible);
    const start = this.scroll[this.pane];
    const slice = list.slice(start, start + visible);
    slice.forEach((row, offset) => {
      lines.push(this.rowLine(row, start + offset === this.cursor[this.pane], columns));
    });
    for (let i = slice.length; i < visible; i += 1) lines.push("");

    if (list.length > visible) {
      const shown = start + slice.length;
      lines.push(
        theme.paint("muted", "  " + (start + 1) + " to " + shown + " of " + list.length)
      );
    } else {
      lines.push("");
    }
    lines.push(theme.paint("rule", "  " + "-".repeat(Math.max(10, columns - 4))));
    lines.push(this.hints(columns));

    const body = lines
      .slice(0, rows)
      .map((line) => theme.SCREEN.clearLine + line)
      .join("\r\n");
    this.out.write(theme.SCREEN.home + body + theme.SCREEN.clearBelow);
  }

  /**
   * The longest hint line that fits. Truncating the longest one instead used to
   * leave "a all TLDs   q quit" sliced off at eighty columns, which hides the
   * only key that gets you out.
   */
  hints(columns) {
    if (this.message) return theme.truncate("  " + this.message, columns);
    const options = [
      "up/down move   left/right pane   enter register   c copy   s scout   a all TLDs   q quit",
      "up/down  left/right pane  enter register  c copy  s scout  a all  q quit",
      "up/down  tab pane  enter register  c copy  q quit",
      "up/down  enter  c  q",
    ];
    const fits = options.find((line) => line.length + 2 <= columns);
    return theme.paint("muted", theme.truncate("  " + (fits || options[options.length - 1]), columns));
  }

  clampScroll(visible) {
    const list = this.rows(this.pane);
    if (this.cursor[this.pane] >= list.length) this.cursor[this.pane] = Math.max(0, list.length - 1);
    const cursor = this.cursor[this.pane];
    let start = this.scroll[this.pane];
    if (cursor < start) start = cursor;
    if (cursor >= start + visible) start = cursor - visible + 1;
    this.scroll[this.pane] = Math.max(0, Math.min(start, Math.max(0, list.length - visible)));
  }

  // ---------------------------------------------------------------------
  // Input
  // ---------------------------------------------------------------------

  selected() {
    const list = this.rows(this.pane);
    return list[this.cursor[this.pane]] || null;
  }

  move(delta) {
    const list = this.rows(this.pane);
    if (!list.length) return;
    const next = this.cursor[this.pane] + delta;
    this.cursor[this.pane] = Math.max(0, Math.min(list.length - 1, next));
    this.dirty = true;
  }

  async handle(key) {
    const { rows } = this.size();
    const page = Math.max(1, rows - 12);
    this.message = "";
    switch (key) {
      case "up":
        this.move(-1);
        return;
      case "down":
        this.move(1);
        return;
      case "pageup":
        this.move(-page);
        return;
      case "pagedown":
        this.move(page);
        return;
      case "home":
        this.cursor[this.pane] = 0;
        this.dirty = true;
        return;
      case "end":
        this.cursor[this.pane] = Math.max(0, this.rows(this.pane).length - 1);
        this.dirty = true;
        return;
      case "left":
        this.pane = 0;
        this.dirty = true;
        return;
      case "right":
        this.pane = 1;
        this.dirty = true;
        return;
      case "tab":
        this.pane = this.pane === 0 ? 1 : 0;
        this.dirty = true;
        return;
      case "enter":
        await this.register();
        return;
      case "c":
        await this.copy();
        return;
      case "s":
        this.rescout();
        return;
      case "a":
        this.outcome = { action: "all", term: this.term, wantedTld: this.wantedTld };
        this.finished = true;
        return;
      case "q":
      case "escape":
      case "ctrl-c":
      case "ctrl-d":
        this.outcome = { action: "quit" };
        this.finished = true;
        return;
      default:
        return;
    }
  }

  async register() {
    const row = this.selected();
    if (!row) return;
    if (row.status === "pending") {
      this.message = theme.paint("muted", "still checking " + row.domain);
      this.dirty = true;
      return;
    }
    if (row.status === "taken") {
      // Refusing rather than opening a registrar that will only say the same
      // thing. The reason is already on the row.
      this.message = theme.paint("warn", row.domain + " is taken, so there is nothing to register");
      this.dirty = true;
      return;
    }
    const url = this.registrarTemplate.replace("{domain}", encodeURIComponent(row.domain));
    const opened = await openUrl(url, this.opener || opener());
    this.message = opened.ok
      ? theme.paint("ok", "opened a registrar search for " + row.domain)
      : theme.paint("bad", "could not open a browser: " + opened.reason);
    this.dirty = true;
  }

  async copy() {
    const row = this.selected();
    if (!row) return;
    const result = await copyText(row.domain, this.clipboard || clipboard());
    this.message = result.ok
      ? theme.paint("ok", "copied " + row.domain)
      : theme.paint("bad", "could not copy: " + result.reason + ". The name is " + row.domain);
    this.dirty = true;
  }

  rescout() {
    const row = this.selected();
    if (!row) return;
    const parts = row.domain.split(".");
    this.outcome = { action: "scout", term: parts[0], wantedTld: parts.slice(1).join(".") };
    this.finished = true;
  }

  // ---------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------

  start() {
    this.out.write(theme.SCREEN.enter + theme.SCREEN.hideCursor + theme.SCREEN.clear);
    if (this.input.isTTY) this.input.setRawMode(true);
    this.input.resume();
    this.input.setEncoding("utf8");

    this.onData = (chunk) => {
      for (const key of keys.decode(chunk)) {
        this.queue = this.queue || Promise.resolve();
        this.queue = this.queue.then(() => this.handle(key));
      }
    };
    this.onResize = () => {
      this.dirty = true;
    };
    this.input.on("data", this.onData);
    this.out.on("resize", this.onResize);

    this.timer = setInterval(() => {
      const pending =
        this.asked.status === "pending" ||
        this.alternatives.some((r) => r.status === "pending") ||
        this.tlds.some((r) => r.status === "pending");
      if (pending) {
        this.spin += 1;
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
    if (this.timer) clearInterval(this.timer);
    if (this.onData) this.input.removeListener("data", this.onData);
    if (this.onResize) this.out.removeListener("resize", this.onResize);
    if (this.input.isTTY) this.input.setRawMode(false);
    this.input.pause();
    this.out.write(theme.SCREEN.showCursor + theme.SCREEN.leave);
  }

  /** Fill a row in place, wherever it lives. */
  absorb(answer) {
    if (answer.domain === this.asked.domain) Object.assign(this.asked, answer);
    for (const list of [this.alternatives, this.tlds]) {
      for (const row of list) {
        if (row.domain === answer.domain) Object.assign(row, answer);
      }
    }
    this.dirty = true;
  }

  /** Resolves when the user asks to leave, or when a signal tears us down. */
  waitForExit() {
    return new Promise((resolve) => {
      const poll = setInterval(() => {
        if (this.finished) {
          clearInterval(poll);
          resolve(this.outcome);
        }
      }, 40);
    });
  }
}

/**
 * Run the interactive view to completion.
 *
 * The RDAP sweep and the interface share a process, so the sweep is started and
 * deliberately not awaited: the interface is live while the answers are still
 * arriving, and a user who has seen enough can leave in the middle of it. An
 * abandoned sweep is only some in flight HTTPS requests, which the process exit
 * discards.
 */
async function run(options) {
  const view = new View(options);
  const restore = () => view.stop();
  process.once("SIGINT", () => {
    restore();
    process.exit(130);
  });
  process.once("SIGTERM", () => {
    restore();
    process.exit(143);
  });

  view.start();

  // The asked for domain leads the queue so the headline verdict lands first,
  // and it has to be named here explicitly: it is deliberately absent from the
  // TLD rows, which is where the rest of the queue comes from.
  const queue = [view.asked.domain]
    .concat(view.tlds.map((r) => r.domain))
    .concat(view.alternatives.map((r) => r.domain));
  const sweep = rdap
    .lookupMany(queue, {
      ...options.lookupOptions,
      onResult: (answer) => view.absorb(answer),
    })
    .catch(() => []);

  const outcome = await view.waitForExit();
  view.stop();
  void sweep;
  return outcome;
}

module.exports = {
  run,
  View,
  DEFAULT_REGISTRAR,
  describeTaken,
  opener,
  clipboard,
  openUrl,
  copyText,
};
