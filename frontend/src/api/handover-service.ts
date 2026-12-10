/**
 * 巡线交接经办服务
 *
 * 在通用台账动作之外，实现按实际人员归属的签收/转交/待办流转：
 * - 接手人凭本人凭据签收，签收后归属锁定，其他班组只读；
 * - 签收必须先由交班人显式绑定一笔巡线安排（按登记编号，绝不按区段顶替）；
 * - 乐观版本号 + 回执失效机制保证并发领取只留一笔有效接手；
 * - 每次签收/转交都生成回执链，办理资格只能沿有效回执追溯。
 */
import {
  listRows,
  readReceipts,
  readSession,
  saveRows,
  writeReceipts,
  writeSession,
} from '@/data/local-store'
import * as handoverDomain from '@/domain/handover'
import * as planDomain from '@/domain/plan'
import type { ActionResult, EntryRow, HandoverReceipt, OperatorSession } from '@/data/types'

const HANDOVER_KEY = 'handover'
const PLAN_KEY = 'plan'

function nowText(): string {
  return new Date().toISOString()
}

function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
}

function bumpVersion(row: EntryRow): string {
  const current = Number(row['生效版本'] ?? '1')
  return String(Number.isFinite(current) ? current + 1 : 1)
}

function fail(message: string): ActionResult {
  return { ok: false, message }
}

type BindingResult = { ok: true; planRegNo: string } | { ok: false; planRegNo?: undefined; message: string }

function requireSession(): { session: OperatorSession } | ActionResult {
  const session = readSession()
  if (!session) {
    return fail('当前窗口没有经办凭据，请先在工作台选择经办人登录后再办理')
  }
  return { session }
}

// ============================================================
// 经办凭据：每个窗口一份，切换人员即换凭据
// ============================================================

export function currentSession(): OperatorSession | null {
  return readSession()
}

export function signIn(person: string): ActionResult {
  const name = person.trim()
  if (!name) return fail('经办人姓名不能为空')
  const session: OperatorSession = {
    person: name,
    credentialId: genId('CRED'),
    credential: `窗口经办凭据·${name}`,
    source: '窗口登录',
    issuedAt: nowText(),
  }
  writeSession(session)
  return { ok: true, message: `已切换为经办人「${name}」，凭据 ${session.credentialId} 仅在本窗口有效` }
}

export function signOut(): ActionResult {
  writeSession(null)
  return { ok: true, message: '已退出经办凭据' }
}

/** 按生效的真实转交/签收回执补齐凭据（办理前补凭据的合法路径）。 */
export function issueCredentialFromReceipt(receiptId: string): ActionResult {
  const sessionGate = requireSession()
  if (!('session' in sessionGate)) return sessionGate
  const receipt = readReceipts().find((item) => item.receiptId === receiptId)
  if (!receipt) return fail(`回执 ${receiptId} 不存在`)
  if (receipt.status !== '有效') return fail(`回执 ${receiptId} 已失效，不能据此签发凭据`)
  if (receipt.toPerson !== sessionGate.session.person) {
    return fail(`回执 ${receiptId} 的取得人是「${receipt.toPerson}」，不能替别人补齐凭据`)
  }
  const session: OperatorSession = {
    person: receipt.toPerson,
    credentialId: genId('CRED'),
    credential: `回执凭据·${receipt.toPerson}`,
    source: `按回执 ${receiptId}（${receipt.action}）补齐`,
    issuedAt: nowText(),
    sourceReceiptId: receiptId,
  }
  writeSession(session)
  return { ok: true, message: `已按有效回执 ${receiptId} 为「${receipt.toPerson}」补齐经办凭据` }
}

// ============================================================
// 绑定：交班人显式核对并绑定一笔安排，不允许区段替代登记编号
// ============================================================

export function candidatePlansFor(handoverId: number): EntryRow[] {
  const row = listRows(HANDOVER_KEY).find((item) => Number(item.id) === handoverId)
  if (!row) return []
  return handoverDomain.candidatePlans(String(row['交接区段'] ?? ''), listRows(PLAN_KEY))
}

export function bindPlan(handoverId: number, planRegNo: string): ActionResult {
  const gate = requireSession()
  if (!('session' in gate)) return gate
  const handoverRows = listRows(HANDOVER_KEY)
  const index = handoverRows.findIndex((item) => Number(item.id) === handoverId)
  if (index < 0) return fail(`没有找到编号为 ${handoverId} 的巡线交接`)
  const row = handoverRows[index]
  if (!handoverDomain.isClaimable(row)) {
    return fail('该交接已被签收或已撤回，归属已锁定，不能再改绑定')
  }
  if (String(row['交出人员'] ?? '') !== gate.session.person) {
    return fail(`只有交班人「${row['交出人员']}」能核对并绑定安排，当前经办人「${gate.session.person}」无权代操作`)
  }
  const resolved = handoverDomain.resolvePlanBinding(
    String(row['交接区段'] ?? ''),
    planRegNo,
    listRows(PLAN_KEY),
  )
  if (!resolved.ok) return fail(resolved.reason)
  const next = [...handoverRows]
  next[index] = { ...row, 绑定计划编号: planRegNo.trim(), 生效版本: bumpVersion(row) }
  saveRows(HANDOVER_KEY, next)
  return { ok: true, message: `交接 ${row['登记编号']} 已绑定巡线安排 ${planRegNo.trim()}，绑定关系需签收后才生效` }
}

// ============================================================
// 回执链
// ============================================================

function nextSequence(handoverId: number): number {
  return readReceipts().filter((item) => item.handoverId === handoverId).length + 1
}

/** 同一交接的旧有效回执一律作废，保证只有一笔有效接手。 */
function invalidatePriorReceipts(handoverId: number): HandoverReceipt[] {
  const receipts = readReceipts().map((item) =>
    item.handoverId === handoverId && item.status === '有效' ? { ...item, status: '已失效' as const } : item,
  )
  writeReceipts(receipts)
  return receipts
}

function pushReceipt(receipt: HandoverReceipt): void {
  writeReceipts([...readReceipts(), receipt])
}

export function receiptHistory(): HandoverReceipt[] {
  return readReceipts()
}

/** 追溯某次交接的完整回执链，标出当前有效、赋予资格的那一笔。 */
export function traceByHandover(handoverId: number): { chain: HandoverReceipt[]; active: HandoverReceipt | null; message: string } {
  const chain = readReceipts()
    .filter((item) => item.handoverId === handoverId)
    .sort((a, b) => a.sequence - b.sequence)
  const active = chain.find((item) => item.status === '有效') ?? null
  const handover = listRows(HANDOVER_KEY).find((item) => Number(item.id) === handoverId)
  const message = active
    ? `「${active.toPerson}」凭回执 ${active.receiptId}（${active.action}，${active.fromPerson} → ${active.toPerson}）取得 ${active.planRegNo} 的办理资格`
    : `交接 ${handover ? String(handover['登记编号'] ?? handoverId) : handoverId} 暂无有效回执`
  return { chain, active, message }
}

// ============================================================
// 签收：接手人本人凭据 + 显式绑定 + 乐观版本控制
// ============================================================

function ensureBinding(row: EntryRow): BindingResult {
  const planRegNo = String(row['绑定计划编号'] ?? '').trim()
  const resolved = handoverDomain.resolvePlanBinding(
    String(row['交接区段'] ?? ''),
    planRegNo,
    listRows(PLAN_KEY),
  )
  if (!resolved.ok) {
    return { ok: false, message: '签收前必须先核对并绑定一笔本区段巡线安排的登记编号，不能用交接区段替代登记编号' }
  }
  return { ok: true, planRegNo }
}

export function claimHandover(handoverId: number, expectedVersion: string): ActionResult {
  const gate = requireSession()
  if (!('session' in gate)) return gate
  const handoverRows = listRows(HANDOVER_KEY)
  const index = handoverRows.findIndex((item) => Number(item.id) === handoverId)
  if (index < 0) return fail(`没有找到编号为 ${handoverId} 的巡线交接`)
  const row = handoverRows[index]

  if (handoverDomain.versionStale(row, expectedVersion)) {
    return fail('该交接已被其他窗口办理过（版本已变化），请刷新后按最新归属重新操作，本次签收未生效')
  }
  if (!handoverDomain.isClaimable(row)) {
    return fail('该交接不在待领取状态，归属已锁定，不能重复签收')
  }
  if (String(row['接手人员'] ?? '') !== gate.session.person) {
    return fail(`这笔交接的接手人是「${row['接手人员']}」，当前经办人「${gate.session.person}」不能代签`)
  }
  const binding = ensureBinding(row)
  if (binding.ok === false) return binding

  const receipts = invalidatePriorReceipts(handoverId)
  const receipt: HandoverReceipt = {
    receiptId: genId('RCPT'),
    handoverId,
    sequence: nextSequence(handoverId),
    fromPerson: String(row['交出人员'] ?? ''),
    toPerson: gate.session.person,
    segment: String(row['交接区段'] ?? ''),
    planRegNo: binding.planRegNo,
    action: '签收',
    status: '有效',
    credentialId: gate.session.credentialId,
    sourceReceiptId: '',
    createdAt: nowText(),
    note: `签收交接 ${String(row['登记编号'] ?? handoverId)}，取得安排 ${binding.planRegNo} 的办理资格`,
  }
  pushReceipt(receipt)

  const nextHandoverRows = [...handoverRows]
  nextHandoverRows[index] = {
    ...row,
    status: '已确认',
    pending: false,
    领取状态: '已签收',
    实际接手人: gate.session.person,
    关联回执: receipt.receiptId,
    生效版本: bumpVersion(row),
  }
  saveRows(HANDOVER_KEY, nextHandoverRows)
  syncPlanTodo(binding.planRegNo, gate.session.person, receipt.receiptId)
  return { ok: true, message: `签收成功：${gate.session.person} 正式接手 ${receipt.segment}，安排 ${binding.planRegNo} 已生成待办，回执 ${receipt.receiptId}` }
}

/** 签收/转交生效后，把实际接手人同步到巡线安排待办。 */
function syncPlanTodo(planRegNo: string, owner: string, receiptId: string): void {
  const planRows = listRows(PLAN_KEY)
  const index = planRows.findIndex((item) => String(item['登记编号'] ?? '') === planRegNo)
  if (index < 0) return
  const plan = planRows[index]
  const next = [...planRows]
  next[index] = {
    ...plan,
    待办状态: '待办理',
    待办归属: owner,
    关联回执: receiptId,
    生效版本: bumpVersion(plan),
  }
  saveRows(PLAN_KEY, next)
}

// ============================================================
// 转交：任务仍未领取时，交班人可改派给另一名接手人
// ============================================================

export function transferHandover(handoverId: number, newTaker: string, expectedVersion: string): ActionResult {
  const gate = requireSession()
  if (!('session' in gate)) return gate
  const taker = newTaker.trim()
  if (!taker) return fail('转交必须指定新的接手人员')
  const handoverRows = listRows(HANDOVER_KEY)
  const index = handoverRows.findIndex((item) => Number(item.id) === handoverId)
  if (index < 0) return fail(`没有找到编号为 ${handoverId} 的巡线交接`)
  const row = handoverRows[index]

  if (handoverDomain.versionStale(row, expectedVersion)) {
    return fail('该交接已被其他窗口办理过（版本已变化），本次转交未生效，请刷新后重试')
  }
  if (!handoverDomain.isClaimable(row)) {
    return fail('该交接已被签收，归属已锁定，不能再转交')
  }
  if (String(row['交出人员'] ?? '') !== gate.session.person) {
    return fail(`只有交班人「${row['交出人员']}」能发起转交，当前经办人「${gate.session.person}」无权操作`)
  }
  if (taker === String(row['接手人员'] ?? '')) {
    return fail(`「${taker}」本来就是登记接手人，无需转交`)
  }
  const binding = ensureBinding(row)
  if (binding.ok === false) return binding

  invalidatePriorReceipts(handoverId)
  const receipt: HandoverReceipt = {
    receiptId: genId('RCPT'),
    handoverId,
    sequence: nextSequence(handoverId),
    fromPerson: gate.session.person,
    toPerson: taker,
    segment: String(row['交接区段'] ?? ''),
    planRegNo: binding.planRegNo,
    action: '转交',
    status: '有效',
    credentialId: gate.session.credentialId,
    sourceReceiptId: '',
    createdAt: nowText(),
    note: `任务仍未领取，交班人改派 ${taker} 接手，安排 ${binding.planRegNo} 待其签收`,
  }
  pushReceipt(receipt)

  const next = [...handoverRows]
  next[index] = {
    ...row,
    接手人员: taker,
    负责人: taker,
    领取状态: '待领取',
    关联回执: receipt.receiptId,
    生效版本: bumpVersion(row),
  }
  saveRows(HANDOVER_KEY, next)
  return { ok: true, message: `转交已生效：${taker} 成为登记接手人，资格回执 ${receipt.receiptId}，待其本人签收` }
}

// ============================================================
// 巡线安排待办：只有回执链上的实际接手人能办结
// ============================================================

export function myTodos(person: string): EntryRow[] {
  return listRows(PLAN_KEY).filter(
    (row) => planDomain.hasOpenTodo(row) && String(row['待办归属'] ?? '') === person,
  )
}

export function myInbox(person: string): EntryRow[] {
  return listRows(HANDOVER_KEY).filter(
    (row) => handoverDomain.isClaimable(row) && String(row['接手人员'] ?? '') === person,
  )
}

/** 我作为交班人发起、尚未被领取的交接：绑定安排/转交都在首屏办理。 */
export function myOutbox(person: string): EntryRow[] {
  return listRows(HANDOVER_KEY).filter(
    (row) => handoverDomain.isClaimable(row) && String(row['交出人员'] ?? '') === person,
  )
}

export function completePlanTodo(planId: number, expectedVersion: string): ActionResult {
  const gate = requireSession()
  if (!('session' in gate)) return gate
  const planRows = listRows(PLAN_KEY)
  const index = planRows.findIndex((item) => Number(item.id) === planId)
  if (index < 0) return fail(`没有找到编号为 ${planId} 的巡线安排`)
  const plan = planRows[index]

  if (String(plan['生效版本'] ?? '') !== String(expectedVersion)) {
    return fail('该安排已被其他窗口更新（版本已变化），本次办理未生效，请刷新后重试')
  }
  const permission = planDomain.canHandle(plan, gate.session.person, gate.session.credentialId)
  if (!permission.ok) return fail(permission.reason)

  // 资格必须能沿有效回执追溯到具体哪次签收/转交，禁止旧页按区段或当前名字直接办结。
  const linkedReceiptId = String(plan['关联回执'] ?? '')
  const linked = readReceipts().find((item) => item.receiptId === linkedReceiptId)
  if (!linked || linked.status !== '有效' || linked.toPerson !== gate.session.person) {
    return fail('找不到赋予当前经办人资格的有效交接回执，不能按区段或姓名代办，请先按生效转交记录补齐凭据')
  }
  const session = gate.session
  const sourced = String(session.sourceReceiptId ?? '')
  if (!sourced) {
    return fail(`当前凭据是窗口登录凭据，未关联交接回执。请按有效回执 ${linked.receiptId}（${linked.action}）补齐凭据后再办理`)
  }
  const sourceReceipt = readReceipts().find((item) => item.receiptId === sourced)
  if (
    !sourceReceipt ||
    sourceReceipt.status !== '有效' ||
    sourceReceipt.toPerson !== gate.session.person ||
    sourceReceipt.handoverId !== linked.handoverId
  ) {
    return fail('凭据关联的回执已失效或不属于本次交接，请重新按生效的真实转交记录补齐凭据')
  }

  const next = [...planRows]
  next[index] = { ...plan, 待办状态: '已办结', 生效版本: bumpVersion(plan) }
  saveRows(PLAN_KEY, next)
  return { ok: true, message: `安排 ${String(plan['登记编号'] ?? planId)} 已由实际接手人「${gate.session.person}」办结，资格来源回执 ${linked.receiptId}` }
}

/** 只读视角：非归属人查看安排/交接时用，不含任何写操作。 */
export function ownershipView(person: string): {
  inbox: EntryRow[]
  outbox: EntryRow[]
  todos: EntryRow[]
  lockedHandovers: EntryRow[]
} {
  return {
    inbox: myInbox(person),
    outbox: myOutbox(person),
    todos: myTodos(person),
    lockedHandovers: listRows(HANDOVER_KEY).filter(
      (row) => handoverDomain.isOwnershipLocked(row) && String(row['实际接手人'] ?? '') !== person,
    ),
  }
}
