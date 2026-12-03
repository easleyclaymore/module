#!/system/bin/sh
MODDIR=${0%/*}
[ "$MODDIR" = "$0" ] && MODDIR=/data/adb/modules/alinotes
[ -f /data/adb/alinotes/service.pid ] && kill "$(cat /data/adb/alinotes/service.pid)" 2>/dev/null
[ -f /data/adb/alinotes/alinotes.pid ] && kill "$(cat /data/adb/alinotes/alinotes.pid)" 2>/dev/null
pkill -f "$MODDIR/bin/alinotes" 2>/dev/null
echo "Alin Notes stopped; data kept in /data/adb/alinotes"
