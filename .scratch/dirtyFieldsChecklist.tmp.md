# 3008 商户工单类型脏数据 - 待补字段清单（2026-12-29 查询）

共 45 条脏数据候选（lastUpdatedBy=carey_jt_000），其中 **1 条已完整**（id=300335），
**44 条仍缺字段**，待手动在后台"工单配置"编辑补齐。

标题（title）均已正确（印尼语翻译），只是 fields 缺失或不全。

## 已完整，无需处理
- id=300335　USDT存款未到账自动化　已有 6/6 字段

## 单候选，直接按下列字段补齐（isLoginForm 已自动纠正，无需手动改）

| id | 工单类型名称 | 标题(id) | 已有/应有 | 缺失字段(type) |
|---|---|---|---|---|
| 300349 | 修改IFSC自动化 | Ubah IFSC - Otomatis | 2/3 | PhoneEmailCaptcha |
| 300348 | 修改IFSC自动化 | Ubah IFSC - Otomatis | 0/3 | BankAccountNumber, IFSC, PhoneEmailCaptcha |
| 300361 | 修改IFSC自动化 | Ubah IFSC - Otomatis | 0/3 | BankAccountNumber, IFSC, PhoneEmailCaptcha |
| 300350 | 修改银行名称自动化 | Otomatisasi Perubahan Nama Bank | 0/3 | BankName, BankAccountNumber, PhoneEmailCaptcha |
| 300351 | 删除银行卡半自动 | Hapus Kartu Bank - Semi-Otomatis | 0/1 | BankAccountNumber |
| 300354 | 其他问题 | Masalah Lain | 0/1 | LongText |
| 300370 | 其他问题 | Masalah Lain | 0/1 | LongText |
| 300373 | 其他问题 | Masalah Lain | 0/1 | LongText |
| 300355 | 修改提现密码自动化 | Ubah Kata Sandi Penarikan - Otomatis | 0/2 | NewWithdrawPassword, PhoneEmailCaptcha |
| 300384 | 修改提现密码自动化 | Ubah Kata Sandi Penarikan - Otomatis | 0/2 | NewWithdrawPassword, PhoneEmailCaptcha |
| 300357 | 取款未到账 | Penarikan Belum Diterima | 0/2 | WithdrawOrderNo, WithdrawAmount |
| 300360 | 存款未到账自动化 | Deposit Belum Diterima - Otomatis | 0/2 | DepositOrderNo, OrderAmount |
| 300365 | 删除USDT半自动 | Hapus USDT - Semi-Otomatis | 0/1 | UsdtAddress |
| 300383 | 新增USDT半自动 | Tambah USDT - Semi-Otomatis | 0/1 | UsdtAddress |
| 300388 | 修改银行信息 | Ubah Informasi Bank | 0/3 | BankName, ImageUpload, TextContent |
| 300392 | USDT存款未到账自动化 | Deposit USDT Belum Diterima - Otomatis | 0/6 | DepositOrderNo, OrderAmount, ImageUpload, PdfUpload, VideoUpload, FileUpload |
| 300391 | USDT存款未到账自动化 | Deposit USDT Belum Diterima - Otomatis | 0/6 | 同上 |
| 300390 | USDT存款未到账自动化 | Deposit USDT Belum Diterima - Otomatis | 0/6 | 同上 |
| 300387 | USDT存款未到账自动化 | Deposit USDT Belum Diterima - Otomatis | 0/6 | 同上 |
| 300389 | USDT取款未到账 | Penarikan USDT Belum Diterima | 0/7 | OrderAmount, ImageUpload, WithdrawOrderNo, UsdtAddress, FileUpload, PdfUpload, VideoUpload |
| 300386 | 忘记会员账号 | Lupa Akun Member | 0/1 | UserName |
| 300377 | 忘记会员账号 | Lupa Akun Member | 0/1 | UserName |
| 300385 | 会员账号解冻半自动 | Buka Blokir Akun Member - Semi-Otomatis | 0/1 | UserName |
| 300381 | 删除电子钱包半自动 | Hapus E-Wallet - Semi-Otomatis | 0/1 | EWallet |
| 300374 | 删除电子钱包自动化 | Hapus E-Wallet - Otomatis | 0/1 | EWallet |
| 300380 | 删除银行卡自动化 | Hapus Kartu Bank - Otomatis | 0/2 | BankAccountNumber, PhoneEmailCaptcha |
| 300379 | 删除USDT自动化 | Hapus USDT - Otomatis | 0/2 | UsdtAddress, PhoneEmailCaptcha |
| 300378 | 修改真实姓名半自动 | Ubah Nama Asli - Semi-Otomatis | 0/1 | RealName |
| 300376 | 删除PIX自动化 | Hapus PIX - Otomatis | 0/3 | PixAccount, PixType, PhoneEmailCaptcha |
| 300375 | 修改提现密码半自动化 | Ubah Kata Sandi Penarikan - Semi-Otomatis | 0/1 | NewWithdrawPassword |

## 多候选（同一 workOrderTypeId 有"已登录/未登录"两版本），按标题后缀区分

标题带 "**Sudah Masuk**" = 已登录版本；标题带 "**Belum Masuk**" = 未登录版本。

| id | 标题(id) | 判定版本 | 应有字段 |
|---|---|---|---|
| 300353 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300359 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300364 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300363 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300362 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300366 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300372 | ...Belum Masuk | 未登录 | UserName, LongText |
| 300369 | ...Sudah Masuk | 已登录 | LongText |
| 300368 | ...Sudah Masuk | 已登录 | LongText |
| 300367 | ...Sudah Masuk | 已登录 | LongText |
| 300371 | ...Sudah Masuk | 已登录 | LongText |
| 300356 | 修改登录密码半自动 ...Belum Masuk | 未登录 | UserName, NewPassword |
| 300358 | 修改登录密码半自动 ...Sudah Masuk | 已登录 | NewPassword |
| 300382 | 修改登录密码半自动 ...Belum Masuk | 未登录 | UserName, NewPassword |

## 已知坑点（供手动操作时参考）

- **id=300349 实测异常**：这条记录已有 BankAccountNumber + IFSC 两个真实字段，
  k6 脚本尝试追加第 3 个新字段 PhoneEmailCaptcha（payload 里"2个已有真实id
  字段 + 1个id:0新字段"）时报错 `{"code":11,"msg":"Database exception",
  "msgCode":181}`，与此前"1个已有+1个新"能成功的验证结果矛盾，原因待查
  （可能跟字段总数、字段顺序、或 PhoneEmailCaptcha 这个特定类型有关）。
  这正是本次需要用户手动操作+拦截抓包来验证的核心问题。
