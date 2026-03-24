const fs = require("fs");
const path = require("path");

const { discoverEffectMetadata, generatedEffectsDir, titleCaseFromName } = require("./effect_metadata.js");

const maxWorkingBufferFloats = 2_400_000;
const knobIds = ["left", "mid", "right"];
const actionIds = [
  { key: "press", actionIdx: 0, label: "left footswitch press" },
  { key: "hold", actionIdx: 1, label: "left footswitch hold" },
];
const transformKinds = [
  { id: "identity", label: "x", requiresOperand: false },
  { id: "mul", label: "x * a", requiresOperand: true },
  { id: "add", label: "x + a", requiresOperand: true },
  { id: "pow_base", label: "pow(x, a)", requiresOperand: true },
  { id: "pow_input", label: "pow(a, x)", requiresOperand: true },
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

function normalizeTransform(transform = null) {
  const kind = transform?.kind ?? "identity";
  const definition = transformKinds.find((entry) => entry.id === kind);
  if (!definition) {
    fail(`Unknown control transform "${kind}".`);
  }

  const operand = definition.requiresOperand ? Number(transform?.operand) : null;
  if (definition.requiresOperand && !Number.isFinite(operand)) {
    fail(`Transform "${kind}" requires a numeric operand.`);
  }

  return definition.requiresOperand ? { kind, operand } : { kind };
}

function transformSummary(transform) {
  const normalized = normalizeTransform(transform);
  switch (normalized.kind) {
    case "identity":
      return "x";
    case "mul":
      return `x * ${normalized.operand}`;
    case "add":
      return `x + ${normalized.operand}`;
    case "pow_base":
      return `pow(x, ${normalized.operand})`;
    case "pow_input":
      return `pow(${normalized.operand}, x)`;
    default:
      return "x";
  }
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

function parseKnobRouteSpec(spec, stages) {
  if (!spec || spec === "none") {
    return null;
  }

  const [targetText, transformText] = spec.split("|");
  const [stageSelector, parameterId] = targetText.split(".");
  const stageIndex = findStageBySelector(stages, stageSelector);
  const parameter = stages[stageIndex].parameters.find((entry) => entry.id === parameterId);
  if (!parameter) {
    fail(`Unknown knob route parameter in "${spec}".`);
  }

  let transform = { kind: "identity" };
  if (transformText) {
    const [kind, operandText] = transformText.split(":");
    transform = normalizeTransform({
      kind,
      operand: operandText === undefined ? null : Number.parseFloat(operandText),
    });
  }

  return { stageIndex, parameterId, transform };
}

function buildKnobRoutesFromArgs(stages, knobArgs) {
  return knobIds.map((knobId) => {
    const routeSpecs = knobArgs.get(knobId) ?? [];
    return routeSpecs
      .map((spec) => parseKnobRouteSpec(spec, stages))
      .filter((route) => route !== null);
  });
}

function buildKnobDefaultMap(knobDefaults) {
  return new Map(
    knobIds.map((knobId) => {
      const rawValue = knobDefaults.get(knobId);
      if (rawValue === undefined) {
        return [knobId, 0.5];
      }
      const numeric = Number(rawValue);
      if (!Number.isFinite(numeric)) {
        fail(`Invalid default value for knob "${knobId}".`);
      }
      return [knobId, Math.min(Math.max(numeric, 0.0), 1.0)];
    }),
  );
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
    return null;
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
  return actionIds.map((actionInfo) => {
    const routeSpecs = actionArgs.get(actionInfo.key) ?? [];
    return routeSpecs
      .map((spec) => parseActionTarget(spec, stages))
      .filter((route) => route !== null);
  });
}

function buildStageAssetSelectionMap(stages, assetArgs) {
  const selections = new Map();
  for (const [stageSelector, setName] of assetArgs.entries()) {
    const stageIndex = findStageBySelector(stages, stageSelector);
    const stage = stages[stageIndex];
    if (!stage.buildAssets?.irLibrary) {
      fail(`Stage "${stage.stageKey}" does not expose build-time IR assets.`);
    }
    selections.set(stage.stageKey, {
      irSet: String(setName),
    });
  }
  return selections;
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
      assetSelection: config.stageAssetSelections?.get(stage.stageKey) ?? null,
    };
    bufferOffset += allocatedFloats;
    stageConfigs.push(stageConfig);
  }

  const knobDefaults = knobIds.map((knobId) => {
    const rawValue = config.knobDefaults?.get(knobId);
    return rawValue === undefined ? 0.5 : Math.min(Math.max(Number(rawValue), 0.0), 1.0);
  });

  const knobRouteConfigs = config.knobRoutes.map((routes) =>
    routes.map((route) => {
      const stage = stageConfigs[route.stageIndex];
      const parameter = stage.parameters.find((entry) => entry.id === route.parameterId);
      const routeKey = stageInstanceKey(stage.stageKey, parameter.id);
      if (knobTargets.has(routeKey)) {
        fail(`Parameter "${routeKey}" is assigned to more than one hardware knob.`);
      }
      knobTargets.add(routeKey);
      return {
        stageIndex: route.stageIndex,
        parameter,
        transform: normalizeTransform(route.transform),
      };
    }),
  );

  for (const stage of stageConfigs) {
    for (const parameter of stage.parameters) {
      const parameterKey = stageInstanceKey(stage.stageKey, parameter.id);
      if (knobTargets.has(parameterKey)) {
        continue;
      }
      const initialValue = config.initialValues?.get(parameterKey) ?? parameter.defaultValue ?? 0.0;
      const fixedValue = config.fixedValues.get(parameterKey) ?? initialValue ?? 0.0;
      stage.fixedParameters.push({ parameter, value: fixedValue });
    }
  }

  const actionRoutes = config.actionRoutes.map((routes) =>
    routes.map((route) => {
      if (route.type === "toggle_bypass") {
        return route;
      }
      const stage = stageConfigs[route.stageIndex];
      const action = stage.actions.find((entry) => entry.id === route.actionId);
      return { type: "stage_action", stageIndex: route.stageIndex, action };
    }),
  );

  return {
    name: config.name,
    stages: stageConfigs,
    knobDefaults,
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

function summarizeParameterChoice(stageMetas, routes) {
  if (!routes || routes.length === 0) {
    return "unused";
  }
  return routes
    .map((route) => {
      const stage = stageMetas[route.stageIndex];
      const parameter = route.parameter ?? stage.parameters.find((entry) => entry.id === route.parameterId);
      return `${stage.stageKey}.${parameter.id} (${parameter.label}, ${transformSummary(route.transform)})`;
    })
    .join("; ");
}

function summarizeActionChoice(stageMetas, routes) {
  if (!routes || routes.length === 0) {
    return "none";
  }
  return routes
    .map((route) => {
      if (route.type === "toggle_bypass") {
        return `toggle bypass for ${stageMetas[route.stageIndex].stageKey}`;
      }
      const stage = stageMetas[route.stageIndex];
      const action = route.action ?? stage.actions.find((entry) => entry.id === route.actionId);
      return `${stage.stageKey}.${action.id} (${action.label})`;
    })
    .join("; ");
}

function transformExpression(inputExpression, transform) {
  const normalized = normalizeTransform(transform);
  switch (normalized.kind) {
    case "identity":
      return inputExpression;
    case "mul":
      return `(${inputExpression} * ${floatLiteral(normalized.operand)})`;
    case "add":
      return `(${inputExpression} + ${floatLiteral(normalized.operand)})`;
    case "pow_base":
      return `std::pow(${inputExpression}, ${floatLiteral(normalized.operand)})`;
    case "pow_input":
      return `std::pow(${floatLiteral(normalized.operand)}, ${inputExpression})`;
    default:
      return inputExpression;
  }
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

function generateEffectSource(config, outputDir) {
  const lines = [];
  lines.push('#include "Effect.h"');
  lines.push("");
  lines.push("#include <array>");
  lines.push("#include <cmath>");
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
    for (const entry of stage.fixedParameters) {
      lines.push(
        `        stages[${stage.stageIndex}].patch->setParamValue(${entry.parameter.paramIdx}, ${floatLiteral(entry.value)});`,
      );
    }
  }
  lines.push("");
  for (let knobIndex = 0; knobIndex < knobIds.length; knobIndex += 1) {
    lines.push(`        setParamValue(${knobIndex}, ${floatLiteral(config.knobDefaults[knobIndex] ?? 0.5)});`);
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
    const routes = config.knobRoutes[knobIndex];
    if (routes.length === 0) {
      lines.push(`        case ${knobIndex}: return ParameterMetadata{ 0.0f, 1.0f, ${floatLiteral(config.knobDefaults[knobIndex] ?? 0.0)} };`);
      continue;
    }
    lines.push(`        case ${knobIndex}: return ParameterMetadata{ 0.0f, 1.0f, ${floatLiteral(config.knobDefaults[knobIndex] ?? 0.5)} };`);
  }
  lines.push("        default: return ParameterMetadata{ 0.0f, 1.0f, 0.0f };");
  lines.push("        }");
  lines.push("    }");
  lines.push("");
  lines.push("    void setParamValue(int paramIdx, float value) override");
  lines.push("    {");
  lines.push("        (void)value;");
  lines.push("        switch (paramIdx)");
  lines.push("        {");
  for (let knobIndex = 0; knobIndex < knobIds.length; knobIndex += 1) {
    const routes = config.knobRoutes[knobIndex];
    if (routes.length === 0) {
      lines.push(`        case ${knobIndex}: break;`);
      continue;
    }
    lines.push(`        case ${knobIndex}:`);
    for (const route of routes) {
      lines.push(
        `            stages[${route.stageIndex}].patch->setParamValue(${route.parameter.paramIdx}, ${transformExpression("value", route.transform)});`,
      );
    }
    lines.push("            break;");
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
    const routes = config.actionRoutes[actionInfo.actionIdx];
    lines.push(`        case ${actionInfo.actionIdx}:`);
    if (routes.length === 0) {
      lines.push("            break;");
    } else {
      for (const route of routes) {
        if (route.type === "toggle_bypass") {
          lines.push(`            stages[${route.stageIndex}].bypassed = !stages[${route.stageIndex}].bypassed;`);
          continue;
        }
        lines.push(`            stages[${route.stageIndex}].patch->handleAction(${route.action.actionIdx});`);
      }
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

function generateStageWrapperSource(stage, outputDir) {
  const lines = [];
  lines.push("#undef FXPATCH_EFFECT_FACTORY_NAME");
  lines.push(`#define FXPATCH_EFFECT_FACTORY_NAME ${stage.factoryName}`);
  if ((stage.allocatedFloats ?? 0) > 0) {
    lines.push(`#define FXPATCH_WORKING_BUFFER_OFFSET ${stage.bufferOffset}`);
    lines.push(`#define FXPATCH_WORKING_BUFFER_SIZE ${stage.allocatedFloats}`);
  }
  if (stage.buildAssets?.irLibrary) {
    lines.push(`#define FXPATCH_IR_LIBRARY_HEADER "IrLibrary_stage${stage.stageIndex}.h"`);
    lines.push(`#define FXPATCH_IR_LIBRARY_GET_ASSETS getGeneratedIrAssets_stage${stage.stageIndex}`);
    lines.push(`#define FXPATCH_IR_LIBRARY_GET_VARIANT getGeneratedIrVariant_stage${stage.stageIndex}`);
    lines.push(`#define FXPATCH_IR_LIBRARY_GET_MAX_TAPS getGeneratedIrMaxTapCount_stage${stage.stageIndex}`);
  }
  const includePath = path.relative(outputDir, path.join(stage.effectDir, "Effect.cpp")).replace(/\\/g, "/");
  lines.push(`#include "${includePath}"`);
  if (stage.buildAssets?.irLibrary) {
    lines.push("#undef FXPATCH_IR_LIBRARY_GET_MAX_TAPS");
    lines.push("#undef FXPATCH_IR_LIBRARY_GET_VARIANT");
    lines.push("#undef FXPATCH_IR_LIBRARY_GET_ASSETS");
    lines.push("#undef FXPATCH_IR_LIBRARY_HEADER");
  }
  if ((stage.allocatedFloats ?? 0) > 0) {
    lines.push("#undef FXPATCH_WORKING_BUFFER_SIZE");
    lines.push("#undef FXPATCH_WORKING_BUFFER_OFFSET");
  }
  lines.push("#undef FXPATCH_EFFECT_FACTORY_NAME");
  lines.push("");
  return lines.join("\n");
}

function buildMetadataObject(config) {
  const totalFloats = config.stages.reduce((sum, stage) => sum + (stage.allocatedFloats ?? 0), 0);
  const parameters = knobIds.map((knobId, knobIndex) => {
    const routes = config.knobRoutes[knobIndex];
    if (routes.length === 0) {
      return {
        paramIdx: knobIndex,
        id: knobId,
        label: `${knobId} macro`,
        description: "This hardware knob is not routed in the generated chain.",
        defaultValue: config.knobDefaults[knobIndex] ?? 0.0,
      };
    }
    return {
      paramIdx: knobIndex,
      id: knobId,
      label: `${knobId} macro`,
      description: routes
        .map((route) => {
          const stage = config.stages[route.stageIndex];
          return `${stage.stageKey}.${route.parameter.id} via ${transformSummary(route.transform)}`;
        })
        .join("; "),
      defaultValue: config.knobDefaults[knobIndex] ?? 0.5,
    };
  });

  const hostPreset = {
    name: "default",
    description: "Default generated chain routing.",
    params: knobIds.map((_, knobIndex) => config.knobDefaults[knobIndex] ?? null),
    tapBpm: null,
  };

  const actions = actionIds.flatMap((actionInfo) => {
    const routes = config.actionRoutes[actionInfo.actionIdx];
    if (routes.length === 0) {
      return [];
    }
    for (const route of routes) {
      if (route.type === "stage_action" && hostPreset.tapBpm === null && route.action.defaultTapBpm !== undefined) {
        hostPreset.tapBpm = route.action.defaultTapBpm;
      }
    }
    return [{
      actionIdx: actionInfo.actionIdx,
      id: actionInfo.key,
      label: actionInfo.label,
      description: routes.map((route) => summarizeActionChoice(config.stages, [route])).join("; "),
      defaultTapBpm: hostPreset.tapBpm,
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
        assetSelection: stage.assetSelection,
      })),
      knobs: knobIds.reduce((result, knobId, knobIndex) => {
        result[knobId] = {
          defaultValue: config.knobDefaults[knobIndex] ?? 0.5,
          routes: config.knobRoutes[knobIndex].map((route) => ({
            target: `${config.stages[route.stageIndex].stageKey}.${route.parameter.id}`,
            transform: normalizeTransform(route.transform),
          })),
        };
        return result;
      }, {}),
      fixedValues: config.stages.flatMap((stage) =>
        stage.fixedParameters.map((entry) => ({
          target: `${stage.stageKey}.${entry.parameter.id}`,
          value: entry.value,
        })),
      ),
      actions: actionIds.reduce((result, actionInfo) => {
        result[actionInfo.key] = config.actionRoutes[actionInfo.actionIdx].map((route) => {
          if (route.type === "toggle_bypass") {
            return { type: "toggle_bypass", target: config.stages[route.stageIndex].stageKey };
          }
          return { type: "stage_action", target: `${config.stages[route.stageIndex].stageKey}.${route.action.id}` };
        });
        return result;
      }, {}),
    },
    null,
    2,
  );
}

function writeGeneratedEffect(config, force) {
  const effectDir = path.join(generatedEffectsDir, config.name);
  if (fs.existsSync(effectDir)) {
    if (!force) {
      fail(`Effect directory already exists: ${effectDir}. Use --force to overwrite it.`);
    }
    fs.rmSync(effectDir, { recursive: true, force: true });
  }

  fs.mkdirSync(effectDir, { recursive: true });
  fs.writeFileSync(path.join(effectDir, "metadata.json"), JSON.stringify(buildMetadataObject(config), null, 2) + "\n");
  fs.writeFileSync(path.join(effectDir, "chain.json"), generateChainConfigJson(config));
  fs.writeFileSync(path.join(effectDir, "Effect.h"), generateEffectHeader());
  fs.writeFileSync(path.join(effectDir, "Effect.cpp"), generateEffectSource(config, effectDir));
  for (const stage of config.stages) {
    fs.writeFileSync(path.join(effectDir, stage.wrapperSourceName), generateStageWrapperSource(stage, effectDir));
  }
}

function printSummary(output, config) {
  output.write(`Generated effect: ${config.name}\n`);
  output.write("Stages:\n");
  for (const stage of config.stages) {
    const assetText = stage.assetSelection?.irSet ? ` | ir-set=${stage.assetSelection.irSet}` : "";
    output.write(`  - ${stage.stageKey} (${stage.effectName}) | buffer=${stage.allocatedFloats} floats | offset=${stage.bufferOffset}${assetText}\n`);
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
  buildKnobDefaultMap,
  buildKnobRoutesFromArgs,
  buildStageAssetSelectionMap,
  createStageInstances,
  discoverEffectMetadata,
  ensureEffectName,
  finalizeConfig,
  knobIds,
  printSummary,
  summarizeConfig,
  stageInstanceKey,
  transformKinds,
  writeGeneratedEffect,
};
