<template>
  <section class="page" :data-module="meta.key">
    <!-- 经办视角：每个浏览器窗口独立持有一份凭据 -->
    <div class="operator-bar" data-testid="operator-bar">
      <div class="operator-identity">
        <span class="operator-label">当前经办</span>
        <template v-if="session">
          <strong data-testid="operator-name">{{ session.person }}</strong>
          <span class="credential-id" data-testid="credential-id" :title="session.credentialId">{{ session.credentialId }}</span>
          <span class="credential-source">{{ session.source }}</span>
          <button class="btn ghost sm" data-testid="sign-out" type="button" @click="doSignOut">退出凭据</button>
        </template>
        <template v-else>
          <strong class="muted">未登录（只读视角）</strong>
          <button class="btn primary sm" data-testid="open-sign-in" type="button" @click="openSignIn">选择经办人登录</button>
        </template>
      </div>
      <div class="operator-login" v-if="!session">
        <input v-model="signInName" data-testid="sign-in-name" placeholder="输入经办人，如 周敏 / 林青 / OP-7" @keyup.enter="doSignIn" />
        <button class="btn primary sm" data-testid="sign-in" type="button" @click="doSignIn">登录本窗口</button>
      </div>
    </div>

    <header class="page-head">
      <div>
        <h2>{{ meta.name }}</h2>
        <p class="page-desc">{{ meta.desc }}</p>
      </div>
      <div class="page-actions">
        <button class="btn primary" data-testid="open-create" type="button" @click="openCreate">
          登记{{ meta.entity }}
        </button>
        <button class="btn" data-testid="export" type="button" @click="exportRows">
          导出{{ meta.name }}清单
        </button>
      </div>
    </header>

    <!-- 巡线交接：经办视角任务面板，始终在第一屏（390×844 下距页首不超过 875px） -->
    <div v-if="isHandover" class="inbox-panel" data-testid="inbox-panel">
      <h3>经办视角 · 我发起的交班（待领取）</h3>
      <p v-if="!session" class="muted small">登录后可处理自己发起的交班：核对绑定安排或改派接手人。</p>
      <ul v-else-if="outboxRows.length" class="inbox-list">
        <li v-for="row in outboxRows" :key="`outbox-${String(row.id)}`" class="inbox-item" :data-testid="`outbox-row-${row.id}`">
          <div class="inbox-main">
            <strong :data-testid="`outbox-segment-${row.id}`">{{ row['交接区段'] }}</strong>
            <span>登记编号 {{ row['登记编号'] }}</span>
            <span>登记接手人 {{ row['接手人员'] }}</span>
            <span>绑定安排 {{ row['绑定计划编号'] || '未绑定' }}</span>
            <span class="tag">待领取</span>
          </div>
          <div class="inbox-actions">
            <button class="btn sm" type="button" :data-testid="`outbox-bind-${row.id}`" @click="openBind(row)">
              {{ row['绑定计划编号'] ? `改绑安排（${row['绑定计划编号']}）` : '核对并绑定安排' }}
            </button>
            <button
              class="btn sm" type="button" :data-testid="`outbox-transfer-${row.id}`" :disabled="!row['绑定计划编号']"
              @click="openTransfer(row)"
            >转交给他人</button>
          </div>
        </li>
      </ul>
      <p v-else class="muted small" data-testid="outbox-empty">你当前没有待领取的交班记录。</p>

      <h3>我的待签收</h3>
      <p v-if="!session" class="muted small">登录后可签收归属本人的交接；未登录只能查看台账。</p>
      <ul v-else-if="inboxRows.length" class="inbox-list">
        <li v-for="row in inboxRows" :key="`inbox-${String(row.id)}`" class="inbox-item" :data-testid="`inbox-row-${row.id}`">
          <div class="inbox-main">
            <strong>{{ row['交接区段'] }}</strong>
            <span>登记编号 {{ row['登记编号'] }}</span>
            <span>交班人 {{ row['交出人员'] }}</span>
            <span class="tag" :data-testid="`inbox-claim-${row.id}`">待签收</span>
          </div>
          <div class="inbox-actions">
            <button class="btn sm" type="button" :data-testid="`inbox-bind-${row.id}`" @click="openBind(row)">
              {{ row['绑定计划编号'] ? `改绑安排（${row['绑定计划编号']}）` : '核对并绑定安排' }}
            </button>
            <button class="btn primary sm" type="button" :data-testid="`inbox-claim-btn-${row.id}`" @click="claim(row)">
              确认签收
            </button>
          </div>
        </li>
      </ul>
      <p v-else class="muted small" data-testid="inbox-empty">当前没有待你签收的交接。</p>

      <h3>归属锁定（其他班组只读）</h3>
      <ul v-if="lockedRows.length" class="lock-list">
        <li v-for="row in lockedRows" :key="`lock-${String(row.id)}`" class="inbox-item" :data-testid="`lock-row-${row.id}`">
          <div class="inbox-main">
            <strong>{{ row['交接区段'] }}</strong>
            <span>登记编号 {{ row['登记编号'] }}</span>
            <span>实际接手人 {{ row['实际接手人'] }}</span>
            <span class="tag locked">已锁定</span>
          </div>
          <button class="btn sm" type="button" :data-testid="`trace-${row.id}`" @click="openTrace(row)">查回执链</button>
        </li>
      </ul>
      <p v-else class="muted small">暂无他人已锁定的交接。</p>
    </div>

    <!-- 巡线安排：经办视角待办面板 -->
    <div v-if="isPlan" class="inbox-panel" data-testid="todo-panel">
      <h3>经办视角 · 我的巡线安排待办</h3>
      <p v-if="!session" class="muted small">登录并持有有效交接回执凭据后，才能办理归属本人的待办。</p>
      <ul v-else-if="todoRows.length" class="inbox-list">
        <li v-for="row in todoRows" :key="`todo-${String(row.id)}`" class="inbox-item" :data-testid="`todo-row-${row.id}`">
          <div class="inbox-main">
            <strong>{{ row['区段编号'] }} · {{ row['登记编号'] }}</strong>
            <span>计划日期 {{ row['计划日期'] }}</span>
            <span>待办归属 {{ row['待办归属'] }}</span>
            <span class="tag">待办理</span>
          </div>
          <div class="inbox-actions">
            <button class="btn sm" type="button" :data-testid="`todo-trace-${row.id}`" @click="openPlanTrace(row)">查资格回执</button>
            <button class="btn primary sm" type="button" :data-testid="`todo-done-${row.id}`" @click="completeTodo(row)">
              办理完成
            </button>
          </div>
        </li>
      </ul>
      <p v-else class="muted small" data-testid="todo-empty">当前没有归属你的待办；其他人的安排你只能查看。</p>
    </div>

    <div class="stat-row">
      <article v-for="item in stats" :key="item.label" class="stat-card">
        <span class="stat-label">{{ item.label }}</span>
        <strong class="stat-value">{{ item.value }}</strong>
      </article>
    </div>

    <p class="status-legend">
      <span v-for="item in statusSummary" :key="item.status" class="legend-item">
        {{ item.status }}：{{ item.count }}
      </span>
    </p>

    <form class="filter-bar" @submit.prevent="submitFilter">
      <label v-for="field in filterFields" :key="field" class="filter-item">
        <span>{{ field }}</span>
        <input v-model="filters[field]" :data-testid="`filter-${field}`" :placeholder="`按${field}检索`" />
      </label>
      <button class="btn" data-testid="query" type="submit">查询</button>
      <button class="btn ghost" data-testid="reset" type="button" @click="resetFilters">重置条件</button>
      <button v-if="session && (isHandover || isPlan)" class="btn ghost" data-testid="only-mine" type="button" @click="filterMine">
        只看与我相关
      </button>
    </form>

    <div class="table-scroll"><table class="data-table">
      <thead>
        <tr>
          <th v-for="column in meta.fields" :key="column">{{ column }}</th>
          <th>当前状态</th>
          <th>可执行动作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="row in rows" :key="String(row.id)" :data-testid="`row-${row.id}`" :data-status="String(row.status)">
          <td v-for="column in meta.fields" :key="column">{{ row[column] ?? '—' }}</td>
          <td>{{ row.status }}</td>
          <td class="row-actions">
            <template v-if="isHandover">
              <button
                v-if="canBind(row)"
                class="link" type="button" :data-testid="`action-${row.id}-绑定安排`" @click="openBind(row)"
              >绑定安排</button>
              <button
                v-if="canTransfer(row)"
                class="link" type="button" :data-testid="`action-${row.id}-转交`" @click="openTransfer(row)"
              >转交</button>
              <button
                v-if="canClaim(row)"
                class="link" type="button" :data-testid="`action-${row.id}-确认交接`" @click="claim(row)"
              >确认签收</button>
              <button
                v-if="row['关联回执'] && row['关联回执'] !== '—'"
                class="link" type="button" :data-testid="`action-${row.id}-回执链`" @click="openTrace(row)"
              >查回执链</button>
              <span v-if="!hasHandoverAction(row)" class="muted small" :data-testid="`readonly-${row.id}`">仅查看</span>
            </template>
            <template v-else-if="isPlan">
              <button
                v-if="canComplete(row)"
                class="link" type="button" :data-testid="`action-${row.id}-办理完成`" @click="completeTodo(row)"
              >办理完成</button>
              <button
                v-if="row['关联回执'] && row['关联回执'] !== '—'"
                class="link" type="button" :data-testid="`action-${row.id}-回执链`" @click="openPlanTrace(row)"
              >查资格回执</button>
              <span v-else class="muted small">仅查看</span>
            </template>
            <template v-else>
              <button
                v-for="action in meta.actions"
                :key="action"
                class="link"
                type="button"
                :data-testid="`action-${row.id}-${action}`"
                @click="runAction(action, row)"
              >
                {{ action }}
              </button>
            </template>
          </td>
        </tr>
        <tr v-if="!rows.length">
          <td :colspan="meta.fields.length + 2" class="empty-state">
            暂无{{ meta.name }}数据，可先登记{{ meta.entity }}
          </td>
        </tr>
      </tbody>
    </table></div>

    <!-- 登记弹窗 -->
    <div v-if="showCreate" class="modal-backdrop" data-testid="create-modal">
      <form class="modal" @submit.prevent="submitCreate">
        <h3>登记{{ meta.entity }}</h3>
        <label v-for="field in meta.fields" :key="field" class="create-field">
          <span>{{ field }}</span>
          <input v-model="createValues[field]" :data-testid="`create-${field}`" :required="meta.fields.slice(0, 3).includes(field)" />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showCreate = false">取消</button>
          <button class="btn primary" data-testid="submit-create" type="submit" :disabled="creating">
            {{ creating ? '提交中…' : '确认登记' }}
          </button>
        </div>
      </form>
    </div>

    <!-- 登录弹窗（也支持直接在顶部栏输入） -->
    <div v-if="showSignIn" class="modal-backdrop" data-testid="sign-in-modal">
      <form class="modal" @submit.prevent="doSignIn">
        <h3>选择本窗口经办人</h3>
        <p class="muted small">凭据只签给当前浏览器窗口，不同窗口可持不同人员的凭据。</p>
        <label class="create-field">
          <span>经办人姓名</span>
          <input v-model="signInName" data-testid="modal-sign-in-name" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="showSignIn = false">取消</button>
          <button class="btn primary" data-testid="modal-sign-in" type="submit">签出凭据</button>
        </div>
      </form>
    </div>

    <!-- 绑定安排弹窗 -->
    <div v-if="bindTarget" class="modal-backdrop" data-testid="bind-modal">
      <form class="modal" @submit.prevent="submitBind">
        <h3>核对并绑定巡线安排</h3>
        <p class="muted small">
          交接区段「{{ bindTarget['交接区段'] }}」。必须显式选定一笔登记编号，系统不会用区段自动替代登记编号。
        </p>
        <label class="create-field">
          <span>候选安排（同区段）</span>
          <select v-model="bindPlanRegNo" data-testid="bind-plan-select" required>
            <option value="" disabled>请选择登记编号…</option>
            <option v-for="plan in candidatePlans" :key="String(plan.id)" :value="plan['登记编号']">
              {{ plan['登记编号'] }}（{{ plan['计划日期'] }}，{{ plan['巡线人员'] }}）
            </option>
          </select>
        </label>
        <p v-if="!candidatePlans.length" class="error-text">该区段暂无可用巡线安排。</p>
        <div class="page-actions">
          <button class="btn" type="button" @click="bindTarget = null">取消</button>
          <button class="btn primary" data-testid="submit-bind" type="submit" :disabled="!candidatePlans.length">确认绑定</button>
        </div>
      </form>
    </div>

    <!-- 转交弹窗 -->
    <div v-if="transferTarget" class="modal-backdrop" data-testid="transfer-modal">
      <form class="modal" @submit.prevent="submitTransfer">
        <h3>发起转交（任务尚未领取）</h3>
        <p class="muted small">
          当前登记接手人「{{ transferTarget['接手人员'] }}」，区段「{{ transferTarget['交接区段'] }}」，
          已绑定安排 {{ transferTarget['绑定计划编号'] }}。转交后旧接手人待签收资格失效。
        </p>
        <label class="create-field">
          <span>新接手人员</span>
          <input v-model="transferTaker" data-testid="transfer-taker" required />
        </label>
        <div class="page-actions">
          <button class="btn" type="button" @click="transferTarget = null">取消</button>
          <button class="btn primary" data-testid="submit-transfer" type="submit">确认转交</button>
        </div>
      </form>
    </div>

    <!-- 回执链弹窗：查出具体哪次转交/签收赋予资格 -->
    <div v-if="traceTarget" class="modal-backdrop" data-testid="trace-modal">
      <div class="modal">
        <h3>交接回执链</h3>
        <p class="trace-message" data-testid="trace-message">{{ traceMessage }}</p>
        <table class="data-table">
          <thead><tr><th>回执</th><th>动作</th><th>交出</th><th>取得</th><th>安排</th><th>状态</th><th>时间</th></tr></thead>
          <tbody>
            <tr v-for="receipt in traceChain" :key="receipt.receiptId" :data-testid="`receipt-${receipt.receiptId}`" :data-status="receipt.status">
              <td>{{ receipt.receiptId }}</td>
              <td>{{ receipt.action }}</td>
              <td>{{ receipt.fromPerson }}</td>
              <td>{{ receipt.toPerson }}</td>
              <td>{{ receipt.planRegNo }}</td>
              <td>{{ receipt.status }}</td>
              <td>{{ formatTime(receipt.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
        <div class="page-actions">
          <button
            v-if="canIssueCredential"
            class="btn primary" data-testid="issue-credential" type="button" @click="issueCredential"
          >按此有效回执补齐我的凭据</button>
          <button class="btn" type="button" data-testid="close-trace" @click="traceTarget = null">关闭</button>
        </div>
      </div>
    </div>

    <footer class="page-foot">
      <span>共 {{ total }} 条{{ meta.name }}记录</span>
      <span v-if="errorMessage" class="error-text" data-testid="error-message">{{ errorMessage }}</span>
      <span v-else-if="okMessage" class="ok-text" data-testid="ok-message">{{ okMessage }}</span>
    </footer>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'

import {
  createEntry,
  downloadEntries,
  listEntries,
  moduleMeta,
  runAction as applyAction,
} from '@/api/local-service'
import {
  bindPlan,
  candidatePlansFor,
  claimHandover,
  completePlanTodo,
  currentSession,
  issueCredentialFromReceipt,
  myInbox,
  myTodos,
  ownershipView,
  receiptHistory,
  signIn as signInService,
  signOut as signOutService,
  traceByHandover,
  transferHandover,
} from '@/api/handover-service'
import * as handoverDomain from '@/domain/handover'
import * as planDomain from '@/domain/plan'
import type { EntryRow, HandoverReceipt, OperatorSession } from '@/data/types'

const props = defineProps<{ moduleKey: string }>()
const meta = moduleMeta(props.moduleKey)
const isHandover = props.moduleKey === 'handover'
const isPlan = props.moduleKey === 'plan'

const rows = ref<EntryRow[]>([])
const total = ref(0)
const errorMessage = ref('')
const okMessage = ref('')
const filters = ref<Record<string, string>>({})
const filterFields = meta.fields.slice(0, 3)
const showCreate = ref(false)
const creating = ref(false)
const createValues = ref<Record<string, string>>({})

const session = ref<OperatorSession | null>(currentSession())
const showSignIn = ref(false)
const signInName = ref('')

const inboxRows = ref<EntryRow[]>([])
const outboxRows = ref<EntryRow[]>([])
const todoRows = ref<EntryRow[]>([])
const lockedRows = ref<EntryRow[]>([])

const bindTarget = ref<EntryRow | null>(null)
const bindPlanRegNo = ref('')
const candidatePlans = ref<EntryRow[]>([])
const transferTarget = ref<EntryRow | null>(null)
const transferTaker = ref('')
const traceTarget = ref<EntryRow | null>(null)
const traceChain = ref<HandoverReceipt[]>([])
const traceMessage = ref('')

const stats = computed(() => [
  { label: meta.metrics[0], value: total.value },
  { label: meta.metrics[1], value: rows.value.filter((row) => row.status === meta.statuses[1]).length },
  {
    label: meta.metrics[2],
    value: rows.value.filter((row) => row.status === (meta.statuses.includes('已确认') ? '已确认' : meta.statuses[meta.statuses.length - 1])).length,
  },
])
const statusSummary = computed(() =>
  meta.statuses.map((status) => ({
    status,
    count: rows.value.filter((row) => String(row.status) === status).length,
  })),
)

function flash(message: string, ok = true) {
  if (ok) {
    okMessage.value = message
    errorMessage.value = ''
  } else {
    errorMessage.value = message
    okMessage.value = ''
  }
}

function refreshOperatorView() {
  session.value = currentSession()
  if (!session.value) {
    inboxRows.value = []
    outboxRows.value = []
    todoRows.value = []
    lockedRows.value = []
    return
  }
  const view = ownershipView(session.value.person)
  inboxRows.value = view.inbox
  outboxRows.value = view.outbox
  todoRows.value = view.todos
  lockedRows.value = view.lockedHandovers
}

function resetFilters() {
  filters.value = {}
  void reload()
}

function filterMine() {
  if (!session.value) return
  if (isHandover) {
    filters.value = { 接手人员: session.value.person }
  } else if (isPlan) {
    filters.value = { 待办归属: session.value.person }
  }
  void reload()
}

async function exportRows() {
  errorMessage.value = ''
  try {
    await downloadEntries(meta.key, filters.value)
  } catch (error) {
    flash(error instanceof Error ? error.message : '导出失败', false)
  }
}

function openCreate() {
  createValues.value = Object.fromEntries(meta.fields.map((field) => [field, '']))
  errorMessage.value = ''
  showCreate.value = true
}

async function submitCreate() {
  creating.value = true
  errorMessage.value = ''
  try {
    const result = await createEntry(meta.key, createValues.value)
    if (!result.ok) throw new Error(result.message)
    showCreate.value = false
    await reload()
    flash(result.message)
  } catch (error) {
    flash(error instanceof Error ? error.message : '登记失败', false)
  } finally {
    creating.value = false
  }
}

// ============================================================
// 经办凭据
// ============================================================

function openSignIn() {
  signInName.value = session.value?.person ?? ''
  showSignIn.value = true
}

function doSignIn() {
  const result = signInService(signInName.value)
  if (!result.ok) {
    flash(result.message, false)
    return
  }
  showSignIn.value = false
  signInName.value = ''
  refreshOperatorView()
  void reload()
  flash(result.message)
}

function doSignOut() {
  const result = signOutService()
  refreshOperatorView()
  void reload()
  flash(result.message)
}

// ============================================================
// 交接：绑定 / 签收 / 转交
// ============================================================

function canBind(row: EntryRow): boolean {
  return (
    handoverDomain.isClaimable(row) &&
    !!session.value &&
    String(row['交出人员'] ?? '') === session.value.person
  )
}

function canTransfer(row: EntryRow): boolean {
  return (
    handoverDomain.isClaimable(row) &&
    !!session.value &&
    String(row['交出人员'] ?? '') === session.value.person &&
    !!String(row['绑定计划编号'] ?? '').trim()
  )
}

function canClaim(row: EntryRow): boolean {
  return (
    handoverDomain.isClaimable(row) &&
    !!session.value &&
    String(row['接手人员'] ?? '') === session.value.person
  )
}

function hasHandoverAction(row: EntryRow): boolean {
  return canBind(row) || canTransfer(row) || canClaim(row) || (String(row['关联回执'] ?? '') !== '—')
}

function openBind(row: EntryRow) {
  bindTarget.value = row
  candidatePlans.value = candidatePlansFor(Number(row.id))
  bindPlanRegNo.value = String(row['绑定计划编号'] ?? candidatePlans.value[0]?.['登记编号'] ?? '')
}

function submitBind() {
  if (!bindTarget.value) return
  const result = bindPlan(Number(bindTarget.value.id), bindPlanRegNo.value)
  flash(result.message, result.ok)
  if (result.ok) bindTarget.value = null
  void reload(true).then(refreshOperatorView)
}

function claim(row: EntryRow) {
  const result = claimHandover(Number(row.id), String(row['生效版本'] ?? '1'))
  flash(result.message, result.ok)
  void reload(true).then(refreshOperatorView)
}

function openTransfer(row: EntryRow) {
  transferTarget.value = row
  transferTaker.value = ''
}

function submitTransfer() {
  if (!transferTarget.value) return
  const result = transferHandover(
    Number(transferTarget.value.id),
    transferTaker.value,
    String(transferTarget.value['生效版本'] ?? '1'),
  )
  flash(result.message, result.ok)
  if (result.ok) transferTarget.value = null
  void reload(true).then(refreshOperatorView)
}

// ============================================================
// 安排待办
// ============================================================

function canComplete(row: EntryRow): boolean {
  return (
    planDomain.hasOpenTodo(row) &&
    !!session.value &&
    String(row['待办归属'] ?? '') === session.value.person
  )
}

function completeTodo(row: EntryRow) {
  const result = completePlanTodo(Number(row.id), String(row['生效版本'] ?? '1'))
  flash(result.message, result.ok)
  void reload(true).then(refreshOperatorView)
}

// ============================================================
// 回执链
// ============================================================

function openTrace(row: EntryRow) {
  traceTarget.value = row
  const traced = traceByHandover(Number(row.id))
  traceChain.value = traced.chain
  traceMessage.value = traced.message
}

function openPlanTrace(row: EntryRow) {
  const linked = receiptHistory().find((item) => item.receiptId === String(row['关联回执'] ?? ''))
  if (!linked) {
    flash('该安排没有关联的交接回执', false)
    return
  }
  const handoverRow = rows.value.find((item) => Number(item.id) === linked.handoverId)
  if (handoverRow) {
    openTrace(handoverRow)
  } else {
    traceTarget.value = row
    const traced = traceByHandover(linked.handoverId)
    traceChain.value = traced.chain
    traceMessage.value = traced.message
  }
}

const canIssueCredential = computed(() => {
  if (!session.value || !traceChain.value.length) return false
  const active = traceChain.value.find((item) => item.status === '有效')
  return !!active && active.toPerson === session.value.person
})

function issueCredential() {
  const active = traceChain.value.find((item) => item.status === '有效')
  if (!active) {
    flash('没有有效回执可用于补齐凭据', false)
    return
  }
  const result = issueCredentialFromReceipt(active.receiptId)
  flash(result.message, result.ok)
  if (result.ok) refreshOperatorView()
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString('zh-CN', { hour12: false })
}

async function runAction(action: string, row: EntryRow) {
  try {
    const result = await applyAction(meta.key, Number(row.id), action)
    flash(result.message, result.ok)
    await reload(true)
  } catch (error) {
    flash(error instanceof Error ? error.message : '操作失败', false)
  }
}

let requestNumber = 0
async function reload(keepMessage = false) {
  const current = ++requestNumber
  // 动作刚写入的成功/错误提示不能被随后的列表刷新清掉
  if (!keepMessage) errorMessage.value = ''
  try {
    const payload = await listEntries(meta.key, filters.value)
    if (current !== requestNumber) return
    rows.value = payload.items
    total.value = payload.total
    refreshOperatorView()
  } catch (error) {
    if (current === requestNumber) flash(error instanceof Error ? error.message : '业务列表读取失败', false)
  }
}

/** 供筛选表单 @submit 使用的无参刷新入口。 */
function submitFilter() {
  void reload()
}

// 另一个窗口写入后，本窗口自动刷新，避免停留在领取前的旧快照。
function onStorageChange(event: StorageEvent) {
  if (event.key && event.key.startsWith('fiber-patrol-desk:')) {
    void reload()
  }
}

onMounted(() => {
  void reload()
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorageChange)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('storage', onStorageChange)
  }
})
</script>
