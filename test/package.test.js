"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { matches } = require("../scripts/check-tag.js");
const pkg = require("../package.json");
const fs = require("node:fs");
const path = require("node:path");

test("only an exact matching stable version can release", () => {
  assert.ok(matches("v" + pkg.version));
  assert.ok(matches("v10.0.35", "10.0.35"));
  const tag = "v" + pkg.version;
  for (const invalid of [pkg.version, "refs/tags/" + tag, tag + "1", "v3", tag + "-beta.1", tag + "+abc", "v0" + pkg.version]) {
    assert.equal(matches(invalid), false);
  }
  assert.equal(matches("v1.0.0-rc.1", "1.0.0-rc.1"), false);
});

test("the single dependency-free bin has a portable Node shebang", () => {
  assert.deepEqual(pkg.bin, { "domain-scout": "bin/domain-scout.js" });
  assert.deepEqual(pkg.dependencies, {});
  const file = path.join(__dirname, "..", pkg.bin["domain-scout"]);
  assert.ok(fs.readFileSync(file, "utf8").startsWith("#!/usr/bin/env node\n"));
  if (process.platform !== "win32") assert.ok(fs.statSync(file).mode & 0o111);
});

test("publication targets the public npm registry explicitly", () => {
  assert.deepEqual(pkg.publishConfig, { registry: "https://registry.npmjs.org/", access: "public" });
  assert.equal(pkg.repository.url, "git+https://github.com/mikheilkuzmidi/domain-scout.git");
});

test("data redistribution notices and the PSL revision travel with the CLI", () => {
  const data = name => fs.readFileSync(path.join(__dirname, "../data", name), "utf8");
  assert.match(data("LICENSE-wordnet.txt"), /WordNet 3.1 Copyright 2011 by Princeton University/);
  assert.match(data("NOTICE.md"), /Lingevo/);
  assert.match(data("NOTICE.md"), /Open American National Corpus/);
  assert.match(data("icann.dat"), /mozilla.org\/MPL\/2.0/);
  assert.match(data("icann.dat"), /COMMIT: [a-f0-9]{40}/);
});
