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
#   scene|peak_th|peak_tps|count|last_th|last_tps|last_p95|peak_p95|max_err|max_reconn
# max_err/max_reconn 是该场景所有并发档里"错误/秒"、"重连/秒"的最大值(没有就是0)，
# 兼容旧版只有6列的CSV(没有错误/重连列时 $7/$8 读出来是空串，当0处理)。
# 这里的"last"指"并发数最大的那一档"，不是"CSV里物理上最后一行"——开了
# ENABLE_AUTO_OPTIMIZE 之后，同一场景的行里会混入网格固定档位和黄金分割精调
# 补测出来的新档位，后者是按收敛顺序写进CSV的，并发数不一定递增，如果继续用
# "物理最后一行"当"最高并发"，"拐点识别"那节就可能把一个中等并发的精调点误判
# 成"测试过的最高并发"，给出"建议继续往上扩展并发"这种跟实际情况对不上的话。
_report_scene_summary() {
    local csv_file="$1"
    awk -F, '
        NR==1 { next }
        {
            scene=$1; th=$2+0; tps=$3+0; p95=$6+0; err=$7+0; reconn=$8+0
            if (!(scene in seen)) { seen[scene]=1; order[++n]=scene }
            idx = count[scene]++
            if (idx==0 || tps > peak_tps[scene]) { peak_tps[scene]=tps; peak_th[scene]=th; peak_p95[scene]=p95 }
            if (idx==0 || th > max_th[scene]) { max_th[scene]=th; max_th_tps[scene]=tps; max_th_p95[scene]=p95 }
            if (err > max_err[scene]) max_err[scene] = err
            if (reconn > max_reconn[scene]) max_reconn[scene] = reconn
        }
        END {
            for (i=1;i<=n;i++) {
                scene=order[i]; c=count[scene]
                printf "%s|%d|%.2f|%d|%d|%.2f|%.2f|%.2f|%.2f|%.2f\n", \
                    scene, peak_th[scene], peak_tps[scene], c, \
                    max_th[scene], max_th_tps[scene], max_th_p95[scene], peak_p95[scene], \
                    max_err[scene]+0, max_reconn[scene]+0
            }
        }
    ' "$csv_file"
}

# 某个场景的详情表格行(含错误/重连两列 + TPS 条形图，按该场景自己的最大 TPS 等比例缩放到 30 格)
# 开了 ENABLE_AUTO_OPTIMIZE 之后，同一个场景的行里会混入"网格固定档位"和"黄金分割
# 精调补测出来的非网格档位"，写入 CSV 时不保证并发数严格递增，这里在 awk 输出时
# 给每行前面加一个"并发数\x01"当排序 key，再用 sort -n 按并发数重新排好序，
# 最后 cut 掉这个 key，保证报告里的表格始终按并发从小到大展示。
_report_scene_table() {
    local csv_file="$1" scene="$2"
    awk -F, -v want="$scene" '
        BEGIN { maxtps=0 }
        NR==1 { next }
        $1==want {
            n++; th[n]=$2; tps[n]=$3; qps[n]=$4; avg[n]=$5; p95[n]=$6; err[n]=($7==""?"0.00":$7); reconn[n]=($8==""?"0.00":$8)
            if ($3+0 > maxtps) maxtps = $3+0
        }
        END {
            for (i=1;i<=n;i++) {
                barlen = (maxtps>0) ? int(tps[i]/maxtps*30+0.5) : 0
                bar=""
                for (j=0;j<barlen;j++) bar = bar "\xe2\x96\x88"
                printf "%d\x01| %s | %s | %s | %s | %s | %s | %s | %s |\n", th[i]+0, th[i], tps[i], qps[i], avg[i], p95[i], err[i], reconn[i], bar
            }
        }
    ' "$csv_file" | sort -t $'\x01' -k1,1n | cut -d $'\x01' -f2-
}

# 判断一个(可能是小数的)字符串是不是大于0；bash 的 -gt/-lt 只认整数，错误率/重连率
# 这种"每秒X次"的值经常是小数，所以单独写个 awk 判断
_is_positive() {
    awk -v v="$1" 'BEGIN { exit !(v + 0 > 0) }'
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

    # 规则4: 出现过错误/重连 —— TPS数字背后可能掩盖了失败请求，这档的吞吐不代表真实承受能力
    for sc in "$@"; do
        local max_err="${MAX_ERR[$sc]:-0}" max_reconn="${MAX_RECONN[$sc]:-0}"
        if _is_positive "$max_err" || _is_positive "$max_reconn"; then
            echo "- **出现过失败请求**：${sc} 场景里至少有一档并发出现过错误(最高 ${max_err}/秒)或重连(最高 ${max_reconn}/秒)。说明那一档并发下已经有请求失败/断线重连，对应的 TPS 数字是「失败了一部分之后还能跑出来的吞吐」，并不代表真实能稳定承受的请求量，不建议直接拿那一档当"峰值"看待。建议先去 \`raw_*/${sc}_t*.log\` 原始日志确认具体是哪一档，再排查 \`max_connections\` 是否比测试并发还小、以及网络连接是否稳定。"
            found_any=true
        fi
    done

    if [[ "$found_any" != "true" ]]; then
        echo "- 本次各场景的吞吐/延迟曲线整体比较平滑，没有触发内置的异常规则，说明在测试的并发范围内暂未看到明显瓶颈信号；如果想继续摸高，可以把 \`THREADS_GRADIENT\` 往上扩展再跑一轮。"
    fi
}

# 通用排查方向清单：固定内容，不依赖本次数据触发，告诉用户"怀疑是哪类问题时该看什么"。
# 报告本身只能告诉你"哪里数字不对劲"，具体原因还是要结合服务器自身的监控指标确认。
_report_troubleshooting_guide() {
    cat <<'EOF'
压测报告本身只能告诉你"哪里数字不对劲"，具体原因还是要结合服务器自身的监控
指标进一步确认。以下是几个常见症状对应的排查方向：

**怀疑是 CPU 瓶颈**（表现：TPS 到某个并发就不再上涨，服务器 CPU 使用率已经接近 100%）
- 压测期间用 `top`/`htop`(Linux)或资源监视器(Windows)看 `mysqld` 进程的 CPU 占用
- 看是不是某几个核心打满而其他核心空闲，这通常说明是单线程热点(比如某个全局锁)

**怀疑是磁盘 IO 瓶颈**（表现：写类场景（纯写/纯插入/纯删除）明显比只读场景慢很多，且延迟方差大）
- `iostat -x 1`(Linux)或资源监视器看磁盘 `%util`/队列深度
- 确认数据目录是不是在机械硬盘上，是否和其他高 IO 进程共享同一块盘
- 看 `innodb_flush_log_at_trx_commit`、`sync_binlog` 是不是开着严格刷盘(都等于1最安全也最慢)

**怀疑是锁竞争**（表现：低并发就见顶，继续加并发 TPS 反而下降，P95 延迟陡增）
- `SHOW ENGINE INNODB STATUS\G` 看 `LATEST DETECTED DEADLOCK` 和锁等待队列
- `SHOW PROCESSLIST` 或 `performance_schema` 看是否有大量线程卡在 `Waiting for lock`

**怀疑是连接数/网络问题**（表现：本报告"错误/秒"或"重连/秒"列不为 0）
- 检查 `max_connections` 是不是比测试的最高并发还小
- 检查压测客户端和数据库之间的网络是否稳定(丢包/延迟抖动)

**怀疑是内存/缓冲池不够**（表现：数据量越大越慢，同一档位多次重复跑数字也不稳定）
- 对比 `innodb_buffer_pool_size` 和实际数据总量(大致是 `TABLES × TABLE_SIZE` 行对应的字节数)
- 如果 buffer pool 明显小于数据总量，大量请求会穿透缓存直接打磁盘

**通用建议**
- 怀疑任何一个点，最好是"改一个参数/环境 → 只重跑受影响的那几个场景 → 用
  `./dbbench.sh compare` 对比前后"，而不是凭感觉猜测，这样才能确认改动是不是真的有效
- 如果条件允许，把压测客户端和数据库分别放在两台独立机器上，排除"自己和自己抢
  CPU/磁盘/内存资源"这个最大的干扰项——同一台机器上跑出来的数字，更适合用来做
  "同一环境下、改参数前后"的相对对比，不适合直接当作这台硬件的绝对性能上限
- 本报告的延迟只统计了 P95，没有 P99；如果业务对尾延迟更敏感(比如支付类场景)，
  可以在 `SYSBENCH_EXTRA_ARGS` 里加 `--percentile=99` 单独针对关心的场景重跑
EOF
}

# 渲染"自动寻优(USL拟合+黄金分割精调)"一节；optimize_csv 不存在/没有数据行时
# 返回非0，调用方据此决定要不要加这一节(没开 ENABLE_AUTO_OPTIMIZE 的旧式报告
# 完全不受影响，这一节不会出现)。
# optimize CSV 格式: 场景,sigma,kappa,理论最优并发,理论峰值TPS,精调结果并发,精调结果TPS,精调轮数,状态
_report_optimize_section() {
    local optimize_csv="$1"
    if [[ -z "$optimize_csv" || ! -f "$optimize_csv" ]]; then
        return 1
    fi
    if [[ -z "$(awk -F, 'NR>1' "$optimize_csv" 2>/dev/null)" ]]; then
        return 1
    fi

    cat <<'EOF'
## 五、自动寻优(USL模型拟合 + 黄金分割精调)

固定并发梯度只能在采样点里挑"最高的那一档"当最佳并发，真实峰值很可能落在两个
采样点之间。下表是每个场景用已有网格数据拟合 USL(Universal Scalability Law)
模型算出的理论最优并发，以及黄金分割搜索在理论值附近补测后找到的实际最优结果：

| 场景 | σ(竞争系数) | κ(协调开销系数) | 理论最优并发 | 理论峰值TPS | 精调结果并发 | 精调结果TPS | 精调轮数 | 状态 |
|---|---|---|---|---|---|---|---|---|
EOF
    awk -F, 'NR>1 {
        sigma=($2==""?"-":sprintf("%.4f",$2+0))
        kappa=($3==""?"-":sprintf("%.6f",$3+0))
        nstar=($4==""?"-":$4)
        xmax=($5==""?"-":$5)
        printf "| %s | %s | %s | %s | %s | %s | %s | %s | %s |\n", $1, sigma, kappa, nstar, xmax, $6, $7, $8, $9
    }' "$optimize_csv"
    cat <<'EOF'

> σ 越大说明资源竞争越明显(表现为过峰值后吞吐量真的下降，不只是走平)；κ 越大
> 说明协调/一致性开销随并发增长越明显(表现为吞吐量逐渐放缓到平台期)。状态为
> "未触发"/"跳过"的场景，意味着该场景在当前测试范围内还没出现明确拐点、或理论
> 值和网格实测本来就很接近，没必要额外补测——这两种情况都不代表精调失败。
EOF
    return 0
}

# 根据 CSV 结果文件生成 Markdown 性能报告
# 用法: generate_report <csv文件路径> [原始日志目录(可选，仅用于在报告里备注)] [自动寻优CSV路径(可选)]
generate_report() {
    local csv_file="$1"
    local raw_dir="${2:-}"
    local optimize_csv="${3:-}"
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

    local -A PEAK_TH=() PEAK_TPS=() LAST_TH=() LAST_TPS=() LAST_P95=() PEAK_P95=() CNT=() MAX_ERR=() MAX_RECONN=()
    local scene peak_th peak_tps cnt last_th last_tps last_p95 peak_p95 max_err max_reconn
    while IFS='|' read -r scene peak_th peak_tps cnt last_th last_tps last_p95 peak_p95 max_err max_reconn; do
        [[ -z "$scene" ]] && continue
        PEAK_TH[$scene]="$peak_th"; PEAK_TPS[$scene]="$peak_tps"; CNT[$scene]="$cnt"
        LAST_TH[$scene]="$last_th"; LAST_TPS[$scene]="$last_tps"
        LAST_P95[$scene]="$last_p95"; PEAK_P95[$scene]="$peak_p95"
        MAX_ERR[$scene]="${max_err:-0}"; MAX_RECONN[$scene]="${max_reconn:-0}"
    done < <(_report_scene_summary "$csv_file")

    {
        echo "# DBBench Suite 压测报告"
        echo
        echo "- 测试标签: \`${label}\`"
        echo "- 生成时间: $(date '+%Y-%m-%d %H:%M:%S')"
        echo "- 数据库: ${DB_TYPE:-未知} @ ${DB_HOST:-?}:${DB_PORT:-?}/${DB_NAME:-?}"
        echo "- 表规模: ${TABLES:-?} 张表 × 每表 ${TABLE_SIZE:-?} 行"
        echo "- 单档时长: ${TEST_TIME:-?}s，并发梯度: ${THREADS_GRADIENT:-?}"
        echo "- 重复次数: ${REPEAT_COUNT:-1}(取中位数)，预热: ${WARMUP_TIME:-0}s，随机分布: ${RAND_TYPE:-uniform}"
        echo "- 原始 CSV: \`$(basename "$csv_file")\`"
        [[ -n "$raw_dir" ]] && echo "- 原始日志目录: \`$(basename "$raw_dir")\`"
        echo
        echo "> 以下「拐点识别」与「性能建议」是基于本次压测数据的规则化启发式分析，用来帮你快速定位可能的瓶颈方向，"
        echo "> 不等于确诊结论，具体原因建议结合服务器 CPU/IO/锁等待等监控指标进一步核实。本报告的所有数字来自"
        echo "> 压测客户端和数据库同机运行的环境，更适合做「同一环境下、改动前后」的相对对比，不是这台硬件的"
        echo "> 绝对性能上限。"
        echo
        echo "## 一、各场景详细结果"
        echo
        for scene in "${scenes[@]}"; do
            echo "### ${scene}"
            echo
            echo "最佳并发: **${PEAK_TH[$scene]:-?}**（TPS=${PEAK_TPS[$scene]:-?}）"
            if _is_positive "${MAX_ERR[$scene]:-0}" || _is_positive "${MAX_RECONN[$scene]:-0}"; then
                echo
                echo "> ⚠ 该场景至少有一档并发出现过错误/重连，详见下表「错误/秒」「重连/秒」两列，以及第三节的具体建议。"
            fi
            echo
            echo "| 并发数 | TPS | QPS | 平均延迟(ms) | P95延迟(ms) | 错误/秒 | 重连/秒 | TPS 相对趋势 |"
            echo "|---|---|---|---|---|---|---|---|"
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

        echo "## 四、通用排查方向"
        echo
        _report_troubleshooting_guide
        echo

        if _report_optimize_section "$optimize_csv"; then
            echo
        fi

        echo "---"
        echo "_本报告由 dbbench-suite 基于本轮测试结果自动生成(awk/bash 规则化分析)，仅供参考，不替代专业性能调优诊断。_"
    } > "$report_file"

    log_ok "性能报告已生成: ${report_file}"
}
