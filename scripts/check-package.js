"use strict";

// Pack once, then exercise the binary from that tarball in an empty folder.
// npm supplies its CLI path on every platform, including Windows.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const pkg = require("../package.json");

const root = path.join(__dirname, "..");
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "domain-scout-"));
function npm(args, cwd) {
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], {
    cwd, encoding: "utf8", env: {
      ...process.env, npm_config_cache: path.join(scratch, "cache"), npm_config_offline: "true",
      npm_config_ignore_scripts: "true", npm_config_audit: "false", npm_config_fund: "false",
    },
  });
}

try {
  const [pack] = Object.values(JSON.parse(npm(["pack", "--json", "--pack-destination", scratch], root)));
  assert.equal(pack.filename, pkg.name.replace(/^@/, "").replace(/\//g, "-") + "-" + pkg.version + ".tgz");
  const files = new Map(pack.files.map(file => [file.path, file.mode]));
  for (const name of ["LICENSE", "README.md", "package.json", "data/LICENSE-wordnet.txt",
    "data/NOTICE.md", "data/icann.dat", "data/primary.json", "data/related.json",
    "data/words-common.txt", "data/words-english.txt", "bin/domain-scout.js", "src/rdap.js"]) {
    assert.ok(files.has(name), "Missing package file " + name);
  }
  for (const name of files.keys()) {
    assert.match(name, /^(?:bin\/[\w-]+\.js|src\/[\w-]+\.js|data\/[\w-]+\.(?:json|txt|md|dat)|LICENSE|README\.md|package\.json)$/);
  }
  if (process.platform !== "win32") assert.ok(files.get(pkg.bin["domain-scout"]) & 0o111);
  const archive = path.join(scratch, pack.filename);
  const exec = ["exec", "--offline", "--yes", "--package=" + archive, "--", "domain-scout"];
  const help = npm([...exec, "--help"], scratch);
  assert.match(help, /F filters likely results/);
  assert.equal(npm([...exec, "--version"], scratch).trim(), pkg.version);
  if (process.argv[2]) {
    fs.mkdirSync(process.argv[2], { recursive: true });
    fs.copyFileSync(archive, path.join(process.argv[2], pack.filename));
  }
  console.log("Verified " + pack.filename + " (" + files.size + " files) " + pack.integrity);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
