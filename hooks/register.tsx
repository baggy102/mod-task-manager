import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Task, TaskKind, TaskStatus } from '../types'

type Api = EngineInterface

const PANE = 'mod-102'
const DAY = 86_400_000
const ACCENT = '#2dd4bf'
const WARN = '#f59e0b'
const MAX_CHARS = 30_000
const MAX_SESSIONS_PER_RUN = 8

const tasks = atom({ plugin: 'mod-102', key: 'tasks' } as const, [], {
  shape: 'tasks-1',
})
const selected = atom({ plugin: 'mod-102', key: 'selected' } as const, null)
const isBusy = atom({ plugin: 'mod-102', key: 'isBusy' } as const, false)

const KIND_LABEL: Record<TaskKind, string> = {
  promised: '약속',
  deferred: '보류 발언',
  error: '에러',
  missed: '누락',
}
const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '대기',
  doing: '진행 중',
  done: '완료',
  hold: '보류',
}
const STATUS_ICON: Record<TaskStatus, string> = {
  todo: '○',
  doing: '◐',
  done: '●',
  hold: '‖',
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'kind', 'quote', 'estimateHours', 'mergeInto'],
        properties: {
          title: { type: 'string' },
          kind: { type: 'string', enum: ['promised', 'deferred', 'error', 'missed'] },
          quote: { type: 'string' },
          estimateHours: { type: 'number' },
          mergeInto: { type: 'string' },
        },
      },
    },
  },
} as const

type Found = {
  title: string
  kind: TaskKind
  quote: string
  estimateHours: number
  mergeInto: string
}
type Meta = Record<string, { mtime: number; count: number }>

const ymd = (ms: number) => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')

  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
const norm = (s: string) => s.toLowerCase().replace(/[\s\p{P}]+/gu, '')
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

let isRunning = false
let root = ''

const key = (name: string) => `${name}:${root}`

// Tasks live per project (its root), across sessions, in the plugin's store.
const load = async ($: Api) => {
  root = await $.session.root()
  const saved = (await $.store.get(key('tasks'))) as Task[] | undefined
  await update($, tasks, () => saved ?? [])
}

const setTasks = async ($: Api, change: (list: Task[]) => Task[]) => {
  await update($, tasks, change)
  await $.store.set(key('tasks'), await read($, tasks))
}

const setStatus = (
  $: Api,
  id: string,
  status: TaskStatus,
) => setTasks($, list => list.map(t => (t.id === id ? { ...t, status } : t)))

const shiftDue = (
  $: Api,
  id: string,
  days: number,
) =>
  setTasks($, list =>
    list.map(t => (t.id === id ? { ...t, dueAt: t.dueAt + days * DAY } : t)),
  )

const remove = async ($: Api, id: string) => {
  const list = await read($, tasks)
  const gone = list.find(t => t.id === id)
  if (gone !== undefined) {
    const rejected = ((await $.store.get(key('rejected'))) as string[] | undefined) ?? []
    await $.store.set(key('rejected'), [...rejected, gone.title].slice(-50))
  }
  await setTasks($, l => l.filter(t => t.id !== id))
  await update($, selected, cur => (cur === id ? null : cur))
}

const analyze = async (
  $: Api,
  sessionId: string,
  isCurrent: boolean,
  timeoutMs: number,
): Promise<number> => {
  const rows = isCurrent
    ? await $.session.messages()
    : await $.session.messages({ id: sessionId })
  if (!Array.isArray(rows) || rows.length < 2) return -1

  const body = rows
    .filter(r => (r.text ?? '') !== '')
    .map(r => `${r.role === 'user' ? 'U' : 'A'}: ${short(r.text ?? '', 700)}`)
    .join('\n')
  const transcript = body.slice(-MAX_CHARS)

  const known = await read($, tasks)
  const rejected = ((await $.store.get(key('rejected'))) as string[] | undefined) ?? []
  const existing = known
    .slice(-80)
    .map(t => `${t.id} [${t.status}] ${t.title}`)
    .join('\n')

  const prompt = [
    '아래는 한 프로젝트의 Claude Code 세션 대화다. **대화의 마지막 시점 기준으로** 아직 구현·처리되지 않은 일만 뽑아라. 의심스러우면 뽑지 마라(놓치는 것보다 오탐이 더 나쁘다).',
    '뽑을 것: (promised) Claude가 하겠다고 했지만 끝내 하지 않은 것, (deferred) 사용자가 나중에/보류로 명시적으로 미룬 것, (error) 끝까지 해결되지 않고 남은 에러·TODO, (missed) 사용자가 요청했는데 답에서 빠진 것.',
    '뽑기 전에 그 일이 이후 대화에서 처리됐는지 반드시 확인하라. 아래는 모두 뽑지 마라:',
    '- 이후 메시지에서 이미 만들었다/고쳤다/통과했다/완료했다/로드됐다고 나온 일(도구 결과·검증 통과 포함)',
    '- 지금 하고 있는 일의 하위 단계, 또는 언급된 직후 곧바로 수행된 일',
    '- 사용자의 승인·답변, 시스템 알림, 외부 이벤트를 기다리기만 하는 상태(직접 실행할 일이 아님)',
    '- 단순 질문, 설명 요청, 잡담, 의견 교환, 이미 거절된 제안',
    '- 구체적인 산출물이 없는 막연한 말("고려해 보자" 수준)',
    '각 항목: title(60자 이내 한국어), kind, quote(근거 발언 원문 100자 이내), estimateHours(예상 소요 시간, 0.5 단위).',
    '아래 [기존 목록]과 같은 일이면 새로 만들지 말고 mergeInto에 그 id를 넣어라. 새 일이면 mergeInto는 빈 문자열.',
    '[사용자가 제거한 유형] 과 비슷한 것은 뽑지 마라.',
    '',
    `[기존 목록]\n${existing || '(없음)'}`,
    '',
    `[사용자가 제거한 유형]\n${rejected.join('\n') || '(없음)'}`,
    '',
    `[대화]\n${transcript}`,
  ].join('\n')

  const result = await $.model.complete({
    model: 'haiku',
    prompt,
    schema: SCHEMA as unknown as Record<string, unknown>,
    maxTokens: 2000,
    timeoutMs,
  })
  if (!result.isAnswered) return -1

  let found: Found[] = []
  try {
    found = (JSON.parse(result.text) as { tasks: Found[] }).tasks ?? []
  } catch {
    return -1
  }

  // Second look at the new candidates only: is each really still open at the
  // end of the conversation? A failed check keeps them rather than lose them.
  const fresh = found.filter(f => f.mergeInto === '')
  if (fresh.length > 0) {
    const check = await $.model
      .complete({
        model: 'haiku',
        prompt: [
          '아래 대화의 마지막 시점에서, 각 후보가 **아직 실제로 남아 있는 일**인지 판정하라.',
          '이후 대화에서 이미 만들었다/고쳤다/통과했다/완료했다/로드됐다고 나오면 isOpen=false.',
          '승인·알림·외부 이벤트를 기다리기만 하는 상태, 지금 하던 일의 하위 단계, 질문·의견 교환도 isOpen=false.',
          '근거가 불분명하면 isOpen=false.',
          '',
          `[후보]\n${fresh.map((f, i) => `${i}. ${f.title} — "${f.quote}"`).join('\n')}`,
          '',
          `[대화]\n${transcript}`,
        ].join('\n'),
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['verdicts'],
          properties: {
            verdicts: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['index', 'isOpen'],
                properties: {
                  index: { type: 'number' },
                  isOpen: { type: 'boolean' },
                },
              },
            },
          },
        },
        maxTokens: 800,
        timeoutMs,
      })
      .catch(() => undefined)

    if (check?.isAnswered) {
      try {
        const verdicts = (
          JSON.parse(check.text) as { verdicts: { index: number; isOpen: boolean }[] }
        ).verdicts
        const closed = new Set(verdicts.filter(v => !v.isOpen).map(v => v.index))
        const dropped = new Set(fresh.filter((_, i) => closed.has(i)))
        found = found.filter(f => !dropped.has(f))
      } catch {
        // keep every candidate
      }
    }
  }

  const now = await $.clock.now()
  await setTasks($, list => {
    let next = list

    found.forEach((f, i) => {
      const source = { sessionId, quote: short(f.quote, 100), at: now }
      const into =
        next.find(t => t.id === f.mergeInto) ??
        next.find(t => norm(t.title) === norm(f.title))

      if (into !== undefined) {
        if (into.sources.some(s => s.sessionId === sessionId)) return
        next = next.map(t =>
          t.id === into.id ? { ...t, sources: [...t.sources, source] } : t,
        )

        return
      }

      const hours = Math.max(0.5, f.estimateHours || 1)
      const days = Math.max(1, Math.ceil(hours / 4))
      next = [
        ...next,
        {
          id: `t${now.toString(36)}${i}`,
          title: short(f.title, 60),
          kind: f.kind,
          status: 'todo',
          createdAt: now,
          dueAt: now + days * DAY,
          estimateHours: hours,
          sources: [source],
        },
      ]
    })

    return next
  })

  return rows.length
}

// Reads every session saved for this project that changed since its last scan.
const scanProject = async ($: Api) => {
  if (isRunning) return
  isRunning = true
  await update($, isBusy, () => true)

  try {
    if (root === '') await load($)
    const currentId = await $.session.id()
    const { transcriptPath } = await $.session.info()
    const dir = transcriptPath.slice(0, transcriptPath.lastIndexOf('/'))
    const meta = ((await $.store.get(key('meta'))) as Meta | undefined) ?? {}

    const files = (await $.fs.list(dir).catch(() => []))
      .filter(f => f.kind === 'file' && f.name.endsWith('.jsonl'))
      .map(f => ({ id: f.name.slice(0, -'.jsonl'.length), mtime: f.mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)

    if (!files.some(f => f.id === currentId)) {
      files.unshift({ id: currentId, mtime: 0 })
    }

    let done = 0
    for (const f of files) {
      if (done >= MAX_SESSIONS_PER_RUN) break
      const isCurrent = f.id === currentId
      if (!isCurrent && meta[f.id]?.mtime === f.mtime) continue

      const count = await analyze($, f.id, isCurrent, 60_000).catch(() => -1)
      if (count < 0) continue
      if (isCurrent && meta[f.id]?.count === count) continue
      meta[f.id] = { mtime: f.mtime, count }
      done += 1
    }
    await $.store.set(key('meta'), meta)
  } catch (error) {
    $.ui.log(`mod-102: scan failed (${String(error)})`)
  } finally {
    isRunning = false
    await update($, isBusy, () => false)
  }
}


export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: '102',
      description: '미완료 태스크 패널을 열고 프로젝트의 모든 세션을 다시 분석',
    })
    await $.command.register({
      name: '102-reset',
      description: '이 프로젝트의 102 태스크와 분석 기록을 비우고 처음부터 다시 분석',
    })
    await load($)
    void $.ui.open({ id: PANE, title: '102 · 할 일' })
    void scanProject($)

    return next(e)
  })

  on('command.run', { command: '102-reset' }, async $ => {
    if (root === '') await load($)
    await setTasks($, () => [])
    await $.store.delete(key('meta'))
    await update($, selected, () => null)

    return { text: '이 프로젝트의 태스크와 분석 기록을 비웠어요. /102 로 다시 분석하세요. (제거해서 학습한 유형은 유지돼요)' }
  })

  on('command.run', { command: '102' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: '102 · 할 일' })
    const surfaces = await $.session.surfaces()
    await scanProject($)

    const list = await read($, tasks)
    const now = await $.clock.now()
    const open = list.filter(t => t.status !== 'done').sort((a, b) => a.dueAt - b.dueAt)
    const lines = open.map(t => {
      const left = Math.ceil((t.dueAt - now) / DAY)

      return `${STATUS_ICON[t.status]} ${t.title}  (${left >= 0 ? `D-${left}` : `D+${-left}`}, 세션 ${t.sources.length})`
    })

    return {
      text: [
        `패널 표시: ${opened.isPlaced ? '됨' : '안 됨 (이 화면은 패널을 그리지 않아요)'} · 화면: ${surfaces.join(', ') || '없음'}`,
        `미완료 ${open.length}개`,
        ...lines,
      ].join('\n'),
    }
  })

  // Best effort at the end: the bound is short, so a miss is caught up at the
  // next start or pane open.
  on('session.end', async ($, e, next) => {
    if (e.reason !== 'unload' && !isRunning) {
      isRunning = true
      try {
        if (root === '') await load($)
        const count = await analyze($, e.sessionId, true, 8_000).catch(() => -1)
        if (count >= 0) {
          const meta = ((await $.store.get(key('meta'))) as Meta | undefined) ?? {}
          meta[e.sessionId] = { mtime: 0, count }
          await $.store.set(key('meta'), meta)
        }
      } finally {
        isRunning = false
      }
    }

    return next(e)
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, tasks)
    const pickedId = await read($, selected)
    const busy = await read($, isBusy)
    const now = await $.clock.now()

    const open = list
      .filter(t => t.status !== 'done')
      .sort((a, b) => {
        const rank = (t: Task) => (t.status === 'doing' ? 0 : t.status === 'todo' ? 1 : 2)

        return rank(a) - rank(b) || a.dueAt - b.dueAt
      })
    const finished = list.filter(t => t.status === 'done').slice(-5)
    const picked = list.find(t => t.id === pickedId)

    const tone = (t: Task) => {
      if (t.status === 'done') return { dim: true, color: undefined }
      if (now > t.dueAt) return { dim: false, color: WARN }
      if ((now - t.createdAt) / DAY >= 3) return { dim: false, color: ACCENT }

      return { dim: false, color: undefined }
    }
    const dueLabel = (t: Task) => {
      const left = Math.ceil((t.dueAt - now) / DAY)

      return left >= 0 ? `D-${left}` : `D+${-left}`
    }

    const row = (t: Task) => {
      const c = tone(t)

      return (
        <Box key={`row-${t.id}`}>
          <Button
            key={`chk-${t.id}`}
            label={STATUS_ICON[t.status]}
            onPress={() => setStatus($, t.id, t.status === 'done' ? 'todo' : 'done')}
          />
          <Button
            key={`sel-${t.id}`}
            onPress={() => update($, selected, cur => (cur === t.id ? null : t.id))}
          >
            <Text color={c.color} dimColor={c.dim}>
              {t.id === pickedId ? '› ' : ''}
              {short(t.title, 40)}
            </Text>{' '}
            <Text dimColor>
              {t.status === 'done' ? '' : dueLabel(t)}
              {t.sources.length > 1 ? ` · 세션 ${t.sources.length}` : ''}
            </Text>
          </Button>
        </Box>
      )
    }

    const detail = (t: Task) => {
      const left = Math.ceil((t.dueAt - now) / DAY)
      const nodes = [...t.sources].sort((a, b) => a.at - b.at)

      return (
        <Box
          key={`detail-${t.id}`}
          flexDirection="column"
          borderStyle="round"
          borderColor={ACCENT}
          paddingX={1}
        >
          <Text bold>{t.title}</Text>
          <Text dimColor>
            {KIND_LABEL[t.kind]} · 예상 {t.estimateHours}시간 · 기한 {ymd(t.dueAt)} (
            {left >= 0 ? `D-${left}` : `D+${-left}`})
          </Text>

          <Box>
            {(['todo', 'doing', 'done', 'hold'] as const).map(s => (
              <Button
                key={`st-${s}`}
                label={t.status === s ? `[${STATUS_LABEL[s]}]` : STATUS_LABEL[s]}
                onPress={() => setStatus($, t.id, s)}
              />
            ))}
          </Box>
          <Box>
            <Button key="due-minus" label="기한 -1일" onPress={() => shiftDue($, t.id, -1)} />
            <Button key="due-plus" label="기한 +1일" onPress={() => shiftDue($, t.id, 1)} />
            <Button key="remove" label="제거" onPress={() => remove($, t.id)} />
          </Box>

          <Text color={ACCENT}>◇ 요청 · {ymd(t.createdAt)}</Text>
          {nodes.map((s, i) => (
            <Box key={`node-${i}`} flexDirection="column">
              <Text color={ACCENT}> │</Text>
              <Box borderStyle="round" borderColor={ACCENT} paddingX={1} flexDirection="column">
                <Text dimColor>
                  세션 {s.sessionId.slice(0, 6)} · {ymd(s.at)}
                </Text>
                <Text>“{s.quote}”</Text>
              </Box>
            </Box>
          ))}
          <Text color={ACCENT}> │</Text>
          {t.status === 'done' ? (
            <Text color={ACCENT}>✓ 완료</Text>
          ) : (
            <Text color={WARN}>✕ 남은 구현</Text>
          )}

          <Button
            key="start"
            label="이 태스크로 새 작업 시작"
            onPress={() =>
              $.prompt.fill({ text: `이어서 진행: ${t.title}\n`, mode: 'replace' })
            }
          />
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box>
          <Text bold color={ACCENT}>
            미완료 {open.length}
          </Text>
          <Text dimColor>{busy ? ' · 분석 중…' : ''} </Text>
          <Button
            key="rescan"
            label="다시 분석"
            onPress={() => {
              void scanProject($)
            }}
          />
        </Box>
        {list.length === 0 && (
          <Text dimColor>
            {busy
              ? '이 프로젝트의 세션을 읽는 중이에요…'
              : '아직 뽑힌 태스크가 없어요. 세션이 쌓이면 자동으로 채워져요.'}
          </Text>
        )}
        {open.map(row)}
        {picked !== undefined && detail(picked)}
        {finished.length > 0 && <Text dimColor>완료</Text>}
        {finished.map(row)}
      </Box>
    )
  })
}
