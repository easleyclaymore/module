#!/system/bin/sh
# 版权所有 (c) 2026 easleyclaymore
# 删除 Mihomo 模块
#
# 流程：
#   1 检测      扫出所有模块文件，看出模块是不是在跑
#   2 确认      输入 yes 才动手
#   3 停模块    停服务 → 等规则拆卸/APN 还原 → 清残留进程
#   4 还原      跑模块自带 uninstall.sh（把被改过的 APN 协议还回去）
#   5 删除      逐个删文件并复查
#   6 问重启    删除完再问你重启不重启

ROOT=${MH_ROOT:-/data/adb}
LIST=/data/local/tmp/.mh_rm_list.$$

[ "$(id -u 2>/dev/null)" = "0" ] || { echo "请用 root 运行"; exit 1; }

# ============ 1. 检测 ============
: > "$LIST" 2>/dev/null

pick() { [ -e "$1" ] && echo "$1" >> "$LIST"; }

pick "$ROOT/modules/mihomo"
pick "$ROOT/modules/mihomo_box"
pick "$ROOT/modules_update/mihomo"
pick "$ROOT/modules_update/mihomo_box"
pick "$ROOT/mihomo"
pick "$ROOT/mihomo_box"

for f in "$ROOT"/service.d/*mihomo* "$ROOT"/post-fs-data.d/*mihomo*; do
  [ -e "$f" ] && echo "$f" >> "$LIST"
done

for d in "$ROOT"/modules/*/module.prop; do
  [ -e "$d" ] || continue
  _dir=${d%/module.prop}
  case "$_dir" in
    "$ROOT/modules/mihomo"|"$ROOT/modules/mihomo_box") continue ;;
  esac
  grep -qi "mihomo" "$d" 2>/dev/null && echo "$_dir" >> "$LIST"
done

_n=$(wc -l < "$LIST" 2>/dev/null | tr -d ' ')
[ -z "$_n" ] && _n=0

echo "===== 第1步 检测 ====="
echo
if [ "$_n" = "0" ]; then
  echo "没找到模块文件，可能已经删过了。"
  rm -f "$LIST"
  exit 0
fi

echo "找到 $_n 处模块文件："
while IFS= read -r p; do
  [ -n "$p" ] || continue
  _sz=$(du -sh "$p" 2>/dev/null | awk '{print $1}')
  [ -n "$_sz" ] || _sz="-"
  echo "  $_sz  $p"
done < "$LIST"
echo

RPID=$(ps -A 2>/dev/null | grep "[m]ihomo" | awk '{print $2; exit}')
if [ -n "$RPID" ]; then
  echo "模块状态：正在运行（PID $RPID）"
else
  echo "模块状态：没在运行"
fi

_if_apn=$(content query --uri content://telephony/carriers/preferapn 2>/dev/null | grep -o "protocol=[^,]*" | head -1)
case "$_if_apn" in
  *IPV4V6*|*IPV6*) _rapn="没改过（$_if_apn）" ;;
  *IP*)            _rapn="被改成只走 v4（$_if_apn），删除前会还原" ;;
  *)               _rapn="读不到" ;;
esac
echo "APN 协议：$_rapn"
echo

# ============ 2. 确认 ============
echo "===== 第2步 确认 ====="
echo
echo "删除后模块、面板、配置、订阅、节点都会没有，不可恢复。"
echo "确认全部删除？输入 yes 继续："
printf '> '
_a=""
read _a 2>/dev/null || _a=""
case "$_a" in
  yes|YES|Yes) ;;
  *) echo "已取消，什么都没删。"; rm -f "$LIST"; exit 0 ;;
esac
echo

# ============ 3. 停模块 ============
echo "===== 第3步 停止模块 ====="
echo

MSH=""
for m in "$ROOT/modules/mihomo/scripts/mihomo.sh" "$ROOT/modules/mihomo_box/scripts/mihomo.sh"; do
  [ -r "$m" ] && { MSH="$m"; break; }
done

if [ -n "$MSH" ]; then
  echo "调用模块停服务…"
  sh "$MSH" stop >/dev/null 2>&1
else
  echo "没找到模块脚本，直接结束进程"
fi

echo "等后台把 TProxy 规则和 IPv6 接管拆完…（3 秒）"
sleep 3

if [ -n "$RPID" ]; then
  echo "清残留进程…"
  for _kp in mihomo-official mihomo-liuran001; do
    pkill -f "$_kp" >/dev/null 2>&1
  done
  sleep 1
  if ps -A 2>/dev/null | grep -q "[m]ihomo"; then
    for _kp in mihomo-official mihomo-liuran001; do
      pkill -9 -f "$_kp" >/dev/null 2>&1
    done
    sleep 1
  fi
fi

if ps -A 2>/dev/null | grep -q "[m]ihomo"; then
  echo "  !! 还有进程没退出，重启后会彻底清干净"
else
  echo "  内核已停"
fi
echo

# ============ 4. 还原 ============
echo "===== 第4步 还原系统设置 ====="
echo

for u in "$ROOT/modules/mihomo/uninstall.sh" "$ROOT/modules/mihomo_box/uninstall.sh"; do
  if [ -r "$u" ]; then
    echo "跑模块自带卸载脚本（还原 APN 协议、清数据目录）…"
    sh "$u" >/dev/null 2>&1
    break
  fi
done

_af_apn=$(content query --uri content://telephony/carriers/preferapn 2>/dev/null | grep -o "protocol=[^,]*" | head -1)
echo "  APN 协议现在是：${_af_apn:-读不到}"
echo

# ============ 5. 删除 ============
echo "===== 第5步 删除文件 ====="
echo

_done=0
_fail=0
while IFS= read -r p; do
  [ -n "$p" ] || continue
  if [ -e "$p" ]; then
    if rm -rf "$p" 2>/dev/null && [ ! -e "$p" ]; then
      echo "  已删 $p"
      _done=$((_done + 1))
    else
      echo "  删不掉 $p（可能是只读挂载）"
      _fail=$((_fail + 1))
    fi
  else
    echo "  已随卸载脚本清掉 $p"
    _done=$((_done + 1))
  fi
done < "$LIST"
rm -f "$LIST"

echo
echo "===== 第6步 复查 ====="
echo
echo "  删除 $_done 处，失败 $_fail 处"

_left=0
for p in "$ROOT/modules/mihomo" "$ROOT/modules/mihomo_box" \
         "$ROOT/modules_update/mihomo" "$ROOT/mihomo" "$ROOT/mihomo_box"; do
  if [ -e "$p" ]; then
    echo "  !! 仍存在：$p"
    _left=$((_left + 1))
  fi
done
[ "$_left" = "0" ] && echo "  目录检查：干净"

if ps -A 2>/dev/null | grep -q "[m]ihomo"; then
  echo "  !! 内核进程还有残留"
else
  echo "  进程检查：干净"
fi

_ok_apn=$(content query --uri content://telephony/carriers/preferapn 2>/dev/null | grep -o "protocol=[^,]*" | head -1)
echo "  APN 协议：${_ok_apn:-读不到}"
echo

# ============ 6. 问重启 ============
echo "文件已经清除完了。"
echo
echo "需要现在重启手机吗？"
echo "  1) 立即重启（清掉残余文件与规则，推荐）"
echo "  2) 稍后自己重启"
printf '> '
_r=""
read _r 2>/dev/null || _r=""
case "$_r" in
  1)
    echo "3 秒后重启…"
    sleep 3
    sync
    reboot
    ;;
  *)
    echo "好的，记得自己重启一次，让残留规则和进程彻底清干净。"
    ;;
esac
