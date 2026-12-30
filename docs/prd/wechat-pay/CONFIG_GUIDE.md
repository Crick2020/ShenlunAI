# 微信支付配置指引（wechat-pay）

> 适用：PC Native 扫码支付（微信支付 API v3）。mock 模式无需本文档任何配置。
> 环境变量模板：[backend/.env.example](../../backend/.env.example)

---

## 填写位置总览（先看这个）

所有配置都是**环境变量**，不是写进代码。分两个场景，填两处：

### A. 生产环境（Render）

`dashboard.render.com` → 选中你的**后端 Web Service** → 左侧 **Environment**，这个页面里有两个区：

| 区域 | 放什么 | 本模块需要的项 |
|---|---|---|
| **Environment Variables** | 纯文本变量，一行一个 Key/Value | `PAY_MOCK`、`WXPAY_MCHID`、`WXPAY_APPID`、`WXPAY_API_V3_KEY`、`WXPAY_SERIAL_NO`、`WXPAY_PRIVATE_KEY_PATH`、`WXPAY_PLATFORM_PUBLIC_KEY_PATH`、`WXPAY_NOTIFY_URL` |
| **Secret Files** | 文件内容（多行 PEM），会挂载成文件 | `apiclient_key.pem`（商户私钥）、`wechatpay_pub.pem`（微信支付公钥） |

点 **Save Changes** 后 Render 自动重新部署，配置才生效。

**Secret Files 的路径规则**：Filename 填什么，运行时就在 `/etc/secrets/` 下出现同名文件。所以：

```
Secret File: apiclient_key.pem   →  WXPAY_PRIVATE_KEY_PATH=/etc/secrets/apiclient_key.pem
Secret File: wechatpay_pub.pem   →  WXPAY_PLATFORM_PUBLIC_KEY_PATH=/etc/secrets/wechatpay_pub.pem
```

> ⚠️ 只有**文件内容**（PEM 全文）放 Secret Files；**文件路径**放 Environment Variables。这两个别搞反——放反了会报"私钥文件不存在"。

### B. 本地测试

项目已内置极简 `.env` 加载（`backend/env_boot.py`），所以本地可以：

```bash
cp backend/.env.example backend/.env
# 编辑 backend/.env 填入真实值
cd backend && PAY_MOCK=false python3 pay_preflight.py
```

`.env` 已被 `.gitignore` 忽略，不会进仓库。**显式 export 的环境变量优先级高于 `.env`**，所以临时覆盖很方便：

```bash
PAY_MOCK=true python3 -m uvicorn main:app --port 8000   # 临时切回 mock
```

> 注：`.env` 只在**本地/自建服务器**生效。Render 上用平台面板，不要指望把 `.env` 提交上去。

### 两个 PEM 文件别搞混

Secret Files 里要传两个文件，来源完全不同：

| 文件名（你自己定） | 是什么 | 从哪来 |
|---|---|---|
| `apiclient_key.pem` | **商户私钥**（证明"你是这个商户"） | 申请商户 API 证书时，证书工具生成的压缩包里的 `apiclient_key.pem` |
| `wechatpay_pub.pem` | **微信支付公钥**（用来验证"消息确实来自微信"） | 商户平台 → 账户中心 → API安全 → 微信支付公钥 → 申请公钥 → 下载公钥 |

> **关键**：`wechatpay_pub.pem` 这个文件名是**你在 Render Secret Files 里自己填的**，微信给你的下载文件不叫这个名字（可能叫 `pub_key.pem` 之类）。名字随意，但必须与 `WXPAY_PLATFORM_PUBLIC_KEY_PATH` 里的路径**完全一致**。

**下载后先确认没拿错文件**：

```bash
head -1 apiclient_key.pem    # 应为 -----BEGIN PRIVATE KEY-----（或 BEGIN RSA PRIVATE KEY）
head -1 wechatpay_pub.pem    # 应为 -----BEGIN PUBLIC KEY-----
```

> **粘贴时务必连头尾行一起复制**：`-----BEGIN ...-----` 与 `-----END ...-----` 这两行不能丢。
> 只粘 base64 正文是常见错误（线上真实踩过）。代码已做兼容（会自动补回头尾行、
> 还原被转义成 `\n` 的换行、把压成一行的 PEM 重新折行），但仍建议粘贴完整 PEM。
> 粘错时 `GET /api/pay/health` 会直接报「无法解析」并附上文件开头内容，便于定位。

- 私钥如果拿到的是 `apiclient_cert.pem`（开头 `BEGIN CERTIFICATE`），那是**商户证书**不是私钥，签名会失败。
- 公钥如果开头是 `BEGIN CERTIFICATE`，说明你拿到的是**平台证书**，此时应改用 `WXPAY_PLATFORM_CERT_PATH` 而不是 `WXPAY_PLATFORM_PUBLIC_KEY_PATH`。

**找不到「微信支付公钥」入口怎么办**：说明该商户号仍在平台证书模式。走 `账户中心 → API安全 → 平台证书` 下载证书文件，放进 Secret Files（如 `platform_cert.pem`），环境变量用 `WXPAY_PLATFORM_CERT_PATH=/etc/secrets/platform_cert.pem`。代码两种模式都支持。

---

## 0. 前置：APPID 绑定商户号 —— ✅ 已完成


> **状态更新（2026-12-14）**：服务号已通过认证，APPID 已绑定到商户号，本节阻塞已解除。
> 下方内容保留作为背景说明与后续换绑参考。

**Native 支付强制要求：商户号必须绑定一个已认证的 APPID**，否则无法发起支付。微信官方（2026-10-22 文档 `pay.weixin.qq.com/doc/v3/merchant/4015614538`）明确，支持绑定的 APPID 类型只有：

| 类型 | 是否可用 |
|---|---|
| **服务号**（企业/组织主体，已微信认证） | ✅ 最常用，推荐 |
| 小程序 | ✅ |
| 移动应用 APP | ✅ |
| 政府/媒体类型公众号 | ✅ |
| 普通订阅号（个人/企业，未认证） | ❌ 不行 |

### APPID 值去哪里复制

`mp.weixin.qq.com → 设置与开发 → 基本配置 → 开发者ID(AppID)`，形如 `wx` 开头的 18 位字符串。填到环境变量 `WXPAY_APPID`。

### 若日后需要换绑或新增

`商户平台 → 产品中心 → APPID账号管理 → 我关联的APPID账号 → 新增授权申请`，填目标 APPID。

> ⚠️ 主体一致性：APPID 的认证主体最好与商户号主体一致，否则绑定可能失败或被风控。

---

## 1. 商户凭据（微信支付商户平台，需超管登录）

登录 `pay.weixin.qq.com`（就是你截图那个平台，用超级管理员账号）。

| 凭据 | 对应环境变量 | 获取路径 |
|---|---|---|
| 商户号 | `WXPAY_MCHID` | 登录后首页顶部 / 账户中心，10 位数字 |
| API v3 密钥 | `WXPAY_API_V3_KEY` | `账户中心 → 账户设置 → API安全 → APIv3密钥 → 设置`（超管操作）。**由商户自己设置一个 32 位字符串**（数字+大小写字母，非微信生成）。官方：设置成功后**不支持查看、仅支持修改重设**，务必先自行保存。须与代码环境变量填的值完全一致，用于解密回调。与 API v2 密钥隔离 |
| 证书序列号 | `WXPAY_SERIAL_NO` | `账户中心 → API安全 → 申请API证书`，按指引用"证书工具"生成 CSR → 粘贴回平台 → 操作密码+短信验证 → 下载证书包。序列号取法见下方 |
| 商户私钥 | `WXPAY_PRIVATE_KEY_PATH` | 上面证书包里的 `apiclient_key.pem`，传到服务器只读目录（如 `/app/certs/`），填**文件路径**不是内容 |
| APPID | `WXPAY_APPID` | 见第 0 节，来自已认证服务号/小程序 |

### 怎么取证书序列号

证书包里那个 `apiclient_cert.pem` 就是商户证书，用 openssl 直接读出序列号：

```bash
openssl x509 -in apiclient_cert.pem -noout -serial
# 输出形如：serial=3A7B9C1D2E4F5A6B7C8D9E0F1A2B3C4D5E6F7A8B
```

`serial=` 后面那串就是 `WXPAY_SERIAL_NO`（大写十六进制，原样填）。

也可以直接在商户平台 `账户中心 → API安全 → 证书管理` 里看到"证书序列号"。

> 注意别把证书文件名里的数字当序列号。`{商户号}_{日期}_cert` 这种命名里，前面那段是**商户号**，不是序列号。


### 验签公钥（二选一，**必配**）

微信回调验签需要微信的公钥，两种来源，填一个即可。**漏配这一项，所有回调都会验签失败。**

| 方式 | 环境变量 | 说明 |
|---|---|---|
| **微信支付公钥**（推荐） | `WXPAY_PLATFORM_PUBLIC_KEY_PATH` | 2026 官方主推，长期有效不用换 |
| 平台证书（传统） | `WXPAY_PLATFORM_CERT_PATH` | 会过期，需定期更换。也可调 `/v3/certificates` 接口获取 |

**微信支付公钥的下载路径**（超管或安全联系人操作）：

1. 商户平台 → `账户中心 → API安全`
2. 点「微信支付公钥」入口 → 「申请公钥」
3. 在公钥详情页点「下载公钥」，得到一个 PEM 文件
4. 同页可以看到**公钥 ID**（形如 `PUB_KEY_ID_xxxxx`）——本项目回调验签不需要它，但请一并记下，日后排查有用

> 代码逻辑：优先用 `WXPAY_PLATFORM_PUBLIC_KEY_PATH`，没配才回退 `WXPAY_PLATFORM_CERT_PATH`。两种方式只能选一种并保持一致，混用会验签失败。

**Render 上传**：同私钥，用 Environment → Secret Files，Filename 填 `wechatpay_pub.pem`，内容粘贴公钥 PEM 全文，运行时路径 `/etc/secrets/wechatpay_pub.pem`。


---

## 2. 公网 HTTPS 回调地址

这个不是去哪找，是**你后端部署后的地址**：

```
https://你的后端域名/api/pay/notify
```

例如 `https://shenlun-backend.onrender.com/api/pay/notify`。要求（微信官方）：

- 公网可访问、HTTPS
- **不能带查询参数**
- 微信服务器能在 5 秒内收到应答（代码已做"先应答、后异步批改"）

**要填两处**：
1. 商户平台 → 你截图那个"开发配置"页 → **Native支付回调链接**栏
2. 环境变量 `WXPAY_NOTIFY_URL`

### 本地测真实回调

本地没有公网地址，用内网穿透（如 ngrok）：

```bash
ngrok http 8000
# 得到 https://xxxx.ngrok-free.app
# 则 WXPAY_NOTIFY_URL=https://xxxx.ngrok-free.app/api/pay/notify
# 同时把这个地址填到商户平台的 Native 回调链接栏
```

### Render 上回调地址

Render 会自动给每个 Web Service 分配 `https://xxx.onrender.com` 域名（见服务页面顶部）。你的后端回调地址就是它加路径：`https://xxx.onrender.com/api/pay/notify`。也可用环境变量 `${RENDER_EXTERNAL_URL}`（Render 内置，值就是 `https://xxx.onrender.com`）拼出，避免写死。

---

## 2.5 Render 部署：上传私钥文件与配置环境变量

> Render 的文件系统是**临时的**（每次部署/重启会重置），所以私钥文件**不能用 SSH 传上去就完事**——重启就没了。正确做法是用 Render 官方的 **Secret Files** 功能，它会把文件内容在运行时挂载到固定路径，且不会进 git。

### 上传私钥文件（用 Secret Files）

1. 打开 `dashboard.render.com` → 选中你的**后端 Web Service**。
2. 左侧点 **Environment**。
3. 找到 **Secret Files** 区 → 点 **+ Add Secret File**。
4. **Filename** 填：`apiclient_key.pem`
   - Render 运行时会把它放到 `/etc/secrets/apiclient_key.pem`
   - 非 Docker 服务还会同时放到服务根目录
5. **Contents** 区：把证书工具生成的私钥文件内容（`-----BEGIN PRIVATE KEY-----` 开头那一整段）**完整粘贴**进去。
6. 点 **Save Changes** → Render 自动重新部署。

> 同理，验签用的微信支付公钥/平台证书也用 Secret Files 上传，比如 filename 填 `wechatpay_pub.pem`。
> 单个服务所有 Secret Files 合计不超过 1 MB，私钥文件远小于此，没问题。

### 配置环境变量路径

同一个 **Environment** 页面的 **Environment Variables** 区，点 **+ Add Environment Variable**，逐条添加：

| Key | Value |
|---|---|
| `PAY_MOCK` | `false` |
| `WXPAY_MCHID` | 你的商户号 |
| `WXPAY_APPID` | 已绑定服务号/小程序的 APPID |
| `WXPAY_API_V3_KEY` | 你设的 32 位密钥 |
| `WXPAY_SERIAL_NO` | 证书序列号 |
| `WXPAY_PRIVATE_KEY_PATH` | **`/etc/secrets/apiclient_key.pem`**（上面 Secret File 的挂载路径）|
| `WXPAY_PLATFORM_PUBLIC_KEY_PATH` | **`/etc/secrets/wechatpay_pub.pem`**（若用公钥验签）|
| `WXPAY_NOTIFY_URL` | `https://你的xxx.onrender.com/api/pay/notify` |
| `GRADE_INTERNAL_URL` | `https://你的xxx.onrender.com`（后端自身对外地址）|
| `PAY_DB_PATH` | 持久磁盘路径（见下方注意）|

也可以把本地 `.env` 用 **Add from .env** 按钮批量导入（`.env` 不要提交 git）。

### ⚠️ 免费套餐与收款：不建议用于真实收款

Render 官方规则（`render.com/docs/free`，2026）：免费 Web 服务**闲置 15 分钟即休眠**，下次请求**冷启动约 1 分钟**；且每次休眠/重启/部署，**本地文件系统的改动全部丢失**。

对支付模块的具体影响：

| 影响 | 说明 | 严重度 |
|---|---|---|
| 订单库丢失 | SQLite 订单/退款记录存在本地文件，休眠即清零。付过款的订单查不到，对账、退款、查单兜底全部失效 | 🔴 致命 |
| 回调超时 | 若用户下单后停留 >15 分钟再付款，服务已休眠，微信回调触发冷启动约 1 分钟，超过 5 秒应答限制，微信重试耗尽则通知丢失 | 🟠 高（典型"下单即付"场景影响小）|
| 用户等待 | 休眠后首个请求（含前端轮询）要等约 1 分钟冷启动 | 🟡 体验差 |

**缓解机制**：代码已内置"主动查单兜底"（`_watch_pending_order`）——回调丢失时会主动查微信订单补单。但注意：订单库若已随休眠丢失，兜底也无从查起。所以**兜底不能替代持久化存储**。

**建议方案**：
- 真实收款请用**付费常驻套餐**（Web Service 最低约 **$7/月**，不休眠），并把 `PAY_DB_PATH` 指向 **Persistent Disk** 或改用 **Render Postgres**（最低付费档约 $6/月；免费 Postgres 30 天过期，不适合生产）。
- 免费套餐**仅用于开发/mock 联调**，不要用于真实收款。
- 回调地址用最终稳定域名，改了要同步改商户平台。

### 决策参考：能否先用免费档、不在意对账？

**不能只按"要不要对账"决策，因为免费档会让自动退款本身失效。** 自动退款链路：

```
支付回调 → 订单写库(PAID) → 异步批改 → 批改失败 → 创建退款单 → 调微信退款 → 退款回调/查单 → REFUNDED
```

免费档下每一步都可能断：回调超时/丢失或直接丢订单库；异步批改后台线程随休眠停摆；**订单库没了就不会触发退款**；退款回调/查单兜底线程也停了。最坏情况：用户付了钱、批改失败、系统却既不知道要退款也没法退款——这是直接的资金/客诉问题，不只是对账。

| 场景 | 可否用免费档 |
|---|---|
| 内部测试、无真实资金、自己模拟用户 | ✅ 可以，先跑通功能 |
| 真实收用户的钱（哪怕不在意对账） | ❌ 不建议，至少升级到常驻套餐 |
| 折中：升级常驻但不挂磁盘 | ⚠️ 消除休眠，但每次部署订单库仍清空；发布新版本就丢已付订单 |

### 成本考量：前期用户量小，要不要等？

成本账（促销价 ¥0.19/¥0.39 每单）：

| 方案 | 成本 | 回本所需单量/月 |
|---|---|---|
| 常驻不挂磁盘 | ~$7/月（≈¥50） | 约 130～260 单 |
| 常驻 + 磁盘/Postgres | ~$7+$6/月（≈¥95+） | 约 245～500 单 |

前期一天几单时，收入确实覆盖不了成本，**从纯成本看"等用户量大再升级"是合理的**。但要权衡：免费档的代价不是钱，是数据可靠性（上面那个"付钱没退款"风险）。早期每个用户都是真金白银，一次负面体验的口碑代价未必比 ¥50/月低。

**推荐分阶段策略**（按用户量/收入增长逐步升级）：

| 阶段 | 做法 | 理由 |
|---|---|---|
| 阶段 1 功能验证 | 免费档 + **mock 模式**（`PAY_MOCK=true`），不收真钱 | 零成本验证全流程，停留久一点把体验打磨好 |
| 阶段 2 小范围真实收款 | 升常驻 $7（**先不挂磁盘**） | 消除最致命的休眠丢单/退款失效；磁盘钱先省，发布时避开有未处理订单 |
| 阶段 3 稳定运营 | 常驻 + 挂磁盘/Postgres | 收入覆盖成本后补齐持久化 |

> 一句话：不要为了早期几单提前花钱，也别在真收钱时还裸奔免费档。阶段 1 可以尽量久；一旦开始真实收款，至少花 ¥50/月买"自动退款可靠 + 不用半夜手动给用户退钱"。

### 免费套餐的其它限制（官方 `render.com/docs/free`）

除休眠外还有：每月 **750 免费实例小时**（耗尽则当月所有免费服务暂停）；Render **随时可能重启**免费服务；出站流量异常高或带宽/构建分钟超限会**暂停服务**（无支付方式时）；仅单实例、无 SSH/Shell（出问题难排查）、不能接收私有网络流量。这些都会让服务在某个瞬间收不到回调或丢订单。

### 升级后能否退回免费？

**能**：Compute → Edit → 选 `free` → Save 随时可改。但有坑：

1. Persistent Disk **只能挂付费服务**——退回免费后磁盘能力失去（数据不可靠，按"会丢"处理）。
2. 退回免费后休眠/丢库限制立刻恢复。
3. 改套餐会触发重新部署（挂磁盘时还有短暂停机）。

> 结论：测试期可升了再降；**一旦挂了磁盘、存了真实订单，别再降回免费**。

### 操作 A：升级到付费常驻套餐（消除休眠）

> 2026 年 8 月起 Render 套餐改名：老的 "Starter" 现在叫 `0.5c-512mb`（0.5 CPU / 512 MB），价格不变。

1. 打开 `dashboard.render.com` → 选中**后端 Web Service**。
2. 左侧点 **Compute**。
3. 在 **Compute** 区点 **Edit**。
4. 选择付费档 **`0.5c-512mb`**（约 $7/月，即原 Starter）→ **Save**。
5. Render 自动触发一次部署；**新套餐在首次部署成功后生效**。

> 升级后服务常驻不休眠。此服务没挂磁盘时切换是零停机的。

### 操作 B：挂 Persistent Disk（保住订单库）

> 只有**付费** Web Service 能挂磁盘；免费档不行。所以先做操作 A。

1. 同一服务的左侧菜单点 **Disk**。
2. 点 **Add disk**（或创建服务时在 Advanced 里加）。
3. 填两项：
   - **Mount path**：填 `/var/data`（一个独立的持久目录，别用保留路径如 `/`、`/etc`、`/opt/render/project/src`）
   - **Size**：选最小可用档（如 1 GB；**磁盘只能扩不能缩**，先选小）
4. 点 **Add disk** → Render 自动重新部署，磁盘挂载生效。

5. 配环境变量：把 `PAY_DB_PATH` 设为磁盘路径下的文件：
   ```
   PAY_DB_PATH=/var/data/pay.db
   ```
   这样订单/退款/事件库就写在持久磁盘里，休眠/重启/部署都不丢。

> 关键：只有写在 **mount path（`/var/data`）之下**的文件才持久；其它路径仍是临时的。`PAY_DB_PATH` 必须指向 `/var/data/...` 才有效。

> 注意：挂了磁盘后，部署会有几秒停机（先停旧实例再起新实例），这是 Render 防止数据损坏的保护机制。磁盘每日自动快照，保留 7 天。

**方案对比**（二选一或都用）：

| 方案 | 成本 | 适合 |
|---|---|---|
| Persistent Disk + SQLite | $7/月套餐 + 磁盘费 | 现有代码零改动，只需配 `PAY_DB_PATH` |
| Render Postgres | $7/月套餐 + $6/月数据库 | 更规范，未来多实例/并发更好；免费 Postgres 30 天过期别用 |

> 当前代码是 sqlite3（`pay_db.py`），走 **Persistent Disk** 最省事——不用改代码。Postgres 需要改数据层，留到以后规模大了再说。

### 验证

部署完成后，去 `/api/pay/orders` 或日志确认服务正常启动；本地用一笔 0.01 元真实支付走完整链路（见第 5 节）。若报"缺少商户凭据"，多半是某个环境变量没填或私钥路径不对——检查 `/etc/secrets/apiclient_key.pem` 是否就是 Secret File 的 filename。

---

## 3. 代码侧配置

### 3.1 安装依赖

真实模式签名验签需要 `cryptography`：

```bash
pip install cryptography
# 并加入 backend/requirements.txt
```

### 3.2 环境变量

复制模板并填写：

```bash
cp backend/.env.example backend/.env   # 本地，注意别提交 .env
```

部署平台（如 Render）则在服务的 **Environment** 面板逐条添加。完整变量说明见模板文件。

关键几个：

| 变量 | 值 |
|---|---|
| `PAY_MOCK` | `false`（切真实） |
| `WXPAY_NOTIFY_URL` | 第 2 节的公网地址 |
| `GRADE_INTERNAL_URL` | 后端自身地址（同机 `http://127.0.0.1:8000`，Render 填对外域名） |
| `PAY_DB_PATH` | 生产务必设为持久磁盘路径，否则重启丢订单！ |

---

## 4. 上线前检查清单

- [ ] 已认证服务号/小程序，APPID 已绑定商户号（第 0 节）——**已完成**
- [ ] Native 支付产品权限已开通——**已开通**
- [ ] H5 支付权限（如需手机端，用户反馈：申请中）
- [ ] 5 项商户凭据齐全并填入环境变量
- [ ] **验签公钥 / 平台证书二选一配置好**（漏配则所有回调验签失败）
- [ ] 公网 HTTPS 回调地址可访问，且已填商户平台 + `WXPAY_NOTIFY_URL`
- [ ] `cryptography` 已安装（已写入 `requirements.txt`，Render 重新部署会自动装）
- [ ] `PAY_MOCK=false`、`PAY_DB_PATH` 指向持久存储
- [ ] **访问 `GET /api/pay/health`，`ready` 必须为 `true`、`problems` 为空**
- [ ] **跑 `python3 pay_preflight.py`，能成功下单拿到 code_url**（证明微信接受你的签名）
- [ ] 用 0.01 元真实小额下单，验证：扫码 → 支付 → 收到回调 → 订单变已支付 → 批改 → 报告展示
- [ ] 验证退款链路（可临时把批改结果设为失败）

---

## 5. 从 mock 切真实的步骤

1. 保持代码不变，只改环境变量：`PAY_MOCK=false` + 填齐凭据。
2. 重启后端（Render 会自动重新部署）。
3. **配置自检**：
   ```bash
   curl -s https://你的域名/api/pay/health
   ```
   返回 `{"ready": true, "problems": []}` 才算配置齐了。`problems` 里会逐条列出缺什么（缺变量、密钥长度不对、私钥文件不存在、回调不是 https、没装 cryptography 等）。
4. **凭据连通性自检**（关键一步）：
   ```bash
   cd backend
   PAY_MOCK=false python3 pay_preflight.py
   ```
   它会用 **1 分钱**调一次真实 Native 下单（不付款会自动过期，**无任何扣款**），验证微信是否接受你的签名、序列号、APPID、回调地址。看到 `✓ 下单成功` 才说明凭据真的可用；失败时会给出常见原因（签名错误 / APPID 未绑定 / 回调地址不合规 / 证书作废）。
5. 用 0.01 元真实支付验证全链路。
6. 若回调收不到：检查商户平台回调链接、防火墙、`WXPAY_NOTIFY_URL` 是否为公网 HTTPS。
   > 兜底：即使回调全丢，后台守护线程会主动查单补单（默认 15 秒一次，TTL 内有效）。
7. 若验签失败：检查公钥/证书配置是否与商户平台一致、证书是否过期、序列号是否匹配。

### 切换前可离线自测的两组测试

不需要真实凭据，本地就能跑，用来确认代码逻辑没坏：

```bash
cd backend

# 1) 密码学逻辑：签名 / 验签 / 回调解密（用自签密钥，不联网）
PAY_MOCK=false /usr/local/bin/python3 test_pay_realcrypto.py

# 2) 全链路 mock 回归：下单→支付→批改→失败退款→查单兜底→关闭后付款
PAY_MOCK=true PAY_DB_PATH=/tmp/pay_e2e.db /usr/local/bin/python3 -m uvicorn main:app --port 8123 &
/usr/local/bin/python3 test_pay_e2e.py http://127.0.0.1:8123
```

> 备注：本机 `python3` 若没有 FastAPI，用 `/usr/local/bin/python3`。



---

## 6. 当前价格

| 题型 | 划线原价 | 限时促销价（实际收款） |
|---|---|---|
| 小题 | ¥0.49 | ¥0.19 |
| 大作文 | ¥0.99 | ¥0.39 |

收款金额在 `backend/wxpay.py` 的 `price_cents()`，前端展示在 `PaymentModal.tsx`。改价时两处要一致（长期方案见需求澄清里的 `pricing_config` 表建议，本期未做）。

---

## 7. 运营查询页（只读）

**入口**：`https://shenlun.zaoxin.fun/?admin=pay`

首次进入需输入运维令牌（对应服务端环境变量 `PAY_ADMIN_TOKEN`），令牌只保存在本机浏览器。

**服务端配置**：在 Render → Environment Variables 添加 `PAY_ADMIN_TOKEN=<32位随机串>`。
未配置时，所有运维接口返回 403（安全默认：运维接口默认关闭）。

**页面能力**：
- 按商户订单号查单：调微信查单接口拿 `trade_state`（权威状态），并显示本地订单状态
- 最近订单列表（本地库）、退款记录、按订单查看事件链

**接口鉴权**：以下接口需带 `X-Admin-Token` 头或 `?token=` 参数：
`GET /api/pay/query/{out_trade_no}`、`GET /api/pay/orders`、`GET /api/pay/refunds`、`GET /api/pay/events`

> 说明：`GET /api/pay/order/{out_trade_no}`（用户前端轮询用）与 `GET /api/pay/health` 保持公开。
>
> **关于商户平台显示「未知」**：那是列表页展示值，不是标准交易状态。以查单接口返回为准——
> `SUCCESS` 才是已收款；`CLOSED` 表示订单已关闭（我们下单设了 15 分钟有效期，超时未付即关闭）。
