# 四个界面的自然语言全覆盖（执行计划 + 决策记录）

目标：文档 / PDF / 表格 / 演示四个界面里，**一句话描述 = 功能完成**；只有「本质上没有默认值」的参数才允许追问一次。图片界面暂缓。

## 已确认的产品决策

| 问题 | 决定 |
|---|---|
| 无打印机 | **不算降级**：弹选择让用户选（导出 PDF / 换打印机 / 取消），不静默替换 |
| 缺失且无默认值的参数 | 允许**追问一次**（份数、双面、选哪个对象…），有默认值的直接执行 |
| 改完是否保存 | **自动保存到当前文件**；保存有历史记录，出问题用撤销/回滚解决 |

## 现状基线（`tools/check-ai-coverage.mjs`）

```
| app    | UI commands | renderer can execute | dedicated tools |
| docs   | 391         | 385                  | 40              |
| slides | 173         | 175                  | 17              |
| sheets | 99          | 99                   | 18              |
| pdf    | —           | —                    | 46              |
```

基线只说明「渲染层能执行多少命令」，**不代表 Agent 能触达**。当前四个界面里：

- 打印：全部只能「打开对话框」，没有一条能一句话出成品
- 查找替换：docs/sheets/slides 有 UI、pdf 只有 `search_text`，都没有进工具集
- 覆盖率：命令与工具之间没有映射表，无法判定缺口

## 阶段

| 阶段 | 内容 | 完成标志 |
|---|---|---|
| P0 | 本文件 + `check-ai-coverage.mjs` 基线 | ✅ 已建立 |
| P1 | 文档：`run_docs_command`（391 条）+ `print_document` + `find_replace` + 命令→工具映射表（门禁失败即缺口） | 文档 10 条一句话验收通过 |
| P2 | PDF：`print_document`（复用 `printPdf` 直达 spool）+ `save_as` + `find_replace` 能力边界 | PDF 验收通过 |
| P3 | 表格：命令总线 + 打印（`assemblePrintHtml`）+ 查找替换（Univer find-replace）+ 图表/条件格式/透视参数化 | 表格验收通过 |
| P4 | 演示：命令总线（173）+ 打印/导出 PDF + 查找替换 + 主题/母版/动画 | 演示验收通过 |
| P5 | 每个界面 10 条一句话 e2e + 覆盖率报告 + 门禁止回归 | 全绿 |

## 打印契约（四界面共用）

```
print_document({
  printer?, copies=1, pages='all'|'1-3'|{from,to},
  duplex='simple'|'short'|'long', paper='A4'|…, orientation, color, scale='fit',
})
```

- 有打印机：直接 spool，回报任务/产物
- 无打印机：**弹选择**（导 PDF / 换打印机 / 取消），按用户的选择继续 —— 不回落到「自己决定导出 PDF」

## 查找替换契约

```
find_replace({ find, replace, scope='document'|'selection', all=true,
               regex=false, caseSensitive=false, wholeWord=false })
```

返回替换次数；0 次明确说明「没有找到」。PDF 若引擎不支持正文替换，工具必须回报能力边界，不得假装完成。

## 门禁

P1 起，`tools/check-ai-coverage.mjs` 增加每个 app 的**命令→工具映射表**：任何命令缺映射即失败，`planned: true` 与显式例外（写明理由）才排除。
