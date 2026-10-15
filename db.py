# -*- coding: utf-8 -*-
"""
db.py —— 数据库模块
=====================================
职责：
  · 定义 SQLite 全部数据表结构（程序启动自动建库建表，无需额外数据库服务）
  · 管理 Flask 应用上下文内的数据库连接（每请求独立连接，线程安全）
  · 简单防并发：回滚日志（DELETE）+ busy_timeout 写锁等待 + 常用索引

数据库文件：<项目根目录>/data/archive.db（首次运行自动创建）
"""
import json
import os
import sqlite3
import sys

from flask import g

# 打包环境：数据落在 exe 所在目录；源码环境：模块所在目录（历史行为不变）
if getattr(sys, "frozen", False):
    BASE_DIR = os.path.dirname(sys.executable)
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
DB_PATH = os.path.join(BASE_DIR, "data", "archive.db")

# ---------------------------------------------------------------------------
# 建表 SQL：全部使用 IF NOT EXISTS，重复执行安全（幂等）
# 容错规范：除 characters.name 外，所有业务字段均允许为 NULL
# 图片不存 base64，数据库仅保存相对 static/ 的文件路径
# ---------------------------------------------------------------------------
SCHEMA = """
-- 系统设置表：浏览/编辑模式、视图模式、系统名称/副标题、编辑密码、导入进度等
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,           -- 设置项名称
    value TEXT                         -- 设置项内容
);

-- 自定义标签表（性别、籍贯、阵营、结局等，名称唯一）
CREATE TABLE IF NOT EXISTS tags (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL UNIQUE,   -- 标签名称
    color      TEXT DEFAULT '#8b7355', -- 标签展示颜色
    sort_order INTEGER DEFAULT 0,      -- 自定义排序值（0=默认，全部为 0 时按名称排序）
    created_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 故事分组表（主线故事 / 外传 / 平行世界等，可自定义维护）
-- deleted=1 表示已软删除（在回收站中，可恢复），关联的角色-分组关联行保留不删
CREATE TABLE IF NOT EXISTS story_groups (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,  -- 分组名称
    description TEXT,                  -- 分组描述（允许为空）
    custom_cover TEXT,                 -- 自定义封面图路径（相对 static/，NULL=自动取最新加入角色立绘）
    sort_order  INTEGER DEFAULT 0,
    deleted     INTEGER DEFAULT 0,     -- 回收站软删除标记：0=正常 1=已删除
    deleted_at  TEXT                   -- 移入回收站时间
);

-- 角色档案主表（除名称外所有字段允许为空）
-- deleted=1 表示已软删除（在回收站中，可恢复）：图集/属性/标签分组关联全部保留
CREATE TABLE IF NOT EXISTS characters (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,                   -- 角色名称（唯一必填项）
    intro      TEXT,                            -- 简短简介（卡片/分享图使用）
    story      TEXT,                            -- 角色故事正文（富文本标记）
    cover      TEXT,                            -- 封面立绘路径（相对 static/）
    status     TEXT DEFAULT 'alive',            -- alive存活/dead死亡/missing失踪/unknown未知
    pinned     INTEGER DEFAULT 0,               -- 是否置顶（1=置顶，首页优先展示）
    starred    INTEGER DEFAULT 0,               -- 是否星标（1=星标角色，筛选/视觉区分用）
    sort_order INTEGER DEFAULT 0,               -- 首页拖拽排序值
    archive_no INTEGER,                         -- 自定义档案编号（NULL=未设置，显示端回退角色 ID）
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    deleted    INTEGER DEFAULT 0,               -- 回收站软删除标记：0=正常 1=已删除
    deleted_at TEXT                             -- 移入回收站时间
);
CREATE INDEX IF NOT EXISTS idx_chars_pin ON characters(deleted, pinned, sort_order);

-- 角色多状态分支表：同一角色档案内的多套独立人设状态（时间线/平行世界变体）
-- 每套状态拥有完全独立的附属配置与外部绑定（标签/分组/故事分支/图集/关系/好感/合集绑定）
-- is_default=1 表示默认展示状态（每角色仅 1 条；首页卡片与详情默认加载该状态）
CREATE TABLE IF NOT EXISTS character_states (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,             -- 所属角色 ID
    name         TEXT NOT NULL,                -- 状态名称（如 少年时期 / 黑化结局 / 平行世界A线）
    is_default   INTEGER DEFAULT 0,            -- 1=默认展示状态（每角色仅 1 条）
    intro        TEXT,                         -- 该状态的简短简介（卡片/分享图使用）
    story        TEXT,                         -- 该状态的故事正文（富文本标记）
    cover        TEXT,                         -- 该状态的封面立绘路径（相对 static/）
    status       TEXT DEFAULT 'alive',         -- alive存活/dead死亡/missing失踪/unknown未知
    sort_order   INTEGER DEFAULT 0,            -- 状态排序值
    aff_group_order TEXT,                      -- 人际关系分组展示顺序（JSON 字符串数组；NULL=按设置页默认序）
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    updated_at   TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_cs_char ON character_states(character_id, sort_order);

-- 角色故事分支表：故事拆分为多个可命名、可拖拽排序的分支条目
-- （继承 characters.story 的富文本标记；每个分支独立保存与版本快照，支持历史回滚；
--   角色软删除时分支保留，随角色一并归档 / 恢复）
CREATE TABLE IF NOT EXISTS story_branches (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,             -- 所属角色 ID
    state_id     INTEGER DEFAULT 0,            -- 所属角色状态 ID（0=未分配/存量数据）
    title        TEXT,                         -- 分支标题（可空）
    content      TEXT,                         -- 分支正文（富文本标记，支持换行分段）
    sort_order   INTEGER DEFAULT 0,            -- 拖拽排序值
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    updated_at   TEXT DEFAULT (datetime('now','localtime'))
);
-- 注意：idx_branch_char 依赖 state_id 列，存量库迁移前无该列，
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）

-- 角色图集表（多幅配套插图，每张可独立添加图注；归属到子图集）
-- album_id 为所属子图集 ID（NULL=未归属，保存时归入「默认图集」）
-- deleted=1 表示已软删除（在图集回收站中，可恢复）
CREATE TABLE IF NOT EXISTS character_images (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,
    state_id     INTEGER DEFAULT 0,         -- 所属角色状态 ID（0=未分配/存量数据）
    path         TEXT,                -- 图片路径（允许为空）
    caption      TEXT,                -- 图注文字（如“冬季立绘”）
    sort_order   INTEGER DEFAULT 0,
    album_id     INTEGER,             -- 所属子图集 ID（NULL=未归属）
    deleted      INTEGER DEFAULT 0,   -- 回收站软删除标记：0=正常 1=已删除
    deleted_at   TEXT                 -- 移入回收站时间
);
-- 注意：idx_ci_album 索引不在此处建（存量库 ALTER 前无 album_id/deleted 列），
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）

-- 角色子图集表（角色 → 多个独立子图集 → 每图集内多张图片）
-- name 子图集名称（非空）；note 图集备注说明（≤500 字，选填）
-- deleted=1 表示已软删除（在图集回收站中，可恢复），图集内图片随之一并软删
CREATE TABLE IF NOT EXISTS character_albums (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,             -- 所属角色 ID
    state_id     INTEGER DEFAULT 0,            -- 所属角色状态 ID（0=未分配/存量数据）
    name         TEXT NOT NULL,                -- 子图集名称（非空）
    note         TEXT,                         -- 图集备注说明（≤500 字，选填）
    sort_order   INTEGER DEFAULT 0,            -- 子图集拖拽排序值
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    updated_at   TEXT DEFAULT (datetime('now','localtime')),
    deleted      INTEGER DEFAULT 0,            -- 回收站软删除标记：0=正常 1=已删除
    deleted_at   TEXT                          -- 移入回收站时间
);
-- 注意：idx_album_char 依赖 state_id 列，存量库迁移前无该列，
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）

-- 角色结构化属性表（键值对：年龄/生日/身高/职业/阵营等，支持拖拽排序）
CREATE TABLE IF NOT EXISTS character_attrs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,
    state_id     INTEGER DEFAULT 0,     -- 所属角色状态 ID（0=未分配/存量数据）
    attr_key     TEXT,                -- 属性名（允许为空）
    attr_value   TEXT,                -- 属性值（允许为空）
    sort_order   INTEGER DEFAULT 0
);

-- 角色-标签 多对多关联（state_id=0 表示存量/未分配状态）
CREATE TABLE IF NOT EXISTS character_tags (
    character_id INTEGER NOT NULL,
    state_id     INTEGER DEFAULT 0,
    tag_id       INTEGER NOT NULL,
    PRIMARY KEY (character_id, state_id, tag_id)
);

-- 角色-分组 多对多关联（一个角色可同时属于多个分组；state_id=0 表示存量/未分配状态）
-- sort_order：角色在该分组内的独立排序值（组内拖拽排序，不影响全局 sort_order）
CREATE TABLE IF NOT EXISTS character_groups (
    character_id INTEGER NOT NULL,
    state_id     INTEGER DEFAULT 0,
    group_id     INTEGER NOT NULL,
    sort_order   INTEGER DEFAULT 0,
    PRIMARY KEY (character_id, state_id, group_id)
);

-- 人物关系表：无预设关系类型（自定义描述）/ 单向双向 / 自定义颜色 / 同一对可多条
-- state_id：关系属于「from 端角色」的指定状态（0=存量/未分配）
-- to_state_id：关系指向「to 端角色」的具体状态（0=未指定，读取端回退对方默认状态）
CREATE TABLE IF NOT EXISTS relations (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id       INTEGER NOT NULL,           -- 关系起点角色 ID
    to_id         INTEGER NOT NULL,           -- 关系终点角色 ID
    state_id      INTEGER DEFAULT 0,          -- 起点角色所属状态 ID（0=存量/未分配）
    to_state_id   INTEGER DEFAULT 0,          -- 终点角色所属状态 ID（0=存量/未指定）
    description   TEXT,                       -- 关系说明文字
    bidirectional INTEGER DEFAULT 0,          -- 1=双向 0=单向
    color         TEXT DEFAULT '#8b7355',     -- 连线颜色（供 ECharts 展示）
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    deleted       INTEGER DEFAULT 0,          -- 回收站软删除标记：0=正常 1=已删除
    deleted_at    TEXT                        -- 移入回收站时间
);
-- 注意：idx_rel_from / idx_rel_to 依赖 state_id 列，存量库迁移前无该列，
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）
-- 说明：relation_types 自定义关系类型表及其 CRUD 已随「关系维护」表单一并下线，
-- 确认零使用后移除（存量库中遗留的 relations.rel_type_id 孤儿列无代码引用，无副作用）。

-- 人际关系表：单向好感度（A 对 B 的主观印象，独立于人物关系网络图的关系定义，
-- 两套数据互不绑定；目标角色软删除时条目保留）
-- state_id：好感记录属于「from 端角色」的指定状态（0=存量/未分配）
-- to_state_id：好感指向「to 端角色」的具体状态（0=未指定，读取端回退对方默认状态），
--              同一角色不同状态可分别建立好感条目（时间线/平行世界独立印象）
CREATE TABLE IF NOT EXISTS affections (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    from_id     INTEGER NOT NULL,             -- 发起角色 ID（认知方）
    to_id       INTEGER NOT NULL,             -- 目标角色 ID（被认知方）
    state_id    INTEGER DEFAULT 0,            -- 发起角色所属状态 ID（0=存量/未分配）
    to_state_id INTEGER DEFAULT 0,            -- 目标角色所属状态 ID（0=存量/未指定）
    value       INTEGER NOT NULL DEFAULT 50,  -- 好感度 -100~100（空值默认 50/按设置默认值）
    note        TEXT,                         -- 备注
    rel_group   TEXT DEFAULT '其他',          -- 人际关系分组（家人/恋人/朋友/同事/敌人/其他，可自定义）
    sort_order  INTEGER DEFAULT 0,            -- 拖拽排序值
    created_at  TEXT DEFAULT (datetime('now','localtime')),
    UNIQUE(from_id, to_id, state_id, to_state_id)  -- 同状态内同一角色对同一目标的同一状态仅一条
);
-- 注意：idx_aff_from / idx_aff_to 依赖 state_id 列，存量库迁移前无该列，
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）

-- 世界观补充资料库表（独立于角色档案的图文设定集条目）
CREATE TABLE IF NOT EXISTS world_entries (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT,                           -- 条目标题
    content    TEXT,                           -- 富文本正文（支持剧透标记/@角色引用）
    images     TEXT DEFAULT '[]',              -- 配图路径 JSON 数组
    pinned     INTEGER DEFAULT 0,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    deleted    INTEGER DEFAULT 0,              -- 回收站软删除标记：0=正常 1=已删除
    deleted_at TEXT,                           -- 移入回收站时间
    category   TEXT                            -- 条目分类（NULL=未分类；如：地理/种族/组织/事件/器物）
);

-- 世界观条目-角色 关联绑定表（软关联，仅做双向页面跳转与展示索引；
-- 不修改角色档案与世界观文档任何内容，解绑即清除）
CREATE TABLE IF NOT EXISTS world_chars (
    world_id     INTEGER NOT NULL,
    character_id INTEGER NOT NULL,
    PRIMARY KEY (world_id, character_id)
);
CREATE INDEX IF NOT EXISTS idx_wc_char ON world_chars(character_id);

-- 世界观条目多图集表（每个条目可建多个图集，逻辑镜像角色子图集 character_albums；
-- deleted=1 表示已软删除（图集内图片随之一并软删），可在回收站恢复）
CREATE TABLE IF NOT EXISTS world_albums (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id     INTEGER NOT NULL,             -- 所属世界观条目 ID
    name         TEXT NOT NULL,                -- 图集名称（非空）
    note         TEXT,                         -- 图集说明（≤500 字，选填）
    cover        TEXT,                         -- 封面图路径（NULL=自动取图集首图）
    sort_order   INTEGER DEFAULT 0,            -- 图集拖拽排序值
    created_at   TEXT DEFAULT (datetime('now','localtime')),
    updated_at   TEXT DEFAULT (datetime('now','localtime')),
    deleted      INTEGER DEFAULT 0,            -- 回收站软删除标记
    deleted_at   TEXT
);

-- 世界观图集图片表（每张图可附加 ≤2000 字富文本标注，支持拖拽排序）
CREATE TABLE IF NOT EXISTS world_images (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    world_id     INTEGER NOT NULL,             -- 冗余所属条目 ID（加速级联与查询）
    album_id     INTEGER,                      -- 所属图集 ID
    path         TEXT,                         -- 图片路径（相对 static/）
    caption      TEXT,                         -- 图片标注（≤2000 字，支持富文本标记）
    sort_order   INTEGER DEFAULT 0,
    deleted      INTEGER DEFAULT 0,
    deleted_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_wimg_world ON world_images(world_id, deleted);

-- 角色浏览记录表（最近访问档案）
CREATE TABLE IF NOT EXISTS visit_logs (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    character_id INTEGER NOT NULL,
    visited_at   TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_visit_char ON visit_logs(character_id);

-- 故事合集表（多角色合集故事创作：合集-章节体系）
-- deleted=1 表示已软删除（在回收站中，可恢复），章节与绑定关系保留随合集归档
CREATE TABLE IF NOT EXISTS collections (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,                  -- 合集名称
    intro      TEXT,                           -- 合集简介（可空）
    cover      TEXT,                           -- 合集封面图路径（相对 static/，NULL=无封面）
    sort_order INTEGER DEFAULT 0,              -- 合集列表拖拽排序值
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime')),
    deleted    INTEGER DEFAULT 0,              -- 回收站软删除标记：0=正常 1=已删除
    deleted_at TEXT                            -- 移入回收站时间
);
CREATE INDEX IF NOT EXISTS idx_col_sorted ON collections(deleted, sort_order);

-- 章节表（隶属于某个合集；正文与角色故事一致的富文本标记，
-- 每次内容改动生成独立版本快照支持历史回滚；deleted=1 已软删除在回收站中）
CREATE TABLE IF NOT EXISTS chapters (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL,           -- 所属合集 ID
    title         TEXT,                       -- 章节标题（可空）
    content       TEXT,                       -- 章节正文（富文本标记，支持换行分段）
    sort_order    INTEGER DEFAULT 0,          -- 合集内拖拽排序值
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    updated_at    TEXT DEFAULT (datetime('now','localtime')),
    deleted       INTEGER DEFAULT 0,          -- 回收站软删除标记：0=正常 1=已删除
    deleted_at    TEXT                        -- 移入回收站时间
);
CREATE INDEX IF NOT EXISTS idx_chap_col ON chapters(collection_id, deleted, sort_order);

-- 合集-角色 关联绑定表（软关联，仅做双向页面跳转索引；
-- 不会修改角色档案内部任何故事分支/标签/分组数据，两套数据相互独立）
-- state_id：绑定维度升级为「角色+角色状态」，同一角色不同状态可独立加入/退出合集、独立身份
CREATE TABLE IF NOT EXISTS collection_characters (
    collection_id INTEGER NOT NULL,
    character_id  INTEGER NOT NULL,
    state_id      INTEGER DEFAULT 0,     -- 角色状态 ID（0=存量/未分配，按该角色默认状态处理）
    role_tag      TEXT DEFAULT '',     -- 角色在该合集内的出场身份：''=未设置 / main=主角 / support=配角 / cameo=路过（仅隶属合集维度）
    sort_order    INTEGER DEFAULT 0,     -- 登场角色展示顺序（编辑模式拖拽头像排序；同值回退 rowid 插入序）
    PRIMARY KEY (collection_id, character_id, state_id)
);
-- 注意：idx_cc_char 依赖 state_id 列，存量库迁移前无该列，
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）

-- 合集-世界观 关联绑定表（软关联，仅做双向页面跳转索引；
-- 不会修改合集正文与世界观文档任何文本内容）
CREATE TABLE IF NOT EXISTS collection_worlds (
    collection_id INTEGER NOT NULL,
    world_id      INTEGER NOT NULL,
    PRIMARY KEY (collection_id, world_id)
);
CREATE INDEX IF NOT EXISTS idx_cw_world ON collection_worlds(world_id);

-- 合集阅读进度日志（章节打开时去抖上报；仅展示用：合集卡已读百分比，不做内容门控）
CREATE TABLE IF NOT EXISTS collection_read_logs (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL,           -- 所属合集 ID
    chapter_id    INTEGER NOT NULL,           -- 打开的章节 ID
    read_at       TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_crl_col ON collection_read_logs(collection_id, chapter_id);

-- 合集角色出场登记（「提及索引」手动维护：角色在某章出现及其状态多选；
-- 独立表存储，不修改章节正文；未登记的角色回退为正文自动提及统计）
CREATE TABLE IF NOT EXISTS collection_char_appearances (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL,
    chapter_id    INTEGER NOT NULL,
    character_id  INTEGER NOT NULL,
    state_id      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    UNIQUE(collection_id, chapter_id, character_id, state_id)
);
CREATE INDEX IF NOT EXISTS idx_cca_col ON collection_char_appearances(collection_id, character_id);

-- 合集关系子图·自定义连线（「自定义连线」模式的用户手绘边；仅影响该页面呈现，
-- 不改动角色档案人际关系与任何正文数据）
-- direction：both=双向（默认，兼容历史无向边）/ ab=from_char→to_char 单向 / ba=to_char→from_char 单向；
-- from_char 恒为两者中较小 id（规范化存储），同一对角色可并存两条互逆单向。
CREATE TABLE IF NOT EXISTS collection_graph_edges (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    collection_id INTEGER NOT NULL,
    from_char     INTEGER NOT NULL,
    to_char       INTEGER NOT NULL,
    direction     TEXT NOT NULL DEFAULT 'both',
    note          TEXT DEFAULT '',
    created_at    TEXT DEFAULT (datetime('now','localtime')),
    UNIQUE(collection_id, from_char, to_char, direction)
);

-- 编辑器草稿表（编辑页意外关闭后可恢复）
CREATE TABLE IF NOT EXISTS drafts (
    draft_key  TEXT PRIMARY KEY,     -- 草稿键：char_<角色ID> 或 new（新建角色）
    payload    TEXT,                 -- 草稿内容 JSON 字符串
    updated_at TEXT
);

-- 书房备忘便签（自由创建 / 编辑 / 删除，随备份持久化）
CREATE TABLE IF NOT EXISTS study_notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    content    TEXT NOT NULL,        -- 便签正文（≤500 字）
    color      TEXT DEFAULT 'yellow',-- 便签底色（yellow/pink/blue/green）
    created_at TEXT DEFAULT (datetime('now','localtime')),
    updated_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 书房日历备注（每个日期一条备注，到达该日期时书房展示提醒）
CREATE TABLE IF NOT EXISTS calendar_notes (
    note_date  TEXT PRIMARY KEY,     -- 备注日期（YYYY-MM-DD）
    content    TEXT NOT NULL,        -- 备注内容（≤500 字）
    updated_at TEXT DEFAULT (datetime('now','localtime'))
);

-- 版本历史快照表：每次保存角色档案 / 世界观资料时自动生成一份完整数据快照
-- state_id：快照颗粒度细化到「角色-角色状态」；世界观/合集章节等非状态对象恒为 0
CREATE TABLE IF NOT EXISTS version_snapshots (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    target_type TEXT NOT NULL,       -- 快照对象类型：character / world / chapter
    target_id   INTEGER NOT NULL,    -- 对象 ID
    state_id    INTEGER DEFAULT 0,   -- 角色状态 ID（character 快照专用，其余恒 0）
    version_no  INTEGER NOT NULL,    -- 同一对象+同一状态内递增版本号（从 1 开始）
    data        TEXT NOT NULL,       -- 当时完整数据 JSON（文本/属性/标签/分组/图集引用等）
    created_at  TEXT DEFAULT (datetime('now','localtime'))
);
-- 注意：idx_snap_target 依赖 state_id 列，存量库迁移前无该列，
-- 由 _MIGRATE_INDEXES 在迁移完成后统一重建（全新库同样安全）

-- 系统操作日志表：仅记录操作类型与内容摘要（不存大文本），按时间倒序追溯改动
CREATE TABLE IF NOT EXISTS op_logs (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    op_type     TEXT NOT NULL,       -- 操作类型：create/update/delete/restore/purge/import/export/batch/repair...
    target_type TEXT,                -- 对象类型：character/world/relation/group/tag/system
    target_id   INTEGER,             -- 对象 ID（可空）
    summary     TEXT,                -- 内容摘要（短文本）
    created_at  TEXT DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_oplogs_time ON op_logs(created_at);
"""

# 默认系统设置（INSERT OR IGNORE：已存在时不覆盖用户配置）
DEFAULT_SETTINGS = (
    ("view_mode", "grid"),              # 首页视图：grid 网格 / list 列表 / waterfall 瀑布流
    ("edit_mode", "0"),                 # 1=编辑模式 0=浏览模式（默认只读）
    ("system_name", "角色档案展柜系统"),  # 档案集系统名称（可在系统设置页修改）
    ("system_subtitle", ""),            # 系统副标题（首页顶部简要介绍）
    ("edit_password", ""),              # 编辑模式解锁密码（哈希值，空=不启用密码）
    ("spoiler_default", "0"),           # 全局剧透默认状态：1=默认全部显示 0=默认遮挡（用户可在页面内临时切换）
    ("import_progress", ""),            # 备份导入进度通道（JSON，前端轮询）
    ("snapshot_limit", "30"),           # 每个角色/资料条目保留的版本快照上限（超出自动清理最旧）
    ("autobackup_on", "0"),             # 程序启动自动备份：1=开启 0=关闭
    ("autobackup_dir", ""),             # 自动备份输出目录（空=程序目录下 backups/）
    ("backup_keep", "10"),              # 自动备份保留份数上限（超出删除最旧备份）
    ("last_integrity_report", ""),      # 最近一次数据完整性校验报告（JSON）
    ("affect_bins", '[{"label":"厌恶","min":-100,"max":-1,"color":"#47617c"},{"label":"低好感","min":0,"max":30,"color":"#5b88a5"},{"label":"普通","min":31,"max":50,"color":"#8a9b6e"},{"label":"友好","min":51,"max":70,"color":"#d9a13f"},{"label":"亲密","min":71,"max":100,"color":"#c96a4e"}]'),  # 好感度区间标签（文字/范围/配色，数值 -100~100，可在设置页自定义）
    ("affect_groups", '["家人","恋人","朋友","同事","敌人","其他"]'),  # 人际关系分组名称（可在设置页自定义）
)


def get_db():
    """获取当前请求上下文内的数据库连接（每个请求独立连接，线程安全）"""
    if "db" not in g:
        os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
        conn = sqlite3.connect(DB_PATH, timeout=10)
        conn.row_factory = sqlite3.Row   # 查询结果支持按列名取值
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 5000")   # 简单防并发：写锁最多等待 5 秒
        g.db = conn
    return g.db


def close_db(e=None):
    """请求结束时自动关闭数据库连接"""
    db = g.pop("db", None)
    if db is not None:
        db.close()


# 存量数据库迁移定义：
# 老版本库中的业务表没有软删除字段，启动时按「先检测列 → 再 ALTER → 最后建索引」
# 的顺序迁移，避免在字段落地前执行依赖该列的查询（no such column: deleted）。
_MIGRATE_COLUMNS = {
    "characters":    [("deleted", "INTEGER DEFAULT 0"), ("deleted_at", "TEXT"),
                      ("archive_no", "INTEGER"),   # 自定义档案编号（NULL=未设置，显示端回退角色 ID）
                      ("starred", "INTEGER DEFAULT 0")],   # 星标角色（1=星标，筛选/视觉区分用）
    "story_groups":  [("deleted", "INTEGER DEFAULT 0"), ("deleted_at", "TEXT"),
                      ("custom_cover", "TEXT")],   # 分组自定义封面（NULL=自动取最新加入角色立绘）
    "character_groups": [("sort_order", "INTEGER DEFAULT 0"),   # 组内独立排序（不影响全局 sort_order）
                         ("disp_order", "INTEGER DEFAULT 0")],  # 角色维度的分组展示顺序（编辑弹窗拖拽所得）
    # 合集角色出场身份标记：旧库 collection_characters 缺 role_tag 列，ALTER 追加（默认未设置）
    # 登场角色展示顺序：旧库缺 sort_order 列，ALTER 追加（默认 0，回退原 rowid 插入序）
    "collection_characters": [("role_tag", "TEXT DEFAULT ''"),
                              ("sort_order", "INTEGER DEFAULT 0")],
    # 合集封面图：旧库 collections 缺 cover 列，ALTER 追加（默认 NULL=无封面）
    "collections":       [("cover", "TEXT")],
    "world_entries": [("deleted", "INTEGER DEFAULT 0"), ("deleted_at", "TEXT"),
                      ("category", "TEXT")],   # 条目分类（NULL=未分类）
    # 多子图集升级：图集归组 + 回收站软删除（旧库仅缺列，ALTER 追加）
    # 标签自定义排序：旧库 tags 缺 sort_order 列（0=默认按名称）；
    # 颜色分组：同组标签可应用 RGB 相近的成组配色（NULL=未分组，存分组名称本身）
    "tags":              [("sort_order", "INTEGER DEFAULT 0"), ("color_group", "TEXT")],
    "character_images": [
        ("album_id", "INTEGER"),
        ("deleted", "INTEGER DEFAULT 0"),
        ("deleted_at", "TEXT"),
        # 多状态分支升级：子表追加 state_id 列（默认 0=未分配，迁移后回填各角色默认状态 id）
        ("state_id", "INTEGER DEFAULT 0"),
    ],
    # 人际关系分组展示顺序：旧库 character_states 缺 aff_group_order 列（NULL=按设置页默认序）
    "character_states":  [("aff_group_order", "TEXT")],
    "character_attrs":   [("state_id", "INTEGER DEFAULT 0")],
    "character_albums":  [("state_id", "INTEGER DEFAULT 0")],
    "story_branches":    [("state_id", "INTEGER DEFAULT 0")],
    "version_snapshots": [("state_id", "INTEGER DEFAULT 0")],
    # 关系升级（合并迁移项，避免 dict 重复键覆盖）：
    #   deleted/deleted_at 软删除；state_id/from 端归属状态；to_state_id 指向状态
    #   （rel_type_id 已随 relation_types 表下线移除；存量库中的孤儿列无引用、无副作用）
    "relations":         [("deleted", "INTEGER DEFAULT 0"), ("deleted_at", "TEXT"),
                          ("state_id", "INTEGER DEFAULT 0"), ("to_state_id", "INTEGER DEFAULT 0")],
    "affections":        [("to_state_id", "INTEGER DEFAULT 0"),
                          # 拖拽排序值：仅经历部分迁移的存量库可能缺列（补齐须先于
                          # _STATE_REBUILD/_AFF_UNIQUE_REBUILD 的 SELECT 引用该列）
                          ("sort_order", "INTEGER DEFAULT 0")],
    # 角色维度「标签展示顺序」：编辑弹窗内已选条目可拖拽排序，
    # disp_order 按该角色（状态）维度的勾选顺序落库
    "character_tags":    [("disp_order", "INTEGER DEFAULT 0")],
}

# 迁移完成后重建的索引（定义中已带 deleted/state_id 列；旧同名索引先丢弃再重建）
_MIGRATE_INDEXES = [
    ("idx_chars_pin", "characters", "(deleted, pinned, sort_order)"),
    ("idx_rel_from", "relations", "(deleted, from_id, state_id)"),
    ("idx_rel_to", "relations", "(deleted, to_id, state_id)"),
    ("idx_ci_album", "character_images", "(album_id, deleted, sort_order)"),
    ("idx_cg_gorder", "character_groups", "(group_id, sort_order)"),
    ("idx_branch_char", "story_branches", "(character_id, state_id, sort_order)"),
    ("idx_album_char", "character_albums", "(character_id, state_id, sort_order)"),
    ("idx_aff_from", "affections", "(from_id, state_id)"),
    ("idx_aff_to", "affections", "(to_id, state_id)"),
    ("idx_cc_char", "collection_characters", "(character_id, state_id)"),
    ("idx_snap_target", "version_snapshots", "(target_type, target_id, state_id, version_no)"),
    ("idx_walb_world", "world_albums", "(world_id, deleted, sort_order)"),
    ("idx_wimg_album", "world_images", "(album_id, deleted, sort_order)"),
]

# 多状态分支升级：需改主键/唯一键的 4 张关联表（SQLite 的 ALTER 无法修改 PK/UNIQUE），
# 采用 建 _new → 拷贝（补 state_id=0）→ 删旧 → 改名 的方式整体重建。
_STATE_REBUILD = [
    ("character_tags",
     "CREATE TABLE character_tags_new (character_id INTEGER NOT NULL, state_id INTEGER DEFAULT 0,"
     " tag_id INTEGER NOT NULL, PRIMARY KEY (character_id, state_id, tag_id))",
     "INSERT INTO character_tags_new(character_id, state_id, tag_id)"
     " SELECT character_id, 0, tag_id FROM character_tags"),
    ("character_groups",
     "CREATE TABLE character_groups_new (character_id INTEGER NOT NULL, state_id INTEGER DEFAULT 0,"
     " group_id INTEGER NOT NULL, sort_order INTEGER DEFAULT 0,"
     " PRIMARY KEY (character_id, state_id, group_id))",
     "INSERT INTO character_groups_new(character_id, state_id, group_id, sort_order)"
     " SELECT character_id, 0, group_id, sort_order FROM character_groups"),
    ("affections",
     "CREATE TABLE affections_new (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL,"
     " to_id INTEGER NOT NULL, state_id INTEGER DEFAULT 0, value INTEGER NOT NULL DEFAULT 50,"
     " note TEXT, rel_group TEXT DEFAULT '其他', sort_order INTEGER DEFAULT 0,"
     " created_at TEXT DEFAULT (datetime('now','localtime')), UNIQUE(from_id, to_id, state_id))",
     "INSERT INTO affections_new(id, from_id, to_id, state_id, value, note, rel_group, sort_order, created_at)"
     " SELECT id, from_id, to_id, 0, value, note, rel_group, sort_order, created_at FROM affections"),
    ("collection_characters",
     "CREATE TABLE collection_characters_new (collection_id INTEGER NOT NULL, character_id INTEGER NOT NULL,"
     " state_id INTEGER DEFAULT 0, role_tag TEXT DEFAULT '', sort_order INTEGER DEFAULT 0,"
     " PRIMARY KEY (collection_id, character_id, state_id))",
     "INSERT INTO collection_characters_new(collection_id, character_id, state_id, role_tag, sort_order)"
     " SELECT collection_id, character_id, 0, role_tag, COALESCE(sort_order, 0) FROM collection_characters"),
]

# 多状态分支升级：需要回填 state_id 的子表清单（(表名, 归属列)。
# 归属列：关系/好感以 from_id 作为所属方；其余子表均为 character_id）
_STATE_BACKFILL_TABLES = [
    ("story_branches", "character_id"),
    ("character_attrs", "character_id"),
    ("character_tags", "character_id"),
    ("character_groups", "character_id"),
    ("character_albums", "character_id"),
    ("character_images", "character_id"),
    ("relations", "from_id"),
    ("affections", "from_id"),
    ("collection_characters", "character_id"),
]

# 关系/好感目标状态升级：affections 唯一约束从 3 列升级为 4 列
# （UNIQUE(from_id, to_id, state_id, to_state_id)），SQLite 无法直接改表约束，
# 检测唯一索引不含 to_state_id 即整体重建（幂等；relations 无唯一约束无需重建）
_AFF_UNIQUE_REBUILD = (
    "CREATE TABLE affections_new (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER NOT NULL,"
    " to_id INTEGER NOT NULL, state_id INTEGER DEFAULT 0, to_state_id INTEGER DEFAULT 0,"
    " value INTEGER NOT NULL DEFAULT 50, note TEXT, rel_group TEXT DEFAULT '其他',"
    " sort_order INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now','localtime')), "
    "UNIQUE(from_id, to_id, state_id, to_state_id))",
    "INSERT INTO affections_new(id, from_id, to_id, state_id, to_state_id, value, note, rel_group, sort_order, created_at)"
    " SELECT id, from_id, to_id, state_id, COALESCE(to_state_id, 0), value, note, rel_group,"
    " sort_order, created_at FROM affections",
)


def _aff_unique_ok(conn):
    """检测 affections 表唯一索引是否已包含 to_state_id（表不存在视为已就绪）"""
    if not conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='affections'").fetchone():
        return True
    for idx in conn.execute("PRAGMA index_list(affections)").fetchall():
        if not idx[2]:      # 非唯一索引跳过（seq, name, unique, ...）
            continue
        cols = [r[2] for r in conn.execute(f"PRAGMA index_info({idx[1]})").fetchall()]
        if "to_state_id" in cols:
            return True
    return False


def _table_columns(conn, table):
    """返回指定表现有的列名集合（PRAGMA table_info）"""
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def _migrate_legacy_db(conn):
    """对存量数据库执行增量迁移（幂等，可重复执行）"""
    # 1) 补列（含多状态分支的 state_id 追加列）
    for table, cols in _MIGRATE_COLUMNS.items():
        existing = _table_columns(conn, table)
        if not existing:
            continue    # 表尚不存在（全新库由 SCHEMA 直接创建为最新结构）
        for name, decl in cols:
            if name not in existing:
                conn.execute(f"ALTER TABLE {table} ADD COLUMN {name} {decl}")
    # 2) 多状态分支：重建需改 PK/UNIQUE 的 4 张关联表（检测 state_id 缺失即重建，幂等）
    for table, create_sql, copy_sql in _STATE_REBUILD:
        existing = _table_columns(conn, table)
        if not existing or "state_id" in existing:
            continue    # 全新库已由 SCHEMA 建为最新结构 / 已重建完成
        conn.execute(f"DROP TABLE IF EXISTS {table}_new")
        conn.execute(create_sql)
        conn.execute(copy_sql)
        conn.execute(f"DROP TABLE {table}")
        conn.execute(f"ALTER TABLE {table}_new RENAME TO {table}")
    # 2.5) 关系/好感目标状态升级：affections 唯一约束升级为含 to_state_id 的 4 列（幂等）
    if not _aff_unique_ok(conn):
        conn.execute("DROP TABLE IF EXISTS affections_new")
        conn.execute(_AFF_UNIQUE_REBUILD[0])
        conn.execute(_AFF_UNIQUE_REBUILD[1])
        conn.execute("DROP TABLE affections")
        conn.execute("ALTER TABLE affections_new RENAME TO affections")
    # 3) 旧索引定义不含 deleted/state_id，丢弃后按新定义重建（IF EXISTS 容错）
    for idx_name, table, col_decl in _MIGRATE_INDEXES:
        conn.execute(f"DROP INDEX IF EXISTS {idx_name}")
        conn.execute(f"CREATE INDEX IF NOT EXISTS {idx_name} ON {table}{col_decl}")
    # 3.2) 已下线并经审计确认零使用的数据表：存量库一并物理删除（全新库本就不会创建；
    #      表内数据随删除丢弃，但两者均确认 0 行，无数据损失；如需回滚可从删除前的备份恢复）
    for _t in ("relation_types", "world_attrs"):
        conn.execute(f"DROP TABLE IF EXISTS {_t}")
    # 3.25) 合集自定义连线：升级为支持方向（both/ab/ba）——存量表缺 direction 列时
    #        整表重建（历史无向边统一记为 both，数据零损失；幂等）
    _ge_cols = _table_columns(conn, "collection_graph_edges")
    if _ge_cols and "direction" not in _ge_cols:
        conn.execute("DROP TABLE IF EXISTS collection_graph_edges_new")
        conn.execute(
            "CREATE TABLE collection_graph_edges_new ("
            " id            INTEGER PRIMARY KEY AUTOINCREMENT,"
            " collection_id INTEGER NOT NULL,"
            " from_char     INTEGER NOT NULL,"
            " to_char       INTEGER NOT NULL,"
            " direction     TEXT NOT NULL DEFAULT 'both',"
            " note          TEXT DEFAULT '',"
            " created_at    TEXT DEFAULT (datetime('now','localtime')),"
            " UNIQUE(collection_id, from_char, to_char, direction))")
        conn.execute(
            "INSERT INTO collection_graph_edges_new"
            " (id, collection_id, from_char, to_char, direction, note, created_at)"
            " SELECT id, collection_id, from_char, to_char, 'both', note, created_at"
            " FROM collection_graph_edges")
        conn.execute("DROP TABLE collection_graph_edges")
        conn.execute("ALTER TABLE collection_graph_edges_new RENAME TO collection_graph_edges")
    # 3.5) 角色名唯一性：先把存量重名（未删除域内）自动改名为「XXX（同名N）」，
    #      再建立部分唯一索引（仅约束 deleted=0 的角色；回收站同名互不阻塞）。
    #      注意：唯一索引必须放迁移而非 SCHEMA —— SCHEMA 在存量库去重之前执行，遇重名会启动失败。
    dup_groups = conn.execute(
        "SELECT name FROM characters WHERE deleted=0 GROUP BY name HAVING COUNT(*)>1").fetchall()
    for (gname,) in dup_groups:
        others = conn.execute(
            "SELECT id FROM characters WHERE name=? AND deleted=0 ORDER BY id", (gname,)).fetchall()
        for (oid,) in others[1:]:   # 保留最早创建的一条，其余依次改名
            i = 2
            while conn.execute(
                    "SELECT 1 FROM characters WHERE name=? AND deleted=0",
                    ("%s（同名%d）" % (gname, i),)).fetchone():
                i += 1
            conn.execute(
                "UPDATE characters SET name=?, updated_at=datetime('now','localtime') WHERE id=?",
                ("%s（同名%d）" % (gname, i), oid))
    conn.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_characters_name_live "
        "ON characters(name) WHERE deleted=0")
    # 4) 多子图集升级：存量图集回填「默认图集」（幂等，可重复执行）
    # 对每个「有图片但无任何子图集」的角色创建名为「默认图集」的图集，
    # 再把尚未归属且未删除的图片挂入该角色的默认图集。
    conn.execute(
        "INSERT INTO character_albums(character_id, name, note, sort_order,"
        " created_at, updated_at)"
        " SELECT DISTINCT ci.character_id, '默认图集', NULL, 0,"
        "        datetime('now','localtime'), datetime('now','localtime')"
        " FROM character_images ci"
        " WHERE NOT EXISTS (SELECT 1 FROM character_albums a"
        "                   WHERE a.character_id = ci.character_id AND a.deleted = 0)")
    conn.execute(
        "UPDATE character_images SET album_id = ("
        "  SELECT a.id FROM character_albums a"
        "  WHERE a.character_id = character_images.character_id AND a.deleted = 0"
        "  ORDER BY a.sort_order, a.id LIMIT 1)"
        " WHERE album_id IS NULL AND deleted = 0 AND EXISTS ("
        "  SELECT 1 FROM character_albums a"
        "  WHERE a.character_id = character_images.character_id AND a.deleted = 0)")
    # 5) 多状态分支：为每个角色（含回收站）生成 1 套初始「默认状态」，原有数据整体迁入
    #    （守卫：该角色已存在 is_default=1 状态时跳过，幂等可重复执行）
    conn.execute(
        "INSERT INTO character_states(character_id, name, is_default, intro, story, cover, status, sort_order)"
        " SELECT c.id, '默认状态', 1, c.intro, c.story, c.cover, COALESCE(c.status, 'alive'), 0"
        " FROM characters c"
        " WHERE NOT EXISTS (SELECT 1 FROM character_states s"
        "                   WHERE s.character_id = c.id AND s.is_default = 1)")
    # 6) 全子表回填 state_id = 该角色默认状态 id（仅回填 state_id=0 的行；孤儿行跳过）
    for table, owner_col in _STATE_BACKFILL_TABLES:
        conn.execute(
            f"UPDATE {table} SET state_id = ("
            f"  SELECT s.id FROM character_states s"
            f"  WHERE s.character_id = {table}.{owner_col} AND s.is_default = 1 LIMIT 1)"
            f" WHERE state_id = 0 AND EXISTS (SELECT 1 FROM character_states s"
            f"  WHERE s.character_id = {table}.{owner_col} AND s.is_default = 1)")
    # 7) 角色历史快照回填默认状态 id（旧快照可正常按状态回滚）
    conn.execute(
        "UPDATE version_snapshots SET state_id = ("
        "  SELECT s.id FROM character_states s"
        "  WHERE s.character_id = version_snapshots.target_id AND s.is_default = 1 LIMIT 1)"
        " WHERE target_type = 'character' AND state_id = 0 AND EXISTS ("
        "  SELECT 1 FROM character_states s"
        "  WHERE s.character_id = version_snapshots.target_id AND s.is_default = 1)")
    # 8) 关系/好感目标状态升级：to_state_id=0 的存量行回填为对方角色默认状态 id
    #    （对方角色已彻底删除则保持 0，读取端按「对方默认状态」兜底展示）
    for table in ("relations", "affections"):
        conn.execute(
            f"UPDATE {table} SET to_state_id = ("
            f"  SELECT s.id FROM character_states s"
            f"  WHERE s.character_id = {table}.to_id AND s.is_default = 1 LIMIT 1)"
            f" WHERE (to_state_id = 0 OR to_state_id IS NULL) AND EXISTS ("
            f"  SELECT 1 FROM character_states s"
            f"  WHERE s.character_id = {table}.to_id AND s.is_default = 1)")
    # 9) 世界观多图集升级：旧平铺配图（images JSON 数组）迁入「默认图集」（幂等，可重复执行）
    #    对每个「images 数组非空且无任何图集」的条目创建「默认图集」，
    #    再把 JSON 中的路径逐张转为 world_images 行（caption 空、sort_order 按原数组顺序）。
    #    images 旧列保留不再读写（显示端只读新表，回滚安全）。
    conn.execute(
        "INSERT INTO world_albums(world_id, name, note, sort_order, created_at, updated_at)"
        " SELECT DISTINCT w.id, '默认图集', NULL, 0,"
        "        datetime('now','localtime'), datetime('now','localtime')"
        " FROM world_entries w"
        " WHERE w.deleted = 0 AND w.images IS NOT NULL AND w.images != '[]'"
        "   AND NOT EXISTS (SELECT 1 FROM world_albums a"
        "                   WHERE a.world_id = w.id AND a.deleted = 0)")
    rows = conn.execute(
        "SELECT id, images FROM world_entries"
        " WHERE deleted = 0 AND images IS NOT NULL AND images != '[]'").fetchall()
    for wid_, raw in rows:
        try:
            paths = json.loads(raw or "[]")
        except (ValueError, TypeError):
            continue
        if not isinstance(paths, list) or not paths:
            continue
        alb = conn.execute(
            "SELECT id FROM world_albums WHERE world_id=? AND deleted=0"
            " ORDER BY sort_order, id LIMIT 1", (wid_,)).fetchone()
        if not alb:
            continue
        # 仅迁移尚未入表（新迁移）的路径，保证幂等：已存在的路径跳过
        existing = {r[0] for r in conn.execute(
            "SELECT path FROM world_images WHERE world_id=? AND deleted=0", (wid_,)).fetchall()}
        base = conn.execute(
            "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM world_images WHERE world_id=?",
            (wid_,)).fetchone()[0]
        for i, p in enumerate(paths):
            if not p or p in existing:
                continue
            conn.execute(
                "INSERT INTO world_images(world_id, album_id, path, caption, sort_order)"
                " VALUES(?,?,?,?,?)", (wid_, alb["id"], p, "", base + i))


def _upgrade_affection_defaults(conn):
    """好感度设置默认值升级（幂等）：好感度数值范围扩展为 -100~100 并新增「恋人」分组后，
    存量库中可能保存着与旧默认值完全相同的 affect_bins / affect_groups（用户从未自定义）。
    仅当存量值与旧默认「逐字节一致」时才升级为新默认，绝不覆盖用户的真实自定义内容。"""
    OLD_BINS = ('[{"label":"低好感","min":1,"max":30,"color":"#5b88a5"},'
                '{"label":"普通","min":31,"max":50,"color":"#8a9b6e"},'
                '{"label":"友好","min":51,"max":70,"color":"#d9a13f"},'
                '{"label":"亲密","min":71,"max":100,"color":"#c96a4e"}]')
    NEW_BINS = ('[{"label":"厌恶","min":-100,"max":-1,"color":"#47617c"},'
                '{"label":"低好感","min":0,"max":30,"color":"#5b88a5"},'
                '{"label":"普通","min":31,"max":50,"color":"#8a9b6e"},'
                '{"label":"友好","min":51,"max":70,"color":"#d9a13f"},'
                '{"label":"亲密","min":71,"max":100,"color":"#c96a4e"}]')
    OLD_GROUPS = '["家人","朋友","同事","敌人","其他"]'
    NEW_GROUPS = '["家人","恋人","朋友","同事","敌人","其他"]'
    for key, old, new in (("affect_bins", OLD_BINS, NEW_BINS),
                          ("affect_groups", OLD_GROUPS, NEW_GROUPS)):
        row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        if row and (row[0] or "").strip() == old:
            conn.execute("UPDATE settings SET value=? WHERE key=?", (new, key))


def init_db():
    """初始化数据库：建表 + 存量迁移 + 回滚日志模式 + 写入默认设置（幂等，重启安全）"""
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row   # 迁移代码按列名取值（如 alb["id"]），必须启用 Row
    try:
        # 回滚日志（DELETE）而非 WAL：WAL 依赖 -shm 共享内存映射，在部分 Windows 环境
        # （杀软 / 同步盘 / 异常退出后的残留 -shm）下映射不可靠，并发写会抛
        # attempt to write a readonly database 且 busy_timeout 无法吸收（E2E 实测稳定复现）。
        # 单用户本地库用 DELETE + busy_timeout 足够：并发写等待 5s，读请求在写期间
        # 短暂排队。切换模式会顺带 checkpoint 并清理遗留的 -wal/-shm 文件。
        conn.execute("PRAGMA busy_timeout = 5000")
        conn.execute("PRAGMA journal_mode = DELETE")
        conn.executescript(SCHEMA)
        _migrate_legacy_db(conn)                    # 存量库：补软删除字段（全新库为空操作）
        conn.executemany(
            "INSERT OR IGNORE INTO settings(key, value) VALUES(?, ?)",
            DEFAULT_SETTINGS)
        _upgrade_affection_defaults(conn)           # 存量库：旧默认好感区间/分组升级（仅未自定义时）
        conn.commit()
    finally:
        conn.close()