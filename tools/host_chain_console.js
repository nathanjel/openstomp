#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const readline = require("readline/promises");
const { stdin: input, stdout: output } = require("process");

const hostChain = require("./host_chain_core.js");
const irLibrary = require("./ir_library_core.js");
const { summarizeConfig } = require("./generated_chain_core.js");

const isTtyUi = Boolean(input.isTTY && output.isTTY);

const colors = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  red: "\x1b[31m",
};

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

function setDetail(session, title, body) {
  session.detailTitle = title;
  session.detailBody = body;

  if (!isTtyUi) {
    output.write(`${body}${body.endsWith("\n") ? "" : "\n"}`);
  }
}

function formatHelpText() {
  return [
    "help",
    "  Show the command list.",
    "files",
    "  List candidate input files from user/test-inputs, test/inputs/user, and test/clean.",
    "effects",
    "  List available standalone host effects.",
    "ir-files",
    "  List discovered impulse response WAV files under user/ir.",
    "ir-sets",
    "  List named IR sets under user/ir/sets.",
    "ir-set show <name>",
    "  Show one IR set and its member files.",
    "ir-set create <name> [file ...]",
    "ir-set add <name> [file ...]",
    "ir-set remove <name> [file ...]",
    "ir-set delete <name>",
    "  Manage IR sets without editing JSON by hand.",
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
    "stage-ir-set <stage> <set-name|auto|none>",
    "  Change the preset or tap tempo for one stage.",
    "  Assign a named IR set to one IR-capable stage for render/generate.",
    "show-mapping",
    "  Show the current knob and footswitch mapping state.",
    "knob-default <left|mid|right> <value>",
    "map-knob <left|mid|right> <stage> <param-id|param-idx> [transform[:operand]]",
    "unmap-knob <left|mid|right> <stage> <param-id|param-idx>",
    "clear-knob <left|mid|right>",
    "  Manage generated-effect knob routing in the session model.",
    "map-action <press|hold> <toggle:<stage>|<stage>.<action-id>>",
    "unmap-action <press|hold> <toggle:<stage>|<stage>.<action-id>>",
    "clear-action <press|hold>",
    "  Manage generated-effect footswitch routing in the session model.",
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
  return hostChain
    .getEffects()
    .map((effect) => `${effect.name.padEnd(24)} ${effect.displayName}`)
    .join("\n");
}

function formatIrFilesText() {
  const files = irLibrary.discoverIrCatalog();
  if (files.length === 0) {
    return "(no IR WAV files found under user/ir)";
  }

  return files
    .map((entry, index) => `${String(index + 1).padStart(2, " ")}. ${entry.relativePath} | score=${entry.score}`)
    .join("\n");
}

function formatIrSetsText() {
  const sets = irLibrary.discoverIrSets();
  if (sets.length === 0) {
    return "(no IR sets found under user/ir/sets)";
  }

  return sets
    .map((entry) => `${entry.name.padEnd(20)} ${entry.label} | files=${entry.files.length}${entry.description ? ` | ${entry.description}` : ""}`)
    .join("\n");
}

function formatIrSetText(setName) {
  const set = irLibrary.loadIrSet(setName);
  const lines = [`IR set ${set.name}`, `  label: ${set.label}`];
  if (set.description) {
    lines.push(`  description: ${set.description}`);
  }
  lines.push("  files:");
  for (const file of set.files) {
    lines.push(`    - ${file.path}${file.label ? ` | ${file.label}` : ""}`);
  }
  return lines.join("\n");
}

function formatFilesText() {
  const files = hostChain.listInputCandidates();
  return files.length === 0 ? "(no candidate input files found)" : files.join("\n");
}

function formatPresetsText(target, session) {
  let effectName = target;
  if (/^\d+$/.test(target)) {
    const { stage } = hostChain.findStage(session, Number.parseInt(target, 10));
    effectName = stage.effectName;
  }

  const presets = hostChain.getPresets(effectName);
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

function formatStageIrText(session, target) {
  const { stage } = hostChain.findStage(session, hostChain.parseStageIndex(target, session.stages.length));
  const effect = hostChain.getEffect(stage.effectName);
  if (!effect.buildAssets?.irLibrary) {
    fail(`Stage ${target} (${effect.name}) does not expose build-time IR sets.`);
  }

  const currentSet = stage.assetSelection?.irSet ?? effect.buildAssets.irLibrary.defaultSet ?? "auto";
  const setLines = irLibrary.discoverIrSets().map((entry) => `  - ${entry.name}: ${entry.label}`);
  return [
    `IR assignment for stage ${target} (${effect.name})`,
    `  current: ${currentSet}`,
    "  available sets:",
    ...(setLines.length > 0 ? setLines : ["  - (no named IR sets found)"]),
    "  special values: auto, none",
  ].join("\n");
}

function summarizeStage(stage, oneBasedIndex) {
  const effect = hostChain.getEffect(stage.effectName);
  const effectiveParams = hostChain.getEffectiveParameters(stage);
  const tapBpm = hostChain.getEffectiveTapBpm(stage);
  const paramSummary = effect.parameters
    .map((parameter) => `${parameter.id}=${Number(effectiveParams.get(parameter.paramIdx) ?? 0).toFixed(2)}`)
    .join("  ");
  const presetSummary = stage.presetName ? ` preset=${stage.presetName}` : "";
  const tapSummary = tapBpm !== null ? ` tap=${tapBpm}` : "";
  const irSummary = stage.assetSelection?.irSet ? ` ir=${stage.assetSelection.irSet}` : "";
  return `${oneBasedIndex}. ${tone(effect.name, colors.cyan)}${presetSummary}${tapSummary}${irSummary}\n   ${paramSummary}`;
}

function renderDashboard(session) {
  clearScreen();
  output.write(`${bold("Host Chain Console")}\n`);
  output.write(`${tone("Input", colors.cyan)}:  ${session.inputPath || tone("(not set)", colors.dim)}\n`);
  output.write(`${tone("Output", colors.cyan)}: ${hostChain.ensureOutputPath(session.outputPath, session.inputPath || "chain")}\n`);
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
  output.write(`${bold("Controls")}\n`);
  output.write(`${hostChain.summarizeControlMappings(session)}\n`);
  output.write("\n");
  output.write(`${bold("Commands")}\n`);
  output.write("  help | show | files | effects | ir-files | ir-sets | presets <effect|stage>\n");
  output.write("  ir-set show <name> | ir-set create|add|remove|delete <name> [...files]\n");
  output.write("  input <path> | output <path> | add <effect> [preset] | insert <index> <effect> [preset]\n");
  output.write("  remove <index> | move <from> <to> | preset <stage> <name|none> | tap <stage> <bpm|none>\n");
  output.write("  stage-ir-set <stage> <set-name|auto|none>\n");
  output.write("  show-mapping | knob-default <knob> <value> | map-knob <knob> <stage> <param> [transform]\n");
  output.write("  unmap-knob <knob> <stage> <param> | clear-knob <knob>\n");
  output.write("  map-action <press|hold> <target> | unmap-action <press|hold> <target> | clear-action <press|hold>\n");
  output.write("  param <stage> <param-id|param-idx> <value> | reset-param <stage> <param|all>\n");
  output.write("  build <effect|all> | render [output.wav] | generate <effect> [--force]\n");
  output.write("  save <file.json> | load <file.json> | clear | quit\n\n");
  output.write(`${bold(session.detailTitle || "Details")}\n`);
  output.write(`${session.detailBody || tone("(empty)", colors.dim)}\n`);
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

async function promptFloat(rl, label, defaultValue, minimum, maximum) {
  for (;;) {
    const answer = (await rl.question(`${label} [${defaultValue}]: `)).trim();
    const parsed = answer === "" ? defaultValue : Number.parseFloat(answer);
    if (Number.isFinite(parsed) && parsed >= minimum && parsed <= maximum) {
      return parsed;
    }
    output.write(`Enter a number in ${minimum}..${maximum}.\n`);
  }
}

async function promptText(rl, label, defaultValue = "") {
  const suffix = defaultValue !== "" ? ` [${defaultValue}]` : "";
  const answer = (await rl.question(`${label}${suffix}: `)).trim();
  return answer === "" ? defaultValue : answer;
}

async function promptIrSelections(rl, title, entries, allowEmpty = false) {
  const selected = [];
  const usedIndexes = new Set();

  for (;;) {
    output.write(`${title}\n`);
    for (let index = 0; index < entries.length; index += 1) {
      const marker = usedIndexes.has(index) ? "*" : " ";
      output.write(` ${marker} ${index + 1}. ${entries[index]}\n`);
    }
    const answer = (await rl.question(`Choose file number${allowEmpty ? " (blank to finish)" : ""}: `)).trim();
    if (answer === "") {
      if (allowEmpty || selected.length > 0) {
        return selected;
      }
      output.write("Select at least one file.\n");
      continue;
    }
    const parsed = Number.parseInt(answer, 10);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > entries.length) {
      output.write("Invalid selection.\n");
      continue;
    }
    const index = parsed - 1;
    if (usedIndexes.has(index)) {
      output.write("That file is already selected.\n");
      continue;
    }
    usedIndexes.add(index);
    selected.push(index);
  }
}

async function resolveIrSelections(args, rl, baseEntries = null, allowEmpty = false) {
  if (args.length > 0) {
    return args.map((entry) => ({ path: entry }));
  }
  if (!rl || !isTtyUi) {
    fail("Provide one or more IR file paths, or use the interactive TTY console.");
  }

  const catalog = baseEntries ?? irLibrary.discoverIrCatalog();
  if (catalog.length === 0) {
    fail("No IR WAV files are available under user/ir.");
  }

  const selectedIndexes = await promptIrSelections(
    rl,
    "Select IR files",
    catalog.map((entry) => entry.relativePath),
    allowEmpty,
  );
  return selectedIndexes.map((index) => ({ path: catalog[index].relativePath }));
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
    case "show-mapping":
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = "Displayed control mappings.";
      return true;
    case "files":
      setDetail(session, "Files", formatFilesText());
      session.statusMessage = "Listed candidate input files.";
      return true;
    case "effects":
      setDetail(session, "Effects", formatEffectsText());
      session.statusMessage = "Listed available effects.";
      return true;
    case "ir-files":
      setDetail(session, "IR Files", formatIrFilesText());
      session.statusMessage = "Listed available IR files.";
      return true;
    case "ir-sets":
      setDetail(session, "IR Sets", formatIrSetsText());
      session.statusMessage = "Listed available IR sets.";
      return true;
    case "ir-set":
      if (args.length < 2) {
        fail("Usage: ir-set <show|create|add|remove|delete> <name> [file ...]");
      }
      switch (args[0]) {
        case "show":
          if (args.length !== 2) {
            fail("Usage: ir-set show <name>");
          }
          setDetail(session, "IR Set", formatIrSetText(args[1]));
          session.statusMessage = `Displayed IR set ${args[1]}.`;
          return true;
        case "create":
          {
            const name = args[1];
            const selections = await resolveIrSelections(args.slice(2), rl, null, false);
            const defaultLabel = name
              .split("_")
              .filter(Boolean)
              .map((part) => part[0].toUpperCase() + part.slice(1))
              .join(" ");
            const label = rl && isTtyUi ? await promptText(rl, "IR set label", defaultLabel) : defaultLabel;
            const description = rl && isTtyUi ? await promptText(rl, "IR set description", "") : "";
            const saved = irLibrary.saveIrSet({ name, label, description, files: selections });
            setDetail(session, "IR Set", formatIrSetText(saved.name));
            session.statusMessage = `Created IR set ${saved.name}.`;
            return true;
          }
        case "add":
          {
            const name = args[1];
            const selections = await resolveIrSelections(args.slice(2), rl, null, false);
            const saved = irLibrary.addFilesToIrSet(name, selections);
            setDetail(session, "IR Set", formatIrSetText(saved.name));
            session.statusMessage = `Added files to IR set ${saved.name}.`;
            return true;
          }
        case "remove":
          {
            const name = args[1];
            let selections = args.slice(2).map((entry) => ({ path: entry }));
            if (selections.length === 0) {
              if (!rl || !isTtyUi) {
                fail("Usage: ir-set remove <name> <file ...>");
              }
              const set = irLibrary.loadIrSet(name);
              const selectedIndexes = await promptIrSelections(
                rl,
                `Select files to remove from ${set.name}`,
                set.files.map((entry) => entry.path),
                false,
              );
              selections = selectedIndexes.map((index) => ({ path: set.files[index].path }));
            }
            const saved = irLibrary.removeFilesFromIrSet(name, selections);
            setDetail(session, "IR Set", formatIrSetText(saved.name));
            session.statusMessage = `Removed files from IR set ${saved.name}.`;
            return true;
          }
        case "delete":
          if (args.length !== 2) {
            fail("Usage: ir-set delete <name>");
          }
          irLibrary.deleteIrSet(args[1]);
          setDetail(session, "IR Sets", formatIrSetsText());
          session.statusMessage = `Deleted IR set ${args[1]}.`;
          return true;
        default:
          fail("Usage: ir-set <show|create|add|remove|delete> <name> [file ...]");
      }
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
      session.inputPath = path.resolve(hostChain.rootDir, args[0]);
      session.statusMessage = `Input set to ${session.inputPath}`;
      return true;
    case "output":
      if (args.length !== 1) {
        fail("Usage: output <path>");
      }
      session.outputPath = path.resolve(hostChain.rootDir, args[0]);
      session.statusMessage = `Output set to ${session.outputPath}`;
      return true;
    case "add":
      if (args.length < 1 || args.length > 2) {
        fail("Usage: add <effect> [preset]");
      }
      hostChain.getEffect(args[0]);
      if (args[1]) {
        hostChain.getPresetByName(args[0], args[1]);
      }
      session.stages.push(hostChain.createStage(args[0], args[1] ?? null));
      session.statusMessage = `Added stage ${args[0]}.`;
      return true;
    case "insert":
      if (args.length < 2 || args.length > 3) {
        fail("Usage: insert <index> <effect> [preset]");
      }
      {
        const index = hostChain.parseStageIndex(args[0], session.stages.length + 1);
        hostChain.getEffect(args[1]);
        if (args[2]) {
          hostChain.getPresetByName(args[1], args[2]);
        }
        session.stages.splice(index - 1, 0, hostChain.createStage(args[1], args[2] ?? null));
        session.statusMessage = `Inserted ${args[1]} at stage ${index}.`;
      }
      return true;
    case "remove":
      if (args.length !== 1) {
        fail("Usage: remove <index>");
      }
      {
        const index = hostChain.parseStageIndex(args[0], session.stages.length);
        const [removed] = session.stages.splice(index - 1, 1);
        hostChain.pruneControlMappings(session);
        session.statusMessage = `Removed stage ${index} (${removed.effectName}).`;
      }
      return true;
    case "move":
      if (args.length !== 2) {
        fail("Usage: move <from> <to>");
      }
      {
        const fromIndex = hostChain.parseStageIndex(args[0], session.stages.length);
        const toIndex = hostChain.parseStageIndex(args[1], session.stages.length);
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
        const { stage } = hostChain.findStage(session, hostChain.parseStageIndex(args[0], session.stages.length));
        if (args[1] === "none") {
          stage.presetName = null;
        } else {
          hostChain.getPresetByName(stage.effectName, args[1]);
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
        const { stage } = hostChain.findStage(session, hostChain.parseStageIndex(args[0], session.stages.length));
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
    case "stage-ir-set":
      if (args.length < 1 || args.length > 2) {
        fail("Usage: stage-ir-set <stage> <set-name|auto|none>");
      }
      {
        const { stage } = hostChain.findStage(session, hostChain.parseStageIndex(args[0], session.stages.length));
        const effect = hostChain.getEffect(stage.effectName);
        if (!effect.buildAssets?.irLibrary) {
          fail(`Stage ${args[0]} (${effect.name}) does not expose build-time IR sets.`);
        }
        if (args.length === 1) {
          setDetail(session, "Stage IR Set", formatStageIrText(session, args[0]));
          session.statusMessage = `Displayed IR-set assignment for stage ${args[0]}.`;
          return true;
        }
        if (args[1] === "none") {
          stage.assetSelection = null;
        } else if (args[1] === "auto") {
          stage.assetSelection = { irSet: "auto" };
        } else {
          const set = irLibrary.loadIrSet(args[1]);
          stage.assetSelection = { irSet: set.name };
        }
        setDetail(session, "Stage IR Set", formatStageIrText(session, args[0]));
        session.statusMessage = `Updated IR set on stage ${args[0]}.`;
      }
      return true;
    case "knob-default":
      if (args.length !== 2) {
        fail("Usage: knob-default <left|mid|right> <value>");
      }
      hostChain.setKnobDefault(session, args[0], Number.parseFloat(args[1]));
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Updated default for knob ${args[0]}.`;
      return true;
    case "map-knob":
      if (args.length < 3 || args.length > 4) {
        fail("Usage: map-knob <left|mid|right> <stage> <param-id|param-idx> [transform[:operand]]");
      }
      hostChain.mapKnob(session, args[0], args[1], args[2], args[3] ?? "identity");
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Mapped knob ${args[0]}.`;
      return true;
    case "unmap-knob":
      if (args.length !== 3) {
        fail("Usage: unmap-knob <left|mid|right> <stage> <param-id|param-idx>");
      }
      hostChain.unmapKnob(session, args[0], args[1], args[2]);
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Removed one route from knob ${args[0]}.`;
      return true;
    case "clear-knob":
      if (args.length !== 1) {
        fail("Usage: clear-knob <left|mid|right>");
      }
      hostChain.unmapKnob(session, args[0], "all");
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Cleared routes for knob ${args[0]}.`;
      return true;
    case "map-action":
      if (args.length !== 2) {
        fail("Usage: map-action <press|hold> <toggle:<stage>|<stage>.<action-id>>");
      }
      hostChain.mapAction(session, args[0], args[1]);
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Mapped action ${args[0]}.`;
      return true;
    case "unmap-action":
      if (args.length !== 2) {
        fail("Usage: unmap-action <press|hold> <toggle:<stage>|<stage>.<action-id>>");
      }
      hostChain.unmapAction(session, args[0], args[1]);
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Removed one route from action ${args[0]}.`;
      return true;
    case "clear-action":
      if (args.length !== 1) {
        fail("Usage: clear-action <press|hold>");
      }
      hostChain.unmapAction(session, args[0], "all");
      setDetail(session, "Controls", hostChain.summarizeControlMappings(session));
      session.statusMessage = `Cleared routes for action ${args[0]}.`;
      return true;
    case "param":
      if (args.length !== 3) {
        fail("Usage: param <stage> <param-id|param-idx> <value>");
      }
      {
        const { stage } = hostChain.findStage(session, hostChain.parseStageIndex(args[0], session.stages.length));
        const effect = hostChain.getEffect(stage.effectName);
        const parameter = hostChain.resolveParameter(effect, args[1]);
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
        const { stage } = hostChain.findStage(session, hostChain.parseStageIndex(args[0], session.stages.length));
        if (args[1] === "all") {
          stage.paramOverrides.clear();
        } else {
          const effect = hostChain.getEffect(stage.effectName);
          const parameter = hostChain.resolveParameter(effect, args[1]);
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
        hostChain.buildAllHosts();
      } else {
        hostChain.ensureHostBinary(args[0]);
      }
      session.statusMessage = `Built host target ${args[0]}.`;
      return true;
    case "render":
      if (args.length > 1) {
        fail("Usage: render [output.wav]");
      }
      if (args[0]) {
        session.outputPath = path.resolve(hostChain.rootDir, args[0]);
      }
      hostChain.renderSession(session);
      return true;
    case "generate":
      if (args.length < 1 || args.length > 2 || (args[1] && args[1] !== "--force")) {
        fail("Usage: generate <effect-name> [--force]");
      }
      if (!rl || !isTtyUi) {
        fail("`generate` is only available in the interactive TTY console.");
      }
      {
        const config = await hostChain.generateEffectFromSession(session, args[0], {
          promptChoice: (title, entries, defaultIndex) => promptChoice(rl, title, entries, defaultIndex),
          promptInt: (label, defaultValue, minimum, maximum) => promptInt(rl, label, defaultValue, minimum, maximum),
          promptFloat: (label, defaultValue, minimum, maximum) => promptFloat(rl, label, defaultValue, minimum, maximum),
          promptText: (label, defaultValue) => promptText(rl, label, defaultValue),
        }, args[1] === "--force");
        setDetail(session, "Generated Chain", summarizeConfig(config));
        session.statusMessage = `Generated composite effect ${args[0]}.`;
      }
      return true;
    case "save":
      if (args.length !== 1) {
        fail("Usage: save <file.json>");
      }
      {
        const savePath = path.resolve(hostChain.rootDir, args[0]);
        fs.mkdirSync(path.dirname(savePath), { recursive: true });
        fs.writeFileSync(savePath, JSON.stringify(hostChain.serializeSession(session), null, 2));
        session.statusMessage = `Saved session to ${savePath}`;
      }
      return true;
    case "load":
      if (args.length !== 1) {
        fail("Usage: load <file.json>");
      }
      {
        const loadPath = path.resolve(hostChain.rootDir, args[0]);
        const nextSession = hostChain.loadSessionFromObject(JSON.parse(fs.readFileSync(loadPath, "utf8")));
        session.inputPath = nextSession.inputPath;
        session.outputPath = nextSession.outputPath;
        session.stages = nextSession.stages.map((stage) => hostChain.cloneStage(stage));
        session.knobDefaults = new Map(nextSession.knobDefaults);
        session.knobRoutes = new Map(
          [...nextSession.knobRoutes.entries()].map(([knobId, routes]) => [knobId, routes.map((route) => ({ ...route }))]),
        );
        session.actionRoutes = new Map(
          [...nextSession.actionRoutes.entries()].map(([actionId, routes]) => [actionId, routes.map((route) => ({ ...route }))]),
        );
        session.statusMessage = `Loaded session from ${loadPath}`;
      }
      return true;
    case "clear":
      session.stages = [];
      hostChain.pruneControlMappings(session);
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
  const session = hostChain.createSession();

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
