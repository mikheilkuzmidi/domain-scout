#!/usr/bin/env node
"use strict";

// Keep the list's own license, revision and ICANN rules together. Only the
// maintenance command needs network access. Runtime parsing is fully local.
const fs = require("node:fs");
const path = require("node:path");
const source = "https://publicsuffix.org/list/public_suffix_list.dat";

async function update() {
  const response = await fetch(source, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error("PSL HTTP " + response.status);
  const text = await response.text();
  const end = "// ===END ICANN DOMAINS===";
  if (!text.includes(end) || !text.includes("// COMMIT:") ||
      !text.includes("\nco.uk\n") || !text.includes("// ===BEGIN ICANN DOMAINS===")) {
    throw new Error("Unexpected Public Suffix List format");
  }
  const lines = text.slice(0, text.indexOf(end)).split("\n");
  const rules = lines.filter(line => line && !line.startsWith("//"));
  const header = lines.slice(0, lines.indexOf("// ===BEGIN ICANN DOMAINS==="));
  const body = [...header, "// ICANN section only, comments omitted.", ...rules, ""];
  fs.writeFileSync(path.join(__dirname, "../data/icann.dat"), body.join("\n"));
}

update().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
