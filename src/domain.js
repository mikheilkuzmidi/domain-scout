"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { domainToASCII } = require("node:url");
const { isIP } = require("node:net");

const rules = new Set();
const roots = new Set();
for (const line of fs.readFileSync(path.join(__dirname, "../data/icann.dat"), "utf8").split(/\r?\n/)) {
  if (!line || line.startsWith("//")) continue;
  const prefix = line.match(/^(!|\*\.)?/)[0];
  const name = domainToASCII(line.slice(prefix.length));
  if (!name) throw new Error("Invalid ICANN rule: " + line);
  rules.add(prefix + name);
  roots.add(name.split(".").pop());
}

// Use the URL implementation's IDNA conversion, but reject URL delimiters,
// IP literals and invalid DNS labels before they can become lookup targets.
function asciiName(input) {
  const raw = String(input).replace(/[\u3002\uff0e\uff61]/g, ".").replace(/\.$/, "");
  if (/[\s%/\\?#@:\x00-\x1f\x7f]/.test(raw)) throw new Error("Invalid hostname");
  // A temporary alphabetic suffix keeps numeric labels out of IPv4 parsing.
  const host = domainToASCII(raw + ".invalid").slice(0, -8);
  if (!host || host.length > 253 || isIP(host) ||
      host.split(".").some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error("Invalid domain or label length");
  }
  return host;
}

// Longest ICANN match wins, except for an explicit exception such as !www.ck.
function suffixOf(name) {
  const labels = name.split(".");
  const root = labels.at(-1);
  if (!roots.has(root)) throw new Error("Unknown domain suffix: ." + root);
  for (let i = 0; i < labels.length; i++) {
    const tail = labels.slice(i).join(".");
    const parent = labels.slice(i + 1).join(".");
    if (rules.has("!" + tail)) return parent;
    if (rules.has(tail) || rules.has("*." + parent)) return tail;
  }
  return root;
}

function parseSuffix(text) {
  const suffix = asciiName(text.trim().replace(/^\./, ""));
  if (suffixOf(suffix) !== suffix) throw new Error("Expected a public suffix: " + suffix);
  return suffix;
}

function parseTerm(input) {
  const text = String(input || "").trim();
  const absolute = /^https?:\/\//i.test(text);
  const authority = text.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0];
  if (!authority || /[@\\%]/.test(authority) || /[\x00-\x1f\x7f]/.test(text)) {
    throw new Error("Use a term, domain or HTTP(S) URL without credentials");
  }
  const [hostname, port, extra] = authority.split(":");
  if (extra !== undefined || (port !== undefined && (!/^\d+$/.test(port) || Number(port) > 65535))) {
    throw new Error("Invalid URL or port");
  }
  const host = asciiName(hostname);
  if (!host.includes(".")) {
    if (absolute || authority !== text || port !== undefined || hostname.endsWith(".")) {
      throw new Error("A URL needs a registrable domain");
    }
    return { term: host, wantedTld: "com" };
  }
  const wantedTld = suffixOf(host);
  if (host === wantedTld) throw new Error("A public suffix needs a domain label");
  const term = host.slice(0, -wantedTld.length - 1).split(".").at(-1);
  return { term, wantedTld };
}

module.exports = { asciiName, parseTerm, parseSuffix, suffixOf };
