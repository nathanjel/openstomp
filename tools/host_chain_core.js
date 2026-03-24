const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const { discoverEffectMetadata, rootDir } = require("./effect_metadata.js");
const chainCore = require("./generated_chain_core.js");

const buildHostRoot = path.join(rootDir, "build", "host");
const chainBuildRoot = path.join(rootDir, "build", "chain_console");
const hostVariantRoot = path.join(chainBuildRoot, "host_variants");
const testOutputDir = path.join(rootDir, "test", "outputs");
const inputSearchRoots = [
  path.join(rootDir, "user", "test-inputs"),
  path.join(rootDir, "test", "inputs", "user"),
  path.join(rootDir, "test", "clean"),
];
const supportedAudioExtensions = new Set([".wav", ".mp3"]);

let effectCache = [];
const presetCache = new Map();

function fail(message) {
  throw new Error(message);
}

function getEffects() {
  if (effectCache.length === 0) {
    refreshEffects();
  }
  return effectCache;
}

function getEffect(effectName) {
  const effect = getEffects().find((entry) => entry.name === effectName);
  if (!effect) {
    fail(`Unknown effect "${effectName}".`);
  }
  return effect;
}

function refreshEffects() {
  effectCache = discoverEffectMetadata();
  presetCache.clear();
  return effectCache;
}

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function hostBinaryPath(effectName) {
  return path.join(buildHostRoot, effectName, "fxpatch-host");
}

function variantSuffix(value) {
  return String(value)
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

function hostBinaryVariantPath(effectName, irSet) {
  return path.join(hostVariantRoot, `${effectName}__${variantSuffix(irSet) || "default"}`, "fxpatch-host");
}

function ensureHostBinary(effectName, options = {}) {
  const stdio = options.stdio ?? "inherit";
  const irSet = options.irSet ?? null;
  const effect = getEffect(effectName);
  const supportsIrLibrary = Boolean(effect.buildAssets?.irLibrary);

  if (supportsIrLibrary && irSet !== null) {
    const variantPath = hostBinaryVariantPath(effectName, irSet);
    if (fs.existsSync(variantPath)) {
      return variantPath;
    }

    const result = spawnSync("make", ["host", `EFFECT=${effectName}`, `IR_SET=${irSet}`], {
      cwd: rootDir,
      stdio,
    });

    const builtBinaryPath = hostBinaryPath(effectName);
    if (result.status !== 0 || !fs.existsSync(builtBinaryPath)) {
      fail(`Failed to build host binary for "${effectName}" with IR set "${irSet}".`);
    }

    ensureDirectory(path.dirname(variantPath));
    fs.copyFileSync(builtBinaryPath, variantPath);
    return variantPath;
  }

  const binaryPath = hostBinaryPath(effectName);
  if (fs.existsSync(binaryPath)) {
    return binaryPath;
  }

  const result = spawnSync("make", ["host", `EFFECT=${effectName}`], {
    cwd: rootDir,
    stdio,
  });

  if (result.status !== 0 || !fs.existsSync(binaryPath)) {
    fail(`Failed to build host binary for "${effectName}".`);
  }

  return binaryPath;
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

function runHostBinary(effectName, args, options = {}) {
  const binaryPath = ensureHostBinary(effectName, options);
  const command = [shellQuote(binaryPath), ...args.map(shellQuote)].join(" ");
  const result = spawnSync("/bin/bash", ["-lc", command], {
    cwd: rootDir,
    encoding: "utf8",
    stdio: options.stdio ?? ["ignore", "pipe", "pipe"],
  });

  if (result.error) {
    throw result.error;
  }

  return result;
}

function buildAllHosts(stdio = "inherit") {
  const result = spawnSync("make", ["host-all"], {
    cwd: rootDir,
    stdio,
  });

  if (result.status !== 0) {
    fail("Failed to build all host binaries.");
  }
}

function parsePresetListing(listingText) {
  const presets = [];
  let currentPreset = null;
  let inPresetSection = false;

  for (const line of listingText.split(/\r?\n/)) {
    if (line === "Presets:") {
      inPresetSection = true;
      continue;
    }
    if (line === "Compiled assets:") {
      break;
    }

    if (!inPresetSection) {
      continue;
    }

    let match = line.match(/^  ([^:\s][^:]*): (.*)$/);
    if (match && !line.startsWith("    ")) {
      let description = match[2];
      let tapBpm = null;
      const tapMatch = description.match(/\s+\|\s+tap=([0-9.]+)\s+BPM$/);
      if (tapMatch) {
        tapBpm = Number.parseFloat(tapMatch[1]);
        description = description.slice(0, tapMatch.index);
      }
      currentPreset = {
        name: match[1],
        description,
        tapBpm,
        params: new Map(),
      };
      presets.push(currentPreset);
      continue;
    }

    match = line.match(/^    param (\d+) = ([^\s]+)$/);
    if (match && currentPreset) {
      currentPreset.params.set(Number.parseInt(match[1], 10), Number.parseFloat(match[2]));
    }
  }

  return presets;
}

function getPresets(effectName) {
  if (presetCache.has(effectName)) {
    return presetCache.get(effectName);
  }

  const listingResult = runHostBinary(effectName, ["--list-presets"]);
  if (listingResult.status !== 0) {
    const outputText = [listingResult.stdout, listingResult.stderr].filter(Boolean).join("\n").trim();
    fail(`Failed to load presets for "${effectName}".\n${outputText}`);
  }
  const presets = parsePresetListing(listingResult.stdout);
  presetCache.set(effectName, presets);
  return presets;
}

function createSession() {
  return {
    inputPath: "",
    outputPath: "",
    stages: [],
    lastRenderPath: "",
    lastTempDir: "",
    statusMessage: "Use `help` to see available commands.",
    detailTitle: "Details",
    detailBody: "Run `help`, `files`, `effects`, or `presets <effect|stage>` to inspect available options.",
  };
}

function cloneStage(stage) {
  return {
    effectName: stage.effectName,
    presetName: stage.presetName,
    tapBpm: stage.tapBpm,
    paramOverrides: new Map(stage.paramOverrides),
    assetSelection: stage.assetSelection ? { ...stage.assetSelection } : null,
  };
}

function createStage(effectName, presetName = null) {
  const effect = getEffect(effectName);
  return {
    effectName,
    presetName,
    tapBpm: null,
    paramOverrides: new Map(),
    assetSelection: effect.buildAssets?.irLibrary ? { irSet: effect.buildAssets.irLibrary.defaultSet ?? "auto" } : null,
  };
}

function findStage(session, oneBasedIndex) {
  const zeroBasedIndex = oneBasedIndex - 1;
  if (!Number.isInteger(zeroBasedIndex) || zeroBasedIndex < 0 || zeroBasedIndex >= session.stages.length) {
    fail(`Stage index must be in 1..${session.stages.length}.`);
  }
  return { stage: session.stages[zeroBasedIndex], stageIndex: zeroBasedIndex };
}

function parseStageIndex(value, stageCount) {
  const stageIndex = Number.parseInt(value, 10);
  if (!Number.isInteger(stageIndex) || stageIndex < 1 || stageIndex > stageCount) {
    fail(`Stage index must be in 1..${stageCount}.`);
  }
  return stageIndex;
}

function resolveParameter(effect, token) {
  if (/^\d+$/.test(token)) {
    const paramIdx = Number.parseInt(token, 10);
    const parameter = effect.parameters.find((entry) => entry.paramIdx === paramIdx);
    if (!parameter) {
      fail(`Effect "${effect.name}" does not expose parameter index ${paramIdx}.`);
    }
    return parameter;
  }

  const normalized = token.toLowerCase();
  const parameter = effect.parameters.find(
    (entry) => entry.id.toLowerCase() === normalized || entry.label.toLowerCase() === normalized,
  );
  if (!parameter) {
    fail(`Unknown parameter "${token}" for effect "${effect.name}".`);
  }
  return parameter;
}

function getPresetByName(effectName, presetName) {
  const preset = getPresets(effectName).find((entry) => entry.name === presetName);
  if (!preset) {
    fail(`Unknown preset "${presetName}" for effect "${effectName}".`);
  }
  return preset;
}

function getEffectiveParameters(stage) {
  const effect = getEffect(stage.effectName);
  const values = new Map(effect.parameters.map((parameter) => [parameter.paramIdx, parameter.defaultValue ?? 0.0]));

  if (stage.presetName) {
    const preset = getPresetByName(stage.effectName, stage.presetName);
    for (const [paramIdx, value] of preset.params.entries()) {
      values.set(paramIdx, value);
    }
  }

  for (const [paramIdx, value] of stage.paramOverrides.entries()) {
    values.set(paramIdx, value);
  }

  return values;
}

function getEffectiveTapBpm(stage) {
  if (stage.tapBpm !== null) {
    return stage.tapBpm;
  }

  if (stage.presetName) {
    return getPresetByName(stage.effectName, stage.presetName).tapBpm ?? null;
  }

  return null;
}

function ensureOutputPath(outputPath, inputPath) {
  if (outputPath) {
    return path.extname(outputPath).toLowerCase() === ".wav" ? outputPath : `${outputPath}.wav`;
  }

  ensureDirectory(testOutputDir);
  const inputBase = inputPath ? path.basename(inputPath, path.extname(inputPath)) : "chain";
  return path.join(testOutputDir, `${inputBase}-runtime-chain.wav`);
}

function listInputCandidates() {
  const candidates = [];

  for (const root of inputSearchRoots) {
    if (!fs.existsSync(root)) {
      continue;
    }

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isFile()) {
        continue;
      }
      const extension = path.extname(entry.name).toLowerCase();
      if (!supportedAudioExtensions.has(extension) || entry.name.includes(":Zone.Identifier")) {
        continue;
      }
      candidates.push(path.join(root, entry.name));
    }
  }

  return candidates.sort();
}

function serializeSession(session) {
  return {
    inputPath: session.inputPath,
    outputPath: session.outputPath,
    stages: session.stages.map((stage) => ({
      effectName: stage.effectName,
      presetName: stage.presetName,
      tapBpm: stage.tapBpm,
      paramOverrides: Object.fromEntries(stage.paramOverrides.entries()),
      assetSelection: stage.assetSelection,
    })),
  };
}

function loadSessionFromObject(serialized) {
  const nextSession = createSession();
  nextSession.inputPath = serialized.inputPath ?? "";
  nextSession.outputPath = serialized.outputPath ?? "";
  nextSession.stages = (serialized.stages ?? []).map((entry) => {
    const effect = getEffect(entry.effectName);
    return {
      effectName: entry.effectName,
      presetName: entry.presetName ?? null,
      tapBpm: entry.tapBpm ?? null,
      paramOverrides: new Map(
        Object.entries(entry.paramOverrides ?? {}).map(([paramIdx, value]) => [Number.parseInt(paramIdx, 10), Number(value)]),
      ),
      assetSelection: entry.assetSelection ?? (effect.buildAssets?.irLibrary ? { irSet: effect.buildAssets.irLibrary.defaultSet ?? "auto" } : null),
    };
  });
  return nextSession;
}

function renderSession(session) {
  if (!session.inputPath) {
    fail("Set an input file first with `input <path>`.");
  }
  if (!fs.existsSync(session.inputPath)) {
    fail(`Input file does not exist: ${session.inputPath}`);
  }
  if (session.stages.length === 0) {
    fail("Add at least one stage before rendering.");
  }

  const finalOutputPath = ensureOutputPath(session.outputPath, session.inputPath);
  ensureDirectory(path.dirname(finalOutputPath));
  ensureDirectory(chainBuildRoot);

  const tempDir = fs.mkdtempSync(path.join(chainBuildRoot, "render-"));
  let currentInputPath = session.inputPath;

  for (let stageIndex = 0; stageIndex < session.stages.length; stageIndex += 1) {
    const stage = session.stages[stageIndex];
    const effect = getEffect(stage.effectName);
    const stageOutputPath =
      stageIndex === session.stages.length - 1
        ? finalOutputPath
        : path.join(tempDir, `${String(stageIndex + 1).padStart(2, "0")}-${effect.name}.wav`);

    const args = [];
    if (stage.presetName) {
      args.push("--preset", stage.presetName);
    }
    const tapBpm = getEffectiveTapBpm(stage);
    if (tapBpm !== null) {
      args.push("--tap-bpm", String(tapBpm));
    }
    for (const [paramIdx, value] of [...stage.paramOverrides.entries()].sort((left, right) => left[0] - right[0])) {
      args.push("--param", `${paramIdx}=${value}`);
    }
    args.push("--input", currentInputPath, "--output", stageOutputPath);

    const runResult = runHostBinary(stage.effectName, args, {
      irSet: stage.assetSelection?.irSet ?? null,
    });
    if (runResult.status !== 0) {
      const outputText = [runResult.stdout, runResult.stderr].filter(Boolean).join("\n").trim();
      fail(`Stage ${stageIndex + 1} (${effect.name}) failed.\n${outputText}`);
    }

    currentInputPath = stageOutputPath;
  }

  session.lastRenderPath = finalOutputPath;
  session.lastTempDir = tempDir;
  session.statusMessage = `Rendered ${session.stages.length} stages to ${finalOutputPath}`;
  return finalOutputPath;
}

function buildGeneratedConfigFromSession(session, generatedName, promptApi) {
  if (session.stages.length < 2) {
    fail("Generated chains require at least two stages.");
  }

  const allComposableEffects = discoverEffectMetadata();
  for (const stage of session.stages) {
    if (!allComposableEffects.find((entry) => entry.name === stage.effectName)) {
      fail(`Effect "${stage.effectName}" does not expose metadata and cannot be generated into a device chain.`);
    }
  }

  return (async () => {
    const stageMetas = chainCore.createStageInstances(
      session.stages.map((stage) => stage.effectName),
      allComposableEffects,
    );
    const stageAssetSelections = new Map();
    for (let stageIndex = 0; stageIndex < stageMetas.length; stageIndex += 1) {
      const stage = stageMetas[stageIndex];
      if (!stage.buildAssets?.irLibrary) {
        continue;
      }
      const sessionStage = session.stages[stageIndex];
      const setName = await promptApi.promptText(
        `IR set for ${stage.stageKey}`,
        sessionStage.assetSelection?.irSet ?? stage.buildAssets.irLibrary.defaultSet ?? "auto",
      );
      stageAssetSelections.set(stage.stageKey, { irSet: setName });
    }

    const bufferAllocations = new Map();
    for (const stage of stageMetas) {
      const minimum = stage.workingBuffer.minFloats ?? 0;
      const suggested = stage.workingBuffer.defaultFloats ?? minimum;
      const allocated = await promptApi.promptInt(`Working buffer floats for ${stage.stageKey}`, suggested, minimum, 2_400_000);
      bufferAllocations.set(stage.stageKey, allocated);
    }
    chainCore.buildBufferAllocationMap(stageMetas, bufferAllocations);

    const effectiveValues = new Map();
    const allParameters = [];
    for (let stageIndex = 0; stageIndex < session.stages.length; stageIndex += 1) {
      const runtimeStage = session.stages[stageIndex];
      const stageMeta = stageMetas[stageIndex];
      const values = getEffectiveParameters(runtimeStage);
      for (const parameter of stageMeta.parameters) {
        const value = Number(values.get(parameter.paramIdx) ?? parameter.defaultValue ?? 0.0);
        effectiveValues.set(chainCore.stageInstanceKey(stageMeta.stageKey, parameter.id), value);
        allParameters.push({
          stageIndex,
          parameter,
          summary: `${stageMeta.stageKey}.${parameter.id} = ${value.toFixed(2)}`,
        });
      }
    }

    const knobRoutes = [];
    const knobDefaults = new Map();
    const usedTargets = new Set();
    for (const knobId of chainCore.knobIds) {
      const remainingTargets = allParameters.filter(
        (entry) => !usedTargets.has(chainCore.stageInstanceKey(stageMetas[entry.stageIndex].stageKey, entry.parameter.id)),
      );
      const routeCount = await promptApi.promptInt(
        `How many routes for knob "${knobId}"`,
        remainingTargets.length > 0 ? 1 : 0,
        0,
        remainingTargets.length,
      );
      const routes = [];
      for (let routeIndex = 0; routeIndex < routeCount; routeIndex += 1) {
        const availableTargets = allParameters
          .filter(
            (entry) => !usedTargets.has(chainCore.stageInstanceKey(stageMetas[entry.stageIndex].stageKey, entry.parameter.id)),
          )
          .map((entry) => ({
            summary: entry.summary,
            route: { stageIndex: entry.stageIndex, parameterId: entry.parameter.id },
          }));
        const choice = await promptApi.promptChoice(
          `Route ${knobId} target ${routeIndex + 1}`,
          availableTargets.map((entry) => entry.summary),
          0,
        );
        const selectedRoute = availableTargets[choice].route;
        const transformIndex = await promptApi.promptChoice(
          `Transform for ${stageMetas[selectedRoute.stageIndex].stageKey}.${selectedRoute.parameterId}`,
          chainCore.transformKinds.map((entry) => entry.label),
          0,
        );
        const transformDefinition = chainCore.transformKinds[transformIndex];
        const transform = { kind: transformDefinition.id };
        if (transformDefinition.requiresOperand) {
          transform.operand = await promptApi.promptFloat(
            `Operand for ${transformDefinition.label}`,
            transformDefinition.id === "add" ? 0.0 : 1.0,
            -8.0,
            8.0,
          );
        }
        routes.push({ ...selectedRoute, transform });
        usedTargets.add(chainCore.stageInstanceKey(stageMetas[selectedRoute.stageIndex].stageKey, selectedRoute.parameterId));
      }
      knobRoutes.push(routes);
      knobDefaults.set(knobId, await promptApi.promptFloat(`Default raw value for knob "${knobId}"`, 0.5, 0.0, 1.0));
    }

    const fixedValues = new Map();
    for (const stage of stageMetas) {
      for (const parameter of stage.parameters) {
        const key = chainCore.stageInstanceKey(stage.stageKey, parameter.id);
        if (!usedTargets.has(key)) {
          fixedValues.set(key, effectiveValues.get(key));
        }
      }
    }

    const actionRoutes = [];
    for (const actionInfo of chainCore.actionIds) {
      const entries = [];
      for (let stageIndex = 0; stageIndex < stageMetas.length; stageIndex += 1) {
        const stage = stageMetas[stageIndex];
        entries.push({
          summary: `toggle bypass for ${stage.stageKey}`,
          route: { type: "toggle_bypass", stageIndex },
        });
        for (const stageAction of stage.actions) {
          entries.push({
            summary: `${stage.stageKey}.${stageAction.id} (${stageAction.label})`,
            route: { type: "stage_action", stageIndex, actionId: stageAction.id },
          });
        }
      }
      const routeCount = await promptApi.promptInt(`How many routes for ${actionInfo.label}`, 0, 0, entries.length);
      const routes = [];
      const usedActionEntries = new Set();
      for (let routeIndex = 0; routeIndex < routeCount; routeIndex += 1) {
        const availableEntries = entries.filter((_, index) => !usedActionEntries.has(index));
        const choice = await promptApi.promptChoice(
          `Route ${actionInfo.label} target ${routeIndex + 1}`,
          availableEntries.map((entry) => entry.summary),
          0,
        );
        const selectedEntry = availableEntries[choice];
        const selectedIndex = entries.indexOf(selectedEntry);
        usedActionEntries.add(selectedIndex);
        routes.push(selectedEntry.route);
      }
      actionRoutes.push(routes);
    }

    return chainCore.finalizeConfig({
      name: generatedName,
      stages: stageMetas,
      bufferAllocations,
      knobDefaults,
      knobRoutes,
      fixedValues,
      initialValues: effectiveValues,
      actionRoutes,
      stageAssetSelections,
    });
  })();
}

async function generateEffectFromSession(session, generatedName, promptApi, force = false) {
  const config = await buildGeneratedConfigFromSession(session, generatedName, promptApi);
  chainCore.writeGeneratedEffect(config, force);
  refreshEffects();
  return config;
}

module.exports = {
  buildAllHosts,
  buildGeneratedConfigFromSession,
  generateEffectFromSession,
  createSession,
  createStage,
  ensureHostBinary,
  ensureOutputPath,
  getEffect,
  getEffects,
  getEffectiveParameters,
  getEffectiveTapBpm,
  getPresetByName,
  getPresets,
  listInputCandidates,
  loadSessionFromObject,
  parseStageIndex,
  refreshEffects,
  renderSession,
  resolveParameter,
  rootDir,
  serializeSession,
  findStage,
  cloneStage,
};
