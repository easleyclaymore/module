#!/system/bin/sh
# Alin Notes C backend service (KernelSU module)
MODDIR=${0%/*}
[ "$MODDIR" = "$0" ] && MODDIR=/data/adb/modules/alinotes
DATA=${ALIN_DATA_DIR:-/storage/emulated/0/htdocs/阿林笔记}
RUNDIR=/data/adb/alinotes
PIDFILE=$RUNDIR/alinotes.pid
LOG=$RUNDIR/server.log
BIN="$MODDIR/bin/alinotes"

mkdir -p "$RUNDIR/trash" 2>/dev/null

# Match a live alinotes process, not merely a reused PID.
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

# Wait for Android storage (user unlock) and boot completion.
until [ "$(getprop sys.boot_completed 2>/dev/null)" = "1" ]; do sleep 2; done
while [ ! -d "$DATA" ]; do sleep 2; done

# Do not start twice, but validate the recorded PID against the actual binary.
old=$(cat "$PIDFILE" 2>/dev/null)
if [ -n "$old" ] && ! is_alinotes_pid "$old"; then
  echo "$(date '+%Y-%m-%d %H:%M:%S') ignoring stale alinotes pid: $old" >> "$LOG"
fi
existing=$(find_alinotes_pid 2>/dev/null || true)
if [ -n "$existing" ]; then
  printf '%s\n' "$existing" > "$PIDFILE"
  exit 0
fi
rm -f "$PIDFILE"
printf '%s\n' "$$" > "$RUNDIR/service.pid"

# Rotate oversized log.
if [ -f "$LOG" ]; then
  sz=$(stat -c %s "$LOG" 2>/dev/null || echo 0)
  if [ "$sz" -gt 5242880 ] 2>/dev/null; then mv -f "$LOG" "$LOG.1"; fi
fi

export ALIN_DATA_DIR="$DATA"
export ALIN_UI_DIR="$MODDIR/ui"
export ALIN_TRASH_DIR="$RUNDIR/trash"
export ALIN_SESSION_FILE="$RUNDIR/sessions.json"
export ALIN_PORT=8100
export HOME=/data/adb/alinotes

while true; do
  "$BIN" >>"$LOG" 2>&1 &
  pid=$!
  echo "$pid" > "$PIDFILE"
  wait "$pid"
  rc=$?
  echo "$(date '+%Y-%m-%d %H:%M:%S') alinotes exited rc=$rc, restarting in 5s" >> "$LOG"
  sleep 5
done
