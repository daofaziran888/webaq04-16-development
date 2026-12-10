// @vitest-environment jsdom
/**
 * 巡线交接经办服务 — 归属、签收、并发与凭据链测试
 */
import { beforeEach, describe, expect, it } from 'vitest'

import {
  bindPlan,
  claimHandover,
  completePlanTodo,
  currentSession,
  issueCredentialFromReceipt,
  receiptHistory,
  signIn,
  traceByHandover,
  transferHandover,
} from '@/api/handover-service'
import { createEntry, runAction } from '@/api/local-service'
import { listRows, readReceipts, resetRows, writeReceipts, writeSession } from '@/data/local-store'

function findHandover(id: number) {
  return listRows('handover').find((row) => Number(row.id) === id)!
}
function findPlan(regNo: string) {
  return listRows('plan').find((row) => String(row['登记编号']) === regNo)!
}

describe('巡线交接台账与北坡安排（现有产物复核）', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    writeReceipts([])
    resetRows('handover')
    resetRows('plan')
  })

  it('台账含 58 份交接，OP-7→周敏的北坡交接待领取且未绑定安排', () => {
    const rows = listRows('handover')
    expect(rows).toHaveLength(58)
    const op7 = rows.find((row) => String(row['交出人员']) === 'OP-7' && String(row['接手人员']) === '周敏')!
    expect(op7['交接区段']).toBe('北坡')
    expect(op7['status']).toBe('待确认')
    expect(op7['领取状态']).toBe('待领取')
    expect(op7['绑定计划编号']).toBe('')
    expect(op7['实际接手人']).toBe('')
  })

  it('同一北坡区段有 PL-7 与 PL-8 两笔安排，初始均无待办', () => {
    const plans = listRows('plan').filter((row) => String(row['区段编号']) === '北坡')
    expect(plans.map((row) => row['登记编号']).sort()).toEqual(['PL-7', 'PL-8'])
    expect(plans.every((row) => row['待办状态'] === '无待办')).toBe(true)
  })
})

describe('绑定：显式核对登记编号，禁止区段替代', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    writeReceipts([])
    resetRows('handover')
    resetRows('plan')
  })

  it('非交班人不能代绑定', () => {
    signIn('周敏')
    const result = bindPlan(57, 'PL-7')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('只有交班人')
  })

  it('空登记编号被拒绝，不允许用区段顶替', () => {
    signIn('OP-7')
    const result = bindPlan(57, '  ')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('登记编号')
    expect(findHandover(57)['绑定计划编号']).toBe('')
  })

  it('不存在或不属于本区段的登记编号被拒绝', () => {
    signIn('OP-7')
    expect(bindPlan(57, 'PL-404').ok).toBe(false)
    // PLAN-0001 存在但不属于北坡
    expect(bindPlan(57, 'PLAN-0001').ok).toBe(false)
    expect(findHandover(57)['绑定计划编号']).toBe('')
  })

  it('交班人可在 PL-7 / PL-8 中显式选定一笔绑定', () => {
    signIn('OP-7')
    const result = bindPlan(57, 'PL-7')
    expect(result.ok).toBe(true)
    expect(findHandover(57)['绑定计划编号']).toBe('PL-7')
  })
})

describe('签收：按实际人员归属并生成巡线安排待办', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    writeReceipts([])
    resetRows('handover')
    resetRows('plan')
  })

  it('未绑定安排不能签收', () => {
    signIn('周敏')
    const result = claimHandover(57, '1')
    expect(result.ok).toBe(false)
    expect(result.message).toContain('登记编号')
  })

  it('登记接手人之外的人不能代签', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    signIn('林青')
    const result = claimHandover(57, findHandover(57)['生效版本'] as string)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('不能代签')
  })

  it('周敏签收后归属锁定，并在 PL-7 上生成归属周敏的待办与回执', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    const version = findHandover(57)['生效版本'] as string

    signIn('周敏')
    const result = claimHandover(57, version)
    expect(result.ok).toBe(true)

    const handover = findHandover(57)
    expect(handover['status']).toBe('已确认')
    expect(handover['领取状态']).toBe('已签收')
    expect(handover['实际接手人']).toBe('周敏')
    expect(handover['关联回执']).not.toBe('—')

    const plan = findPlan('PL-7')
    expect(plan['待办状态']).toBe('待办理')
    expect(plan['待办归属']).toBe('周敏')
    expect(plan['关联回执']).toBe(handover['关联回执'])
    // 同区段另一笔安排不受影响
    expect(findPlan('PL-8')['待办状态']).toBe('无待办')

    const receipt = readReceipts().find((item) => item.receiptId === handover['关联回执'])!
    expect(receipt.action).toBe('签收')
    expect(receipt.toPerson).toBe('周敏')
    expect(receipt.status).toBe('有效')
    expect(receipt.planRegNo).toBe('PL-7')
  })

  it('签收锁定后，其他班组的通用动作一律只读拒绝', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    signIn('周敏')
    claimHandover(57, findHandover(57)['生效版本'] as string)

    signIn('林青')
    const handoverBlocked = runAction('handover', 57, '撤回记录')
    expect(handoverBlocked.ok).toBe(false)
    expect(handoverBlocked.message).toContain('锁定')
    const planBlocked = runAction('plan', Number(findPlan('PL-7').id), '撤回记录')
    expect(planBlocked.ok).toBe(false)
  })
})

describe('并发领取：旧窗口快照不能覆盖已生效的接手', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    writeReceipts([])
    resetRows('handover')
    resetRows('plan')
  })

  it('两个窗口并发签收只留一笔有效接手，旧版本号请求被拒绝', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    const staleVersion = findHandover(57)['生效版本'] as string

    // 窗口 A：周敏用当前版本签收成功
    signIn('周敏')
    const first = claimHandover(57, staleVersion)
    expect(first.ok).toBe(true)

    // 窗口 B：还停留在领取前快照，带着旧版本号再签收
    const second = claimHandover(57, staleVersion)
    expect(second.ok).toBe(false)
    expect(second.message).toContain('版本')

    const active = readReceipts().filter((item) => item.handoverId === 57 && item.status === '有效')
    expect(active).toHaveLength(1)
    expect(active[0].toPerson).toBe('周敏')
    expect(findHandover(57)['实际接手人']).toBe('周敏')
    expect(findPlan('PL-7')['待办归属']).toBe('周敏')
  })

  it('未领取任务转交给林青后，周敏旧窗口的签收不能改动林青的计划', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    const beforeTransferVersion = findHandover(57)['生效版本'] as string

    const transfer = transferHandover(57, '林青', beforeTransferVersion)
    expect(transfer.ok).toBe(true)
    const afterTransfer = findHandover(57)
    expect(afterTransfer['接手人员']).toBe('林青')

    // 周敏旧窗口：旧版本 + 旧登记接手人，双重失效
    signIn('周敏')
    const staleClaim = claimHandover(57, beforeTransferVersion)
    expect(staleClaim.ok).toBe(false)

    // 林青正式接手
    signIn('林青')
    const linClaim = claimHandover(57, afterTransfer['生效版本'] as string)
    expect(linClaim.ok).toBe(true)
    expect(findHandover(57)['实际接手人']).toBe('林青')
    expect(findPlan('PL-7')['待办归属']).toBe('林青')

    const active = readReceipts().filter((item) => item.handoverId === 57 && item.status === '有效')
    expect(active).toHaveLength(1)
    expect(active[0].toPerson).toBe('林青')
  })
})

describe('转交历史与回执资格链', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    writeReceipts([])
    resetRows('handover')
    resetRows('plan')
  })

  it('多次转交后历史回执仍可辨认，只有最新一笔有效', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    let version = findHandover(57)['生效版本'] as string
    transferHandover(57, '林青', version)
    version = findHandover(57)['生效版本'] as string
    transferHandover(57, '何帆', version)

    const chain = traceByHandover(57)
    expect(chain.chain).toHaveLength(2)
    expect(chain.chain[0].status).toBe('已失效')
    expect(chain.active?.toPerson).toBe('何帆')
    expect(chain.message).toContain('何帆')
  })

  it('已签收归属不能再转交', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    signIn('周敏')
    claimHandover(57, findHandover(57)['生效版本'] as string)
    signIn('OP-7')
    const result = transferHandover(57, '林青', findHandover(57)['生效版本'] as string)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('锁定')
  })
})

describe('巡线安排待办：凭据与回执双重校验，禁止旧页代办结', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
    writeReceipts([])
    resetRows('handover')
    resetRows('plan')
  })

  it('窗口登录凭据不能直接办结，必须按有效回执补齐凭据', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    transferHandover(57, '林青', findHandover(57)['生效版本'] as string)
    signIn('林青')
    claimHandover(57, findHandover(57)['生效版本'] as string)
    const planId = Number(findPlan('PL-7').id)

    // 林青持窗口登录凭据：被要求先按回执补齐
    expect(currentSession()?.sourceReceiptId).toBeUndefined()
    const blocked = completePlanTodo(planId, findPlan('PL-7')['生效版本'] as string)
    expect(blocked.ok).toBe(false)
    expect(blocked.message).toContain('回执')

    // 别人不能拿这笔回执补自己的凭据
    signIn('周敏')
    const activeReceipt = receiptHistory().find((item) => item.status === '有效' && item.handoverId === 57)!
    const wrongIssue = issueCredentialFromReceipt(activeReceipt.receiptId)
    expect(wrongIssue.ok).toBe(false)

    // 林青按生效的真实转交/签收记录补齐凭据后办理
    signIn('林青')
    const issued = issueCredentialFromReceipt(activeReceipt.receiptId)
    expect(issued.ok).toBe(true)
    expect(currentSession()?.sourceReceiptId).toBe(activeReceipt.receiptId)

    const done = completePlanTodo(planId, findPlan('PL-7')['生效版本'] as string)
    expect(done.ok).toBe(true)
    expect(findPlan('PL-7')['待办状态']).toBe('已办结')
    expect(done.message).toContain(activeReceipt.receiptId)
  })

  it('非待办归属人即使同名同区段也不能办结', () => {
    signIn('OP-7')
    bindPlan(57, 'PL-7')
    signIn('周敏')
    claimHandover(57, findHandover(57)['生效版本'] as string)

    signIn('林青')
    const planId = Number(findPlan('PL-7').id)
    const result = completePlanTodo(planId, findPlan('PL-7')['生效版本'] as string)
    expect(result.ok).toBe(false)
    expect(result.message).toContain('只能查看')
  })

  it('新登记的交接同样走完整绑定-签收-待办链路', () => {
    signIn('OP-7')
    const created = createEntry('handover', {
      交出人员: 'OP-7',
      接手人员: '赵倩',
      交接区段: '北坡',
    })
    expect(created.ok).toBe(true)
    const newId = Number(listRows('handover').at(-1)!.id)
    expect(runAction('handover', newId, '提交确认').ok).toBe(true)
    expect(bindPlan(newId, 'PL-8').ok).toBe(true)

    signIn('赵倩')
    const claim = claimHandover(newId, findHandover(newId)['生效版本'] as string)
    expect(claim.ok).toBe(true)
    expect(findPlan('PL-8')['待办归属']).toBe('赵倩')
  })
})
