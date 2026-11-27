# 文档总索引

本目录按渐进式披露组织：从此处进入对应专题，避免在无关实现细节中迷失全局。新增文档必须归入对应子目录并同步更新本索引。

## 架构设计 (`docs/architecture/`)

| 文档 | 内容 |
| :--- | :--- |
| [ADR-001-architecture-decision.md](architecture/ADR-001-architecture-decision.md) | 底层架构选型裁决书：三份候选方案的求同存异、核心分歧拍板、桌面版 DSH 适配裁决、关键假设与反事实检验 |
| [system-architecture.md](architecture/system-architecture.md) | 系统分层总架构：Tauri v2 三窗口拓扑、Python Sidecar 真相源、双脑解耦、双驱动网关、统一 `CharacterBundle` 规范与语音/远程边界 |
| [event-and-visual-contract.md](architecture/event-and-visual-contract.md) | 统一事件总线、`ExecutionDriver` / `DialogueModel` 抽象契约、3D 聊天窗交互事件与像素房间动画状态机映射 |

## 设计规范 (`docs/design/`)

| 文档 | 内容 |
| :--- | :--- |
| [frontend-phainon-identity.md](design/frontend-phainon-identity.md) | 白厄 Agent 前端视觉系统与三窗口改造规范（原始基线）：三套白厄原生主题色板、太阳光轮与奥赫玛几何母题、3D 三大光影预设、像素「奥赫玛阳光工坊」与导入角色换肤机制 |
| [frontend-impressionist-phainon.md](design/frontend-impressionist-phainon.md) | Phase 2 印象派外光画框统一画板前端规范（升级首选）：固定 `16px` 清晰外光画框 + 单一连续工作板、四区分级模糊渐白轮播白厄官图、协作双子态（普通 Agent / 像素工坊）、陪伴聊天 3D 柔光同框、3.4前/3.4后黑曜熔金全站联动与 9 枚小奇美拉 GIF 踩边契约 |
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
