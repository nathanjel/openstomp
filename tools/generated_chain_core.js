const fs = require("fs");
const path = require("path");

const { discoverEffectMetadata, effectsDir, titleCaseFromName } = require("./effect_metadata.js");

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

function stageInstanceKey(stageKey, parameterId) {
  return `${stageKey}.${parameterId}`;
}

function findStageMetadata(allEffects, stageName) {
  const metadata = allEffects.find((entry) => entry.name === stageName);
  if (!metadata) {
    fail(`Unknown stage "${stageName}".`);
  }
  return metadata;
}

function createStageInstances(stageNames, allEffects = discoverEffectMetadata()) {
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
      const initialValue = config.initialValues?.get(parameterKey) ?? parameter.defaultValue ?? 0.0;
      if (knobTargets.has(parameterKey)) {
        stage.initialParameters.push({ parameter, value: initialValue });
        continue;
      }
      const fixedValue = config.fixedValues.get(parameterKey) ?? initialValue ?? 0.0;
      stage.fixedParameters.push({ parameter, value: fixedValue });
      stage.initialParameters.push({ parameter, value: fixedValue });
    }
  }

  const actionRoutes = config.actionRoutes.map((route) => {
    if (route.type === "none" || route.type === "toggle_bypass") {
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
        `        stages[${stage.stageIndex}].patch->setParamValue(${entry.parameter.paramIdx}, ${floatLiteral(entry.value)});`,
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
      `        case ${knobIndex}: return stages[${route.stageIndex}].patch->getParameterMetadata(${route.parameter.paramIdx});`,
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
      `        case ${knobIndex}: stages[${route.stageIndex}].patch->setParamValue(${route.parameter.paramIdx}, value); break;`,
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

function buildMetadataObject(config) {
  const totalFloats = config.stages.reduce((sum, stage) => sum + (stage.allocatedFloats ?? 0), 0);
  const parameters = knobIds.map((knobId, knobIndex) => {
    const route = config.knobRoutes[knobIndex];
    if (route === null) {
      return {
        paramIdx: knobIndex,
        id: "unused",
        label: "unused",
        description: "This hardware knob is not routed in the generated chain.",
        defaultValue: 0.0,
      };
    }

    const stage = config.stages[route.stageIndex];
    const initialParameter = stage.initialParameters.find((entry) => entry.parameter.paramIdx === route.parameter.paramIdx);
    return {
      paramIdx: knobIndex,
      id: route.parameter.id,
      label: route.parameter.label,
      description: route.parameter.description,
      defaultValue: initialParameter?.value ?? route.parameter.defaultValue ?? 0.0,
    };
  });

  const hostPreset = {
    name: "default",
    description: "Default generated chain routing.",
    params: knobIds.map((_, knobIndex) => parameters[knobIndex]?.defaultValue ?? null),
    tapBpm: null,
  };

  const actions = actionIds.flatMap((actionInfo) => {
    const route = config.actionRoutes[actionInfo.actionIdx];
    if (route.type === "none") {
      return [];
    }
    if (route.type === "toggle_bypass") {
      return [{
        actionIdx: actionInfo.actionIdx,
        id: `toggle_${config.stages[route.stageIndex].stageKey.replace(/[^a-z0-9]+/gi, "_").toLowerCase()}`,
        label: `toggle ${config.stages[route.stageIndex].stageKey}`,
        description: `Toggles the ${config.stages[route.stageIndex].stageKey} stage on and off.`,
      }];
    }
    if (hostPreset.tapBpm === null && route.action.defaultTapBpm !== undefined) {
      hostPreset.tapBpm = route.action.defaultTapBpm;
    }
    return [{
      actionIdx: actionInfo.actionIdx,
      id: route.action.id,
      label: route.action.label,
      description: route.action.description,
      defaultTapBpm: route.action.defaultTapBpm,
    }];
  });

  return {
    displayName: titleCaseFromName(config.name),
    workingBuffer: {
      minFloats: totalFloats,
      defaultFloats: totalFloats,
      sliceable: true,
    },
    parameters,
    actions,
    hostPresets: [hostPreset],
  };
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
        })),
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
    2,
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
  fs.writeFileSync(path.join(effectDir, "metadata.json"), JSON.stringify(buildMetadataObject(config), null, 2) + "\n");
  fs.writeFileSync(path.join(effectDir, "chain.json"), generateChainConfigJson(config));
  for (const stage of config.stages) {
    fs.writeFileSync(path.join(effectDir, stage.wrapperSourceName), generateStageWrapperSource(stage));
  }
}

function printSummary(output, config) {
  output.write(`Generated effect: ${config.name}\n`);
  output.write("Stages:\n");
  for (const stage of config.stages) {
    output.write(`  - ${stage.stageKey} (${stage.effectName}) | buffer=${stage.allocatedFloats} floats | offset=${stage.bufferOffset}\n`);
  }
  output.write("Knobs:\n");
  for (let knobIndex = 0; knobIndex < knobIds.length; knobIndex += 1) {
    output.write(`  - ${knobIds[knobIndex]}: ${summarizeParameterChoice(config.stages, config.knobRoutes[knobIndex])}\n`);
  }
  output.write("Actions:\n");
  for (const actionInfo of actionIds) {
    output.write(`  - ${actionInfo.key}: ${summarizeActionChoice(config.stages, config.actionRoutes[actionInfo.actionIdx])}\n`);
  }
}

function summarizeConfig(config) {
  let text = "";
  const output = {
    write(chunk) {
      text += chunk;
    },
  };
  printSummary(output, config);
  return text.trimEnd();
}

module.exports = {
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
  summarizeConfig,
  stageInstanceKey,
  writeGeneratedEffect,
};
