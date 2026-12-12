"use strict";

const fs = require("node:fs");
const path = require("node:path");
const theme = require("./theme.js");
const words = require("./words.js");

const MARK = theme.VERDICT_WORD;
const statuses = Object.keys(MARK);
const disclaimer = "A missing registry record does not guarantee purchase. Confirm with a registrar.";

function bucket(rows) {
  return Object.fromEntries(statuses.map(s => [s, rows.filter(row => row.status === s)]));
}

function summary(rows) {
  const groups = bucket(rows);
  return Object.fromEntries(statuses.map(s => [s, groups[s].length]));
}

function describeTaken(row) {
  const bits = [];
  if (row.registered) bits.push("registered " + row.registered.slice(0, 10));
  if (row.registrar) bits.push("via " + row.registrar);
  if (row.expires) bits.push("expires " + row.expires.slice(0, 10));
  return bits.join(", ");
}

function detail(row) {
  const info = row.status === "taken" && describeTaken(row);
  return info || row.reason || "";
}

function evidence(row) {
  const label = { iana: "IANA", cache: "IANA cache", override: "Local override" }[row.authority];
  return [label || row.authority, row.httpStatus && "HTTP " + row.httpStatus, row.source].filter(Boolean).join(" ");
}

function audit(candidates) {
  return candidates.map(({ label, parts, why, pattern, relation, relatedTo, topic, score }) => ({
    domain: label + ".com", pattern, why, relation, relatedTo, topic, score,
    parts: parts.map(part => part.kind === "term" ? part : { ...part, rank: words.commonRank(part.text) }),
  }));
}

function sections(result) {
  const sections = [["The domain you asked for", [result.asked]]];
  if (result.suggestionRows?.length) sections.push([".com alternatives", result.suggestionRows]);
  const others = result.tldRows.filter(row => row.domain !== result.asked.domain);
  if (others.length) sections.push(["Other extensions", others]);
  return sections;
}

function totals(rows) {
  return Object.entries(summary(rows)).map(([key, count]) => count + " " + MARK[key].toLowerCase()).join("   ");
}

function proof(item) {
  return item.parts.map(part => part.kind === "term" ? part.text + " (input)" :
    part.text + " (rank " + part.rank + ")").join(" + ") + " / " + item.pattern + " / " + item.why;
}

function renderText(result) {
  const out = ["domain-scout / " + result.asked.domain, ""];
  for (const [title, rows] of sections(result)) {
    out.push(theme.paint("heading", title.toUpperCase()));
    const width = Math.max(...rows.map(row => row.domain.length)) + 2;
    for (const row of rows) {
      out.push("  " + row.domain.padEnd(width) + theme.verdict(row.status) + "  " + detail(row));
      if (row.reads) out.push("    " + row.reads + " / " + row.why);
      if (row.source) out.push(theme.paint("muted", "    " + evidence(row)));
    }
    out.push("");
  }
  out.push(totals([...result.tldRows, ...(result.suggestionRows || [])]), disclaimer, "Checked at " + result.checkedAt);
  if (result.audit) {
    out.push("", "WORD AUDIT");
    for (const item of result.audit) out.push(item.domain + "  " + proof(item));
  }
  return out.join("\n");
}

function cell(text) {
  return String(text ?? "").replace(/[\r\n]+/g, " ").replace(/&/g, "&amp;")
    .replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/[\\|\x60*_[(]/g, "\\$&");
}

function table(rows) {
  const lines = ["| Domain | Status | Detail | Reading | Why | Source |", "| --- | --- | --- | --- | --- | --- |"];
  for (const row of rows) {
    const cells = [row.domain, MARK[row.status], detail(row), row.reads, row.why, evidence(row)];
    lines.push("| " + cells.map(cell).join(" | ") + " |");
  }
  return lines.join("\n");
}

function renderMarkdown(result) {
  const out = ["# " + result.asked.domain, "Checked at " + result.checkedAt, disclaimer];
  for (const [title, rows] of sections(result)) out.push("## " + title, table(rows));
  out.push(totals([...result.tldRows, ...(result.suggestionRows || [])]));
  if (result.audit) {
    out.push("## Word audit");
    for (const item of result.audit) out.push("- " + item.domain + " " + cell(proof(item)));
  }
  return out.join("\n\n");
}

function exportRows(rows, favorites, directory = process.cwd()) {
  const completed = rows.filter(row => MARK[row.status]);
  if (!completed.length) throw new Error("No completed results to export");
  const stamp = new Date().toISOString();
  const stem = "domain-scout-" + stamp.slice(0, 10);
  const content = ["# " + (favorites ? "Favorites" : "Domain results"), "Exported at " + stamp,
    disclaimer, totals(completed), table(completed)].join("\n\n") + "\n";
  for (let i = 0; i < 1000; i++) {
    const file = stem + (i ? "-" + i : "") + ".md";
    try {
      fs.writeFileSync(path.join(directory, file), content, { flag: "wx", mode: 0o600 });
      return file;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  throw new Error("No unused export filename");
}

module.exports = {
  renderText, renderMarkdown, exportRows, audit, bucket, summary, describeTaken,
  mark: theme.verdict, MARK, disclaimer, detail, evidence,
};
