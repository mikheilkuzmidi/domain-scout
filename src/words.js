"use strict";

/**
 * Word data access.
 *
 * Two vendored lists back every "is this a real word" decision in this tool:
 *   data/words-english.txt  broad English dictionary, used as the yes/no gate
 *   data/words-common.txt   frequency ordered everyday English, used for
 *                           generation and for ranking, so suggestions are
 *                           built from words people actually recognise
 *
 * A third file answers a different question. words-common.txt says whether a
 * word is real; it says nothing about whether one word has anything to do with
 * another, which is what "suggest me a better name" actually needs:
 *   data/related.json       word to related words, derived from WordNet by
 *                           scripts/build-related.js and committed, so nothing
 *                           is fetched at install time or at runtime
 *
 * Nothing in this tool invents letters. A token is usable only if it appears in
 * one of these lists. There is no hand written allowlist of extra tokens,
 * because every word the generator needs already lives in the common list, and
 * src/suggest.js asserts exactly that at load time. The relatedness map is held
 * to the same rule: assertRelated() below rejects the whole file if any value
 * in it is not an everyday English word.
 */

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
const ENGLISH_PATH = path.join(DATA_DIR, "words-english.txt");
const COMMON_PATH = path.join(DATA_DIR, "words-common.txt");
const RELATED_PATH = path.join(DATA_DIR, "related.json");

let cache = null;
let relatedCache = null;

function load() {
  if (cache) return cache;
  const english = new Set(
    fs.readFileSync(ENGLISH_PATH, "utf8").split("\n").filter(Boolean)
  );
  const commonList = fs
    .readFileSync(COMMON_PATH, "utf8")
    .split("\n")
    .filter(Boolean);
  const rank = new Map();
  commonList.forEach((word, index) => {
    if (!rank.has(word)) rank.set(word, index + 1);
  });
  for (const word of commonList) english.add(word);
  cache = { english, commonList, rank };
  return cache;
}

function isEnglishWord(word) {
  if (!word) return false;
  return load().english.has(word.toLowerCase());
}

function isCommonWord(word) {
  if (!word) return false;
  return load().rank.has(word.toLowerCase());
}

/** 1 is the most frequent word in the list. Infinity means not in the list. */
function commonRank(word) {
  if (!word) return Infinity;
  const found = load().rank.get(word.toLowerCase());
  return found === undefined ? Infinity : found;
}

function commonWords() {
  return load().commonList;
}

/** Two letter fragments are only ever accepted if they are very frequent. */
const TWO_LETTER_LIMIT = 1200;

/**
 * PART_PENALTY is the cost of introducing one more piece into a reading. It has
 * to be larger than the familiarity bonus a short word can earn, otherwise the
 * segmenter shreds ordinary words into frequent scraps: with a small penalty
 * "best" reads as "be" plus "st" because two familiar fragments outscore one
 * four letter word. Keeping it at 18 makes the longest honest reading win.
 */
const PART_PENALTY = 18;

function wordScore(word) {
  const length = word.length;
  if (length < 2) return null;
  if (!isEnglishWord(word)) return null;
  const rank = commonRank(word);
  if (length === 2 && rank > TWO_LETTER_LIMIT) return null;
  if (length === 3 && rank === Infinity) return null;
  const familiarity = rank === Infinity ? 0 : 22 - Math.min(18, rank / 550);
  return length * length + familiarity - PART_PENALTY;
}

/**
 * Split a run of letters into real words, preferring the reading a human would
 * pick: few parts, long parts, familiar parts. Returns null when the string
 * cannot be read as English at all.
 */
function segment(term) {
  const text = String(term || "").toLowerCase();
  if (!/^[a-z]+$/.test(text)) return null;
  const n = text.length;
  const best = new Array(n + 1).fill(null);
  best[0] = { score: 0, parts: [] };
  for (let end = 1; end <= n; end += 1) {
    for (let start = 0; start < end; start += 1) {
      const from = best[start];
      if (!from) continue;
      const piece = text.slice(start, end);
      const score = wordScore(piece);
      if (score === null) continue;
      const total = from.score + score;
      if (!best[end] || total > best[end].score) {
        best[end] = { score: total, parts: from.parts.concat(piece) };
      }
    }
  }
  return best[n] ? best[n].parts : null;
}

/** True when the whole string reads as one or more real English words. */
function readsAsEnglish(term) {
  return segment(term) !== null;
}

/**
 * How a related word earned its place, in words a reader can check. The codes
 * are the ones scripts/build-related.js writes.
 */
const PART_OF_SPEECH = { n: "noun", v: "verb", a: "adjective" };

const RELATION_NAMES = {
  s: "means much the same as",
  n: "is a kind of",
  t: "is related to",
  b: "is broader than",
};

function loadRelated() {
  if (relatedCache) return relatedCache;
  const raw = JSON.parse(fs.readFileSync(RELATED_PATH, "utf8"));
  const map = new Map();
  for (const [word, entries] of Object.entries(raw)) {
    const parsed = [];
    for (const entry of entries) {
      // relation:partOfSpeech:word, for example "n:n:inn": a narrower noun.
      const [relation, pos, related] = entry.split(":");
      parsed.push({ word: related, relation, pos, index: parsed.length });
    }
    map.set(word, parsed);
  }
  relatedCache = map;
  assertRelated(map);
  return map;
}

/**
 * The same loud failure assertVocabulary() gives the curated affixes, applied
 * to a file with fifty thousand entries in it. A generated data file is exactly
 * the kind of thing that drifts quietly, and a suggestion built on a word that
 * is not in the everyday list would break the one promise this tool makes.
 */
function assertRelated(map) {
  const offenders = [];
  for (const [word, entries] of map) {
    if (!isCommonWord(word)) offenders.push("key " + word);
    for (const entry of entries) {
      if (!RELATION_NAMES[entry.relation]) {
        offenders.push(word + " -> unknown relation " + entry.relation);
      }
      if (!PART_OF_SPEECH[entry.pos]) {
        offenders.push(word + " -> unknown part of speech " + entry.pos);
      }
      if (!isCommonWord(entry.word)) offenders.push(word + " -> " + entry.word);
      if (offenders.length > 8) break;
    }
    if (offenders.length > 8) break;
  }
  if (offenders.length) {
    throw new Error(
      "data/related.json disagrees with the everyday English word list: " +
        offenders.join(", ") +
        ". Rebuild it with: node scripts/build-related.js"
    );
  }
}

/**
 * Words related to this one, best first. Empty for a word WordNet has never
 * heard of, which is the normal case for a coined term, and the caller falls
 * back to the curated affixes rather than inventing anything.
 */
function related(word) {
  if (!word) return [];
  const found = loadRelated().get(String(word).toLowerCase());
  return found ? found.slice() : [];
}

module.exports = {
  isEnglishWord,
  isCommonWord,
  commonRank,
  commonWords,
  segment,
  readsAsEnglish,
  wordScore,
  related,
  assertRelated,
  RELATION_NAMES,
  PART_OF_SPEECH,
  ENGLISH_PATH,
  COMMON_PATH,
  RELATED_PATH,
};
