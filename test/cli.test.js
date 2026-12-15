"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const { parseTerm, parseSuffix } = require("../src/domain.js");
const { parseArgs, plan } = require("../bin/domain-scout.js");
const zones = require("../src/tlds.js");

test("host, URL, optional port, path and subdomains yield a registrable name", () => {
  for (const input of ["example", "www.example.com", "example.com/path", "https://www.Example.COM.:443/a?b=1#home"]) {
    assert.deepEqual(parseTerm(input), { term: "example", wantedTld: "com" });
  }
  assert.deepEqual(parseTerm("news.portal.example.co.uk:8080/"), { term: "example", wantedTld: "co.uk" });
  assert.deepEqual(parseTerm("www.site.com.au"), { term: "site", wantedTld: "com.au" });
  assert.deepEqual(parseTerm("shop.github.io"), { term: "github", wantedTld: "io" });
  assert.equal(parseTerm("https://BÜCHER.de").term, "xn--bcher-kva");
  assert.equal(parseTerm("123").term, "123");
  assert.equal(parseSuffix(".CO.UK"), "co.uk");
});

test("PSL wildcard and exception rules take precedence over the root", () => {
  assert.deepEqual(parseTerm("app.site.name.ck"), { term: "site", wantedTld: "name.ck" });
  assert.deepEqual(parseTerm("www.ck"), { term: "www", wantedTld: "ck" });
  assert.deepEqual(parseTerm("www.city.kawasaki.jp"), { term: "city", wantedTld: "kawasaki.jp" });
  assert.throws(() => parseTerm("name.ck"));
});

test("themed and curated suffixes exist, and a term is never checked as a bare public suffix", () => {
  for (const suffix of [...zones.CORE, ...zones.EXTRA, ...Object.values(zones.THEME_TLDS).flat()]) {
    assert.equal(parseSuffix(suffix), suffix);
  }
  assert.deepEqual(plan("co", "com", parseArgs(["co", "--tlds", "uk,com,NET,net"])).tldList, ["com", "net"]);
  assert.ok(plan("constructor", "com", parseArgs(["constructor"])).candidates.length);
});

test("invalid hosts, credentials, suffixes and overlong labels are rejected", () => {
  for (const input of ["", "https://", "https://example", "ftp://example.com", "tel:user", "user@host.com",
    "https://a:b@example.com", "foo\\bar.com", "foo%2ecom", "example.com:123456", "x..com", "example.com..",
    "foo_bar.com", "co.uk", ".example.com", "x.unknowninvalid", "-a", "foo-.com", "127.0.0.1", "::1",
    "a".repeat(64) + ".com", ("s".repeat(63) + ".").repeat(4) + "org", "xn--.com"]) {
    assert.throws(() => parseTerm(input), input);
  }
  assert.equal(parseTerm("a".repeat(63) + ".net").term.length, 63);
});

test("malformed flags, duplicates, conflicts and bad registrar URLs fail before lookup", () => {
  for (const row of [
    ["--bad"], ["--json", "--md"], ["--all", "--tlds", "io"], ["--no-suggest", "--suggest", "1"],
    ["--concurrency", "0"], ["--concurrency", "9"], ["--suggest", "-1"], ["--suggest", "1.5"],
    ["--timeout", "1e3"], ["--timeout", "60001"], ["--timeout", "0"], ["--suggest", "--quiet"],
    ["--tlds"], ["--tlds", "com,,io"], ["--tlds", "a.com"], ["--tlds", ".zzinvalid"],
    ["--registrar", "file:///path/{domain}"], ["--registrar", "https://site.com/"],
    ["--registrar", "https://user@site.com/?q={domain}"], ["--audit", "--audit"], ["two"],
  ]) assert.throws(() => parseArgs(["one", ...row]), JSON.stringify(row));
  assert.equal(parseArgs(["--registrar", "https://search.example/{domain}", "one"]).input, "one");
});

// Copy just the package under test. Never read or overwrite a user's IANA cache.
function cli(t, ...args) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "scout-cli-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const folder of ["bin", "src", "data"]) {
    fs.cpSync(path.join(__dirname, "..", folder), path.join(cwd, folder), { recursive: true });
  }
  fs.copyFileSync(path.join(__dirname, "../package.json"), path.join(cwd, "package.json"));
  const cacheDir = path.join(cwd, "user-cache");
  const child = spawnSync(process.execPath,
    ["--require", path.join(__dirname, "../scripts/fixtures/offline.cjs"), "bin/domain-scout.js", ...args],
    { cwd, encoding: "utf8", timeout: 10000, env: { ...process.env, FORCE_COLOR: undefined, NO_COLOR: "1", DOMAIN_SCOUT_CACHE_DIR: cacheDir } });
  assert.ifError(child.error);
  return { ...child, cwd, cacheDir };
}

test("installed version flags work without looking up a domain", t => {
  const { version } = require("../package.json");
  for (const flag of ["--version", "-v"]) {
    const child = cli(t, flag);
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout.trim(), version);
    assert.equal(child.stderr, "");
    assert.equal(fs.existsSync(child.cacheDir), false);
  }
});

const input = ["https://www.earlystay.co.uk/path", "--tlds", "net,org", "--suggest", "1", "--audit"];

test("CLI JSON and audit form exactly one document with four statuses and no stderr", t => {
  const child = cli(t, ...input, "--json");
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, "");
  assert.ok(fs.existsSync(path.join(child.cacheDir, "rdap-bootstrap.json")));
  assert.equal(fs.existsSync(path.join(child.cwd, ".cache")), false);
  const result = JSON.parse(child.stdout);
  assert.equal(result.asked.domain, "earlystay.co.uk");
  assert.equal(result.asked.tld, "uk");
  assert.equal(result.audit[0].domain, "earlyrest.com");
  assert.ok(result.audit[0].parts.every(part => Number.isInteger(part.rank)));
  assert.deepEqual(result.summary, { taken: 1, likely_available: 1, restricted: 1, unknown: 1 });
  assert.match(result.tldRows[2].source, /org\.registry/);
  assert.match(result.suggestionRows[0].reason, /confirm/);
});

for (const format of ["--md", "--plain"]) {
  test("CLI " + format + " shows source, reasons, summary and word audit", t => {
    const { status, stdout, stderr } = cli(t, ...input, format, "--quiet");
    assert.equal(status, 0, stderr);
    assert.equal(stderr, "");
    for (const mark of ["TAKEN", "LIKELY AVAILABLE", "RESTRICTED", "UNKNOWN", "HTTP 403", "invalid RDAP", "rank "]) {
      assert.ok(stdout.includes(mark), mark);
    }
    assert.doesNotMatch(stdout, /\x1b|FREE|namecheap/);
    if (format === "--md") {
      assert.match(stdout, /A \\\| B &lt;script&gt;/);
      assert.equal(stdout.match(/\| earlystay\.co\.uk \|/g).length, 1);
    }
  });
}

test("CLI invalid input has a nonzero exit, no lookup output and a concise diagnostic", t => {
  const child = cli(t, "sample.com", "--suggest", "NaN", "--json");
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /integer/);
});

test("no input with --json leaves stdout empty and reports the usage error on stderr", t => {
  const child = cli(t, "--json");
  assert.equal(child.status, 1);
  assert.equal(child.stdout, "");
  assert.match(child.stderr, /Missing term/);
});
