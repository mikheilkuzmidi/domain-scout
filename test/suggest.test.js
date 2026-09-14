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

test("every suggestion is the term plus real words", () => {
  for (const term of ["earlystay", "google", "bookroom", "greenpay"]) {
    for (const candidate of suggest.suggest(term, { limit: 40 })) {
      assert.ok(candidate.label.includes(term), candidate.label + " lost the term");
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
