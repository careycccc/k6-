# DBBench Suite - 数据库性能测试基准套件

一套开箱即用的数据库性能测试工具，基于 [sysbench](https://github.com/akopytov/sysbench)，
一条命令完成并发梯度压测并生成对比报告。只测数据库层（MySQL / MariaDB / PostgreSQL），
不含磁盘 IO 测试。

## 这个工具解决什么问题

- 每次数据库选型、参数调优、新服务器验收都要现写脚本、现调参数、现整理报告
- 对比两个版本/两次调优前后的差异，全靠手动把结果填进 Excel

DBBench Suite：标准化脚本 + 自动出报告 + 一键对比。

## 功能特性

- 支持 MySQL / MariaDB / PostgreSQL
- 7 种 sysbench 标准场景：只读点查、读写混合、纯写、纯插入、纯删除、索引列更新、非索引列更新
- 自动并发梯度测试（默认 1→4→8→16→32→64→128，可在配置里改）
- 自动输出 TPS / QPS / 平均延迟 / P95 延迟
- 两次测试结果自动对比，算出百分比变化，输出 Markdown 表格
- **跑之前先做预检查**：sysbench 是否装了、是否带对应数据库的 driver、
  数据库是否能连上、目标库是否存在——缺哪样直接给出具体提示并终止，不会跑到一半才报错
- **失败不中断整体**：某一个场景某一档并发跑挂了，只记一条失败、继续跑剩下的用例，
  最后汇总"成功几条/失败几条"，而不是直接整个脚本退出
- **对比不要求两份报告完全对齐**：按"场景+并发"关联，某一行对不上会跳过并提示，
  不会假设两份 CSV 行数/顺序一致
- **压测过程中的本地网页仪表盘**：效果类似 [locust](https://locust.io/)，浏览器打开
  `http://127.0.0.1:8089` 能看实时 TPS/QPS 曲线、当前场景/并发、已完成用例列表；
  后端是 python3 标准库实现，不用额外 `pip install`，没装 python3 也不影响压测本身；
  前端图表用 [Chart.js](https://www.chartjs.org/)(MIT 协议)，已离线打包进
  `dashboard/vendor/`，不依赖外部 CDN，支持真正的坐标轴刻度、网格线和鼠标悬停
  tooltip(而不是自己拿 canvas 手画的简陋版)
- **跑完自动出一份带性能建议的 Markdown 报告**：每个场景的最佳并发、拐点识别、
  规则化的瓶颈分析(写路径瓶颈/索引维护开销/低并发即见顶等)，不只是一份 CSV 原始数据
- **自动寻优(可选)**：固定并发梯度(1,4,8,16,32,64...)只能在采样点里挑"最高的那
  一档"当最佳并发，真实峰值很可能落在两个采样点之间。开启 `ENABLE_AUTO_OPTIMIZE`
  后，每个场景跑完固定网格会自动用 USL(Universal Scalability Law)模型拟合理论
  最优并发(纯数学计算，不需要额外测试)，再用黄金分割搜索只在理论值附近补测几个
  新点逼近真正峰值——不用把整个网格加密一倍，也不会跑大量无意义的档位

## 快速开始

### 1. 安装依赖

```bash
# CentOS / Rocky / RHEL
yum install -y sysbench

# Ubuntu / Debian
apt install -y sysbench
```

> 百分比对比用的是 `awk`（POSIX 标配，基本不用额外装），没有再依赖 `bc`。

> PostgreSQL 用户注意：不少发行版默认的 sysbench 包没编译 pgsql driver，
> 需要自己编译或用官方安装脚本装带 pgsql 支持的版本。本工具跑之前会自动检测，
> 没有对应 driver 会直接报错提示，不会跑到一半才失败。

### 2. 配置数据库连接

```bash
cp config.conf config.local.conf
vim config.local.conf
```

改这几行就行：

```bash
DB_TYPE="mysql"
DB_HOST="127.0.0.1"
DB_PORT="3306"
DB_USER="root"
DB_PASSWORD="your_password"
DB_NAME="sbtest"
```

`config.local.conf` 不会被提交到 git（见 `.gitignore`），真实密码只留在本地。

### 3. 手动建库

sysbench 不会帮你建库，需要先手动创建：

```sql
CREATE DATABASE sbtest;
CREATE USER 'sbtest'@'%' IDENTIFIED BY 'your_password';
GRANT ALL PRIVILEGES ON sbtest.* TO 'sbtest'@'%';
FLUSH PRIVILEGES;
```

### 4. 跑测试

```bash
chmod +x dbbench.sh compare.sh lib/common.sh

# 一键跑完：准备数据 -> 压测 -> 清理数据
./dbbench.sh all
```

跑起来之后，如果本机装了 `python3`(标准库即可)，终端会打印一行：

```
[ OK  ] 实时仪表盘已启动，浏览器打开 http://127.0.0.1:8089 可看动态曲线
```

浏览器打开这个地址，就能看到类似 locust 的实时仪表盘：当前跑到哪个场景/第几档并发、
实时 TPS/QPS 折线图、已完成用例的汇总表格，每 2 秒自动刷新一次。

压测全部跑完后，仪表盘**不会立刻关掉**——终端会停下来等你看完最终结果再按回车：

```
[INFO ] 仪表盘还在跑: http://127.0.0.1:8089 （最终结果已经在上面刷新出来了，看完按回车键关闭仪表盘并继续）
```

（如果是在非交互环境里跑的，比如 CI/脚本调用，这一步会自动跳过，不会卡住自动化流程。）

跑完同时会自动生成一份带性能建议的 Markdown 报告 `reports/report_<label>_<时间戳>.md`，
也可以针对历史 CSV 单独重新生成：

```bash
./dbbench.sh report reports/benchmark_default_20261216_090000.csv
```

## 使用示例

### 示例 1：对比 MySQL 5.7 vs MySQL 8.0

```bash
# 第一轮：测 MySQL 5.7
vim config.local.conf   # 指向 5.7，TEST_LABEL="MySQL5.7"
./dbbench.sh all

# 第二轮：测 MySQL 8.0
vim config.local.conf   # 指向 8.0，TEST_LABEL="MySQL8.0"
./dbbench.sh all

# 自动对比
./dbbench.sh compare \
  reports/benchmark_MySQL5.7_xxx.csv \
  reports/benchmark_MySQL8.0_xxx.csv \
  "MySQL5.7 vs MySQL8.0"
```

### 示例 2：验证参数调优效果

```bash
# 改参数前跑一遍（基线），不需要每次都重新 prepare
./dbbench.sh prepare
vim config.local.conf   # TEST_LABEL="before"
./dbbench.sh run

# 改数据库参数，重启数据库

vim config.local.conf   # TEST_LABEL="after"
./dbbench.sh run

# 测完再统一清理数据
./dbbench.sh cleanup

# 对比前后差异
./dbbench.sh compare reports/benchmark_before_*.csv reports/benchmark_after_*.csv "参数调优前后对比"
```

## 配置说明

| 参数 | 默认值 | 说明 |
|---|---|---|
| `DB_TYPE` | `mysql` | `mysql` / `mariadb` / `pgsql` |
| `TABLES` | 20 | 测试表数量 |
| `TABLE_SIZE` | 1000000 | 单表行数 |
| `TEST_TIME` | 120 | 每个场景、每档并发的测试时长（秒） |
| `THREADS_GRADIENT` | `1,4,8,16,32,64,128` | 并发梯度，逗号分隔 |
| `RUN_POINT_SELECT` 等 7 个开关 | `true` | 是否跑对应场景，见下表 |
| `TEST_LABEL` | `default` | 测试标签，用于区分被测对象，会出现在报告文件名里 |
| `SYSBENCH_EXTRA_ARGS` | 空 | 额外透传给 sysbench 的参数，比如 `--mysql-ssl=on` |
| `ENABLE_DASHBOARD` | `true` | 是否启动实时仪表盘；没装 python3 或设为 `false` 都只是跳过仪表盘，不影响压测本身 |
| `DASHBOARD_PORT` | 8089 | 仪表盘监听端口，只绑定 `127.0.0.1`，不对外网暴露 |
| `DASHBOARD_SAMPLE_INTERVAL` | 3 | sysbench 周期性打印进度(即仪表盘采样)的间隔(秒)；调小曲线更平滑，对压测结果本身开销可忽略 |
| `REPEAT_COUNT` | 1 | 每个场景、每档并发重复跑几次，取中位数(抗单次测量噪声)；默认1=不重复，调到3左右更可信但总耗时也乘以这个数 |
| `WARMUP_TIME` | 10 | 正式计时前先空跑这么多秒"预热"(让 buffer pool/页缓存热起来)，预热阶段数据不计入结果；设0关闭 |
| `RAND_TYPE` | `uniform` | sysbench 访问 key 的随机分布：`uniform`(默认，和标准sysbench跑分可比) / `pareto`(模拟热点数据，更接近真实业务但数字不再是标准口径) |
| `ENABLE_AUTO_OPTIMIZE` | `false` | 是否开启"USL拟合+黄金分割精调"自动寻优；关闭时行为和之前完全一样 |
| `OPTIMIZE_TOLERANCE` | 4 | 黄金分割搜索的收敛阈值(区间宽度<=这个值就停止) |
| `OPTIMIZE_MAX_ROUNDS` | 6 | 每个场景最多补测几轮(每轮最多1个新并发点) |
| `OPTIMIZE_MAX_THREADS` | 256 | 精调阶段允许测试的并发数上限，防止拟合误差导致测一个不合理的超高并发 |

## 测试场景说明

| 配置开关 | sysbench 脚本 | 场景 | 适合测试什么 |
|---|---|---|---|
| `RUN_POINT_SELECT` | `oltp_point_select` | 只读点查 | 读性能、CPU 缓存、内存带宽 |
| `RUN_READ_WRITE` | `oltp_read_write` | 读写混合（标准 OLTP，10 读 1 写） | 最接近真实业务，通用性能基线 |
| `RUN_WRITE_ONLY` | `oltp_write_only` | 纯写 | 磁盘写入、WAL/redo 日志、刷脏 |
| `RUN_INSERT` | `oltp_insert` | 纯插入 | 写入吞吐、索引开销 |
| `RUN_DELETE` | `oltp_delete` | 纯删除 | 删除性能、空间回收 |
| `RUN_UPDATE_INDEX` | `oltp_update_index` | 索引列更新 | B+ 树维护、索引分裂 |
| `RUN_UPDATE_NON_INDEX` | `oltp_update_non_index` | 非索引列更新 | 纯行更新开销，不触发索引维护 |

## 输出报告

测试完成后，在 `reports/` 目录下生成：

```
reports/
├── benchmark_MySQL8.0_20261214_170000.csv   # 汇总报告(CSV，给 compare.sh 用)
├── report_MySQL8.0_20261214_170000.md       # 性能报告(Markdown，含拐点识别+性能建议)
├── optimize_MySQL8.0_20261214_170000.csv    # 自动寻优的拟合过程(仅 ENABLE_AUTO_OPTIMIZE=true 时生成)
├── raw_MySQL8.0_20261214_170000/            # 每个场景/并发档的原始 sysbench 输出
│   ├── 只读点查_t1.log
│   ├── 只读点查_t4.log
│   └── ...
└── compare_20261214_171500.txt              # 对比报告(Markdown)
```

CSV 报告格式：

```
测试场景,并发数,TPS,QPS,平均延迟(ms),P95延迟(ms),错误/秒,重连/秒
只读点查,1,260.92,4174.76,3.83,4.74,0.00,0.00
只读点查,4,2713.85,43421.52,1.47,2.18,0.00,0.00
```

后两列"错误/秒"、"重连/秒"不为 0，说明那一档并发下已经有请求失败/断线重连，
对应的 TPS 数字不代表真实能稳定承受的请求量；`report_*.md` 的性能建议里会专门
提示这种情况。`REPEAT_COUNT>1` 时，这几列都是多次重复测量的中位数。

性能报告(`report_*.md`)除了每个场景的详细结果表格，还包含：
- **拐点识别**：每个场景在哪个并发开始饱和
- **性能建议**：规则化的瓶颈方向提示(写路径瓶颈/索引维护开销/低并发即见顶/出现过失败请求)
- **通用排查方向**：怀疑 CPU/IO/锁竞争/连接数/内存瓶颈时分别该看什么监控指标的固定清单
- **自动寻优(仅 `ENABLE_AUTO_OPTIMIZE=true` 时出现)**：每个场景拟合出的 USL 模型
  σ/κ 系数、理论最优并发、黄金分割精调后实际找到的结果，见 `optimize_*.csv`

某一行跑失败或者解析不到完整指标，不会写进 CSV，只会出现在终端的 WARN/ERROR 提示里，
对应的原始日志在 `raw_*/` 目录下可以查。

## 目录结构

```
dbbench-suite/
├── dbbench.sh          # 主入口脚本
├── compare.sh          # 结果对比工具（也可以通过 dbbench.sh compare 调用）
├── config.conf          # 配置模板（可提交）
├── config.local.conf    # 你的真实配置（自己创建，不进 git）
├── lib/
│   ├── common.sh         # 公共函数：日志、预检查、sysbench 封装、结果解析
│   ├── dashboard.sh      # 实时仪表盘数据落盘 + 启停控制
│   ├── report.sh         # 根据 CSV 生成 Markdown 性能报告
│   └── optimize.sh       # USL模型拟合 + 黄金分割搜索(自动寻优核心算法)
├── dashboard/
│   ├── server.py         # 仪表盘后端(python3 标准库 http.server，无第三方依赖)
│   ├── index.html        # 仪表盘前端(HTML/CSS/JS + Chart.js，不依赖外部 CDN)
│   └── vendor/           # 离线打包的 Chart.js(MIT 协议，含 LICENSE)
├── reports/              # 测试报告输出目录（内容不进 git）
│   └── .live/            # 仪表盘运行期间的实时数据(meta/history/points)，不进 git
├── LICENSE
└── README.md
```

## 常见问题

**Q: 测试前需要手动建库吗？**
A: 需要。sysbench 不会帮你建库，见上面"手动建库"一节。

**Q: MySQL 和 PostgreSQL 的结果能直接对比吗？**
A: 可以对比趋势，但绝对值差异很大，不同数据库的默认配置、锁实现都不一样。
建议同硬件、同配置下对比同一种数据库的不同版本/参数。

**Q: 为什么跑了半天直接报错退出了？**
A: 这是预检查生效了——sysbench 没装、sysbench 没带目标数据库的 driver、
数据库连不上、或者目标库不存在，都会在真正开始压测前直接报错并说明原因，
不会等跑了几十分钟才在中途失败。

**Q: 某一档并发跑挂了，其他档还会继续跑吗？**
A: 会。单个用例失败只会被记一条失败，继续跑剩下的用例，最后给出成功/失败汇总。

**Q: 两次测试的场景/并发梯度配置不一样，还能对比吗？**
A: 能跑，但只有"场景+并发"都能在两份报告里对上的行才会出现在对比表里，
对不上的行会在终端提示并跳过。

**Q: 仪表盘里 TPS/QPS 折线图一直显示"等待采样数据"？**
A: sysbench 是按 `--report-interval`(默认 10 秒)才打印一次周期性进度，如果单档并发的
`TEST_TIME` 比较短(比如只有十几秒)，可能整档测试跑完也就只出现 0~1 个采样点，这种情况
折线图确实没什么好画的，属于正常现象，不是 bug；默认配置 `TEST_TIME=120` 下每档会有
十几个采样点，能看出正常的波动曲线。

**Q: 仪表盘里"性能建议"写的瓶颈原因靠谱吗？**
A: 这是基于本次压测数据的规则化启发式分析(比如写吞吐明显低于读吞吐、低并发就见顶等)，
用来帮你快速定位可能的方向，不是确诊结论，具体原因建议结合服务器 CPU/IO/锁等待等监控
指标进一步核实。

**Q: `ENABLE_AUTO_OPTIMIZE` 的精调结果可信吗？会不会漏掉真正的峰值？**
A: USL 拟合 + 黄金分割搜索的前提是吞吐量-并发曲线在搜索区间内是"单峰"的(先增后减，
没有多个局部高点)。如果真实瓶颈是阶梯式突变(比如连接池大小导致的硬性跳变)，黄金分割
搜索有可能收敛到局部峰而不是全局峰。为了降低这个风险，搜索区间是以"网格实测最佳点"和
"USL理论最优点"两者为锚点各向外扩 30% 划出来的，而不是盲目相信模型——如果两者差异很大，
区间会自动变宽，用真实测试结果去验证，而不是直接采信理论值。报告里"五、自动寻优"一节
的 σ/κ 系数本身也有参考价值：σ 偏大说明确实存在资源竞争，结果更可信；如果 σ/κ 算出来
明显不合常理(比如负数很大、理论最优并发是个离谱的数字)，建议直接看原始网格数据，不要
机械采信精调结果。

## 许可证

MIT，见 [LICENSE](LICENSE)。
