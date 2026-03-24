FxPatch SDK (BETA)
============

This SDK is for implementing custom effects for the [Polyend Endless](https://polyend.com/endless/) pedal in C++.

Setup
----------

Required tools:

- GNU Arm Embedded Toolchain for device builds
- `node` for demo audio generation
- `g++` for the native host runner
- `qemu-system-arm` for the Cortex-M7 benchmark targets

Initialize the upstream SDK submodule before building:

```sh
git submodule update --init --recursive
```

Develop
----------

Local effects live under grouped folders:

- `effects/handmade/<effect-name>/` for hand-written standalone effects
- `effects/generated/<effect-name>/` for generated composite effects

Current examples:

- `effects/handmade/auto_wah/`
- `effects/handmade/bitcrush/`
- `effects/handmade/chorus/`
- `effects/handmade/diode_overdrive/`
- `effects/handmade/diode_overdrive_circuit/`
- `effects/handmade/flanger/`
- `effects/handmade/fir_filter_demo/`
- `effects/handmade/iir_filter_demo/`
- `effects/handmade/jfet_overdrive/`
- `effects/handmade/passthrough/`
- `effects/handmade/smart_noise_gate/`
- `effects/handmade/tape_delay/`
- `effects/handmade/tone_shaper/`
- `effects/handmade/tube_overdrive/`
- `effects/generated/tape_delay_bitcrush/`

The shared SDK entry point in `source/PatchImpl.cpp` only selects and instantiates the effect chosen by the build.

When implementing a new effect:

- Do not use heap allocation.
- Keep output in roughly `(-1.0f, 1.0f)` to avoid clipping.
- Treat `processAudio()` as hard real-time code.
- Prefer small hot-path state and use the working buffer only when the algorithm needs long sample storage.

Repo layout
----------

Source:

- `vendor/polyend-sdk/` upstream Polyend SDK as a git submodule
- `effects/` project-owned effects, split into `handmade/` and `generated/`
- `source/` local patch selector, DSP helpers, and the `Patch.h` wrapper around the upstream SDK
- `tools/` host runner, demo generator, and QEMU support code
- `docs/` project notes

Effect metadata:

- `effects/handmade/<effect>/metadata.json` is the single editable metadata source for standalone effects
- generated effects keep `chain.json` plus derived sources; their `metadata.json` is emitted by the generator and should not be hand-edited

JS tool split:

- `tools/effect_metadata.js` loads effect metadata for any UI or automation layer
- `tools/host_chain_core.js` is the view-free host-chain model/service layer
- `tools/generated_chain_core.js` is the view-free generated-chain model/codegen layer
- `tools/host_chain_console.js` is one console UI on top of those modules

DSP helpers:

- `source/dsp/EffectDsp.h` is the umbrella compatibility header for the shared `fxdsp` helpers
- narrower headers are available for new code:
  - `source/dsp/Utils.h`
  - `source/dsp/BasicFilters.h`
  - `source/dsp/Modulation.h`
  - `source/dsp/Fir.h`
  - `source/dsp/Iir.h`
  - `source/dsp/EffectBase.h`
- FIR support now includes:
  - `fxdsp::FirFilter<Taps>`
  - `fxdsp::makeFirLowpass<Taps>()`
  - `fxdsp::makeFirHighpass<Taps>()`
  - `fxdsp::makeFirBandpass<Taps>()`
- IIR support now includes:
  - `fxdsp::Biquad`
  - `fxdsp::makeLowpassBiquad()`
  - `fxdsp::makeHighpassBiquad()`
  - `fxdsp::makeBandpassBiquad()`
- Example effects:
  - `effects/handmade/fir_filter_demo/`
  - `effects/handmade/iir_filter_demo/`

For now, existing effects can keep including `source/dsp/EffectDsp.h`. New effects should prefer the narrower headers they actually use.

Generated artifacts:

- `build/device/<effect>/` `.elf` and `.endl` device builds
- `build/host/<effect>/` native Linux host runner
- `build/generated/<effect>/HostSupport.cpp` build-generated host metadata wrapper
- `build/qemu/bench/<effect>/` Cortex-M7 benchmark image
- `build/qemu/smoke/` minimal QEMU board smoke test

Test audio:

- `test/clean/` generated dry reference WAV files
- `test/outputs/` processed WAV renders
- `test/inputs/user/` user-provided source material

Build
----------

Build one device patch:

```sh
make EFFECT=bitcrush TOOLCHAIN=arm-none-eabi-
```

Build several effects:

```sh
make EFFECTS="bitcrush passthrough" TOOLCHAIN=arm-none-eabi-
```

List available effects:

```sh
make list-effects
```

Host test workflow
----------

Build a native host runner:

```sh
make host EFFECT=tape_delay
```

List host presets:

```sh
./build/host/tape_delay/fxpatch-host --list-presets
```

Render one demo pattern:

```sh
make demo EFFECT=tape_delay
```

Render a specific pattern and preset:

```sh
make demo EFFECT=tape_delay PATTERN=notes PRESET=washed
```

Render all built-in patterns:

```sh
make demos EFFECT=tape_delay PRESET=washed
```

Print host-side timing while rendering:

```sh
./build/host/tape_delay/fxpatch-host \
  --preset washed \
  --timing \
  --input test/clean/input-mixed.wav \
  --output test/outputs/tape_delay-mixed-washed-timing.wav
```

Build all standalone host runners:

```sh
make host-all
```

Runtime chain console
----------

Run the dependency-free Node console app:

```sh
node tools/host_chain_console.js
```

It keeps effects as separate host binaries and renders a chain by running them one after another, so you can:

- choose one input file
- add stages in any order
- move stages around without recompiling a combined patch
- set presets, tap tempo, and per-stage parameter overrides
- turn the current runtime chain into a generated device effect
- render a final WAV output

Useful commands:

```text
files
effects
add auto_wah funk
add diode_overdrive_circuit bite
move 2 1
param 1 amount 0.9
input test/inputs/user/example.mp3
render test/outputs/example-runtime-chain.wav
generate my_chain_effect
```

The console also supports `save <file.json>` and `load <file.json>` so you can keep reusable test chain setups.

The console is intentionally only a UI shell. If you want to build another frontend later, reuse `tools/host_chain_core.js` and `tools/generated_chain_core.js` instead of scraping console behavior.

`generate <effect-name> [--force]` uses the current stage order and current effective parameter values as the starting point for a generated composite effect. It then asks for working-buffer allocation, multi-route knob routing, transformed knob macros, and footswitch routing, and writes the generated effect under `effects/generated/<effect-name>/`.

Repeated stages are supported. The first instance keeps the base stage name, and later instances use `#2`, `#3`, and so on for routing and action targets.

Generate chained effects
----------

Run the interactive chain generator:

```sh
node tools/generate_chain_effect.js
```

Or generate a chain non-interactively:

```sh
node tools/generate_chain_effect.js \
  --force \
  --name tape_delay_bitcrush \
  --stages tape_delay,bitcrush \
  --buffer tape_delay=144008 \
  --buffer bitcrush=0 \
  --knob left=tape_delay.feedback \
  --knob mid=tape_delay.saturation \
  --knob right=bitcrush.amount \
  --fixed tape_delay.mix=0.38 \
  --action press=tape_delay.tap_tempo \
  --action hold=toggle:bitcrush
```

For repeated stages, use the numbered stage key when routing later instances:

```sh
node tools/generate_chain_effect.js \
  --force \
  --name dual_tone_drive \
  --stages tone_shaper,diode_overdrive,tone_shaper \
  --knob left=tone_shaper.tone \
  --knob mid=diode_overdrive.drive \
  --knob right="tone_shaper#2.body" \
  --action hold="toggle:tone_shaper#2"
```

For multi-target knob macros with per-route transforms:

```sh
node tools/generate_chain_effect.js \
  --force \
  --name drive_macro \
  --stages diode_overdrive,tone_shaper \
  --knob-route left="diode_overdrive.drive|pow_base:2" \
  --knob-route left="tone_shaper.tone|mul:0.75" \
  --knob-default left=0.6 \
  --knob mid=diode_overdrive.tone \
  --knob-default mid=0.45 \
  --knob-route right="tone_shaper.level|add:-0.1" \
  --knob-default right=0.5 \
  --action-route press="toggle:tone_shaper" \
  --fixed diode_overdrive.level=0.8 \
  --fixed tone_shaper.body=0.55
```

The generator writes:

- `effects/generated/<generated-effect>/Effect.cpp` generated chain wrapper
- `effects/generated/<generated-effect>/Effect.h` generated chain header
- `effects/generated/<generated-effect>/metadata.json` generated metadata
- `effects/generated/<generated-effect>/chain.json` the saved routing/allocation config

One hardware control can fan out to multiple stage parameters. Each route can apply one transform before the target parameter is set:

- `mul`: `x * a`
- `add`: `x + a`
- `pow_base`: `pow(x, a)`
- `pow_input`: `pow(a, x)`

Host support for both hand-written and generated effects is compiled from `metadata.json` into `build/generated/<effect>/HostSupport.cpp` during host and QEMU builds.

QEMU workflow
----------

Run the minimal Cortex-M7 board smoke test:

```sh
make qemu-smoke
```

Run the Cortex-M7 benchmark for the selected effect:

```sh
make qemu-bench EFFECT=tape_delay
```

The QEMU benchmark is useful as a deterministic regression metric for relative complexity across effects. It is not a cycle-accurate model of Endless hardware.

Deploy to device
----------

Connect Endless over USB and copy the generated `.endl` file from `build/device/<effect>/` onto the mounted Endless drive.

Host runner input formats
----------

The native host runner accepts:

- float32 WAV
- PCM16 WAV
- MP3 via `libmpg123`

Inputs are normalized to the patch runtime format before processing:

- mono is duplicated to stereo
- non-48 kHz sources are resampled to 48 kHz

License
----------

This project is licensed under the MIT License. See `LICENSE.TXT`.
