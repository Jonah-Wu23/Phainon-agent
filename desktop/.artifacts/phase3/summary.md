# Phase 3 原生验收记录

## 主窗全身与加载

[原生 WebView2 报告](./measurements.json)记录了真实输入事件、PMX 子 Worker 数据和首帧。默认按人体骨骼取全身，两次加载均未记录主线程长任务。

| 模型 | 加载期间输入往返 | 原生截图 |
| --- | ---: | --- |
| 白厄 3.4 前 | 14.4 ms | [正午麦田](./2026-11-29T11-49-07-150Z/pre34.jpg) |
| 卡厄斯兰那 normal | 15.1 ms | [重逢的黎明](./2026-11-29T11-49-07-150Z/v36_khaslana.jpg) |


两套时间线也分别实拍了胸像：[正午的白厄](./2026-11-29T11-39-15-364Z/pre34.jpg)和[黎明的卡厄斯兰那](./2026-11-29T11-39-15-364Z/v36_khaslana.jpg)。卡厄斯兰那使用 normal 素材。

## 暂停与恢复

打开资料面板前后，同一 Worker 的 RAF 回调数保持 237，Ammo 步进数保持 24。通过同一 HWND 最小化并还原主窗，两项计数分别保持 667 和 88。最小化由 Win32 IsIconic 确认；该 WebView2 的 document.hidden 在此期间仍为 false。[两组计数](./measurements.json)

资料面板持续打开 600.4 秒后，原生窗口收到了 Worker 完成资源释放的回执，画布已经移除。关闭面板后出现新的模型资源记录和画布；随后切换工坊，人物画布消失。[十分钟原生记录](./measurements.json)

## 取景与省电光线

[半身实拍](./2026-11-29T12-36-19-107Z/half-eco.jpg)中使用单一平行光和纸色渐变，关闭背景滤波与轮廓后处理。原生控件可从默认全身切换半身、胸像与自动取景。半身截图等待 Worker 确认镜头切换后采集。[本次记录](./measurements.json)

## 桌面伙伴

在同一 Tauri 程序内移出、收回三次。第一次与第三次从伙伴窗收回，第二次点主窗的「请他回来」。移出时检查主画架不再持有角色画布，收回时确认伙伴 WebView 已销毁、主画架重新显示角色。第三次验证了置顶按钮。

| 往返 | 伙伴 Geometry / Texture | 主窗 Geometry / Texture | 伙伴 JS 堆（MiB） | 主窗 JS 堆（MiB） |
| --- | --- | --- | ---: | ---: |
| 1 | 2 / 10 | 3 / 12 | 1.45 | 2.93 |
| 2 | 2 / 10 | 3 / 12 | 1.45 | 2.97 |
| 3 | 2 / 10 | 3 / 12 | 1.45 | 3.01 |

[原生同屏截图](./2026-11-29T12-30-38-274Z/partner.jpg) · [逐次记录](./measurements.json)

## 第三方角色

通过服装选择接口绑定隔离图库中的洛天依 V4，沿用相同的取景逻辑，实拍中头顶与双脚均完整可见。载入期间输入框可以编辑，原生检查全部通过。

[洛天依全身](./2026-11-29T12-15-42-550Z/luotianyi-v4.jpg) · [加载记录](./measurements.json)

## 模型文件缺失

在独立副本中暂时移走已配置的 PMX，再从官图切回人物。原生窗口报告加载失败，3D 画布已移除，画架显示「麦田午睡」。通过 WebView2 真实输入通道向信纸写入「画架暂歇，信纸还能写字。」，输入框内容一致。最后恢复了副本文件。

[回退截图](./2026-11-29T12-09-23-917Z/fallback.jpg) · [诊断记录](./measurements.json)

## 服装抽屉

在同一原生窗口反复选择两套真实 PMX，等待每次覆笔结束后采样。Geometry/Texture 来自 Three.js renderer.info.memory，主线程 JS 堆由 WebView2 CDP 在回收后采样。

| 服装 | Geometry | Texture | 主线程 JS 堆（MiB） |
| --- | ---: | ---: | ---: |
| v36_khaslana | 3 | 13 | 2.97 |
| pre34 | 3 | 12 | 3.03 |
| v36_khaslana | 3 | 13 | 3.10 |
| pre34 | 3 | 12 | 3.12 |
| v36_khaslana | 3 | 13 | 3.14 |

[逐次记录](./measurements.json) · [原生抽屉画面](./2026-11-29T12-07-10-303Z/wardrobe.jpg)

## 原生触摸与信纸

[WebView2 触摸报告](./measurements.json)：在白厄全身画面上通过鼠标轻点头顶、眼睛、脸颊和肩膀，双击手，长按身体。六处均命中预期部位，并在信纸中显示相应记录。按下至反馈绘制帧耗时 21.2–52.4 ms。订阅对话模型经 Sidecar 返回的信纸原文：

> 哎，眼睛可经不起戳。手倒是可以借你牵一会儿。

## 语音

验收进程未设置 DASHSCOPE_API_KEY，未进行在线 TTS 实播。使用 Windows 自带 WAV 和真实声卡输出验证 PCM 能量，覆盖自然结束和主动取消；两种情况的末帧能量均为零。实时口型事件不写入 SQLite。真实模型嘴部闭合耗时尚未测量。

## 独立审查后的原生复测

主窗、伙伴窗各自按住指针切换会话后，旧画布和旧 Worker 均已释放。素材缺失时伙伴角色退出；工坊出现后伙伴暂停，同一 Worker 恢复时计数未增加。[本轮伙伴实拍](./2026-11-29T13-09-59-875Z/partner.jpg)。身体拖动反馈 16.4 ms，信纸正确记录。真实触摸回复：

> !

哈哈，搭档，手都伸给你了，怎么又来戳我的眼睛？

声卡检查覆盖结束、取消、积压及无效 PCM。前端按有序实时帧接续播放；未实测播报途中切窗的嘴形。置顶按键、原生透明背景已验，未独立测量 Win32 置顶标志、拖动和缩放。

工程门禁：Python 单元测试、Ruff、Vite 构建、Cargo locked 检查均通过。Three.js、mmd-parser 为 MIT，Ammo.js 为 zlib；仅收录小型 WASM 和许可，不收录模型原件。触摸事实进入角色对话模型，未调用执行驱动。

## 修改的文本文件

行数按文本读取器统计（含末尾空行）。

| 路径 | 行数 | 最宽行（字符） |
| --- | ---: | ---: |
| assets/vendor/ammo.wasm.LICENSE | 21 | 74 |
| desktop/src-tauri/capabilities/stage-3d.json | 12 | 50 |
| desktop/src-tauri/src/partner.rs | 207 | 90 |
| desktop/src/windows/stage-3d/easel/EaselStage.tsx | 150 | 174 |
| desktop/src/windows/stage-3d/easel/StageBrush.tsx | 105 | 113 |
| desktop/src/windows/stage-3d/easel/Wardrobe.tsx | 46 | 107 |
| desktop/src/windows/stage-3d/easel/easel-stage.css | 105 | 95 |
| desktop/src/windows/stage-3d/easel/touchLetters.ts | 51 | 139 |
| desktop/src/windows/stage-3d/easel/useStagePartner.ts | 58 | 138 |
| desktop/src/windows/stage-3d/easel/useStageSignals.ts | 96 | 104 |
| desktop/src/windows/stage-3d/model/THIRD-PARTY-NOTICES.md | 81 | 230 |
| desktop/src/windows/stage-3d/model/ammo-glue.d.ts | 4 | 49 |
| desktop/src/windows/stage-3d/model/ammo.ts | 72 | 135 |
| desktop/src/windows/stage-3d/model/load.ts | 174 | 116 |
| desktop/src/windows/stage-3d/model/morphs.ts | 72 | 133 |
| desktop/src/windows/stage-3d/model/parser.d.ts | 8 | 88 |
| desktop/src/windows/stage-3d/model/pmx.worker.ts | 116 | 115 |
| desktop/src/windows/stage-3d/model/protocol.ts | 78 | 111 |
| desktop/src/windows/stage-3d/model/texture.worker.ts | 96 | 114 |
| desktop/src/windows/stage-3d/model/textures.ts | 125 | 135 |
| desktop/src/windows/stage-3d/partner/index.html | 12 | 76 |
| desktop/src/windows/stage-3d/partner/main.tsx | 152 | 121 |
| desktop/src/windows/stage-3d/partner/partner.css | 67 | 104 |
| desktop/src/windows/stage-3d/scene/StageScene.tsx | 302 | 140 |
| desktop/src/windows/stage-3d/scene/appearance.ts | 139 | 136 |
| desktop/src/windows/stage-3d/scene/embodiment-types.ts | 14 | 100 |
| desktop/src/windows/stage-3d/scene/framing.ts | 220 | 134 |
| desktop/src/windows/stage-3d/scene/gpu.ts | 74 | 133 |
| desktop/src/windows/stage-3d/scene/hsr-shading.ts | 28 | 147 |
| desktop/src/windows/stage-3d/scene/landscape.ts | 237 | 117 |
| desktop/src/windows/stage-3d/scene/model-hit.ts | 127 | 129 |
| desktop/src/windows/stage-3d/scene/motion-manifest.ts | 69 | 110 |
| desktop/src/windows/stage-3d/scene/physics.ts | 172 | 106 |
| desktop/src/windows/stage-3d/scene/stage-performance.ts | 94 | 135 |
| desktop/src/windows/stage-3d/scene/stage.worker.ts | 376 | 134 |
| desktop/src/windows/stage-3d/scene/touch.ts | 97 | 110 |
| desktop/src/windows/stage-3d/scene/vmd.ts | 81 | 121 |
| desktop/src/windows/stage-3d/scene/worker-protocol.ts | 60 | 109 |
| src/phainon_agent/characters/pmx_metadata.py | 166 | 105 |
| tests/integration/phase3_native_partner.mjs | 148 | 135 |
| tests/integration/phase3_native_pause.mjs | 47 | 214 |
| tests/integration/phase3_native_shots.mjs | 22 | 137 |
| tests/integration/phase3_native_touch.mjs | 53 | 118 |
| tests/integration/phase3_native_window.ps1 | 42 | 108 |
| tests/integration/phase3_prepare_visual.py | 142 | 114 |
| tests/integration/phase3_webview2_acceptance.mjs | 500 | 193 |
| tests/unit/test_phase3_lip_sync.py | 120 | 94 |
| tests/unit/test_phase3_touch.py | 97 | 119 |
| desktop/package.json | 42 | 54 |
| desktop/src-tauri/capabilities/main.json | 7 | 115 |
| desktop/src-tauri/src/asset_webview.rs | 199 | 179 |
| desktop/src-tauri/src/assets.rs | 412 | 127 |
| desktop/src-tauri/src/main.rs | 167 | 92 |
| desktop/src-tauri/tauri.conf.json | 50 | 297 |
| desktop/src/shared/protocol.ts | 198 | 194 |
| desktop/src/windows/main/App.tsx | 490 | 184 |
| desktop/src/windows/main/Easel.tsx | 374 | 197 |
| desktop/vite.config.ts | 16 | 62 |
| docs/plans/EXECUTION-PLAN.md | 231 | 362 |
| src/phainon_agent/backend/sidecar_events.py | 92 | 107 |
| src/phainon_agent/backend/sidecar_rpc.py | 163 | 125 |
| src/phainon_agent/backend/voice_session.py | 232 | 106 |
| src/phainon_agent/characters/mmd_assets.py | 167 | 105 |
| src/phainon_agent/core/orchestrator.py | 470 | 119 |
| src/phainon_agent/voice/devices.py | 212 | 98 |
| tests/integration/m22_webview2_window.ps1 | 81 | 164 |
| tests/unit/test_library_assets.py | 131 | 105 |

本次保留 10 张截图及 2 份文字与数据报告，合计约 3.44 MiB。
