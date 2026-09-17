"use strict";

const test = require("node:test");
const assert = require("node:assert");
const suggest = require("../src/suggest.js");
const words = require("../src/words.js");

test("the curated vocabulary is all everyday English", () => {
  // loadAffixes throws if any affix or theme word left the common word list.
  const affixes = suggest.loadAffixes();
  assert.doesNotThrow(() => suggest.assertVocabulary(affixes));
});

test("the owner's examples are produced", () => {
  const labels = suggest.suggest("earlystay", { limit: 40 }).map((c) => c.label);
  for (const wanted of ["getearlystay", "earlystayhq", "joinearlystay", "earlystayhotels"]) {
    assert.ok(labels.includes(wanted), "missing " + wanted);
  }
});

test("every suggestion is made only of everyday English words", () => {
  // This used to also assert that every label contained the original term.
  // Head noun substitution deliberately breaks that: earlystay becomes
  // earlyrest, which contains "early" and "rest" and not "earlystay". The
  // invariant that actually matters is unchanged and is the one asserted here,
  // that no part of any suggestion is a word outside the everyday list.
  for (const term of ["earlystay", "google", "bookroom", "greenpay"]) {
    for (const candidate of suggest.suggest(term, { limit: 40 })) {
      for (const part of candidate.parts) {
        if (part.kind === "term") continue;
        assert.ok(
          words.isCommonWord(part.text),
          candidate.label + " contains a non word: " + part.text
        );
      }
    }
  }
});

test("a suggestion either keeps the term or swaps its head noun", () => {
  for (const term of ["earlystay", "bookroom", "greenpay"]) {
    const { modifiers } = suggest.readTerm(term);
    const stem = modifiers.join("");
    for (const candidate of suggest.suggest(term, { limit: 40 })) {
      const kept = candidate.label.includes(term);
      const swapped = Boolean(stem) && candidate.label.startsWith(stem);
      assert.ok(
        kept || swapped,
        candidate.label + " is neither the term nor a swap of its head noun"
      );
    }
  }
});

test("a swap keeps the modifiers and replaces the head noun", () => {
  const swaps = suggest
    .suggest("moneyguard", { limit: 40 })
    .filter((c) => c.pattern === "synonym swap" || c.pattern === "narrower swap");
  assert.ok(swaps.length, "moneyguard should produce at least one swap");
  for (const candidate of swaps) {
    assert.ok(candidate.label.startsWith("money"), candidate.label + " dropped the modifier");
    assert.ok(!candidate.label.includes("guard"), candidate.label + " kept the head noun");
    assert.strictEqual(candidate.relatedTo, "guard");
  }
});

test("names are never built from verb senses of the head noun", () => {
  // The verb senses of "guard" are hold, ward and defend, and moneydefend is
  // not a name. Nouns and adjectives only.
  for (const term of ["moneyguard", "polyscan", "cleanroom"]) {
    for (const candidate of suggest.suggest(term, { limit: 40 })) {
      if (!candidate.relation) continue;
      assert.notStrictEqual(
        candidate.pos,
        "v",
        candidate.label + " was built from a verb sense"
      );
    }
  }
});

test("a term WordNet has never heard of still gets curated suggestions", () => {
  const candidates = suggest.suggest("zephyrquill", { limit: 40 });
  assert.ok(candidates.length >= 10, "expected the curated affixes to carry it");
  assert.ok(candidates.every((c) => c.relation === null), "nothing should claim a relation");
});

test("gibberish is rejected by explain", () => {
  const rejects = [
    ["erlystay", "earlystay"],
    ["earlystayzz", "earlystay"],
    ["xqearlystay", "earlystay"],
    ["earlystayxyzq", "earlystay"],
  ];
  for (const [label, term] of rejects) {
    assert.strictEqual(suggest.explain(label, term).ok, false, label + " should be rejected");
  }
});

test("unpronounceable strings are rejected", () => {
  assert.strictEqual(suggest.isPronounceable("strngthstay"), false);
  assert.strictEqual(suggest.isPronounceable("getearlystay"), true);
  assert.strictEqual(suggest.isPronounceable("aaastay"), false);
});

test("themes come from the head noun, not from every part", () => {
  const labels = suggest.suggest("earlystay", { limit: 40 }).map((c) => c.label);
  assert.ok(labels.includes("earlystayhotels"), "stay should pull hospitality words");
  assert.ok(!labels.includes("earlystaybird"), "early should not pull its own theme here");
});
