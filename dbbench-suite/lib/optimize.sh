#!/usr/bin/env bash
# lib/optimize.sh —— 自动寻优：USL 模型拟合 + 黄金分割搜索精调
# 不要直接执行，由 dbbench.sh source 使用
#
# 背景：固定并发梯度(1,4,8,16,32,64,128)只能在这几个采样点里挑"最高的那一档"
# 当作最佳并发，但真实峰值很可能落在两个采样点之间(比如64和128之间)，网格跨度
# 越大，这个"采样误差"就越大。要更准，要么把网格整体加密(但要跑大量其实没必要
# 的额外档位)，要么：
#   1. 先用已有网格数据拟合 USL(Universal Scalability Law)模型，纯数学计算出
#      理论最优并发点，不需要额外测试；
#   2. 再用黄金分割搜索，只在"网格实测最佳点"和"USL理论最优点"框出来的区间内，
#      一步步补测，每轮最多测1个新点，快速收敛到真正的峰值附近。
#
# USL 模型(Neil Gunther提出): X(N) = X(1)*N / (1 + σ(N-1) + κN(N-1))
#   σ(sigma) = 资源竞争系数(锁等待/共享资源争抢，竞争越强σ越大，表现为"过了峰值
#              之后吞吐量会真的下降"而不只是走平)
#   κ(kappa) = 一致性/协调开销系数(表现为"吞吐量增长逐渐放缓直到走平台期")
#   理论最优并发: N* = sqrt((1-σ)/κ)  (要求 0<=σ<1 且 κ>0，否则在测试范围内还没
#              出现真正的拐点，谈不上"理论最优并发"，这种情况不适合用这个模型)
#
# 拟合方法：对 N=1 之外的每个采样点做变量替换 y = N*X(1)/X(N) - 1，则
#   y = σ*(N-1) + κ*N*(N-1)
# 这是关于 (σ,κ) 的线性方程(过原点，没有截距项)，用普通最小二乘解 2x2 方程组即可，
# 不需要任何外部数值计算库，纯 awk 实现。

# 对 USL 模型做最小二乘拟合
# 用法: usl_fit "<N1,N2,...>" "<TPS1,TPS2,...>"  (两个逗号分隔列表，顺序一一对应，必须包含 N=1 这个点)
# 输出: "sigma|kappa|valid"  valid=1 表示 0<=sigma<1 且 kappa>0(存在有限理论峰值)，否则为0
usl_fit() {
    local n_list="$1" tps_list="$2"
    awk -v nl="$n_list" -v tl="$tps_list" '
        BEGIN {
            cnt = split(nl, N, ",")
            split(tl, X, ",")
            x1_val = 0
            for (i = 1; i <= cnt; i++) {
                if (N[i] + 0 == 1) { x1_val = X[i] + 0 }
            }
            if (x1_val <= 0) { print "0|0|0"; exit }

            sxx1 = 0; sxx2 = 0; sx1x2 = 0; sx1y = 0; sx2y = 0; used = 0
            for (i = 1; i <= cnt; i++) {
                n = N[i] + 0; x = X[i] + 0
                if (n <= 1 || x <= 0) continue
                y = n * x1_val / x - 1
                x1 = n - 1
                x2 = n * (n - 1)
                sxx1  += x1 * x1
                sxx2  += x2 * x2
                sx1x2 += x1 * x2
                sx1y  += x1 * y
                sx2y  += x2 * y
                used++
            }
            if (used < 2) { print "0|0|0"; exit }

            det = sxx1 * sxx2 - sx1x2 * sx1x2
            if (det == 0) { print "0|0|0"; exit }

            sigma = (sx1y * sxx2 - sx2y * sx1x2) / det
            kappa = (sxx1 * sx2y - sx1x2 * sx1y) / det
            valid = (kappa > 0 && sigma < 1) ? 1 : 0
            printf "%.6f|%.6f|%d\n", sigma, kappa, valid
        }
    '
}

# 根据拟合出的 sigma/kappa，算出理论最优并发与理论峰值吞吐
# 用法: usl_predict <sigma> <kappa> <X(1)>
# 输出: "n_star|x_max"，模型无效(kappa<=0 或 sigma>=1)时输出空字符串
usl_predict() {
    local sigma="$1" kappa="$2" x1="$3"
    awk -v s="$sigma" -v k="$kappa" -v x1="$x1" '
        BEGIN {
            if (k <= 0 || s >= 1) { print ""; exit }
            nstar = sqrt((1 - s) / k)
            xmax = x1 * nstar / (1 + s * (nstar - 1) + k * nstar * (nstar - 1))
            printf "%.2f|%.2f\n", nstar, xmax
        }
    '
}

# 四舍五入成正整数(awk实现，避免 bash 整数运算直接截断小数)
_opt_round_int() {
    awk -v x="$1" 'BEGIN { printf "%d", (x + 0.5) }'
}

# 从缓存文件里查一个并发数对应的 TPS(命中返回非空字符串，未命中返回空)
# 缓存文件格式: 每行 "并发数,TPS"
_opt_cache_get() {
    local cache_file="$1" n="$2"
    [[ -f "$cache_file" ]] || return 0
    awk -F, -v want="$n" '$1+0==want+0 { print $2; found=1; exit } END { if (!found) exit 1 }' "$cache_file" 2>/dev/null || true
}

_opt_cache_put() {
    local cache_file="$1" n="$2" tps="$3"
    echo "${n},${tps}" >> "$cache_file"
}

# 黄金分割搜索：在整数区间 [a,b] 内找使 test_fn 返回值最大的并发数(假设区间内单峰)
# 用法: golden_section_search <a> <b> <tolerance> <max_rounds> <test_fn名> <缓存文件>
#   test_fn 的调用约定: test_fn <并发数N>  ->  成功时在 stdout 打印一个数字(TPS)，
#                        失败/跳过时不打印任何内容(返回非0退出码)
# 输出: "best_n|best_tps|rounds_used|tested_points"  (tested_points 用空格分隔，调试/日志用)
# 全局最优是在"所有被评估过的点"里选出来的(不只是区间端点)，更稳健。
#
# 实现注意：内部的 _gss_eval 需要调用 "$test_fn"，但又要通过 "$(...)" 捕获它打印
# 的 tps 数字当返回值用——"$(...)" 会 fork 子 shell，子 shell 里改 best_n/best_tps
# 这类"跨多次调用累积的状态"，子 shell 退出后外层根本看不到(和 dbbench.sh 里
# _dbbench_run_point 计数器那个 bug 同一个根因，这里是实测验证时发现的第二处：
# 精调阶段明明测出了比网格更高的 TPS，最终却被判定为"网格已是最佳"，查下来就是
# best_n/best_tps 这两个变量从头到尾其实都没真的被更新过)。所以这里也改成用
# 临时文件存 best_n/best_tps/已测点列表，而不是普通 shell 变量。
golden_section_search() {
    local a="$1" b="$2" tol="$3" max_rounds="$4" test_fn="$5" cache_file="$6"
    local gr="0.6180339887"
    local rounds=0

    local best_file tested_file
    best_file="$(mktemp)"
    tested_file="$(mktemp)"
    : > "$best_file"
    : > "$tested_file"

    _gss_eval() {
        local n="$1" cached tps
        cached="$(_opt_cache_get "$cache_file" "$n")" || true
        if [[ -n "$cached" ]]; then
            tps="$cached"
        else
            tps="$("$test_fn" "$n")" || true
            if [[ -z "$tps" ]]; then
                return 1
            fi
            _opt_cache_put "$cache_file" "$n" "$tps"
        fi
        echo "${n}:${tps}" >> "$tested_file"
        local cur_best_tps=""
        read -r _ cur_best_tps < "$best_file" 2>/dev/null || true
        if [[ -z "$cur_best_tps" ]] || awk -v a="$tps" -v b="$cur_best_tps" 'BEGIN{exit !(a>b)}'; then
            echo "${n} ${tps}" > "$best_file"
        fi
        echo "$tps"
        return 0
    }

    if [[ $((b - a)) -le "$tol" ]]; then
        # 区间本来就够窄，没必要精调；用两端点各测一次确定一下最优值即可
        _gss_eval "$a" >/dev/null || true
        _gss_eval "$b" >/dev/null || true
        _gss_finish "$best_file" "$tested_file" "0"
        return 0
    fi

    local c d fc fd
    c="$(_opt_round_int "$(awk -v a="$a" -v b="$b" -v g="$gr" 'BEGIN{print b-g*(b-a)}')")"
    d="$(_opt_round_int "$(awk -v a="$a" -v b="$b" -v g="$gr" 'BEGIN{print a+g*(b-a)}')")"
    [[ "$c" -lt "$a" ]] && c="$a"
    [[ "$d" -gt "$b" ]] && d="$b"
    fc="$(_gss_eval "$c")" || fc=""
    fd="$(_gss_eval "$d")" || fd=""
    rounds=2

    while [[ $((b - a)) -gt "$tol" && "$rounds" -lt "$max_rounds" ]]; do
        if [[ -z "$fc" && -z "$fd" ]]; then
            break
        fi
        local take_left=0
        if [[ -z "$fd" ]]; then
            take_left=1
        elif [[ -n "$fc" ]] && awk -v x="$fc" -v y="$fd" 'BEGIN{exit !(x>y)}'; then
            take_left=1
        fi

        if [[ "$take_left" -eq 1 ]]; then
            b="$d"; d="$c"; fd="$fc"
            c="$(_opt_round_int "$(awk -v a="$a" -v b="$b" -v g="$gr" 'BEGIN{print b-g*(b-a)}')")"
            [[ "$c" -lt "$a" ]] && c="$a"
            if [[ "$c" -eq "$d" ]]; then break; fi
            fc="$(_gss_eval "$c")" || fc=""
        else
            a="$c"; c="$d"; fc="$fd"
            d="$(_opt_round_int "$(awk -v a="$a" -v b="$b" -v g="$gr" 'BEGIN{print a+g*(b-a)}')")"
            [[ "$d" -gt "$b" ]] && d="$b"
            if [[ "$d" -eq "$c" ]]; then break; fi
            fd="$(_gss_eval "$d")" || fd=""
        fi
        rounds=$((rounds + 1))
    done

    _gss_finish "$best_file" "$tested_file" "$rounds"
}

# golden_section_search 内部收尾：从两个临时文件里读出最终的 best/tested_points，
# 打印统一格式的结果行，再清理临时文件。单独抽出来避免在两个 return 分支各写一遍。
_gss_finish() {
    local best_file="$1" tested_file="$2" rounds="$3"
    local best_n="" best_tps="" tested_points=""
    read -r best_n best_tps < "$best_file" 2>/dev/null || true
    tested_points="$(tr '\n' ' ' < "$tested_file" | sed 's/ *$//')"
    rm -f "$best_file" "$tested_file"
    echo "${best_n}|${best_tps}|${rounds}|${tested_points}"
}
