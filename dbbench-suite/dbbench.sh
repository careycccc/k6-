#!/usr/bin/env bash
# dbbench.sh —— DBBench Suite 主入口
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/common.sh
source "${SCRIPT_DIR}/lib/common.sh"
# shellcheck source=lib/dashboard.sh
source "${SCRIPT_DIR}/lib/dashboard.sh"
# shellcheck source=lib/report.sh
source "${SCRIPT_DIR}/lib/report.sh"
# shellcheck source=lib/optimize.sh
source "${SCRIPT_DIR}/lib/optimize.sh"

# 无论脚本怎么退出(正常结束/Ctrl-C/报错)，都要清理掉仪表盘 server 和采样协程，
# 避免残留后台进程占用端口；没启动过仪表盘时这俩函数都是安全的空操作
#
# 注意: INT/TERM 的处理函数必须显式 exit，否则 bash 的信号处理语义是——
# 跑完 trap 里的命令后，被打断的命令(比如仪表盘那里的 read)会继续/重试，
# 脚本本身并不会真的退出，Ctrl-C 就变成"看起来按了但没反应"。
_dbbench_cleanup() {
    dashboard_stop_server
    [[ -n "${_MONITOR_PID:-}" ]] && kill "$_MONITOR_PID" 2>/dev/null
    true
}
trap '_dbbench_cleanup' EXIT
trap '_dbbench_cleanup; exit 130' INT
trap '_dbbench_cleanup; exit 143' TERM

usage() {
    cat <<'EOF'
DBBench Suite - 数据库性能测试基准套件

用法:
  ./dbbench.sh prepare                            仅准备测试数据(建表+灌数据)
  ./dbbench.sh run                                仅跑压测(要求数据已 prepare 过)，生成 CSV + 性能报告
  ./dbbench.sh cleanup                            仅清理测试数据
  ./dbbench.sh all                                prepare + run + cleanup 一条龙
  ./dbbench.sh compare <报告A.csv> <报告B.csv> ["标题"]   对比两份报告，生成 Markdown 对比表
  ./dbbench.sh report <某次的benchmark_*.csv>     根据已有 CSV 重新生成 Markdown 性能报告

跑 run/all 时，如果本机装了 python3(标准库即可)且 ENABLE_DASHBOARD=true(默认开)，
会自动起一个本地网页仪表盘，浏览器打开 http://127.0.0.1:<DASHBOARD_PORT> 能看到
类似 locust 的实时 TPS/QPS 曲线和已完成用例列表；跑完会自动生成一份带性能建议的
Markdown 报告 report_<label>_<时间戳>.md，和 CSV 放在同一个 reports/ 目录下。

开启 ENABLE_AUTO_OPTIMIZE=true(默认关)后，固定并发梯度(1,4,8,16,32,64...)只能
在采样点里挑"最高的那一档"当最佳并发，真实峰值很可能落在两个采样点之间——开了
这个开关，每个场景跑完固定网格后会自动用 USL 模型拟合理论最优并发(不需要额外
测试)，再用黄金分割搜索只在理论值附近补测几个新点，逼近真正的峰值，不用把整个
网格加密。精调结果会并入同一份 CSV/报告，另外生成一份 optimize_<label>_<时间戳>.csv
记录每个场景拟合出的 σ/κ 系数。

首次使用:
  cp config.conf config.local.conf
  vim config.local.conf   # 填真实数据库连接信息

典型用法——对比两个版本/两次调优前后:
  # 第一轮
  vim config.local.conf   # TEST_LABEL="before"，指向调优前
  ./dbbench.sh all
  windows: bash dbbench.sh all

  # 第二轮
  vim config.local.conf   # TEST_LABEL="after"，指向调优后
  ./dbbench.sh all

  # 对比
  ./dbbench.sh compare reports/benchmark_before_*.csv reports/benchmark_after_*.csv "调优前后对比"
EOF
}

# 固定遍历顺序；bash 关联数组本身不保证遍历顺序，这里单独维护一份有序列表
declare -A SCENARIOS=(
    [point_select]="oltp_point_select|只读点查|RUN_POINT_SELECT"
    [read_write]="oltp_read_write|读写混合|RUN_READ_WRITE"
    [write_only]="oltp_write_only|纯写|RUN_WRITE_ONLY"
    [insert]="oltp_insert|纯插入|RUN_INSERT"
    [delete]="oltp_delete|纯删除|RUN_DELETE"
    [update_index]="oltp_update_index|索引列更新|RUN_UPDATE_INDEX"
    [update_non_index]="oltp_update_non_index|非索引列更新|RUN_UPDATE_NON_INDEX"
)
SCENARIO_ORDER=(point_select read_write write_only insert delete update_index update_non_index)

preflight() {
    check_sysbench_driver
    check_db_connection
}

do_prepare() {
    preflight
    log_info "开始准备测试数据: ${TABLES} 张表 × 每表 ${TABLE_SIZE} 行 ..."
    local conn_args
    conn_args="$(sysbench_conn_args)"
    # shellcheck disable=SC2086
    if ! sysbench oltp_common $conn_args --tables="${TABLES}" --table-size="${TABLE_SIZE}" ${SYSBENCH_EXTRA_ARGS:-} prepare; then
        die "准备测试数据失败，请看上面 sysbench 的报错信息"
    fi
    log_ok "测试数据准备完成"
}

do_cleanup() {
    preflight
    log_info "开始清理测试数据 ..."
    local conn_args
    conn_args="$(sysbench_conn_args)"
    # shellcheck disable=SC2086
    if ! sysbench oltp_common $conn_args --tables="${TABLES}" cleanup; then
        log_warn "清理失败，或者本来就没有数据，已忽略继续"
    fi
    log_ok "测试数据清理完成"
}

# 以下几个 _RUN_* 是 do_run() 这一整轮运行期间的共享状态(场景×并发网格循环、
# _dbbench_run_point、optimize_scenario_peak 都要读写同一份计数器/路径)。
# bash 函数之间传 nameref 会把代码写得很绕，这里用全局变量更直接——和
# lib/dashboard.sh 里 _DASHBOARD_PID 这类全局状态是同一个风格，仅限 do_run 一轮
# 运行期间有效，每次 do_run() 开头都会重新初始化。
_RUN_RAW_DIR=""
_RUN_CSV_FILE=""
_RUN_TOTAL_JOBS=0
_RUN_COUNTER_FILE=""

# 成功/失败计数专门用一个临时文件存(而不是普通 shell 变量)，是因为 _dbbench_run_point
# 经常是被 "$(...)" 命令替换调用的(主循环要捕获它的 tps|qps|... 输出，黄金分割精调阶段
# 的 _opt_test_point 同理)——"$(...)" 会 fork 一个子 shell，子 shell 里改普通 shell
# 变量，子 shell 退出后外层根本看不到(这是本来想用全局变量计数、实测发现"本轮共0个用例"
# 这个 bug 的根因)。读写文件才能跨越这种子 shell 边界正确累加。
_run_counter_init() {
    _RUN_COUNTER_FILE="$(mktemp)"
    echo "0 0" > "$_RUN_COUNTER_FILE"
}

# 用法: _run_counter_bump ok|fail  ->  输出更新后的 "ok fail"(两个数字，空格分隔)
_run_counter_bump() {
    local field="$1" ok=0 fail=0
    read -r ok fail < "$_RUN_COUNTER_FILE" 2>/dev/null || true
    if [[ "$field" == "ok" ]]; then ok=$((ok + 1)); else fail=$((fail + 1)); fi
    echo "$ok $fail" > "$_RUN_COUNTER_FILE"
    echo "$ok $fail"
}

_run_counter_read() {
    cat "$_RUN_COUNTER_FILE" 2>/dev/null || echo "0 0"
}

# 跑一个(场景,并发)点的完整流程：预热(可选)+REPEAT_COUNT次重复+取中位数，
# 并负责这个点对应的日志文件/仪表盘展示/计数器更新。
# 既用于固定网格扫描，也用于自动寻优阶段的黄金分割精调采样(两者走同一套逻辑，
# 保证统计口径完全一致)。
# 用法: _dbbench_run_point <sb_script> <scene_name> <并发数t> [展示用后缀，默认空]
# 输出(stdout): 成功时输出 "tps|qps|avg|p95|errors|reconnects"，返回0；
#              全部重复都失败/解析异常则不输出任何内容，返回1
_dbbench_run_point() {
    local sb_script="$1" scene_name="$2" t="$3" label_suffix="${4:-}"
    local repeat_count="${REPEAT_COUNT:-1}" warmup_time="${WARMUP_TIME:-0}" rand_type="${RAND_TYPE:-uniform}"
    local conn_args display_name
    conn_args="$(sysbench_conn_args)"
    display_name="${scene_name}${label_suffix}"

    log_info "跑 [${display_name}] 并发=${t} 时长=${TEST_TIME}s x ${repeat_count}次(rand-type=${rand_type}) ..."

    # 预热：只在第一次 repeat 之前跑一次，让 buffer pool/页缓存热起来；
    # 预热阶段的输出直接丢弃，不参与任何统计
    if [[ "$warmup_time" -gt 0 ]]; then
        log_info "  预热 ${warmup_time}s(不计入结果) ..."
        # shellcheck disable=SC2086
        sysbench "${sb_script}" $conn_args --tables="${TABLES}" --table-size="${TABLE_SIZE}" \
            --rand-type="${rand_type}" --threads="${t}" --time="${warmup_time}" ${SYSBENCH_EXTRA_ARGS:-} \
            run > /dev/null 2>&1 || true
    fi

    local tps_arr=() qps_arr=() avg_arr=() p95_arr=() err_arr=() reconn_arr=()
    local rep rep_ok_count=0 rep_log rep_scene_label raw_log

    for ((rep = 1; rep <= repeat_count; rep++)); do
        if [[ "$repeat_count" -eq 1 ]]; then
            rep_log="${_RUN_RAW_DIR}/${scene_name}_t${t}.log"
            rep_scene_label="$display_name"
        else
            rep_log="${_RUN_RAW_DIR}/${scene_name}_t${t}_rep${rep}.log"
            rep_scene_label="${display_name}(重复${rep}/${repeat_count})"
        fi
        raw_log="$rep_log"

        local cur_ok cur_fail
        read -r cur_ok cur_fail < <(_run_counter_read)
        dashboard_job_start "$TEST_LABEL" "$rep_scene_label" "$t" "0" "$_RUN_TOTAL_JOBS" "$((cur_ok + cur_fail))" "$raw_log"

        # 后台跑 sysbench，这样主进程能同时拉起实时采样协程；
        # 用 wait+退出码 代替直接 if sysbench ...，效果等价，只是多了后台+等待
        # shellcheck disable=SC2086
        sysbench "${sb_script}" $conn_args --tables="${TABLES}" --table-size="${TABLE_SIZE}" \
            --rand-type="${rand_type}" --threads="${t}" --time="${TEST_TIME}" \
            --report-interval="${DASHBOARD_SAMPLE_INTERVAL:-3}" ${SYSBENCH_EXTRA_ARGS:-} \
            run > "$raw_log" 2>&1 &
        local sb_pid=$!

        if wait "$sb_pid"; then
            local r_tps r_qps r_avg r_p95 r_err r_reconn
            IFS='|' read -r r_tps r_qps r_avg r_p95 r_err r_reconn <<< "$(parse_sysbench_output "$raw_log")" || true
            if [[ -n "$r_tps" && -n "$r_qps" && -n "$r_avg" && -n "$r_p95" ]]; then
                tps_arr+=("$r_tps"); qps_arr+=("$r_qps"); avg_arr+=("$r_avg"); p95_arr+=("$r_p95")
                err_arr+=("${r_err:-0}"); reconn_arr+=("${r_reconn:-0}")
                rep_ok_count=$((rep_ok_count + 1))
            else
                log_warn "[${rep_scene_label}] 并发=${t} 跑完了但解析不到完整指标，原始日志: ${raw_log}"
            fi
        else
            log_error "[${rep_scene_label}] 并发=${t} 执行失败，原始日志: ${raw_log}"
        fi
    done

    if [[ "$rep_ok_count" -eq 0 ]]; then
        log_warn "[${display_name}] 并发=${t} 全部 ${repeat_count} 次重复都失败/解析异常，这一档没有数据写进报告"
        local new_ok new_fail
        read -r new_ok new_fail < <(_run_counter_bump fail)
        dashboard_job_finish "$scene_name" "$t" "" "" "" "" "false" "$TEST_LABEL" "$_RUN_TOTAL_JOBS" "$((new_ok + new_fail))"
        return 1
    fi

    local tps qps avg p95 errors reconnects
    tps="$(_median "${tps_arr[@]}")"
    qps="$(_median "${qps_arr[@]}")"
    avg="$(_median "${avg_arr[@]}")"
    p95="$(_median "${p95_arr[@]}")"
    errors="$(_median "${err_arr[@]}")"
    reconnects="$(_median "${reconn_arr[@]}")"
    if [[ "$rep_ok_count" -lt "$repeat_count" ]]; then
        log_warn "[${display_name}] 并发=${t} 只有 ${rep_ok_count}/${repeat_count} 次重复有效，已用这几次的中位数"
    fi
    log_ok "[${display_name}] 并发=${t} TPS=${tps}(中位数,n=${rep_ok_count}) QPS=${qps} 平均延迟=${avg}ms P95=${p95}ms 错误/秒=${errors} 重连/秒=${reconnects}"
    local new_ok new_fail
    read -r new_ok new_fail < <(_run_counter_bump ok)
    dashboard_job_finish "$scene_name" "$t" "$tps" "$qps" "$avg" "$p95" "true" "$TEST_LABEL" "$_RUN_TOTAL_JOBS" "$((new_ok + new_fail))"
    echo "${tps}|${qps}|${avg}|${p95}|${errors}|${reconnects}"
    return 0
}

# golden_section_search 的 test_fn 回调上下文(bash 没有闭包，用全局变量传上下文，
# 调用约定见 lib/optimize.sh 里 golden_section_search 的说明)
_OPT_CUR_SB_SCRIPT=""
_OPT_CUR_SCENE_NAME=""
_OPT_NEWPOINTS_FILE=""

_opt_test_point() {
    local t="$1" result tps
    result="$(_dbbench_run_point "$_OPT_CUR_SB_SCRIPT" "$_OPT_CUR_SCENE_NAME" "$t" "(自动精调@${t})")" || return 1
    echo "${t}|${result}" >> "$_OPT_NEWPOINTS_FILE"
    IFS='|' read -r tps _ <<< "$result"
    echo "$tps"
}

# 一个场景跑完固定并发网格后的自动寻优入口：先用网格数据拟合 USL 模型算出理论
# 最优并发(不需要新测试)，再用黄金分割搜索在"网格实测最佳点"和"USL理论最优点"
# 框出的区间内补测几个新并发值，逼近真正的吞吐量峰值。
# 用法: optimize_scenario_peak <sb_script> <scene_name> <网格并发逗号列表> <网格TPS逗号列表> <optimize_csv文件>
optimize_scenario_peak() {
    local sb_script="$1" scene_name="$2" grid_n="$3" grid_tps="$4" optimize_csv="$5"

    local fit sigma kappa valid
    fit="$(usl_fit "$grid_n" "$grid_tps")"
    IFS='|' read -r sigma kappa valid <<< "$fit"

    local _gn=() _gt=()
    IFS=',' read -r -a _gn <<< "$grid_n"
    IFS=',' read -r -a _gt <<< "$grid_tps"

    # 网格里实测的最佳并发点，用来和 USL 理论值互相校正搜索区间
    local peak_n="${_gn[0]}" peak_tps="${_gt[0]}" i x1="${_gt[0]}"
    for ((i = 1; i < ${#_gn[@]}; i++)); do
        if awk -v a="${_gt[i]}" -v b="$peak_tps" 'BEGIN{exit !(a>b)}'; then
            peak_n="${_gn[i]}"; peak_tps="${_gt[i]}"
        fi
        if [[ "${_gn[i]}" -eq 1 ]]; then x1="${_gt[i]}"; fi
    done

    if [[ "$valid" != "1" ]]; then
        log_info "[${scene_name}] USL拟合显示在当前测试范围内还没出现明确拐点(可能仍在增长)，跳过黄金分割精调，建议直接扩大 THREADS_GRADIENT"
        echo "${scene_name},${sigma},${kappa},,,${peak_n},${peak_tps},0,未触发(模型无效/仍在增长)" >> "$optimize_csv"
        return 0
    fi

    local pred n_star x_max
    pred="$(usl_predict "$sigma" "$kappa" "$x1")"
    if [[ -z "$pred" ]]; then
        log_info "[${scene_name}] USL理论最优并发计算失败，跳过精调"
        echo "${scene_name},${sigma},${kappa},,,${peak_n},${peak_tps},0,未触发(理论值计算失败)" >> "$optimize_csv"
        return 0
    fi
    IFS='|' read -r n_star x_max <<< "$pred"
    log_info "[${scene_name}] USL拟合: σ=${sigma} κ=${kappa}，理论最优并发≈${n_star}(理论峰值TPS≈${x_max})，网格实测最佳并发=${peak_n}(TPS=${peak_tps})"

    # 搜索区间：以"网格实测最佳点"和"USL理论最优点"两者为锚点各向外扩30%留余量，
    # 避免拟合误差漏掉真实峰值；同时限制在 [1, OPTIMIZE_MAX_THREADS] 之内，
    # 防止理论值因为数据噪声算出一个明显不合理的超高并发
    local lo hi max_threads tol max_rounds
    max_threads="${OPTIMIZE_MAX_THREADS:-256}"
    lo="$(awk -v a="$peak_n" -v b="$n_star" 'BEGIN{print (a<b)?a:b}')"
    hi="$(awk -v a="$peak_n" -v b="$n_star" 'BEGIN{print (a>b)?a:b}')"
    lo="$(_opt_round_int "$(awk -v v="$lo" 'BEGIN{print v*0.7}')")"
    hi="$(_opt_round_int "$(awk -v v="$hi" 'BEGIN{print v*1.3}')")"
    [[ "$lo" -lt 1 ]] && lo=1
    if [[ "$hi" -gt "$max_threads" ]]; then
        log_warn "[${scene_name}] 理论搜索区间上限(${hi})超过 OPTIMIZE_MAX_THREADS(${max_threads})，已截断"
        hi="$max_threads"
    fi

    tol="${OPTIMIZE_TOLERANCE:-4}"
    max_rounds="${OPTIMIZE_MAX_ROUNDS:-6}"
    if [[ $((hi - lo)) -le "$tol" ]]; then
        log_info "[${scene_name}] 搜索区间[${lo},${hi}]已经足够窄(<=容差${tol})，不需要额外精调"
        echo "${scene_name},${sigma},${kappa},${n_star},${x_max},${peak_n},${peak_tps},0,跳过(区间已足够窄)" >> "$optimize_csv"
        return 0
    fi

    log_info "[${scene_name}] 开始黄金分割精调，区间=[${lo},${hi}]，容差=${tol}，最多${max_rounds}轮 ..."

    local cache_file newpoints_file
    cache_file="$(mktemp)"
    newpoints_file="$(mktemp)"
    # 用网格里已经跑过的真实数据预置缓存，精调阶段碰到同样的并发值直接复用，不重复跑
    for ((i = 0; i < ${#_gn[@]}; i++)); do
        echo "${_gn[i]},${_gt[i]}" >> "$cache_file"
    done

    _OPT_CUR_SB_SCRIPT="$sb_script"
    _OPT_CUR_SCENE_NAME="$scene_name"
    _OPT_NEWPOINTS_FILE="$newpoints_file"

    local gss_result best_n best_tps rounds_used tested_points
    gss_result="$(golden_section_search "$lo" "$hi" "$tol" "$max_rounds" "_opt_test_point" "$cache_file")"
    IFS='|' read -r best_n best_tps rounds_used tested_points <<< "$gss_result"
    rm -f "$cache_file"

    local new_count=0
    if [[ -s "$newpoints_file" ]]; then
        local n tps qps avg p95 err reconn
        while IFS='|' read -r n tps qps avg p95 err reconn; do
            [[ -z "$n" ]] && continue
            echo "${scene_name},${n},${tps},${qps},${avg},${p95},${err},${reconn}" >> "$_RUN_CSV_FILE"
            new_count=$((new_count + 1))
        done < "$newpoints_file"
    fi
    rm -f "$newpoints_file"

    if [[ -n "$best_n" ]] && awk -v a="$best_tps" -v b="$peak_tps" 'BEGIN{exit !(a>b)}'; then
        log_ok "[${scene_name}] 精调完成：找到比网格更优的并发点 ${best_n}(TPS=${best_tps})，比网格最佳(${peak_n},TPS=${peak_tps})高 $(_report_pct "$peak_tps" "$best_tps")%，本次新跑了${new_count}个点(已写入CSV)"
        echo "${scene_name},${sigma},${kappa},${n_star},${x_max},${best_n},${best_tps},${rounds_used},已精调(优于网格)" >> "$optimize_csv"
    else
        log_info "[${scene_name}] 精调完成：网格里的 ${peak_n}(TPS=${peak_tps}) 仍是目前已知最佳，精调阶段新跑了${new_count}个点均未超过它"
        echo "${scene_name},${sigma},${kappa},${n_star},${x_max},${peak_n},${peak_tps},${rounds_used},已精调(网格已是最佳)" >> "$optimize_csv"
    fi
}

do_run() {
    preflight

    local ts report_dir optimize_csv
    ts="$(date '+%Y%m%d_%H%M%S')"
    report_dir="${SCRIPT_DIR}/reports"
    _RUN_RAW_DIR="${report_dir}/raw_${TEST_LABEL}_${ts}"
    _RUN_CSV_FILE="${report_dir}/benchmark_${TEST_LABEL}_${ts}.csv"
    optimize_csv="${report_dir}/optimize_${TEST_LABEL}_${ts}.csv"
    mkdir -p "$_RUN_RAW_DIR"

    echo "测试场景,并发数,TPS,QPS,平均延迟(ms),P95延迟(ms),错误/秒,重连/秒" > "$_RUN_CSV_FILE"
    local enable_auto_optimize="${ENABLE_AUTO_OPTIMIZE:-false}"
    [[ "$enable_auto_optimize" == "true" ]] && echo "场景,sigma,kappa,理论最优并发,理论峰值TPS,精调找到的最优并发,精调找到的最优TPS,精调轮数,状态" > "$optimize_csv"

    IFS=',' read -r -a threads_arr <<< "${THREADS_GRADIENT}"

    # 先数一遍总共要跑多少个用例(场景×并发档)，仪表盘的进度条需要这个总数；
    # 开了自动寻优的话，每个场景最多再加 OPTIMIZE_MAX_ROUNDS 个精调点(上限估计，
    # 实际大概率更少，因为精调区间内本来就有一部分点会直接复用网格数据不用重测)
    _RUN_TOTAL_JOBS=0
    local enabled_scenario_count=0
    local key sb_script scene_name enable_var
    for key in "${SCENARIO_ORDER[@]}"; do
        IFS='|' read -r sb_script scene_name enable_var <<< "${SCENARIOS[$key]}"
        if [[ "${!enable_var:-false}" == "true" ]]; then
            _RUN_TOTAL_JOBS=$((_RUN_TOTAL_JOBS + ${#threads_arr[@]}))
            enabled_scenario_count=$((enabled_scenario_count + 1))
        fi
    done
    if [[ "$enable_auto_optimize" == "true" ]]; then
        _RUN_TOTAL_JOBS=$((_RUN_TOTAL_JOBS + enabled_scenario_count * ${OPTIMIZE_MAX_ROUNDS:-6}))
    fi

    dashboard_init "$SCRIPT_DIR" "$TEST_LABEL" "$_RUN_TOTAL_JOBS"
    dashboard_start_server "$SCRIPT_DIR" "${DASHBOARD_PORT:-8089}"

    _run_counter_init
    local t point_result

    for key in "${SCENARIO_ORDER[@]}"; do
        IFS='|' read -r sb_script scene_name enable_var <<< "${SCENARIOS[$key]}"
        if [[ "${!enable_var:-false}" != "true" ]]; then
            log_info "跳过场景: ${scene_name}(${enable_var}=false)"
            continue
        fi

        local grid_n=() grid_tps=()
        for t in "${threads_arr[@]}"; do
            if point_result="$(_dbbench_run_point "$sb_script" "$scene_name" "$t")"; then
                local p_tps p_qps p_avg p_p95 p_err p_reconn
                IFS='|' read -r p_tps p_qps p_avg p_p95 p_err p_reconn <<< "$point_result"
                echo "${scene_name},${t},${p_tps},${p_qps},${p_avg},${p_p95},${p_err},${p_reconn}" >> "$_RUN_CSV_FILE"
                grid_n+=("$t"); grid_tps+=("$p_tps")
            fi
        done

        if [[ "$enable_auto_optimize" == "true" ]]; then
            if [[ ${#grid_n[@]} -ge 4 ]]; then
                local grid_n_csv grid_tps_csv
                grid_n_csv="$(IFS=,; echo "${grid_n[*]}")"
                grid_tps_csv="$(IFS=,; echo "${grid_tps[*]}")"
                optimize_scenario_peak "$sb_script" "$scene_name" "$grid_n_csv" "$grid_tps_csv" "$optimize_csv"
            else
                log_info "[${scene_name}] 成功数据点不足4个，跳过自动寻优"
            fi
        fi
    done

    local final_ok final_fail
    read -r final_ok final_fail < <(_run_counter_read)
    rm -f "$_RUN_COUNTER_FILE"

    dashboard_finish "$TEST_LABEL" "$_RUN_TOTAL_JOBS" "$((final_ok + final_fail))"

    log_info "本轮共 $((final_ok + final_fail)) 个用例，成功 ${final_ok}，失败/解析异常 ${final_fail}"
    log_ok "报告已生成: ${_RUN_CSV_FILE}"
    log_ok "原始日志目录: ${_RUN_RAW_DIR}"
    if [[ $final_fail -gt 0 ]]; then
        log_warn "存在失败或解析异常的用例，请检查上面的原始日志目录；报告里只包含成功解析的行"
    fi

    generate_report "$_RUN_CSV_FILE" "$_RUN_RAW_DIR" "$([[ "$enable_auto_optimize" == "true" ]] && echo "$optimize_csv" || echo "")"

    dashboard_wait_for_review "${DASHBOARD_PORT:-8089}"
    dashboard_stop_server
}

cmd="${1:-}"
case "$cmd" in
    prepare)
        load_config "$SCRIPT_DIR"
        do_prepare
        ;;
    run)
        load_config "$SCRIPT_DIR"
        do_run
        ;;
    cleanup)
        load_config "$SCRIPT_DIR"
        do_cleanup
        ;;
    all)
        load_config "$SCRIPT_DIR"
        do_prepare
        do_run
        do_cleanup
        ;;
    compare)
        shift
        exec "${SCRIPT_DIR}/compare.sh" "$@"
        ;;
    report)
        shift
        load_config "$SCRIPT_DIR"
        if [[ -z "${1:-}" ]]; then
            log_error "用法: ./dbbench.sh report <某次的benchmark_*.csv>"
            exit 1
        fi
        generate_report "$1" ""
        ;;
    -h|--help|help|"")
        usage
        ;;
    *)
        log_error "未知命令: ${cmd}"
        usage
        exit 1
        ;;
esac
