# 分页文件夹选择回归

`folder-selection.cjs` 使用 Playwright 驱动实际 Luker 页面，读取本仓库的 `script.js` 和 `style.css`，通过原生主题接口验证批量解散的实际结果。

## 运行环境

- Node.js 与可解析的 `playwright` 模块。可使用已有测试环境的 `NODE_PATH`，或在测试依赖目录安装 Playwright。
- 已安装本插件的隔离 Luker `2.11.0-beta.2` 实例。使用独立数据目录，勿指向日常使用的服务。
- Playwright Chromium，或通过 `THEME_MANAGER_CHROME` 指定本机 Chrome 可执行文件。

在仓库根目录运行以下 PowerShell 命令。将地址替换为隔离实例地址。

```powershell
$env:THEME_MANAGER_TEST_URL = 'http://127.0.0.1:18762/'
node tests/folder-selection.cjs
```

如需验证其他源码副本，可将 `THEME_MANAGER_SOURCE_ROOT` 指向同时包含 `script.js` 和 `style.css` 的目录。默认使用当前仓库源码。

## 验证内容

- 创建三个文件夹、每个文件夹六套测试主题，每页显示四套，覆盖同一文件夹跨页显示与多个文件夹跨页选择。
- 翻页返回后同时检查文件夹复选框和标题高亮，并验证取消选择后再次重建仍保持未选中。
- 搜索、分类筛选和每页数量触发列表重建后，文件夹选择仍保持一致。
- 取消批量解散时保留主题及选择。确认解散时，只处理仍选中的文件夹，包含该文件夹其他页的全部主题。
- 被取消选择的文件夹保持不变，解散结束后的可见选择状态清空，退出再进入批量模式不会残留隐藏选择。
- 切换手机、桌面视口后重新分页，选择状态仍一致，运行期间无 `pageerror`。

测试主题带唯一前缀，结束时清理本次测试主题并恢复原设置。测试中断可能留下该前缀的数据，应在隔离实例中处理。
