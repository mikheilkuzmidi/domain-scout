"use strict";

/**
 * Rendering. Three shapes of the same result object: a terminal view, a
 * Markdown view for pasting into notes, and raw JSON.
 *
 * One rule runs through all of them: available, taken and unknown are three
 * separate buckets and unknown is never folded into either of the other two.
 * A row the registry would not answer says so, with the reason, so a reader can
 * tell "nobody is holding this" apart from "nobody would tell us".
 */

const MARK = { available: "FREE ", taken: "TAKEN", unknown: "?    " };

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

  out.push("1. THE DOMAIN YOU ASKED FOR");
  const asked = result.asked;
  out.push("   " + pad(asked.domain, w) + MARK[asked.status] + "  " + (asked.status === "taken" ? describeTaken(asked) : asked.reason || ""));
  out.push("   answered by " + (asked.source || "nobody"));
  out.push("");

  const groups = bucket(result.tldRows);
  out.push("2. EVERY TLD FOR \"" + result.term + "\"   " + result.tldRows.length + " checked, " +
    groups.available.length + " free, " + groups.taken.length + " taken, " + groups.unknown.length + " unknown");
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

  if (result.suggestionRows) {
    const sg = bucket(result.suggestionRows);
    out.push("3. REAL WORD .COM ALTERNATIVES   " + result.suggestionRows.length + " checked, " +
      sg.available.length + " free");
    out.push("   Each one is the term plus an everyday English word. The breakdown");
    out.push("   after each name is the reading, so nothing here is invented.");
    out.push("");
    out.push("   AVAILABLE (" + sg.available.length + ")");
    if (!sg.available.length) out.push("      none");
    for (const row of sg.available) out.push("      " + pad(row.domain, w) + row.reads);
    out.push("");
    out.push("   TAKEN (" + sg.taken.length + ")");
    for (const row of sg.taken) out.push("      " + pad(row.domain, w) + row.reads);
    if (sg.unknown.length) {
      out.push("");
      out.push("   UNKNOWN (" + sg.unknown.length + ")");
      for (const row of sg.unknown) out.push("      " + pad(row.domain, w) + row.reason);
    }
    out.push("");
  }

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
  out.push("## Every TLD");
  out.push("");
  out.push("| Domain | Status | Detail |");
  out.push("| --- | --- | --- |");
  for (const row of result.tldRows) {
    out.push("| " + row.domain + " | " + row.status + " | " +
      (row.status === "taken" ? describeTaken(row) : row.reason || "") + " |");
  }
  if (result.suggestionRows) {
    out.push("");
    out.push("## Real word .com alternatives");
    out.push("");
    out.push("| Domain | Status | Reads as |");
    out.push("| --- | --- | --- |");
    for (const row of result.suggestionRows) {
      out.push("| " + row.domain + " | " + row.status + " | " + row.reads + " |");
    }
  }
  return out.join("\n");
}

module.exports = { renderText, renderMarkdown, bucket, describeTaken };
