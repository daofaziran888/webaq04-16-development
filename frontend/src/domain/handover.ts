import type { EntryRow } from '@/data/types'

export const MODULE = 'handover'
export const ENTITY = '巡线交接'
export const NAME = '巡线交接'
export const OPERATION_TERM = "确认交接"
export const FIELDS = [
  "交出人员",
  "接手人员",
  "交接区段",
  "登记编号",
  "绑定计划编号",
  "负责人",
  "领取状态",
  "实际接手人",
  "关联回执",
  "生效版本",
  "附注",
]
export const REQUIRED_FIELDS = ["交出人员", "接手人员", "交接区段"]

// 记录主状态沿用通用台账；领取状态描述这笔交接的经办归属生命周期。
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const CLAIM_ORDER = ["待领取", "已签收", "已转交"]
export const ACTION_RULES: Record<string, string> = {
  "确认交接": "已确认",
  "提交确认": "待确认",
  "撤回记录": "已撤回",
}

// 交接区段与安排的绑定字段：只按登记编号精确匹配，绝不拿区段顶替登记编号。
export const PLAN_REG_FIELD = "登记编号"
export const PLAN_SEGMENT_FIELD = "区段编号"
export const HANDOVER_SEGMENT_FIELD = "交接区段"
export const HANDOVER_BIND_FIELD = "绑定计划编号"

export function validate(values: Record<string, string>): string[] {
  return REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

/** 候选安排：先按交接区段筛同区段，绑定仍必须由交班人显式选定登记编号。 */
export function candidatePlans(segment: string, plans: EntryRow[]): EntryRow[] {
  const seg = segment.trim()
  return plans.filter((plan) => String(plan[PLAN_SEGMENT_FIELD] ?? '').trim() === seg)
}

/** 校验选定的登记编号确实属于该区段；不自动用区段替代登记编号。 */
export function resolvePlanBinding(
  segment: string,
  planRegNo: string,
  plans: EntryRow[],
): { ok: boolean; plan?: EntryRow; reason: string } {
  const reg = planRegNo.trim()
  if (!reg) {
    return { ok: false, reason: '请先核对并显式绑定一笔巡线安排的登记编号，不能用交接区段替代' }
  }
  const plan = plans.find((item) => String(item[PLAN_REG_FIELD] ?? '').trim() === reg)
  if (!plan) {
    return { ok: false, reason: `登记编号 ${reg} 在巡线安排中不存在` }
  }
  if (String(plan[PLAN_SEGMENT_FIELD] ?? '').trim() !== segment.trim()) {
    return { ok: false, reason: `登记编号 ${reg} 不属于交接区段「${segment}」，不能绑定` }
  }
  return { ok: true, plan, reason: '' }
}

/** 待领取（可被接手人签收/被交班人转交）的判定。 */
export function isClaimable(row: EntryRow): boolean {
  return String(row.status) === '待确认' && String(row['领取状态'] ?? '待领取') === '待领取'
}

/** 已确认的归属：签收之后其他人只能查看，不允许再改动。 */
export function isOwnershipLocked(row: EntryRow): boolean {
  return String(row.status) === '已确认' && String(row['领取状态']) === '已签收'
}

/** 乐观并发：旧窗口带着领取前的版本号提交时必须被拒绝。 */
export function versionStale(row: EntryRow, expectedVersion: string): boolean {
  return String(row['生效版本'] ?? '') !== String(expectedVersion)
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
