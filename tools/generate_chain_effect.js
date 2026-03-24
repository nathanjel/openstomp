#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const readline = require("readline/promises");
const { stdin: input, stdout: output } = require("process");

const rootDir = path.resolve(__dirname, "..");
const effectsDir = path.join(rootDir, "effects");
const maxWorkingBufferFloats = 2_400_000;
const knobIds = ["left", "mid", "right"];
const actionIds = [
  { key: "press", actionIdx: 0, label: "left footswitch press" },
  { key: "hold", actionIdx: 1, label: "left footswitch hold" },
];

function fail(message) {
  throw new Error(message);
}

function ensureEffectName(name) {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) {
    fail(`Invalid effect name "${name}". Use lowercase letters, digits, and underscores, starting with a letter.`);
  }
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

function loadComposableEffects() {
  return fs
    .readdirSync(effectsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((effectName) => fs.existsSync(path.join(effectsDir, effectName, "compose.json")))
    .map((effectName) => {
      const metadataPath = path.join(effectsDir, effectName, "compose.json");
      const metadata = JSON.parse(fs.readFileSync(metadataPath, "utf8"));
      return {
        name: effectName,
        ...metadata,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

function stageInstanceKey(stageKey, parameterId) {
  return `${stageKey}.${parameterId}`;
}

function createStageInstances(stageNames, allEffects) {
  const occurrenceCounts = new Map();
  return stageNames.map((stageName) => {
    const metadata = findStageMetadata(allEffects, stageName);
    const occurrenceIndex = (occurrenceCounts.get(metadata.name) ?? 0) + 1;
    occurrenceCounts.set(metadata.name, occurrenceIndex);
    return {
      ...metadata,
      effectName: metadata.name,
      stageKey: occurrenceIndex === 1 ? metadata.name : `${metadata.name}#${occurrenceIndex}`,
      occurrenceIndex,
    };
  });
}

function findStageBySelector(stages, selector) {
  const exactIndex = stages.findIndex((stage) => stage.stageKey === selector);
  if (exactIndex >= 0) {
    return exactIndex;
  }

  const matchingBaseNames = stages
    .map((stage, index) => ({ stage, index }))
    .filter((entry) => entry.stage.effectName === selector);
  if (matchingBaseNames.length === 1) {
    return matchingBaseNames[0].index;
  }
  if (matchingBaseNames.length > 1) {
    fail(`Stage selector "${selector}" is ambiguous. Use ${matchingBaseNames.map((entry) => entry.stage.stageKey).join(", ")}.`);
  }

  fail(`Unknown stage "${selector}".`);
}

function floatLiteral(value) {
  let fixed = Number(value).toFixed(6).replace(/0+$/, "");
  if (fixed.endsWith(".")) {
    fixed += "0";
  }
  if (fixed === "") {
    fixed = "0.0";
  }
  if (!fixed.includes(".")) {
    fixed += ".0";
  }
  return `${fixed}f`;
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

function summarizeParameterChoice(stageMetas, choice) {
  if (choice === null) {
    return "unused";
  }
  const stage = stageMetas[choice.stageIndex];
  const parameter = choice.parameter ?? stage.parameters.find((entry) => entry.id === choice.parameterId);
  return `${stage.stageKey}.${parameter.id} (${parameter.label})`;
}

function summarizeActionChoice(stageMetas, choice) {
  if (choice.type === "none") {
    return "none";
  }
  if (choice.type === "toggle_bypass") {
    return `toggle bypass for ${stageMetas[choice.stageIndex].stageKey}`;
  }
  const stage = stageMetas[choice.stageIndex];
  const action = choice.action ?? stage.actions.find((entry) => entry.id === choice.actionId);
  return `${stage.stageKey}.${action.id} (${action.label})`;
}

function findStageMetadata(allEffects, stageName) {
  const metadata = allEffects.find((entry) => entry.name === stageName);
  if (!metadata) {
    fail(`Unknown stage "${stageName}".`);
  }
  return metadata;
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

function buildBufferAllocationMap(stages, bufferArgs) {
  const allocations = new Map();
  let totalFloats = 0;

  for (const stage of stages) {
    const defaultFloats = stage.workingBuffer.defaultFloats ?? stage.workingBuffer.minFloats ?? 0;
    const chosenFloats = bufferArgs.has(stage.stageKey)
      ? bufferArgs.get(stage.stageKey)
      : bufferArgs.has(stage.effectName) && stage.occurrenceIndex === 1
        ? bufferArgs.get(stage.effectName)
        : defaultFloats;
    if (!Number.isInteger(chosenFloats) || chosenFloats < (stage.workingBuffer.minFloats ?? 0)) {
      fail(`Invalid working buffer allocation for stage "${stage.stageKey}".`);
    }
    allocations.set(stage.stageKey, chosenFloats);
    totalFloats += chosenFloats;
  }

  if (totalFloats > maxWorkingBufferFloats) {
    fail(`Working buffer allocations exceed ${maxWorkingBufferFloats} floats.`);
  }

  return allocations;
}

function parseKnobTarget(target, stages) {
  if (!target || target === "none") {
    return null;
  }
  const [stageSelector, parameterId] = target.split(".");
  const stageIndex = findStageBySelector(stages, stageSelector);
  const parameter = stages[stageIndex].parameters.find((entry) => entry.id === parameterId);
  if (!parameter) {
    fail(`Unknown knob route parameter in "${target}".`);
  }
  return { stageIndex, parameterId };
}

function buildKnobRoutesFromArgs(stages, knobArgs) {
  return knobIds.map((knobId) => parseKnobTarget(knobArgs.get(knobId) ?? "none", stages));
}

function parseFixedTarget(target, stages) {
  const [stageSelector, parameterId] = target.split(".");
  const stageIndex = findStageBySelector(stages, stageSelector);
  const parameter = stages[stageIndex].parameters.find((entry) => entry.id === parameterId);
  if (!parameter) {
    fail(`Unknown fixed-value parameter in "${target}".`);
  }
  return { stageIndex, parameterId };
}

function buildFixedValuesFromArgs(stages, fixedArgs) {
  const fixedValues = new Map();
  for (const [target, value] of fixedArgs.entries()) {
    const { stageIndex, parameterId } = parseFixedTarget(target, stages);
    fixedValues.set(stageInstanceKey(stages[stageIndex].stageKey, parameterId), value);
  }
  return fixedValues;
}

function parseActionTarget(target, stages) {
  if (!target || target === "none") {
    return { type: "none" };
  }
  if (target.startsWith("toggle:")) {
    const stageSelector = target.slice("toggle:".length);
    const stageIndex = findStageBySelector(stages, stageSelector);
    return { type: "toggle_bypass", stageIndex };
  }

  const [stageSelector, actionId] = target.split(".");
  const stageIndex = findStageBySelector(stages, stageSelector);
  const action = stages[stageIndex].actions.find((entry) => entry.id === actionId);
  if (!action) {
    fail(`Unknown stage action in "${target}".`);
  }
  return { type: "stage_action", stageIndex, actionId };
}

function buildActionRoutesFromArgs(stages, actionArgs) {
  return actionIds.map((actionInfo) => parseActionTarget(actionArgs.get(actionInfo.key) ?? "none", stages));
}

function finalizeConfig(config) {
  const stageConfigs = [];
  let bufferOffset = 0;
  const knobTargets = new Set();

  for (let stageIndex = 0; stageIndex < config.stages.length; stageIndex += 1) {
    const stage = config.stages[stageIndex];
    const allocatedFloats = config.bufferAllocations.get(stage.stageKey) ?? 0;
    const stageConfig = {
      ...stage,
      stageIndex,
      factoryName: `createGeneratedStage${stageIndex}`,
      wrapperSourceName: `Stage${stageIndex}.cpp`,
      allocatedFloats,
      bufferOffset,
      fixedParameters: [],
      initialParameters: [],
    };
    bufferOffset += allocatedFloats;
    stageConfigs.push(stageConfig);
  }

  const knobRouteConfigs = config.knobRoutes.map((route) => {
    if (route === null) {
      return null;
    }
    const stage = stageConfigs[route.stageIndex];
    const parameter = stage.parameters.find((entry) => entry.id === route.parameterId);
    const routeKey = stageInstanceKey(stage.stageKey, parameter.id);
    if (knobTargets.has(routeKey)) {
      fail(`Parameter "${routeKey}" is assigned to more than one hardware knob.`);
    }
    knobTargets.add(routeKey);
    return { stageIndex: route.stageIndex, parameter };
  });

  for (const stage of stageConfigs) {
    for (const parameter of stage.parameters) {
      const parameterKey = stageInstanceKey(stage.stageKey, parameter.id);
      const initialValue =
        config.initialValues?.get(parameterKey) ??
        parameter.defaultValue ??
        0.0;
      if (knobTargets.has(parameterKey)) {
        stage.initialParameters.push({
          parameter,
          value: initialValue,
        });
        continue;
      }
      const fixedValue =
        config.fixedValues.get(parameterKey) ??
        initialValue ??
        0.0;
      stage.fixedParameters.push({ parameter, value: fixedValue });
      stage.initialParameters.push({ parameter, value: fixedValue });
    }
  }

  const actionRoutes = config.actionRoutes.map((route) => {
    if (route.type === "none") {
      return route;
    }
    if (route.type === "toggle_bypass") {
      return route;
    }
    const stage = stageConfigs[route.stageIndex];
    const action = stage.actions.find((entry) => entry.id === route.actionId);
    return { type: "stage_action", stageIndex: route.stageIndex, action };
  });

  return {
    name: config.name,
    stages: stageConfigs,
    knobRoutes: knobRouteConfigs,
    actionRoutes,
  };
}

async function buildConfigInteractively(allEffects) {
  const rl = readline.createInterface({ input, output });
  try {
    const name = await promptText(rl, "New chained effect name");
    ensureEffectName(name);

    const stageCount = await promptInt(rl, "How many stages", 2, 2, 8);
    const stages = [];
    for (let stageIndex = 0; stageIndex < stageCount; stageIndex += 1) {
      const choices = allEffects.map((effect) => `${effect.name} - ${effect.displayName}`);
      const selected = await promptChoice(rl, `Select stage ${stageIndex + 1}`, choices, Math.min(stageIndex, choices.length - 1));
      stages.push(allEffects[selected]);
    }

    const stageInstances = createStageInstances(stages.map((stage) => stage.name), allEffects);

    const bufferAllocations = new Map();
    let totalFloats = 0;
    for (const stage of stageInstances) {
      const minimum = stage.workingBuffer.minFloats ?? 0;
      const suggested = stage.workingBuffer.defaultFloats ?? minimum;
      const allocated = await promptInt(
        rl,
        `Working buffer floats for ${stage.stageKey}`,
        suggested,
        minimum,
        maxWorkingBufferFloats
      );
      totalFloats += allocated;
      if (totalFloats > maxWorkingBufferFloats) {
        fail(`Working buffer allocations exceed ${maxWorkingBufferFloats} floats.`);
      }
      bufferAllocations.set(stage.stageKey, allocated);
    }

    const knobRoutes = [];
    const usedTargets = new Set();
    const allParameters = stageInstances.flatMap((stage, stageIndex) =>
      stage.parameters.map((parameter) => ({
        stageIndex,
        parameter,
        summary: `${stage.stageKey}.${parameter.id} (${parameter.label})`,
      }))
    );

    for (const knobId of knobIds) {
      const availableTargets = [
        { summary: "unused", route: null },
        ...allParameters
          .filter((entry) => !usedTargets.has(stageInstanceKey(stageInstances[entry.stageIndex].stageKey, entry.parameter.id)))
          .map((entry) => ({
            summary: entry.summary,
            route: { stageIndex: entry.stageIndex, parameterId: entry.parameter.id },
          })),
      ];
      const choice = await promptChoice(
        rl,
        `Route knob "${knobId}"`,
        availableTargets.map((entry) => entry.summary),
        0
      );
      const selectedRoute = availableTargets[choice].route;
      knobRoutes.push(selectedRoute);
      if (selectedRoute !== null) {
        usedTargets.add(stageInstanceKey(stageInstances[selectedRoute.stageIndex].stageKey, selectedRoute.parameterId));
      }
    }

    const fixedValues = new Map();
    for (const stage of stageInstances) {
      for (const parameter of stage.parameters) {
        const key = stageInstanceKey(stage.stageKey, parameter.id);
        if (usedTargets.has(key)) {
          continue;
        }
        const fixedValue = await promptFloat(
          rl,
          `Fixed value for unassigned parameter ${key}`,
          parameter.defaultValue ?? 0.0
        );
        fixedValues.set(key, fixedValue);
      }
    }

    const actionRoutes = [];
    for (const actionInfo of actionIds) {
      const entries = [{ summary: "none", route: { type: "none" } }];
      for (let stageIndex = 0; stageIndex < stageInstances.length; stageIndex += 1) {
        const stage = stageInstances[stageIndex];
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
        0
      );
      actionRoutes.push(entries[choice].route);
    }

    return finalizeConfig({
      name,
      stages: stageInstances,
      bufferAllocations,
      knobRoutes,
      fixedValues,
      actionRoutes,
    });
  } finally {
    rl.close();
  }
}

function generateStageWrapperSource(stage) {
  const lines = [`#define FXPATCH_EFFECT_FACTORY_NAME ${stage.factoryName}`];
  if ((stage.allocatedFloats ?? 0) > 0) {
    lines.push(`#define FXPATCH_WORKING_BUFFER_OFFSET ${stage.bufferOffset}`);
    lines.push(`#define FXPATCH_WORKING_BUFFER_SIZE ${stage.allocatedFloats}`);
  }
  lines.push(`#include "../${stage.effectName}/Effect.cpp"`);
  if ((stage.allocatedFloats ?? 0) > 0) {
    lines.push("#undef FXPATCH_WORKING_BUFFER_SIZE");
    lines.push("#undef FXPATCH_WORKING_BUFFER_OFFSET");
  }
  lines.push("#undef FXPATCH_EFFECT_FACTORY_NAME");
  lines.push("");
  return lines.join("\n");
}

function generateEffectHeader() {
  return `#pragma once

#include "Patch.h"

#ifndef FXPATCH_EFFECT_FACTORY_NAME
#define FXPATCH_EFFECT_FACTORY_NAME createSelectedEffect
#endif

Patch* FXPATCH_EFFECT_FACTORY_NAME();
`;
}

function generateEffectSource(config) {
  const lines = [];
  lines.push('#include "Effect.h"');
  lines.push("");
  lines.push("#include <array>");
  lines.push("");

  for (const stage of config.stages) {
    lines.push(`Patch* ${stage.factoryName}();`);
  }

  lines.push("");
  lines.push("class GeneratedChainEffect : public Patch");
  lines.push("{");
  lines.push("  public:");
  lines.push("    void init() override");
  lines.push("    {");
  for (const stage of config.stages) {
    lines.push(`        stages[${stage.stageIndex}].patch = ${stage.factoryName}();`);
  }
  lines.push("");
  lines.push("        for (auto& stage : stages)");
  lines.push("        {");
  lines.push("            stage.patch->init();");
  lines.push("        }");
  lines.push("");
  for (const stage of config.stages) {
    for (const entry of stage.initialParameters) {
      lines.push(
        `        stages[${stage.stageIndex}].patch->setParamValue(${entry.parameter.paramIdx}, ${floatLiteral(entry.value)});`
      );
    }
  }
  lines.push("    }");
  lines.push("");
  lines.push("    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override");
  lines.push("    {");
  lines.push("        for (auto& stage : stages)");
  lines.push("        {");
  lines.push("            stage.patch->setWorkingBuffer(buffer);");
  lines.push("        }");
  lines.push("    }");
  lines.push("");
  lines.push("    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override");
  lines.push("    {");
  lines.push("        for (auto& stage : stages)");
  lines.push("        {");
  lines.push("            if (!stage.bypassed)");
  lines.push("            {");
  lines.push("                stage.patch->processAudio(audioBufferLeft, audioBufferRight);");
  lines.push("            }");
  lines.push("        }");
  lines.push("    }");
  lines.push("");
  lines.push("    ParameterMetadata getParameterMetadata(int paramIdx) override");
  lines.push("    {");
  lines.push("        switch (paramIdx)");
  lines.push("        {");
  for (let knobIndex = 0; knobIndex < knobIds.length; knobIndex += 1) {
    const route = config.knobRoutes[knobIndex];
    if (route === null) {
      lines.push(`        case ${knobIndex}: return ParameterMetadata{ 0.0f, 1.0f, 0.0f };`);
      continue;
    }
    lines.push(
      `        case ${knobIndex}: return stages[${route.stageIndex}].patch->getParameterMetadata(${route.parameter.paramIdx});`
    );
  }
  lines.push("        default: return ParameterMetadata{ 0.0f, 1.0f, 0.0f };");
  lines.push("        }");
  lines.push("    }");
  lines.push("");
  lines.push("    void setParamValue(int paramIdx, float value) override");
  lines.push("    {");
  lines.push("        switch (paramIdx)");
  lines.push("        {");
  for (let knobIndex = 0; knobIndex < knobIds.length; knobIndex += 1) {
    const route = config.knobRoutes[knobIndex];
    if (route === null) {
      lines.push(`        case ${knobIndex}: break;`);
      continue;
    }
    lines.push(
      `        case ${knobIndex}: stages[${route.stageIndex}].patch->setParamValue(${route.parameter.paramIdx}, value); break;`
    );
  }
  lines.push("        default: break;");
  lines.push("        }");
  lines.push("    }");
  lines.push("");
  lines.push("    void handleAction(int actionIdx) override");
  lines.push("    {");
  lines.push("        switch (actionIdx)");
  lines.push("        {");
  for (const actionInfo of actionIds) {
    const route = config.actionRoutes[actionInfo.actionIdx];
    lines.push(`        case ${actionInfo.actionIdx}:`);
    if (route.type === "none") {
      lines.push("            break;");
    } else if (route.type === "toggle_bypass") {
      lines.push(`            stages[${route.stageIndex}].bypassed = !stages[${route.stageIndex}].bypassed;`);
      lines.push("            break;");
    } else {
      lines.push(`            stages[${route.stageIndex}].patch->handleAction(${route.action.actionIdx});`);
      lines.push("            break;");
    }
  }
  lines.push("        default:");
  lines.push("            break;");
  lines.push("        }");
  lines.push("    }");
  lines.push("");
  lines.push("    Color getStateLedColor() override");
  lines.push("    {");
  lines.push("        for (int stageIdx = static_cast<int>(stages.size()) - 1; stageIdx >= 0; --stageIdx)");
  lines.push("        {");
  lines.push("            if (!stages[static_cast<size_t>(stageIdx)].bypassed)");
  lines.push("            {");
  lines.push("                return stages[static_cast<size_t>(stageIdx)].patch->getStateLedColor();");
  lines.push("            }");
  lines.push("        }");
  lines.push("        return Color::kDimWhite;");
  lines.push("    }");
  lines.push("");
  lines.push("  private:");
  lines.push("    struct StageState");
  lines.push("    {");
  lines.push("        Patch* patch = nullptr;");
  lines.push("        bool bypassed = false;");
  lines.push("    };");
  lines.push("");
  lines.push(`    std::array<StageState, ${config.stages.length}> stages{};`);
  lines.push("};");
  lines.push("");
  lines.push("Patch* createSelectedEffect()");
  lines.push("{");
  lines.push("    static GeneratedChainEffect effect;");
  lines.push("    return &effect;");
  lines.push("}");
  lines.push("");
  return lines.join("\n");
}

function generateHostSupport(config) {
  const parameterInfoLines = knobIds.map((_, knobIndex) => {
    const route = config.knobRoutes[knobIndex];
    if (route === null) {
      return '      HostEffectParameterInfo{ "unused", "This hardware knob is not routed in the generated chain." },';
    }
    return `      HostEffectParameterInfo{ "${route.parameter.label}", "${route.parameter.description}" },`;
  });

  const presetParams = knobIds.map((_, knobIndex) => {
    const route = config.knobRoutes[knobIndex];
    if (route === null) {
      return "std::nullopt";
    }
    const stage = config.stages[route.stageIndex];
    const initialParameter = stage.initialParameters.find((entry) => entry.parameter.paramIdx === route.parameter.paramIdx);
    return floatLiteral(initialParameter?.value ?? route.parameter.defaultValue ?? 0.0);
  });

  let tapBpmLiteral = "std::nullopt";
  for (const route of config.actionRoutes) {
    if (route.type === "stage_action" && route.action.defaultTapBpm !== undefined) {
      tapBpmLiteral = floatLiteral(route.action.defaultTapBpm);
      break;
    }
  }

  return `#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "default",
        "Default generated chain routing.",
        { ${presetParams.join(", ")} },
        ${tapBpmLiteral},
    },
};

constexpr HostEffectMetadata kMetadata = {
    "${config.name}",
    {
${parameterInfoLines.join("\n")}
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

function generateChainConfigJson(config) {
  return JSON.stringify(
    {
      name: config.name,
      stages: config.stages.map((stage) => ({
        name: stage.name,
        effectName: stage.effectName,
        stageKey: stage.stageKey,
        allocatedFloats: stage.allocatedFloats,
        bufferOffset: stage.bufferOffset,
      })),
      knobs: knobIds.reduce((result, knobId, knobIndex) => {
        const route = config.knobRoutes[knobIndex];
        result[knobId] = route === null ? null : `${config.stages[route.stageIndex].stageKey}.${route.parameter.id}`;
        return result;
      }, {}),
      fixedValues: config.stages.flatMap((stage) =>
        stage.fixedParameters.map((entry) => ({
          target: `${stage.stageKey}.${entry.parameter.id}`,
          value: entry.value,
        }))
      ),
      actions: actionIds.reduce((result, actionInfo) => {
        const route = config.actionRoutes[actionInfo.actionIdx];
        if (route.type === "none") {
          result[actionInfo.key] = null;
        } else if (route.type === "toggle_bypass") {
          result[actionInfo.key] = `toggle:${config.stages[route.stageIndex].stageKey}`;
        } else {
          result[actionInfo.key] = `${config.stages[route.stageIndex].stageKey}.${route.action.id}`;
        }
        return result;
      }, {}),
    },
    null,
    2
  );
}

function writeGeneratedEffect(config, force) {
  const effectDir = path.join(effectsDir, config.name);
  if (fs.existsSync(effectDir)) {
    if (!force) {
      fail(`Effect directory already exists: ${effectDir}. Use --force to overwrite it.`);
    }
    fs.rmSync(effectDir, { recursive: true, force: true });
  }

  fs.mkdirSync(effectDir, { recursive: true });
  fs.writeFileSync(path.join(effectDir, "Effect.h"), generateEffectHeader());
  fs.writeFileSync(path.join(effectDir, "Effect.cpp"), generateEffectSource(config));
  fs.writeFileSync(path.join(effectDir, "HostSupport.cpp"), generateHostSupport(config));
  fs.writeFileSync(path.join(effectDir, "chain.json"), generateChainConfigJson(config));
  for (const stage of config.stages) {
    fs.writeFileSync(path.join(effectDir, stage.wrapperSourceName), generateStageWrapperSource(stage));
  }
}

function printSummary(config) {
  output.write(`Generated effect: ${config.name}\n`);
  output.write("Stages:\n");
  for (const stage of config.stages) {
    output.write(
      `  - ${stage.stageKey} (${stage.effectName}) | buffer=${stage.allocatedFloats} floats | offset=${stage.bufferOffset}\n`
    );
  }
  output.write("Knobs:\n");
  for (let knobIndex = 0; knobIndex < knobIds.length; knobIndex += 1) {
    output.write(`  - ${knobIds[knobIndex]}: ${summarizeParameterChoice(config.stages, config.knobRoutes[knobIndex])}\n`);
  }
  output.write("Actions:\n");
  for (const actionInfo of actionIds) {
    output.write(
      `  - ${actionInfo.key}: ${summarizeActionChoice(config.stages, config.actionRoutes[actionInfo.actionIdx])}\n`
    );
  }
}

async function main() {
  const options = parseArgs(process.argv);
  const allEffects = loadComposableEffects();
  if (allEffects.length === 0) {
    fail("No composable effects found. Add compose.json metadata under effects/<name>/ first.");
  }

  const config = (buildConfigFromArgs(options, allEffects)) ?? (await buildConfigInteractively(allEffects));
  writeGeneratedEffect(config, options.force);
  printSummary(config);
}

module.exports = {
  actionIds,
  buildBufferAllocationMap,
  buildConfigFromArgs,
  createStageInstances,
  finalizeConfig,
  knobIds,
  loadComposableEffects,
  printSummary,
  stageInstanceKey,
  writeGeneratedEffect,
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
