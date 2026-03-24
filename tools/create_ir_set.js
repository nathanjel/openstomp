#!/usr/bin/env node

const {
  defaultIrSetsDir,
  ensureIrDirectories,
  saveIrSet,
} = require("./ir_library_core.js");

function main() {
  const [, , setName, ...filePaths] = process.argv;
  if (!setName || filePaths.length === 0) {
    throw new Error("Usage: node tools/create_ir_set.js <set-name> <relative-ir-path> [more-paths...]");
  }

  ensureIrDirectories();
  const saved = saveIrSet({
    name: setName,
    files: filePaths.map((entry) => ({ path: entry.replace(/\\/g, "/").replace(/^\.?\//, "") })),
  });
  process.stdout.write(`${defaultIrSetsDir}/${saved.name}.json\n`);
}

if (require.main === module) {
  main();
}
