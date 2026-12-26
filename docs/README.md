# 文档总索引

使用方法和安装包见[项目首页](../README.md)。开发时可从[角色体验包](architecture/system-architecture.md#四角色体验包与导入角色)了解三位内置角色如何切换与共享项目记忆。新增文档请归入对应子目录并同步更新本索引。

## 内置角色

| 角色清单 | 场景与主题 | 工坊助手 |
| --- | --- | --- |
| [白厄](../config/characters/phainon/character.yaml) | [画架信笺](design/easel-letters-main-window.md)与[麦田小屋](design/pixel-workshop-wheat-cottage.md) | 神秘的古代机械 |
| [景元](../config/characters/jingyuan/character.yaml) | [浮生棋局](design/jingyuan-floating-chessboard.md)与[云庭棋室](design/pixel-workshop-cloud-court.md) | 工造司机巧 |
| [流萤](../config/characters/firefly/character.yaml) | [秘密基地的暮霞与流光](../desktop/README.md#流萤的秘密基地)与[像素天台](../assets/characters/firefly/workshop) | 萤火无人机 |

## 架构设计 (`docs/architecture/`)

| 文档 | 内容 |
| :--- | :--- |
| [ADR-001-architecture-decision.md](architecture/ADR-001-architecture-decision.md) | 底层架构选型裁决书：三份候选方案的求同存异、核心分歧拍板、桌面版 DSH 适配裁决、关键假设与反事实检验 |
| [system-architecture.md](architecture/system-architecture.md) | 系统分层总架构：主窗画架内嵌舞台 + 可选 `stage-3d` 桌面伙伴窗拓扑、Python Sidecar 真相源、双脑解耦、双驱动网关、统一 `CharacterBundle` 规范与语音/远程边界 |
| [event-and-visual-contract.md](architecture/event-and-visual-contract.md) | 统一事件总线、`ExecutionDriver` / `DialogueModel` 抽象契约、无模式委派流、3D 舞台交互与口型事件、像素工坊十态状态机与小奇美拉/情绪头像契约 |

## 设计规范 (`docs/design/`)

| 文档 | 内容 |
| :--- | :--- |
| [easel-letters-main-window.md](design/easel-letters-main-window.md) | 「画架信笺」主窗口设计稿（现行唯一依据）：左侧信纸在同一段对话里完成委派、授权、成果、失败与 Diff 核查，右侧画架平时是 3D 白厄、委派后自动换成像素工坊、静息时是清晰官图，三态间覆笔转场；3.4 前「正午麦田」与 3.4 后「重逢的黎明」两种光、输入台权限与补充对象、小奇美拉、情绪头像、设置整页、窄版与手机、导入角色、素材清单、接口依赖、实施步骤与验收 |
| [easel-letters-stages.md](design/easel-letters-stages.md) | 「画架信笺」画架舞台：状态选择规则、未完成边缘、覆笔转场、渲染生命周期与异常隔离、清晰官图处理、3D 白厄的外光背景/取景/语音状态/神态/触摸/桌面伙伴窗、像素工坊概要 |
| [website-plein-air-atelier.md](design/website-plein-air-atelier.md) | 「外光画室」项目官网设计稿：纯静态单页经 GitHub Pages 发布；印象派画法（外光、破色、笔触、时辰调色）、首屏笔触成画、滚动推进的一轮对话与画布覆笔重画、两段光影换光、官图画廊、小奇美拉，素材处理与视觉验收；v0.2.0 新增「换一间书房」段落、白厄与景元切换和双角色分享信息 |
| [pixel-workshop-wheat-cottage.md](design/pixel-workshop-wheat-cottage.md) | 像素工坊「麦田小屋」：哀丽秘榭木屋的 256×320 整数倍放大与相机跟随、房间布局与站位、调色板与时辰光线、白厄的演出分层与生活日程、石板回信与十种状态演出、铜枭子代理、模块与渲染、生图素材流程与验收；概念图在 `design/图片/像素工坊-2026-11-29/` |
| [frontend-phainon-identity.md](design/frontend-phainon-identity.md) | 白厄 Agent 前端视觉系统与三窗口改造规范（原始基线，已由画架信笺取代）：三套白厄原生主题色板、太阳光轮与奥赫玛几何母题、3D 三大光影预设、像素「奥赫玛阳光工坊」与导入角色换肤机制 |
| [frontend-impressionist-phainon.md](design/frontend-impressionist-phainon.md) | 印象派外光画框统一画板前端规范（素材来源，已由画架信笺取代）：固定 `16px` 清晰外光画框 + 单一连续工作板、四区分级模糊渐白轮播白厄官图、协作双子态（普通 Agent / 像素工坊）、陪伴聊天 3D 柔光同框、3.4前/3.4后黑曜熔金全站联动与 9 枚小奇美拉 GIF 踩边契约 |
| [plein-air-letters-design-plan.md](design/plein-air-letters-design-plan.md) | 「外光信笺」主窗设计稿（素材来源，已由画架信笺取代）：综合三份已验证原型的取舍，含官图笔触重画画区引擎与性能改进、未完成画布边缘、对话流内完成委派/授权/成果/失败、3.4 前「正午麦田」与 3.4 后「燃烧的黎明」整站换光、奇美拉宠物七态与动态情绪头像、素材清单、实施步骤与验收；截图在 `design/图片/外光信笺-2026-11-28/` |
| [一封木刻信.md](design/一封木刻信.md) | 「一封木刻信」陪伴对话页设计（素材来源，已由画架信笺取代）：清晰竖画与信纸、竖向细线与头像、3.4 后靛灰骨白浅金配色、窄屏横条与宠物停靠；截图在 `design/图片/一封木刻信/` |
| [jingyuan-floating-chessboard.md](design/jingyuan-floating-chessboard.md) | 景元主题「浮生棋局」：云庭昼与灯下夜两套变量与对比度、宋体与楷体分工、宣纸底纹与乌木窗棂、方形头像与折角、朱砂落印、案牍输入台、墨晕与卷轴转场、狮猫咪咪九态、皮肤层文件与验收 |
| [phainon-persona-and-lore-spec.md](design/phainon-persona-and-lore-spec.md) | 内置白厄人格内核、3.4 前 / 3.6 顶点互斥时间线裁决、声线/触发/关系三补丁、反 AI 八股 PHI 宪法与 Tier 1/2 分层世界书架构 |

## 工程工作流与治理 (`docs/workflow/` & `REVIEW.md`)

| 文档 | 内容 |
| :--- | :--- |
| [dev-workflow.md](workflow/dev-workflow.md) | 长期开发六环节工作流：只读探索、面向人的业务方案与交叉评审、双模型交接与 worktree 并行、测试分层瘦身、疑难 Bug 60% 置信度止损、周期治理与发版硬约束 |
| [REVIEW.md](../REVIEW.md) | 动态演进的 L1/L2/L3 分级代码审查清单与高频踩坑防复发记录 |

## 执行计划 (`docs/plans/`)

| 文档 | 内容 |
| :--- | :--- |
| [EXECUTION-PLAN.md](plans/EXECUTION-PLAN.md) | 从 Phase 0 技术验证到 Phase 6 安装包发布的完整执行路线图，包含源码迁移映射、验收门禁与风险应对 |
| [V0.2.0-CHARACTER-PACK-PLAN.md](plans/V0.2.0-CHARACTER-PACK-PLAN.md) | v0.2.0 角色体验包契约、白厄迁移、第二位内置角色景元、记忆域与角色切换的执行计划 |
