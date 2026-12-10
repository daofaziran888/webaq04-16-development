import type { EntryRow } from '@/data/types'

export const MODULE = 'plan'
export const ENTITY = '巡线安排'
export const NAME = '巡线安排'
export const OPERATION_TERM = "制定计划"
export const FIELDS = [
  "区段编号",
  "计划日期",
  "巡线人员",
  "登记编号",
  "负责人",
  "待办状态",
  "待办归属",
  "关联回执",
  "生效版本",
  "附注",
]
export const REQUIRED_FIELDS = ["区段编号", "计划日期", "巡线人员"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]

// 安排待办的经办状态：签收交接后生成待办，实际接手人办结后归档。
export const TODO_ORDER = ["无待办", "待办理", "已办结"]
export const ACTION_RULES: Record<string, string> = {
  "制定计划": "已确认",
  "提交确认": "待确认",
  "撤回记录": "已撤回",
}

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 这笔安排当前是否存在需要实际接手人办理的待办。 */
export function hasOpenTodo(row: EntryRow): boolean {
  return String(row['待办状态'] ?? '无待办') === '待办理'
}

/** 只有待办归属本人、且持有效凭据的实际接手人能办理；其他班组只读。 */
export function canHandle(row: EntryRow, person: string, credentialId: string): { ok: boolean; reason: string } {
  if (!hasOpenTodo(row)) {
    return { ok: false, reason: '该巡线安排没有待办理的巡线安排待办' }
  }
  if (String(row['待办归属'] ?? '').trim() !== person.trim()) {
    return { ok: false, reason: `这笔待办归属「${row['待办归属']}」，当前经办「${person}」只能查看，不能代签代办理` }
  }
  if (!credentialId) {
    return { ok: false, reason: '缺少有效经办凭据，可按生效的真实转交记录补齐凭据后再办理' }
  }
  return { ok: true, reason: '' }
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
