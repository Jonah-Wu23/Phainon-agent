# 系统总架构设计（System Architecture）

本文档定义 Phainon Agent 的进程与窗口拓扑、桌面版 DSH 复用机制、角色体验包与导入素材的分发方式。

---

## 一、总体分层架构

```mermaid
flowchart TB
    subgraph Shell["Tauri v2 Windows 桌面主壳 (Rust + WebView2)"]
        WMain["主窗口 main（画架信笺）\n左侧信纸：自然对话流 · 工作笺/授权笺/细节纸 · 情绪头像 · 输入框宠物 · 设置与画室\n右侧画架：静息画 / 3D 舞台 / PixiJS 像素工坊"]
        W3D["可选桌面伙伴窗 stage-3d\n无边框透明窗 · 复用同一 3D 舞台模块\n弹出时主窗画架释放 3D 并退回静息官图"]
        RustHost["Rust 宿主层\n主窗与 stage-3d 伙伴窗生命周期 · Windows Job Object 进程托管\n本地资产协议 phainon-asset://（素材库与角色包作用域）· 原生文件选择"]
    end

    Mobile["手机远程端 (PWA / Android)\nCloudflare Quick Tunnel / LAN 配对"]

    subgraph Sidecar["Python Sidecar 核心服务 (src/phainon_agent/) — 唯一真相源"]
        Bus["JSONL / WebSocket 服务 + 多窗口 EventFanout"]
        Orch["双轨编排器 (Orchestrator)\n审批裁决 · 文件沙箱 · 在场节拍 · 白盒裁决"]
        VSM["统一视觉状态机 (VisualStateMachine)\n输出归一化 VisualStageEvent"]
        CharEngine["角色注册与素材库\n白厄、景元、流萤、SillyTavern v2/v3"]
        Voice["语音子系统\nPTT + Silero VAD · DashScope 默认 · 可选本地 SenseVoice/GPT-SoVITS"]
        Store["SQLite 持久化\n会话 · 消息 · 多维作用域长期记忆 · 资产索引"]
    end

    subgraph Brains["双脑执行层"]
        subgraph Dialogue["脑 1：角色大脑 (DialogueModel)"]
            DirectAPI["OpenAICompatibleDialogueModel\n直连 OpenAI 兼容 API\n世界书 · 台词 · 情绪与动作"]
            DshBridge["DshBridgeDialogueModel\n独立 stdio JSONL 对话桥\n复用桌面订阅 · 无工具"]
        end

        subgraph Execution["脑 2：编程执行大脑 (ExecutionDriver)"]
            DshDriver["DshSdkDriver (唯一主力)\nJSON-RPC SDK + /permission + /steer + /cancel"]
            AcpDriver["AcpDriver (未来可选扩展)\n待 ACP v2 标准化 steering 后按需接入"]
        end
    end

    subgraph Runtimes["隔离外部运行时（进程级解耦）"]
        DesktopDSH["桌面版 DSH 运行时 / 复用已安装应用\nELECTRON_RUN_AS_NODE 直启 app.asar · 复用 $DSH_HOME\n版本范围取自运行时清单 · 订阅插件 + 标准 API + auto-review"]
        OfficialCLI["外部官方 ACP CLI（未来可选）"]
    end

    WMain <--> Bus
    W3D <--> Bus
    Mobile <--> Bus
    RustHost -.托管子进程与窗口.-> Sidecar

    Bus <--> Orch
    Orch <--> VSM
    Orch <--> CharEngine
    Orch <--> Voice
    Orch <--> Store
    VSM --> Bus

    Orch --> Dialogue
    Orch --> Execution

    DshBridge --> DesktopDSH
    DshDriver --> DesktopDSH
    AcpDriver -.未来按需.-> OfficialCLI
```

---

## 二、多窗口与进程生命周期设计

### 1. 进程树与强清理（Windows Job Object）
沿用 `HSR Partner Harness` 验证成熟的 Windows `KILL_ON_JOB_CLOSE` 作业对象机制：
- **父进程**：Tauri Rust 主进程 (`phainon-agent.exe`)。
- **一级子进程**：Python Sidecar (`phainon-agent-sidecar`)，放进主 Job Object。
- **二级子进程**：由 Python Sidecar 按需拉起的 DSH SDK 子进程、ACP CLI 子进程、Cloudflare `cloudflared` 隧道进程。
- **保证**：主应用异常崩溃或退出时，操作系统内核自动终止整棵进程树，彻底杜绝僵尸 Node/DSH/Python 进程残留。

### 2. 窗口拓扑、舞台状态同步与 GPU 显存隔离
- **单一真相源**：所有业务状态变更先落 Python Sidecar（写 SQLite），再通过带单调递增 `sequence` 和 `stream_id` 的 `EventFanout` 广播给主窗口 `main`、已弹出的可选桌面伙伴窗 `stage-3d` 与手机远程端。
- **窗口与模块拓扑**：
  - `main` 主窗口采用「左侧信纸 + 右侧画架」统一界面（不设陪伴/协作模式开关），通过 Tauri IPC / 本地回环 WebSocket (`127.0.0.1:<ephemeral_port>` + 启动一次性 Token) 连接 Sidecar；
  - 3D 舞台模块（`desktop/src/windows/stage-3d/`）与像素工坊模块（`desktop/src/windows/stage-pixel/`）直接挂载在 `main` 的右侧画架中，共享主窗事件流，彼此代码与渲染上下文完全解耦；`stage-pixel` 不再单独开窗；
  - 用户点击「请他到桌面上」时，主窗先释放画架上的 3D 渲染器并退回静息官图，再打开无边框透明窗口 `stage-3d`（加载同一 3D 舞台模块并连接同一本地回环 WS 端点）；任意窗口刷新或重开时执行 `bootstrap/snapshot` 全量对账，保证零漂移。
- **GPU 显存单活跃互斥策略**：
  - **平时**：画架运行当前角色的 3D 舞台（说话、聆听、触摸或鼠标悬停时 60fps，其余时间 30fps），像素工坊 Ticker 保持停止（0fps）；
  - **执行期间**：角色自主委派发出 `delegation.dispatched` 后，画架转到该角色的像素工坊（Ticker 上限 30fps）并立即暂停 3D 渲染（`requestAnimationFrame` 与 Ammo.js 物理步进停止）；裁决完成后停留 8 秒自动返回 3D 并停掉像素工坊 Ticker（用户也可随时在画签手动切换）；
  - **遮挡、休眠与释放**：窗口隐藏/最小化或细节纸完全盖住画架时，渲染全部暂停；任一舞台暂停满 10 分钟或开启省电时释放几何体、贴图与物理世界；桌面伙伴窗打开且画架进入像素工坊时默认停帧（仅用户主动开启「工作时也让桌面上的他动起来」时以 20fps 运行）；舞台渲染异常或 `webglcontextlost` 就地回退至静息官图并展示原始错误，不影响信纸对话、授权与细节纸。

---

## 三、桌面版 DSH 复用与隔离机制

编程执行的稳定入口为 [dsh_sdk.py](../../src/phainon_agent/drivers/execution/dsh_sdk.py) 中的 `DshSdkDriver`。同一执行包内，[dsh_rpc.py](../../src/phainon_agent/drivers/execution/dsh_rpc.py) 管子进程与 JSON-RPC，[dsh_turn.py](../../src/phainon_agent/drivers/execution/dsh_turn.py) 管回合状态与事件归一化，[dsh_diagnostics.py](../../src/phainon_agent/drivers/execution/dsh_diagnostics.py) 管执行诊断。调用方通过 `DshSdkDriver` 或 `ExecutionDriver` 使用驱动。

订阅对话走独立的 `DshBridgeDialogueModel`，复用桌面 Provider，在无工具的 stdio JSONL 模式下传输，不占用执行会话。启动及配置见 [DSH 运行时说明](../../runtimes/dsh/README.md#角色订阅对话桥)。

标准 API 按角色卡的 `atDepth` 深度和角色发送世界书。桌面 Codex 订阅的 `llm.stream` 会过滤历史中间的系统帧，Phainon 订阅桥将这些条目按原顺序放在末尾系统帧的现场指令之后、角色 `post_history_instructions` 之前；用户与助手角色的条目保留原位。

### 模式 A：`desktop_reuse`（检测到本机桌面版 DSH 时默认启用，Phase 0 已实机验证）
1. **自动探测**：定位用户本机桌面版 `DeepSeek Harness.exe`（依次检查应用持久化配置 / `PHAINON_DSH_EXE`、`DSH_NODE_EXECUTABLE`、PATH 与标准安装目录），并校验 `%USERPROFILE%\.dsh`（或 `$DSH_HOME`）下的 `profiles/desktop/package.json`。
2. **零 Node 依赖 + 零重复登录复用**：
   - 通过 `ELECTRON_RUN_AS_NODE=1` 直接运行桌面版 `DeepSeek Harness.exe` 内嵌 `resources/app.asar` 中的 `@deepseek-ai/dsh-base` + `@deepseek-ai/dsh-sdk-app`，不启动桌面版 Electron UI 壳，也不修改用户的 `profiles/desktop/cordis.patch.yml`；
   - 只读透传用户 `desktop` profile 的 Provider 配置（含 `@eddyskywalker/dsh-chatgpt-subscription` 及其完整代理/区域/号池配置），在共享 `$DSH_HOME` 凭据的同时，将本应用的 `phainon-sdk` profile、会话日志与存储完全隔离在 `%LOCALAPPDATA%\PhainonAgent\dsh-sdk`；
   - 在 `phainon-sdk` 中常驻挂载内嵌于 `app.asar` 的 `@deepseek-ai/dsh-experimental-auto-review`（不改动新会话默认的 `workspace-write` 预设，既解锁 `auto [EXP]` 档位，又避免历史 `auto` 会话在 `session/resume` 时因缺少插件而失败）。
3. **版本握手与权限**。启动器依据[运行时清单](../../runtimes/dsh/manifest.json)检查六个核心包版本一致性和内置 Node。仅放行清单范围内的 DSH 候选版与插件正式版，中间版本提示未完整验证。客户端核实 `serverInfo` 和 SDK 能力。订阅插件单独检查宿主声明与运行期注册状态，标准 API 对话独立运行。权限沿用 DSH 原生四档（`read-only` / `workspace-write` / `danger-full-access` / `auto`）。

### 模式 B：`bundled`（尚未实现，保留的完全隔离方案）
当前安装包不附带 DSH 二进制，`DshSdkDriver` 只复用本机桌面版 DSH；未检测到兼容版本时直接报错，不启动内置运行时。已评估的后续方案为：
1. 启动应用内置打包的锁定版本 DSH 无头 SDK 运行时，数据与凭据隔离存储在 `%LOCALAPPDATA%\PhainonAgent\dsh-home`。
2. 在应用的“模型与订阅中心”提供：
   - **标准 API 配置**：直接写入隔离 Profile 的 LLM 适配器；
   - **按需扩展订阅插件**：用户主动确认合规风险提示后，点击按钮调用 `dsh plugin add @eddyskywalker/dsh-chatgpt-subscription` 安装到隔离 Profile，并可在独立 Tauri 子窗口中打开受本地一次性 Token 保护的 DSH 原生订阅设置面板完成登录与号池管理。

---

## 四、角色体验包与导入角色

白厄为默认角色，委派对象为神秘的古代机械。景元委派给工造司机巧，流萤委派给萤火无人机。导入的酒馆角色卡采用古代机械。所有角色沿用同一对话、执行、审批与裁决链路。

### 1. 内置角色体验包

[角色注册表](../../src/phainon_agent/characters/registry.py)扫描 `config/characters/*/character.yaml`。清单声明角色、时间线、默认主题、委派对象与语音样本，时间线引用该角色目录内的人格、台词规范与世界书。白厄的 `pre34` 时间线声明封存，世界书仅允许 Tier 1。`library.characters.list` 提供角色收藏册所需的角色与时间线，`library.stage.assets` 按当前角色与时间线返回舞台包。

表达素材随安装包分发，放在 `assets/characters/<id>/`。主题由明暗变量 `theme/tokens.json` 与桌面内置皮肤组成。工坊由 `workshop/room.json`、图集、编舞、日程和助手实现组成。像素角色与输入框宠物位于 `pixel/`，头像和静息画分别位于 `avatar/emotions/` 与 `easel/gallery/`。本地 3D 模型与动作依相对路径读取。

[流萤的清单](../../config/characters/firefly/character.yaml)在 `penacony` 时间线下默认使用 `secret_base_dusk`。切换至 `secret_base_night` 时，主题和舞台光照随之变化，会话、记忆域与音色绑定保持不变。桌面和手机各自在本地按角色保存明暗偏好。

SQLite v5 按角色与时间线保存私人记忆。项目记忆按记忆域和项目共享，并记录写入者。全局记忆按记忆域共享。白厄 `pre34`、景元、流萤与导入角色使用 `shared`，白厄 `v36_khaslana` 使用独立的 `khaslana`。旧项目和全局记忆迁移时，同域、同目标、同键保留较新的记录。会话历史按会话独立保存。

### 2. 导入角色目录

```text
CharacterBundle (持久化于 %LOCALAPPDATA%\PhainonAgent\characters\<character_id>\)
├── card.json / card.png          # 标准 SillyTavern Character Card v2/v3（保留所有第三方未知字段）
├── bundle.meta.json              # 快速索引：来源、创建时间、主题色、当前激活外观 ID
├── mmd/                          # 3D 外观包（支持多套换装，默认至少 1 套或无 3D 回退立绘）
│   ├── outfits/
│   │   └── <outfit_id>/
│   │       ├── model.pmx         # PMX 模型与相对路径贴图
│   │       ├── preview.webp      # 换装缩略图
│   │       └── rig.json          # 缩放、相机微调、骨骼别名映射（适配任意第三方 PMX）
│   └── motion-manifest.json      # VMD 动作映射（含 emotion 七态、touch 命中区×手势、pipeline 语音待机三张表）
├── avatar/                       # 气泡左侧分情绪动态头像（可选，GIF/APNG/WebP 或帧动画）
│   └── emotions/                 # 按 emotion 映射；导入角色未提供时回退角色卡静态头像
├── pixel/                        # 像素动态素材（可选，需由用户自行提供）
│   ├── sprite.json + sheet.png   # 像素工坊小人素材；未提供时默认回退使用内置白厄的像素素材
│   └── composer_pet/             # 可选：输入框右上角工作态像素小宠物（未提供时沿用内置小宠物素材）
└── voice/
    ├── reference.wav             # 参考音频（DashScope 音色复刻 / 本地 GPT-SoVITS 共用）
    └── voice.json                # voice_id、语速、情感参数
```

### 3. SillyTavern v2/v3 扩展挂载点
导入/导出酒馆卡时，所有本应用专属扩展字段统一写入 `data.extensions.phainon_agent`（协作助手固定为 `ancient_machine`，不支持角色卡覆盖）：
```json
{
  "extensions": {
    "phainon_agent": {
      "schema_version": 1,
      "theme": {
        "base": "light",
        "accent": "#3F7FB5",
        "accent_2": "#D4A12E",
        "shade": "#7B78B5"
      },
      "easel": {
        "gallery_dir": null
      },
      "avatar_binding": {
        "emotion_pack": null
      },
      "mmd_binding": {
        "active_outfit_id": "default",
        "bone_profile": "auto_mmd_standard",
        "camera_offset": [0.0, 0.0, 0.0]
      },
      "pixel_binding": {
        "mode": "custom_or_phainon_fallback",
        "sprite_pack": null,
        "composer_pet_pack": null
      },
      "voice_binding": {
        "provider": "dashscope",
        "voice_id": null
      }
    }
  }
}
```
### 3. 通用第三方 MMD 模型适配关键（解决 Anima 原有硬编码）
`anima-companion` 当前存在针对白厄/洛天依的硬编码动作 ID（如 `TALK8_MOTION_IDS`）与固定相机偏移。重构时必须做三项通用化抽象：
1. **骨骼自动探测与别名表**：导入任意 PMX 时，自动扫描日文/英文/中文标准 MMD 骨骼名（`頭`/`head`、`首`/`neck`、`上半身`、`両目`、嘴部口型 Morph `あ/い/う/え/お`），生成 `rig.json`；缺少某骨骼或 Morph 时平滑跳过对应微动效，不抛崩溃。
2. **基于包围盒（BoundingBox）的自适应取景**：加载任意 PMX 后自动计算角色身高与头部 Y 坐标，自动对齐 `PerspectiveCamera` 的半身/全身锚点，再叠加 `rig.json` 中的微调偏移。
3. **本地零拷贝资产协议**：在 Tauri Rust 层注册自定义协议 `phainon-asset://localhost/<scope>/<path>`（严格路径归一化与目录白名单校验），直接从本地磁盘流式读取 PMX、贴图、VMD 与 `ammo.wasm`，彻底干掉 Next.js 的 `/api/local-files` HTTP 代理。

---

## 五、语音与手机远程边界

### 1. 语音子系统（单编排器 + 多 Provider）
- **保留 HSR 主链路**：PTT（按键说话）+ Silero VAD（本地 ONNX）+ DashScope 流式 ASR / 音色复刻 TTS，严格维持“**仅角色自然语言发声，工具/终端/助手静音**”的 `VoicePolicy`。
- **口型同步通道**：TTS 播放管线实时输出音频包络能量 `lip_sync_energy (0.0~1.0)` 与可选元音权重，通过共享本地状态高频推送至 `stage-3d` 驱动 MMD 嘴型 Morph，确保说话时口型自然开合。
- **可选本地离线后端（Phase 5）**：在统一 `SpeechRecognizer` / `SpeechSynthesizer` 端口下增加 `LocalSenseVoiceAsr` 与 `LocalGptSovitsTts`（复用 `anima-companion` 的本地接口协议），用户可在设置中自由切换云端 DashScope 或全本地离线语音。

### 2. 手机远程（继承 HSR 安全模型）
- PC 为唯一执行端与存储端，手机通过 Cloudflare Quick Tunnel（官方 `cloudflared` 哈希校验子进程）或显式局域网模式扫码配对接入。
- 手机端继续承载：文字/语音对话、工作笺进展查看、高危操作远程审批、角色语音收听；顶部横条仅显示由 PC 端缩放至长边 1080px 下发的静息官图，3D 舞台、像素工坊与伙伴窗仅在 PC 桌面端运行。
