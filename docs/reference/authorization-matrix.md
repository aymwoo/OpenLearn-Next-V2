# 授权矩阵

> 本文件由 `node scripts/gen-authz-inventory.mjs` 生成，请勿手工编辑。
> 扫描口径与 [route-inventory](./route-inventory.md) 一致：一个 `app.<method>(...)` 调用点算一个注册点。

## 汇总

| 状态             |    数量 | 说明                                         |
| ---------------- | ------: | -------------------------------------------- |
| 已声明数据范围   |     241 | `requireScopedAuth` / `declareDataScope`     |
| 公开（匿名）     |      33 | 无认证中间件                                 |
| 遗留：仅角色门禁 |     245 | `requireAuth(...)`，未声明 scope（基线豁免） |
| 遗留：自定义守卫 |      10 | 业务中间件，待人工评估 scope（基线豁免）     |
| 未分类           |       0 | 必须为 0                                     |
| **合计注册点**   | **529** | 与 route-inventory 对齐                      |

## server/routes/activity-providers.ts（4 个）

| 方法 | 路径                                       | 认证中间件                           | 角色下限 | 数据范围        | 对象级校验线索 | 状态     |  行 |
| ---- | ------------------------------------------ | ------------------------------------ | -------- | --------------- | -------------- | -------- | --: |
| GET  | `/api/activity-providers`                  | `requireScopedAuth('authenticated')` | —        | `authenticated` | —              | declared |  46 |
| POST | `/api/activity-providers/:providerId/runs` | `requireScopedAuth('authenticated')` | —        | `authenticated` | —              | declared |  79 |
| GET  | `/api/activity-runs`                       | `requireScopedAuth('authenticated')` | —        | `authenticated` | —              | declared | 105 |
| POST | `/api/activity-runs/:runId/${action}`      | `requireScopedAuth('authenticated')` | —        | `authenticated` | —              | declared | 121 |

## server/routes/admin.ts（5 个）

| 方法 | 路径                            | 认证中间件                                | 角色下限                 | 数据范围 | 对象级校验线索  | 状态        |  行 |
| ---- | ------------------------------- | ----------------------------------------- | ------------------------ | -------- | --------------- | ----------- | --: |
| GET  | `/api/system/encryption-status` | `requireAuth('administrator')`            | `administrator`          | —        | —               | legacy-role |  18 |
| GET  | `/api/system/check-upgrade`     | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —               | legacy-role |  34 |
| POST | `/api/admin/seed-demo`          | `requireAuth('administrator')`            | `administrator`          | —        | —               | legacy-role |  94 |
| POST | `/api/classes/import`           | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `owner_user_id` | legacy-role | 109 |
| POST | `/api/students/import`          | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —               | legacy-role | 168 |

## server/routes/answers.ts（14 个）

| 方法 | 路径                                                     | 认证中间件                           | 角色下限                 | 数据范围        | 对象级校验线索         | 状态        |  行 |
| ---- | -------------------------------------------------------- | ------------------------------------ | ------------------------ | --------------- | ---------------------- | ----------- | --: |
| GET  | `/api/answer-renderers`                                  | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                      | declared    | 101 |
| POST | `/api/answer-activities/plugin`                          | `requireScopedAuth('authenticated')` | —                        | `authenticated` | `authorizeLessonStaff` | declared    | 126 |
| POST | `/api/answer-activities/:activityId/sessions`            | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                      | declared    | 156 |
| POST | `/api/answer-sessions/:sessionId/submit`                 | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                      | declared    | 180 |
| GET  | `/api/answer-activities/by-source/:sourceType/:sourceId` | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                      | declared    | 215 |
| GET  | `/api/answer-activities/:activityId`                     | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                      | declared    | 247 |
| GET  | `/api/answer-activities/:activityId/summary`             | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | —                      | declared    | 269 |
| GET  | `/api/answer-activities/:activityId/submissions`         | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | —                      | declared    | 288 |
| GET  | `/api/answer-activities/:activityId/export`              | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | —                      | declared    | 311 |
| GET  | `/api/answer-sessions/:sessionId`                        | `requireScopedAuth('self')`          | —                        | `self`          | —                      | declared    | 338 |
| GET  | `/api/answer-sessions/:sessionId/events`                 | `requireScopedAuth('self')`          | —                        | `self`          | —                      | declared    | 393 |
| GET  | `/api/admin/answer-channel/reconcile`                    | `requireAuth('administrator')`       | `administrator`          | —               | —                      | legacy-role | 431 |
| POST | `/api/admin/answer-channel/reconcile`                    | `requireAuth('administrator')`       | `administrator`          | —               | —                      | legacy-role | 465 |
| GET  | `/api/admin/answer-channel/health`                       | `requireAuth('administrator')`       | `administrator`          | —               | —                      | legacy-role | 498 |

## server/routes/assessments.ts（38 个）

| 方法   | 路径                                                      | 认证中间件                                           | 角色下限                          | 数据范围        | 对象级校验线索   | 状态        |  行 |
| ------ | --------------------------------------------------------- | ---------------------------------------------------- | --------------------------------- | --------------- | ---------------- | ----------- | --: |
| GET    | `/api/assessment-question-types`                          | `requireScopedAuth('authenticated')`                 | —                                 | `authenticated` | —                | declared    |  63 |
| GET    | `/api/assessments`                                        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role |  73 |
| POST   | `/api/assessments`                                        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role |  85 |
| GET    | `/api/assessments/:id`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 102 |
| PUT    | `/api/assessments/:id`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 110 |
| DELETE | `/api/assessments/:id`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 126 |
| PUT    | `/api/assessments/:id/items`                              | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 136 |
| GET    | `/api/question-bank`                                      | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 146 |
| POST   | `/api/question-bank`                                      | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 169 |
| GET    | `/api/question-bank/batch/template`                       | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 193 |
| POST   | `/api/question-bank/batch/parse`                          | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 209 |
| POST   | `/api/question-bank/batch`                                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 234 |
| GET    | `/api/question-bank/:id`                                  | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 268 |
| DELETE | `/api/question-bank/:id`                                  | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 276 |
| GET    | `/api/assessments/:id/assignments`                        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 288 |
| GET    | `/api/assessment-attempts/:id/teacher-view`               | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 297 |
| POST   | `/api/assessments/:id/publish`                            | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 305 |
| POST   | `/api/assessment-assignments/:id/close`                   | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 324 |
| POST   | `/api/assessment-assignments/:id/release`                 | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 332 |
| POST   | `/api/assessment-assignments/:id/sync-gradebook`          | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 340 |
| GET    | `/api/assessment-assignments/:id/progress`                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 348 |
| GET    | `/api/assessment-assignments/:id/attempts`                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 358 |
| GET    | `/api/assessment-assignments/:id/stats`                   | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 366 |
| GET    | `/api/assessment-assignments/:id/item-analysis`           | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 375 |
| GET    | `/api/assessment-assignments/:id/item-analysis/export`    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 384 |
| GET    | `/api/assessment-assignments/:id/export`                  | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 403 |
| GET    | `/api/assessments/:id/paper/export`                       | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 425 |
| POST   | `/api/assessments/paper/import`                           | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 447 |
| PUT    | `/api/assessment-attempts/:id/answers/:itemId/grade`      | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 473 |
| POST   | `/api/assessment-attempts/:id/answers/:itemId/ai-suggest` | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 499 |
| POST   | `/api/assessment-attempts/:id/regrade`                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                | legacy-role | 514 |
| POST   | `/api/assessment-attempts/:id/reveal-identity`            | `requireAuth('administrator')`                       | `administrator`                   | —               | —                | legacy-role | 528 |
| GET    | `/api/me/assessments`                                     | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —               | —                | legacy-role | 546 |
| POST   | `/api/assessment-assignments/:id/attempts`                | `requireAuth('student')`                             | `student`                         | —               | `authorizeClass` | legacy-role | 557 |
| PUT    | `/api/assessment-attempts/:id/answers/:itemId`            | `requireAuth('student')`                             | `student`                         | —               | —                | legacy-role | 573 |
| POST   | `/api/assessment-attempts/:id/submit`                     | `requireAuth('student')`                             | `student`                         | —               | —                | legacy-role | 585 |
| PUT    | `/api/assessment-attempts/:id/proctor`                    | `requireAuth('student')`                             | `student`                         | —               | —                | legacy-role | 597 |
| GET    | `/api/assessment-attempts/:id/result`                     | `requireAuth('student')`                             | `student`                         | —               | —                | legacy-role | 610 |

## server/routes/assignment-hub.ts（6 个）

| 方法   | 路径                                                 | 认证中间件                                | 角色下限                 | 数据范围       | 对象级校验线索 | 状态        |  行 |
| ------ | ---------------------------------------------------- | ----------------------------------------- | ------------------------ | -------------- | -------------- | ----------- | --: |
| POST   | `/api/assignments`                                   | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —              | legacy-role |  63 |
| POST   | `/api/assignments/:assignmentId/files`               | `requireScopedAuth('class-member')`       | —                        | `class-member` | —              | declared    |  67 |
| DELETE | `/api/assignments/:assignmentId/files/:fileId`       | `requireScopedAuth('class-member')`       | —                        | `class-member` | —              | declared    |  71 |
| POST   | `/api/assignments/:assignmentId/submit`              | `requireScopedAuth('class-member')`       | —                        | `class-member` | —              | declared    |  75 |
| POST   | `/api/assignments/:assignmentId/peer-review`         | `requireScopedAuth('class-member')`       | —                        | `class-member` | —              | declared    |  79 |
| POST   | `/api/assignments/:assignmentId/assign-peer-reviews` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —              | legacy-role |  83 |

## server/routes/assignment-read.ts（12 个）

| 方法 | 路径                                      | 认证中间件                          | 角色下限                 | 数据范围       | 对象级校验线索   | 状态     |  行 |
| ---- | ----------------------------------------- | ----------------------------------- | ------------------------ | -------------- | ---------------- | -------- | --: |
| GET  | `basePath`                                | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 136 |
| GET  | `${basePath}/:assignmentId`               | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 137 |
| GET  | `${basePath}/:assignmentId/files`         | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 138 |
| GET  | `${basePath}/:assignmentId/files/:fileId` | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 139 |
| GET  | `${basePath}/:assignmentId/submissions`   | `requireScopedAuth('class-staff')`  | `teacher, administrator` | `class-staff`  | —                | declared | 140 |
| GET  | `basePath`                                | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 144 |
| GET  | `${basePath}/:assignmentId`               | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 179 |
| GET  | `${basePath}/:assignmentId/files`         | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 210 |
| GET  | `${basePath}/:assignmentId/files/:fileId` | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 230 |
| GET  | `${basePath}/:assignmentId/submissions`   | `requireScopedAuth('class-staff')`  | `teacher, administrator` | `class-staff`  | —                | declared | 286 |
| GET  | `path`                                    | `requireScopedAuth('class-member')` | —                        | `class-member` | —                | declared | 318 |
| GET  | `path`                                    | `requireScopedAuth('class-member')` | —                        | `class-member` | `authorizeClass` | declared | 331 |

## server/routes/assignments.ts（5 个）

| 方法 | 路径                                                      | 认证中间件                                | 角色下限                 | 数据范围       | 对象级校验线索 | 状态        |  行 |
| ---- | --------------------------------------------------------- | ----------------------------------------- | ------------------------ | -------------- | -------------- | ----------- | --: |
| POST | `/api/classes/:classId/assignments/generate`              | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —              | legacy-role |  24 |
| POST | `/api/classes/:classId/assignments/suggest`               | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —              | legacy-role |  28 |
| POST | `/api/classes/:classId/assignments/create-suggested-quiz` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —              | legacy-role |  32 |
| POST | `/api/assignments/:id/submissions`                        | `requireScopedAuth('class-member')`       | —                        | `class-member` | —              | declared    |  40 |
| POST | `/api/assignments/:id/submissions/:studentId/grade`       | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —              | legacy-role |  44 |

## server/routes/bridge.ts（3 个）

| 方法 | 路径               | 认证中间件 | 角色下限 | 数据范围 | 对象级校验线索 | 状态   |  行 |
| ---- | ------------------ | ---------- | -------- | -------- | -------------- | ------ | --: |
| GET  | `/bridge.js`       | —（匿名）  | —        | —        | —              | public |  51 |
| GET  | `/runtime/:uuid`   | —（匿名）  | —        | —        | —              | public |  80 |
| GET  | `/runtime/:uuid/*` | —（匿名）  | —        | —        | —              | public |  85 |

## server/routes/classroom-activity-runs.ts（4 个）

| 方法 | 路径                                                            | 认证中间件                                | 角色下限                 | 数据范围 | 对象级校验线索 | 状态        |  行 |
| ---- | --------------------------------------------------------------- | ----------------------------------------- | ------------------------ | -------- | -------------- | ----------- | --: |
| POST | `/api/classroom/sessions/:lessonId/activity-runs`               | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role |  99 |
| POST | `/api/classroom/sessions/:lessonId/activity-runs/:runId/finish` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role | 201 |
| GET  | `/api/classroom/sessions/:lessonId/activity-catalog`            | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role | 231 |
| POST | `/api/classroom/sessions/:lessonId/activity-runs/:runId/curate` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role | 271 |

## server/routes/classroom-extras.ts（4 个）

| 方法 | 路径                                                  | 认证中间件                                | 角色下限                 | 数据范围 | 对象级校验线索         | 状态        |  行 |
| ---- | ----------------------------------------------------- | ----------------------------------------- | ------------------------ | -------- | ---------------------- | ----------- | --: |
| POST | `/api/classroom/:lessonId/parent-notification`        | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role |  83 |
| POST | `/api/classroom/:lessonId/predict-mastery`            | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role | 141 |
| GET  | `/api/classroom/sessions/:lessonId/collab-whiteboard` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role | 242 |
| PUT  | `/api/classroom/sessions/:lessonId/collab-whiteboard` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role | 309 |

## server/routes/classroom-focus.ts（4 个）

| 方法 | 路径                                               | 认证中间件                                           | 角色下限                          | 数据范围 | 对象级校验线索              | 状态        |  行 |
| ---- | -------------------------------------------------- | ---------------------------------------------------- | --------------------------------- | -------- | --------------------------- | ----------- | --: |
| GET  | `/api/classroom/sessions/:lessonId/focus-tracking` | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —        | `authorizeClassroomRead`    | legacy-role |  86 |
| POST | `/api/classroom/sessions/:lessonId/focus-events`   | `requireAuth('student')`                             | `student`                         | —        | `authorizeClassroomRead`    | legacy-role | 119 |
| GET  | `/api/classroom/sessions/:lessonId/focus-summary`  | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —        | `authorizeClassroomControl` | legacy-role | 196 |
| GET  | `/api/classroom/focus-events/semester`             | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —        | `authorizeClass`            | legacy-role | 221 |

## server/routes/classroom-peer-review.ts（7 个）

| 方法 | 路径                                                                 | 认证中间件                                           | 角色下限                          | 数据范围 | 对象级校验线索 | 状态        |  行 |
| ---- | -------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------- | -------- | -------------- | ----------- | --: |
| GET  | `/api/classroom/sessions/:lessonId/showcase-works`                   | `requireAuth('teacher', 'administrator', 'student')` | `teacher, administrator, student` | —        | —              | legacy-role | 213 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/auto-assign`          | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —        | —              | legacy-role | 231 |
| GET  | `/api/classroom/sessions/:lessonId/peer-review`                      | `requireAuth('teacher', 'administrator', 'student')` | `teacher, administrator, student` | —        | —              | legacy-role | 309 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/tasks/:taskId/submit` | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —        | —              | legacy-role | 504 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/badges`               | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —        | —              | legacy-role | 581 |
| POST | `/api/classroom/sessions/:lessonId/peer-review/nominations`          | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —        | —              | legacy-role | 629 |
| POST | `/api/classroom/sessions/:lessonId/danmaku`                          | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —        | —              | legacy-role | 668 |

## server/routes/classroom-preset-polls.ts（4 个）

| 方法   | 路径                                      | 认证中间件                                | 角色下限                 | 数据范围 | 对象级校验线索         | 状态        |  行 |
| ------ | ----------------------------------------- | ----------------------------------------- | ------------------------ | -------- | ---------------------- | ----------- | --: |
| GET    | `/api/lessons/:lessonId/preset-polls`     | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role |  30 |
| POST   | `/api/lessons/:lessonId/preset-polls`     | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role |  75 |
| PUT    | `/api/lessons/:lessonId/preset-polls/:id` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role | 139 |
| DELETE | `/api/lessons/:lessonId/preset-polls/:id` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | `authorizeLessonStaff` | legacy-role | 231 |

## server/routes/classroom-teaching-modes.ts（4 个）

| 方法   | 路径                                | 认证中间件                           | 角色下限        | 数据范围        | 对象级校验线索 | 状态        |  行 |
| ------ | ----------------------------------- | ------------------------------------ | --------------- | --------------- | -------------- | ----------- | --: |
| GET    | `/api/classroom/teaching-modes`     | `requireScopedAuth('authenticated')` | —               | `authenticated` | —              | declared    |  29 |
| POST   | `/api/classroom/teaching-modes`     | `requireAuth('administrator')`       | `administrator` | —               | —              | legacy-role |  59 |
| PUT    | `/api/classroom/teaching-modes/:id` | `requireAuth('administrator')`       | `administrator` | —               | —              | legacy-role |  98 |
| DELETE | `/api/classroom/teaching-modes/:id` | `requireAuth('administrator')`       | `administrator` | —               | —              | legacy-role | 157 |

## server/routes/classroom.ts（42 个）

| 方法   | 路径                                                         | 认证中间件                                           | 角色下限                          | 数据范围      | 对象级校验线索                                                                          | 状态        |   行 |
| ------ | ------------------------------------------------------------ | ---------------------------------------------------- | --------------------------------- | ------------- | --------------------------------------------------------------------------------------- | ----------- | ---: |
| GET    | `/api/classroom/sessions`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  493 |
| POST   | `/api/classroom/sessions/:sessionId/archive`                 | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `canManageClassroomSession`                                                             | legacy-role |  516 |
| DELETE | `/api/classroom/sessions/:sessionId`                         | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `canManageClassroomSession`                                                             | legacy-role |  533 |
| GET    | `/api/classroom/sessions/:lessonId`                          | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role |  550 |
| GET    | `/api/classroom/sessions/:lessonId/countdown`                | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role |  640 |
| POST   | `/api/classroom/sessions/:lessonId/countdown`                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  657 |
| POST   | `/api/classroom/sessions/:lessonId/init`                     | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeClassroomClassBinding` + `authorizeLessonStaff` + `canManageClassroomSession` | legacy-role |  675 |
| POST   | `/api/classroom/sessions/:lessonId/view-state`               | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  748 |
| POST   | `/api/classroom/sessions/:lessonId/stage`                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeClassroomClassBinding` + `authorizeLessonStaff` + `canManageClassroomSession` | legacy-role |  798 |
| POST   | `/api/classroom/sessions/:lessonId/segment`                  | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  863 |
| GET    | `/api/classroom/sessions/:lessonId/open-state`               | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  954 |
| POST   | `/api/classroom/sessions/:lessonId/open-state`               | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  965 |
| POST   | `/api/classroom/sessions/:lessonId/open-state/bulk`          | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role |  982 |
| POST   | `/api/classroom/sessions/:lessonId/open-state/reset`         | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1006 |
| POST   | `/api/classroom/sessions/:lessonId/segment-overrides`        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1022 |
| DELETE | `/api/classroom/sessions/:lessonId/segment-overrides`        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1045 |
| POST   | `/api/classroom/sessions/:lessonId/checkin`                  | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 1070 |
| POST   | `/api/classroom/sessions/:lessonId/quick-poll`               | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1153 |
| POST   | `/api/classroom/sessions/:lessonId/quick-poll/:pollId/vote`  | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 1228 |
| POST   | `/api/classroom/sessions/:lessonId/quick-poll/:pollId/close` | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1342 |
| POST   | `/api/classroom/sessions/:lessonId/assessment`               | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeClassroomClassBinding`                                                        | legacy-role | 1422 |
| GET    | `/api/classroom/sessions/:lessonId/assessment-progress`      | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1530 |
| POST   | `/api/classroom/sessions/:lessonId/buzzer`                   | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1566 |
| POST   | `/api/classroom/sessions/:lessonId/buzzer/:buzzerId/buzz`    | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 1612 |
| POST   | `/api/classroom/sessions/:lessonId/buzzer/:buzzerId/reset`   | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 1706 |
| POST   | `/api/classroom/sessions/:lessonId/pacing`                   | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 1757 |
| GET    | `/api/classroom/sessions/:lessonId/pacing-summary`           | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 1846 |
| POST   | `/api/classroom/sessions/:lessonId/exit-ticket`              | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 1916 |
| POST   | `/api/classroom/sessions/:lessonId/exit-ticket/complete`     | `requireAuth('student')`                             | `student`                         | —             | —                                                                                       | legacy-role | 2106 |
| GET    | `/api/classroom/sessions/:lessonId/exit-ticket-summary`      | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 2159 |
| GET    | `/api/classroom/stage/:lessonId/data`                        | `requireScopedAuth('class-staff')`                   | `teacher, administrator`          | `class-staff` | —                                                                                       | declared    | 2248 |
| GET    | `/api/classroom/sessions/:lessonId/panoramic-report`         | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `canManageClassroomSession`                                                             | legacy-role | 2554 |
| GET    | `/api/student/active-session`                                | `requireAuth('student', 'teacher', 'administrator')` | `student, teacher, administrator` | —             | —                                                                                       | legacy-role | 2818 |
| GET    | `/api/classroom/active-sessions`                             | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 2849 |
| GET    | `/api/lessons/:lessonId/rollcall-counts`                     | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeLessonStaff`                                                                  | legacy-role | 2861 |
| PUT    | `/api/classroom/sessions/:lessonId/teaching-mode`            | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeClassroomClassBinding`                                                        | legacy-role | 2892 |
| GET    | `/api/classroom/sessions/:lessonId/mood-tracker`             | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 2929 |
| POST   | `/api/classroom/sessions/:lessonId/pulse-check`              | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 3104 |
| GET    | `/api/classroom/sessions/:lessonId/top-performers`           | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeClass` + `authorizeLessonStaff`                                               | legacy-role | 3145 |
| GET    | `/api/classroom/top-performers`                              | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | `authorizeClass` + `authorizeLessonStaff`                                               | legacy-role | 3169 |
| POST   | `/api/classroom/sessions/:lessonId/simulate-quiz-responses`  | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 3198 |
| GET    | `/api/presence`                                              | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —             | —                                                                                       | legacy-role | 3221 |

## server/routes/classroomflowserver.ts（15 个）

| 方法  | 路径                                                    | 认证中间件                           | 角色下限                 | 数据范围        | 对象级校验线索                                 | 状态     |  行 |
| ----- | ------------------------------------------------------- | ------------------------------------ | ------------------------ | --------------- | ---------------------------------------------- | -------- | --: |
| POST  | `/api/classroomflowserver/awardCredits`                 | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeClass`                               | declared |  91 |
| GET   | `/api/classroomflowserver/rewards`                      | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                              | declared | 132 |
| GET   | `/api/classroomflowserver/rewards/:id`                  | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                              | declared | 152 |
| POST  | `/api/classroomflowserver/rewards`                      | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —                                              | declared | 178 |
| PATCH | `/api/classroomflowserver/rewards/:id`                  | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —                                              | declared | 209 |
| POST  | `/api/classroomflowserver/rewards/:id/status`           | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —                                              | declared | 234 |
| POST  | `/api/classroomflowserver/redeem`                       | `requireScopedAuth('self')`          | —                        | `self`          | `authorizeClass`                               | declared | 254 |
| POST  | `/api/classroomflowserver/redemptions/:id/refund`       | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —                                              | declared | 288 |
| GET   | `/api/classroomflowserver/redemptions`                  | `requireScopedAuth('self')`          | —                        | `self`          | `authorizeClass`                               | declared | 312 |
| GET   | `/api/classroomflowserver/credits/summary`              | `requireScopedAuth('self')`          | —                        | `self`          | `authorizeClass`                               | declared | 333 |
| GET   | `/api/classroomflowserver/messages`                     | `requireScopedAuth('class-member')`  | —                        | `class-member`  | `authorizeClassroomRead` + `authorizeClass`    | declared | 362 |
| POST  | `/api/classroomflowserver/messages`                     | `requireScopedAuth('class-member')`  | —                        | `class-member`  | `authorizeClassroomRead` + `authorizeClass`    | declared | 403 |
| POST  | `/api/classroomflowserver/messages/:id/ack`             | `requireScopedAuth('class-member')`  | —                        | `class-member`  | —                                              | declared | 467 |
| GET   | `/api/classroomflowserver/submissions`                  | `requireScopedAuth('class-member')`  | —                        | `class-member`  | `authorizeClassroomRead` + `authorizeClass`    | declared | 486 |
| POST  | `/api/classroomflowserver/submissions/:adapterId/grade` | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeClassroomControl` + `authorizeClass` | declared | 528 |

## server/routes/client-errors.ts（1 个）

| 方法 | 路径                 | 认证中间件 | 角色下限 | 数据范围 | 对象级校验线索 | 状态   |  行 |
| ---- | -------------------- | ---------- | -------- | -------- | -------------- | ------ | --: |
| POST | `/api/client-errors` | —（匿名）  | —        | —        | —              | public |  12 |

## server/routes/course-packages.ts（3 个）

| 方法 | 路径                              | 认证中间件                                | 角色下限                 | 数据范围 | 对象级校验线索 | 状态        |  行 |
| ---- | --------------------------------- | ----------------------------------------- | ------------------------ | -------- | -------------- | ----------- | --: |
| GET  | `/api/course-packages/template`   | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role |  54 |
| POST | `/api/course-packages/import`     | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role |  76 |
| GET  | `/api/lessons/:id/export-package` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role | 138 |

## server/routes/courseware.ts（24 个）

| 方法   | 路径                                           | 认证中间件                                | 角色下限                 | 数据范围        | 对象级校验线索   | 状态        |  行 |
| ------ | ---------------------------------------------- | ----------------------------------------- | ------------------------ | --------------- | ---------------- | ----------- | --: |
| POST   | `/api/courseware/upload`                       | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | —                | legacy-role |  74 |
| POST   | `/api/courseware/confirm`                      | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | —                | legacy-role | 108 |
| GET    | `/api/courseware/host`                         | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | —                | declared    | 133 |
| GET    | `/api/courseware`                              | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | —                | declared    | 137 |
| GET    | `/api/courseware/duplicates`                   | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | —                | declared    | 164 |
| DELETE | `/api/courseware/:id`                          | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | —                | legacy-role | 176 |
| POST   | `/api/courseware/attempts/:attemptId/log`      | —（匿名）                                 | —                        | —               | —                | public      | 188 |
| POST   | `/api/courseware/attempts/:attemptId/submit`   | —（匿名）                                 | —                        | —               | —                | public      | 203 |
| POST   | `/api/courseware/attempts/:attemptId/adopt`    | —（匿名）                                 | —                        | —               | —                | public      | 222 |
| POST   | `/api/courseware/bridge-events`                | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | —                | declared    | 242 |
| PATCH  | `/api/courseware/:id/policy`                   | `requireAuth('administrator')`            | `administrator`          | —               | —                | legacy-role | 299 |
| POST   | `/api/courseware/policies/batch`               | `requireAuth('administrator')`            | `administrator`          | —               | —                | legacy-role | 343 |
| GET    | `/api/courseware/bridge-events`                | `requireScopedAuth('class-staff')`        | `teacher, administrator` | `class-staff`   | —                | declared    | 375 |
| GET    | `/api/courseware/scores/view`                  | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | `authorizeClass` | declared    | 439 |
| GET    | `/api/courseware/attempts`                     | `requireScopedAuth('class-member')`       | —                        | `class-member`  | —                | declared    | 485 |
| GET    | `/api/courseware/attempts/:attemptId/progress` | `requireScopedAuth('self')`               | —                        | `self`          | —                | declared    | 495 |
| GET    | `/api/courseware/attempts/:attemptId/raw`      | `requireScopedAuth('self')`               | —                        | `self`          | —                | declared    | 548 |
| GET    | `/api/courseware/attempts/:attemptId/answers`  | `requireScopedAuth('self')`               | —                        | `self`          | —                | declared    | 568 |
| POST   | `/api/courseware/attempts/mark-absent`         | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | `authorizeClass` | legacy-role | 586 |
| POST   | `/api/courseware/attempts/:attemptId/promote`  | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | `authorizeClass` | legacy-role | 614 |
| POST   | `/api/courseware/attempts/auto-record`         | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | `authorizeClass` | legacy-role | 636 |
| POST   | `/api/courseware/inline`                       | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | —                | legacy-role | 655 |
| GET    | `/api/courseware/:id/access-token`             | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | —                | declared    | 666 |
| GET    | `/api/courseware/:id`                          | —（匿名）                                 | —                        | —               | —                | public      | 710 |

## server/routes/demo-data.ts（3 个）

| 方法 | 路径                     | 认证中间件                     | 角色下限        | 数据范围 | 对象级校验线索 | 状态        |  行 |
| ---- | ------------------------ | ------------------------------ | --------------- | -------- | -------------- | ----------- | --: |
| GET  | `/api/demo-data/status`  | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role |  33 |
| POST | `/api/demo-data/seed`    | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role |  48 |
| POST | `/api/demo-data/cleanup` | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role |  65 |

## server/routes/extension-points.ts（3 个）

| 方法 | 路径                                 | 认证中间件                   | 角色下限        | 数据范围 | 对象级校验线索 | 状态     |  行 |
| ---- | ------------------------------------ | ---------------------------- | --------------- | -------- | -------------- | -------- | --: |
| GET  | `/api/system/extension-points`       | `requireScopedAuth('admin')` | `administrator` | `admin`  | —              | declared |  29 |
| GET  | `/api/system/activity-completions`   | `requireScopedAuth('admin')` | `administrator` | `admin`  | —              | declared |  42 |
| GET  | `/api/system/legacy-activity-routes` | `requireScopedAuth('admin')` | `administrator` | `admin`  | —              | declared |  46 |

## server/routes/files.ts（7 个）

| 方法 | 路径                              | 认证中间件                           | 角色下限                 | 数据范围        | 对象级校验线索 | 状态     |  行 |
| ---- | --------------------------------- | ------------------------------------ | ------------------------ | --------------- | -------------- | -------- | --: |
| GET  | `/api/files/:assetId`             | —（匿名）                            | —                        | —               | —              | public   | 476 |
| POST | `/api/uploads/video`              | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | —              | declared | 494 |
| POST | `/api/files/:assetId/media-token` | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —              | declared | 569 |
| GET  | `/api/admin/file-storage/config`  | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —              | declared | 637 |
| PUT  | `/api/admin/file-storage/config`  | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —              | declared | 651 |
| POST | `/api/admin/file-storage/preview` | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —              | declared | 664 |
| GET  | `/api/admin/file-storage/stats`   | `requireScopedAuth('admin')`         | `administrator`          | `admin`         | —              | declared | 679 |

## server/routes/grading.ts（16 个）

| 方法 | 路径                                                               | 认证中间件                                | 角色下限                 | 数据范围       | 对象级校验线索   | 状态        |  行 |
| ---- | ------------------------------------------------------------------ | ----------------------------------------- | ------------------------ | -------------- | ---------------- | ----------- | --: |
| GET  | `/api/classes/:classId/attendance-summary`                         | `requireScopedAuth('class-staff')`        | `teacher, administrator` | `class-staff`  | —                | declared    |  40 |
| GET  | `/api/schedules/:scheduleId/attendance`                            | `requireScopedAuth('class-member')`       | —                        | `class-member` | `authorizeClass` | declared    |  54 |
| POST | `/api/schedules/:scheduleId/attendance`                            | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role |  74 |
| GET  | `/api/classes/:classId/grade-weights`                              | `requireScopedAuth('class-member')`       | —                        | `class-member` | —                | declared    |  90 |
| POST | `/api/classes/:classId/grade-weights`                              | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 100 |
| GET  | `/api/classes/:classId/exams`                                      | `requireScopedAuth('class-member')`       | —                        | `class-member` | —                | declared    | 120 |
| POST | `/api/classes/:classId/exams`                                      | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 130 |
| GET  | `/api/exams/:examId/scores`                                        | `requireScopedAuth('class-member')`       | —                        | `class-member` | `authorizeClass` | declared    | 142 |
| POST | `/api/exams/:examId/scores`                                        | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 168 |
| GET  | `/api/classes/:classId/semester-grades`                            | `requireScopedAuth('class-member')`       | —                        | `class-member` | `authorizeClass` | declared    | 184 |
| POST | `/api/grade-sync`                                                  | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 207 |
| GET  | `/api/classes/:classId/points-dimensions`                          | `requireScopedAuth('class-member')`       | —                        | `class-member` | —                | declared    | 234 |
| POST | `/api/students/:studentId/points`                                  | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 245 |
| GET  | `/api/students/:studentId/points-logs`                             | `requireScopedAuth('self')`               | —                        | `self`         | —                | declared    | 283 |
| POST | `/api/classes/:classId/semester-reports/archive`                   | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 305 |
| POST | `/api/classes/:classId/students/:studentId/semester-ai-evaluation` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 319 |

## server/routes/health.ts（3 个）

| 方法 | 路径            | 认证中间件                                  | 角色下限        | 数据范围 | 对象级校验线索 | 状态     |  行 |
| ---- | --------------- | ------------------------------------------- | --------------- | -------- | -------------- | -------- | --: |
| GET  | `/health`       | —（匿名）                                   | —               | —        | —              | public   | 145 |
| GET  | `/health/ready` | —（匿名）                                   | —               | —        | —              | public   | 151 |
| GET  | `/metrics`      | `metricsAuth` + `declareDataScope('admin')` | `administrator` | `admin`  | —              | declared | 189 |

## server/routes/learning-surface-assignments.ts（12 个）

| 方法   | 路径                                                                           | 认证中间件                                                                                                               | 角色下限                 | 数据范围       | 对象级校验线索 | 状态     |  行 |
| ------ | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------ | -------------- | -------------- | -------- | --: |
| POST   | `/api/learning-surface-assignments`                                            | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 112 |
| POST   | `/api/learning-surface-assignments/generate`                                   | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 168 |
| POST   | `/api/learning-surface-assignments/suggest`                                    | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 187 |
| POST   | `/api/learning-surface-assignments/create-suggested-quiz`                      | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 200 |
| POST   | `/api/learning-surface-assignments/:assignmentId/files`                        | `requireScopedAuth('class-member')` + `express.raw({ type: () => true, limit: ASSIGNMENT_MAX_FILE_SIZE + 1024 * 1024 })` | —                        | `class-member` | —              | declared | 224 |
| DELETE | `/api/learning-surface-assignments/:assignmentId/files/:fileId`                | `requireScopedAuth('class-member')`                                                                                      | —                        | `class-member` | —              | declared | 273 |
| POST   | `/api/learning-surface-assignments/:assignmentId/submit`                       | `requireScopedAuth('class-member')`                                                                                      | —                        | `class-member` | —              | declared | 297 |
| POST   | `/api/learning-surface-assignments/:assignmentId/peer-review`                  | `requireScopedAuth('class-member')`                                                                                      | —                        | `class-member` | —              | declared | 343 |
| POST   | `/api/learning-surface-assignments/:assignmentId/assign-peer-reviews`          | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 385 |
| POST   | `/api/learning-surface-assignments/:assignmentId/submissions`                  | `requireScopedAuth('class-member')`                                                                                      | —                        | `class-member` | —              | declared | 412 |
| POST   | `/api/learning-surface-assignments/:assignmentId/submissions/:studentId/grade` | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 453 |
| GET    | `/api/learning-surface-assignments/:assignmentId/attempts`                     | `requireScopedAuth('class-staff')`                                                                                       | `teacher, administrator` | `class-staff`  | —              | declared | 489 |

## server/routes/learning-surface-lesson-evals.ts（2 个）

| 方法 | 路径                                                                             | 认证中间件                  | 角色下限 | 数据范围 | 对象级校验线索                 | 状态     |  行 |
| ---- | -------------------------------------------------------------------------------- | --------------------------- | -------- | -------- | ------------------------------ | -------- | --: |
| POST | `/api/learning-surface-lessons/:lessonId/eval-submissions`                       | `requireScopedAuth('self')` | —        | `self`   | `authorizeLessonParticipation` | declared |  33 |
| POST | `/api/learning-surface-lessons/:lessonId/eval-submissions/:submissionId/reviews` | `requireScopedAuth('self')` | —        | `self`   | —                              | declared |  97 |

## server/routes/learning-surfaces.ts（14 个）

| 方法   | 路径                                               | 认证中间件                           | 角色下限                 | 数据范围        | 对象级校验线索                                          | 状态     |  行 |
| ------ | -------------------------------------------------- | ------------------------------------ | ------------------------ | --------------- | ------------------------------------------------------- | -------- | --: |
| GET    | `/api/learning-surface-renderers`                  | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 137 |
| POST   | `/api/learning-surfaces`                           | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                                  | declared | 143 |
| GET    | `/api/learning-surfaces/:id`                       | `requireScopedAuth('authenticated')` | —                        | `authenticated` | `authorizeLessonStaff` + `authorizeLessonParticipation` | declared | 177 |
| PATCH  | `/api/learning-surfaces/:id`                       | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                                  | declared | 197 |
| DELETE | `/api/learning-surfaces/:id`                       | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                                  | declared | 220 |
| POST   | `/api/learning-surface-attempts`                   | `requireScopedAuth('authenticated')` | —                        | `authenticated` | `authorizeLessonStaff` + `authorizeLessonParticipation` | declared | 235 |
| GET    | `/api/learning-surface-attempts/mine`              | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 291 |
| PATCH  | `/api/learning-surface-attempts/:id`               | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 322 |
| POST   | `/api/learning-surface-attempts/:id/submit`        | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 371 |
| GET    | `/api/learning-surface-attempts/:id/events`        | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 425 |
| POST   | `/api/learning-surface-attempts/:id/events`        | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 443 |
| POST   | `/api/learning-surface-attempts/:id/attempts`      | `requireScopedAuth('authenticated')` | —                        | `authenticated` | —                                                       | declared | 472 |
| GET    | `/api/lessons/:lessonId/learning-surface-attempts` | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                                  | declared | 496 |
| GET    | `/api/lessons/:lessonId/learning-surface-summary`  | `requireScopedAuth('class-staff')`   | `teacher, administrator` | `class-staff`   | `authorizeClass` + `authorizeLessonStaff`               | declared | 514 |

## server/routes/lesson-activities.ts（55 个）

| 方法   | 路径                                                            | 认证中间件                                                       | 角色下限                 | 数据范围        | 对象级校验线索                            | 状态     |   行 |
| ------ | --------------------------------------------------------------- | ---------------------------------------------------------------- | ------------------------ | --------------- | ----------------------------------------- | -------- | ---: |
| GET    | `/api/lessons/:lessonId/activities`                             | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | `authorizeLessonStaff`                    | declared |  564 |
| GET    | `/api/xuean/activity-types`                                     | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | —                                         | declared |  591 |
| GET    | `/api/xuean/editor-fields`                                      | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared |  600 |
| GET    | `/api/lessons/:lessonId/linked-classes`                         | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared |  618 |
| POST   | `/api/lessons/:lessonId/activities/assessment`                  | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeClass` + `authorizeLessonStaff` | declared |  638 |
| POST   | `/api/lessons/:lessonId/activities`                             | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared |  794 |
| PUT    | `/api/activities/:id`                                           | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `teacher, administrator` | `class-staff`   | —                                         | declared |  907 |
| PUT    | `/api/lesson-activities/:id`                                    | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared |  910 |
| PUT    | `/api/lessons/:lessonId/activities/:activityId`                 | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `teacher, administrator` | `class-staff`   | —                                         | declared |  911 |
| DELETE | `/api/activities/:id`                                           | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `teacher, administrator` | `class-staff`   | —                                         | declared |  942 |
| DELETE | `/api/lesson-activities/:id`                                    | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared |  945 |
| DELETE | `/api/lessons/:lessonId/activities/:activityId`                 | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `teacher, administrator` | `class-staff`   | —                                         | declared |  946 |
| POST   | `/api/lessons/:lessonId/activities/reorder`                     | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared |  954 |
| GET    | `/api/lessons/:lessonId/blocks`                                 | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | —                                         | declared |  993 |
| POST   | `/api/lessons/:lessonId/blocks`                                 | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 1009 |
| PUT    | `/api/blocks/:id`                                               | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 1047 |
| DELETE | `/api/blocks/:id`                                               | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 1085 |
| POST   | `/api/lessons/:lessonId/blocks/reorder`                         | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 1102 |
| GET    | `/api/lessons/:lessonId/xuean/export`                           | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 1139 |
| POST   | `/api/lessons/:lessonId/xuean/import`                           | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 1180 |
| GET    | `/api/lessons/:lessonId/xuean`                                  | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | `authorizeLessonStaff`                    | declared | 1275 |
| POST   | `/api/activities/:id/progress`                                  | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | —                        | `authenticated` | —                                         | declared | 1622 |
| POST   | `/api/lesson-activities/:id/progress`                           | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | —                                         | declared | 1625 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/progress`        | `requireScopedAuth('authenticated')` + `requireActivityInLesson` | —                        | `authenticated` | —                                         | declared | 1626 |
| POST   | `/api/activities/:id/progress/verify`                           | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `teacher, administrator` | `class-staff`   | —                                         | declared | 1861 |
| POST   | `/api/lesson-activities/:id/progress/verify`                    | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 1868 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/progress/verify` | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `teacher, administrator` | `class-staff`   | —                                         | declared | 1869 |
| POST   | `/api/lesson-activities/:id/sync-grade`                         | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2090 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/sync-grade`      | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `teacher, administrator` | `class-staff`   | —                                         | declared | 2091 |
| POST   | `/api/lessons/:lessonId/activity-grades/sync`                   | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2097 |
| POST   | `/api/activities/:id/nudge`                                     | `requireScopedAuth('class-staff')` + `markLegacyActivityRoute`   | `teacher, administrator` | `class-staff`   | —                                         | declared | 2156 |
| POST   | `/api/lesson-activities/:id/nudge`                              | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2159 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/nudge`           | `requireScopedAuth('class-staff')` + `requireActivityInLesson`   | `teacher, administrator` | `class-staff`   | —                                         | declared | 2160 |
| POST   | `/api/activities/:id/peer-review`                               | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | —                        | `class-member`  | —                                         | declared | 2203 |
| POST   | `/api/lesson-activities/:id/peer-review`                        | `requireScopedAuth('class-member')`                              | —                        | `class-member`  | —                                         | declared | 2206 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/peer-review`     | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | —                        | `class-member`  | —                                         | declared | 2207 |
| GET    | `/api/activities/:id/peer-reviews`                              | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | —                        | `class-member`  | —                                         | declared | 2230 |
| GET    | `/api/lesson-activities/:id/peer-reviews`                       | `requireScopedAuth('class-member')`                              | —                        | `class-member`  | —                                         | declared | 2233 |
| GET    | `/api/lessons/:lessonId/activities/:activityId/peer-reviews`    | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | —                        | `class-member`  | —                                         | declared | 2234 |
| GET    | `/api/activities/:id/discussions`                               | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | —                        | `class-member`  | —                                         | declared | 2262 |
| GET    | `/api/lesson-activities/:id/discussions`                        | `requireScopedAuth('class-member')`                              | —                        | `class-member`  | —                                         | declared | 2265 |
| GET    | `/api/lessons/:lessonId/activities/:activityId/discussions`     | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | —                        | `class-member`  | —                                         | declared | 2266 |
| POST   | `/api/activities/:id/discussions`                               | `requireScopedAuth('class-member')` + `markLegacyActivityRoute`  | —                        | `class-member`  | —                                         | declared | 2373 |
| POST   | `/api/lesson-activities/:id/discussions`                        | `requireScopedAuth('class-member')`                              | —                        | `class-member`  | —                                         | declared | 2376 |
| POST   | `/api/lessons/:lessonId/activities/:activityId/discussions`     | `requireScopedAuth('class-member')` + `requireActivityInLesson`  | —                        | `class-member`  | —                                         | declared | 2377 |
| ALL    | `/api/activities/:id`                                           | —（匿名）                                                        | —                        | —               | —                                         | public   | 2385 |
| DELETE | `/api/discussions/:id`                                          | `requireScopedAuth('class-member')`                              | —                        | `class-member`  | —                                         | declared | 2400 |
| GET    | `/api/lessons/:lessonId/activity-progress`                      | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `authorizeLessonStaff`                    | declared | 2426 |
| GET    | `/api/courses`                                                  | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2533 |
| POST   | `/api/courses`                                                  | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | `owner_user_id`                           | declared | 2543 |
| GET    | `/api/courses/:id`                                              | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2562 |
| PUT    | `/api/courses/:id`                                              | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2578 |
| DELETE | `/api/courses/:id`                                              | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2594 |
| PUT    | `/api/courses/:courseId/lessons/:lessonId`                      | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2607 |
| POST   | `/api/courses/:id/enroll`                                       | `requireScopedAuth('class-staff')`                               | `teacher, administrator` | `class-staff`   | —                                         | declared | 2621 |

## server/routes/lessons.ts（31 个）

| 方法   | 路径                                                            | 认证中间件                                                  | 角色下限                          | 数据范围        | 对象级校验线索                 | 状态          |  行 |
| ------ | --------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------- | --------------- | ------------------------------ | ------------- | --: |
| GET    | `/api/lessons`                                                  | `requireScopedAuth('authenticated')`                        | —                                 | `authenticated` | —                              | declared      | 178 |
| GET    | `/api/lessons/:id`                                              | `requireScopedAuth('authenticated')`                        | —                                 | `authenticated` | —                              | declared      | 186 |
| GET    | `/api/lessons/:lessonId/eval-submissions`                       | `requireScopedAuth('class-member')`                         | —                                 | `class-member`  | `authorizeLessonStaff`         | declared      | 206 |
| GET    | `/api/lessons/:lessonId/eval-grades`                            | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | `authorizeLessonStaff`         | legacy-role   | 221 |
| GET    | `/api/eval-submissions/:submissionId/reviews`                   | `requireScopedAuth('self')`                                 | —                                 | `self`          | `authorizeLessonStaff`         | declared      | 233 |
| GET    | `/api/lessons/:lessonId/students/:studentId/eval-status`        | `requireScopedAuth('self')`                                 | —                                 | `self`          | `authorizeLessonStaff`         | declared      | 252 |
| POST   | `/api/lessons/:lessonId/eval-submissions`                       | `requireScopedAuth('self')`                                 | —                                 | `self`          | —                              | declared      | 269 |
| POST   | `/api/lessons/:lessonId/eval-submissions/:submissionId/reviews` | `requireScopedAuth('self')`                                 | —                                 | `self`          | —                              | declared      | 273 |
| POST   | `/api/lessons/generate-outline`                                 | `requireAuth('teacher', 'administrator')` + `safeAiLimiter` | `teacher, administrator`          | —               | —                              | legacy-role   | 283 |
| POST   | `/api/lessons`                                                  | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | —                              | legacy-role   | 309 |
| PUT    | `/api/lessons/:id/timeline`                                     | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | —                              | legacy-role   | 322 |
| PUT    | `/api/lessons/:id/progress-mode`                                | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | —                              | legacy-role   | 339 |
| PUT    | `/api/lessons/:id/default-lock-mode`                            | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | —                              | legacy-role   | 356 |
| GET    | `/api/lessons/:id/whiteboard`                                   | `requireScopedAuth('class-member')`                         | —                                 | `class-member`  | —                              | declared      | 373 |
| POST   | `/api/lessons/:id/whiteboard/reset`                             | `requireWhiteboardWriteAccess()`                            | —                                 | —               | —                              | legacy-custom | 390 |
| POST   | `/api/lessons/:id/whiteboard`                                   | `requireWhiteboardWriteAccess()`                            | —                                 | —               | —                              | legacy-custom | 399 |
| PUT    | `/api/lessons/:id/whiteboard/:elementId`                        | `requireWhiteboardWriteAccess()`                            | —                                 | —               | —                              | legacy-custom | 419 |
| DELETE | `/api/lessons/:id/whiteboard`                                   | `requireWhiteboardWriteAccess()`                            | —                                 | —               | —                              | legacy-custom | 436 |
| DELETE | `/api/lessons/:id/whiteboard/:elementId`                        | `requireWhiteboardWriteAccess()`                            | —                                 | —               | —                              | legacy-custom | 447 |
| POST   | `/api/lessons/:id/stage-access`                                 | `requireAuth('student', 'teacher', 'administrator')`        | `student, teacher, administrator` | —               | —                              | legacy-role   | 459 |
| POST   | `/api/lessons/:id/segment-access`                               | `requireAuth('student', 'teacher', 'administrator')`        | `student, teacher, administrator` | —               | —                              | legacy-role   | 487 |
| POST   | `/api/lessons/:id/quiz-submit`                                  | `requireAuth('student', 'teacher', 'administrator')`        | `student, teacher, administrator` | —               | `authorizeLessonParticipation` | legacy-role   | 524 |
| GET    | `/api/lessons/:id/quiz-counts`                                  | `requireScopedAuth('authenticated')`                        | —                                 | `authenticated` | —                              | declared      | 602 |
| GET    | `/api/lessons/:id/quiz-submissions`                             | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | `authorizeLessonStaff`         | legacy-role   | 613 |
| POST   | `/api/lessons/:id/ai-tutor`                                     | `requireAuth('student', 'teacher', 'administrator')`        | `student, teacher, administrator` | —               | —                              | legacy-role   | 625 |
| DELETE | `/api/lessons/:id`                                              | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | —                              | legacy-role   | 637 |
| GET    | `/api/lessons/:id/stats`                                        | `requireScopedAuth('authenticated')`                        | —                                 | `authenticated` | —                              | declared      | 657 |
| POST   | `/api/lessons/:id/clone`                                        | `requireAuth('teacher', 'administrator')`                   | `teacher, administrator`          | —               | —                              | legacy-role   | 666 |
| GET    | `/api/lessons/:lessonId/pre-class-diagnostic`                   | `requireScopedAuth('authenticated')`                        | —                                 | `authenticated` | —                              | declared      | 679 |
| POST   | `/api/classes/:classId/checkin/icebreaker`                      | `requireScopedAuth('class-member')`                         | —                                 | `class-member`  | `authorizeClass`               | declared      | 691 |
| GET    | `/api/classes/:classId/preflight-health`                        | `requireScopedAuth('class-staff')`                          | `teacher, administrator`          | `class-staff`   | `authorizeClass`               | declared      | 724 |

## server/routes/mode-packs.ts（1 个）

| 方法 | 路径              | 认证中间件                           | 角色下限 | 数据范围        | 对象级校验线索 | 状态     |  行 |
| ---- | ----------------- | ------------------------------------ | -------- | --------------- | -------------- | -------- | --: |
| GET  | `/api/mode-packs` | `requireScopedAuth('authenticated')` | —        | `authenticated` | —              | declared |  35 |

## server/routes/os.ts（17 个）

| 方法   | 路径                                 | 认证中间件                                                       | 角色下限                 | 数据范围        | 对象级校验线索 | 状态        |  行 |
| ------ | ------------------------------------ | ---------------------------------------------------------------- | ------------------------ | --------------- | -------------- | ----------- | --: |
| GET    | `/api/ping`                          | —（匿名）                                                        | —                        | —               | —              | public      |  69 |
| POST   | `/api/upload`                        | `requireAuth('teacher', 'administrator')`                        | `teacher, administrator` | —               | —              | legacy-role |  73 |
| POST   | `/api/uploads/image`                 | `requireAuth('teacher', 'administrator')`                        | `teacher, administrator` | —               | —              | legacy-role | 170 |
| POST   | `/api/commands`                      | `requireAuth('teacher', 'administrator')`                        | `teacher, administrator` | —               | —              | legacy-role | 217 |
| GET    | `/api/commands/registered`           | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | —              | declared    | 247 |
| GET    | `/api/activities`                    | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | —                        | `authenticated` | —              | declared    | 272 |
| POST   | `/api/activities/:id/start`          | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | —                        | `authenticated` | —              | declared    | 277 |
| GET    | `/api/activities/running`            | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | —                        | `authenticated` | —              | declared    | 282 |
| POST   | `/api/activities/:id/${action}`      | `requireScopedAuth('authenticated')` + `markLegacyActivityRoute` | —                        | `authenticated` | —              | declared    | 287 |
| GET    | `/api/agent/personas`                | `requireScopedAuth('authenticated')`                             | —                        | `authenticated` | —              | declared    | 305 |
| GET    | `/api/agent/personas/:id/references` | `requireScopedAuth('admin')`                                     | `administrator`          | `admin`         | —              | declared    | 325 |
| POST   | `/api/agent/personas`                | `requireScopedAuth('admin')`                                     | `administrator`          | `admin`         | —              | declared    | 341 |
| PATCH  | `/api/agent/personas/:id`            | `requireScopedAuth('admin')`                                     | `administrator`          | `admin`         | —              | declared    | 364 |
| DELETE | `/api/agent/personas/:id`            | `requireScopedAuth('admin')`                                     | `administrator`          | `admin`         | —              | declared    | 388 |
| POST   | `/api/agent/chat`                    | `requireScopedAuth('self')` + `aiLimiter`                        | —                        | `self`          | —              | declared    | 406 |
| GET    | `/api/agent/conversations`           | `requireScopedAuth('self')`                                      | —                        | `self`          | —              | declared    | 564 |
| DELETE | `/api/agent/conversations`           | `requireScopedAuth('self')`                                      | —                        | `self`          | —              | declared    | 588 |

## server/routes/plugins.ts（47 个）

| 方法   | 路径                                        | 认证中间件                                                                | 角色下限                 | 数据范围        | 对象级校验线索 | 状态        |   行 |
| ------ | ------------------------------------------- | ------------------------------------------------------------------------- | ------------------------ | --------------- | -------------- | ----------- | ---: |
| GET    | `/api/docs/plugin-guide`                    | —（匿名）                                                                 | —                        | —               | —              | public      |  614 |
| GET    | `/api/admin/logs`                           | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role |  629 |
| GET    | `/api/plugins/my-scopes`                    | `requireScopedAuth('self')`                                               | —                        | `self`          | —              | declared    |  695 |
| PUT    | `/api/plugins/:id(*)/my-scope`              | `requireScopedAuth('self')`                                               | —                        | `self`          | —              | declared    |  729 |
| GET    | `/api/plugins`                              | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    |  762 |
| GET    | `/api/plugins/isolation-policy`             | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role |  801 |
| GET    | `/api/plugins/platform-compat`              | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role |  835 |
| GET    | `/api/plugins/by-manifest/:manifestId(*)`   | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    |  852 |
| GET    | `/api/plugins/market`                       | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    |  888 |
| GET    | `/api/plugins/community`                    | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    |  935 |
| PUT    | `/api/plugins/community/config`             | `requireScopedAuth('admin')`                                              | `administrator`          | `admin`         | —              | declared    |  980 |
| GET    | `/api/plugins/community/gitee-stars`        | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    | 1047 |
| POST   | `/api/plugins/community/gitee-star`         | `requireScopedAuth('class-staff')`                                        | `teacher, administrator` | `class-staff`   | —              | declared    | 1072 |
| POST   | `/api/plugins/install-from-url`             | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1138 |
| POST   | `/api/plugins/:id(*)/check-update`          | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    | 1376 |
| POST   | `/api/plugins/:id(*)/one-click-update`      | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1406 |
| GET    | `/api/plugins/:id(*)/contributions`         | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    | 1521 |
| GET    | `/api/plugins/:id(*)/config`                | `requireAuth('teacher', 'administrator')`                                 | `teacher, administrator` | —               | —              | legacy-role | 1540 |
| POST   | `/api/plugins/:id(*)/config`                | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1566 |
| GET    | `/api/plugins/:id(*)/network-grants`        | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1624 |
| POST   | `/api/plugins/:id(*)/network-grants`        | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1645 |
| DELETE | `/api/plugins/:id(*)/network-grants`        | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1684 |
| POST   | `/api/plugins/:id(*)/toggle`                | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1709 |
| GET    | `/api/plugins/orphan-data`                  | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1760 |
| POST   | `/api/plugins/orphan-data/:key(*)/export`   | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1773 |
| GET    | `/api/plugins/orphan-data/:key(*)/archive`  | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1797 |
| DELETE | `/api/plugins/orphan-data/:key(*)`          | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1824 |
| GET    | `/api/plugins/:id(*)/snapshots`             | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1862 |
| POST   | `/api/plugins/:id(*)/rollback`              | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1877 |
| DELETE | `/api/plugins/:id(*)/snapshots/:snapshotId` | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 1904 |
| DELETE | `/api/plugins/:id(*)`                       | `内联中间件` + `requireAuth('administrator')`                             | `administrator`          | —               | —              | legacy-role | 1940 |
| GET    | `/api/plugins/:id(*)`                       | —（匿名）                                                                 | —                        | —               | —              | public      | 1985 |
| POST   | `/api/plugins`                              | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 2015 |
| POST   | `/api/plugins/upload-zip`                   | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 2027 |
| POST   | `/api/plugins/upload-zip-raw`               | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 2051 |
| POST   | `/api/plugins/:id(*)/update-zip-raw`        | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 2179 |
| POST   | `/api/plugins/execute-command`              | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    | 2255 |
| POST   | `/api/plugins/:id(*)/sandbox-command`       | `requireScopedAuth('authenticated')`                                      | —                        | `authenticated` | —              | declared    | 2319 |
| POST   | `/api/plugins/:id(*)/public-routes`         | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 2371 |
| ALL    | `/api/plugins/:pluginId/*`                  | —（匿名）                                                                 | —                        | —               | —              | public      | 2399 |
| GET    | `/api/ai-providers`                         | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `teacher, administrator` | `self`          | —              | declared    | 2402 |
| POST   | `/api/ai-providers`                         | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `teacher, administrator` | `self`          | —              | declared    | 2431 |
| PUT    | `/api/ai-providers/:id`                     | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `teacher, administrator` | `self`          | —              | declared    | 2476 |
| DELETE | `/api/ai-providers/:id`                     | `requireScopedAuth('self', 'teacher', 'administrator')`                   | `teacher, administrator` | `self`          | —              | declared    | 2544 |
| GET    | `/api/site-settings`                        | —（匿名）                                                                 | —                        | —               | —              | public      | 2578 |
| PUT    | `/api/site-settings`                        | `requireAuth('administrator')`                                            | `administrator`          | —               | —              | legacy-role | 2615 |
| POST   | `/api/ai-providers/test`                    | `requireScopedAuth('self', 'teacher', 'administrator')` + `safeAiLimiter` | `teacher, administrator` | `self`          | —              | declared    | 2793 |

## server/routes/processes.ts（5 个）

| 方法 | 路径                         | 认证中间件                     | 角色下限        | 数据范围 | 对象级校验线索 | 状态        |  行 |
| ---- | ---------------------------- | ------------------------------ | --------------- | -------- | -------------- | ----------- | --: |
| GET  | `/api/approvals`             | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role |  35 |
| POST | `/api/approvals/:id/approve` | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role |  47 |
| POST | `/api/approvals/:id/reject`  | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role |  91 |
| GET  | `/api/processes`             | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role | 102 |
| GET  | `/api/processes/:id/logs`    | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role | 116 |

## server/routes/registration.ts（4 个）

| 方法 | 路径                                   | 认证中间件                     | 角色下限        | 数据范围 | 对象级校验线索 | 状态          |  行 |
| ---- | -------------------------------------- | ------------------------------ | --------------- | -------- | -------------- | ------------- | --: |
| POST | `/api/auth/register`                   | `registrationLimiter`          | —               | —        | —              | legacy-custom | 131 |
| GET  | `/api/admin/registrations`             | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role   | 211 |
| POST | `/api/admin/registrations/:id/approve` | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role   | 226 |
| POST | `/api/admin/registrations/:id/reject`  | `requireAuth('administrator')` | `administrator` | —        | —              | legacy-role   | 265 |

## server/routes/resources.ts（5 个）

| 方法   | 路径                   | 认证中间件                                | 角色下限                 | 数据范围        | 对象级校验线索 | 状态          |  行 |
| ------ | ---------------------- | ----------------------------------------- | ------------------------ | --------------- | -------------- | ------------- | --: |
| GET    | `/api/resources`       | `requireScopedAuth('authenticated')`      | —                        | `authenticated` | —              | declared      |  67 |
| GET    | `/api/resources/:id`   | `authorizeResourceRead`                   | —                        | —               | —              | legacy-custom |  76 |
| GET    | `/api/resources/:id/*` | `authorizeResourceRead`                   | —                        | —               | —              | legacy-custom | 109 |
| POST   | `/api/resources`       | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | —              | legacy-role   | 150 |
| DELETE | `/api/resources/:id`   | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —               | —              | legacy-role   | 159 |

## server/routes/roster.ts（57 个）

| 方法   | 路径                                               | 认证中间件                                           | 角色下限                          | 数据范围        | 对象级校验线索                            | 状态          |   行 |
| ------ | -------------------------------------------------- | ---------------------------------------------------- | --------------------------------- | --------------- | ----------------------------------------- | ------------- | ---: |
| GET    | `/api/classes`                                     | `requireScopedAuth('self')`                          | —                                 | `self`          | `owner_user_id`                           | declared      |  108 |
| GET    | `/api/students`                                    | `requireAuth('teacher', 'administrator', 'student')` | `teacher, administrator, student` | —               | —                                         | legacy-role   |  131 |
| GET    | `/api/classes/:id/students`                        | `requireScopedAuth('class-member')`                  | —                                 | `class-member`  | `authorizeClass`                          | declared      |  160 |
| POST   | `/api/classes`                                     | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   |  183 |
| PUT    | `/api/classes/:id`                                 | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass` + `owner_user_id`        | legacy-role   |  193 |
| GET    | `/api/classes/:id/passcode-setting`                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   |  230 |
| GET    | `/api/classes/:id/passcode`                        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   |  248 |
| DELETE | `/api/classes/:id`                                 | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   |  260 |
| GET    | `/api/db-status`                                   | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   |  273 |
| GET    | `/api/auth/session`                                | —（匿名）                                            | —                                 | —               | —                                         | public        |  387 |
| GET    | `/api/auth/me`                                     | —（匿名）                                            | —                                 | —               | —                                         | public        |  405 |
| PUT    | `/api/auth/onboarding`                             | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      |  421 |
| POST   | `/api/auth/logout`                                 | —（匿名）                                            | —                                 | —               | —                                         | public        |  453 |
| POST   | `/api/auth/change-password`                        | —（匿名）                                            | —                                 | —               | —                                         | public        |  482 |
| POST   | `/api/auth/profile`                                | —（匿名）                                            | —                                 | —               | —                                         | public        |  586 |
| POST   | `/api/auth/avatar`                                 | —（匿名）                                            | —                                 | —               | —                                         | public        |  654 |
| DELETE | `/api/auth/avatar`                                 | —（匿名）                                            | —                                 | —               | —                                         | public        |  732 |
| GET    | `/api/auth/seed-status`                            | —（匿名）                                            | —                                 | —               | —                                         | public        |  775 |
| GET    | `/api/auth/public-classes`                         | —（匿名）                                            | —                                 | —               | —                                         | public        |  784 |
| GET    | `/api/auth/student-lookup`                         | `studentLookupLimiter`                               | —                                 | —               | —                                         | legacy-custom |  798 |
| POST   | `/api/auth/login`                                  | `loginLimiter`                                       | —                                 | —               | —                                         | legacy-custom |  827 |
| GET    | `/api/students/:id/read_notifications`             | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      | 1042 |
| POST   | `/api/students/:id/read_notifications`             | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      | 1073 |
| POST   | `/api/classes/:classId/lock_lesson`                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 1115 |
| POST   | `/api/classes/:classId/unlock_lesson`              | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 1149 |
| GET    | `/api/users`                                       | `requireAuth('administrator')`                       | `administrator`                   | —               | —                                         | legacy-role   | 1175 |
| POST   | `/api/users`                                       | `requireAuth('administrator')`                       | `administrator`                   | —               | —                                         | legacy-role   | 1185 |
| PUT    | `/api/users/:id`                                   | `requireAuth('administrator')`                       | `administrator`                   | —               | —                                         | legacy-role   | 1206 |
| DELETE | `/api/users/:id`                                   | `requireAuth('administrator')`                       | `administrator`                   | —               | —                                         | legacy-role   | 1228 |
| GET    | `/api/labs`                                        | `requireScopedAuth('authenticated')`                 | —                                 | `authenticated` | —                                         | declared      | 1245 |
| POST   | `/api/labs`                                        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1253 |
| PUT    | `/api/labs/:id`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1262 |
| DELETE | `/api/labs/:id`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1271 |
| GET    | `/api/classes/:classId/seats`                      | `requireScopedAuth('class-member')`                  | —                                 | `class-member`  | `authorizeClass`                          | declared      | 1280 |
| POST   | `/api/classes/:classId/seats`                      | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 1290 |
| POST   | `/api/students`                                    | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1304 |
| PUT    | `/api/students/:id`                                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1313 |
| DELETE | `/api/students/:id`                                | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1348 |
| GET    | `/api/students/:id/export`                         | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | —                                         | legacy-role   | 1360 |
| DELETE | `/api/students/:id/gdpr-delete`                    | `requireAuth('administrator')`                       | `administrator`                   | —               | —                                         | legacy-role   | 1375 |
| GET    | `/api/students/:id/progress`                       | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      | 1396 |
| POST   | `/api/students/:id/progress`                       | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      | 1454 |
| POST   | `/api/classes/:id/students`                        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 1586 |
| POST   | `/api/classes/:id/students/bulk-enroll`            | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 1600 |
| GET    | `/api/classes/:id/progress`                        | `requireScopedAuth('class-staff')`                   | `teacher, administrator`          | `class-staff`   | `authorizeClass`                          | declared      | 1616 |
| GET    | `/api/classes/:classId/lessons/:lessonId/progress` | `requireScopedAuth('class-staff')`                   | `teacher, administrator`          | `class-staff`   | `authorizeClass`                          | declared      | 1639 |
| DELETE | `/api/classes/:classId/students/:studentId`        | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 1677 |
| GET    | `/api/classes/:classId/dashboard`                  | `requireScopedAuth('class-staff')`                   | `teacher, administrator`          | `class-staff`   | `authorizeClass`                          | declared      | 1688 |
| GET    | `/api/students/:id/dashboard`                      | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      | 1759 |
| GET    | `/api/students/:id/academic-year-comparison`       | `requireScopedAuth('self')`                          | —                                 | `self`          | —                                         | declared      | 1918 |
| GET    | `/api/classes/:classId/picker-candidates`          | `requireScopedAuth('class-staff')`                   | `teacher, administrator`          | `class-staff`   | `authorizeClass`                          | declared      | 1957 |
| POST   | `/api/rollcalls/evaluate`                          | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass` + `authorizeLessonStaff` | legacy-role   | 1983 |
| GET    | `/api/classes/:id/groups`                          | `requireScopedAuth('class-member')`                  | —                                 | `class-member`  | `authorizeClass`                          | declared      | 2052 |
| POST   | `/api/classes/:id/groups`                          | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 2062 |
| PUT    | `/api/classes/:id/groups/:groupId`                 | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 2079 |
| DELETE | `/api/classes/:id/groups/:groupId`                 | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 2101 |
| POST   | `/api/classes/:id/groups/auto`                     | `requireAuth('teacher', 'administrator')`            | `teacher, administrator`          | —               | `authorizeClass`                          | legacy-role   | 2115 |

## server/routes/runtime-policies.ts（4 个）

| 方法 | 路径                          | 认证中间件                           | 角色下限        | 数据范围        | 对象级校验线索 | 状态        |  行 |
| ---- | ----------------------------- | ------------------------------------ | --------------- | --------------- | -------------- | ----------- | --: |
| GET  | `/api/bridge/hook-telemetry`  | `requireScopedAuth('authenticated')` | —               | `authenticated` | —              | declared    | 126 |
| GET  | `/api/feature-flags`          | —（匿名）                            | —               | —               | —              | public      | 135 |
| GET  | `/api/admin/runtime-policies` | `requireAuth('administrator')`       | `administrator` | —               | —              | legacy-role | 161 |
| PUT  | `/api/admin/runtime-policies` | `requireAuth('administrator')`       | `administrator` | —               | —              | legacy-role | 175 |

## server/routes/schedules.ts（9 个）

| 方法   | 路径                                          | 认证中间件                                | 角色下限                 | 数据范围       | 对象级校验线索   | 状态        |  行 |
| ------ | --------------------------------------------- | ----------------------------------------- | ------------------------ | -------------- | ---------------- | ----------- | --: |
| GET    | `/api/schedules/today`                        | `requireScopedAuth('class-member')`       | —                        | `class-member` | —                | declared    |  21 |
| GET    | `/api/schedules`                              | `requireScopedAuth('class-member')`       | —                        | `class-member` | —                | declared    |  38 |
| POST   | `/api/schedules/check-conflict`               | `requireScopedAuth('class-member')`       | —                        | `class-member` | `authorizeClass` | declared    |  55 |
| GET    | `/api/classes/:classId/schedules`             | `requireScopedAuth('class-member')`       | —                        | `class-member` | `authorizeClass` | declared    |  78 |
| POST   | `/api/classes/:classId/schedules`             | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | `authorizeClass` | legacy-role |  95 |
| PUT    | `/api/classes/:classId/schedules/:scheduleId` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | `authorizeClass` | legacy-role | 123 |
| DELETE | `/api/classes/:classId/schedules/:scheduleId` | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | `authorizeClass` | legacy-role | 149 |
| POST   | `/api/classes/:classId/schedules/batch`       | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | `authorizeClass` | legacy-role | 162 |
| POST   | `/api/timetable/ocr`                          | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —              | —                | legacy-role | 178 |

## server/routes/skills.ts（11 个）

| 方法   | 路径                                    | 认证中间件                                              | 角色下限                 | 数据范围        | 对象级校验线索   | 状态        |  行 |
| ------ | --------------------------------------- | ------------------------------------------------------- | ------------------------ | --------------- | ---------------- | ----------- | --: |
| GET    | `/api/skills`                           | `requireScopedAuth('authenticated')`                    | —                        | `authenticated` | —                | declared    | 149 |
| POST   | `/api/skills/:id/run`                   | `requireAuth('teacher', 'administrator')` + `aiLimiter` | `teacher, administrator` | —               | `authorizeClass` | legacy-role | 163 |
| POST   | `/api/skills/:id/apply-card`            | `requireAuth('teacher', 'administrator')`               | `teacher, administrator` | —               | `authorizeClass` | legacy-role | 354 |
| POST   | `/api/skills/:id/apply-config`          | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 430 |
| POST   | `/api/admin/skill-runs/:runId/rollback` | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 466 |
| GET    | `/api/admin/skills`                     | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 489 |
| PATCH  | `/api/admin/skills/:id`                 | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 498 |
| GET    | `/api/admin/skill-runs`                 | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 541 |
| GET    | `/api/admin/skills/:id/bindings`        | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 551 |
| PUT    | `/api/admin/skills/:id/bindings`        | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 564 |
| DELETE | `/api/admin/skills/:id/bindings`        | `requireAuth('administrator')`                          | `administrator`          | —               | —                | legacy-role | 634 |

## server/routes/student-ui-policy.ts（4 个）

| 方法   | 路径                               | 认证中间件                         | 角色下限                 | 数据范围      | 对象级校验线索                 | 状态     |  行 |
| ------ | ---------------------------------- | ---------------------------------- | ------------------------ | ------------- | ------------------------------ | -------- | --: |
| GET    | `/api/students/:id/ui-policy`      | `requireScopedAuth('self')`        | —                        | `self`        | `authorizeLessonParticipation` | declared |  70 |
| GET    | `/api/teacher/student-ui-policies` | `requireScopedAuth('class-staff')` | `teacher, administrator` | `class-staff` | —                              | declared | 109 |
| PUT    | `/api/teacher/student-ui-policies` | `requireScopedAuth('class-staff')` | `teacher, administrator` | `class-staff` | —                              | declared | 129 |
| DELETE | `/api/teacher/student-ui-policies` | `requireScopedAuth('class-staff')` | `teacher, administrator` | `class-staff` | —                              | declared | 175 |

## server/routes/themes.ts（12 个）

| 方法   | 路径                                | 认证中间件                                                                                                                                                                            | 角色下限        | 数据范围        | 对象级校验线索 | 状态        |  行 |
| ------ | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------- | --------------- | -------------- | ----------- | --: |
| GET    | `/api/themes/public`                | —（匿名）                                                                                                                                                                             | —               | —               | —              | public      |  43 |
| GET    | `/api/themes/:id/assets/:version/*` | —（匿名）                                                                                                                                                                             | —               | —               | —              | public      |  52 |
| GET    | `/api/themes`                       | `requireScopedAuth('authenticated')`                                                                                                                                                  | —               | `authenticated` | —              | declared    |  73 |
| GET    | `/api/themes/me`                    | `requireScopedAuth('self')`                                                                                                                                                           | —               | `self`          | —              | declared    |  86 |
| PUT    | `/api/themes/me`                    | `requireScopedAuth('self')`                                                                                                                                                           | —               | `self`          | —              | declared    |  96 |
| POST   | `/api/themes/me/reset`              | `requireScopedAuth('self')`                                                                                                                                                           | —               | `self`          | —              | declared    | 116 |
| POST   | `/api/themes/install`               | `requireScopedAuth('authenticated')` + `express.raw({ type: ['application/zip', 'application/octet-stream', 'application/x-zip-compressed'], limit: MAX_THEME_ZIP_BYTES + 64 * 10...` | —               | `authenticated` | —              | declared    | 126 |
| GET    | `/api/themes/:id/bundle`            | `requireScopedAuth('authenticated')`                                                                                                                                                  | —               | `authenticated` | —              | declared    | 161 |
| GET    | `/api/themes/:id/export`            | `requireScopedAuth('authenticated')`                                                                                                                                                  | —               | `authenticated` | —              | declared    | 180 |
| POST   | `/api/themes/:id/disable`           | `requireAuth('administrator')`                                                                                                                                                        | `administrator` | —               | —              | legacy-role | 202 |
| POST   | `/api/themes/:id/enable`            | `requireAuth('administrator')`                                                                                                                                                        | `administrator` | —               | —              | legacy-role | 214 |
| DELETE | `/api/themes/:id`                   | `requireAuth('administrator')`                                                                                                                                                        | `administrator` | —               | —              | legacy-role | 226 |

## server/routes/workspace.ts（4 个）

| 方法 | 路径                      | 认证中间件                                | 角色下限                 | 数据范围 | 对象级校验线索 | 状态        |  行 |
| ---- | ------------------------- | ----------------------------------------- | ------------------------ | -------- | -------------- | ----------- | --: |
| GET  | `/api/events`             | `requireAuth('administrator', 'teacher')` | `administrator, teacher` | —        | —              | legacy-role |  43 |
| POST | `/api/diagnostics/report` | `requireScopedAuth('self')`               | —                        | `self`   | —              | declared    |  58 |
| GET  | `/api/vfs`                | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role | 150 |
| GET  | `/files/*`                | `requireAuth('teacher', 'administrator')` | `teacher, administrator` | —        | —              | legacy-role | 220 |

## server.ts（4 个）

| 方法 | 路径                             | 认证中间件 | 角色下限 | 数据范围 | 对象级校验线索 | 状态   |  行 |
| ---- | -------------------------------- | ---------- | -------- | -------- | -------------- | ------ | --: |
| GET  | `/plugin-sandbox/view-bridge.js` | —（匿名）  | —        | —        | —              | public | 399 |
| GET  | `/plugin-sandbox/frame`          | —（匿名）  | —        | —        | —              | public | 406 |
| ALL  | `/api/*`                         | —（匿名）  | —        | —        | —              | public | 622 |
| GET  | `*`                              | —（匿名）  | —        | —        | —              | public | 670 |
