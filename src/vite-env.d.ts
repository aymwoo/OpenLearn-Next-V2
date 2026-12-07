/// <reference types="vite/client" />

declare const __APP_VERSION__: string;
/** 构建期当前 commit 的 7 位短哈希；非 Git 环境构建时为空串。 */
declare const __APP_COMMIT__: string;

/** modern-web-guidance switch 指南要求的按需 polyfill（无上游类型声明）。 */
declare module 'input-switch-polyfill';
