#!/usr/bin/env bash
# lib/common.sh —— DBBench Suite 公共函数库
# 不要直接执行，由 dbbench.sh / compare.sh source 使用

C_RED='\033[0;31m'
C_YELLOW='\033[0;33m'
C_GREEN='\033[0;32m'
C_BLUE='\033[0;34m'
C_RESET='\033[0m'

# 全部写到 stderr(>&2)，不写 stdout：这几个 log_* 是"人看的进度提示"，不是程序的
# 真实输出。dbbench.sh 里 _dbbench_run_point() 这类函数会被 "$(...)" 捕获 stdout
# 当返回值用(比如 "tps|qps|avg|p95|errors|reconnects")，如果 log_info/log_ok 混进
# stdout，这些日志文字会被一起捕获进去，把本该是数字的返回值污染成一串日志文本——
# 这是实测验证时发现的真实 bug(CSV 的 TPS 列变成了日志原文)，统一改成 stderr 后，
# 终端上该打印的东西完全不受影响(stderr 默认也会显示在终端)，只是不再混进 stdout。
log_info()  { echo -e "${C_BLUE}[INFO ]${C_RESET} $(date '+%Y-%m-%d %H:%M:%S') $*" >&2; }
log_warn()  { echo -e "${C_YELLOW}[WARN ]${C_RESET} $(date '+%Y-%m-%d %H:%M:%S') $*" >&2; }
log_error() { echo -e "${C_RED}[ERROR]${C_RESET} $(date '+%Y-%m-%d %H:%M:%S') $*" >&2; }
log_ok()    { echo -e "${C_GREEN}[ OK  ]${C_RESET} $(date '+%Y-%m-%d %H:%M:%S') $*" >&2; }

die() {
    log_error "$*"
    exit 1
}

# 检查命令是否存在，不存在直接给出清晰的安装提示并终止
# 用法: require_command <命令名> [安装提示]
require_command() {
    local cmd="$1"
    local hint="${2:-}"
    if ! command -v "$cmd" >/dev/null 2>&1; then
        die "缺少依赖命令: ${cmd}。${hint}"
    fi
}

# 加载配置：必须是 config.local.conf（不进 git 的本地文件），不存在就报错提示先 cp 模板
# 用法: load_config <脚本所在目录>
load_config() {
    local script_dir="$1"
    local conf_file="${script_dir}/config.local.conf"
    if [[ ! -f "$conf_file" ]]; then
        die "找不到 ${conf_file}，请先执行: cp config.conf config.local.conf，然后编辑里面的数据库连接信息"
    fi
    # shellcheck source=/dev/null
    source "$conf_file"

    local required_vars=(DB_TYPE DB_HOST DB_PORT DB_USER DB_NAME TABLES TABLE_SIZE TEST_TIME THREADS_GRADIENT)
    local missing=()
    local v
    for v in "${required_vars[@]}"; do
        if [[ -z "${!v:-}" ]]; then
            missing+=("$v")
        fi
    done
    if [[ ${#missing[@]} -gt 0 ]]; then
        die "config.local.conf 里以下必填项为空或缺失: ${missing[*]}"
    fi

    case "$DB_TYPE" in
        mysql|mariadb|pgsql) ;;
        *) die "DB_TYPE 只能是 mysql / mariadb / pgsql，当前配置的是: ${DB_TYPE}" ;;
    esac
}

# 检查 sysbench 是否编译了当前 DB_TYPE 对应的 driver
# （常见坑：发行版默认包的 sysbench 经常没带 pgsql driver）
check_sysbench_driver() {
    require_command sysbench "请先安装 sysbench: yum install -y sysbench 或 apt install -y sysbench"
    local help_out
    help_out="$(sysbench --help 2>&1 || true)"
    case "$DB_TYPE" in
        mysql|mariadb)
            echo "$help_out" | grep -qi "mysql-host" \
                || die "当前 sysbench 没有编译 MySQL 驱动支持，请换一个带 mysql driver 的 sysbench 安装包"
            ;;
        pgsql)
            echo "$help_out" | grep -qi "pgsql-host" \
                || die "当前 sysbench 没有编译 PostgreSQL 驱动支持（很多发行版默认包不带，需要单独编译或用官方安装脚本），请换一个带 pgsql driver 的 sysbench"
            ;;
    esac
}

# 真实探测数据库连通性，而不是等 sysbench 跑了半天才报连不上
check_db_connection() {
    log_info "校验数据库连通性: ${DB_TYPE}://${DB_HOST}:${DB_PORT}/${DB_NAME} ..."
    case "$DB_TYPE" in
        mysql|mariadb)
            require_command mysql "请先安装 mysql client: yum install -y mysql 或 apt install -y mysql-client"
            if ! MYSQL_PWD="${DB_PASSWORD:-}" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" -e "SELECT 1;" >/dev/null 2>&1; then
                die "连接数据库失败，请检查 config.local.conf 里的 DB_HOST/DB_PORT/DB_USER/DB_PASSWORD 是否正确，以及该账号是否有远程连接权限"
            fi
            if ! MYSQL_PWD="${DB_PASSWORD:-}" mysql -h"$DB_HOST" -P"$DB_PORT" -u"$DB_USER" -e "USE \`${DB_NAME}\`;" >/dev/null 2>&1; then
                die "数据库 ${DB_NAME} 不存在，请先手动创建: CREATE DATABASE \`${DB_NAME}\`;"
            fi
            ;;
        pgsql)
            require_command psql "请先安装 postgresql client: yum install -y postgresql 或 apt install -y postgresql-client"
            if ! PGPASSWORD="${DB_PASSWORD:-}" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -c "SELECT 1;" >/dev/null 2>&1; then
                die "连接 PostgreSQL 失败，请检查 config.local.conf 里的连接信息，以及数据库 ${DB_NAME} 是否已手动创建"
            fi
            ;;
    esac
    log_ok "数据库连通性校验通过"
}

# 根据 DB_TYPE 拼出 sysbench 连接参数
sysbench_conn_args() {
    case "$DB_TYPE" in
        mysql|mariadb)
            echo "--db-driver=mysql --mysql-host=${DB_HOST} --mysql-port=${DB_PORT} --mysql-user=${DB_USER} --mysql-password=${DB_PASSWORD} --mysql-db=${DB_NAME}"
            ;;
        pgsql)
            echo "--db-driver=pgsql --pgsql-host=${DB_HOST} --pgsql-port=${DB_PORT} --pgsql-user=${DB_USER} --pgsql-password=${DB_PASSWORD} --pgsql-db=${DB_NAME}"
            ;;
    esac
}

# 从 sysbench run 的原始输出里解析出 TPS/QPS/平均延迟/P95延迟/错误率/重连率
# 用法: parse_sysbench_output <raw_log_file>
# 输出: 以 | 分隔的 "TPS|QPS|AVG_LATENCY_MS|P95_LATENCY_MS|ERRORS_PER_SEC|RECONNECTS_PER_SEC"
# 任何一项解析不到就是空字符串（不是0，避免和真实的0混淆）
#
# 错误率/重连率这两项很关键：如果某一档并发下 TPS 数字看起来"正常"，但其实背后
# 有一部分请求因为连不上(比如 max_connections 不够)而失败/重连，这个 TPS 其实是
# "失败了一部分之后还能跑出来的吞吐"，不代表真实能承受的请求量——不采集这两项的话，
# 这种情况是不可见的。
parse_sysbench_output() {
    local log_file="$1"
    local tps qps avg p95 errors reconnects
    tps="$(grep 'transactions:' "$log_file" 2>/dev/null | head -1 | sed -E 's/.*\(([0-9.]+) per sec\.\).*/\1/')" || true
    qps="$(grep -E 'queries:[[:space:]]+[0-9]' "$log_file" 2>/dev/null | head -1 | sed -E 's/.*\(([0-9.]+) per sec\.\).*/\1/')" || true
    avg="$(grep -iE '^[[:space:]]*avg:' "$log_file" 2>/dev/null | head -1 | awk '{print $NF}')" || true
    p95="$(grep -i 'percentile' "$log_file" 2>/dev/null | head -1 | awk '{print $NF}')" || true
    errors="$(grep -E 'ignored errors:' "$log_file" 2>/dev/null | head -1 | sed -E 's/.*\(([0-9.]+) per sec\.\).*/\1/')" || true
    reconnects="$(grep -E 'reconnects:' "$log_file" 2>/dev/null | head -1 | sed -E 's/.*\(([0-9.]+) per sec\.\).*/\1/')" || true
    echo "${tps:-}|${qps:-}|${avg:-}|${p95:-}|${errors:-}|${reconnects:-}"
}

# 对一组数字取中位数；只有一个数就原样返回。用于 REPEAT_COUNT>1 时
# 把多次重复测量聚合成一个更抗噪声的结果，而不是只信一次测量。
# 用法: _median <数字1> <数字2> ...
_median() {
    local n=$#
    if [[ "$n" -eq 0 ]]; then
        echo ""
        return
    fi
    if [[ "$n" -eq 1 ]]; then
        echo "$1"
        return
    fi
    printf '%s\n' "$@" | sort -n | awk -v n="$n" '
        { a[NR] = $1 }
        END {
            if (n % 2 == 1) {
                printf "%.2f", a[(n + 1) / 2]
            } else {
                printf "%.2f", (a[n / 2] + a[n / 2 + 1]) / 2
            }
        }
    '
}
