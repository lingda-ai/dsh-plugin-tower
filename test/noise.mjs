/**
 * 降噪与首次上手（0.12.16）纯函数测试：同会话合并 / 忽略本次 / 静音 1 小时 / 通知口径 / 上手进度存储。
 *
 * 这些函数同时被面板（PanelBody）和通知引擎（makeEntry）使用——两边必须同一口径：
 * 「我在面板里静音了，通知也不该再弹」。
 *
 * 运行：node test/noise.mjs
 */
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
let captured = null
const mem = new Map()
const fakeWindow = {
  __ModuleLoader__: { load: (mod) => { captured = mod } },
  navigator: { language: 'zh-CN' },
  localStorage: {
    getItem(k) { return mem.has(k) ? mem.get(k) : null },
    setItem(k, v) { mem.set(k, String(v)) },
  },
  setTimeout: (fn, ms) => setTimeout(fn, ms),
}
const fakeDocument = { hidden: false, addEventListener() {}, removeEventListener() {} }
new Function('window', 'document', 'navigator', src)(fakeWindow, fakeDocument, fakeWindow.navigator)
const mod = captured.factory((name) => {
  if (name === 'react') return {}
  throw new Error('unexpected require: ' + name)
})
const T = mod.__test

const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

const now = 1797000000000
const item = (code, sessionId, extra) => Object.assign({ level: 'urgent', code, sessionId, label: sessionId, title: code + '@' + sessionId }, extra || {})

// ---------- 1) attentionKeyOf：与通知去重同一口径 ----------
assert(T.attentionKeyOf(item('goal.blocked', 's1')) === 'goal.blocked:s1:', '无 jobId 的键：code:session:')
assert(T.attentionKeyOf(item('job.failed', 's1', { jobId: 'bash-1' })) === 'job.failed:s1:bash-1', '带 jobId 的键包含 jobId')

// ---------- 2) filterAttention：稍后 / 忽略 / 静音 三类收起 ----------
const list = [
  item('goal.blocked', 's1'),
  item('job.failed', 's1', { jobId: 'bash-1' }),
  item('goal.idle', 's2'),
  item('goal.paused', 's3'),
]
const a = T.filterAttention(list, {
  now,
  snooze: { 'goal.blocked:s1:': now + 1000 },
  mute: { s3: now + 60000 },
  ignored: { 'goal.idle:s2:': now },
})
assert(a.items.length === 1 && a.items[0].code === 'job.failed', '稍后 / 静音 / 忽略的条目都被挡掉，只剩没被收起的')
assert(a.snoozed === 1 && a.muted === 1 && a.ignored === 1, '三类收起分别计数（面板「已收起 N」用）')

const expired = T.filterAttention(list, {
  now,
  snooze: { 'goal.blocked:s1:': now - 1 },
  mute: { s3: now - 1 },
  ignored: {},
})
assert(expired.items.length === 4 && expired.snoozed === 0 && expired.muted === 0, '过期的稍后 / 静音自动恢复显示')

const noOpts = T.filterAttention(list, { now })
assert(noOpts.items.length === 4 && noOpts.snoozed === 0, '没有任何收起记录时原样返回')

// ---------- 3) pruneIgnored：条目消失就忘掉，以后重现会再提醒 ----------
const pruned = T.pruneIgnored({ 'goal.idle:s2:': 1, 'goal.blocked:s1:': 2 }, [item('goal.blocked', 's1')])
assert(Object.keys(pruned).length === 1 && pruned['goal.blocked:s1:'] === 2, '忽略记录只保留还存在的条目')
assert(Object.keys(T.pruneIgnored({ 'goal.idle:s2:': 1 }, [])).length === 0, '没有对应条目时忽略记录清空')

// ---------- 4) groupAttention：按会话合并、保序 ----------
const grouped = T.groupAttention([
  item('goal.blocked', 's1'),
  item('goal.idle', 's2'),
  item('job.failed', 's1', { jobId: 'bash-1' }),
  item('flight.stalled', 's1'),
])
assert(grouped.length === 2, '两个会话 → 两组')
assert(grouped[0].sessionId === 's1' && grouped[0].items.length === 3, 's1 的三条并成一组（保持首次出现顺序）')
assert(grouped[0].items.map((x) => x.code).join(',') === 'goal.blocked,job.failed,flight.stalled', '组内保持服务端给出的紧急度顺序')
assert(grouped[1].sessionId === 's2' && grouped[1].items.length === 1, 's2 单独一组')
assert(T.groupAttention([]).length === 0 && T.groupAttention(null).length === 0, '空输入不报错')

// ---------- 5) audibleAttention：面板与通知同一口径 ----------
mem.set('dsh-tower.mute.v1', JSON.stringify({ s2: now + 3600000 }))
mem.set('dsh-tower.ignored.v1', JSON.stringify({ 'goal.blocked:s1:': now }))
mem.set('dsh-tower.snooze.v1', JSON.stringify({ 'job.failed:s1:bash-1': now + 60000 }))
const audible = T.audibleAttention([...list, item('goal.idle', 's2')], now)
assert(audible.length === 1 && audible[0].sessionId === 's3', '被静音会话 / 被忽略条目 / 稍后窗口内的条目不弹通知')
mem.delete('dsh-tower.mute.v1')
mem.delete('dsh-tower.ignored.v1')
mem.delete('dsh-tower.snooze.v1')

// 已消失条目的忽略记录不阻塞同名新告警（新的 job 有新的 jobId）
mem.set('dsh-tower.ignored.v1', JSON.stringify({ 'job.failed:s1:bash-old': now }))
const freshJob = T.audibleAttention([item('job.failed', 's1', { jobId: 'bash-new' })], now)
assert(freshJob.length === 1, '旧作业的忽略记录不影响新的 jobId')
mem.delete('dsh-tower.ignored.v1')

// ---------- 6) 上手进度：只存四个布尔，默认全 false ----------
const zero = T.readOnboard()
assert(zero.dismissed === false && zero.sent === false && zero.takeover === false && zero.report === false, '首次打开：四个进度全为 false')
T.writeOnboard({ dismissed: false, sent: true, takeover: true, report: false, junk: 'x' })
const one = T.readOnboard()
assert(one.sent === true && one.takeover === true && one.report === false && one.dismissed === false, '写进去的进度能读回来')
assert(!('junk' in one), '只保留四个布尔，不存别的东西')
mem.set('dsh-tower.onboard.v1', 'not-json')
const broken = T.readOnboard()
assert(broken.dismissed === false && broken.sent === false, '存储损坏时按全新处理，不抛错')

console.log(process.exitCode ? '\nNOISE FAILED' : '\nNOISE PASSED')