#!/system/bin/sh
# 版权所有 (c) 2026 easleyclaymore
# 删除 Mihomo 模块
#
# 按你给的清理脚本执行，改动只有两处（其余流程、清单、判断都没动）：
#   1) 去掉 yes 确认和重启询问：管理器删除模块时没有终端，等输入会卡死或误判取消；
#   2) 第4步不再调用“模块自带 uninstall.sh”——本脚本自己就是那个文件，会无限递归。
#      改为直接做它内部那几件事：还原 APN、摘磁贴、卸 APK、还原 IPv6。
# 活动模块目录放在脚本最后一行与 exit 同批删除：sh 会把整行先读进缓冲再执行，
# 所以删掉正在读的文件不会截断后续命令，也不需要复制自身。
#
# 流程：
#   1 检测      扫出所有模块文件，看出模块是不是在跑
#   2 停模块    停服务 → 等规则拆卸 → 清残留进程
#   3 还原      还原 APN 协议、磁贴、APK、IPv6
#   4 删除      逐个删文件并复查
#   5 收尾      报结果

ROOT=${MH_ROOT:-/data/adb}
WORKDIR=$ROOT/mihomo
LIST=/data/local/tmp/.mh_rm_list.$$

[ "$(id -u 2>/dev/null)" = "0" ] || { echo "请用 root 运行"; exit 1; }

# 自身所在的活动模块目录不在这里删：脚本由管理器执行，删除目录要等脚本返回后
# 由管理器自己做。这里删它会让 sh 边读边删，后半段命令读不到文件而中断。

# ============ 1. 检测 ============
: > "$LIST" 2>/dev/null

pick() { [ -e "$1" ] && echo "$1" >> "$LIST"; }

# 活动模块目录 /data/adb/modules/mihomo 不删（管理器收尾时删）
pick "$ROOT/modules/mihomo_box"
pick "$ROOT/modules_update/mihomo"
pick "$ROOT/modules_update/mihomo_box"
pick "$ROOT/mihomo"
pick "$ROOT/mihomo_box"

for f in "$ROOT"/service.d/*mihomo* "$ROOT"/post-fs-data.d/*mihomo*; do
  [ -e "$f" ] && echo "$f" >> "$LIST"
done

for d in "$ROOT"/modules/*/module.prop "$ROOT"/modules_update/*/module.prop; do
  [ -e "$d" ] || continue
  _dir=${d%/module.prop}
  case "$_dir" in
    "$ROOT/modules/mihomo"|"$ROOT/modules/mihomo_box") continue ;;
    "$ROOT/modules_update/mihomo"|"$ROOT/modules_update/mihomo_box") continue ;;
  esac
  _id=$(grep -m1 '^id=' "$d" 2>/dev/null | tr -d '\r' | sed 's/^id=//')
  case "$_id" in
    mihomo|mihomo_box|mihomo_*|mihomo_box_*) echo "$_dir" >> "$LIST" ;;
  esac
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

RPID=$(ps -A 2>/dev/null | grep -E "[m]ihomo-(official|liuran001)" | awk '{print $2; exit}')
if [ -n "$RPID" ]; then
  echo "模块状态：正在运行（PID $RPID）"
else
  echo "模块状态：没在运行"
fi

_if_apn=$(content query --uri content://telephony/carriers/preferapn 2>/dev/null | grep -o "protocol=[^,]*" | head -1)
case "$_if_apn" in
  *IPV4V6*|*IPV6*) echo "APN 协议：没改过（$_if_apn）" ;;
  *IP*)            echo "APN 协议：被改成只走 v4（$_if_apn），删除前会还原" ;;
  *)               echo "APN 协议：读不到" ;;
esac
echo

# ============ 2. 停模块 ============
echo "===== 第2步 停止模块 ====="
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
  if ps -A 2>/dev/null | grep -Eq "[m]ihomo-(official|liuran001)"; then
    for _kp in mihomo-official mihomo-liuran001; do
      pkill -9 -f "$_kp" >/dev/null 2>&1
    done
    sleep 1
  fi
fi

if ps -A 2>/dev/null | grep -Eq "[m]ihomo-(official|liuran001)"; then
  echo "  !! 还有进程没退出，重启后会彻底清干净"
else
  echo "  内核已停"
fi
echo

# ============ 3. 还原系统设置 ============
echo "===== 第3步 还原系统设置 ====="
echo

# 模块自带 uninstall.sh 干的就是这几件事，这里直接做，避免调用自己造成递归
if [ -f "$WORKDIR/run/apn4.state" ]; then
  echo "还原 APN 协议…"
  _changed=0
  while IFS='|' read -r _id _apn _p _r; do
    case "$_id" in ''|\#*) continue ;; esac
    [ -n "$_id" ] && [ -n "$_p" ] || continue
    _r=${_r:-$_p}
    if command -v content >/dev/null 2>&1; then
      content update --uri content://telephony/carriers --where "_id=$_id" \
        --bind protocol:s:"$_p" --bind roaming_protocol:s:"$_r" >/dev/null 2>&1 && _changed=1
      echo "  APN id=$_id (${_apn:-?}) 协议还原为 $_p/$_r"
    else
      echo "  无 content 命令，请手动把 APN 协议还原为 $_p（apn=${_apn:-?}）"
    fi
  done < "$WORKDIR/run/apn4.state"
  rm -f "$WORKDIR/run/apn4.state"
  if [ "$_changed" = "1" ] && command -v svc >/dev/null 2>&1; then
    svc data disable >/dev/null 2>&1
    sleep 2
    svc data enable >/dev/null 2>&1
  fi
fi

if [ -n "$MSH" ]; then
  sh "$MSH" qs-tile-unregister >/dev/null 2>&1
  sh "$MSH" apk-uninstall >/dev/null 2>&1
  sh "$MSH" ipv6-restore >/dev/null 2>&1
fi

# APK 必须卸载：模块脚本缺失 / 读不到时上面的调用会整段跳过，这里再兜底执行一次
if command -v pm >/dev/null 2>&1; then
  pm uninstall com.mihomo.x </dev/null >/dev/null 2>&1 && echo "  已卸载 APK com.mihomo.x" || echo "  APK 未安装或卸载失败（忽略）"
else
  echo "  无 pm 命令，APK 需手动卸载"
fi
rm -f /data/local/tmp/mihomo-x.apk 2>/dev/null

_af_apn=$(content query --uri content://telephony/carriers/preferapn 2>/dev/null | grep -o "protocol=[^,]*" | head -1)
echo "  APN 协议现在是：${_af_apn:-读不到}"
echo

# ============ 4. 删除 ============
echo "===== 第4步 删除文件 ====="
echo

_done=0
_fail=0
while IFS= read -r p; do
  [ -n "$p" ] || continue
  if [ -e "$p" ]; then
    rm -rf "$p" 2>/dev/null
    [ -e "$p" ] && command -v busybox >/dev/null 2>&1 && busybox rm -rf "$p" 2>/dev/null
    [ -e "$p" ] && command -v toybox >/dev/null 2>&1 && toybox rm -rf "$p" 2>/dev/null
    if [ ! -e "$p" ]; then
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
echo "===== 第5步 复查 ====="
echo
echo "  删除 $_done 处，失败 $_fail 处"

_left=0
for p in "$ROOT/modules/mihomo_box" \
         "$ROOT/modules_update/mihomo" "$ROOT/modules_update/mihomo_box" \
         "$ROOT/mihomo" "$ROOT/mihomo_box"; do
  if [ -e "$p" ]; then
    echo "  !! 仍存在：$p"
    _left=$((_left + 1))
  fi
done
[ "$_left" = "0" ] && echo "  目录检查：干净（活动模块目录最后一步删除）"

if ps -A 2>/dev/null | grep -Eq "[m]ihomo-(official|liuran001)"; then
  echo "  !! 内核进程还有残留"
else
  echo "  进程检查：干净"
fi

_ok_apn=$(content query --uri content://telephony/carriers/preferapn 2>/dev/null | grep -o "protocol=[^,]*" | head -1)
echo "  APN 协议：${_ok_apn:-读不到}"
echo

echo "文件已经清除完了，记得自己重启一次，让残留规则和进程彻底清干净。"

# 活动模块目录：与 exit 写在同一行，sh 先把整行读入缓冲再执行，删掉脚本自身
# 所在目录不会影响这一行与退出；管理器删除时这里通常已空，重复删无副作用。
rm -rf "$ROOT/modules/mihomo" 2>/dev/null; sync; exit 0
