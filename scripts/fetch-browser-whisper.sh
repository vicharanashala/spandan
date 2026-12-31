#!/usr/bin/env bash
# Downloads the files for browser transcription (frontend/src/services/browserTranscriber.js) into a
# folder that nginx serves at /spandan/models/ (see SERVER_OPS_HANDOFF.md):
#   transformers-4.3.2/     transformers.js + its ONNX runtime (WebGPU build), from the npm registry
#   whisper-base-27a07b4/   Whisper base (onnx-community/whisper-base, fp16) at a pinned revision
# Every file is checked against a pinned SHA-256 before it is put where nginx serves it (HTTPS only).
# Safe to re-run: files already in place are kept.
# The folder is NOT in git (~170 MB) and not in dist/ (the build empties dist/).
#
# Usage: scripts/fetch-browser-whisper.sh [target-dir]   (default: <repo>/models)
set -euo pipefail

TARGET="${1:-$(cd "$(dirname "$0")/.." && pwd)/models}"
RUNTIME_DIR="$TARGET/transformers-4.3.2"
MODEL_DIR="$TARGET/whisper-base-27a07b4"
HF_REV=27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c
HF_BASE="https://huggingface.co/onnx-community/whisper-base/resolve/$HF_REV"
TRANSFORMERS_TGZ="https://registry.npmjs.org/@huggingface/transformers/-/transformers-4.3.2.tgz"
ORT_TGZ="https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.0-dev.20260914-8d85527a0.tgz"

# file (relative to TARGET)  sha256
CHECKSUMS="
transformers-4.3.2/transformers.min.js 8b5a3171f8876bab2b1820a7d65eb87628e3d30bb5ea85b9dd398e76eb34decb
transformers-4.3.2/ort-wasm-simd-threaded.asyncify.mjs 0966b6105cd936744498aa60df7a22cbd47af3374dbc64a9ab561c08a71e3611
transformers-4.3.2/ort-wasm-simd-threaded.asyncify.wasm 49871f5a4409519797e127440868a6d1923339d9185907f301a5b2a1d90af082
whisper-base-27a07b4/added_tokens.json 9715fd2243b6f06a5858b5e32950d2853f73dd5bc201aafcf76f5082a2d8acd1
whisper-base-27a07b4/config.json f4d0608f7d918166da7edb3e188de5ef1bfe70d9802e785d271fd88111e9cf4b
whisper-base-27a07b4/generation_config.json 61070cf8de25b1e9256e8e102ded49d8d24a8369ed36ef84fdf21549e68125a0
whisper-base-27a07b4/normalizer.json bf1c507dc8724ca9cf9903640dacfb69dae2f00edee4f21ceba106a7392f26dd
whisper-base-27a07b4/preprocessor_config.json a6a76d28c93edb273669eb9e0b0636a2bddbb1272c3261e47b7ca6dfdbac1b8d
whisper-base-27a07b4/special_tokens_map.json e67ae3a0aaa99abcd9f187138e12db1f65c16a14761c50ef10eef2c174a7a691
whisper-base-27a07b4/tokenizer_config.json 2e036e4dbacfdeb7242c7d4ec4149f4a16e86026048f94d1637e3a8ee9c6a573
whisper-base-27a07b4/tokenizer.json 27fc476bfe7f17299480be2273fc0608e4d5a99aba2ab5dec5374b4482d1a566
whisper-base-27a07b4/vocab.json 50d6a919f0a0601d56a04eb583c780d18553aa388254ba3158eb6a00f13e2c1a
whisper-base-27a07b4/merges.txt 2df2990a395e35e8dfbc7511e08c12d56018d8d04691e0133e5d63b21e154dc6
whisper-base-27a07b4/onnx/encoder_model_fp16.onnx ffba51b20185377c1b89362b1128148d0132de936a32b200af973da2a11a5369
whisper-base-27a07b4/onnx/decoder_model_merged_fp16.onnx 2078fb08b753e3a74120e6a52446eef1b98f6152d1da43658731367a93fd71a4
"

sha256() { if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

ok() { [ -f "$TARGET/$1" ] && [ "$(sha256 "$TARGET/$1")" = "$2" ]; }

all_ok() {
  local missing=0
  while read -r f sum; do [ -z "$f" ] && continue; ok "$f" "$sum" || missing=1; done <<< "$CHECKSUMS"
  return $missing
}

# Downloads go to a staging folder NEXT TO the target (not served by nginx) and are moved into the
# served folder only after their checksum matches, so a bad or partial file is never served.
STAGE="${TARGET%/}.partial"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" "$STAGE"' EXIT
mkdir -p "$RUNTIME_DIR" "$MODEL_DIR/onnx" "$STAGE"

sum_of() { while read -r f sum; do if [ "$f" = "$1" ]; then echo "$sum"; fi; done <<< "$CHECKSUMS"; }

# install <relative path> <downloaded file>: verify, then move into place
install_file() {
  local want; want="$(sum_of "$1")"
  if [ "$(sha256 "$2")" != "$want" ]; then
    echo "Checksum mismatch for $1; not installed" >&2
    exit 1
  fi
  mkdir -p "$STAGE/$(dirname "$1")"
  mv "$2" "$STAGE/$1"
  mv "$STAGE/$1" "$TARGET/$1"   # same filesystem: an atomic rename
}

need() { ! ok "$1" "$(sum_of "$1")"; }

# Runtime: three files out of two npm tarballs
if need transformers-4.3.2/transformers.min.js; then
  echo "Downloading transformers.js 4.3.2"
  curl -fsSL --proto '=https' "$TRANSFORMERS_TGZ" -o "$TMP/t.tgz"
  tar -xzf "$TMP/t.tgz" -C "$TMP" package/dist/transformers.min.js
  install_file transformers-4.3.2/transformers.min.js "$TMP/package/dist/transformers.min.js"
fi
if need transformers-4.3.2/ort-wasm-simd-threaded.asyncify.wasm || need transformers-4.3.2/ort-wasm-simd-threaded.asyncify.mjs; then
  echo "Downloading the ONNX runtime"
  curl -fsSL --proto '=https' "$ORT_TGZ" -o "$TMP/o.tgz"
  tar -xzf "$TMP/o.tgz" -C "$TMP" package/dist/ort-wasm-simd-threaded.asyncify.mjs package/dist/ort-wasm-simd-threaded.asyncify.wasm
  install_file transformers-4.3.2/ort-wasm-simd-threaded.asyncify.mjs "$TMP/package/dist/ort-wasm-simd-threaded.asyncify.mjs"
  install_file transformers-4.3.2/ort-wasm-simd-threaded.asyncify.wasm "$TMP/package/dist/ort-wasm-simd-threaded.asyncify.wasm"
fi

# Model files
while read -r f sum; do
  case "$f" in whisper-base-27a07b4/*) ;; *) continue ;; esac
  ok "$f" "$sum" && continue
  echo "Downloading ${f#whisper-base-27a07b4/}"
  curl -fsSL --proto '=https' "$HF_BASE/${f#whisper-base-27a07b4/}" -o "$TMP/download"
  install_file "$f" "$TMP/download"
done <<< "$CHECKSUMS"

if all_ok; then
  echo "Browser transcription files ready in $TARGET ($(du -sh "$TARGET" | cut -f1))"
else
  echo "Missing or changed files:" >&2
  while read -r f sum; do [ -z "$f" ] && continue; ok "$f" "$sum" || echo "  $f" >&2; done <<< "$CHECKSUMS"
  exit 1
fi
