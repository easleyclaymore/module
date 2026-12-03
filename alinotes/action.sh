#!/system/bin/sh
MODDIR=${0%/*}
[ "$MODDIR" = "$0" ] && MODDIR=/data/adb/modules/alinotes
RUNDIR=/data/adb/alinotes
PIDFILE=$RUNDIR/alinotes.pid
SUPERVISOR=$RUNDIR/service.pid
BIN="$MODDIR/bin/alinotes"

is_alinotes_pid() {
  _pid="$1"
  [ -n "$_pid" ] || return 1
  [ -r "/proc/$_pid/comm" ] || return 1
  [ "$(cat "/proc/$_pid/comm" 2>/dev/null)" = "alinotes" ] || return 1
  _cmd=$(tr '\0' ' ' < "/proc/$_pid/cmdline" 2>/dev/null)
  case "$_cmd" in
    *"$BIN"*) return 0 ;;
    *) return 1 ;;
  esac
}

find_alinotes_pid() {
  _pid=$(cat "$PIDFILE" 2>/dev/null)
  if is_alinotes_pid "$_pid"; then
    printf '%s\n' "$_pid"
    return 0
  fi
  for _pid in $(pidof alinotes 2>/dev/null); do
    if is_alinotes_pid "$_pid"; then
      printf '%s\n' "$_pid"
      return 0
    fi
  done
  return 1
}

is_supervisor_pid() {
  _pid="$1"
  [ -n "$_pid" ] || return 1
  [ -r "/proc/$_pid/cmdline" ] || return 1
  _cmd=$(tr '\0' ' ' < "/proc/$_pid/cmdline" 2>/dev/null)
  case "$_cmd" in
    *"$MODDIR/service.sh"*) return 0 ;;
    *) return 1 ;;
  esac
}

find_supervisor_pid() {
  _pid=$(cat "$SUPERVISOR" 2>/dev/null)
  if is_supervisor_pid "$_pid"; then
    printf '%s\n' "$_pid"
    return 0
  fi
  for _pid in $(pgrep -f "$MODDIR/service.sh" 2>/dev/null); do
    if is_supervisor_pid "$_pid"; then
      printf '%s\n' "$_pid"
      return 0
    fi
  done
  return 1
}

case "$1" in
  start)
    sup=$(find_supervisor_pid 2>/dev/null || true)
    app=$(find_alinotes_pid 2>/dev/null || true)
    if [ -n "$sup" ] || [ -n "$app" ]; then
      [ -n "$app" ] && printf '%s\n' "$app" > "$PIDFILE"
      echo running
      exit 0
    fi
    setsid sh "$MODDIR/service.sh" >/dev/null 2>&1 &
    echo started ;;
  stop)
    sup=$(find_supervisor_pid 2>/dev/null || true)
    app=$(find_alinotes_pid 2>/dev/null || true)
    for _pid in $sup $app; do
      [ -n "$_pid" ] || continue
      kill "$_pid" 2>/dev/null || true
    done
    sleep 1
    app=$(find_alinotes_pid 2>/dev/null || true)
    if [ -n "$app" ]; then kill -9 "$app" 2>/dev/null || true; fi
    sup=$(find_supervisor_pid 2>/dev/null || true)
    if [ -n "$sup" ]; then kill -9 "$sup" 2>/dev/null || true; fi
    pkill -f "$BIN" 2>/dev/null || true
    rm -f "$PIDFILE" "$SUPERVISOR"
    echo stopped ;;
  status)
    app=$(find_alinotes_pid 2>/dev/null || true)
    sup=$(find_supervisor_pid 2>/dev/null || true)
    if [ -n "$app" ]; then
      echo "running: $app"
    elif [ -n "$sup" ]; then
      echo "supervisor running: $sup"
    else
      echo stopped
    fi ;;
  *) sh "$MODDIR/action.sh" status ;;
esac
