// Tests for cache-meter. How the kit fires events and stubs Claude Code's answers follows
// the official mods documentation, page "test" (single source of truth, not memory).

import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import Cafe, { FRAME_MS, SCENE_ROWS, sceneRows } from '../hooks/cafe'
import Spin, { SPIN_FRAMES, SPIN_MS } from '../hooks/spin'
import type { CafeState } from '../hooks/cafe'
import {
  FIVE_MIN,
  HOUR,
  cafeState,
  barCells,
  compactNote,
  fitLabel,
  fitParts,
  foldSmall,
  packParts,
  shortTool,
  hogNote,
  isContextHog,
  shareOfRequest,
  cacheSaving,
  columnCells,
  forecast,
  agentLabel,
  breakCause,
  compactForecast,
  effortKeepsCache,
  contextMapOf,
  hhmm,
  hitPct,
  isUnexpectedWrite,
  limitForecast,
  litCells,
  meterCells,
  meterRuns,
  nextLimitStarts,
  parseKeepWarm,
  rasterCells,
  readMultiplier,
  remainingLabel,
  requestChange,
  resolveTtl,
  switchNote,
  tall,
  toolDiff,
  toolLabel,
  isSecretLikePart,
  cleanLabel,
  isSameReset,
  isWarnedWindow,
  dockTip,
  parseKeepCommand,
  clockLabel,
  durationLabel,
  reportMarkdown,
  MAX_PINGS,
  turnLine,
  writeMultiplier,
} from '../hooks/lib'

const T0 = Date.parse('2026-10-12T10:00:00Z')
const SUMMARY = [{ role: 'user' as const, text: 'Summary', toolUses: [] }]
const NO_TTL = { setting: 'auto', force5m: false, envTtl: null, settingTtl: null, enable1h: false, reported: null, limits: [] }

function band(bodyColumns: number, isWorking = false) {
  return {
    plugin: 'cache-meter',
    component: 'AbovePrompt' as const,
    props: { hasSurvey: false, isCollapsed: false, isWorking, maxRows: 3, bodyColumns, scroll: { offset: 0, bodyRows: 3 }, view: {} },
  }
}

// Fires tool.call with a partial event. Through the typed overloads, a literal checked against the newer
// declarations (2.1.316) is "excessively deep" for tsc (TS2589); the kit only needs the fields given.
const toolCall = ($: Engine, e: Record<string, unknown>) => ($.tool.call as unknown as (e: unknown) => Promise<unknown>)(e)

const PANE = {
  plugin: 'cache-meter',
  component: 'Pane' as const,
  requestId: 'cache-meter',
  props: {
    title: 'Tokens & Cache',
    isFocused: false,
    bodyColumns: 90,
    placement: 'dock' as const,
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
}

function usageValue(tokens: number | undefined, window: number, threshold: number | undefined, rateLimits: unknown[] = []) {
  return {
    value: {
      startedAt: T0,
      context: {
        tokens,
        window,
        percent: tokens === undefined ? undefined : Math.round((tokens / window) * 100),
        breakdown: {
          autoCompactThreshold: threshold,
          isAutoCompactEnabled: threshold !== undefined,
          categories: [
            { name: 'System prompt', tokens: 3_000, kind: 'used' },
            { name: 'Messages', tokens: 80_000, kind: 'used' },
            { name: 'Free space', tokens: 800_000, kind: 'free' },
          ],
          memoryFiles: [
            { path: '/work/CLAUDE.md', type: 'Project', tokens: 4_000 },
            { path: '/home/u/.claude/CLAUDE.md', type: 'User', tokens: 9_000 },
          ],
          mcpTools: [
            { name: 'mcp__github__a', serverName: 'github', tokens: 1_000, isLoaded: true },
            { name: 'mcp__github__b', serverName: 'github', tokens: 2_000, isLoaded: true },
            { name: 'mcp__memory__c', serverName: 'memory', tokens: 500, isLoaded: false },
          ],
          agents: [],
          skills: { totalSkills: 154, includedSkills: 120, tokens: 4_200, skillFrontmatter: [] },
        },
      },
      rateLimits,
      cost: { usd: 1.5 },
    },
  } as never
}

/** Every stub a session-start-to-turn test needs; registered before the first call on $. */
function world(on: On, opts: { env?: Record<string, string>; forkRead?: number; forkWrite?: number; forkAnswer?: boolean; turnText?: string; forkDeny?: string; registerDeny?: string } = {}) {
  const clock = mock.clock(on, { now: T0 })
  mock.env(on, opts.env ?? {})
  const toasts: string[] = []
  const forks: string[] = []
  // What the next main request writes to the cache; a test raises it to stage a cold rewrite.
  const next = {
    write: 6_000,
    read: 93_000,
    slowMs: 0,
    stop: 'end_turn' as string | null,
    // The session cost $.session.usage reports; a test raises it during a turn.
    usd: 1.5,
    // The context fill $.session.usage reports (tokens of a 1M window).
    contextTokens: 100_000,
    // The loaded MCP tools the context estimate reports; a test changes them to stage a tool-set change.
    tools: null as { name: string; serverName: string; tokens: number; isLoaded: boolean }[] | null,
    // The text core reports for the next tool result; null = none (another mod's own answer).
    toolText: null as string | null,
    // What $.ui.copy answers, and what it was given.
    copy: { isCopied: true } as Record<string, unknown>,
    copied: [] as string[],
    copyDeny: null as string | null,
    // A deny $.ui.notify answers with instead (a Notification hook refusing), and failed name lookups to come.
    notifyDeny: null as string | null,
    agentListFails: 0,
    // What $.ui.notify answers.
    notify: { isSent: true, channel: 'terminal' } as Record<string, unknown>,
    // What $.session.turns() answers (prompts in the transcript).
    turns: 4,
    // The rate-limit windows $.session.usage reports.
    rateLimits: [] as unknown[],
    // What $.session.surfaces() answers.
    surfaces: ['terminal'] as string[],
    // What $.command.list() answers: the typeahead's commands (another plugin's /keepwarm, say).
    commandList: [] as { name: string; description: string; source: string; plugin?: string }[],
    // Whether $.command.list() rejects.
    commandListFails: false,
    // The option keepwarm's /config row as $.config.list() reports it, and a refusal of config.set.
    keepwarmRow: 'on' as string,
    configDeny: null as string | null,
    // Run while a ping is in flight (a hook's $ has no $.turn.step: the test hands in its own).
    duringFork: null as (() => Promise<unknown>) | null,
    // Whether the next tool call is refused (a deny from a hook beneath).
    deny: false,
    server: [] as { id: string; name: string; input: unknown; startedAt: number; endedAt?: number }[],
  }
  // The breakdown detail of each $.session.usage call, to tell the free estimate from the exact count.
  const usageDetails: (string | undefined)[] = []
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['drawn below'] }))
  on('ui.toast', ($, e) => {
    toasts.push(e.text)
    return { value: undefined }
  })
  // The pane's open/closed record, as $.ui.panes() reports it.
  const pane = { isOpen: false, closed: [] as string[], opened: [] as Record<string, unknown>[] }
  on('ui.open', ($, e) => {
    pane.opened.push(e as Record<string, unknown>)
    pane.isOpen = true
    return { value: { isPlaced: true } }
  })
  on('ui.close', ($, e) => {
    pane.isOpen = false
    pane.closed.push(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: pane.isOpen
      ? [{ id: 'cache-meter', title: 'Tokens & Cache', isShown: true, isFocused: false, isPlaced: true, plugin: 'cache-meter' }]
      : [],
  }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  const commands: { name: string; description: string; argumentHint?: string }[] = []
  on('command.register', ($, e) => {
    if ((e as { name: string }).name === opts.registerDeny) return { deny: 'name taken' } as never
    commands.push(e as never)
    return { value: undefined } as never
  })
  on('settings.read', () => ({ value: {} }))
  on('session.usage', ($, e) => {
    usageDetails.push((e as { breakdown?: string }).breakdown)
    const v = usageValue(next.contextTokens, 1_000_000, 970_000, next.rateLimits) as { value: { context: { breakdown: Record<string, unknown> } } & Record<string, unknown> }
    const context = next.tools === null ? v.value.context : { ...v.value.context, breakdown: { ...v.value.context.breakdown, mcpTools: next.tools } }
    return { value: { ...v.value, context, cost: { usd: next.usd } } } as never
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  // As the writer answers: the row takes the value unless refused (types: ConfigSetResult).
  on('config.set', ($, e) => {
    if (next.configDeny !== null) return { deny: next.configDeny } as never
    if (e.key === 'cache-meter.keepwarm') next.keepwarmRow = String(e.value)
    return { value: e.value } as never
  })
  on('config.list', () => ({
    // Another plugin's row of the same field name first: only Cache Meter's own row counts.
    value: [{ key: 'other-keep.keepwarm', label: 'Keepwarm', kind: 'choice', value: 'off', provider: { plugin: 'other-keep', tier: 'user' }, isLocked: false }, { key: 'cache-meter.keepwarm', label: 'Keepwarm', kind: 'choice', value: next.keepwarmRow, provider: { plugin: 'cache-meter', tier: 'user' }, isLocked: false }],
  }) as never)
  on('command.list', () => {
    if (next.commandListFails) throw new Error('not now')
    return { value: next.commandList } as never
  })
  on('session.surfaces', () => ({ value: next.surfaces }) as never)
  // As core answers: `text` is the result as the model reads it (types: ToolCallResult); or a deny from beneath.
  on('tool.call', () => (next.deny ? { deny: 'refused' } : { result: 'ok', ...(next.toolText === null ? {} : { text: next.toolText }) }) as never)
  on('classic.PreModelSwitch', () => ({}))
  const notifies: string[] = []
  on('ui.notify', ($, e) => {
    notifies.push((e as { text: string }).text)
    return (next.notifyDeny === null ? { value: next.notify } : { deny: next.notifyDeny }) as never
  })
  on('ui.copy', ($, e) => {
    next.copied.push((e as { text: string }).text)
    return (next.copyDeny === null ? { value: next.copy } : { deny: next.copyDeny }) as never
  })
  on('agent.list', () => {
    if (next.agentListFails > 0) {
      next.agentListFails -= 1
      return { deny: 'not now' } as never
    }
    return { value: [{ id: 'agent-1', type: 'Explore', description: 'find the tests', status: 'completed' }] } as never
  })
  on('session.turns', () => ({ value: next.turns }))
  on('classic.StopFailure', () => ({}))
  on('session.start', () => ({ cwd: '/work' }))
  on('classic.SessionStart', () => ({}))
  on('classic.PostModelSwitch', () => ({}))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('session.compact', () => ({ messages: SUMMARY }))
  on('turn.complete', () => ({ text: opts.turnText ?? '' }))
  on('model.fork', async ($, e) => {
    forks.push(e.prompt)
    if (opts.forkDeny !== undefined) return { deny: opts.forkDeny } as never
    // The worst case for /keepwarm auto: the engine reporting the ping as a main-thread request.
    if (next.duringFork !== null) await next.duringFork()
    return opts.forkAnswer === false
      ? ({ value: { isAnswered: false, reason: 'nothing-to-fork' } } as never)
      : ({
          value: {
            isAnswered: true,
            text: 'warm',
            usage: { input_tokens: 5, output_tokens: 1, cache_read_input_tokens: opts.forkRead ?? 99_000, cache_creation_input_tokens: opts.forkWrite ?? 0 },
          },
        } as never)
  })
  on('turn.step', async function* ($, e) {
    // A slow request stays in flight until the test advances the clock past it (test § Test a timer).
    if (next.slowMs > 0) await clock.sleep(next.slowMs)
    yield { kind: 'text', index: 0, text: 'ok' }
    return {
      turnId: e.turnId,
      index: e.index,
      answer: 'ok',
      toolUses: [],
      stopReason: next.stop,
      ...(next.server.length > 0 ? { serverToolUses: next.server } : {}),
      usage: { model: 'claude-test', input_tokens: 1_000, output_tokens: 500, cache_read_input_tokens: next.read, cache_creation_input_tokens: next.write },
    } as never
  })

  return { clock, toasts, forks, next, pane, usageDetails, notifies, commands }
}

/** Runs a slash command; the kit fills origin and presentation (test § Write a test). */
function run($: Engine, command: string, args: string) {
  // As typed at the terminal: the engine stamps that origin (types: PromptOrigin); keepwarm starts only on it.
  return $.command.run({ command, args, origin: { kind: 'composer' } } as never) as Promise<{ text?: string }>
}

/** Runs /tokens as a terminal of that kind and width would (types: CommandPresentation). */
function present($: Engine, isFullscreen: boolean, columns: number) {
  return $.command.run({ command: 'tokens', args: '', presentation: { isFullscreen, columns } } as never) as Promise<{ text?: string }>
}

async function step($: Engine, agentId?: string) {
  const stream = $.turn.step({ turnId: 't', index: 0, model: 'claude-test', messageCount: 1, ...(agentId ? { agentId } : {}) })
  let next = await stream.next()
  while (next.done !== true) next = await stream.next()

  return next.value
}

test('TTL: own option, then Claude Code controls, then overage, then reported value', async () => {
  expect(resolveTtl({ ...NO_TTL, setting: '5m', reported: '1h' }).ms).toBe(FIVE_MIN)
  expect(resolveTtl({ ...NO_TTL, force5m: true, enable1h: true }).source).toBe('FORCE_PROMPT_CACHING_5M')
  expect(resolveTtl({ ...NO_TTL, envTtl: '5m', settingTtl: '1h' }).source).toBe('CLAUDE_CODE_PROMPT_CACHE_TTL')
  // By value too: the variable wins over the setting, both ways round.
  expect(resolveTtl({ ...NO_TTL, envTtl: '5m', settingTtl: '1h' }).ms).toBe(FIVE_MIN)
  expect(resolveTtl({ ...NO_TTL, envTtl: '1h', settingTtl: '5m' }).ms).toBe(HOUR)
  expect(resolveTtl({ ...NO_TTL, enable1h: true, limits: [{ kind: 'five_hour', percentUsed: 100 }] }).source).toBe('ENABLE_PROMPT_CACHING_1H')
  expect(resolveTtl({ ...NO_TTL, settingTtl: '5m' }).ms).toBe(FIVE_MIN)
  expect(resolveTtl({ ...NO_TTL, envTtl: 'bogus' }).ms).toBe(HOUR)
  expect(resolveTtl({ ...NO_TTL, reported: '1h', limits: [{ kind: 'five_hour', percentUsed: 100 }] }).ms).toBe(FIVE_MIN)
  expect(resolveTtl({ ...NO_TTL, reported: '5m' }).source).toBe('reported on model switch')
  expect(resolveTtl(NO_TTL).ms).toBe(HOUR)
})

test('hit rate, bar, time left, weather, /keepwarm arguments', async () => {
  expect(hitPct({ input: 10, read: 930, write: 60, output: 5 })).toBe(93)
  expect(hitPct({ input: 0, read: 0, write: 0, output: 5 })).toBe(null)
  expect(litCells(HOUR, HOUR, 20)).toBe(20)
  expect(litCells(1000, HOUR, 20)).toBe(1)
  expect(remainingLabel(HOUR)).toBe('60m')
  expect(remainingLabel(45_000)).toBe('45s')
  expect(forecast(9, 97).icon).toBe('☀')
  expect(forecast(95, 97).icon).toBe('↯')
  expect(parseKeepWarm('')).toBe(2 * HOUR)
  expect(parseKeepWarm('off')).toBe(null)
  expect(parseKeepWarm('120m')).toBe(2 * HOUR)
  expect(parseKeepWarm('5m')).toBe(undefined)
  expect(parseKeepWarm('12h')).toBe(undefined)
})

test('band: empty, keeps what other mods draw below, button only between turns', async ($, on) => {
  world(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ surface, ...band(120) })
    expect(await ui.find({ type: 'Text', text: 'empty' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'drawn below' })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
    await ui.unmount()
  }
  const busy = await $.ui.mount({ surface: 'terminal', ...band(120, true) })
  expect(await busy.find({ type: 'Button', key: 'compact' })).toBeUndefined()
  await busy.unmount()
})

test('turn.step: a main request fills the band, a subagent only the totals', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($, 'agent-1')
  let ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: 'empty' })).toBeDefined()
  await ui.unmount()

  await step($)
  ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: '60m' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '93%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' (auto-compact 97%)' })).toBeDefined()
  await ui.unmount()

  const pane = await $.ui.mount({ surface: 'desktop', ...PANE })
  expect(await pane.find({ type: 'Text', text: /^subagents read .* · 1 request$/ })).toBeDefined()
  await pane.unmount()
})

test('countdown starts at the request and expires', async ($, on) => {
  const { clock } = world(on)
  await step($)
  await clock.advance(61 * 60_000)
  const ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
  expect(await ui.find({ type: 'Text', text: 'expired' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /rewrite/ })).toBeDefined()
  await ui.unmount()
})

test('resume continues the countdown, /clear reloads the measurement', async ($, on) => {
  world(on)
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 600, context_tokens: 120_000 })
  let ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: '50m' })).toBeDefined()
  await ui.unmount()

  await $.classic.SessionStart({ source: 'clear' })
  ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: ' (auto-compact 97%)' })).toBeDefined()
  await ui.unmount()
})

test('model switch: cold with estimate, but not on resume', async ($, on) => {
  world(on)
  await step($)
  const sw = {
    from_model: 'a',
    to_model: 'b',
    requested_model: null,
    context_tokens: 120_000,
    prompt_cache_warm: true,
    cache_ttl: '1h' as const,
    estimated_cache_write_usd: 0.42,
    pricing: 'catalog' as const,
  }
  await $.classic.PostModelSwitch({ ...sw, source: 'resume' })
  let ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
  expect(await ui.find({ type: 'Text', text: '60m' })).toBeDefined()
  await ui.unmount()

  await $.classic.PostModelSwitch({ ...sw, source: 'command' })
  ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
  expect(await ui.find({ type: 'Text', text: 'expired' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /≈ \$0\.42/ })).toBeDefined()
  await ui.unmount()
})

test('compact: a real compact empties, precompute does not, the button empties itself', async ($, on) => {
  world(on)
  await step($)
  await $.session.compact({ trigger: 'precompute', messages: SUMMARY })
  let ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: '60m' })).toBeDefined()
  await ui.press({ key: 'compact' })
  expect(await ui.find({ type: 'Text', text: 'empty' })).toBeDefined()
  await ui.unmount()

  await step($)
  await $.session.compact({ trigger: 'manual', messages: SUMMARY })
  ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: 'empty' })).toBeDefined()
  await ui.unmount()
})

test('narrow band: nothing wraps, parts are dropped', async ($, on) => {
  const { clock } = world(on)
  await step($)
  await clock.advance(61 * 60_000)
  const narrow = await $.ui.mount({ surface: 'terminal', ...band(60) })
  expect(await narrow.find({ type: 'Text', text: /rewrite/ })).toBeUndefined()
  expect(await narrow.find({ type: 'Text', text: /auto-compact/ })).toBeUndefined()
  await narrow.unmount()
})

test('/keepwarm pings shortly before expiry and extends', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const started = await run($, 'keepwarm', '2h')
  expect(started.text).toMatch(/Keepwarm until/)
  await clock.advance(49 * 60_000)
  expect(forks).toHaveLength(0)
  await clock.advance(2 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  // Pinged at T0+50m (first 15 s tick with ≤ 17 % TTL left), drawn at T0+51m: 59 minutes left.
  const ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Text', text: '59m' })).toBeDefined()
  await ui.unmount()
  const stopped = await run($, 'keepwarm', 'off')
  expect(stopped.text).toMatch(/1 pings/)
})

test('/keepwarm stops when a ping misses the cache', async ($, on) => {
  const { clock, forks, toasts } = world(on, { forkRead: 0 })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  expect(toasts.some(t => t.includes('the ping missed the cache'))).toBe(true)
  await clock.advance(60 * 60_000)
  expect(forks).toHaveLength(1)
})

test('/keepwarm does not start at a 5m TTL', async ($, on) => {
  world(on, { env: { FORCE_PROMPT_CACHING_5M: '1' } })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const answer = await run($, 'keepwarm', '2h')
  expect(answer.text).toMatch(/keepwarm is not worth it/)
})

test('without a screen (-p) no timer runs, so no ping', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await step($)
  const answer = await run($, 'keepwarm', '2h')
  expect(answer.text).toMatch(/only works in an interactive session/)
  await clock.advance(55 * 60_000)
  expect(forks).toHaveLength(0)
})

test('pane draws with requests and limits on every surface', async ($, on) => {
  world(on)
  await step($)
  await $.session.measure({
    context: { tokens: 100_000, window: 1_000_000, percent: 10 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 34, resetsAt: '2026-10-12T14:00:00Z' }],
    cost: { usd: 2.5 },
    changed: ['context', 'rateLimits', 'cost'],
  })
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ surface, ...PANE })
    expect(await ui.find({ type: 'Text', text: 'WARM' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: / min left · until \d\d:\d\d$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^cache saved \d+% of input cost$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /5 hours/ })).toBeDefined()
    // Colored cells in the terminal, a text bar in the Desktop app (reference › Elements).
    expect((await ui.find({ type: 'Raster' })) !== undefined).toBe(surface === 'terminal')
    expect(await ui.find({ type: 'Text', text: /\$2\.50/ })).toBeDefined()
    expect(await ui.find({ type: 'Button', key: 'pane-compact' })).toBeDefined()
    await ui.unmount()
  }
})

test('/keepwarm stops when a ping writes a lot (partial miss)', async ($, on) => {
  const { clock, forks, toasts } = world(on, { forkRead: 99_000, forkWrite: 20_000 })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  expect(toasts.some(t => t.includes('20.0k written'))).toBe(true)
  await clock.advance(60 * 60_000)
  expect(forks).toHaveLength(1)
})

test('cold rewrite: listed in the pane with a hint, a warm one does not count', async ($, on) => {
  const { clock, toasts, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // Warm, but much written (new context): not a cold rewrite.
  next.write = 150_000
  await step($)
  // After a 70-minute break the cache has lapsed; this request writes it anew.
  await clock.advance(70 * 60_000)
  await step($)
  expect(toasts.filter(t => t.startsWith('Cache was cold: 150.0k'))).toHaveLength(1)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: ' re-written after 1h10m idle' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Total 1×/ })).toBeDefined()
  await ui.unmount()
})

test('cold rewrite: no hint while /keepwarm runs', async ($, on) => {
  const { clock, toasts, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '2h')
  next.write = 150_000
  await clock.advance(70 * 60_000)
  await step($)
  expect(toasts.some(t => t.startsWith('Cache was cold'))).toBe(false)
})

test('cold: limits – under 10k, more read than written, after /compact, subagent', async ($, on) => {
  const { clock, toasts, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // Expired, but only 9,999 written: not counted.
  await clock.advance(70 * 60_000)
  next.write = 9_999
  await step($)
  // Expired by the clock, but read more than written (TTL assumption wrong): not counted.
  await clock.advance(70 * 60_000)
  next.write = 20_000
  next.read = 150_000
  await step($)
  // After /compact the cache is empty, so a big write is a rebuild, not a cold rewrite.
  await $.session.compact({ trigger: 'manual', messages: SUMMARY })
  next.write = 150_000
  next.read = 0
  await step($)
  // A subagent's cold request does not count either.
  await clock.advance(70 * 60_000)
  await step($, 'agent-1')
  expect(toasts.some(t => t.startsWith('Cache was cold'))).toBe(false)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /None – warm for every request/ })).toBeDefined()
  await ui.unmount()
})

test('cold after a model switch: counted, but no /keepwarm hint', async ($, on) => {
  const { toasts, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await $.classic.PostModelSwitch({
    from_model: 'a',
    to_model: 'b',
    requested_model: null,
    source: 'command',
    context_tokens: 120_000,
    prompt_cache_warm: true,
    cache_ttl: '1h',
    estimated_cache_write_usd: 0.42,
    pricing: 'catalog',
  })
  next.write = 150_000
  next.read = 0
  await step($)
  expect(toasts.some(t => t.startsWith('Cache was cold'))).toBe(false)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: ' re-written (after a model switch)' })).toBeDefined()
  await ui.unmount()
})

test('resume reported as likely expired: band cold, first request counts', async ($, on) => {
  const { toasts, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 1_200, prompt_cache_likely_expired: true, context_tokens: 150_000 })
  const ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
  expect(await ui.find({ type: 'Text', text: 'expired' })).toBeDefined()
  await ui.unmount()
  next.write = 150_000
  next.read = 0
  await step($)
  // Claude Code said cold: counted as a resume with the reported pause, no keepwarm hint.
  expect(toasts.some(t => t.startsWith('Cache was cold'))).toBe(false)
  const pane = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await pane.find({ type: 'Text', text: /Total 1×/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: / \(after resume, 20m idle\)/ })).toBeDefined()
  expect(await pane.find({ type: 'Text', text: /model switch/ })).toBeUndefined()
  await pane.unmount()
})

test('/keepwarm stops when a ping gets no answer', async ($, on) => {
  const { clock, forks, toasts } = world(on, { forkAnswer: false })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  expect(toasts.some(t => t.includes('the ping got no answer (nothing-to-fork)'))).toBe(true)
  await clock.advance(60 * 60_000)
  expect(forks).toHaveLength(1)
})

// Long simulated stretches with the one-second redraw timer running: more than the default 5 s.
test('/keepwarm does not ping while a main request runs', { timeoutMs: 20_000 }, async ($, on) => {
  const { clock, forks, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '2h')
  // A long request starts at minute 1 and is still running when the ping would be due.
  await clock.advance(60_000)
  next.slowMs = 60 * 60_000
  const running = step($)
  await clock.advance(50 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(0)
  await clock.advance(10 * 60_000)
  await running
  expect(forks).toHaveLength(0)
})

// Long simulated stretches with the one-second redraw timer running: more than the default 5 s.
test('/keepwarm pings again after an aborted turn', { timeoutMs: 20_000 }, async ($, on) => {
  const { clock, forks, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '2h')
  // A request starts at minute 1 and hangs; the person presses Esc and the turn ends aborted.
  await clock.advance(60_000)
  next.slowMs = 60 * 60_000
  const hanging = step($)
  await clock.advance(1_000)
  await $.turn.complete({ turnId: 't', answer: '', durationMs: 1_000, isAborted: true, reason: 'aborted' } as never)
  await clock.advance(50 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  await clock.advance(15 * 60_000)
  await hanging
})

test('drawing helpers: tall digits, raster cells, meter', async () => {
  expect(tall('58')).toEqual(['█▀▀ █▀█', '▀▀█ █▀█', '▀▀▀ ▀▀▀'])
  // Reference values computed independently: base64 of little-endian u32 triplets.
  expect(rasterCells([[0x2588, 0xff8800, 0x01000000]])).toBe('iCUAAACI/wAAAAAB')
  expect(rasterCells([[0x2588, 0x00ff00, 0x01000000], [0x2591, 0x585b70, 0x01000000]])).toBe('iCUAAAD/AAAAAAABkSUAAHBbWAAAAAAB')
  // 4.5 of 10 cells: four full, a half block, a marker on cell 7, the rest track.
  const mark = { at: 7, color: 0xff6b81, theme: 'error' as const }
  const runs = meterRuns(10, 0.45, [mark])
  expect(runs.map(r => r.text).join('')).toBe('████▌░░┃░░')
  expect(runs.map(r => r.role)).toEqual(['fill', 'track', 0, 'track'])
  const cells = meterCells(runs, 0x40c070, [mark])
  expect(cells[4]).toEqual([0x258c, 0x40c070, 0x01000000])
  expect(cells[7]).toEqual([0x2503, 0xff6b81, 0x01000000])
  // 7.96 eighths round up to a full cell, not to an empty partial one.
  expect(meterRuns(4, 0.999, []).map(r => r.text).join('')).toBe('████')
  // Columns: two slots in four cells, newest at the right; a full and an empty one, two rows tall.
  const chart = columnCells([{ share: 1, color: 0xe05060 }, { share: 0, color: 0x40c070 }], 4, 2)
  expect(chart.map(c => String.fromCodePoint(c[0])).join('')).toBe('██  ██▁▁')
  expect(chart[6]?.[1]).toBe(0x45475a)
  // A tiny share still shows an eighth; one value sits in the right-hand slot.
  const tiny = columnCells([{ share: 0.01, color: 0x40c070 }], 4, 2)
  expect(tiny.map(c => String.fromCodePoint(c[0])).join('')).toBe('    ▁▁▁▁')
  expect(tiny[6]?.[1]).toBe(0x40c070)
  expect(tiny[4]?.[1]).toBe(0x45475a)
})

test('cache saving: base price against reads and writes, by model and TTL', async () => {
  // 460k read, 122k written, 8 new on Opus 5.5 (read 0.05×) with one-hour writes (2×): 54 % saved.
  expect(cacheSaving({ input: 8, read: 460_000, write: 122_000, output: 0 }, readMultiplier('claude-opus-5-5'), writeMultiplier(HOUR))).toBe(54)
  // Only writes: twice the base price, so the cache cost 100 % more.
  expect(cacheSaving({ input: 0, read: 0, write: 100, output: 0 }, 0.1, writeMultiplier(HOUR))).toBe(-100)
  expect(cacheSaving({ input: 0, read: 0, write: 0, output: 5 }, 0.1, 2)).toBe(null)
  expect(readMultiplier('claude-fable-5-1')).toBe(0.025)
  expect(readMultiplier('claude-mythos-5-1')).toBe(0.025)
  expect(readMultiplier('claude-sonnet-5-5')).toBe(0.05)
  expect(readMultiplier('claude-opus-5-6')).toBe(0.05)
  expect(readMultiplier('claude-sonnet-5-6')).toBe(0.05)
  expect(readMultiplier('claude-fable-5-2')).toBe(0.025)
  expect(readMultiplier('claude-mythos-5-2')).toBe(0.025)
  // Not named by the pricing page's exceptions: the base rule.
  expect(readMultiplier('claude-opus-5')).toBe(0.1)
  expect(readMultiplier('claude-opus-4-5-20251101')).toBe(0.1)
  expect(readMultiplier('claude-haiku-5-5')).toBe(0.1)
  expect(writeMultiplier(FIVE_MIN)).toBe(1.25)
})

test('pane: the keepwarm button starts and stops keepwarm', async ($, on) => {
  const { toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'keepwarm-start' })
  // The toast box is narrow: one short line.
  expect(toasts.some(t => /^Keepwarm on until \d\d:\d\d · pings at ≤ 10 min left$/.test(t))).toBe(true)
  // The arrow turns in a Client of its own while keepwarm runs.
  expect((await ui.find({ key: 'keep-spin' }))?.props).toMatchObject({ module: 'hooks/spin.tsx' })
  expect(await ui.find({ type: 'Text', text: ' Keepwarm on' })).toBeDefined()
  await ui.press({ key: 'keepwarm-stop' })
  expect(await ui.find({ key: 'keep-spin' })).toBeUndefined()
  expect(toasts.some(t => t.startsWith('Keepwarm off'))).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'keepwarm-start' })).toBeDefined()
  await ui.unmount()
})

test('/tokens toggles; above the prompt the next own prompt closes the pane, docked it stays', async ($, on) => {
  const { pane } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })

  expect((await run($, 'tokens', '')).text).toMatch(/^Opened/)
  expect((await run($, 'tokens', '')).text).toMatch(/^Closed/)

  // Docked: a prompt leaves it open.
  await run($, 'tokens', '')
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await $.prompt.submit({ text: 'next question', origin: { kind: 'composer' } } as never)
  expect(pane.isOpen).toBe(true)
  await ui.unmount()
  // Inline: a prompt the person did not type (a scheduled one) leaves it open ...
  ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, placement: 'inline' as const } })
  await $.prompt.submit({ text: 'scheduled', origin: { kind: 'scheduled-trigger' } } as never)
  expect(pane.isOpen).toBe(true)
  // ... the person's own prompt closes it.
  await $.prompt.submit({ text: 'next question', origin: { kind: 'composer' } } as never)
  expect(pane.isOpen).toBe(false)
  expect(pane.closed).toEqual(['cache-meter', 'cache-meter'])
  await ui.unmount()
})

test('pane widths: a narrow dock drops secondary text, from 110 columns two columns', async ($, on) => {
  world(on)
  await step($)
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 50 } })
  expect(await ui.find({ type: 'Text', text: 'prompt cache · tokens' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'not from cache' })).toBeDefined()
  expect(await ui.find({ key: 'columns' })).toBeUndefined()
  await ui.unmount()

  ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 90 } })
  // The header holds the tabs; the subtitle shows only in the wide layout.
  expect(await ui.find({ type: 'Text', text: 'prompt cache · tokens' })).toBeUndefined()
  expect(await ui.find({ key: 'columns' })).toBeUndefined()
  await ui.unmount()

  ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 140 } })
  expect(await ui.find({ type: 'Text', text: 'prompt cache · tokens' })).toBeDefined()
  expect(await ui.find({ key: 'columns' })).toBeDefined()
  // The countdown spans one column of two: (140 - 1) / 2 = 69, minus 4 of card chrome.
  expect((await ui.find({ type: 'Raster', key: 'countdown' }))?.props.columns).toBe(65)
  // One Raster per request column (2 cells, each in its own hover scope) plus the empty slots: 136 in all.
  const empty = Number((await ui.find({ type: 'Raster', key: 'requests-empty' }))?.props.columns)
  expect(empty + 2).toBe(136)
  await ui.unmount()
})

test('health tab: unusual stops, API errors, server-side tools, rates', async ($, on) => {
  const { next, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  next.stop = 'max_tokens'
  next.server = [{ id: 's1', name: 'advisor', input: {}, startedAt: T0, endedAt: T0 + 12_000 }]
  await step($)
  next.stop = 'tool_use'
  next.server = []
  await step($)
  // A subagent's unusual stop is not counted.
  next.stop = 'refusal'
  await step($, 'agent-1')
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error: 'overloaded' } as never)
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error: 'overloaded' } as never)
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error: 'rate_limit', agent_id: 'agent-1' } as never)
  await clock.advance(2 * 60 * 60_000)
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 4 }, changed: ['context', 'cost'] })

  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  // Names each check, so a failure says which text is missing.
  const has = async (text: string | RegExp) => expect([String(text), (await ui.find({ type: 'Text', text })) !== undefined]).toEqual([String(text), true])
  // The overview points at the problems; the Health tab is marked.
  await has(/^2 API errors · 1 unusual stop/)
  await ui.press({ key: 'tab-health' })
  await has('output limit 1×')
  await has('overloaded 2×')
  await has(' · subagents: rate limit 1×')
  await has(/^advisor 1× · 12s/)
  // $4 over two hours and four prompts.
  await has(/ · \$2\.00\/h · \$1\.00\/prompt$/)
  await has(/No model switch or resume yet/)
  await ui.press({ key: 'tab-overview' })
  // Two hours on, the one-hour cache has expired: back on the overview.
  await has('EXPIRED')
  await ui.unmount()
})

test('context tab: heaviest items from the free estimate, exact count only on a press', async ($, on) => {
  const { usageDetails } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  // Only free calls without a press: the local estimate or the plain call (types: "costs nothing"), never 'full'.
  expect(usageDetails.every(d => d === 'summary' || d === undefined)).toBe(true)

  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /^% of each request · estimate \d\d:\d\d$/ })).toBeDefined()
  // Used categories only, heaviest first; free space is not a share of the context.
  expect(await ui.find({ type: 'Text', text: 'Messages' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Free space' })).toBeUndefined()
  // The home directory shows as ~ (shorter, and no user name on a screenshot).
  expect(await ui.find({ type: 'Text', text: '~/.claude/CLAUDE.md' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '  2 tools' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 more tools behind tool search/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^120 of 154 listed · / })).toBeDefined()

  await ui.press({ key: 'context-exact' })
  expect(usageDetails.at(-1)).toBe('full')
  expect(usageDetails.filter(d => d === 'full')).toHaveLength(1)
  expect(await ui.find({ type: 'Text', text: /^% of each request · exact \d\d:\d\d$/ })).toBeDefined()
  await ui.unmount()
})

test('cache check: Claude Code\'s verdict against the clock at resume and model switch', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // Warm by the clock, and Claude Code agrees.
  await $.classic.PostModelSwitch({
    hook_event_name: 'PostModelSwitch',
    from_model: 'a',
    to_model: 'a',
    requested_model: null,
    source: 'command',
    context_tokens: 100_000,
    prompt_cache_warm: true,
    cache_ttl: '1h',
    estimated_cache_write_usd: 0.4,
    pricing: 'catalog',
  } as never)
  // A resume Claude Code calls expired, while the clock (10 minutes) says warm: they differ.
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 600, prompt_cache_likely_expired: true, context_tokens: 100_000 } as never)

  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: 'Claude Code differed 1 of 2 times' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\(resume\): Claude Code cold,/ })).toBeDefined()
  await ui.unmount()
})

test('first write of a cache is blue in the request chart, a warm request green', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  // Each request is its own 2-cell Raster; u32 little-endian triplets, the bottom row's first cell.
  const bottomColor = async (i: number) => {
    const chart = await ui.find({ type: 'Raster', key: `requests-${i}` })
    const cells = Array.from(atob(String(chart?.props.cells)), c => c.charCodeAt(0))
    const words: number[] = []
    for (let k = 0; k < cells.length; k += 4) words.push(cells[k]! | (cells[k + 1]! << 8) | (cells[k + 2]! << 16) | (cells[k + 3]! << 24))
    return words.slice(-2 * 3)[1]
  }
  expect(await bottomColor(0)).toBe(0x7088f0)
  expect(await bottomColor(1)).toBe(0x40c070)
  await ui.unmount()
})

test('band: cost as API value on a plan, as spent on an API key; dropped first when narrow', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // No plan limits reported: an API key or a cloud provider, where the figure is real spend.
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 2.5 }, changed: ['context', 'cost'] })
  let ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
  expect(await ui.find({ type: 'Text', text: ' · spent $2.50' })).toBeDefined()
  await ui.unmount()
  // Plan limits reported: a subscription, where the figure only compares with an API key.
  await $.session.measure({
    context: { tokens: 100_000, window: 1_000_000, percent: 10 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 12 }],
    cost: { usd: 2.5 },
    changed: ['rateLimits'],
  })
  ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
  expect(await ui.find({ type: 'Text', text: ' · API value $2.50' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' (auto-compact 97%)' })).toBeDefined()
  await ui.unmount()
  ui = await $.ui.mount({ surface: 'terminal', ...band(80) })
  expect(await ui.find({ type: 'Text', text: ' · API value $2.50' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: ' (auto-compact 97%)' })).toBeDefined()
  await ui.unmount()
  const pane = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await pane.find({ type: 'Text', text: ' API value (API-key price)' })).toBeDefined()
  await pane.unmount()
})

test('cache check: nothing is counted while Cache Meter knows nothing of the cache', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // A resume right at the start: no request seen yet, so there is no verdict of ours to compare.
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 600, prompt_cache_likely_expired: false, context_tokens: 100_000 } as never)
  // The resume set the countdown from Claude Code's figures; a later switch is a real comparison.
  await $.classic.PostModelSwitch({
    hook_event_name: 'PostModelSwitch',
    from_model: 'a',
    to_model: 'a',
    requested_model: null,
    source: 'command',
    context_tokens: 100_000,
    prompt_cache_warm: true,
    cache_ttl: '1h',
    estimated_cache_write_usd: 0.4,
    pricing: 'catalog',
  } as never)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: 'Claude Code agreed 1 of 1 times' })).toBeDefined()
  await ui.unmount()
})

test('/tokens: Esc closes the pane above the prompt, but not the docked sidebar', async ($, on) => {
  const { pane } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await present($, true, 190)).text).toMatch(/sidebar/)
  await present($, true, 190) // closes
  await present($, false, 190)
  await present($, false, 190) // closes
  await present($, true, 100) // fullscreen, but too narrow to dock
  expect(pane.opened.map(o => o.closeOnEscape)).toEqual([undefined, true, true])
  expect(pane.opened.map(o => o.rows)).toEqual([26, 26, 36])
})

test('/tokens <tab> opens on that tab and switches an open pane instead of closing it', async ($, on) => {
  const { pane } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await run($, 'tokens', 'health')).text).toMatch(/^Opened/)
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'Cache check' })).toBeDefined()
  await ui.unmount()
  // Open: a tab name switches, a prefix is enough, and the pane stays open.
  expect((await run($, 'tokens', 'c')).text).toBe('Switched the pane to context.')
  expect(pane.isOpen).toBe(true)
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'Where it goes' })).toBeDefined()
  await ui.unmount()
  expect((await run($, 'tokens', 'nope')).text).toBe('Usage: /tokens [overview | context | health | report]')
  expect(pane.isOpen).toBe(true)
  // Without a tab /tokens still toggles.
  expect((await run($, 'tokens', '')).text).toMatch(/^Closed/)
})

test('pane footer: offers clicks only in the fullscreen renderer, which captures the mouse', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const footer = /\/tokens context \| health · ctrl\+x, then tab: keys here \(again if another pane lights up\)/
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE, viewport: { columns: 190, rows: 50, isFullscreen: false } })
  expect(await ui.find({ type: 'Text', text: footer })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^click a tab/ })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount({ surface: 'terminal', ...PANE, viewport: { columns: 190, rows: 50, isFullscreen: true } })
  expect(await ui.find({ type: 'Text', text: /^click a tab or \/tokens context \| health/ })).toBeDefined()
  await ui.unmount()
})

test('sidebar at start: opens by itself only in fullscreen, and not again once closed', async ($, on) => {
  const { pane, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // Classic renderer: the band is drawn, the pane never opens by itself.
  let ui = await $.ui.mount({ surface: 'terminal', ...band(130), viewport: { columns: 190, rows: 50, isFullscreen: false } })
  await ui.unmount()
  await clock.advance(20_000)
  expect(pane.opened).toHaveLength(0)
  // Fullscreen: the next tick opens it unasked – a sidebar, so without closeOnEscape.
  ui = await $.ui.mount({ surface: 'terminal', ...band(130), viewport: { columns: 190, rows: 50, isFullscreen: true } })
  await ui.unmount()
  await clock.advance(16_000)
  expect(pane.opened).toHaveLength(1)
  expect(pane.opened[0]?.closeOnEscape).toBeUndefined()
  // Closed with /tokens: it stays closed.
  expect((await run($, 'tokens', '')).text).toMatch(/^Closed/)
  await clock.advance(60_000)
  expect(pane.opened).toHaveLength(1)
})

test('sidebar at start: a pane the person opened and closed before stays closed', async ($, on) => {
  const { pane, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await run($, 'tokens', '')
  await run($, 'tokens', '')
  const ui = await $.ui.mount({ surface: 'terminal', ...band(130), viewport: { columns: 190, rows: 50, isFullscreen: true } })
  await ui.unmount()
  await clock.advance(20_000)
  expect(pane.opened).toHaveLength(1)
})

const TURN_USAGE = { model: 'claude-test', input_tokens: 1_000, output_tokens: 500, cache_read_input_tokens: 93_000, cache_creation_input_tokens: 6_000 }

function complete($: Engine, isAborted = false, agentId?: string) {
  return $.turn.complete({ turnId: 't', answer: 'ok', durationMs: 1_000, isAborted, usage: TURN_USAGE, ...(agentId ? { agentId } : {}) } as never) as Promise<{ text: string }>
}

test('line under the answer: cost of the turn, requests, cache share', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  await step($)
  next.usd = 1.92
  const done = await complete($)
  expect(done.text).toBe('◉ Cache Meter · $0.42 spent · 2 requests · 93% from cache · 6.0k written to cache')
})

test('line under the answer: none when aborted, for a subagent, or without a request', async ($, on) => {
  world(on)
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  expect((await complete($, true)).text).toBe('')
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  expect((await complete($, false, 'agent-1')).text).toBe('')
  // A turn with no main request (a local command) gets no line either.
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  expect((await complete($)).text).toBe('')
})

test('turnLine: API value on a plan, no cost under half a cent', async () => {
  const u = { input: 1_000, read: 93_000, write: 6_000, output: 500 }
  expect(turnLine(u, 1, 0.42, true)).toBe('◉ Cache Meter · ≈ $0.42 API value · 1 request · 93% from cache · 6.0k written to cache')
  expect(turnLine({ ...u, write: 0 }, 3, 0.001, false)).toBe('◉ Cache Meter · 3 requests · 99% from cache')
  expect(turnLine(u, 1, null, false)).not.toMatch(/\$/)
})

test('limit forecast: pace since the first reading, renewed after a reset', async () => {
  const t0 = T0
  const start = { at: t0, pct: 20, resetsAt: '2026-10-12T15:00:00Z' }
  // 20 % → 40 % in one hour: the remaining 60 % take three more hours, so full at T0 + 4 h.
  expect(limitForecast(start, 40, t0 + HOUR, '2026-10-12T15:00:00Z')).toBe(t0 + 4 * HOUR)
  // After the reset the limit is free again before it would fill: no forecast.
  expect(limitForecast(start, 40, t0 + HOUR, '2026-10-12T12:00:00Z')).toBeNull()
  // Too early, or no rise: no forecast.
  expect(limitForecast(start, 21, t0 + 5 * 60_000, undefined)).toBeNull()
  expect(limitForecast(start, 20, t0 + HOUR, undefined)).toBeNull()
  // The window reset (lower percentage): the start is renewed, so the forecast works again.
  const renewed = nextLimitStarts({ five_hour: start }, [{ kind: 'five_hour', percentUsed: 3, resetsAt: '2026-10-12T20:00:00Z' }], t0 + 5 * HOUR)
  expect(renewed.five_hour).toEqual({ at: t0 + 5 * HOUR, pct: 3, resetsAt: '2026-10-12T20:00:00Z' })
  // The reset moved while the percentage rose: a new window all the same.
  const moved = nextLimitStarts({ five_hour: start }, [{ kind: 'five_hour', percentUsed: 25, resetsAt: '2026-10-12T20:00:00Z' }], t0 + 2 * HOUR)
  expect(moved.five_hour).toEqual({ at: t0 + 2 * HOUR, pct: 25, resetsAt: '2026-10-12T20:00:00Z' })
  // No reset time: the window may free up first, so no forecast.
  expect(limitForecast(start, 40, t0 + HOUR, undefined)).toBeNull()
  const kept = nextLimitStarts({ five_hour: start }, [{ kind: 'five_hour', percentUsed: 30, resetsAt: '2026-10-12T15:00:00Z' }], t0 + HOUR)
  expect(kept.five_hour).toBe(start)
})

test('limit forecast drawn in the overview once the pace is known', async ($, on) => {
  const { clock } = world(on)
  const at = (pct: number) => ({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt: '2026-10-12T20:00:00Z' }], changed: ['rateLimits'] })
  await $.session.measure(at(20) as never)
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /full ≈/ })).toBeUndefined()
  await ui.unmount()
  await clock.advance(HOUR)
  await $.session.measure(at(40) as never)
  // 90 columns: the 24-cell bar leaves no room, so the forecast has a line of its own.
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: new RegExp(`^full ≈ ${hhmm(T0 + 4 * HOUR)} at this pace$`) })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /· full ≈/ })).toBeUndefined()
  await ui.unmount()
  // 109 columns: room enough, it stays on the row.
  ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 109 } })
  expect(await ui.find({ type: 'Text', text: new RegExp(`^ · full ≈ ${hhmm(T0 + 4 * HOUR)} at this pace$`) })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^full ≈/ })).toBeUndefined()
  await ui.unmount()
})

test('MCP servers: calls counted per server, idle ones marked after a few prompts', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await toolCall($, { tool: 'mcp__github__a' })
  await toolCall($, { tool: 'mcp__github__a' })
  await toolCall($, { tool: 'mcp__github__b' })
  // A refused call did not run: not counted.
  next.deny = true
  await toolCall($, { tool: 'mcp__github__b' })
  next.deny = false
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /^ {2}2 tools · 3 calls$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /unused so far/ })).toBeUndefined()
  await ui.unmount()
})

test('model switch while warm: a note with the estimate, never a decision', async ($, on) => {
  const { toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const sw = {
    from_model: 'a',
    to_model: 'b',
    requested_model: null,
    context_tokens: 148_000,
    prompt_cache_warm: true,
    cache_ttl: '1h' as const,
    estimated_cache_write_usd: 1.18,
    pricing: 'catalog' as const,
  }
  for (const source of ['command', 'picker', 'sdk'] as const) {
    // Exactly what the stub beneath answered: no decision, no reason, no block of its own.
    expect(await $.classic.PreModelSwitch({ ...sw, source } as never)).toEqual({})
  }
  expect(toasts.filter(t => t.startsWith('Model switch re-writes 148.0k tokens to the cache (≈ $1.18) · cache warm 60m more')).length).toBe(3)
  // Cold, or to the same model: nothing to say.
  await $.classic.PreModelSwitch({ ...sw, source: 'command', prompt_cache_warm: false } as never)
  await $.classic.PreModelSwitch({ ...sw, source: 'command', to_model: 'a' } as never)
  expect(toasts.filter(t => t.startsWith('Model switch')).length).toBe(3)
  expect(switchNote(148_000, 1.18, false, null)).toBe('Model switch re-writes 148.0k tokens to the cache (≈ $1.18 (estimate)) – after it expires, switching adds nothing')
})

test('warm miss: a warm cache re-written anyway is counted, a cold one is not', async ($, on) => {
  const { clock, next } = world(on)
  await step($)
  next.write = 60_000
  next.read = 10_000
  await clock.advance(5 * 60_000)
  await step($)
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: /1× re-written while warm · 60.0k tokens · last \d\d:\d\d after 5m idle/ })).toBeDefined()
  await ui.unmount()
  // After the TTL the same re-write is an expiry, not a warm miss.
  await clock.advance(2 * HOUR)
  await step($)
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: /1× re-written while warm/ })).toBeDefined()
  await ui.unmount()
  expect(isUnexpectedWrite(false, false, { input: 0, read: 0, write: 50_000, output: 0 })).toBe(false)
})

test('band: a cold cache over half full suggests compacting', async ($, on) => {
  const { clock } = world(on)
  await step($)
  await $.session.measure({ context: { tokens: 600_000, window: 1_000_000, percent: 60 }, rateLimits: [], changed: ['context'] })
  let ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: /good time to/ })).toBeUndefined()
  await ui.unmount()
  await clock.advance(61 * 60_000)
  ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: ' · cold: good time to' })).toBeDefined()
  await ui.unmount()
  // While Claude works there is no button, so no hint.
  ui = await $.ui.mount({ surface: 'terminal', ...band(160, true) })
  expect(await ui.find({ type: 'Text', text: /good time to/ })).toBeUndefined()
  await ui.unmount()
})

test('MCP servers: unused only after three prompts since the start or a /resume', async ($, on) => {
  const { next } = world(on)
  // A resumed transcript already holds 4 prompts; the call counts start again ($.state resets there).
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.turns = 5
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /^ {2}2 tools · 0 calls$/ })).toBeDefined()
  await ui.unmount()
  next.turns = 7
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /^ {2}2 tools · 0 calls – unused so far$/ })).toBeDefined()
  await ui.unmount()
  // /resume or /branch: counted from there again.
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 60, context_tokens: 100_000 })
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /unused so far/ })).toBeUndefined()
  await ui.unmount()
})

test('line under the answer: a line another mod put there is kept', async ($, on) => {
  const { next } = world(on, { turnText: 'other mod: summary' })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  next.usd = 1.6
  expect((await complete($)).text).toBe('other mod: summary\n◉ Cache Meter · $0.10 spent · 1 request · 93% from cache · 6.0k written to cache')
})

async function stepWith($: Engine, model: string, effort?: string, agentId?: string) {
  const stream = $.turn.step({ turnId: 't', index: 0, model, messageCount: 1, ...(effort ? { effort } : {}), ...(agentId ? { agentId } : {}) } as never)
  let next = await stream.next()
  while (next.done !== true) next = await stream.next()

  return next.value
}

// The first Text on a pane tab that shows `pattern`, from a fresh mount.
async function tabText($: Engine, tab: 'health' | 'context', pattern: RegExp) {
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: `tab-${tab}` })
  const found = await ui.find({ type: 'Text', text: pattern })
  await ui.unmount()

  return found
}

const healthText = ($: Engine, pattern: RegExp) => tabText($, 'health', pattern)

test('cache-splitting change: what splits it, what keeps it', async () => {
  expect(effortKeepsCache('claude-opus-5-5')).toBe(true)
  expect(effortKeepsCache('claude-fable-5-1')).toBe(true)
  expect(effortKeepsCache('claude-opus-5')).toBe(false)
  // "And later" (prompt-caching): by version, also with a date or a provider prefix in the id.
  expect(effortKeepsCache('claude-opus-5-6')).toBe(true)
  expect(effortKeepsCache('claude-sonnet-5-6')).toBe(true)
  expect(effortKeepsCache('claude-fable-5-2')).toBe(true)
  expect(effortKeepsCache('claude-haiku-5-5')).toBe(true)
  expect(effortKeepsCache('us.anthropic.claude-opus-6-20270301-v1:0')).toBe(true)
  expect(effortKeepsCache('claude-fable-5')).toBe(false)
  expect(effortKeepsCache('claude-sonnet-4-6')).toBe(false)
  expect(effortKeepsCache('claude-opus-4-20250514')).toBe(false)
  expect(effortKeepsCache('claude-haiku-4-5-20251001')).toBe(false)
  expect(requestChange(null, { model: 'a' })).toBeNull()
  expect(requestChange({ model: 'a', effort: 'high' }, { model: 'b', effort: 'high' })).toBe('model a → b')
  expect(requestChange({ model: 'claude-opus-5', effort: 'high' }, { model: 'claude-opus-5', effort: 'low' })).toBe('effort high → low')
  expect(requestChange({ model: 'claude-opus-5-5', effort: 'high' }, { model: 'claude-opus-5-5', effort: 'low' })).toBeNull()
  expect(toolDiff(['a', 'b'], ['b', 'c', 'd'])).toEqual({ added: 2, removed: 1 })
})

test('break cause: model or effort first, then the TTL, then tools, then the effort caveat', async () => {
  const none = { change: null, effortOnly: null, tools: null, idleMs: 30_000, ttlMs: HOUR }
  expect(breakCause({ ...none, change: 'model a → b', tools: { added: 1, removed: 0 }, idleMs: 20 * 60_000 })).toBe('model a → b – each splits the cache')
  expect(breakCause({ ...none, tools: { added: 3, removed: 12 } })).toBe('tool set changed (+3 / −12 MCP tools)')
  // A long pause explains it better than a tool loaded in between.
  expect(breakCause({ ...none, tools: { added: 1, removed: 0 }, idleMs: 20 * 60_000 })).toMatch(/^after 20m idle/)
  expect(breakCause({ ...none, tools: { added: 0, removed: 0 }, idleMs: 12 * 60_000 })).toBe('after 12m idle: the real TTL is likely 5m, not 1h00m (option cacheTtl)')
  expect(breakCause({ ...none, idleMs: 12 * 60_000, ttlMs: FIVE_MIN })).toMatch(/^not observable here/)
  expect(breakCause({ ...none, effortOnly: 'effort high → low' })).toMatch(/only with experimental betas off, under HIPAA, or on a cloud provider before 2\.1\.347$/)
  expect(breakCause(none)).toBe('not observable here: fast mode turned on or off (also its fallback after a rate limit), a code-intelligence plugin (LSP tool), a tool deny rule, or removed images')
  expect(agentLabel(undefined, 'abcdefghijklmnop')).toBe('abcdefghijkl')
  expect(agentLabel({ type: 'Explore', description: '' }, 'x')).toBe('Explore')
})

test('a request that splits a warm cache is announced before it goes out', async ($, on) => {
  const { toasts, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5', 'high')
  await clock.advance(60_000)
  await stepWith($, 'claude-opus-5', 'medium')
  expect(toasts.filter(t => t.startsWith('This request re-writes 100.5k tokens to the cache: effort high → medium')).length).toBe(1)
  // An effort change on a model that keeps the cache: nothing to say.
  await stepWith($, 'claude-opus-5-5', 'medium')
  await stepWith($, 'claude-opus-5-5', 'low')
  expect(toasts.filter(t => t.startsWith('This request re-writes') && t.endsWith('low')).length).toBe(0)
  await stepWith($, 'claude-opus-5-6', 'low')
  await stepWith($, 'claude-opus-5-6', 'high')
  expect(toasts.filter(t => t.startsWith('This request re-writes') && t.endsWith('effort low → high')).length).toBe(0)
  await stepWith($, 'claude-opus-5-5', 'low')
  // A skill's model for one turn splits it too.
  await stepWith($, 'claude-haiku-5-5', 'low')
  expect(toasts.filter(t => t.endsWith('model claude-opus-5-5 → claude-haiku-5-5')).length).toBe(1)
  // Cold anyway: no warning.
  await clock.advance(2 * HOUR)
  await stepWith($, 'claude-opus-5-5', 'low')
  expect(toasts.filter(t => t.endsWith('model claude-haiku-5-5 → claude-opus-5-5')).length).toBe(0)
})

test('warm miss: the cause is named – effort, tool set, or a shorter TTL', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5', 'high')
  next.write = 60_000
  next.read = 10_000
  await clock.advance(60_000)
  await stepWith($, 'claude-opus-5', 'medium')
  expect(await healthText($, /^effort high → medium – each splits the cache$/)).toBeDefined()
  // The tool set changed between two requests.
  next.tools = [{ name: 'mcp__linear__x', serverName: 'linear', tokens: 900, isLoaded: true }]
  await clock.advance(60_000)
  await stepWith($, 'claude-opus-5', 'medium')
  expect(await healthText($, /tool set changed \(\+1 \/ −2 MCP tools\)/)).toBeDefined()
  // Nothing changed, but a long pause: the TTL is shorter than assumed.
  await clock.advance(12 * 60_000)
  await stepWith($, 'claude-opus-5', 'medium')
  expect(await healthText($, /after 12m idle: the real TTL is likely 5m/)).toBeDefined()
})

test('expiry notice: off by default', async ($, on) => {
  const { clock, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(55 * 60_000)
  expect(notifies).toEqual([])
  expect(await healthText($, /option expiryNotice/)).toBeDefined()
})

test('expiry notice: once per cache window, shortly before expiry', { options: { expiryNotice: 'on' } }, async ($, on) => {
  const { clock, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(45 * 60_000)
  expect(notifies).toEqual([])
  await clock.advance(6 * 60_000)
  expect(notifies.length).toBe(1)
  expect(notifies[0]).toMatch(/^Prompt cache expires in \d+m – the next prompt would re-write 100\.5k tokens\. Type \/keepwarm to keep it\.$/)
  await clock.advance(5 * 60_000)
  expect(notifies.length).toBe(1)
  // A new request starts a new window, and a new notice is due before it expires.
  await step($)
  await clock.advance(51 * 60_000)
  expect(notifies.length).toBe(2)
  expect(await healthText($, /^Notice +on · 2 sent$/)).toBeDefined()
})

test('expiry notice: a channel that refuses is shown, not retried', { options: { expiryNotice: 'on' } }, async ($, on) => {
  const { clock, notifies, next } = world(on)
  next.notify = { isSent: false, reason: 'no-channel' }
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(55 * 60_000)
  expect(notifies.length).toBe(1)
  expect(await healthText($, /not sent: no-channel · 0 sent/)).toBeDefined()
})

test('subagents: tokens, requests and cache hit per agent, named by type and task', async ($, on) => {
  world(on)
  await step($, 'agent-1')
  await step($, 'agent-1')
  await step($, 'agent-unknown-123456')
  expect(await healthText($, /^Explore: find the tests · 201\.0k tok · 2 req · /)).toBeDefined()
  expect(await healthText($, /^agent-unknow · [\d.]+k? tok · 1 req · /)).toBeDefined()
})

test('turnLine off: no line under the answer', { options: { turnLine: 'off' } }, async ($, on) => {
  const { next } = world(on)
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  next.usd = 1.9
  expect((await complete($)).text).toBe('')
})

test('warm miss after an effort change on a model that keeps the cache: named with its caveat', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5-5', 'high')
  next.write = 60_000
  next.read = 10_000
  await clock.advance(60_000)
  await stepWith($, 'claude-opus-5-5', 'low')
  expect(await healthText($, /effort high → low – splits the cache on this model only with experimental betas off, under HIPAA, or on a cloud provider before 2\.1\.347$/)).toBeDefined()
})

const contextText = ($: Engine, pattern: RegExp) => tabText($, 'context', pattern)

test('tool labels: path or program name, never arguments', async () => {
  expect(toolLabel('Read', { file_path: '/Users/u/project/a.ts' })).toBe('Read ~/project/a.ts')
  expect(toolLabel('NotebookEdit', { notebook_path: '/home/u/n.ipynb' })).toBe('NotebookEdit ~/n.ipynb')
  expect(toolLabel('Bash', { command: 'TOKEN=abc API_KEY=x /usr/bin/curl -H "Authorization: secret"' })).toBe('Bash curl')
  expect(toolLabel('Bash', { command: '   ' })).toBe('Bash')
  // Quoted values with spaces: no piece of them may become the label.
  expect(toolLabel('Bash', { command: 'TOKEN="abc def" curl x' })).toBe('Bash curl')
  expect(toolLabel('Bash', { command: "TOKEN='abc def' API=x npm test" })).toBe('Bash npm')
  expect(toolLabel('Bash', { command: 'TOKEN="abc def ghi' })).toBe('Bash')
  expect(toolLabel('Bash', { command: '$MY_CMD --flag' })).toBe('Bash')
  // From the privacy audit: substitutions, separators and options never reach the label.
  for (const command of [
    'X=$(cat notes.txt) make',
    'A=$(echo ARGWORD | base64 -d) curl https://x',
    'T=$(security find-generic-password -w -s gh) gh pr list',
    'X=1;echo ARGWORD',
    'A=1|mysql -pARGWORD',
    'Y=s&&psql -U admin',
    'X=a(b c) d',
    'TOKEN="$(cat key)" curl x',
    '-pARGWORD',
    '`cat secret` run',
    '$(cat key)/npm test',
  ]) {
    expect(toolLabel('Bash', { command })).toBe('Bash')
  }
  expect(toolLabel('Bash', { command: 'NODE_ENV=test PORT=8080 /usr/local/bin/npm run e2e' })).toBe('Bash npm')
  expect(toolLabel('Read', { file_path: 'C:\\Users\\carol\\notes.md' })).toBe('Read ~\\notes.md')
  expect(toolLabel('Read', { file_path: '/root/.bashrc' })).toBe('Read ~/.bashrc')
  expect(toolLabel('Grep', { pattern: 'password' })).toBe('Grep')
  expect(toolLabel('mcp__github__get_file', { path: 'x' })).toBe('get_file')
})

test('what the conversation holds: tool results of the main conversation, reset by a compaction', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.toolText = 'x'.repeat(4_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/a.ts' })
  next.toolText = 'y'.repeat(40_000)
  await toolCall($, { tool: 'Bash', command: 'SECRET=1 npm test --silent' })
  // A subagent's result stays in its own context.
  await toolCall($, { tool: 'Read', file_path: '/Users/u/other.ts', agentId: 'agent-1' })
  // Another mod answered without core's text: nothing to measure.
  next.toolText = null
  await toolCall($, { tool: 'Read', file_path: '/Users/u/third.ts' })
  for (const name of ['Bash', 'Read', 'Bash npm', 'Read ~/project/a.ts']) expect(await contextText($, new RegExp(`^${name}$`))).toBeDefined()
  expect(await contextText($, /^ +10\.0k$/)).toBeDefined()
  expect(await contextText($, /^ +1\.0k$/)).toBeDefined()
  expect(await contextText($, /^ 1×$/)).toBeDefined()
  expect(await contextText($, /other\.ts|third\.ts|SECRET/)).toBeUndefined()
  await $.session.compact({ trigger: 'manual', messages: SUMMARY })
  expect(await contextText($, /^no tool results yet$/)).toBeDefined()
  expect(await contextText($, /^since the compact at \d\d:\d\d$/)).toBeDefined()
})

test('auto-compact forecast: pace since the last compaction', async () => {
  expect(compactForecast([100, 120, 140], 50, 1_000)).toBe(18)
  // A drop (compaction) starts the pace again: not the slope from before it.
  expect(compactForecast([100, 300, 50, 70, 90], 50, 1_000)).toBe(21)
  expect(compactForecast([100, 300, 50, 70], 50, 1_000)).toBeNull()
  expect(compactForecast([100, 120, 140], null, 1_000)).toBeNull()
  expect(compactForecast([140, 140, 140], 50, 1_000)).toBeNull()
  expect(compactForecast([400, 480, 520], 50, 1_000)).toBe(0)
})

test('auto-compact forecast drawn in the overview', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  for (const tokens of [100_000, 200_000, 300_000]) {
    await $.session.measure({ context: { tokens, window: 1_000_000, percent: tokens / 10_000 }, rateLimits: [], changed: ['context'] })
  }
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: ' · in ≈ 7 prompts at this pace' })).toBeDefined()
  await ui.unmount()
})

test('/tokens report: Markdown on the clipboard, the pane untouched, nothing in the transcript', async ($, on) => {
  const { next, pane } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await step($, 'agent-1')
  next.toolText = 'x'.repeat(8_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/a.ts' })
  next.toolText = 'y'.repeat(40_000)
  await toolCall($, { tool: 'Bash', command: 'SECRET="a b" npm test --token=xyz' })
  await toolCall($, { tool: 'Read', file_path: '/Users/u/other.ts', agentId: 'agent-1' })
  const answer = await run($, 'tokens', 'report')
  expect(answer.text).toMatch(/^Copied the session report \(\d+ lines of Markdown\) to the clipboard – paste it to check/)
  expect(answer.text).not.toMatch(/# Cache Meter/)
  expect(pane.opened.length).toBe(0)
  const report = next.copied[0] ?? ''
  // What the pane shows, nothing more: no command arguments, no subagent's file, no full home path.
  expect(report).not.toMatch(/SECRET|other\.ts|\/Users\//)
  for (const part of [
    '# Cache Meter – session report',
    '## Cost and cache',
    '## Context',
    '## Subagents',
    '`Explore: find the tests`',
    'Cache hit rate: 93%',
    '- Tool results (≈ tokens, characters ÷ 4): Bash 10.0k in 1, Read 2.0k in 1',
    '- Largest: `Bash npm` 10.0k, `Read ~/project/a.ts` 2.0k',
  ]) {
    expect(report).toContain(part)
  }
  next.copy = { isCopied: false, reason: 'no-clipboard' }
  expect((await run($, 'tokens', 'report')).text).toBe('Could not copy the session report (no-clipboard).')
  next.copyDeny = 'a ui.copy hook said no'
  expect((await run($, 'tokens', 'report')).text).toBe('Could not copy the session report (rejected by a hook or the terminal).')
})

test('line under the answer: when the core text is the answer itself, only the line', async ($, on) => {
  const { next } = world(on, { turnText: 'ok' })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  next.usd = 1.6
  expect((await complete($)).text).toBe('◉ Cache Meter · $0.10 spent · 1 request · 93% from cache · 6.0k written to cache')
})

test('warm miss: with tool search active a loaded tool is no cause', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5', 'high')
  next.write = 60_000
  next.read = 10_000
  // One MCP tool still behind tool search, another loaded meanwhile.
  next.tools = [
    { name: 'mcp__linear__x', serverName: 'linear', tokens: 900, isLoaded: true },
    { name: 'mcp__memory__c', serverName: 'memory', tokens: 500, isLoaded: false },
  ]
  await clock.advance(60_000)
  await stepWith($, 'claude-opus-5', 'high')
  expect(await healthText($, /tool set changed/)).toBeUndefined()
  expect(await healthText($, /^not observable here/)).toBeDefined()
})

test('a /model switch warns once: no second note at the request, no warm miss', async ($, on) => {
  const { toasts, clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5', 'high')
  const sw = { from_model: 'claude-opus-5', to_model: 'claude-sonnet-5', requested_model: null, context_tokens: 100_000, prompt_cache_warm: true, cache_ttl: '1h' as const, estimated_cache_write_usd: 0.8, pricing: 'catalog' as const }
  await $.classic.PreModelSwitch({ ...sw, source: 'command' } as never)
  await $.classic.PostModelSwitch({ ...sw, source: 'command' } as never)
  next.write = 90_000
  next.read = 0
  await clock.advance(30_000)
  await stepWith($, 'claude-sonnet-5', 'high')
  expect(toasts.filter(t => t.startsWith('Model switch') || t.startsWith('This request')).length).toBe(1)
  expect(await healthText($, /none – every warm request read the cache/)).toBeDefined()
})

test('subagents: their model or effort neither warns nor counts as a warm miss', async ($, on) => {
  const { toasts, clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5', 'high')
  next.write = 60_000
  next.read = 10_000
  await stepWith($, 'claude-haiku-5', 'low', 'agent-1')
  next.write = 6_000
  next.read = 93_000
  await clock.advance(30_000)
  await stepWith($, 'claude-opus-5', 'high')
  expect(toasts.filter(t => t.startsWith('This request')).length).toBe(0)
  expect(await healthText($, /none – every warm request read the cache/)).toBeDefined()
})

test('after /resume the next request is not compared with one before it', async ($, on) => {
  const { toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await stepWith($, 'claude-opus-5', 'high')
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 60, context_tokens: 100_000 })
  await stepWith($, 'claude-opus-5', 'low')
  expect(toasts.filter(t => t.startsWith('This request')).length).toBe(0)
})

test('expiry notice: none while keepwarm runs, none at a five-minute TTL', { options: { expiryNotice: 'on' } }, async ($, on) => {
  const { clock, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '2h')
  await clock.advance(55 * 60_000)
  expect(notifies).toEqual([])
})

test('expiry notice: none at a five-minute TTL', { options: { expiryNotice: 'on', cacheTtl: '5m' } }, async ($, on) => {
  const { clock, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(4.5 * 60_000)
  expect(notifies).toEqual([])
})

test('expiry notice: a rejected notification shows its own reason, and no retry in that window', { options: { expiryNotice: 'on' } }, async ($, on) => {
  const { clock, notifies, next } = world(on)
  next.notifyDeny = 'a Notification hook said no'
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(51 * 60_000)
  await clock.advance(8 * 60_000)
  expect(notifies.length).toBe(1)
  expect(await healthText($, /not sent: .*a Notification hook said no/)).toBeDefined()
})

test('subagents: a failed name lookup is tried again', async ($, on) => {
  const { next } = world(on)
  next.agentListFails = 1
  await step($, 'agent-1')
  expect(await healthText($, /^agent-1 · /)).toBeDefined()
  await step($, 'agent-1')
  expect(await healthText($, /^Explore: find the tests · /)).toBeDefined()
})

test('last stretch: the dot pulses once a second; a redraw timer runs only then', async ($, on) => {
  const { clock } = world(on)
  let redraws = 0
  on('ui.invalidate', () => {
    redraws += 1
    return { value: undefined }
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // Warm and far from expiry: only the 15-second tick redraws.
  redraws = 0
  await clock.advance(60_000)
  expect(redraws).toBeLessThan(6)
  await clock.advance(51 * 60_000)
  redraws = 0
  await clock.advance(10_000)
  expect(redraws).toBeGreaterThan(9)
  const dots: unknown[] = []
  for (let i = 0; i < 2; i++) {
    const ui = await $.ui.mount({ surface: 'terminal', ...band(130) })
    dots.push((await ui.find({ type: 'Text', text: '● ' }))?.props.dimColor)
    await ui.unmount()
    await clock.advance(1_000)
  }
  expect(dots[0]).not.toBe(dots[1])
  // Expired: the fast timer stops again.
  await clock.advance(20 * 60_000)
  redraws = 0
  await clock.advance(60_000)
  expect(redraws).toBeLessThan(6)
})

test('keepwarm heartbeat: the band flashes "ping ok" for a few seconds after a ping', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '2h')
  await clock.advance(50 * 60_000)
  await clock.settle()
  let ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: ' · ping ok · 99.0k read' })).toBeDefined()
  await ui.unmount()
  await clock.advance(6_000)
  ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: / · ping ok/ })).toBeUndefined()
  await ui.unmount()
})

test('request chart: a hover area per column reveals its details over the time row', async ($, on) => {
  world(on)
  await step($)
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  // The kit's find does not report hover props (surface-side); the areas and hidden rows are checked.
  // A hover scope must be a keyed Box in the flow (an absolute one passes the pointer to its parent).
  const area = await ui.find({ key: 'req-1' })
  expect(area?.props).toEqual({ key: 'req-1', width: 2 })
  // Each detail row is hidden until its column is hovered, and covers the whole time row.
  const detail = await ui.find({ key: 'req-detail-0' })
  expect(detail?.props).toMatchObject({ position: 'absolute', display: 'none' })
  const row = await ui.find({ type: 'Text', text: /^\d\d:\d\d · 100\.0k in · 93% hit · 6\.0k written · out 500 *$/ })
  expect(String(row?.text).length).toBe(Number(detail?.props.width))
  expect(await ui.find({ type: 'Text', text: /· 93% hit · first write · / })).toBeDefined()
  await ui.unmount()
})

test('session budget: off by default', async ($, on) => {
  const { toasts } = world(on)
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 50 }, changed: ['cost'] })
  expect(toasts.filter(t => /budget/.test(t))).toEqual([])
  expect(await healthText($, /off – option sessionBudget/)).toBeDefined()
})

test('session budget: band shows "of $X", a toast at 80 % and at 100 %, each once', { options: { sessionBudget: 2 } }, async ($, on) => {
  const { toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const at = (usd: number) => $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd }, changed: ['cost'] })
  await at(1)
  expect(toasts.filter(t => /budget/.test(t))).toEqual([])
  await at(1.7)
  expect(toasts.filter(t => /budget/.test(t))).toEqual(['Session at 85% of its budget: $1.70 spent of $2.00'])
  const ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: ' · spent $1.70 of $2.00' })).toBeDefined()
  await ui.unmount()
  await at(1.9)
  await at(2.1)
  await at(2.4)
  expect(toasts.filter(t => /budget/.test(t)).length).toBe(2)
  expect(toasts.at(-1)).toBe('Session budget reached: $2.10 spent of $2.00')
  expect(await healthText($, /^120% of \$2\.00$/)).toBeDefined()
})

test('context map: memory-file paths are stored home-shortened (other mods can read the state)', async () => {
  const map = contextMapOf(
    {
      categories: [],
      memoryFiles: [
        { path: '/Users/carol/.claude/CLAUDE.md', type: 'User', tokens: 9_000 },
        { path: 'C:\\Users\\carol\\CLAUDE.md', type: 'Project', tokens: 4_000 },
      ],
      mcpTools: [],
      agents: [],
    } as never,
    'summary',
    0,
  )
  expect(map.memoryFiles.map(f => f.name)).toEqual(['~/.claude/CLAUDE.md', '~\\CLAUDE.md'])
})

test('privacy round 2: Unicode spaces, token-like names, home dirs and URLs never reach a label', async () => {
  const S = 'ghp_SECRET123'
  for (const space of ['\u00a0', '\u2003', '\u000b', '\u000c', '\u000d', '\u2028', '\ufeff', '\u3000', '\u1680']) {
    expect(toolLabel('Bash', { command: `TOKEN=a${space}${S} curl x` })).toBe('Bash')
    expect(toolLabel('Bash', { command: `${space}${S}` })).toBe('Bash')
  }
  for (const command of [`/tmp/${S}`, `./sk-ant-api03-abcdef run`, S, 'xoxb-1234 go', '/home/florian', '/Users/carol', 'run20261012000000', 'a'.repeat(40)]) {
    expect(toolLabel('Bash', { command })).toBe('Bash')
  }
  // A secret that looks like an ordinary word: only the bash-only word split keeps it out.
  for (const space of ['\u00a0', '\u2003', '\u3000']) {
    expect(toolLabel('Bash', { command: `PASSWORD=a${space}hunter2pass mysql -u root` })).toBe('Bash')
  }
  expect(toolLabel('Bash', { command: 'TOKEN=a\tnpm test' })).toBe('Bash npm')
  expect(toolLabel('Bash', { command: './scripts/deploy.sh --prod' })).toBe('Bash deploy.sh')
  // file_path only for the file tools, never a URL, no query or fragment
  expect(toolLabel('mcp__x__upload', { file_path: 'https://h/up?sig=SECRET' })).toBe('upload')
  expect(toolLabel('mcp__x__upload', { file_path: '/Users/carol/contract-mueller.pdf' })).toBe('upload')
  expect(toolLabel('Read', { file_path: 'https://h/up?sig=SECRET' })).toBe('Read')
  expect(toolLabel('Read', { file_path: '/Users/carol/a.md?token=SECRET#x' })).toBe('Read ~/a.md')
  expect(toolLabel('Read', { file_path: '/tmp/ghp_SECRET123.txt' })).toBe('Read /tmp/…')
  expect(toolLabel('Edit', { file_path: 'C:\\keys\\sk-ant-api03-x\\a.md' })).toBe('Edit C:\\keys\\…\\a.md')
  // home directories in more layouts
  for (const [path, want] of [
    ['c:\\users\\carol\\a.md', 'Read ~\\a.md'],
    ['C:/Users/carol/a.md', 'Read ~/a.md'],
    ['/var/home/carol/a.md', 'Read ~/a.md'],
    ['/volume1/homes/florian/a.md', 'Read ~/a.md'],
    ['/volume1/@home/florian/a.md', 'Read ~/a.md'],
    ['/Users//carol/a.md', 'Read ~/a.md'],
  ]) {
    expect(toolLabel('Read', { file_path: path })).toBe(want)
  }
  // one line, at most 80 characters
  const long = toolLabel('Read', { file_path: `/srv/${'x'.repeat(100)}\nINJECTED` })
  expect(long).not.toMatch(/\n/)
  expect(long.length).toBeLessThanOrEqual(80)
})

test('privacy round 2: no line under the answer without a screen (-p, SDK)', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await $.turn.start({ turnId: 't', text: 'hi' } as never)
  await step($)
  next.usd = 1.9
  expect((await complete($)).text).toBe('')
})

test('session budget: no toast without a screen (-p, SDK)', { options: { sessionBudget: 2 } }, async ($, on) => {
  const { toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 3 }, changed: ['cost'] })
  expect(toasts.filter(t => /budget/.test(t))).toEqual([])
})

test('live during a turn: context and cost refresh after each main request', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.contextTokens = 300_000
  next.usd = 2.5
  // No session.measure yet: the turn is still running.
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: '30%' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' · spent $2.50' })).toBeDefined()
  await ui.unmount()
  // A subagent's request does not refresh (its cost arrives with the next main request or the turn).
  next.usd = 3.5
  await step($, 'agent-1')
  const after = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await after.find({ type: 'Text', text: ' · spent $2.50' })).toBeDefined()
  await after.unmount()
})

test('live during a turn: the session budget warns before the turn ends', { options: { sessionBudget: 2 } }, async ($, on) => {
  const { next, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 1.7
  await step($)
  expect(toasts.filter(t => /budget/.test(t))).toEqual(['Session at 85% of its budget: $1.70 spent of $2.00'])
})

test('live during a turn: the auto-compact forecast still counts prompts, not requests', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  for (const tokens of [200_000, 300_000, 400_000, 500_000]) {
    next.contextTokens = tokens
    await step($)
  }
  // Four requests, no finished turn: no pace to forecast from.
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /prompts? at this pace/ })).toBeUndefined()
  await ui.unmount()
})

test('live during a turn: an empty limit list keeps the plan limits and the forecast pace', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const at = (pct: number) => ({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt: '2026-10-12T20:00:00Z' }], changed: ['rateLimits'] })
  await $.session.measure(at(20) as never)
  // The stub's plain usage() reports no limits: a request mid-turn must not wipe them.
  await step($)
  const mid = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await mid.find({ type: 'Text', text: /5 hours/ })).toBeDefined()
  await mid.unmount()
  await clock.advance(HOUR)
  await step($)
  await $.session.measure(at(40) as never)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /5 hours/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: `full ≈ ${hhmm(T0 + 4 * HOUR)} at this pace` })).toBeDefined()
  await ui.unmount()
})

test('session budget: colours in band and Health – yellow from 80 %, red from 100 %', { options: { sessionBudget: 2 } }, async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const colorOf = async (usd: number) => {
    next.usd = usd
    await step($)
    const band160 = await $.ui.mount({ surface: 'terminal', ...band(160) })
    const cost = (await band160.find({ type: 'Text', text: / of \$2\.00$/ }))?.props.color
    await band160.unmount()
    const share = (await healthText($, /^\d+% of \$2\.00$/))?.props.color

    return [cost, share]
  }
  expect(await colorOf(1)).toEqual([undefined, 'success'])
  expect(await colorOf(1.7)).toEqual(['warning', 'warning'])
  expect(await colorOf(2.1)).toEqual(['error', 'error'])
})

test('session budget: warns again after /clear starts the cost over, not again after a reload', { options: { sessionBudget: 2 } }, async ($, on) => {
  const { next, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 1.7
  await step($)
  expect(toasts.filter(t => /budget/.test(t)).length).toBe(1)
  // A reload in the running session (session.start again, state kept): no repeat.
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  expect(toasts.filter(t => /budget/.test(t)).length).toBe(1)
  // /clear: the cost starts over, so the next crossing warns again.
  next.usd = 0.2
  await $.classic.SessionStart({ source: 'clear' })
  next.usd = 1.8
  await step($)
  expect(toasts.filter(t => /budget/.test(t)).length).toBe(2)
})

test('last stretch: no one-second timer without a screen', async ($, on) => {
  const { clock } = world(on)
  let redraws = 0
  on('ui.invalidate', () => {
    redraws += 1
    return { value: undefined }
  })
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await step($)
  await clock.advance(52 * 60_000)
  redraws = 0
  await clock.advance(10_000)
  expect(redraws).toBe(0)
})

test('live during a turn: requests between prompts leave the auto-compact forecast as it is', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  for (const tokens of [100_000, 200_000, 300_000]) {
    next.contextTokens = tokens + 50_000
    await step($)
    await step($)
    await $.session.measure({ context: { tokens, window: 1_000_000, percent: tokens / 10_000 }, rateLimits: [], changed: ['context'] })
  }
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: ' · in ≈ 7 prompts at this pace' })).toBeDefined()
  await ui.unmount()
})

test('after a relaunch (/tui, --resume): the pane says the history starts over, not "no request"', async ($, on) => {
  const { next } = world(on)
  // The transcript already holds prompts when Cache Meter starts counting.
  next.turns = 3
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /^No request since \d\d:\d\d: Cache Meter keeps its history in memory only/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^0 requests since \d\d:\d\d · / })).toBeDefined()
  await ui.unmount()
  // Nothing measured: Health does not call that a clean record.
  const miss = await healthText($, /^no request measured yet$/)
  expect(miss?.props.dimColor).toBe(true)
  expect(await healthText($, /every warm request read the cache/)).toBeUndefined()
})

test('a fresh session: no restart note, and the history note leaves once requests are counted', async ($, on) => {
  const { next } = world(on)
  next.turns = 0
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'No request measured yet.' })).toBeDefined()
  await ui.unmount()
  await step($)
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /^1 requests · / })).toBeDefined()
  await ui.unmount()
  expect(await healthText($, /every warm request read the cache/)).toBeDefined()
})

test('Health: a resume without Claude Code\'s verdict is named, not "no resume yet"', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 60, context_tokens: 100_000 } as never)
  expect(await healthText($, /^Resumed \d\d:\d\d – Claude Code gave no verdict on the cache then/)).toBeDefined()
  expect(await healthText($, /No model switch or resume yet/)).toBeUndefined()
})


const DOCK = { ...PANE, props: { ...PANE.props, placement: 'dock' as const } }

test('café: docked on the Overview, a Client with the cache state grows into the room left', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  const cafe = await ui.find({ key: 'cafe' })
  expect(cafe?.props).toMatchObject({ module: 'hooks/cafe.tsx', flexGrow: 1 })
  expect((cafe?.props.props as { state: CafeState }).state).toBe('brewing')
  await ui.unmount()
})

test('café: not above the prompt, not on another tab', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, placement: 'inline' as const } })
  expect(await ui.find({ key: 'cafe' })).toBeUndefined()
  await ui.unmount()
  await run($, 'tokens', 'context')
  ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  expect(await ui.find({ key: 'cafe' })).toBeUndefined()
  await ui.unmount()
})

test('café: off with animations = off', { options: { animations: 'off' } }, async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  expect(await ui.find({ key: 'cafe' })).toBeUndefined()
  await ui.unmount()
})

test('café state: a ping first, then brewing, work, cold, empty, the last stretch, warm', () => {
  expect(cafeState('warm', false, true, true, true)).toBe('ping')
  expect(cafeState('warm', false, true, false, true)).toBe('brewing')
  expect(cafeState('expired', false, true, false, false)).toBe('working')
  expect(cafeState('expired', false, false, false, false)).toBe('cold')
  expect(cafeState('empty', false, false, false, false)).toBe('empty')
  expect(cafeState('warm', true, false, false, false)).toBe('last')
  expect(cafeState('warm', false, false, false, false)).toBe('warm')
})

test('café scene: steam while warm, z\'s while cold, a clock in the last stretch, a cup that fills while brewing', () => {
  const text = (state: CafeState, f: number) => sceneRows(state, f).map(r => r.map(s => s.t).join(''))
  expect(sceneRows('warm', 1)).toHaveLength(SCENE_ROWS - 1)
  // The barista wears a cap: the top two rows start with it, not with the face.
  expect(text('warm', 1)[0]).toMatch(/^  ▄▄▄  /)
  expect(text('warm', 1)[1]).toMatch(/^▄█████▄/)
  expect(text('warm', 1).slice(0, 2).join('')).toMatch(/[()]/)
  expect(text('cold', 1).slice(0, 2).join('')).not.toMatch(/[()]/)
  expect(text('cold', 1).slice(0, 2).join('')).toMatch(/z/i)
  expect(text('last', 1)[0]).toMatch(/[◷◶◵◴]/)
  expect(text('empty', 1)[3]).toContain('│     ├')
  const fill = (f: number) => (text('brewing', f)[3]!.match(/▓/g) ?? []).length
  expect(fill(4)).toBeGreaterThan(fill(0))
  // Every row of the art keeps the cup in the same columns.
  const cup = text('warm', 1).slice(2).map(r => r.search(/[╭│╰]/))
  expect(new Set(cup).size).toBe(1)
  // It moves: two frames apart, the steam differs.
  expect(text('warm', 1).slice(0, 2)).not.toEqual(text('warm', 2).slice(0, 2))
})

test('café module: one frame timer, a one-line fallback without room', async () => {
  // Stand-ins for the surface's element table: each element becomes plain data the test can read.
  const tag = (type: string) => (props: object) => ({ type, props })
  const elements = { Box: tag('Box'), Text: tag('Text') }
  let timers = 0
  let sets = 0
  let tick: () => void = () => {}
  const surface = (rows: number) => ({
    elements,
    state: undefined,
    setState: () => (sets += 1),
    columns: 40,
    rows,
    every: (ms: number, fn: () => void) => {
      expect(ms).toBe(FRAME_MS)
      timers += 1
      tick = fn

      return () => {}
    },
    onPointer: () => () => {},
    onKey: () => () => {},
    post: () => {},
  })
  const small = JSON.stringify(Cafe({ state: 'cold' }, surface(3) as never))
  expect(small).toContain('cache cold · napping')
  expect(small).not.toContain('╭─────╮')
  expect(timers).toBe(1)
  expect(sets).toBe(1)
  // The one-line fallback does not animate: a frame tick asks for no redraw.
  tick()
  expect(sets).toBe(1)
  const full = JSON.stringify(Cafe({ state: 'warm' }, surface(SCENE_ROWS) as never))
  expect(full).toContain('╭─────╮')
  expect(full).toContain('cache warm · sipping')
})

async function digitColor(ui: { find: (q: never) => Promise<{ props: Record<string, unknown> } | undefined> }) {
  return (await ui.find({ type: 'Text', text: /[█▀▄]{2}/ } as never))?.props.color
}

test('countdown: a new minute flashes the digits once, then they return to the state colour', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  // The first draw does not flash.
  expect(await digitColor(ui as never)).toBe('success')
  await clock.advance(60_000)
  expect(await digitColor(ui as never)).toBe('text')
  await clock.advance(500)
  expect(await digitColor(ui as never)).toBe('success')
  await ui.unmount()
})

test('countdown: no flash with animations = off', { options: { animations: 'off' } }, async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  await clock.advance(60_000)
  expect(await digitColor(ui as never)).toBe('success')
  await ui.unmount()
})

test('pane footer: says when the pane has the keyboard, so digits are not typed into the chat', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, isFocused: true } })
  const lit = await ui.find({ type: 'Text', text: /^keys here · 1–3 switch tabs · ↓ pgdn end scroll · tab \+ enter/ })
  expect(lit?.props).toMatchObject({ color: 'claude', bold: true })
  expect(String(lit?.text)).toMatch(/esc back to the prompt$/)
  expect(await ui.find({ type: 'Text', text: /again if another pane lights up/ })).toBeUndefined()
  await ui.unmount()
})

test('band: no Compact button while the pane is open, so the first Ctrl+X Tab reaches the pane', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  let ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
  await ui.unmount()
  await run($, 'tokens', '')
  ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeUndefined()
  await ui.unmount()
  await run($, 'tokens', '')
  ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
  await ui.unmount()
})

test('pane header: the key hint stays visible when a tall tab cuts the footer off', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 140 } })
  expect(await ui.find({ type: 'Text', text: 'ctrl+x, tab: keys here' })).toBeDefined()
  await ui.unmount()
  ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 140, isFocused: true } })
  expect((await ui.find({ type: 'Text', text: /^keys here · ↓ scroll · esc$/ }))?.props).toMatchObject({ color: 'claude', bold: true })
  await ui.unmount()
  ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 90 } })
  expect(await ui.find({ type: 'Text', text: 'ctrl+x tab: keys' })).toBeDefined()
  await ui.unmount()
})

// interface › Draw in the VS Code extension: the panel draws the pane, but buttons have no hotkeys.
test('pane in VS Code: draws, and its hints name clicks, not keys', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'vscode', isInteractive: true, cwd: '/work' })
  for (const isFocused of [false, true]) {
    const ui = await $.ui.mount({ surface: 'vscode', ...PANE, props: { ...PANE.props, bodyColumns: 140, isFocused } })
    expect(await ui.find({ type: 'Text', text: 'click a tab or /tokens context | health' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /ctrl\+x|keys here/ })).toBeUndefined()
    await ui.unmount()
  }
})

test('pane footer: a narrow sidebar (iPad) still names the key to reach the pane', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 50 } })
  expect(await ui.find({ type: 'Text', text: /ctrl\+x tab: keys$/ })).toBeDefined()
  await ui.unmount()
})

test('pane header: narrow docks keep every tab – the title shrinks to its mark, then the names shorten', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const header = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns } })
    const title = (await ui.find({ type: 'Text', text: /^◉/ }))?.text
    const names = [await ui.find({ key: 'tab-overview' }), await ui.find({ key: 'tab-context' }), await ui.find({ key: 'tab-health' })].map(b => b !== undefined)
    const over = (await ui.find({ type: 'Text', text: /^(Overview|Over)$/ }))?.text
    await ui.unmount()

    return { title, names, over }
  }
  expect(await header(90)).toEqual({ title: '◉ Cache Meter', names: [true, true, true], over: 'Overview' })
  expect(await header(44)).toEqual({ title: '◉', names: [true, true, true], over: 'Overview' })
  expect(await header(30)).toEqual({ title: '◉', names: [true, true, true], over: 'Over' })
})

test('pane footer: names the two other tabs, not the one on screen', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const footer = async (tabName: string) => {
    await run($, 'tokens', tabName)
    const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
    const text = (await ui.find({ type: 'Text', text: /\/tokens \w+ \| \w+ · / }))?.text
    await ui.unmount()

    return String(text).match(/\/tokens \w+ \| \w+/)?.[0]
  }
  expect(await footer('overview')).toBe('/tokens context | health')
  expect(await footer('context')).toBe('/tokens overview | health')
  expect(await footer('health')).toBe('/tokens overview | context')
})

test('Health tab: the session card names the Markdown report', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(await healthText($, /^copy as Markdown: \/tokens report$/)).toBeDefined()
})

test('keepwarm card: a still arrow with animations = off', { options: { animations: 'off' } }, async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'keepwarm-start' })
  expect(await ui.find({ type: 'Text', text: '↻ Keepwarm on' })).toBeDefined()
  expect(await ui.find({ key: 'keep-spin' })).toBeUndefined()
  await ui.unmount()
})

test('spin module: one timer, and each tick turns the arrow a quarter', () => {
  const tag = (type: string) => (props: object) => ({ type, props })
  let state: { f: number } | undefined
  let tick: () => void = () => {}
  let timers = 0
  const surface = {
    elements: { Box: tag('Box'), Text: tag('Text') },
    get state() {
      return state
    },
    setState: (next: { f: number }) => {
      state = next
    },
    columns: 1,
    rows: 1,
    every: (ms: number, fn: () => void) => {
      expect(ms).toBe(SPIN_MS)
      timers += 1
      tick = fn

      return () => {}
    },
    onPointer: () => () => {},
    onKey: () => () => {},
    post: () => {},
  }
  const frame = () => JSON.stringify(Spin({}, surface as never))
  expect(frame()).toContain(SPIN_FRAMES[0])
  tick()
  expect(frame()).toContain(SPIN_FRAMES[1])
  tick()
  tick()
  tick()
  expect(frame()).toContain(SPIN_FRAMES[0])
  expect(timers).toBe(1)
})

// Decodes a Raster's cells: per cell the code point and the foreground colour.
function rasterOf(cells: unknown): { cp: number; fg: number }[] {
  const bytes = Array.from(atob(String(cells)), c => c.charCodeAt(0))
  const words: number[] = []
  for (let i = 0; i < bytes.length; i += 4) words.push(bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24))
  const out: { cp: number; fg: number }[] = []
  for (let i = 0; i < words.length; i += 3) out.push({ cp: words[i]!, fg: words[i + 1]! })

  return out
}

test('animation: cost counts to its new value – a figure in between, then the new one', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 1
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  const cost = async () => Number(String((await ui.find({ type: 'Text', text: /^≈? ?\$\d+\.\d\d$/ }))?.text).replace(/[^\d.]/g, ''))
  expect(await cost()).toBe(1)
  next.usd = 2
  await step($)
  await clock.advance(200)
  const mid = await cost()
  expect(mid).toBeGreaterThan(1)
  expect(mid).toBeLessThan(2)
  await clock.advance(700)
  expect(await cost()).toBe(2)
  await ui.unmount()
})

test('animation: a new request column grows in from below', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  // A request that reads nothing from the cache: a full-height column.
  next.write = 150_000
  next.read = 0
  await step($)
  const ink = async () =>
    rasterOf((await ui.find({ type: 'Raster', key: 'requests-1' }))?.props.cells)
      .filter(c => c.cp >= 0x2581 && c.cp <= 0x2588)
      .reduce((sum, c) => sum + (c.cp - 0x2580), 0)
  await clock.advance(50)
  const mid = await ink()
  await clock.advance(600)
  const full = await ink()
  expect(mid).toBeGreaterThan(0)
  expect(mid).toBeLessThan(full)
  await ui.unmount()
})

test('animation: a shine passes over the countdown bar with the minute flash', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  const colours = async () => new Set(rasterOf((await ui.find({ type: 'Raster', key: 'countdown' }))?.props.cells).map(c => c.fg))
  await clock.advance(60_000)
  await clock.advance(250)
  const mid = await colours()
  await clock.advance(800)
  const after = await colours()
  // While it passes, the bar holds lighter colours it does not hold before or after.
  expect([...mid].some(c => !after.has(c))).toBe(true)
  await ui.unmount()
})

test('animation: off with animations = off – the new figure at once, no shine', { options: { animations: 'off' } }, async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 1
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  next.usd = 2
  await step($)
  await clock.advance(200)
  expect(await ui.find({ type: 'Text', text: /^≈? ?\$2\.00$/ })).toBeDefined()
  await ui.unmount()
})

test('context hog: max(10k, 2 % of the window) tokens; share of each request', () => {
  expect(isContextHog(9_999, 0)).toBe(false)
  expect(isContextHog(10_000, 0)).toBe(true)
  expect(isContextHog(10_000, 200_000)).toBe(true)
  expect(isContextHog(19_999, 1_000_000)).toBe(false)
  expect(isContextHog(20_000, 1_000_000)).toBe(true)
  expect(hogNote('src/big.ts', 'Read', 42_000)).toBe('src/big.ts put ≈ 42.0k tokens into the context – sent again with every request until /compact')
  expect(hogNote('', 'WebFetch', 12_000)).toMatch(/^WebFetch put ≈ 12\.0k tokens/)
  expect(shareOfRequest(6_000, 100_000)).toBe('6%')
  expect(shareOfRequest(500, 100_000)).toBe('<1%')
  expect(shareOfRequest(6_000, null)).toBe('')
  expect(shareOfRequest(0, 100_000)).toBe('')
})

test('context hog: a toast for one large result in the main conversation – not for small ones, subagents or -p', async ($, on) => {
  const { next, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // 4,000 characters ≈ 1k tokens: no word.
  next.toolText = 'x'.repeat(4_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/a.ts' })
  expect(toasts.some(t => /into the context/.test(t))).toBe(false)
  // 200,000 characters ≈ 50k tokens: one toast, with the short label.
  next.toolText = 'y'.repeat(200_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/big.ts' })
  expect(toasts.filter(t => /into the context/.test(t))).toEqual(['Read ~/project/big.ts put ≈ 50.0k tokens into the context – sent again with every request until /compact'])
  // A subagent's result stays in its own context.
  await toolCall($, { tool: 'Read', file_path: '/Users/u/other.ts', agentId: 'agent-1' })
  expect(toasts.filter(t => /into the context/.test(t))).toHaveLength(1)
})

test('context hog: the window counts (15k of 1M is no word); one toast per 20 seconds', async ($, on) => {
  const { next, toasts, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // 60,000 characters ≈ 15k tokens: over 10k, but under 2 % of the measured 1M window.
  next.toolText = 'z'.repeat(60_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/mid.ts' })
  expect(toasts.some(t => /into the context/.test(t))).toBe(false)
  next.toolText = 'y'.repeat(200_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/a.ts' })
  await clock.advance(5_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/b.ts' })
  expect(toasts.filter(t => /into the context/.test(t))).toHaveLength(1)
  await clock.advance(20_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/c.ts' })
  expect(toasts.filter(t => /into the context/.test(t))).toHaveLength(2)
})

test('context hog: no toast without a screen', async ($, on) => {
  const { next, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  next.toolText = 'y'.repeat(200_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/project/big.ts' })
  expect(toasts.some(t => /into the context/.test(t))).toBe(false)
})

test('compact note: only measured figures, from 20k messages and a quarter of the context', () => {
  expect(compactNote(null, 100_000)).toBeNull()
  expect(compactNote(19_999, 40_000)).toBeNull()
  expect(compactNote(30_000, 200_000)).toBeNull()
  expect(compactNote(60_000, 200_000)).toBe(
    'Messages are 30% of each request – /compact summarizes them, itself one large request',
  )
})

test('compact note: shown in the Context tab when the messages fill the context', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'tokens', 'context')
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  const note = await ui.find({ type: 'Text', text: /^Messages are \d+% of each request – \/compact summarizes them/ })
  expect(note).toBeDefined()
  // Far from auto-compact (10 % of a 97 % threshold): information, not a warning.
  expect(note?.props.dimColor).toBe(true)
  expect(note?.props.color).toBeUndefined()
  // One base for every share in the tab: the Messages row says what the note says.
  const pct = String(note?.children.join('')).match(/are (\d+)%/)?.[1]
  expect(await ui.find({ type: 'Text', text: new RegExp(`^ +${pct}%$`) })).toBeDefined()
  await ui.unmount()
})

const limitAt = (pct: number) => ({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt: '2026-10-12T20:00:00Z' }], changed: ['rateLimits'] })

test('limit warning: once per window, from half used, only when full before the reset', async ($, on) => {
  const { clock, toasts, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.measure(limitAt(20) as never)
  await clock.advance(HOUR)
  // 40 %: full before the reset at this pace, but not half used yet – no word.
  await $.session.measure(limitAt(40) as never)
  expect(toasts.some(t => /limit at/.test(t))).toBe(false)
  await clock.advance(HOUR / 2)
  await $.session.measure(limitAt(60) as never)
  const warned = toasts.filter(t => /limit at/.test(t))
  expect(warned).toHaveLength(1)
  expect(warned[0]).toMatch(/^5 hours limit at 60% – full ≈ \d\d:\d\d at this pace \(resets \w{3} \d\d:\d\d\)$/)
  // Off by default: no notification.
  expect(notifies).toHaveLength(0)
  await clock.advance(HOUR / 4)
  await $.session.measure(limitAt(70) as never)
  expect(toasts.filter(t => /limit at/.test(t))).toHaveLength(1)
})

test('limit warning: a notification too with limitNotice = on', { options: { limitNotice: 'on' } }, async ($, on) => {
  const { clock, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.measure(limitAt(20) as never)
  await clock.advance(HOUR)
  await $.session.measure(limitAt(60) as never)
  expect(notifies.filter(n => /^5 hours limit at 60%/.test(n))).toHaveLength(1)
})

// reference › Limits, $.ui.toast: in the classic renderer a newer toast takes the place of the older one.
test('budget and limit warnings due at once share one toast', { options: { sessionBudget: 2 } }, async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.measure({ ...limitAt(20), cost: { usd: 1 }, changed: ['rateLimits', 'cost'] } as never)
  await clock.advance(HOUR)
  const before = toasts.length
  await $.session.measure({ ...limitAt(60), cost: { usd: 1.7 }, changed: ['rateLimits', 'cost'] } as never)
  const raised = toasts.slice(before)
  expect(raised).toHaveLength(1)
  expect(raised[0]).toMatch(/^Session at 85% of its budget: \$1\.70 API value of \$2\.00 · 5 hours limit at 60% – full/)
})

test('limit warning: a reload in the same window stays quiet', async ($, on) => {
  const { clock, toasts, next } = world(on)
  // Requests and readings before this load (the session state keeps them over a reload) …
  await step($)
  await $.session.measure(limitAt(20) as never)
  await clock.advance(HOUR)
  await $.session.measure(limitAt(60) as never)
  // … then the load itself, measuring the same window at 60 %.
  next.rateLimits = limitAt(60).rateLimits
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(HOUR / 12)
  await $.session.measure(limitAt(65) as never)
  expect(toasts.some(t => /limit at/.test(t))).toBe(false)
})

test('limit warning: again in a new window; none when full only after the reset', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // 49 → 51 % in an hour: half used, but at that pace full long after the reset – no word.
  await $.session.measure(limitAt(49) as never)
  await clock.advance(HOUR)
  await $.session.measure(limitAt(51) as never)
  expect(toasts.some(t => /limit at/.test(t))).toBe(false)
  // A new window (another reset time), fast again: a word for it.
  const next = (pct: number) => ({ ...limitAt(pct), rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt: '2026-10-13T01:00:00Z' }] })
  await $.session.measure(next(10) as never)
  await clock.advance(HOUR)
  await $.session.measure(next(55) as never)
  expect(toasts.filter(t => /limit at/.test(t))).toHaveLength(1)
})

test('limit warning: a reset time that drifts by seconds is the same window', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const at = (pct: number, resetsAt: string) => ({ ...limitAt(pct), rateLimits: [{ kind: 'five_hour', percentUsed: pct, resetsAt }] })
  await $.session.measure(at(20, '2026-10-12T20:00:00Z') as never)
  await clock.advance(HOUR)
  await $.session.measure(at(60, '2026-10-12T20:00:00Z') as never)
  await clock.advance(HOUR / 12)
  await $.session.measure(at(65, '2026-10-12T20:00:07Z') as never)
  // Taken for a new window, the pace would start over and warn again a quarter of an hour later.
  await clock.advance(HOUR / 4)
  await $.session.measure(at(80, '2026-10-12T20:00:07Z') as never)
  expect(toasts.filter(t => /limit at/.test(t))).toHaveLength(1)
})

test('limit warning: a refused notification leaves the toast', { options: { limitNotice: 'on' } }, async ($, on) => {
  const { clock, toasts, next } = world(on)
  next.notifyDeny = 'no notifications here'
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.measure(limitAt(20) as never)
  await clock.advance(HOUR)
  await $.session.measure(limitAt(60) as never)
  expect(toasts.filter(t => /^5 hours limit at 60%/.test(t))).toHaveLength(1)
})

test('limit warning: none without a screen', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await $.session.measure(limitAt(20) as never)
  await clock.advance(HOUR)
  await $.session.measure(limitAt(60) as never)
  expect(toasts.some(t => /limit at/.test(t))).toBe(false)
})

test('after /clear: what the conversation came to, from figures it measured', async ($, on) => {
  const { toasts, next } = world(on)
  // Core's own answer beneath the mod (types: SessionEndResult).
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  // The session had cost $0.50 before this conversation began; /cost counts on.
  next.usd = 0.5
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 2
  await step($)
  await step($)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  let summary = toasts.filter(t => t.startsWith('Conversation cleared'))
  expect(summary).toHaveLength(1)
  expect(summary[0]).toMatch(/^Conversation cleared – it came to \$1\.50 spent · 2 requests · \d+% from cache$/)
  // The next conversation counts from its own start: one request, $0.25.
  next.usd = 2.25
  await step($)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  summary = toasts.filter(t => t.startsWith('Conversation cleared'))
  expect(summary[1]).toMatch(/^Conversation cleared – it came to \$0\.25 spent · 1 request · \d+% from cache$/)
})

test('after /clear: a resumed conversation counts from the resume, a cold re-write is named', async ($, on) => {
  const { toasts, next, clock } = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 30 } as never)
  await step($)
  // An hour later: the next request writes the context again.
  await clock.advance(61 * 60_000)
  next.write = 150_000
  next.read = 0
  await step($)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  const summary = toasts.filter(t => t.startsWith('Conversation cleared'))
  expect(summary).toHaveLength(1)
  expect(summary[0]).toMatch(/^Conversation cleared – since you resumed it, it came to \$0\.00 spent · 2 requests · \d+% from cache · 1 cold re-write \(150\.0k tokens\)$/)
})

test('after /clear: a reload mid-conversation keeps the requests but names no cost', async ($, on) => {
  const { toasts } = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // A reload: register again is not part of the kit, session.start again is – with requests in the state.
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  expect(toasts.filter(t => t.startsWith('Conversation cleared'))).toEqual([expect.stringMatching(/^Conversation cleared – it came to 2 requests · \d+% from cache$/)])
})

test('after /clear: no word without a screen', async ($, on) => {
  const { toasts } = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ surface: 'terminal', isInteractive: false, cwd: '/work' })
  await step($)
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  expect(toasts.some(t => t.startsWith('Conversation cleared'))).toBe(false)
})

test('after /clear: nothing when the conversation held no request, and nothing at a real exit', async ($, on) => {
  const { toasts } = world(on)
  // Core's own answer beneath the mod (types: SessionEndResult).
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  await step($)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 's2', resume: {} } as never)
  // Only a /clear's end is kept for the next start: an exit's is not, even if a clear-start followed.
  await $.classic.SessionStart({ source: 'clear' } as never)
  expect(toasts.some(t => t.startsWith('Conversation cleared'))).toBe(false)
})

test('animation: a new column still grows in past the 80 kept requests', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  for (let i = 0; i < 81; i++) await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  next.write = 150_000
  next.read = 0
  await step($)
  const lastKey = async () => {
    for (let i = 79; i >= 0; i--) if (await ui.find({ type: 'Raster', key: `requests-${i}` })) return `requests-${i}`

    return ''
  }
  const key = await lastKey()
  const ink = async () =>
    rasterOf((await ui.find({ type: 'Raster', key }))?.props.cells)
      .filter(c => c.cp >= 0x2581 && c.cp <= 0x2588)
      .reduce((sum, c) => sum + (c.cp - 0x2580), 0)
  await clock.advance(50)
  const mid = await ink()
  await clock.advance(600)
  expect(mid).toBeLessThan(await ink())
  await ui.unmount()
})

test('animation: no flash and no count after a tab switch – only changes seen on the Overview', async ($, on) => {
  const { clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 1
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-context' })
  next.usd = 2
  await step($)
  await clock.advance(60_000)
  await ui.press({ key: 'tab-overview' })
  expect(await digitColor(ui as never)).toBe('success')
  expect(await ui.find({ type: 'Text', text: /^≈? ?\$2\.00$/ })).toBeDefined()
  await ui.unmount()
})

test('animation: no shine with animations = off', { options: { animations: 'off' } }, async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  const colours = async () => [...new Set(rasterOf((await ui.find({ type: 'Raster', key: 'countdown' }))?.props.cells).map(c => c.fg))].sort()
  const before = await colours()
  await clock.advance(60_250)
  // The bar is a cell shorter after a minute, so its track colour may appear; a shine would add a
  // lightened fill colour, which must not.
  const TRACK_COLOUR = 0x45475a
  expect((await colours()).filter(c => !before.includes(c) && c !== TRACK_COLOUR)).toEqual([])
  await ui.unmount()
})

// Over 4.9 s on the CI runner (1.6 s locally): more room than the default 5 s (reference › Limits).
test('café wiring: the state follows the cache – working, warm, cold', { timeoutMs: 20_000 }, async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(13_000)
  const ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  const state = async () => ((await ui.find({ key: 'cafe' }))?.props.props as { state: CafeState } | undefined)?.state
  expect(await state()).toBe('warm')
  await $.turn.start({ turnId: 't1' } as never)
  expect(await state()).toBe('working')
  await $.turn.complete({ turnId: 't1', isAborted: false } as never)
  await clock.advance(61 * 60_000)
  expect(await state()).toBe('cold')
  await ui.unmount()
})

test('café module: the full scene advances its frames; 19 columns are the one-line fallback', () => {
  const tag = (type: string) => (props: object) => ({ type, props })
  let sets = 0
  let tick: () => void = () => {}
  const surface = (columns: number) => ({
    elements: { Box: tag('Box'), Text: tag('Text') },
    state: undefined,
    setState: () => (sets += 1),
    columns,
    rows: SCENE_ROWS,
    every: (ms: number, fn: () => void) => {
      tick = fn

      return () => {}
    },
    onPointer: () => () => {},
    onKey: () => () => {},
    post: () => {},
  })
  expect(JSON.stringify(Cafe({ state: 'warm' }, surface(19) as never))).not.toContain('╭─────╮')
  sets = 0
  Cafe({ state: 'warm' }, surface(40) as never)
  tick()
  expect(sets).toBe(2)
})

test('band: the Compact button leaves and comes back on a mounted band', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const ui = await $.ui.mount({ surface: 'terminal', ...band(120) })
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
  await run($, 'tokens', '')
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeUndefined()
  await run($, 'tokens', '')
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
  await ui.unmount()
})

test('pane header: the boundaries – 50 and 36 columns', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const title = async (bodyColumns: number) => {
    const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns } })
    const t = (await ui.find({ type: 'Text', text: /^◉/ }))?.text
    const over = (await ui.find({ type: 'Text', text: /^(Overview|Over)$/ }))?.text
    await ui.unmount()

    return `${t}|${over}`
  }
  expect(await title(50)).toBe('◉ Cache Meter|Overview')
  expect(await title(49)).toBe('◉|Overview')
  expect(await title(36)).toBe('◉|Overview')
  expect(await title(35)).toBe('◉|Over')
})

test('labels: a credential inside a path part or a long key-like run is masked; ordinary names stay', () => {
  expect(isSecretLikePart('backup-ghp_abc.txt')).toBe(true)
  expect(isSecretLikePart('ghp_abc')).toBe(true)
  expect(isSecretLikePart('a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8.json')).toBe(true)
  expect(isSecretLikePart('register.tsx')).toBe(false)
  expect(isSecretLikePart('fantasia.md')).toBe(false)
  expect(isSecretLikePart('a-very-long-but-plain-file-name-without-digits.md')).toBe(false)
  expect(toolLabel('Read', { file_path: '/srv/keys/backup-ghp_abc.txt' })).toBe('Read /srv/keys/…')
})

test('dock tip: why the pane is above the prompt and how it gets beside the chat', () => {
  expect(dockTip(false, 200, 'sentence')).toMatch(/^tip: \/tui fullscreen puts this beside the chat as a sidebar \(from 110 columns; Claude Code relaunches with the conversation, the meter starts over\)$/)
  expect(dockTip(false, 60, 'short')).toBe('tip: /tui fullscreen puts this beside the chat')
  expect(dockTip(false, 120, 'line')).toBe('tip: /tui fullscreen puts this beside the chat as a sidebar (110+ columns; relaunches, figures start over)')
  expect(dockTip(true, 100, 'line')).toBe('tip: a window 110 columns or wider puts this beside the chat as a sidebar')
  expect(dockTip(true, 110, 'line')).toBeNull()
  expect(dockTip(undefined, 80, 'line')).toBeNull()
})

test('dock tip: in the /tokens reply and on the Overview above the prompt – not docked, not on Desktop', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const run1 = await $.command.run({ command: 'tokens', args: '', presentation: { isFullscreen: false, columns: 120 } } as never)
  expect((run1 as { text: string }).text).toMatch(/above the prompt\. Esc at an empty prompt or \/tokens again closes it\. Tip: \/tui fullscreen puts this beside the chat/)
  const inline = { ...PANE, viewport: { columns: 120, rows: 40, isFullscreen: false }, props: { ...PANE.props, placement: 'inline' as const } }
  let ui = await $.ui.mount({ surface: 'terminal', ...inline })
  expect(await ui.find({ type: 'Text', text: /^tip: \/tui fullscreen/ })).toBeDefined()
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /^tip:/ })).toBeUndefined()
  await ui.unmount()
  ui = await $.ui.mount({ surface: 'terminal', ...DOCK, viewport: { columns: 200, rows: 50, isFullscreen: true } })
  expect(await ui.find({ type: 'Text', text: /^tip:/ })).toBeUndefined()
  await ui.unmount()
  const desk = await $.ui.mount({ surface: 'desktop', ...inline })
  expect(await desk.find({ type: 'Text', text: /^tip:/ })).toBeUndefined()
  await desk.unmount()
  await run($, 'tokens', '')
  next.surfaces = ['desktop']
  const run2 = await $.command.run({ command: 'tokens', args: '', presentation: { isFullscreen: false, columns: 120 } } as never)
  expect((run2 as { text: string }).text).not.toMatch(/Tip/)
})

test('/keepwarm arguments: auto with a break length; durations as typed', () => {
  expect(parseKeepCommand('auto')).toEqual({ mode: 'auto', ms: 2 * HOUR })
  expect(parseKeepCommand(' AUTO 3h ')).toEqual({ mode: 'auto', ms: 3 * HOUR })
  expect(parseKeepCommand('auto 90m')).toEqual({ mode: 'auto', ms: 90 * 60_000 })
  expect(parseKeepCommand('auto 9h')).toBeUndefined()
  expect(parseKeepCommand('auto off')).toBeUndefined()
  expect(parseKeepCommand('autox')).toBeUndefined()
  expect(parseKeepCommand('')).toEqual({ mode: 'run', ms: 2 * HOUR })
  expect(parseKeepCommand('off')).toEqual({ mode: 'off' })
  expect(durationLabel(2 * HOUR)).toBe('2h')
  expect(durationLabel(90 * 60_000)).toBe('1h 30m')
  expect(durationLabel(30 * 60_000)).toBe('30m')
})

test('/keepwarm auto: listed in the typeahead beside /keepwarm, with its own row', async ($, on) => {
  const { commands } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(commands.find(c => c.name === 'keepwarm')?.argumentHint).toMatch(/auto/)
  const auto = commands.find(c => c.name === 'keepwarm-auto')
  expect(auto?.description).toMatch(/every break/)
  expect(auto?.argumentHint).toMatch(/^\[2h \| off\]/)
})

test('/keepwarm auto: pings only after a while away; your prompt ends the break', async ($, on) => {
  const { clock, forks, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const answer = await run($, 'keepwarm', 'auto')
  expect(answer.text).toMatch(/^Keepwarm auto on for this session: whenever you are away/)
  expect(answer.text).toMatch(/It pings on its own from now on/)
  // Working: a request every 20 minutes keeps the cache fresh – no ping.
  for (let i = 0; i < 3; i++) {
    await clock.advance(20 * 60_000)
    await step($)
  }
  expect(forks).toHaveLength(0)
  // Away: one ping at ≤ 10 min left.
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /^ Keepwarm auto$|^↻ Keepwarm auto$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: ' · breaks up to 2h' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1\/12 pings this break · 1 in all/ })).toBeDefined()
  await ui.unmount()
  // Back: the prompt starts the next break's count.
  await $.prompt.submit({ text: 'hi', origin: { kind: 'composer' } } as never)
  const back = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await back.find({ type: 'Text', text: /^0\/12 pings this break · 1 in all/ })).toBeDefined()
  await back.unmount()
  expect(toasts.some(t => /Keepwarm auto off/.test(t))).toBe(false)
})

test('/keepwarm auto: a break longer than the window lets the cache go, and the next answer re-arms', async ($, on) => {
  const { clock, forks, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 1h')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  await clock.advance(3 * HOUR)
  await clock.settle()
  expect(forks).toHaveLength(1)
  expect(toasts.some(t => /^Keepwarm auto: break longer than 1h – the cache may expire; on again with your next answer$/.test(t))).toBe(true)
  // Still on, waiting: the card says so, the band asks nothing.
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'Waiting for the next answer.' })).toBeDefined()
  await ui.unmount()
  await step($)
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(2)
})

test('/keepwarm auto: the longest break, 8h, is about nine pings – under the cap of 12', async ($, on) => {
  const { clock, forks, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 8h')
  for (let i = 0; i < 16; i++) {
    await clock.advance(51 * 60_000)
    await clock.settle()
  }
  expect(forks.length).toBeGreaterThanOrEqual(8)
  expect(forks.length).toBeLessThan(MAX_PINGS)
  expect(toasts.some(t => /^Keepwarm auto: break longer than 8h – /.test(t))).toBe(true)
})

test('/keepwarm auto: its own pings never move the window', async ($, on) => {
  const { clock, forks, next } = world(on)
  next.duringFork = () => step($)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 1h')
  // Pings at ~50 and ~100 min would each re-arm "now + 1h" if they counted as activity: endless.
  for (let i = 0; i < 6; i++) {
    await clock.advance(51 * 60_000)
    await clock.settle()
  }
  expect(forks.length).toBeLessThanOrEqual(2)
})

test('/keepwarm auto: a miss switches it off for good; off reports the run', async ($, on) => {
  const { clock, forks, toasts } = world(on, { forkRead: 0 })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(toasts.some(t => /^Keepwarm auto off: the ping missed the cache/.test(t))).toBe(true)
  // A new answer does not switch it back on.
  await step($)
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
})

test('/keepwarm auto: off stops it; a fixed /keepwarm replaces it', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm-auto', '')
  expect((await run($, 'keepwarm', 'off')).text).toMatch(/^Keepwarm auto off \(0 pings/)
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(0)
  await run($, 'keepwarm', 'auto')
  expect((await run($, 'keepwarm', '30m')).text).toMatch(/^Keepwarm until/)
  // The fixed run ends after 30 minutes; no break is covered after it.
  await step($)
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(0)
})

test('/keepwarm auto: stays on through /clear, waiting for the next answer', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // No answer yet: switched on anyway, starts with the next answer.
  expect((await run($, 'keepwarm', 'auto')).text).toMatch(/It starts with the next answer/)
  await step($)
  // /clear: a new conversation without a cache – auto is on again, waiting for its first answer. (The kit
  // keeps $.state over the event; the old run's window is still in it, so "waiting" shows the restore.)
  await $.classic.SessionStart({ source: 'clear' } as never)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: 'Waiting for the next answer.' })).toBeDefined()
  await ui.unmount()
  await step($)
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
})

test('/keepwarm auto: refused at a 5m TTL', async ($, on) => {
  world(on, { env: { FORCE_PROMPT_CACHING_5M: '1' } })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  expect((await run($, 'keepwarm', 'auto')).text).toMatch(/not worth it/)
})

test('/keepwarm auto: refused without a screen', async ($, on) => {
  world(on)
  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await step($)
  expect((await run($, 'keepwarm-auto', '')).text).toMatch(/only works in an interactive session/)
})

test('/keepwarm auto: no cold-cache tip while it is on', async ($, on) => {
  const { clock, next, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 1h')
  await clock.advance(4 * HOUR)
  next.write = 150_000
  await step($)
  // The same break without auto gets the tip (the cold-rewrite test): here auto is on, so none.
  expect(toasts.some(t => /^Cache was cold/.test(t))).toBe(false)
})

test('/keepwarm auto: the band shows no Keep warm while auto waits between breaks', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 1h')
  // Pinged at ~50 min, window over at 60 min; at 101 min the cache is low and no run covers it.
  await clock.advance(101 * 60_000)
  await clock.settle()
  const ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Button', key: 'keepwarm-band' })).toBeUndefined()
  await ui.unmount()
})

test('café: brewing ends by itself after BREW_MS', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(1_000)
  const ui = await $.ui.mount({ surface: 'terminal', ...DOCK })
  const state = async () => ((await ui.find({ key: 'cafe' }))?.props.props as { state: CafeState } | undefined)?.state
  await step($)
  expect(await state()).toBe('brewing')
  await clock.advance(12_200)
  expect(await state()).toBe('warm')
  await ui.unmount()
})

test('café module: an unknown state word shows the empty cup', () => {
  const tag = (type: string) => (props: object) => ({ type, props })
  const surface = { elements: { Box: tag('Box'), Text: tag('Text') }, state: { f: 0 }, setState: () => {}, columns: 19, rows: 3, every: () => () => {}, onPointer: () => () => {}, onKey: () => () => {}, post: () => {} }
  const out = JSON.stringify(Cafe({ state: 'bogus' as CafeState }, surface as never))
  expect(out).toContain('◌')
  expect(out).toContain('cup empty')
})

test('limit windows: told apart by the reset time within a minute – not by the start /clear resets', () => {
  expect(isSameReset('2026-10-12T20:00:00Z', '2026-10-12T20:00:40Z')).toBe(true)
  expect(isSameReset('2026-10-12T20:00:00Z', '2026-10-12T20:02:00Z')).toBe(false)
  const warned = [{ kind: 'five_hour', resetsAt: '2026-10-12T20:00:00Z' }]
  expect(isWarnedWindow(warned, 'five_hour', '2026-10-12T20:00:07Z')).toBe(true)
  expect(isWarnedWindow(warned, 'seven_day', '2026-10-12T20:00:00Z')).toBe(false)
  expect(isWarnedWindow(warned, 'five_hour', '2026-10-13T01:00:00Z')).toBe(false)
})

test('limit warning: the spend limit reads "Spend limit at", not "Spend limit limit"', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  const spend = (pct: number) => ({ ...limitAt(pct), rateLimits: [{ kind: 'spend_limit', percentUsed: pct, resetsAt: '2026-10-12T20:00:00Z' }] })
  await $.session.measure(spend(20) as never)
  await clock.advance(HOUR)
  await $.session.measure(spend(60) as never)
  expect(toasts.filter(t => /^Spend limit at 60% – full/.test(t))).toHaveLength(1)
})

test('labels: more token formats are masked – base64 runs, newer prefixes, and in a Bash program name', () => {
  expect(isSecretLikePart('Zm9vYmFyYmF6cXV4+Zm9vYmFyYmF6cXV4/Zm9vYmFy==')).toBe(true)
  expect(isSecretLikePart('tskey-auth-abc')).toBe(true)
  expect(isSecretLikePart('token-ya29.a0Af')).toBe(true)
  expect(isSecretLikePart('dckr_pat_abc')).toBe(true)
  expect(isSecretLikePart('package.json')).toBe(false)
  expect(toolLabel('Bash', { command: 'tskey-auth-abc123 --x' })).toBe('Bash')
  expect(toolLabel('Bash', { command: 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY --x' })).toBe('Bash')
  expect(toolLabel('Bash', { command: 'git status' })).toBe('Bash git')
})

test('after /clear: a branch says so; a cost reading that went back names no cost; /compact keeps the count', async ($, on) => {
  const { toasts, next } = world(on)
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.usd = 1
  await $.classic.SessionStart({ source: 'fork' } as never)
  await step($)
  await $.classic.SessionStart({ source: 'compact' } as never)
  await step($)
  next.usd = 0.5
  await $.session.end({ reason: 'clear', sessionId: 's1', resume: {} } as never)
  await $.classic.SessionStart({ source: 'clear' } as never)
  expect(toasts.filter(t => t.startsWith('Conversation cleared'))).toEqual([expect.stringMatching(/^Conversation cleared – since the branch, it came to 2 requests · \d+% from cache$/)])
})

const AWAY = async (clock: { advance: (ms: number) => Promise<unknown>; settle: () => Promise<unknown> }) => {
  await clock.advance(51 * 60_000)
  await clock.settle()
}

test('/keepwarm auto: never back after /clear once it was stopped – off', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  await run($, 'keepwarm', 'off')
  const before = forks.length
  await $.classic.SessionStart({ source: 'clear' } as never)
  await step($)
  await AWAY(clock)
  await AWAY(clock)
  expect(forks.length).toBe(before)
})

test('/keepwarm auto: never back after /clear once it was stopped – miss', async ($, on) => {
  const { clock, forks } = world(on, { forkRead: 0 })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  await AWAY(clock)
  const before = forks.length
  await $.classic.SessionStart({ source: 'clear' } as never)
  await step($)
  await AWAY(clock)
  await AWAY(clock)
  expect(forks.length).toBe(before)
})

test('/keepwarm auto: never back after /clear once it was stopped – fixed', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  await run($, 'keepwarm', '10m')
  const before = forks.length
  await $.classic.SessionStart({ source: 'clear' } as never)
  await step($)
  await AWAY(clock)
  await AWAY(clock)
  expect(forks.length).toBe(before)
})

test('/keepwarm auto: another mod\'s prompt does not end the break; a long break ends quietly; Stop while waiting', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 1h')
  await AWAY(clock)
  await $.prompt.submit({ text: 'x', origin: { kind: 'plugin', plugin: 'other' } } as never)
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /^1\/12 pings this break/ })).toBeDefined()
  await ui.unmount()
  await clock.advance(4 * HOUR)
  await clock.settle()
  await $.prompt.submit({ text: 'back', origin: { kind: 'composer' } } as never)
  await clock.advance(30_000)
  await clock.settle()
  expect(toasts.some(t => /already expired/.test(t))).toBe(false)
  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'keepwarm-stop' })
  expect(await ui.find({ type: 'Text', text: /Keepwarm auto$/ })).toBeUndefined()
  await ui.unmount()
})

test('/keepwarm auto: the cap counts per break – thirteen breaks, thirteen pings', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto 1h')
  for (let i = 0; i < 13; i++) {
    await step($)
    await AWAY(clock)
  }
  expect(forks).toHaveLength(13)
})

test('/keepwarm auto: a TTL that falls under an hour switches it off for good', async ($, on) => {
  const { clock, forks, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  // A plan limit at 100 %: overage, five-minute TTL (resolveTtl).
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [{ kind: 'five_hour', percentUsed: 100 }], changed: ['rateLimits'] } as never)
  await clock.advance(20_000)
  await clock.settle()
  expect(toasts.some(t => /^Keepwarm auto off: the TTL is now 5m/.test(t))).toBe(true)
  await $.classic.SessionStart({ source: 'clear' } as never)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /Keepwarm auto$/ })).toBeUndefined()
  await ui.unmount()
  expect(forks).toHaveLength(0)
})

test('/keepwarm auto: a refused ping is a hard stop, said again when you are back', async ($, on) => {
  const { clock, forks, toasts } = world(on, { forkDeny: 'blocked by another mod' })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  await AWAY(clock)
  await AWAY(clock)
  expect(forks).toHaveLength(1)
  const off = toasts.filter(t => /^Keepwarm auto off: the ping was refused/.test(t))
  expect(off).toHaveLength(1)
  await $.prompt.submit({ text: 'back', origin: { kind: 'composer' } } as never)
  expect(toasts.filter(t => /^Keepwarm auto off: the ping was refused/.test(t))).toHaveLength(2)
})

test('/keepwarm auto: starts only on the person\'s own command; anyone may stop it', async ($, on) => {
  const { clock, forks } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const byMod = (await $.command.run({ command: 'keepwarm-auto', args: '', origin: { kind: 'plugin', plugin: 'other' } } as never)) as { text: string }
  expect(byMod.text).toMatch(/only when you type the command yourself/)
  const byPhone = (await $.command.run({ command: 'keepwarm', args: 'auto', origin: { kind: 'bridge' } } as never)) as { text: string }
  expect(byPhone.text).toMatch(/^Keepwarm auto on/)
  const stop = (await $.command.run({ command: 'keepwarm', args: 'off', origin: { kind: 'scheduled-trigger' } } as never)) as { text: string }
  expect(stop.text).toMatch(/^Keepwarm auto off/)
  await AWAY(clock)
  expect(forks).toHaveLength(0)
})

test('commands: one taken name does not take the others with it', async ($, on) => {
  const { commands } = world(on, { registerDeny: 'tokens' })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(commands.map(c => c.name)).toEqual(['keepwarm', 'keepwarm-auto'])
})

const REPORT_BASE = {
  at: T0, ageMs: null, prompts: null, requests: 0, busy: { ms: 0, turns: 0 }, model: null, usd: null, isPlan: false, hit: null, saving: null,
  cold: { count: 0, written: 0 }, warmMiss: { count: 0, cause: null },
  context: { percent: null, tokens: null, autoCompactPct: null, promptsLeft: null },
  limits: [], memoryFiles: [], mcpServers: [], toolsByTool: [], largest: [], agents: [],
}

test('report: an auto run is named with its break', () => {
  const md = reportMarkdown({ ...REPORT_BASE, keepwarm: { pings: 3, readTokens: 300_000, auto: 2 * HOUR } } as never)
  expect(md).toMatch(/- Keepwarm auto \(breaks up to 2h\): 3 pings, 300\.0k tokens read/)
})

test('labels: a Bash first word with $, ; | & or a leading - anywhere in it gives just Bash', () => {
  expect(toolLabel('Bash', { command: '$HOME/bin/tool --x' })).toBe('Bash')
  expect(toolLabel('Bash', { command: 'x;/bin/ls' })).toBe('Bash')
  expect(toolLabel('Bash', { command: 'echo|/usr/bin/curl' })).toBe('Bash')
  expect(toolLabel('Bash', { command: '-x/foo' })).toBe('Bash')
  expect(toolLabel('Bash', { command: '/usr/bin/git status' })).toBe('Bash git')
  expect(toolLabel('Bash', { command: './scripts/run.sh --fast' })).toBe('Bash run.sh')
  expect(toolLabel('Bash', { command: '~/bin/deploy' })).toBe('Bash deploy')
})

const OTHER_KEEPWARM = { name: 'keepwarm', description: 'Keep warm', source: 'plugin', plugin: 'other-keep' }

test('another /keepwarm registered first: said once, at start', async ($, on) => {
  const { toasts, next, clock } = world(on)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(10_000)
  // A second start in the same module (a resume, say) does not say it again.
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(10_000)
  const notes = toasts.filter(t => t.startsWith('/keepwarm is also a command of'))
  expect(notes).toEqual(['/keepwarm is also a command of other-keep – which one answers depends on the load order. Cache Meter\'s own: /keepwarm-auto, and /keepwarm-auto off to stop it.'])
})

test('no other /keepwarm, or its own entry, or no screen: no word', async ($, on) => {
  const { toasts, next, clock } = world(on)
  next.commandList = [{ name: 'keepwarm', description: 'mine', source: 'plugin', plugin: 'cache-meter' }, { name: 'tokens', description: 'x', source: 'plugin', plugin: 'other' }]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await clock.advance(10_000)
  expect(toasts.some(t => t.startsWith('/keepwarm is also'))).toBe(false)
})

test('another /keepwarm without a screen: no toast', async ($, on) => {
  const { toasts, next, clock } = world(on)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await clock.advance(10_000)
  expect(toasts.some(t => t.startsWith('/keepwarm is also'))).toBe(false)
})

test('/keepwarm words it does not know go on to the other plugin; without one, the usage', async ($, on) => {
  const { next } = world(on)
  // Beneath the mod: the other plugin's own /keepwarm answering.
  on('command.run', ($, e) => ({ text: `other plugin: ${(e as { args: string }).args}` }) as never)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await run($, 'keepwarm', 'always')).text).toMatch(/^Usage: \/keepwarm/)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await run($, 'keepwarm', 'always')).text).toBe('other plugin: always')
  expect((await run($, 'keepwarm', 'status')).text).toBe('other plugin: status')
})

test('with another /keepwarm: its own words it answers itself, off reaches both, /keepwarm-auto off always stops it', async ($, on) => {
  const { next, clock, forks } = world(on)
  on('command.run', ($, e) => ({ text: `other plugin: ${(e as { args: string }).args}` }) as never)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const started = (await run($, 'keepwarm', '2h')).text ?? ''
  expect(started).toMatch(/^Keepwarm until/)
  expect(started).toMatch(/This is Cache Meter's keepwarm – other-keep has a \/keepwarm too\.\)$/)
  expect((await run($, 'keepwarm', 'auto')).text).toMatch(/^Keepwarm auto on/)
  const off = (await run($, 'keepwarm', 'off')).text ?? ''
  expect(off).toMatch(/^Keepwarm auto off \(0 pings/)
  expect(off).toMatch(/\nother plugin: off$/)
  await run($, 'keepwarm', 'auto')
  expect((await run($, 'keepwarm-auto', 'off')).text).toMatch(/^Keepwarm auto off/)
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(0)
})

test('with another /keepwarm: nobody answering beneath gives the usage, not a developer line', async ($, on) => {
  const { next } = world(on)
  // Claude Code's own line when no hook answers (measured with 2.1.296).
  on('command.run', () => ({ text: 'other-keep registered /keepwarm but no command.run hook answered it: add on("command.run", …) to the plugin.' }) as never)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await run($, 'keepwarm', 'always')).text).toMatch(/^Usage: \/keepwarm/)
})

test('with another /keepwarm: nothing at all beneath gives the usage', async ($, on) => {
  const { next } = world(on)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await run($, 'keepwarm', 'always')).text).toMatch(/^Usage: \/keepwarm/)
})

test('the other /keepwarm gone mid-session: the usage again; headless it still passes on', async ($, on) => {
  const { next } = world(on)
  on('command.run', ($, e) => ({ text: `other plugin: ${(e as { args: string }).args}` }) as never)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  expect((await run($, 'keepwarm', 'status')).text).toBe('other plugin: status')
  next.commandList = []
  expect((await run($, 'keepwarm', 'status')).text).toMatch(/^Usage: \/keepwarm/)
})

test('a command list that cannot be read: all three commands still registered, no word', async ($, on) => {
  const { commands, toasts, next } = world(on)
  next.commandListFails = true
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(commands.map(c => c.name)).toEqual(['tokens', 'keepwarm', 'keepwarm-auto'])
  expect(toasts.some(t => t.startsWith('/keepwarm is also'))).toBe(false)
})

test('its own entry with a marketplace suffix is still its own', async ($, on) => {
  const { toasts, next } = world(on)
  next.commandList = [{ name: 'keepwarm', description: 'mine', source: 'plugin', plugin: 'cache-meter@cache-meter' }]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(toasts.some(t => t.startsWith('/keepwarm is also'))).toBe(false)
})

test('labels: & and quotes in a Bash first word give just Bash; invisible characters are cleaned', () => {
  expect(toolLabel('Bash', { command: 'a&&/bin/rm -rf x' })).toBe('Bash')
  expect(toolLabel('Bash', { command: '"/usr/bin/x" y' })).toBe('Bash')
  expect(cleanLabel('evil\u202eplugin\u200b')).toBe('evil plugin ')
})

// Option keepwarm (off: no keepwarm commands, no pings, no tips; /config can switch it either way mid-session).
const OFF_TEXT = 'Keepwarm is switched off in /config (Cache Meter option "Keepwarm") – switch it on there to use it.'
const OWN = { plugin: 'cache-meter', tier: 'user' }
// A second mod that changes a /config row: $.config.set skips the caller's own hooks (types), so the
// change reaches Cache Meter's config.set hook as one from the menu would.
const SETTER = {
  name: 'setter',
  register(on: On) {
    // Each call names its row as fixed text.
    on('command.run', { command: 'set-keepwarm' }, async ($, e) => {
      const result = await $.config.set({ key: 'cache-meter.keepwarm', value: e.args })

      return { text: JSON.stringify(result) }
    })
    on('command.run', { command: 'set-other' }, async $ => {
      const result = await $.config.set({ key: 'other-keep.keepwarm', value: 'off' })

      return { text: JSON.stringify(result) }
    })
  },
}
// Sets the option keepwarm through the second mod, then lets the deferred apply run (config.set hook).
async function setKeepwarm($: Engine, clock: { advance: (ms: number) => Promise<unknown>; settle: () => Promise<unknown> }, value: string) {
  const answer = (await $.command.run({ command: 'set-keepwarm', args: value } as never)) as { text?: string }
  await clock.advance(1_000)
  await clock.settle()

  return answer
}

test('option keepwarm off: only /tokens registered, no word about another /keepwarm, which passes straight on', { options: { keepwarm: 'off' } }, async ($, on) => {
  const { commands, toasts, next } = world(on)
  on('command.run', ($, e) => ({ text: `other plugin: ${(e as { args: string }).args}` }) as never)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect(commands.map(c => c.name)).toEqual(['tokens'])
  expect(toasts.some(t => t.startsWith('/keepwarm is also'))).toBe(false)
  expect((await run($, 'keepwarm', '2h')).text).toBe('other plugin: 2h')
  expect((await run($, 'keepwarm-auto', '')).text).toBe(OFF_TEXT)
})

test('option keepwarm off: typed in full it says how to switch it on, and nothing pings', { options: { keepwarm: 'off' } }, async ($, on) => {
  const { forks, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  expect((await run($, 'keepwarm', '2h')).text).toBe(OFF_TEXT)
  expect((await run($, 'keepwarm', 'auto')).text).toBe(OFF_TEXT)
  expect((await run($, 'keepwarm-auto', '2h')).text).toBe(OFF_TEXT)
  await clock.advance(120 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(0)
})

test('option keepwarm off: band, pane and cold toast suggest no /keepwarm', { options: { keepwarm: 'off' } }, async ($, on) => {
  const { clock, toasts, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(52 * 60_000)
  const bandUi = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await bandUi.find({ type: 'Button', key: 'keepwarm-band' })).toBeUndefined()
  await bandUi.unmount()
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Button', key: 'keepwarm-start' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'Off in /config (option Keepwarm).' })).toBeDefined()
  await ui.unmount()
  // A pause past the TTL: the cold toast says what happened, without a /keepwarm tip.
  await clock.advance(30 * 60_000)
  next.write = 90_000
  next.read = 0
  await step($)
  expect(toasts.some(t => t.startsWith('Cache was cold'))).toBe(true)
  expect(toasts.some(t => t.includes('/keepwarm'))).toBe(false)
})

test('option keepwarm off: the expiry notice gives no /keepwarm tip', { options: { keepwarm: 'off', expiryNotice: 'on' } }, async ($, on) => {
  const { clock, notifies } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(51 * 60_000)
  expect(notifies).toHaveLength(1)
  expect(notifies[0]).toMatch(/^Prompt cache expires in \d+m – the next prompt would re-write 100\.5k tokens\.$/)
})

test('option keepwarm switched on in /config: both commands registered at once, the other /keepwarm named', { options: { keepwarm: 'off' }, plugins: [SETTER] }, async ($, on) => {
  const { commands, toasts, next, clock } = world(on)
  next.commandList = [OTHER_KEEPWARM]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  expect((await setKeepwarm($, clock, 'on')).text).toBe('{"value":"on"}')
  expect(commands.map(c => c.name)).toEqual(['tokens', 'keepwarm', 'keepwarm-auto'])
  expect(toasts.some(t => t.startsWith('/keepwarm is also a command of other-keep'))).toBe(true)
  expect((await run($, 'keepwarm-auto', '')).text).toMatch(/^Keepwarm auto on/)
})

test('option keepwarm switched off in /config: a running auto stops, its commands hide, another plugin\'s stays', { plugins: [SETTER] }, async ($, on) => {
  const { toasts, forks, clock } = world(on)
  on('command.describe', ($, e) => {
    const d = e as { description: string; argumentHint?: string; isHidden: boolean }
    return { description: d.description, argumentHint: d.argumentHint, isHidden: d.isHidden } as never
  })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  const describe = (command: string, plugin: string) =>
    $.command.describe({ command, description: 'x', isHidden: false, immediate: false, provider: { ...OWN, plugin } } as never)
  expect((await describe('keepwarm', 'cache-meter')).isHidden).toBe(false)
  expect((await run($, 'keepwarm', 'auto')).text).toMatch(/^Keepwarm auto on/)
  await setKeepwarm($, clock, 'off')
  expect(toasts.some(t => t.startsWith('Keepwarm auto off'))).toBe(true)
  expect((await describe('keepwarm', 'cache-meter')).isHidden).toBe(true)
  expect((await describe('keepwarm-auto', 'cache-meter@cache-meter')).isHidden).toBe(true)
  expect((await describe('keepwarm', 'other-keep')).isHidden).toBe(false)
  expect((await describe('tokens', 'cache-meter')).isHidden).toBe(false)
  expect((await run($, 'keepwarm', '2h')).text).toBe(OFF_TEXT)
  await clock.advance(120 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(0)
})

test('option keepwarm: another plugin\'s row of the same name, or a refused change, changes nothing', { plugins: [SETTER] }, async ($, on) => {
  const { forks, clock, next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', 'auto')
  // A row named keepwarm that belongs to another plugin.
  await $.command.run({ command: 'set-other', args: '' } as never)
  await clock.advance(1_000)
  next.configDeny = 'locked'
  expect((await setKeepwarm($, clock, 'off')).text).toBe('{"deny":"locked"}')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks.length).toBeGreaterThan(0)
})

test('option keepwarm: switching it on refused – the commands stay unregistered', { options: { keepwarm: 'off' }, plugins: [SETTER] }, async ($, on) => {
  const { commands, next, clock } = world(on)
  next.configDeny = 'locked'
  next.keepwarmRow = 'off'
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  expect((await setKeepwarm($, clock, 'on')).text).toBe('{"deny":"locked"}')
  expect(commands.map(c => c.name)).toEqual(['tokens'])
  expect((await run($, 'keepwarm-auto', '')).text).toBe(OFF_TEXT)
})

// The band's Keep warm button: only in the last stretch of a warm cache, keepwarm off, nothing in the way.
test('band: Keep warm shows in the last stretch and starts the same 2h run as the pane', async ($, on) => {
  const { clock, toasts } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // Early in the window: no button.
  await clock.advance(20 * 60_000)
  let ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Button', key: 'keepwarm-band' })).toBeUndefined()
  await ui.unmount()
  // About 8 minutes left: the button, beside Compact, with no hotkey.
  await clock.advance(32 * 60_000)
  ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  const button = await ui.find({ type: 'Button', key: 'keepwarm-band' })
  expect(button?.props).toMatchObject({ label: 'Keep warm' })
  expect(button?.props.hotkey).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: 'compact' })).toBeDefined()
  await ui.press({ key: 'keepwarm-band' })
  expect(toasts.some(t => /^Keepwarm on until \d\d:\d\d · pings at ≤ 10 min left$/.test(t))).toBe(true)
  // Running now: the band marks it, and the button is gone.
  expect(await ui.find({ type: 'Button', key: 'keepwarm-band' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: / ↻/ })).toBeDefined()
  await ui.unmount()
})

test('band: no Keep warm mid-answer, with the pane open, or in a narrow row', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await clock.advance(52 * 60_000)
  const has = async (columns: number, isWorking = false) => {
    const ui = await $.ui.mount({ surface: 'terminal', ...band(columns, isWorking) })
    const found = (await ui.find({ type: 'Button', key: 'keepwarm-band' })) !== undefined
    await ui.unmount()
    return found
  }
  expect(await has(160)).toBe(true)
  expect(await has(160, true)).toBe(false)
  // Narrow: it goes first, Compact and the bar stay.
  expect(await has(70)).toBe(false)
  const narrow = await $.ui.mount({ surface: 'terminal', ...band(70) })
  expect(await narrow.find({ type: 'Button', key: 'compact' })).toBeDefined()
  expect(await narrow.find({ type: 'Text', text: /■/ })).toBeDefined()
  await narrow.unmount()
  await run($, 'tokens', '')
  expect(await has(160)).toBe(false)
})

test('band: no Keep warm at a 5m TTL', { options: { cacheTtl: '5m' } }, async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  // 30 s left: the last stretch (pings are due at ≤ 1/6 of the TTL), where the button would show at 1h.
  await clock.advance(4 * 60_000 + 30_000)
  const ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Text', text: /^●/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', key: 'keepwarm-band' })).toBeUndefined()
  await ui.unmount()
})

test('band: no Keep warm without a screen', async ($, on) => {
  const { clock } = world(on)
  await $.session.start({ surface: null, isInteractive: false, cwd: '/work' })
  await step($)
  await clock.advance(52 * 60_000)
  const ui = await $.ui.mount({ surface: 'terminal', ...band(160) })
  expect(await ui.find({ type: 'Button', key: 'keepwarm-band' })).toBeUndefined()
  await ui.unmount()
})

test('clockLabel: seconds while short, minutes and seconds, then hours and minutes', () => {
  expect(clockLabel(0)).toBe('0s')
  expect(clockLabel(-5_000)).toBe('0s')
  expect(clockLabel(37_400)).toBe('37s')
  expect(clockLabel(59_600)).toBe('1m 0s')
  expect(clockLabel(184_000)).toBe('3m 4s')
  expect(clockLabel(HOUR + 5 * 60_000 + 20_000)).toBe('1h 05m')
})

test('agent time: main turns summed (an interrupted one too), a subagent left out; overview, health, report', async ($, on) => {
  const { next, clock } = world(on)
  // A fresh session: no prompt in the transcript yet, so the time covers the whole session.
  next.turns = 0
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // Before the first answer: no line in the overview, and Health says when counting starts.
  let ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /agent time/ })).toBeUndefined()
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: ' · counted from the next answer' })).toBeDefined()
  await ui.unmount()

  await step($)
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 120_000, isAborted: false, usage: TURN_USAGE } as never)
  // Interrupted: no line under the answer, but the time passed all the same.
  await $.turn.complete({ turnId: 't2', answer: '', durationMs: 64_000, isAborted: true, usage: null } as never)
  // A subagent's turn runs inside a main one: not counted again.
  await $.turn.complete({ turnId: 't3', answer: 'report', durationMs: 999_000, isAborted: false, usage: TURN_USAGE, agentId: 'agent-1' } as never)
  await clock.advance(10 * 60_000)
  next.turns = 4
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 4 }, changed: ['context', 'cost'] })

  ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  const has = async (text: string | RegExp) => expect([String(text), (await ui.find({ type: 'Text', text })) !== undefined]).toEqual([String(text), true])
  // Overview: four prompts ($.session.turns()), 3m 4s over two main turns, $4 over four prompts.
  await ui.press({ key: 'tab-overview' })
  await has('4 prompts · agent time ')
  await has('3m 4s')
  await has(' · ⌀ $1.00 and 1m 32s per prompt')
  await ui.press({ key: 'tab-health' })
  // Ten minutes into the session, 184 s of them working.
  await has(' · ⌀ 1m 32s/prompt · 31% of the session')
  await ui.unmount()

  await run($, 'tokens', 'report')
  expect(next.copied[0] ?? '').toContain('- Agent time: 3m 4s · ⌀ 1m 32s/prompt')
})

test('agent time after a relaunch or /resume: counted from then on, and the pane says since when', async ($, on) => {
  const { next } = world(on)
  // The transcript already holds prompts when Cache Meter starts counting.
  next.turns = 3
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 45_000, isAborted: false, usage: TURN_USAGE } as never)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  expect(await ui.find({ type: 'Text', text: /^agent time 45s since \d\d:\d\d · ⌀ 45s per prompt$/ })).toBeDefined()
  await ui.press({ key: 'tab-health' })
  // No share of the session: the time before the relaunch is not known.
  expect(await ui.find({ type: 'Text', text: /^Agent time 45s since \d\d:\d\d · ⌀ 45s\/prompt$/ })).toBeDefined()
  await ui.unmount()
})

test('barCells: exact width, eighths of a cell, a sliver for any value above zero', () => {
  expect(barCells(10, 10, 4)).toBe('████')
  expect(barCells(5, 10, 4)).toBe('██  ')
  // 1/16 of 4 cells is two eighths.
  expect(barCells(10, 160, 4)).toBe('▎   ')
  // Tiny but not zero: a sliver, not a full cell; zero: nothing.
  expect(barCells(1, 1_000_000, 4)).toBe('▏   ')
  expect(barCells(0, 10, 4)).toBe('    ')
  expect(barCells(20, 10, 3)).toBe('███')
  expect(barCells(5, 0, 3)).toBe('   ')
  expect(barCells(5, 10, 0)).toBe('')
})

test('foldSmall: empty items dropped, two or more under 1 % folded into Other', () => {
  const items = [
    { name: 'Messages', tokens: 50_000 },
    { name: 'Skills', tokens: 20_000 },
    { name: 'System tools', tokens: 300 },
    { name: 'Custom agents', tokens: 500 },
    { name: 'Empty', tokens: 0 },
  ]
  expect(foldSmall(items, 100_000)).toEqual([
    { name: 'Messages', tokens: 50_000 },
    { name: 'Skills', tokens: 20_000 },
    { name: 'Other', tokens: 800 },
  ])
  // A single small one keeps its own name.
  expect(foldSmall(items.slice(0, 3), 100_000).map(i => i.name)).toEqual(['Messages', 'Skills', 'System tools'])
  // No base yet: nothing folded, only the empty one dropped.
  expect(foldSmall(items, 0)).toHaveLength(4)
})

test('context tab rows cannot wrap: name, bar and figures keep their width, only a note gives way', async ($, on) => {
  const { next } = world(on)
  next.tools = [
    { name: 'mcp__claude-artifacts__publish', serverName: 'claude-artifacts', tokens: 8_600, isLoaded: true },
    { name: 'mcp__claude-artifacts__read', serverName: 'claude-artifacts', tokens: 100, isLoaded: true },
  ]
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], changed: ['context'] })
  // As narrow as a docked pane on a tablet.
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 52 } })
  await ui.press({ key: 'tab-context' })
  expect((await ui.find({ key: 'mcp-claude-artifacts-figures' }))?.props.flexShrink).toBe(0)
  // The server's tools and calls on their own line beneath its row.
  expect(await ui.find({ type: 'Text', text: /^ {2}2 tools · 0 calls$/ })).toBeDefined()
  await ui.unmount()
})

// A session with something in every card: plan limit with a forecast, cold re-writes (pause, resume),
// a model switch, a warm miss, a subagent, a long path, an MCP result that floods the context.
async function richSession($: Engine, on: On) {
  const w = world(on)
  const { next, clock } = w
  next.turns = 0
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await step($)
  // A warm miss: a minute after the last request, warm by the clock, it wrote more than it read.
  await clock.advance(60_000)
  next.read = 0
  next.write = 50_000
  await step($)
  next.read = 93_000
  next.write = 6_000
  next.toolText = 'x'.repeat(12_000)
  await toolCall($, { tool: 'Read', file_path: '/Users/u/Dateien/ai-webdev/new-website-floriangrimmer/src/components/hooks/register.tsx' })
  next.toolText = 'y'.repeat(100_000)
  await toolCall($, { tool: 'mcp__MCP_DOCKER__playwright__browser_snapshot' })
  next.toolText = 'z'.repeat(9_000)
  await toolCall($, { tool: 'Bash', command: 'git status' })
  next.toolText = null
  await step($, 'agent-1')
  // Two hours away: a cold re-write.
  await clock.advance(2 * HOUR)
  next.write = 120_000
  await step($)
  next.write = 6_000
  await $.classic.PostModelSwitch({ hook_event_name: 'PostModelSwitch', from_model: 'a', to_model: 'b', requested_model: null, source: 'command', context_tokens: 100_000, prompt_cache_warm: true, cache_ttl: '1h', estimated_cache_write_usd: 0.4, pricing: 'catalog' } as never)
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 4_800, prompt_cache_likely_expired: true, context_tokens: 150_000 } as never)
  next.write = 150_000
  await step($)
  next.write = 6_000
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 184_000, isAborted: false, usage: TURN_USAGE } as never)
  next.turns = 4
  // Plan-limit readings an hour apart: the pace, so the forecast is drawn.
  const limits = (pct: number) => ({ context: { tokens: 300_000, window: 1_000_000, percent: 30 }, rateLimits: [{ kind: 'seven_day', percentUsed: pct, resetsAt: '2026-10-17T18:00:00Z' }], cost: { usd: 9.5 }, changed: ['context', 'rateLimits', 'cost'] })
  await $.session.measure(limits(20) as never)
  await clock.advance(HOUR)
  await $.session.measure(limits(45) as never)
  // One more request: the cache is warm again, so the cache card shows what expiry would cost.
  await step($)

  return w
}

// Every line that cuts instead of wrapping must fit the card (fullIn = bodyColumns − 4), at the widths of a
// pane docked beside the chat on a tablet: nothing a reader needs is lost behind "…".
// The text a drawn element shows: its string children, and its child elements' in document order.
function textOf(el: unknown): string {
  if (typeof el === 'string') return el
  const children = (el as { children?: unknown[] } | undefined)?.children ?? []

  return children.map(textOf).join('')
}

// The texts a pane draws that would be cut: every Text that truncates and is wider than its card
// (a single column: below 110 columns, register's tier 'wide').
async function cutLines($: Engine, widths: readonly number[], tabs: readonly string[]): Promise<string[]> {
  const cut: string[] = []
  for (const cols of widths) {
    for (const tab of tabs) {
      const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: cols } })
      await ui.press({ key: `tab-${tab}` })
      for (const t of await ui.findAll({ type: 'Text' })) {
        if (t.props.wrap === 'wrap') continue
        if ([...t.text].length > cols - 4) cut.push(`${cols} ${tab}: ${t.text}`)
      }
      await ui.unmount()
    }
  }

  return cut
}

test('narrow pane: no plan limits, API errors and unusual stops – nothing cut either', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  next.stop = 'max_tokens'
  await step($)
  next.stop = 'refusal'
  await step($)
  next.stop = 'end_turn'
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error: 'overloaded' } as never)
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error: 'rate_limit' } as never)
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 1 }, changed: ['context', 'cost'] })
  const cut = await cutLines($, [55, 48], ['overview', 'health'])
  expect(cut).toEqual([])
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 48 } })
  // The pane keeps the tab last chosen (Health above): back to the Overview.
  await ui.press({ key: 'tab-overview' })
  expect(await ui.find({ type: 'Text', text: '(no subscription, or no answer yet)' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'see 3: Health' })).toBeDefined()
  await ui.unmount()
})

test('narrow pane: no line in Overview, Context or Health is cut', { timeoutMs: 20_000 }, async ($, on) => {
  await richSession($, on)
  const cut = await cutLines($, [55, 48], ['overview', 'context', 'health'])
  expect(cut).toEqual([])
  // From 110 columns the Overview splits into two columns, each as narrow as a docked pane; the request
  // chart and the footer stay full width, so one limit for every line does not fit there. The line that
  // was cut on 0.13.0 – the cache card's, in the 50-column left column – is checked by itself.
  const wide = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 110 } })
  await wide.press({ key: 'tab-overview' })
  const expiry = await wide.find({ type: 'Text', text: /^expiry costs a re-write of ≈ / })
  expect([...String(expiry?.text)].length).toBeLessThanOrEqual(Math.floor((110 - 1) / 2) - 4)
  expect(await wide.find({ type: 'Text', text: /^┃ keepwarm pings here$/ })).toBeDefined()
  // The session card's rows, in the 51-column right column.
  const rightIn = 110 - 1 - Math.floor((110 - 1) / 2) - 4
  const session = (await wide.findAll({ type: 'Text' })).filter(
    t => t.props.wrap === 'truncate-end' && /^(read |\d+ requests|\d+ prompts? · agent time|subagents |Cold |7 days| {11}\d\d:\d\d)/.test(t.text),
  )
  expect(session.length).toBeGreaterThan(5)
  expect(session.filter(t => [...t.text].length > rightIn).map(t => t.text)).toEqual([])
  await wide.unmount()
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 48 } })
  // Every card the test means to reach is drawn.
  await ui.press({ key: 'tab-overview' })
  expect(await ui.find({ type: 'Text', text: /^full ≈ \d\d:\d\d at this pace$/ })).toBeDefined()
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: /^Warm miss {2}1× re-written while warm/ })).toBeDefined()
  await ui.press({ key: 'tab-context' })
  // A fitted label fits its name column – half the card in a narrow pane, wide enough for the tool word.
  // The name is the text of the row's first child (its name box), read from the drawn descriptions.
  const nameOf = async (i: number) => textOf((await ui.find({ key: `large-${i}` }))?.children[0])
  expect(await nameOf(1)).toBe('Read …/register.tsx')
  const nameW = Math.floor((48 - 4) / 2)
  for (const i of [0, 1, 2]) {
    const name = await nameOf(i)
    expect([i, name !== '' && [...name].length <= nameW]).toEqual([i, true])
  }
  // The MCP result (25k tokens, over 2 % of the 1M window) floods the context: by its own name, in the
  // warning colour, with a "!" – on that row alone; the Read row (3k) keeps the accent colour.
  expect(await ui.find({ type: 'Text', text: /^browser_snapshot$/ })).toBeDefined()
  const marks = await ui.findAll({ type: 'Text', text: /^ !$/ })
  expect(marks.map(m => [m.props.color, m.props.bold])).toEqual([['warning', true]])
  const readBar = (await ui.find({ key: 'large-1-figures' }))?.children[0] as { props?: { color?: string } } | undefined
  expect(readBar?.props?.color).toBe('suggestion')
  await ui.unmount()
})

// The states the first session does not reach: budget on, notice on, server-side tools, a subagent's
// error, history counted since a relaunch, more than three cold re-writes, one after a model switch.
test('narrow pane: budget, notice, server tools, errors, relaunch, many colds – nothing cut', { timeoutMs: 20_000, options: { sessionBudget: 2, expiryNotice: 'on' } }, async ($, on) => {
  const { next, clock } = world(on)
  next.turns = 3
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  // A resume Claude Code gives no verdict on: the Health tab says so in a sentence that wraps.
  await $.classic.SessionStart({ source: 'resume', seconds_since_last_response: 60, context_tokens: 100_000 })
  // 15k tokens: over the 10k floor, under 2 % of the 1M window – no flood, no mark.
  next.toolText = 'w'.repeat(60_000)
  await toolCall($, { tool: 'Read', file_path: '/work/big.log' })
  next.toolText = null
  next.server = [
    { id: 's1', name: 'advisor', input: {}, startedAt: T0, endedAt: T0 + 59_000 },
    { id: 's2', name: 'web_search', input: {}, startedAt: T0, endedAt: T0 + 3_000 },
  ]
  await step($)
  next.server = []
  await $.classic.StopFailure({ hook_event_name: 'StopFailure', error: 'rate_limit', agent_id: 'agent-1' } as never)
  for (let i = 0; i < 4; i++) {
    await clock.advance(2 * HOUR)
    next.write = 100_000 + i * 10_000
    await step($)
  }
  await stepWith($, 'claude-other')
  next.write = 6_000
  await $.turn.complete({ turnId: 't1', answer: 'ok', durationMs: 95_000, isAborted: false, usage: TURN_USAGE } as never)
  await $.session.measure({ context: { tokens: 300_000, window: 1_000_000, percent: 30 }, rateLimits: [], cost: { usd: 1.7 }, changed: ['context', 'cost'] })
  const cut = await cutLines($, [55, 48], ['overview', 'health'])
  expect(cut).toEqual([])
  // 55 columns: the server-side calls fit on one line, joined by commas.
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE, props: { ...PANE.props, bodyColumns: 55 } })
  await ui.press({ key: 'tab-health' })
  expect(await ui.find({ type: 'Text', text: /^last \d\d:\d\d: $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /advisor 59s, web_search 3s/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\d+% of \$2\.00$/ })).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /^Resumed \d\d:\d\d – Claude Code gave no verdict/ }))?.props.wrap).toBe('wrap')
  await ui.press({ key: 'tab-context' })
  expect(await ui.find({ type: 'Text', text: /^Read ~?\/?work\/big\.log$|^Read \/work\/big\.log$/ })).toBeDefined()
  expect(await ui.findAll({ type: 'Text', text: /^ !$/ })).toHaveLength(0)
  await ui.press({ key: 'tab-overview' })
  expect(await ui.find({ type: 'Text', text: /showing the last 3/ })).toBeDefined()
  await ui.unmount()
})

test('tool labels: a long path keeps the tool word; MCP tools by their own name', () => {
  const deep = `/Users/u/${'very-long-folder-name/'.repeat(5)}src/register.tsx`
  const label = toolLabel('Read', { file_path: deep })
  expect(label.startsWith('Read …/')).toBe(true)
  expect(label.endsWith('/src/register.tsx')).toBe(true)
  expect([...label].length).toBeLessThanOrEqual(80)
  expect(shortTool('mcp__MCP_DOCKER__playwright__browser_snapshot')).toBe('browser_snapshot')
  expect(shortTool('Read')).toBe('Read')
  expect(shortTool('mcp__')).toBe('mcp__')
})

test('fitLabel: the file name always, a parent folder when there is room', () => {
  expect(fitLabel('Read ~/a.ts', 20)).toBe('Read ~/a.ts')
  expect(fitLabel('Read ~/Dateien/ai-webdev/site/src/hooks/register.tsx', 25)).toBe('Read …/hooks/register.tsx')
  expect(fitLabel('Read ~/Dateien/ai-webdev/site/src/hooks/register.tsx', 19)).toBe('Read …/register.tsx')
  // No room for the tool word: the file name wins.
  expect(fitLabel('Read ~/Dateien/ai-webdev/site/src/hooks/register.tsx', 15)).toBe('…/register.tsx')
  // A label stored without its tool word (an older version cut its start).
  expect(fitLabel('…/ai-webdev/new-website/src/register.tsx', 20)).toBe('…/src/register.tsx')
  // A masked part stops the climb: nothing is guessed behind "…".
  expect(fitLabel('Read ~/x/…/keys/notes.md', 23)).toBe('Read …/keys/notes.md')
  // No path: as it is, the renderer cuts it.
  expect(fitLabel('Bash git', 4)).toBe('Bash git')
  expect(fitLabel('browser_snapshot', 10)).toBe('browser_snapshot')
})

test('packParts: whole parts per line, a part split at its spaces only when wider than a line', () => {
  const text = (lines: { text: string }[][]) => lines.map(l => l.map(p => p.text).join(' · '))
  expect(text(packParts(['a', 'bb', 'ccc'], 20))).toEqual(['a · bb · ccc'])
  expect(text(packParts(['$9.50 API value', '$3.17/h', '$2.38/prompt'], 26))).toEqual(['$9.50 API value · $3.17/h', '$2.38/prompt'])
  expect(text(packParts(['off', 'option expiryNotice sends a notification before the cache expires'], 30))).toEqual([
    'off',
    'option expiryNotice sends a',
    'notification before the cache',
    'expires',
  ])
  // Empty parts are skipped, and the part index is kept for the styles.
  expect(packParts(['x', '', 'y'], 10)).toEqual([[{ part: 0, text: 'x' }, { part: 2, text: 'y' }]])
})

test('report: MCP tools by their own name in both result lines', () => {
  const md = reportMarkdown({
    ...REPORT_BASE,
    toolsByTool: [{ tool: 'mcp__MCP_DOCKER__playwright__browser_snapshot', count: 2, tokens: 25_000 }],
    largest: [{ label: 'browser_snapshot', tokens: 25_000 }],
    keepwarm: { pings: 0, readTokens: 0 },
  } as never)
  expect(md).toContain('- Tool results (≈ tokens, characters ÷ 4): browser_snapshot 25.0k in 2')
  expect(md).not.toContain('mcp__')
})

test('fitParts: the last parts go first, the first always stays', () => {
  expect(fitParts(['12:00', '100.0k in', '93% hit', 'first write', '6.0k written', 'out 500'], 41)).toBe('12:00 · 100.0k in · 93% hit · first write')
  expect(fitParts(['12:00', '100.0k in'], 3)).toBe('12:00')
  expect(fitParts(['a', '', 'b'], 10)).toBe('a · b')
})

test('/keepwarm stops when a ping reads under half the context', async ($, on) => {
  const { clock, forks, toasts } = world(on, { forkRead: 40_000, forkWrite: 0 })
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await run($, 'keepwarm', '')
  await clock.advance(51 * 60_000)
  await clock.settle()
  expect(forks).toHaveLength(1)
  expect(toasts.some(t => t.includes('the ping missed the cache (40.0k read'))).toBe(true)
  await clock.advance(60 * 60_000)
  expect(forks).toHaveLength(1)
})

test('warm miss: a warm request that adds tokens but reads more than it writes is no miss', async ($, on) => {
  const { next, clock } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  next.write = 15_000
  await clock.advance(2 * 60_000)
  await step($)
  expect(await healthText($, /re-written while warm/)).toBeUndefined()
})

test('cache saving: uncached input counts at the full price', () => {
  expect(cacheSaving({ input: 100_000, read: 0, write: 0, output: 0 }, 0.1, 2)).toBe(0)
  expect(cacheSaving({ input: 50_000, read: 50_000, write: 0, output: 0 }, 0.1, 2)).toBe(45)
})

test('subagent tokens stay out of the main conversation\'s totals', async ($, on) => {
  world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($, 'agent-1')
  await step($)
  const ui = await $.ui.mount({ surface: 'terminal', ...PANE })
  await ui.press({ key: 'tab-overview' })
  expect(await ui.find({ type: 'Text', text: /^read 93\.0k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^read 186\.0k$/ })).toBeUndefined()
  await ui.unmount()
})

// The columns a drawn row takes: its texts, and a Button as "[ label ]".
function drawnWidth(el: unknown): number {
  if (typeof el === 'string') return [...el].length
  const e = el as { type?: string; props?: { label?: string }; children?: unknown[] } | undefined
  if (e?.type === 'Button' && typeof e.props?.label === 'string') return `[ ${e.props.label} ]`.length

  return (e?.children ?? []).reduce<number>((a, c) => a + drawnWidth(c), 0)
}

test('band: the row never takes more columns than the band has', async ($, on) => {
  const { next } = world(on)
  next.usd = 2.5
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  await $.session.measure({ context: { tokens: 100_000, window: 1_000_000, percent: 10 }, rateLimits: [], cost: { usd: 2.5 }, changed: ['context', 'cost'] })
  const wide: number[] = []
  for (let cols = 50; cols <= 140; cols += 5) {
    const ui = await $.ui.mount({ surface: 'terminal', ...band(cols) })
    const tree = (await ui.drawn()) as { children?: unknown[] }
    const width = drawnWidth(tree.children?.[0])
    if (width > cols) wide.push(cols)
    await ui.unmount()
  }
  expect(wide).toEqual([])
})

test('privacy: every credential prefix masks a path part and is never a label', () => {
  const prefixes = ['ghp_', 'gho_', 'ghu_', 'ghr_', 'ghs_', 'gha_', 'github_pat_', 'sk-', 'sk_', 'rk_live_', 'rk_test_', 'xoxa-', 'xoxb-', 'xoxp-', 'xoxr-', 'xoxs-', 'xapp-', 'AKIA', 'ASIA', 'AIza', 'ya29.', 'glpat-', 'glrt-', 'glptt-', 'hf_', 'npm_', 'pypi-', 'dop_v1_', 'shpat_', 'tskey-', 'dckr_pat_', 'lin_api_', 'hvs.', 'AGE-SECRET-KEY-']
  for (const p of prefixes) {
    expect([p, isSecretLikePart(`${p}x1`)]).toEqual([p, true])
    expect([p, toolLabel('Read', { file_path: `/srv/${p}x1.txt` })]).toEqual([p, 'Read /srv/…'])
  }
})

test('warm miss: when the context estimate fails, the cause is "not checked", not a list it never ruled out', () => {
  const none = { change: null, effortOnly: null, tools: null, idleMs: null, ttlMs: HOUR }
  expect(breakCause({ ...none, isToolsUnknown: true })).toMatch(/^cause not checked: the context estimate failed/)
  expect(breakCause({ ...none, isToolsUnknown: true, change: 'model a → b' })).toBe('model a → b – each splits the cache')
})

test('the Compact button starts the tool-result tally over, as a typed /compact does', async ($, on) => {
  const { next } = world(on)
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work' })
  await step($)
  next.toolText = 'x'.repeat(8_000)
  await toolCall($, { tool: 'Read', file_path: '/work/a.ts' })
  next.toolText = null
  expect(await contextText($, /^since the start$/)).toBeDefined()
  const bar = await $.ui.mount({ surface: 'terminal', ...band(160) })
  await bar.press({ key: 'compact' })
  await bar.unmount()
  expect(await contextText($, /^no tool results yet$/)).toBeDefined()
  expect(await contextText($, /^since the compact at \d\d:\d\d$/)).toBeDefined()
})
