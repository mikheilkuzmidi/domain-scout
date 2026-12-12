"use strict";

// Added words must be in the everyday list. A coined input may survive
// intact, but it never serves as evidence of an English word or relation.
const contexts = require("../data/contexts.json");
const primary = require("../data/primary.json");
const fs = require("fs");
const path = require("path");
const words = require("./words.js");

const AFFIX_PATH = path.join(__dirname, "..", "data", "affixes.json");

let affixCache = null;

function loadAffixes() {
  if (affixCache) return affixCache;
  const raw = JSON.parse(fs.readFileSync(AFFIX_PATH, "utf8"));
  const vocabulary = new Map();
  raw.prefixes.forEach((e, i) => vocabulary.set(e.word, { role: "prefix", index: i, note: e.note }));
  raw.suffixes.forEach((e, i) => {
    if (!vocabulary.has(e.word)) vocabulary.set(e.word, { role: "suffix", index: i, note: e.note });
  });
  affixCache = {
    prefixes: raw.prefixes,
    suffixes: raw.suffixes,
    themes: raw.themes,
    vocabulary,
  };
  assertVocabulary(affixCache);
  return affixCache;
}

/** Fails loudly rather than letting a non word reach a suggestion. */
function assertVocabulary(affixes) {
  const offenders = [];
  const check = (word, where) => {
    if (!words.isCommonWord(word) || !words.isEnglishWord(word)) {
      offenders.push(where + ": " + word);
    }
  };
  for (const entry of affixes.prefixes) check(entry.word, "prefix");
  for (const entry of affixes.suffixes) check(entry.word, "suffix");
  for (const [key, list] of Object.entries(affixes.themes)) {
    check(key, "theme key");
    for (const word of list) check(word, "theme[" + key + "]");
  }
  for (const { topic, heads, words, cues = [] } of contexts) {
    for (const word of [...heads, ...words, ...cues]) check(word, topic);
  }
  if (offenders.length) {
    throw new Error(
      "data/affixes.json contains tokens that are not in the everyday English word list: " +
        offenders.join(", ")
    );
  }
}

/**
 * A domain is a noun phrase, so a name is built from nouns and adjectives and
 * not from verbs. This one line is the difference between "moneysafety" and
 * "moneydefend", and between "polyread" and "polyglass": every discarded name
 * in that list came in through a verb sense of the head noun. Verb relations
 * stay in data/related.json because they are true and the audit can cite them;
 * they just do not become candidates.
 */
function usableForNaming(entry) {
  return entry.pos === "n" || entry.pos === "a";
}

const VOWELS = /[aeiouy]/;

/**
 * Rejects letter runs no English speaker can say. Applied to the whole name so
 * that a clean prefix joined to a clean term cannot produce an ugly seam.
 */
function isPronounceable(name) {
  if (name.length > 24) return false;
  if (/(.)\1\1/.test(name)) return false;
  if (/[^aeiouy]{5,}/.test(name)) return false;
  return VOWELS.test(name);
}

/**
 * Read an added chunk as real words. A curated token such as "hq" is taken
 * whole, because the segmenter deliberately refuses rare two letter pieces;
 * everything else has to survive segmentation into everyday English words.
 */
function readChunk(chunk, side, vocabulary) {
  if (vocabulary.has(chunk)) return [chunk];
  const pieces = words.segment(chunk);
  if (!pieces) {
    return { error: "the " + side + " part is not English: " + chunk };
  }
  for (const piece of pieces) {
    if (!words.isCommonWord(piece)) {
      return { error: "not an everyday English word: " + piece };
    }
  }
  return pieces;
}

/**
 * Explain a name as the term plus real words, or say why it does not qualify.
 * This is the gate every name that still contains the original term passes
 * through, and it is also what the audit output prints.
 */
function explain(name, term, options = {}) {
  const vocabulary = options.vocabulary || loadAffixes().vocabulary;
  const label = String(name).toLowerCase().replace(/\.[a-z.]+$/, "");
  const root = String(term).toLowerCase();
  if (!/^[a-z]+$/.test(label)) {
    return { ok: false, reason: "not plain letters" };
  }
  const at = label.indexOf(root);
  if (at === -1) return { ok: false, reason: "does not contain the term" };

  const before = label.slice(0, at);
  const after = label.slice(at + root.length);
  const parts = [];

  let head = [];
  let tail = [];
  if (before) {
    head = readChunk(before, "before", vocabulary);
    if (head.error) return { ok: false, reason: head.error };
  }
  if (after) {
    tail = readChunk(after, "after", vocabulary);
    if (tail.error) return { ok: false, reason: tail.error };
  }

  for (const piece of head) parts.push({ text: piece, kind: "word" });
  const rootParts = words.segment(root);
  parts.push({ text: root, kind: "term", reads: rootParts });
  for (const piece of tail) parts.push({ text: piece, kind: "word" });

  if (!isPronounceable(label)) {
    return { ok: false, reason: "hard to pronounce" };
  }
  return { ok: true, parts, label };
}

/**
 * The same gate for a name that no longer contains the term, which is what a
 * substitution produces: earlystay becomes earlyrest, and "earlyrest" does not
 * contain "earlystay" anywhere. explain() cannot judge those, because its first
 * act is to locate the term inside the name.
 *
 * The standard is not lowered, it is the same standard applied differently:
 * every piece of the name has to be an everyday English word, and the whole
 * thing has to be sayable.
 */
function explainComposite(name, options = {}) {
  const vocabulary = options.vocabulary || loadAffixes().vocabulary;
  const label = String(name).toLowerCase().replace(/\.[a-z.]+$/, "");
  if (!/^[a-z]+$/.test(label)) {
    return { ok: false, reason: "not plain letters" };
  }
  const pieces = readChunk(label, "whole", vocabulary);
  if (pieces.error) return { ok: false, reason: pieces.error };
  if (!isPronounceable(label)) {
    return { ok: false, reason: "hard to pronounce" };
  }
  return {
    ok: true,
    parts: pieces.map((piece) => ({ text: piece, kind: "word" })),
    label,
  };
}

/** A readable breakdown such as "get + early + stay". */
function breakdown(explained) {
  return explained.parts
    .map((p) => (p.kind === "term" && p.reads ? p.reads.join(" + ") : p.text))
    .join(" + ");
}

/**
 * The head noun of a term, which in an English compound is the last word:
 * "earlystay" is a kind of stay, not a kind of early. Everything relatedness
 * driven hangs off this, for the same reason the curated theme words always
 * did: reading themes off every part instead produced "earlystaybird", which is
 * three words that do not add up to anything.
 */
function readTerm(term) {
  let readings = words.segment(term) || [];
  // Prefer "book + room" over a rare dictionary entry for "bookroom".
  if (readings.length === 1 && !words.isCommonWord(term)) {
    for (let i = 3; i <= term.length - 3; i++) {
      const parts = [term.slice(0, i), term.slice(i)];
      if (parts.every(words.isCommonWord) && contexts.some(c => c.heads.includes(parts[1]))) {
        readings = parts;
        break;
      }
    }
  }
  return {
    readings,
    head: readings.length ? readings[readings.length - 1] : "",
    modifiers: readings.slice(0, -1),
  };
}

/**
 * Theme words for the head noun, falling back through earlier parts only when
 * the head noun has no theme of its own.
 */
function themeWordsFor(term, affixes) {
  const { readings } = readTerm(term);
  if (!readings.length) return [];
  for (let i = readings.length - 1; i >= 0; i -= 1) {
    const list = affixes.themes[readings[i]];
    if (Array.isArray(list)) return list.slice();
  }
  return [];
}

// A modifier can disambiguate the same head: staff pay and fast pay have
// different uses. Never present an editorial choice as a WordNet synonym.
function contextFor(head, modifiers) {
  const groups = contexts.filter(group => group.heads.includes(head));
  return groups.find(group => group.cues?.some(word => modifiers.includes(word))) ||
    groups.find(group => !group.cues);
}

function provenance(candidate) {
  const { addedWord, relatedTo, pattern, relation, topic } = candidate;
  if (relation) {
    return "WordNet: " + addedWord + " " + words.RELATION_NAMES[relation] + " " + relatedTo;
  }
  if (topic) return topic + " word for " + relatedTo;
  if (pattern === "theme") return "theme word for " + relatedTo;
  return loadAffixes().vocabulary.get(addedWord)?.note || "";
}

// Lower is better. Short names get a head start, especially when the word
// boundary is easy to say. Keep room for several ways of keeping the root.
function score(candidate) {
  const { pattern, label, sourceIndex, topic, addedWord } = candidate;
  const base = { prefix: 3, suffix: 4, theme: 1 }[pattern] ?? (topic ? 0 : 3);
  const support = topic && candidate.relation ? -2.5 : 0;
  const seam = /[^aeiouy]{4}|[aeiou]{3}/.test(label) ? 3 : 0;
  const length = label.length + Math.max(0, label.length - 12) * 0.6;
  const penalty = addedWord === "hq" ? 3 : 0;
  return base + support + sourceIndex * 1.2 + length + seam + penalty;
}

function variant(word) {
  return word.replace(/(.)\1/g, "$1").replace(/(?:ing|s)$/, "");
}

// A short run of one pattern is useful. A page of near-identical prefixes
// hides the other options. Re-rank after each pick, with stable tie breaks.
function diverse(pool, limit, root) {
  const result = [];
  const used = new Set([variant(root)]);
  const counts = new Map();
  while (pool.length && result.length < limit) {
    let best = null;
    let lowest = Infinity;
    for (const candidate of pool) {
      if (used.has(variant(candidate.label))) continue;
      const family = candidate.family;
      const count = counts.get(family) || 0;
      const value = candidate.score + count * 2 + (result.at(-1)?.family === family ? 2 : 0);
      if (value < lowest || (value === lowest && candidate.label < best.label)) {
        best = candidate;
        lowest = value;
      }
    }
    if (!best) break;
    used.add(variant(best.label));
    counts.set(best.family, (counts.get(best.family) || 0) + 1);
    result.push(best);
  }
  return result;
}

function suggest(term, options = {}) {
  const root = String(term).toLowerCase().trim();
  if (!/^[a-z]+$/.test(root) || root.length > 24) return [];
  const affixes = loadAffixes();
  const { head, modifiers, readings } = readTerm(root);
  const topic = contextFor(head, modifiers);
  const pool = [];
  const seen = new Set([root]);

  function add(label, pattern, addedWord, sourceIndex, extra = {}) {
    if (seen.has(label) || readings.includes(addedWord)) return;
    const explained = label.includes(root) ? explain(label, root) : explainComposite(label);
    if (!explained.ok) return;
    seen.add(label);
    const candidate = {
      label, pattern, addedWord, sourceIndex,
      parts: explained.parts, reads: breakdown(explained),
      relation: null, pos: null, relatedTo: null, ...extra,
    };
    candidate.why = provenance(candidate);
    candidate.family = pattern.endsWith("swap") ? "swap" : pattern;
    candidate.score = score(candidate);
    pool.push(candidate);
  }

  const related = words.related(head).filter(entry => usableForNaming(entry) &&
    ["s", "n"].includes(entry.relation));
  const stem = modifiers.join("");
  const choices = topic ? topic.words : related.filter(entry => {
    // Outside a known topic, require the primary reading and corroboration
    // from the other direction. Avoid stray associations from rare senses.
    const key = [entry.relation, entry.pos, entry.word].join(":");
    return primary[head]?.includes(key) && words.commonRank(entry.word) > 400 &&
      words.related(entry.word).some(back => back.word === head && back.pos === entry.pos &&
        back.relation === (entry.relation === "s" ? "s" : "b"));
  }).map(entry => entry.word);

  choices.forEach((word, index) => {
    const entry = related.find(item => item.word === word);
    const pattern = !entry ? "context swap" : entry.relation === "s" ? "synonym swap" : "narrower swap";
    add(stem + word, pattern, word, index, {
      topic: topic?.topic, relatedTo: head, relation: entry?.relation || null, pos: entry?.pos || null,
    });
  });

  themeWordsFor(root, affixes).forEach((word, i) =>
    add(root + word, "theme", word, i, { relatedTo: head }));
  affixes.prefixes.forEach(({ word }, i) => {
    if (["book", "visit"].includes(word) && !["lodging", "travel"].includes(topic?.topic)) return;
    add(word + root, "prefix", word, i);
  });
  affixes.suffixes.forEach(({ word }, i) => add(root + word, "suffix", word, i));
  return diverse(pool, options.limit ?? 40, root);
}

module.exports = {
  suggest, explain, explainComposite, breakdown, isPronounceable, loadAffixes,
  assertVocabulary, readTerm, provenance, usableForNaming, score,
};
