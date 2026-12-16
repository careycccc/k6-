#!/usr/bin/env bash
# lib/report.sh —— 根据压测 CSV 结果生成带性能建议的 Markdown 报告
# 不要直接执行，由 dbbench.sh source 使用
#
# 说明：以下"拐点识别"、"性能建议"都是基于本次压测数据的规则化启发式分析，
# 目的是帮忙快速定位可能的瓶颈方向，不是确诊结论，报告正文里也会明确这一点。

# 从 CSV 文件名 benchmark_<label>_<ts>.csv 里扒出 label 和 ts，用 | 分隔输出
_report_parse_name() {
    local csv_file="$1" base
    base="$(basename "$csv_file" .csv)"
    echo "$base" | sed -E 's/^benchmark_(.*)_([0-9]{8}_[0-9]{6})$/\1|\2/'
}

# 每个场景一行(按场景在 CSV 里首次出现的顺序):
#   scene|peak_th|peak_tps|count|last_th|last_tps|last_p95|peak_p95
_report_scene_summary() {
    local csv_file="$1"
    awk -F, '
        NR==1 { next }
        {
            scene=$1; th=$2+0; tps=$3+0; p95=$6+0
            if (!(scene in seen)) { seen[scene]=1; order[++n]=scene }
            idx = count[scene]++
            th_a[scene,idx]=th; tps_a[scene,idx]=tps; p95_a[scene,idx]=p95
            if (idx==0 || tps > peak_tps[scene]) { peak_tps[scene]=tps; peak_th[scene]=th; peak_idx[scene]=idx }
        }
        END {
            for (i=1;i<=n;i++) {
                scene=order[i]; c=count[scene]; last=c-1
                printf "%s|%d|%.2f|%d|%d|%.2f|%.2f|%.2f\n", \
                    scene, peak_th[scene], peak_tps[scene], c, \
                    th_a[scene,last], tps_a[scene,last], p95_a[scene,last], p95_a[scene,peak_idx[scene]]
            }
        }
    ' "$csv_file"
}

# 某个场景的详情表格行(含 TPS 条形图，按该场景自己的最大 TPS 等比例缩放到 30 格)
_report_scene_table() {
    local csv_file="$1" scene="$2"
    awk -F, -v want="$scene" '
        BEGIN { maxtps=0 }
        NR==1 { next }
        $1==want {
            n++; th[n]=$2; tps[n]=$3; qps[n]=$4; avg[n]=$5; p95[n]=$6
            if ($3+0 > maxtps) maxtps = $3+0
        }
        END {
            for (i=1;i<=n;i++) {
                barlen = (maxtps>0) ? int(tps[i]/maxtps*30+0.5) : 0
                bar=""
                for (j=0;j<barlen;j++) bar = bar "\xe2\x96\x88"
                printf "| %s | %s | %s | %s | %s | %s |\n", th[i], tps[i], qps[i], avg[i], p95[i], bar
            }
        }
    ' "$csv_file"
}

# 百分比变化，awk 实现(不依赖 bc)；base 为 0 时返回 0，避免除零
_report_pct() {
    local base="$1" new="$2"
    awk -v b="$base" -v n="$new" 'BEGIN {
        if (b+0==0) { print "0.0"; exit }
        printf "%.1f", (n-b)/b*100
    }'
}

# 跨场景的规则化性能建议；按调用方传入的场景顺序遍历，保证输出顺序稳定
# 依赖调用方(generate_report)已声明好的关联数组: PEAK_TH/PEAK_TPS/LAST_TH/LAST_TPS/LAST_P95/PEAK_P95/CNT
_report_recommendations() {
    local found_any=false

    # 规则1: 写路径吞吐 明显低于 只读路径吞吐
    if [[ -n "${PEAK_TPS[只读点查]:-}" ]]; then
        local read_tps="${PEAK_TPS[只读点查]}"
        local w
        for w in 纯写 纯插入 纯删除; do
            if [[ -n "${PEAK_TPS[$w]:-}" ]]; then
                local ratio ratio_int
                ratio="$(awk -v r="$read_tps" -v w="${PEAK_TPS[$w]}" 'BEGIN{ if (w+0==0) {print "0.0"} else {printf "%.1f", r/w} }')"
                ratio_int="${ratio%.*}"
                if [[ "$ratio_int" -ge 3 ]]; then
                    echo "- **写路径瓶颈**：${w} 的峰值 TPS(${PEAK_TPS[$w]}) 只有只读点查峰值(${read_tps})的约 1/${ratio}，写路径明显是短板。可以重点排查：磁盘 IOPS/是否用了 SSD、\`innodb_flush_log_at_trx_commit\`、\`sync_binlog\`、\`innodb_buffer_pool_size\` 是否够大、二级索引是否过多。"
                    found_any=true
                fi
            fi
        done
    fi

    # 规则2: 索引列更新 明显慢于 非索引列更新(符合预期但值得量化出来)
    if [[ -n "${PEAK_TPS[索引列更新]:-}" && -n "${PEAK_TPS[非索引列更新]:-}" ]]; then
        local idx_tps="${PEAK_TPS[索引列更新]}" nonidx_tps="${PEAK_TPS[非索引列更新]}"
        local diff_pct diff_num
        diff_pct="$(_report_pct "$nonidx_tps" "$idx_tps")"
        diff_num="${diff_pct#-}"; diff_num="${diff_num%.*}"
        if [[ "$diff_pct" == -* && "$diff_num" -ge 15 ]]; then
            echo "- **索引维护开销**：索引列更新的峰值 TPS(${idx_tps}) 比非索引列更新(${nonidx_tps}) 低约 ${diff_num}%，符合更新带索引的列需要额外维护 B+Tree 的预期。如果这类更新在业务里很频繁，可以评估该索引是否必要、或改用延迟/批量更新策略。"
            found_any=true
        fi
    fi

    # 规则3: 低并发(<=16)就见顶，往后反而下降/无提升 —— 疑似锁竞争/连接数/CPU核数限制
    local sc
    for sc in "$@"; do
        local peak_th="${PEAK_TH[$sc]:-}"
        [[ -z "$peak_th" ]] && continue
        if [[ "$peak_th" -le 16 && "${CNT[$sc]:-0}" -ge 4 ]]; then
            echo "- **低并发即见顶**：${sc} 在并发只有 ${peak_th} 时就达到吞吐峰值，继续加并发反而下降或无明显提升，这通常意味着锁竞争(行锁/表锁)、\`max_connections\`、或 CPU 核数在限制吞吐。建议结合压测期间的 \`SHOW ENGINE INNODB STATUS\`(看锁等待) 以及服务器 CPU/IO 利用率进一步核实。"
            found_any=true
        fi
    done

    if [[ "$found_any" != "true" ]]; then
        echo "- 本次各场景的吞吐/延迟曲线整体比较平滑，没有触发内置的异常规则，说明在测试的并发范围内暂未看到明显瓶颈信号；如果想继续摸高，可以把 \`THREADS_GRADIENT\` 往上扩展再跑一轮。"
    fi
}

# 根据 CSV 结果文件生成 Markdown 性能报告
# 用法: generate_report <csv文件路径> [原始日志目录(可选，仅用于在报告里备注)]
generate_report() {
    local csv_file="$1"
    local raw_dir="${2:-}"
    if [[ ! -f "$csv_file" ]]; then
        log_warn "生成报告失败: 找不到 CSV 文件 ${csv_file}"
        return 1
    fi

    local name_info label ts
    name_info="$(_report_parse_name "$csv_file")"
    IFS='|' read -r label ts <<< "$name_info"
    label="${label:-unknown}"
    ts="${ts:-$(date '+%Y%m%d_%H%M%S')}"

    local report_dir report_file
    report_dir="$(cd "$(dirname "$csv_file")" && pwd)"
    report_file="${report_dir}/report_${label}_${ts}.md"

    # 场景列表，按 CSV 里首次出现的顺序(去重)
    local scenes=()
    while IFS= read -r s; do
        [[ -n "$s" ]] && scenes+=("$s")
    done < <(awk -F, 'NR==1{next} !seen[$1]++ {print $1}' "$csv_file")

    if [[ ${#scenes[@]} -eq 0 ]]; then
        log_warn "生成报告失败: ${csv_file} 里没有任何数据行"
        return 1
    fi

    local -A PEAK_TH=() PEAK_TPS=() LAST_TH=() LAST_TPS=() LAST_P95=() PEAK_P95=() CNT=()
    local scene peak_th peak_tps cnt last_th last_tps last_p95 peak_p95
    while IFS='|' read -r scene peak_th peak_tps cnt last_th last_tps last_p95 peak_p95; do
        [[ -z "$scene" ]] && continue
        PEAK_TH[$scene]="$peak_th"; PEAK_TPS[$scene]="$peak_tps"; CNT[$scene]="$cnt"
        LAST_TH[$scene]="$last_th"; LAST_TPS[$scene]="$last_tps"
        LAST_P95[$scene]="$last_p95"; PEAK_P95[$scene]="$peak_p95"
    done < <(_report_scene_summary "$csv_file")

    {
        echo "# DBBench Suite 压测报告"
        echo
        echo "- 测试标签: \`${label}\`"
        echo "- 生成时间: $(date '+%Y-%m-%d %H:%M:%S')"
        echo "- 数据库: ${DB_TYPE:-未知} @ ${DB_HOST:-?}:${DB_PORT:-?}/${DB_NAME:-?}"
        echo "- 表规模: ${TABLES:-?} 张表 × 每表 ${TABLE_SIZE:-?} 行"
        echo "- 单档时长: ${TEST_TIME:-?}s，并发梯度: ${THREADS_GRADIENT:-?}"
        echo "- 原始 CSV: \`$(basename "$csv_file")\`"
        [[ -n "$raw_dir" ]] && echo "- 原始日志目录: \`$(basename "$raw_dir")\`"
        echo
        echo "> 以下「拐点识别」与「性能建议」是基于本次压测数据的规则化启发式分析，用来帮你快速定位可能的瓶颈方向，"
        echo "> 不等于确诊结论，具体原因建议结合服务器 CPU/IO/锁等待等监控指标进一步核实。"
        echo
        echo "## 一、各场景详细结果"
        echo
        for scene in "${scenes[@]}"; do
            echo "### ${scene}"
            echo
            echo "最佳并发: **${PEAK_TH[$scene]:-?}**（TPS=${PEAK_TPS[$scene]:-?}）"
            echo
            echo "| 并发数 | TPS | QPS | 平均延迟(ms) | P95延迟(ms) | TPS 相对趋势 |"
            echo "|---|---|---|---|---|---|"
            _report_scene_table "$csv_file" "$scene"
            echo
        done

        echo "## 二、拐点识别"
        echo
        for scene in "${scenes[@]}"; do
            local pt="${PEAK_TH[$scene]}" lt="${LAST_TH[$scene]}"
            if [[ "$lt" -gt "$pt" ]]; then
                local tps_chg p95_chg tps_chg_abs p95_chg_num
                tps_chg="$(_report_pct "${PEAK_TPS[$scene]}" "${LAST_TPS[$scene]}")"
                p95_chg="$(_report_pct "${PEAK_P95[$scene]}" "${LAST_P95[$scene]}")"
                tps_chg_abs="${tps_chg#-}"; tps_chg_abs="${tps_chg_abs%.*}"
                p95_chg_num="${p95_chg%.*}"
                if { [[ "$tps_chg_abs" -lt 5 ]] && [[ "$p95_chg_num" -gt 30 ]]; } || [[ "$tps_chg" == -* && "$tps_chg_abs" != "0" ]]; then
                    echo "- **${scene}**: 并发=${pt} 时 TPS 达峰值 ${PEAK_TPS[$scene]}；继续加到并发=${lt} 时 TPS 变化 ${tps_chg}%，但 P95 延迟从 ${PEAK_P95[$scene]}ms 变为 ${LAST_P95[$scene]}ms(${p95_chg}%)。提示该场景在并发超过 ${pt} 后已接近饱和，继续加并发收益有限甚至适得其反，建议业务侧把并发控制在该量级附近。"
                else
                    echo "- **${scene}**: 在测试的并发范围内未见明显拐点，TPS 随并发基本持续上升(当前最高并发=${lt}, TPS=${LAST_TPS[$scene]})，如果业务实际并发更高，建议继续往上扩展并发梯度观察。"
                fi
            else
                echo "- **${scene}**: 峰值就出现在本次测试的最高并发档(并发=${pt}, TPS=${PEAK_TPS[$scene]})，建议把 \`THREADS_GRADIENT\` 继续往上扩展，确认真正的瓶颈点在哪。"
            fi
        done
        echo

        echo "## 三、性能建议"
        echo
        _report_recommendations "${scenes[@]}"

        echo
        echo "---"
        echo "_本报告由 dbbench-suite 基于本轮测试结果自动生成(awk/bash 规则化分析)，仅供参考，不替代专业性能调优诊断。_"
    } > "$report_file"

    log_ok "性能报告已生成: ${report_file}"
}
