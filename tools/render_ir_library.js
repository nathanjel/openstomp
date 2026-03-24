#!/usr/bin/env node

const path = require("path");

const { writeIrLibrariesForEffect } = require("./ir_library_core.js");

function main() {
  const effectName = process.argv[2];
  const outputDir = process.argv[3];
  const suffix = process.argv[4] || "main";
  const setName = process.argv[5] || undefined;

  if (!effectName || !outputDir) {
    throw new Error("Usage: node tools/render_ir_library.js <effect-name> <output-dir> [suffix] [set-name]");
  }

  writeIrLibrariesForEffect(effectName, path.resolve(outputDir), { suffix, setName });
}

if (require.main === module) {
  main();
}
