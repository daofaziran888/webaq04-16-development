/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  hold?: { action: string; source: string; match_field: string; source_status: string; message: string } | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}

/** 巡线交接签出的经办凭据：一个窗口同一时刻只持有一个人的凭据。 */
export type OperatorSession = {
  person: string
  credentialId: string
  credential: string
  source: string
  issuedAt: string
  /** 按回执补齐凭据时，记录赋予资格的那笔有效回执。 */
  sourceReceiptId?: string
}

/** 交接回执：每次签收/转交都留痕，是取得办理资格的唯一凭据链。 */
export type HandoverReceipt = {
  receiptId: string
  handoverId: number
  sequence: number
  fromPerson: string
  toPerson: string
  segment: string
  planRegNo: string
  action: '签收' | '转交'
  status: '有效' | '已失效'
  credentialId: string
  sourceReceiptId: string
  createdAt: string
  note: string
}
