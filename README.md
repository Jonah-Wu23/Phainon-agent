<p align="center">
  <img src="desktop/src-tauri/icons/icon.png" alt="Phainon Agent" width="112" />
</p>

<h1 align="center">Phainon Agent · 桌面 AI 伴侣</h1>

<p align="center">在白厄的画室写信，去景元的云庭棋室坐坐，或上天台和流萤一起等晚霞。</p>

<p align="center">
  <a href="https://github.com/Jonah-Wu23/Phainon-agent/releases/tag/v0.2.3"><img src="https://img.shields.io/badge/version-v0.2.3-E8B25C" alt="Version 0.2.3" /></a>
  <img src="https://img.shields.io/badge/platform-Windows%20x64%20%7C%20Android-2F5D50" alt="Windows x64 | Android" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-5B6C8F" alt="Apache License 2.0" /></a>
  <a href="https://jonah-wu23.github.io/Phainon-agent/"><img src="https://img.shields.io/badge/site-jonah--wu23.github.io-E8B25C" alt="Product site" /></a>
</p>

<p align="center">
  <a href="https://jonah-wu23.github.io/Phainon-agent/">项目介绍网站</a> ·
  <a href="https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.2.3/Phainon_0.2.3_x64-setup.exe">Windows 0.2.3</a> ·
  <a href="https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.2.3/Phainon_0.2.0_android.apk">Android 0.2.0</a> ·
  <a href="CHANGELOG.md">变更记录</a> ·
  <a href="docs/README.md">文档总索引</a>
</p>

Phainon Agent 把聊天和电脑上的项目放在同一封信里。平时，角色在右侧的 3D 画架上陪你说话。聊到想做的事，角色可以把任务交给自己的助手。画架随即切到像素工坊，你可以在左侧信纸上查看进度、处理授权，展开工作笺核对代码改动和终端输出。

## 去流萤的秘密基地

点击窗口左上角的角色名，翻开**角色收藏册**。找到流萤，点击「开始新会话」。第一次到天台时是「秘密基地 · 暮霞」，点击角色名旁的主题名就能换到「流光」。换光后可以接着聊，聊天记录和记忆都留在原处。

试着把项目目录打开，问她「帮我看看这个项目怎么启动，先读一下 README」。当流萤派出萤火无人机时，画架会切到像素天台。等她回信，你也可以打开工作笺，看看无人机读了哪些文件。

| 角色 | 像素工坊 | 编程助手 | 信笺旁的伙伴 |
| --- | --- | --- | :---: |
| [白厄](config/characters/phainon/character.yaml) · 默认 | 麦田小屋 | 神秘的古代机械 | <img src="assets/characters/phainon/pixel/composer_pet/idle_1.gif" width="60" alt="小奇美拉"> |
| [景元](config/characters/jingyuan/character.yaml) | [云庭棋室](docs/design/jingyuan-floating-chessboard.md) | 工造司机巧 | <img src="assets/characters/jingyuan/pixel/composer_pet/idle.gif" width="60" alt="咪咪"> |
| [流萤](config/characters/firefly/character.yaml) | 秘密基地 | 萤火无人机 | <img src="assets/characters/firefly/pixel/composer_pet/idle.gif" width="60" alt="萤火无人机"> |

回到收藏册，可以继续该角色在当前项目的最近会话。白厄的「逐火少年」时间线与景元、流萤共享项目记忆，各自的私人记忆按角色和时间线分开保存。白厄的「负世破晓」使用独立记忆域。任务执行中，请回到原会话处理审批。

<p align="center">
  <a href="https://jonah-wu23.github.io/Phainon-agent/media/promo-v2.mp4">
    <img src="docs/assets/readme-promo.gif" alt="印象派外光画风中的白厄在画架信笺里陪用户聊天，并在同一段对话里修好采样率问题后用白厄的口吻讲结果" width="720" />
  </a>
</p>

<p align="center"><a href="https://jonah-wu23.github.io/Phainon-agent/media/promo-v2.mp4">看白厄把这件事做完（50 秒完整宣传片）</a></p>

## 安装与首次运行

已安装 Windows 0.1.4 至 0.2.2 的用户，可在「设置 → 软件更新」升级到 **0.2.3**。下载支持暂停和续传。安装前请先完成当前任务和审批。使用 0.1.3 时，请下载下方 Windows 安装包手动升级。

| 平台               | 安装包                                                       | 大小      | SHA-256                                                      |
| :----------------- | :----------------------------------------------------------- | :-------- | :----------------------------------------------------------- |
| Windows 10/11 x64  | [`Phainon_0.2.3_x64-setup.exe`](https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.2.3/Phainon_0.2.3_x64-setup.exe) | 289.27 MB | `557e7798f003c618ad252d35c3c89b8f5c636429b3f2720c32a169cbd5520a58` |
| Android 8.0 及以上 | [`Phainon_0.2.0_android.apk`](https://github.com/Jonah-Wu23/Phainon-agent/releases/download/v0.2.3/Phainon_0.2.0_android.apk) | 1.94 MB   | `cb3fb1abfc5e9719b22a98393b927425a030186f374cde100c1561f347140d69` |

Windows 端双击 `Phainon_0.2.3_x64-setup.exe` 即可安装。三位内置角色的 3D 舞台和像素工坊随包提供，运行时无需安装 Python、Node.js 或 Rust。桌面应用会验证更新包签名。安装包没有商业代码签名证书，手动安装时可用上表的 SHA-256 核对文件。

首次启动后，点击信纸上的「准备第一封信」可打开本地项目目录并进入连接设置，也可按需调整图库、3D 模型和声音，或用自选图库覆盖内置官图。角色对话支持服务商的标准 API 与本地模型；编程执行复用本机已安装的兼容桌面版 DeepSeek Harness，也可在设置里的「连接」页为它配置标准 API。第三方订阅适配依赖用户自行安装并配置的兼容插件，独立于服务商官方 API，兼容版本见 [DSH 清单](runtimes/dsh/manifest.json)。

Android 继续使用 0.2.0，已安装该版的用户无需重新配对。从更早版本升级时，因签名变更，请先卸载旧版，再安装 `Phainon_0.2.0_android.apk` 并重新扫码配对。会话、记忆和任务执行都在电脑上。打开电脑设置里的「远程」页，开启局域网或公网隧道并生成二维码与配对码。手机点「扫码连接」或直接填写电脑地址，配对后即可同步查看电脑当前打开的信笺，支持回信、听语音和远程审批。客户端源码说明见 [android](android/README.md)。

应用数据默认存放在 `%LOCALAPPDATA%\PhainonAgent`。安全模式可打开脱敏诊断和日志目录，也可备份设置与会话库后再重新打开主窗。隔离验收使用 [首次运行脚本](scripts/tauri-with-first-run-reset.ps1)。

## 配置百炼语音与复刻音色

1. 打开设置里的「声音」页，将「语音后端」设为「云端 DashScope」，填写 `DASHSCOPE_API_KEY` 和百炼控制台里当前工作空间的接口地址 `DASHSCOPE_BASE_URL`，例如 `https://llm-xxxxxxxx.cn-beijing.maas.aliyuncs.com/api/v1`。应用会从地址识别工作空间和地域。点击「保存语音设置」，再用「检测连通」确认连接，无需重启。
2. 先在收藏册选中想配音的角色，再到「设置 → 声音 → 角色音色」点击「使用内置语音样本一键复刻」。复刻会把当前角色的参考音频提交到你的百炼工作空间。也可以选择有权使用的本地 WAV，或绑定已有的音色 ID。
3. 流萤的音色绑定到「匹诺康尼 · 秘密基地」，暮霞和流光共用。白厄可勾选「同时绑定到 3.4 前与 3.4 后」。完成后点击「试听已保存的音色」。

百炼 API Key 保存在本机，在 Windows 上使用 DPAPI 加密。留空会保留已保存的 Key，需要移除时点击「清除密钥」。已有的环境变量配置仍可使用。

## 画架信笺与三种舞台

每轮由当前角色决定是否委派。画架跟随会话状态切换，信纸始终保留在左侧。

| 形态与舞台                        | 职责与交互体验                                               | 技术实现                                                     |
| :-------------------------------- | :----------------------------------------------------------- | :----------------------------------------------------------- |
| 主窗口 · 信纸 (`main`) | 在对话里跟进任务与授权，展开细节纸查看 Diff 和终端记录。头像和输入框旁的伙伴随角色切换 | Tauri v2 + React 19 + Vite |
| 主窗口 · 画架舞台 | 载入和省电时显示静息画。3D 舞台支持触摸、注视与语音口型。委派时切到当前角色的像素工坊 | Three.js / MMD Loader 与 PixiJS v8 分开加载，同一时间只运行一套舞台 |
| 可选桌面 3D 伙伴窗 (`stage-3d`)   | 从画架一键弹出为无边框透明桌面伙伴窗，加载同一套 3D 舞台模块；弹出期间主窗画架释放 3D 并退回静息官图 | Tauri v2 可选独立透明窗（像素工坊不再单独开窗）              |

## 底层架构决策

本项目在综合评审「全量 DSH 插件包」、「Fork `t3code`」与「自控主壳 + 双驱动执行网关」三种路线后确立底层架构，完整裁决与演进说明见 [ADR-001](docs/architecture/ADR-001-architecture-decision.md)。

### 自控桌面主壳

以 `HSR Partner Harness` 的 Tauri v2、React、Python Sidecar 与 SQLite 架构为蓝本演进，直接控制定制画架舞台与无边框透明桌面伙伴窗。

### 双脑解耦

角色大脑（`DialogueModel`）负责第一人称人格装配、世界书注入、长期记忆、委派决策与语音低延迟对话，默认直连标准 API，同时通过极简 DSH 订阅转发桥支持「无 API Key 仅用订阅套餐」的场景。

本分支的编程执行和订阅对话使用桌面版 DSH `0.3.0-rc.4` 至 `0.4.0-rc.1` 的 RC 版。选择 0.4.0-rc.1 时请将第三方订阅插件升级至 2.9.1。保留插件 1.55.0 时请选择 0.3.0-rc.4。编程执行通过独立进程中的 `DshSdkDriver` 连接 DSH，可使用标准 API 或复用桌面登录状态。详见[运行时说明](runtimes/dsh/README.md)。

在「设置 → 连接」用空格分开线路名和模型名即可组合搜索。「一键检测对话与工具」会逐项检查文字回复、只读会话和工具调用，失败项可以单独重试。权限沿用 DSH 原生四档设置。任务执行期间可用 `/steer` 补充指令，或用 `/cancel` 取消任务。

### 统一状态与视觉事件流

Python Sidecar 维护会话与任务状态。主窗、工坊和可选的 `stage-3d` 伙伴窗通过 `VisualStageEvent` 接收事件，按当前角色包呈现动作与反馈。

### 内置角色与导入角色

内置角色在[各自的清单](config/characters)里声明时间线、主题和助手。你也可以导入 SillyTavern v2/v3 角色卡与 MMD 模型，搭配自己的头像和语音。应用把这些扩展保存在 `extensions.phainon_agent`。导入角色委派给神秘的古代机械。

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

景元和流萤的本地素材分别放在 `assets/characters/jingyuan/` 和 `assets/characters/firefly/`。正式打包前需备齐 `models/default/` 中的模型与绑定配置、`motions/` 下的动作与清单，以及 `reference_voices/<角色 ID>.wav`。具体路径见[素材收集脚本](scripts/stage-bundled-assets.ps1)。

[发版脚本](scripts/release.ps1)会把可双击的安装包复制到 `desktop/src-tauri/target/phase6-medium/`。构建目录 `desktop/src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/` 下的 `release-manifest.json` 记录安装包路径、字节数、SHA-256 和对应的 Git 提交。正式发布后，[归档脚本](scripts/archive-release.ps1)按 GitHub Release 核验六份附件，保存在主工作区的 `deliverables/v<版本号>/`。详见[发版流程](scripts/release-task.md)。

## 版权与合规说明

本仓库原创源代码采用 [Apache-2.0 许可证](LICENSE)，随包组件和上游参考见[第三方声明](THIRD_PARTY_NOTICES.md)。

白厄、景元、流萤及相关世界观文本、参考语音与 MMD 模型素材为《崩坏：星穹铁道》非官方同人衍生内容，版权归上海米哈游海渊城科技有限公司 / HoYoverse 及对应模型与动作原作者所有，严禁商用，不受代码开源协议覆盖。

模型与语音服务均使用用户个人账号凭据，本地存储且仅留存于用户 PC；应用界面明确区分标准 API 与第三方订阅适配通道。
