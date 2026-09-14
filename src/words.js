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
 * Nothing in this tool invents letters. A token is usable only if it appears in
 * one of these two lists. There is no hand written allowlist of extra tokens,
 * because every word the generator needs already lives in the common list, and
 * src/suggest.js asserts exactly that at load time.
 */

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");
const ENGLISH_PATH = path.join(DATA_DIR, "words-english.txt");
const COMMON_PATH = path.join(DATA_DIR, "words-common.txt");

let cache = null;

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

module.exports = {
  isEnglishWord,
  isCommonWord,
  commonRank,
  commonWords,
  segment,
  readsAsEnglish,
  wordScore,
  ENGLISH_PATH,
  COMMON_PATH,
};
