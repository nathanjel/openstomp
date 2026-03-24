#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const { loadEffectMetadata, rootDir } = require("./effect_metadata.js");

function floatLiteral(value) {
  const fixed = Number(value).toFixed(6).replace(/0+$/, "").replace(/\.$/, ".0");
  return fixed.includes(".") ? `${fixed}f` : `${fixed}.0f`;
}

function renderOptionalFloat(value) {
  return value === null || value === undefined ? "std::nullopt" : floatLiteral(value);
}

function loadCompiledAssetManifests(effectName) {
  const generatedDir = path.join(rootDir, "build", "generated", effectName);
  if (!fs.existsSync(generatedDir)) {
    return [];
  }

  return fs
    .readdirSync(generatedDir)
    .filter((entry) => /^IrLibraryManifest.*\.json$/.test(entry))
    .sort((left, right) => left.localeCompare(right))
    .map((entry) => JSON.parse(fs.readFileSync(path.join(generatedDir, entry), "utf8")));
}

function renderHostSupport(effectName) {
  const metadata = loadEffectMetadata(effectName);
  const manifests = loadCompiledAssetManifests(effectName);

  const presetLines = metadata.hostPresets.map((preset) => {
    const params = [...preset.params];
    while (params.length < 3) {
      params.push(null);
    }

    return [
      "    {",
      `        "${preset.name}",`,
      `        "${preset.description}",`,
      `        { ${params.map((value) => renderOptionalFloat(value)).join(", ")} },`,
      `        ${renderOptionalFloat(preset.tapBpm)},`,
      "    },",
    ].join("\n");
  });

  const parameterLines = metadata.parameters.map(
    (parameter) => `      HostEffectParameterInfo{ "${parameter.label}", "${parameter.description}" },`,
  );

  const compiledAssets = manifests.flatMap((manifest) =>
    (manifest.assets ?? []).map((asset) => ({
      category: manifest.kind ?? "asset",
      id: asset.id,
      label: asset.label,
      sourcePath: asset.sourcePath ?? "",
      sampleCount: asset.sampleCount ?? 0,
    })),
  );
  const assetLines = compiledAssets.map(
    (asset) =>
      `    { "${asset.category}", "${asset.id}", "${asset.label}", "${asset.sourcePath}", ${asset.sampleCount} },`,
  );
  const buildVariant = [...new Set(manifests.map((manifest) => manifest.variantLabel).filter(Boolean))].join(" + ");
  const presetSpan = metadata.hostPresets.length > 0
    ? `std::span<const HostEffectPreset>(kPresets, ${metadata.hostPresets.length})`
    : "std::span<const HostEffectPreset>()";
  const assetSpan = compiledAssets.length > 0
    ? `std::span<const HostEffectCompiledAssetInfo>(kCompiledAssets, ${compiledAssets.length})`
    : "std::span<const HostEffectCompiledAssetInfo>()";

  return `#include "tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
${presetLines.join("\n")}
};

constexpr HostEffectCompiledAssetInfo kCompiledAssets[] = {
${assetLines.join("\n")}
};

constexpr HostEffectMetadata kMetadata = {
    "${metadata.effectName}",
    "${buildVariant}",
    {
${parameterLines.join("\n")}
    },
    ${presetSpan},
    ${assetSpan},
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
`;
}

function main() {
  const effectName = process.argv[2];
  if (!effectName) {
    throw new Error("Usage: node tools/render_host_support.js <effect-name>");
  }
  process.stdout.write(renderHostSupport(effectName));
}

if (require.main === module) {
  main();
}

module.exports = {
  renderHostSupport,
};
