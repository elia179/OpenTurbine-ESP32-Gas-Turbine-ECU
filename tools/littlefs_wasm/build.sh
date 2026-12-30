#!/bin/sh
# Rebuilds site/assets/vendor/littlefs/littlefs-image.wasm.
# Usage: tools/littlefs_wasm/build.sh DIRECTORY_WITH_LFS_C
# The published file was built with clang 18 from the littlefs sources in littlefs_python-0.19.2.tar.gz (PyPI).
set -e
here=$(cd "$(dirname "$0")" && pwd)
out="$here/../../site/assets/vendor/littlefs/littlefs-image.wasm"
clang --target=wasm32 -Oz -mbulk-memory -std=c99 -ffreestanding -fno-builtin -nostdlib -Wall -Wextra \
  -DLFS_CONFIG=lfs_config.h -DLFS_NO_MALLOC -I"$here" -I"$1" \
  -Wl,--no-entry -Wl,--strip-all -Wl,-z,stack-size=65536 \
  "$here/image.c" "$here/libc.c" "$1/lfs.c" "$1/lfs_util.c" -o "$out"
ls -l "$out"
