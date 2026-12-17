<p align="center">
  <img src="desktop/src-tauri/icons/icon.png" alt="Phainon Agent" width="112" />
</p>

<h1 align="center">Phainon Agent · 桌面 AI 伴侣</h1>

<p align="center">在白厄的画室写信，或去景元的云庭棋室坐一会儿。</p>

开发版 v0.2.0 可从标题栏的角色名打开收藏册。选择角色后可以继续当前项目的最近会话，也可以另起一段对话。执行期间请回到原会话处理审批。白厄与景元共享普通时间线里的项目进展，私人记忆留在各自的时间线里。

内置角色由 [角色清单](config/characters) 注册。景元的 [浮生棋局](docs/design/jingyuan-floating-chessboard.md) 支持云庭昼和灯下夜。模型、动作与参考声音由本地打包环境提供，源码仓库不含这些素材。

<p align="center">
  <a href="https://github.com/Jonah-Wu23/Phainon-agent/releases/tag/v0.1.8"><img src="https://img.shields.io/badge/version-v0.1.8-E8B25C" alt="Version 0.1.8" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Android-2F5D50" alt="Windows x64 | Android" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-5B6C8F" alt="Apache License 2.0" /></a>
  <a href="https://jonah-wu23.github.io/Phainon-agent/"><img src="https://img.shields.io/badge/site-jonah--wu23.github.io-E8B25C" alt="Product site" /></a>
</p>

<p align="center">
  <a href="https://jonah-wu23.github.io/Phainon-agent/">项目介绍网站</a> ·
  <a href="https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.1.8/Phainon_0.1.8_x64-setup.exe">Windows 0.1.8</a> ·
  <a href="https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.1.8/Phainon_0.1.2_android.apk">Android 0.1.2</a> ·
  <a href="CHANGELOG.md">变更记录</a> ·
  <a href="docs/README.md">文档总索引</a>
</p>

平时，白厄在印象派外光的画架里陪你聊天，拥有长期记忆与 3D 触摸语音互动。你只和他说话；聊到想做的事，他会在同一段对话里把任务交给古代机械，在这台电脑上真实做完，再用自己的口吻把目标、过程和结果讲给你听。代码改动与终端输出留在信纸上，不需要换工具，也不需要学提示词。除了内置的白厄，你也可以导入 SillyTavern v2/v3 角色卡与 MMD 模型，创建自己的角色搭档。

<p align="center">
  <a href="https://jonah-wu23.github.io/Phainon-agent/media/promo-v2.mp4">
    <img src="docs/assets/readme-promo.gif" alt="印象派外光画风中的白厄在画架信笺里陪用户聊天，并在同一段对话里修好采样率问题后用白厄的口吻讲结果" width="720" />
  </a>
</p>

<p align="center"><a href="https://jonah-wu23.github.io/Phainon-agent/media/promo-v2.mp4">看白厄把这件事做完（50 秒完整宣传片）</a></p>

## 安装与首次运行

Windows 桌面版 **0.1.8** 在「设置 → 连接」分别显示文字回复、执行会话和只读工具的检测结果。展开结果即可查看详情。编程执行和订阅对话需要 DeepSeek Harness 0.3.0-rc.2 或 0.3.0-rc.3。第三方订阅插件支持 1.41.1 至 1.47.0 正式版。使用更早版本时请先更新相应组件。详见[运行时说明](runtimes/dsh/README.md)和[变更记录](CHANGELOG.md)。

使用 0.1.4 至 0.1.7 时，打开「设置 → 软件更新」即可升级，下载支持暂停和续传。安装前请先完成当前任务和审批。使用 0.1.3 时，请下载下方 Windows 安装包手动升级。Android 远程端沿用 0.1.2，已安装的用户无需重装。

| 平台               | 安装包                                                       | 大小      | SHA-256                                                      |
| :----------------- | :----------------------------------------------------------- | :-------- | :----------------------------------------------------------- |
| Windows 10/11 x64  | [`Phainon_0.1.8_x64-setup.exe`](https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.1.8/Phainon_0.1.8_x64-setup.exe) | 270.90 MB | `f93d11bd34b965dafef21e36cbca451a1c635e90813425e2bc879f33306e139d` |
| Android 8.0 及以上 | [`Phainon_0.1.2_android.apk`](https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.1.8/Phainon_0.1.2_android.apk) | 1.94 MB   | `15805197051d225a87f860ce80aaf2ab0bcdde4af9f7a338783669338ffe886a` |

Windows 端双击 `Phainon_0.1.8_x64-setup.exe` 安装后即可启动 Phainon。安装包自带 Python Sidecar、双时间线官图和情绪头像、白厄与卡厄斯兰那的 3D 模型与动作、白厄参考语音，以及麦田小屋、奇美拉和手机页面，运行时无需安装 Python、Node.js 或 Rust。桌面应用会验证更新包签名。安装包没有商业代码签名证书，手动安装时可用上表的 SHA-256 核对文件。

首次启动后，点击信纸上的「准备第一封信」可打开本地项目目录并进入连接设置，也可按需调整图库、3D 模型和声音，或用自选图库覆盖内置官图。角色对话支持服务商的标准 API 与本地模型；编程执行复用本机已安装的兼容桌面版 DeepSeek Harness，也可在设置里的「连接」页为它配置标准 API。第三方订阅适配依赖用户自行安装并配置的兼容插件，独立于服务商官方 API，兼容版本见 [DSH 清单](runtimes/dsh/manifest.json)。

Android 端安装 `Phainon_0.1.2_android.apk` 后，先在电脑打开设置里的「远程」页，开启局域网或公网隧道并生成二维码与配对码。手机点「扫码连接」或直接填写电脑地址，配对后即可同步查看电脑当前打开的信笺，支持回信、听语音和远程审批。手机作为电脑的远程窗口运行，对话模型与编程执行仍留在电脑上，API 密钥不离开 PC。客户端源码说明见 [android](android/README.md)。

应用数据默认存放在 `%LOCALAPPDATA%\PhainonAgent`。安全模式可打开脱敏诊断和日志目录，也可备份设置与会话库后再重新打开主窗。隔离验收使用 [首次运行脚本](scripts/tauri-with-first-run-reset.ps1)。

## 配置百炼语音与复刻音色

1. 打开设置里的「声音」页，将「语音后端」设为「云端 DashScope」，填写 `DASHSCOPE_API_KEY` 和百炼控制台里当前工作空间的接口地址 `DASHSCOPE_BASE_URL`，例如 `https://llm-xxxxxxxx.cn-beijing.maas.aliyuncs.com/api/v1`。应用会从地址识别工作空间和地域。点击「保存语音设置」，再用「检测连通」确认连接，无需重启。
2. 在声音页或画室的「角色音色」中，点击「使用内置白厄样本一键复刻」，也可选择自己有权使用的本地 WAV，或绑定已有的音色 ID。复刻会把参考音频提交到百炼。复刻白厄音色时，默认同时绑定到 3.4 前和 3.4 后，取消勾选后只绑定当前时间线。复刻完成后可点「试听已保存的音色」。

百炼 API Key 保存在本机，在 Windows 上使用 DPAPI 加密。留空会保留已保存的 Key，需要移除时点击「清除密钥」。已有的环境变量配置仍可使用。

## 画架信笺与三种舞台

同一角色、同一套长期记忆与人格上下文落在「左侧信纸 + 右侧画架」的桌面主窗口中。用户直接和白厄自然交谈，由白厄每轮自主决定是否把任务交给神秘的古代机械，右侧画架随之在三种舞台状态之间覆笔切换：

| 形态与舞台                        | 职责与交互体验                                               | 技术实现                                                     |
| :-------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| 主窗口 · 信纸 (`main`)            | 同一段自然对话流内承载陪伴交流与编程委派，包含工作笺、过程记录、授权笺、失败笺、滑出细节纸 Diff 与终端核查、动态情绪头像、输入框小奇美拉、设置与画室 | Tauri v2 + React 19 + Vite                                   |
| 主窗口 · 画架舞台（内嵌三态互斥） | 静息官图负责启动首帧、省电、只看画与降级兜底；陪伴 3D 默认全身取景，支持触摸、注视、口型、神态和换装；并肩像素工坊在白厄委派后自动切入，与古代机械实时演出十种工作状态，裁决后停留 8 秒自动回 3D，画签随时可手动切换 | Three.js / MMD Loader（抽离自 `anima-companion`）与 PixiJS v8 模块解耦挂载，单活跃渲染 |
| 可选桌面 3D 伙伴窗 (`stage-3d`)   | 从画架一键弹出为无边框透明桌面伙伴窗，加载同一套 3D 舞台模块；弹出期间主窗画架释放 3D 并退回静息官图 | Tauri v2 可选独立透明窗（像素工坊不再单独开窗）              |

## 底层架构决策

本项目在综合评审「全量 DSH 插件包」、「Fork `t3code`」与「自控主壳 + 双驱动执行网关」三种路线后确立底层架构，完整裁决与演进说明见 [ADR-001](docs/architecture/ADR-001-architecture-decision.md)。

### 自控桌面主壳

以 `HSR Partner Harness` 的 Tauri v2、React、Python Sidecar 与 SQLite 架构为蓝本演进，直接控制定制画架舞台与无边框透明桌面伙伴窗。

### 双脑解耦

角色大脑（`DialogueModel`）负责第一人称人格装配、世界书注入、长期记忆、委派决策与语音低延迟对话，默认直连标准 API，同时通过极简 DSH 订阅转发桥支持「无 API Key 仅用订阅套餐」的场景。

从源码运行 0.1.8 时，请使用桌面版 DSH `0.3.0-rc.2` 或 `0.3.0-rc.3`。编程执行通过独立进程中的 `DshSdkDriver` 连接 DSH，可使用标准 API 或复用桌面登录状态。第三方订阅插件支持 1.41.1 至 1.47.0 的正式版。在「设置 → 连接」读取本机线路，勾选「只看当前选择」即可核对对话和执行模型。检测文字连通后可单独检测执行会话，使用「只读工具检测」核对真实工具调用。权限沿用 DSH 原生四档设置。任务执行期间可用 `/steer` 补充指令，或用 `/cancel` 取消任务。

### 统一状态与视觉事件流

Python Sidecar 维护全部业务状态，通过统一 `VisualStageEvent` 驱动主窗画架 3D、像素工坊、动态情绪头像、输入框小奇美拉与可选 `stage-3d` 伙伴窗。底层切换模型或编程 Agent 时，前端视觉演出层无需改动。

### 内置角色、固定助手与角色包

内置角色仅保留白厄，协作助手固定为「神秘的古代机械」且不可更换（绑定其他酒馆角色时对接的依然是神秘的古代机械）。通过角色卡 `extensions.phainon_agent` 统一绑定主题色、画架图库、MMD 模型包、情绪头像包、语音配置与可选动态像素素材；非白厄角色的动态像素素材需由用户提供，未提供时默认使用白厄的像素素材。

## 文档导航

| 文档                                                         | 内容说明                                                     |
| :----------------------------------------------------------- | :----------------------------------------------------------- |
| [AGENTS.md](AGENTS.md)                                       | 产品北极星、核心底线、开放探索空间与开发约定                 |
| [PHILOSOPHY.md](PHILOSOPHY.md)                               | 产品与架构设计哲学                                           |
| [docs/README.md](docs/README.md)                             | 文档总索引                                                   |
| [docs/architecture/ADR-001-architecture-decision.md](docs/architecture/ADR-001-architecture-decision.md) | 底层架构选型裁决书（含画架内嵌与伙伴窗演进裁决）             |
| [docs/architecture/system-architecture.md](docs/architecture/system-architecture.md) | 系统分层架构、主窗画架与伙伴窗同步及 `CharacterBundle` 规范  |
| [docs/architecture/event-and-visual-contract.md](docs/architecture/event-and-visual-contract.md) | `ExecutionDriver`、`DialogueModel` 与统一视觉状态机契约      |
| [docs/design/easel-letters-main-window.md](docs/design/easel-letters-main-window.md) | 「画架信笺」主窗口设计稿（现行唯一前端依据）                 |
| [docs/design/easel-letters-stages.md](docs/design/easel-letters-stages.md) | 「画架信笺」画架舞台规范（静息官图、陪伴 3D、并肩像素工坊与桌面伙伴窗） |
| [docs/design/phainon-persona-and-lore-spec.md](docs/design/phainon-persona-and-lore-spec.md) | 白厄双时间线人格内核、反 AI 八股语言宪法与分层世界书规范     |
| [docs/plans/EXECUTION-PLAN.md](docs/plans/EXECUTION-PLAN.md) | 从 Phase 0 验证到 Phase 6 打包发布的完整执行计划             |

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

## 版权与合规说明

本仓库原创源代码采用 [Apache-2.0 许可证](LICENSE)，随包组件和上游参考见[第三方声明](THIRD_PARTY_NOTICES.md)。

角色「白厄」及相关世界观文本、参考语音与 MMD 模型素材为《崩坏：星穹铁道》非官方同人衍生内容，版权归上海米哈游海渊城科技有限公司 / HoYoverse 及对应模型与动作原作者所有，严禁商用，不受代码开源协议覆盖。

模型与语音服务均使用用户个人账号凭据，本地存储且仅留存于用户 PC；应用界面明确区分标准 API 与第三方订阅适配通道。
