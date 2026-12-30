# dsh-workbuddy-hub

把本机的 **workbuddy2api-hub** 网关打包成 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness)
的 bundle 插件：插件自带网关源码，加载时在回环地址上把网关跑起来，把它的
OpenAI 兼容 `/v1` 端点注册成 DSH 的模型 provider `workbuddy-hub`。

账号来源**只支持一种：扫描本机已登录的 WorkBuddy 桌面客户端**。
OAuth / 浏览器登录、`.info` 文件导入、自定义上游、账号池、签到、积分看板、
定时任务等网关自带功能**都不在插件里重复实现** —— 需要它们时请直接使用原项目。

> 非官方、仅供个人合法授权账号的私有环境研究使用。WorkBuddy 上游协议可能随时变化，
> 插件不保证长期可用；始终以官方客户端为准。

## 它做了什么

```
DSH 设置页「WorkBuddy Hub」卡片
  └─ 扫描桌面客户端 → 回收 at-rest 密钥 → 导入账号（用户点按钮才发生）
        │
        ▼
插件内置网关（python/wb_proxy.py，只监听 127.0.0.1:8799）
        │  OpenAI 兼容 /v1
        ▼
DSH LLM provider 「workbuddy-hub」→ WorkBuddy / CodeBuddy / 私有化上游
```

- **托管网关**：插件启动时自动拉起内置网关；DSH 退出时停掉它。
  数据目录隔离在 `$DSH_HOME/workbuddy-hub/`（默认 `~/.dsh/workbuddy-hub/`），
  不读写你现有的 `workbuddy2api-hub/accounts`。
- **模型目录**：启动后读网关 `/v1/models`（数量随当前出口与桌面客户端产品配置变化，
  含上下文长度、多模态、推理档位），注册为 DSH 模型；网关没起来时先用内置静态目录兜底。
- **设置卡片**：`设置 → WorkBuddy Hub`，只做三件事：看网关状态、扫描桌面客户端、
  逐条/全部导入并刷新模型。

## 环境要求

| 项 | 要求 |
|---|---|
| DSH | 0.1.7-rc.1 ~ 0.3.x（实测 `0.2.1-rc.5` 与 `0.3.0-rc.2`） |
| Python | 3.9+（纯标准库，无 pip 依赖）。插件按 `WORKBUDDY_HUB_PYTHON` → `python3` → `python` → `py -3` 顺序探测 |
| 桌面客户端 | 扫描时需要 WorkBuddy / appaiwork 客户端**正在运行且已登录**（加密凭据的解密密钥只在运行中进程的内存里） |
| 平台 | Windows（桌面扫描依赖进程内存回收）；网关本身跨平台，但本插件只验证了 Windows |

## 安装

插件走 DSH 标准的 profile 依赖 + bundle 机制。以本机开发目录为例：

```powershell
$dsh = "C:\Users\<you>\AppData\Local\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd"

# 方式 A：从打包好的 tarball 安装（推荐）
& $dsh plugin --profile desktop add C:\path\to\dsh-workbuddy-hub-0.2.6.tgz

# 方式 B：从源码目录 link 安装（开发调试）
& $dsh plugin --profile desktop add link:C:\path\to\dsh-workbuddy-hub
```

> **更新插件前先退出 DSH（Windows）**：插件网关旧版以安装目录为 cwd 运行，
> 会让 pnpm 替换目录时报 `EPERM`，留下一个被删了一半、`package.json` 丢失的
> node_modules 目录。更新前退出 DSH；若已经出现「包不可用 / cannot resolve profile
> bundle」，重新执行上面的 `add`（或先删除 `node_modules/dsh-workbuddy-hub` 再
> `dsh plugin --profile desktop install`）即可恢复，账号数据在
> `$DSH_HOME/workbuddy-hub/` 不受影响。

然后把 `dsh-workbuddy-hub` 加进该 profile 的 bundle 列表
（`%USERPROFILE%\.dsh\profiles\desktop\package.json`）：

```json
{
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "...",
        "dsh-workbuddy-hub"
      ]
    }
  }
}
```

重启 DSH（桌面应用或 `dsh web`）后，设置面板左侧会出现 **WorkBuddy Hub**。
也可以不放进 `desktop` profile，另建一个测试 profile 安装验证——见
[`docs/VERIFY.md`](docs/VERIFY.md)。

> **自定义 profile 需要 web 壳。** 新建的 profile 默认只有 `@deepseek-ai/dsh-base`，
> 没有 `webServer` 服务，插件的设置卡片路由不会注册。请把
> `@deepseek-ai/dsh-web-app` 一并加进该 profile 的 `dsh.profile.bundles`。
> 启动命令是 `dsh --profile <name> --port 3099 --no-open`（`dsh --profile <name> web`
> 里的 `web` 会被当成 app 参数）。
>
> 插件也可以做成 npm 包后 `dsh plugin --profile desktop add dsh-workbuddy-hub`
> 安装；本地 `link:` 安装用于开发调试。

## 首次使用

1. 打开 WorkBuddy（或 appaiwork）桌面客户端并保持登录。
2. DSH 设置 → **WorkBuddy Hub**：
   - 顶部状态行显示网关运行中、模型数量、插件版本、端口与账号数；
   - 点 **扫描桌面客户端**；
   - 若提示「凭据已加密」，点 **回收密钥**，成功后会自动重扫；
   - 逐条 **导入**，或点 **全部导入**；
   - 导入成功后模型目录会自动刷新，卡片上的「已入库账号」「可用模型」会跟着更新。
3. 在 DSH 对话输入框的模型选择器里选择 `WorkBuddy Hub` 下的模型即可开始对话。

卡片下半部分固定有三块：

- **已入库账号**：账号已持久化在网关数据目录，DSH 重启后自动加载；
- **可用模型**：provider 当前向 DSH 提供的模型（id、上下文、图片输入、推理、输出上限）；
- **在 DSH 中接入（简要）**：provider id、网关地址、刷新/卸载说明。

扫描是**只读**的：它只读取桌面客户端 `auth/*.info` 文件并（在加密时）从运行中的
客户端进程回收解密密钥，不会修改桌面客户端，也不会自动导入任何账号。
导入动作只在你点击按钮后发生。

### 每次打开 DSH 都要重新扫描/导入吗？

**不需要。** 导入的结果由网关保存在 `$DSH_HOME/workbuddy-hub/accounts/`，
每次 DSH 启动时插件会自动拉起网关并加载这些账号。只有这三种情况才需要再操作一次：

1. 换了/新增了 WorkBuddy 账号（重新扫描 → 导入新账号）；
2. 账号凭据过期（先在桌面客户端重新登录，再扫描/导入）；
3. 你手动删除了 `$DSH_HOME/workbuddy-hub/` 数据目录。

平时打开 DSH 只会看到「网关运行中 + 已入库账号 + 可用模型」，不需要点任何按钮。

## 在 DSH 中接入（配置说明）

插件已经替你写好 provider 注册，**不需要**再改 `settings.yaml` 或 `cordis.patch.yml`：

| 项 | 值 |
|---|---|
| provider id | `workbuddy-hub` |
| 显示名 | `WorkBuddy Hub` |
| 协议 | OpenAI Chat Completions（`openai-completions`） |
| Base URL | `http://127.0.0.1:8799/v1`（仅本机回环） |
| 模型目录 | 网关 `/v1/models`（当前出口的候选模型，导入账号后自动刷新） |
| SDK 用法 | 任意 OpenAI 兼容客户端：`base_url=http://127.0.0.1:8799/v1`（本插件网关无需 API Key，除非你在网关里自行配置） |

使用步骤只有一步：**在对话的模型选择器里选 `WorkBuddy Hub` 下的模型**。
如果模型选择器里没有出现新模型，点卡片上的「刷新」；仍然没有就重启 DSH。

### 设置 →「模型」页里的 WorkBuddy Hub

0.1.3 起插件会把路由声明进 DSH 的 configurable-provider 目录，所以「设置 → 模型」
里会出现 **WorkBuddy Hub** 一行（provider id `workbuddy-hub`）。它的专用配置仍然在
「设置 → WorkBuddy Hub」这张卡片里；模型页那一行点「编辑」只会显示
「高级配置请在配置文件中编辑」的提示，不会提供本插件的字段——这是有意的：
本插件不通过 DSH 的 provider-profile 配置驱动，避免两套配置互相覆盖。

### 模型连不上时先看三种错误

| 现象 | 原因 | 处理 |
|---|---|---|
| **No API key for provider: workbuddy-hub** | pi-ai 即使面对无需鉴权的本地网关，也要求一个非空 API key；0.1.3 及更早版本把它留空，导致每一轮对话在发出请求前就失败（模型列表/选择器正常） | **0.1.4 起已修复**：adapter 固定发送一个本机占位 Bearer（只走回环）。更新并重启 DSH 即可 |
| **`UNSUPPORTED_CONTENT`：pi-ai image input requires the durable attachment service** | ≤0.2.5 的 adapter 没有把 DSH 的图片附件解析钩子（`resolveAttachments` / `resolveImageAccess`）传给 `PiAiAdapter`。带图片的消息在本地就被拒绝，网关根本没收到请求 | **0.2.6 起已修复**：插件用 `ctx.get('attachments')` 读取 DSH 的持久附件，并用 `resolveImageAttachmentAccess` 映射只读路径。更新并重启 DSH 后再发图片 |
| HTTP **503**「no usable account for realm 'intl'」 | 网关当前出口（realm）与已导入账号不一致。默认出口是 `intl`，而桌面客户端可能是 `appaiwork`/`cn` | **0.1.3 起会自动切换**：启动、导入、「刷新」时按已入库账号把出口切到有可用账号的区域。旧版本可先点「刷新」或重启 DSH |
| HTTP **400 / code 11102**「service info not found」或「只在国内版/国际版提供」 | 这个模型在当前出口不可用（同一份目录里并非每个模型都对每个出口开放） | 换一个当前出口可用的模型。`appaiwork` 出口实测可用：`deepseek-v4.1-flash`、`step-5-preview` |

卡片上的「区域」会显示当前出口（国际版 / 国内版 / 私有化 appaiwork），
导入新账号后应自动落在正确区域；多区域账号同时存在时优先切到可用账号最多的区域。

### 模型连通性验证（0.2.0）

每次 DSH 启动、以及卡片上的「刷新 / 重启网关 / 导入账号」之后，插件会对网关
`/v1/models` 里的每个模型发一次**极小真实请求**（`ping`，`max_tokens=8`，并发 4），
把模型分成三类：

| 结果 | 判定 | 处理 |
|---|---|---|
| 2xx | 可用 | 保留在 DSH 模型选择器 |
| 400 / 404（模型级拒绝，如 11102 /「只在国内版提供」） | 不可用 | **从选择器移除**（卡片里可展开看原因） |
| 429 / 5xx / 网络超时 / 401 | 暂无法确认 | 保留，避免把临时限流当成永久失效 |

- 启动时**不阻塞**：先用上次验证结果（`$DSH_HOME/workbuddy-hub/available-models.json`，
  按 realm 区分）立即注册，验证在后台完成后热替换模型列表；卡片顶部会显示「验证模型…」。
- 全部模型都失败时**不会清空选择器**，而是保留上一份目录并记录告警。
- **结果变化时会通知 DSH 刷新模型选择器**：对话窗口只在收到宿主
  `llm/adapters-updated` 拓扑事件后重新拉取模型目录。0.2.1 起插件在目录变化时调用
  `registerAdapter(...).replace([...])` 触发该事件，已打开的对话窗口不会停留在旧列表。
- 实测（appaiwork 出口，0.2.5）：24 个候选里 **12 个可用**、12 个被过滤
  （`hy4-preview-f`、`hy3`、全部 `gpt-*`、`grok-4.7`、`gemini-3.5-flash`，
  以及只在国内版提供的 `minimax-m4`、`minimax-m3.1-flash`）。新增可用：
  `hy4-flash-free`、`space-bunny`、`step-5`、`mimo-v2.6-pro`、`glm-5.4`。
- 想关闭验证（例如不想每次启动消耗这点额度）：patch 配置 `verifyModels: false`。
  代价是选择器会重新显示当前出口不可用的模型。

## 配置

| 配置 | 来源 | 默认 |
|---|---|---|
| 网关端口 | `WORKBUDDY_HUB_PORT` 环境变量（优先）或 patch 配置 `port` | `8799` |
| Python 解释器 | `WORKBUDDY_HUB_PYTHON` 环境变量（优先）或 patch 配置 `pythonPath` | 自动探测 |
| 数据目录 | `WORKBUDDY_HUB_DATA_DIR` 环境变量（优先）或 patch 配置 `dataDir`，缺省 `$DSH_HOME/workbuddy-hub` | — |
| 自动启动 | patch 配置 `autoStart` | `true` |
| 模型连通性验证 | patch 配置 `verifyModels` | `true` |

patch 配置示例（profile 的 `cordis.patch.yml`）：

```yaml
- id: workbuddy-hub
  name: dsh-workbuddy-hub
  config:
    port: 8799
    pythonPath: C:\Python312\python.exe
```

卸载：`dsh plugin --profile desktop remove dsh-workbuddy-hub`，再按需删除
`$DSH_HOME/workbuddy-hub`（会删除已导入的账号数据）。

## 隐私与安全

- 插件自身不落盘任何 token；账号凭据由网关保存在
  `$DSH_HOME/workbuddy-hub/accounts/`（与网关原项目行为一致），删除该目录即重置。
- 设置卡片的 HTTP 路由只接受**回环来源**：远端地址、`Host`（必须是 127.0.0.1 /
  localhost / ::1）、`Origin`、`Forwarded`/`X-Forwarded-For` 五道门禁全部通过才执行；
  因此即使你用 dsh-pocket 之类的隧道把 DSH 暴露到手机，远程也无法调用扫描/导入。
  这是一道 best-effort 门禁（基于 header，与 DSH 自身 `/api` 浏览器信任围栏同级）：
  能挡住常见的透明/半透明隧道与 DNS rebinding，但无法抵御在本机终止 TLS 后
  重写 header 的恶意代理。
- 网关只 bind `127.0.0.1`。
- 卡片与日志不显示 accessToken / refreshToken / 完整 uid；网关日志行中的
  密码/token 会被脱敏。
- 不修改桌面客户端文件，不读取原项目 `workbuddy2api-hub/accounts`。
- 不要把这个插件实例通过反向代理/局域网共享出去：它能导入本机桌面登录态。

## 目录结构

```
dsh-workbuddy-hub/
├── package.json            # DSH bundle 声明（dsh.bundle / dsh.client）
├── cordis.patch.yml        # 把插件插入 profile
├── lib/                    # 宿主端（纯 ESM，无构建）
│   ├── index.js            # 装配：网关生命周期 + provider 注册 + 路由
│   ├── gateway.js          # Python 探测 / spawn / 健康检查 / panel 会话
│   ├── scan.js             # 扫描/回收密钥/导入 的网关 API 封装
│   ├── models.js           # /v1/models → pi-ai Model[]
│   ├── adapter.js          # PiAiAdapter 构造
│   ├── routes.js           # /dsh-workbuddy-hub/api/* 路由
│   └── fallback-models.js  # 网关不可用时的静态模型目录
├── client/client.js        # 浏览器端设置卡片（手写 __ModuleLoader__ bundle）
├── python/                 # 内置网关（由 scripts/bundle-python.mjs 生成，勿手改）
└── scripts/
    ├── bundle-python.mjs   # 从 ../workbuddy2api-hub 同步 Python 网关
    ├── snapshot-models.mjs # 刷新 lib/fallback-models.js
    └── check.mjs           # 包结构自检
```

## 开发与验证

```powershell
cd dsh-workbuddy-hub
node scripts/check.mjs                       # 包结构自检
node --test --test-isolation=none "test/*.test.mjs"   # 服务端单测
node scripts/bundle-python.mjs               # 上游 Python 更新后重新打包
node scripts/snapshot-models.mjs             # 网关模型目录变化后刷新兜底
```

端到端验证（独立 profile、独立端口、不碰桌面 profile）见
[`docs/VERIFY.md`](docs/VERIFY.md)。实现契约见
[`docs/PLUGIN-SPEC.md`](docs/PLUGIN-SPEC.md)。

## 已知限制

- 只支持桌面客户端扫描；账号过期后需要重新登录桌面客户端再扫描/导入。
- 加密凭据依赖桌面客户端运行时内存，客户端没开时无法回收密钥。
- appaiwork 客户端 5.12 起主进程改名为 `appaiwork-app.exe`；插件 0.2.4 起会依次
  尝试 `appaiwork.exe` 与 `appaiwork-app.exe`，无需再手动设置 `WB_ATREST_EXE`。
- DSH 退出后插件网关随之停止；下次启动由插件重新拉起。
- 模型目录来自网关当前激活区域（国内版 / 国际版 / 私有化），多区域账号同时在线
  时以网关的 active realm 为准。
- appaiwork 出口的候选目录读取桌面客户端产品配置缓存
  （`~/.appaiwork/product-snapshots` / `~/.appaiwork/cache`）；客户端未运行或缓存缺失时
  回落到内置静态目录（旧的 17 个模型）。
- 模型验证每轮对每个模型发一次极小请求（`max_tokens=8`）：正常几秒内完成，
  慢网关/推理模型可能到 1 分钟（整体预算 60s，超时按「暂无法确认」保留模型）。
  验证被限流/网络抖动影响时，模型可能短暂保留或延后过滤，下一轮会自动纠正。
- 目前只在 Windows + DSH `0.2.1-rc.5` / `0.3.0-rc.2` 上验证。
- DSH 0.3.0 起 WebServer 路由默认要求登录鉴权；本插件在 0.2.3 起显式声明
  `auth: 'anonymous'`（保留回环 + Host/Origin/Forwarded 门禁），因此卡片路由在
  0.3.0 上依旧可用。

## 许可与致谢

- 本插件：MIT，见 [`LICENSE`](LICENSE)。
- 内置网关来自 [workbuddy2api-hub](https://github.com/BigManUree/workbuddy2api-hub)
  （MIT），版权归其作者与 fork 贡献者；详见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)。
- 插件骨架参考 [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)
  （MIT，Copyright (c) 2026 LaoDing）：借用了 bundle patch / 客户端 bundle 格式 /
  `settings.section` 槽位 / `PiAiAdapter` 构造方式，未复制其业务代码。
