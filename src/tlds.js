"use strict";

/**
 * Which TLDs to put the exact term against.
 *
 * Every entry below was checked against the IANA RDAP bootstrap registry, so
 * these are real zones rather than a wish list. Four of them (.io .me .sh .de)
 * answer through the verified endpoints in data/rdap-overrides.json. Two
 * popular ones, .co and .us, publish no RDAP service that anyone can reach for
 * free, so this tool reports them as unknown rather than guessing. They are
 * still on the list, because "nobody will tell us" is a useful answer and
 * hiding the row would quietly pretend the TLD does not exist.
 */

const words = require("./words.js");

/** The default sweep: what a founder actually considers for a brand. */
const CORE = [
  "com", "net", "org", "co", "io", "ai", "app", "dev",
  "xyz", "me", "site", "online", "store", "shop", "tech", "cloud",
  "studio", "club", "live", "today", "space", "works", "team", "group",
];

/** Added by --all, for a wider sweep. */
const EXTRA = [
  "biz", "info", "inc", "ltd", "company", "digital", "systems", "agency",
  "world", "life", "house", "place", "host", "link", "page", "fyi",
  "zone", "ninja", "build", "guru", "media", "design", "email", "tools",
  "services", "solutions", "network", "one", "pro", "tv", "fm", "sh",
  "de", "fr", "nl", "uk", "ca", "us", "in", "id", "ly", "cc", "to",
];

/**
 * TLDs that mean something for this particular term. Keyed on the head noun of
 * the term, the same way suggestion themes are, so "earlystay" pulls in the
 * hospitality zones and a fintech term does not.
 */
const THEME_TLDS = {
  stay: ["hotels", "travel", "rentals", "homes", "house", "vacations"],
  hotel: ["hotels", "travel", "rentals", "holiday"],
  travel: ["travel", "hotels", "tours", "holiday", "guide"],
  home: ["homes", "house", "rentals", "apartments"],
  food: ["restaurant", "kitchen", "cafe", "menu"],
  health: ["health", "care", "clinic"],
  learn: ["education", "school", "academy", "courses"],
  pay: ["money", "finance", "bank"],
  work: ["jobs", "careers", "work"],
  job: ["jobs", "careers"],
  shop: ["shop", "store", "market"],
  build: ["build", "construction", "tools"],
  music: ["music", "audio", "band"],
  photo: ["photography", "photos", "gallery"],
  game: ["games"],
  news: ["news", "media", "press"],
  car: ["cars", "auto", "rentals"],
};

function themeTldsFor(term) {
  const readings = words.segment(term) || [];
  for (let i = readings.length - 1; i >= 0; i -= 1) {
    const list = THEME_TLDS[readings[i]];
    if (list) return list.slice();
  }
  return [];
}

/**
 * Build the ordered, de-duplicated TLD list for one term.
 * options.only replaces the list entirely, options.all adds the wide sweep.
 */
function resolveTlds(term, options = {}) {
  if (options.only && options.only.length) {
    return dedupe(options.only.map(clean));
  }
  const list = CORE.concat(themeTldsFor(term));
  if (options.all) list.push(...EXTRA);
  return dedupe(list.map(clean));
}

function clean(tld) {
  return String(tld).toLowerCase().trim().replace(/^\./, "");
}

function dedupe(list) {
  const seen = new Set();
  const out = [];
  for (const tld of list) {
    if (!tld || seen.has(tld)) continue;
    seen.add(tld);
    out.push(tld);
  }
  return out;
}

module.exports = { CORE, EXTRA, THEME_TLDS, resolveTlds, themeTldsFor };
