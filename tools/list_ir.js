#!/usr/bin/env node

const { discoverIrCatalog, discoverIrSets } = require("./ir_library_core.js");

function main() {
  const mode = process.argv[2] ?? "files";

  if (mode === "sets") {
    const sets = discoverIrSets();
    if (sets.length === 0) {
      process.stdout.write("No IR sets found under user/ir/sets.\n");
      return;
    }
    for (const set of sets) {
      process.stdout.write(`${set.name}: ${set.label}`);
      if (set.description) {
        process.stdout.write(` | ${set.description}`);
      }
      process.stdout.write("\n");
      for (const file of set.files) {
        process.stdout.write(`  - ${file.path}`);
        if (file.label) {
          process.stdout.write(` | ${file.label}`);
        }
        process.stdout.write("\n");
      }
    }
    return;
  }

  const catalog = discoverIrCatalog();
  if (catalog.length === 0) {
    process.stdout.write("No IR WAV files found under user/ir.\n");
    return;
  }

  for (const entry of catalog) {
    process.stdout.write(`${entry.relativePath} | score=${entry.score}\n`);
  }
}

if (require.main === module) {
  main();
}
