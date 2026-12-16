#!/usr/bin/env bash
# lib/dashboard.sh —— 实时仪表盘(网页版，效果类似 locust)支持
# 不要直接执行，由 dbbench.sh source 使用
#
# 设计原则(避免多进程写同一个文件产生脏数据/损坏):
#   - meta.json      只由主进程(do_run 的主循环)写，每次整体重写，tmp+mv 保证原子性
#   - history.jsonl  只由主进程追加写(一个用例跑完追加一行)
#   - points.jsonl   只由"实时采样协程"追加写；每个用例开始前由主进程清空，
#                    此时采样协程还没启动，不存在并发写同一个文件的情况
#
# 仪表盘整体是"锦上添花"功能：没装 python3、端口被占、server 起不来，
# 都只应该是"看不到仪表盘"，绝不能影响真正的压测流程本身，所以这里的失败
# 一律是打个 warn 然后继续，不 die。

_DASHBOARD_PID=""
_MONITOR_PID=""
_LIVE_DIR=""

# 初始化本轮 run 的仪表盘数据目录
# 用法: dashboard_init <脚本目录> <label> <预计总用例数>
dashboard_init() {
    local script_dir="$1" label="$2" total_jobs="$3"
    _LIVE_DIR="${script_dir}/reports/.live"
    mkdir -p "$_LIVE_DIR" 2>/dev/null || true
    : > "${_LIVE_DIR}/history.jsonl" 2>/dev/null || true
    : > "${_LIVE_DIR}/points.jsonl" 2>/dev/null || true
    _dashboard_write_meta "$label" "running" "" "0" "0" "$total_jobs" "0"
}

# 内部: 整体重写 meta.json(用临时文件+mv，读方永远不会读到半截文件)
_dashboard_write_meta() {
    local label="$1" status="$2" scene="$3" threads="$4" job_index="$5" total_jobs="$6" completed="$7"
    [[ -z "$_LIVE_DIR" ]] && return 0
    local tmp="${_LIVE_DIR}/meta.json.tmp"
    printf '{"label":"%s","status":"%s","current":{"scene":"%s","threads":%s,"job_index":%s},"total_jobs":%s,"completed_jobs":%s,"updated_at":"%s"}\n' \
        "$label" "$status" "$scene" "${threads:-0}" "${job_index:-0}" "${total_jobs:-0}" "${completed:-0}" "$(date '+%Y-%m-%d %H:%M:%S')" \
        > "$tmp" 2>/dev/null || return 0
    mv "$tmp" "${_LIVE_DIR}/meta.json" 2>/dev/null || true
}

# 启动本地仪表盘网页 server(python3 标准库 http.server，只绑 127.0.0.1)
# 用法: dashboard_start_server <脚本目录> <端口>
dashboard_start_server() {
    local script_dir="$1" port="$2"
    _DASHBOARD_PID=""
    if [[ "${ENABLE_DASHBOARD:-true}" != "true" ]]; then
        log_info "仪表盘已在配置里关闭(ENABLE_DASHBOARD=false)，跳过"
        return 0
    fi
    if ! command -v python3 >/dev/null 2>&1; then
        log_warn "没有找到 python3，跳过网页仪表盘(不影响压测本身，日志和最终报告照常生成)"
        return 0
    fi
    python3 "${script_dir}/dashboard/server.py" "$_LIVE_DIR" "$port" >/dev/null 2>&1 &
    _DASHBOARD_PID=$!
    sleep 1
    if ! kill -0 "$_DASHBOARD_PID" 2>/dev/null; then
        log_warn "仪表盘 server 启动失败(端口 ${port} 可能被占用)，跳过，不影响压测本身"
        _DASHBOARD_PID=""
        return 0
    fi
    log_ok "实时仪表盘已启动，浏览器打开 http://127.0.0.1:${port} 可看动态曲线"
}

# 停掉仪表盘 server
dashboard_stop_server() {
    if [[ -n "$_DASHBOARD_PID" ]]; then
        kill "$_DASHBOARD_PID" 2>/dev/null || true
        wait "$_DASHBOARD_PID" 2>/dev/null || true
        _DASHBOARD_PID=""
    fi
}

# 某个用例(场景+并发)即将开始：清空采样文件、更新 meta、拉起采样协程
# 用法: dashboard_job_start <label> <场景名> <并发数> <第几个用例> <总用例数> <之前已完成数> <原始日志路径>
dashboard_job_start() {
    local label="$1" scene="$2" threads="$3" job_index="$4" total_jobs="$5" completed="$6" raw_log="$7"
    _MONITOR_PID=""
    [[ -n "$_LIVE_DIR" ]] && { : > "${_LIVE_DIR}/points.jsonl" 2>/dev/null || true; }
    _dashboard_write_meta "$label" "running" "$scene" "$threads" "$job_index" "$total_jobs" "$completed"
    if [[ -z "$_DASHBOARD_PID" || -z "$_LIVE_DIR" ]]; then
        return 0
    fi
    _dashboard_monitor_loop "$raw_log" "${_LIVE_DIR}/points.jsonl" &
    _MONITOR_PID=$!
}

# 内部: 以不到 sysbench --report-interval 一半的频率从原始输出里抓最新的周期性进度行
#   [ 10s ] thds: 32 tps: 286.46 qps: 5769.27 (r/w/o: ...) lat (ms,95%): 207.82 ...
# 固定 1 秒轮询，保证不管 DASHBOARD_SAMPLE_INTERVAL 配多小都能及时捞到新样本；
# 解析失败(格式不符预期)时安静跳过，绝不让这个协程把主流程带挂
_dashboard_monitor_loop() {
    local raw_log="$1" points_file="$2"
    local last_line=""
    while true; do
        sleep 1
        local line=""
        line="$(grep -E '^\[ *[0-9]+s' "$raw_log" 2>/dev/null | tail -1)" || true
        if [[ -n "$line" && "$line" != "$last_line" ]]; then
            last_line="$line"
            local t tps qps lat95
            t="$(sed -E 's/^\[ *([0-9]+)s.*/\1/' <<< "$line")"
            tps="$(sed -E 's/.*tps: *([0-9.]+).*/\1/' <<< "$line")"
            qps="$(sed -E 's/.*qps: *([0-9.]+).*/\1/' <<< "$line")"
            lat95="$(sed -E 's/.*lat \(ms,95%\): *([0-9.]+).*/\1/' <<< "$line")"
            if [[ "$t" =~ ^[0-9]+$ && "$tps" =~ ^[0-9.]+$ && "$qps" =~ ^[0-9.]+$ && "$lat95" =~ ^[0-9.]+$ ]]; then
                printf '{"t":%s,"tps":%s,"qps":%s,"lat95":%s}\n' "$t" "$tps" "$qps" "$lat95" >> "$points_file" 2>/dev/null || true
            fi
        fi
    done
}

# 某个用例跑完了(成功或失败)：停掉采样协程、追加历史记录、更新 meta
# 用法: dashboard_job_finish <场景名> <并发数> <tps> <qps> <avg> <p95> <true|false> <label> <总用例数> <累计已完成数>
dashboard_job_finish() {
    local scene="$1" threads="$2" tps="$3" qps="$4" avg="$5" p95="$6" ok="$7"
    local label="$8" total_jobs="$9" completed="${10}"
    if [[ -n "$_MONITOR_PID" ]]; then
        kill "$_MONITOR_PID" 2>/dev/null || true
        wait "$_MONITOR_PID" 2>/dev/null || true
        _MONITOR_PID=""
    fi
    if [[ -n "$_LIVE_DIR" ]]; then
        printf '{"scene":"%s","threads":%s,"tps":"%s","qps":"%s","avg":"%s","p95":"%s","ok":%s}\n' \
            "$scene" "$threads" "${tps:-}" "${qps:-}" "${avg:-}" "${p95:-}" "$ok" \
            >> "${_LIVE_DIR}/history.jsonl" 2>/dev/null || true
    fi
    _dashboard_write_meta "$label" "running" "" "0" "0" "$total_jobs" "$completed"
}

# 整轮 run 结束
dashboard_finish() {
    local label="$1" total_jobs="$2" completed="$3"
    _dashboard_write_meta "$label" "finished" "" "0" "0" "$total_jobs" "$completed"
}

# 跑完之后，如果仪表盘确实在跑、而且当前是交互终端，停下来等用户去浏览器看一眼最终结果
# 再按回车继续；非交互环境(比如被脚本/CI调用、stdin 不是终端)直接跳过，不卡住自动化流程。
# 这一步是为了解决"压测一跑完仪表盘立刻被关掉，根本来不及看"的问题。
dashboard_wait_for_review() {
    local port="$1"
    if [[ -z "$_DASHBOARD_PID" ]]; then
        return 0
    fi
    if [[ -t 0 ]]; then
        log_info "仪表盘还在跑: http://127.0.0.1:${port} （最终结果已经在上面刷新出来了，看完按回车键关闭仪表盘并继续）"
        read -r _ || true
    else
        log_info "非交互环境，跳过仪表盘查看等待，直接关闭"
    fi
}
