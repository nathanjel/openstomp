IR Sets
=======

IR sets are named collections of impulse response files stored under `user/ir/sets/`. They exist so one effect or one generated chain stage can embed a specific subset of IR files without creating separate effect source directories.

Why this exists
----------

- uploaded IR WAVs belong in `user/ir/`
- build-time selection should be explicit and reusable
- generated chains may need different IR selections for different `ir_convolver` stages
- the selection model needs to be shared by console tooling and any future GUI

Model layer
----------

The view-free implementation lives in [tools/ir_library_core.js](/home/nathan/workspaces/nth/music/FxPatchSDK/tools/ir_library_core.js).

It provides:

- discovery of uploaded IR files
- discovery of named sets
- set creation and overwrite-safe save
- add/remove/delete operations
- validation against the current `user/ir/` catalog
- generated IR asset emission for standalone effects and generated chains

JSON shape
----------

Each set file is a JSON object:

```json
{
  "label": "Mesa Mixes",
  "description": "A small live-friendly mix selection.",
  "files": [
    {
      "path": "Pack Name/48k/Mixes/Mix 01.wav",
      "id": "mesa_mix_01_1",
      "label": "Mix 01"
    }
  ]
}
```

The `path` is relative to `user/ir/`.

Recommended usage
----------

List discovered IR files:

```sh
make list-ir
```

List named sets:

```sh
make list-ir-sets
```

Create a set:

```sh
node tools/create_ir_set.js mesa_mixes "Pack/48k/Mixes/Mix 01.wav" "Pack/48k/Mixes/Mix 02.wav"
```

Use the set in a standalone IR effect build:

```sh
make host EFFECT=ir_convolver IR_SET=mesa_mixes
make EFFECT=ir_convolver IR_SET=mesa_mixes TOOLCHAIN=arm-none-eabi-
```

Use different sets for different generated-chain stages:

```sh
node tools/generate_chain_effect.js \
  --force \
  --name dual_ir \
  --stages ir_convolver,ir_convolver \
  --buffer ir_convolver=1024 \
  --buffer "ir_convolver#2=1024" \
  --stage-ir-set ir_convolver=mesa_mixes \
  --stage-ir-set "ir_convolver#2=mesa_alt"
```

Console support
----------

The console app exposes IR set management commands without requiring manual JSON editing:

- `ir-files`
- `ir-sets`
- `ir-set show <name>`
- `ir-set create <name> [file ...]`
- `ir-set add <name> [file ...]`
- `ir-set remove <name> [file ...]`
- `ir-set delete <name>`
