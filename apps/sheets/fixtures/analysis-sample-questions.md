# 复杂表格分析示例数据

文件：[analysis-sample.xlsx](./generated/analysis-sample.xlsx)

## 工作表

- **Sales**：`A1:G121`，表头为 `Region, Product, Month, Sales, Units, Manager, Note`；120 条数据。第 45、87 行手动隐藏，并设置了 AutoFilter `A1:G121`。
- **BigSales**：`A1:F12001`，12,000 行数据，用于测试超过透视表 10,000 行上限时的本地分析。
- **Targets**：`A1:B5`，各区域目标，用于后续多表关联测试。

## 可用于验收的问题

1. 按 Region 汇总 Sales，并给出订单数、平均销售额、去重产品数，按销售额降序排序。
2. 只看 Sales >= 100 且 Note 非空的记录，按 Product 汇总 Sales 和 Units。
3. 按 Region × Month 做交叉汇总（query_table 可做分组；交叉表可由两次 groupBy 或结果表在前端展示）。
4. 计算整体 Sales 的中位数、P90、P95 和样本标准差。
5. 查询 BigSales 中 Region 和 Product 的组合明细汇总：按 Region、Product、CustomerType 分组，输出金额、数量、金额占比所需的分子与总量。
6. 找出 Sales 表的重复 Note / 重复产品-月份组合（count 分组后按 count 降序）。
7. 验证隐藏行：默认统计跳过第 45、87 行；显式 `includeHiddenRows:true` 时把它们计入。
8. 把查询结果写入汇总工作表，再配图或生成透视表；验证原表不被修改、撤销与保存正常。
9. 用 SQL 把 Sales 与 Targets 按 Region 关联，输出区域销售额与目标、完成率。
10. 用 SQL 窗口函数按 Region 给 Product 排名，并计算 Region 内的累计销售额。

## query_table 示例调用（由 AI 生成工具调用）

```json
{
  "range": "A1:G121",
  "filters": [{"column": "Sales", "op": "gte", "value": 100}],
  "groupBy": ["Region"],
  "metrics": [
    {"op": "sum", "column": "Sales", "as": "Revenue"},
    {"op": "count", "as": "Orders"},
    {"op": "avg", "column": "Sales", "as": "AvgSale"},
    {"op": "countDistinct", "column": "Product", "as": "Products"}
  ],
  "sort": [{"key": "Revenue", "dir": "desc"}],
  "limit": 20
}
```

（实际工具调用用 `sheetId` 字段指定工作表，`range` 只写 `A1:G121`。）

## query_sql 示例调用

```json
{
  "range": "A1:G121",
  "sql": "SELECT Region, SUM(Sales) AS total FROM data WHERE Sales >= 100 GROUP BY Region ORDER BY total DESC",
  "limit": 50
}
```

跨表关联需要把第二张表注册进 `tables`（上面例子里 sheetId 需从 get_workbook_context 取得）：

```json
{
  "range": "A1:G121",
  "sql": "SELECT d.Region, SUM(d.Sales) AS sales, t.Target FROM data d JOIN targets t ON d.Region = t.Region GROUP BY d.Region, t.Target ORDER BY sales DESC",
  "tables": [{ "name": "targets", "range": "A1:B5", "sheetId": "targets-sheet-id" }]
}
```

在示例数据上，第一段 SQL（跳过第 45、87 行隐藏行）得到的区域销售额为：North 21813.88、West 21450.93、East 19881.71、South 16321.67。本地 SQL 由随应用打包的 DuckDB WASM 引擎执行，无需安装数据库服务。

## run_analysis_script 示例调用

需要自定义逻辑（相关性、回归、预测、复杂清洗/分群）时使用本地 JavaScript 分析脚本，脚本在隔离 Web Worker 中运行：

```json
{
  "range": "A1:G121",
  "script": "const { columns, rows } = tables.data; const r = columns.indexOf('Region'); const s = columns.indexOf('Sales'); const totals = {}; for (const row of rows) { if (typeof row[s] === 'number' && row[s] >= 100) totals[row[r]] = (totals[row[r]] || 0) + row[s]; } return { columns: ['Region', 'total'], rows: Object.entries(totals).sort((a, b) => b[1] - a[1]) };"
}
```

该脚本跳过隐藏行后得到与上方 SQL 相同的区域销售额；10 秒内结束、返回行数最多 200，输入总单元格最多 300,000。脚本不能写工作簿，结果再由 propose_operations 写回。

## run_python_analysis 示例调用

需要 pandas 等 Python 能力时，脚本在隔离 Web Worker 的 Pyodide 运行时中执行（pandas/numpy 已随应用打包，无需安装 Python）：

```json
{
  "range": "A1:G121",
  "script": "df = frames['data']\nout = df[df['Sales'] >= 100].groupby('Region', as_index=False)['Sales'].sum()\nreturn {'columns': ['Region', 'total'], 'rows': out.values.tolist()}"
}
```

脚本获得 `tables`、`frames`（pandas.DataFrame）和 `pd`；可返回 `{columns, rows}`、DataFrame、行数组/对象或标量。60 秒超时包含 Pyodide 与 pandas 启动；同样跳过隐藏行、最多 200 行、合计 300,000 输入单元格。

## 把结果直接写回工作表

`query_table`、`query_sql`、`run_analysis_script`、`run_python_analysis` 都可加可选参数：

```json
{
  "output": { "sheetName": "Summary_Check", "cell": "A1", "createSheet": true }
}
```

工具会先计算结果，再把表头 + 数据行以静态值写入目标工作表（缺省 Analysis!A1，不存在时自动创建）。写入走 `propose_operations` 同一校验/撤销路径：新表需要两步撤销（建表 + 写值），已有表一步撤销；写入失败会返回错误。

还可加 `chart`，在写入完成后从汇总表自动创建图表：

```json
{
  "output": {
    "sheetName": "Summary_Check",
    "cell": "A1",
    "chart": { "type": "column", "title": "Sales by region (USD)", "anchorCell": "E2" }
  }
}
```

`chart.type` 支持 column/bar/line/area/pie/doughnut/scatter/radar/combo；默认取第一列分类 + 第一列数值系列，`columns` 可显式指定 2–13 列。图表在数值写入后的单独批次创建，多一步撤销。

还可加 `style` 与写入批次一起格式化汇总表（默认表头加粗、#D6E4F0 浅色填充、数值右对齐、按内容自适应列宽）：

```json
{
  "style": {
    "headerBold": true,
    "headerFillColor": "#D6E4F0",
    "numberFormat": "#,##0.00",
    "freezeHeader": true,
    "autoWidth": true
  }
}
```

## 已知边界

- 当前支持声明式 query_table、只读 DuckDB SQL（query_sql）、本地 JavaScript 分析脚本（run_analysis_script）与本地 Python/pandas 分析脚本（run_python_analysis）。
- 行/列结构性修改后，导入文件的查询需要先保存或回退；新增工作表在保存前即可查询。
- 隐藏/筛选行默认不计入；需要包含时显式传 `includeHiddenRows:true`。
- 日期单元格的筛选/分组按其底层单元格值比较；若文件使用日期序列号，先确认读取值类型。
