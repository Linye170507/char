# -*- coding: utf-8 -*-
"""
app.py —— 应用入口（薄壳）。

重构说明（原单文件 7000+ 行已按层拆分）：
  · core.py          ：基础设施（常量 / 配置 / 鉴权装饰器 / 通用工具）+ 业务服务层；
  · routes/*.py      ：按功能域拆分的 Blueprint 路由层（页面 / 角色 / 世界观 / 合集 / 关系 / 好感 / 系统）；
  · services 划分    ：core 内按区块组织的业务函数即服务层（backup / recycle / versions /
                       dashboard / study 等），路由层只做参数解析与响应封装；
  · 本文件           ：保留 `python app.py` 启动方式与 `import app` 兼容导出（历史脚本 / 测试引用）。
                       `python app.py --serve` 为生产启动（Waitress，分享/长期运行用）。
"""
import os
import sys

import core as _core

app = _core.app

# —— 向后兼容：`import app` 侧仍可按原名访问全部公共与私有设施（历史测试 / 脚本）——
for _n in dir(_core):
    if not _n.startswith("__"):
        globals().setdefault(_n, getattr(_core, _n))

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    # 打包环境（PyInstaller exe）强制生产分支：无调试页与开发服务器横幅；
    # 源码环境维持原样——仅 --serve（或环境变量 OC_MODE=prod）才切生产模式
    prod = bool(getattr(sys, "frozen", False)) or "--serve" in sys.argv \
        or os.environ.get("OC_MODE", "").lower() == "prod"
    if prod:
        # 生产模式（分享给他人 / 长期运行）：Waitress 多线程 WSGI 服务器——
        # 无 Werkzeug 开发服务器横幅与调试页，一次执行启动任务（无重载器，天然单次）
        from waitress import serve
        _core.startup_tasks()
        print(f"\n  角色档案展柜管理系统已启动（生产模式）\n  请用浏览器访问: http://127.0.0.1:{port}\n")
        serve(app, host="127.0.0.1", port=port, threads=8)
    else:
        debug = True
        # debug 重载器下仅在实际服务子进程执行启动任务（数据体检 + 自动备份），避免重复执行
        if not debug or os.environ.get("WERKZEUG_RUN_MAIN") == "true":
            _core.startup_tasks()
        print(f"\n  角色档案展柜管理系统已启动\n  请用浏览器访问: http://127.0.0.1:{port}\n")
        app.run(host="127.0.0.1", port=port, debug=debug, threaded=True)
