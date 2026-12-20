/**
 * 产出捕获测试：从 tool/call + tool/result 事件里认出「写过的文件」和「交付的产物」。
 * 规则：
 *   - 只认 write / edit / apply_patch / str_replace_editor / present，且必须是成功结果（isError !== true）
 *   - apply_patch 只取 Add / Update / Move to，Delete 不算
 *   - 相对路径按会话 cwd 解析；同一文件多次写入合并为一条并带次数，交付过的标成 present
 * 运行：node test/outputs.mjs
 */
import { __internal } from '../index.js'

const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

const now = Date.now()
const call = (callId, name, args, time) => ({ type: 'tool/call', time, data: { callId, name, arguments: JSON.stringify(args) } })
const result = (callId, time, isError = false) => ({
  type: 'tool/result',
  time,
  data: { message: { toolCallId: callId, isError, content: [] } },
})

const cwd = '/tmp/projects/demo'

// 1) write / edit 成功 → 进产出
const basic = __internal.readOutputsFromEvents(
  [
    call('c1', 'write', { file_path: '/tmp/projects/demo/report.md', content: '# hi' }, now - 50000),
    result('c1', now - 49000),
    call('c2', 'edit', { file_path: 'src/app.js', old_string: 'a', new_string: 'b' }, now - 40000),
    result('c2', now - 39000),
    call('c3', 'read', { file_path: '/tmp/projects/demo/secret.txt' }, now - 30000),
    result('c3', now - 29000),
  ],
  cwd,
)
assert(basic.length === 2, '只统计 write/edit，read 不算产出')
assert(basic[0].name === 'app.js' && basic[0].path === '/tmp/projects/demo/src/app.js', '相对路径按会话 cwd 解析成绝对路径')
assert(basic[0].kind === 'edit', 'edit 标成 edit')
assert(basic[1].name === 'report.md' && basic[1].kind === 'write', 'write 标成 write 且按时间倒序')

// 2) 失败的写入不算产出
const failed = __internal.readOutputsFromEvents(
  [call('f1', 'write', { file_path: '/tmp/projects/demo/bad.md', content: 'x' }, now - 5000), result('f1', now - 4000, true)],
  cwd,
)
assert(failed.length === 0, '失败的 write（isError）不算产出')

// 3) 没有结果的调用不算（还没落地）
const pending = __internal.readOutputsFromEvents([call('p1', 'write', { file_path: '/tmp/projects/demo/wip.md', content: 'x' }, now - 1000)], cwd)
assert(pending.length === 0, '只有 tool/call 还没有 result 的不算')

// 4) apply_patch：Add / Update / Move to 都算，Delete 不算
const patch = `*** Begin Patch
*** Add File: docs/new.md
+hello
*** Update File: src/app.js
@@
-a
+b
*** Move to: src/main.js
*** Delete File: src/old.js
*** End Patch`
const patched = __internal.readOutputsFromEvents(
  [call('a1', 'apply_patch', { input: patch }, now - 20000), result('a1', now - 19000)],
  cwd,
)
const patchNames = patched.map((item) => item.name).sort()
assert(patchNames.join(',') === 'main.js,new.md', 'apply_patch 取 Add/Update/Move to，跳过 Delete')
assert(patched.every((item) => item.kind === 'patch'), 'apply_patch 项标成 patch')

// 5) present → 交付；同一文件先写后交付合并成一条并记次数
const presented = __internal.readOutputsFromEvents(
  [
    call('w1', 'write', { file_path: '/tmp/projects/demo/out/周报.docx', content: 'x' }, now - 30000),
    result('w1', now - 29000),
    call('w2', 'edit', { file_path: '/tmp/projects/demo/out/周报.docx', old_string: 'x', new_string: 'y' }, now - 10000),
    result('w2', now - 9000),
    call('pr1', 'present', { files: [{ path: 'out/周报.docx', description: '周报' }] }, now - 5000),
    result('pr1', now - 4000),
  ],
  cwd,
)
assert(presented.length === 1, '同一文件多次写入合并成一条')
assert(presented[0].kind === 'present', '交付过的文件标成 present')
assert(presented[0].count === 3, '次数统计 2 次写入 + 1 次交付 = 3')
assert(presented[0].at === now - 4000, '时间取最新一次')

// 6) 坏参数不炸
const garbage = __internal.readOutputsFromEvents(
  [
    { type: 'tool/call', time: now, data: { callId: 'bad', name: 'write', arguments: '{not json' } },
    { type: 'tool/result', time: now, data: { message: { toolCallId: 'bad', isError: false } } },
    { type: 'tool/call', time: now, data: { callId: 'bad2', name: 'edit', arguments: 'null' } },
    { type: 'tool/result', time: now, data: { message: { toolCallId: 'bad2' } } },
    null,
    { type: 'tool/call' },
  ],
  cwd,
)
assert(Array.isArray(garbage) && garbage.length === 0, '参数不是合法 JSON 时跳过而不抛')

// 7) 快照里带上 outputs；拿不到 snapshotEvents 的老宿主退化成空数组
function makeCtx(session) {
  const events = [
    call('s1', 'write', { file_path: '/tmp/projects/tower/README.md', content: '# readme' }, now - 10000),
    result('s1', now - 9000),
  ]
  return {
    get(name) {
      if (name === 'agents') {
        return {
          list: () => [{ id: 'session-a' }],
          turnBoundaryOf: () => ({ openTurnStartSeq: null, lastStepStartSeq: 1, lastStepBoundary: { kind: 'start', seq: 1 }, lastTurn: 2 }),
        }
      }
      if (name === 'sessions') {
        const base = {
          header: { id: 'session-a', createdAt: now - 3600000, cwd: '/tmp/projects/tower', isSeeded: false },
          eventAt: () => ({ time: now - 30000 }),
        }
        if (session === 'no-snapshot') return { get: () => base }
        return { get: () => Object.assign(base, { seq: events.length, snapshotEvents: (from) => events.slice(from || 0) }) }
      }
      if (name === 'goals') return { get: () => null }
      if (name === 'jobs') return { list: () => [] }
      return null
    },
  }
}

const snap = await __internal.buildSnapshot(makeCtx('with-snapshot'), { lean: false })
const flight = snap.flights[0]
assert(Array.isArray(flight.outputs) && flight.outputs.length === 1, '快照的航班带 outputs')
assert(flight.outputs[0].name === 'README.md' && flight.outputs[0].kind === 'write', 'outputs 内容正确')

const old = await __internal.buildSnapshot(makeCtx('no-snapshot'), { lean: false })
assert(Array.isArray(old.flights[0].outputs) && old.flights[0].outputs.length === 0, '老宿主没有 snapshotEvents → outputs 为空数组，不报错')

console.log(process.exitCode ? '\nOUTPUTS FAILED' : '\nOUTPUTS PASSED')