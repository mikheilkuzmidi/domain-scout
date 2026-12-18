#!/usr/bin/env node
"use strict";

const rdap = require("../src/rdap.js");
const tlds = require("../src/tlds.js");
const suggest = require("../src/suggest.js");
const report = require("../src/report.js");
const { parseTerm, parseSuffix, suffixOf } = require("../src/domain.js");
const tui = require("../src/tui.js");

function parseArgs(argv) {
  const opts = {
    input: null, only: null, all: false, suggest: 24, concurrency: 6, timeoutMs: 12000,
    registrar: tui.DEFAULT_REGISTRAR,
  };
  const seen = new Set();
  const aliases = { "-q": "--quiet", "-h": "--help", "-v": "--version", "--md": "--markdown", "--plain": "--no-tui" };
  for (let i = 0; i < argv.length; i++) {
    const arg = Object.hasOwn(aliases, argv[i]) ? aliases[argv[i]] : argv[i];
    const next = () => {
      const value = argv[++i];
      if (!value || value.startsWith("-")) throw new Error("Missing value for " + arg);
      return value;
    };
    const number = (min, max) => {
      const value = next();
      if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max) {
        throw new Error(arg + " expects an integer from " + min + " to " + max);
      }
      return Number(value);
    };
    if (seen.has(arg)) throw new Error("Repeated option " + arg);
    if (arg.startsWith("-")) seen.add(arg);
    switch (arg) {
      case "--tlds":
        opts.only = [...new Set(next().split(",").map(parseSuffix))];
        if (opts.only.length > 100) throw new Error("Use at most 100 extensions");
        break;
      case "--all": opts.all = true; break;
      case "--suggest": opts.suggest = number(0, 50); break;
      case "--no-suggest": opts.suggest = 0; break;
      case "--json": opts.json = true; break;
      case "--markdown": opts.markdown = true; break;
      case "--audit": opts.audit = true; break;
      case "--concurrency": opts.concurrency = number(1, 8); break;
      case "--timeout": opts.timeoutMs = number(1, 60000); break;
      case "--refresh": opts.refresh = true; break;
      case "--quiet": opts.quiet = true; break;
      case "--no-tui": opts.noTui = true; break;
      case "--registrar": {
        const value = next();
        const url = new URL(value);
        const placeholder = url.search.includes("{domain}") || url.pathname.includes("%7Bdomain%7D");
        if (url.protocol !== "https:" || url.username || url.password || /\s/.test(value) ||
            value.split("{domain}").length !== 2 || !placeholder) {
          throw new Error("Use an HTTPS registrar URL with one {domain} in the path or query");
        }
        opts.registrar = value;
        break;
      }
      case "--help": opts.help = true; break;
      case "--version": opts.version = true; break;
      default:
        if (arg.startsWith("-")) throw new Error("Unknown option " + arg);
        if (opts.input !== null) throw new Error("Use one term, domain or URL");
        opts.input = arg;
    }
  }
  for (const [a, b] of [["--all", "--tlds"], ["--suggest", "--no-suggest"], ["--json", "--markdown"]]) {
    if (seen.has(a) && seen.has(b)) throw new Error("Choose either " + a + " or " + b);
  }
  return opts;
}

const HELP = `domain-scout <term, domain or HTTP(S) URL> [options]

  --tlds a,b,c     use these public suffixes plus the requested domain
  --all            check a wider curated list of extensions
  --suggest N      up to 0-50 related .com names (default 24)
  --no-suggest     skip alternatives
  --audit          explain the words behind each suggestion
  --json           machine-readable report
  --markdown, --md Markdown report
  --concurrency N  workers, 1-8 (default 6), one request per RDAP host
  --timeout MS     per request, 1-60000 (default 12000)
  --refresh        fetch a fresh IANA bootstrap
  --quiet, -q      hide progress
  --no-tui, --plain print the report
  --registrar URL  HTTPS search template with {domain}
  --version, -v    print the installed version
  --help, -h       show this help

  Arrows move or switch panes. Tab and Shift+Tab cycle panes. Esc steps
  back from the filter or favorites, then quits. Enter searches a
  registrar for a likely available name. C copies. S scouts. A widens.
  F filters likely results. Space stars a name. B shows favorites.
  R rechecks. E exports. / starts a search. ? shows help. Q quits.

A missing RDAP record does not guarantee purchase.`;

function plan(term, wantedTld, options) {
  const suffixes = tlds.resolveTlds(term, options);
  const tldList = [wantedTld, ...suffixes.filter(suffix => {
    const domain = term + "." + suffix;
    return suffix !== wantedTld && domain.length <= 253 && suffixOf(domain) === suffix;
  })];
  return {
    term, wantedTld, tldList,
    candidates: options.suggest ? suggest.suggest(term, { limit: options.suggest }) : [],
    lookupOptions: { concurrency: options.concurrency, timeoutMs: options.timeoutMs, refresh: options.refresh },
  };
}

async function printReport(search, opts) {
  const { term, wantedTld, tldList, candidates, lookupOptions } = search;
  const registry = await rdap.loadRegistry(lookupOptions);
  const lookup = { ...lookupOptions, registry };
  if (!opts.quiet && !opts.json && !opts.markdown) {
    console.error("Checking " + tldList.length + " extensions and " + candidates.length + " alternatives");
  }
  const tldRows = await rdap.lookupMany(tldList.map(tld => term + "." + tld), lookup);
  const ideas = await rdap.lookupMany(candidates.map(c => c.label + ".com"), lookup);
  const order = Object.keys(report.MARK);
  const suggestionRows = ideas.map((row, i) => {
    const { reads, why, parts, pattern } = candidates[i];
    return { ...row, reads, why, parts, pattern };
  }).sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));

  const result = {
    term, wantedTld, asked: tldRows[0], tldRows,
    suggestionRows: suggestionRows.length ? suggestionRows : null,
    summary: report.summary([...tldRows, ...suggestionRows]),
    disclaimer: report.disclaimer,
    registry: { source: registry.source, publication: registry.publication, tldCount: registry.tldCount },
    checkedAt: new Date().toISOString(),
  };
  if (opts.audit) result.audit = report.audit(candidates);
  if (opts.json) console.log(JSON.stringify(result, null, 2));
  else console.log(opts.markdown ? report.renderMarkdown(result) : report.renderText(result));
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.version) {
    console.log(require("../package.json").version);
    return;
  }
  if (opts.help) {
    console.log(HELP);
    return;
  }
  if (!opts.input) throw new Error("Missing term, domain or URL. Run domain-scout --help for usage.");
  let { term, wantedTld } = parseTerm(opts.input);
  const interactive = process.stdin.isTTY && process.stdout.isTTY &&
    !(opts.json || opts.markdown || opts.audit || opts.noTui);
  const favorites = new Map();
  for (;;) {
    const search = plan(term, wantedTld, opts);
    if (!interactive) return printReport(search, opts);
    const outcome = await tui.run({ ...search, favorites, registrar: opts.registrar });
    opts.refresh = false;
    if (outcome.action === "scout") {
      ({ term, wantedTld } = outcome);
    } else if (outcome.action === "all") {
      opts.only = null;
      opts.all = true;
    } else {
      return;
    }
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error("domain-scout: " + error.message);
  process.exitCode = 1;
});

module.exports = { parseArgs, plan, main };
