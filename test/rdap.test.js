"use strict";

const test = require("node:test");
const assert = require("node:assert");
const rdap = require("../src/rdap.js");

test("the router's own 404 is a routing failure, not availability", () => {
  const miss = rdap.isRouterMiss(rdap.ROUTER_BASE, 404, {
    errorCode: 404,
    title: "No RDAP service is available for this resource",
  });
  assert.strictEqual(miss, true);
});

test("the router diagnostic is scoped to its own 404 response", () => {
  assert.strictEqual(rdap.isRouterMiss("https://rdap.verisign.com/com/v1/", 404, {}), false);
  assert.strictEqual(rdap.isRouterMiss(rdap.ROUTER_BASE, 404, { title: "Not found" }), false);
  assert.strictEqual(rdap.isRouterMiss(rdap.ROUTER_BASE, 200, {}), false);
});

test("bootstrap indexing keeps https bases and normalises the trailing slash", () => {
  const map = rdap.indexBootstrap({
    services: [
      [["com"], ["http://insecure.example/", "https://rdap.example/com/v1"]],
      [["test"], ["https://rdap.example/test/"]],
    ],
  });
  assert.deepStrictEqual(map.get("com"), ["https://rdap.example/com/v1/"]);
  assert.deepStrictEqual(map.get("test"), ["https://rdap.example/test/"]);
});

test("a TLD with no service and no router is unknown, never available", async () => {
  const registry = { byTld: new Map(), overrides: {}, source: "test", tldCount: 0 };
  const result = await rdap.lookupDomain("anything.nosuchzone", {
    registry,
    useRouter: false,
  });
  assert.strictEqual(result.status, "unknown");
  assert.match(result.reason, /no RDAP service/);
});

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const domain = "example.com";
const record = { objectClassName: "domain", ldhName: "EXAMPLE.COM." };
const missing = { errorCode: 404, title: "Not Found", description: ['No match for "EXAMPLE.COM".'] };
const generic = { errorCode: 404, title: "Not Found" };
const service = "https://registry.example/";
const registry = { byTld: new Map([["com", [service]]]) };

function reply(status, payload, type = "application/json", extra = {}) {
  return new Response(typeof payload === "string" ? payload : JSON.stringify(payload), {
    status, headers: { "content-type": type, ...extra },
  });
}

function query(response, options = {}) {
  return rdap.lookupDomain(domain, {
    registry, retries: 0, hostGapMs: 0, backoffMs: 0, transport: async () => response, ...options,
  });
}

test("matching RDAP records keep registration details and transfer locks", async () => {
  const data = {
    ...record,
    status: ["client transfer prohibited", "server update prohibited"],
    events: [{ eventAction: "registration", eventDate: "2020-03-01T00:00:00Z" }],
    entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "Registrar"]]] }],
    notices: [{ description: ["This domain is reserved by registry policy"] }],
  };
  const result = await query(reply(200, data, "application/rdap+json; charset=utf-8"));
  assert.strictEqual(result.status, "taken");
  assert.deepStrictEqual(result.registryStatus, data.status);
  assert.strictEqual(result.registrar, "Registrar");
  assert.strictEqual(result.registered, data.events[0].eventDate);
  assert.strictEqual(result.source, service + "domain/example.com");
});

test("a valid matching unicodeName works without ldhName", async () => {
  const result = await rdap.lookupDomain("bücher.com", { registry, hostGapMs: 0,
    transport: async () => reply(200, { objectClassName: "domain", unicodeName: "BÜCHER.COM" }) });
  assert.strictEqual(result.domain, "xn--bcher-kva.com");
  assert.strictEqual(result.status, "taken");
});

test("404 registry formats need domain evidence or an RDAP-specific not-found error", async () => {
  for (const row of [
    [missing], [{ ...generic, description: ['The domain name "example.com" was not found.'] }],
    [{ ...generic, rdapConformance: ["rdap_level_0"] }],
    [generic, "application/rdap+json"], [{ errorCode: 404, title: "Domain not found" }],
    [{ errorCode: 404, title: "Object does not exist", description: ["Domain name not found"] }],
  ]) {
    const result = await query(reply(404, ...row));
    assert.strictEqual(result.status, "likely_available", JSON.stringify(row));
    assert.match(result.reason, /confirm/);
    assert.strictEqual(result.httpStatus, 404);
  }
});

test("generic, mixed and misrouted responses are unknown with evidence", async () => {
  for (const row of [
    [404, "<html>404</html>", "text/html"], [404, ""], [404, "garbage"], [404, {}],
    [404, generic], [404, { errorCode: 404 }], [404, { ...missing, errorCode: 429 }],
    [404, { ...missing, description: ["No match for wrong.com"] }],
    [404, { ...missing, title: "No RDAP service is available for this resource" }],
    [404, { ...missing, description: ["No match for this route"] }],
    [404, { ...missing, title: "Domain not found", description: ["Not authoritative for this TLD"] }],
    [404, { ...missing, ...record }], [404, { ...missing, description: [null] }],
    [404, { ...missing, title: "Blocked by policy" }],
    [404, { ...missing, description: ["Domain not found in this TLD"] }],
    [404, { ...missing, description: ["<p>Domain not found</p>"] }],
    [200, { ...record, status: "domain reserved" }], [200, { ...record, events: {} }], [404, missing, "text/html"],
    [200, "<html>OK</html>", "text/html"], [200, {}], [200, missing],
    [200, { ...record, errorCode: 429 }], [200, { ...record, errorCode: null }],
    [200, { objectClassName: "domain" }], [200, { ...record, ldhName: "different.com" }],
    [200, { ...record, unicodeName: "wrong.com" }], [200, { ...record, objectClassName: "entity" }],
    [200, { ldhName: domain }], [403, ""], [403, { errorCode: 403, title: "Authorization required" }],
    [451, { errorCode: 451, title: "Restricted access" }], [429, {}], [500, missing], [302, record],
  ]) {
    const answer = await query(reply(...row));
    assert.strictEqual(answer.status, "unknown", JSON.stringify(row));
    assert.ok(answer.reason);
    assert.strictEqual(answer.httpStatus, row[0]);
    assert.strictEqual(answer.source, service + "domain/example.com");
  }
});

test("only explicit domain registration restrictions count", async () => {
  for (const row of [
    [403, { errorCode: 403, title: "Registration prohibited by registry policy" }],
    [404, { errorCode: 404, title: "Domain name reserved" }],
    [404, { errorCode: 404, title: "This name is reserved by registry policy" }],
    [404, { errorCode: 404, description: ["This domain is reserved by registry policy."] }],
    [200, { ...record, remarks: [{ description: ["Registration is restricted"] }] }],
  ]) assert.strictEqual((await query(reply(...row))).status, "restricted");
});

test("router misses, redirects and router negatives carry no authority", async () => {
  for (const title of ["No RDAP service is available for this resource", "Domain not found"]) {
    const result = await query(reply(404, { errorCode: 404, title }), { registry: { byTld: new Map() }, useRouter: true });
    assert.strictEqual(result.status, "unknown");
  }
  const redirected = reply(404, missing);
  Object.defineProperty(redirected, "url", { value: "https://elsewhere.example/404" });
  assert.strictEqual((await query(redirected)).status, "unknown");
});

test("longest bootstrap match, then equivalent mirror on transport failure", async () => {
  const byTld = new Map([["uk", [service]]]);
  const urls = [];
  const options = { registry: { byTld }, retries: 0, hostGapMs: 0, transport: async url => {
    urls.push(url);
    if (url.includes("failed")) throw new Error("offline");
    return reply(200, { ...record, ldhName: "example.co.uk" });
  } };
  assert.strictEqual((await rdap.lookupDomain("example.co.uk", options)).tld, "uk");
  byTld.set("co.uk", ["https://failed.example/", "https://mirror.example/"]);
  assert.strictEqual((await rdap.lookupDomain("example.co.uk", options)).status, "taken");
  assert.deepStrictEqual(urls.map(url => new URL(url).hostname), ["registry.example", "failed.example", "mirror.example"]);
});

test("dead registries, refused queries and timeouts never imply availability", async () => {
  const transport = (url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  assert.match((await query(null, { transport, timeoutMs: 10 })).reason, /timed out/);
  assert.match((await query(null, { transport: async () => { throw new Error(); } })).reason, /network/);
  const mirrors = { byTld: new Map([["com", [service, "https://mirror.example/"]]]) };
  let attempts = 0;
  const result = await query(null, { registry: mirrors, transport: async () =>
    ++attempts === 1 ? reply(403, {}) : reply(404, missing) });
  assert.strictEqual(result.status, "unknown");
  assert.strictEqual(attempts, 1);
});

test("a failed refresh may use only a fresh cache and IANA wins over overrides", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scout-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cacheFile = path.join(dir, "bootstrap.json");
  const doc = { services: [[["io"], [service]]] };
  const options = { cacheFile, transport: async () => reply(200, doc) };
  const initial = await rdap.loadRegistry(options);
  assert.strictEqual(initial.source, "iana");
  assert.deepStrictEqual(initial.byTld.get("io"), [service]);
  assert.ok(initial.fallback.has("de"));
  options.transport = async () => reply(200, { services: [null] });
  assert.strictEqual((await rdap.loadRegistry({ ...options, refresh: true })).source, "cache");
  fs.utimesSync(cacheFile, 0, 0);
  assert.strictEqual((await rdap.loadRegistry(options)).source, "unavailable");
  options.transport = async () => reply(200, doc);
  assert.strictEqual((await rdap.loadRegistry(options)).source, "iana");
});

test("long Retry-After windows suppress more requests to a shared host", async () => {
  let starts = 0;
  const options = { registry: { byTld: new Map([["com", ["https://slow.example/"]]]) },
    transport: async () => { starts++; return reply(429, {}, "application/json", { "retry-after": "60" }); } };
  for (let i = 0; i < 2; i++) assert.strictEqual((await query(null, options)).status, "unknown");
  assert.strictEqual(starts, 1);
});

test("only a zero-byte RDAP 404 on the exact Verisign lookup route qualifies", async () => {
  const com = "https://rdap.verisign.com/com/v1/";
  const net = "https://rdap.verisign.com/net/v1/";
  for (const [base, name, text, type, expected] of [
    [com, "sample.com", "", "application/rdap+json", "likely_available"],
    [net, "sample.net", "", "application/rdap+json; charset=utf-8", "likely_available"],
    [com, "sample.net", "", "application/rdap+json", "unknown"],
    [com, "sample.com", "", "text/html", "unknown"],
    [com, "sample.com", " ", "application/rdap+json", "unknown"],
    [com, "sample.com", "garbage", "application/rdap+json", "unknown"],
    [com, "sample.com", "<html>Not found</html>", "application/rdap+json", "unknown"],
    [com + "error/", "sample.com", "", "application/rdap+json", "unknown"],
    [com, "a.sample.com", "", "application/rdap+json", "unknown"],
    [service, "sample.com", "", "application/rdap+json", "unknown"],
  ]) {
    const registry = { byTld: new Map([[name.split(".").pop(), [base]]]) };
    const row = await rdap.lookupDomain(name, { registry, hostGapMs: 0, retries: 0,
      transport: async () => reply(404, text, type) });
    assert.strictEqual(row.status, expected, base + " " + name);
  }
});

test("domain-specific negatives work even when a lookup name contains policy words", async () => {
  for (const name of ["reserved.com", "route.com", "policy.com", "sample.com"]) {
    const answer = await rdap.lookupDomain(name, { registry, hostGapMs: 0, retries: 0,
      transport: async () => reply(404, { errorCode: 404, description: [name + " not found"] }) });
    assert.strictEqual(answer.status, "likely_available");
  }
});

test("equivalent domains share one in-flight request per RDAP host in input order", async () => {
  const domains = ["one.com", "two.com", "three.com", "four.com"];
  let active = 0;
  const starts = [];
  const rows = await rdap.lookupMany(domains, { registry, hostGapMs: 0, retries: 0, concurrency: 4,
    transport: async url => {
      const name = url.split("/").pop();
      starts.push(name);
      assert.strictEqual(++active, 1);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      return reply(200, { ...record, ldhName: name });
    } });
  assert.deepStrictEqual(starts, domains);
  assert.deepStrictEqual(rows.map(row => row.domain), domains);
  assert.ok(rows.every(row => row.status === "taken"));
});
