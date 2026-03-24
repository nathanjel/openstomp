const fs = require("fs");
const path = require("path");

const { loadEffectMetadata, resolveEffectDirectory, rootDir, titleCaseFromName } = require("./effect_metadata.js");

const targetSampleRate = 48_000;
const defaultIrRootDir = path.join(rootDir, "user", "ir");
const defaultIrSetsDir = path.join(defaultIrRootDir, "sets");

function fail(message) {
  throw new Error(message);
}

function normalizePath(value) {
  return value.replace(/\\/g, "/");
}

function sanitizeIdentifier(value) {
  const normalized = String(value)
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return normalized === "" ? "asset" : normalized;
}

function canonicalizeSetName(value) {
  const normalized = sanitizeIdentifier(value).toLowerCase();
  if (!/^[a-z][a-z0-9_]*$/.test(normalized)) {
    fail(`Invalid IR set name "${value}". Use lowercase letters, digits, and underscores, starting with a letter.`);
  }
  return normalized;
}

function slugFromBasename(fileName) {
  return sanitizeIdentifier(path.basename(fileName, path.extname(fileName))).toLowerCase();
}

function isIrAudioFile(fileName) {
  return /\.(wav)$/i.test(fileName) && !fileName.endsWith(":Zone.Identifier");
}

function walkFiles(dirPath, matches = []) {
  if (!fs.existsSync(dirPath)) {
    return matches;
  }

  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (entry.name === "sets") {
      continue;
    }
    const absolutePath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      walkFiles(absolutePath, matches);
    } else if (entry.isFile() && isIrAudioFile(entry.name)) {
      matches.push(absolutePath);
    }
  }

  return matches;
}

function catalogScore(relativePath) {
  let score = 0;
  if (relativePath.includes("/48k")) {
    score += 120;
  }
  if (relativePath.includes("/Mixes/")) {
    score += 80;
  }
  if (relativePath.includes("/Minimum Phase")) {
    score += 50;
  }
  if (relativePath.includes("/Natural Phase")) {
    score += 20;
  }
  if (/mix/i.test(path.basename(relativePath))) {
    score += 30;
  }
  if (relativePath.includes("/96k")) {
    score -= 10;
  }
  if (relativePath.includes("/44.1k")) {
    score -= 5;
  }
  return score;
}

function createCatalogEntry(absolutePath) {
  const relativePath = normalizePath(path.relative(defaultIrRootDir, absolutePath));
  return {
    id: slugFromBasename(absolutePath),
    label: path.basename(absolutePath, path.extname(absolutePath)),
    absolutePath,
    relativePath,
    score: catalogScore(relativePath),
  };
}

function discoverIrCatalog() {
  return walkFiles(defaultIrRootDir)
    .map((absolutePath) => createCatalogEntry(absolutePath))
    .sort((left, right) => {
      if (right.score !== left.score) {
        return right.score - left.score;
      }
      return left.relativePath.localeCompare(right.relativePath);
    });
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function normalizeSetFileEntry(entry) {
  if (typeof entry === "string") {
    return { path: normalizePath(entry) };
  }

  return {
    path: normalizePath(entry.path),
    id: entry.id,
    label: entry.label,
  };
}

function discoverIrSets() {
  if (!fs.existsSync(defaultIrSetsDir)) {
    return [];
  }

  return fs
    .readdirSync(defaultIrSetsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => {
      const filePath = path.join(defaultIrSetsDir, entry.name);
      const parsed = readJson(filePath);
      const setName = path.basename(entry.name, ".json");
      return {
        name: setName,
        label: parsed.label ?? titleCaseFromName(setName),
        description: parsed.description ?? "",
        files: (parsed.files ?? []).map(normalizeSetFileEntry),
        filePath,
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name));
}

function ensureIrDirectories() {
  fs.mkdirSync(defaultIrRootDir, { recursive: true });
  fs.mkdirSync(defaultIrSetsDir, { recursive: true });
}

function setFilePath(setName) {
  return path.join(defaultIrSetsDir, `${canonicalizeSetName(setName)}.json`);
}

function titleFromSetName(setName) {
  return titleCaseFromName(canonicalizeSetName(setName));
}

function resolveIrFileReference(fileReference, catalog = discoverIrCatalog()) {
  if (typeof fileReference === "string") {
    return findCatalogEntryByPath(catalog, fileReference);
  }

  if (fileReference?.relativePath) {
    return findCatalogEntryByPath(catalog, fileReference.relativePath);
  }

  if (fileReference?.path) {
    return findCatalogEntryByPath(catalog, fileReference.path);
  }

  fail("Invalid IR file reference.");
}

function normalizeSetFileSelection(selection, catalog = discoverIrCatalog()) {
  const resolved = selection.map((entry, index) => {
    const catalogEntry = resolveIrFileReference(entry, catalog);
    return {
      path: catalogEntry.relativePath,
      id: typeof entry === "object" && entry.id ? entry.id : `${catalogEntry.id}_${index + 1}`,
      label: typeof entry === "object" && entry.label ? entry.label : catalogEntry.label,
    };
  });

  const deduped = [];
  const seenPaths = new Set();
  for (const entry of resolved) {
    if (seenPaths.has(entry.path)) {
      continue;
    }
    seenPaths.add(entry.path);
    deduped.push(entry);
  }
  return deduped;
}

function loadIrSet(setName) {
  const normalizedName = canonicalizeSetName(setName);
  const match = discoverIrSets().find((entry) => entry.name === normalizedName);
  if (!match) {
    fail(`Unknown IR set "${setName}".`);
  }
  return match;
}

function saveIrSet(definition, options = {}) {
  ensureIrDirectories();
  const catalog = discoverIrCatalog();
  const name = canonicalizeSetName(definition.name);
  const filePath = setFilePath(name);

  if (fs.existsSync(filePath) && !options.overwrite) {
    fail(`IR set "${name}" already exists. Use overwrite to replace it.`);
  }

  const payload = {
    label: definition.label?.trim() || titleFromSetName(name),
    description: definition.description?.trim() || "",
    files: normalizeSetFileSelection(definition.files ?? [], catalog),
  };

  if (payload.files.length === 0) {
    fail(`IR set "${name}" must contain at least one IR file.`);
  }

  fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`);
  return loadIrSet(name);
}

function deleteIrSet(setName) {
  const filePath = setFilePath(setName);
  if (!fs.existsSync(filePath)) {
    fail(`Unknown IR set "${setName}".`);
  }
  fs.rmSync(filePath, { force: true });
}

function addFilesToIrSet(setName, fileSelections) {
  const current = loadIrSet(setName);
  return saveIrSet({
    name: current.name,
    label: current.label,
    description: current.description,
    files: [...current.files, ...fileSelections],
  }, { overwrite: true });
}

function removeFilesFromIrSet(setName, fileReferences) {
  const current = loadIrSet(setName);
  const catalog = discoverIrCatalog();
  const pathsToRemove = new Set(fileReferences.map((entry) => resolveIrFileReference(entry, catalog).relativePath));
  const remainingFiles = current.files.filter((entry) => !pathsToRemove.has(entry.path));
  if (remainingFiles.length === 0) {
    fail(`Removing those files would leave IR set "${current.name}" empty.`);
  }
  return saveIrSet({
    name: current.name,
    label: current.label,
    description: current.description,
    files: remainingFiles,
  }, { overwrite: true });
}

function findCatalogEntryByPath(catalog, relativePath) {
  const normalizedPath = normalizePath(relativePath).replace(/^\.?\//, "");
  const direct = catalog.find((entry) => entry.relativePath === normalizedPath);
  if (direct) {
    return direct;
  }

  const suffixMatches = catalog.filter((entry) => entry.relativePath.endsWith(normalizedPath));
  if (suffixMatches.length === 1) {
    return suffixMatches[0];
  }
  if (suffixMatches.length > 1) {
    fail(`IR path "${relativePath}" is ambiguous. Use a longer relative path inside user/ir.`);
  }

  fail(`Unknown IR path "${relativePath}".`);
}

function chooseAutomaticSet(catalog, effectConfig) {
  const count = Math.max(1, Number(effectConfig.defaultAutoCount ?? 4));
  const selected = catalog.slice(0, count);
  return {
    name: "auto",
    label: "Auto",
    description: `Automatically selected ${selected.length} IR files from user/ir.`,
    files: selected.map((entry) => ({
      path: entry.relativePath,
      label: entry.label,
      id: entry.id,
    })),
  };
}

function resolveSetDefinition(catalog, effectConfig, setName) {
  if (setName === "auto") {
    return chooseAutomaticSet(catalog, effectConfig);
  }

  const namedSet = discoverIrSets().find((entry) => entry.name === setName);
  if (!namedSet) {
    fail(`Unknown IR set "${setName}". Use \`make list-ir-sets\` or create user/ir/sets/${setName}.json.`);
  }
  return namedSet;
}

function decodeInt24LE(buffer, offset) {
  let value = buffer.readUIntLE(offset, 3);
  if ((value & 0x800000) !== 0) {
    value |= 0xff000000;
  }
  return value > 0x7fffffff ? value - 0x100000000 : value;
}

function readWaveFile(filePath) {
  const input = fs.readFileSync(filePath);
  if (input.toString("ascii", 0, 4) !== "RIFF" || input.toString("ascii", 8, 12) !== "WAVE") {
    fail(`IR file is not a RIFF/WAVE file: ${filePath}`);
  }

  let offset = 12;
  let audioFormat = 0;
  let channelCount = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataChunk = null;

  while (offset + 8 <= input.length) {
    const chunkId = input.toString("ascii", offset, offset + 4);
    const chunkSize = input.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    const chunkEnd = chunkStart + chunkSize;

    if (chunkEnd > input.length) {
      break;
    }

    if (chunkId === "fmt ") {
      audioFormat = input.readUInt16LE(chunkStart);
      channelCount = input.readUInt16LE(chunkStart + 2);
      sampleRate = input.readUInt32LE(chunkStart + 4);
      bitsPerSample = input.readUInt16LE(chunkStart + 14);
    } else if (chunkId === "data") {
      dataChunk = input.subarray(chunkStart, chunkEnd);
    }

    offset = chunkEnd + (chunkSize % 2);
  }

  if (!dataChunk || channelCount === 0 || sampleRate === 0 || bitsPerSample === 0) {
    fail(`IR file is missing required fmt/data chunks: ${filePath}`);
  }

  const bytesPerSample = Math.ceil(bitsPerSample / 8);
  const sampleCount = Math.floor(dataChunk.length / bytesPerSample);
  const samples = new Float32Array(sampleCount);

  if (audioFormat === 1) {
    for (let index = 0; index < sampleCount; index += 1) {
      const byteOffset = index * bytesPerSample;
      if (bitsPerSample === 16) {
        samples[index] = dataChunk.readInt16LE(byteOffset) / 32768.0;
      } else if (bitsPerSample === 24) {
        samples[index] = decodeInt24LE(dataChunk, byteOffset) / 8388608.0;
      } else if (bitsPerSample === 32) {
        samples[index] = dataChunk.readInt32LE(byteOffset) / 2147483648.0;
      } else {
        fail(`Unsupported PCM bit depth ${bitsPerSample} in ${filePath}.`);
      }
    }
  } else if (audioFormat === 3 && bitsPerSample === 32) {
    for (let index = 0; index < sampleCount; index += 1) {
      samples[index] = dataChunk.readFloatLE(index * 4);
    }
  } else {
    fail(`Unsupported WAV format ${audioFormat}/${bitsPerSample} in ${filePath}.`);
  }

  return {
    sampleRate,
    channelCount,
    samples,
  };
}

function monoizeWaveData(waveData) {
  if (waveData.channelCount === 1) {
    return waveData.samples;
  }

  const frameCount = Math.floor(waveData.samples.length / waveData.channelCount);
  const monoSamples = new Float32Array(frameCount);
  for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
    let sum = 0.0;
    for (let channel = 0; channel < waveData.channelCount; channel += 1) {
      sum += waveData.samples[frameIndex * waveData.channelCount + channel];
    }
    monoSamples[frameIndex] = sum / waveData.channelCount;
  }
  return monoSamples;
}

function resampleLinear(sourceSamples, sourceRate, destinationRate) {
  if (sourceRate === destinationRate || sourceSamples.length <= 1) {
    return sourceSamples;
  }

  const targetLength = Math.max(
    1,
    Math.round((sourceSamples.length * destinationRate) / sourceRate),
  );
  const destination = new Float32Array(targetLength);
  const step = sourceRate / destinationRate;

  for (let index = 0; index < targetLength; index += 1) {
    const sourcePosition = step * index;
    const sourceIndex = Math.min(sourceSamples.length - 1, Math.floor(sourcePosition));
    const nextIndex = Math.min(sourceSamples.length - 1, sourceIndex + 1);
    const fraction = sourcePosition - sourceIndex;
    destination[index] =
      sourceSamples[sourceIndex] +
      (sourceSamples[nextIndex] - sourceSamples[sourceIndex]) * fraction;
  }

  return destination;
}

function removeDc(samples) {
  if (samples.length === 0) {
    return samples;
  }

  let sum = 0.0;
  for (const sample of samples) {
    sum += sample;
  }
  const mean = sum / samples.length;
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    output[index] = samples[index] - mean;
  }
  return output;
}

function trimLeadingSilence(samples, thresholdDb) {
  const threshold = Math.pow(10.0, thresholdDb / 20.0);
  let firstIndex = 0;
  while (firstIndex < samples.length && Math.abs(samples[firstIndex]) < threshold) {
    firstIndex += 1;
  }
  return samples.subarray(Math.min(firstIndex, samples.length));
}

function applyTailFade(samples, fadeSamples) {
  if (fadeSamples <= 0 || samples.length === 0) {
    return samples;
  }

  const faded = new Float32Array(samples);
  const start = Math.max(0, faded.length - fadeSamples);
  const span = faded.length - start;
  for (let index = start; index < faded.length; index += 1) {
    const position = span <= 1 ? 1.0 : (index - start) / (span - 1);
    faded[index] *= Math.cos((position * Math.PI) / 2.0);
  }
  return faded;
}

function normalizePeak(samples, targetPeak) {
  let peak = 0.0;
  for (const sample of samples) {
    peak = Math.max(peak, Math.abs(sample));
  }
  if (peak <= 0.0) {
    return { samples, peak };
  }
  const scale = targetPeak / peak;
  const output = new Float32Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    output[index] = samples[index] * scale;
  }
  return { samples: output, peak };
}

function preprocessIrFile(entry, effectConfig) {
  const wav = readWaveFile(entry.absolutePath);
  let samples = monoizeWaveData(wav);
  samples = resampleLinear(samples, wav.sampleRate, targetSampleRate);
  samples = removeDc(samples);
  samples = trimLeadingSilence(samples, Number(effectConfig.trimLeadingSilenceDb ?? -72));
  const maxTaps = Math.max(1, Number(effectConfig.maxTaps ?? 512));
  if (samples.length > maxTaps) {
    samples = samples.subarray(0, maxTaps);
  }
  samples = applyTailFade(samples, Math.min(samples.length, Number(effectConfig.tailFadeSamples ?? 32)));

  const normalizeMode = effectConfig.normalize ?? "peak";
  let peakAbs = 0.0;
  for (const sample of samples) {
    peakAbs = Math.max(peakAbs, Math.abs(sample));
  }

  if (normalizeMode === "peak") {
    const normalized = normalizePeak(samples, Number(effectConfig.targetPeak ?? 0.75));
    samples = normalized.samples;
    peakAbs = Math.max(peakAbs, Math.abs(Number(effectConfig.targetPeak ?? 0.75)));
  }

  return {
    ...entry,
    sampleRate: targetSampleRate,
    tapCount: samples.length,
    peakAbs,
    samples,
  };
}

function resolveIrLibrarySelection(effectName, options = {}) {
  const metadata = loadEffectMetadata(effectName);
  const effectConfig = metadata.buildAssets?.irLibrary;
  if (!effectConfig) {
    return null;
  }

  const catalog = discoverIrCatalog();
  if (catalog.length === 0) {
    fail("No IR WAV files found under user/ir.");
  }

  const selectionSetName = options.setName ?? process.env.IR_SET ?? effectConfig.defaultSet ?? "auto";
  const setDefinition = resolveSetDefinition(catalog, effectConfig, selectionSetName);
  const selectedEntries = setDefinition.files.map((fileEntry, index) => {
    const catalogEntry = findCatalogEntryByPath(catalog, fileEntry.path);
    return {
      ...catalogEntry,
      id: fileEntry.id ?? `${catalogEntry.id}_${index + 1}`,
      label: fileEntry.label ?? catalogEntry.label,
    };
  });

  return {
    effectName,
    effectConfig,
    setName: setDefinition.name ?? selectionSetName,
    setLabel: setDefinition.label ?? titleCaseFromName(selectionSetName),
    setDescription: setDefinition.description ?? "",
    entries: selectedEntries.map((entry) => preprocessIrFile(entry, effectConfig)),
  };
}

function floatLiteral(value) {
  let fixed = Number(value).toFixed(8).replace(/0+$/, "");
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

function buildOutputNames(suffix = "main") {
  const normalizedSuffix = sanitizeIdentifier(suffix);
  if (normalizedSuffix === "main") {
    return {
      suffix: normalizedSuffix,
      headerName: "IrLibrary.h",
      cppName: "IrLibrary.cpp",
      manifestName: "IrLibraryManifest.json",
    };
  }
  return {
    suffix: normalizedSuffix,
    headerName: `IrLibrary_${normalizedSuffix}.h`,
    cppName: `IrLibrary_${normalizedSuffix}.cpp`,
    manifestName: `IrLibraryManifest_${normalizedSuffix}.json`,
  };
}

function renderIrLibrary(effectName, options = {}) {
  const library = resolveIrLibrarySelection(effectName, options);
  const names = buildOutputNames(options.suffix ?? "main");
  const functionSuffix = names.suffix;

  if (!library) {
    const headerSource = `#pragma once

#include "source/dsp/ImpulseResponse.h"

#include <span>
#include <string_view>

std::span<const fxdsp::ImpulseResponseAsset> getGeneratedIrAssets_${functionSuffix}();
std::string_view getGeneratedIrVariant_${functionSuffix}();
size_t getGeneratedIrMaxTapCount_${functionSuffix}();
`;
    const cppSource = `#include "${names.headerName}"

std::span<const fxdsp::ImpulseResponseAsset> getGeneratedIrAssets_${functionSuffix}()
{
    return {};
}

std::string_view getGeneratedIrVariant_${functionSuffix}()
{
    return "";
}

size_t getGeneratedIrMaxTapCount_${functionSuffix}()
{
    return 0;
}
`;

    return {
      ...names,
      manifest: {
        kind: "ir_library",
        effectName,
        variantName: "",
        variantLabel: "",
        maxTapCount: 0,
        assets: [],
      },
      headerSource,
      cppSource,
    };
  }

  const headerSource = `#pragma once

#include "source/dsp/ImpulseResponse.h"

#include <span>
#include <string_view>

std::span<const fxdsp::ImpulseResponseAsset> getGeneratedIrAssets_${functionSuffix}();
std::string_view getGeneratedIrVariant_${functionSuffix}();
size_t getGeneratedIrMaxTapCount_${functionSuffix}();
`;

  const lines = [];
  lines.push(`#include "${names.headerName}"`);
  lines.push("");
  lines.push("namespace");
  lines.push("{");
  for (const asset of library.entries) {
    const arrayName = `kIr_${functionSuffix}_${sanitizeIdentifier(asset.id)}`;
    lines.push(`constexpr float ${arrayName}[] = {`);
    for (let index = 0; index < asset.samples.length; index += 8) {
      const slice = Array.from(asset.samples.subarray(index, index + 8)).map((value) => floatLiteral(value));
      lines.push(`    ${slice.join(", ")},`);
    }
    lines.push("};");
    lines.push("");
  }

  lines.push(`constexpr fxdsp::ImpulseResponseAsset kAssets_${functionSuffix}[] = {`);
  for (const asset of library.entries) {
    const arrayName = `kIr_${functionSuffix}_${sanitizeIdentifier(asset.id)}`;
    lines.push(
      `    { "${asset.id}", "${asset.label}", "${normalizePath(asset.relativePath)}", std::span<const float>(${arrayName}, ${asset.tapCount}) },`,
    );
  }
  lines.push("};");
  lines.push("}");
  lines.push("");
  lines.push(`std::span<const fxdsp::ImpulseResponseAsset> getGeneratedIrAssets_${functionSuffix}()`);
  lines.push("{");
  lines.push(`    return std::span<const fxdsp::ImpulseResponseAsset>(kAssets_${functionSuffix}, ${library.entries.length});`);
  lines.push("}");
  lines.push("");
  lines.push(`std::string_view getGeneratedIrVariant_${functionSuffix}()`);
  lines.push("{");
  lines.push(`    return "${library.setLabel}";`);
  lines.push("}");
  lines.push("");
  lines.push(`size_t getGeneratedIrMaxTapCount_${functionSuffix}()`);
  lines.push("{");
  lines.push(`    return ${Math.max(0, ...library.entries.map((entry) => entry.tapCount))};`);
  lines.push("}");
  lines.push("");

  return {
    ...names,
    manifest: {
      kind: "ir_library",
      effectName,
      variantName: library.setName,
      variantLabel: library.setLabel,
      maxTapCount: Math.max(0, ...library.entries.map((entry) => entry.tapCount)),
      assets: library.entries.map((entry) => ({
        id: entry.id,
        label: entry.label,
        sourcePath: normalizePath(entry.relativePath),
        sampleCount: entry.tapCount,
      })),
    },
    headerSource,
    cppSource: lines.join("\n"),
  };
}

function writeIrLibrary(effectName, outputDir, options = {}) {
  fs.mkdirSync(outputDir, { recursive: true });
  const rendered = renderIrLibrary(effectName, options);
  fs.writeFileSync(path.join(outputDir, rendered.headerName), rendered.headerSource);
  fs.writeFileSync(path.join(outputDir, rendered.cppName), rendered.cppSource);
  fs.writeFileSync(path.join(outputDir, rendered.manifestName), `${JSON.stringify(rendered.manifest, null, 2)}\n`);
  return rendered;
}

function cleanupGeneratedIrFiles(outputDir) {
  if (!fs.existsSync(outputDir)) {
    return;
  }

  for (const entry of fs.readdirSync(outputDir)) {
    if (/^IrLibrary.*\.(h|json|cpp)$/.test(entry)) {
      fs.rmSync(path.join(outputDir, entry), { force: true });
    }
  }
}

function writeIrLibrariesForEffect(effectName, outputDir, options = {}) {
  fs.mkdirSync(outputDir, { recursive: true });
  cleanupGeneratedIrFiles(outputDir);

  const location = resolveEffectDirectory(effectName);
  const chainPath = location ? path.join(location.effectDir, "chain.json") : null;
  if (chainPath && fs.existsSync(chainPath)) {
    const chain = readJson(chainPath);
    const renderedUnits = [];

    const mainStub = renderIrLibrary(effectName, { suffix: "main" });
    fs.writeFileSync(path.join(outputDir, mainStub.headerName), mainStub.headerSource);
    fs.writeFileSync(path.join(outputDir, mainStub.manifestName), `${JSON.stringify(mainStub.manifest, null, 2)}\n`);
    renderedUnits.push(mainStub.cppSource);

    for (let stageIndex = 0; stageIndex < (chain.stages ?? []).length; stageIndex += 1) {
      const stage = chain.stages[stageIndex];
      const stageEffectName = stage.effectName ?? stage.name;
      const stageMetadata = loadEffectMetadata(stageEffectName);
      if (!stageMetadata.buildAssets?.irLibrary) {
        continue;
      }

      const stageSetName = stage.assetSelection?.irSet ?? options.setName;
      const rendered = renderIrLibrary(stageEffectName, { suffix: `stage${stageIndex}`, setName: stageSetName });
      fs.writeFileSync(path.join(outputDir, rendered.headerName), rendered.headerSource);
      fs.writeFileSync(path.join(outputDir, rendered.manifestName), `${JSON.stringify(rendered.manifest, null, 2)}\n`);
      renderedUnits.push(rendered.cppSource);
    }

    fs.writeFileSync(path.join(outputDir, "IrLibrary.cpp"), `${renderedUnits.join("\n\n")}\n`);
    return;
  }

  writeIrLibrary(effectName, outputDir, options);
}

module.exports = {
  addFilesToIrSet,
  buildOutputNames,
  canonicalizeSetName,
  deleteIrSet,
  defaultIrRootDir,
  defaultIrSetsDir,
  discoverIrCatalog,
  discoverIrSets,
  ensureIrDirectories,
  loadIrSet,
  normalizeSetFileSelection,
  resolveIrFileReference,
  renderIrLibrary,
  saveIrSet,
  resolveIrLibrarySelection,
  removeFilesFromIrSet,
  sanitizeIdentifier,
  setFilePath,
  targetSampleRate,
  writeIrLibrary,
  writeIrLibrariesForEffect,
};
