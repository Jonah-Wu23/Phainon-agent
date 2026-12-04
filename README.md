# Phainon Agent（白厄 Agent 桌面端）

一个以**白厄（Phainon）**为内置主角、兼具长期记忆、3D 触摸语音陪伴与真实编程执行能力的 Windows 桌面 AI 角色 Agent，并开放支持用户通过 **SillyTavern v2/v3 角色卡 + MMD 模型** 创建自己的角色搭档。

---

## 产品核心形态

同一角色、同一套长期记忆与人格上下文，落在「左侧信纸 + 右侧画架」的统一桌面主窗口中。界面不设模式开关，用户只管和白厄自然说话，由白厄每轮自主决定是否把活交给古代机械，右侧画架随之在三态之间覆笔切换：

| 形态 / 舞台 | 职责与核心体验 | 技术实现 |
| :--- | :--- | :--- |
| **主窗口 · 信纸 (`main`)** | 同一段自然对话流内贯通陪伴与编程委派（工作笺、过程记录、授权笺、失败笺、滑出细节纸 Diff/终端核查、动态情绪头像、输入框小奇美拉、设置与画室） | Tauri v2 + React 19 + Vite |
| **主窗口 · 画架舞台（内嵌三态互斥）** | **静息官图**（启动首帧、省电、只看画与降级兜底）、**陪伴 3D**（默认全身取景，支持触摸、注视、口型、神态和换装）、**并肩像素工坊**（白厄委派后自动切入，与古代机械实时演出十种工作状态，裁决后停留 8 秒自动回 3D，画签随时可手动切） | Three.js / MMD Loader（抽离自 `anima-companion`）与 PixiJS v8 各自模块解耦挂载，单活跃渲染 |
| **可选桌面 3D 伙伴窗 (`stage-3d`)** | 从画架一键弹出为无边框透明桌面伙伴窗，加载同一套 3D 舞台模块；弹出期间主窗画架释放 3D 并退回静息官图 | Tauri v2 可选独立透明窗（像素工坊不再单独开窗） |

---

## 核心架构决策（摘要）

本项目的底层架构在综合评审“全量 DSH 插件包”、“Fork `t3code`”与“自控主壳 + 双驱动执行网关”三种路线后确立（完整裁决与演进说明见 [ADR-001](docs/architecture/ADR-001-architecture-decision.md)）：

1. **自控桌面主壳**：以 `HSR Partner Harness` 的 **Tauri v2 + React + Python Sidecar + SQLite** 架构为蓝本演进，避免 Electron 不透明外壳与封闭插件槽对定制画架舞台与透明桌面伙伴窗的限制。
2. **双脑解耦**：
   - **角色大脑（`DialogueModel`）**：负责第一人称人格装配、世界书注入、长期记忆、委派决策与语音低延迟对话；默认直连标准 API，同时通过极简 DSH 订阅转发桥支持“无 API Key 仅用订阅套餐”的场景。
   - **编程执行大脑（`ExecutionDriver`）**：以隔离进程运行的 **`DshSdkDriver`** 为唯一主力（面向**桌面版 DSH** 运行时：零重复登录复用 `desktop` profile 的 `dsh-chatgpt-subscription` 15 条订阅线路与标准 API，原生对齐四档权限含 `auto-review`，并经轻量插件支持 `/steer` 真·中途插入纠偏与 `/cancel` 优雅取消；保留 `ExecutionDriver` 抽象口供未来按需扩展）。
3. **单一真相源 + 归一化视觉事件流**：Python Sidecar 维护全部业务状态，通过统一 `VisualStageEvent` 驱动主窗画架 3D / 像素工坊、动态情绪头像、输入框小奇美拉与可选 `stage-3d` 伙伴窗；底层切换任意模型或编程 Agent，前端视觉演出层零改动。
4. **内置唯一角色 + 固定助手 + 统一角色包**：内置仅保留白厄，协作助手**固定为「神秘的古代机械」且不可更换**（绑定其他酒馆角色时对接的依然是神秘的古代机械）；通过角色卡 `extensions.phainon_agent` 统一绑定主题色、画架图库、MMD 模型包、情绪头像包、语音配置与可选动态像素素材（非白厄角色的动态像素素材需由用户提供，未提供时默认使用白厄的像素素材）。

---

## 文档导航

- [AGENTS.md](AGENTS.md) — 产品北极星、核心底线、开放探索空间与开发约定
- [PHILOSOPHY.md](PHILOSOPHY.md) — 产品与架构设计哲学
- [docs/README.md](docs/README.md) — 文档总索引
- [docs/architecture/ADR-001-architecture-decision.md](docs/architecture/ADR-001-architecture-decision.md) — 底层架构选型裁决书（含画架内嵌与伙伴窗演进裁决）
- [docs/architecture/system-architecture.md](docs/architecture/system-architecture.md) — 系统分层架构、主窗画架与伙伴窗同步及 `CharacterBundle` 规范
- [docs/architecture/event-and-visual-contract.md](docs/architecture/event-and-visual-contract.md) — `ExecutionDriver`、`DialogueModel` 与统一视觉状态机契约
- [docs/design/easel-letters-main-window.md](docs/design/easel-letters-main-window.md) — 「画架信笺」主窗口设计稿（现行唯一前端依据）
- [docs/design/easel-letters-stages.md](docs/design/easel-letters-stages.md) — 「画架信笺」画架舞台规范（静息官图、陪伴 3D、并肩像素工坊与桌面伙伴窗）
- [docs/design/phainon-persona-and-lore-spec.md](docs/design/phainon-persona-and-lore-spec.md) — 白厄双时间线人格内核、反 AI 八股语言宪法与分层世界书规范
- [docs/plans/EXECUTION-PLAN.md](docs/plans/EXECUTION-PLAN.md) — 从 Phase 0 验证到 Phase 6 打包发布的完整执行计划

---

## 安装与首次运行

当前版本 **0.1.2**（[变更记录](CHANGELOG.md)），安装包在 [Releases](https://github.com/Jonah-Wu23/Phainon-agent/releases) 下载，不随 Git 源码分发。

- **Windows 10/11 x64**：双击 `Phainon_0.1.2_x64-setup.exe`，安装后启动 **Phainon**。
- **Android 8.0 及以上**：安装 `Phainon_0.1.2_android.apk`。先在电脑打开「设置 → 远程」，开启局域网或公网隧道并生成配对码，手机上点「扫码连接」扫二维码，或直接填电脑地址，配对后显示电脑当前打开的信笺。手机只是远程窗口，对话模型和执行仍跑在电脑上，密钥不离开 PC。源码见 [android](android/README.md)。

Windows 安装包自带 Python Sidecar、双时间线官图和情绪头像、白厄与卡厄斯兰那的 3D 模型与动作、白厄参考语音，以及麦田小屋、奇美拉和手机页面。运行时无需安装 Python、Node.js 或 Rust。自选图库可在设置里覆盖内置官图。信纸上的「准备第一封信」可打开项目目录、进入连接设置，也可按需配置图库、3D 模型和声音。

角色对话支持服务商的标准 API 与本地模型。编程执行复用已安装的兼容桌面版 DeepSeek Harness；也可在「设置 → 连接」为它配置标准 API。第三方订阅适配依赖用户自行安装并配置的兼容插件，独立于服务商官方 API。兼容版本见 [DSH 清单](runtimes/dsh/manifest.json)。

应用数据默认存放在 %LOCALAPPDATA%\PhainonAgent。安全模式可打开脱敏诊断和日志目录，也可备份设置与会话库，再重新打开主窗。隔离验收使用 [首次运行脚本](scripts/tauri-with-first-run-reset.ps1)。

## 配置百炼语音与复刻音色

1. 打开「设置 → 声音」，将「语音后端」设为「云端 DashScope」，填写 `DASHSCOPE_API_KEY` 和百炼控制台里当前工作空间的接口地址 `DASHSCOPE_BASE_URL`，例如 `https://llm-xxxxxxxx.cn-beijing.maas.aliyuncs.com/api/v1`。应用从地址识别工作空间和地域。点击「保存语音设置」，再用「检测连通」确认连接，无需重启。
2. 在声音页或画室的「角色音色」中，点击「使用内置白厄样本一键复刻」，也可选择自己有权使用的本地 WAV，或绑定已有的音色 ID。复刻会把参考音频提交到百炼。复刻白厄音色时，默认同时绑定到 3.4 前和 3.4 后；取消勾选后只绑定当前时间线。复刻完成后可点「试听已保存的音色」。

百炼 API Key 保存在本机，在 Windows 上使用 DPAPI 加密。留空会保留已保存的 Key；需要移除时点击「清除密钥」。已有的环境变量配置仍可使用。

## 从源码构建 Windows 安装包

需要 PowerShell 7、Windows x64 Python 3.11+、Node.js 22+、Rust 1.88+ 和 NSIS。开发环境安装测试依赖，使用只含应用、语音依赖与 PyInstaller 的独立构建环境冻结 Sidecar。

```powershell
python -m pip install -e '.[dev]'
npm --prefix desktop ci
python -m venv desktop/src-tauri/target/sidecar-build-venv
$sidecarPython = 'desktop/src-tauri/target/sidecar-build-venv/Scripts/python.exe'
& $sidecarPython -m pip install '.[voice]' 'pyinstaller==6.16.0'
./scripts/release.ps1 -CheckOnly
# 显式暂存并提交通过校验的改动后，从干净的本地 main 运行：
./scripts/release.ps1 -SidecarPython $sidecarPython
```

默认从 `E:\Photo\白厄\官图` 读取 25 张官图及头像原图，从 `%LOCALAPPDATA%\PhainonAgent\characters\phainon` 读取模型、贴图、动作和可选的头像目录。可用 `-BackdropsDir` / `-PhainonAssetsDir` 指定素材来源，`-AllBackdrops` 会附带图库中所有支持的图像。脚本默认从本机的 `HSR Partner Harness` 读取 `phainon_concat.wav`；没有这份文件时，使用 `-PhainonVoiceSample` 指定参考 WAV。原始素材不进入 Git。

[发版脚本](scripts/release.ps1)会把可双击的安装包复制到 `desktop/src-tauri/target/phase6-medium/`。构建目录 `desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/` 下的 `release-manifest.json` 记录交付路径 `deliveryPath`、原始构建路径 `path`、字节数、SHA-256 和对应的 Git 提交。上一版记录保存在同目录的 `release-manifest.prev.json`。

---

## 版权与合规说明

- 本仓库**原创源代码**采用 [Apache-2.0 许可证](LICENSE)。随包组件和上游参考见[第三方声明](THIRD_PARTY_NOTICES.md)。
- 角色“白厄”及相关世界观文本、参考语音与 MMD 模型素材为《崩坏：星穹铁道》非官方同人衍生内容，版权归上海米哈游海渊城科技有限公司 / HoYoverse 及对应模型/动作原作者所有，**严禁商用**，不受代码开源协议覆盖。
- 模型与语音服务均使用用户个人账号凭据，本地存储且仅留存于用户 PC；应用界面明确区分标准 API 与第三方订阅适配通道。
