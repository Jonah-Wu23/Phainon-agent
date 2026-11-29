# 麦田小屋实机记录

## 已验证

- 三张真实生图图集；角色 37 个动作、133 帧，统一为 32×48。九个站位间 72 条有向路径可达，两条时间线各运行 6000 帧。
- 同一原生画架复拍[正午](desktop-noon.png)、[夜间](desktop-night.png)、[延伸带](desktop-extended.png)、[窄版](desktop-narrow.png)及[余烬时间线](desktop-khaslana.png)。采集脚本等待 Pixi 实际绘制的时段、时间线和白厄挥手帧；尺寸变化后同一帧重画，工坊显示时官图不可见。夜间窗景转冷，油灯有局部暖光。系统减动下挥手未移位。
- [真实 DSH 记录](runtime.json)：审批前文件未变，等待审批时角色完成回复且机械继续执行；允许一次后目标文件写入，子代理完成检查。启动事件包含真实任务摘要；文件读取失败保留错误，DSH 最后仍发出回合完成事件。
- 原生主窗中，点击石板聚焦输入框，点击[金色授权铜牌](desktop-approval.png)聚焦「允许一次」。[铜枭悬停](desktop-owl.png)显示本次委派的「核对像素引擎版本」。点击冒烟机械打开[本次读取的细节纸](desktop-error.png)，工具参数包含 `wheat-missing.txt`，原始诊断保留 `FS_NOT_FOUND`。
- 最终转场实测：工坊 3.5 秒绘制 103 帧，每帧最多 14 次绘制，单帧脚本均值 0.82 ms、最高 1.30 ms。切回官图与打开细节纸时分别测得 0 帧。系统减动下启用淡化；暂停 600001 ms 后画布释放，重新进入工坊可恢复。
- Python 单测默认 61 通过，1 项真实 DSH 用量测试单独启用后通过。Ruff、Rust locked check 和桌面生产构建通过。

原生任务共显示十态：IDLE、DISCUSSING、DELEGATING、READING、CODING、WAITING_APPROVAL、CELEBRATE、VERDICT_SPEAKING、ERROR_ALERT；单独执行 `git --version` 时显示 RUNNING_CMD。主窗情绪头像正常，输入框奇美拉加载 attention.gif。正式验收材料共 12 件，其中 10 张 PNG，总计约 2.01 MiB。

## 文本变更规模

| 文件 | 行数 | 最宽行（字符） |
| --- | ---: | ---: |
| assets/characters/phainon/pixel/sprite.json | 221 | 251 |
| assets/pixel-room/machine-atlas.json | 26 | 241 |
| assets/pixel-room/room-atlas.json | 306 | 55 |
| assets/pixel-room/room-sources.json | 72 | 1139 |
| assets/pixel-room/room.json | 478 | 41 |
| assets/pixel-room/sources.json | 199 | 1001 |
| desktop/package.json | 37 | 54 |
| desktop/src-tauri/src/assets.rs | 408 | 127 |
| desktop/src-tauri/tauri.conf.json | 36 | 197 |
| desktop/src/windows/main/App.tsx | 486 | 184 |
| desktop/src/windows/main/Easel.tsx | 384 | 170 |
| desktop/src/windows/stage-pixel/PixelStage.tsx | 89 | 175 |
| desktop/src/windows/stage-pixel/actors/workshop.ts | 401 | 121 |
| desktop/src/windows/stage-pixel/brain/dialogue.ts | 93 | 126 |
| desktop/src/windows/stage-pixel/brain/director.ts | 322 | 125 |
| desktop/src/windows/stage-pixel/brain/life.ts | 70 | 121 |
| desktop/src/windows/stage-pixel/engine/camera.ts | 118 | 142 |
| desktop/src/windows/stage-pixel/engine/lighting.ts | 111 | 100 |
| desktop/src/windows/stage-pixel/engine/renderer.ts | 150 | 131 |
| desktop/src/windows/stage-pixel/engine/scene.ts | 270 | 141 |
| desktop/src/windows/stage-pixel/interaction/StageInteractions.tsx | 172 | 138 |
| desktop/src/windows/stage-pixel/interaction/interaction.css | 51 | 94 |
| desktop/src/windows/stage-pixel/nav.ts | 71 | 110 |
| desktop/src/windows/stage-pixel/stage.css | 24 | 78 |
| desktop/src/windows/stage-pixel/workshop.ts | 89 | 126 |
| scripts/pixel_assets/build_atlases.py | 274 | 100 |
| scripts/pixel_assets/build_character.py | 174 | 113 |
| scripts/pixel_assets/build_machine.py | 130 | 108 |
| scripts/pixel_assets/build_room.py | 277 | 116 |
| scripts/pixel_assets/capture_desktop.py | 77 | 99 |
| scripts/pixel_assets/capture_inspector.py | 38 | 105 |
| scripts/pixel_assets/capture_slice.py | 36 | 125 |
| scripts/pixel_assets/exercise_desktop.py | 102 | 130 |
| scripts/pixel_assets/inspect.html | 201 | 86 |
| scripts/pixel_assets/measure_desktop.py | 59 | 113 |
| src/phainon_agent/drivers/execution/dsh_turn.py | 448 | 107 |
| tests/integration/phase4_workshop_live.py | 195 | 115 |
| tests/unit/test_dsh_sdk_diagnostics.py | 106 | 110 |

执行计划 231 行，最宽 362 字符。

两份来源清单最长的行是原始生图提示词。已删除旧工坊组件与样式。PNG 单独按图片计数。
