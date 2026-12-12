"use strict";

// Maintainer-only inputs. The distributed CLI uses the generated files.
const { createHash } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const affixes = require("../data/affixes.json");
const contexts = require("../data/contexts.json");
const output = path.join(__dirname, "../data");

const hashes = {
  "wn3.1.dict.tar.gz": "3f7d8be8ef6ecc7167d39b10d66954ec734280b5bdcd57f7d9eafe429d11c22a",
  "written.csv": "855339c4623c94dd106e9f967e7b018f450019f97e0d8bf3eae27fc39f83e6e7",
  "spoken.csv": "ea3120b1c3f8b795a3c8652b025a9987357df8b0c5e073282b6d4d72e1e62860",
};

function download(file, url) {
  if (!fs.existsSync(file)) {
    execFileSync("curl", ["-fsSL", "--max-time", "300", "-o", file, url], { stdio: "inherit" });
  }
  const data = fs.readFileSync(file);
  if (createHash("sha256").update(data).digest("hex") !== hashes[path.basename(file)]) {
    throw new Error("Input has changed. Review the upstream revision and terms before rebuilding: " + file);
  }
  return data;
}

function buildWords(dict, cache) {
  fs.mkdirSync(cache, { recursive: true });
  const broad = new Set();
  for (const pos of ["noun", "verb", "adj", "adv"]) {
    for (const source of ["index." + pos, pos + ".exc"]) {
      const text = fs.readFileSync(path.join(dict, source), "latin1");
      for (const line of text.split("\n")) {
        const word = line.split(" ", 1)[0];
        if (/^[a-z]{3,24}$/.test(word)) broad.add(word);
      }
    }
  }

  // Lingevo's written list uses lemmas and the spoken list uses word forms.
  // Combine counts across parts of speech and sort ties deterministically.
  const counts = new Map();
  for (const category of ["written", "spoken"]) {
    const url = "https://lingevo.com/resources/oanc/oanc_wordfreq_" + category + ".csv";
    const csv = download(path.join(cache, category + ".csv"), url).toString("utf8");
    const [header, ...rows] = csv.split(/\r?\n/);
    const column = header.split(",").indexOf("count");
    for (const row of rows) {
      const fields = row.split(",");
      const word = fields[0];
      if (!/^[a-z]{2,18}$/.test(word) || !/^\d+$/.test(fields[column])) continue;
      counts.set(word, (counts.get(word) || 0) + Number(fields[column]));
    }
  }
  const eligible = new Set([...counts.keys()].sort((a, b) =>
    counts.get(b) - counts.get(a) || (a < b ? -1 : 1)).slice(0, 12000));
  // Reviewed naming vocabulary includes plurals and contemporary abbreviations.
  const editorial = [...affixes.prefixes, ...affixes.suffixes].map(item => item.word);
  editorial.push(...Object.keys(affixes.themes), ...Object.values(affixes.themes).flat());
  for (const group of contexts) editorial.push(...group.heads, ...group.words, ...(group.cues || []));
  for (const word of editorial.sort()) eligible.add(word);

  fs.writeFileSync(path.join(output, "words-common.txt"), [...eligible].join("\n") + "\n");
  fs.writeFileSync(path.join(output, "words-english.txt"), [...broad].sort().join("\n") + "\n");
}

module.exports = { buildWords, download };
