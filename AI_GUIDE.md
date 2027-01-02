# TavernDeck（酒馆总控台）AI 开发与架构指南

本项目为 SillyTavern（酒馆）扩展，采用**原生 ES Module**（无 Webpack / Vite / Rollup 等构建步骤），浏览器通过入口 `index.js` 直接按 `./` 相对路径加载模块。

---

## 一、 给后续 AI 的开发铁律（必须严格遵守）

1. **单文件体量控制红线**
   - 单个 JS 模块建议控制在 **400 ~ 800 行** 之间。
   - **禁止向超过 900 行的文件继续堆砌新业务**：若现有文件接近或超过 850 行，必须先按业务域拆出独立子模块后再开发。
   - 避免过度碎片化：全项目维持在 **25 ~ 35 个文件** 区间，避免原生 ESM 请求数过多拖慢加载。

2. **新功能独立建模块 + 注册表接入**
   - 新增独立 UI 业务域时，在 `src/` 下新建 `src/ui-<feature>.js`，导出标准化处理器对象：
     ```js
     export const xxxUiModule = {
       renderModal(m, modalLayerEl) { return false; },
       renderPreview(previewLayerEl) { return false; },
       handleClick(e, actionEl, action) { return false; },
       handleInput(e) { return false; },
       handleChange(e) { return false; },
       confirmDirty(onProceed) { return false; },
     };
     ```
   - 在 `src/ui-app.js` 的 `UI_MODULES` 数组中注册即可，**严禁在 `ui-app.js` 或 `ui-views.js` 中堆叠长 `if / else`**。

3. **严防原生 ES Module 循环依赖（DAG 分层约束）**
   - 依赖流向严格单向向下：
     `utils / dev-tools` -> `store / native-ui` -> `catalog / snapshot / *-manager / *-merge / ai-preset-edit / merge-ui` -> `ui-common (uiCtx)` -> `ui-drag / ui-groups / ui-snapshots / ...` -> `ui-views` -> `ui-app` -> `index.js`
   - **所有 `src/ui-*.js` 业务子模块严禁 `import` `ui-app.js` 或 `ui-views.js`**，也不要互相循环引用（允许业务子模块单向复用 `ui-ai-assistant.js` 的共享 API 面板与草稿创建器）。
   - 跨模块弹窗刷新、主题重绘、确认框调用统一通过 `src/ui-common.js` 中的 `uiCtx` 桥接对象完成。

4. **保留核心交互与数据兼容底线**
   - 修改弹窗渲染时必须保持与 `renderPreservingFocus`（焦点与滚动位置保留）、`syncOverlayBounds`（视口边界适配）、`confirmDiscardDirtyModal`（未保存退出提醒）、`editHistory`（正文编辑撤销/重做）及 Pointer 触控事件的兼容。
   - 严禁擅自更改 `STORAGE_KEY`（`TavernDeck`）、`SCHEMA_VERSION`（`3`）、`localStorage` 键名及现有 DOM ID / CSS 类名，确保老用户数据无损兼容。

5. **同步更新索引与死代码清理铁律**
   - 每次新增、删除、拆分模块，或新增 `modal.type` / `previewCtx.type` / `data-action` 前缀时，**必须在同一次修改中同步更新本文档下方的「模块索引表」**，保证新开对话时 AI 可以“先看索引、按需读取”。
   - **重构或移除功能时顺手清零残留**：删除或迁移 UI 入口（按钮/Tab/表单）时，在同一次补丁中同步清理其对应的 `data-action` 分支、已无引用的私有 helper / 模板变量及索引项；若某个内部状态分支仍被其他模块写入（如 `ui-ai-assistant.js` 仍引用 `tab = 'regex'`），须先核实或一并迁移后再删除。

6. **UI 交互、排版与全插件共识规范（新增功能必须自动遵守）**
   - **二次确认与禁用原生弹窗**：严禁直接调用 `window.alert` / `window.confirm` / `window.prompt`，统一使用 `src/ui-common.js` 导出的 `openConfirm` / `openPrompt` / `confirmBySetting`。所有删除、清空持久化数据、彻底删除回收站批次、丢弃未保存草稿等操作**必须接入二次确认**（可通过「设置 → 二次确认设置」按风险分类开关，高风险项默认开启：`deleteData` / `clearAndTrash` / `discardDraft` / `saveAndApply`，中低风险默认关闭：`unbindAndRemove` / `clearCacheAndLogs` / `clearAiInputs`）；变更确认弹窗优先通过 `details` 列出明细。
   - **复选框防误触**：所有带复选框的列表行与选项，统一**仅点击复选框本身**触发勾选，禁止整行点击切换。
   - **编辑防丢失与撤销/重做**：关闭未保存改动弹窗需接入 `confirmDirty` / `confirmDiscardDirtyModal`；长文本编辑器优先接入 `edit-draft.js` 自动草稿、撤销/重做历史栈、`ui-snippets.js` 快捷插入及 `ui-editor-search.js` 高亮查找替换。
   - **耗时操作 Loading 态**：涉及异步读写、数据加载、文件导出或接口请求的按钮，必须使用 `withBtnLoading` 包装以提供加载动画并防止重复点击；列表级异步扫描、检索或防抖加载同样需在界面中展示明确的 Loading 状态。
   - **AI 请求与安全导出**：**所有使用 AI 来辅助修改/修复的地方都必须支持后台请求功能**（关闭弹窗或面板不中止请求，仅点击「停止」按钮才中止，任务完成后自动弹出检视界面）；同时支持读秒、手动中止（`AbortController` + `stopGenerationById`）、报错详情查看，以及将修改前原数据存入 `recordAiCall` 的 `recoveryPayload` 供「API 管理 → 额度与记录」还原；预设导出必须经过脱敏检查弹窗，导入预设/世界书需做重复检测。
   - **按钮排版与模块化折叠**：同一操作栏内按钮保持同尺寸（列表行统一 `.td-btn.sm` / `.td-btn.sm.icon-only`），双/四按钮并排优先使用 `.td-dual-btn-row`；设置与存储管理面板按功能使用 `.td-storage-module` 默认折叠展示并在折叠头展示状态摘要。
   - **下拉选择框样式统一**：所有 `<select>` 下拉框统一使用 `.td-select` 类（基准样式对齐正则管理下的预设选择器：`height: 30px; min-height: 30px; max-height: 30px; font-size: 12px; font-weight: 600; border-radius: 9px;`；纵向表单默认 `width: 100%; flex: 0 0 auto;`，横向栏内按 `flex: 1 1 0; width: auto;` 伸缩），禁止在组件内写死 `34px / 36px` 或 `13px` 行内样式破坏一致性。
   - **图标与固定按钮**：统一使用 `ICONS` 线性 SVG；横向滚动筛选栏右侧的管理按钮统一使用 `.td-chip-bar-wrap` + `.td-bar-fixed-btn`，并通过 `data-scroll-bar` 保留横向滚动位置；长标题支持点击展示全文（`show-full-title`）。
   - **统一命名与视图共识**：世界书绑定统一称「主世界书 / 附加世界书 / 聊天世界书」；收藏夹、笔记、角色卡分类统一称「标签」（复选框多选，复用 `renderTagCheckboxesHtml` / `renderTagManagerPopupHtml`）；收藏夹内容统一称「收藏词句 / 收藏全文」（简称「词句 / 全文」）；「使用中」预设、User 人设、角色卡自动置顶；世界书触发策略统一用 LED 指示灯。
   - **全屏预览与移动端兼容**：`.td-modal.td-preview-fullscreen` 必须设置 `isolation: isolate`；全屏内浮动操作条必须使用 `position: absolute` + `transform: translateZ(0)`（禁止在 `overflow: hidden` / `backdrop-filter` 容器内使用 `position: fixed`）；阅读/编辑切换及高亮/批注更新优先通过 `postMessage` 原地更新，避免重建 `iframe` 回顶。
   - **三层存储与快照统一入口**：轻量配置与元数据索引存酒馆全局变量（`TavernDeck` / `SCHEMA_VERSION = 3`）；大载荷（完整快照、收藏夹、笔记、按天警告/错误日志、`localStorage` 回收站）存酒馆后端文件；临时草稿存 `localStorage`。所有类型快照（预设/世界书/聊天/收藏夹/笔记）统一归入「快照中心」管理，各模块顶部「快照」按钮统一打开 `quickSnapshot` 快捷新建弹窗。
   - **性能与日志去重**：搜索框统一 120ms~150ms 防抖；详情草稿 600ms 防抖写盘；避免 `logWarn` / `logError` 与 `notify` 并用导致重复日志。
   - **跨模块跳转必带返回**：从任一模块跳转打开另一模块的弹窗时（如全局搜索 → 预设/世界书/正则、角色卡 → 世界书），须透传 `returnModal`（可选 `returnPreviewCtx` 与 `returnLabel`）并保存源列表滚动位置；目标模块的「返回」按钮优先恢复 `returnModal`（若目标有未保存修改仍须经过 `confirmDiscardDirtyModal`）。

7. **增量补丁输出格式规范（严格校验语法与可复制性）**
   - **修改已有文件**：使用指令 `FILE:`（后接路径），配合成对的 `<<<<<<< SEARCH`、`=======`、`>>>>>>> REPLACE` 块；严禁对不存在的文件使用 `FILE:`。
   - **顶部追加内容（推荐用于 `CHANGELOG.md`）**：使用指令 `PREPEND:`（后接路径），正文以 `<<<<<<< CONTENT` 起始、以 `>>>>>>> END` 结束；增量工具会自动跳过 Markdown 一级标题 `# ...` 后插入到最新条目之前，无需打包全文。
   - **新建文件**：必须使用指令 `CREATE:`（后接路径），正文以 `<<<<<<< CONTENT` 起始、以 `>>>>>>> END` 结束（不可写成 `>>>>>>> CONTENT` 或省略标记）。
   - **整文件重写 / 删除**：分别使用指令 `REWRITE:` / `DELETE:`，避免使用空 `SEARCH` 块代替新建或删除。
   - **一键复制与按体量智能分块**：输出的所有增量补丁均必须包裹在标准 Markdown 围栏代码块（三个反引号包裹；若补丁正文包含三个反引号，外层改用四个反引号包裹）中以支持一键复制。中小型改动（总补丁 ≤ 300 行）合并在单个代码块内输出；较长改动（总补丁 > 300 行或跨多个模块）按业务层拆分为 2~3 个逻辑代码块，**禁止拆出只有十几行的小碎块**（每块尽量保持 ≥ 80~100 行，减少复制粘贴次数）。

8. **版本号与变更日志管理规则（SemVer 十进制进位 + 工具自动递增）**
   - **十进制进位规则**：遵循 `MAJOR.MINOR.PATCH` 十进制进位。`PATCH + 1`（例如 `1.2.5` → `1.2.6`）；**末尾达到 `10` 时向前进 1**（例如 `2.1.9` → `2.2.0`、`1.9.9` → `2.0.0`）。
   - **点菜模式默认由增量工具自动递增**：增量工具已内置 `autoBumpProjectVersion`（提交时自动同步 `manifest.json` 与 `src/utils.js` 的版本号）。因此日常小改动**不要为了改版本号而点菜或修改 `manifest.json` / `src/utils.js`**；仅在用户明确指定目标版本号（如跨模块升级 `MINOR`/`MAJOR`）时才双端手改。
   - **精简变更说明**：若改动了扩展源码，直接通过 `PREPEND: CHANGELOG.md` 在顶部追加一条简明说明（`- **vx.y.z** (YYYY-MM-DD)` + 1~3 条核心要点；若未读取当前版本号，可先写 `- **本次提交** (YYYY-MM-DD)` 或按已知最新版本号 +1 填写）；严禁将冗长历史日志堆积进 `AI_GUIDE.md`。

9. **按需“点菜”协作协议（防盲写、少拉扯）**
   - **首轮回复格式固定为两部分**：
     1. **【需要的文件】**：放进一个纯文本代码块内，**每行一个精确相对路径**（方便开发者直接复制粘贴到增量工具「按清单勾选」）；
     2. **【需求确认 / 备注】**：若需求存在模糊边界或交互选择，在同一轮顺便列出，随文件包一并确认。
   - **禁止盲写，允许补点**：若读完第一批文件后发现仍缺少依赖文件或类型声明，**先停下来只点缺少的那 1~2 个文件**，严禁凭记忆猜测 `SEARCH` 块、CSS 类名、工具函数或宿主 API 签名。
   - **超大文件预警**：单文件超过 850~900 行（如 `src/ui-favorites.js`、`src/ui-characters.js`）时，若需新增较大功能，优先提议先按子域拆分再开发。

---

## 二、 完整模块索引表

### 1. 入口、样式与底层工具层

| 文件路径 | 约行数 | 职责定位 | 关键导出 | 负责的 `modal` / `previewCtx` / `data-action` |
| :--- | :--- | :--- | :--- | :--- |
| `manifest.json` | ~10 | 酒馆扩展清单元数据 | — | — |
| `CHANGELOG.md` | ~20 | 版本号与精简变更记录 | — | 随每次版本递增同步追加 |
| `index.js` | ~117 | 扩展启动入口、绑定 SillyTavern 事件并定时同步目录 | `bootstrap`（内部） | 监听 `PRESET_CHANGED` / `WORLDINFO_UPDATED` / `mag_variable_update_ended` 等事件 |
| `style.css` | ~1080 | 全部组件样式与 5 套面板主题、6 套通知主题变量 | — | `#tavern-deck-root` 及 `.td-*` 样式体系 |
| `src/utils.js` | ~405 | 全局常量、日志工具、ST/TH 桥接、Toast 渲染器、LCS 行/词 Diff、世界书克隆与关键词解析 | `APP_NAME`, `hasTH`, `callTH`, `getST`, `notify`, `showToastElement`, `computeLineDiff`, `computeSideLineDiffs`, `cloneWorldbookEntry`, `formatKeysInput`, `parseKeysInput` | — |
| `src/dev-tools.js` | ~200 | 劫持 `console` 与全局错误捕获、记录近期操作步骤与堆栈、维护 200 条内存日志缓冲与持久化钩子 | `initDevErrorCapture`, `setDevUiContext`, `setDevLogPersistHandler`, `recordOpStep`, `getDevLogs`, `clearDevLogs`, `formatLogsReport`, `formatDayLogsReport`, `formatSingleLogReport` | — |
| `src/storage-backend.js` | ~435 | TauriTavern/TavernHelper 后端文件读写、快照载荷与收藏夹/笔记 JSON 文件存储、RegExp 序列化、按天警告/错误日志持久化队列 | `configureStorageBackend`, `serializeRegExpDeep`, `reviveRegExpDeep`, `getSnapshotPayload`, `setSnapshotPayload`, `deleteSnapshotPayload`, `enqueueBackendLogPersist`, `flushBackendLogQueue`, `getBackendLogDayDetail`, `deleteBackendLogDay`, `clearAllBackendLogDays`, `readBackendJsonFile`, `writeBackendJsonFile`, `deleteBackendJsonFile` | — |
| `src/storage-diag.js` | ~435 | `localStorage` 归属/安全分类诊断、内容预览与回收站后悔机制（支持后端同步） | `configureStorageDiag`, `getLocalStorageEntriesDiagnostics`, `getLocalStorageItemPreview`, `loadLsTrashFromBackendIfNeeded`, `getLsTrashBatches`, `getLsTrashTotalCount`, `restoreLsTrashItem`, `restoreLsTrashBatch`, `deleteLsTrashBatch`, `clearLsTrash`, `deleteLocalStorageKey`, `cleanSafeLocalStorageKeys` | — |
| `src/store.js` | ~635 | 运行时 `state`、全局变量存取、方案/分组与多源绑定 CRUD、工具箱分区布局与拖拽调序、缝合草稿持久化、存储诊断汇总（并 re-export 后端与诊断接口保持兼容） | `state`, `loadStore`, `saveStore`, `DEFAULT_TOOLS_LAYOUT`, `normalizeToolsLayout`, `performToolDrop`, `getActiveScheme`, `getSchemeSources`, `setPresetBindingsForPreset`, `removeSchemeSource`, `syncSchemeSourcesFromBindings`, `performDrop`, `saveMergeDraft`, `getStorageDiagnostics`, `cleanAutoBackupSnapshots`, `deleteAiInstructionTemplate`, `deleteQuickTemplate` | — |
| `src/native-ui.js` | ~395 | 折叠酒馆原生预设设定区、打开对话自动滚底、收到新回复滚动到开头、顶部导航栏图标注入、接管酒馆原生 `toastr` 通知 | `syncNativePresetCollapse`, `syncTopBarButton`, `getTopBarPositionOptions`, `syncNativeToastHook`, `scheduleChatScrollToBottom`, `onTavernChatChanged`, `onTavernMessageReceived`, `onTavernCharacterMessageRendered`, `onTavernGenerationEnded`, `onTavernGenerationStarted`, `cleanupNativeUiHooks` | `#td-st-preset-collapse-bar`, `#tavern-deck-top-bar-btn` |

### 2. 核心业务逻辑层（纯数据与宿主 API 交互）

| 文件路径 | 约行数 | 职责定位 | 关键导出 | 负责范围 |
| :--- | :--- | :--- | :--- | :--- |
| `src/catalog.js` | ~525 | 刷新预设/世界书/脚本/正则目录索引、方案多源条目解析、队列化应用开关变更、单选/多选/记忆开关/子组互斥联动 | `refreshAllCatalogs`, `refreshWorldbookCatalog`, `resolveGroupItemStatus`, `applyItemMutations`, `toggleEntryInGroup`, `toggleMultiGroupAll`, `saveEditedEntry` | 目录状态同步与持久化写回 |
| `src/snapshot.js` | ~675 | 预设、世界书与聊天记录（含历史对话）快照捕获、自动备份裁剪、详尽差异计算（开关/正文/参数/增删/楼层）、全量与局部恢复、导出标准 JSON/`.jsonl` | `captureCurrentSnapshotData`, `captureWorldbookSnapshotData`, `captureChatSnapshotData`, `captureHistoryChatSnapshotData`, `createAutoBackupSnapshot`, `computeSnapshotDiff`, `computeDetailedSnapshotDiff`, `applySnapshot`, `applySelectiveSnapshot`, `exportSingleSnapshotAsStandardJson` | 快照核心逻辑 |
| `src/preset-manager.js` | ~515 | 预设列表摘要、未保存变更比对、读写/新建/重命名/删除/安全脱敏导出、主列表与未添加池移动、默认参数字段定义 | `PRESET_SYSTEM_IDS`, `PRESET_SETTING_FIELDS`, `hasUnsavedPresetChanges`, `getPresetSummaryList`, `getPresetDetail`, `savePresetDetail`, `getRawPresetForExport`, `sanitizePresetForExport`, `exportPresetFile`, `movePromptsBatchBeforeIndex`, `insertFromUnusedAt` | 预设底层管理 |
| `src/preset-merge.js` | ~395 | 预设变更明细生成、双栏对比缝合会话构建、迁移与保存（兼容 re-export `hasUnsavedPresetChanges`） | `saveInUseToPreset`, `describePresetChanges`, `buildDualPresetSession`, `computePresetGlobalDiff`, `executePresetMigration`, `saveDualPresetSide`, `hydratePresetMergeDraft` | 预设对比与缝合算法 |
| `src/worldbook-manager.js` | ~290 | 世界书全局/角色/聊天绑定管理、CRUD、导入导出、条目排序与一键禁止递归 | `WB_POSITION_OPTIONS`, `isInActiveChat`, `getWorldbookBindingsSnapshot`, `toggleGlobalWorldbook`, `bindChatWorldbookSafe`, `renameWorldbookSafe`, `disableAllRecursionInEntries` | 世界书底层管理 |
| `src/worldbook-merge.js` | ~385 | 世界书双栏对比缝合会话构建（UID/名称/策略/递归/时效比对）、变更明细生成、迁移与保存 | `describeWorldbookChanges`, `buildDualWorldbookSession`, `computeWbGlobalDiff`, `executeWbMigration`, `saveDualWbSide`, `hydrateWbMergeDraft` | 世界书对比与缝合算法 |
| `src/ai-preset-edit.js` | ~630 | 拉取模型列表、执行 AI 预设/世界书/MVU/人设/正则编辑与短别名生成及停止控制 | `fetchModelsForApiTarget`, `stopAiGenerationRequest`, `runAiPresetEdit`, `runAiWorldbookEdit`, `runAiMvuUpdate`, `runAiPersonaEdit`, `runAiRegexEdit`, `runAiGenerateAliases` | AI 接口调度 |
| `src/merge-ui.js` | ~656 | 左右对照逐行高亮手动缝合弹窗、属性差异对比栏、草稿自动防抖暂存与恢复 | `initPresetMergeCustomCtx`, `initWbMergeCustomCtx`, `renderPresetMergeCustomModal`, `renderWbMergeCustomModal`, `handleMergeUiClick`, `handleMergeUiInput`, `flushActiveMergeDraft` | `previewCtx.type`: `mergeCustom`, `wbMergeCustom`<br>`data-action`: `merge-*`, `wbm-fill-text`, `wbm-save-merge-custom`, `toggle-merge-sync-scroll`, `toggle-merge-content-only` |
| `src/edit-draft.js` | ~260 | 内容编辑防丢失草稿（单条目正文草稿与预设/世界书详情未保存草稿持久化、恢复与清理） | `makeEntryDraftKey`, `getEntryEditDraft`, `clearEntryEditDraft`, `saveDetailEditDraft`, `getDetailEditDraftsByKind`, `clearDetailEditDraft`, `renderEntryDraftBannerHtml`, `scheduleActiveEditDraftSave`, `flushActiveEditDraft`, `clearActiveEditDraftOnCancel`, `restoreEntryDraftToDom` | `data-action`: `edit-draft-restore`, `edit-draft-discard` |

### 3. UI 基础设施与业务子模块层

| 文件路径 | 约行数 | 职责定位 | 关键导出 | 负责的 `modal` / `previewCtx` / `data-action` |
| :--- | :--- | :--- | :--- | :--- |
| `src/ui-snippets.js` | ~210 | 常用酒馆宏/标签快捷插入与自定义模板管理（默认折叠，持久化于全局扩展字段） | `renderQuickInsertHtml`, `handleQuickInsertClick` | `data-action`: `qi-tab`, `qi-insert`, `qi-toggle-add`, `qi-fill-from-editor`, `qi-save-tpl`, `qi-del-tpl` |
| `src/ui-editor-search.js` | ~285 | 预设、世界书、人设及分组条目正文的下方搜索高亮与替换栏（单条/全部替换） | `renderSearchableTextareaHtml`, `setEditorSearchQuery`, `syncEditorSearchHighlights`, `bindEditorSearchEvents`, `handleEditorSearchClick`, `handleEditorSearchInput`, `handleEditorSearchKeydown` | `data-action`: `es-prev`, `es-next`, `es-case`, `es-toggle-replace`, `es-replace-one`, `es-replace-all`, `es-clear` |
| `src/ui-preset-vars.js` | ~585 | 预设条目变量初始化检测（基准条目初始化判定、未引用变量展示、手动忽略与分类查看、一键初始化与跳转） | `presetVarsUiModule`, `analyzePresetVariables` | `previewCtx.type`: `pmVarCheck`<br>`data-action`: `pm-open-var-check`, `pv-set-tab`, `pv-set-filter`, `pv-clear-search`, `pv-toggle-ignore-*`, `pv-clear-ignored`, `pv-reg-*`, `pv-copy-*`, `pv-edit-entry`, `pv-jump-*` |
| `src/ui-common.js` | ~295 | 公共 `ICONS`、主题/颜色常量、`editHistory`（撤销/重做栈）、`uiCtx` 上下文桥接、通用确认/输入弹窗、按钮 `withBtnLoading` 与脏检查协调器 | `ICONS`, `THEME_OPTIONS`, `ORB_STYLE_OPTIONS`, `editHistory`, `uiCtx`, `setUiContext`, `openConfirm`, `openPrompt`, `withBtnLoading`, `confirmDiscardDirtyModal`, `readPreviewSnapshot`, `applyPreviewSnapshot`, `pushEditSnapshot` | — |
| `src/ui-help.js` | ~175 | 全局 `?` 功能帮助字典与独立帮助弹窗渲染层 | `helpUiModule`, `renderHelpModal` | `state.helpTopic` · `data-action`: `open-help`, `close-help` |
| `src/ui-drag.js` | ~360 | 视口与面板尺寸/位置计算、悬浮球贴边休眠与拖拽、面板移动/缩放、列表与工具箱模块拖拽排序/嵌套、分组 Sticky 吸顶监听 | `getViewportRect`, `repositionUI`, `syncOverlayBounds`, `wakeOrb`, `scheduleOrbIdle`, `applyOrbVisualState`, `updateStickyGroupHeaders`, `bindDragListeners`, `unbindDragListeners` | `.td-orb`, `.td-panel`, `.td-drag-grip`, `.td-resize-handle` |
| `src/ui-views.js` | ~115 | 通用确认窗渲染、`renderModal` / `renderPreviewModal` 注册表外壳、主面板单条目通用预览编辑壳 | `renderConfirmModal`, `renderModal`, `renderPreviewModal`, `syncPreviewStatusUi`, `updatePickerList`, `updateSnapshotList` | `previewKey`（主面板单条预览/编辑） |
| `src/ui-groups.js` | ~630 | 主分组/条目树渲染（列表/矩阵/分段三布局、分隔条、色标、备注、复合虚拟开关、动态规则与锁定防误关、父组聚合计数）、方案与预设绑定、分组表单、条目选择器、短别名管理 | `groupsUiModule`, `renderGroupHtml`, `renderGroupItemsListHtml`, `getGroupItemsLayoutClass`, `groupMatchesGlobalFilter`, `getPickerSections`, `updatePickerList` | `modal.type`: `schemeForm`, `bindings`, `groupForm`, `picker`<br>`selectPopup.type`: `entryAliasManager`<br>`data-action`: `toggle-group-menu`, `clear-group-search`, `toggle-item-drawer`, `toggle-combo`, `toggle-lock-entry`, `set-modal-kind`, `set-modal-layout`, `set-modal-color`, `edit-entry-alias`, `alias-*`, `*-scheme`, `*-bindings`, `unbind-scheme-source`, `*-group`, `toggle-collapse`, `toggle-multi-group`, `open-picker`, `toggle-entry`, `remove-entry`, `preview-entry`, `save-preview-edit`, `copy-preview`, `toggle-picker-*`, `set-picker-*`, `toggle-pick`, `picker-*`, `save-picker` |
| `src/ui-group-tools.js` | ~830 | 主面板快捷条与场景胶囊条（右侧固定设置按钮）、快捷场景录制与角色/聊天自动绑定、复合虚拟开关、批量锁定、一键智能建组（含 AI 规划兼生成短别名、手动管理分隔规则）、失联诊断与同名重绑、跨方案复制移动、组内排序及导入导出 | `groupToolsUiModule`, `renderQuickBarHtml`, `renderScenesBarHtml`, `hasAnyExpandedGroup` | `selectPopup.type`: `groupSceneManager`, `groupComboManager`, `groupLockManager`, `groupSmartBuild`, `groupDividerRules`, `groupIssueCenter`, `groupCrossScheme`, `groupItemMoveCopy`, `groupSortMenu`, `groupIoModal`<br>`data-action`: `gt-*` |
| `src/ui-snapshots.js` | ~590 | 快照中心列表与创建、快捷新建弹窗、重命名/备注、快照置顶/导出、双版本对比、详尽差异树与局部勾选恢复 | `snapshotsUiModule`, `updateSnapshotList` | `modal.type`: `snapshots`, `snapshotRename`<br>`selectPopup.type`: `quickSnapshot`<br>`snapshotDetailCtx`（差异预览层）<br>`data-action`: `open-snapshots`, `toggle-snap-*`, `set-snap-*`, `set-snapshot-filter`, `create-snapshot`, `undo-last-restore`, `pin-snapshot`, `export-snapshot`, `compare-snapshot-*`, `cancel-snap-compare`, `view-snapshot`, `snap-diff-select`, `apply-selective-snapshot`, `save-snap-as-new`, `apply-snapshot*`, `overwrite-snapshot`, `rename-snapshot`, `submit-snap-rename`, `delete-snapshot`, `qsnap-*` |
| `src/ui-merge-dialogs.js` | ~385 | 双栏对比缝合的辅助弹窗：批量/单条序号迁移（同预设或跨预设）、条目编辑（带撤销重做）、条目 Diff 与全局 Diff 报告 | `mergeDialogsUiModule` | `selectPopup.type`: `mergeMigrate`<br>`previewCtx.type`: `mergeEntryEdit`, `mergeEntryDiff`, `mergeGlobalDiff`<br>`data-action`: `mig-*`, `confirm-merge-migrate`, `merge-save-entry-edit`, `merge-diff-*`, `gdiff-*` |
| `src/ui-merge-panel.js` | ~510 | 预设与世界书对比缝合（来源+基座选择页、上下双栏独立编辑工作区、撤销重做、草稿恢复与保存） | `mergePanelUiModule`, `updateDualMergeBody`, `updatePresetMergeBody`, `updateWbMergeBody` | `modal.type`: `presetMergeSelect`, `presetMerge`, `wbMergeSelect`, `wbMerge`<br>`previewCtx.type`: `mergeCustom`, `wbMergeCustom`（转发至 `merge-ui.js`）<br>`data-action`: `open-preset-merge`, `open-wb-merge`, `dual-*`, `resume-*`, `discard-*`, `swap-*`, `start-*` |
| `src/ui-presets.js` | ~470 | 预设管理列表与安全导出检查、预设详情（提示词/未添加/生成参数）、条目编辑 | `presetsUiModule` | `modal.type`: `presetManager`, `presetDetail`<br>`selectPopup.type`: `presetExport`<br>`previewCtx.type`: `pmContentEdit`, `pmPromptEdit`<br>`data-action`: `open-preset-manager`, `pm-*`, `pm-exp-*` |
| `src/ui-regex-test.js` | ~300 | 正则完整属性表单共享构建、正则实时测试（含宏替换与修剪）及安全沙箱渲染预览 | `regexTestUiModule`, `buildRegexAttrFieldsHtml`, `readRegexAttrFields`, `formatRegexAttrTags`, `runRegexTest`, `openRegexTestPreview` | `previewCtx.type`: `pmRegexTest`<br>`data-action`: `rtest-*`, `preview-test-regex` |
| `src/ui-regex-manager.js` | ~520 | 统一正则管理（全局/预设/角色卡正则）、实时测试与渲染预览、增删改排序复制、AI 批量编辑正则（含 `state.regexAiJobs` 后台任务，仅点「停止生成」才中止） | `regexManagerUiModule` | `modal.type`: `regexManager`<br>`previewCtx.type`: `rmRegexContentEdit`, `rmRegexEdit`, `regexAiEdit`<br>`data-action`: `open-regex-manager`, `rm-*` |
| `src/ui-worldbooks.js` | ~380 | 世界书管理列表（全局/角色/聊天绑定）、世界书条目详情、批量移动与禁用递归、条目正文与完整属性编辑 | `worldbooksUiModule` | `modal.type`: `worldbookManager`, `worldbookDetail`<br>`previewCtx.type`: `wbContentEdit`, `wbEntryEdit`<br>`data-action`: `open-worldbook-manager`, `wbm-*`, `wbd-*`, `wb-save-*` |
| `src/character-manager.js` | ~470 | 角色卡数据聚合与扩展统计、收藏/标签双端同步写入（V1/V2 + `tagMap`）、主/附加世界书绑定、读取历史对话消息、删除历史对话并同步原生 UI、导入/切换同步原生世界书列表、批量操作、PNG/JSON 导入导出 | `collectCharacters`, `getAllTagsSummary`, `getCharWorldbookBindings`, `rebindCharWorldbooksSafe`, `mergeCharAttributes`, `setCharacterFav`, `saveCharacterTags`, `syncCharacterMetaLocal`, `syncNativeWorldInfoUi`, `loadCharacterChatMessages`, `deleteCharacterChat`, `batchToggleFav`, `batchUpdateTags`, `batchBindWorldbook`, `importCharacterFile`, `exportCharactersBundle` | 角色卡底层管理 |
| `src/ui-character-chats.js` | ~185 | 角色卡历史对话预览子模块（搜索筛选、切换对话、创建聊天快照、跳转快照中心与删除对话） | `renderCharChatsPreview`, `openCharacterChatsPreview`, `handleCharChatsClick`, `handleCharChatsInput` | `previewCtx.type`: `charChats`<br>`data-action`: `char-switch-chat`, `char-snap-chat`, `char-del-chat`, `char-open-chat-snapshots` |
| `src/ui-characters.js` | ~760 | 角色卡管理（列表/立绘网格双视图、三种世界书快捷绑定、高清头像预览与更换、筛选排序、批量操作、标签管理、导入新建、基础/设定/开场白(含全屏、撤销重做、高亮查找替换与批量替换)/高级四栏编辑与脏检查；历史对话已拆至 `ui-character-chats.js`） | `charactersUiModule` | `modal.type`: `characterManager`<br>`previewCtx.type`: `charDetail`, `charChats`<br>`selectPopup.type`: `charAvatarPreview`, `charCreate`, `charTagManager`, `charBatchTags`, `charBatchWb`, `charWbBind`, `charFmBatchReplace`<br>`data-action`: `open-character-manager`, `char-*` |
| `src/ui-personas.js` | ~500 | User 人设管理（使用中置顶/切换/新建/复制/删除/角色卡与聊天绑定）、分离式内容与属性编辑、独立人设参考模板与跨源参考 AI 生成/编辑人设 | `personasUiModule` | `modal.type`: `personaManager`<br>`previewCtx.type`: `personaContentEdit`, `personaAttrEdit`, `personaAiEdit`<br>`data-action`: `open-persona-manager`, `per-*` |
| `src/ui-ai-ref.js` | ~260 | AI 编辑跨预设/跨世界书参考条目读取、缓存、筛选与预览处理 | `buildPresetRefItemsList`, `buildWorldbookRefItemsList`, `resolveAllSelectedReferenceItems`, `renderReferencePickerHtml`, `handleAiRefClick`, `handleAiRefChange` | `data-action`: `ai-ref-*`, `ai-toggle-ref*`, `ai-preview-ref-item` |
| `src/api-manager.js` | ~420 | 插件自有 API 配置管理、独立后端密钥文件/临时会话存储、可选 PBKDF2+AES-GCM 主密码加密（支持刷新保持解锁、关闭标签页/浏览器失效）、统一日志/报错脱敏及 OpenAI 兼容请求转发 | `CUSTOM_API_PREFIX`, `maskApiKey`, `redactSecrets`, `getCustomApiList`, `getCustomApiById`, `isApiSecretsLocked`, `ensureApiSecretsLoaded`, `saveCustomApiItem`, `deleteCustomApiItem`, `fetchCustomApiModels`, `sendCustomApiRequest` | 密钥文件 `taverndeck_api_secrets.json` |
| `src/ai-usage-store.js` | ~260 | 插件专属 AI 调用账本、每日次数/Token 软额度守护与完整结果回收站（后端文件全量保留，支持自主筛选删除） | `estimateTokens`, `getAiQuotaConfig`, `saveAiQuotaConfig`, `getTodayQuotaStats`, `getAiQuotaWarningText`, `ensureAiHistoryLoaded`, `getAiHistoryListSync`, `recordAiCall`, `deleteAiHistoryItem`, `clearAiHistoryErrors`, `clearAllAiHistory` | 历史文件 `taverndeck_ai_history.json` |
| `src/ui-api-manager.js` | ~520 | 插件自有 API 管理弹窗（API 配置 / 额度与记录双标签）、新增/编辑与模型拉取、主密码解锁与安全设置弹窗、AI 调用记录筛选/删除与一键恢复到检视弹窗 | `apiManagerUiModule` | `modal.type`: `apiManager`<br>`selectPopup.type`: `apiEditForm`, `apiUnlock`, `apiSecurity`, `apiRecDetail`<br>`data-action`: `open-api-manager`, `api-*` |
| `src/api-monitor-utils.js` | ~150 | API 监控纯计算工具（渠道健康度统计、连续失败计数、精简排查摘要、实时指标文案与未闭合标签轻检测） | `computeMonitorHealthStats`, `countConsecutiveFailures`, `formatBriefRecordReport`, `formatLiveMetricsText`, `detectUnclosedTagsInText` | — |
| `src/api-auto-retry.js` | ~195 | 主对话自动重试状态机（配置读取、错误分类、假200/429 原因文案、`Retry-After`/抖动退避、生成类型恢复与倒计时控制） | `initAutoRetryHooks`, `getAutoRetryConfig`, `getAutoRetryCount`, `getLastManualStopAt`, `markManualStop`, `cancelAutoRetry`, `classifyRetryKind`, `formatAutoRetryReason`, `stopMainChatForTimeoutRetry`, `retryMainChatRequest`, `executeAutoRetryNow`, `scheduleAutoRetry`, `onAutoRetryGenStarted` | — |
| `src/ui-api-monitor.js` | ~690 | 运行中 API 请求实时监控（HTTP/断网/JSON/SSE 流式内报错与假200/风控截断识别 + 思考中/首响/停滞巡检 + 状态呼吸环/角标 + 后台标题提醒 + 20条历史健康度）与悬浮球说话气泡通知（含续写/去配置/看额度/修标签/精简摘要；自动重试已拆至 `api-auto-retry.js`） | `apiMonitorUiModule`, `initApiMonitor`, `destroyApiMonitor`, `positionOrbBubble`, `syncOrbStatusRing`, `isApiMonitorBubbleOpen`, `triggerTestApiBubble`, `notifyBgAiJobBubble`, `registerTagRepairTrigger`, `flushPendingMonitorBubble`, `onApiMonitorGenStarted`, `onApiMonitorGenEnded` | `selectPopup.type`: `apiMonitorDetail`<br>`data-action`: `apimon-*` |
| `src/sound-notify.js` | ~395 | 酒馆正文成功/失败提示音（低通滤波柔和版 6 成功 + 5 失败音、多自定义音频与内置音共存自由切换、双端适配 ST/TT） | `playChatSound`, `unlockAudioContextOnce`, `getChatSoundConfig`, `renderAssistSoundSectionHtml`, `handleSoundAssistClick`, `handleSoundAssistInput`, `handleSoundAssistChange` | `data-action`: `sound-*`（由 `ui-assist.js` 转发） |
| `src/ui-qr-helper.js` | ~520 | 辅助中心 QR 快捷回复助手与美化（发送按钮左侧 8 套图标可选「更多」防失焦弹窗、独立开关 6 套 QR 美化主题 + 单行横滑、三态分配常驻/更多/隐藏、支持嵌入已收纳悬浮球区块） | `initQrHelper`, `destroyQrHelper`, `syncQrHelperDom`, `registerQrOrbDockBridge`, `QR_MORE_ICONS`, `QR_BAR_THEMES`, `renderAssistQrSectionHtml`, `handleQrAssistClick`, `handleQrAssistInput` | `#td-qr-more-btn`, `#td-qr-overflow-popup` · `data-action`: `qr-*`（由 `ui-assist.js` 转发） |
| `src/ui-orb-dock.js` | ~560 | 辅助中心其他插件悬浮球收纳（方案 C：并入 QR「更多」弹窗 / 独立发送栏按钮 / 仅收纳隐藏；自动扫描 + 手动点击屏幕拾取；排除 TavernDeck 自身；支持触发、临时显现、改名、放回与全部放回） | `initOrbDock`, `destroyOrbDock`, `syncOrbDockDom`, `getOrbDockConfig`, `getDockedOrbsForQrMore`, `fireDockedOrb`, `toggleTempShowDockedOrb`, `releaseDockedOrb`, `renderAssistOrbDockSectionHtml`, `handleOrbDockAssistClick`, `handleOrbDockAssistChange` | `#td-orb-dock-btn`, `#td-orb-dock-popup`, `#td-orb-pick-hud`, `#td-orb-pick-highlight` · `data-action`: `od-*`（由 `ui-assist.js` 转发） |
| `src/ui-assist.js` | ~470 | 工具箱「辅助中心」弹窗（原生辅助、通知优化、API 监控与自动重试、正文标签修复、成功/失败提示音、QR 收纳助手及悬浮球收纳入口） | `assistUiModule`, `initBrowserFullscreenGuard`, `destroyBrowserFullscreenGuard` | `modal.type`: `assistCenter`<br>`data-action`: `open-assist-center`, `assist-*`, `sound-*`, `qr-*`, `od-*`, `toggle-native-preset-collapse`, `toggle-browser-fs-*`, `toggle-td-silent-toast`, `toggle-td-compact-toast`, `toggle-native-toast-compact`, `toggle-toast-error-sticky`, `apply-toast-rules`, `reset-toast-rules`, `change-toast-dedupe`, `preview-error-toast`, `toggle-api-monitor-*` |
| `src/ui-tag-repair.js` | ~420 | 正文标签修复（勾选并持久化当前预设正则/角色卡正则/预设条目规则，调用低价/共享模型仅补全最新 AI 楼层标签并支持 Diff 检视微调后写回刷新） | `tagRepairUiModule`, `getTagRepairConfig`, `collectTagRepairRuleCandidates`, `renderAssistTagRepairSectionHtml`, `openTagRepairSetup`, `triggerQuickTagRepairLatestAi` | `previewCtx.type`: `tagRepair`<br>`data-action`: `tr-*` |
| `src/ui-companion.js` | ~680 | 工具箱「陪伴助手」独立弹窗与悬浮球陪伴系统（状态卡+分 Tab 配置：人设与台词/互动与节奏/模型与连接、本地/AI 双模式、可压缩长期记忆与固定卡片、免打扰与主动搭话、对话窗口） | `companionUiModule`, `COMPANION_PERSONAS`, `getCompanionConfig`, `openCompanionChat`, `initCompanion`, `destroyCompanion`, `positionCompanionBubble`, `triggerCompanionOrbInteraction`, `notifyCompanionEvent` | `modal.type`: `companionCenter`<br>`previewCtx.type`: `companionChat`<br>`selectPopup.type`: `companionMemory`, `companionLines`<br>`data-action`: `open-companion-center`, `comp-*` |
| `src/ui-diagnostics.js` | ~220 | 插件深度健康自检（宿主接口、存储配额、后端文件可读性实测、快照完整性、方案引用、API 与额度、近期错误日志及一键修复） | `diagnosticsUiModule` | `previewCtx.type`: `healthCheck`<br>`data-action`: `open-health-check`, `hc-*` |
| `src/ui-global-search.js` | ~200 | 跨预设/世界书/正则全局只读搜索与直达定位编辑 | `globalSearchUiModule` | `modal.type`: `globalSearch`<br>`data-action`: `open-global-search`, `gs-*` |
| `src/ui-ai-assistant.js` | ~770 | 共享可折叠 API/模型配置框（支持「跟随酒馆当前连接」与插件 API 切换）、AI 批量编辑预设与世界书的勾选与指令持久化、请求读秒/手动停止/后台返回弹出、报错详情查看复制、Diff 检视、说明指导查看、分离式内容/属性弹窗编辑（撤销/重做）与写回 | `aiAssistantUiModule`, `createAiEditPreviewCtx`, `persistAiEditDraft`, `flushAiEditDraft`, `renderCollapsibleAiApiBoxHtml`, `saveSharedAiApiFieldsFromPreview`, `syncAiPreviewDraftInputs` | `previewCtx.type`: `pmAiEdit`, `wbAiEdit`<br>`selectPopup.type`: `aiResultContentEdit`, `aiResultAttrEdit`, `aiNotes`, `aiErrorDetail`<br>`data-action`: `ai-*` |
| `src/ui-mvu.js` | ~585 | MVU 楼层变量查看器（全部/加精重点关注）、楼层步进回溯、单变量类型编辑、JSON 编辑、命令补全预演及 AI 推算更新 | `mvuUiModule` | `modal.type`: `mvuViewer`<br>`previewCtx.type`: `mvuValEdit`, `mvuJsonEdit`, `mvuCmdEdit`, `mvuAiUpdate`<br>`data-action`: `open-mvu-viewer`, `mvu-*` |
| `src/fav-render.js` | ~600 | 收藏夹渲染与导出底层（高亮/批注归一化、HTML 净化、MVU 快照/宏/补丁、隔离 iframe 桥接与 jQuery/MVU 垫片、合并楼层解析、正文提取规则 CRUD、故事档案导出） | `HL_COLORS`, `HL_COLOR_MAP`, `getPreviewFontSize`, `getNormalizedHighlights`, `getNormalizedAnnotations`, `getCurrentChatMeta`, `extractCleanBody`, `hasExtraBlocks`, `captureFloorMvuSnapshot`, `captureRenderedCache`, `parseMergedFavSegments`, `buildPreviewSrcdoc`, `buildPlainTextPreviewSrcdoc`, `makeDefaultBodyRuleName`, `getFavBodyExtractConfig`, `saveFavBodyExtractConfig`, `extractBodyWithRules`, `exportFavoritesArchive` | 收藏夹渲染与导出底层 |
| `src/ui-favorites.js` | ~760 | 独立收藏夹（后端文件持久化、折叠楼层定位、固定管理按钮、文件夹/标签独立弹窗与批量删除、快速编辑、批量删除、顶部互跳笔记、划线浮条、5 色高亮交互与字号手势） | `favoritesUiModule`, `initSelectionQuickBar`, `destroySelectionQuickBar` | `modal.type`: `favorites`<br>`selectPopup.type`: `favNavList`, `favBatchTags`, `favAnnoEdit`, `favAnnoManager`, `favBodyRuleEdit`, `favBodyRuleManager`, `favMoveFolder`, `favQuickEdit`, `favTagManager`, `favFolderManager`, `favExport`, `favPickPreview`<br>`previewCtx.type`: `favDetail`, `favManualAdd`, `favPickMessages`<br>`data-action`: `open-favorites`, `fav-*` |
| `src/ui-notes.js` | ~670 | 独立聊天笔记（后端文件持久化、串行写入队列 `appendNoteFromExternal`、笔记本导出、顶部即写即存、固定管理按钮、文件夹/标签独立弹窗与批量删除、标题/备注、列表快速编辑、批量删除、顶部互跳收藏夹、原位编辑、内容全屏、字号与手势） | `notesUiModule`, `appendNoteFromExternal` | `modal.type`: `notes`<br>`selectPopup.type`: `noteBatchTags`, `noteMoveFolder`, `noteQuickEdit`, `noteTagManager`, `noteFolderManager`, `noteExport`<br>`previewCtx.type`: `noteDetail`<br>`data-action`: `open-notes`, `note-*` |
| `src/ui-settings.js` | ~565 | 控制台设置页、全类型二级选择弹窗（主题/颜色/顶部栏位置/移动目标/AI条目预览/确认分类详情）、悬浮球图片裁剪器 | `settingsUiModule`, `renderSelectPopup` | `modal.type`: `settings`<br>`selectPopup.type`: `confirmOptDetail`, `theme`, `orbStyle`, `groupTextColor`, `entryTextColor`, `topBarPosition`, `tdToastTheme`, `nativeToastTheme`, `nativeToastPosition`, `movePromptTarget`, `moveWbTarget`, `moveRegexTarget`, `aiItemPreview`（另由 `ui-ai-assistant` 接管 `aiResultContentEdit`/`aiResultAttrEdit`）<br>`previewCtx.type`: `orbCrop`<br>`data-action`: `open-settings`, `open-select-popup`, `close-select-popup`, `select-popup-*`, `move-by-number`, `trigger-orb-upload`, `clear-orb-image`, `orb-crop-*`, `toggle-*`, `apply-panel-*`, `preview-*-toast`, `reset-layout`, `clear-all-data` |
| `src/ui-tools.js` | ~630 | 存储空间占用诊断、`storageItemManager` 子弹窗管理、`localStorage` 分类清理与按天后端日志查看清理、运行日志面板（步骤/堆栈展开、过滤/单条或批量复制/导出）、配置导入导出中心 | `toolsUiModule` | `modal.type`: `storageManager`, `logs`, `ioCenter`<br>`previewCtx.type`: `backendLogDay`, `localStorageManager`<br>`selectPopup.type`: `storageItemManager`, `lsValuePreview`<br>`data-action`: `open-storage-manager`, `storage-*`, `open-logs`, `logs-*`, `open-io-center`, `toggle-io-*`, `export-*`, `trigger-io-file`, `parse-io-text`, `set-io-imp-mode`, `confirm-io-import` |
| `src/ui-app.js` | ~465 | UI 根容器挂载/卸载、扩展菜单与设置面板注入、主面板 Header/分区工具箱抽屉壳渲染、`renderPreservingFocus`、全局事件与 `UI_MODULES` 注册表总控分发 | `mountUI`, `cleanupDOM`, `renderOrb`, `renderMain`, `renderMainBodyOnly`, `setPanelOpen`, `syncTopBarUI`, `syncExtensionButton`, `mountExtensionSettingsPanel`, `applyThemeAttributes`, `syncEntryStatesUI` | `UI_MODULES` 总控注册表；顶层基础动作：`close-panel`, `toggle-tools-drawer`, `toggle-control-bar`, `toggle-fullscreen`, `refresh`, `close-modal`, `close-preview`, `preview-undo`, `preview-redo`, `confirm-*`, `show-full-title` |

---

## 三、 高频契约速查表（免点基础文件）

1. **`ICONS` 键名列表（导出自 `src/ui-common.js`）**
   `deck`, `sliders`, `toolbox`, `code`, `gitMerge`, `swap`, `more`, `plus`, `folderPlus`, `link`, `camera`, `check`, `settings`, `refresh`, `close`, `eye`, `edit`, `trash`, `chevron`, `copy`, `undo`, `redo`, `download`, `upload`, `layers`, `maximize`, `minimize`, `grip`, `gripDots`, `save`, `database`, `help`, `move`, `play`, `pin`, `eyeOff`, `sparkles`, `replace`, `ban`, `arrowRightLeft`, `list`, `fileText`, `minusCircle`, `user`, `idCard`, `messageSquare`, `bookmark`, `note`

2. **`confirmOptions` 风险分类键名（`src/store.js` / `confirmBySetting`）**
   - 默认开启：`deleteData`（删除数据）、`clearAndTrash`（清空集合/回收站）、`discardDraft`（丢弃草稿/关闭未保存）、`saveAndApply`（保存/覆盖/恢复）
   - 默认关闭：`unbindAndRemove`（解绑/移除关联）、`clearCacheAndLogs`（清空日志/缓存/忽略）、`clearAiInputs`（清空 AI 输入与勾选）

3. **`state.store.settings` 常用字段**
   - 外观与通知：`theme`, `orbStyle`, `orbImage`, `orbImageFit`, `groupTextColor`, `entryTextColor`, `tdToastTheme`, `tdSilentToast`, `tdCompactToast`, `tdToastInfoSec`, `tdToastWarnSec`, `tdToastErrorSec`, `tdToastMaxCount`, `tdToastErrorSticky`, `tdToastDedupe`, `takeoverNativeToast`, `nativeToastTheme`, `nativeToastPosition`, `nativeCompactToast`, `nativeToastInfoSec`, `nativeToastWarnSec`, `nativeToastErrorSec`, `nativeToastMaxCount`, `nativeToastErrorSticky`, `nativeToastDedupe`
   - 原生辅助：`collapseNativePresetSettings`, `renderNativeOnToggle`, `autoScrollToBottomOnChatOpen`, `autoScrollToNewMessageTop`, `enableSelectionQuickBar`, `previewFontSize`
   - 入口与布局：`showOrb`, `enableExtButton`, `enableTopBarButton`, `topBarPosition`, `enablePanelDrag`, `enableDragSort`, `showControlBar`, `showToolsDrawer`, `toolsLayout`, `unlockOrbSliders`, `orbSize`, `orbOpacity`, `orbPosition`, `panelPosition`, `panelSize`, `fullscreen`
   - 收纳与高级：`collapseGroupActions`, `collapsedGroupItems`, `collapseEntryActions`, `collapsedEntryItems`, `aiEditConfig`, `captureHostLogs`, `confirmOptions`

4. **`state.store.extensions` 已用字段**
   `mvuStarred`, `aiEditDrafts`, `aiInstructionTemplates`, `quickTemplates`, `ignoredPresetVars`, `backendLogDays`, `backendHostLogDays`, `backendLogRemindAckAt`, `favoritesMeta`, `notesMeta`, `personaTemplates`, `ignoredLocalStorageKeys`, `lsTrashMeta`, `customApis`, `apiSecretsMeta`, `apiSecurity`

5. **`style.css` 分区锚点（搜索 `/* === SECTION:` 快速定位）**
   - `主题变量与基础根容器` · `悬浮球与主面板布局` · `控制抽屉与工具箱` · `按钮与通用控件` · `主面板分组与条目` · `弹窗层与表单` · `差异高亮与属性对比` · `管理列表卡片与日志` · `通知系统 (Toast)` · `MVU 查看器` · `快照中心与差异勾选` · `存储空间管理` · `双栏对比缝合` · `快捷插入与正文搜索高亮` · `AI 编辑与变量检测` · `收藏夹、笔记与全屏阅读` · `角色卡管理` · `角色卡详情编辑与标签复选`

---

## 四、 按需点菜排查与联动清单（新对话快速定位）

1. **想改某个弹窗样式或交互**：先查模块索引表 `modal.type` / `previewCtx.type` 列，直接定位到唯一的 `src/ui-*.js`（例如 MVU 查 `src/ui-mvu.js`，存储管理查 `src/ui-tools.js`）。
2. **常见场景 → 联动必点文件清单**：
   - **新增 UI 模块**：`src/ui-app.js`（注册 `UI_MODULES` / `#td-tools-drawer`）、`src/dev-tools.js`（补 `OWN_FILES`）、`AI_GUIDE.md`（更新索引）。
   - **新增/改二次确认分类**：`src/store.js`（`DEFAULT_CONFIRM_OPTIONS`）、`src/ui-settings.js`（`CONFIRM_OPT_META` 与开关行）。
   - **改预设/世界书/角色卡核心逻辑**：UI 文件 + 对应的 `src/preset-manager.js` / `src/preset-merge.js` / `src/worldbook-manager.js` / `src/worldbook-merge.js` / `src/character-manager.js`。
   - **改存储或诊断逻辑**：`src/storage-backend.js` / `src/storage-diag.js` / `src/store.js` + `src/ui-tools.js`。
   - **改弹窗/组件样式**：按需点 `style.css`（无需每次改逻辑都带 `style.css`）。
   - **调用不确定的酒馆 / TavernHelper / TauriTavern 新接口**：再按需点 `@types.txt` 或 `types.d.ts`（平时切勿默认打包）。
3. **遇到状态未刷新或数据未持久化**：业务逻辑优先查 `src/store.js`、`src/catalog.js` 或对应的 `*-manager.js`，UI 同步优先查 `src/ui-common.js`（`uiCtx`）与 `index.js` 事件监听。
4. **更新日志与版本号**：日常改动无需点 `manifest.json` 和 `src/utils.js`（交给增量工具自动递增），如需记录变更直接用 `PREPEND: CHANGELOG.md` 即可。
