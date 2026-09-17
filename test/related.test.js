"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const words = require("../src/words.js");
const build = require("../scripts/build-related.js");

test("the relatedness map agrees with the everyday word list", () => {
  // words.related() runs this assertion on first use. A generated data file is
  // exactly the kind of thing that drifts quietly, and a suggestion built on a
  // word outside the list would break the one promise this tool makes.
  assert.doesNotThrow(() => words.related("hotel"));
});

test("every relation is one of the four this tool understands", () => {
  const raw = JSON.parse(fs.readFileSync(words.RELATED_PATH, "utf8"));
  const seen = new Set();
  for (const entries of Object.values(raw)) {
    for (const entry of entries) {
      const [relation, pos] = entry.split(":");
      seen.add(relation + ":" + pos);
    }
  }
  for (const pair of seen) {
    const [relation, pos] = pair.split(":");
    assert.ok(words.RELATION_NAMES[relation], "unknown relation " + relation);
    assert.ok(words.PART_OF_SPEECH[pos], "unknown part of speech " + pos);
  }
});

test("a word is never related to itself", () => {
  for (const word of ["hotel", "money", "room", "guard", "domain"]) {
    for (const entry of words.related(word)) {
      assert.notStrictEqual(entry.word, word, word + " relates to itself");
    }
  }
});

test("relations arrive strongest first", () => {
  // Order carries meaning: src/suggest.js uses the position in this list as
  // part of the score, so a shuffled file would quietly change every ranking.
  const order = { s: 0, n: 1, t: 2, b: 3 };
  for (const word of ["hotel", "money", "guard", "clean", "domain"]) {
    const codes = words.related(word).map((e) => order[e.relation]);
    for (let i = 1; i < codes.length; i += 1) {
      assert.ok(codes[i] >= codes[i - 1], word + " is out of order at " + i);
    }
  }
});

test("the hotel entry is the one that has to be right", () => {
  // The whole reason for vendoring WordNet: a narrower noun is a better name
  // than anything the curated seventy token list could offer for this word.
  const related = words.related("hotel").map((e) => e.word);
  for (const wanted of ["inn", "resort", "lodge"]) {
    assert.ok(related.includes(wanted), "hotel should relate to " + wanted);
  }
});

test("proper nouns and two letter lemmas are kept out", () => {
  const raw = JSON.parse(fs.readFileSync(words.RELATED_PATH, "utf8"));
  for (const [word, entries] of Object.entries(raw)) {
    assert.ok(build.usableLemma(word), "unusable key: " + word);
    for (const entry of entries) {
      const related = entry.split(":")[2];
      assert.ok(build.usableLemma(related), word + " -> unusable " + related);
    }
  }
});

test("WordNet's syntactic markers are stripped from a lemma", () => {
  assert.strictEqual(build.cleanLemma("abaxial(a)"), "abaxial");
  assert.strictEqual(build.cleanLemma("Hotel"), "hotel");
  assert.strictEqual(build.cleanLemma("hotel_room"), "hotel_room");
  // Underscored entries survive cleaning and are dropped by usableLemma, which
  // is the right division of labour: cleaning does not decide policy.
  assert.strictEqual(build.usableLemma("hotel_room"), false);
});
