# 路由端点清单

> 本文件由 `node scripts/gen-route-inventory.mjs` 生成，请勿手工编辑。
> 扫描口径：`server/routes/*.ts` 与 `server.ts` 中的 `app.<method>(path, ...middlewares, handler)` 调用点。
> 一个调用点算一个注册点：for 循环里的动态路径按调用点计一次（运行时展开为多条），retired/active 两套分支各计一次。
> 与计划的 506 + 4 差异：文本匹配把 `server/routes/plugin-api-gateway.ts` 的 JSDoc 示例行也计入了；按 AST 实际注册点为 505 + 4。

## 汇总

| 来源                 |  注册点 |
| -------------------- | ------: |
| `server/routes/*.ts` |     525 |
| `server.ts`（内联）  |       4 |
| **合计**             | **529** |

| 方法   | 数量 |
| ------ | ---: |
| GET    |  225 |
| POST   |  221 |
| PUT    |   35 |
| PATCH  |    6 |
| DELETE |   39 |
| ALL    |    3 |

| 鉴权口径       | 数量 | 说明                                               |
| -------------- | ---: | -------------------------------------------------- |
| 已声明数据范围 |  241 | `requireScopedAuth(...)` / `declareDataScope(...)` |
| 仅角色认证     |  245 | `requireAuth(...)`，未声明数据范围                 |
| 自定义守卫     |   10 | 业务中间件（如白板写权限），需人工评估数据范围     |
| 匿名           |   33 | 未挂认证中间件                                     |

## server/routes/activity-providers.ts（4 个）

| 方法 | 路径                                       | 鉴权中间件                           | 数据范围        |  行 |
| ---- | ------------------------------------------ | ------------------------------------ | --------------- | --: |
| GET  | `/api/activity-providers`                  | `requireScopedAuth('authenticated')` | `authenticated` |  46 |
| POST | `/api/activity-providers/:providerId/runs` | `requireScopedAuth('authenticated')` | `authenticated` |  79 |
| GET  | `/api/activity-runs`                       | `requireScopedAuth('authenticated')` | `authenticated` | 105 |
| POST | `/api/activity-runs/:runId/${action}`      | `requireScopedAuth('authenticated')` | `authenticated` | 121 |

## server/routes/admin.ts（5 个）

| 方法 | 路径                            | 鉴权中间件                                | 数据范围 |  行 |
| ---- | ------------------------------- | ----------------------------------------- | -------- | --: |
| GET  | `/api/system/encryption-status` | `requireAuth('administrator')`            | —        |  18 |
| GET  | `/api/system/check-upgrade`     | `requireAuth('teacher', 'administrator')` | —        |  34 |
| POST | `/api/admin/seed-demo`          | `requireAuth('administrator')`            | —        |  94 |
| POST | `/api/classes/import`           | `requireAuth('teacher', 'administrator')` | —        | 109 |
| POST | `/api/students/import`          | `requireAuth('teacher', 'administrator')` | —        | 168 |

## server/routes/answers.ts（14 个）

| 方法 | 路径                                                     | 鉴权中间件                           | 数据范围        |  行 |
| ---- | -------------------------------------------------------- | ------------------------------------ | --------------- | --: |
| GET  | `/api/answer-renderers`                                  | `requireScopedAuth('authenticated')` | `authenticated` | 101 |
| POST | `/api/answer-activities/plugin`                          | `requireScopedAuth('authenticated')` | `authenticated` | 126 |
| POST | `/api/answer-activities/:activityId/sessions`            | `requireScopedAuth('authenticated')` | `authenticated` | 156 |
| POST | `/api/answer-sessions/:sessionId/submit`                 | `requireScopedAuth('authenticated')` | `authenticated` | 180 |
| GET  | `/api/answer-activities/by-source/:sourceType/:sourceId` | `requireScopedAuth('authenticated')` | `authenticated` | 215 |
| GET  | `/api/answer-activities/:activityId`                     | `requireScopedAuth('authenticated')` | `authenticated` | 247 |
| GET  | `/api/answer-activities/:activityId/summary`             | `requireScopedAuth('class-staff')`   | `class-staff`   | 269 |
| GET  | `/api/answer-activities/:activityId/submissions`         | `requireScopedAuth('class-staff')`   | `class-staff`   | 288 |
| GET  | `/api/answer-activities/:activityId/export`              | `requireScopedAuth('class-staff')`   | `class-staff`   | 311 |
| GET  | `/api/answer-sessions/:sessionId`                        | `requireScopedAuth('self')`          | `self`          | 338 |
| GET  | `/api/answer-sessions/:sessionId/events`                 | `requireScopedAuth('self')`          | `self`          | 393 |
| GET  | `/api/admin/answer-channel/reconcile`                    | `requireAuth('administrator')`       | —               | 431 |
| POST | `/api/admin/answer-channel/reconcile`                    | `requireAuth('administrator')`       | —               | 465 |
| GET  | `/api/admin/answer-channel/health`                       | `requireAuth('administrator')`       | —               | 498 |

## server/routes/assessments.ts（38 个）

| 方法   | 路径                                                      | 鉴权中间件                                           | 数据范围        |  行 |
| ------ | --------------------------------------------------------- | ---------------------------------------------------- | --------------- | --: |
| GET    | `/api/assessment-question-types`                          | `requireScopedAuth('authenticated')`                 | `authenticated` |  63 |
| GET    | `/api/assessments`                                        | `requireAuth('teacher', 'administrator')`            | —               |  73 |
| POST   | `/api/assessments`                                        | `requireAuth('teacher', 'administrator')`            | —               |  85 |
| GET    | `/api/assessments/:id`                                    | `requireAuth('teacher', 'administrator')`            | —               | 102 |
| PUT    | `/api/assessments/:id`                                    | `requireAuth('teacher', 'administrator')`            | —               | 110 |
| DELETE | `/api/assessments/:id`                                    | `requireAuth('teacher', 'administrator')`            | —               | 126 |
| PUT    | `/api/assessments/:id/items`                              | `requireAuth('teacher', 'administrator')`            | —               | 136 |
| GET    | `/api/question-bank`                                      | `requireAuth('teacher', 'administrator')`            | —               | 146 |
| POST   | `/api/question-bank`                                      | `requireAuth('teacher', 'administrator')`            | —               | 169 |
| GET    | `/api/question-bank/batch/template`                       | `requireAuth('teacher', 'administrator')`            | —               | 193 |
| POST   | `/api/question-bank/batch/parse`                          | `requireAuth('teacher', 'administrator')`            | —               | 209 |
| POST   | `/api/question-bank/batch`                                | `requireAuth('teacher', 'administrator')`            | —               | 234 |
| GET    | `/api/question-bank/:id`                                  | `requireAuth('teacher', 'administrator')`            | —               | 268 |
| DELETE | `/api/question-bank/:id`                                  | `requireAuth('teacher', 'administrator')`            | —               | 276 |
| GET    | `/api/assessments/:id/assignments`                        | `requireAuth('teacher', 'administrator')`            | —               | 288 |
| GET    | `/api/assessment-attempts/:id/teacher-view`               | `requireAuth('teacher', 'administrator')`            | —               | 297 |
| POST   | `/api/assessments/:id/publish`                            | `requireAuth('teacher', 'administrator')`            | —               | 305 |
| POST   | `/api/assessment-assignments/:id/close`                   | `requireAuth('teacher', 'administrator')`            | —               | 324 |
| POST   | `/api/assessment-assignments/:id/release`                 | `requireAuth('teacher', 'administrator')`            | —               | 332 |
| POST   | `/api/assessment-assignments/:id/sync-gradebook`          | `requireAuth('teacher', 'administrator')`            | —               | 340 |
| GET    | `/api/assessment-assignments/:id/progress`                | `requireAuth('teacher', 'administrator')`            | —               | 348 |
| GET    | `/api/assessment-assignments/:id/attempts`                | `requireAuth('teacher', 'administrator')`            | —               | 358 |
| GET    | `/api/assessment-assignments/:id/stats`                   | `requireAuth('teacher', 'administrator')`            | —               | 366 |
| GET    | `/api/assessment-assignments/:id/item-analysis`           | `requireAuth('teacher', 'administrator')`            | —               | 375 |
| GET    | `/api/assessment-assignments/:id/item-analysis/export`    | `requireAuth('teacher', 'administrator')`            | —               | 384 |
| GET    | `/api/assessment-assignments/:id/export`                  | `requireAuth('teacher', 'administrator')`            | —               | 403 |
| GET    | `/api/assessments/:id/paper/export`                       | `requireAuth('teacher', 'administrator')`            | —               | 425 |
| POST   | `/api/assessments/paper/import`                           | `requireAuth('teacher', 'administrator')`            | —               | 447 |
| PUT    | `/api/assessment-attempts/:id/answers/:itemId/grade`      | `requireAuth('teacher', 'administrator')`            | —               | 473 |
| POST   | `/api/assessment-attempts/:id/answers/:itemId/ai-suggest` | `requireAuth('teacher', 'administrator')`            | —               | 499 |
| POST   | `/api/assessment-attempts/:id/regrade`                    | `requireAuth('teacher', 'administrator')`            | —               | 514 |
| POST   | `/api/assessment-attempts/:id/reveal-identity`            | `requireAuth('administrator')`                       | —               | 528 |
| GET    | `/api/me/assessments`                                     | `requireAuth('student', 'teacher', 'administrator')` | —               | 546 |
| POST   | `/api/assessment-assignments/:id/attempts`                | `requireAuth('student')`                             | —               | 557 |
| PUT    | `/api/assessment-attempts/:id/answers/:itemId`            | `requireAuth('student')`                             | —               | 573 |
| POST   | `/api/assessment-attempts/:id/submit`                     | `requireAuth('student')`                             | —               | 585 |
| PUT    | `/api/assessment-attempts/:id/proctor`                    | `requireAuth('student')`                             | —               | 597 |
| GET    | `/api/assessment-attempts/:id/result`                     | `requireAuth('student')`                             | —               | 610 |

## server/routes/assignment-hub.ts（6 个）

| 方法   | 路径                                                 | 鉴权中间件                                | 数据范围       |  行 |
| ------ | ---------------------------------------------------- | ----------------------------------------- | -------------- | --: |
| POST   | `/api/assignments`                                   | `requireAuth('teacher', 'administrator')` | —              |  63 |
| POST   | `/api/assignments/:assignmentId/files`               | `requireScopedAuth('class-member')`       | `class-member` |  67 |
| DELETE | `/api/assignments/:assignmentId/files/:fileId`       | `requireScopedAuth('class-member')`       | `class-member` |  71 |
| POST   | `/api/assignments/:assignmentId/submit`              | `requireScopedAuth('class-member')`       | `class-member` |  75 |
| POST   | `/api/assignments/:assignmentId/peer-review`         | `requireScopedAuth('class-member')`       | `class-member` |  79 |
| POST   | `/api/assignments/:assignmentId/assign-peer-reviews` | `requireAuth('teacher', 'administrator')` | —              |  83 |

## server/routes/assignment-read.ts（12 个）

| 方法 | 路径                                      | 鉴权中间件                          | 数据范围       |  行 |
| ---- | ----------------------------------------- | ----------------------------------- | -------------- | --: |
| GET  | `basePath`                                | `requireScopedAuth('class-member')` | `class-member` | 136 |
| GET  | `${basePath}/:assignmentId`               | `requireScopedAuth('class-member')` | `class-member` | 137 |
| GET  | `${basePath}/:assignmentId/files`         | `requireScopedAuth('class-member')` | `class-member` | 138 |
| GET  | `${basePath}/:assignmentId/files/:fileId` | `requireScopedAuth('class-member')` | `class-member` | 139 |
| GET  | `${basePath}/:assignmentId/submissions`   | `requireScopedAuth('class-staff')`  | `class-staff`  | 140 |
| GET  | `basePath`                                | `requireScopedAuth('class-member')` | `class-member` | 144 |
| GET  | `${basePath}/:assignmentId`               | `requireScopedAuth('class-member')` | `class-member` | 179 |
| GET  | `${basePath}/:assignmentId/files`         | `requireScopedAuth('class-member')` | `class-member` | 210 |
| GET  | `${basePath}/:assignmentId/files/:fileId` | `requireScopedAuth('class-member')` | `class-member` | 230 |
| GET  | `${basePath}/:assignmentId/submissions`   | `requireScopedAuth('class-staff')`  | `class-staff`  | 286 |
| GET  | `path`                                    | `requireScopedAuth('class-member')` | `class-member` | 318 |
| GET  | `path`                                    | `requireScopedAuth('class-member')` | `class-member` | 331 |

## server/routes/assignments.ts（5 个）

| 方法 | 路径                                                      | 鉴权中间件                                | 数据范围       |  行 |
| ---- | --------------------------------------------------------- | ----------------------------------------- | -------------- | --: |
| POST | `/api/classes/:classId/assignments/generate`              | `requireAuth('teacher', 'administrator')` | —              |  24 |
| POST | `/api/classes/:classId/assignments/suggest`               | `requireAuth('teacher', 'administrator')` | —              |  28 |
| POST | `/api/classes/:classId/assignments/create-suggested-quiz` | `requireAuth('teacher', 'administrator')` | —              |  32 |
| POST | `/api/assignments/:id/submissions`                        | `requireScopedAuth('class-member')`       | `class-member` |  40 |
| POST | `/api/assignments/:id/submissions/:studentId/grade`       | `requireAuth('teacher', 'administrator')` | —              |  44 |

## server/routes/bridge.ts（3 个）

| 方法 | 路径               | 鉴权中间件 | 数据范围 |  行 |
| ---- | ------------------ | ---------- | -------- | --: |
| GET  | `/bridge.js`       | —（匿名）  | —        |  51 |
| GET  | `/runtime/:uuid`   | —（匿名）  | —        |  80 |
| GET  | `/runtime/:uuid/*` | —（匿名）  | —        |  85 |

## server/routes/classroom-activity-runs.ts（4 个）

| 方法 | 路径                                                            | 鉴权中间件                                | 数据范围 |  行 |
| ---- | --------------------------------------------------------------- | ----------------------------------------- | -------- | --: |
| POST | `/api/classroom/sessions/:lessonId/activity-runs`               | `requireAuth('teacher', 'administrator')` | —        |  99 |
| POST | `/api/classroom/sessions/:lessonId/activity-runs/:runId/finish` | `requireAuth('teacher', 'administrator')` | —        | 201 |
| GET  | `/api/classroom/sessions/:lessonId/activity-catalog`            | `requireAuth('teacher', 'administrator')` | —        | 231 |
| POST | `/api/classroom/sessions/:lessonId/activity-runs/:runId/curate` | `requireAuth('teacher', 'administrator')` | —        | 271 |

## server/routes/classroom-extras.ts（4 个）

| 方法 | 路径                                                  | 鉴权中间件                                | 数据范围 |  行 |
| ---- | ----------------------------------------------------- | ----------------------------------------- | -------- | --: |
| POST | `/api/classroom/:lessonId/parent-notification`        | `requireAuth('teacher', 'administrator')` | —        |  83 |
| POST | `/api/classroom/:lessonId/predict-mastery`            | `requireAuth('teacher', 'administrator')` | —        | 141 |
| GET  | `/api/classroom/sessions/:lessonId/collab-whiteboard` | `requireAuth('teacher', 'administrator')` | —        | 242 |
| PUT  | `/api/classroom/sessions/:lessonId/collab-whiteboard` | `requireAuth('teacher', 'administrator')` | —        | 309 |

## server/routes/classroom-focus.ts（4 个）

| 方法 | 路径                                               | 鉴权中间件                                           | 数据范围 |  行 |
| ---- | -------------------------------------------------- | ---------------------------------------------------- | -------- | --: |
| GET  | `/api/classroom/sessions/:lessonId/focus-tracking` | `requireAuth('student', 'teacher', 'administrator')` | —        |  86 |
| POST | `/api/classroom/sessions/:lessonId/focus-events`   | `requireAuth('student')`                             | —        | 119 |
| GET  | `/api/classroom/sessions/:lessonId/focus-summary`  | `requireAuth('teacher', 'administrator')`            | —        | 196 |
| GET  | `/api/classroom/focus-events/semester`             | `requireAuth('teacher', 'administrator')`            | —        | 221 |

## server/routes/classroom-peer-review.ts（7 个）

| 方法 | 路径                                                                 | 鉴权中间件                                           | 数据范围 |  行 |
| ---- | -------------------------------------------------------------------- | ---------------------------------------------------- | -------- | --: |
| GET  | `/api/classroom/sessions/:lessonId/showcase-works`                   | `requireAuth('teacher', 'administrator', 'student')` | —        | 213 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/auto-assign`          | `requireAuth('teacher', 'administrator')`            | —        | 231 |
| GET  | `/api/classroom/sessions/:lessonId/peer-review`                      | `requireAuth('teacher', 'administrator', 'student')` | —        | 309 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/tasks/:taskId/submit` | `requireAuth('student', 'teacher', 'administrator')` | —        | 504 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/badges`               | `requireAuth('student', 'teacher', 'administrator')` | —        | 581 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/nominations`          | `requireAuth('student', 'teacher', 'administrator')` | —        | 629 |
| POST | `/api/classroom/sessions/:lessonId/danmaku`                          | `requireAuth('student', 'teacher', 'administrator')` | —        | 668 |

## server/routes/classroom-preset-polls.ts（4 个）

| 方法   | 路径                                      | 鉴权中间件                                | 数据范围 |  行 |
| ------ | ----------------------------------------- | ----------------------------------------- | -------- | --: |
| GET    | `/api/lessons/:lessonId/preset-polls`     | `requireAuth('teacher', 'administrator')` | —        |  30 |
| POST   | `/api/lessons/:lessonId/preset-polls`     | `requireAuth('teacher', 'administrator')` | —        |  75 |
| PUT    | `/api/lessons/:lessonId/preset-polls/:id` | `requireAuth('teacher', 'administrator')` | —        | 139 |
| DELETE | `/api/lessons/:lessonId/preset-polls/:id` | `requireAuth('teacher', 'administrator')` | —        | 231 |

## server/routes/classroom-teaching-modes.ts（4 个）

| 方法   | 路径                                | 鉴权中间件                           | 数据范围        |  行 |
| ------ | ----------------------------------- | ------------------------------------ | --------------- | --: |
| GET    | `/api/classroom/teaching-modes`     | `requireScopedAuth('authenticated')` | `authenticated` |  29 |
| POST   | `/api/classroom/teaching-modes`     | `requireAuth('administrator')`       | —               |  59 |
| PUT    | `/api/classroom/teaching-modes/:id` | `requireAuth('administrator')`       | —               |  98 |
| DELETE | `/api/classroom/teaching-modes/:id` | `requireAuth('administrator')`       | —               | 157 |

## server/routes/classroom.ts（42 个）

| 方法   | 路径                                                         | 鉴权中间件                                           | 数据范围      |   行 |
| ------ | ------------------------------------------------------------ | ---------------------------------------------------- | ------------- | ---: |
| GET    | `/api/classroom/sessions`                                    | `requireAuth('teacher', 'administrator')`            | —             |  493 |
| POST   | `/api/classroom/sessions/:sessionId/archive`                 | `requireAuth('teacher', 'administrator')`            | —             |  516 |
| DELETE | `/api/classroom/sessions/:sessionId`                         | `requireAuth('teacher', 'administrator')`            | —             |  533 |
| GET    | `/api/classroom/sessions/:lessonId`                          | `requireAuth('student', 'teacher', 'administrator')` | —             |  550 |
| GET    | `/api/classroom/sessions/:lessonId/countdown`                | `requireAuth('student', 'teacher', 'administrator')` | —             |  640 |
| POST   | `/api/classroom/sessions/:lessonId/countdown`                | `requireAuth('teacher', 'administrator')`            | —             |  657 |
| POST   | `/api/classroom/sessions/:lessonId/init`                     | `requireAuth('teacher', 'administrator')`            | —             |  675 |
| POST   | `/api/classroom/sessions/:lessonId/view-state`               | `requireAuth('teacher', 'administrator')`            | —             |  748 |
| POST   | `/api/classroom/sessions/:lessonId/stage`                    | `requireAuth('teacher', 'administrator')`            | —             |  798 |
| POST   | `/api/classroom/sessions/:lessonId/segment`                  | `requireAuth('teacher', 'administrator')`            | —             |  863 |
| GET    | `/api/classroom/sessions/:lessonId/open-state`               | `requireAuth('teacher', 'administrator')`            | —             |  954 |
| POST   | `/api/classroom/sessions/:lessonId/open-state`               | `requireAuth('teacher', 'administrator')`            | —             |  965 |
| POST   | `/api/classroom/sessions/:lessonId/open-state/bulk`          | `requireAuth('teacher', 'administrator')`            | —             |  982 |
| POST   | `/api/classroom/sessions/:lessonId/open-state/reset`         | `requireAuth('teacher', 'administrator')`            | —             | 1006 |
| POST   | `/api/classroom/sessions/:lessonId/segment-overrides`        | `requireAuth('teacher', 'administrator')`            | —             | 1022 |
| DELETE | `/api/classroom/sessions/:lessonId/segment-overrides`        | `requireAuth('teacher', 'administrator')`            | —             | 1045 |
| POST   | `/api/classroom/sessions/:lessonId/checkin`                  | `requireAuth('student', 'teacher', 'administrator')` | —             | 1070 |
| POST   | `/api/classroom/sessions/:lessonId/quick-poll`               | `requireAuth('teacher', 'administrator')`            | —             | 1153 |
| POST   | `/api/classroom/sessions/:lessonId/quick-poll/:pollId/vote`  | `requireAuth('student', 'teacher', 'administrator')` | —             | 1228 |
| POST   | `/api/classroom/sessions/:lessonId/quick-poll/:pollId/close` | `requireAuth('teacher', 'administrator')`            | —             | 1342 |
| POST   | `/api/classroom/sessions/:lessonId/assessment`               | `requireAuth('teacher', 'administrator')`            | —             | 1422 |
| GET    | `/api/classroom/sessions/:lessonId/assessment-progress`      | `requireAuth('teacher', 'administrator')`            | —             | 1530 |
| POST   | `/api/classroom/sessions/:lessonId/buzzer`                   | `requireAuth('teacher', 'administrator')`            | —             | 1566 |
| POST   | `/api/classroom/sessions/:lessonId/buzzer/:buzzerId/buzz`    | `requireAuth('student', 'teacher', 'administrator')` | —             | 1612 |
| POST   | `/api/classroom/sessions/:lessonId/buzzer/:buzzerId/reset`   | `requireAuth('teacher', 'administrator')`            | —             | 1706 |
| POST   | `/api/classroom/sessions/:lessonId/pacing`                   | `requireAuth('student', 'teacher', 'administrator')` | —             | 1757 |
| GET    | `/api/classroom/sessions/:lessonId/pacing-summary`           | `requireAuth('student', 'teacher', 'administrator')` | —             | 1846 |
| POST   | `/api/classroom/sessions/:lessonId/exit-ticket`              | `requireAuth('student', 'teacher', 'administrator')` | —             | 1916 |
| POST   | `/api/classroom/sessions/:lessonId/exit-ticket/complete`     | `requireAuth('student')`                             | —             | 2106 |
| GET    | `/api/classroom/sessions/:lessonId/exit-ticket-summary`      | `requireAuth('teacher', 'administrator')`            | —             | 2159 |
| GET    | `/api/classroom/stage/:lessonId/data`                        | `requireScopedAuth('class-staff')`                   | `class-staff` | 2248 |
| GET    | `/api/classroom/sessions/:lessonId/panoramic-report`         | `requireAuth('teacher', 'administrator')`            | —             | 2554 |
| GET    | `/api/student/active-session`                                | `requireAuth('student', 'teacher', 'administrator')` | —             | 2818 |
| GET    | `/api/classroom/active-sessions`                             | `requireAuth('teacher', 'administrator')`            | —             | 2849 |
| GET    | `/api/lessons/:lessonId/rollcall-counts`                     | `requireAuth('teacher', 'administrator')`            | —             | 2861 |
| PUT    | `/api/classroom/sessions/:lessonId/teaching-mode`            | `requireAuth('teacher', 'administrator')`            | —             | 2892 |
| GET    | `/api/classroom/sessions/:lessonId/mood-tracker`             | `requireAuth('teacher', 'administrator')`            | —             | 2929 |
| POST   | `/api/classroom/sessions/:lessonId/pulse-check`              | `requireAuth('teacher', 'administrator')`            | —             | 3104 |
| GET    | `/api/classroom/sessions/:lessonId/top-performers`           | `requireAuth('teacher', 'administrator')`            | —             | 3145 |
| GET    | `/api/classroom/top-performers`                              | `requireAuth('teacher', 'administrator')`            | —             | 3169 |
| POST   | `/api/classroom/sessions/:lessonId/simulate-quiz-responses`  | `requireAuth('teacher', 'administrator')`            | —             | 3198 |
| GET    | `/api/presence`                                              | `requireAuth('teacher', 'administrator')`            | —             | 3221 |

## server/routes/classroomflowserver.ts（15 个）

| 方法  | 路径                                                    | 鉴权中间件                           | 数据范围        |  行 |
| ----- | ------------------------------------------------------- | ------------------------------------ | --------------- | --: |
| POST  | `/api/classroomflowserver/awardCredits`                 | `requireScopedAuth('class-staff')`   | `class-staff`   |  91 |
| GET   | `/api/classroomflowserver/rewards`                      | `requireScopedAuth('authenticated')` | `authenticated` | 132 |
| GET   | `/api/classroomflowserver/rewards/:id`                  | `requireScopedAuth('authenticated')` | `authenticated` | 152 |
| POST  | `/api/classroomflowserver/rewards`                      | `requireScopedAuth('admin')`         | `admin`         | 178 |
| PATCH | `/api/classroomflowserver/rewards/:id`                  | `requireScopedAuth('admin')`         | `admin`         | 209 |
| POST  | `/api/classroomflowserver/rewards/:id/status`           | `requireScopedAuth('admin')`         | `admin`         | 234 |
| POST  | `/api/classroomflowserver/redeem`                       | `requireScopedAuth('self')`          | `self`          | 254 |
| POST  | `/api/classroomflowserver/redemptions/:id/refund`       | `requireScopedAuth('admin')`         | `admin`         | 288 |
| GET   | `/api/classroomflowserver/redemptions`                  | `requireScopedAuth('self')`          | `self`          | 312 |
| GET   | `/api/classroomflowserver/credits/summary`              | `requireScopedAuth('self')`          | `self`          | 333 |
| GET   | `/api/classroomflowserver/messages`                     | `requireScopedAuth('class-member')`  | `class-member`  | 362 |
| POST  | `/api/classroomflowserver/messages`                     | `requireScopedAuth('class-member')`  | `class-member`  | 403 |
| POST  | `/api/classroomflowserver/messages/:id/ack`             | `requireScopedAuth('class-member')`  | `class-member`  | 467 |
| GET   | `/api/classroomflowserver/submissions`                  | `requireScopedAuth('class-member')`  | `class-member`  | 486 |
| POST  | `/api/classroomflowserver/submissions/:adapterId/grade` | `requireScopedAuth('class-staff')`   | `class-staff`   | 528 |

## server/routes/client-errors.ts（1 个）

| 方法 | 路径                 | 鉴权中间件 | 数据范围 |  行 |
| ---- | -------------------- | ---------- | -------- | --: |
| POST | `/api/client-errors` | —（匿名）  | —        |  12 |

## server/routes/course-packages.ts（3 个）

| 方法 | 路径                              | 鉴权中间件                                | 数据范围 |  行 |
| ---- | --------------------------------- | ----------------------------------------- | -------- | --: |
| GET  | `/api/course-packages/template`   | `requireAuth('teacher', 'administrator')` | —        |  54 |
| POST | `/api/course-packages/import`     | `requireAuth('teacher', 'administrator')` | —        |  76 |
| GET  | `/api/lessons/:id/export-package` | `requireAuth('teacher', 'administrator')` | —        | 138 |

## server/routes/courseware.ts（24 个）

| 方法   | 路径                                           | 鉴权中间件                                | 数据范围        |  行 |
| ------ | ---------------------------------------------- | ----------------------------------------- | --------------- | --: |
| POST   | `/api/courseware/upload`                       | `requireAuth('teacher', 'administrator')` | —               |  74 |
| POST   | `/api/courseware/confirm`                      | `requireAuth('teacher', 'administrator')` | —               | 108 |
| GET    | `/api/courseware/host`                         | `requireScopedAuth('authenticated')`      | `authenticated` | 133 |
| GET    | `/api/courseware`                              | `requireScopedAuth('authenticated')`      | `authenticated` | 137 |
| GET    | `/api/courseware/duplicates`                   | `requireScopedAuth('authenticated')`      | `authenticated` | 164 |
| DELETE | `/api/courseware/:id`                          | `requireAuth('teacher', 'administrator')` | —               | 176 |
| POST   | `/api/courseware/attempts/:attemptId/log`      | —（匿名）                                 | —               | 188 |
| POST   | `/api/courseware/attempts/:attemptId/submit`   | —（匿名）                                 | —               | 203 |
| POST   | `/api/courseware/attempts/:attemptId/adopt`    | —（匿名）                                 | —               | 222 |
| POST   | `/api/courseware/bridge-events`                | `requireScopedAuth('authenticated')`      | `authenticated` | 242 |
| PATCH  | `/api/courseware/:id/policy`                   | `requireAuth('administrator')`            | —               | 299 |
| POST   | `/api/courseware/policies/batch`               | `requireAuth('administrator')`            | —               | 343 |
| GET    | `/api/courseware/bridge-events`                | `requireScopedAuth('class-staff')`        | `class-staff`   | 375 |
| GET    | `/api/courseware/scores/view`                  | `requireScopedAuth('authenticated')`      | `authenticated` | 439 |
| GET    | `/api/courseware/attempts`                     | `requireScopedAuth('class-member')`       | `class-member`  | 485 |
| GET    | `/api/courseware/attempts/:attemptId/progress` | `requireScopedAuth('self')`               | `self`          | 495 |
| GET    | `/api/courseware/attempts/:attemptId/raw`      | `requireScopedAuth('self')`               | `self`          | 548 |
| GET    | `/api/courseware/attempts/:attemptId/answers`  | `requireScopedAuth('self')`               | `self`          | 568 |
| POST   | `/api/courseware/attempts/mark-absent`         | `requireAuth('teacher', 'administrator')` | —               | 586 |
| POST   | `/api/courseware/attempts/:attemptId/promote`  | `requireAuth('teacher', 'administrator')` | —               | 614 |
| POST   | `/api/courseware/attempts/auto-record`         | `requireAuth('teacher', 'administrator')` | —               | 636 |
| POST   | `/api/courseware/inline`                       | `requireAuth('teacher', 'administrator')` | —               | 655 |
| GET    | `/api/courseware/:id/access-token`             | `requireScopedAuth('authenticated')`      | `authenticated` | 666 |
| GET    | `/api/courseware/:id`                          | —（匿名）                                 | —               | 710 |

## server/routes/demo-data.ts（3 个）

| 方法 | 路径                     | 鉴权中间件                     | 数据范围 |  行 |
| ---- | ------------------------ | ------------------------------ | -------- | --: |
| GET  | `/api/demo-data/status`  | `requireAuth('administrator')` | —        |  33 |
| POST | `/api/demo-data/seed`    | `requireAuth('administrator')` | —        |  48 |
| POST | `/api/demo-data/cleanup` | `requireAuth('administrator')` | —        |  65 |

## server/routes/extension-points.ts（3 个）

| 方法 | 路径                                 | 鉴权中间件                   | 数据范围 |  行 |
| ---- | ------------------------------------ | ---------------------------- | -------- | --: |
| GET  | `/api/system/extension-points`       | `requireScopedAuth('admin')` | `admin`  |  29 |
| GET  | `/api/system/activity-completions`   | `requireScopedAuth('admin')` | `admin`  |  42 |
| GET  | `/api/system/legacy-activity-routes` | `requireScopedAuth('admin')` | `admin`  |  46 |

## server/routes/files.ts（7 个）

| 方法 | 路径                              | 鉴权中间件                           | 数据范围        |  行 |
| ---- | --------------------------------- | ------------------------------------ | --------------- | --: |
| GET  | `/api/files/:assetId`             | —（匿名）                            | —               | 476 |
| POST | `/api/uploads/video`              | `requireScopedAuth('class-staff')`   | `class-staff`   | 494 |
| POST | `/api/files/:assetId/media-token` | `requireScopedAuth('authenticated')` | `authenticated` | 569 |
| GET  | `/api/admin/file-storage/config`  | `requireScopedAuth('admin')`         | `admin`         | 637 |
| PUT  | `/api/admin/file-storage/config`  | `requireScopedAuth('admin')`         | `admin`         | 651 |
| POST | `/api/admin/file-storage/preview` | `requireScopedAuth('admin')`         | `admin`         | 664 |
| GET  | `/api/admin/file-storage/stats`   | `requireScopedAuth('admin')`         | `admin`         | 679 |

## server/routes/grading.ts（16 个）

| 方法 | 路径                                                               | 鉴权中间件                                | 数据范围       |  行 |
| ---- | ------------------------------------------------------------------ | ----------------------------------------- | -------------- | --: |
| GET  | `/api/classes/:classId/attendance-summary`                         | `requireScopedAuth('class-staff')`        | `class-staff`  |  40 |
| GET  | `/api/schedules/:scheduleId/attendance`                            | `requireScopedAuth('class-member')`       | `class-member` |  54 |
| POST | `/api/schedules/:scheduleId/attendance`                            | `requireAuth('teacher', 'administrator')` | —              |  74 |
| GET  | `/api/classes/:classId/grade-weights`                              | `requireScopedAuth('class-member')`       | `class-member` |  90 |
| POST | `/api/classes/:classId/grade-weights`                              | `requireAuth('teacher', 'administrator')` | —              | 100 |
| GET  | `/api/classes/:classId/exams`                                      | `requireScopedAuth('class-member')`       | `class-member` | 120 |
| POST | `/api/classes/:classId/exams`                                      | `requireAuth('teacher', 'administrator')` | —              | 130 |
| GET  | `/api/exams/:examId/scores`                                        | `requireScopedAuth('class-member')`       | `class-member` | 142 |
| POST | `/api/exams/:examId/scores`                                        | `requireAuth('teacher', 'administrator')` | —              | 168 |
| GET  | `/api/classes/:classId/semester-grades`                            | `requireScopedAuth('class-member')`       | `class-member` | 184 |
| POST | `/api/grade-sync`                                                  | `requireAuth('teacher', 'administrator')` | —              | 207 |
| GET  | `/api/classes/:classId/points-dimensions`                          | `requireScopedAuth('class-member')`       | `class-member` | 234 |
| POST | `/api/students/:studentId/points`                                  | `requireAuth('teacher', 'administrator')` | —              | 245 |
| GET  | `/api/students/:studentId/points-logs`                             | `requireScopedAuth('self')`               | `self`         | 283 |
| POST | `/api/classes/:classId/semester-reports/archive`                   | `requireAuth('teacher', 'administrator')` | —              | 305 |
| POST | `/api/classes/:classId/students/:studentId/semester-ai-evaluation` | `requireAuth('teacher', 'administrator')` | —              | 319 |

## server/routes/health.ts（3 个）

| 方法 | 路径            | 鉴权中间件                                  | 数据范围 |  行 |
| ---- | --------------- | ------------------------------------------- | -------- | --: |
| GET  | `/health`       | —（匿名）                                   | —        | 145 |
| GET  | `/health/ready` | —（匿名）                                   | —        | 151 |
| GET  | `/metrics`      | `metricsAuth` + `declareDataScope('admin')` | `admin`  | 189 |

## server/routes/learning-surface-assignments.ts（12 个）

| 方法   | 路径                                                                           | 鉴权中间件                                                                                                               | 数据范围       |  行 |
| ------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | -------------- | --: |
| POST   | `/api/learning-surface-assignments`                                            | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 112 |
| POST   | `/api/learning-surface-assignments/generate`                                   | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 168 |
| POST   | `/api/learning-surface-assignments/suggest`                                    | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 187 |
| POST   | `/api/learning-surface-assignments/create-suggested-quiz`                      | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 200 |
| POST   | `/api/learning-surface-assignments/:assignmentId/files`                        | `requireScopedAuth('class-member')` + `express.raw({ type: () => true, limit: ASSIGNMENT_MAX_FILE_SIZE + 1024 * 1024 })` | `class-member` | 224 |
| DELETE | `/api/learning-surface-assignments/:assignmentId/files/:fileId`                | `requireScopedAuth('class-member')`                                                                                      | `class-member` | 273 |
| POST   | `/api/learning-surface-assignments/:assignmentId/submit`                       | `requireScopedAuth('class-member')`                                                                                      | `class-member` | 297 |
| POST   | `/api/learning-surface-assignments/:assignmentId/peer-review`                  | `requireScopedAuth('class-member')`                                                                                      | `class-member` | 343 |
| POST   | `/api/learning-surface-assignments/:assignmentId/assign-peer-reviews`          | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 385 |
| POST   | `/api/learning-surface-assignments/:assignmentId/submissions`                  | `requireScopedAuth('class-member')`                                                                                      | `class-member` | 412 |
| POST   | `/api/learning-surface-assignments/:assignmentId/submissions/:studentId/grade` | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 453 |
| GET    | `/api/learning-surface-assignments/:assignmentId/attempts`                     | `requireScopedAuth('class-staff')`                                                                                       | `class-staff`  | 489 |

## server/routes/learning-surface-lesson-evals.ts（2 个）

| 方法 | 路径                                                                             | 鉴权中间件                  | 数据范围 |  行 |
| ---- | -------------------------------------------------------------------------------- | --------------------------- | -------- | --: |
| POST | `/api/learning-surface-lessons/:lessonId/eval-submissions`                       | `requireScopedAuth('self')` | `self`   |  33 |
| POST | `/api/learning-surface-lessons/:lessonId/eval-submissions/:submissionId/reviews` | `requireScopedAuth('self')` | `self`   |  97 |

## server/routes/learning-surfaces.ts（14 个）

| 方法   | 路径                                               | 鉴权中间件                           | 数据范围        |  行 |
| ------ | -------------------------------------------------- | ------------------------------------ | --------------- | --: |
| GET    | `/api/learning-surface-renderers`                  | `requireScopedAuth('authenticated')` | `authenticated` | 137 |
| POST   | `/api/learning-surfaces`                           | `requireScopedAuth('class-staff')`   | `class-staff`   | 143 |
| GET    | `/api/learning-surfaces/:id`                       | `requireScopedAuth('authenticated')` | `authenticated` | 177 |
| PATCH  | `/api/learning-surfaces/:id`                       | `requireScopedAuth('class-staff')`   | `class-staff`   | 197 |
| DELETE | `/api/learning-surfaces/:id`                       | `requireScopedAuth('class-staff')`   | `class-staff`   | 220 |
| POST   | `/api/learning-surface-attempts`                   | `requireScopedAuth('authenticated')` | `authenticated` | 235 |
| GET    | `/api/learning-surface-attempts/mine`              | `requireScopedAuth('authenticated')` | `authenticated` | 291 |
| PATCH  | `/api/learning-surface-attempts/:id`               | `requireScopedAuth('authenticated')` | `authenticated` | 322 |
| POST   | `/api/learning-surface-attempts/:id/submit`        | `requireScopedAuth('authenticated')` | `authenticated` | 371 |
| GET    | `/api/learning-surface-attempts/:id/events`        | `requireScopedAuth('authenticated')` | `authenticated` | 425 |
| POST   | `/api/learning-surface-attempts/:id/events`        | `requireScopedAuth('authenticated')` | `authenticated` | 443 |
| POST   | `/api/learning-surface-attempts/:id/attempts`      | `requireScopedAuth('authenticated')` | `authenticated` | 472 |
| GET    | `/api/lessons/:lessonId/learning-surface-attempts` | `requireScopedAuth('class-staff')`   | `class-staff`   | 496 |
| GET    | `/api/lessons/:lessonId/learning-surface-summary`  | `requireScopedAuth('class-staff')`   | `class-staff`   | 514 |

## server/routes/lesson-activities.ts（55 个）

| 方法   | 路径                                                            | 鉴权中间件                                                       | 数据范围        |   行 |
| ------ | --------------------------------------------------------------- | ---------------------------------------------------------------- | --------------- | ---: |
| GET    | `/api/lessons/:lessonId/activities`                             | `requireScopedAuth('authenticated')`                             | `authenticated` |  564 |
| GET    | `/api/xuean/activity-types`                                     | `requireScopedAuth('authenticated')`                             | `authenticated` |  591 |
| GET    | `/api/xuean/editor-fields`                                      | `requireScopedAuth('class-staff')`                               | `class-staff`   |  600 |
| GET    | `/api/lessons/:lessonId/linked-classes`                         | `requireScopedAuth('class-staff')`                               | `class-staff`   |  618 |
| POST   | `/api/lessons/:lessonId/activities/assessment`                  | `requireScopedAuth('class-staff')`                               | `class-staff`   |  638 |
| POST   | `/api/lessons/:lessonId/activities`                             | `requireScopedAuth('class-staff')`                               | `class-staff`   |  794 |
| PUT    | `/api/activities/:id`                                           | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `class-staff`   |  907 |
| PUT    | `/api/lesson-activities/:id`                                    | `requireScopedAuth('class-staff')`                               | `class-staff`   |  910 |
| PUT    | `/api/lessons/:lessonId/activities/:activityId`                 | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `class-staff`   |  911 |
| DELETE | `/api/activities/:id`                                           | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `class-staff`   |  942 |
| DELETE | `/api/lesson-activities/:id`                                    | `requireScopedAuth('class-staff')`                               | `class-staff`   |  945 |
| DELETE | `/api/lessons/:lessonId/activities/:activityId`                 | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `class-staff`   |  946 |
| POST   | `/api/lessons/:lessonId/activities/reorder`                     | `requireScopedAuth('class-staff')`                               | `class-staff`   |  954 |
| GET    | `/api/lessons/:lessonId/blocks`                                 | `requireScopedAuth('authenticated')`                             | `authenticated` |  993 |
| POST   | `/api/lessons/:lessonId/blocks`                                 | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1009 |
| PUT    | `/api/blocks/:id`                                               | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1047 |
| DELETE | `/api/blocks/:id`                                               | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1085 |
| POST   | `/api/lessons/:lessonId/blocks/reorder`                         | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1102 |
| GET    | `/api/lessons/:lessonId/xuean/export`                           | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1139 |
| POST   | `/api/lessons/:lessonId/xuean/import`                           | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1180 |
| GET    | `/api/lessons/:lessonId/xuean`                                  | `requireScopedAuth('authenticated')`                             | `authenticated` | 1275 |
| POST   | `/api/activities/:id/progress`                                  | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | `authenticated` | 1622 |
| POST   | `/api/lesson-activities/:id/progress`                           | `requireScopedAuth('authenticated')`                             | `authenticated` | 1625 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/progress`        | `requireScopedAuth('authenticated')` + `requireActivityInLesson` | `authenticated` | 1626 |
| POST   | `/api/activities/:id/progress/verify`                           | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `class-staff`   | 1861 |
| POST   | `/api/lesson-activities/:id/progress/verify`                    | `requireScopedAuth('class-staff')`                               | `class-staff`   | 1868 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/progress/verify` | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `class-staff`   | 1869 |
| POST   | `/api/lesson-activities/:id/sync-grade`                         | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2090 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/sync-grade`      | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `class-staff`   | 2091 |
| POST   | `/api/lessons/:lessonId/activity-grades/sync`                   | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2097 |
| POST   | `/api/activities/:id/nudge`                                     | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `class-staff`   | 2156 |
| POST   | `/api/lesson-activities/:id/nudge`                              | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2159 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/nudge`           | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `class-staff`   | 2160 |
| POST   | `/api/activities/:id/peer-review`                               | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | `class-member`  | 2203 |
| POST   | `/api/lesson-activities/:id/peer-review`                        | `requireScopedAuth('class-member')`                              | `class-member`  | 2206 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/peer-review`     | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | `class-member`  | 2207 |
| GET    | `/api/activities/:id/peer-reviews`                              | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | `class-member`  | 2230 |
| GET    | `/api/lesson-activities/:id/peer-reviews`                       | `requireScopedAuth('class-member')`                              | `class-member`  | 2233 |
| GET    | `/api/lessons/:lessonId/activities/:activityId/peer-reviews`    | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | `class-member`  | 2234 |
| GET    | `/api/activities/:id/discussions`                               | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | `class-member`  | 2262 |
| GET    | `/api/lesson-activities/:id/discussions`                        | `requireScopedAuth('class-member')`                              | `class-member`  | 2265 |
| GET    | `/api/lessons/:lessonId/activities/:activityId/discussions`     | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | `class-member`  | 2266 |
| POST   | `/api/activities/:id/discussions`                               | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | `class-member`  | 2373 |
| POST   | `/api/lesson-activities/:id/discussions`                        | `requireScopedAuth('class-member')`                              | `class-member`  | 2376 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/discussions`     | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | `class-member`  | 2377 |
| ALL    | `/api/activities/:id`                                           | —（匿名）                                                        | —               | 2385 |
| DELETE | `/api/discussions/:id`                                          | `requireScopedAuth('class-member')`                              | `class-member`  | 2400 |
| GET    | `/api/lessons/:lessonId/activity-progress`                      | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2426 |
| GET    | `/api/courses`                                                  | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2533 |
| POST   | `/api/courses`                                                  | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2543 |
| GET    | `/api/courses/:id`                                              | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2562 |
| PUT    | `/api/courses/:id`                                              | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2578 |
| DELETE | `/api/courses/:id`                                              | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2594 |
| PUT    | `/api/courses/:courseId/lessons/:lessonId`                      | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2607 |
| POST   | `/api/courses/:id/enroll`                                       | `requireScopedAuth('class-staff')`                               | `class-staff`   | 2621 |

## server/routes/lessons.ts（31 个）

| 方法   | 路径                                                            | 鉴权中间件                                                  | 数据范围        |  行 |
| ------ | --------------------------------------------------------------- | ----------------------------------------------------------- | --------------- | --: |
| GET    | `/api/lessons`                                                  | `requireScopedAuth('authenticated')`                        | `authenticated` | 178 |
| GET    | `/api/lessons/:id`                                              | `requireScopedAuth('authenticated')`                        | `authenticated` | 186 |
| GET    | `/api/lessons/:lessonId/eval-submissions`                       | `requireScopedAuth('class-member')`                         | `class-member`  | 206 |
| GET    | `/api/lessons/:lessonId/eval-grades`                            | `requireAuth('teacher', 'administrator')`                   | —               | 221 |
| GET    | `/api/eval-submissions/:submissionId/reviews`                   | `requireScopedAuth('self')`                                 | `self`          | 233 |
| GET    | `/api/lessons/:lessonId/students/:studentId/eval-status`        | `requireScopedAuth('self')`                                 | `self`          | 252 |
| POST   | `/api/lessons/:lessonId/eval-submissions`                       | `requireScopedAuth('self')`                                 | `self`          | 269 |
| POST   | `/api/lessons/:lessonId/eval-submissions/:submissionId/reviews` | `requireScopedAuth('self')`                                 | `self`          | 273 |
| POST   | `/api/lessons/generate-outline`                                 | `requireAuth('teacher', 'administrator')` + `safeAiLimiter` | —               | 283 |
| POST   | `/api/lessons`                                                  | `requireAuth('teacher', 'administrator')`                   | —               | 309 |
| PUT    | `/api/lessons/:id/timeline`                                     | `requireAuth('teacher', 'administrator')`                   | —               | 322 |
| PUT    | `/api/lessons/:id/progress-mode`                                | `requireAuth('teacher', 'administrator')`                   | —               | 339 |
| PUT    | `/api/lessons/:id/default-lock-mode`                            | `requireAuth('teacher', 'administrator')`                   | —               | 356 |
| GET    | `/api/lessons/:id/whiteboard`                                   | `requireScopedAuth('class-member')`                         | `class-member`  | 373 |
| POST   | `/api/lessons/:id/whiteboard/reset`                             | `requireWhiteboardWriteAccess()`                            | —               | 390 |
| POST   | `/api/lessons/:id/whiteboard`                                   | `requireWhiteboardWriteAccess()`                            | —               | 399 |
| PUT    | `/api/lessons/:id/whiteboard/:elementId`                        | `requireWhiteboardWriteAccess()`                            | —               | 419 |
| DELETE | `/api/lessons/:id/whiteboard`                                   | `requireWhiteboardWriteAccess()`                            | —               | 436 |
| DELETE | `/api/lessons/:id/whiteboard/:elementId`                        | `requireWhiteboardWriteAccess()`                            | —               | 447 |
| POST   | `/api/lessons/:id/stage-access`                                 | `requireAuth('student', 'teacher', 'administrator')`        | —               | 459 |
| POST   | `/api/lessons/:id/segment-access`                               | `requireAuth('student', 'teacher', 'administrator')`        | —               | 487 |
| POST   | `/api/lessons/:id/quiz-submit`                                  | `requireAuth('student', 'teacher', 'administrator')`        | —               | 524 |
| GET    | `/api/lessons/:id/quiz-counts`                                  | `requireScopedAuth('authenticated')`                        | `authenticated` | 602 |
| GET    | `/api/lessons/:id/quiz-submissions`                             | `requireAuth('teacher', 'administrator')`                   | —               | 613 |
| POST   | `/api/lessons/:id/ai-tutor`                                     | `requireAuth('student', 'teacher', 'administrator')`        | —               | 625 |
| DELETE | `/api/lessons/:id`                                              | `requireAuth('teacher', 'administrator')`                   | —               | 637 |
| GET    | `/api/lessons/:id/stats`                                        | `requireScopedAuth('authenticated')`                        | `authenticated` | 657 |
| POST   | `/api/lessons/:id/clone`                                        | `requireAuth('teacher', 'administrator')`                   | —               | 666 |
| GET    | `/api/lessons/:lessonId/pre-class-diagnostic`                   | `requireScopedAuth('authenticated')`                        | `authenticated` | 679 |
| POST   | `/api/classes/:classId/checkin/icebreaker`                      | `requireScopedAuth('class-member')`                         | `class-member`  | 691 |
| GET    | `/api/classes/:classId/preflight-health`                        | `requireScopedAuth('class-staff')`                          | `class-staff`   | 724 |

## server/routes/mode-packs.ts（1 个）

| 方法 | 路径              | 鉴权中间件                           | 数据范围        |  行 |
| ---- | ----------------- | ------------------------------------ | --------------- | --: |
| GET  | `/api/mode-packs` | `requireScopedAuth('authenticated')` | `authenticated` |  35 |

## server/routes/os.ts（17 个）

| 方法   | 路径                                 | 鉴权中间件                                                       | 数据范围        |  行 |
| ------ | ------------------------------------ | ---------------------------------------------------------------- | --------------- | --: |
| GET    | `/api/ping`                          | —（匿名）                                                        | —               |  69 |
| POST   | `/api/upload`                        | `requireAuth('teacher', 'administrator')`                        | —               |  73 |
| POST   | `/api/uploads/image`                 | `requireAuth('teacher', 'administrator')`                        | —               | 170 |
| POST   | `/api/commands`                      | `requireAuth('teacher', 'administrator')`                        | —               | 217 |
| GET    | `/api/commands/registered`           | `requireScopedAuth('authenticated')`                             | `authenticated` | 247 |
| GET    | `/api/activities`                    | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | `authenticated` | 272 |
| POST   | `/api/activities/:id/start`          | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | `authenticated` | 277 |
| GET    | `/api/activities/running`            | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | `authenticated` | 282 |
| POST   | `/api/activities/:id/${action}`      | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | `authenticated` | 287 |
| GET    | `/api/agent/personas`                | `requireScopedAuth('authenticated')`                             | `authenticated` | 305 |
| GET    | `/api/agent/personas/:id/references` | `requireScopedAuth('admin')`                                     | `admin`         | 325 |
| POST   | `/api/agent/personas`                | `requireScopedAuth('admin')`                                     | `admin`         | 341 |
| PATCH  | `/api/agent/personas/:id`            | `requireScopedAuth('admin')`                                     | `admin`         | 364 |
| DELETE | `/api/agent/personas/:id`            | `requireScopedAuth('admin')`                                     | `admin`         | 388 |
| POST   | `/api/agent/chat`                    | `requireScopedAuth('self')` + `aiLimiter`                        | `self`          | 406 |
| GET    | `/api/agent/conversations`           | `requireScopedAuth('self')`                                      | `self`          | 564 |
| DELETE | `/api/agent/conversations`           | `requireScopedAuth('self')`                                      | `self`          | 588 |

## server/routes/plugins.ts（47 个）

| 方法   | 路径                                        | 鉴权中间件                                                                | 数据范围        |   行 |
| ------ | ------------------------------------------- | ------------------------------------------------------------------------- | --------------- | ---: |
| GET    | `/api/docs/plugin-guide`                    | —（匿名）                                                                 | —               |  614 |
| GET    | `/api/admin/logs`                           | `requireAuth('administrator')`                                            | —               |  629 |
| GET    | `/api/plugins/my-scopes`                    | `requireScopedAuth('self')`                                               | `self`          |  695 |
| PUT    | `/api/plugins/:id(*)/my-scope`              | `requireScopedAuth('self')`                                               | `self`          |  729 |
| GET    | `/api/plugins`                              | `requireScopedAuth('authenticated')`                                      | `authenticated` |  762 |
| GET    | `/api/plugins/isolation-policy`             | `requireAuth('administrator')`                                            | —               |  801 |
| GET    | `/api/plugins/platform-compat`              | `requireAuth('administrator')`                                            | —               |  835 |
| GET    | `/api/plugins/by-manifest/:manifestId(*)`   | `requireScopedAuth('authenticated')`                                      | `authenticated` |  852 |
| GET    | `/api/plugins/market`                       | `requireScopedAuth('authenticated')`                                      | `authenticated` |  888 |
| GET    | `/api/plugins/community`                    | `requireScopedAuth('authenticated')`                                      | `authenticated` |  935 |
| PUT    | `/api/plugins/community/config`             | `requireScopedAuth('admin')`                                              | `admin`         |  980 |
| GET    | `/api/plugins/community/gitee-stars`        | `requireScopedAuth('authenticated')`                                      | `authenticated` | 1047 |
| POST   | `/api/plugins/community/gitee-star`         | `requireScopedAuth('class-staff')`                                        | `class-staff`   | 1072 |
| POST   | `/api/plugins/install-from-url`             | `requireAuth('administrator')`                                            | —               | 1138 |
| POST   | `/api/plugins/:id(*)/check-update`          | `requireScopedAuth('authenticated')`                                      | `authenticated` | 1376 |
| POST   | `/api/plugins/:id(*)/one-click-update`      | `requireAuth('administrator')`                                            | —               | 1406 |
| GET    | `/api/plugins/:id(*)/contributions`         | `requireScopedAuth('authenticated')`                                      | `authenticated` | 1521 |
| GET    | `/api/plugins/:id(*)/config`                | `requireAuth('teacher', 'administrator')`                                 | —               | 1540 |
| POST   | `/api/plugins/:id(*)/config`                | `requireAuth('administrator')`                                            | —               | 1566 |
| GET    | `/api/plugins/:id(*)/network-grants`        | `requireAuth('administrator')`                                            | —               | 1624 |
| POST   | `/api/plugins/:id(*)/network-grants`        | `requireAuth('administrator')`                                            | —               | 1645 |
| DELETE | `/api/plugins/:id(*)/network-grants`        | `requireAuth('administrator')`                                            | —               | 1684 |
| POST   | `/api/plugins/:id(*)/toggle`                | `requireAuth('administrator')`                                            | —               | 1709 |
| GET    | `/api/plugins/orphan-data`                  | `requireAuth('administrator')`                                            | —               | 1760 |
| POST   | `/api/plugins/orphan-data/:key(*)/export`   | `requireAuth('administrator')`                                            | —               | 1773 |
| GET    | `/api/plugins/orphan-data/:key(*)/archive`  | `requireAuth('administrator')`                                            | —               | 1797 |
| DELETE | `/api/plugins/orphan-data/:key(*)`          | `requireAuth('administrator')`                                            | —               | 1824 |
| GET    | `/api/plugins/:id(*)/snapshots`             | `requireAuth('administrator')`                                            | —               | 1862 |
| POST   | `/api/plugins/:id(*)/rollback`              | `requireAuth('administrator')`                                            | —               | 1877 |
| DELETE | `/api/plugins/:id(*)/snapshots/:snapshotId` | `requireAuth('administrator')`                                            | —               | 1904 |
| DELETE | `/api/plugins/:id(*)`                       | `内联中间件` + `requireAuth('administrator')`                             | —               | 1940 |
| GET    | `/api/plugins/:id(*)`                       | —（匿名）                                                                 | —               | 1985 |
| POST   | `/api/plugins`                              | `requireAuth('administrator')`                                            | —               | 2015 |
| POST   | `/api/plugins/upload-zip`                   | `requireAuth('administrator')`                                            | —               | 2027 |
| POST   | `/api/plugins/upload-zip-raw`               | `requireAuth('administrator')`                                            | —               | 2051 |
| POST   | `/api/plugins/:id(*)/update-zip-raw`        | `requireAuth('administrator')`                                            | —               | 2179 |
| POST   | `/api/plugins/execute-command`              | `requireScopedAuth('authenticated')`                                      | `authenticated` | 2255 |
| POST   | `/api/plugins/:id(*)/sandbox-command`       | `requireScopedAuth('authenticated')`                                      | `authenticated` | 2319 |
| POST   | `/api/plugins/:id(*)/public-routes`         | `requireAuth('administrator')`                                            | —               | 2371 |
| ALL    | `/api/plugins/:pluginId/*`                  | —（匿名）                                                                 | —               | 2399 |
| GET    | `/api/ai-providers`                         | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `self`          | 2402 |
| POST   | `/api/ai-providers`                         | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `self`          | 2431 |
| PUT    | `/api/ai-providers/:id`                     | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `self`          | 2476 |
| DELETE | `/api/ai-providers/:id`                     | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `self`          | 2544 |
| GET    | `/api/site-settings`                        | —（匿名）                                                                 | —               | 2578 |
| PUT    | `/api/site-settings`                        | `requireAuth('administrator')`                                            | —               | 2615 |
| POST   | `/api/ai-providers/test`                    | `requireScopedAuth('self', 'teacher', 'administrator')` + `safeAiLimiter` | `self`          | 2793 |

## server/routes/processes.ts（5 个）

| 方法 | 路径                         | 鉴权中间件                     | 数据范围 |  行 |
| ---- | ---------------------------- | ------------------------------ | -------- | --: |
| GET  | `/api/approvals`             | `requireAuth('administrator')` | —        |  35 |
| POST | `/api/approvals/:id/approve` | `requireAuth('administrator')` | —        |  47 |
| POST | `/api/approvals/:id/reject`  | `requireAuth('administrator')` | —        |  91 |
| GET  | `/api/processes`             | `requireAuth('administrator')` | —        | 102 |
| GET  | `/api/processes/:id/logs`    | `requireAuth('administrator')` | —        | 116 |

## server/routes/registration.ts（4 个）

| 方法 | 路径                                   | 鉴权中间件                     | 数据范围 |  行 |
| ---- | -------------------------------------- | ------------------------------ | -------- | --: |
| POST | `/api/auth/register`                   | `registrationLimiter`          | —        | 131 |
| GET  | `/api/admin/registrations`             | `requireAuth('administrator')` | —        | 211 |
| POST | `/api/admin/registrations/:id/approve` | `requireAuth('administrator')` | —        | 226 |
| POST | `/api/admin/registrations/:id/reject`  | `requireAuth('administrator')` | —        | 265 |

## server/routes/resources.ts（5 个）

| 方法   | 路径                   | 鉴权中间件                                | 数据范围        |  行 |
| ------ | ---------------------- | ----------------------------------------- | --------------- | --: |
| GET    | `/api/resources`       | `requireScopedAuth('authenticated')`      | `authenticated` |  67 |
| GET    | `/api/resources/:id`   | `authorizeResourceRead`                   | —               |  76 |
| GET    | `/api/resources/:id/*` | `authorizeResourceRead`                   | —               | 109 |
| POST   | `/api/resources`       | `requireAuth('teacher', 'administrator')` | —               | 150 |
| DELETE | `/api/resources/:id`   | `requireAuth('teacher', 'administrator')` | —               | 159 |

## server/routes/roster.ts（57 个）

| 方法   | 路径                                               | 鉴权中间件                                           | 数据范围        |   行 |
| ------ | -------------------------------------------------- | ---------------------------------------------------- | --------------- | ---: |
| GET    | `/api/classes`                                     | `requireScopedAuth('self')`                          | `self`          |  108 |
| GET    | `/api/students`                                    | `requireAuth('teacher', 'administrator', 'student')` | —               |  131 |
| GET    | `/api/classes/:id/students`                        | `requireScopedAuth('class-member')`                  | `class-member`  |  160 |
| POST   | `/api/classes`                                     | `requireAuth('teacher', 'administrator')`            | —               |  183 |
| PUT    | `/api/classes/:id`                                 | `requireAuth('teacher', 'administrator')`            | —               |  193 |
| GET    | `/api/classes/:id/passcode-setting`                | `requireAuth('teacher', 'administrator')`            | —               |  230 |
| GET    | `/api/classes/:id/passcode`                        | `requireAuth('teacher', 'administrator')`            | —               |  248 |
| DELETE | `/api/classes/:id`                                 | `requireAuth('teacher', 'administrator')`            | —               |  260 |
| GET    | `/api/db-status`                                   | `requireAuth('teacher', 'administrator')`            | —               |  273 |
| GET    | `/api/auth/session`                                | —（匿名）                                            | —               |  387 |
| GET    | `/api/auth/me`                                     | —（匿名）                                            | —               |  405 |
| PUT    | `/api/auth/onboarding`                             | `requireScopedAuth('self')`                          | `self`          |  421 |
| POST   | `/api/auth/logout`                                 | —（匿名）                                            | —               |  453 |
| POST   | `/api/auth/change-password`                        | —（匿名）                                            | —               |  482 |
| POST   | `/api/auth/profile`                                | —（匿名）                                            | —               |  586 |
| POST   | `/api/auth/avatar`                                 | —（匿名）                                            | —               |  654 |
| DELETE | `/api/auth/avatar`                                 | —（匿名）                                            | —               |  732 |
| GET    | `/api/auth/seed-status`                            | —（匿名）                                            | —               |  775 |
| GET    | `/api/auth/public-classes`                         | —（匿名）                                            | —               |  784 |
| GET    | `/api/auth/student-lookup`                         | `studentLookupLimiter`                               | —               |  798 |
| POST   | `/api/auth/login`                                  | `loginLimiter`                                       | —               |  827 |
| GET    | `/api/students/:id/read_notifications`             | `requireScopedAuth('self')`                          | `self`          | 1042 |
| POST   | `/api/students/:id/read_notifications`             | `requireScopedAuth('self')`                          | `self`          | 1073 |
| POST   | `/api/classes/:classId/lock_lesson`                | `requireAuth('teacher', 'administrator')`            | —               | 1115 |
| POST   | `/api/classes/:classId/unlock_lesson`              | `requireAuth('teacher', 'administrator')`            | —               | 1149 |
| GET    | `/api/users`                                       | `requireAuth('administrator')`                       | —               | 1175 |
| POST   | `/api/users`                                       | `requireAuth('administrator')`                       | —               | 1185 |
| PUT    | `/api/users/:id`                                   | `requireAuth('administrator')`                       | —               | 1206 |
| DELETE | `/api/users/:id`                                   | `requireAuth('administrator')`                       | —               | 1228 |
| GET    | `/api/labs`                                        | `requireScopedAuth('authenticated')`                 | `authenticated` | 1245 |
| POST   | `/api/labs`                                        | `requireAuth('teacher', 'administrator')`            | —               | 1253 |
| PUT    | `/api/labs/:id`                                    | `requireAuth('teacher', 'administrator')`            | —               | 1262 |
| DELETE | `/api/labs/:id`                                    | `requireAuth('teacher', 'administrator')`            | —               | 1271 |
| GET    | `/api/classes/:classId/seats`                      | `requireScopedAuth('class-member')`                  | `class-member`  | 1280 |
| POST   | `/api/classes/:classId/seats`                      | `requireAuth('teacher', 'administrator')`            | —               | 1290 |
| POST   | `/api/students`                                    | `requireAuth('teacher', 'administrator')`            | —               | 1304 |
| PUT    | `/api/students/:id`                                | `requireAuth('teacher', 'administrator')`            | —               | 1313 |
| DELETE | `/api/students/:id`                                | `requireAuth('teacher', 'administrator')`            | —               | 1348 |
| GET    | `/api/students/:id/export`                         | `requireAuth('teacher', 'administrator')`            | —               | 1360 |
| DELETE | `/api/students/:id/gdpr-delete`                    | `requireAuth('administrator')`                       | —               | 1375 |
| GET    | `/api/students/:id/progress`                       | `requireScopedAuth('self')`                          | `self`          | 1396 |
| POST   | `/api/students/:id/progress`                       | `requireScopedAuth('self')`                          | `self`          | 1454 |
| POST   | `/api/classes/:id/students`                        | `requireAuth('teacher', 'administrator')`            | —               | 1586 |
| POST   | `/api/classes/:id/students/bulk-enroll`            | `requireAuth('teacher', 'administrator')`            | —               | 1600 |
| GET    | `/api/classes/:id/progress`                        | `requireScopedAuth('class-staff')`                   | `class-staff`   | 1616 |
| GET    | `/api/classes/:classId/lessons/:lessonId/progress` | `requireScopedAuth('class-staff')`                   | `class-staff`   | 1639 |
| DELETE | `/api/classes/:classId/students/:studentId`        | `requireAuth('teacher', 'administrator')`            | —               | 1677 |
| GET    | `/api/classes/:classId/dashboard`                  | `requireScopedAuth('class-staff')`                   | `class-staff`   | 1688 |
| GET    | `/api/students/:id/dashboard`                      | `requireScopedAuth('self')`                          | `self`          | 1759 |
| GET    | `/api/students/:id/academic-year-comparison`       | `requireScopedAuth('self')`                          | `self`          | 1918 |
| GET    | `/api/classes/:classId/picker-candidates`          | `requireScopedAuth('class-staff')`                   | `class-staff`   | 1957 |
| POST   | `/api/rollcalls/evaluate`                          | `requireAuth('teacher', 'administrator')`            | —               | 1983 |
| GET    | `/api/classes/:id/groups`                          | `requireScopedAuth('class-member')`                  | `class-member`  | 2052 |
| POST   | `/api/classes/:id/groups`                          | `requireAuth('teacher', 'administrator')`            | —               | 2062 |
| PUT    | `/api/classes/:id/groups/:groupId`                 | `requireAuth('teacher', 'administrator')`            | —               | 2079 |
| DELETE | `/api/classes/:id/groups/:groupId`                 | `requireAuth('teacher', 'administrator')`            | —               | 2101 |
| POST   | `/api/classes/:id/groups/auto`                     | `requireAuth('teacher', 'administrator')`            | —               | 2115 |

## server/routes/runtime-policies.ts（4 个）

| 方法 | 路径                          | 鉴权中间件                           | 数据范围        |  行 |
| ---- | ----------------------------- | ------------------------------------ | --------------- | --: |
| GET  | `/api/bridge/hook-telemetry`  | `requireScopedAuth('authenticated')` | `authenticated` | 126 |
| GET  | `/api/feature-flags`          | —（匿名）                            | —               | 135 |
| GET  | `/api/admin/runtime-policies` | `requireAuth('administrator')`       | —               | 161 |
| PUT  | `/api/admin/runtime-policies` | `requireAuth('administrator')`       | —               | 175 |

## server/routes/schedules.ts（9 个）

| 方法   | 路径                                          | 鉴权中间件                                | 数据范围       |  行 |
| ------ | --------------------------------------------- | ----------------------------------------- | -------------- | --: |
| GET    | `/api/schedules/today`                        | `requireScopedAuth('class-member')`       | `class-member` |  21 |
| GET    | `/api/schedules`                              | `requireScopedAuth('class-member')`       | `class-member` |  38 |
| POST   | `/api/schedules/check-conflict`               | `requireScopedAuth('class-member')`       | `class-member` |  55 |
| GET    | `/api/classes/:classId/schedules`             | `requireScopedAuth('class-member')`       | `class-member` |  78 |
| POST   | `/api/classes/:classId/schedules`             | `requireAuth('teacher', 'administrator')` | —              |  95 |
| PUT    | `/api/classes/:classId/schedules/:scheduleId` | `requireAuth('teacher', 'administrator')` | —              | 123 |
| DELETE | `/api/classes/:classId/schedules/:scheduleId` | `requireAuth('teacher', 'administrator')` | —              | 149 |
| POST   | `/api/classes/:classId/schedules/batch`       | `requireAuth('teacher', 'administrator')` | —              | 162 |
| POST   | `/api/timetable/ocr`                          | `requireAuth('teacher', 'administrator')` | —              | 178 |

## server/routes/skills.ts（11 个）

| 方法   | 路径                                    | 鉴权中间件                                              | 数据范围        |  行 |
| ------ | --------------------------------------- | ------------------------------------------------------- | --------------- | --: |
| GET    | `/api/skills`                           | `requireScopedAuth('authenticated')`                    | `authenticated` | 149 |
| POST   | `/api/skills/:id/run`                   | `requireAuth('teacher', 'administrator')` + `aiLimiter` | —               | 163 |
| POST   | `/api/skills/:id/apply-card`            | `requireAuth('teacher', 'administrator')`               | —               | 354 |
| POST   | `/api/skills/:id/apply-config`          | `requireAuth('administrator')`                          | —               | 430 |
| POST   | `/api/admin/skill-runs/:runId/rollback` | `requireAuth('administrator')`                          | —               | 466 |
| GET    | `/api/admin/skills`                     | `requireAuth('administrator')`                          | —               | 489 |
| PATCH  | `/api/admin/skills/:id`                 | `requireAuth('administrator')`                          | —               | 498 |
| GET    | `/api/admin/skill-runs`                 | `requireAuth('administrator')`                          | —               | 541 |
| GET    | `/api/admin/skills/:id/bindings`        | `requireAuth('administrator')`                          | —               | 551 |
| PUT    | `/api/admin/skills/:id/bindings`        | `requireAuth('administrator')`                          | —               | 564 |
| DELETE | `/api/admin/skills/:id/bindings`        | `requireAuth('administrator')`                          | —               | 634 |

## server/routes/student-ui-policy.ts（4 个）

| 方法   | 路径                               | 鉴权中间件                         | 数据范围      |  行 |
| ------ | ---------------------------------- | ---------------------------------- | ------------- | --: |
| GET    | `/api/students/:id/ui-policy`      | `requireScopedAuth('self')`        | `self`        |  70 |
| GET    | `/api/teacher/student-ui-policies` | `requireScopedAuth('class-staff')` | `class-staff` | 109 |
| PUT    | `/api/teacher/student-ui-policies` | `requireScopedAuth('class-staff')` | `class-staff` | 129 |
| DELETE | `/api/teacher/student-ui-policies` | `requireScopedAuth('class-staff')` | `class-staff` | 175 |

## server/routes/themes.ts（12 个）

| 方法   | 路径                                | 鉴权中间件                                                                                                                                                        | 数据范围        |  行 |
| ------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --: |
| GET    | `/api/themes/public`                | —（匿名）                                                                                                                                                         | —               |  43 |
| GET    | `/api/themes/:id/assets/:version/*` | —（匿名）                                                                                                                                                         | —               |  52 |
| GET    | `/api/themes`                       | `requireScopedAuth('authenticated')`                                                                                                                              | `authenticated` |  73 |
| GET    | `/api/themes/me`                    | `requireScopedAuth('self')`                                                                                                                                       | `self`          |  86 |
| PUT    | `/api/themes/me`                    | `requireScopedAuth('self')`                                                                                                                                       | `self`          |  96 |
| POST   | `/api/themes/me/reset`              | `requireScopedAuth('self')`                                                                                                                                       | `self`          | 116 |
| POST   | `/api/themes/install`               | `requireScopedAuth('authenticated')` + `express.raw({ type: ['application/zip', 'application/octet-stream', 'application/x-zip-compressed'], limit: MAX_THEME...` | `authenticated` | 126 |
| GET    | `/api/themes/:id/bundle`            | `requireScopedAuth('authenticated')`                                                                                                                              | `authenticated` | 161 |
| GET    | `/api/themes/:id/export`            | `requireScopedAuth('authenticated')`                                                                                                                              | `authenticated` | 180 |
| POST   | `/api/themes/:id/disable`           | `requireAuth('administrator')`                                                                                                                                    | —               | 202 |
| POST   | `/api/themes/:id/enable`            | `requireAuth('administrator')`                                                                                                                                    | —               | 214 |
| DELETE | `/api/themes/:id`                   | `requireAuth('administrator')`                                                                                                                                    | —               | 226 |

## server/routes/workspace.ts（4 个）

| 方法 | 路径                      | 鉴权中间件                                | 数据范围 |  行 |
| ---- | ------------------------- | ----------------------------------------- | -------- | --: |
| GET  | `/api/events`             | `requireAuth('administrator', 'teacher')` | —        |  43 |
| POST | `/api/diagnostics/report` | `requireScopedAuth('self')`               | `self`   |  58 |
| GET  | `/api/vfs`                | `requireAuth('teacher', 'administrator')` | —        | 150 |
| GET  | `/files/*`                | `requireAuth('teacher', 'administrator')` | —        | 220 |

## server.ts（4 个）

| 方法 | 路径                             | 鉴权中间件 | 数据范围 |  行 |
| ---- | -------------------------------- | ---------- | -------- | --: |
| GET  | `/plugin-sandbox/view-bridge.js` | —（匿名）  | —        | 399 |
| GET  | `/plugin-sandbox/frame`          | —（匿名）  | —        | 406 |
| ALL  | `/api/*`                         | —（匿名）  | —        | 622 |
| GET  | `*`                              | —（匿名）  | —        | 670 |
