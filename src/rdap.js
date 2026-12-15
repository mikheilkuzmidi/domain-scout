"use strict";

const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { setTimeout: sleep } = require("node:timers/promises");
const { asciiName } = require("./domain.js");
const { STATUS, classify } = require("./verdict.js");
const { services: overrides } = require("../data/rdap-overrides.json");

const BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const ROUTER_BASE = "https://rdap.org/";
const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;
// An npm global installation may be read-only and shared by several users.
function defaultCacheFile() {
  const configured = process.env.DOMAIN_SCOUT_CACHE_DIR;
  if (configured && path.isAbsolute(configured)) {
    return path.join(configured, "rdap-bootstrap.json");
  }
  const home = os.homedir();
  const root = process.platform === "darwin" ? path.join(home, "Library", "Caches")
    : process.platform === "win32"
      ? (path.isAbsolute(process.env.LOCALAPPDATA || "") ? process.env.LOCALAPPDATA : path.join(home, "AppData", "Local"))
      : (path.isAbsolute(process.env.XDG_CACHE_HOME || "") ? process.env.XDG_CACHE_HOME : path.join(home, ".cache"));
  return path.join(root, "domain-scout", "rdap-bootstrap.json");
}

// Clear the timer and remove our listener on every path, including failures
// while reading the body. Also works on Node 18 without AbortSignal.any.
async function request(url, accept, { signal, timeoutMs = 12000, transport = fetch }) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, timeoutMs);
  try {
    const res = await transport(url, {
      headers: { Accept: accept, "User-Agent": "domain-scout (RDAP lookup)" },
      redirect: "manual",
      signal: controller.signal,
    });
    const text = await res.text();
    controller.signal.throwIfAborted();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
    return {
      status: res.status,
      empty: text.length === 0,
      redirected: res.redirected || (res.url && res.url !== url) || (res.status >= 300 && res.status < 400),
      type: res.headers.get("content-type"),
      retryAfter: res.headers.get("retry-after"),
      body,
    };
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw new DOMException("request timed out", "TimeoutError");
    throw error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

function indexBootstrap(doc) {
  const map = new Map();
  if (!Array.isArray(doc?.services)) return map;
  for (const pair of doc.services) {
    if (!Array.isArray(pair) || !pair.every(Array.isArray) || pair.length !== 2) continue;
    const [zones, urls] = pair;
    const bases = [];
    for (const value of urls) {
      try {
        const url = new URL(value);
        if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) continue;
        bases.push(url.href.endsWith("/") ? url.href : url.href + "/");
      } catch {
        // Ignore malformed entries, including mixed lists with valid mirrors.
      }
    }
    if (!bases.length) continue;
    for (const zone of zones) {
      if (typeof zone !== "string" || !zone) continue;
      const key = zone.toLowerCase();
      map.set(key, [...new Set([...(map.get(key) || []), ...bases])]);
    }
  }
  return map;
}

function readCache(file) {
  try {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    if (age < -1000 || age >= BOOTSTRAP_TTL_MS) return null;
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return indexBootstrap(doc).size ? doc : null;
  } catch {
    return null;
  }
}

async function loadRegistry(options = {}) {
  options.signal?.throwIfAborted();
  const file = options.cacheFile ?? defaultCacheFile();
  let doc = file && readCache(file);
  let source = doc ? "cache" : "unavailable";
  if (options.refresh || !doc) {
    try {
      const res = await request(BOOTSTRAP_URL, "application/json", options);
      if (res.status === 200 && !res.redirected && indexBootstrap(res.body).size) {
        doc = res.body;
        source = "iana";
        if (file) {
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(file, JSON.stringify(doc));
        }
      }
    } catch {
      options.signal?.throwIfAborted();
      // A fresh cache can still serve a failed refresh. Never trust expired
      // routing data or let a read-only installation invalidate a good reply.
    }
  }
  const byTld = indexBootstrap(doc);
  const fallback = new Set();
  for (const [zone, entry] of Object.entries(overrides)) {
    if (!byTld.has(zone)) {
      byTld.set(zone, [entry.base]);
      fallback.add(zone);
    }
  }
  return { byTld, overrides, fallback, source, publication: doc?.publication || null, tldCount: byTld.size };
}

// RFC 9224 uses the longest label-wise match. example.co.uk usually goes
// to the uk service, but a dedicated co.uk service would take precedence.
function serviceFor(registry, name) {
  const labels = name.split(".");
  while (labels.length) {
    const zone = labels.join(".");
    const bases = registry.byTld.get(zone);
    if (bases?.length) return { zone, bases: bases.slice(0, 2) };
    labels.shift();
  }
  return { bases: [] };
}

function isRouterMiss(base, status, body) {
  return base.startsWith(ROUTER_BASE) && status === 404 && /no rdap service/i.test(body?.title);
}

// A small FIFO per host. A cancelled waiter removes itself immediately,
// even if another search owns the active request. Keep the next allowed
// start time instead of making the last answer wait out a trailing timer.
const hosts = new Map();

function acquire(host, signal) {
  signal?.throwIfAborted();
  if (hosts.size > 64) {
    for (const [key, entry] of hosts) {
      if (!entry.busy && entry.next <= Date.now()) hosts.delete(key);
    }
  }
  const state = hosts.get(host) || { busy: false, waiting: [], next: 0 };
  hosts.set(host, state);
  if (!state.busy) {
    state.busy = true;
    return Promise.resolve(state);
  }
  return new Promise((resolve, reject) => {
    const cancel = () => {
      state.waiting.splice(state.waiting.indexOf(grant), 1);
      reject(signal.reason);
    };
    function grant() {
      signal?.removeEventListener("abort", cancel);
      resolve(state);
    }
    state.waiting.push(grant);
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

async function onHost(url, opts) {
  const host = new URL(url).host;
  const state = await acquire(host, opts.signal);
  let started = false;
  try {
    const delay = state.next - Date.now();
    if (delay > 8000) return { deferred: true };
    if (delay > 0) await sleep(delay, null, { signal: opts.signal });
    opts.signal?.throwIfAborted();
    started = true;
    const res = await request(url, "application/rdap+json, application/json;q=0.8", opts);
    if (res.status === 429 || res.body?.errorCode === 429 || res.status === 503) {
      const after = res.retryAfter;
      const date = after && (/^\d+$/.test(after) ? Date.now() + Number(after) * 1000 : Date.parse(after));
      state.next = Math.max(state.next, date || Date.now() + opts.backoffMs);
    }
    return res;
  } finally {
    if (started) state.next = Math.max(state.next, Date.now() + opts.hostGapMs);
    if (state.waiting.length) state.waiting.shift()();
    else {
      state.busy = false;
      if (state.next <= Date.now()) hosts.delete(host);
    }
  }
}

async function askEndpoint(base, domain, opts) {
  const url = base + "domain/" + encodeURIComponent(domain);
  let answer;
  for (let attempt = 0; attempt <= opts.retries; attempt++) {
    opts.signal?.throwIfAborted();
    try {
      const res = await onHost(url, opts);
      if (res.deferred) return { status: STATUS.UNKNOWN, reason: "registry rate limit", source: url };
      const result = base.startsWith(ROUTER_BASE)
        ? { status: STATUS.UNKNOWN, reason: isRouterMiss(base, res.status, res.body)
          ? "the RDAP router has no service for this zone" : "no authoritative RDAP endpoint" }
        : classify(domain, res, base);
      answer = { ...result, httpStatus: res.status, source: url };
      if (res.status < 500 && res.status !== 429 && res.body?.errorCode !== 429) break;
      if (res.retryAfter) break;
    } catch (error) {
      opts.signal?.throwIfAborted();
      const reason = error.name === "TimeoutError" ? "request timed out" : "network error";
      answer = { status: STATUS.UNKNOWN, source: url, reason };
    }
    if (attempt < opts.retries) await sleep(opts.backoffMs * (attempt + 1), null, { signal: opts.signal });
  }
  return answer;
}

async function lookupDomain(domain, options = {}) {
  const opts = { retries: 1, backoffMs: 900, hostGapMs: 250, ...options };
  opts.signal?.throwIfAborted();
  const name = asciiName(String(domain).trim());
  if (!name.includes(".")) throw new Error("A lookup requires a complete domain name");
  const tld = name.split(".").pop();
  const registry = options.registry || (await loadRegistry(options));
  const { zone, bases } = serviceFor(registry, name);
  // A public router cannot prove a negative. Avoid sending the same name
  // elsewhere after an authoritative refusal, rate limit or malformed reply.
  if (!bases.length && options.useRouter === true) bases.push(ROUTER_BASE);
  let result = { domain: name, tld, status: STATUS.UNKNOWN, reason: "no RDAP service published for ." + tld };
  for (const base of bases) {
    const answer = await askEndpoint(base, name, opts);
    opts.signal?.throwIfAborted();
    const authority = registry.fallback?.has(zone) ? "override" : registry.source || "registry";
    result = { domain: name, tld, authority, ...answer };
    if (answer.status !== STATUS.UNKNOWN || [403, 429, 451].includes(answer.httpStatus) ||
        answer.reason === "registry rate limit") break;
  }
  return result;
}

async function lookupMany(domains, options = {}) {
  const { signal, gapMs = 0, concurrency = 5 } = options;
  signal?.throwIfAborted();
  const registry = options.registry || (await loadRegistry(options));
  const results = new Array(domains.length);
  let next = 0;
  async function worker() {
    while (next < domains.length) {
      signal?.throwIfAborted();
      const index = next++;
      const answer = await lookupDomain(domains[index], { ...options, registry });
      signal?.throwIfAborted();
      results[index] = answer;
      options.onResult?.(answer);
      if (gapMs && next < domains.length) await sleep(gapMs, null, { signal });
    }
  }
  const count = Math.min(Math.max(1, concurrency), domains.length);
  const workers = await Promise.allSettled(Array.from({ length: count }, worker));
  signal?.throwIfAborted();
  const failed = workers.find(worker => worker.status === "rejected");
  if (failed) throw failed.reason;
  return results;
}

module.exports = {
  STATUS, loadRegistry, lookupDomain, lookupMany, isRouterMiss, indexBootstrap,
  BOOTSTRAP_URL, ROUTER_BASE,
};
