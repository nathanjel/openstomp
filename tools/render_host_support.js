#!/usr/bin/env node

const { loadEffectMetadata } = require("./effect_metadata.js");

function floatLiteral(value) {
  const fixed = Number(value).toFixed(6).replace(/0+$/, "").replace(/\.$/, ".0");
  return fixed.includes(".") ? `${fixed}f` : `${fixed}.0f`;
}

function renderOptionalFloat(value) {
  return value === null || value === undefined ? "std::nullopt" : floatLiteral(value);
}

function renderHostSupport(effectName) {
  const metadata = loadEffectMetadata(effectName);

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

  return `#include "tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
${presetLines.join("\n")}
};

constexpr HostEffectMetadata kMetadata = {
    "${metadata.effectName}",
    {
${parameterLines.join("\n")}
    },
    kPresets,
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
