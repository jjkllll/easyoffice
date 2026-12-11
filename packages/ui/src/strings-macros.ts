import type { Lang } from '@easyoffice/i18n'

/**
 * Labels for the shared macro bar and editor. Only zh and en ship translated:
 * the rest of the suite's languages fall back to English through
 * `macroLabels()` rather than carrying machine translations of a settings-level
 * control. Add a language here when someone reviews it.
 */
export interface MacroLabels {
  bar: string
  run: string
  cancel: string
  manage: string
  retryFailed: string
  running: string
  applied: string
  failed: string
  cancelled: string
  chooseFolder: string
  confirmTitle: string
  confirmBody: string
  confirmDestructive: string
  title: string
  newMacro: string
  dryRun: string
  save: string
  remove: string
  deleted: string
  close: string
  history: string
  capRef: string
  builtin: string
  saved: string
  invalid: string
  commented: string
  lines: string
  needsInputs: string
  noDryRun: string
}

const en: MacroLabels = {
  bar: 'Macros',
  run: 'Run',
  cancel: 'Cancel',
  manage: 'Manage macros…',
  retryFailed: 'Retry {n} failed',
  running: 'Running',
  applied: 'Done: {n} step(s), {c} change(s)',
  failed: 'Failed: {why}',
  cancelled: 'Cancelled.',
  chooseFolder: 'Choose folder…',
  confirmTitle: 'Run this macro?',
  confirmBody: 'It runs {n} step(s).',
  confirmDestructive:
    'This macro can make destructive changes; the editor Undo is the only way back.',
  title: 'Macros',
  newMacro: 'New macro',
  dryRun: 'Dry run',
  save: 'Save',
  remove: 'Delete',
  deleted: 'Deleted.',
  close: 'Close',
  history: 'Previous versions',
  capRef: 'Capability reference',
  builtin: 'builtin',
  saved: 'Saved.',
  invalid: 'Fix the errors before saving.',
  commented: 'Comment check',
  lines: 'lines',
  needsInputs: 'This macro asks for inputs at run time.',
  noDryRun: 'This app has no dry run.',
}

const zh: MacroLabels = {
  bar: '宏',
  run: '运行',
  cancel: '取消',
  manage: '管理宏…',
  retryFailed: '重跑失败项（{n}）',
  running: '正在运行',
  applied: '完成：{n} 步，修改 {c} 处',
  failed: '失败：{why}',
  cancelled: '已取消。',
  chooseFolder: '选择文件夹…',
  confirmTitle: '运行这个宏？',
  confirmBody: '将执行 {n} 步。',
  confirmDestructive: '该宏可能做出破坏性修改，只能靠编辑器撤销回退。',
  title: '宏',
  newMacro: '新建宏',
  dryRun: '试运行',
  save: '保存',
  remove: '删除',
  deleted: '已删除。',
  close: '关闭',
  history: '历史版本',
  capRef: '能力参考',
  builtin: '内置',
  saved: '已保存。',
  invalid: '请先修正错误再保存。',
  commented: '注释检查',
  lines: '行',
  needsInputs: '该宏在运行时需要填参数，请直接运行。',
  noDryRun: '该界面暂不支持试运行。',
}

const DICTS: Partial<Record<Lang, MacroLabels>> = { zh, 'zh-TW': zh, en }

/** Labels for one UI language; anything not translated reads English. */
export function macroLabels(lang: string | undefined): MacroLabels {
  return DICTS[(lang ?? 'en') as Lang] ?? en
}

/** Fill {name} placeholders; a missing param renders empty instead of "undefined". */
export function macroFill(template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => params[name] ?? '')
}
