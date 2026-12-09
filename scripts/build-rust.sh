#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

plat="${1:-}"
if [ -z "$plat" ]; then
  case "$(uname -s)-$(uname -m)" in
    Linux-x86_64) plat=linux-x64 ;;
    Linux-aarch64 | Linux-arm64) plat=linux-arm64 ;;
    Darwin-x86_64) plat=darwin-x64 ;;
    Darwin-arm64) plat=darwin-arm64 ;;
    MINGW*-x86_64 | MSYS*-x86_64 | CYGWIN*-x86_64) plat=windows-x64 ;;
    *) echo "plataforma não suportada: $(uname -s)-$(uname -m)" >&2; exit 1 ;;
  esac
fi

case "$plat" in
  linux-x64) target=x86_64-unknown-linux-gnu ;;
  linux-arm64) target=aarch64-unknown-linux-gnu ;;
  darwin-x64) target=x86_64-apple-darwin ;;
  darwin-arm64) target=aarch64-apple-darwin ;;
  windows-x64) target=x86_64-pc-windows-msvc ;;
  *) echo "plataforma desconhecida: $plat" >&2; exit 1 ;;
esac

ext=""
[ "$plat" = windows-x64 ] && ext=".exe"

plugins=()
for dir in */; do
  dir="${dir%/}"
  if [ -f "$dir/maestria-plugin.json" ] && [ -f "$dir/Cargo.toml" ]; then
    plugins+=("$dir")
  fi
done

if [ "${#plugins[@]}" -eq 0 ]; then
  echo "nenhum plugin em Rust encontrado" >&2
  exit 1
fi

args=()
for dir in "${plugins[@]}"; do
  args+=(-p "$dir")
done

if command -v rustup >/dev/null 2>&1; then
  rustup target add "$target"
fi

cargo build --release --target "$target" "${args[@]}"

for dir in "${plugins[@]}"; do
  mkdir -p "$dir/bin/$plat"
  cp "target/$target/release/$dir$ext" "$dir/bin/$plat/$dir$ext"
  echo "$dir/bin/$plat/$dir$ext"
done
