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
├── benchmark_MySQL8.0_20261214_170000.csv   # 汇总报告
├── raw_MySQL8.0_20261214_170000/            # 每个场景/并发档的原始 sysbench 输出
│   ├── 只读点查_t1.log
│   ├── 只读点查_t4.log
│   └── ...
└── compare_20261214_171500.txt              # 对比报告(Markdown)
```

CSV 报告格式：

```
测试场景,并发数,TPS,QPS,平均延迟(ms),P95延迟(ms)
只读点查,1,260.92,4174.76,3.83,4.74
只读点查,4,2713.85,43421.52,1.47,2.18
```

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
│   └── common.sh         # 公共函数：日志、预检查、sysbench 封装、结果解析
├── reports/              # 测试报告输出目录（内容不进 git）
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

## 许可证

MIT，见 [LICENSE](LICENSE)。
