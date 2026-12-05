#!/usr/bin/env bash
#
# 把 dsh-workbuddy-connect 更新到本机所有已经在用它的 profile。
#
# 为什么需要这个脚本：插件是"每个 profile 各自安装"的。desktop、dsh-tui、acp
# 是三个互不相干的 profile，更新了仓库却只重新装一个，其余两个会继续跑旧版本
# （表现为 `skipping profile bundle` 或模型列表里没有 WorkBuddy）。
#
# 行为：保持每个 profile 已有的来源不变 —— 原本用 git 地址的仍走 git（会重新
# 拉取 #main），原本用 link: 指向本地仓库的仍是 link。不会新增 profile，也不会
# 安装到没有该插件的 profile 上。
#
# 用法：
#   scripts/update-all-profiles.sh              # 更新全部
#   scripts/update-all-profiles.sh acp dsh-tui  # 只更新指定 profile
#   scripts/update-all-profiles.sh -n           # 只打印将要执行的命令
set -euo pipefail

PROFILES_DEFAULT="desktop dsh-tui acp"
dry_run=0
profiles=""
for arg in "$@"; do
  case "$arg" in
    -n|--dry-run) dry_run=1 ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "未知选项: $arg" >&2; exit 2 ;;
    *) profiles="$profiles $arg" ;;
  esac
done
[ -n "$profiles" ] || profiles="$PROFILES_DEFAULT"

dsh_home="${DSH_HOME:-$HOME/.dsh}"
installed_version() {
  local file="$dsh_home/profiles/$1/node_modules/dsh-workbuddy-connect/package.json"
  [ -f "$file" ] || { echo "-"; return; }
  grep -o '"version"[[:space:]]*:[[:space:]]*"[^"]*"' "$file" | head -1 \
    | sed 's/.*"\([^"]*\)"$/\1/'
}

exit_code=0
for p in $profiles; do
  pkg="$dsh_home/profiles/$p/package.json"
  if [ ! -f "$pkg" ]; then
    echo "跳过 $p：不存在这个 profile"
    continue
  fi
  spec=$(grep -o '"dsh-workbuddy-connect"[[:space:]]*:[[:space:]]*"[^"]*"' "$pkg" \
    | head -1 | sed 's/.*:[[:space:]]*"\(.*\)"$/\1/')
  if [ -z "$spec" ]; then
    echo "跳过 $p：该 profile 没有安装 dsh-workbuddy-connect"
    continue
  fi
  before=$(installed_version "$p")
  echo "== $p（当前 $before，来源 ${spec%%#*}）"
  if [ "$dry_run" -eq 1 ]; then
    echo "   dsh plugin --profile $p add \"$spec\""
    continue
  fi
  if ! dsh plugin --profile "$p" add "$spec"; then
    echo "!! $p 更新失败" >&2
    exit_code=1
    continue
  fi
  after=$(installed_version "$p")
  echo "   $before -> $after"
done

[ "$dry_run" -eq 1 ] || echo "完成。重启 DeepSeek Harness / 重开 dsh tui 后生效。"
exit "$exit_code"
