#!/bin/sh
# Starts Molecular Universe on the best GPU available. The app exits 75 when a profile gives it no WebGL2 or the
# wrong GPU, and the next profile is tried.
# MU_BINARY and MU_SYSROOT replace the app and the root of /proc and /sys in tests.

here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd) || exit 1
root=${MU_SYSROOT:-}

if [ -n "${MU_BINARY:-}" ]; then
  binary=$MU_BINARY
elif [ -x "$here/../molecular-universe" ]; then
  binary=$here/../molecular-universe
else
  binary=$here/../node_modules/electron/dist/electron
  if [ ! -x "$binary" ]; then
    echo 'Electron is missing: run "npx install-electron"' >&2
    exit 1
  fi
  set -- "$here/.." "$@"
fi

export MU_LAUNCHED=1
child=
killer=
stopping=

# A machine without a mains entry is a desktop, so it counts as powered.
on_mains() {
  found=
  for supply in "$root"/sys/class/power_supply/*; do
    [ "$(cat "$supply/type" 2>/dev/null)" = Mains ] || continue
    [ "$(cat "$supply/online" 2>/dev/null)" = 1 ] && return 0
    found=1
  done
  [ -z "$found" ]
}

# INT is passed on as TERM: a shell starts background children with INT ignored. The idle helper kills this script
# 3 s after TERM, so a hung app has to be killed before then or it would be left on screen.
stop() {
  stopping=1
  [ -n "$child" ] || return
  kill -TERM "$child" 2>/dev/null
  [ -n "$killer" ] && return
  (sleep 2 && kill -KILL "$child") >/dev/null 2>&1 &
  killer=$!
}
trap stop TERM INT HUP

# run <profile> <arguments...>: runs the app and leaves its exit code in $status.
run() {
  MU_PROFILE=$1
  shift
  (
    export MU_PROFILE
    if [ "$MU_PROFILE" != default ]; then
      export __NV_PRIME_RENDER_OFFLOAD=1
      export __GLX_VENDOR_LIBRARY_NAME=nvidia
      export __EGL_VENDOR_LIBRARY_FILENAMES=/usr/share/glvnd/egl_vendor.d/10_nvidia.json
    fi
    # Electron cannot place windows or keep them on top under native Wayland.
    exec "$binary" --ozone-platform=x11 "$@"
  ) &
  child=$!
  [ -n "$stopping" ] && stop
  while :; do
    wait "$child"
    status=$?
    # A signal also ends wait; only a reaped child is finished.
    kill -0 "$child" 2>/dev/null || break
  done
  child=
  [ -n "$killer" ] && kill "$killer" 2>/dev/null
  [ "$status" -eq 75 ] && [ -z "$stopping" ] || exit "$status"
}

if [ -e "$root/proc/driver/nvidia/version" ] && on_mains; then
  # GLX comes first: in Electron on X11, gl-egl loses its first WebGL context and falls back to software compositing.
  run nvidia-gl --use-angle=gl --ignore-gpu-blocklist "$@"
  run nvidia-egl --use-angle=gl-egl --ignore-gpu-blocklist "$@"
  run nvidia-vulkan --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist "$@"
fi
run default "$@"
exit "$status"
