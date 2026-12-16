#!/usr/bin/env bash
# compare.sh —— 对比两份 dbbench.sh 生成的 CSV 报告，输出 Markdown 对比表
# 可以单独执行，也可以通过 ./dbbench.sh compare 调用
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"

usage() {
    cat <<'EOF'
用法: ./compare.sh <报告A.csv> <报告B.csv> [对比标题]

两份 CSV 都必须是 dbbench.sh run/all 生成的报告格式:
  测试场景,并发数,TPS,QPS,平均延迟(ms),P95延迟(ms)[,错误/秒,重连/秒]
(末两列是新版才有，旧版6列的CSV也兼容)

对比按"测试场景+并发数"关联，两边都不要求行数/顺序一致，
对不上的行会跳过并在终端提示，不会让脚本整个失败。
EOF
}

file_a="${1:-}"
file_b="${2:-}"
title="${3:-A vs B}"

if [[ -z "$file_a" || -z "$file_b" ]]; then
    usage
    exit 1
fi

require_command awk "awk 缺失？这不太可能，正常 Linux/Unix 系统都自带"
[[ -f "$file_a" ]] || die "文件不存在: ${file_a}"
[[ -f "$file_b" ]] || die "文件不存在: ${file_b}"

# 计算百分比变化，输入为空、基准为0、或者算出来的不是数字都要有兜底。
# 用 awk 而不是 bc 做浮点运算——bc 在不少精简环境(容器/部分发行版)里默认不装，
# awk 基本是 POSIX 标配，不用额外依赖。
pct_change() {
    local base="$1" new="$2" pct
    local num_re='^-?[0-9]+(\.[0-9]+)?$'
    if [[ -z "$base" || -z "$new" ]]; then
        echo "N/A"
        return
    fi
    if ! [[ "$base" =~ $num_re && "$new" =~ $num_re ]]; then
        echo "N/A(数值格式异常)"
        return
    fi
    pct="$(awk -v b="$base" -v n="$new" 'BEGIN {
        if (b+0 == 0) { print "ZERO_BASE"; exit }
        printf "%.1f", (n - b) / b * 100
    }' 2>/dev/null)" || true
    if [[ "$pct" == "ZERO_BASE" ]]; then
        echo "N/A(基准为0)"
        return
    fi
    if [[ -z "$pct" ]]; then
        echo "N/A(计算出错)"
        return
    fi
    if [[ "$pct" == -* ]]; then
        echo "${pct}%"
    else
        echo "+${pct}%"
    fi
}

mkdir -p "${SCRIPT_DIR}/reports"
ts="$(date '+%Y%m%d_%H%M%S')"
out_file="${SCRIPT_DIR}/reports/compare_${ts}.txt"

# 不用管道(pipe)，避免子 shell 导致 matched 计数丢失；
# 每一行同时打印到终端、写进报告文件
emit() {
    echo -e "$*"
    echo -e "$*" >> "$out_file"
}

emit "## 性能对比报告: ${title}"
emit ""
emit "- A: $(basename "$file_a")"
emit "- B: $(basename "$file_b")"
emit "- 生成时间: $(date '+%Y-%m-%d %H:%M:%S')"
emit ""
emit "| 测试场景 | 并发 | A-TPS | B-TPS | TPS变化 | A-P95延迟 | B-P95延迟 | 延迟变化 |"
emit "|---|---|---|---|---|---|---|---|"

declare -A b_tps b_p95
# 多读 errors/reconnects 两个字段只是为了不让它们被 read 并进 p95(新版CSV多了这两列)，
# compare.sh 本身目前不用这两个值；对着旧版6列的CSV也兼容，缺的字段 read 会留空。
while IFS=',' read -r scene threads tps qps avg p95 errors reconnects; do
    [[ "$scene" == "测试场景" ]] && continue
    key="${scene}|${threads}"
    b_tps["$key"]="$tps"
    b_p95["$key"]="$p95"
done < "$file_b"

matched=0
while IFS=',' read -r scene threads a_tps a_qps a_avg a_p95 a_errors a_reconnects; do
    [[ "$scene" == "测试场景" ]] && continue
    key="${scene}|${threads}"
    if [[ -z "${b_tps[$key]+x}" ]]; then
        log_warn "B 报告里没有对应用例(场景=${scene} 并发=${threads})，跳过该行"
        continue
    fi
    b_val_tps="${b_tps[$key]}"
    b_val_p95="${b_p95[$key]}"
    tps_change="$(pct_change "$a_tps" "$b_val_tps")"
    p95_change="$(pct_change "$a_p95" "$b_val_p95")"
    emit "| ${scene} | ${threads} | ${a_tps} | ${b_val_tps} | ${tps_change} | ${a_p95} | ${b_val_p95} | ${p95_change} |"
    matched=$((matched + 1))
done < "$file_a"

if [[ $matched -eq 0 ]]; then
    rm -f "$out_file"
    die "两份报告没有任何场景+并发组合能对上，没法生成有效对比(是不是传反了文件，或者两次跑的场景/并发梯度配置不一样？)"
fi

log_ok "共对比 ${matched} 组用例，对比报告已保存: ${out_file}"
