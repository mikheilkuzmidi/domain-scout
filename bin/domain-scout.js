#!/usr/bin/env node
"use strict";

/**
 * domain-scout
 *
 * Answers one question properly: "I want earlystay.com, now what?"
 *
 *   1. Is the exact domain free right now, checked live against the registry.
 *   2. The same term across a sensible list of TLDs, free, taken and unknown
 *      all in one view.
 *   3. .com alternatives built only from real English words.
 *
 * Usage:
 *   domain-scout earlystay.com
 *   domain-scout earlystay --all --suggest 30
 *   domain-scout earlystay --tlds com,net,io --json
 *   domain-scout earlystay --audit
 */

const rdap = require("../src/rdap.js");
const tlds = require("../src/tlds.js");
const suggest = require("../src/suggest.js");
const report = require("../src/report.js");
const words = require("../src/words.js");

function parseArgs(argv) {
  const opts = {
    input: null,
    only: null,
    all: false,
    suggest: 24,
    json: false,
    markdown: false,
    audit: false,
    concurrency: 6,
    timeoutMs: 12000,
    refresh: false,
    quiet: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === "--tlds") opts.only = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--all") opts.all = true;
    else if (arg === "--suggest") opts.suggest = Number(next());
    else if (arg === "--no-suggest") opts.suggest = 0;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--markdown" || arg === "--md") opts.markdown = true;
    else if (arg === "--audit") opts.audit = true;
    else if (arg === "--concurrency") opts.concurrency = Number(next());
    else if (arg === "--timeout") opts.timeoutMs = Number(next());
    else if (arg === "--refresh") opts.refresh = true;
    else if (arg === "--quiet" || arg === "-q") opts.quiet = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else rest.push(arg);
  }
  opts.input = rest[0];
  return opts;
}

const HELP = `domain-scout  real availability and real word alternatives

  domain-scout <term or domain> [options]

  --tlds a,b,c     check exactly these TLDs instead of the default list
  --all            add the wide TLD sweep on top of the default list
  --suggest N      how many .com alternatives to check, default 24
  --no-suggest     skip the alternatives
  --audit          print the word by word proof behind every alternative
  --json           machine readable output
  --markdown       Markdown tables
  --concurrency N  parallel RDAP requests, default 6
  --timeout MS     per request timeout, default 12000
  --refresh        refetch the IANA RDAP bootstrap registry
  --quiet          no progress output

Availability is RDAP only. A TLD that publishes no reachable RDAP service is
reported as unknown, never as available.`;

/** Accepts "earlystay", "earlystay.com" or "https://earlystay.com/". */
function parseTerm(input) {
  let text = String(input || "").trim().toLowerCase();
  text = text.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const dot = text.indexOf(".");
  if (dot === -1) return { term: text, wantedTld: "com" };
  return { term: text.slice(0, dot), wantedTld: text.slice(dot + 1) };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    console.log(HELP);
    process.exit(opts.input ? 0 : 1);
  }

  const { term, wantedTld } = parseTerm(opts.input);
  if (!/^[a-z0-9-]+$/.test(term)) {
    console.error("The term must be letters, digits or hyphens. Got: " + term);
    process.exit(1);
  }

  const log = (msg) => {
    if (!opts.quiet && !opts.json) process.stderr.write(msg + "\n");
  };

  log("Loading the IANA RDAP bootstrap registry ...");
  const registry = await rdap.loadRegistry({ refresh: opts.refresh });
  if (registry.source === "unavailable") {
    log("Warning: the bootstrap registry is unreachable. Most TLDs will read as unknown.");
  }

  const tldList = tlds.resolveTlds(term, { only: opts.only, all: opts.all });
  if (!tldList.includes(wantedTld)) tldList.unshift(wantedTld);

  const lookupOpts = {
    registry,
    concurrency: opts.concurrency,
    timeoutMs: opts.timeoutMs,
  };

  log("Checking " + tldList.length + " TLDs for " + term + " over RDAP ...");
  const tldRows = await rdap.lookupMany(tldList.map((t) => term + "." + t), lookupOpts);

  const asked = tldRows.find((r) => r.domain === term + "." + wantedTld);

  let suggestionRows = null;
  let candidates = [];
  if (opts.suggest > 0) {
    candidates = suggest.suggest(term, { limit: opts.suggest });
    log("Checking " + candidates.length + " real word .com alternatives over RDAP ...");
    const rows = await rdap.lookupMany(candidates.map((c) => c.label + ".com"), lookupOpts);
    const readsBy = new Map(candidates.map((c) => [c.label + ".com", c]));
    suggestionRows = rows.map((row) => ({
      ...row,
      reads: readsBy.get(row.domain).reads,
      pattern: readsBy.get(row.domain).pattern,
      parts: readsBy.get(row.domain).parts,
    }));
    // Free names first, then the original ranking inside each bucket.
    const order = { available: 0, taken: 1, unknown: 2 };
    suggestionRows.sort((a, b) => order[a.status] - order[b.status]);
  }

  const result = {
    term,
    wantedTld,
    asked,
    tldRows,
    suggestionRows,
    registry: {
      source: registry.source,
      publication: registry.publication,
      tldCount: registry.tldCount,
    },
    checkedAt: new Date().toISOString(),
  };

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (opts.markdown) {
    console.log(report.renderMarkdown(result));
  } else {
    console.log(report.renderText(result));
  }

  if (opts.audit) {
    console.log("");
    console.log("AUDIT: every alternative, word by word");
    console.log("Each part below was looked up in data/words-common.txt, the");
    console.log("everyday English list of " + words.commonWords().length + " words.");
    console.log("");
    for (const candidate of candidates) {
      const checks = candidate.parts.map((p) => {
        if (p.kind === "term") return "[term " + p.text + "]";
        return p.text + "=" + (words.isCommonWord(p.text) ? "real word, rank " + words.commonRank(p.text) : "REJECTED");
      });
      console.log("  " + candidate.label.padEnd(24) + checks.join("  "));
    }
  }
}

main().catch((err) => {
  console.error("domain-scout failed: " + err.message);
  process.exit(1);
});
