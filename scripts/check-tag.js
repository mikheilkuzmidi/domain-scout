"use strict";

const { version } = require("../package.json");

function matches(tag, expected = version) {
  return /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag) && tag === "v" + expected;
}

if (require.main === module) {
  const tag = process.argv[2];
  if (!matches(tag)) {
    console.error("Expected stable tag v" + version + " matching package.json");
    process.exitCode = 1;
  } else {
    console.log("Verified " + tag);
  }
}

module.exports = { matches };
