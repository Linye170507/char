# 角色档案展柜管理系统

一套原创的 **角色档案展柜管理系统**：基于 Python-Flask + SQLite 构建的本地单机 B/S 应用，采用浅色档案袋 / 档案馆风格界面，用于集中管理你的原创角色档案、人物关系网络与世界观设定资料。

## 功能一览

| 模块 | 说明 |
| --- | --- |
| 浏览 / 编辑双模式 | 浏览模式只读；编辑模式解锁全部写操作，可设密码，切换需二次确认 |
| 角色档案画廊 | 网格 / 列表 / 瀑布流三种视图、拖拽排序、置顶、【今日角色】随机推荐 |
| 筛选与搜索 | 标签（多对多）、分组（多对多）、状态（存活/死亡/失踪/未知）多条件叠加筛选 + 关键词搜索 |
| 角色详情 | 结构化属性键值表（可拖拽排序）、图集（图注、全屏预览、设为封面）、富文本故事、@角色提及跳转、沉浸阅读模式（←/→ 翻页、Esc 退出） |
| 剧透系统 | `[spoiler]` 标记遮挡，点击揭示；全局剧透开关（localStorage 持久化）；打印件强制展开 |
| 人物关系网络 | ECharts 力导向图：节点为封面缩略图 + 状态色环，自定义关系文字、颜色、单向/双向，同一对可多条；删除角色级联删除其关系 |
| 世界观资料库 | 图文条目、富文本、剧透、@角色提及、长文折叠、置顶 |
| 编辑弹窗 | 新建/编辑角色：草稿自动保存（900ms 防抖）、未保存三选一确认、批量操作（标签/分组/状态/置顶/删除） |
| 批量拼接图 | 编辑模式下多选角色 → 自动 2×2 / 3×3 等网格排布，纸质感背景，仅立绘 + 名字，PNG 下载（≤200 名，量大自动缩单元格） |
| 浏览记录 | 自动记录最近访问的档案（按角色去重，最多 30 条） |
| 导出打印 | 每个角色可生成独立「档案设定书」，浏览器打印 / 另存为 PDF；单角色 3:4 分享图（html2canvas） |
| 备份恢复 | zip 一键备份（含全部图片），支持覆盖 / 追加导入，风险二次确认，进度百分比实时显示 |
| 自定义系统名 | 档案集系统名称 / 副标题自定义，同步浏览器标题、导航大标题、PDF 标题、备份文件名、分享图页脚 |

## 目录结构

```
d:\oc
├── app.py                  # 应用入口（薄壳）：python app.py 启动；兼容历史 import app 引用
├── core.py                 # 基础设施（常量/配置/鉴权装饰器/通用工具）+ 业务服务层；
│                           #   Flask 实例在此创建，路由层只做参数解析与响应封装
├── db.py                   # SQLite 建表结构与连接管理（WAL + busy_timeout 防并发）
├── requirements.txt        # Python 依赖清单
├── data\                   # 运行时自动创建：archive.db 数据库
├── backups\                # 自动备份默认输出目录（可在系统设置中更改）
├── routes\                 # 路由层（Blueprint 按功能域拆分，新域加入 routes/__init__.py 的 MODULES）
│   ├── pages.py            # 页面渲染（全部 HTML 页面与打印页）
│   ├── characters.py       # 角色档案（画廊/详情/状态/标签/分组/图集/克隆）
│   ├── world.py            # 世界观资料库（条目 + 图集）
│   ├── collections.py      # 故事合集与章节（阅读进度/插图）
│   ├── relations.py        # 人物关系网络
│   ├── affections.py       # 单向好感度（记录/分组聚合）
│   ├── misc.py             # 通用能力（今日角色/编辑器草稿/版本快照）
│   └── system.py           # 系统设置/备份导入导出/全局搜索/操作日志/书房聚合
├── static\
│   ├── css\style.css       # 全局样式（档案袋主题、动画、卡片、弹窗等）
│   ├── css\theme.css       # 多主题系统（10 套主题，仅切换色彩 token）
│   ├── uploads\            # 上传图片物理存储（后端自动压缩，长边 ≤1600px）
│   ├── favicon.ico
│   ├── vendor\             # 本地化第三方库（离线可用）
│   │   ├── tailwind.build.css  # Tailwind 静态构建产物（替代 Play CDN：无警告、无 FOUC）
│   │   ├── echarts.min.js
│   │   └── html2canvas.min.js
│   └── js\
│       ├── common.js       # 公共脚本（API 封装、弹窗、富文本、剧透、模式切换）
│       ├── app.js          # 首页画廊（视图/筛选/详情/沉浸阅读）
│       ├── app.edit.js     # 首页编辑功能包（编辑模式首帧急加载，浏览模式点击入口时动态注入）
│       ├── home-tools.js   # 首页独立工具模块（自 app.js 按功能拆分）
│       ├── today.js        # 「今日角色」随机抽取共享模块
│       ├── collections.js  # 故事合集模块（合集列表页 + 合集阅读主页共用）
│       ├── affections.js   # 好感统计页面
│       ├── relations.js    # 人物关系网络图（ECharts 力导向）
│       ├── world.js        # 世界观资料库页面
│       ├── dashboard.js    # 书房总览页
│       ├── recycle.js      # 回收站页面
│       ├── logs.js         # 操作日志页面
│       └── help.js         # 帮助中心（分组折叠目录 + 功能卡片）
└── templates\              # Jinja2 页面模板（与 routes/pages.py 一一对应）
    ├── base.html           # 基础模板（导航、模式开关、剧透开关、弹窗容器）
    ├── index.html          # 首页（角色画廊）
    ├── collections.html / collection_detail.html   # 合集列表 / 合集阅读主页
    ├── affections.html / relations.html / world.html
    ├── dashboard.html / recent.html / logs.html / recycle.html
    ├── settings.html       # 系统设置页（档案集信息、密码、备份恢复）
    ├── help.html           # 帮助中心
    └── print.html / print_collection.html / print_world.html   # 打印页（独立完整 HTML）
```

分层约定：`app.py`（入口薄壳）→ `routes/*.py`（页面渲染 + API 路由）→ `core.py`（业务服务层，路由层经文件头「命名空间引导」按原名引用其设施）→ `db.py`（存储层）。

## 快速启动

1. **安装依赖**（需 Python 3.8+）：

   ```powershell
   cd d:\oc
   pip install -r requirements.txt
   ```

2. **启动服务**：

   ```powershell
   python app.py
   ```

3. **打开浏览器访问**：<http://127.0.0.1:5000>

   首次运行会自动创建 `data\archive.db` 数据库与 `static\uploads` 图片目录，无需额外配置数据库服务。

   分享给他人或长期运行时，用生产模式启动（Waitress 服务器，无调试页与开发服务器警告）：
   `python app.py --serve`。日常开发仍用 `python app.py`（debug 热重载不变）。

## 分发为 exe（可选）

- **重新构建**：`pip install pyinstaller` 后执行 `python -m PyInstaller --noconfirm oc_archive.spec`，
  产物为单文件 `dist\角色档案展柜.exe`（约 32MB，内置 Waitress 生产服务器与全部页面资源）。
- **分发方式**：把这一个 exe 发给对方即可。对方双击运行（强制生产模式），数据（`data\`、
  `static\uploads\`、`backups\`）自动创建在 **exe 所在目录**，数据跟随文件夹走，不会被打进 exe。
- **给对方的提示**：exe 放在任意可写文件夹（如桌面新建文件夹）再运行；端口默认 5000，
  可用环境变量 `PORT` 修改。

## 使用说明

- **切换编辑模式**：点击右上角「浏览模式 / 编辑模式」按钮；若已设置编辑密码，解锁时需要输入密码；切换会弹窗二次确认。
- **书房便签 / 日历备注**：全局可编辑（不受浏览/编辑模式限制），随手记自动保存，≤500 字。
- **删除/隔离数据**：删除 `data\archive.db` 后重新启动即可得到全新空档案库（图片文件仍保留在 `static\uploads`）。
- **备份**：在「系统设置」页点击「一键备份」下载 zip；恢复时选择备份文件，可选择「覆盖导入」（清空现有数据）或「追加导入」（以备份内容为准合并）。
- **打印档案书**：角色详情抽屉中点击「打印」，在新窗口点「打印 / 另存为 PDF」。

## 注意事项

- 前端资源（Tailwind、ECharts 5.5、html2canvas 1.4.1）均已本地化至 `static/vendor/`，**离线可完整使用**，无需联网；后端本身完全本地运行。
- 上传图片由后端（Pillow）自动等比压缩（长边 ≤ 1600px）后仅保存压缩版；仅允许常见图片格式（jpg/png/webp/gif）。
- 数据库连接启用 WAL 日志 + busy_timeout，并对写操作做短重试，防止本地多人同时操作引发的锁冲突。