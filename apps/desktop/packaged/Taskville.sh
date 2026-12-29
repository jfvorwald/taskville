#!/bin/sh
# Starts Taskville. An unsigned test build.
self=$0
[ -h "$self" ] && self=$(readlink -f "$self")
here=$(cd "$(dirname "$self")" && pwd -P) || exit 1
app=$here/taskville-bin
helper=$here/chrome-sandbox

# Under WSL, Mesa draws in software and no city is shown unless it is told to use the card. It has
# to be said before the program starts.
if [ -e /dev/dxg ] && [ -z "${GALLIUM_DRIVER:-}" ]; then
  GALLIUM_DRIVER=d3d12
  export GALLIUM_DRIVER
fi

# Since Ubuntu 23.10 an ordinary program may not make its own sandbox: the helper beside this one
# has to belong to root, or an AppArmor profile has to name the program. Chromium would end without
# a word to someone who double-clicked. Taskville never runs without its sandbox.
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] &&
  [ "$(stat -c '%u %a' "$helper" 2>/dev/null)" != "0 4755" ] &&
  ! grep -qsF -- "$app" /etc/apparmor.d/*; then
  quoted=$(printf '%s\n' "$helper" | sed "s/'/'\\\\''/g")
  say="Taskville cannot start yet, because this system lets no ordinary program make a sandbox: run once in a terminal: sudo chown root:root '$quoted' && sudo chmod 4755 '$quoted'"
  printf '%s\n' "$say" >&2
  # Without a terminal nobody reads that, so the desktop is asked to show it.
  if [ ! -t 2 ]; then
    if command -v zenity >/dev/null 2>&1; then
      zenity --error --no-markup --width=520 --title=Taskville --text="$say" >/dev/null 2>&1
    elif command -v kdialog >/dev/null 2>&1; then
      kdialog --title Taskville --error "$say" >/dev/null 2>&1
    elif command -v notify-send >/dev/null 2>&1; then
      notify-send Taskville "$say" >/dev/null 2>&1
    fi
  fi
  exit 1
fi

exec "$app" "$@"
