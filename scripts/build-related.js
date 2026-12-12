#!/usr/bin/env node
"use strict";

/**
 * Builds data/related.json from Princeton WordNet.
 *
 * Why this file exists at all. The generator used to draw from a curated list
 * of seventy tokens, which is why its suggestions felt canned: twenty prefixes,
 * twenty six suffixes, and a hand written theme table covering twenty four head
 * nouns. Widening it to the whole ten thousand word frequency list does not
 * help on its own, because nothing in the tool knows that "stay" has anything
 * to do with "inn" while "bhutan" does not. Relevance has to come from
 * somewhere, and WordNet is the somewhere: a lexical database that records
 * which words mean the same thing, which are broader, and which are narrower.
 *
 * Run once, output committed. Nothing downloads at install time and nothing
 * calls a network at runtime; the tool keeps working on a train.
 *
 *   node scripts/build-related.js              fetches WordNet if needed
 *   node scripts/build-related.js --dict DIR   uses an existing dict directory
 *
 * The output is sorted end to end, so running it twice produces a byte
 * identical file and a re-run shows up as an empty diff rather than noise.
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const words = require("../src/words.js");
const { buildWords, download } = require("./build-words.js");

const ROOT = path.join(__dirname, "..");
const OUT_PATH = path.join(ROOT, "data", "related.json");
const LICENCE_PATH = path.join(ROOT, "data", "LICENSE-wordnet.txt");
const WORK_DIR = path.join(ROOT, ".wordnet");
const ARCHIVE_URL = "https://wordnetcode.princeton.edu/wn3.1.dict.tar.gz";

// Which relations are worth a domain name, in the order they are offered, with
// a cap each.
//
// The order is not the obvious one and the reason is worth writing down.
// Synonyms first: a synonym of the head noun is the substitution that reads as
// a deliberate choice, riverstone to riverrock. Narrower second, and this is the
// surprise, because a narrower word is more concrete and concrete words make
// better names: the useful half of "hotel" is inn, resort, spa, lodge, hostel,
// all of them hyponyms. Broader is last and nearly useless, since the parent of
// a noun is usually an abstraction, which is how you get hotelbuilding and
// staybe. It is kept at all because it is real relatedness and the audit can
// cite it.
//
// The caps are per relation rather than one budget for the whole word. With a
// single cap of twelve, "room" spent six slots on broader terms (area, live,
// position, opportunity, chance, gathering) and the narrower ones that would
// actually make a name got squeezed out.
const RELATIONS = [
  { code: "s", name: "synonym", cap: 8 },
  { code: "n", name: "narrower", cap: 8 },
  { code: "t", name: "sister", cap: 4 },
  { code: "b", name: "broader", cap: 3 },
];
const RELATION_ORDER = new Map(RELATIONS.map((r, i) => [r.code, i]));
const RELATION_CAP = new Map(RELATIONS.map((r) => [r.code, r.cap]));

// Nouns first, adjectives second, verbs last. src/suggest.js builds names from
// the first two and skips verbs, because "moneydefend" and "polyscansit" read
// as half a sentence rather than as a name. Verb relations are still recorded:
// they are true, they are cheap, and the audit can cite them.
const POS_ORDER = new Map([
  ["n", 0],
  ["a", 1],
  ["v", 2],
]);

// Parts of speech read. Adverbs are skipped: a domain built on "quickly" or
// "necessarily" is not a domain anybody wants, and including them cost size
// without ever producing a candidate that survived scoring.
const POS_FILES = ["data.noun", "data.verb", "data.adj"];

/**
 * A WordNet lemma this tool can use: plain lowercase letters, sane length.
 *
 * Three letters minimum, not two. WordNet's two letter nouns are almost all
 * abbreviations or loanwords in one narrow sense, and they read as noise in a
 * name: "clean" offered "gi", the judo uniform. The genuinely useful two letter
 * tokens for naming, hq and co, are in the curated affix list where they can be
 * argued about individually.
 */
function usableLemma(lemma) {
  return /^[a-z]{3,12}$/.test(lemma);
}

/**
 * Strip WordNet's decorations from a word field. Multi word entries use
 * underscores ("hotel_room") and adjectives carry a syntactic marker in
 * parentheses ("abaxial(a)"). Underscored entries are dropped rather than
 * joined, because a domain made of two words needs both to be checked
 * separately and the generator already does that itself.
 */
function cleanLemma(raw) {
  const withoutMarker = raw.replace(/\([apis]+\)$/, "");
  return withoutMarker.toLowerCase();
}

/**
 * Parse one data file into synsets.
 *
 * Line shape, from WNDB(5):
 *   offset lex_filenum ss_type w_cnt word lex_id [word lex_id...]
 *   p_cnt [ptr_symbol offset pos source/target ...] | gloss
 *
 * w_cnt is two hex digits and p_cnt is three decimal digits, which is what
 * makes a positional read safe here rather than a regex.
 */
function parseDataFile(filePath) {
  const synsets = new Map();
  const text = fs.readFileSync(filePath, "latin1");
  for (const line of text.split("\n")) {
    // The licence is prepended to every data file as lines starting with two
    // spaces. Every real record starts with an offset digit.
    if (!line || line.startsWith("  ")) continue;
    const body = line.split(" | ")[0];
    const fields = body.split(" ");
    const offset = fields[0];
    const ssType = fields[2];
    const wordCount = parseInt(fields[3], 16);
    if (!Number.isInteger(wordCount)) continue;

    const lemmas = [];
    let cursor = 4;
    for (let i = 0; i < wordCount; i += 1) {
      lemmas.push(cleanLemma(fields[cursor]));
      cursor += 2; // skip the lex_id that follows each word
    }

    const pointerCount = parseInt(fields[cursor], 10);
    cursor += 1;
    const pointers = [];
    if (Number.isInteger(pointerCount)) {
      for (let i = 0; i < pointerCount; i += 1) {
        const symbol = fields[cursor];
        const target = fields[cursor + 1];
        const pos = fields[cursor + 2];
        pointers.push({ symbol, target, pos });
        cursor += 4; // symbol, offset, pos, source/target
      }
    }
    synsets.set(key(offset, ssType), { lemmas, pointers, ssType });
  }
  return synsets;
}

/**
 * Synset offsets are only unique within a part of speech, so the key carries
 * both. Adjective satellites ("s") live in the adjective file and are reached
 * by pointers written as "a", so they are normalised to one letter here.
 */
function key(offset, ssType) {
  const pos = ssType === "s" ? "a" : ssType;
  return pos + offset;
}

// Index files put the primary sense first. Keep a small, separate index
// for naming so the complete relation map stays available for inspection.
function primarySenses(dict) {
  const primary = new Map();
  for (const file of ["index.noun", "index.adj"]) {
    const lines = fs.readFileSync(path.join(dict, file), "latin1").split("\n");
    for (const line of lines) {
      if (!line || line.startsWith(" ")) continue;
      const fields = line.trim().split(/ +/);
      const [lemma, pos, count] = fields;
      if (words.isCommonWord(lemma)) primary.set(pos + lemma, pos + fields.at(-Number(count)));
    }
  }
  return primary;
}

function collect(synsets, primary) {
  // lemma -> Map(related lemma -> best relation code)
  const related = new Map();

  const note = (from, to, code, pos) => {
    if (from === to) return;
    if (!usableLemma(to) || !words.isCommonWord(to)) return;
    let bucket = related.get(from);
    if (!bucket) {
      bucket = new Map();
      related.set(from, bucket);
    }
    const existing = bucket.get(to);
    // The strongest relation wins, and a noun beats a verb at equal strength.
    // Which part of speech a relation came from is the single best predictor of
    // whether it makes a name: a domain is a noun phrase, so "safety" and
    // "ward" from the noun guard are usable and "defend" from the verb is not.
    if (
      existing === undefined ||
      RELATION_ORDER.get(code) < RELATION_ORDER.get(existing.code) ||
      (RELATION_ORDER.get(code) === RELATION_ORDER.get(existing.code) &&
        POS_ORDER.get(pos) < POS_ORDER.get(existing.pos))
    ) {
      bucket.set(to, { code, pos });
    }
  };

  const lemmasOf = (k) => {
    const synset = synsets.get(k);
    return synset ? synset.lemmas : [];
  };

  for (const [id, synset] of synsets) {
    const own = synset.lemmas.filter(l => usableLemma(l) && words.isCommonWord(l) &&
      (!primary || primary.get(id[0] + l) === id));
    if (!own.length) continue;

    // Synonyms: everything else sharing this synset. For adjectives, "similar
    // to" (&) joins a satellite to its head and means the same thing for
    // naming purposes, so it is folded in here rather than given its own code.
    const ownPos = synset.ssType === "s" ? "a" : synset.ssType;
    for (const from of own) {
      for (const to of synset.lemmas) note(from, to, "s", ownPos);
      for (const pointer of synset.pointers) {
        if (pointer.symbol === "&") {
          for (const to of lemmasOf(key(pointer.target, pointer.pos))) {
            note(from, to, "s", ownPos);
          }
        }
      }
    }

    for (const pointer of synset.pointers) {
      const targetKey = key(pointer.target, pointer.pos);
      // Instance pointers (@i, ~i) are deliberately not followed. They link a
      // proper noun to its class, so following them offered "robertson" as a
      // relative of "guard" and every city on earth as a relative of "city".
      const isHypernym = pointer.symbol === "@";
      const isHyponym = pointer.symbol === "~";
      if (!isHypernym && !isHyponym) continue;
      const code = isHypernym ? "b" : "n";
      for (const from of own) {
        for (const to of lemmasOf(targetKey)) note(from, to, code, ownPos);
      }

      // Sister terms: the other children of this synset's parent. Computed
      // here while the parent is in hand rather than in a second pass.
      if (isHypernym) {
        const parent = synsets.get(targetKey);
        if (!parent) continue;
        for (const sibling of parent.pointers) {
          if (sibling.symbol !== "~") continue;
          const siblingKey = key(sibling.target, sibling.pos);
          if (siblingKey === key(pointer.target, pointer.pos)) continue;
          for (const from of own) {
            for (const to of lemmasOf(siblingKey)) note(from, to, "t", ownPos);
          }
        }
      }
    }
  }
  return related;
}

/**
 * Rank and trim. Within a relation, the more frequent word wins, because a name
 * built from a word people use every day is a better name. Ties break
 * alphabetically so the output cannot drift between runs.
 *
 * Deliberately dumb: this picks which relations to keep and nothing more. All
 * of the taste about what makes a good name lives in src/suggest.js, where the
 * audit output can explain the decision to whoever is reading it. Data here,
 * judgement there.
 */
function finalise(related) {
  const out = {};
  for (const lemma of Array.from(related.keys()).sort()) {
    if (!words.isCommonWord(lemma)) continue;
    const ranked = Array.from(related.get(lemma).entries())
      .map(([word, meta]) => ({
        word,
        code: meta.code,
        pos: meta.pos,
        rank: words.commonRank(word),
      }))
      .sort((a, b) => {
        const byRelation = RELATION_ORDER.get(a.code) - RELATION_ORDER.get(b.code);
        if (byRelation !== 0) return byRelation;
        const byPos = POS_ORDER.get(a.pos) - POS_ORDER.get(b.pos);
        if (byPos !== 0) return byPos;
        if (a.rank !== b.rank) return a.rank - b.rank;
        return a.word < b.word ? -1 : 1;
      });

    const taken = new Map();
    const entries = [];
    for (const entry of ranked) {
      const used = taken.get(entry.code) || 0;
      if (used >= RELATION_CAP.get(entry.code)) continue;
      taken.set(entry.code, used + 1);
      entries.push(entry);
    }
    if (entries.length) {
      out[lemma] = entries.map((e) => e.code + ":" + e.pos + ":" + e.word);
    }
  }
  return out;
}

function ensureDict(explicit) {
  if (explicit) return explicit;
  const dict = path.join(WORK_DIR, "dict");
  if (fs.existsSync(path.join(dict, "data.noun"))) return dict;

  console.error("WordNet is not here yet, fetching it from Princeton.");
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const archive = path.join(WORK_DIR, "wn3.1.dict.tar.gz");
  download(archive, ARCHIVE_URL);
  execFileSync("tar", ["xzf", archive, "-C", WORK_DIR], { stdio: "inherit" });
  if (!fs.existsSync(path.join(dict, "data.noun"))) {
    throw new Error("the archive did not contain dict/data.noun");
  }
  return dict;
}

/**
 * WordNet's licence requires the notice to travel with the data, so it is
 * lifted out of the data file it is prepended to rather than transcribed.
 */
function writeLicence(dict) {
  const text = fs.readFileSync(path.join(dict, "data.noun"), "latin1");
  const lines = [];
  for (const line of text.split("\n")) {
    if (!line.startsWith("  ")) break;
    lines.push(line.replace(/^ {2}(\d+ )?/, ""));
  }
  fs.writeFileSync(
    LICENCE_PATH,
    [
      "WordNet 3.1 licence, as shipped in the WordNet database files.",
      "The broad dictionary and both relation maps are derived from that database.",
      "",
      ...lines,
      "",
    ].join("\n"),
    "utf8"
  );
}

function main(argv) {
  const dictIndex = argv.indexOf("--dict");
  const dict = ensureDict(dictIndex === -1 ? null : argv[dictIndex + 1]);

  if (argv.includes("--rebuild-words")) buildWords(dict, WORK_DIR);

  const synsets = new Map();
  for (const file of POS_FILES) {
    const filePath = path.join(dict, file);
    if (!fs.existsSync(filePath)) throw new Error("missing " + filePath);
    for (const [k, v] of parseDataFile(filePath)) synsets.set(k, v);
  }
  console.error(synsets.size + " synsets read");

  const map = finalise(collect(synsets));
  const first = finalise(collect(synsets, primarySenses(dict)));
  const primary = {};
  for (const [head, entries] of Object.entries(first)) {
    const matches = entries.filter(entry => /^[sn]:[na]:/.test(entry) && map[head].includes(entry));
    if (matches.length) primary[head] = matches;
  }
  const rows = Object.entries(primary).map(([head, entries]) =>
    "  " + JSON.stringify(head) + ": " + JSON.stringify(entries));
  fs.writeFileSync(path.join(ROOT, "data/primary.json"), "{\n" + rows.join(",\n") + "\n}\n");

  const keys = Object.keys(map);
  const values = keys.reduce((n, k) => n + map[k].length, 0);

  // Written with one key per line: a 1 MB blob on a single line is unreviewable
  // and undiffable, and this file is meant to be read by a person who wants to
  // know where a suggestion came from.
  const body = keys.map((k) => "  " + JSON.stringify(k) + ": " + JSON.stringify(map[k]));
  fs.writeFileSync(OUT_PATH, "{\n" + body.join(",\n") + "\n}\n", "utf8");
  writeLicence(dict);

  const size = fs.statSync(OUT_PATH).size;
  console.error(
    keys.length +
      " words, " +
      values +
      " relations, " +
      (size / 1024 / 1024).toFixed(2) +
      " MB written to data/related.json"
  );
  const coverage = ((keys.length / words.commonWords().length) * 100).toFixed(1);
  console.error(coverage + "% of the everyday word list has at least one relation");
}

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error("build-related: " + error.message);
    process.exit(1);
  }
}

module.exports = { parseDataFile, collect, finalise, cleanLemma, usableLemma, RELATIONS };
