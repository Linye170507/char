# -*- mode: python ; coding: utf-8 -*-
# PyInstaller 打包配置（单文件 exe）。
# 构建：python -m PyInstaller --noconfirm oc_archive.spec  →  dist\角色档案展柜.exe
# 说明：
#   · datas 只声明只读资源（css/js/vendor/favicon/templates）；data/、static/uploads/、
#     backups/ 一律不打包——它们由 exe 首次运行时在其所在目录自动创建，属用户数据。
#   · exe 运行时强制生产模式（app.py 的 frozen 分支）：Waitress 服务器、无调试页。
a = Analysis(
    ['app.py'],
    pathex=[],
    binaries=[],
    datas=[
        ('static\\css', 'static\\css'),
        ('static\\js', 'static\\js'),
        ('static\\vendor', 'static\\vendor'),
        ('static\\favicon.ico', 'static'),
        ('templates', 'templates'),
    ],
    hiddenimports=['waitress',
                   'routes', 'routes.pages', 'routes.characters', 'routes.world',
                   'routes.collections', 'routes.relations', 'routes.affections',
                   'routes.misc', 'routes.system'],   # routes 经 importlib 动态导入，静态分析不可见，必须显式声明
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='角色档案展柜',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
