import { test, expect } from '@playwright/test'
import { join } from 'node:path'
import { launchShell, closeAndSaveVideo, waitForPageWithUrl } from './helpers'

const fixture = join(__dirname, '../apps/sheets/fixtures/generated/analysis-sample.xlsx')

/** Real Electron, real renderer, real DuckDB WASM worker; only the model is scripted. */
test('Sheets local DuckDB SQL analysis runs without a database server', async () => {
  test.setTimeout(180_000)
  const launched = await launchShell({ onboardingSeen: true, lang: 'en', videoDir: 'sheets-ai-sql' })
  const { app } = launched
  try {
    await app.evaluate(({ ipcMain }) => {
      const script = [
        {
          toolCall: {
            id: 'call-sql',
            name: 'query_sql',
            input: {
              range: 'A1:G121',
              sql: 'SELECT Region, SUM(Sales) AS total FROM data WHERE Sales >= 100 GROUP BY Region ORDER BY total DESC',
            },
          },
        },
        {
          toolCall: {
            id: 'call-sql-cte',
            name: 'query_sql',
            input: {
              range: 'A1:G121',
              sql: "WITH ranked AS (SELECT Region, Product, SUM(Sales) AS total, RANK() OVER (PARTITION BY Region ORDER BY SUM(Sales) DESC) AS rn FROM data WHERE Sales >= 100 GROUP BY Region, Product) SELECT 'CTE_WINDOW_OK' AS marker, COUNT(*) AS groups, MAX(rn) AS max_rank FROM ranked",
            },
          },
        },
        {
          toolCall: {
            id: 'call-script',
            name: 'run_analysis_script',
            input: {
              range: 'A1:G121',
              script:
                "const { columns, rows } = tables.data; const r = columns.indexOf('Region'); const s = columns.indexOf('Sales'); const totals = {}; for (const row of rows) { if (typeof row[s] === 'number' && row[s] >= 100) totals[row[r]] = (totals[row[r]] || 0) + row[s]; } return { columns: ['marker', 'Region', 'total'], rows: Object.entries(totals).sort((a, b) => b[1] - a[1]).map(([region, total]) => ['SCRIPT_OK', region, total]) };",
            },
          },
        },
        {
          toolCall: {
            id: 'call-python',
            name: 'run_python_analysis',
            input: {
              range: 'A1:G121',
              script:
                "import js as _js\ndf = frames['data']\nout = df[df['Sales'] >= 100].groupby('Region', as_index=False)['Sales'].sum()\nreturn {'columns': ['marker', 'Region', 'total', 'probe'], 'rows': [['PYTHON_OK', row['Region'], float(row['Sales']), 'web=' + str(getattr(_js, 'fetch', 'none'))] for _, row in out.iterrows()]}",
              output: { sheetName: 'Python_Check', cell: 'B2' },
            },
          },
        },
        {
          toolCall: {
            id: 'call-probe',
            name: 'run_analysis_script',
            input: {
              range: 'A1:B2',
              script:
                "return 'fetch=' + (function () {}).constructor('return typeof fetch')()",
            },
          },
        },
        {
          toolCall: {
            id: 'call-write',
            name: 'query_table',
            input: {
              range: 'A1:G121',
              groupBy: ['Region'],
              metrics: [
                { op: 'sum', column: 'Sales', as: 'total' },
                { op: 'count', as: 'n' },
              ],
              sort: [{ key: 'total', dir: 'desc' }],
              output: {
                sheetName: 'Summary_Check',
                cell: 'A1',
                style: {
                  headerBold: true,
                  headerFillColor: '#D6E4F0',
                  numberFormat: '#,##0.00',
                  freezeHeader: true,
                  autoWidth: true,
                },
                chart: { type: 'column', title: 'Sales by region (USD)', anchorCell: 'E2' },
              },
            },
          },
        },
        {
          toolCall: {
            id: 'call-batch',
            name: 'run_analysis_script',
            input: {
              range: 'A1:B2',
              limit: 200,
              script:
                "const cols = Array.from({ length: 20 }, (_, c) => 'c' + c); const rows = Array.from({ length: 120 }, (_, r) => Array.from({ length: 20 }, (_, c) => r * 20 + c)); return { columns: cols, rows };",
              output: { sheetName: 'Batch_Check', cell: 'A1' },
            },
          },
        },
        { text: 'Done.' },
      ]
      let index = 0
      ipcMain.removeHandler('ai:stream')
      ipcMain.handle('ai:stream', (event, request: { requestId: string }) => {
        const step = script[Math.min(index++, script.length - 1)]!
        const toolMessages = ((request as { messages?: Array<{ role?: string }> }).messages ?? []).filter(
          (message) => message.role === 'tool',
        )
        const toolResults = (
          (request as {
            messages?: Array<{
              role?: string
              results?: Array<{ id?: string; name?: string; output?: string; isError?: boolean }>
            }>
          }).messages ?? []
        ).flatMap((message) => (message.role === 'tool' ? (message.results ?? []) : []))
        const outputOf = (id: string): string =>
          toolResults
            .filter((result) => result.id === id && !result.isError)
            .map((result) => result.output ?? '')
            .join('\n')
        const sqlOutput = outputOf('call-sql')
        const checks: Array<[string, boolean]> = [
          [
            'sql',
            sqlOutput.includes('Local DuckDB SQL analysis') && sqlOutput.includes('21813.88'),
          ],
          ['cte', outputOf('call-sql-cte').includes('CTE_WINDOW_OK')],
          ['script', outputOf('call-script').includes('SCRIPT_OK')],
          ['python', outputOf('call-python').includes('PYTHON_OK')],
          ['pythonFetch', outputOf('call-python').includes('web=none')],
          [
            'pythonWrite',
            outputOf('call-python').includes('Wrote analysis result') &&
              outputOf('call-python').includes('Python_Check'),
          ],
          ['jsFetch', outputOf('call-probe').includes('fetch=undefined')],
          [
            'summaryWrite',
            outputOf('call-write').includes('Summary_Check') &&
              outputOf('call-write').includes('Wrote analysis result') &&
              outputOf('call-write').includes('Added column chart'),
          ],
          [
            'batchWrite',
            outputOf('call-batch').includes('Batch_Check') &&
              outputOf('call-batch').includes('120 data rows x 20 columns') &&
              outputOf('call-batch').includes('2 written-value batches'),
          ],
        ]
        const missingChecks = checks.filter(([, ok]) => !ok).map(([name]) => name).join(',')
        const toolOutputOk = missingChecks === ''
        const sandboxProbe = {
          script: toolResults.find((result) => result.id === 'call-script'),
          probe: toolResults.find((result) => result.id === 'call-probe'),
        }
        const send = (chunk: Record<string, unknown>) => {
          if (!event.sender.isDestroyed()) event.sender.send('ai:stream-chunk', chunk)
        }
        setTimeout(() => {
          if ('toolCall' in step && step.toolCall) {
            send({ requestId: request.requestId, type: 'tool-call', toolCall: step.toolCall })
          } else {
            send({
              requestId: request.requestId,
              type: 'delta',
              text:
                index === 1 || !('toolCall' in step)
                  ? (toolOutputOk
                      ? 'SQL_RESULT_OK'
                      : 'SQL_RESULT_MISSING:' +
                        missingChecks +
                        ' ' +
                        JSON.stringify(toolMessages.at(-1)).slice(0, 800) +
                        ' ' +
                        JSON.stringify(sandboxProbe).slice(0, 1600))
                  : step.text,
            })
          }
          send({ requestId: request.requestId, type: 'done' })
        }, 30)
      })
    })
    await launched.page.evaluate((path) => window.aiOffice.openPath(path), fixture)
    const sheets = await waitForPageWithUrl(app, '://sheets/')
    await sheets.waitForFunction(() => document.body.textContent?.includes('BigSales'), null, { timeout: 60_000 })
    const composer = sheets.locator('.ai-input-box textarea')
    if ((await composer.count()) === 0 || !(await composer.isVisible())) {
      const expand = sheets.locator('.expand-copilot')
      if ((await expand.count()) > 0) await expand.first().click()
    }
    await expect(composer).toBeVisible({ timeout: 30_000 })
    await composer.fill('Analyze sales by region.')
    await composer.press('Enter')
    const chat = sheets.locator('.ai-chat')
    await expect(chat).toContainText('SQL_RESULT_OK', { timeout: 150_000 })
    await expect(chat).not.toContainText('SQL_RESULT_MISSING')
    await expect.poll(async () => sheets.locator('body').innerText()).toContain('Summary_Check')
  } finally {
    await closeAndSaveVideo(launched, 'sheets-ai-sql')
  }
})
