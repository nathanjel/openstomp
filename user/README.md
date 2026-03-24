User Asset Area
================

This folder is for local, user-supplied assets that should not be mixed into the project source tree.

Layout
----------

- `user/test-inputs/` local source audio used for host rendering and console experiments
- `user/ir/` uploaded impulse response WAV files
- `user/ir/sets/` named IR set definitions used by the IR build pipeline

Git behavior
----------

- raw IR uploads under `user/ir/` are ignored by default
- local test-input audio under `user/test-inputs/` is ignored by default
- `.gitkeep` placeholders are kept so the folder structure exists in a fresh clone
- `user/ir/sets/*.json` is not ignored, so named set definitions can be committed if you want to share them

Recommended workflow
----------

List available IR files:

```sh
make list-ir
```

Create a named set without editing JSON by hand:

```sh
node tools/create_ir_set.js my_cab_set "relative/path/to/file.wav" "relative/path/to/another.wav"
```

Or use the console app:

```sh
node tools/host_chain_console.js
```

Then:

```text
ir-files
ir-set create my_cab_set
ir-sets
ir-set show my_cab_set
```
