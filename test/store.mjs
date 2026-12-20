/**
 * store 取数映射测试：面板状态机必须把后端快照里的 caps / policy / version / recent 原样带进 state。
 *
 * 这条测试补的是 0.12.15 真机验证逮到的一个坑：渲染测试喂的是手写快照，而真实 store 的 put()
 * 只拷了 counts/attention/flights/schedules——结果在真机上 caps 永远是 undefined，
 * 依赖 caps 的「建目标」「接手」按钮根本不出现，页脚也没有版本号。
 *
 * 运行：node test/store.mjs
 */
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let captured = null
const fakeWindow = {
  __ModuleLoader__: { load: (mod) => { captured = mod } },
  navigator: { language: 'zh-CN' },
  localStorage: { store: new Map(), getItem(k) { return this.store.has(k) ? this.store.get(k) : null }, setItem(k, v) { this.store.set(k, String(v)) } },
  setTimeout: (fn, ms) => setTimeout(fn, ms),
}
const fakeDocument = { hidden: false, addEventListener() {}, removeEventListener() {} }
new Function('window', 'document', 'navigator', src)(fakeWindow, fakeDocument, fakeWindow.navigator)
const mod = captured.factory((name) => {
  if (name === 'react') return {}
  throw new Error('unexpected require: ' + name)
})

const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

const payload = {
  ok: true,
  at: 1797000000000,
  version: '0.12.15',
  caps: { agents: true, goals: true, goalCreate: true, jobs: true, log: true, schedule: true, sessions: true, history: true, prompt: true },
  policy: { idleMinutes: 20, historyHours: 24, historyLimit: 20, notifyOnlyUrgent: true, autoPauseEnabled: false, autoPauseAfterMinutes: 45 },
  policyWarnings: ['团队策略文件解析失败'],
  counts: { live: 1, running: 1, urgent: 1, waiting: 0, jobs: 0, schedules: 0 },
  attention: [{ level: 'urgent', code: 'question.waiting', sessionId: 's1', title: '在等你回答：方案 A 还是方案 B？', prompt: '我暂时不在。请按你认为最合理的方案继续。', at: 1797000000000 }],
  flights: [{ sessionId: 's1', cwdName: 'workspace', running: true, jobs: [], outputs: [] }],
  schedules: [{ id: 'sched-1', title: '每日站会纪要', status: 'active' }],
  recent: [{ at: 1797000000000, verb: 'prompt', sessionId: 's1', label: '继续推进', outcome: 'queue' }],
  stream: { seen: 42, lastAt: 1796999990000, lastType: 'job/settled' },
}

const requested = []
globalThis.fetch = async (url) => {
  requested.push(String(url))
  return { ok: true, status: 200, json: async () => payload }
}

const store = mod.__test.createStore()
store.wantFull(true)
await store.refresh()
let s = store.get()
assert(s.ok === true, '完整快照刷新成功')
assert(s.version === '0.12.15', 'state 带版本号（页脚可显示）')
assert(s.caps && s.caps.prompt === true && s.caps.goalCreate === true, 'state 带 caps（接手 / 建目标按钮才可能出现）')
assert(s.policy && s.policy.idleMinutes === 20, 'state 带策略（策略行可显示）')
assert(Array.isArray(s.policyWarnings) && s.policyWarnings.length === 1, 'state 带策略警告')
assert(s.flights.length === 1 && s.flights[0].sessionId === 's1', '完整快照带航班')
assert(s.schedules.length === 1, '完整快照带定时')
assert(s.recent.length === 1 && s.recent[0].verb === 'prompt', 'state 带最近处置')
assert(s.attention[0].prompt.indexOf('我暂时不在') === 0, '待处置项的建议指令原样进入 state')
assert(requested[requested.length - 1] === '/dsh-tower/api', '完整模式请求全量快照')
assert(s.stream && s.stream.seen === 42 && s.stream.lastAt === 1796999990000, 'state 带事件流状态（值班自检要显示「最近事件多久前」）')

// 轻量包（只有入口按钮在看）：保留上一轮的 flights/recent，不把面板刷空
store.wantFull(false)
await store.refresh()
s = store.get()
assert(requested[requested.length - 1] === '/dsh-tower/api?counts=1', '轻量模式请求 counts=1')
assert(s.flights.length === 1 && s.recent.length === 1, '轻量刷新不清空已有航班与最近处置')
assert(s.caps && s.caps.prompt === true, '轻量刷新仍保留 caps')
assert(s.stream && s.stream.seen === 42, '轻量刷新仍带事件流状态')

// 后端报错时如实进 error，不假装有数据
globalThis.fetch = async () => ({ ok: false, status: 500, json: async () => ({ ok: false, error: 'boom' }) })
await store.refresh()
s = store.get()
assert(s.ok === false && s.loading === false && s.error.length > 0, '取数失败如实写 error')

console.log(process.exitCode ? '\nSTORE FAILED' : '\nSTORE PASSED')