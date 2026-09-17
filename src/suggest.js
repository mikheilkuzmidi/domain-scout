"use strict";

/**
 * Real word alternatives.
 *
 * The rule, stated precisely: a suggestion is built only from ordinary English
 * words. Nothing here drops a vowel, swaps a letter for a lookalike, or coins a
 * syllable. "Ordinary English word" is decided by data, not by taste: a token
 * counts only if it appears in data/words-common.txt, the frequency ordered
 * everyday word list. Every finished name is then read back with segment() and
 * has to survive that reading, so a name cannot sneak through by accident.
 *
 * Where the words come from, in the order they are preferred.
 *
 *   1. The curated theme list for the head noun (data/affixes.json). Twenty
 *      four head nouns, hand written, and better than anything derived: it
 *      knows that a "stay" wants "hotels", "rooms", "suites", "booking", which
 *      is editorial knowledge no lexical database holds.
 *   2. Substitution of the head noun with a word that means the same thing, from
 *      data/related.json: earlystay becomes earlyrest. This is the pattern that
 *      makes a suggestion read as a choice rather than a bolted on suffix, and
 *      nothing in the earlier version of this file could produce it.
 *   3. Substitution with a narrower word. A narrower word is more concrete and
 *      concrete words make better names: hotel yields inn, resort, spa, lodge.
 *   4. The curated prefixes and suffixes: get, try, join, hq, hub, labs.
 *   5. A related word appended, which is the generalised form of a theme word.
 *
 * Tiers 1 and 4 are the seventy curated tokens the tool has always used. They
 * are kept because they are good, not out of sentiment; what they are not is
 * sufficient, since they cover twenty four head nouns out of nearly ten
 * thousand. Tiers 2, 3 and 5 reach the other 5,657 words WordNet knows about.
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
  const readings = words.segment(term) || [];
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
    if (list) return list.slice();
  }
  return [];
}

// Lower is better throughout.
//
// The pattern base is the editorial ranking of the five sources, and it is the
// biggest term in the score because which pattern a name came from predicts its
// quality better than anything measurable about the name itself.
const PATTERN_BASE = {
  theme: 0,
  "synonym swap": 2,
  "narrower swap": 4,
  prefix: 6,
  "related suffix": 14,
  suffix: 16,
};

// How much a relation is trusted. Same ordering as the build script, restated
// here because this is where it costs something.
const RELATION_PENALTY = { s: 0, n: 2, t: 7, b: 14 };

// A word this common is a function word or an auxiliary: be, get, do, go, act.
// Appended to a term it produces staybe and stayact, which are not names. The
// curated tokens are exempt, because "get" and "my" were chosen deliberately
// and getcalendly.com is a real pattern that works.
const TOO_GENERIC_RANK = 400;
const TOO_GENERIC_PENALTY = 9;

// One point per character. It used to be 1.5, which was harmless while every
// candidate contained the whole term and they were all roughly the same length.
// Substitutions are much shorter, so at 1.5 a nine letter swap beat a fifteen
// letter theme name by nine points before either pattern had said anything, and
// length decided the whole ranking. At 1.0 the pattern leads and length orders
// names within a pattern, which is the intended reading.
const LENGTH_WEIGHT = 1.0;

function score(candidate) {
  let total =
    (PATTERN_BASE[candidate.pattern] || 0) +
    candidate.sourceIndex * 1.5 +
    candidate.label.length * LENGTH_WEIGHT;
  if (candidate.relation) {
    total += RELATION_PENALTY[candidate.relation] || 0;
    if (words.commonRank(candidate.addedWord) < TOO_GENERIC_RANK) {
      total += TOO_GENERIC_PENALTY;
    }
  }
  return total;
}

/**
 * Why a candidate's added word is related to the term, in a sentence. Printed
 * by the audit and shown beside the name in the interactive view, because a
 * suggestion the reader cannot account for is a suggestion they will not trust.
 */
function provenance(candidate) {
  if (!candidate.relation) {
    const entry = loadAffixes().vocabulary.get(candidate.addedWord);
    return entry && entry.note ? entry.note : "";
  }
  const verb = words.RELATION_NAMES[candidate.relation];
  const pos = words.PART_OF_SPEECH[candidate.pos] || "";
  return (
    candidate.addedWord +
    " " +
    verb +
    " " +
    candidate.relatedTo +
    (pos ? " (" + pos + ")" : "")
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
  const { head, modifiers } = readTerm(root);

  const add = (label, pattern, addedWord, sourceIndex, extra = {}) => {
    if (seen.has(label)) return;
    // A name that still contains the term is explained against the term, so the
    // breakdown can say "get + early + stay". A substitution no longer contains
    // it and is explained as a composite of real words instead.
    const explained = label.includes(root)
      ? explain(label, root, { vocabulary: affixes.vocabulary })
      : explainComposite(label, { vocabulary: affixes.vocabulary });
    if (!explained.ok) return;
    seen.add(label);
    const candidate = {
      label,
      pattern,
      addedWord,
      sourceIndex,
      parts: explained.parts,
      reads: breakdown(explained),
      relation: extra.relation || null,
      pos: extra.pos || null,
      relatedTo: extra.relatedTo || null,
    };
    candidate.why = provenance(candidate);
    out.push(candidate);
  };

  // 1. Curated theme words for the head noun.
  themeWordsFor(root, affixes).forEach((word, i) => add(root + word, "theme", word, i));

  // 2 and 3. Swap the head noun for a word that means the same thing, or for a
  // narrower one. The modifiers are kept, which is what preserves the sense of
  // the original name: early + stay becomes early + rest, not rest on its own.
  if (head) {
    const prefix = modifiers.join("");
    words.related(head).forEach((entry) => {
      if (!usableForNaming(entry)) return;
      if (entry.relation !== "s" && entry.relation !== "n") return;
      const pattern = entry.relation === "s" ? "synonym swap" : "narrower swap";
      add(prefix + entry.word, pattern, entry.word, entry.index, {
        relation: entry.relation,
        pos: entry.pos,
        relatedTo: head,
      });
    });
  }

  // 4. The curated prefixes and suffixes.
  affixes.prefixes.forEach((entry, i) => add(entry.word + root, "prefix", entry.word, i));
  affixes.suffixes.forEach((entry, i) => add(root + entry.word, "suffix", entry.word, i));

  // 5. A related word appended, the generalised form of a theme word. Sister
  // terms earn their keep here: they are too loose to swap in for the head
  // noun, but beside the whole term they read as a category.
  if (head) {
    words.related(head).forEach((entry) => {
      if (!usableForNaming(entry)) return;
      add(root + entry.word, "related suffix", entry.word, entry.index, {
        relation: entry.relation,
        pos: entry.pos,
        relatedTo: head,
      });
    });
  }

  out.sort((a, b) => {
    const byScore = score(a) - score(b);
    // Alphabetical tie break, so two names of equal merit do not swap places
    // between runs and the ordering can be tested.
    return byScore !== 0 ? byScore : a.label < b.label ? -1 : 1;
  });
  return out.slice(0, limit);
}

module.exports = {
  suggest,
  explain,
  explainComposite,
  breakdown,
  isPronounceable,
  loadAffixes,
  assertVocabulary,
  readTerm,
  provenance,
  usableForNaming,
  score,
};
