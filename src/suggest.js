"use strict";

/**
 * Real word alternatives.
 *
 * The rule the owner asked for, stated precisely: a suggestion is the original
 * term with one ordinary English word attached, or two ordinary English words
 * joined. Nothing else is allowed. In particular this generator never drops a
 * vowel, never swaps a letter for a lookalike, and never coins a syllable.
 *
 * "Ordinary English word" is decided by data, not by taste. A token counts only
 * if it appears in data/words-common.txt, the frequency ordered everyday word
 * list of roughly ten thousand entries. That list is also the gate on the
 * curated affixes in data/affixes.json: assertVocabulary() runs at load time
 * and throws if any affix has drifted out of the list, so the vocabulary cannot
 * silently grow invented parts.
 *
 * Every suggestion that leaves this module carries its own breakdown, so the
 * report can show the reader exactly which real words it is made of.
 */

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
  if (offenders.length) {
    throw new Error(
      "data/affixes.json contains tokens that are not in the everyday English word list: " +
        offenders.join(", ")
    );
  }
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
 * Explain a name as the term plus real words, or say why it does not qualify.
 * This is the single gate every suggestion passes through, and it is also what
 * the audit output prints.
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

  // Read an added chunk as real words. A curated token such as "hq" is taken
  // whole, because the segmenter deliberately refuses rare two letter pieces;
  // everything else has to survive segmentation into everyday English words.
  const readChunk = (chunk, side) => {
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
  };

  let head = [];
  let tail = [];
  if (before) {
    head = readChunk(before, "before");
    if (head.error) return { ok: false, reason: head.error };
  }
  if (after) {
    tail = readChunk(after, "after");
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

/** A readable breakdown such as "get + early + stay". */
function breakdown(explained) {
  return explained.parts
    .map((p) => (p.kind === "term" && p.reads ? p.reads.join(" + ") : p.text))
    .join(" + ");
}

/**
 * Theme words hang off the head noun, which in an English compound is the last
 * word: "earlystay" is a kind of stay, not a kind of early. Reading themes off
 * every part instead produced "earlystaybird", which is three words that do not
 * add up to anything. Earlier parts are only consulted when the head noun has
 * no theme of its own.
 */
function themeWordsFor(term, affixes) {
  const readings = words.segment(term) || [];
  if (!readings.length) return [];
  for (let i = readings.length - 1; i >= 0; i -= 1) {
    const list = affixes.themes[readings[i]];
    if (list) return list.slice();
  }
  return [];
}

const PATTERN_BASE = { prefix: 0, "theme suffix": 0, suffix: 6 };

/**
 * Lower is better. Two signals only, both honest: where the added word sits in
 * the curated list, which is written in editorial priority order, and how long
 * the finished name is, because a domain someone has to read out loud should be
 * short. No hidden cleverness, so the ranking can be argued with.
 */
function score(candidate) {
  return (
    (PATTERN_BASE[candidate.pattern] || 0) +
    candidate.affixIndex * 2 +
    candidate.label.length * 1.5
  );
}

/**
 * Build real word .com alternatives for a term. Returns candidates in rank
 * order, each one already explained and ready to be checked against RDAP.
 */
function suggest(term, options = {}) {
  const root = String(term).toLowerCase().trim();
  const affixes = loadAffixes();
  const limit = options.limit || 40;
  const seen = new Set([root]);
  const out = [];

  const add = (label, pattern, addedWord, affixIndex) => {
    if (seen.has(label)) return;
    const explained = explain(label, root, { vocabulary: affixes.vocabulary });
    if (!explained.ok) return;
    seen.add(label);
    out.push({
      label,
      pattern,
      addedWord,
      affixIndex,
      parts: explained.parts,
      reads: breakdown(explained),
    });
  };

  themeWordsFor(root, affixes).forEach((word, i) => add(root + word, "theme suffix", word, i));
  affixes.prefixes.forEach((entry, i) => add(entry.word + root, "prefix", entry.word, i));
  affixes.suffixes.forEach((entry, i) => add(root + entry.word, "suffix", entry.word, i));

  out.sort((a, b) => score(a) - score(b));
  return out.slice(0, limit);
}

module.exports = {
  suggest,
  explain,
  breakdown,
  isPronounceable,
  loadAffixes,
  assertVocabulary,
};
