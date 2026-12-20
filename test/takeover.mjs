/**
 * 接手（session.prompt）测试：从塔台直接给一个待处置的会话发一句用户指令。
 *
 * 存在的理由：以前「待处置」只能「打开会话」跳过去再手写一遍；
 * 现在塔台给每条待处置预填一句建议指令，用户改完点发送，走宿主公开的 sessionController.prompt，
 * 和用户在输入框里发消息是同一条路径（不是绕过宿主往 agent 里塞东西）。
 *
 * 运行：node test/takeover.mjs
 */
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const sandbox = mkdtempSync(join(tmpdir(), 'tower-takeover-'))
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

// ---------- 1) 建议指令：每条待处置都有，且说人话 ----------
const blockedPrompt = __internal.suggestPromptFor({
  code: 'goal.blocked',
  title: '需要确认是否删库',
  detail: '迁移数据',
})
assert(blockedPrompt.indexOf('目标受阻') >= 0 && blockedPrompt.indexOf('需要确认是否删库') >= 0, 'goal.blocked 的建议指令带受阻原因')
const pausedPrompt = __internal.suggestPromptFor({ code: 'goal.paused', title: '目标已暂停，等你决定是否继续', detail: '把右侧栏插件做成可交付产品' })
assert(pausedPrompt.indexOf('继续推进目标') >= 0 && pausedPrompt.indexOf('把右侧栏插件做成可交付产品') >= 0, 'goal.paused 的建议指令带目标原文')
const idlePrompt = __internal.suggestPromptFor({ code: 'goal.idle', title: '目标在推进，但已经有 25 分钟没有动静', detail: '整理迁移脚本' })
assert(idlePrompt.indexOf('整理迁移脚本') >= 0 && idlePrompt.indexOf('没有新进展') >= 0, 'goal.idle 的建议指令带目标原文并追问进度')
// 真机验证：提问卡必须由人在会话里作答，塔台发消息（queue / steer）都解不开 → 不给建议指令、不出「接手」
const questionPrompt = __internal.suggestPromptFor({ code: 'question.waiting', title: '在等你回答：选 A 还是 B？', detail: '回答之后 agent 才会继续' })
assert(questionPrompt === '', 'question.waiting 不给建议指令（接手解不开提问，只留「打开会话」）')
const stalledPrompt = __internal.suggestPromptFor({ code: 'flight.stalled', title: '显示执行中，但已经有 40 分钟没有任何新事件', detail: 'x' })
assert(stalledPrompt.indexOf('你还在执行吗') >= 0, 'flight.stalled 的建议指令是问进度')
const jobPrompt = __internal.suggestPromptFor({ code: 'job.failed', title: 'pnpm build 失败', detail: 'exit code: 1' })
assert(jobPrompt.indexOf('后台作业失败') >= 0 && jobPrompt.indexOf('pnpm build 失败') >= 0, 'job.failed 的建议指令带作业名')
const fallbackPrompt = __internal.suggestPromptFor({ code: 'whatever' })
assert(typeof fallbackPrompt === 'string' && fallbackPrompt.length > 0, '未知类型也有兜底建议指令')

// ---------- 1b) 「作业失败」的判定：宿主把非 0 退出记成 completed，只在 detail 里写 exit code ----------
// 真机实测：sh -c 'sleep 5; exit 3' 收口为 {status:'completed', detail:'exit code: 3'}，只认 failed 会全部漏掉。
assert(__internal.isJobFailure({ status: 'failed', detail: '' }) === true, '宿主报 failed → 算失败')
assert(__internal.isJobFailure({ status: 'completed', detail: 'exit code: 3' }) === true, 'completed + exit code 3 → 算失败')
assert(__internal.isJobFailure({ status: 'completed', detail: 'exit code: 0' }) === false, 'completed + exit code 0 → 不算失败')
assert(__internal.isJobFailure({ status: 'completed', detail: '' }) === false, 'completed 没写退出码 → 不算失败')
assert(__internal.isJobFailure({ status: 'killed', detail: 'exit code: 137' }) === false, 'killed → 不算失败（是被终止，不是失败）')
assert(__internal.isJobFailure({ status: 'running', detail: 'exit code: 3' }) === false, '还在跑 → 不算失败')
assert(__internal.exitCodeOfDetail('exit code: 3') === 3 && __internal.exitCodeOfDetail('stopped; exit code: 130') === 130 && __internal.exitCodeOfDetail('boom') === null, '退出码解析：支持前缀与无退出码')
const projFail = __internal.projectJob({ id: 'j9', label: 'pnpm test', kind: 'bash', status: 'completed', detail: 'exit code: 2', finishedAt: now, startedAt: now - 500 })
assert(projFail.status === 'failed' && projFail.exitCode === 2, 'projectJob：非 0 退出的 completed 作业归成 failed 并带 exitCode')
const projOk = __internal.projectJob({ id: 'j10', label: 'pnpm build', kind: 'bash', status: 'completed', detail: 'exit code: 0', finishedAt: now, startedAt: now - 500 })
assert(projOk.status === 'completed' && projOk.exitCode === 0, 'projectJob：exit code 0 保持 completed')
const rebuilt = __internal.readJobsFromEvents([
  { type: 'job/registered', time: now - 1000, data: { jobId: 'b1', kind: 'bash', label: 'pnpm test', startedAt: now - 1000 } },
  { type: 'job/settled', time: now, data: { jobId: 'b1', kind: 'bash', label: 'pnpm test', startedAt: now - 1000, finishedAt: now, status: 'completed', detail: 'exit code: 1' } },
])
assert(rebuilt.length === 1 && rebuilt[0].status === 'failed', '历史作业重建：completed + exit code 1 → failed（报告/趋势里的失败数才算得对）')

// ---------- 2) collectAttention 给每条都挂上 prompt ----------
const flight = {
  sessionId: 's1',
  cwdName: 'tower',
  running: true,
  lastEventAt: now - 40 * 60000,
  goal: { phase: 'blocked', blockedMessage: '需要确认是否删库', objective: '迁移数据', updatedAt: now },
  jobs: [{ id: 'j1', label: 'pnpm build', status: 'failed', detail: 'exit code: 1', finishedAt: now, startedAt: now - 1000 }],
}
const items = __internal.collectAttention([flight], now, { idleMinutes: 20 }, [{ sessionId: 's1', summary: '选 A 还是 B？', at: now }])
assert(items.length >= 4, '构造出多条待处置')
const questionItem = items.find((item) => item.code === 'question.waiting')
assert(Boolean(questionItem) && questionItem.prompt === undefined, '「在等你回答」不带 prompt（面板不渲染「接手」）')
assert(items.filter((item) => item.code !== 'question.waiting').every((item) => typeof item.prompt === 'string' && item.prompt.length > 0), '其余待处置都带 prompt 草稿')
assert(items.some((item) => item.code === 'flight.stalled' && item.prompt.indexOf('你还在执行吗') >= 0), '假活项的 prompt 是追问进度')
assert(items.some((item) => item.code === 'goal.blocked' && item.prompt.indexOf('需要确认是否删库') >= 0), '受阻项的 prompt 带受阻原因')

// ---------- 3) session.prompt 动作 ----------
const posted = []
function makeCtx(options) {
  const opts = options || {}
  return {
    get(name) {
      if (name === 'agents') return { get: (id) => (opts.agent === false ? undefined : { id }) }
      if (name === 'sessionController') {
        if (opts.controller === false) return null
        return {
          prompt: async (request, signal) => {
            posted.push({ request, signal })
            if (opts.throws) throw new Error('session busy')
            if (opts.reject) return { accepted: false }
            return { accepted: true }
          },
        }
      }
      if (name === 'jobs') return { list: () => [] }
      return null
    },
  }
}

let result = await __internal.handleAction(makeCtx(), { action: 'session.prompt', sessionId: 'session-a', text: '  继续推进目标：迁移数据  ' })
assert(result.ok === true && result.result.accepted === true, 'session.prompt 成功')
assert(posted.length === 1, '调用了一次宿主 sessionController.prompt')
const sent = posted[0].request
assert(sent.sessionId === 'session-a', '请求里带 sessionId')
assert(typeof sent.requestId === 'string' && sent.requestId.indexOf('tower-') === 0, 'requestId 由塔台生成并带前缀')
assert(sent.mode === 'queue', '默认 queue（不打断正在跑的这一轮）')
assert(Array.isArray(sent.content) && sent.content.length === 1 && sent.content[0].type === 'text', 'content 是单条文本')
assert(sent.content[0].text === '继续推进目标：迁移数据', '指令去掉首尾空白后原样发出')
assert(posted[0].signal instanceof AbortSignal, '第二个参数传 AbortSignal')
const recorded = __internal.recentActions().find((entry) => entry.verb === 'prompt')
assert(Boolean(recorded) && recorded.sessionId === 'session-a' && recorded.outcome === 'queue', '动作记入处置历史（verb=prompt）')

posted.length = 0
result = await __internal.handleAction(makeCtx(), { action: 'session.prompt', sessionId: 'session-a', text: '插一句', mode: 'steer' })
assert(result.ok === true && posted[0].request.mode === 'steer' && result.result.mode === 'steer', '显式 steer 被透传')

posted.length = 0
result = await __internal.handleAction(makeCtx(), { action: 'session.prompt', sessionId: 'session-a', text: '   ' })
assert(result.ok === false && posted.length === 0, '空指令被拒绝且不发')
result = await __internal.handleAction(makeCtx(), { action: 'session.prompt', sessionId: 'session-a', text: 'x'.repeat(2001) })
assert(result.ok === false && posted.length === 0, '超长指令被拒绝且不发')
result = await __internal.handleAction(makeCtx({ agent: false }), { action: 'session.prompt', sessionId: 'session-a', text: 'x' })
assert(result.ok === false && result.error.indexOf('不在运行') >= 0 && posted.length === 0, '会话不在运行 → 明确报错且不发')
result = await __internal.handleAction(makeCtx({ controller: false }), { action: 'session.prompt', sessionId: 'session-a', text: 'x' })
assert(result.ok === false && result.error.indexOf('不支持') >= 0, '宿主缺少 sessionController.prompt → 明确报错')
result = await __internal.handleAction(makeCtx({ reject: true }), { action: 'session.prompt', sessionId: 'session-a', text: 'x' })
assert(result.ok === false && result.error.indexOf('没有接受') >= 0, '宿主返回 accepted:false → 如实失败')
result = await __internal.handleAction(makeCtx({ throws: true }), { action: 'session.prompt', sessionId: 'session-a', text: 'x' })
assert(result.ok === false && result.error.indexOf('session busy') >= 0, '宿主抛错 → 把错误原样带回')

// ---------- 4) 能力位 ----------
assert(__internal.collectCapabilities(makeCtx()).prompt === true, '有 sessionController.prompt 时 caps.prompt=true')
assert(__internal.collectCapabilities(makeCtx({ controller: false })).prompt === false, '没有 sessionController 时 caps.prompt=false（面板据此隐藏「接手」）')

console.log(process.exitCode ? '\nTAKEOVER FAILED' : '\nTAKEOVER PASSED')