"use strict";

const { asciiName } = require("./domain.js");

const STATUS = Object.freeze({
  LIKELY_AVAILABLE: "likely_available",
  AVAILABLE: "likely_available", // Retain the old constant for library callers.
  TAKEN: "taken",
  UNKNOWN: "unknown",
  RESTRICTED: "restricted",
});

function sameName(value, domain) {
  try {
    return typeof value === "string" && asciiName(value) === domain;
  } catch {
    return false;
  }
}

function strings(value) {
  return Array.isArray(value) && value.every(s => typeof s === "string");
}

// Ignore terms of service, copyright notices and general registry policies.
// Only an explicit statement about registration of this name counts.
function reserved(text, domain) {
  const message = text.toLowerCase().replaceAll(domain, "domain").replace(/["']/g, "").trim();
  const subject = /^(?:(?:this|the|requested|queried) )?(?:domain(?: name)?|name) (?:is )?/;
  const policy = /^(?:reserved|restricted|blocked from registration|prohibited from registration|not eligible for registration|not available for registration by policy)(?:[.,:]?$| (?:by|for|under) )/;
  return (subject.test(message) && policy.test(message.replace(subject, ""))) ||
    /^(?:domain )?registration (?:is )?(?:prohibited|restricted|not permitted|blocked)(?: (?:for|by) (?:this domain|registry policy))?[.!]?$/.test(message) ||
    /^reserved (?:domain(?: name)?|name|by registry policy)[.!]?$/.test(message);
}

function detailsFrom(body) {
  const out = {};
  const events = Array.isArray(body.events) ? body.events : [];
  for (const event of events) {
    if (typeof event?.eventDate !== "string" || !/^\d{4}-\d\d-\d\d(T|$)/.test(event.eventDate)) continue;
    if (event.eventAction === "registration") out.registered = event.eventDate;
    if (event.eventAction === "expiration") out.expires = event.eventDate;
  }
  const entities = Array.isArray(body.entities) ? body.entities : [];
  const registrar = entities.find(e => strings(e?.roles) && e.roles.includes("registrar"));
  const vcard = registrar?.vcardArray?.[1];
  if (Array.isArray(vcard)) {
    const name = vcard.find(f => Array.isArray(f) && f[0] === "fn")?.[3];
    if (typeof name === "string") out.registrar = name.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 200);
  }
  if (strings(body.status)) out.registryStatus = body.status;
  return out;
}

function unknown(reason) {
  return { status: STATUS.UNKNOWN, reason };
}

function likely() {
  return { status: STATUS.LIKELY_AVAILABLE, reason: "no matching record, confirm with a registrar" };
}

function classify(domain, { status, body, type, redirected, empty }, base) {
  if (redirected) return unknown("unexpected RDAP redirect");
  // RFC 7480 section 5.3 allows no body. Verisign returns exactly zero
  // bytes with the RDAP media type for .com and .net misses. Limit this
  // exception to those exact services, matching zones and lookup shape.
  const zone = domain.split(".").pop();
  if (status === 404 && empty && ["com", "net"].includes(zone) &&
      domain.split(".").length === 2 && base === "https://rdap.verisign.com/" + zone + "/v1/" &&
      /^application\/rdap\+json(?:\s*;|$)/i.test(type)) return likely();
  const obj = body && typeof body === "object" && !Array.isArray(body);
  const code = obj && body.errorCode;
  if (status === 429 || code === 429) return unknown("registry rate limit");
  if (status >= 500) return unknown("registry server error");
  if (!obj || (type && !/^application\/(?:rdap\+)?json(?:\s*;|$)/i.test(type))) {
    return unknown("invalid RDAP response");
  }

  const names = ["ldhName", "unicodeName"].filter(key => Object.hasOwn(body, key));
  if (names.some(key => !sameName(body[key], domain))) return unknown("different domain in RDAP response");
  const restricted = { status: STATUS.RESTRICTED, reason: "registry explicitly restricts registration" };
  if (status === 200) {
    if (Object.hasOwn(body, "errorCode")) return unknown("embedded RDAP error");
    if (body.objectClassName !== "domain" || !names.length) return unknown("missing RDAP domain object");
    if ((body.status !== undefined && !strings(body.status)) ||
        ["events", "remarks", "entities"].some(key => body[key] !== undefined && !Array.isArray(body[key]))) {
      return unknown("malformed RDAP domain record");
    }
    const details = detailsFrom(body);
    const remarks = Array.isArray(body.remarks) ? body.remarks : [];
    const policy = remarks.some(item => strings(item?.description) &&
      item.description.some(line => reserved(line, domain)));
    if (!details.registered && (policy || details.registryStatus?.some(s => /^reserved$/i.test(s)))) {
      return restricted;
    }
    return { status: STATUS.TAKEN, reason: "matching RDAP domain record", ...details };
  }

  if (code !== status || (body.objectClassName !== undefined && body.objectClassName !== "error") ||
      (body.title !== undefined && typeof body.title !== "string") ||
      (body.description !== undefined && !strings(body.description)) ||
      (body.rdapConformance !== undefined && !strings(body.rdapConformance)) ||
      body.events || body.entities || body.status || body.domainSearchResults) {
    return unknown("invalid or conflicting RDAP error");
  }
  const lines = [body.title || "", ...(body.description || [])];
  const mentioned = lines.join(" ").match(/[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu) || [];
  if (mentioned.some(value => !sameName(value, domain))) return unknown("different name in RDAP error");
  const text = lines.join(" ").toLowerCase().replaceAll(domain, "domain").replace(/["']/g, "");
  if (/no rdap service|route|endpoint|\burl\b|\bpath\b|\btld\b|\bservice\b|unsupported|not supported|invalid|malformed|rate limit|too many|access denied|authori[sz]|authentication|permission|outside|not served|not authoritative|not managed|not in (?:this|our) (?:zone|registry)|temporar|server error/i.test(text)) {
    return unknown("registry could not answer the query");
  }
  if ([403, 404, 422, 451].includes(status) && lines.some(line => reserved(line, domain))) return restricted;
  if (status !== 404) return unknown("registry refused the query");
  if (/reserv|restrict|blocked|policy|prohibit|unavailable|not available|ineligible|forbidden|redact/i.test(text)) {
    return unknown("ambiguous registry policy");
  }

  // RFC 7480 section 5.3 permits an empty 404. Be more conservative: require
  // evidence of a negative domain lookup, not a web server's missing route.
  const rdap = body.rdapConformance?.includes("rdap_level_0") || /^application\/rdap\+json/i.test(type);
  const negative = /\b(?:domain(?: name)?(?: domain)?|object|record) (?:was |is )?(?:not found|does not exist|not registered)\b|\bno (?:such domain|domain (?:record|found)|matching domain|match for domain)\b/i;
  const standard = /^(?:404[: ]+)?not found[.!]?$/i;
  if ((negative.test(text) && !/[<>]/.test(text)) || (rdap && lines.filter(Boolean).every(s => standard.test(s.trim())) &&
      lines.some(Boolean))) {
    return likely();
  }
  return unknown("ambiguous registry 404");
}

module.exports = { STATUS, classify };
