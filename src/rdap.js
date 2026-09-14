"use strict";

/**
 * RDAP availability lookups.
 *
 * RDAP is the registry protocol that replaced WHOIS. It is free, keyless and
 * authoritative, because the answer comes from the registry that actually
 * holds the zone.
 *
 * How a verdict is reached:
 *   1. Resolve the TLD to one or more RDAP base URLs. The IANA bootstrap
 *      registry at https://data.iana.org/rdap/dns.json is the source of truth.
 *      data/rdap-overrides.json fills in a few zones IANA does not publish,
 *      and every override was probed by hand before it was added.
 *   2. GET <base>domain/<name> at the registry.
 *      HTTP 200 with an RDAP domain object means the name is REGISTERED.
 *      HTTP 404 from the registry itself means the name is AVAILABLE. This is
 *      the "404 means available" convention in RFC 7480 section 5.3.
 *   3. Anything else, including timeouts, 429 rate limits that survive the
 *      retries, 5xx, and TLDs with no published RDAP service, is UNKNOWN.
 *
 * The one trap worth naming: the public router at https://rdap.org returns its
 * own 404 with the title "No RDAP service is available for this resource" when
 * it cannot route a TLD. That 404 is a routing failure, not an availability
 * answer, and treating it as "available" is how a tool ends up inventing free
 * domains. isRouterMiss() below catches exactly that case and downgrades it to
 * unknown.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const OVERRIDES_PATH = path.join(ROOT, "data", "rdap-overrides.json");
const CACHE_DIR = path.join(ROOT, ".cache");
const BOOTSTRAP_CACHE = path.join(CACHE_DIR, "rdap-bootstrap.json");

const BOOTSTRAP_URL = "https://data.iana.org/rdap/dns.json";
const ROUTER_BASE = "https://rdap.org/";
const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;

const STATUS = {
  AVAILABLE: "available",
  TAKEN: "taken",
  UNKNOWN: "unknown",
};

function readOverrides() {
  const raw = JSON.parse(fs.readFileSync(OVERRIDES_PATH, "utf8"));
  return raw.services || {};
}

function cachedBootstrap() {
  try {
    const stat = fs.statSync(BOOTSTRAP_CACHE);
    if (Date.now() - stat.mtimeMs > BOOTSTRAP_TTL_MS) return null;
    return JSON.parse(fs.readFileSync(BOOTSTRAP_CACHE, "utf8"));
  } catch (err) {
    return null;
  }
}

function writeBootstrapCache(doc) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(BOOTSTRAP_CACHE, JSON.stringify(doc));
  } catch (err) {
    /* a cache miss is never fatal */
  }
}

/** tld -> [base url, ...]. Bases always end in a slash. */
function indexBootstrap(doc) {
  const map = new Map();
  for (const service of doc.services || []) {
    const [tlds, urls] = service;
    const bases = (urls || [])
      .filter((u) => u.startsWith("https://"))
      .map((u) => (u.endsWith("/") ? u : u + "/"));
    if (!bases.length) continue;
    for (const tld of tlds) {
      const key = String(tld).toLowerCase();
      map.set(key, (map.get(key) || []).concat(bases));
    }
  }
  return map;
}

let registryPromise = null;

/**
 * Load the TLD to RDAP endpoint map once per process. Falls back to the cached
 * copy on disk when IANA is unreachable, and reports that it did so.
 */
function loadRegistry(options = {}) {
  if (registryPromise && !options.refresh) return registryPromise;
  registryPromise = (async () => {
    const overrides = readOverrides();
    let doc = options.refresh ? null : cachedBootstrap();
    let source = "cache";
    if (!doc) {
      try {
        const res = await fetch(BOOTSTRAP_URL, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(options.timeoutMs || 15000),
        });
        if (!res.ok) throw new Error("bootstrap HTTP " + res.status);
        doc = await res.json();
        source = "iana";
        writeBootstrapCache(doc);
      } catch (err) {
        doc = cachedBootstrap();
        source = doc ? "stale-cache" : "unavailable";
      }
    }
    const byTld = doc ? indexBootstrap(doc) : new Map();
    for (const [tld, entry] of Object.entries(overrides)) {
      if (!byTld.has(tld)) byTld.set(tld, [entry.base]);
    }
    return {
      byTld,
      overrides,
      source,
      publication: doc ? doc.publication : null,
      tldCount: byTld.size,
    };
  })();
  return registryPromise;
}

function endpointsFor(registry, tld) {
  const bases = registry.byTld.get(tld);
  if (bases && bases.length) return bases.slice(0, 2);
  return [];
}

function isRouterMiss(base, httpStatus, body) {
  if (!base.startsWith(ROUTER_BASE)) return false;
  if (httpStatus !== 404) return false;
  const title = body && typeof body.title === "string" ? body.title : "";
  return /no rdap service is available/i.test(title);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Registries rate limit per host, and a lot of unrelated TLDs share one host:
 * every Identity Digital zone answers from the same endpoint, and so does every
 * CentralNic one. Firing a wide sweep in parallel therefore lands as a burst on
 * a handful of servers and earns an HTTP 429, which this tool must then report
 * as unknown. Serialising per host with a small gap keeps the answers real.
 */
const hostChains = new Map();

function onHost(url, gapMs, task) {
  let host;
  try {
    host = new URL(url).host;
  } catch (err) {
    host = url;
  }
  const previous = hostChains.get(host) || Promise.resolve();
  const run = previous.then(async () => {
    const value = await task();
    if (gapMs) await sleep(gapMs);
    return value;
  });
  hostChains.set(
    host,
    run.then(
      () => undefined,
      () => undefined
    )
  );
  return run;
}

async function fetchRdap(url, timeoutMs) {
  const res = await fetch(url, {
    headers: {
      Accept: "application/rdap+json, application/json;q=0.8",
      "User-Agent": "domain-scout (RDAP availability check)",
    },
    redirect: "follow",
    signal: AbortSignal.timeout(timeoutMs),
  });
  let body = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch (err) {
      body = null;
    }
  }
  return { status: res.status, body, retryAfter: res.headers.get("retry-after") };
}

/**
 * Ask one endpoint about one domain. Returns null when the endpoint gave no
 * usable answer, so the caller can try the next one.
 */
async function askEndpoint(base, domain, opts) {
  const url = base + "domain/" + encodeURIComponent(domain);
  const attempts = opts.retries + 1;
  let lastNote = null;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    let res;
    try {
      res = await onHost(url, opts.hostGapMs, () => fetchRdap(url, opts.timeoutMs));
    } catch (err) {
      lastNote = err.name === "TimeoutError" ? "request timed out" : "network error: " + err.message;
      if (attempt < attempts - 1) await sleep(opts.backoffMs * (attempt + 1));
      continue;
    }

    const { status, body } = res;

    // Some registries answer 200 with an RDAP error object rather than a 4xx.
    const embeddedError =
      body && body.objectClassName === "error" && Number.isInteger(body.errorCode)
        ? body.errorCode
        : null;
    const effective = embeddedError !== null ? embeddedError : status;

    if (effective === 200 || (status === 200 && body && body.objectClassName === "domain")) {
      return { verdict: STATUS.TAKEN, httpStatus: status, url, body };
    }
    if (effective === 404) {
      if (isRouterMiss(base, 404, body)) {
        return {
          verdict: STATUS.UNKNOWN,
          httpStatus: 404,
          url,
          note: "the RDAP router has no service for this zone",
        };
      }
      return { verdict: STATUS.AVAILABLE, httpStatus: status, url };
    }
    if (effective === 429 || effective === 503) {
      const wait = Number(res.retryAfter) > 0 ? Number(res.retryAfter) * 1000 : opts.backoffMs * (attempt + 2);
      lastNote = "registry rate limited the request (HTTP " + effective + ")";
      if (attempt < attempts - 1) {
        await sleep(Math.min(wait, 8000));
        continue;
      }
      continue;
    }
    if (effective >= 500) {
      lastNote = "registry server error (HTTP " + effective + ")";
      if (attempt < attempts - 1) await sleep(opts.backoffMs * (attempt + 1));
      continue;
    }
    // 400, 403, 451 and friends. The registry heard us and refused to answer.
    lastNote = "registry refused the query (HTTP " + effective + ")";
    break;
  }

  return { verdict: null, url, note: lastNote };
}

function detailsFrom(body) {
  if (!body) return {};
  const out = {};
  for (const event of body.events || []) {
    if (event.eventAction === "registration") out.registered = event.eventDate;
    if (event.eventAction === "expiration") out.expires = event.eventDate;
  }
  const registrar = (body.entities || []).find(
    (e) => Array.isArray(e.roles) && e.roles.includes("registrar")
  );
  if (registrar) {
    const vcard = registrar.vcardArray && registrar.vcardArray[1];
    const fn = Array.isArray(vcard) ? vcard.find((f) => f[0] === "fn") : null;
    if (fn) out.registrar = fn[3];
  }
  // Deliberately not called "status": the RDAP EPP status array and this
  // tool's available / taken / unknown verdict are different things, and
  // spreading one over the other silently erased every taken verdict.
  if (Array.isArray(body.status) && body.status.length) out.registryStatus = body.status;
  return out;
}

/**
 * Resolve one domain to available / taken / unknown. Never guesses: if no
 * endpoint gives a conclusive answer the result is unknown with the reason.
 */
async function lookupDomain(domain, options = {}) {
  const opts = {
    timeoutMs: options.timeoutMs || 12000,
    retries: options.retries === undefined ? 3 : options.retries,
    backoffMs: options.backoffMs || 900,
    hostGapMs: options.hostGapMs === undefined ? 250 : options.hostGapMs,
  };
  const name = String(domain).toLowerCase().trim();
  const tld = name.slice(name.indexOf(".") + 1);
  const registry = options.registry || (await loadRegistry());

  const bases = endpointsFor(registry, tld);
  const tried = bases.slice();
  if (options.useRouter !== false) tried.push(ROUTER_BASE);

  if (!bases.length && options.useRouter === false) {
    return {
      domain: name,
      tld,
      status: STATUS.UNKNOWN,
      reason: "no RDAP service published for ." + tld,
    };
  }

  let reason = "no RDAP service published for ." + tld;
  for (const base of tried) {
    const answer = await askEndpoint(base, name, opts);
    if (answer.verdict === STATUS.TAKEN) {
      return {
        domain: name,
        tld,
        status: STATUS.TAKEN,
        source: answer.url,
        httpStatus: answer.httpStatus,
        ...detailsFrom(answer.body),
      };
    }
    if (answer.verdict === STATUS.AVAILABLE) {
      return {
        domain: name,
        tld,
        status: STATUS.AVAILABLE,
        source: answer.url,
        httpStatus: answer.httpStatus,
      };
    }
    if (answer.verdict === STATUS.UNKNOWN) {
      reason = answer.note || reason;
      continue;
    }
    if (answer.note) reason = answer.note;
  }

  return { domain: name, tld, status: STATUS.UNKNOWN, reason };
}

/**
 * Look up many domains with a concurrency cap, and never more than one request
 * in flight per RDAP host, so a single registry is not hammered.
 */
async function lookupMany(domains, options = {}) {
  const concurrency = Math.max(1, options.concurrency || 5);
  const registry = options.registry || (await loadRegistry());
  const queue = domains.slice();
  const results = new Map();
  const gapMs = options.gapMs === undefined ? 0 : options.gapMs;

  async function worker() {
    while (queue.length) {
      const domain = queue.shift();
      results.set(domain, await lookupDomain(domain, { ...options, registry }));
      if (options.onResult) options.onResult(results.get(domain));
      if (gapMs) await sleep(gapMs);
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, domains.length) }, worker)
  );
  return domains.map((d) => results.get(d));
}

module.exports = {
  STATUS,
  loadRegistry,
  lookupDomain,
  lookupMany,
  isRouterMiss,
  indexBootstrap,
  BOOTSTRAP_URL,
  ROUTER_BASE,
};
