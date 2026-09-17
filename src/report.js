"use strict";

/**
 * Rendering. Three shapes of the same result object: a terminal view, a
 * Markdown view for pasting into notes, and raw JSON.
 *
 * One rule runs through all of them: available, taken and unknown are three
 * separate buckets and unknown is never folded into either of the other two.
 * A row the registry would not answer says so, with the reason, so a reader can
 * tell "nobody is holding this" apart from "nobody would tell us".
 *
 * The order of the sections is the order the questions are actually asked. Is
 * the name I want free. If not, what should I call it instead. And only then,
 * what does this term look like across every zone. The alternatives used to be
 * third, behind a thirty row TLD table, which put the answer to the second
 * question below the fold on any normal terminal.
 *
 * Colour comes from src/theme.js and turns itself off when this is not a
 * terminal, so a piped or redirected run is unchanged.
 */

const theme = require("./theme.js");

const MARK = { available: "FREE ", taken: "TAKEN", unknown: "?    " };

/** The status token, coloured on a terminal and plain everywhere else. */
function mark(status) {
  return theme.verdict(status);
}

function bucket(rows) {
  return {
    available: rows.filter((r) => r.status === "available"),
    taken: rows.filter((r) => r.status === "taken"),
    unknown: rows.filter((r) => r.status === "unknown"),
  };
}

function pad(text, width) {
  const s = String(text);
  return s.length >= width ? s : s + " ".repeat(width - s.length);
}

function describeTaken(row) {
  const bits = [];
  if (row.registered) bits.push("registered " + String(row.registered).slice(0, 10));
  if (row.registrar) bits.push("via " + row.registrar);
  if (row.expires) bits.push("expires " + String(row.expires).slice(0, 10));
  return bits.join(", ");
}

function renderText(result) {
  const out = [];
  const w = result.width || 26;
  out.push("domain-scout  " + result.term);
  out.push("=".repeat(60));
  out.push("");

  out.push(theme.paint("heading", "1. THE DOMAIN YOU ASKED FOR"));
  const asked = result.asked;
  out.push("   " + pad(asked.domain, w) + mark(asked.status) + "  " + (asked.status === "taken" ? describeTaken(asked) : asked.reason || ""));
  out.push(theme.paint("muted", "   answered by " + (asked.source || "nobody")));
  out.push("");

  if (result.suggestionRows) {
    const sg = bucket(result.suggestionRows);
    out.push(theme.paint("heading", "2. REAL WORD .COM ALTERNATIVES") + "   " +
      result.suggestionRows.length + " checked, " + sg.available.length + " free");
    out.push(theme.paint("muted", "   Every part of every name is an everyday English word. The reading"));
    out.push(theme.paint("muted", "   after each one shows which, so nothing here is invented."));
    out.push("");
    out.push("   AVAILABLE (" + sg.available.length + ")");
    if (!sg.available.length) out.push("      none");
    for (const row of sg.available) {
      out.push("      " + mark(row.status) + " " + pad(row.domain, w) + theme.paint("muted", row.reads));
    }
    out.push("");
    out.push("   TAKEN (" + sg.taken.length + ")");
    if (!sg.taken.length) out.push("      none");
    for (const row of sg.taken) {
      out.push("      " + mark(row.status) + " " + pad(row.domain, w) + theme.paint("muted", row.reads));
    }
    if (sg.unknown.length) {
      out.push("");
      out.push("   UNKNOWN (" + sg.unknown.length + ")");
      for (const row of sg.unknown) {
        out.push("      " + mark(row.status) + " " + pad(row.domain, w) + theme.paint("muted", row.reason));
      }
    }
    out.push("");
  }

  // The asked for domain already had its own section above, so showing it again
  // inside the sweep made the one row that matters look like one row of thirty.
  const sweep = result.tldRows.filter((row) => row.domain !== result.asked.domain);
  const groups = bucket(sweep);
  const heading = result.suggestionRows ? "3." : "2.";
  out.push(theme.paint("heading", heading + " EVERY OTHER TLD FOR \"" + result.term + "\"") + "   " +
    sweep.length + " checked, " + groups.available.length + " free, " +
    groups.taken.length + " taken, " + groups.unknown.length + " unknown");
  out.push("");
  out.push("   AVAILABLE (" + groups.available.length + ")");
  if (!groups.available.length) out.push("      none");
  for (const row of groups.available) out.push("      " + row.domain);
  out.push("");
  out.push("   TAKEN (" + groups.taken.length + ")");
  if (!groups.taken.length) out.push("      none");
  for (const row of groups.taken) out.push("      " + pad(row.domain, w) + describeTaken(row));
  out.push("");
  out.push("   UNKNOWN (" + groups.unknown.length + ")   RDAP would not answer, so no claim is made");
  if (!groups.unknown.length) out.push("      none");
  for (const row of groups.unknown) out.push("      " + pad(row.domain, w) + row.reason);
  out.push("");

  out.push("-".repeat(60));
  out.push("Availability comes from RDAP only. HTTP 200 from the registry means");
  out.push("registered, HTTP 404 from the registry means free, anything else is");
  out.push("reported as unknown and never guessed.");
  out.push("Endpoints: IANA bootstrap (" + result.registry.source + ", " +
    result.registry.tldCount + " TLDs) plus verified overrides.");
  out.push("Checked at " + result.checkedAt);
  return out.join("\n");
}

function renderMarkdown(result) {
  const out = [];
  out.push("# " + result.term);
  out.push("");
  out.push("Checked at " + result.checkedAt + " using RDAP.");
  out.push("");
  out.push("## The domain you asked for");
  out.push("");
  out.push("| Domain | Status | Detail |");
  out.push("| --- | --- | --- |");
  out.push("| " + result.asked.domain + " | " + result.asked.status + " | " +
    (result.asked.status === "taken" ? describeTaken(result.asked) : result.asked.reason || "") + " |");
  out.push("");
  if (result.suggestionRows) {
    out.push("## Real word .com alternatives");
    out.push("");
    out.push("| Domain | Status | Reads as | Why |");
    out.push("| --- | --- | --- | --- |");
    for (const row of result.suggestionRows) {
      out.push("| " + row.domain + " | " + row.status + " | " + row.reads + " | " +
        (row.why || "") + " |");
    }
    out.push("");
  }
  out.push("## Every TLD");
  out.push("");
  out.push("| Domain | Status | Detail |");
  out.push("| --- | --- | --- |");
  for (const row of result.tldRows) {
    out.push("| " + row.domain + " | " + row.status + " | " +
      (row.status === "taken" ? describeTaken(row) : row.reason || "") + " |");
  }
  return out.join("\n");
}

module.exports = { renderText, renderMarkdown, bucket, describeTaken, mark, MARK };
