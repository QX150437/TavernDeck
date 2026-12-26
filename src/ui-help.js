import { escapeHtml } from './utils.js';
import { state } from './store.js';
import { ICONS, uiCtx } from './ui-common.js';

export const HELP_TOPICS = {
  main: {
    title: '主控制台使用说明',
    sections: [
      {
        heading: '分组与开关模式',
        items: [
          '多选分组：组内条目可自由独立开关，组头开关支持一键全开/全关。',
          '记忆总开关：关闭分组时自动记住当前已开启的条目，再次开启时按记忆恢复。',
          '单选分组 / 子组互斥：组内或同级子分组间互斥，开启一项时自动关闭其余项。',
        ],
      },
      {
        heading: '快捷操作与工具箱',
        items: [
          '右上角依次为：工具箱（预设/世界书/正则/API/缝合/快照/日志/MVU/存储）、方案与预设切换栏、全屏、设置、帮助与收起。',
          { text: '任意弹窗或双栏标题若被截断，直接点击标题文字即可查看完整名称。', highlight: true, tag: '技巧' },
          { text: '开启「设置 → 拖拽排序与嵌套」后，不仅可拖动分组和条目，工具箱内的分区按钮也支持跨区拖拽排序。', highlight: true, tag: '易忽略' },
        ],
      },
    ],
  },
  bindings: {
    title: '预设方案绑定与来源说明',
    sections: [
      {
        heading: '绑定与来源机制',
        items: [
          '方案的源仅在点击 🔗 绑定按钮绑定时指定：勾选方案即把当前预设加入该方案的来源列表，取消勾选则解除当前预设对应的源。',
          '一个方案可以绑定多个来源预设，切换至任一已绑定来源预设时均可共用并控制该方案内的对应条目。',
          '若当前预设未绑定任何方案，控制台默认列出全局方案池中的全部方案（但已绑定其他源的方案不可控未绑定的预设）。',
        ],
      },
    ],
  },
  groupForm: {
    title: '分组模式与联动说明',
    sections: [
      {
        heading: '模式区别',
        items: [
          '多选分组：适用于可叠加的功能开关，可选开启「记忆总开关」以保留关闭前的启用组合。',
          '单选分组：适用于文风、破限、视角等互斥切换，点选任一项会自动关闭组内其余项。',
          '子分组互斥（套件单选）：开启任一子分组内条目时，自动关闭同级其他子分组下的所有条目。',
        ],
      },
    ],
  },
  picker: {
    title: '条目选择器说明',
    sections: [
      {
        heading: '数据源与批量选择',
        items: [
          '支持从当前预设、已加载世界书、酒馆脚本与正则条目中跨类型混编进同一分组。',
          '点击「单选点选」可切换为「范围选择」模式：依次点击起点与终点条目即可批量勾选或取消区间。',
        ],
      },
    ],
  },
  presetManager: {
    title: '预设管理说明',
    sections: [
      {
        heading: '实时预设与已保存预设',
        items: [
          '酒馆中的临时开关或编辑会立即作用于「实时预设 (in_use)」，若与已保存文件不同会标出「有未保存修改」。',
          '点击「保存实时修改」可将当前临时改动写回原预设文件；也可通过「另存实时预设」保存为新副本。',
        ],
      },
    ],
  },
  presetDetail: {
    title: '预设编辑说明',
    sections: [
      {
        heading: '列表结构与操作',
        items: [
          '「提示词」为发给 AI 的主列表；「未添加」为下拉池，可通过移动图标插入到主列表指定位置。',
          { text: '点击任意条目右侧的移动图标打开移动弹窗后，可在弹窗顶部点击「批量移动」勾选多条一次性调序；新增或复制条目后会自动滚动并高亮定位到新条目。', highlight: true, tag: '易忽略' },
          '预设正则已统一迁移至工具箱「正则管理」集中管理；顶部支持序号跳转、「变量检测」及「AI 编辑」。',
          '所有修改先暂存在当前编辑页中，确认无误后点击右下角「保存预设」才会持久化写入。',
        ],
      },
    ],
  },
  pmPromptEdit: {
    title: '预设条目属性说明',
    sections: [
      {
        heading: '位置与身份',
        items: [
          '相对位置 (Relative)：按提示词主列表从上到下的先后顺序拼接发送。',
          '聊天深度 (In-Chat @D)：按设定的 Depth（0 为最新消息之后）与 Order 插入聊天记录中。',
          '系统内置占位符（如角色描述、聊天记录）通常无需填写正文，保持内容留空即可。',
        ],
      },
    ],
  },
  pmDiffCompare: {
    title: '自由正文 Diff 比对说明',
    sections: [
      {
        heading: '多条目自由比对',
        items: [
          '可从「提示词主列表」与「未添加池」中任意勾选 2 个及以上条目，仅针对条目提示词正文进行逐行 Diff 比对。',
          '选中 3 个及以上条目时，支持切换基准条目以 1 对多对照全部条目，或切换为「任意两条互比」。',
        ],
      },
    ],
  },
  pmVarCheck: {
    title: '变量初始化检测说明',
    sections: [
      {
        heading: '为什么需要变量初始化',
        items: [
          '酒馆预设中推荐在顶部统一使用 {{setvar::变量名::}} / {{setvar::变量名::默认值}} 或 {{setglobalvar::...}} 初始化变量，避免首次读取或条件判断时输出异常文本。',
        ],
      },
      {
        heading: '检测项含义',
        items: [
          '赋值未初始化 / 仅引用未初始化：预设中使用了该变量（如 addvar/incvar/getvar）但缺少对应的 setvar/setglobalvar 初始化宏。',
          '初始化未生效：初始化宏存在于已关闭条目或未添加池中，主列表已启用条目引用时将不会生效。',
          '顺序靠后：主列表已启用条目首次使用该变量的位置排在首次初始化之前，建议调整条目顺序或将初始化条目移至顶部。',
        ],
      },
      {
        heading: '基准判定、忽略与一键初始化',
        items: [
          '系统默认以初始化项最多的条目（即顶部「写入」选中的条目）作为初始化基准：未出现在该基准条目中的变量，即使在其他条目中出现 setvar 赋值也会被判定为未初始化。',
          '点击「一键初始化」会将缺失的初始化宏插入目标条目正文开头，完成后自动打开该条目并高亮展示新增内容。',
          '对无需处理的特殊变量或条目可点击「忽略」，忽略后不计入需处理/未引用与一键操作；随时可切到「已忽略」分类查看并取消忽略。',
        ],
      },
    ],
  },
  regexManager: {
    title: '统一正则管理说明',
    sections: [
      {
        heading: '作用域与操作',
        items: [
          '支持集中管理「全局正则」「预设正则（实时或任意已保存预设）」与「当前角色卡正则」，所有改动即时生效。',
          { text: '点击移动图标后可在弹窗顶部点击「批量移动」一次性调整多条正则顺序；新增或复制后自动定位并高亮新条目。', highlight: true, tag: '易忽略' },
          { text: '实时测试面板支持分别填入「AI 最新楼」或「User 最新楼」；「匹配」标签下的渲染预览仅渲染命中替换后的部分，忽略未匹配正文。', highlight: true, tag: '技巧' },
        ],
      },
    ],
  },
  characterManager: {
    title: '角色卡管理说明',
    sections: [
      {
        heading: '视图、筛选与标签管理',
        items: [
          '支持在「卡片列表」与「立绘书架网格」双视图间切换，点击角色立绘可预览高清大图。',
          '支持按收藏、无标签筛选，并按最近对话/收藏/开场白/设定量排序；点击「管理标签」可重命名或批量删除标签。',
          { text: '从角色卡列表或角色卡编辑页点击世界书跳转到世界书管理后，点击右上角「返回」会自动回到原界面并保留列表滚动位置与编辑草稿。', highlight: true, tag: '易忽略' },
        ],
      },
      {
        heading: '批量操作与导入编辑',
        items: [
          '开启「批量」可多选角色卡执行收藏、增删标签、绑定主世界书、打包导出 JSON 与批量删除。',
          '「新建/导入」支持空白新建与导入本地 .png / .json 角色卡（含导入 Loading 与服务端错误校验）。',
          { text: '「编辑 → 开场白」支持单条全屏编辑、撤销/重做、高亮查找替换以及跨开场白批量替换。', highlight: true, tag: '技巧' },
        ],
      },
    ],
  },
  personaManager: {
    title: 'User 人设管理说明',
    sections: [
      {
        heading: '人设编辑与绑定',
        items: [
          '支持查看、新建、切换、复制与删除 User 人设，并编辑名称、头衔、注入位置、深度、关联世界书与人设描述。',
          '支持将人设绑定到「当前角色卡」（connections）或「当前聊天」（chatMetadata.persona），也可随时解绑。',
        ],
      },
    ],
  },
  personaAiEdit: {
    title: 'AI 编辑 / 生成 User 人设说明',
    sections: [
      {
        heading: '独立人设参考模板',
        items: [
          '内置常用人设结构模板，支持一键选用、新增、删除与临时微调，AI 将严格按所选模板格式生成人设描述。',
          '可按需勾选是否附带「当前人设内容」及「当前角色卡背景」，生成后可在检视页对比并选择覆盖保存或另存为新人设。',
        ],
      },
    ],
  },
  worldbookManager: {
    title: '世界书管理说明',
    sections: [
      {
        heading: '四种绑定作用域',
        items: [
          '全局启用：对所有角色卡与聊天生效。',
          '角色主书 / 角色附加：仅在打开当前角色卡时生效，主书唯一，附加可多选。',
          '绑定聊天：仅对当前打开的聊天记录生效（需先进入角色卡聊天）。',
        ],
      },
    ],
  },
  worldbookDetail: {
    title: '世界书条目说明',
    sections: [
      {
        heading: '触发策略与工具栏',
        items: [
          '蓝灯 (常驻)：只要启用即注入；绿灯 (关键词)：需在扫描文本中匹配主要/次要关键词才激活；向量化：按语义相似度激活。',
          { text: '点击任意条目移动图标后，可在弹窗顶部点击「批量移动」勾选多条一次性调序；新增或复制条目后会自动清空筛选并高亮定位到新条目。', highlight: true, tag: '易忽略' },
          '「禁递归」可一键将所有条目设为禁止被递归及禁止递归其他条目；顶部支持序号跳转、批量替换与「AI 编辑」。',
        ],
      },
    ],
  },
  wbEntryEdit: {
    title: '世界书完整属性说明',
    sections: [
      {
        heading: '关键词、位置与时效',
        items: [
          '关键词支持逗号或换行分隔，支持 /正则/i 写法；次要关键词可设定「任一/全部/不含」逻辑。',
          '黏性 (Sticky)：激活后持续生效 N 楼；冷却 (Cooldown)：激活后 N 楼内不再触发；延迟 (Delay)：至少达到 N 楼后才允许触发。',
        ],
      },
    ],
  },
  aiEdit: {
    title: 'AI 智能编辑说明',
    sections: [
      {
        heading: 'API 连接与安全',
        items: [
          '支持在「跟随酒馆当前连接」与工具箱「API 管理」保存的插件自有 API 之间切换；插件 API 密钥独立存储、默认脱敏并支持可选主密码加密。',
          { text: '使用「插件自有 API」时通过独立请求并发运行，不会占用或阻塞酒馆前台正文的正常对话发送。', highlight: true, tag: '技巧' },
        ],
      },
      {
        heading: '参考条目、全部清空与检视编辑',
        items: [
          '「参考条目」支持跨预设、世界书、人设与正则选择，并提供「外部参考信息」粘贴区（仅作上下文参考，不会被修改）。',
          { text: '顶部「全部清空」可一键清空参考条目、外部粘贴内容、指令与待编辑勾选（API/模型/破甲预设设置会被保留）。', highlight: true, tag: '易忽略' },
          '写回后先进入当前编辑器草稿，确认满意后点击主界面「保存」按钮即可持久化。',
        ],
      },
    ],
  },
  snapshots: {
    title: '快照中心说明',
    sections: [
      {
        heading: '快照类型与存储',
        items: [
          '开关状态快照：体积极小，仅记录各条目的启用状态。',
          '完整快照：额外保存全部正文、关键词、预设正则与生成参数（优先存放在酒馆后端 users/files/，跨设备可用且不占浏览器 5MB 配额）。',
          '聊天快照：完整保存当前聊天的全部消息楼层、Swipe 候选页、隐藏状态与 MVU 变量，支持导出为酒馆标准 .jsonl 文件。',
        ],
      },
      {
        heading: '备份、对比与局部恢复',
        items: [
          '恢复或覆盖前会自动生成备份快照（未置顶自动备份最多保留 10 条），支持一键撤回上次恢复。',
          '点击「对比」可选定两条快照互查差异；预设/世界书点击「差异/局部」可单独勾选部分条目或参数进行局部恢复。',
        ],
      },
    ],
  },
  snapshotDetail: {
    title: '快照差异与局部恢复说明',
    sections: [
      {
        heading: '局部还原与另存',
        items: [
          '可按「开关 / 参数 / 正文 / 增删」分类筛选并勾选需要还原的差异项，点击「恢复所选差异」即可精准回滚局部改动。',
          '完整快照还支持直接「另存为新预设/世界书」，避免覆盖现有版本。',
        ],
      },
    ],
  },
  mergeSelect: {
    title: '对比缝合选择说明',
    sections: [
      {
        heading: '双向自由工作区',
        items: [
          '选定 A 与 B 两个版本后将进入上下双栏自由编辑区，A 侧与 B 侧均可独立编辑、互迁条目、执行 Diff 对比并单独保存或另存。',
        ],
      },
    ],
  },
  dualMerge: {
    title: '双栏对比缝合说明',
    sections: [
      {
        heading: '核心工具栏',
        items: [
          '1对1缝合：依次点击 A 侧与 B 侧的任意条目，即可打开双向 Diff 与手动逐行高亮缝合窗口。',
          '同屏滚动：按相同滚动增量联动 A/B 两侧列表，方便对照浏览。',
          '全局 Diff：扫描两侧全部差异并在列表条目上标出「差异 / 仅 A / 仅 B」标记。',
          '迁移与参数同步：支持单条或批量同侧调序/跨侧迁移；预设缝合可在「保存」菜单勾选同步生成参数；关闭未保存修改支持暂存草稿。',
        ],
      },
    ],
  },
  mergeCustom: {
    title: '手动逐行高亮缝合说明',
    sections: [
      {
        heading: '三窗格对照编辑',
        items: [
          '上方左右窗格实时以红/绿底色高亮逐行及词级差异，支持打开「同步滚动」或「只缝合内容」（隐藏属性对比以专注正文）。',
          '属性对比栏支持一键全用或单项采用 A/B 侧属性；下方结果框支持撤销/重做及常用宏快速插入。',
        ],
      },
    ],
  },
  mergeEntryDiff: {
    title: '双向 Diff 比对说明',
    sections: [
      {
        heading: '比对与覆盖',
        items: [
          '顶部下拉框可随时切换 A/B 侧要比对的任意条目，下方展示属性差异表与正文逐行 Diff。',
          '可点击「用 A 覆盖 B」或「用 B 覆盖 A」快速同步，或点击「手动高亮缝合」进入三窗格精细合并。',
        ],
      },
    ],
  },
  mergeGlobalDiff: {
    title: '全局 Diff 报告说明',
    sections: [
      {
        heading: '差异分类',
        items: [
          '自动按 ID / UID / 名称匹配两侧条目，归类为「差异」「仅 A」「仅 B」「一致」，支持直接点进单条 Diff 或迁移到对侧。',
        ],
      },
    ],
  },
  favorites: {
    title: '收藏夹（收藏词句 / 收藏全文）说明',
    sections: [
      {
        heading: '存储、快照、批量与阅读模式',
        items: [
          '收藏夹独立保存于酒馆后端文件（taverndeck_favorites.json），支持独立「快照」备份与恢复（恢复前自动备份），批量模式下支持「批量标签」与批量删除。',
          { text: '「渲染预览 / 正文 / 原文」三个标签页均完整支持 5 色高亮、划线批注、存为词句或笔记及定位闪烁；全屏底部按钮可循环切换三种视图。', highlight: true, tag: '易忽略' },
          { text: '「正文」页支持保存多组标签提取规则，默认「自动匹配」（按规则管理列表顺序命中首个适用规则），上方快速栏新增后默认不改变自动匹配状态。', highlight: true, tag: '技巧' },
          '定位支持自动展开折叠的历史楼层；点击高亮可快速复制，点击批注可编辑内容。',
        ],
      },
    ],
  },
  notes: {
    title: '聊天笔记说明',
    sections: [
      {
        heading: '存储、快照、记录与批量标签',
        items: [
          '聊天笔记（含文件夹与标签）独立保存于酒馆后端文件（taverndeck_notes.json），支持独立「快照」备份与恢复（恢复前自动备份），批量模式下支持「批量标签」与批量删除。',
          '顶部文本框直接输入后按 Ctrl+Enter 或点「记下」保存；支持多选标签、管理标签（新增/重命名/删除）及导出笔记本（Markdown / TXT）。',
          '预览支持内容全屏、A-/A+ 调节字号、桌面端 ←/→ 方向键及移动端左右滑切换上/下一条。',
        ],
      },
    ],
  },
  mvuViewer: {
    title: 'MVU 楼层变量说明',
    sections: [
      {
        heading: '楼层回溯与加精关注',
        items: [
          '默认读取最新楼层（若最新楼层尚无数据会自动回溯至最近变量楼层），也可手动步进或输入楼层号查看历史快照。',
          '点击变量右侧星标 ☆ 可加精重点关注，各聊天的加精列表相互独立，也支持从同角色卡其他聊天导入。',
          '支持单变量按类型修改、整段 JSON 编辑、MVU 命令补全预演与 AI 推算更新，写回后自动刷新对应楼层渲染。',
        ],
      },
    ],
  },
  mvuCmdEdit: {
    title: 'MVU 命令补全说明',
    sections: [
      {
        heading: '解析与预演',
        items: [
          '打开时会自动尝试提取最新消息中被截断或已输出的 <UpdateVariable> 命令片段。',
          '支持 _.set / _.add / _.insert / _.delete / _.move 命令，点击「解析预览变更」可先查看 stat_data Diff 再写回楼层。',
        ],
      },
    ],
  },
  mvuAiUpdate: {
    title: 'AI 更新/补全 MVU 说明',
    sections: [
      {
        heading: '上下文与安全预演',
        items: [
          '自动携带当前变量状态、近期剧情楼层、截断命令片段以及匹配到的世界书变量规则（可手动微调）。',
          'AI 返回命令后先进入检视页预演变更对比，可手动微调命令并重新解析，确认无误后再写回目标楼层。',
        ],
      },
    ],
  },
  storageManager: {
    title: '存储空间管理说明',
    sections: [
      {
        heading: '三层存储架构',
        items: [
          '1. 酒馆全局变量：存放方案配置、外观设置、快照轻量索引与 MVU 加精记录，会随备份导出同步。',
          '2. 酒馆后端文件 (users/files/)：存放完整快照载荷、收藏夹、聊天笔记、按天日志存档以及插件 API 密钥（taverndeck_api_secrets.json，重置与加密请在工具箱「API 管理 → 安全设置」操作）。',
          '3. 浏览器 localStorage：仅存对比缝合草稿与旧版本地遗留快照（若存在旧版快照可点击「迁至后端」释放本地配额）。',
        ],
      },
    ],
  },
  localStorageManager: {
    title: '浏览器本地存储 (localStorage) 说明',
    sections: [
      {
        heading: '归属与安全分类',
        items: [
          '浏览器 localStorage 总配额约 5MB，由当前站点下的酒馆与全部扩展共用。',
          '归属分类：自动识别并划分为「酒馆核心」「酒馆助手」「本插件」「其他扩展」「缓存/临时」，并对未知键值尝试解析内部 JSON 结构辅助辨别。',
          '建议可清理：包含本插件缝合草稿、界面面板坐标/折叠状态以及各类缓存/历史/日志，清除后通常会自动重建。',
          '谨慎清理：包含酒馆账号/主题配置、酒馆助手及第三方扩展的设置数据，清除后可能导致对应设置恢复默认。',
        ],
      },
      {
        heading: '忽略、迁移与回收站后悔机制',
        items: [
          '对已知需要保留的项目可点击「忽略」（或使用「批量忽略」），被忽略项会隐藏到「已忽略」分类中，且「一键清理建议项」会自动跳过它们。',
          '误删或误清理的项目会自动进入「回收站」（支持同步至酒馆后端），可随时按批次或单条一键恢复。',
          '若列表中存在「TavernDeck 旧版快照载荷」，建议优先点击「迁至后端」将其转存到酒馆服务端文件以释放浏览器配额。',
        ],
      },
    ],
  },
  settings: {
    title: '控制台设置说明',
    sections: [
      {
        heading: '核心功能说明',
        items: [
          '酒馆原生辅助：支持折叠原生预设设定区、打开对话自动跳到底部、收到新回复自动滚动到新消息开头，以及接管美化酒馆原生通知。',
          '通知系统：可分别设置 TD 插件通知主题（支持「静默通知」仅弹警告/报错）以及是否接管美化酒馆原生通知（ST 徽标）。',
          '入口保底：悬浮球、顶部栏与魔法棒扩展菜单三者至少需保留一项开启；扩展设置面板内也保留了随时打开总控台的兜底按钮。',
          { text: '开启「轻量模式」后，点击悬浮球会弹出跟随移动的极简开关浮窗（仅保留分组与条目开关及短别名管理），点击浮窗右上角图标或顶部栏/魔法棒按钮可随时进入完整版。', highlight: true, tag: '易忽略' },
          '按钮收纳与拖拽：可自定义分组/条目右侧按钮的收纳方式；开启「拖拽排序」后可拖动调序与跨组嵌套。',
        ],
      },
    ],
  },
  logs: {
    title: '运行日志说明',
    sections: [
      {
        heading: '排障与导出',
        items: [
          '运行日志界面展示本次会话缓冲的最近 200 条信息、警告与错误日志，点击「清空」仅清空当前界面显示。',
          '所有警告与错误日志会自动按天持久化保存到酒馆后端文件中（不自动导入此处），可在「存储空间管理」按天查看与删除。',
        ],
      },
    ],
  },
  ioCenter: {
    title: '导入与导出中心说明',
    sections: [
      {
        heading: '全量与局部备份',
        items: [
          '支持一键导出全量数据，或按方案、快照、外观设置精细勾选局部导出。',
          '导入时可选择「合并导入」（保留现有方案并追加）或「覆盖导入」（替换所选分类旧数据）。',
        ],
      },
    ],
  },
  globalSearch: {
    title: '全局搜索说明',
    sections: [
      {
        heading: '搜索范围与模式',
        items: [
          '默认仅搜索当前加载的预设、世界书及正则（全局 / 当前角色卡 / 当前预设）。',
          '勾选「全部预设」或「全部世界书」后，才会全量扫描其余未加载的预设或世界书（异步加载时显示 Loading 提示）。',
          '开启「正则模式」后支持按正则表达式检索，命中关键词会在标题与片段中高亮展示。',
        ],
      },
      {
        heading: '跳转与返回',
        items: [
          '点击结果行的「定位编辑」可直达对应的预设条目、世界书条目或正则管理并自动滚动定位。',
          { text: '跳转后点击目标弹窗的「返回」按钮，可一键回到全局搜索并保留原有搜索结果与滚动位置。', highlight: true, tag: '技巧' },
        ],
      },
    ],
  },
  apiManager: {
    title: '插件 API 管理说明',
    sections: [
      {
        heading: 'API 配置与密钥安全',
        items: [
          '此处仅管理插件自身保存的 OpenAI 兼容 API，不会读取或修改酒馆前台连接；设为默认后可供 AI 编辑与陪伴助手独立并发调用。',
          '密钥支持「独立后端文件」与「仅本次会话记住」两种存储方式；在「安全设置」中可启用可选主密码（PBKDF2 + AES-GCM）加密，运行日志与报错会自动脱敏。',
        ],
      },
      {
        heading: '渠道额度与结果回收站',
        items: [
          '额度按渠道独立设置（每日次数 / Token 软上限，0 为不限），「额度与记录」会汇总统计本插件、酒馆正文及其他脚本/扩展的今日用量，超额时弹窗提醒。',
          { text: '预设、世界书与正则 AI 编辑成功返回的检视结果会自动留存在回收站中；即使之前不小心关闭丢弃，也可在记录中点击「恢复检视」找回。', highlight: true, tag: '易忽略' },
          '记录支持按类型筛选、分页加载、单条/批量删除、仅清失败记录及清空全部。',
        ],
      },
    ],
  },
  entryPreview: {
    title: '条目预览与编辑说明',
    sections: [
      {
        heading: '快速编辑与持久化',
        items: [
          '顶部工具栏支持正文编辑撤销/重做与一键复制；预设与世界书条目正文框内置「常用符号与模板」及底部关键词高亮搜索。',
          '点击「保存更改」将直接写入并持久化到对应的预设、世界书、脚本或正则中。',
        ],
      },
    ],
  },
};

export function renderHelpModal() {
  const layer = uiCtx.getHelpLayer ? uiCtx.getHelpLayer() : null;
  if (!layer) return;
  const key = state.helpTopic;
  if (!key || !state.panelOpen) {
    layer.classList.remove('is-open');
    layer.innerHTML = '';
    return;
  }

  const topic = HELP_TOPICS[key] || HELP_TOPICS.main;
  const secsHtml = (topic.sections || []).map((sec) => `
    <div class='td-help-sec'>
      <div class='td-help-sec-title'>${escapeHtml(sec.heading)}</div>
      <ul class='td-help-list'>
        ${(sec.items || []).map((it) => {
          if (it && typeof it === 'object') {
            const tagHtml = it.tag ? `<span class='td-help-tip-tag'>${escapeHtml(it.tag)}</span>` : '';
            return `<li class='${it.highlight ? 'td-help-item-hl' : ''}'>${tagHtml}${escapeHtml(it.text || '')}</li>`;
          }
          return `<li>${escapeHtml(it)}</li>`;
        }).join('')}
      </ul>
    </div>`).join('');

  layer.classList.add('is-open');
  layer.innerHTML = `
    <div class='td-modal td-modal-sm'>
      <div class='td-modal-head'>
        <div class='td-modal-title'>${ICONS.help} ${escapeHtml(topic.title)}</div>
        <div class='td-modal-head-actions'>
          <button type='button' class='td-icon-btn' data-action='close-help' title='关闭'>${ICONS.close}</button>
        </div>
      </div>
      <div class='td-modal-body'>
        ${secsHtml}
      </div>
      <div class='td-modal-foot'>
        <button type='button' class='td-btn primary' data-action='close-help'>知道了</button>
      </div>
    </div>`;
  uiCtx.syncOverlayBounds();
}

export const helpUiModule = {
  handleClick(e, actionEl, action) {
    if (action === 'open-help') {
      e.stopPropagation();
      state.helpTopic = actionEl.getAttribute('data-help-key') || 'main';
      renderHelpModal();
      return true;
    }
    if (action === 'close-help') {
      state.helpTopic = null;
      renderHelpModal();
      return true;
    }
    return false;
  },
};
