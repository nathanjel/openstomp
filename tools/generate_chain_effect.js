#!/usr/bin/env node

const readline = require("readline/promises");
const { stdin: input, stdout: output } = require("process");

const {
  actionIds,
  buildActionRoutesFromArgs,
  buildKnobDefaultMap,
  buildBufferAllocationMap,
  buildFixedValuesFromArgs,
  buildKnobRoutesFromArgs,
  buildStageAssetSelectionMap,
  createStageInstances,
  discoverEffectMetadata,
  ensureEffectName,
  finalizeConfig,
  knobIds,
  printSummary,
  stageInstanceKey,
  transformKinds,
  writeGeneratedEffect,
} = require("./generated_chain_core.js");

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  const options = {
    force: false,
    buffers: new Map(),
    knobRoutes: new Map(),
    knobDefaults: new Map(),
    fixed: new Map(),
    actionRoutes: new Map(),
    stageIrSets: new Map(),
  };

  function pushMultiValue(targetMap, key, value) {
    if (!targetMap.has(key)) {
      targetMap.set(key, []);
    }
    targetMap.get(key).push(value);
  }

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
      pushMultiValue(options.knobRoutes, knobId, target);
      continue;
    }
    if (argument === "--knob-route" && index + 1 < argv.length) {
      const [knobId, target] = argv[++index].split("=");
      pushMultiValue(options.knobRoutes, knobId, target);
      continue;
    }
    if (argument === "--knob-default" && index + 1 < argv.length) {
      const [knobId, value] = argv[++index].split("=");
      options.knobDefaults.set(knobId, Number.parseFloat(value));
      continue;
    }
    if (argument === "--fixed" && index + 1 < argv.length) {
      const [target, value] = argv[++index].split("=");
      options.fixed.set(target, Number.parseFloat(value));
      continue;
    }
    if (argument === "--action" && index + 1 < argv.length) {
      const [actionKey, target] = argv[++index].split("=");
      pushMultiValue(options.actionRoutes, actionKey, target);
      continue;
    }
    if (argument === "--action-route" && index + 1 < argv.length) {
      const [actionKey, target] = argv[++index].split("=");
      pushMultiValue(options.actionRoutes, actionKey, target);
      continue;
    }
    if ((argument === "--stage-ir-set" || argument === "--ir-set") && index + 1 < argv.length) {
      const [stageSelector, setName] = argv[++index].split("=");
      options.stageIrSets.set(stageSelector, setName);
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
    knobDefaults: buildKnobDefaultMap(options.knobDefaults),
    knobRoutes: buildKnobRoutesFromArgs(stages, options.knobRoutes),
    fixedValues: buildFixedValuesFromArgs(stages, options.fixed),
    actionRoutes: buildActionRoutesFromArgs(stages, options.actionRoutes),
    stageAssetSelections: buildStageAssetSelectionMap(stages, options.stageIrSets),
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
    const stageAssetSelections = new Map();
    for (const stage of stages) {
      if (!stage.buildAssets?.irLibrary) {
        continue;
      }
      const setName = await promptText(
        rl,
        `IR set for ${stage.stageKey}`,
        stage.buildAssets.irLibrary.defaultSet ?? "auto",
      );
      stageAssetSelections.set(stage.stageKey, { irSet: setName });
    }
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
    const knobDefaults = new Map();
    const usedTargets = new Set();
    const allParameters = stages.flatMap((stage, stageIndex) =>
      stage.parameters.map((parameter) => ({
        stageIndex,
        parameter,
        summary: `${stage.stageKey}.${parameter.id} (${parameter.label})`,
      })),
    );

    for (const knobId of knobIds) {
      const availableCount = allParameters.filter(
        (entry) => !usedTargets.has(stageInstanceKey(stages[entry.stageIndex].stageKey, entry.parameter.id)),
      ).length;
      const routeCount = await promptInt(
        rl,
        `How many routes for knob "${knobId}"`,
        availableCount > 0 ? 1 : 0,
        0,
        availableCount,
      );
      const routes = [];
      for (let routeIndex = 0; routeIndex < routeCount; routeIndex += 1) {
        const availableTargets = allParameters
          .filter((entry) => !usedTargets.has(stageInstanceKey(stages[entry.stageIndex].stageKey, entry.parameter.id)))
          .map((entry) => ({
            summary: entry.summary,
            route: { stageIndex: entry.stageIndex, parameterId: entry.parameter.id },
          }));
        const choice = await promptChoice(
          rl,
          `Route ${knobId} target ${routeIndex + 1}`,
          availableTargets.map((entry) => entry.summary),
          0,
        );
        const selectedRoute = availableTargets[choice].route;
        const transformIndex = await promptChoice(
          rl,
          `Transform for ${stages[selectedRoute.stageIndex].stageKey}.${selectedRoute.parameterId}`,
          transformKinds.map((entry) => entry.label),
          0,
        );
        const transformDefinition = transformKinds[transformIndex];
        const transform = { kind: transformDefinition.id };
        if (transformDefinition.requiresOperand) {
          transform.operand = await promptFloat(
            rl,
            `Operand for ${transformDefinition.label}`,
            transformDefinition.id === "add" ? 0.0 : 1.0,
          );
        }
        routes.push({ ...selectedRoute, transform });
        usedTargets.add(stageInstanceKey(stages[selectedRoute.stageIndex].stageKey, selectedRoute.parameterId));
      }
      knobRoutes.push(routes);
      knobDefaults.set(knobId, await promptFloat(rl, `Default raw value for knob "${knobId}"`, 0.5));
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
      const entries = [];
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
      const routeCount = await promptInt(rl, `How many routes for ${actionInfo.label}`, 0, 0, entries.length);
      const usedEntries = new Set();
      const routes = [];
      for (let routeIndex = 0; routeIndex < routeCount; routeIndex += 1) {
        const availableEntries = entries.filter((_, index) => !usedEntries.has(index));
        const choice = await promptChoice(
          rl,
          `Route ${actionInfo.label} target ${routeIndex + 1}`,
          availableEntries.map((entry) => entry.summary),
          0,
        );
        const selectedEntry = availableEntries[choice];
        usedEntries.add(entries.indexOf(selectedEntry));
        routes.push(selectedEntry.route);
      }
      actionRoutes.push(routes);
    }

    return finalizeConfig({
      name,
      stages,
      bufferAllocations,
      knobDefaults,
      knobRoutes,
      fixedValues,
      actionRoutes,
      stageAssetSelections,
    });
  } finally {
    rl.close();
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const allEffects = discoverEffectMetadata();
  if (allEffects.length === 0) {
    fail("No composable effects found. Add metadata.json under effects/handmade/<name>/ first.");
  }

  const config = buildConfigFromArgs(options, allEffects) ?? (await buildConfigInteractively(allEffects));
  writeGeneratedEffect(config, options.force);
  printSummary(output, config);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
