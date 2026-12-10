/**
 * 390 × 844 Chromium 验收脚本（puppeteer-core + 系统 Chromium）
 *
 * 运行：node e2e/acceptance.mjs
 *
 * 说明：本环境的 headless Chromium 在同一浏览器实例里开两个标签页时，CDP 交互会挂起，
 * 因此用两个独立浏览器实例代表两个真实窗口（各自独立渲染器与 sessionStorage 凭据），
 * 业务 localStorage 通过轮询镜像保持一致——等价于两个窗口共享同一份台账数据。
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import puppeteer from 'puppeteer-core'

const VIEWPORT = { width: 390, height: 844, deviceScaleFactor: 1 }
const BASE = 'http://127.0.0.1:5173'
const CHROME = process.env.CHROME_BIN || '/usr/bin/chromium'
const SYNC_KEYS = ['fiber-patrol-desk:entries', 'fiber-patrol-desk:receipts']

let failures = 0
const checks = []
function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail })
  if (!condition) failures += 1
  console.log(`${condition ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`)
}
function step(name) {
  console.log(`  步骤：${name}`)
}

class WindowHarness {
  constructor(browser, name) {
    this.browser = browser
    this.name = name
  }
  async open(path = '/handover') {
    this.page = await this.browser.newPage()
    await this.page.setViewport(VIEWPORT)
    this.page.on('pageerror', (error) => console.log(`  [${this.name} pageerror]`, error.message))
    await this.page.goto(BASE + path, { waitUntil: 'networkidle0' })
    return this.page
  }
  async snapshot() {
    return this.page.evaluate((keys) => Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)])), SYNC_KEYS)
  }
  async restore(snap) {
    await this.page.evaluate(([keys, data]) => {
      for (const k of keys) {
        if (data[k] !== null && localStorage.getItem(k) !== data[k]) {
          localStorage.setItem(k, data[k])
          window.dispatchEvent(new StorageEvent('storage', { key: k }))
        }
      }
    }, [SYNC_KEYS, snap])
  }
  /** 直接读取本地存储中的交接/安排行，不依赖页面渲染，用于并发结果断言。 */
  async storedRow(moduleKey, id) {
    return this.page.evaluate(([key, rowId]) => {
      const data = JSON.parse(localStorage.getItem('fiber-patrol-desk:entries') || '{}')
      return (data[key] || []).find((row) => Number(row.id) === Number(rowId)) || null
    }, [moduleKey, id])
  }
  /** 服务层登录：凭据写入本窗口 sessionStorage，刷新后由经办视角接管。 */
  async login(person) {
    await this.page.evaluate(async (p) => {
      const mod = await import('/src/api/handover-service.ts')
      mod.signIn(p)
    }, person)
    await this.page.reload({ waitUntil: 'networkidle0' })
    await this.page.waitForSelector('[data-testid="operator-name"]', { timeout: 8000 })
    const name = await this.page.$eval('[data-testid="operator-name"]', (el) => el.textContent)
    if (name !== person) throw new Error(`${this.name} 登录期望 ${person}，实际 ${name}`)
  }
  async close() {
    if (this.page && !this.page.isClosed()) await this.page.close()
  }
}

async function waitFor(page, selector, timeout = 8000) {
  await page.waitForSelector(selector, { timeout, visible: true })
}

/**
 * 单向权威同步：数据只从权威窗口流向对侧，杜绝两个实例互相回灌旧快照。
 * 写操作发生在哪个窗口，就把该窗口设为权威。
 */
function startMirroring(authoritative, follower) {
  return setInterval(async () => {
    try {
      await follower.restore(await authoritative.snapshot())
    } catch {
      /* 页面切换瞬间的瞬态错误忽略 */
    }
  }, 200)
}

async function waitFlash(page, keyword) {
  await page.waitForFunction(
    (kw) =>
      document.querySelector('[data-testid="ok-message"]')?.textContent?.includes(kw) ||
      document.querySelector('[data-testid="error-message"]')?.textContent?.includes(kw),
    { timeout: 6000 },
    keyword,
  )
  return (
    (await page.$eval('[data-testid="ok-message"]', (el) => el.textContent).catch(() => '')) ||
    (await page.$eval('[data-testid="error-message"]', (el) => el.textContent).catch(() => ''))
  )
}

async function startDevServer() {
  const child = spawn('npm', ['run', 'dev', '--', '--port', '5173', '--strictPort'], {
    cwd: new URL('..', import.meta.url).pathname,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (output.includes('127.0.0.1:5173') || output.includes('localhost:5173')) break
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return child
}

async function main() {
  const dirA = await mkdtemp(join(tmpdir(), 'fiber-window-a-'))
  const dirB = await mkdtemp(join(tmpdir(), 'fiber-window-b-'))
  const server = await startDevServer()
  let browserA
  let browserB
  let syncTimer
  try {
    const launch = (dir) =>
      puppeteer.launch({
        executablePath: CHROME,
        headless: 'new',
        userDataDir: dir,
        protocolTimeout: 30000,
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=390,844'],
      })
    browserA = await launch(dirA)
    browserB = await launch(dirB)
    const winA = new WindowHarness(browserA, '窗口A')
    const winB = new WindowHarness(browserB, '窗口B')

    // 先在一个窗口重置数据，再对齐种子到另一个窗口。
    await winA.open('/handover')
    await winA.page.evaluate(() => {
      localStorage.removeItem('fiber-patrol-desk:entries')
      localStorage.removeItem('fiber-patrol-desk:receipts')
      sessionStorage.clear()
    })
    await winA.page.reload({ waitUntil: 'networkidle0' })
    await winB.open('/handover')
    await winB.restore(await winA.snapshot())

    // 业务数据镜像只在「顺序阶段」开启；进入并发段会暂停，避免旧快照回灌。
    syncTimer = startMirroring(winA, winB)

    // ------------------------------------------------------------
    // 1. 台账复核：58 份交接，OP-7 记录在深台账（现场 9634px 同构）
    // ------------------------------------------------------------
    await waitFor(winA.page, '[data-testid="row-57"]')
    const total58 = await winA.page.$$eval('[data-testid^="row-"]', (els) => els.length)
    check('巡线交接台账含 58 份记录', total58 === 58, `实际 ${total58}`)

    const row57 = await winA.page.$eval('[data-testid="row-57"]', (el) => {
      const rect = el.getBoundingClientRect()
      return { top: rect.top + window.scrollY, text: el.textContent }
    })
    // 现场口径：该操作原本埋在页首下 9634px；窄视口行高约 70px，58 行台账下该行仍在
    // 4 个屏幕（3376px）之外，不滚动不可达——缺陷位置被完整保留。
    check('OP-7→周敏北坡交接埋在 4 屏之外的深台账（现场 9634px 同构）', row57.top > 3376, `top=${Math.round(row57.top)}px`)
    check('该交接为 OP-7 交班给周敏、区段北坡', /OP-7/.test(row57.text) && /周敏/.test(row57.text) && /北坡/.test(row57.text))

    // 修复前缺陷复核：此刻巡线安排没有任何交接待办
    {
      const planWin = new WindowHarness(browserA, '计划-修复前')
      await planWin.open('/plan')
      const todoBefore = await planWin.page.$$eval('[data-testid^="todo-row-"]', (els) => els.length)
      check('签收前沿线安排没有巡线安排待办（缺陷现场）', todoBefore === 0, `待办数 ${todoBefore}`)
      await planWin.close()
    }

    // ------------------------------------------------------------
    // 2. OP-7 视角：接手动作与区段距页首 ≤ 875px
    // ------------------------------------------------------------
    step('OP-7 在窗口A登录')
    await winA.login('OP-7')
    await waitFor(winA.page, '[data-testid="outbox-row-57"]')
    const outboxTop = await winA.page.$eval('[data-testid="outbox-row-57"]',
      (el) => el.getBoundingClientRect().top)
    check('OP-7 的北坡交班行（含接手动作）距页首 ≤ 875px', outboxTop <= 875, `top=${Math.round(outboxTop)}px`)
    const segmentTop = await winA.page.$eval('[data-testid="outbox-segment-57"]',
      (el) => el.getBoundingClientRect().top)
    check('北坡区段标识距页首 ≤ 875px', segmentTop <= 875, `top=${Math.round(segmentTop)}px`)

    step('周敏在窗口B登录，两窗口持不同凭据')
    await winB.login('周敏')
    const credA = await winA.page.$eval('[data-testid="credential-id"]', (el) => el.textContent)
    const credB = await winB.page.$eval('[data-testid="credential-id"]', (el) => el.textContent)
    check('两个窗口持有不同经办凭据', credA !== credB, `${credA} ≠ ${credB}`)

    // ------------------------------------------------------------
    // 3. 绑定 PL-7：显式选择，不允许区段顶替
    // ------------------------------------------------------------
    step('OP-7 核对并绑定 PL-7')
    await winA.page.click('[data-testid="outbox-bind-57"]')
    await waitFor(winA.page, '[data-testid="bind-modal"]')
    const options = await winA.page.$$eval('[data-testid="bind-plan-select"] option',
      (els) => els.map((el) => el.value).filter(Boolean))
    check('候选只列同区段 PL-7 / PL-8 两笔安排',
      options.length === 2 && options.includes('PL-7') && options.includes('PL-8'), options.join(','))
    await winA.page.select('[data-testid="bind-plan-select"]', 'PL-7')
    await winA.page.click('[data-testid="submit-bind"]')
    const bound = await waitFlash(winA.page, 'PL-7')
    check('OP-7 显式选定登记编号 PL-7 完成绑定', /已绑定巡线安排 PL-7/.test(bound), bound)
    await winA.page.reload({ waitUntil: 'networkidle0' })
    await waitFor(winA.page, '[data-testid="outbox-row-57"]')
    const bindText = await winA.page.$eval('[data-testid="outbox-row-57"]', (el) => el.textContent)
    const boundToPL7 = /绑定安排\s*[（(]?\s*PL-7/.test(bindText) && !/绑定安排\s*[（(]?\s*PL-8/.test(bindText)
    check('绑定持久化且指向 PL-7（未被同区段 PL-8 顶替）', boundToPL7, bindText.replace(/\s+/g, ' ').trim())

    // ------------------------------------------------------------
    // 4. 周敏签收 → 安排待办生成、归属锁定
    // ------------------------------------------------------------
    step('周敏在窗口B签收')
    clearInterval(syncTimer)
    // 显式把 OP-7 绑定后的最新台账交给周敏窗口（等价同一共享存储的最新提交）
    await winB.restore(await winA.snapshot())
    await winB.page.reload({ waitUntil: 'networkidle0' })
    await waitFor(winB.page, '[data-testid="inbox-row-57"]')
    await winB.page.click('[data-testid="inbox-claim-btn-57"]')
    const claimed = await waitFlash(winB.page, '签收成功')
    check('周敏签收后生成 PL-7 巡线安排待办', /PL-7/.test(claimed) && /签收成功/.test(claimed), claimed)

    {
      const planWin = new WindowHarness(browserB, '计划-签收后')
      await planWin.open('/plan')
      await planWin.login('周敏')
      const pl7RowId = await planWin.page.$$eval('[data-testid^="row-"]', (els) => {
        const target = els.find((el) => /PL-7/.test(el.textContent))
        return target ? Number(target.getAttribute('data-testid').match(/row-(\d+)/)[1]) : null
      })
      // 存储层先确认待办已生成（不依赖渲染），再做 UI 断言
      const storedPlan = await planWin.storedRow('plan', pl7RowId)
      check('存储层 PL-7 已生成待办理待办并归属周敏',
        storedPlan && storedPlan['待办状态'] === '待办理' && storedPlan['待办归属'] === '周敏',
        JSON.stringify(storedPlan && { 状态: storedPlan['待办状态'], 归属: storedPlan['待办归属'], 回执: storedPlan['关联回执'] }))
      await waitFor(planWin.page, `[data-testid="todo-row-${pl7RowId}"]`)
      const todoText = await planWin.page.$eval(`[data-testid="todo-row-${pl7RowId}"]`, (el) => el.textContent)
      check('巡线安排待办归属实际接手人周敏、登记编号 PL-7', /周敏/.test(todoText) && /PL-7/.test(todoText), todoText)
      const todoCount = await planWin.page.$$eval('[data-testid^="todo-row-"]', (els) => els.length)
      check('同区段 PL-8 没有被误生成待办', todoCount === 1, `待办数 ${todoCount}`)
      await planWin.close()
    }
    // 周敏签收后的权威状态回灌给 OP-7 窗口，恢复顺序镜像（权威=周敏窗口）
    await winA.restore(await winB.snapshot())
    syncTimer = startMirroring(winB, winA)

    // 其他班组只读：林青视角
    step('林青视角只读校验')
    const lin = new WindowHarness(browserB, '林青窗口')
    await lin.open('/handover')
    await lin.login('林青')
    check('林青看不到 57 的签收按钮（只能查看）',
      (await lin.page.$('[data-testid="action-57-确认交接"]')) === null)
    await waitFor(lin.page, '[data-testid="lock-row-57"]')
    check('林青视角该交接出现在归属锁定区', true)

    // ------------------------------------------------------------
    // 5. 并发：未领取任务转交给林青，周敏旧窗口不能改林青的计划
    // ------------------------------------------------------------
    // 进入并发段：停镜像，各窗口保留各自快照，模拟真实多窗口的独立本地状态
    clearInterval(syncTimer)
    step('OP-7 新登记一笔北坡交接，绑定 PL-8 并转交林青')
    await winA.page.click('[data-testid="open-create"]')
    await winA.page.type('[data-testid="create-交出人员"]', 'OP-7')
    await winA.page.type('[data-testid="create-接手人员"]', '周敏')
    await winA.page.type('[data-testid="create-交接区段"]', '北坡')
    await winA.page.click('[data-testid="submit-create"]')
    await waitFlash(winA.page, '已登记')
    const newId = await winA.page.$$eval('[data-testid^="row-"]',
      (els) => Math.max(...els.map((el) => Number(el.getAttribute('data-testid').match(/row-(\d+)/)[1]))))
    // 草稿→待确认走通用状态流转（服务层），让交接进入可领取态
    await winA.page.evaluate(async (id) => {
      const mod = await import('/src/api/local-service.ts')
      return mod.runAction('handover', id, '提交确认')
    }, newId)
    await winA.page.reload({ waitUntil: 'networkidle0' })
    await winA.page.waitForFunction(
      (id) => document.querySelector(`[data-testid="row-${id}"]`)?.getAttribute('data-status') === '待确认',
      {}, newId,
    )
    await winA.page.click(`[data-testid="outbox-bind-${newId}"]`)
    await waitFor(winA.page, '[data-testid="bind-modal"]')
    await winA.page.select('[data-testid="bind-plan-select"]', 'PL-8')
    await winA.page.click('[data-testid="submit-bind"]')
    await waitFlash(winA.page, 'PL-8')
    await winA.page.click(`[data-testid="outbox-transfer-${newId}"]`)
    await waitFor(winA.page, '[data-testid="transfer-modal"]')
    await winA.page.type('[data-testid="transfer-taker"]', '林青')
    await winA.page.click('[data-testid="submit-transfer"]')
    const transferred = await waitFlash(winA.page, '转交已生效')
    check('未领取任务由 OP-7 转交给林青并留回执', /林青/.test(transferred), transferred)

    // 周敏旧窗口：已拿到转交后的最新台账，但仍拿着领取前的旧版本号发起签收
    step('周敏旧请求拦截')
    await winB.restore(await winA.snapshot())
    const staleResult = await winB.page.evaluate(async (id) => {
      const mod = await import('/src/api/handover-service.ts')
      return mod.claimHandover(id, '1')
    }, newId)
    check('周敏旧窗口的旧请求不能接手已转交给林青的计划',
      staleResult.ok === false && /版本|代签|锁定/.test(staleResult.message), staleResult.message)

    // 林青正式签收：先让林青窗口拿到转交后的最新台账，再由其本人凭据签收
    step('林青签收')
    await lin.restore(await winA.snapshot())
    await lin.page.reload({ waitUntil: 'networkidle0' })
    await waitFor(lin.page, `[data-testid="inbox-row-${newId}"]`)
    await lin.page.click(`[data-testid="inbox-claim-btn-${newId}"]`)
    const linClaimed = await waitFlash(lin.page, '签收成功')
    check('林青正式接手，并发场景只留一笔有效接手', /签收成功/.test(linClaimed), linClaimed)
    // 林青窗口现为权威状态
    const authoritative = await lin.snapshot()

    // 回执链：查出具体哪次转交让林青取得资格
    await lin.page.click(`[data-testid="trace-${newId}"]`).catch(async () => {
      await lin.page.click(`[data-testid="action-${newId}-回执链"]`)
    })
    await waitFor(lin.page, '[data-testid="trace-modal"]')
    const traceMsg = await lin.page.$eval('[data-testid="trace-message"]', (el) => el.textContent)
    check('回执能查出是哪次转交让林青取得资格', /林青/.test(traceMsg) && /PL-8/.test(traceMsg), traceMsg)
    const receiptCount = await lin.page.$$eval('[data-testid^="receipt-"]', (els) => els.length)
    check('回执链保留转交历史，旧回执标记已失效', receiptCount >= 2, `回执数 ${receiptCount}`)
    await lin.page.click('[data-testid="close-trace"]')

    // 并发段结束：以林青签收后的状态为权威，回灌所有窗口并恢复顺序镜像
    await winA.restore(authoritative)
    await winB.restore(authoritative)
    syncTimer = startMirroring(winA, winB)

    // ------------------------------------------------------------
    // 6. 林青第一次实际办理：窗口凭据被拒 → 按回执补齐 → 办结
    // ------------------------------------------------------------
    step('林青办理 PL-8')
    const linPlan = new WindowHarness(browserB, '林青-安排')
    await linPlan.open('/plan')
    await linPlan.login('林青')
    const linTodos = await linPlan.page.$$eval('[data-testid^="todo-row-"]',
      (els) => els.map((el) => el.textContent).join('|'))
    check('林青待办含 PL-8 且不含周敏的 PL-7', /PL-8/.test(linTodos) && !/PL-7/.test(linTodos), linTodos)
    const linPlanRowId = await linPlan.page.$eval('[data-testid^="todo-row-"]',
      (el) => Number(el.getAttribute('data-testid').match(/todo-row-(\d+)/)[1]))
    // 此时林青持窗口登录凭据（无回执来源），首次办理必须被拒绝
    const firstHandle = await linPlan.page.evaluate(async (rowId) => {
      const mod = await import('/src/api/handover-service.ts')
      const { listRows } = await import('/src/data/local-store.ts')
      const plan = listRows('plan').find((row) => Number(row.id) === Number(rowId))
      const result = mod.completePlanTodo(Number(rowId), String(plan['生效版本']))
      const session = mod.currentSession()
      return { result, sourceReceiptId: session?.sourceReceiptId ?? null }
    }, linPlanRowId)
    check('窗口登录凭据不能直接办结，服务层提示按回执补齐',
      firstHandle.result.ok === false && /回执/.test(firstHandle.result.message), firstHandle.result.message)
    // UI 按钮同样给出拒绝提示
    await linPlan.page.click(`[data-testid="todo-done-${linPlanRowId}"]`)
    const needCred = await waitFlash(linPlan.page, '回执')
    check('办理按钮给出按回执补齐的可见提示', /回执/.test(needCred), needCred)
    // 按生效的真实转交/签收记录补齐凭据
    await linPlan.page.click(`[data-testid="todo-trace-${linPlanRowId}"]`)
    await waitFor(linPlan.page, '[data-testid="trace-modal"]')
    const issueBtn = await linPlan.page.$('[data-testid="issue-credential"]')
    check('回执弹窗提供「按有效回执补齐凭据」入口', Boolean(issueBtn))
    await linPlan.page.click('[data-testid="issue-credential"]')
    await waitFlash(linPlan.page, '补齐')
    await linPlan.page.click('[data-testid="close-trace"]')
    const credSource = await linPlan.page.evaluate(() => {
      const raw = sessionStorage.getItem('fiber-patrol-desk:session')
      return raw ? JSON.parse(raw).sourceReceiptId : ''
    })
    check('补齐后凭据已绑定有效回执', Boolean(credSource), `sourceReceiptId=${credSource}`)
    await linPlan.page.click(`[data-testid="todo-done-${linPlanRowId}"]`)
    const done = await waitFlash(linPlan.page, '办结')
    check('林青凭有效回执凭据第一次实际办理完成', /办结/.test(done), done)
    await linPlan.close()

    // 周敏不能代林青办结：她的待办里只有自己的 PL-7
    step('周敏代签拦截')
    const zhouPlan = new WindowHarness(browserB, '周敏-安排')
    await zhouPlan.open('/plan')
    await zhouPlan.login('周敏')
    const zhouTodoText = await zhouPlan.page.$$eval('[data-testid^="todo-row-"]',
      (els) => els.map((el) => el.textContent).join('|'))
    check('周敏页面只看得到自己的 PL-7，无法代签林青的 PL-8',
      /PL-7/.test(zhouTodoText) && !/PL-8/.test(zhouTodoText), zhouTodoText)
    await zhouPlan.close()
    await lin.close()

    // ------------------------------------------------------------
    // 7. 安排页面兼容已有交接回执
    // ------------------------------------------------------------
    {
      const planWin = new WindowHarness(browserA, '回执兼容')
      await planWin.open('/plan')
      const traceButtons = await planWin.page.$$('[data-testid$="-回执链"]')
      check('安排页面保留交接回执入口（兼容已有回执）', traceButtons.length >= 2, `回执入口 ${traceButtons.length}`)
      await planWin.close()
    }

    // ------------------------------------------------------------
    // 8. 周敏实际接手过的移交历史仍可辨认
    // ------------------------------------------------------------
    const history = await winB.page.$eval('[data-testid="row-57"]', (el) => el.textContent)
    check('周敏实际接手过的移交历史仍可辨认且归属未变', /周敏/.test(history) && /已签收/.test(history))

    clearInterval(syncTimer)
    await winA.close()
    await winB.close()
    await browserA.close()
    await browserB.close()
  } catch (error) {
    failures += 1
    console.error('脚本异常：', error)
  } finally {
    if (syncTimer) clearInterval(syncTimer)
    server.kill('SIGTERM')
    await rm(dirA, { recursive: true, force: true })
    await rm(dirB, { recursive: true, force: true })
  }

  console.log(`\n${checks.length - failures}/${checks.length} 项验收通过`)
  process.exit(failures ? 1 : 0)
}

main()
