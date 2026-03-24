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

Develop
----------

Effects live under `effects/<effect-name>/`.

Current examples:

- `effects/auto_wah/`
- `effects/bitcrush/`
- `effects/chorus/`
- `effects/diode_overdrive/`
- `effects/diode_overdrive_circuit/`
- `effects/flanger/`
- `effects/jfet_overdrive/`
- `effects/passthrough/`
- `effects/smart_noise_gate/`
- `effects/tape_delay/`
- `effects/tape_delay_bitcrush/`
- `effects/tone_shaper/`
- `effects/tube_overdrive/`

The shared SDK entry point in `source/PatchImpl.cpp` only selects and instantiates the effect chosen by the build.

When implementing a new effect:

- Do not use heap allocation.
- Keep output in roughly `(-1.0f, 1.0f)` to avoid clipping.
- Treat `processAudio()` as hard real-time code.
- Prefer small hot-path state and use the working buffer only when the algorithm needs long sample storage.

Repo layout
----------

Source:

- `effects/` effect implementations
- `source/` shared C++ patch interface and selector
- `internal/` Endless ABI wrapper and linker script
- `tools/` host runner, demo generator, and QEMU support code
- `docs/` project notes

Effect metadata:

- `effects/<effect>/metadata.json` is the primary source of truth for host presets, parameter labels/defaults, stage actions, and working-buffer requirements
- legacy `compose.json` and `HostSupport.cpp` files are still understood as fallback inputs for older effects, but new work should use `metadata.json`

JS tool split:

- `tools/effect_metadata.js` loads effect metadata for any UI or automation layer
- `tools/host_chain_core.js` is the view-free host-chain model/service layer
- `tools/generated_chain_core.js` is the view-free generated-chain model/codegen layer
- `tools/host_chain_console.js` is one console UI on top of those modules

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

`generate <effect-name> [--force]` uses the current stage order and current effective parameter values as the starting point for a generated composite effect. It then asks for working-buffer allocation, knob routing, and footswitch routing, and writes a normal generated effect under `effects/<effect-name>/`.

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

The generator writes:

- `effects/<generated-effect>/Effect.cpp` chain wrapper
- `effects/<generated-effect>/Stage*.cpp` per-stage wrappers with working-buffer offsets
- `effects/<generated-effect>/metadata.json` generated metadata
- `effects/<generated-effect>/chain.json` the saved routing/allocation config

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
