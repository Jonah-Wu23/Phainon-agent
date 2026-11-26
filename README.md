# Phainon Agent（白厄 Agent 桌面端）

一个以**白厄（Phainon）**为内置主角、兼具长期记忆、3D 触摸语音陪伴与真实编程执行能力的 Windows 桌面 AI 角色 Agent，并开放支持用户通过 **SillyTavern v2/v3 角色卡 + MMD 模型** 创建自己的角色搭档。

---

## 产品核心形态

同一角色、同一套长期记忆与人格上下文，贯穿两种视觉交互场景与一个专业工作台：

| 窗口 / 模式 | 职责与核心体验 | 技术实现 |
| :--- | :--- | :--- |
| **传统主窗口 (`main`)** | 双轨对话时间线、助手工作台（工具卡片/Diff/文件/终端/审批条）、角色创作工作室、模型与订阅中心、语音与手机远程设置 | Tauri v2 + React 19 + Vite + Zustand |
| **聊天模式视觉窗 (`stage-3d`)** | 3D MMD 实时形象互动：单击/双击/长按/拖拽触摸反馈（头/脸/眼/手/肩/身）、鼠标注视跟随、TTS 口型同步、换装与情绪动作 | Three.js / React Three Fiber + MMD Loader（抽离自 `anima-companion`） |
| **协作模式视觉窗 (`stage-pixel`)** | 2D 像素小人工作室：白厄与编程助手（神秘的古代机械）同处一室，根据真实工具调用、子代理分身、审批等待与成败事件实时演出 | PixiJS 2D 事件驱动状态机 |

---

## 核心架构决策（摘要）

本项目的底层架构在综合评审“全量 DSH 插件包”、“Fork `t3code`”与“自控主壳 + 双驱动执行网关”三种路线后确立（完整裁决与反事实检验见 [ADR-001](docs/architecture/ADR-001-architecture-decision.md)）：

1. **自控桌面主壳**：以 `HSR Partner Harness` 的 **Tauri v2 + React + Python Sidecar + SQLite** 架构为蓝本演进，避免 Electron 不透明外壳与封闭插件槽对多视觉窗口的限制。
2. **双脑解耦**：
   - **角色大脑（`DialogueModel`）**：负责第一人称人格装配、世界书注入、长期记忆与语音低延迟对话；默认直连标准 API，同时通过极简 DSH 订阅转发桥支持“无 API Key 仅用订阅套餐”的场景。
   - **编程执行大脑（`ExecutionDriver`）**：以隔离进程运行的 **`DshSdkDriver`** 为唯一主力（面向**桌面版 DSH** 运行时：零重复登录复用 `desktop` profile 的 `dsh-chatgpt-subscription` 15 条订阅线路与标准 API，原生对齐四档权限含 `auto-review`，并经轻量插件支持 `/steer` 真·中途插入纠偏与 `/cancel` 优雅取消；保留 `ExecutionDriver` 抽象口供未来按需扩展）。
3. **单一真相源 + 归一化视觉事件流**：Python Sidecar 维护全部业务状态，通过统一 `VisualStageEvent` 驱动 3D 窗口与像素房间；底层切换任意模型或编程 Agent，前端视觉演出层零改动。
4. **内置唯一角色 + 固定助手 + 统一角色包**：内置仅保留白厄，协作助手**固定为「神秘的古代机械」且不可更换**（绑定其他酒馆角色时对接的依然是神秘的古代机械）；通过角色卡 `extensions.phainon_agent` 统一绑定 MMD 模型包、语音配置与可选动态像素素材（非白厄角色的动态像素素材需由用户提供，未提供时默认使用白厄的像素素材）。

---

## 文档导航

- [AGENTS.md](AGENTS.md) — 最高工作准则、反防御交付协议、工程铁律与仓库红线
- [PHILOSOPHY.md](PHILOSOPHY.md) — 产品与架构设计哲学
- [docs/README.md](docs/README.md) — 文档总索引
- [docs/architecture/ADR-001-architecture-decision.md](docs/architecture/ADR-001-architecture-decision.md) — 底层架构选型裁决书（三方案综合分析）
- [docs/architecture/system-architecture.md](docs/architecture/system-architecture.md) — 系统分层架构、多窗口同步与 `CharacterBundle` 规范
- [docs/architecture/event-and-visual-contract.md](docs/architecture/event-and-visual-contract.md) — `ExecutionDriver`、`DialogueModel` 与统一视觉状态机契约
- [docs/design/frontend-phainon-identity.md](docs/design/frontend-phainon-identity.md) — 白厄专属前端视觉体系、三套主题令牌与三窗口界面改造规范
- [docs/design/phainon-persona-and-lore-spec.md](docs/design/phainon-persona-and-lore-spec.md) — 白厄双时间线人格内核、反 AI 八股语言宪法与分层世界书规范
- [docs/plans/EXECUTION-PLAN.md](docs/plans/EXECUTION-PLAN.md) — 从 Phase 0 验证到 Phase 6 打包发布的完整执行计划

---

## 环境要求（目标栈）

- **OS**：Windows 10/11 x64（桌面主平台）
- **Python**：3.11+
- **Node.js**：22+（当前环境已验证兼容 Node 24）
- **Rust**：stable（Tauri v2 宿主构建）
- **DeepSeek Harness (`dsh`)**：锁定版本（Phase 0 验证后写入 `runtimes/dsh/manifest.json`）

---

## 版权与合规说明

- 本仓库**原创源代码**采用 Apache-2.0 许可证。
- 角色“白厄”及相关世界观文本、参考语音与 MMD 模型素材为《崩坏：星穹铁道》非官方同人衍生内容，版权归上海米哈游海渊城科技有限公司 / HoYoverse 及对应模型/动作原作者所有，**严禁商用**，不受代码开源协议覆盖。
- 模型与语音服务均使用用户个人账号凭据，本地存储且仅留存于用户 PC；应用界面明确区分官方 API、官方 ACP 代理登录与第三方订阅适配通道。
