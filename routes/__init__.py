# -*- coding: utf-8 -*-
"""routes 包 —— 按功能域拆分的 Blueprint 路由层（由重构引入）。

各子模块自带 Blueprint；本包提供统一注册入口。注册顺序无关（路径均唯一），
新域只需：新增 routes/<域>.py（复用文件头模板）并加入 MODULES 列表。
"""
import importlib

MODULES = ["pages", "characters", "world", "collections", "relations",
           "affections", "misc", "system"]


def register_routes(app):
    """把全部域路由 Blueprint 注册到 Flask 应用（路径与原单文件版完全一致）。"""
    for name in MODULES:
        mod = importlib.import_module(f"routes.{name}")
        app.register_blueprint(mod.bp)
