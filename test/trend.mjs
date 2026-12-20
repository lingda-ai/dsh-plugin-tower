/**
 * 近 7 日趋势测试：报告里的「四、近 7 日趋势」按本地日期分桶统计已收口作业。
 * 纯读会话记录，不写任何文件；跨天分桶、窗口外排除、坏会话跳过都要对。
 *
 * 运行：node test/trend.mjs
 */
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sandbox = mkdtempSync(join(tmpdir(), 'tower-trend-'))
const home = join(sandbox, 'dsh')
mkdirSync(join(home, '.dsh', 'tower'), { recursive: true })
process.env.DSH_HOME = home
const { __internal } = await import('../index.js')

const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

const now = Date.now()
const DAY = 86400000
const dayKey = (ms) => {
  const d = new Date(ms)
  const pad = (n) => (n < 10 ? '0' + n : String(n))
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
}
const settled = (jobId, finishedAt, status) => [
  { type: 'job/registered', time: finishedAt - 5000, data: { jobId, label: 'job ' + jobId, startedAt: finishedAt - 5000 } },
  { type: 'job/settled', time: finishedAt, data: { jobId, label: 'job ' + jobId, startedAt: finishedAt - 5000, finishedAt, status, detail: status === 'failed' ? 'exit code: 1' : '' } },
]

const sessions = [
  {
    id: 's-today',
    createdAt: now - 3600000,
    events: [...settled('a1', now - 60000, 'completed'), ...settled('a2', now - 120000, 'failed'), ...settled('a3', now - 180000, 'killed')],
  },
  { id: 's-yesterday', createdAt: now - 2 * DAY, events: settled('b1', now - DAY, 'completed') },
  { id: 's-8days', createdAt: now - 9 * DAY, events: settled('c1', now - 8 * DAY, 'failed') },
  { id: 's-broken', createdAt: now - 3 * DAY, broken: true },
]

const ctx = {
  get(name) {
    if (name === 'sessionPersistence') {
      return {
        list: async () => sessions.map((s) => ({ header: { id: s.id, createdAt: s.createdAt, cwd: '/tmp/x' }, revision: 'r1' })),
        open: async (id) => {
          const found = sessions.find((s) => s.id === id)
          if (found.broken) throw new Error('corrupt')
          return { read: async () => ({ events: found.events }), close: async () => {} }
        },
      }
    }
    if (name === 'agents') return { list: () => [] }
    if (name === 'jobs') return { list: () => [] }
    return null
  },
}

const trend = await __internal.collectDailyActivity(ctx, now, 7)
assert(trend.ok === true, '趋势读取成功')
assert(trend.days.length === 7, '固定返回 7 个日桶')
assert(trend.days[6].date === dayKey(now), '最后一桶是今天')
assert(trend.days[0].date === dayKey(now - 6 * DAY), '第一桶是 6 天前')
const today = trend.days[6]
assert(today.total === 3 && today.completed === 1 && today.failed === 1 && today.killed === 1, '今天桶：完成 1 / 失败 1 / 终止 1')
const yesterday = trend.days[5]
assert(yesterday.total === 1 && yesterday.completed === 1, '昨天桶：完成 1（跨天分桶正确）')
assert(trend.total === 4, '8 天前的作业不计入 7 日窗口')
assert(trend.scanned === 4 && trend.readable === 3, '坏会话被跳过但如实计数')

const missing = await __internal.collectDailyActivity({ get: () => null }, now, 7)
assert(missing.ok === false && missing.days.length === 0 && missing.error.indexOf('不可用') >= 0, '没有会话持久化时如实返回不可用')

// 报告里的趋势段落：总量为 0 时如实写没有
const zeroCtx = {
  get(name) {
    if (name === 'sessionPersistence') {
      return { list: async () => [], open: async () => ({ read: async () => ({ events: [] }), close: async () => {} }) }
    }
    if (name === 'agents') return { list: () => [] }
    if (name === 'jobs') return { list: () => [] }
    return null
  },
}
const report = await __internal.buildShiftReport(zeroCtx, 24)
assert(report.ok === true && report.markdown.indexOf('## 四、近 7 日趋势') >= 0, '报告包含近 7 日趋势小节')
assert(report.markdown.indexOf('最近 7 天没有已收口的后台作业') >= 0, '没有作业时趋势写「没有」而不是空表')

console.log(process.exitCode ? '\nTREND FAILED' : '\nTREND PASSED')