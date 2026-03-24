#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const readline = require("readline/promises");
const { spawnSync } = require("child_process");
const { stdin: input, stdout: output } = require("process");
const chainGenerator = require("./generate_chain_effect.js");

const rootDir = path.resolve(__dirname, "..");
const effectsDir = path.join(rootDir, "effects");
const buildHostRoot = path.join(rootDir, "build", "host");
const chainBuildRoot = path.join(rootDir, "build", "chain_console");
const testOutputDir = path.join(rootDir, "test", "outputs");
const inputSearchRoots = [
  path.join(rootDir, "test", "inputs", "user"),
  path.join(rootDir, "test", "clean"),
];
const supportedAudioExtensions = new Set([".wav", ".mp3"]);
const isTtyUi = Boolean(input.isTTY && output.isTTY);

const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
};

const effectCache = discoverEffects();
const presetCache = new Map();

function bold(value) {
  return isTtyUi ? `${colors.bold}${value}${colors.reset}` : value;
}

function tone(value, color) {
  return isTtyUi ? `${color}${value}${colors.reset}` : value;
}

function clearScreen() {
  if (isTtyUi) {
    output.write("\x1bc");
  }
}

function fail(message) {
  throw new Error(message);
}

function discoverEffects() {
  return fs
    .readdirSync(effectsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((effectName) => fs.existsSync(path.join(effectsDir, effectName, "compose.json")))
    .filter((effectName) => fs.existsSync(path.join(effectsDir, effectName, "HostSupport.cpp")))
    .map((effectName) => {
      const metadata = JSON.parse(
        fs.readFileSync(path.join(effectsDir, effectName, "compose.json"), "utf8"),
      );
      return {
        name: effectName,
        displayName: metadata.displayName ?? effectName,
        parameters: (metadata.parameters ?? [])
          .slice()
          .sort((left, right) => left.paramIdx - right.paramIdx),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

function getEffect(effectName) {
  const effect = effectCache.find((entry) => entry.name === effectName);
  if (!effect) {
    fail(`Unknown effect "${effectName}".`);
  }
  return effect;
}

function ensureDirectory(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function hostBinaryPath(effectName) {
  return path.join(buildHostRoot, effectName, "fxpatch-host");
}

function ensureHostBinary(effectName) {
  const binaryPath = hostBinaryPath(effectName);
  if (fs.existsSync(binaryPath)) {
    return binaryPath;
  }

  const result = spawnSync("make", ["host", `EFFECT=${effectName}`], {
    cwd: rootDir,
    stdio: "inherit",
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
  const binaryPath = ensureHostBinary(effectName);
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

function buildAllHosts() {
  const result = spawnSync("make", ["host-all"], {
    cwd: rootDir,
    stdio: "inherit",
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
  const listing = listingResult.stdout;
  const presets = parsePresetListing(listing);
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
  };
}

function createStage(effectName, presetName = null) {
  getEffect(effectName);
  return {
    effectName,
    presetName,
    tapBpm: null,
    paramOverrides: new Map(),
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
    if (path.extname(outputPath).toLowerCase() !== ".wav") {
      return `${outputPath}.wav`;
    }
    return outputPath;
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
      if (!supportedAudioExtensions.has(extension)) {
        continue;
      }
      if (entry.name.includes(":Zone.Identifier")) {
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
    })),
  };
}

function loadSessionFromObject(serialized) {
  const nextSession = createSession();
  nextSession.inputPath = serialized.inputPath ?? "";
  nextSession.outputPath = serialized.outputPath ?? "";
  nextSession.stages = (serialized.stages ?? []).map((entry) => ({
    effectName: entry.effectName,
    presetName: entry.presetName ?? null,
    tapBpm: entry.tapBpm ?? null,
    paramOverrides: new Map(
      Object.entries(entry.paramOverrides ?? {}).map(([paramIdx, value]) => [
        Number.parseInt(paramIdx, 10),
        Number(value),
      ]),
    ),
  }));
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

    const runResult = runHostBinary(stage.effectName, args);

    if (runResult.status !== 0) {
      const outputText = [runResult.stdout, runResult.stderr].filter(Boolean).join("\n").trim();
      fail(`Stage ${stageIndex + 1} (${effect.name}) failed.\n${outputText}`);
    }

    currentInputPath = stageOutputPath;
  }

  session.lastRenderPath = finalOutputPath;
  session.lastTempDir = tempDir;
  session.statusMessage = `Rendered ${session.stages.length} stages to ${finalOutputPath}`;
}

function setDetail(session, title, body) {
  session.detailTitle = title;
  session.detailBody = body;

  if (!isTtyUi) {
    output.write(`${body}${body.endsWith("\n") ? "" : "\n"}`);
  }
}

function summarizeStage(stage, oneBasedIndex) {
  const effect = getEffect(stage.effectName);
  const effectiveParams = getEffectiveParameters(stage);
  const tapBpm = getEffectiveTapBpm(stage);
  const paramSummary = effect.parameters
    .map((parameter) => `${parameter.id}=${Number(effectiveParams.get(parameter.paramIdx) ?? 0).toFixed(2)}`)
    .join("  ");
  const presetSummary = stage.presetName ? ` preset=${stage.presetName}` : "";
  const tapSummary = tapBpm !== null ? ` tap=${tapBpm}` : "";
  return `${oneBasedIndex}. ${tone(effect.name, colors.cyan)}${presetSummary}${tapSummary}\n   ${paramSummary}`;
}

function renderDashboard(session) {
  clearScreen();
  output.write(`${bold("Host Chain Console")}\n`);
  output.write(`${tone("Input", colors.cyan)}:  ${session.inputPath || tone("(not set)", colors.dim)}\n`);
  output.write(`${tone("Output", colors.cyan)}: ${ensureOutputPath(session.outputPath, session.inputPath || "chain")}\n`);
  output.write(`${tone("Status", colors.cyan)}: ${session.statusMessage}\n`);
  if (session.lastRenderPath) {
    output.write(`${tone("Last Render", colors.cyan)}: ${session.lastRenderPath}\n`);
  }
  output.write("\n");
  output.write(`${bold("Chain")}\n`);
  if (session.stages.length === 0) {
    output.write(`  ${tone("(empty)", colors.dim)}\n`);
  } else {
    for (let index = 0; index < session.stages.length; index += 1) {
      output.write(`  ${summarizeStage(session.stages[index], index + 1)}\n`);
    }
  }
  output.write("\n");
  output.write(`${bold("Commands")}\n`);
  output.write("  help | show | files | effects | presets <effect|stage>\n");
  output.write("  input <path> | output <path> | add <effect> [preset] | insert <index> <effect> [preset]\n");
  output.write("  remove <index> | move <from> <to> | preset <stage> <name|none> | tap <stage> <bpm|none>\n");
  output.write("  param <stage> <param-id|param-idx> <value> | reset-param <stage> <param|all>\n");
  output.write("  build <effect|all> | render [output.wav] | generate <effect> [--force]\n");
  output.write("  save <file.json> | load <file.json> | clear | quit\n\n");
  output.write(`${bold(session.detailTitle || "Details")}\n`);
  output.write(`${session.detailBody || tone("(empty)", colors.dim)}\n`);
}

function formatHelpText() {
  return [
    "help",
    "  Show the command list.",
    "files",
    "  List candidate input files from test/inputs/user and test/clean.",
    "effects",
    "  List available standalone host effects.",
    "presets <effect|stage-index>",
    "  List presets for an effect name or current stage number.",
    "input <path>",
    "  Set the source audio file (.wav or .mp3).",
    "output <path>",
    "  Set the final output WAV path.",
    "add <effect> [preset]",
    "insert <index> <effect> [preset]",
    "  Add a stage to the end or insert before index.",
    "remove <index>",
    "move <from> <to>",
    "  Delete or reorder stages.",
    "preset <stage> <preset-name|none>",
    "tap <stage> <bpm|none>",
    "  Change the preset or tap tempo for one stage.",
    "param <stage> <param-id|param-idx> <value>",
    "reset-param <stage> <param-id|param-idx|all>",
    "  Override or clear explicit parameter overrides on one stage.",
    "build <effect|all>",
    "  Build one host binary or all host binaries.",
    "render [output.wav]",
    "  Run the chain in order using per-effect host binaries.",
    "generate <effect-name> [--force]",
    "  Use the current stage order and current parameter values, then assign knobs/actions and write a generated device chain.",
    "save <file.json>",
    "load <file.json>",
    "  Persist or restore the current chain session.",
    "clear",
    "  Remove all stages.",
    "quit",
    "  Exit the console.",
  ].join("\n");
}

function formatEffectsText() {
  return effectCache.map((effect) => `${effect.name.padEnd(24)} ${effect.displayName}`).join("\n");
}

function formatPresetsText(target, session) {
  let effectName = target;
  if (/^\d+$/.test(target)) {
    const { stage } = findStage(session, Number.parseInt(target, 10));
    effectName = stage.effectName;
  }

  const presets = getPresets(effectName);
  const lines = [`Presets for ${effectName}`];
  if (presets.length === 0) {
    lines.push("  (none)");
    return lines.join("\n");
  }
  for (const preset of presets) {
    const params = [...preset.params.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([paramIdx, value]) => `p${paramIdx}=${value}`)
      .join("  ");
    const tap = preset.tapBpm !== null ? `  tap=${preset.tapBpm}` : "";
    lines.push(`  ${preset.name}: ${preset.description}${tap}`);
    if (params) {
      lines.push(`    ${params}`);
    }
  }
  return lines.join("\n");
}

function formatFilesText() {
  const files = listInputCandidates();
  if (files.length === 0) {
    return "(no candidate input files found)";
  }
  return files.join("\n");
}

async function promptChoice(rl, title, entries, defaultIndex = 0) {
  for (;;) {
    output.write(`${title}\n`);
    for (let index = 0; index < entries.length; index += 1) {
      output.write(`  ${index + 1}. ${entries[index]}\n`);
    }
    const answer = (await rl.question(`Select [${defaultIndex + 1}]: `)).trim();
    if (answer === "") {
      return defaultIndex;
    }
    const parsed = Number.parseInt(answer, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= entries.length) {
      return parsed - 1;
    }
    output.write("Invalid selection.\n");
  }
}

async function promptInt(rl, label, defaultValue, minimum, maximum) {
  for (;;) {
    const answer = (await rl.question(`${label} [${defaultValue}]: `)).trim();
    const parsed = answer === "" ? defaultValue : Number.parseInt(answer, 10);
    if (Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum) {
      return parsed;
    }
    output.write(`Enter an integer in ${minimum}..${maximum}.\n`);
  }
}

function formatGeneratedSummary(config) {
  const lines = [`Generated effect: ${config.name}`, "Stages:"];
  for (const stage of config.stages) {
    lines.push(`  - ${stage.stageKey} (${stage.effectName}) | buffer=${stage.allocatedFloats} floats | offset=${stage.bufferOffset}`);
  }
  lines.push("Knobs:");
  for (let knobIndex = 0; knobIndex < chainGenerator.knobIds.length; knobIndex += 1) {
    const route = config.knobRoutes[knobIndex];
    const summary = route === null ? "unused" : `${config.stages[route.stageIndex].stageKey}.${route.parameter.id}`;
    lines.push(`  - ${chainGenerator.knobIds[knobIndex]}: ${summary}`);
  }
  lines.push("Actions:");
  for (const actionInfo of chainGenerator.actionIds) {
    const route = config.actionRoutes[actionInfo.actionIdx];
    let summary = "none";
    if (route.type === "toggle_bypass") {
      summary = `toggle bypass for ${config.stages[route.stageIndex].stageKey}`;
    } else if (route.type === "stage_action") {
      summary = `${config.stages[route.stageIndex].stageKey}.${route.action.id}`;
    }
    lines.push(`  - ${actionInfo.key}: ${summary}`);
  }
  return lines.join("\n");
}

async function buildGeneratedConfigFromSession(session, rl, generatedName) {
  if (session.stages.length < 2) {
    fail("Generated chains require at least two stages.");
  }

  const allComposableEffects = chainGenerator.loadComposableEffects();
  for (const stage of session.stages) {
    if (!allComposableEffects.find((entry) => entry.name === stage.effectName)) {
      fail(`Effect "${stage.effectName}" does not expose compose metadata and cannot be generated into a device chain.`);
    }
  }
  const stageMetas = chainGenerator.createStageInstances(
    session.stages.map((stage) => stage.effectName),
    allComposableEffects,
  );

  const bufferAllocations = new Map();
  for (const stage of stageMetas) {
    const minimum = stage.workingBuffer.minFloats ?? 0;
    const suggested = stage.workingBuffer.defaultFloats ?? minimum;
    const allocated = await promptInt(
      rl,
      `Working buffer floats for ${stage.stageKey}`,
      suggested,
      minimum,
      2_400_000,
    );
    bufferAllocations.set(stage.stageKey, allocated);
  }
  chainGenerator.buildBufferAllocationMap(stageMetas, bufferAllocations);

  const effectiveValues = new Map();
  const allParameters = [];
  for (let stageIndex = 0; stageIndex < session.stages.length; stageIndex += 1) {
    const runtimeStage = session.stages[stageIndex];
    const stageMeta = stageMetas[stageIndex];
    const values = getEffectiveParameters(runtimeStage);
    for (const parameter of stageMeta.parameters) {
      const value = Number(values.get(parameter.paramIdx) ?? parameter.defaultValue ?? 0.0);
      effectiveValues.set(chainGenerator.stageInstanceKey(stageMeta.stageKey, parameter.id), value);
      allParameters.push({
        stageIndex,
        parameter,
        summary: `${stageMeta.stageKey}.${parameter.id} = ${value.toFixed(2)}`,
      });
    }
  }

  const knobRoutes = [];
  const usedTargets = new Set();
  for (const knobId of chainGenerator.knobIds) {
    const availableTargets = [
      { summary: "unused", route: null },
      ...allParameters
        .filter(
          (entry) =>
            !usedTargets.has(chainGenerator.stageInstanceKey(stageMetas[entry.stageIndex].stageKey, entry.parameter.id)),
        )
        .map((entry) => ({
          summary: entry.summary,
          route: { stageIndex: entry.stageIndex, parameterId: entry.parameter.id },
        })),
    ];
    const choice = await promptChoice(
      rl,
      `Route knob "${knobId}"`,
      availableTargets.map((entry) => entry.summary),
      0,
    );
    const selectedRoute = availableTargets[choice].route;
    knobRoutes.push(selectedRoute);
    if (selectedRoute !== null) {
      usedTargets.add(chainGenerator.stageInstanceKey(stageMetas[selectedRoute.stageIndex].stageKey, selectedRoute.parameterId));
    }
  }

  const fixedValues = new Map();
  for (const stage of stageMetas) {
    for (const parameter of stage.parameters) {
      const key = chainGenerator.stageInstanceKey(stage.stageKey, parameter.id);
      if (!usedTargets.has(key)) {
        fixedValues.set(key, effectiveValues.get(key));
      }
    }
  }

  const actionRoutes = [];
  for (const actionInfo of chainGenerator.actionIds) {
    const entries = [{ summary: "none", route: { type: "none" } }];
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
    const choice = await promptChoice(
      rl,
      `Route ${actionInfo.label}`,
      entries.map((entry) => entry.summary),
      0,
    );
    actionRoutes.push(entries[choice].route);
  }

  return chainGenerator.finalizeConfig({
    name: generatedName,
    stages: stageMetas,
    bufferAllocations,
    knobRoutes,
    fixedValues,
    initialValues: effectiveValues,
    actionRoutes,
  });
}

function tokenizeCommand(line) {
  const matches = line.match(/"[^"]*"|\S+/g) ?? [];
  return matches.map((token) => token.replace(/^"(.*)"$/, "$1"));
}

async function executeCommand(session, commandLine, rl = null) {
  const tokens = tokenizeCommand(commandLine.trim());
  if (tokens.length === 0) {
    return true;
  }

  const [command, ...args] = tokens;

  switch (command) {
    case "help":
      setDetail(session, "Help", formatHelpText());
      session.statusMessage = "Displayed help.";
      return true;
    case "show":
      session.statusMessage = "Refreshed current chain view.";
      return true;
    case "files":
      setDetail(session, "Files", formatFilesText());
      session.statusMessage = "Listed candidate input files.";
      return true;
    case "effects":
      setDetail(session, "Effects", formatEffectsText());
      session.statusMessage = "Listed available effects.";
      return true;
    case "presets":
      if (args.length !== 1) {
        fail("Usage: presets <effect-name|stage-index>");
      }
      setDetail(session, "Presets", formatPresetsText(args[0], session));
      session.statusMessage = `Listed presets for ${args[0]}.`;
      return true;
    case "input":
      if (args.length !== 1) {
        fail("Usage: input <path>");
      }
      session.inputPath = path.resolve(rootDir, args[0]);
      session.statusMessage = `Input set to ${session.inputPath}`;
      return true;
    case "output":
      if (args.length !== 1) {
        fail("Usage: output <path>");
      }
      session.outputPath = path.resolve(rootDir, args[0]);
      session.statusMessage = `Output set to ${session.outputPath}`;
      return true;
    case "add":
      if (args.length < 1 || args.length > 2) {
        fail("Usage: add <effect> [preset]");
      }
      getEffect(args[0]);
      if (args[1]) {
        getPresetByName(args[0], args[1]);
      }
      session.stages.push(createStage(args[0], args[1] ?? null));
      session.statusMessage = `Added stage ${args[0]}.`;
      return true;
    case "insert":
      if (args.length < 2 || args.length > 3) {
        fail("Usage: insert <index> <effect> [preset]");
      }
      {
        const index = parseStageIndex(args[0], session.stages.length + 1);
        getEffect(args[1]);
        if (args[2]) {
          getPresetByName(args[1], args[2]);
        }
        session.stages.splice(index - 1, 0, createStage(args[1], args[2] ?? null));
        session.statusMessage = `Inserted ${args[1]} at stage ${index}.`;
      }
      return true;
    case "remove":
      if (args.length !== 1) {
        fail("Usage: remove <index>");
      }
      {
        const index = parseStageIndex(args[0], session.stages.length);
        const [removed] = session.stages.splice(index - 1, 1);
        session.statusMessage = `Removed stage ${index} (${removed.effectName}).`;
      }
      return true;
    case "move":
      if (args.length !== 2) {
        fail("Usage: move <from> <to>");
      }
      {
        const fromIndex = parseStageIndex(args[0], session.stages.length);
        const toIndex = parseStageIndex(args[1], session.stages.length);
        const [stage] = session.stages.splice(fromIndex - 1, 1);
        session.stages.splice(toIndex - 1, 0, stage);
        session.statusMessage = `Moved stage ${fromIndex} to ${toIndex}.`;
      }
      return true;
    case "preset":
      if (args.length !== 2) {
        fail("Usage: preset <stage> <preset-name|none>");
      }
      {
        const { stage } = findStage(session, parseStageIndex(args[0], session.stages.length));
        if (args[1] === "none") {
          stage.presetName = null;
        } else {
          getPresetByName(stage.effectName, args[1]);
          stage.presetName = args[1];
        }
        session.statusMessage = `Updated preset on stage ${args[0]}.`;
      }
      return true;
    case "tap":
      if (args.length !== 2) {
        fail("Usage: tap <stage> <bpm|none>");
      }
      {
        const { stage } = findStage(session, parseStageIndex(args[0], session.stages.length));
        if (args[1] === "none") {
          stage.tapBpm = null;
        } else {
          const bpm = Number.parseFloat(args[1]);
          if (!Number.isFinite(bpm) || bpm <= 0.0) {
            fail("Tap BPM must be a positive number.");
          }
          stage.tapBpm = bpm;
        }
        session.statusMessage = `Updated tap tempo on stage ${args[0]}.`;
      }
      return true;
    case "param":
      if (args.length !== 3) {
        fail("Usage: param <stage> <param-id|param-idx> <value>");
      }
      {
        const { stage } = findStage(session, parseStageIndex(args[0], session.stages.length));
        const effect = getEffect(stage.effectName);
        const parameter = resolveParameter(effect, args[1]);
        const value = Number.parseFloat(args[2]);
        if (!Number.isFinite(value)) {
          fail("Parameter value must be numeric.");
        }
        stage.paramOverrides.set(parameter.paramIdx, value);
        session.statusMessage = `Set ${effect.name}.${parameter.id} on stage ${args[0]} to ${value}.`;
      }
      return true;
    case "reset-param":
      if (args.length !== 2) {
        fail("Usage: reset-param <stage> <param-id|param-idx|all>");
      }
      {
        const { stage } = findStage(session, parseStageIndex(args[0], session.stages.length));
        if (args[1] === "all") {
          stage.paramOverrides.clear();
        } else {
          const effect = getEffect(stage.effectName);
          const parameter = resolveParameter(effect, args[1]);
          stage.paramOverrides.delete(parameter.paramIdx);
        }
        session.statusMessage = `Cleared parameter override(s) on stage ${args[0]}.`;
      }
      return true;
    case "build":
      if (args.length !== 1) {
        fail("Usage: build <effect|all>");
      }
      if (args[0] === "all") {
        buildAllHosts();
      } else {
        ensureHostBinary(args[0]);
      }
      session.statusMessage = `Built host target ${args[0]}.`;
      return true;
    case "render":
      if (args.length > 1) {
        fail("Usage: render [output.wav]");
      }
      if (args[0]) {
        session.outputPath = path.resolve(rootDir, args[0]);
      }
      renderSession(session);
      return true;
    case "generate":
      if (args.length < 1 || args.length > 2 || (args[1] && args[1] !== "--force")) {
        fail("Usage: generate <effect-name> [--force]");
      }
      if (!rl || !isTtyUi) {
        fail("`generate` is only available in the interactive TTY console.");
      }
      {
        const generatedName = args[0];
        const force = args[1] === "--force";
        const config = await buildGeneratedConfigFromSession(session, rl, generatedName);
        chainGenerator.writeGeneratedEffect(config, force);
        setDetail(session, "Generated Chain", formatGeneratedSummary(config));
        session.statusMessage = `Generated composite effect ${generatedName}.`;
      }
      return true;
    case "save":
      if (args.length !== 1) {
        fail("Usage: save <file.json>");
      }
      {
        const savePath = path.resolve(rootDir, args[0]);
        ensureDirectory(path.dirname(savePath));
        fs.writeFileSync(savePath, JSON.stringify(serializeSession(session), null, 2));
        session.statusMessage = `Saved session to ${savePath}`;
      }
      return true;
    case "load":
      if (args.length !== 1) {
        fail("Usage: load <file.json>");
      }
      {
        const loadPath = path.resolve(rootDir, args[0]);
        const nextSession = loadSessionFromObject(JSON.parse(fs.readFileSync(loadPath, "utf8")));
        session.inputPath = nextSession.inputPath;
        session.outputPath = nextSession.outputPath;
        session.stages = nextSession.stages.map((stage) => cloneStage(stage));
        session.statusMessage = `Loaded session from ${loadPath}`;
      }
      return true;
    case "clear":
      session.stages = [];
      session.statusMessage = "Cleared all stages.";
      return true;
    case "quit":
    case "exit":
      session.statusMessage = "Exiting.";
      return false;
    default:
      fail(`Unknown command: ${command}`);
  }
}

async function main() {
  const session = createSession();
  if (!isTtyUi) {
    const chunks = [];
    for await (const chunk of input) {
      chunks.push(Buffer.from(chunk));
    }
    const script = Buffer.concat(chunks).toString("utf8");
    const lines = script.split(/\r?\n/).filter((line) => line.trim() !== "");

    for (const line of lines) {
      try {
        const keepGoing = await executeCommand(session, line, null);
        if (session.statusMessage) {
          console.log(session.statusMessage);
        }
        if (!keepGoing) {
          break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        session.statusMessage = message;
        console.error(message);
      }
    }
    return;
  }

  const rl = readline.createInterface({ input, output });
  try {
    for (;;) {
      renderDashboard(session);
      const line = await rl.question(`${tone("fx-chain", colors.green)}> `);

      try {
        const keepGoing = await executeCommand(session, line, rl);
        if (!keepGoing) {
          break;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        session.statusMessage = tone(message, colors.red);
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
