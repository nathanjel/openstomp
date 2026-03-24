const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { randomUUID } = require("crypto");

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

function createKnobDefaults() {
  return new Map(chainCore.knobIds.map((knobId) => [knobId, 0.5]));
}

function createKnobRouteMap() {
  return new Map(chainCore.knobIds.map((knobId) => [knobId, []]));
}

function createActionRouteMap() {
  return new Map(chainCore.actionIds.map((actionInfo) => [actionInfo.key, []]));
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
    knobDefaults: createKnobDefaults(),
    knobRoutes: createKnobRouteMap(),
    actionRoutes: createActionRouteMap(),
    lastRenderPath: "",
    lastTempDir: "",
    statusMessage: "Use `help` to see available commands.",
    detailTitle: "Details",
    detailBody: "Run `help`, `files`, `effects`, or `presets <effect|stage>` to inspect available options.",
  };
}

function cloneStage(stage) {
  return {
    stageId: stage.stageId,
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
    stageId: randomUUID(),
    effectName,
    presetName,
    tapBpm: null,
    paramOverrides: new Map(),
    assetSelection: effect.buildAssets?.irLibrary ? { irSet: effect.buildAssets.irLibrary.defaultSet ?? "auto" } : null,
  };
}

function resolveKnobId(knobId) {
  const normalized = String(knobId).toLowerCase();
  if (!chainCore.knobIds.includes(normalized)) {
    fail(`Unknown knob "${knobId}". Use ${chainCore.knobIds.join(", ")}.`);
  }
  return normalized;
}

function resolveActionId(actionId) {
  const normalized = String(actionId).toLowerCase();
  if (!chainCore.actionIds.find((entry) => entry.key === normalized)) {
    fail(`Unknown action "${actionId}". Use ${chainCore.actionIds.map((entry) => entry.key).join(", ")}.`);
  }
  return normalized;
}

function normalizeTransformFromSpec(spec) {
  if (!spec || spec === "x" || spec === "identity") {
    return { kind: "identity" };
  }
  const [kindText, operandText] = String(spec).split(":");
  const kind = String(kindText).trim().toLowerCase();
  const definition = chainCore.transformKinds.find((entry) => entry.id === kind);
  if (!definition) {
    fail(
      `Unknown transform "${spec}". Use ${chainCore.transformKinds.map((entry) => entry.id).join(", ")}.`,
    );
  }
  if (!definition.requiresOperand) {
    return { kind };
  }
  const operand = Number.parseFloat(operandText);
  if (!Number.isFinite(operand)) {
    fail(`Transform "${kind}" requires a numeric operand.`);
  }
  return { kind, operand };
}

function stageById(session, stageId) {
  return session.stages.find((stage) => stage.stageId === stageId) ?? null;
}

function ensureStageTarget(session, stageIndexToken, parameterToken) {
  const { stage, stageIndex } = findStage(session, parseStageIndex(stageIndexToken, session.stages.length));
  const effect = getEffect(stage.effectName);
  const parameter = resolveParameter(effect, parameterToken);
  return {
    stage,
    stageIndex,
    parameter,
  };
}

function parseActionTargetForSession(session, targetSpec) {
  if (targetSpec.startsWith("toggle:")) {
    const stageIndexToken = targetSpec.slice("toggle:".length);
    const { stage } = findStage(session, parseStageIndex(stageIndexToken, session.stages.length));
    return { type: "toggle_bypass", stageId: stage.stageId };
  }

  const [stageToken, actionIdText] = targetSpec.split(".");
  if (!stageToken || !actionIdText) {
    fail("Action target must be toggle:<stage> or <stage>.<action-id>.");
  }
  const { stage } = findStage(session, parseStageIndex(stageToken, session.stages.length));
  const effect = getEffect(stage.effectName);
  const action = effect.actions.find((entry) => entry.id === actionIdText);
  if (!action) {
    fail(`Stage ${stageToken} (${effect.name}) does not expose action "${actionIdText}".`);
  }
  return { type: "stage_action", stageId: stage.stageId, actionId: action.id };
}

function pruneControlMappings(session) {
  const stageIds = new Set(session.stages.map((stage) => stage.stageId));
  for (const knobId of chainCore.knobIds) {
    const routes = session.knobRoutes.get(knobId) ?? [];
    session.knobRoutes.set(
      knobId,
      routes.filter((route) => stageIds.has(route.stageId)),
    );
  }
  for (const actionInfo of chainCore.actionIds) {
    const routes = session.actionRoutes.get(actionInfo.key) ?? [];
    session.actionRoutes.set(
      actionInfo.key,
      routes.filter((route) => stageIds.has(route.stageId)),
    );
  }
}

function setKnobDefault(session, knobId, value) {
  const normalizedKnobId = resolveKnobId(knobId);
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    fail("Knob default must be numeric.");
  }
  session.knobDefaults.set(normalizedKnobId, Math.min(Math.max(numeric, 0.0), 1.0));
}

function mapKnob(session, knobId, stageIndexToken, parameterToken, transformSpec = "identity") {
  const normalizedKnobId = resolveKnobId(knobId);
  const { stage, parameter } = ensureStageTarget(session, stageIndexToken, parameterToken);
  const transform = normalizeTransformFromSpec(transformSpec);

  for (const currentKnobId of chainCore.knobIds) {
    const filteredRoutes = (session.knobRoutes.get(currentKnobId) ?? []).filter(
      (route) => !(route.stageId === stage.stageId && route.parameterId === parameter.id),
    );
    session.knobRoutes.set(currentKnobId, filteredRoutes);
  }

  const routes = session.knobRoutes.get(normalizedKnobId) ?? [];
  routes.push({
    stageId: stage.stageId,
    parameterId: parameter.id,
    transform,
  });
  session.knobRoutes.set(normalizedKnobId, routes);
}

function unmapKnob(session, knobId, stageIndexToken = null, parameterToken = null) {
  const normalizedKnobId = resolveKnobId(knobId);
  if (stageIndexToken === null || stageIndexToken === "all") {
    session.knobRoutes.set(normalizedKnobId, []);
    return;
  }
  const { stage, parameter } = ensureStageTarget(session, stageIndexToken, parameterToken);
  const filteredRoutes = (session.knobRoutes.get(normalizedKnobId) ?? []).filter(
    (route) => !(route.stageId === stage.stageId && route.parameterId === parameter.id),
  );
  session.knobRoutes.set(normalizedKnobId, filteredRoutes);
}

function mapAction(session, actionId, targetSpec) {
  const normalizedActionId = resolveActionId(actionId);
  const parsedTarget = parseActionTargetForSession(session, targetSpec);
  const routes = session.actionRoutes.get(normalizedActionId) ?? [];
  const duplicate = routes.find((route) =>
    route.type === parsedTarget.type &&
    route.stageId === parsedTarget.stageId &&
    (route.type !== "stage_action" || route.actionId === parsedTarget.actionId));
  if (!duplicate) {
    routes.push(parsedTarget);
    session.actionRoutes.set(normalizedActionId, routes);
  }
}

function unmapAction(session, actionId, targetSpec = null) {
  const normalizedActionId = resolveActionId(actionId);
  if (targetSpec === null || targetSpec === "all") {
    session.actionRoutes.set(normalizedActionId, []);
    return;
  }
  const parsedTarget = parseActionTargetForSession(session, targetSpec);
  const filteredRoutes = (session.actionRoutes.get(normalizedActionId) ?? []).filter((route) => {
    if (route.type !== parsedTarget.type || route.stageId !== parsedTarget.stageId) {
      return true;
    }
    if (route.type === "stage_action") {
      return route.actionId !== parsedTarget.actionId;
    }
    return false;
  });
  session.actionRoutes.set(normalizedActionId, filteredRoutes);
}

function summarizeControlMappings(session) {
  const stageLabels = new Map(
    session.stages.map((stage, index) => [stage.stageId, `${index + 1}.${stage.effectName}`]),
  );
  const lines = ["Knobs:"];
  for (const knobId of chainCore.knobIds) {
    const routes = session.knobRoutes.get(knobId) ?? [];
    const defaultValue = Number(session.knobDefaults.get(knobId) ?? 0.5).toFixed(2);
    const routeText = routes.length === 0
      ? "unused"
      : routes
        .map((route) => {
          const stageLabel = stageLabels.get(route.stageId) ?? "(missing stage)";
          const transform = chainCore.transformKinds.find((entry) => entry.id === route.transform?.kind)?.id ?? "identity";
          const summary = route.transform?.operand !== undefined ? `${transform}:${route.transform.operand}` : transform;
          return `${stageLabel}.${route.parameterId} via ${summary}`;
        })
        .join("; ");
    lines.push(`  ${knobId}: default=${defaultValue} | ${routeText}`);
  }
  lines.push("Actions:");
  for (const actionInfo of chainCore.actionIds) {
    const routes = session.actionRoutes.get(actionInfo.key) ?? [];
    const routeText = routes.length === 0
      ? "none"
      : routes
        .map((route) => {
          const stageLabel = stageLabels.get(route.stageId) ?? "(missing stage)";
          return route.type === "toggle_bypass"
            ? `toggle:${stageLabel}`
            : `${stageLabel}.${route.actionId}`;
        })
        .join("; ");
    lines.push(`  ${actionInfo.key}: ${routeText}`);
  }
  return lines.join("\n");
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
    knobDefaults: Object.fromEntries(session.knobDefaults.entries()),
    knobRoutes: Object.fromEntries(
      chainCore.knobIds.map((knobId) => [knobId, session.knobRoutes.get(knobId) ?? []]),
    ),
    actionRoutes: Object.fromEntries(
      chainCore.actionIds.map((actionInfo) => [actionInfo.key, session.actionRoutes.get(actionInfo.key) ?? []]),
    ),
    stages: session.stages.map((stage) => ({
      stageId: stage.stageId,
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
  for (const knobId of chainCore.knobIds) {
    const rawValue = serialized.knobDefaults?.[knobId];
    if (rawValue !== undefined) {
      nextSession.knobDefaults.set(knobId, Math.min(Math.max(Number(rawValue), 0.0), 1.0));
    }
    nextSession.knobRoutes.set(
      knobId,
      (serialized.knobRoutes?.[knobId] ?? []).map((route) => ({
        stageId: route.stageId,
        parameterId: route.parameterId,
        transform: normalizeTransformFromSpec(
          route.transform?.operand !== undefined
            ? `${route.transform.kind}:${route.transform.operand}`
            : route.transform?.kind ?? "identity",
        ),
      })),
    );
  }
  for (const actionInfo of chainCore.actionIds) {
    nextSession.actionRoutes.set(
      actionInfo.key,
      (serialized.actionRoutes?.[actionInfo.key] ?? []).map((route) => ({
        type: route.type,
        stageId: route.stageId,
        actionId: route.actionId,
      })),
    );
  }
  nextSession.stages = (serialized.stages ?? []).map((entry) => {
    const effect = getEffect(entry.effectName);
    return {
      stageId: entry.stageId ?? randomUUID(),
      effectName: entry.effectName,
      presetName: entry.presetName ?? null,
      tapBpm: entry.tapBpm ?? null,
      paramOverrides: new Map(
        Object.entries(entry.paramOverrides ?? {}).map(([paramIdx, value]) => [Number.parseInt(paramIdx, 10), Number(value)]),
      ),
      assetSelection: entry.assetSelection ?? (effect.buildAssets?.irLibrary ? { irSet: effect.buildAssets.irLibrary.defaultSet ?? "auto" } : null),
    };
  });
  pruneControlMappings(nextSession);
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
    const sessionStageIndexById = new Map(session.stages.map((stage, stageIndex) => [stage.stageId, stageIndex]));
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
      const sessionRoutes = (session.knobRoutes.get(knobId) ?? [])
        .map((route) => {
          const sessionStageIndex = sessionStageIndexById.get(route.stageId);
          if (sessionStageIndex === undefined) {
            return null;
          }
          const stageMeta = stageMetas[sessionStageIndex];
          const parameter = stageMeta.parameters.find((entry) => entry.id === route.parameterId);
          if (!parameter) {
            return null;
          }
          return {
            stageIndex: sessionStageIndex,
            parameterId: parameter.id,
            transform: route.transform,
          };
        })
        .filter((route) => route !== null);

      const routes = [];
      if (sessionRoutes.length > 0) {
        for (const route of sessionRoutes) {
          const targetKey = chainCore.stageInstanceKey(stageMetas[route.stageIndex].stageKey, route.parameterId);
          if (usedTargets.has(targetKey)) {
            continue;
          }
          usedTargets.add(targetKey);
          routes.push(route);
        }
      } else {
        const remainingTargets = allParameters.filter(
          (entry) => !usedTargets.has(chainCore.stageInstanceKey(stageMetas[entry.stageIndex].stageKey, entry.parameter.id)),
        );
        const routeCount = await promptApi.promptInt(
          `How many routes for knob "${knobId}"`,
          remainingTargets.length > 0 ? 1 : 0,
          0,
          remainingTargets.length,
        );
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
      }
      knobRoutes.push(routes);
      const defaultKnobValue = session.knobDefaults.get(knobId);
      knobDefaults.set(
        knobId,
        sessionRoutes.length > 0
          ? Math.min(Math.max(Number(defaultKnobValue ?? 0.5), 0.0), 1.0)
          : await promptApi.promptFloat(
            `Default raw value for knob "${knobId}"`,
            Number(defaultKnobValue ?? 0.5),
            0.0,
            1.0,
          ),
      );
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
      const sessionRoutes = (session.actionRoutes.get(actionInfo.key) ?? [])
        .map((route) => {
          const sessionStageIndex = sessionStageIndexById.get(route.stageId);
          if (sessionStageIndex === undefined) {
            return null;
          }
          if (route.type === "toggle_bypass") {
            return { type: "toggle_bypass", stageIndex: sessionStageIndex };
          }
          const stage = stageMetas[sessionStageIndex];
          const action = stage.actions.find((entry) => entry.id === route.actionId);
          if (!action) {
            return null;
          }
          return { type: "stage_action", stageIndex: sessionStageIndex, actionId: action.id };
        })
        .filter((route) => route !== null);
      if (sessionRoutes.length > 0) {
        actionRoutes.push(sessionRoutes);
        continue;
      }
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
  setKnobDefault,
  mapKnob,
  unmapKnob,
  mapAction,
  unmapAction,
  summarizeControlMappings,
  pruneControlMappings,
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
