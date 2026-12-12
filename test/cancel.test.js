"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, getEventListeners } = require("node:events");
const { setImmediate: tick, setTimeout: sleep } = require("node:timers/promises");
const { run, View } = require("../src/tui.js");
const rdap = require("../src/rdap.js");

function fixture() {
  const started = [], stopped = [], mode = [], frames = [];
  const stdin = Object.assign(new EventEmitter(), {
    isTTY: true, resume() {}, pause() {}, setEncoding() {}, setRawMode(raw) { mode.push(raw); },
  });
  const stdout = Object.assign(new EventEmitter(), {
    rows: 20, columns: 80, write(data) { frames.push(data); },
  });
  const lookupOptions = {
    registry: { byTld: new Map([["com", ["https://shared.example/"]]]) },
    hostGapMs: 0, timeoutMs: 5000, concurrency: 6,
    transport(url, { signal }) {
      started.push(url.split("/").pop());
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => {
          stopped.push(url.split("/").pop());
          reject(signal.reason);
        }, { once: true });
      });
    },
  };
  const options = {
    term: "first", wantedTld: "com", tldList: ["com"], stdin, stdout, lookupOptions,
    candidates: Array.from({ length: 9 }, (_, i) => ({ label: "name" + i })),
  };
  return { options, started, stopped, mode, frames };
}

for (const [key, action] of [
  ["q", "quit"], ["\x03", "quit"], ["\x04", "quit"], ["\x1b", "quit"], ["EOF", "quit"],
  ["s", "scout"], ["a", "all"], ["/www.next.co.uk/path\r", "scout"],
]) {
  test("ten real queued checks stop on " + JSON.stringify(key), { timeout: 1500 }, async () => {
    const { options, started, stopped, mode, frames } = fixture();
    const events = ["exit", "SIGINT", "SIGTERM", "SIGHUP"];
    const counts = events.map(name => process.listenerCount(name));
    const outcome = run(options);
    await tick();
    assert.deepEqual(started, ["first.com"]);
    if (key === "EOF") options.stdin.emit("end");
    else options.stdin.emit("data", key);
    const result = await outcome;
    assert.equal(result.action, action);
    if (key.startsWith("/")) assert.deepEqual(result, { action, term: "next", wantedTld: "co.uk" });
    await tick();
    assert.deepEqual(started, ["first.com"]);
    assert.deepEqual(stopped, started);
    assert.deepEqual(mode, [true, false]);
    assert.deepEqual(events.map(name => process.listenerCount(name)), counts);
    assert.deepEqual(options.stdin.eventNames(), []);
    assert.deepEqual(options.stdout.eventNames(), []);
    assert.match(frames.at(-1), /\?25h.*\?1049l/);
  });
}

test("R cancels the sweep and starts only the highlighted check", async () => {
  const { options, started, stopped } = fixture();
  const done = run(options);
  await tick();
  options.stdin.emit("data", "\x1b[BR");
  await tick();
  options.stdin.emit("data", "q");
  await done;
  assert.deepEqual(started, ["first.com", "name1.com"]);
  assert.deepEqual(stopped, started);
});

test("R cannot absorb a late result or stale metadata from a previous request", async () => {
  const { options } = fixture();
  const view = new View(options);
  let release;
  let calls = 0;
  options.lookupOptions.transport = () => {
    if (++calls === 1) return new Promise(resolve => { release = resolve; });
    return Promise.resolve(Response.json({ errorCode: 404, title: "Domain not found" }, { status: 404 }));
  };
  view.absorb({ domain: "name0.com", status: "taken", registered: "2019-04-02", registrar: "Old" });
  await view.handle("space");
  view.check(["name0.com"]);
  await tick();
  await view.handle("r");
  release(Response.json({ objectClassName: "domain", ldhName: "name0.com" }));
  await Promise.all(view.pending);
  assert.equal(view.selected().status, "likely_available");
  assert.equal(view.selected().registered, undefined);
  assert.equal(view.favorites.get("name0.com").registrar, undefined);
  assert.equal(calls, 2);
});

test("Q interrupts bootstrap before any name is queried", async () => {
  const { options, started, stopped } = fixture();
  delete options.lookupOptions.registry;
  options.lookupOptions.cacheFile = false;
  const done = run(options);
  await tick();
  options.stdin.emit("data", "q");
  await done;
  assert.deepEqual(started, ["dns.json"]);
  assert.deepEqual(stopped, started);
});

test("aborted retry, host delay and worker gap all release listeners", { timeout: 1500 }, async () => {
  for (const phase of ["retry", "host", "worker"]) {
    const controller = new AbortController();
    const { signal } = controller;
    let starts = 0;
    const registry = { byTld: new Map([["com", ["https://" + phase + ".example/"]]]) };
    const lookup = rdap.lookupMany(["one.com", "two.com"], {
      registry, signal, retries: 1, backoffMs: 5000, concurrency: 1,
      hostGapMs: phase === "host" ? 5000 : 0,
      gapMs: phase === "worker" ? 5000 : 0,
      transport: async () => {
        starts++;
        if (phase === "retry") throw new Error("offline");
        return Response.json({ objectClassName: "domain", ldhName: "one.com" });
      },
    });
    await sleep(15);
    controller.abort();
    await assert.rejects(lookup, { name: "AbortError" });
    assert.equal(starts, 1);
    assert.deepEqual(getEventListeners(signal, "abort"), []);
  }
});

test("a queued search can stop without waiting for the other host owner", { timeout: 1500 }, async () => {
  const { options, started } = fixture();
  const owner = new AbortController();
  const pending = rdap.lookupDomain("owner.com", { ...options.lookupOptions, signal: owner.signal });
  const done = run(options);
  await tick();
  options.stdin.emit("data", "q");
  await done;
  assert.deepEqual(started, ["owner.com"]);
  owner.abort();
  await assert.rejects(pending, { name: "AbortError" });
});
