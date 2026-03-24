#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EFFECT="${1:-tape_delay}"
PATTERN="${PATTERN:-mixed}"
PRESET="${PRESET:-}"
TEST_ROOT="${TEST_ROOT:-$ROOT_DIR/test}"
TEST_CLEAN_DIR="${TEST_CLEAN_DIR:-$TEST_ROOT/clean}"
TEST_OUTPUT_DIR="${TEST_OUTPUT_DIR:-$TEST_ROOT/outputs}"
PRESET_SUFFIX=""
if [[ -n "$PRESET" ]]; then
  PRESET_SUFFIX="-$PRESET"
fi
INPUT_PATH="${INPUT_PATH:-$TEST_CLEAN_DIR/input-${PATTERN}.wav}"
OUTPUT_PATH="${OUTPUT_PATH:-$TEST_OUTPUT_DIR/${EFFECT}-${PATTERN}${PRESET_SUFFIX}.wav}"
HOST_BIN="$ROOT_DIR/build/host/$EFFECT/fxpatch-host"

mkdir -p "$TEST_CLEAN_DIR" "$TEST_OUTPUT_DIR"

node "$ROOT_DIR/tools/generate_demo_audio.js" "$INPUT_PATH" --pattern "$PATTERN"
make -C "$ROOT_DIR" host EFFECT="$EFFECT"

RUN_ARGS=(
  --input "$INPUT_PATH"
  --output "$OUTPUT_PATH"
)

if [[ -n "$PRESET" ]]; then
  RUN_ARGS+=(--preset "$PRESET")
fi

"$HOST_BIN" "${RUN_ARGS[@]}"

echo "Input:  $INPUT_PATH"
echo "Output: $OUTPUT_PATH"
