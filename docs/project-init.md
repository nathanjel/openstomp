# FxPatch SDK Project Init

This note captures how the SDK is structured, what the Endless pedal expects, and what should happen next before implementing a first custom effect.

## Target platform

Polyend positions Endless as a pedal for creating or loading a single effect at a time, either through the Playground system or through custom C++ code. The product page also exposes the key hardware constraints that matter to DSP work:

- Stereo 48 kHz / 24-bit audio.
- One effect active at a time.
- 720 MHz ARM Cortex-M7 DSP core.
- Drag-and-drop USB patch loading.
- TRS expression pedal input.

Those points line up with the SDK constants and ABI in this repo and should be treated as the external runtime contract while designing effects.

## Repo map

- `source/Patch.h`
  Defines the C++ interface implemented by a custom effect. This is the main authoring surface.
- `source/PatchImpl.cpp`
  Shared selector that instantiates the effect chosen by the build.
- `source/SelectedEffect.h`
  Shared declaration of the selected effect factory used by the shared selector and all effect implementations.
- `effects/<effect-name>/Effect.cpp`
  Holds one concrete effect implementation.
- `internal/PatchCppWrapper.cpp`
  Adapts the C++ `Patch` singleton to the C ABI expected by the Endless firmware.
- `internal/PatchABI.h`
  Defines the binary header and function pointer table embedded at the front of the generated patch image.
- `internal/patch_main.c`
  Publishes the `PatchHeader`, validates ABI version, runs C++ global constructors once, and forwards init into the C++ patch.
- `internal/patch_imx.ld`
  Places the patch at a fixed RAM address and exports absolute function addresses with the Thumb bit set.
- `Makefile`
  Cross-compiles the patch for Cortex-M7 and exports a raw `.endl` file.

## Runtime model

The host loads a raw binary image that starts with `PatchHeader`. That header contains function pointers for all patch callbacks and size metadata for the image and BSS region.

At runtime, the flow is:

1. Firmware reads the patch header.
2. Firmware calls `patch_init`.
3. `patch_init` validates `PATCH_ABI_VERSION`, runs C++ static constructors once, and calls `Patch::init()`.
4. Firmware can provide an external working buffer through `setWorkingBuffer(...)`.
5. Audio processing happens through repeated `processAudio(left, right)` calls on the audio thread.
6. Parameter changes and footswitch actions are delivered through `setParamValue(...)` and `handleAction(...)`.

The C++ side is intentionally minimal. `Patch::getInstance()` returns a singleton patch object, so any effect state should live as fixed-size members on that object or in the supplied working buffer.

## Practical DSP constraints

From the SDK and current wrapper code:

- `Patch::kSampleRate` is fixed at `48000`.
- `Patch::kWorkingBufferSize` is `2400000` floats.
- The working buffer is documented as external memory with higher access latency than CPU-local memory.
- Parameter updates happen on the audio thread, so the current model assumes lock-free state changes.
- Heap allocation is explicitly discouraged.
- Output should remain inside roughly `(-1.0f, 1.0f)` to avoid clipping.

Implications for custom effects:

- Keep hot-path state small and cache-friendly.
- Use the external working buffer only for data that truly needs the capacity, such as delay lines, loop buffers, or granular windows.
- Avoid allocations, exceptions, RTTI, and any blocking operations.
- Treat every branch and memory access in `processAudio()` as real-time code.

## Current example

The repo currently includes:

- `bitcrush`
  One active parameter on index `0`, with a simple bitcrusher algorithm.
- `passthrough`
  Minimal no-op patch that is useful as a baseline deployment and signal-path check.
- `tape_delay`
  Delay with tap tempo, feedback, write-head saturation, mix control, and host/QEMU test coverage.
- `tape_delay_bitcrush`
  Tape delay followed by a bitcrusher stage, used to validate sequenced effect composition inside one patch.

What it does not yet demonstrate:

- Using all three Endless parameters.
- Naming parameters or units in the UI.
- Expression-pedal-driven behavior.
- Multi-state effect logic.
- Working-buffer-backed time-domain effects such as delay, looper, chorus, or granular processing.

## Build and deployment status

Build one effect:

```sh
make EFFECT=bitcrush TOOLCHAIN=arm-none-eabi-
```

Build more than one effect:

```sh
make EFFECTS="bitcrush passthrough" TOOLCHAIN=arm-none-eabi-
```

The repo assumes a complete GNU Arm Embedded toolchain. In the current workspace, device builds, host builds, and QEMU benchmarks are all working.

The generated artifact extension is `.endl`. Device builds now land under `build/device/<effect>/`.

## Risks and gaps discovered during init

- `README.md` previously said the output artifact was `.bin`, but the Makefile produces `.endl`.
- `.vscode/tasks.json` previously deleted and copied `build/*.bin`, so the provided deploy task would not deploy the generated file.
- `internal/PatchABI.h` says `image_size` is the size of the file starting at the header, but `internal/patch_imx.ld` calculates `patch_image_size` from `__patch_start`, which excludes the header. This mismatch should be verified against the device loader before relying on the field.
- `internal/PatchCppWrapper.cpp` leaves parameter names and units empty, so custom effects currently have no UI labels unless that layer is extended.
- `patch_agent_get_param_unit(...)` writes `out[0]` without checking `bufferSize > 0`, unlike `patch_agent_get_param_name(...)`.

## Recommended next development step

Before building a real effect, decide on a first algorithm with a simple control model. Good candidates for the first custom effect in this SDK are:

- Delay or echo.
- Chorus or flanger.
- Filter plus drive.
- Freeze / hold / micro-looper.

Whichever effect is chosen, the next implementation pass should do this:

1. Replace the bitcrusher example with a named patch implementation.
2. Define all three knob parameters up front, including ranges and musical defaults.
3. Decide whether the left footswitch toggles bypass, freeze, tap, or mode-switch behavior.
4. Use the external working buffer only if the algorithm needs long-lived sample memory.
5. Add parameter labels and units in the wrapper or extend the C++ interface so the patch UI is meaningful on device.

## Suggested questions for the next step

- Which effect family should be implemented first?
- Should the footswitch act as bypass, freeze/hold, tap tempo, or mode toggle?
- Do you want expression pedal support in the first version?
- Do you want me to keep the SDK surface minimal, or extend it now so parameter names and units are first-class in `Patch.h`?
