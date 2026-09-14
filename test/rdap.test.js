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

test("a registry 404 is availability", () => {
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
