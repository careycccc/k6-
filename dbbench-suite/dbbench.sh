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

首次使用:
  cp config.conf config.local.conf
  vim config.local.conf   # 填真实数据库连接信息

典型用法——对比两个版本/两次调优前后:
  # 第一轮
  vim config.local.conf   # TEST_LABEL="before"，指向调优前
  ./dbbench.sh all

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

do_run() {
    preflight

    local ts report_dir raw_dir csv_file
    ts="$(date '+%Y%m%d_%H%M%S')"
    report_dir="${SCRIPT_DIR}/reports"
    raw_dir="${report_dir}/raw_${TEST_LABEL}_${ts}"
    csv_file="${report_dir}/benchmark_${TEST_LABEL}_${ts}.csv"
    mkdir -p "$raw_dir"

    echo "测试场景,并发数,TPS,QPS,平均延迟(ms),P95延迟(ms)" > "$csv_file"

    IFS=',' read -r -a threads_arr <<< "${THREADS_GRADIENT}"
    local conn_args
    conn_args="$(sysbench_conn_args)"

    # 先数一遍总共要跑多少个用例(场景×并发档)，仪表盘的进度条需要这个总数
    local total_jobs=0
    local key sb_script scene_name enable_var
    for key in "${SCENARIO_ORDER[@]}"; do
        IFS='|' read -r sb_script scene_name enable_var <<< "${SCENARIOS[$key]}"
        if [[ "${!enable_var:-false}" == "true" ]]; then
            total_jobs=$((total_jobs + ${#threads_arr[@]}))
        fi
    done

    dashboard_init "$SCRIPT_DIR" "$TEST_LABEL" "$total_jobs"
    dashboard_start_server "$SCRIPT_DIR" "${DASHBOARD_PORT:-8089}"

    local total_runs=0 ok_runs=0 fail_runs=0
    local t raw_log

    for key in "${SCENARIO_ORDER[@]}"; do
        IFS='|' read -r sb_script scene_name enable_var <<< "${SCENARIOS[$key]}"
        if [[ "${!enable_var:-false}" != "true" ]]; then
            log_info "跳过场景: ${scene_name}(${enable_var}=false)"
            continue
        fi
        for t in "${threads_arr[@]}"; do
            total_runs=$((total_runs + 1))
            raw_log="${raw_dir}/${scene_name}_t${t}.log"
            log_info "跑 [${scene_name}] 并发=${t} 时长=${TEST_TIME}s ..."

            # 后台跑 sysbench，这样主进程能同时拉起实时采样协程；
            # 用 wait+退出码 代替直接 if sysbench ...，效果等价，只是多了后台+等待
            # shellcheck disable=SC2086
            sysbench "${sb_script}" $conn_args --tables="${TABLES}" --table-size="${TABLE_SIZE}" \
                --threads="${t}" --time="${TEST_TIME}" --report-interval="${DASHBOARD_SAMPLE_INTERVAL:-3}" ${SYSBENCH_EXTRA_ARGS:-} \
                run > "$raw_log" 2>&1 &
            local sb_pid=$!
            dashboard_job_start "$TEST_LABEL" "$scene_name" "$t" "$total_runs" "$total_jobs" "$((ok_runs + fail_runs))" "$raw_log"

            if wait "$sb_pid"; then
                local tps qps avg p95
                IFS='|' read -r tps qps avg p95 <<< "$(parse_sysbench_output "$raw_log")" || true
                if [[ -z "$tps" || -z "$qps" || -z "$avg" || -z "$p95" ]]; then
                    log_warn "[${scene_name}] 并发=${t} 跑完了但解析不到完整指标，原始日志: ${raw_log}"
                    fail_runs=$((fail_runs + 1))
                    dashboard_job_finish "$scene_name" "$t" "" "" "" "" "false" "$TEST_LABEL" "$total_jobs" "$((ok_runs + fail_runs))"
                    continue
                fi
                echo "${scene_name},${t},${tps},${qps},${avg},${p95}" >> "$csv_file"
                log_ok "[${scene_name}] 并发=${t} TPS=${tps} QPS=${qps} 平均延迟=${avg}ms P95=${p95}ms"
                ok_runs=$((ok_runs + 1))
                dashboard_job_finish "$scene_name" "$t" "$tps" "$qps" "$avg" "$p95" "true" "$TEST_LABEL" "$total_jobs" "$((ok_runs + fail_runs))"
            else
                log_error "[${scene_name}] 并发=${t} 执行失败，原始日志: ${raw_log}"
                fail_runs=$((fail_runs + 1))
                dashboard_job_finish "$scene_name" "$t" "" "" "" "" "false" "$TEST_LABEL" "$total_jobs" "$((ok_runs + fail_runs))"
            fi
        done
    done

    dashboard_finish "$TEST_LABEL" "$total_jobs" "$((ok_runs + fail_runs))"

    log_info "本轮共 ${total_runs} 个用例，成功 ${ok_runs}，失败/解析异常 ${fail_runs}"
    log_ok "报告已生成: ${csv_file}"
    log_ok "原始日志目录: ${raw_dir}"
    if [[ $fail_runs -gt 0 ]]; then
        log_warn "存在失败或解析异常的用例，请检查上面的原始日志目录；报告里只包含成功解析的行"
    fi

    generate_report "$csv_file" "$raw_dir"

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
