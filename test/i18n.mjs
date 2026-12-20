/**
 * 文案闸门（0.12.16 发布前二校补上）：
 *   1. zh / en 词典键集合必须一致、值非空；
 *   2. 同一个键在两种语言里的 {占位符} 必须一致（否则 interpolate 会留一个裸 {n}）；
 *   3. 英文词典里不能混进中文字符；中英完全相同的键只允许白名单（专有名词）；
 *   4. 词典之外的界面代码里不能硬编码中文（注释与 console.warn 日志不算）。
 *
 * 运行：node test/i18n.mjs
 */
import { readFileSync } from 'node:fs'

const src = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

const assert = (condition, message) => {
  if (!condition) {
    console.error('FAIL: ' + message)
    process.exitCode = 1
  } else {
    console.log('ok  ' + message)
  }
}

const start = src.indexOf('const DICT = {')
const end = src.indexOf('\n    function interpolate(')
assert(start > 0 && end > start, '能在 client.js 里定位到 DICT 词典')
const body = src.slice(src.indexOf('=', start) + 1, end).trim()
const DICT = new Function('return ' + body)()
const zh = DICT.zh || {}
const en = DICT.en || {}
const zhKeys = Object.keys(zh)
const enKeys = Object.keys(en)

// 1) 键集合一致
const missingInEn = zhKeys.filter((k) => !(k in en))
const extraInEn = enKeys.filter((k) => !(k in zh))
assert(zhKeys.length > 200, '词典规模合理（zh ' + zhKeys.length + ' 条）')
assert(missingInEn.length === 0, '每个中文键都有英文对照（缺：' + missingInEn.slice(0, 8).join(', ') + '）')
assert(extraInEn.length === 0, '英文没有多余键（多：' + extraInEn.slice(0, 8).join(', ') + '）')

// 2) 值非空 + 占位符一致
const placeholders = (value) => (String(value).match(/\{(\w+)\}/g) || []).sort().join(',')
const empty = zhKeys.filter((k) => typeof zh[k] !== 'string' || !zh[k].trim() || typeof en[k] !== 'string' || !en[k].trim())
assert(empty.length === 0, '没有空文案（' + empty.join(', ') + '）')
const badPh = zhKeys.filter((k) => k in en && placeholders(zh[k]) !== placeholders(en[k]))
assert(badPh.length === 0, '同一键的中英文占位符一致（不一致：' + badPh.join(', ') + '）')

// 3) 英文里不混中文；中英相同仅白名单
const CJK = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
const cjkInEn = enKeys.filter((k) => CJK.test(String(en[k])))
assert(cjkInEn.length === 0, '英文词典没有中文字符（' + cjkInEn.map((k) => k + '=' + en[k]).join(' | ') + '）')
const SAME_OK = new Set(['cap.agents'])
const same = enKeys.filter((k) => zh[k] === en[k] && !SAME_OK.has(k))
assert(same.length === 0, '中英完全相同的键仅在白名单内（其余：' + same.join(', ') + '）')

// 4) 词典之外的界面代码不硬编码中文（注释、console 日志除外）
const code = src.slice(0, start) + src.slice(end)
const hard = []
code.split('\n').forEach((raw, index) => {
  let line = raw.replace(/\/\*.*?\*\//g, '').replace(/\/\/.*$/, '')
  if (/^\s*\*/.test(line)) return
  if (/console\.(warn|error|log)\(/.test(line)) return
  // 纯字形符号（全角加号、勾、箭头等）不是文案，先剥掉再查
  const textOnly = line.replace(/[＋✓×·…→←↑↓▸▾−]/g, '')
  if (CJK.test(textOnly)) hard.push('第 ' + (index + 1) + ' 行：' + line.trim().slice(0, 80))
})
assert(hard.length === 0, '界面代码没有硬编码中文（' + hard.slice(0, 3).join(' ; ') + '）')

// 5) t('字面量') 用到的键都在词典里（前缀拼接的 job./phase./cap. 等由别处覆盖）
const literalKeys = new Set()
for (const m of code.matchAll(/\bt\(\s*'([^']+)'\s*[,)]/g)) literalKeys.add(m[1])
const unknown = [...literalKeys].filter((k) => !(k in zh) && !k.endsWith('.'))
assert(unknown.length === 0, 't() 用到的字面量键都在词典里（缺：' + unknown.join(', ') + '）')

console.log(process.exitCode ? '\nI18N FAILED' : '\nI18N PASSED')