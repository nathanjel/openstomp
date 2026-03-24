const fs = require("fs");
const path = require("path");

const rootDir = path.resolve(__dirname, "..");
const effectsRootDir = path.join(rootDir, "effects");
const handmadeEffectsDir = path.join(effectsRootDir, "handmade");
const generatedEffectsDir = path.join(effectsRootDir, "generated");
const paramCount = 3;

function listEffectDirectories() {
  if (!fs.existsSync(effectsRootDir)) {
    return [];
  }

  return fs
    .readdirSync(effectsRootDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((groupEntry) => {
      const groupDir = path.join(effectsRootDir, groupEntry.name);
      return fs
        .readdirSync(groupDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => ({
          groupName: groupEntry.name,
          effectName: entry.name,
          effectDir: path.join(groupDir, entry.name),
        }));
    });
}

function resolveEffectDirectory(effectName) {
  const matches = listEffectDirectories().filter((entry) => entry.effectName === effectName);
  if (matches.length === 0) {
    return null;
  }
  if (matches.length > 1) {
    throw new Error(
      `Effect name "${effectName}" is ambiguous. Matches: ${matches.map((entry) => path.relative(rootDir, entry.effectDir)).join(", ")}`,
    );
  }
  return matches[0];
}

function titleCaseFromName(name) {
  return name
    .split("_")
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function readJsonIfExists(filePath) {
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function parsePresetValue(valueText) {
  const trimmed = valueText.trim();
  if (trimmed === "" || trimmed === "std::nullopt") {
    return null;
  }
  return Number.parseFloat(trimmed.replace(/f$/, ""));
}

function parseLegacyHostSupport(hostSupportPath) {
  if (!fs.existsSync(hostSupportPath)) {
    return null;
  }

  const source = fs.readFileSync(hostSupportPath, "utf8");
  const parameters = [...source.matchAll(/HostEffectParameterInfo\{\s*"([^"]+)"\s*,\s*"([^"]*)"\s*\}/g)].map(
    (match) => ({
      name: match[1],
      description: match[2],
    }),
  );

  const presets = [...source.matchAll(
    /\{\s*"([^"]+)"\s*,\s*"([^"]*)"\s*,\s*\{([^}]*)\}\s*,\s*(std::nullopt|[-+0-9.]+f?)\s*,?\s*\}/gms,
  )].map((match) => {
    const paramValues = match[3]
      .split(",")
      .map((value) => parsePresetValue(value))
      .slice(0, paramCount);
    while (paramValues.length < paramCount) {
      paramValues.push(null);
    }

    return {
      name: match[1],
      description: match[2],
      params: paramValues,
      tapBpm: parsePresetValue(match[4]),
    };
  });

  return { parameters, presets };
}

function buildMetadataFromLegacy(effectName) {
  const location = resolveEffectDirectory(effectName);
  if (!location) {
    return null;
  }
  const effectDir = location.effectDir;
  const compose = readJsonIfExists(path.join(effectDir, "compose.json"));
  const chain = readJsonIfExists(path.join(effectDir, "chain.json"));
  const hostSupport = parseLegacyHostSupport(path.join(effectDir, "HostSupport.cpp"));

  if (!compose && !chain && !hostSupport) {
    return null;
  }

  const parameters = [];
  if (compose?.parameters) {
    for (const parameter of compose.parameters) {
      const hostParameter = hostSupport?.parameters?.[parameter.paramIdx];
      parameters.push({
        paramIdx: parameter.paramIdx,
        id: parameter.id,
        label: parameter.label ?? parameter.id,
        description: parameter.description ?? hostParameter?.description ?? "",
        defaultValue: parameter.defaultValue ?? 0.0,
      });
    }
  } else if (hostSupport?.parameters) {
    const presetDefaults = hostSupport.presets?.[0]?.params ?? [];
    hostSupport.parameters.forEach((parameter, paramIdx) => {
      parameters.push({
        paramIdx,
        id: parameter.name,
        label: parameter.name,
        description: parameter.description,
        defaultValue: presetDefaults[paramIdx] ?? 0.0,
      });
    });
  }

  const actions = compose?.actions ? [...compose.actions] : [];
  if (!compose?.actions && chain?.actions) {
    if (chain.actions.press === "tape_delay.tap_tempo") {
      actions.push({
        actionIdx: 0,
        id: "tap_tempo",
        label: "tap tempo",
        description: "Updates delay time from the interval between left-footswitch presses.",
        defaultTapBpm: hostSupport?.presets?.[0]?.tapBpm ?? 120.0,
      });
    }
    if (typeof chain.actions.hold === "string" && chain.actions.hold.startsWith("toggle:")) {
      const target = chain.actions.hold.slice("toggle:".length);
      actions.push({
        actionIdx: 1,
        id: `toggle_${target.replace(/[^a-z0-9]+/gi, "_")}`,
        label: `toggle ${target}`,
        description: `Toggles the ${target} stage on and off.`,
      });
    }
  }

  const workingBuffer = compose?.workingBuffer ?? {
    minFloats: chain?.stages?.reduce((sum, stage) => sum + (stage.allocatedFloats ?? 0), 0) ?? 0,
    defaultFloats: chain?.stages?.reduce((sum, stage) => sum + (stage.allocatedFloats ?? 0), 0) ?? 0,
    sliceable: true,
  };

  return {
    effectName,
    displayName: compose?.displayName ?? titleCaseFromName(effectName),
    workingBuffer,
    parameters: parameters.sort((left, right) => left.paramIdx - right.paramIdx),
    actions: actions.sort((left, right) => left.actionIdx - right.actionIdx),
    hostPresets: hostSupport?.presets ?? [],
  };
}

function normalizeMetadata(effectName, metadata) {
  return {
    name: effectName,
    effectName,
    displayName: metadata.displayName ?? titleCaseFromName(effectName),
    buildAssets: metadata.buildAssets ?? {},
    workingBuffer: {
      minFloats: metadata.workingBuffer?.minFloats ?? 0,
      defaultFloats: metadata.workingBuffer?.defaultFloats ?? metadata.workingBuffer?.minFloats ?? 0,
      sliceable: metadata.workingBuffer?.sliceable ?? true,
    },
    parameters: [...(metadata.parameters ?? [])]
      .map((parameter) => ({
        paramIdx: parameter.paramIdx,
        id: parameter.id,
        label: parameter.label ?? parameter.id,
        description: parameter.description ?? "",
        defaultValue: parameter.defaultValue ?? 0.0,
      }))
      .sort((left, right) => left.paramIdx - right.paramIdx),
    actions: [...(metadata.actions ?? [])]
      .map((action) => ({
        actionIdx: action.actionIdx,
        id: action.id,
        label: action.label ?? action.id,
        description: action.description ?? "",
        defaultTapBpm: action.defaultTapBpm,
      }))
      .sort((left, right) => left.actionIdx - right.actionIdx),
    hostPresets: [...(metadata.hostPresets ?? [])].map((preset) => ({
      name: preset.name,
      description: preset.description ?? "",
      params: [...(preset.params ?? [])].slice(0, paramCount).map((value) => (value === null ? null : Number(value))),
      tapBpm: preset.tapBpm ?? null,
    })),
  };
}

function loadEffectMetadata(effectName) {
  const location = resolveEffectDirectory(effectName);
  if (!location) {
    throw new Error(`Missing effect directory for effect "${effectName}".`);
  }
  const metadataPath = path.join(location.effectDir, "metadata.json");
  const metadata = readJsonIfExists(metadataPath) ?? buildMetadataFromLegacy(effectName);
  if (!metadata) {
    throw new Error(`Missing metadata for effect "${effectName}".`);
  }
  return {
    ...normalizeMetadata(effectName, metadata),
    groupName: location.groupName,
    effectDir: location.effectDir,
    relativeEffectDir: path.relative(rootDir, location.effectDir),
  };
}

function discoverEffectMetadata() {
  return listEffectDirectories()
    .filter(({ effectDir }) => {
      return fs.existsSync(path.join(effectDir, "metadata.json")) ||
        fs.existsSync(path.join(effectDir, "compose.json")) ||
        fs.existsSync(path.join(effectDir, "chain.json"));
    })
    .map(({ effectName }) => loadEffectMetadata(effectName))
    .sort((left, right) => left.effectName.localeCompare(right.effectName));
}

module.exports = {
  discoverEffectMetadata,
  effectsRootDir,
  generatedEffectsDir,
  handmadeEffectsDir,
  listEffectDirectories,
  loadEffectMetadata,
  resolveEffectDirectory,
  rootDir,
  titleCaseFromName,
};
