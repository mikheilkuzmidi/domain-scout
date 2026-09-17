#!/usr/bin/env node
"use strict";

/**
 * domain-scout
 *
 * Answers one question properly: "I want earlystay.com, now what?"
 *
 *   1. Is the exact domain free right now, checked live against the registry.
 *   2. .com alternatives built only from real English words.
 *   3. The same term across a sensible list of TLDs, free, taken and unknown
 *      all in one view.
 *
 * On a terminal it opens the interactive view, where the answers stream in as
 * the registries reply and enter takes you to a registrar. Everywhere else, and
 * with any of --json, --markdown, --audit or --no-tui, it prints the report and
 * exits, which is what a pipe, a script or a CI log wants.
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
const tui = require("../src/tui.js");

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
    noTui: false,
    registrar: tui.DEFAULT_REGISTRAR,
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
    else if (arg === "--no-tui" || arg === "--plain") opts.noTui = true;
    else if (arg === "--registrar") opts.registrar = next();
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
  --no-tui         print the report instead of opening the interactive view
  --registrar URL  where enter sends you, with {domain} for the name

In the interactive view:
  up and down      move
  left and right   switch between the alternatives and the TLD sweep
  enter            open a registrar search for the highlighted name
  c                copy it
  s                scout the highlighted name as a fresh term
  a                add the wide TLD sweep
  q                quit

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

/**
 * Everything a run needs, decided before any request goes out: which zones to
 * sweep, which alternatives to try, and the shared RDAP options. Shared by the
 * printed report and the interactive view so the two cannot drift apart.
 */
function plan(term, wantedTld, opts, registry) {
  const tldList = tlds.resolveTlds(term, { only: opts.only, all: opts.all });
  if (!tldList.includes(wantedTld)) tldList.unshift(wantedTld);
  return {
    tldList,
    candidates: opts.suggest > 0 ? suggest.suggest(term, { limit: opts.suggest }) : [],
    lookupOpts: {
      registry,
      concurrency: opts.concurrency,
      timeoutMs: opts.timeoutMs,
    },
  };
}

function printAudit(candidates) {
  console.log("");
  console.log("AUDIT: every alternative, word by word");
  console.log("Each part below was looked up in data/words-common.txt, the");
  console.log("everyday English list of " + words.commonWords().length + " words.");
  console.log("A name that swapped the head noun also shows where the new word");
  console.log("came from in data/related.json.");
  console.log("");
  for (const candidate of candidates) {
    const checks = candidate.parts.map((p) => {
      if (p.kind === "term") return "[term " + p.text + "]";
      return (
        p.text +
        "=" +
        (words.isCommonWord(p.text)
          ? "real word, rank " + words.commonRank(p.text)
          : "REJECTED")
      );
    });
    const why = candidate.why ? "   " + candidate.why : "";
    console.log("  " + candidate.label.padEnd(24) + checks.join("  ") + why);
  }
}

/** The non interactive path: sweep everything, then print it once. */
async function printReport(term, wantedTld, opts, registry, log) {
  const { tldList, candidates, lookupOpts } = plan(term, wantedTld, opts, registry);

  log("Checking " + tldList.length + " TLDs for " + term + " over RDAP ...");
  const tldRows = await rdap.lookupMany(tldList.map((t) => term + "." + t), lookupOpts);
  const asked = tldRows.find((r) => r.domain === term + "." + wantedTld);

  let suggestionRows = null;
  if (candidates.length) {
    log("Checking " + candidates.length + " real word .com alternatives over RDAP ...");
    const rows = await rdap.lookupMany(candidates.map((c) => c.label + ".com"), lookupOpts);
    const by = new Map(candidates.map((c) => [c.label + ".com", c]));
    suggestionRows = rows.map((row) => ({
      ...row,
      reads: by.get(row.domain).reads,
      pattern: by.get(row.domain).pattern,
      parts: by.get(row.domain).parts,
      why: by.get(row.domain).why,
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

  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else if (opts.markdown) console.log(report.renderMarkdown(result));
  else console.log(report.renderText(result));

  if (opts.audit) printAudit(candidates);
}

/**
 * True when it is safe and useful to take over the screen. Both ends have to be
 * a terminal: stdout alone is not enough, because there would be nowhere to
 * read keys from. Every output format that someone might pipe opts out, and
 * --audit is a printed proof rather than something to scroll.
 */
function wantsInteractive(opts) {
  if (opts.noTui || opts.json || opts.markdown || opts.audit) return false;
  return Boolean(process.stdout.isTTY && process.stdin.isTTY);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help || !opts.input) {
    console.log(HELP);
    process.exit(opts.input ? 0 : 1);
  }

  let { term, wantedTld } = parseTerm(opts.input);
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

  if (!wantsInteractive(opts)) {
    await printReport(term, wantedTld, opts, registry, log);
    return;
  }

  // The interactive view can hand back a new search: "s" on a highlighted name
  // scouts it as a fresh term, and "a" re-runs the current one with the wide
  // TLD sweep. Both come back here rather than recursing, so the registry is
  // loaded once no matter how long the session lasts.
  for (;;) {
    const { tldList, candidates, lookupOpts } = plan(term, wantedTld, opts, registry);
    const outcome = await tui.run({
      term,
      wantedTld,
      tldList,
      candidates,
      lookupOptions: lookupOpts,
      registrar: opts.registrar,
    });
    if (outcome.action === "scout") {
      term = outcome.term;
      wantedTld = outcome.wantedTld || "com";
      continue;
    }
    if (outcome.action === "all") {
      opts.all = true;
      continue;
    }
    return;
  }
}

main().catch((err) => {
  console.error("domain-scout failed: " + err.message);
  process.exit(1);
});
