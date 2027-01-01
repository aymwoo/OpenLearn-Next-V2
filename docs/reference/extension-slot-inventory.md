# 扩展槽位清单

> 本文件由 `node scripts/gen-slot-inventory.mjs` 生成，请勿手工编辑。
> 校验：`node scripts/gen-slot-inventory.mjs --check`（CI 与 `server/__tests__/plugin-slot-contract.test.ts` 共用本清单）。
> 扫描口径：`src/plugin-host/types.ts` 的 `ExtensionSlot` 联合类型；`anchor:*` 是开放命名空间，不计入固定槽位。
> 引入版本：优先取源码注释里的 `vX.Y.Z`；未标注的历史槽位记为 `0.8.1*`（本次清单化登记，历史版本未在源码标注，未做推测）。
> 变更规则（新增 / 废弃槽位）见 `docs/architecture/adr-003-extension-slot-freeze.md` 与贡献者指南 §6。

## 汇总

| 项              |    数量 |
| --------------- | ------: |
| 固定槽位总数    | **191** |
| UI 渲染槽       |     182 |
| 声明式数据槽    |       9 |
| 待补消费点      |       0 |
| manifest 已声明 |     191 |

## 槽位明细

|   # | 槽位                                    | 类型    | 宿主消费点                                                                                                                                        | 引入版本 |
| --: | --------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
|   1 | `teacher.tab`                           | UI 渲染 | `src/features/shared/NavigationSidebar.tsx:227`<br>`packages/core/extension-points/metadata.ts:194` 等 8 处                                       | 0.8.1*   |
|   2 | `nav.item`                              | 声明式  | `src/components/AdminPanel.tsx:173`<br>`src/features/navigation/admin-modules.ts:4` 等 4 处                                                       | 0.8.1*   |
|   3 | `student.view`                          | UI 渲染 | `src/features/student-workspace/widgets/student-default-widgets.tsx:160`<br>`src/features/student/StudentDashboardPanel.tsx:325` 等 8 处          | 0.8.1*   |
|   4 | `classroom.tool`                        | UI 渲染 | `src/features/whiteboard/components/WhiteboardToolbar.tsx:673`<br>`packages/core/extension-points/metadata.ts:200` 等 8 处                        | 0.8.1*   |
|   5 | `teacher.dashboard.widget`              | UI 渲染 | `src/features/teacher/Dashboard.tsx:345`<br>`packages/core/extension-points/metadata.ts:206` 等 9 处                                              | 0.8.1*   |
|   6 | `student.lesson.tool`                   | UI 渲染 | `src/features/student/mode-classroom/XueanStudentClassroom.tsx:55`<br>`src/features/student/StudentLessonInteractionPanel.tsx:238` 等 3 处        | 0.8.1*   |
|   7 | `teacher.panel`                         | UI 渲染 | `src/features/teacher/Dashboard.tsx:579`<br>`src/components/PluginSandboxIframeView.tsx:65` 等 3 处                                               | v5.1     |
|   8 | `student.fullscreen`                    | UI 渲染 | `src/features/student/StudentInteractiveOverlay.tsx:677`                                                                                          | v5.1     |
|   9 | `global.setting`                        | UI 渲染 | `src/components/AdminPanel.tsx:1895`                                                                                                              | v5.1     |
|  10 | `nav.user_menu`                         | UI 渲染 | `src/components/UserMenu.tsx:177`                                                                                                                 | v5.2     |
|  11 | `classroom.quick_activity`              | UI 渲染 | `src/features/classroom/ClassroomInteractiveCockpit.tsx:1002`                                                                                     | 0.8.1*   |
|  12 | `stage.display.card`                    | UI 渲染 | `src/features/classroom/stage-display/StageDisplayPanel.tsx:374`<br>`packages/core/extension-registry/slot-contracts.generated.ts:865`            | 0.8.1*   |
|  13 | `stage.display.overlay`                 | UI 渲染 | `src/features/classroom/stage-display/StageDisplayPanel.tsx:492`<br>`packages/core/extension-registry/slot-contracts.generated.ts:876`            | 0.8.1*   |
|  14 | `stage.display.action`                  | UI 渲染 | `src/features/classroom/stage-display/StageDisplayPanel.tsx:139`<br>`packages/core/extension-registry/slot-contracts.generated.ts:851`            | 0.8.1*   |
|  15 | `editor.timeline_segment`               | UI 渲染 | `src/features/teacher/lesson-editor/SegmentEditorCard.tsx:191`<br>`packages/core/plugin-host/contribution-registry.ts:96` 等 3 处                 | 0.8.1*   |
|  16 | `editor.palette_item`                   | UI 渲染 | `src/features/teacher/lesson-editor/LessonPalette.tsx:886`<br>`packages/core/plugin-host/contribution-registry.ts:111` 等 4 处                    | 0.8.1*   |
|  17 | `classroom.countdown.widget`            | UI 渲染 | `src/features/classroom/ClassroomCountdownWidget.tsx:1300`                                                                                        | 0.8.1*   |
|  18 | `classroom.countdown.action`            | UI 渲染 | `src/features/classroom/ClassroomCountdownWidget.tsx:1287`                                                                                        | 0.8.1*   |
|  19 | `student.classroom.countdown`           | UI 渲染 | `src/features/student/StudentCountdownBanner.tsx:361`                                                                                             | 0.8.1*   |
|  20 | `student.quick_actions.item`            | UI 渲染 | `src/features/student/components/StudentQuickActionsFloatingMenu.tsx:683`                                                                         | 0.8.1*   |
|  21 | `student.quick_actions.action`          | UI 渲染 | `src/features/student/components/StudentQuickActionsFloatingMenu.tsx:697`                                                                         | 0.8.1*   |
|  22 | `student.quick_actions.fab`             | UI 渲染 | `src/features/student/components/StudentQuickActionsFloatingMenu.tsx:802`                                                                         | 0.8.1*   |
|  23 | `classroom.portal.telemetry`            | UI 渲染 | `src/features/classroom/ClassroomHome.tsx:501`                                                                                                    | 0.8.1*   |
|  24 | `classroom.portal.course_badge`         | UI 渲染 | `src/features/classroom/ClassroomHome.tsx:659`                                                                                                    | 0.8.1*   |
|  25 | `classroom.portal.teaching_mode`        | UI 渲染 | `src/features/classroom/ClassroomHome.tsx:724`                                                                                                    | 0.8.1*   |
|  26 | `classroom.portal.insight`              | UI 渲染 | `src/features/classroom/ClassroomHome.tsx:737`                                                                                                    | 0.8.1*   |
|  27 | `classroom.portal.preflight`            | UI 渲染 | `src/features/classroom/ClassroomHome.tsx:682`                                                                                                    | 0.8.1*   |
|  28 | `classroom.portal.launch_action`        | UI 渲染 | `src/features/classroom/ClassroomHome.tsx:712`                                                                                                    | 0.8.1*   |
|  29 | `classroom.notification.tabs`           | UI 渲染 | `src/features/classroom/notifications/ParentNotificationModal.tsx:242`                                                                            | 0.8.1*   |
|  30 | `classroom.pacing.dashboard`            | UI 渲染 | `src/features/classroom/pacing/MasteryPredictionModal.tsx:260`                                                                                    | 0.8.1*   |
|  31 | `classroom.diagnostic.feed`             | UI 渲染 | `src/features/classroom/diagnostics/DiagnosticCenterModal.tsx:149`                                                                                | 0.8.1*   |
|  32 | `classroom.collab.canvas`               | UI 渲染 | `src/features/classroom/collab-whiteboard/GroupCollabWhiteboardModal.tsx:959`                                                                     | 0.8.1*   |
|  33 | `classroom.topbar.action`               | UI 渲染 | `src/features/classroom/ClassroomInteractiveCockpit.tsx:1027`                                                                                     | 0.8.1*   |
|  34 | `classroom.topbar.pill`                 | UI 渲染 | `src/features/classroom/ClassroomInteractiveCockpit.tsx:1035`                                                                                     | 0.8.1*   |
|  35 | `classroom.attribution.award`           | UI 渲染 | `src/features/classroom/ClassroomAttributionModal.tsx:474`                                                                                        | 0.8.1*   |
|  36 | `classroom.attribution.action`          | UI 渲染 | `src/features/classroom/ClassroomAttributionModal.tsx:527`                                                                                        | 0.8.1*   |
|  37 | `classroom.leaderboard.action`          | UI 渲染 | `src/features/classroom/ClassroomLeaderboardModal.tsx:575`                                                                                        | 0.8.1*   |
|  38 | `student.profile.tab`                   | UI 渲染 | `src/features/student/StudentGrowthProfileModal.tsx:511`<br>`src/plugin-host/extension-point-renderer.tsx:961`                                    | 0.8.1*   |
|  39 | `student.profile.dimension`             | UI 渲染 | `src/features/student/StudentGrowthProfileModal.tsx:747`                                                                                          | 0.8.1*   |
|  40 | `student.profile.card`                  | UI 渲染 | `src/features/student/StudentGrowthProfileModal.tsx:789`                                                                                          | 0.8.1*   |
|  41 | `student.profile.action`                | UI 渲染 | `src/features/student/StudentGrowthProfileModal.tsx:482`                                                                                          | 0.8.1*   |
|  42 | `student.profile.timeline_item`         | UI 渲染 | `src/features/student/StudentGrowthProfileModal.tsx:859`                                                                                          | 0.8.1*   |
|  43 | `classroom.header.action`               | UI 渲染 | `src/features/classroom/ClassroomInteractiveCockpit.tsx:1048`                                                                                     | 0.8.1*   |
|  44 | `classroom.barometer.metric`            | UI 渲染 | `src/features/classroom/PacingDashboardModal.tsx:215`                                                                                             | 0.8.1*   |
|  45 | `classroom.agenda.action`               | UI 渲染 | `src/features/classroom/ClassroomTimelineSidebar.tsx:894`                                                                                         | 0.8.1*   |
|  46 | `whiteboard.dock.plugin`                | UI 渲染 | `src/features/whiteboard/InteractiveWhiteboard.tsx:5053`                                                                                          | 0.8.1*   |
|  47 | `whiteboard.canvas.widget`              | UI 渲染 | `src/features/whiteboard/InteractiveWhiteboard.tsx:5042`                                                                                          | 0.8.1*   |
|  48 | `classroom.audit.event`                 | UI 渲染 | `src/features/classroom/diagnostics/DiagnosticCenterModal.tsx:229`                                                                                | 0.8.1*   |
|  49 | `peer_review.rubric.dimension`          | UI 渲染 | `src/features/classroom/peer-review/PeerReviewRubricModal.tsx:124`<br>`src/features/classroom/peer-review/PeerReviewRubricStats.tsx:66`           | 0.8.1*   |
|  50 | `peer_review.badge`                     | UI 渲染 | `src/features/classroom/peer-review/PeerReviewMatrixPanel.tsx:175`                                                                                | 0.8.1*   |
|  51 | `peer_review.action`                    | UI 渲染 | `src/features/classroom/peer-review/PeerReviewLeaderboardPanel.tsx:162`<br>`src/features/classroom/peer-review/PeerReviewTelemetryHeader.tsx:227` | 0.8.1*   |
|  52 | `peer_review.showcase.widget`           | UI 渲染 | `src/features/classroom/peer-review/SpotlightDualWorkArena.tsx:479`<br>`packages/core/extension-registry/slot-contracts.generated.ts:818`         | 0.8.1*   |
|  53 | `peer_review.work.preview`              | UI 渲染 | `src/features/classroom/peer-review/SpotlightDualWorkArena.tsx:77`<br>`packages/core/extension-registry/slot-contracts.generated.ts:829`          | 0.8.1*   |
|  54 | `classroom.seating.toolbar`             | UI 渲染 | `src/features/classroom/ComputerLabSeatingMap.tsx:173`<br>`packages/core/extension-registry/slot-contracts.generated.ts:605`                      | 0.8.1*   |
|  55 | `classroom.seating.legend`              | UI 渲染 | `src/features/classroom/ComputerLabSeatingMap.tsx:248`<br>`packages/core/extension-registry/slot-contracts.generated.ts:559`                      | 0.8.1*   |
|  56 | `classroom.seating.seat_badge`          | UI 渲染 | `src/features/classroom/ComputerLabSeatingMap.tsx:338`<br>`packages/core/extension-registry/slot-contracts.generated.ts:579`                      | 0.8.1*   |
|  57 | `classroom.seating.seat_actions`        | UI 渲染 | `src/features/classroom/ComputerLabSeatingMap.tsx:344`<br>`packages/core/extension-registry/slot-contracts.generated.ts:568`                      | 0.8.1*   |
|  58 | `classroom.seating.summary`             | UI 渲染 | `src/features/classroom/ComputerLabSeatingMap.tsx:279`<br>`packages/core/extension-registry/slot-contracts.generated.ts:595`                      | 0.8.1*   |
|  59 | `whiteboard.autosave.status`            | UI 渲染 | `src/features/teacher/LessonEditorView.tsx:321`                                                                                                   | 0.8.1*   |
|  60 | `whiteboard.autosave.action`            | UI 渲染 | `src/features/teacher/LessonEditorView.tsx:330`                                                                                                   | 0.8.1*   |
|  61 | `classroom.preclass.passcode_action`    | UI 渲染 | `src/features/classroom/PreClassReadyView.tsx:792`                                                                                                | 0.8.1*   |
|  62 | `classroom.preclass.passcode_addon`     | UI 渲染 | `src/features/classroom/PreClassReadyView.tsx:807`                                                                                                | 0.8.1*   |
|  63 | `class.tab`                             | UI 渲染 | `src/features/teacher/classes/ClassesView.tsx:757`<br>`src/features/teacher/classes/ClassTabs.tsx:77` 等 3 处                                     | 0.8.1*   |
|  64 | `class.batch.action`                    | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:604`<br>`packages/core/extension-registry/slot-contracts.generated.ts:297`                   | 0.8.1*   |
|  65 | `student.row.panel`                     | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:1191`                                                                                        | 0.8.1*   |
|  66 | `class.list.toolbar.action`             | UI 渲染 | `src/features/teacher/classes/ClassesView.tsx:575`<br>`packages/core/extension-registry/slot-contracts.generated.ts:376`                          | 0.8.1*   |
|  67 | `student.enroll.source`                 | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:423`<br>`packages/core/extension-registry/slot-contracts.generated.ts:919`                   | 0.8.1*   |
|  68 | `student.row.action`                    | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:770`<br>`packages/core/extension-registry/slot-contracts.generated.ts:981`                   | 0.8.1*   |
|  69 | `student.row.badge`                     | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:737`<br>`packages/core/extension-registry/slot-contracts.generated.ts:996`                   | 0.8.1*   |
|  70 | `class.list.batch.action`               | UI 渲染 | `src/features/teacher/classes/ClassesView.tsx:371`<br>`packages/core/extension-registry/slot-contracts.generated.ts:355`                          | 0.8.1*   |
|  71 | `class.card.badge`                      | UI 渲染 | `src/features/teacher/classes/ClassRowHeader.tsx:107`<br>`packages/core/extension-registry/slot-contracts.generated.ts:335`                       | 0.8.1*   |
|  72 | `student.settings.addon`                | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:1127`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1031`                 | 0.8.1*   |
|  73 | `student.row.tab`                       | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:834`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1004` 等 3 处          | 0.8.1*   |
|  74 | `student.roster.filter`                 | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:545`<br>`packages/core/extension-registry/slot-contracts.generated.ts:953`                   | 0.8.1*   |
|  75 | `student.roster.summary`                | UI 渲染 | `src/features/teacher/classes/ClassStudentsPanel.tsx:1296`<br>`packages/core/extension-registry/slot-contracts.generated.ts:972`                  | 0.8.1*   |
|  76 | `class.create.source`                   | UI 渲染 | `src/features/teacher/classes/ClassesView.tsx:569`<br>`packages/core/extension-registry/slot-contracts.generated.ts:342`                          | 0.8.1*   |
|  77 | `editor.header.action`                  | UI 渲染 | `src/features/teacher/LessonEditorView.tsx:398`                                                                                                   | 0.8.1*   |
|  78 | `classroom.post_class.widget`           | UI 渲染 | `src/features/classroom/PostClassWrapupView.tsx:499`                                                                                              | 0.8.1*   |
|  79 | `courseware.viewer.toolbar`             | UI 渲染 | `src/features/courseware/InteractiveCoursewareViewer.tsx:135`                                                                                     | 0.8.1*   |
|  80 | `courseware.viewer.overlay`             | UI 渲染 | `src/features/courseware/InteractiveCoursewareViewer.tsx:160`                                                                                     | 0.8.1*   |
|  81 | `courseware.host`                       | 声明式  | `packages/core/plugin-host/contribution-registry.ts:460`<br>`server/services/courseware-host-catalog.ts:2`                                        | 0.8.1*   |
|  82 | `courseware.attempt.answer_details`     | UI 渲染 | `src/features/courseware/CoursewareAnswerDetailsPanel.tsx:197`<br>`packages/core/extension-registry/slot-contracts.generated.ts:717`              | 0.8.1*   |
|  83 | `timetable.tab`                         | UI 渲染 | `src/components/TimetableManager.tsx:1496`<br>`src/plugin-host/extension-point-renderer.tsx:808`                                                  | 0.8.1*   |
|  84 | `admin.tab`                             | UI 渲染 | `src/components/AdminPanel.tsx:734`<br>`src/features/navigation/admin-modules.ts:58` 等 3 处                                                      | 0.8.1*   |
|  85 | `help.plugin_docs`                      | UI 渲染 | `src/features/teacher/help/PluginDocsViewer.tsx:21`                                                                                               | 0.8.1*   |
|  86 | `student.classroom.overlay`             | UI 渲染 | `src/features/student/StudentInteractiveOverlay.tsx:669`<br>`src/components/PluginSandboxIframeView.tsx:66` 等 3 处                               | 0.8.1*   |
|  87 | `assignment.submission.preview`         | UI 渲染 | `src/components/StudentAssignmentEvalPanel.tsx:332`<br>`packages/core/extension-registry/slot-contracts.generated.ts:286`                         | 0.8.1*   |
|  88 | `assignment.submission.actions`         | UI 渲染 | `src/components/StudentAssignmentEvalPanel.tsx:344`<br>`packages/core/extension-registry/slot-contracts.generated.ts:263`                         | 0.8.1*   |
|  89 | `assignment.file.preview`               | UI 渲染 | `src/components/AssignmentFilePreview.tsx:283`<br>`packages/core/extension-registry/slot-contracts.generated.ts:226` 等 3 处                      | 0.8.1*   |
|  90 | `header.action`                         | UI 渲染 | `src/components/AppHeader.tsx:412`<br>`packages/core/extension-registry/slot-contracts.generated.ts:788`                                          | 0.8.1*   |
|  91 | `statusbar.item`                        | UI 渲染 | `src/components/AppStatusBar.tsx:41`<br>`packages/core/extension-registry/slot-contracts.generated.ts:887`                                        | 0.8.1*   |
|  92 | `whiteboard.renderer`                   | UI 渲染 | `src/features/whiteboard/InteractiveWhiteboard.tsx:4182`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1124` 等 6 处           | 0.8.1*   |
|  93 | `whiteboard.selection.toolbar`          | UI 渲染 | `src/features/whiteboard/InteractiveWhiteboard.tsx:4881`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1146` 等 3 处           | 0.8.1*   |
|  94 | `whiteboard.context_menu`               | UI 渲染 | `src/features/whiteboard/InteractiveWhiteboard.tsx:5016`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1064` 等 3 处           | 0.8.1*   |
|  95 | `whiteboard.pagebar.action`             | UI 渲染 | `src/features/whiteboard/components/WhiteboardPageBar.tsx:307`<br>`packages/core/extension-registry/slot-contracts.generated.ts:497`              | 0.8.1*   |
|  96 | `whiteboard.page_drawer.action`         | UI 渲染 | `src/features/whiteboard/components/WhiteboardPageBar.tsx:481`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1084`             | 0.8.1*   |
|  97 | `whiteboard.properties.addon`           | UI 渲染 | `src/features/whiteboard/components/WhiteboardPropertiesSidebar.tsx:691`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1112`   | 0.8.1*   |
|  98 | `command_palette.item`                  | 声明式  | `packages/interactive-lab/src/frontend.ts:39`<br>`packages/plugin-sdk/scaffold/templates/full-stack/src/frontend.tsx:63` 等 5 处                  | 0.8.1*   |
|  99 | `quick_insert.item`                     | 声明式  | `src/features/quick-insert/builtin-items.ts:16`<br>`src/features/quick-insert/quick-insert-menu.tsx:40`                                           | 0.8.1*   |
| 100 | `ai.prompt.template`                    | 声明式  | `src/features/shared/AiPromptTemplatePicker.tsx:12`                                                                                               | 0.8.1*   |
| 101 | `ai.skill.provider`                     | 声明式  | `server/ai-agent.ts:278`<br>`server/skill-registry.ts:5`                                                                                          | 0.8.1*   |
| 102 | `course.list.toolbar.action`            | UI 渲染 | `src/features/teacher/CourseManagement.tsx:231`<br>`packages/core/extension-registry/slot-contracts.generated.ts:707`                             | 0.8.1*   |
| 103 | `course.card.action`                    | UI 渲染 | `src/features/teacher/CourseManagement.tsx:550`<br>`packages/core/extension-registry/slot-contracts.generated.ts:690`                             | 0.8.1*   |
| 104 | `course.card.badge`                     | UI 渲染 | `src/features/teacher/CourseManagement.tsx:424`<br>`packages/core/extension-registry/slot-contracts.generated.ts:699`                             | 0.8.1*   |
| 105 | `course.wizard.quick_apply`             | UI 渲染 | `src/features/modals/CourseWizardModal.tsx:567`                                                                                                   | 0.8.1*   |
| 106 | `editor.segment.action`                 | UI 渲染 | `src/features/teacher/lesson-editor/SegmentEditorCard.tsx:61`<br>`packages/core/extension-registry/slot-contracts.generated.ts:746`               | 0.8.1*   |
| 107 | `classroom.cockpit.drawer.item`         | UI 渲染 | `src/features/classroom/ClassroomInteractiveCockpit.tsx:1010`<br>`packages/core/extension-registry/slot-contracts.generated.ts:438`               | 0.8.1*   |
| 108 | `classroom.alert.banner`                | UI 渲染 | `src/features/classroom/ClassroomInteractiveCockpit.tsx:784`<br>`packages/core/extension-registry/slot-contracts.generated.ts:428`                | 0.8.1*   |
| 109 | `classroom.stage.display.ticker`        | UI 渲染 | `src/features/classroom/stage-display/StageDisplayPanel.tsx:188`<br>`packages/core/extension-registry/slot-contracts.generated.ts:620`            | 0.8.1*   |
| 110 | `classroom.post_class.exporter`         | UI 渲染 | `src/features/classroom/PostClassWrapupView.tsx:479`<br>`packages/core/di/report-export-registry.ts:4` 等 3 处                                    | 0.8.1*   |
| 111 | `classroom.focus.report`                | UI 渲染 | `src/features/classroom/post-class/FocusAwayReportCard.tsx:187`<br>`packages/core/extension-registry/slot-contracts.generated.ts:448`             | 0.8.1*   |
| 112 | `assessment.list.card`                  | UI 渲染 | `src/features/assessment/AssessmentCenter.tsx:303`<br>`src/features/assessment/student/StudentAssessmentsView.tsx:381` 等 3 处                    | 0.8.1*   |
| 113 | `assessment.attempt.toolbar`            | UI 渲染 | `src/features/assessment/student/StudentAssessmentsView.tsx:686`<br>`packages/core/extension-registry/slot-contracts.generated.ts:79`             | 0.8.1*   |
| 114 | `assessment.stats.card`                 | UI 渲染 | `src/features/assessment/StatsPanel.tsx:115`<br>`packages/core/extension-registry/slot-contracts.generated.ts:195`                                | 0.8.1*   |
| 115 | `assessment.bank.toolbar.action`        | UI 渲染 | `src/features/assessment/QuestionBankPanel.tsx:169`<br>`packages/core/extension-registry/slot-contracts.generated.ts:128`                         | 0.8.1*   |
| 116 | `assessment.bank.item.action`           | UI 渲染 | `src/features/assessment/QuestionBankPanel.tsx:254`<br>`packages/core/extension-registry/slot-contracts.generated.ts:113`                         | 0.8.1*   |
| 117 | `assessment.bank.import.source`         | UI 渲染 | `src/features/assessment/QuestionBankPanel.tsx:152`<br>`packages/core/extension-registry/slot-contracts.generated.ts:100` 等 3 处                 | 0.8.1*   |
| 118 | `assessment.bank.filter`                | UI 渲染 | `src/features/assessment/QuestionBankPanel.tsx:192`<br>`packages/core/extension-registry/slot-contracts.generated.ts:88`                          | 0.8.1*   |
| 119 | `assessment.bank.item.preview`          | UI 渲染 | `src/features/assessment/QuestionBankPanel.tsx:269`<br>`packages/core/extension-registry/slot-contracts.generated.ts:121`                         | 0.8.1*   |
| 120 | `assessment.editor.item.addon`          | UI 渲染 | `src/features/assessment/AssessmentEditor.tsx:561`<br>`packages/core/assessment/extension-sensitivity.ts:38`                                      | 0.8.1*   |
| 121 | `assessment.editor.settings.addon`      | UI 渲染 | `src/features/assessment/AssessmentEditor.tsx:408`<br>`packages/core/extension-registry/slot-contracts.generated.ts:142`                          | 0.8.1*   |
| 122 | `assessment.publish.preflight`          | UI 渲染 | `src/features/assessment/AssessmentEditor.tsx:766`<br>`packages/core/extension-registry/slot-contracts.generated.ts:174`                          | 0.8.1*   |
| 123 | `assessment.grading.toolbar.action`     | UI 渲染 | `src/features/assessment/GradingPanel.tsx:195`<br>`packages/core/extension-registry/slot-contracts.generated.ts:153`                              | 0.8.1*   |
| 124 | `assessment.grading.answer.addon`       | UI 渲染 | `src/features/assessment/GradingPanel.tsx:408`<br>`packages/core/assessment/extension-sensitivity.ts:32`                                          | 0.8.1*   |
| 125 | `assessment.stats.item.addon`           | UI 渲染 | `src/features/assessment/StatsPanel.tsx:195`<br>`packages/core/extension-registry/slot-contracts.generated.ts:204`                                | 0.8.1*   |
| 126 | `assessment.attempt.question.addon`     | UI 渲染 | `src/features/assessment/student/StudentAssessmentsView.tsx:745`<br>`packages/core/extension-registry/slot-contracts.generated.ts:68`             | 0.8.1*   |
| 127 | `assessment.result.item.addon`          | UI 渲染 | `src/features/assessment/student/StudentAssessmentsView.tsx:902`<br>`packages/core/assessment/extension-sensitivity.ts:41` 等 3 处                | 0.8.1*   |
| 128 | `timetable.toolbar.action`              | UI 渲染 | `src/components/TimetableManager.tsx:1516`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1054`                                 | 0.8.1*   |
| 129 | `timetable.card.badge`                  | UI 渲染 | `src/components/timetable/sub-views/TimetableCalendarView.tsx:286`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1046`         | 0.8.1*   |
| 130 | `computer_lab.toolbar.action`           | UI 渲染 | `src/components/ComputerLabManager.tsx:603`<br>`packages/core/extension-registry/slot-contracts.generated.ts:670`                                 | 0.8.1*   |
| 131 | `computer_lab.seat.overlay`             | UI 渲染 | `src/components/ComputerLabManager.tsx:1125`<br>`packages/core/extension-registry/slot-contracts.generated.ts:631`                                | 0.8.1*   |
| 132 | `computer_lab.seating.toolbar`          | UI 渲染 | `src/components/ComputerLabManager.tsx:946`<br>`packages/core/extension-registry/slot-contracts.generated.ts:659`                                 | 0.8.1*   |
| 133 | `computer_lab.unassigned.item`          | UI 渲染 | `src/components/ComputerLabManager.tsx:1311`<br>`packages/core/extension-registry/slot-contracts.generated.ts:680`                                | 0.8.1*   |
| 134 | `computer_lab.seating.sidebar`          | UI 渲染 | `src/components/ComputerLabManager.tsx:1209`<br>`packages/core/extension-registry/slot-contracts.generated.ts:648`                                | 0.8.1*   |
| 135 | `computer_lab.seating.save_hook`        | 声明式  | `src/components/ComputerLabManager.tsx:408`                                                                                                       | 0.8.1*   |
| 136 | `student.dashboard.hero_widget`         | UI 渲染 | `src/features/student/StudentDashboardPanel.tsx:404`<br>`packages/core/extension-registry/slot-contracts.generated.ts:909`                        | 0.8.1*   |
| 137 | `student.assignment.toolbar.action`     | UI 渲染 | `src/features/student/StudentAssignmentHeader.tsx:24`<br>`packages/core/extension-registry/slot-contracts.generated.ts:902`                       | 0.8.1*   |
| 138 | `student.lesson.notes_addon`            | UI 渲染 | `src/features/student/mode-classroom/WhiteboardStudentClassroom.tsx:82`<br>`packages/core/extension-registry/slot-contracts.generated.ts:934`     | 0.8.1*   |
| 139 | `student.lesson.toolbox`                | UI 渲染 | `src/features/student/mode-classroom/WhiteboardStudentClassroom.tsx:91`<br>`packages/core/extension-registry/slot-contracts.generated.ts:944`     | 0.8.1*   |
| 140 | `admin.dashboard.card`                  | UI 渲染 | `src/components/AdminPanel.tsx:1039`<br>`packages/core/extension-registry/slot-contracts.generated.ts:31`                                         | 0.8.1*   |
| 141 | `admin.user.action`                     | UI 渲染 | `src/components/AdminPanel.tsx:1991`<br>`packages/core/extension-registry/slot-contracts.generated.ts:43`                                         | 0.8.1*   |
| 142 | `header.status_pill`                    | UI 渲染 | `src/components/AppHeader.tsx:182`<br>`packages/core/extension-registry/slot-contracts.generated.ts:802`                                          | 0.8.1*   |
| 143 | `ai_sidebar.tab`                        | UI 渲染 | `src/features/shared/RightSidebar.tsx:176`<br>`packages/core/extension-registry/slot-contracts.generated.ts:53` 等 3 处                           | 0.8.1*   |
| 144 | `assignment.grade.toolbar.action`       | UI 渲染 | `src/components/TeacherAssignmentGradePanel.tsx:253`                                                                                              | 0.8.1*   |
| 145 | `assignment.grade.item.addon`           | UI 渲染 | `src/components/TeacherAssignmentGradePanel.tsx:567`                                                                                              | 0.8.1*   |
| 146 | `assignment.grade.rubric.addon`         | UI 渲染 | `src/components/TeacherAssignmentGradePanel.tsx:313`                                                                                              | 0.8.1*   |
| 147 | `student.segment.gate_fallback`         | UI 渲染 | `src/features/student/mode-classroom/XueanStudentClassroom.tsx:73`<br>`src/features/student/StudentLessonInteractionPanel.tsx:281`                | 0.8.1*   |
| 148 | `editor.segment.type_config`            | UI 渲染 | `src/features/teacher/lesson-editor/SegmentEditorCard.tsx:179`                                                                                    | 0.8.1*   |
| 149 | `timetable.import.source`               | UI 渲染 | `src/components/timetable/sub-views/TimetableOcrView.tsx:227`                                                                                     | 0.8.1*   |
| 150 | `timetable.entry.action`                | UI 渲染 | `src/components/timetable/sub-views/TimetableCalendarView.tsx:291`                                                                                | 0.8.1*   |
| 151 | `classroom.active_segment.main`         | UI 渲染 | `src/features/classroom/LiveClassroomMiddleWorkspace.tsx:355`<br>`packages/core/extension-registry/slot-contracts.generated.ts:401` 等 6 处       | 0.8.1*   |
| 152 | `classroom.active_segment.student_main` | UI 渲染 | `src/features/student/StudentLessonView.tsx:437`<br>`src/features/classroom/mode-pack/registerWhiteboardModePack.ts:42` 等 5 处                   | 0.8.1*   |
| 153 | `classroom.prep`                        | UI 渲染 | `src/features/classroom/mode-pack/ModePackPrepShell.tsx:198`<br>`packages/core/extension-registry/slot-contracts.generated.ts:540` 等 5 处        | 0.8.1*   |
| 154 | `classroom.prep.addon`                  | UI 渲染 | `src/features/teacher/LessonEditorView.tsx:410`<br>`src/features/teacher/xuean/XueanEditor.tsx:135` 等 3 处                                       | 0.8.1*   |
| 155 | `classroom.outline`                     | UI 渲染 | `src/features/classroom/ClassroomTimelineSidebar.tsx:690`<br>`src/plugin-host/extension-point-renderer.tsx:596`                                   | 0.8.1*   |
| 156 | `classroom.outline.page_action`         | UI 渲染 | `src/features/classroom/ClassroomTimelineSidebar.tsx:856`<br>`packages/core/extension-registry/slot-contracts.generated.ts:484`                   | 0.8.1*   |
| 157 | `classroom.outline.activity_action`     | UI 渲染 | `src/features/classroom/ClassroomTimelineSidebar.tsx:240`<br>`packages/core/extension-registry/slot-contracts.generated.ts:463`                   | 0.8.1*   |
| 158 | `student.academic_year.metric_card`     | UI 渲染 | `src/features/student/StudentAcademicYearComparison.tsx:377`                                                                                      | 0.8.1*   |
| 159 | `editor.timeline.node_badge`            | UI 渲染 | `src/features/teacher/lesson-editor/SegmentEditorCard.tsx:57`<br>`src/features/teacher/lesson-editor/TimelineRail.tsx:207`                        | 0.8.1*   |
| 160 | `student.segment.badge`                 | UI 渲染 | `src/features/student/mode-classroom/XueanStudentClassroom.tsx:39`<br>`src/features/student/StudentLessonContentPanel.tsx:128`                    | 0.8.1*   |
| 161 | `header.async_task.item`                | UI 渲染 | `src/components/AppHeader.tsx:216`                                                                                                                | 0.8.1*   |
| 162 | `classroom.toolbar.quick_action`        | UI 渲染 | `src/features/classroom/ClassroomToolbarQuickActions.tsx:152`<br>`src/features/classroom/LiveClassroomHeaderBar.tsx:670` 等 3 处                  | 0.8.1*   |
| 163 | `classroom.monitor.header_action`       | UI 渲染 | `src/features/classroom/student-monitor/LiveStudentMonitorPanel.tsx:235`                                                                          | 0.8.1*   |
| 164 | `classroom.submissions.toolbar`         | UI 渲染 | `src/features/classroom/LiveSubmissionsPanel.tsx:173`                                                                                             | 0.8.1*   |
| 165 | `classroom.top_performers.action`       | UI 渲染 | `src/features/teacher/TopPerformersWidget.tsx:479`                                                                                                | 0.8.1*   |
| 166 | `classroom.showcase_diff.action`        | UI 渲染 | `src/features/classroom/showcase-diff/ShowcaseDiffModal.tsx:348`                                                                                  | 0.8.1*   |
| 167 | `classroom.macro_runner.action`         | UI 渲染 | `src/features/classroom/ecosystem/macro-engine/ClassroomMacroRunnerModal.tsx:206`                                                                 | 0.8.1*   |
| 168 | `classroom.hardware_bridge.addon`       | UI 渲染 | `src/features/classroom/ecosystem/hardware-bridge/HardwareBridgeSettingsModal.tsx:183`                                                            | 0.8.1*   |
| 169 | `classroom.sessions.action`             | UI 渲染 | `src/features/classroom/ClassroomSessionManager.tsx:308`                                                                                          | 0.8.1*   |
| 170 | `xuean.activity.type`                   | 声明式  | `server/routes/lesson-activities.ts:590`<br>`server/services/xuean-activity-types.ts:6`                                                           | 0.8.1*   |
| 171 | `xuean.activity.editor`                 | UI 渲染 | `src/features/teacher/xuean/XueanActivitiesPanel.tsx:891`<br>`src/plugin-host/extension-point-renderer.tsx:66`                                    | 0.8.1*   |
| 172 | `xuean.activity.student`                | UI 渲染 | `src/features/student/xuean/StudentXueanView.tsx:954`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1264` 等 3 处              | 0.8.1*   |
| 173 | `xuean.activity.teacher`                | UI 渲染 | `src/features/teacher/xuean/ProgressPanel.tsx:430`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1308`                         | 0.8.1*   |
| 174 | `xuean.editor.toolbar`                  | UI 渲染 | `src/features/teacher/xuean/XueanActivitiesPanel.tsx:324`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1361`                  | 0.8.1*   |
| 175 | `xuean.activity.card.action`            | UI 渲染 | `src/features/teacher/xuean/XueanActivitiesPanel.tsx:545`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1165`                  | 0.8.1*   |
| 176 | `xuean.activity.card.badge`             | UI 渲染 | `src/features/teacher/xuean/XueanActivitiesPanel.tsx:522`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1175`                  | 0.8.1*   |
| 177 | `xuean.activity.editor.footer`          | UI 渲染 | `src/features/teacher/xuean/XueanActivitiesPanel.tsx:1162`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1217` 等 3 处         | 0.8.1*   |
| 178 | `xuean.activity.editor.section`         | UI 渲染 | `src/features/teacher/xuean/XueanActivitiesPanel.tsx:129`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1237` 等 3 处          | 0.8.1*   |
| 179 | `xuean.activity.editor.field`           | 声明式  | `packages/core/activity-contract/editor-fields.ts:10`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1183` 等 4 处              | 0.8.1*   |
| 180 | `xuean.courseware.card.action`          | UI 渲染 | `src/features/teacher/xuean/SelectedCoursewareCard.tsx:135`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1345`                | 0.8.1*   |
| 181 | `xuean.activity.student.addon`          | UI 渲染 | `src/features/student/xuean/StudentXueanView.tsx:970`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1290` 等 3 处              | 0.8.1*   |
| 182 | `xuean.progress.summary`                | UI 渲染 | `src/features/student/xuean/StudentXueanView.tsx:362`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1383`                      | 0.8.1*   |
| 183 | `xuean.home.block`                      | UI 渲染 | `src/features/student/xuean/StudentXueanView.tsx:451`<br>`packages/core/extension-registry/slot-contracts.generated.ts:1371`                      | 0.8.1*   |
| 184 | `gradebook.toolbar.action`              | UI 渲染 | `src/components/SemesterGradeManager.tsx:423`<br>`packages/core/extension-registry/slot-contracts.generated.ts:766`                               | 0.8.1*   |
| 185 | `gradebook.column.addon`                | UI 渲染 | `src/components/SemesterGradeManager.tsx:706`<br>`packages/core/extension-registry/slot-contracts.generated.ts:757`                               | 0.8.1*   |
| 186 | `notification.item`                     | UI 渲染 | `src/features/modals/NotificationsDropdown.tsx:110`<br>`packages/core/extension-registry/slot-contracts.generated.ts:811`                         | 0.8.1*   |
| 187 | `assignment.list.toolbar.action`        | UI 渲染 | `src/features/teacher/classes/ClassAssignmentsPanel.tsx:182`<br>`packages/core/extension-registry/slot-contracts.generated.ts:253`                | 0.8.1*   |
| 188 | `assignment.card.action`                | UI 渲染 | `src/features/teacher/classes/ClassAssignmentsPanel.tsx:331`<br>`packages/core/extension-registry/slot-contracts.generated.ts:216`                | 0.8.1*   |
| 189 | `plugin.center.tab`                     | UI 渲染 | `src/components/PluginCenter.tsx:605`<br>`packages/core/extension-registry/slot-contracts.generated.ts:839` 等 3 处                               | 0.8.1*   |
| 190 | `courseware.hub.toolbar`                | UI 渲染 | `src/features/teacher/CoursewareHubPanel.tsx:220`<br>`packages/core/extension-registry/slot-contracts.generated.ts:739`                           | 0.8.1*   |
| 191 | `courseware.card.action`                | UI 渲染 | `src/features/teacher/CoursewareHubPanel.tsx:493`<br>`packages/core/extension-registry/slot-contracts.generated.ts:731`                           | 0.8.1*   |
