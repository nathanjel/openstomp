#!/usr/bin/env node

const readline = require("readline/promises");
const { stdin: input, stdout: output } = require("process");

const {
  actionIds,
  buildActionRoutesFromArgs,
  buildBufferAllocationMap,
  buildFixedValuesFromArgs,
  buildKnobRoutesFromArgs,
  createStageInstances,
  discoverEffectMetadata,
  ensureEffectName,
  finalizeConfig,
  knobIds,
  printSummary,
  stageInstanceKey,
  writeGeneratedEffect,
} = require("./generated_chain_core.js");

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const options = {
    force: false,
    buffers: new Map(),
    knobs: new Map(),
    fixed: new Map(),
    actions: new Map(),
  };

  for (let index = 2; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--force") {
      options.force = true;
      continue;
    }
    if (argument === "--name" && index + 1 < argv.length) {
      options.name = argv[++index];
      continue;
    }
    if (argument === "--stages" && index + 1 < argv.length) {
      options.stages = argv[++index].split(",").map((value) => value.trim()).filter(Boolean);
      continue;
    }
    if (argument === "--buffer" && index + 1 < argv.length) {
      const [stageName, floatCount] = argv[++index].split("=");
      options.buffers.set(stageName, Number.parseInt(floatCount, 10));
      continue;
    }
    if (argument === "--knob" && index + 1 < argv.length) {
      const [knobId, target] = argv[++index].split("=");
      options.knobs.set(knobId, target);
      continue;
    }
    if (argument === "--fixed" && index + 1 < argv.length) {
      const [target, value] = argv[++index].split("=");
      options.fixed.set(target, Number.parseFloat(value));
      continue;
    }
    if (argument === "--action" && index + 1 < argv.length) {
      const [actionKey, target] = argv[++index].split("=");
      options.actions.set(actionKey, target);
      continue;
    }
    fail(`Unknown argument: ${argument}`);
  }

  return options;
}

function promptMenuLines(title, entries) {
  const lines = [title];
  for (let index = 0; index < entries.length; index += 1) {
    lines.push(`  ${index + 1}. ${entries[index]}`);
  }
  return lines.join("\n");
}

async function promptChoice(rl, title, entries, defaultIndex = 0) {
  for (;;) {
    output.write(`${promptMenuLines(title, entries)}\n`);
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

async function promptText(rl, label, defaultValue = "") {
  const suffix = defaultValue !== "" ? ` [${defaultValue}]` : "";
  const answer = (await rl.question(`${label}${suffix}: `)).trim();
  return answer === "" ? defaultValue : answer;
}

async function promptFloat(rl, label, defaultValue) {
  for (;;) {
    const answer = (await rl.question(`${label} [${defaultValue}]: `)).trim();
    if (answer === "") {
      return defaultValue;
    }
    const parsed = Number.parseFloat(answer);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
    output.write("Enter a numeric value.\n");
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

function buildConfigFromArgs(options, allEffects) {
  if (!options.name || !options.stages || options.stages.length < 2) {
    return null;
  }

  ensureEffectName(options.name);
  const stages = createStageInstances(options.stages, allEffects);
  return finalizeConfig({
    name: options.name,
    stages,
    bufferAllocations: buildBufferAllocationMap(stages, options.buffers),
    knobRoutes: buildKnobRoutesFromArgs(stages, options.knobs),
    fixedValues: buildFixedValuesFromArgs(stages, options.fixed),
    actionRoutes: buildActionRoutesFromArgs(stages, options.actions),
  });
}

async function buildConfigInteractively(allEffects) {
  const rl = readline.createInterface({ input, output });
  try {
    const name = await promptText(rl, "New chained effect name");
    ensureEffectName(name);

    const stageCount = await promptInt(rl, "How many stages", 2, 2, 8);
    const selectedStageNames = [];
    for (let stageIndex = 0; stageIndex < stageCount; stageIndex += 1) {
      const choices = allEffects.map((effect) => `${effect.name} - ${effect.displayName}`);
      const selected = await promptChoice(
        rl,
        `Select stage ${stageIndex + 1}`,
        choices,
        Math.min(stageIndex, choices.length - 1),
      );
      selectedStageNames.push(allEffects[selected].name);
    }

    const stages = createStageInstances(selectedStageNames, allEffects);
    const bufferAllocations = new Map();
    for (const stage of stages) {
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
    buildBufferAllocationMap(stages, bufferAllocations);

    const knobRoutes = [];
    const usedTargets = new Set();
    const allParameters = stages.flatMap((stage, stageIndex) =>
      stage.parameters.map((parameter) => ({
        stageIndex,
        parameter,
        summary: `${stage.stageKey}.${parameter.id} (${parameter.label})`,
      })),
    );

    for (const knobId of knobIds) {
      const availableTargets = [
        { summary: "unused", route: null },
        ...allParameters
          .filter((entry) => !usedTargets.has(stageInstanceKey(stages[entry.stageIndex].stageKey, entry.parameter.id)))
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
        usedTargets.add(stageInstanceKey(stages[selectedRoute.stageIndex].stageKey, selectedRoute.parameterId));
      }
    }

    const fixedValues = new Map();
    for (const stage of stages) {
      for (const parameter of stage.parameters) {
        const key = stageInstanceKey(stage.stageKey, parameter.id);
        if (usedTargets.has(key)) {
          continue;
        }
        const fixedValue = await promptFloat(
          rl,
          `Fixed value for unassigned parameter ${key}`,
          parameter.defaultValue ?? 0.0,
        );
        fixedValues.set(key, fixedValue);
      }
    }

    const actionRoutes = [];
    for (const actionInfo of actionIds) {
      const entries = [{ summary: "none", route: { type: "none" } }];
      for (let stageIndex = 0; stageIndex < stages.length; stageIndex += 1) {
        const stage = stages[stageIndex];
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

    return finalizeConfig({
      name,
      stages,
      bufferAllocations,
      knobRoutes,
      fixedValues,
      actionRoutes,
    });
  } finally {
    rl.close();
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const allEffects = discoverEffectMetadata();
  if (allEffects.length === 0) {
    fail("No composable effects found. Add metadata.json under effects/<name>/ first.");
  }

  const config = buildConfigFromArgs(options, allEffects) ?? (await buildConfigInteractively(allEffects));
  writeGeneratedEffect(config, options.force);
  printSummary(output, config);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
