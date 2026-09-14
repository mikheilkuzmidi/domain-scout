"use strict";

const test = require("node:test");
const assert = require("node:assert");
const words = require("../src/words.js");

test("real words are recognised", () => {
  for (const word of ["early", "stay", "hotels", "get", "join", "best"]) {
    assert.ok(words.isEnglishWord(word), word + " should be a word");
    assert.ok(words.isCommonWord(word), word + " should be an everyday word");
  }
});

test("invented strings are not words", () => {
  for (const junk of ["erlysty", "xqzptr", "stayz", "erly", "hotelz"]) {
    assert.ok(!words.isEnglishWord(junk), junk + " should not be a word");
  }
});

test("compounds read as their parts", () => {
  assert.deepStrictEqual(words.segment("earlystay"), ["early", "stay"]);
  assert.deepStrictEqual(words.segment("getearlystay"), ["get", "early", "stay"]);
  assert.deepStrictEqual(words.segment("earlystayhotels"), ["early", "stay", "hotels"]);
});

test("the segmenter prefers whole words over familiar scraps", () => {
  // Regression: with a small part penalty "best" read as "be" plus "st".
  assert.deepStrictEqual(words.segment("best"), ["best"]);
  assert.deepStrictEqual(words.segment("startup"), ["startup"]);
});

test("gibberish does not segment", () => {
  for (const junk of ["erlysty", "xqzptr", "zzqwk"]) {
    assert.strictEqual(words.segment(junk), null, junk + " should not segment");
  }
});
