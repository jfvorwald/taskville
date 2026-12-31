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

# The two commands below make a program of root's. An account that could swap the helper, or a
# folder above it, before they are run would be handed one. So each of them has to be this
# account's or root's, and closed to everybody else; a folder with the sticky bit may be open,
# since it lets nobody move what is not theirs.
only_ours() {
  [ ! -h "$helper" ] || return 1
  me=$(id -u)
  path=$helper
  while :; do
    owner=$(stat -c %u -- "$path") && mode=0$(stat -c %a -- "$path") || return 1
    [ "$owner" = 0 ] || [ "$owner" = "$me" ] || return 1
    if [ $((mode & 022)) != 0 ]; then
      [ -d "$path" ] && [ $((mode & 01000)) != 0 ] || return 1
    fi
    [ "$path" != / ] || return 0
    path=${path%/*}
    path=${path:-/}
  done
}

# Says why nothing starts, and ends.
stop() {
  printf '%s\n' "$1" >&2
  # Without a terminal nobody reads that, so the desktop is asked to show it.
  if [ ! -t 2 ]; then
    if command -v zenity >/dev/null 2>&1; then
      zenity --error --no-markup --width=520 --title=Taskville --text="$1" >/dev/null 2>&1
    elif command -v kdialog >/dev/null 2>&1; then
      kdialog --title Taskville --error "$1" >/dev/null 2>&1
    elif command -v notify-send >/dev/null 2>&1; then
      notify-send Taskville "$1" >/dev/null 2>&1
    fi
  fi
  exit 1
}

# Since Ubuntu 23.10 an ordinary program may not make its own sandbox: the helper beside this one
# has to belong to root, or an AppArmor profile has to name the program. Chromium would end without
# a word to someone who double-clicked. Taskville never runs without its sandbox.
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] &&
  ! grep -qsF -- "$app" /etc/apparmor.d/*; then
  # Chromium takes the helper's path apart at each space, and then does not find it.
  case $helper in
  *' '*) stop "Taskville cannot start here, because this system starts its sandbox only from a folder without a space in its path: move the Taskville folder to such a place, for example to your home folder." ;;
  esac
  if [ "$(stat -c '%u %a' "$helper" 2>/dev/null)" != "0 4755" ]; then
    say="Taskville cannot start yet, because this system lets no ordinary program make a sandbox"
    if only_ours; then
      quoted=$(printf '%s\n' "$helper" | sed "s/'/'\\\\''/g")
      stop "$say: run once in a terminal: sudo chown root:root '$quoted' && sudo chmod 4755 '$quoted'"
    fi
    stop "$say: first move the Taskville folder to a place that only you can change, such as your home folder."
  fi
fi

# Electron's own Node reads some of these before a line of ours runs (NODE_COMPILE_CACHE names a
# folder it takes compiled code from), and no fuse covers them. The last one would have Electron
# start without its sandbox. The list is that of scripts/pack/environment.ts.
unset NODE_OPTIONS NODE_PATH NODE_COMPILE_CACHE NODE_REPL_EXTERNAL_MODULE OPENSSL_CONF OPENSSL_MODULES APPIMAGE ELECTRON_DISABLE_SANDBOX

exec "$app" "$@"
