import { SEED_ROWS } from './seed'
import type { EntryRow, HandoverReceipt, OperatorSession } from './types'

// 本地持久化：数据放在 localStorage 里，刷新、关掉再打开都还在。
const STORAGE_KEY = 'fiber-patrol-desk:entries'
// 经办凭据放 sessionStorage：每个浏览器窗口独立持有，
// 两个窗口可以同时持有不同经办人的凭据，关掉窗口凭据即失效。
export const SESSION_KEY = 'fiber-patrol-desk:session'
export const RECEIPT_KEY = 'fiber-patrol-desk:receipts'

// 旧版本台账缺少经办字段时按默认值补齐，避免历史数据报错。
const HANDOVER_DEFAULTS: Record<string, string> = {
  绑定计划编号: '',
  领取状态: '待领取',
  实际接手人: '',
  关联回执: '—',
}
const PLAN_DEFAULTS: Record<string, string> = {
  待办状态: '无待办',
  待办归属: '',
  关联回执: '—',
}

function normalizeRows(key: string, rows: EntryRow[]): EntryRow[] {
  const defaults = key === 'handover' ? HANDOVER_DEFAULTS : key === 'plan' ? PLAN_DEFAULTS : null
  if (!defaults) return rows
  return rows.map((row) => ({ ...defaults, ...row, 生效版本: String(row['生效版本'] ?? '1') }))
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    const merged = { ...fallback, ...parsed }
    return Object.fromEntries(Object.entries(merged).map(([key, rows]) => [key, normalizeRows(key, rows)]))
  } catch {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

let cache: Record<string, EntryRow[]> | null = null

// 另一个窗口（标签页）写入后，本窗口的内存缓存必须作废，
// 否则旧窗口会用领取前的快照覆盖对方已经生效的接手。
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) cache = null
  })
}

export function allRows(): Record<string, EntryRow[]> {
  if (cache === null) {
    cache = readStorage()
  }
  return cache
}

export function listRows(key: string): EntryRow[] {
  return allRows()[key] ?? []
}

export function saveRows(key: string, rows: EntryRow[]): void {
  const next = { ...allRows(), [key]: rows }
  cache = next
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  }
}

export function resetRows(key: string): EntryRow[] {
  const rows = clone(SEED_ROWS[key] ?? [])
  saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

// ============================================================
// 经办凭据（每个浏览器窗口独立持有）
// ============================================================

export function readSession(): OperatorSession | null {
  if (typeof window === 'undefined' || !window.sessionStorage) return null
  const raw = window.sessionStorage.getItem(SESSION_KEY)
  if (!raw) return null
  try {
    return JSON.parse(raw) as OperatorSession
  } catch {
    return null
  }
}

export function writeSession(session: OperatorSession | null): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return
  if (session) {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(session))
  } else {
    window.sessionStorage.removeItem(SESSION_KEY)
  }
}

// ============================================================
// 交接回执链（全局留痕，谁都能查但只有服务层能写）
// ============================================================

export function readReceipts(): HandoverReceipt[] {
  if (typeof window === 'undefined' || !window.localStorage) return []
  const raw = window.localStorage.getItem(RECEIPT_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as HandoverReceipt[]
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

export function writeReceipts(receipts: HandoverReceipt[]): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  window.localStorage.setItem(RECEIPT_KEY, JSON.stringify(receipts))
}
