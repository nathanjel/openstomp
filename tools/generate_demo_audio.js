#!/usr/bin/env node

const fs = require("fs");
const path = require("path");

const sampleRate = 48_000;
const bpm = 120;
const beatsPerBar = 4;
const bars = 8;
const secondsPerBeat = 60 / bpm;
const totalSeconds = bars * beatsPerBar * secondsPerBeat;
const frameCount = Math.floor(totalSeconds * sampleRate);

function parseOptions(argv) {
  const defaultOutputPath = path.join("test", "clean", "input-mixed.wav");
  const options = {
    outputPath: defaultOutputPath,
    pattern: "mixed",
  };

  for (let index = 2; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--pattern" && index + 1 < argv.length) {
      options.pattern = argv[++index];
    } else if (!argument.startsWith("--") && options.outputPath === defaultOutputPath) {
      options.outputPath = argument;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }

  return options;
}

function createBuffer() {
  return new Float32Array(frameCount * 2);
}

function clamp(value) {
  return Math.max(-0.98, Math.min(0.98, value));
}

function midiToHz(note) {
  return 440 * Math.pow(2, (note - 69) / 12);
}

function addStereo(samples, frameIndex, left, right) {
  if (frameIndex < 0 || frameIndex >= frameCount) {
    return;
  }
  const offset = frameIndex * 2;
  samples[offset] += left;
  samples[offset + 1] += right;
}

function renderKick(samples, startBeat, amplitude = 0.85) {
  const startFrame = Math.floor(startBeat * secondsPerBeat * sampleRate);
  const lengthFrames = Math.floor(0.45 * sampleRate);
  for (let i = 0; i < lengthFrames; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.exp(-t * 11);
    const freq = 110 * Math.exp(-t * 14) + 42;
    const sample = Math.sin(2 * Math.PI * freq * t) * envelope * amplitude;
    addStereo(samples, startFrame + i, sample, sample);
  }
}

function renderSnare(samples, startBeat, amplitude = 0.35) {
  const startFrame = Math.floor(startBeat * secondsPerBeat * sampleRate);
  const lengthFrames = Math.floor(0.22 * sampleRate);
  for (let i = 0; i < lengthFrames; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.exp(-t * 18);
    const noise = (Math.random() * 2 - 1) * envelope * amplitude;
    const body = Math.sin(2 * Math.PI * 180 * t) * Math.exp(-t * 14) * 0.15;
    addStereo(samples, startFrame + i, noise + body, noise + body);
  }
}

function renderHat(samples, startBeat, amplitude = 0.12) {
  const startFrame = Math.floor(startBeat * secondsPerBeat * sampleRate);
  const lengthFrames = Math.floor(0.08 * sampleRate);
  let previousNoise = 0;
  for (let i = 0; i < lengthFrames; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.exp(-t * 65);
    const noise = Math.random() * 2 - 1;
    const highPassed = noise - previousNoise * 0.92;
    previousNoise = noise;
    const sample = highPassed * envelope * amplitude;
    addStereo(samples, startFrame + i, sample, sample);
  }
}

function renderBass(samples, startBeat, note, beatLength = 1, amplitude = 0.22) {
  const startFrame = Math.floor(startBeat * secondsPerBeat * sampleRate);
  const lengthFrames = Math.floor(beatLength * secondsPerBeat * sampleRate);
  const frequency = midiToHz(note);
  for (let i = 0; i < lengthFrames; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.exp(-t * 3.2);
    const fundamental = Math.sin(2 * Math.PI * frequency * t);
    const overtone = Math.sin(2 * Math.PI * frequency * 2 * t) * 0.28;
    const sample = (fundamental + overtone) * envelope * amplitude;
    addStereo(samples, startFrame + i, sample * 0.95, sample * 0.75);
  }
}

function renderLead(samples, startBeat, note, beatLength = 0.5, amplitude = 0.16, pan = 0) {
  const startFrame = Math.floor(startBeat * secondsPerBeat * sampleRate);
  const lengthFrames = Math.floor(beatLength * secondsPerBeat * sampleRate);
  const frequency = midiToHz(note);
  const leftPan = 0.5 - pan * 0.5;
  const rightPan = 0.5 + pan * 0.5;
  for (let i = 0; i < lengthFrames; i += 1) {
    const t = i / sampleRate;
    const envelope = Math.exp(-t * 6.5);
    const vibrato = Math.sin(2 * Math.PI * 5.2 * t) * 0.003;
    const phase = 2 * Math.PI * (frequency * (1 + vibrato)) * t;
    const sawish = Math.sin(phase) + 0.35 * Math.sin(phase * 2) + 0.18 * Math.sin(phase * 3);
    const sample = sawish * envelope * amplitude;
    addStereo(samples, startFrame + i, sample * leftPan, sample * rightPan);
  }
}

function addPad(samples, leftGain = 0.8, rightGain = 1.1) {
  for (let i = 0; i < frameCount; i += 1) {
    const t = i / sampleRate;
    const leftIndex = i * 2;
    const rightIndex = leftIndex + 1;
    const pad = Math.sin(2 * Math.PI * 220 * t) * 0.02 + Math.sin(2 * Math.PI * 330 * t) * 0.01;
    samples[leftIndex] = clamp(samples[leftIndex] + pad * leftGain);
    samples[rightIndex] = clamp(samples[rightIndex] + pad * rightGain);
  }
}

function renderBeatPattern(samples) {
  for (let bar = 0; bar < bars; bar += 1) {
    const barBeat = bar * beatsPerBar;

    renderKick(samples, barBeat + 0);
    renderKick(samples, barBeat + 1);
    renderKick(samples, barBeat + 2);
    renderKick(samples, barBeat + 3);
    renderSnare(samples, barBeat + 1);
    renderSnare(samples, barBeat + 3);

    for (let step = 0; step < 8; step += 1) {
      renderHat(samples, barBeat + step * 0.5, step % 2 === 0 ? 0.11 : 0.08);
    }
  }
}

function renderNotePattern(samples) {
  const bassPattern = [36, 36, 43, 38, 41, 43, 36, 31];
  for (let step = 0; step < bassPattern.length; step += 1) {
    renderBass(samples, step * 2, bassPattern[step], 1.5, 0.24);
  }

  const leadPattern = [67, 71, 74, 76, 74, 71, 67, 62];
  for (let step = 0; step < bars * 4; step += 1) {
    const note = leadPattern[step % leadPattern.length];
    const pan = Math.sin((step / leadPattern.length) * Math.PI * 2) * 0.55;
    renderLead(samples, step * 0.5, note, 0.45, 0.15, pan);
  }

  addPad(samples);
}

function renderMixedPattern(samples) {
  renderBeatPattern(samples);
  renderNotePattern(samples);
}

function writeFloatWav(filePath, audio) {
  const byteRate = sampleRate * 2 * 4;
  const blockAlign = 2 * 4;
  const dataSize = audio.length * 4;
  const buffer = Buffer.alloc(44 + dataSize);

  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write("WAVE", 8);
  buffer.write("fmt ", 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(3, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(byteRate, 28);
  buffer.writeUInt16LE(blockAlign, 32);
  buffer.writeUInt16LE(32, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(dataSize, 40);

  for (let i = 0; i < audio.length; i += 1) {
    buffer.writeFloatLE(audio[i], 44 + i * 4);
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
}

function renderPattern(pattern) {
  const samples = createBuffer();

  switch (pattern) {
    case "mixed":
      renderMixedPattern(samples);
      break;
    case "notes":
      renderNotePattern(samples);
      break;
    case "beats":
      renderBeatPattern(samples);
      break;
    default:
      throw new Error(`Unknown pattern: ${pattern}`);
  }

  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = clamp(samples[index]);
  }

  return samples;
}

const options = parseOptions(process.argv);
const samples = renderPattern(options.pattern);
writeFloatWav(options.outputPath, samples);
console.log(`Wrote ${options.outputPath} using pattern ${options.pattern}`);
