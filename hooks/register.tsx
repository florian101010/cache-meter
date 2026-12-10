// cache-meter: what the prompt cache and the token budget are doing, at a glance.
//
// Band above the prompt:  ● cache 42m ■■■■■■■■■■ 93% hit · ☀ context 9% (auto-compact 97%) [Compact]
// Pane /tokens:           every main-thread request as a column (its share not read from the cache),
//                         session sums, subagents, rate limits, cost, keepwarm; Context and Health tabs.
// /keepwarm [2h|auto|off]: pings the cache through $.model.fork shortly before it lapses; auto = every
//                         break of the session (also /keepwarm-auto).
//
// Single source of truth for every API fact below: the official Claude Code mods documentation and
// its pages (links in CONTRIBUTING.md) and the type declaration of the running build
// (.claude-plugin/types/claude-code/index.d.ts) — not memory. Sections cited as "interface § …",
// "prompt-caching § …" etc. are pages of that documentation.
//
// Sources: turn.step (each request's four token counts), session.measure (context, limits, cost),
// $.session.usage summary (auto-compact point, estimated locally), classic.SessionStart (resume:
// time since the last response; /clear, /resume, /branch reset $.state), classic.PostModelSwitch
// (the engine's own cache_ttl and re-cache estimate).

import { atom } from 'claude-code'
import type { Atom, EngineInterface, Register, ThemeKey } from 'claude-code'

import type { AgentUse, CacheInfo, ColdWrite, ContextMap, Health, KeepWarm, Measure, ServerToolCall, Step, ToolResults, Totals, TtlConfig, Usage4 } from './state'
import {
  COLD_MIN,
  autoCompactOf,
  budgetLevel,
  columnDetail,
  costLabel,
  hitColor,
  hitTier,
  isPlan,
  limitName,
  mcpNote,
  plural,
  resetLabel,
  usageParts,
  columns as widthOf,
  packParts,
  shortTool,
  barCells,
  clockLabel,
  FIVE_MIN,
  HOUR,
  MAX_PINGS,
  PING_HIT_SHARE,
  PING_SHARE,
  PING_WRITE_SHARE,
  ZERO,
  add,
  addToolResult,
  cleanLabel,
  compactForecast,
  estimateTokens,
  homePath,
  reportMarkdown,
  toolLabel,
  agentLabel,
  breakCause,
  effortKeepsCache,
  expiryText,
  requestChange,
  toolDiff,
  isUnexpectedWrite,
  limitForecast,
  nextLimitStarts,
  serverCalls,
  switchNote,
  turnLine,
  cacheStatus,
  duration,
  fitLabel,
  fitParts,
  foldSmall,
  forecast,
  hhmm,
  hitPct,
  litCells,
  meterCells,
  meterRuns,
  markAt,
  columnCells,
  cacheSaving,
  readMultiplier,
  writeMultiplier,
  FILL,
  HEALTH,
  parseKeepWarm,
  parseKeepCommand,
  durationLabel,
  rasterCells,
  remainingLabel,
  resolveTtl,
  right,
  short,
  sparkline,
  tall,
  contextMapOf,
  isNormalStop,
  bump,
  tally,
  stopLabel,
  errorLabel,
  cafeState,
  isWarnedWindow,
  dockTip,
  DOCK_COLUMNS,
  compactNote,
  LIMIT_NOTE_PCT,
  hogNote,
  isContextHog,
  shareOfRequest,
  progress,
  shineCells,
  tween,
} from './lib'
import type { BreakdownLike, Mark } from './lib'

const PANE = 'cache-meter'
const TICK_MS = 15_000
// From this context fill a cold cache is worth a hint to compact before the next prompt re-writes it all.
const COMPACT_HINT_PCT = 50
const STEPS_KEPT = 80
// A Context-tab row after its name: ' ' + bar + ' ' + tokens (6) + share (5).
const ROW_FIGURES = 13

// Each $.state key as a literal reference of its own: $.state.get and $.state.set take only such a
// reference (claude plugin validate), and the two switches below name one per atom.
const CACHE_REF = { plugin: 'cache-meter', key: 'cache' } as const
const STEPS_REF = { plugin: 'cache-meter', key: 'steps' } as const
const TOTALS_REF = { plugin: 'cache-meter', key: 'totals' } as const
const MEASURE_REF = { plugin: 'cache-meter', key: 'measure' } as const
const TTL_REF = { plugin: 'cache-meter', key: 'reportedTtl' } as const
const KEEP_REF = { plugin: 'cache-meter', key: 'keepWarm' } as const
const COLD_REF = { plugin: 'cache-meter', key: 'coldWrites' } as const
const AGENTS_REF = { plugin: 'cache-meter', key: 'agents' } as const
const TOOL_RESULTS_REF = { plugin: 'cache-meter', key: 'toolResults' } as const
const CONTEXT_MAP_REF = { plugin: 'cache-meter', key: 'contextMap' } as const
const HEALTH_REF = { plugin: 'cache-meter', key: 'health' } as const
const TTL_CONFIG_REF = { plugin: 'cache-meter', key: 'ttlConfig' } as const
const cacheA = atom(CACHE_REF, null)
const stepsA = atom(STEPS_REF, [])
const totalsA = atom(TOTALS_REF, {
  main: ZERO,
  sub: ZERO,
  mainSteps: 0,
  subSteps: 0,
  coldCount: 0,
  coldWritten: 0,
  busyMs: 0,
  busyTurns: 0,
})
const measureA = atom(MEASURE_REF, null)
const ttlA = atom(TTL_REF, null)
const keepA = atom(KEEP_REF, {
  until: null,
  pings: 0,
  readTokens: 0,
  lastPingAt: null,
  auto: null,
  pausePings: 0,
})
const coldA = atom(COLD_REF, [])
const agentsA = atom(AGENTS_REF, {} as Record<string, AgentUse>)
const NO_RESULTS: ToolResults = { byTool: {}, largest: [], since: null }
const toolResultsA = atom(TOOL_RESULTS_REF, NO_RESULTS)
const contextMapA = atom(CONTEXT_MAP_REF, null)
const healthA = atom(HEALTH_REF, {
  stops: {},
  errors: {},
  subErrors: {},
  serverTools: {},
  lastServerTools: null,
  checks: { agreed: 0, differed: 0, last: null },
  toolCalls: {},
  unexpected: { count: 0, written: 0, lastAt: null, lastIdleMs: null },
})
const ttlConfigA = atom(TTL_CONFIG_REF, {
  force5m: false,
  envTtl: null,
  settingTtl: null,
  enable1h: false,
})

// The atoms are read and written through these helpers instead of claude-code's read and update: the plugin
// directory follows $ only into functions declared in the same file (its finding on 0.13.1). Same behaviour
// as those (types: read, update): nothing written yet answers the atom's initial value; a change reads,
// applies and writes with ifVersion, and tries again when another write came in between.
const STATE_TRIES = 50

async function getState($: EngineInterface, a: object): Promise<{ value: unknown; version: number }> {
  switch (a) {
    case cacheA: return $.state.get(CACHE_REF)
    case stepsA: return $.state.get(STEPS_REF)
    case totalsA: return $.state.get(TOTALS_REF)
    case measureA: return $.state.get(MEASURE_REF)
    case ttlA: return $.state.get(TTL_REF)
    case keepA: return $.state.get(KEEP_REF)
    case coldA: return $.state.get(COLD_REF)
    case agentsA: return $.state.get(AGENTS_REF)
    case toolResultsA: return $.state.get(TOOL_RESULTS_REF)
    case contextMapA: return $.state.get(CONTEXT_MAP_REF)
    case healthA: return $.state.get(HEALTH_REF)
    case ttlConfigA: return $.state.get(TTL_CONFIG_REF)
  }
  throw new Error('state: an atom without a reference')
}

async function setState($: EngineInterface, a: object, value: unknown, ifVersion: number): Promise<boolean> {
  switch (a) {
    case cacheA: return (await $.state.set(CACHE_REF, value as never, { ifVersion })).isSet
    case stepsA: return (await $.state.set(STEPS_REF, value as never, { ifVersion })).isSet
    case totalsA: return (await $.state.set(TOTALS_REF, value as never, { ifVersion })).isSet
    case measureA: return (await $.state.set(MEASURE_REF, value as never, { ifVersion })).isSet
    case ttlA: return (await $.state.set(TTL_REF, value as never, { ifVersion })).isSet
    case keepA: return (await $.state.set(KEEP_REF, value as never, { ifVersion })).isSet
    case coldA: return (await $.state.set(COLD_REF, value as never, { ifVersion })).isSet
    case agentsA: return (await $.state.set(AGENTS_REF, value as never, { ifVersion })).isSet
    case toolResultsA: return (await $.state.set(TOOL_RESULTS_REF, value as never, { ifVersion })).isSet
    case contextMapA: return (await $.state.set(CONTEXT_MAP_REF, value as never, { ifVersion })).isSet
    case healthA: return (await $.state.set(HEALTH_REF, value as never, { ifVersion })).isSet
    case ttlConfigA: return (await $.state.set(TTL_CONFIG_REF, value as never, { ifVersion })).isSet
  }
  throw new Error('state: an atom without a reference')
}

async function readState<T>($: EngineInterface, a: Atom<T>): Promise<T> {
  const got = await getState($, a)
  return got.value === undefined ? a.initial : (got.value as T)
}

async function updateState<T>($: EngineInterface, a: Atom<T>, change: (value: T) => T): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const got = await getState($, a)
    const value = change(got.value === undefined ? a.initial : (got.value as T))
    if (await setState($, a, value, got.version)) return value
    if (tries >= STATE_TRIES) throw new Error(`state ${a.ref.key}: still changing after ${STATE_TRIES} tries`)
  }
}

// Module values the top-level helpers read: the option (fixed per load), whether a person is at the
// prompt, a ping in flight, and how many main-thread requests are running. None is drawn, and a reload
// runs session.start again, so losing them costs nothing (interface § Keep state).
let setting = 'auto'
let isInteractive = false
let isPinging = false
// /keepwarm auto, beside $.state: /clear, /resume and /branch reset the state, but the person switched
// it on for the session – restored there, waiting for the next answer. Null = off.
let autoMs: number | null = null
// What /keepwarm auto did while you were away (a break outlasted it, or it switched off): its toast fades
// unseen, so the word comes again at your next own prompt.
let autoNote: string | null = null
// Another plugin that also has /keepwarm: mod commands share one name, and only the first mod in the hook
// chain answers (events › The order mods run in). Its name once found, and whether the person was told.
let otherKeepwarm: string | null = null
// Option keepwarm: whether /keepwarm and /keepwarm-auto are offered. /config may switch it mid-session
// (the config.set hook below); off at start, the two commands are not registered at all.
let isKeepwarmOn = true
let isOtherKeepwarmNoted = false
let mainRequests = 0
// The line under each answer (option turnLine), and per open turn the session cost at its start and
// its main requests. Keyed by turnId; a reload loses at most the line of the turn that was running.
let showTurnLine = true
// The model and effort of the last main request, to see what the next one changes (option-free;
// a reload starts without one, so it never warns about a change it did not see).
let lastMain: { model: string; effort?: string | number } | null = null
// Option expiryNotice, and the cache window it already notified for (cache.lastAt), so it fires once.
let expiryNotice = false
let notifiedFor: number | null = null
// The last stretch before expiry redraws every second (seconds in the last minute, the pulsing dot);
// the timer runs only then. A keepwarm ping flashes the band for a few seconds (heartbeat).
let fastTimer: { cancel: () => void } | null = null
let lastBeat: number | null = null
let heartbeat: { until: number; read: number } | null = null
const HEARTBEAT_MS = 5_000
// Option sessionBudget ($, 0 = off) and the highest warning already shown (80 or 100 %).
let budget = 0
let budgetWarned = 0
// Prompts already in the transcript when this load or /clear, /resume, /branch began: MCP calls are
// counted from then on ($.state resets there, $.session.turns() does not), so "unused" counts from there too.
let promptBase: number | null = 0
// paceRedraws runs one caller at a time.
let isPacing = false
// When this process started counting requests, if the transcript already held prompts then: the
// history lives in memory only (nothing on disk), so a relaunch – /tui switches renderer that way
// (fullscreen › Enable fullscreen rendering), or claude --resume – starts it over. Null otherwise.
let historySince: number | null = null
// The last /resume, /branch or relaunch in this process: Claude Code does not always give its verdict on
// the cache then (prompt_cache_likely_expired is optional), and Health should not claim there was none.
let lastResumeAt: number | null = null
let openTurns: Record<string, { usd: number | null; requests: number }> = {}
// Where the surface last seated the pane: beside a fullscreen transcript (dock) or above the prompt (inline).
let seat: 'dock' | 'inline' | null = null
// Option animations: the café under the request chart and the countdown's flash at each new minute.
let animations = true
// When a request last wrote a fresh cache (first or cold): the café brews for a moment.
let brewedAt: number | null = null
// The countdown's minute as last drawn, and until when its digits flash after it changed.
let shownMinute: string | null = null
let flashUntil = 0
// Short animations on the Overview (option animations): one redraw train for all of them, every
// ANIM_FRAME_MS until the last one ends – 10 redraws a second at most: the general limit, raised to 30
// for the shown pane in the terminal (reference › Limits). Each animation keeps only its start; the drawing reads progress off the clock.
let animEnd = 0
let isAnimPending = false
// The shine over the countdown bar, started with the minute flash.
let shineStart = 0
// The newest request column grows in: how many requests the Overview last drew, and when one came.
let shownSteps: number | null = null
let growStart = 0
// Cost and the cache saving count to a new value: the value last drawn, where the count started.
let shownUsd: number | null = null
let usdFrom = 0
let usdStart = 0
let shownSaving: number | null = null
// Option limitNotice, and the plan-limit windows already warned about (kind@resetsAt).
let limitNotice = false
let warnedLimits: { kind: string; resetsAt: string }[] = []
// What ended at a /clear, read at session.end while the session's state may still hold it; shown once
// the new conversation starts.
let pendingSummary: string | null = null
// The conversation's own figures, kept beside $.state so they survive whatever /clear resets first:
// main requests, their four token counts, cold re-writes; and the session cost when it began (null when
// unknown – after a reload in a running conversation – then the summary names no cost).
let convo = { steps: 0, main: ZERO, coldCount: 0, coldWritten: 0 }
let convoUsdBase: number | null = null
// A resumed or branched conversation is counted from there on: its earlier requests are not in this session.
let convoFrom: 'start' | 'resume' | 'fork' = 'start'
// The last large-tool-result toast, so ten large reads in a row raise one word, not ten.
let lastHogAt = 0
let savingFrom = 0
let savingStart = 0
const FLASH_MS = 450
const ANIM_FRAME_MS = 100
const SHINE_MS = 600
const GROW_MS = 450
const COUNT_MS = 600
// How long the café brews after a request wrote a fresh cache.
const BREW_MS = 12_000
// The shortest gap between two large-tool-result toasts.
const HOG_GAP_MS = 20_000
// Opening the dashboard as a sidebar by itself (option autoSidebar): only once the band has been drawn
// fullscreen, once per load, and never again after the person closed it.
let autoSidebar = 'auto'
let isFullscreenSeen = false
let hasAutoOpened = false
let isDismissed = false
// The pane's open tab; a reload starts on the overview again.
const TABS = ['overview', 'context', 'health'] as const
let tab: (typeof TABS)[number] = 'overview'

async function ttlNow($: EngineInterface) {
  const measure = await readState($, measureA)
  const config = await readState($, ttlConfigA)

  return resolveTtl({ setting, ...config, reported: await readState($, ttlA), limits: measure?.limits ?? [] })
}

// The TTL controls a session runs under (prompt-caching § Choose the TTL yourself). Read at start
// and after /clear, /resume, /branch, which reset $.state (interface § Load a saved value again).
async function loadTtlConfig($: EngineInterface) {
  let settingTtl: string | null = null
  try {
    const settings: Record<string, unknown> = await $.settings.read()
    settingTtl = typeof settings.promptCacheTtl === 'string' ? settings.promptCacheTtl : null
  } catch (error) {
    // Another mod's settings.read hook can refuse (reference › Commands and configuration): promptCacheTtl
    // then goes unread, and the debug log says why the TTL may be assumed wrong.
    settingTtl = null
    logOnce($, 'settings read (promptCacheTtl ignored)', error)
  }
  const config: TtlConfig = {
    force5m: (await $.env.get('FORCE_PROMPT_CACHING_5M')) === '1',
    envTtl: (await $.env.get('CLAUDE_CODE_PROMPT_CACHE_TTL')) ?? null,
    settingTtl,
    enable1h: (await $.env.get('ENABLE_PROMPT_CACHING_1H')) === '1',
  }
  await updateState($, ttlConfigA, () => config)
}

// A first reading, so the band has the window and the auto-compact point before any turn.
async function measureNow($: EngineInterface) {
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    const now = await $.clock.now()
    const auto = autoCompactOf(usage.context.breakdown, usage.context.window)
    await updateState($, measureA, m => ({
      percent: usage.context.percent ?? null,
      tokens: usage.context.tokens ?? null,
      window: usage.context.window,
      autoCompactPct: auto.pct,
      isAutoCompactOff: auto.isOff,
      autoCompactWindow: auto.isKnown ? usage.context.window : 0,
      history: m?.history ?? [],
      limits: usage.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
      usd: usage.cost?.usd ?? null,
      startedAt: usage.startedAt,
      prompts: m?.prompts ?? null,
      limitStart: nextLimitStarts(m?.limitStart ?? {}, usage.rateLimits, now),
    }))
    await mapContext($, usage.context.breakdown, 'summary')
  } catch (error) {
    // No reading: the band waits for the first session.measure.
    logOnce($, 'first context reading', error)
  }
}

// Where the context goes, from a breakdown of $.session.usage (types: SessionContextBreakdown).
// 'summary' is Claude Code's local estimate and sends no request; 'full' counts with the API.
async function mapContext($: EngineInterface, breakdown: BreakdownLike | null | undefined, detail: 'summary' | 'full') {
  if (breakdown === undefined || breakdown === null) return
  try {
    const at = await $.clock.now()
    const map = contextMapOf(breakdown, detail, at)
    await updateState($, contextMapA, () => map)
  } catch (error) {
    // A breakdown of another shape: keep the last map, and say so in the debug log.
    logOnce($, 'context breakdown', error)
  }
}

// The exact count behind the Context tab's button: one token-count request per tool and memory
// file, as /context does (types: SessionUsageArgs.breakdown), so only on a press.
let isCounting = false
async function countExactly($: EngineInterface) {
  if (isCounting) return
  isCounting = true
  $.ui.invalidate('ui.render')
  try {
    const usage = await $.session.usage({ breakdown: 'full' })
    await mapContext($, usage.context.breakdown, 'full')
  } catch (error) {
    $.ui.toast(`Exact count failed: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    isCounting = false
    $.ui.invalidate('ui.render')
  }
}

// Claude Code's own verdict on the cache against Cache Meter's clock, taken before either is acted on.
// Skipped while Cache Meter knows nothing of the cache (no request seen, e.g. right after /resume reset $.state).
async function recordCheck($: EngineInterface, engineWarm: boolean, source: 'model' | 'resume') {
  const cache = await readState($, cacheA)
  if (cache === null) return
  const now = await $.clock.now()
  const ourWarm = cacheStatus(cache, now, (await ttlNow($)).ms).kind === 'warm'
  await updateState($, healthA, prev => ({
    ...prev,
    checks: {
      agreed: prev.checks.agreed + (engineWarm === ourWarm ? 1 : 0),
      differed: prev.checks.differed + (engineWarm === ourWarm ? 0 : 1),
      last: { at: now, engineWarm, ourWarm, source },
    },
  }))
}

// A pane opened unasked is placed from 144 terminal columns (110 once the person opened it before) and
// waits undrawn below that (types: UiOpenResult); docked, it is a sidebar, never a takeover.
async function maybeAutoOpen($: EngineInterface) {
  if (autoSidebar === 'off' || !isInteractive || !isFullscreenSeen || hasAutoOpened || isDismissed) return
  hasAutoOpened = true
  if ((await $.ui.panes()).some(p => p.id === PANE)) return
  const opened = await $.ui.open({ id: PANE, title: 'Tokens & Cache' })
  if (!opened.isPlaced) $.ui.log(`pane opened unasked waits undrawn: ${cleanLabel(String(opened.reason ?? 'no reason given'))}`, { to: 'debug' })
  $.ui.invalidate('ui.render')
}

// A timer's callback: where its rejection goes is not documented (types: $.clock.every), so a failure in
// it is caught here – the 15-second tick must keep counting down and pinging – and logged once.
async function guarded($: EngineInterface, kind: string, body: () => Promise<void>) {
  try {
    await body()
  } catch (error) {
    logOnce($, kind, error)
  }
}

async function tick($: EngineInterface) {
  await guarded($, 'tick', () => tickBody($))
}

async function tickBody($: EngineInterface) {
  $.ui.invalidate('ui.render')
  await maybeAutoOpen($)
  await maybeNotify($)
  try {
    await paceRedraws($)
  } catch {
    // Only the redraw pace: keepwarm below must run regardless.
  }
  const keep = await readState($, keepA)
  // No ping while a main request runs: that request touches the cache anyway.
  if (keep.until === null || isPinging || mainRequests > 0) return
  const now = await $.clock.now()
  const isAuto = keep.auto !== null
  // A soft end: a fixed run is over; for auto only this break – it stays on and covers the next one.
  if (now > keep.until || (isAuto ? keep.pausePings : keep.pings) >= MAX_PINGS) {
    await updateState($, keepA, k => ({ ...k, until: null }))
    const text = isAuto
      ? `Keepwarm auto: break longer than ${durationLabel(keep.auto ?? 0)}${keep.pausePings >= MAX_PINGS ? ` (${MAX_PINGS} pings)` : ''} – the cache may expire; on again with your next answer`
      : `Keepwarm finished (${keep.pings} pings)`
    $.ui.toast(text)
    if (isAuto) autoNote = text

    return
  }
  const ttl = await ttlNow($)
  if (ttl.ms < HOUR) {
    await hardStop($, `the TTL is now ${ttl.label} (${ttl.source})`)

    return
  }
  const cache = await readState($, cacheA)
  const status = cacheStatus(cache, now, ttl.ms)
  if (status.kind !== 'warm' || cache === null) {
    await updateState($, keepA, k => ({ ...k, until: null }))
    // Auto waits quietly for the next answer; a fixed run says why it ended.
    if (!isAuto) $.ui.toast(status.kind === 'empty' ? 'Keepwarm off: no cache to keep warm' : 'Keepwarm off: the cache has already expired')

    return
  }
  if (status.remaining > ttl.ms * PING_SHARE) return
  isPinging = true
  try {
    // Timed at the request's start: the conservative end of the window (an assumption, see README).
    const startedAt = await $.clock.now()
    let reply: Awaited<ReturnType<typeof $.model.fork>>
    try {
      reply = await $.model.fork({ prompt: 'Reply with the single word: warm' })
    } catch (error) {
      // Refused before it was sent – a request Claude Code will not send, or another mod's deny (api ›
      // Call a model): pinging again every tick would never work, so it stops for good.
      await hardStop($, `the ping was refused (${cleanLabel(error instanceof Error ? error.message : String(error))})`)

      return
    }
    if (!reply.isAnswered) {
      await hardStop($, `the ping got no answer (${reply.reason})`)

      return
    }
    const measure = await readState($, measureA)
    const expected = measure?.tokens ?? cache.contextTokens
    const got = reply.usage.cache_read_input_tokens
    const wrote = reply.usage.cache_creation_input_tokens
    await updateState($, keepA, k => ({ ...k, pings: k.pings + 1, pausePings: k.pausePings + 1, readTokens: k.readTokens + got, lastPingAt: startedAt }))
    // A miss (little read) or a partial miss (much written next to what was read): the cache was
    // not what the TTL assumption said. Stop paying for pings.
    if (got === 0 || (expected > 0 && got < expected * PING_HIT_SHARE) || wrote >= got * PING_WRITE_SHARE) {
      await hardStop($, `the ping missed the cache (${short(got)} read, ${short(wrote)} written)`)

      return
    }
    await updateState($, cacheA, c => (c === null ? c : { ...c, lastAt: startedAt }))
    heartbeat = { until: (await $.clock.now()) + HEARTBEAT_MS, read: got }
    await paceRedraws($)
  } finally {
    isPinging = false
  }
}

// The loaded MCP tools of a context map, or null when it cannot tell (none yet, or written by an older
// version without tool names).
function toolNamesOf(map: ContextMap | null): string[] | null {
  if (map === null || map.mcpServers.some(s => s.toolNames === undefined)) return null

  return map.mcpServers.flatMap(s => s.toolNames ?? [])
}

// Why a warm cache was re-written: a fresh, free context estimate (no request, types:
// SessionUsageArgs) shows whether the loaded MCP tools changed since the last turn.
async function explainBreak(
  $: EngineInterface,
  before: CacheInfo | null,
  startedAt: number,
  prev: { model: string; effort?: string | number } | null,
  model: string,
  effort: string | number | undefined,
  change: string | null,
): Promise<string> {
  const was = toolNamesOf(await readState($, contextMapA))
  let tools: { added: number; removed: number } | null = null
  let isToolsUnknown = false
  try {
    const usage = await $.session.usage({ breakdown: 'summary' })
    await mapContext($, usage.context.breakdown, 'summary')
    const map = await readState($, contextMapA)
    const is = toolNamesOf(map)
    // With tool search active, loading a deferred tool keeps the prefix (prompt-caching › Connecting or
    // removing an MCP server): a change in loaded tools is then no cause.
    tools = was === null || is === null || (map?.deferredMcpTools ?? 0) > 0 ? null : toolDiff(was, is)
  } catch (error) {
    tools = null
    isToolsUnknown = true
    logOnce($, 'context estimate for a warm miss', error)
  }
  const effortOnly =
    prev !== null && prev.effort !== undefined && effort !== undefined && prev.effort !== effort && effortKeepsCache(model)
      ? `effort ${prev.effort} → ${effort}`
      : null

  return breakCause({
    change,
    effortOnly,
    tools,
    isToolsUnknown,
    idleMs: before === null ? null : Math.max(0, startedAt - before.lastAt),
    ttlMs: (await ttlNow($)).ms,
  })
}

// A subagent's request: summed under its id; its type and task looked up once ($.agent.list).
async function countAgent($: EngineInterface, id: string, u: Usage4, model: string) {
  const known = (await readState($, agentsA))[id]
  // Looked up until it succeeds: a failed lookup leaves the id as the label and is tried again.
  let label = known?.isNamed ? known.label : null
  let isNamed = known?.isNamed ?? false
  if (label === null) {
    try {
      const entry = (await $.agent.list()).find(a => a.id === id)
      label = agentLabel(entry, id)
      isNamed = entry !== undefined
    } catch {
      label = agentLabel(undefined, id)
    }
  }
  await updateState($, agentsA, all => {
    const was = all[id] ?? { ...ZERO, steps: 0, label: label ?? id, model, isNamed }

    return { ...all, [id]: { ...add(was, u), steps: was.steps + 1, label: label ?? was.label, model, isNamed } }
  })
}

// Option expiryNotice: once per cache window, at the band's "low" mark, a terminal notification through
// the person's own channel ($.ui.notify; nothing limits how often, so the guards are here).
async function maybeNotify($: EngineInterface) {
  if (!expiryNotice || !isInteractive || mainRequests > 0 || isPinging) return
  const now = await $.clock.now()
  const keep = await readState($, keepA)
  if (keep.until !== null && keep.until > now) return
  const cache = await readState($, cacheA)
  const ttl = await ttlNow($)
  const status = cacheStatus(cache, now, ttl.ms)
  if (cache === null || status.kind !== 'warm' || ttl.ms < HOUR || cache.contextTokens < COLD_MIN) return
  if (status.remaining > ttl.ms * PING_SHARE || notifiedFor === cache.lastAt) return
  notifiedFor = cache.lastAt
  let reason: string | null = null
  try {
    const sent = await $.ui.notify(expiryText(status.remaining, cache.contextTokens, isKeepwarmOn), { title: 'Cache Meter' })
    reason = sent.isSent ? null : sent.reason
  } catch (error) {
    // Rejected by a Notification hook's deny or a failed write (types: $.ui.notify): its own words.
    // Stored (other mods can read the state) and drawn: one line, cut to 80 characters.
    reason = cleanLabel(error instanceof Error ? error.message : String(error))
  }
  await updateState($, healthA, health => {
    const n = health.notice ?? { sent: 0, lastReason: null }

    return { ...health, notice: reason === null ? { sent: n.sent + 1, lastReason: null } : { ...n, lastReason: reason } }
  })
}

// /tokens report: gathers what the pane shows into Markdown and puts it on the clipboard ($.ui.copy).
async function copyReport($: EngineInterface): Promise<string> {
  const [measure, totals, steps, health, map, agents, results, keep] = [
    await readState($, measureA),
    await readState($, totalsA),
    await readState($, stepsA),
    await readState($, healthA),
    await readState($, contextMapA),
    await readState($, agentsA),
    (await readState($, toolResultsA)) ?? NO_RESULTS,
    await readState($, keepA),
  ]
  const now = await $.clock.now()
  const ttl = await ttlNow($)
  const calls = health.toolCalls ?? {}
  const text = reportMarkdown({
    at: now,
    ageMs: measure?.startedAt == null ? null : Math.max(0, now - measure.startedAt),
    prompts: measure?.prompts ?? null,
    requests: totals.mainSteps,
    busy: { ms: totals.busyMs ?? 0, turns: totals.busyTurns ?? 0 },
    model: steps.at(-1)?.model ?? null,
    usd: measure?.usd ?? null,
    isPlan: isPlan(measure),
    hit: hitPct(totals.main),
    saving: cacheSaving(totals.main, readMultiplier(steps.at(-1)?.model ?? ''), writeMultiplier(ttl.ms)),
    cold: { count: totals.coldCount, written: totals.coldWritten },
    warmMiss: { count: health.unexpected?.count ?? 0, cause: health.unexpected?.lastCause ?? null },
    context: {
      percent: measure?.percent ?? null,
      tokens: measure?.tokens ?? null,
      autoCompactPct: measure?.isAutoCompactOff ? null : measure?.autoCompactPct ?? null,
      promptsLeft: measure === null || measure.isAutoCompactOff ? null : compactForecast(measure.history, measure.autoCompactPct, measure.window),
    },
    limits: (measure?.limits ?? []).map(l => ({ name: limitName(l.kind), percentUsed: l.percentUsed })),
    memoryFiles: (map?.memoryFiles ?? []).slice(0, 3).map(f => ({ name: homePath(f.name), tokens: f.tokens })),
    mcpServers: (map?.mcpServers ?? []).slice(0, 5).map(m => ({ name: m.name, tokens: m.tokens, calls: serverCalls(m.toolNames ?? [], calls) })),
    toolsByTool: Object.entries(results.byTool)
      .map(([tool, v]) => ({ tool, ...v }))
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 5),
    largest: results.largest,
    agents: Object.values(agents)
      .sort((a, b) => b.input + b.read + b.write + b.output - (a.input + a.read + a.write + a.output))
      .slice(0, 5)
      .map(a => ({ label: a.label, steps: a.steps, tokens: a.input + a.read + a.write + a.output, hit: hitPct(a) })),
    keepwarm: { pings: keep.pings, readTokens: keep.readTokens, auto: keep.auto },
  })
  let copied: { isCopied: boolean; reason?: string }
  try {
    copied = await $.ui.copy({ text })
  } catch (error) {
    // A ui.copy hook's deny or a failed write. Fixed words, not the error's own: Claude reads a command's
    // text (api › Add a command), and an error from another hook could carry anything. The debug log,
    // which Claude does not read, keeps the real one.
    copied = { isCopied: false, reason: 'rejected by a hook or the terminal' }
    $.ui.log(`report not copied: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })
  }
  const lines = text.split('\n').length

  // OSC 52 does not report back (types: UiCopyResult): "copied" can still mean nothing arrived.
  return copied.isCopied
    ? `Copied the session report (${lines} lines of Markdown) to the clipboard – paste it to check; some terminals drop clipboard writes silently.`
    : `Could not copy the session report (${copied.reason ?? 'unknown'}).`
}

// After each main request: the status line's figures – context fill, cost, plan limits – from the
// plain $.session.usage(), which "costs nothing" (types: $.session.usage). History, prompts and the
// auto-compact point stay per turn (session.measure), so the auto-compact forecast keeps counting prompts.
async function refreshMeasure($: EngineInterface) {
  let usage: Awaited<ReturnType<EngineInterface['session']['usage']>>
  try {
    usage = await $.session.usage()
  } catch (error) {
    logOnce($, 'session.usage', error)

    return
  }
  const now = await $.clock.now()
  if ((await readState($, measureA)) === null) {
    // No first reading yet (it failed at start): take the full one now.
    await measureNow($)
  }
  // rateLimits is "empty when none has a reading" (types): an empty list keeps the last limits and
  // their window starts instead of wiping them mid-turn.
  const hasLimits = usage.rateLimits.length > 0
  await updateState($, measureA, m =>
    m === null
      ? m
      : {
          ...m,
          percent: usage.context.percent ?? m.percent,
          tokens: usage.context.tokens ?? m.tokens,
          limits: hasLimits ? usage.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })) : m.limits,
          usd: usage.cost?.usd ?? m.usd,
          limitStart: hasLimits ? nextLimitStarts(m.limitStart ?? {}, usage.rateLimits, now) : m.limitStart,
        },
  )
  await checkWarnings($)
}

// Option sessionBudget: a toast when the session's cost (Claude Code's figure, as in the band) passes
// 80 % and 100 % of it, each once per session.
// The level reached so far, set without a toast: after a reload in a running session (its state
// survives, interface › Keep state) and after /clear, /resume, /branch, so no warning repeats.
async function settleBudget($: EngineInterface) {
  const usd = (await readState($, measureA))?.usd ?? null
  budgetWarned = budget <= 0 || usd === null ? 0 : budgetLevel(usd, budget)
}

// Option limitNotice: the same words as the toast, as a terminal notification. Not sent ('disabled',
// 'no-channel', 'no-surface', 'refused') or rejected by a hook: the toast stays the word, and the debug
// log says why (types: UiNotifyResult).
async function notify($: EngineInterface, text: string, what: string) {
  try {
    const sent = await $.ui.notify(text, { title: 'Cache Meter' })
    if (!sent.isSent) $.ui.log(`${what} notification not sent: ${cleanLabel(String(sent.reason))}`, { to: 'debug' })
  } catch (error) {
    // A hook's deny or a failed write (types: $.ui.notify); its words, one cleaned line.
    $.ui.log(`${what} notification failed: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })
  }
}

// The budget and plan-limit warnings due now, in one toast: in the classic renderer a mod's newer toast
// takes the place of its older one that is showing or waiting (reference › Limits, $.ui.toast;
// troubleshoot › "Your mod raised a newer toast": "put them in one toast").
async function checkWarnings($: EngineInterface) {
  const lines = [await checkBudget($), ...(await checkLimits($))].filter((l): l is string => l !== null)
  if (lines.length > 0) $.ui.toast(lines.join(' · '), { timeoutMs: 10_000 })
}

// A plan limit that fills up before it resets: one line per limit window for checkWarnings' toast (and,
// with limitNotice, a notification), from the same pace forecast the Overview shows. Only where a person
// reads it. `quiet` takes the windows that already qualify without a word – after a reload in a running session.
async function checkLimits($: EngineInterface, quiet = false): Promise<string[]> {
  const lines: string[] = []
  if (!isInteractive) return lines
  const measure = await readState($, measureA)
  const now = await $.clock.now()
  for (const l of measure?.limits ?? []) {
    if (l.percentUsed < LIMIT_NOTE_PCT || l.resetsAt === undefined) continue
    const full = limitForecast(measure?.limitStart?.[l.kind], l.percentUsed, now, l.resetsAt)
    // The window by its reset time, within a minute (as nextLimitStarts tells windows apart) – not by its
    // start in the session state, which /clear resets while this list (a module variable) stays.
    if (full === null || isWarnedWindow(warnedLimits, l.kind, l.resetsAt)) continue
    warnedLimits = [...warnedLimits, { kind: l.kind, resetsAt: l.resetsAt }]
    if (quiet) continue
    const name = l.kind === 'spend_limit' ? 'Spend limit' : `${limitName(l.kind)} limit`
    const text = `${name} at ${l.percentUsed}% – full ≈ ${hhmm(full)} at this pace (resets ${resetLabel(l.resetsAt)})`
    lines.push(text)
    // Not awaited: the person's Notification hooks run first and can take a while (api › Show something
    // without starting a turn); notify catches its own failures.
    if (limitNotice) void notify($, text, 'limit')
  }

  return lines
}

// A conversation begins (a fresh session, /clear, /resume, /branch): its figures start at zero, its
// cost is counted from the session cost now.
function startConversation(usd: number | null, from: 'start' | 'resume' | 'fork') {
  convo = { steps: 0, main: ZERO, coldCount: 0, coldWritten: 0 }
  convoUsdBase = usd
  convoFrom = from
}

// What the conversation that just ended came to – only figures it measured, kept in module variables
// so they do not depend on what /clear resets first (undocumented): its main requests, the share read
// from the cache, cold re-writes, and its cost as /cost counts it minus the cost when it began. The cost
// is left out when that start is not known (a reload mid-conversation) or the reading went back.
async function conversationSummary($: EngineInterface): Promise<string | null> {
  if (convo.steps === 0) return null
  const measure = await readState($, measureA)
  let usd: number | null = null
  if (convoUsdBase !== null) {
    const now = (await $.session.usage()).cost?.usd ?? null
    if (now !== null && now >= convoUsdBase) usd = now - convoUsdBase
  }
  const hit = hitPct(convo.main)
  const parts = [
    usd === null ? null : `${isPlan(measure) ? '≈ ' : ''}$${usd.toFixed(2)}${costLabel(measure, false)}`,
    plural(convo.steps, 'request'),
    hit === null ? null : `${hit}% from cache`,
    convo.coldCount > 0 ? `${plural(convo.coldCount, 'cold re-write')} (${short(convo.coldWritten)} tokens)` : null,
  ].filter((p): p is string => p !== null)

  const since = convoFrom === 'resume' ? 'since you resumed it, it' : convoFrom === 'fork' ? 'since the branch, it' : 'it'

  return `Conversation cleared – ${since} came to ${parts.join(' · ')}`
}

async function checkBudget($: EngineInterface): Promise<string | null> {
  // Only where a person reads it: no toast under -p or the SDK.
  if (budget <= 0 || !isInteractive) return null
  const measure = await readState($, measureA)
  const usd = measure?.usd ?? null
  if (usd === null) return null
  const level = budgetLevel(usd, budget)
  if (level <= budgetWarned) return null
  budgetWarned = level
  const what = isPlan(measure) ? 'API value' : 'spent'

  return level === 100
    ? `Session budget reached: $${usd.toFixed(2)} ${what} of $${budget.toFixed(2)}`
    : `Session at ${Math.round((usd / budget) * 100)}% of its budget: $${usd.toFixed(2)} ${what} of $${budget.toFixed(2)}`
}

// Every second while the cache is in its last stretch (17 % of the TTL) or a heartbeat shows; off
// otherwise, so an idle session redraws only on the 15-second tick (reference › Limits: redraws are
// throttled to 10 a second, 30 for the visible pane and the expanded band in the terminal – one a second
// is far below either).
async function paceRedraws($: EngineInterface) {
  // One caller at a time: a tick and a heartbeat overlapping across the awaits below could each start a
  // timer, and the one overwritten would never be cancelled.
  if (!isInteractive || isPacing) return
  isPacing = true
  try {
    await paceRedrawsOnce($)
  } finally {
    isPacing = false
  }
}

async function paceRedrawsOnce($: EngineInterface) {
  const now = await $.clock.now()
  const ttl = await ttlNow($)
  const status = cacheStatus(await readState($, cacheA), now, ttl.ms)
  const isLast = status.kind === 'warm' && status.remaining <= ttl.ms * PING_SHARE
  const isBeating = heartbeat !== null && heartbeat.until > now
  // A refused period ends the interval (types: $.clock.every): a timer without a beat for over two
  // seconds is treated as gone, so the next tick starts a new one.
  if (fastTimer !== null && lastBeat !== null && now - lastBeat > 2_500) {
    fastTimer.cancel()
    fastTimer = null
  }
  if ((isLast || isBeating) && fastTimer === null) {
    lastBeat = now
    fastTimer = $.clock.every(1_000, () => fastTick($))
  } else if (!isLast && !isBeating && fastTimer !== null) {
    fastTimer.cancel()
    fastTimer = null
  }
}

async function fastTick($: EngineInterface) {
  await guarded($, 'redraw timer', async () => {
    lastBeat = await $.clock.now()
    $.ui.invalidate('ui.render')
    await paceRedraws($)
  })
}

// Failures a person never sees but a maintainer needs (an API whose shape changed, a hook that refuses):
// one debug-log line per kind and load, so a per-turn call cannot flood the log. Cleaned, one line.
const loggedFailures = new Set<string>()
function logOnce($: EngineInterface, kind: string, error: unknown) {
  if (loggedFailures.has(kind)) return
  loggedFailures.add(kind)
  $.ui.log(`${kind} failed: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })
}

// Prompts in the transcript, or null when Claude Code does not say: then no figure counts from them.
async function turnsNow($: EngineInterface): Promise<number | null> {
  try {
    return await $.session.turns()
  } catch (error) {
    logOnce($, 'session.turns', error)

    return null
  }
}

async function noteHistoryStart($: EngineInterface) {
  historySince = promptBase !== null && promptBase > 0 && (await readState($, stepsA)).length === 0 ? await $.clock.now() : null
}

async function resetCache($: EngineInterface) {
  await updateState($, cacheA, () => null)
  await updateState($, measureA, m => (m === null ? m : { ...m, percent: null, tokens: null }))
}

async function compactNow($: EngineInterface) {
  try {
    const result = await $.session.compact()
    if ('skip' in result && result.skip) {
      $.ui.toast(`Compact skipped: ${result.skip}`)

      return
    }
    // Called from a button's handler – the mod's code outside its hooks – so the session.compact hook
    // below is skipped for it ('re-entry', reference › The hook function, next.error): reset here what
    // that hook resets – the countdown and the tool-result tally.
    await resetCache($)
    const at = await $.clock.now()
    await updateState($, toolResultsA, () => ({ ...NO_RESULTS, since: at }))
  } catch (error) {
    $.ui.toast(`Compact is not possible right now: ${error instanceof Error ? error.message : String(error)}`)
  }
}

// A hard stop – the TTL fell under an hour, a ping got no answer or missed the cache: keepwarm is off,
// /keepwarm auto too (pinging on would spend for nothing).
async function hardStop($: EngineInterface, why: string) {
  const wasAuto = (await readState($, keepA)).auto !== null
  autoMs = null
  await updateState($, keepA, k => ({ ...k, until: null, auto: null }))
  const text = `Keepwarm${wasAuto ? ' auto' : ''} off: ${why}`
  $.ui.toast(text)
  if (wasAuto) autoNote = text
}

// /keepwarm auto: every own prompt and every finished main request – never a ping of its own – moves the
// window to "now + the break" and starts a new break's ping count. While you work no ping is due anyway
// (each request refreshes the cache); they come only once you have been away long enough.
async function rearmAuto($: EngineInterface, isOwnPrompt = false) {
  // A request while a ping is in flight is not the ping: since v2.1.292 an event from a mods API call
  // made by the mod's own code, a timer's included, skips its hooks (reference › next.error, re-entry).
  // The guard stays as a precaution; a prompt the person typed is never the ping.
  if (isPinging && !isOwnPrompt) return
  const keep = await readState($, keepA)
  if (keep.auto === null) return
  const now = await $.clock.now()
  await updateState($, keepA, k => (k.auto === null ? k : { ...k, until: now + k.auto, pausePings: 0 }))
}

// Switches /keepwarm auto on for this session; the answer says what it does and costs.
async function startAuto($: EngineInterface, ms: number): Promise<string> {
  if (!isKeepwarmOn) return KEEPWARM_OFF
  if (!isInteractive) return 'Keepwarm only works in an interactive session (no timer runs here). Not started.'
  const ttl = await ttlNow($)
  if (ttl.ms < HOUR) {
    return `With a ${ttl.label} TTL (${ttl.source}) keepwarm is not worth it: a ping every few minutes. Not started.`
  }
  const now = await $.clock.now()
  const isWarm = cacheStatus(await readState($, cacheA), now, ttl.ms).kind === 'warm'
  autoMs = ms
  await updateState($, keepA, () => ({ until: isWarm ? now + ms : null, pings: 0, readTokens: 0, lastPingAt: null, auto: ms, pausePings: 0 }))
  const lead = Math.round((ttl.ms * PING_SHARE) / 60_000)

  return (
    `Keepwarm auto on for this session: whenever you are away – a break, a call, a long read – one ping ` +
    `when at most ${lead} min of the TTL is left (TTL ${ttl.label}, ${ttl.source}), for breaks up to ${durationLabel(ms)} ` +
    `and at most ${MAX_PINGS} pings each; your next prompt ends the break. It pings on its own from now on – ` +
    `each ping reads the whole context from the cache. ${isWarm ? '' : 'It starts with the next answer. '}` +
    `/keepwarm off stops it; a ping that misses the cache stops it too.`
  )
}

// Starts keepwarm for `ms`; the answer text explains what happens or why it did not start.
async function startKeepWarm($: EngineInterface, ms: number): Promise<string> {
  if (!isKeepwarmOn) return KEEPWARM_OFF
  if (!isInteractive) return 'Keepwarm only works in an interactive session (no timer runs here). Not started.'
  const now = await $.clock.now()
  const ttl = await ttlNow($)
  if (ttl.ms < HOUR) {
    return `With a ${ttl.label} TTL (${ttl.source}) keepwarm is not worth it: a ping every few minutes. Not started.`
  }
  if (cacheStatus(await readState($, cacheA), now, ttl.ms).kind !== 'warm') {
    return 'No warm cache – start keepwarm after the next answer.'
  }
  autoMs = null
  await updateState($, keepA, () => ({ until: now + ms, pings: 0, readTokens: 0, lastPingAt: null, auto: null, pausePings: 0 }))

  return (
    `Keepwarm until ${hhmm(now + ms)}, at most ${MAX_PINGS} pings: one whenever at most ` +
    `${Math.round((ttl.ms * PING_SHARE) / 60_000)} min of the TTL is left (TTL ${ttl.label}, ${ttl.source}). Each ping ` +
    `reads the whole context from the cache. If a ping misses the cache, keepwarm switches itself off.`
  )
}

async function stopKeepWarm($: EngineInterface): Promise<string> {
  const keep = await readState($, keepA)
  autoMs = null
  await updateState($, keepA, k => ({ ...k, until: null, auto: null }))

  return `Keepwarm${keep.auto !== null ? ' auto' : ''} off (${keep.pings} pings, ${short(keep.readTokens)} tokens read from the cache).`
}

// The toast box is narrow and takes only text (types: $.ui.toast), so a press gets the short form;
// /keepwarm prints the full explanation into the transcript.
async function pressKeepWarm($: EngineInterface, ms: number | null) {
  const text = ms === null ? await stopKeepWarm($) : await startKeepWarm($, ms)
  const keep = await readState($, keepA)
  const ttl = await ttlNow($)
  const short =
    ms !== null && keep.until !== null
      ? `Keepwarm on until ${hhmm(keep.until)} · pings at ≤ ${Math.round((ttl.ms * PING_SHARE) / 60_000)} min left`
      : text.split(/(?<=[.)])\s/)[0] ?? text
  $.ui.toast(short, { timeoutMs: 8_000 })
}

function notRegistered($: EngineInterface, name: string, error: unknown) {
  $.ui.log(`/${name} not registered: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })
}

// The plugin, other than this one, that the typeahead names for /keepwarm (types: CommandInfo.plugin),
// or null. A failed read counts as none and leaves a debug-log line.
async function otherKeepwarmOwner($: EngineInterface): Promise<string | null> {
  try {
    // CommandInfo.plugin is the manifest name (measured: no @marketplace suffix); cut at @ in case one comes.
    const entry = (await $.command.list()).find(c => c.name === 'keepwarm' && c.source === 'plugin' && c.plugin !== undefined && c.plugin.split('@')[0] !== 'cache-meter')

    return entry?.plugin ?? null
  } catch (error) {
    $.ui.log(`command list not read: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })

    return null
  }
}

// Two mods with /keepwarm: only the first in the hook chain answers it (events › The order mods run in),
// and which one that is depends on the load order – said once, where the person reads it.
async function noteOtherKeepwarm($: EngineInterface, name: string) {
  otherKeepwarm = cleanLabel(name)
  if (!isInteractive || isOtherKeepwarmNoted) return
  isOtherKeepwarmNoted = true
  $.ui.toast(`/keepwarm is also a command of ${otherKeepwarm} – which one answers depends on the load order. Cache Meter's own: /keepwarm-auto, and /keepwarm-auto off to stop it.`, { timeoutMs: 15_000 })
}

// Registers /keepwarm and /keepwarm-auto: at start with the option on, and when /config switches it on.
// Registering a name again replaces it within one plugin (types: $.command.register), so a second call –
// a reload after the switch, say – is harmless.
async function registerKeepwarm($: EngineInterface) {
  // Another plugin's /keepwarm registered before this one shows in the list now. One registering later is
  // refused, not this one replaced – measured with 2.1.296 ("refused: the plugin … registered it already");
  // the types' "registering a name again replaces it" holds within one plugin – so later is not looked for.
  const otherBefore = await otherKeepwarmOwner($)
  // Each command on its own, written out (validate then names tokens and keepwarm-auto as the mod's own –
  // measured, not documented): one Claude Code refuses – a built-in's name (api › Add a command), or one
  // another plugin registered first (measured) – fails only that one, and the debug log says which.
  try {
    await $.command.register({
      name: 'keepwarm',
      description: 'Keep the cache warm through a break – auto: every break (a ping costs one cache read)',
      argumentHint: '[2h | 30m | auto | off]  (10m … 8h)',
    })
  } catch (error) {
    notRegistered($, 'keepwarm', error)
  }
  try {
    await $.command.register({
      name: 'keepwarm-auto',
      description: 'Keep the cache warm through every break, pinging by itself (each ping one cache read) – off stops it',
      argumentHint: '[2h | off]  longest break covered (10m … 8h)',
    })
  } catch (error) {
    notRegistered($, 'keepwarm-auto', error)
  }
  if (otherBefore !== null) await noteOtherKeepwarm($, otherBefore)
}

// The option keepwarm as its /config row holds it now (types: $.config.list, every enabled plugin's
// userConfig rows): on registers the two commands, off stops a running keepwarm and hides them, since a
// command cannot be unregistered (types: $.command has list, run, register).
async function applyKeepwarmOption($: EngineInterface) {
  try {
    const row = (await $.config.list()).find(r => r.key.endsWith('.keepwarm') && r.provider.plugin.split('@')[0] === $.plugin.name)
    if (row === undefined) return
    const isOn = row.value !== 'off'
    if (isOn === isKeepwarmOn) return
    isKeepwarmOn = isOn
    if (isOn) await registerKeepwarm($)
    else {
      const keep = await readState($, keepA)
      const text = await stopKeepWarm($)
      if (keep.until !== null || keep.auto !== null) $.ui.toast(text)
    }
    // The typeahead's cached answers go next turn (types: $.ui.invalidate); the band and pane redraw now.
    $.ui.invalidate('command.describe')
    $.ui.invalidate('ui.render')
  } catch (error) {
    $.ui.log(`option keepwarm not applied: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })
  }
}

// Passes a /keepwarm on to the other plugin. Nobody answering ends in Claude Code's developer line
// ("… no command.run hook answered it …", measured with 2.1.296; types: a run no hook answers "says so as
// its output") or, where nothing is beneath, a rejection – either way the person gets `fallback` instead.
// The hook itself calls `next(e)` (so its event visibly goes on unchanged) and hands this the answer.
async function answerOrFallback(passed: Promise<{ text?: string }>, fallback: string): Promise<{ text?: string }> {
  try {
    const result = await passed
    if (typeof result.text !== 'string' || /no command\.run hook answered/.test(result.text)) return { text: fallback }

    return result
  } catch {
    return { text: fallback }
  }
}

// Keepwarm sends requests that cost, so it starts only on the person's own word: typed at the terminal
// (composer) or sent from their phone or browser (bridge) – not another mod's $.command.run, a schedule
// or a peer session (types: PromptOrigin). Stopping it is open to anyone.
const NOT_YOURS = 'Keepwarm starts only when you type the command yourself. Not started.'
const KEEPWARM_OFF = 'Keepwarm is switched off in /config (Cache Meter option "Keepwarm") – switch it on there to use it.'
function isPersonsCommand(run: { origin?: { kind: string } }): boolean {
  return run.origin?.kind === 'composer' || run.origin?.kind === 'bridge'
}

export const register: Register = (on, options) => {
  setting = typeof options.cacheTtl === 'string' ? options.cacheTtl : 'auto'
  autoSidebar = typeof options.autoSidebar === 'string' ? options.autoSidebar : 'auto'
  isFullscreenSeen = false
  hasAutoOpened = false
  isDismissed = false
  isPinging = false
  autoMs = null
  autoNote = null
  otherKeepwarm = null
  isOtherKeepwarmNoted = false
  isKeepwarmOn = options.keepwarm !== 'off'
  mainRequests = 0
  showTurnLine = options.turnLine !== 'off'
  expiryNotice = options.expiryNotice === 'on'
  lastMain = null
  notifiedFor = null
  fastTimer = null
  lastBeat = null
  heartbeat = null
  budget = typeof options.sessionBudget === 'number' && options.sessionBudget > 0 ? options.sessionBudget : 0
  budgetWarned = 0
  promptBase = 0
  historySince = null
  lastResumeAt = null
  openTurns = {}
  animations = options.animations !== 'off'
  brewedAt = null
  shownMinute = null
  flashUntil = 0
  animEnd = 0
  isAnimPending = false
  shineStart = 0
  shownSteps = null
  growStart = 0
  shownUsd = null
  usdFrom = 0
  usdStart = 0
  shownSaving = null
  limitNotice = options.limitNotice === 'on'
  warnedLimits = []
  pendingSummary = null
  startConversation(null, 'start')
  lastHogAt = 0
  savingFrom = 0
  savingStart = 0

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // First: everything below that only speaks where a person reads it (checkLimits) asks this.
    isInteractive = e.isInteractive
    // State written before 0.12 has no auto fields: repaired before anything below reads them (read as off).
    const kept = await readState($, keepA)
    if (kept.auto === undefined || kept.pausePings === undefined) {
      await updateState($, keepA, k => ({ ...k, auto: k.auto ?? null, pausePings: k.pausePings ?? 0 }))
    }
    autoMs = kept.auto ?? null
    // State written before 0.13 has no agent time: counted from now, and the pane says since when.
    const totalsNow: Totals = await readState($, totalsA)
    if (totalsNow.busyMs === undefined && (await readState($, stepsA)).length > 0) {
      const since = await $.clock.now()
      await updateState($, totalsA, t => ({ ...t, busyMs: 0, busyTurns: 0, busySince: since }))
    }
    await loadTtlConfig($)
    await measureNow($)
    promptBase = await turnsNow($)
    await noteHistoryStart($)
    // A reload keeps the state, not the module's variables: /keepwarm auto carries on (repaired above).
    // session.start is the first event of every load: a fresh session warns from 0; a reload in a running
    // one (requests already counted, state kept) takes the level reached without a toast.
    budgetWarned = 0
    if ((await readState($, stepsA)).length > 0) {
      await settleBudget($)
      await checkLimits($, true)
      // A reload mid-conversation: the session state still holds its figures, but not its starting cost.
      const t: Totals = await readState($, totalsA)
      convo = { steps: t.mainSteps, main: t.main, coldCount: t.coldCount, coldWritten: t.coldWritten }
      convoUsdBase = null
    } else {
      startConversation((await readState($, measureA))?.usd ?? null, 'start')
    }
    // Hooks also run under -p and the SDK, where nothing draws (overview § Where mods run).
    if (e.isInteractive) {
      // Returning the promise lets a mock clock await the tick (test § Test a timer).
      $.clock.every(TICK_MS, () => tick($))
      // Soon after start, once the band has been drawn and said whether the session is fullscreen.
      $.clock.after(2_000, () => guarded($, 'auto-open', () => maybeAutoOpen($)))
    }
    try {
      await $.command.register({
        name: 'tokens',
        description: 'Prompt-cache and token dashboard – tabs: overview, context (what fills it), health (errors, cost rate); report copies a session summary',
        argumentHint: '[overview | context | health | report]',
      })
    } catch (error) {
      notRegistered($, 'tokens', error)
    }
    // Option keepwarm off: the two commands stay unregistered, and a keepwarm a reload left running stops.
    if (isKeepwarmOn) await registerKeepwarm($)
    else {
      const keep = await readState($, keepA)
      if (keep.until !== null || keep.auto !== null) await stopKeepWarm($)
    }

    return result
  })

  // /clear, /resume and /branch reset every $.state value and do not fire session.start again
  // (interface § Load a saved value again after /clear). Resume and fork also say how long ago the
  // last response was, so the countdown carries on.
  // A /clear ends the conversation; what it came to is put together here from the module's own figures
  // and shown once the new conversation starts. A real exit has no place to show anything.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear' && isInteractive) {
      try {
        pendingSummary = await conversationSummary($)
      } catch (error) {
        pendingSummary = null
        $.ui.log(`summary at /clear failed: ${cleanLabel(error instanceof Error ? error.message : String(error))}`, { to: 'debug' })
      }
    }

    return next(e)
  })

  on('classic.SessionStart', { source: ['clear', 'resume', 'fork'] }, async ($, e, next) => {
    if (e.source === 'clear' && pendingSummary !== null) {
      $.ui.toast(pendingSummary, { timeoutMs: 12_000 })
    }
    pendingSummary = null
    await loadTtlConfig($)
    await measureNow($)
    promptBase = await turnsNow($)
    await noteHistoryStart($)
    // A new transcript: no last main request to compare the next one with.
    lastMain = null
    await settleBudget($)
    // /keepwarm auto was switched on for the session: on again, waiting for the next answer.
    if (autoMs !== null && isInteractive) {
      const ms = autoMs
      await updateState($, keepA, k => ({ ...k, until: null, auto: ms, pausePings: 0 }))
    }
    startConversation((await readState($, measureA))?.usd ?? null, e.source === 'resume' || e.source === 'fork' ? e.source : 'start')
    if (e.source === 'resume' || e.source === 'fork') lastResumeAt = await $.clock.now()
    if ((e.source === 'resume' || e.source === 'fork') && e.seconds_since_last_response !== undefined) {
      if (e.prompt_cache_likely_expired !== undefined) await recordCheck($, !e.prompt_cache_likely_expired, 'resume')
      const now = await $.clock.now()
      // seconds_since_last_response counts from the last response's end; Claude Code's own verdict
      // prompt_cache_likely_expired wins over that clock (classic SessionStart input, types).
      const cache: CacheInfo = {
        lastAt: e.prompt_cache_likely_expired === true ? 0 : now - e.seconds_since_last_response * 1000,
        hitPct: null,
        contextTokens: e.context_tokens ?? 0,
        rewriteUsd: e.estimated_cache_write_usd ?? null,
        coldReason: e.prompt_cache_likely_expired === true ? 'resume' : null,
        idleBeforeMs: e.seconds_since_last_response * 1000,
      }
      await updateState($, cacheA, () => cache)
    }

    return next(e)
  })

  // Each model request: the four token counts as the API reported them (events § Follow a turn).
  // A keepwarm fork's own turn.step, if it raises one, skips this hook: 're-entry' covers a mods API call
  // by the mod's code outside its hooks, keepwarm's timer included (reference › next.error, v2.1.292+).
  // No real request is filtered out here, because a filter would drop requests that end during a ping.
  on('turn.step', async function* ($, e, next) {
    const isMain = e.agentId === undefined
    // Counted before the first await, so a turn.complete that follows cannot be overtaken.
    if (isMain) mainRequests += 1
    const open = openTurns[e.turnId]
    if (isMain && open !== undefined) openTurns = { ...openTurns, [e.turnId]: { ...open, requests: open.requests + 1 } }
    let result
    let startedAt = 0
    let before: CacheInfo | null = null
    let wasCold = false
    let prevMain: { model: string; effort?: string | number } | null = null
    let change: string | null = null
    try {
      startedAt = await $.clock.now()
      // Was the main cache already expired when this request started? (read before the request)
      before = isMain ? await readState($, cacheA) : null
      wasCold = before !== null && cacheStatus(before, startedAt, (await ttlNow($)).ms).kind === 'expired'
      if (isMain) {
        // At the moment the request goes out: a model or effort that splits a warm cache. /effort and
        // /fast fire no config.set and have no /config row (measured with 2.1.296), so this is the
        // earliest point; /model is caught before, at PreModelSwitch, and leaves the cache cold here.
        const now = { model: e.model, ...(e.effort !== undefined ? { effort: e.effort } : {}) }
        prevMain = lastMain
        change = requestChange(prevMain, now)
        lastMain = now
        if (change !== null && isInteractive && !wasCold && before !== null && before.lastAt > 0 && before.contextTokens >= COLD_MIN) {
          $.ui.toast(`This request re-writes ${short(before.contextTokens)} tokens to the cache: ${change}`, { timeoutMs: 10_000 })
        }
      }
      result = yield* next(e)
      // The cache's new start, before the counter below drops: a tick in between would otherwise read the
      // old start and ping a cache this request just touched. Rewritten in full further down.
      if (isMain && result.usage !== null) await updateState($, cacheA, c => (c === null ? c : { ...c, lastAt: startedAt }))
    } finally {
      if (isMain) mainRequests = Math.max(0, mainRequests - 1)
    }
    const usage = result.usage
    if (usage !== null) {
      const u: Usage4 = {
        input: usage.input_tokens,
        read: usage.cache_read_input_tokens,
        write: usage.cache_creation_input_tokens,
        output: usage.output_tokens,
      }
      if (e.agentId !== undefined) {
        await updateState($, totalsA, t => ({ ...t, sub: add(t.sub, u), subSteps: t.subSteps + 1 }))
        await countAgent($, e.agentId, u, usage.model)
      } else {
        // Cold by the clock AND by the counts (more written than read), so a wrong TTL assumption
        // cannot turn a warm request into a "cold" one. A request with no cache before it (session
        // start, after /compact or /clear) writes the cache for the first time: not a loss.
        const isCold = wasCold && before !== null && u.write >= COLD_MIN && u.read < u.write
        const kind = isCold ? ('cold' as const) : before === null ? ('first' as const) : undefined
        if (kind !== undefined) {
          brewedAt = await $.clock.now()
          // The café brews for BREW_MS; one redraw then, not the next 15-second tick.
          if (animations) $.clock.after(BREW_MS + 50, () => $.ui.invalidate('ui.render'))
        }
        await updateState($, stepsA, list => [...list, { ...u, at: startedAt, model: usage.model, ...(kind ? { kind } : {}) }].slice(-STEPS_KEPT))
        await updateState($, totalsA, t => ({ ...t, main: add(t.main, u), mainSteps: t.mainSteps + 1 }))
        convo = { ...convo, steps: convo.steps + 1, main: add(convo.main, u) }
        await rearmAuto($)
        // A warm cache re-written anyway: counted with the pause before it and its most likely cause, in
        // one write – the cause first, so the pane never pairs a new miss with the previous cause.
        if (isUnexpectedWrite(wasCold, before !== null && before.lastAt > 0, u)) {
          const lastIdleMs = before === null ? null : Math.max(0, startedAt - before.lastAt)
          const lastCause = await explainBreak($, before, startedAt, prevMain, e.model, e.effort, change)
          await updateState($, healthA, health => {
            const prev = health.unexpected ?? { count: 0, written: 0, lastAt: null, lastIdleMs: null }

            return { ...health, unexpected: { count: prev.count + 1, written: prev.written + u.write, lastAt: startedAt, lastIdleMs, lastCause } }
          })
        }
        await updateState($, cacheA, () => ({
          lastAt: startedAt,
          hitPct: hitPct(u),
          contextTokens: u.input + u.read + u.write + u.output,
          rewriteUsd: null,
          coldReason: null,
          idleBeforeMs: null,
        }))
        if (isCold && before !== null) {
          const cause: ColdWrite['cause'] = before.lastAt > 0 ? 'pause' : before.coldReason ?? 'model'
          const idleMs = cause === 'pause' ? startedAt - before.lastAt : before.idleBeforeMs
          const cold: ColdWrite = { at: startedAt, written: u.write, cause, idleMs }
          await updateState($, coldA, list => [...list, cold].slice(-20))
          await updateState($, totalsA, t => ({ ...t, coldCount: t.coldCount + 1, coldWritten: t.coldWritten + u.write }))
          convo = { ...convo, coldCount: convo.coldCount + 1, coldWritten: convo.coldWritten + u.write }
          const keep = await readState($, keepA)
          // A hint, not an action: switching keepwarm on by itself would spend quota unasked.
          // Only after a pause in this session: after a model switch or a resume, keepwarm could not have helped.
          // With /keepwarm auto on, this request has just moved its window (rearmAuto above), so no tip.
          if (cause === 'pause' && isInteractive && !(keep.until !== null && keep.until > startedAt)) {
            const tip = isKeepwarmOn ? ' – try /keepwarm before your next break, or /keepwarm auto' : ''
            $.ui.toast(`Cache was cold: ${short(u.write)} tokens re-written${tip}`, {
              timeoutMs: 10_000,
            })
          }
        }
      }
    }
    if (isMain) {
      // Why the request stopped, when not normally, and the tool calls the API ran itself
      // (events › Follow a turn: serverToolUses, v2.1.290+; no tool.call fires for these).
      const stop = result.stopReason
      const calls: ServerToolCall[] = (result.serverToolUses ?? []).map(t => ({
        name: t.name,
        ms: t.endedAt === undefined ? null : Math.max(0, t.endedAt - t.startedAt),
      }))
      if (!isNormalStop(stop) || calls.length > 0) {
        await updateState($, healthA, prev => {
          const serverTools = { ...prev.serverTools }
          for (const c of calls) {
            const sum = serverTools[c.name] ?? { count: 0, ms: 0 }
            serverTools[c.name] = { count: sum.count + 1, ms: sum.ms + (c.ms ?? 0) }
          }

          return {
            ...prev,
            stops: stop !== null && !isNormalStop(stop) ? bump(prev.stops, stop) : prev.stops,
            serverTools,
            lastServerTools: calls.length > 0 ? { at: startedAt, calls } : prev.lastServerTools,
          }
        })
      }
    }

    // Context, cost and limits after every main request, not only after the turn: a long turn shows
    // live figures, and a session budget warns while the turn runs.
    if (isMain) await refreshMeasure($)

    return result
  })

  // A turn ended on an error (settings hook event StopFailure, observed only): counted by kind,
  // the main conversation and subagents apart (agent_id is set for a subagent).
  on('classic.StopFailure', async ($, e, next) => {
    await updateState($, healthA, prev =>
      e.agent_id === undefined ? { ...prev, errors: bump(prev.errors, e.error) } : { ...prev, subErrors: bump(prev.subErrors, e.error) },
    )

    return next(e)
  })

  // The session cost when a turn starts, for the line under its answer. SessionCost.usd sums "every
  // priced API response this session" (types: SessionCost), so the line shows the cost added during the
  // turn: subagents it started count, as would any other priced call in that time (inferred, not stated).
  on('turn.start', async ($, e, next) => {
    let usd: number | null = null
    try {
      usd = (await $.session.usage()).cost?.usd ?? null
    } catch {
      usd = null
    }
    openTurns = { ...openTurns, [e.turnId]: { usd, requests: 0 } }
    // The café shows Claude at work.
    if (animations) $.ui.invalidate('ui.render')

    return next(e)
  })

  // A main turn has ended, also when aborted (events § Follow a turn; TurnCompleteInput.isAborted):
  // no main request runs any more. Resets the counter even if an aborted stream never reached its
  // finally above, so /keepwarm cannot stall silently. A returned text other than the answer is shown
  // beneath it (reference › Turns): one line with what the answer cost and how it hit the cache.
  on('turn.complete', async ($, e, next) => {
    const isMain = e.agentId === undefined
    if (isMain) mainRequests = 0
    // Agent time: the main turn's wall-clock length (TurnCompleteFields.durationMs, types), an interrupted
    // turn included – the time passed all the same. A subagent's turn runs inside a main one and is left
    // out, so nothing counts twice. Before every early return below: the line under the answer is optional.
    // A keepwarm ping adds nothing: an event raised inside the timer's $.model.fork call skips this mod's
    // hooks ('re-entry', reference › The hook function, next.error).
    if (isMain) {
      const ms = Number.isFinite(e.durationMs) ? Math.max(0, e.durationMs) : 0
      await updateState($, totalsA, t => ({ ...t, busyMs: (t.busyMs ?? 0) + ms, busyTurns: (t.busyTurns ?? 0) + 1 }))
    }
    const open = openTurns[e.turnId]
    const { [e.turnId]: _done, ...rest } = openTurns
    openTurns = rest
    if (animations) $.ui.invalidate('ui.render')
    const result = await next(e)
    // Only where a person reads it: under -p and the SDK nothing of Cache Meter's is drawn (README › Requirements).
    if (!isMain || !showTurnLine || !isInteractive || e.isAborted || !e.usage || open === undefined || open.requests === 0) return result
    let usd: number | null = null
    try {
      const now = (await $.session.usage()).cost?.usd ?? null
      usd = now === null || open.usd === null ? null : Math.max(0, now - open.usd)
    } catch {
      usd = null
    }
    const u: Usage4 = {
      input: e.usage.input_tokens,
      read: e.usage.cache_read_input_tokens,
      write: e.usage.cache_creation_input_tokens,
      output: e.usage.output_tokens,
    }

    const line = turnLine(u, open.requests, usd, isPlan(await readState($, measureA)))
    // A mod earlier in the chain may already have put its own line there: keep it, add this one.
    const theirs = result.text === e.answer || result.text === '' ? '' : `${result.text}\n`

    return { ...result, text: `${theirs}${line}` }
  })

  // After each tool call, with its result passed back unchanged: MCP calls by wire name (any loop), and
  // for the main conversation the size of the result as the model reads it (core's `text`, ToolCallResult)
  // under a short label. Only its length is kept, never the text; a deny or another mod's own answer
  // (no `text`) is skipped. Subagents' results stay in their own context, not the main one.
  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    if ('deny' in result && result.deny) return result
    if (e.tool.startsWith('mcp__')) await updateState($, healthA, health => ({ ...health, toolCalls: bump(health.toolCalls ?? {}, e.tool) }))
    if (e.agentId === undefined && typeof result.text === 'string') {
      const tokens = estimateTokens(result.text)
      const label = toolLabel(e.tool, e)
      const at = await $.clock.now()
      await updateState($, toolResultsA, prev => addToolResult(prev ?? NO_RESULTS, e.tool, label, tokens, at))
      // One large result is worth a word while it can still be acted on (compact, or read less next time).
      // At most one such toast per HOG_GAP_MS: ten large reads in a row are one word, not ten.
      if (isInteractive && isContextHog(tokens, (await readState($, measureA))?.window ?? 0) && at - lastHogAt >= HOG_GAP_MS) {
        lastHogAt = at
        $.ui.toast(hogNote(label, e.tool, tokens), { timeoutMs: 10_000 })
      }
    }

    return result
  })

  // Before a model switch Claude Code asks for confirmation while the cache is warm (prompt-caching ›
  // Switching models). A note with its own estimate and the time the cache has left; never a decision:
  // "ask" counts as a refusal on /config and SDK switches (hooks › PreModelSwitch decision control),
  // and a slow hook should not delay it, so only state reads and the clock.
  on('classic.PreModelSwitch', async ($, e, next) => {
    if (isInteractive && e.prompt_cache_warm && e.from_model !== e.to_model && e.context_tokens >= COLD_MIN) {
      const status = cacheStatus(await readState($, cacheA), await $.clock.now(), (await ttlNow($)).ms)
      const note = switchNote(e.context_tokens, e.estimated_cache_write_usd, e.pricing !== 'default', status.kind === 'warm' ? status.remaining : null)
      $.ui.toast(note, { timeoutMs: 12_000 })
    }

    return next(e)
  })

  // After each main-thread turn: context fill, rate limits, cost.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    const before = await readState($, measureA)
    // A summary reading after each turn: Claude Code estimates it locally and sends no request
    // (types: SessionUsageArgs). It gives the auto-compact point, the context map and the start time.
    let auto: { pct: number | null; isOff: boolean; isKnown: boolean } | null = null
    let startedAt: number | null = null
    let prompts: number | null = null
    try {
      const usage = await $.session.usage({ breakdown: 'summary' })
      if (before === null || before.autoCompactWindow !== e.context.window) auto = autoCompactOf(usage.context.breakdown, e.context.window)
      startedAt = usage.startedAt
      await mapContext($, usage.context.breakdown, 'summary')
    } catch (error) {
      auto = null
      logOnce($, 'context estimate after a turn', error)
    }
    prompts = await turnsNow($)
    const now = await $.clock.now()
    await updateState($, measureA, m => {
      const tokens = e.context.tokens ?? null
      const history =
        e.changed.includes('context') && tokens !== null ? [...(m?.history ?? []), tokens].slice(-12) : m?.history ?? []
      const measured: Measure = {
        percent: e.context.percent ?? null,
        tokens,
        window: e.context.window,
        autoCompactPct: auto ? auto.pct : m?.autoCompactPct ?? null,
        isAutoCompactOff: auto ? auto.isOff : m?.isAutoCompactOff ?? false,
        autoCompactWindow: auto ? (auto.isKnown ? e.context.window : 0) : m?.autoCompactWindow ?? 0,
        history,
        limits: e.rateLimits.map(l => ({ kind: l.kind, percentUsed: l.percentUsed, resetsAt: l.resetsAt })),
        usd: e.cost?.usd ?? m?.usd ?? null,
        startedAt: startedAt ?? m?.startedAt ?? null,
        prompts: prompts ?? m?.prompts ?? null,
        limitStart: nextLimitStarts(m?.limitStart ?? {}, e.rateLimits, now),
      }

      return measured
    })
    await checkWarnings($)

    return result
  })

  // A compaction replaces the prefix: the next request writes a fresh cache.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.trigger !== 'precompute' && e.agentId === undefined && !('skip' in result && result.skip)) {
      await resetCache($)
      // The summary replaces the tool results: the tally starts again.
      const at = await $.clock.now()
      await updateState($, toolResultsA, () => ({ ...NO_RESULTS, since: at }))
    }

    return result
  })

  // A real model switch starts a cold cache; the event carries the engine's own TTL and estimate.
  on('classic.PostModelSwitch', async ($, e, next) => {
    // Before the cache is set cold below: what Claude Code and Cache Meter each thought of it.
    await recordCheck($, e.prompt_cache_warm, e.source === 'resume' ? 'resume' : 'model')
    await updateState($, ttlA, () => e.cache_ttl)
    if (e.source !== 'resume' && e.from_model !== e.to_model) {
      const cold: CacheInfo = {
        lastAt: 0,
        hitPct: null,
        contextTokens: e.context_tokens,
        rewriteUsd: e.estimated_cache_write_usd,
        coldReason: 'model',
        idleBeforeMs: null,
      }
      await updateState($, cacheA, () => cold)
      await updateState($, measureA, m => (m === null ? m : { ...m, autoCompactWindow: 0 }))
    }

    return next(e)
  })

  // /tokens toggles. rows: the height asked for above the prompt, default a third (types: PaneOpenArgs.rows);
  // closeOnEscape: Esc at the idle, empty prompt closes it too. No focus: hotkeys would swallow typing.
  on('command.run', { command: 'tokens' }, async ($, e) => {
    // /tokens <tab> opens on that tab, or switches to it when the pane is open: no focus chord needed.
    const asked = (e.args ?? '').trim().toLowerCase()
    // /tokens report: the session's stats as Markdown on the clipboard (never the conversation); the pane is left as it is, and the
    // report never goes into the transcript (CommandRunResult.text is a transcript line).
    if (asked === 'report') return { text: await copyReport($) }
    const wanted = TABS.find(t => t === asked || (asked.length > 0 && t.startsWith(asked)))
    if (asked !== '' && wanted === undefined) return { text: 'Usage: /tokens [overview | context | health | report]' }
    const isOpen = (await $.ui.panes()).some(p => p.id === PANE)
    if (wanted !== undefined) {
      tab = wanted
      $.ui.invalidate('ui.render')
      if (isOpen) return { text: `Switched the pane to ${wanted}.` }
    }
    if (isOpen) {
      isDismissed = true
      await $.ui.close({ id: PANE })
      $.ui.invalidate('ui.render')

      return { text: 'Closed the "Tokens & Cache" pane.' }
    }
    // From about 114 terminal columns the body is wide enough for two columns, which needs fewer rows.
    const columns = e.presentation?.columns ?? 80
    const pane = { id: PANE, title: 'Tokens & Cache', rows: columns >= 114 ? 26 : 36 }
    // Docked beside a fullscreen transcript from 110 columns (types: CommandPresentation), the pane is a
    // sidebar: Esc only hands the keys back. Above the prompt Esc closes it (closeOnEscape takes only true).
    const isDock = e.presentation?.isFullscreen === true && columns >= DOCK_COLUMNS
    await $.ui.open(isDock ? pane : { ...pane, closeOnEscape: true })
    $.ui.invalidate('ui.render')

    // Above the prompt in a terminal: say why, and how it gets beside the chat. /tui is the terminal's.
    const tip = isDock || !(await $.session.surfaces()).includes('terminal') ? null : dockTip(e.presentation?.isFullscreen, columns, 'sentence')

    return {
      text: isDock
        ? 'Opened the "Tokens & Cache" sidebar. /tokens again closes it.'
        : `Opened the "Tokens & Cache" pane above the prompt. Esc at an empty prompt or /tokens again closes it.${tip === null ? '' : ` ${tip[0]!.toUpperCase()}${tip.slice(1)}.`}`,
    }
  })

  // The person closed the dashboard (its close mark or ctrl+x x): it stays closed this session.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') isDismissed = true
    // The band takes its Compact button back once the pane is gone.
    if (e.id === PANE) $.ui.invalidate('ui.render')

    return next(e)
  })

  // Above the prompt the pane is a glance: it takes rows from the transcript, so the person's next prompt
  // closes it (the band keeps the summary). Docked beside a fullscreen transcript it is a sidebar and stays.
  on('prompt.submit', async ($, e, next) => {
    // Back from a break: /keepwarm auto's window starts over (not for a mod's or a command's prompt).
    if (e.origin.kind === 'composer') {
      await rearmAuto($, true)
      // Back: what auto did meanwhile, once more where it is seen.
      if (autoNote !== null) {
        $.ui.toast(autoNote, { timeoutMs: 12_000 })
        autoNote = null
      }
    }
    if (e.origin.kind === 'composer' && seat === 'inline' && (await $.ui.panes()).some(p => p.id === PANE)) {
      await $.ui.close({ id: PANE })
      $.ui.invalidate('ui.render')
    }

    return next(e)
  })

  // Option keepwarm switched in /config: the change passes unchanged (`return next(e)`), and a moment later
  // the value the row holds then is applied – the types don't say when the writer runs relative to the
  // hook's return, and a refused change keeps the old value. Whether a /config change also reloads the
  // module is not documented and not measured; with a reload, register and session.start run again with
  // the new value, which ends in the same place.
  on('config.set', ($, e, next) => {
    // The row's owner is `provider` (types: pinned); without one – the test kit passes key and value
    // only – the key's `<plugin>.` part names it.
    const owner = e.provider?.plugin ?? e.key.slice(0, e.key.lastIndexOf('.'))
    if (e.key.endsWith('.keepwarm') && owner.split('@')[0] === $.plugin.name) $.clock.after(1_000, () => applyKeepwarmOption($))

    return next(e)
  })

  // Option keepwarm off: this plugin's two commands leave the typeahead and /help; typed in full they still
  // reach the command.run hooks (types: CommandDescribeInput.isHidden). Another plugin's /keepwarm stays.
  on('command.describe', ($, e, next) => {
    const isOwn = (e.command === 'keepwarm' || e.command === 'keepwarm-auto') && e.provider?.plugin.split('@')[0] === $.plugin.name

    return !isKeepwarmOn && isOwn ? next({ ...e, isHidden: true }) : next(e)
  })

  on('command.run', { command: 'keepwarm' }, async ($, e, next) => {
    if (!isKeepwarmOn) {
      // Off: another plugin's /keepwarm is theirs alone. This one's may still be registered (switched off
      // mid-session – a command cannot be unregistered, types: $.command), so it says how to switch it on.
      if ((await otherKeepwarmOwner($)) !== null) return next(e)

      return { text: KEEPWARM_OFF }
    }
    const c = parseKeepCommand(e.args)
    // Another plugin's /keepwarm, still there (it may have gone since the start)?
    if (otherKeepwarm !== null) otherKeepwarm = await otherKeepwarmOwner($)
    const usage = 'Usage: /keepwarm [10m … 8h | auto [10m … 8h] | off] – 2h when left out.'
    // Words this /keepwarm does not know may be the other plugin's own subcommands: passed on to it.
    if (c === undefined) return otherKeepwarm !== null ? answerOrFallback(next(e), usage) : { text: usage }
    if (c.mode === 'off') {
      const own = await stopKeepWarm($)
      if (otherKeepwarm === null) return { text: own }
      // Off for both: the other plugin's keepwarm would ping on otherwise.
      const theirs = await answerOrFallback(next(e), '')

      return { text: theirs.text ? `${own}\n${theirs.text}` : own }
    }
    if (!isPersonsCommand(e)) return { text: NOT_YOURS }
    const text = c.mode === 'auto' ? await startAuto($, c.ms) : await startKeepWarm($, c.ms)

    return { text: otherKeepwarm !== null ? `${text}\n(This is Cache Meter's keepwarm – ${otherKeepwarm} has a /keepwarm too.)` : text }
  })

  // The same as /keepwarm auto, as a command of its own so the typeahead lists it beside /keepwarm.
  on('command.run', { command: 'keepwarm-auto' }, async ($, e) => {
    if (!isKeepwarmOn) return { text: KEEPWARM_OFF }
    // Its own name: `off` here always reaches Cache Meter, whichever mod answers /keepwarm first.
    if (e.args.trim().toLowerCase() === 'off') return { text: await stopKeepWarm($) }
    const c = parseKeepCommand(`auto ${e.args}`)
    if (c === undefined || c.mode !== 'auto') return { text: 'Usage: /keepwarm-auto [10m … 8h | off] – breaks up to 2h when left out.' }
    if (!isPersonsCommand(e)) return { text: NOT_YOURS }

    return { text: await startAuto($, c.ms) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // What the mods after this one draw: kept beneath this row (interface § Pick where to draw › Band).
    const theirs = await next(e)
    if (e.viewport?.isFullscreen === true) isFullscreenSeen = true
    if (e.props.hasSurvey) return theirs
    const measure = await readState($, measureA)
    const cache = await readState($, cacheA)
    const keep = await readState($, keepA)
    const ttl = await ttlNow($)
    const now = await $.clock.now()
    const status = cacheStatus(cache, now, ttl.ms)
    const { Box, Button, Text } = $.ui.resolve(e)
    const cols = e.props.bodyColumns

    const percent = measure?.percent ?? null
    const auto = measure?.autoCompactPct ?? null
    const isKeeping = keep.until !== null && keep.until > now
    const isLow = status.kind === 'warm' && status.remaining <= ttl.ms * PING_SHARE
    const sky = percent === null ? null : forecast(percent, auto)
    // Ctrl+X Tab moves the keyboard into the band first, then to each open pane (keybindings ›
    // abovePrompt:focus): with the pane open its own Compact (c) does the job, and a band without a
    // control lets the first Ctrl+X Tab reach the pane's tabs.
    const isPaneOpen = (await $.ui.panes()).some(p => p.id === PANE && p.isPlaced)
    const showButton = !e.props.isWorking && !isPaneOpen

    // Every segment's width, so the row never wraps (AbovePrompt.bodyColumns).
    const label = status.kind === 'warm' ? remainingLabel(status.remaining) : status.kind === 'empty' ? 'empty' : 'expired'
    const hit = cache === null || cache.hitPct === null ? '–' : `${cache.hitPct}%`
    const pct = percent === null ? '–' : `${percent}%`
    const autoText = measure?.isAutoCompactOff ? ' (auto-compact off)' : auto === null ? '' : ` (auto-compact ${auto}%)`
    const rewriteTokens = measure?.tokens ?? cache?.contextTokens ?? 0
    const rewriteText =
      status.kind === 'expired' && cache !== null && rewriteTokens > 0
        ? ` · rewrite ${cache.rewriteUsd !== null ? `≈ $${cache.rewriteUsd.toFixed(2)}` : `≈ ${short(rewriteTokens)} tok`}`
        : ''
    // The last stretch of a warm cache, keepwarm off: a button starts the same 2h run as the pane's. Only
    // where Compact may show (not mid-answer, not with the pane open – it has its own), and only where
    // keepwarm can start (one-hour TTL). No hotkey: a digit one would also fire from an empty prompt
    // (reference › Elements), and a press spends quota. Click it, or Ctrl+X Tab and Enter.
    const canKeepHere = isKeepwarmOn && isInteractive && showButton && isLow && !isKeeping && keep.auto === null && ttl.ms >= HOUR
    const keepButtonWidth = canKeepHere ? ' [ Keep warm ]'.length : 0
    const base =
      '● cache '.length +
      label.length +
      (isKeeping ? 2 : 0) +
      1 +
      hit.length +
      ' hit · '.length +
      (sky ? 2 : 0) +
      'context '.length +
      pct.length +
      (showButton ? '[ Compact ]'.length + 1 : 0)
    // Claude Code's own cost figure, the one /cost shows: on a subscription a comparison value (what an
    // API key would pay), on an API key or a cloud provider real spend. Hidden at $0.00.
    const usd = measure?.usd ?? null
    const costWord = isPlan(measure) ? 'API value' : 'spent'
    const costText =
      usd === null || (usd < 0.005 && budget <= 0)
        ? ''
        : budget > 0
          ? ` · ${costWord} $${usd.toFixed(2)} of $${budget.toFixed(2)}`
          : ` · ${costWord} $${usd.toFixed(2)}`
    const costColor = budget > 0 && usd !== null ? ({ 100: 'error', 80: 'warning', 0: undefined } as const)[budgetLevel(usd, budget)] : undefined
    // The last stretch pulses (the dot, once a second); a keepwarm ping flashes for a few seconds.
    const isBeating = heartbeat !== null && heartbeat.until > now
    const beatText = isBeating && heartbeat !== null ? ` · ping ok · ${short(heartbeat.read)} read` : ''
    const isDim = isLow && Math.floor(now / 1_000) % 2 === 1
    // The cache is cold anyway: compacting now loses no warm cache (it still reads the context once).
    const compactText = status.kind === 'expired' && showButton && percent !== null && percent >= COMPACT_HINT_PCT ? ' · cold: good time to' : ''
    const minBar = 6
    const showRewrite = rewriteText !== '' && base + rewriteText.length + autoText.length + minBar < cols
    const showAuto = autoText !== '' && base + autoText.length + (showRewrite ? rewriteText.length : 0) + minBar < cols
    // Dropped early when the row gets narrow – only the heartbeat and the compact note go before it; after it
    // the re-write hint, the auto-compact point, then the bar.
    const showCost =
      costText !== '' && base + costText.length + (showAuto ? autoText.length : 0) + (showRewrite ? rewriteText.length : 0) + minBar < cols
    const showBeat =
      beatText !== '' && base + beatText.length + (showAuto ? autoText.length : 0) + (showCost ? costText.length : 0) + minBar < cols
    const showCompact =
      compactText !== '' &&
      base + compactText.length + (showAuto ? autoText.length : 0) + (showRewrite ? rewriteText.length : 0) + (showCost ? costText.length : 0) + minBar < cols
    // Dropped first of all when the row is narrow.
    const showKeep =
      keepButtonWidth > 0 &&
      base +
        keepButtonWidth +
        (showAuto ? autoText.length : 0) +
        (showRewrite ? rewriteText.length : 0) +
        (showCost ? costText.length : 0) +
        (showCompact ? compactText.length : 0) +
        (showBeat ? beatText.length : 0) +
        minBar <
        cols
    const free =
      cols -
      base -
      (showKeep ? keepButtonWidth : 0) -
      (showAuto ? autoText.length : 0) -
      (showRewrite ? rewriteText.length : 0) -
      (showCost ? costText.length : 0) -
      (showCompact ? compactText.length : 0) -
      (showBeat ? beatText.length : 0) -
      1
    const cells = free >= minBar ? Math.min(20, free) : 0
    const lit = status.kind === 'warm' ? litCells(status.remaining, ttl.ms, cells) : 0

    const mine = (
      <Box flexDirection="row">
        <Text color={status.kind === 'warm' ? (isLow ? 'warning' : 'success') : 'error'} dimColor={isDim}>
          ●{' '}
        </Text>
        <Text dimColor>cache </Text>
        <Text color={status.kind === 'warm' ? (isLow ? 'warning' : 'success') : 'error'} bold={status.kind === 'warm'}>
          {label}
        </Text>
        {isKeeping && (
          <Text color="success" bold={isBeating}>
            {' '}↻
          </Text>
        )}
        <Text> </Text>
        {cells > 0 && <Text color={isLow ? 'warning' : 'success'}>{'■'.repeat(lit)}</Text>}
        {cells > 0 && <Text color="inactive">{'■'.repeat(cells - lit)}</Text>}
        {cells > 0 && <Text> </Text>}
        <Text bold color={hitColor(cache?.hitPct ?? null)}>
          {hit}
        </Text>
        <Text dimColor> hit · </Text>
        {sky && <Text color={sky.color}>{sky.icon} </Text>}
        <Text dimColor>context </Text>
        <Text bold>{pct}</Text>
        {showAuto && <Text dimColor>{autoText}</Text>}
        {showCost && (
          <Text dimColor={costColor === undefined} color={costColor}>
            {costText}
          </Text>
        )}
        {showBeat && <Text color="success">{beatText}</Text>}
        {showRewrite && (
          <Text color={status.kind === 'expired' ? 'warning' : 'claude'} wrap="truncate-end">
            {rewriteText}
          </Text>
        )}
        {showCompact && <Text color="claude">{compactText}</Text>}
        {showKeep && <Text> </Text>}
        {showKeep && <Button key="keepwarm-band" label="Keep warm" onPress={() => pressKeepWarm($, 2 * HOUR)} />}
        {showButton && <Text> </Text>}
        {showButton && <Button key="compact" label="Compact" onPress={() => compactNow($)} />}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {mine}
        {theirs}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const elements = $.ui.resolve(e)
    const { Box, Button, Text } = elements
    // Since 2.1.341 also `full` and, on the desktop app, `widget`: "Treat any other value as dock" (types:
    // Pane.placement). Only `inline` sits above the prompt, which is all `seat` is asked for.
    seat = e.props.placement === 'inline' ? 'inline' : 'dock'
    // Raster (colored cells) is drawn by the terminal only (reference › Elements); elsewhere text.
    const Raster = 'Raster' in elements ? elements.Raster : null
    // Client (a surface module's region) is drawn by the terminal and the Desktop app (reference › Elements).
    // Written as h('Client', …) with its module as one fixed string, the form the directory reads off the
    // source to know which file loads there.
    const hasClient = e.surface === 'terminal' || e.surface === 'desktop'
    const steps = await readState($, stepsA)
    const totals: Totals = await readState($, totalsA)
    const measure = await readState($, measureA)
    const cache = await readState($, cacheA)
    const keep: KeepWarm = await readState($, keepA)
    const colds = await readState($, coldA)
    const map = await readState($, contextMapA)
    const health: Health = await readState($, healthA)
    const agents = await readState($, agentsA)
    const results: ToolResults = (await readState($, toolResultsA)) ?? NO_RESULTS
    const ttl = await ttlNow($)
    const now = await $.clock.now()
    const status = cacheStatus(cache, now, ttl.ms)

    // Three widths: a narrow dock (about 48 body columns beside a 120-column terminal) drops the
    // secondary text; from 110 the cards sit in two columns, so the pane also needs fewer rows.
    const cols = e.props.bodyColumns
    const tier = cols < 64 ? 'narrow' : cols < 110 ? 'medium' : 'wide'
    const left = tier === 'wide' ? Math.floor((cols - 1) / 2) : cols
    const rightW = tier === 'wide' ? cols - 1 - left : cols
    // A card has a round border and one column of padding on each side: 4 columns of chrome.
    const leftIn = Math.max(16, left - 4)
    const rightIn = Math.max(16, rightW - 4)
    const fullIn = Math.max(16, cols - 4)

    // A row label: a dim name in an 11-column field (Health rows, the Overview's Cold and plan limits).
    const label = (text: string) => <Text dimColor>{text.padEnd(11)}</Text>
    // A row that never cuts a figure off: its parts joined by `sep`, and what does not fit goes to further
    // lines under the value (packParts) – the label on the first line only. `lead` and `tail` are dim
    // words that belong to the part (`agent time ` before a time, ` API value` after a cost); a part split
    // because it is wider than a line by itself is drawn whole in its own style. `sepColor` colours the
    // separator where the row's state does (a warning, a success).
    type Part = { text: string; lead?: string; tail?: string; bold?: boolean; color?: ThemeKey; dim?: boolean }
    const dimPart = (text: string): Part => ({ text, dim: true })
    const packed = (key: string, rowLabel: string | null, parts: readonly Part[], width: number, sep = ' · ', sepColor?: ThemeKey) => {
      const indent = rowLabel === null ? 0 : 11
      const whole = (pt: Part) => `${pt.lead ?? ''}${pt.text}${pt.tail ?? ''}`
      const lines = packParts(
        parts.map(pt => (pt.text === '' ? '' : whole(pt))),
        width - indent,
        sep,
      )

      return lines.map((pieces, li) => (
        <Text key={`${key}-${li}`} wrap="truncate-end">
          {rowLabel !== null && (li === 0 ? label(rowLabel) : <Text>{' '.repeat(indent)}</Text>)}
          {/* Flat, no wrapper per part: a part's own Text carries its colour. */}
          {pieces.flatMap((piece, j) => {
            const pt = parts[piece.part]!
            const style = { bold: pt.bold, color: pt.color, dimColor: pt.dim }
            const k = `${key}-${li}-${j}`
            const out = j > 0 ? [<Text key={`${k}-sep`} color={sepColor} dimColor={sepColor === undefined}>{sep}</Text>] : []
            if (piece.text !== whole(pt)) {
              out.push(<Text key={k} {...style}>{piece.text}</Text>)

              return out
            }
            if (pt.lead !== undefined) out.push(<Text key={`${k}-lead`} dimColor>{pt.lead}</Text>)
            out.push(<Text key={k} {...style}>{pt.text}</Text>)
            if (pt.tail !== undefined) out.push(<Text key={`${k}-tail`} dimColor>{pt.tail}</Text>)

            return out
          })}
        </Text>
      ))
    }

    // A one-row meter: Raster cells in the terminal, the same runs as colored text elsewhere.
    const gauge = (key: string, width: number, fraction: number, fill: number, theme: string, marks: readonly Mark[] = [], shineAt: number | null = null) => {
      const runs = meterRuns(width, fraction, marks)
      const cells = meterCells(runs, fill, marks)

      return Raster ? (
        <Raster key={key} columns={width} rows={1} cells={rasterCells(shineAt === null ? cells : shineCells(cells, shineAt))} />
      ) : (
        <Text wrap="truncate-end">
          {runs.map(r => (
            <Text color={r.role === 'fill' ? theme : r.role === 'track' ? 'inactive' : marks[r.role]?.theme}>{r.text}</Text>
          ))}
        </Text>
      )
    }

    // --- cache --------------------------------------------------------------------------------
    const isWarm = status.kind === 'warm'
    const isLow = isWarm && status.remaining <= ttl.ms * PING_SHARE
    const stateColor = isWarm ? (isLow ? 'warning' : 'success') : 'error'
    const remaining = isWarm ? status.remaining : 0
    const isSeconds = isWarm && remaining < 60_000
    const number = isWarm ? String(Math.ceil(remaining / (isSeconds ? 1000 : 60_000))) : '--'
    const digits = tall(number)
    // A new minute on the Overview flashes the digits once (option animations): not on the first
    // draw, after a reload, on another tab, nor while the last minute counts seconds.
    const minuteNow = animations && tab === 'overview' && isWarm && !isSeconds ? number : null
    if (minuteNow !== null && shownMinute !== null && minuteNow !== shownMinute) {
      flashUntil = now + FLASH_MS
      shineStart = now
      animate($, now + Math.max(FLASH_MS, SHINE_MS) + 50, now)
    }
    shownMinute = minuteNow
    const isFlash = minuteNow !== null && now < flashUntil
    const lastAt = cache !== null && cache.lastAt > 0 ? cache.lastAt : null
    const stateWord = isWarm ? 'WARM' : status.kind === 'empty' ? 'EMPTY' : 'EXPIRED'
    const stateNote = isWarm
      ? ` · ${isSeconds ? 's' : 'min'} left${lastAt === null || tier === 'narrow' ? '' : ` · until ${hhmm(lastAt + ttl.ms)}`}`
      : status.kind === 'empty'
        ? ' · waiting for the first answer'
        : lastAt === null
          ? ''
          : ` · since ${hhmm(lastAt + ttl.ms)}`
    const sessionHit = hitPct(totals.main)
    const rewriteTokens = measure?.tokens ?? cache?.contextTokens ?? 0
    const stake =
      cache?.rewriteUsd != null ? `$${cache.rewriteUsd.toFixed(2)} (${short(rewriteTokens)} tokens)` : `${short(rewriteTokens)} tokens`
    // Keepwarm pings once PING_SHARE of the TTL is left: the marker shows that point on the countdown.
    const canKeep = isKeepwarmOn && isInteractive && isWarm && ttl.ms >= HOUR
    const isKeeping = keep.until !== null && keep.until > now
    const pingMarks: Mark[] = canKeep || isKeeping ? [{ at: markAt(PING_SHARE, leftIn), color: 0xd97757, theme: 'claude' }] : []

    const cacheCard = (
      <Box borderStyle="round" borderColor={stateColor} paddingX={1} flexDirection="column">
        <Box flexDirection="row">
          <Box flexDirection="column">
            {digits.map(row => (
              <Text color={isFlash ? 'text' : stateColor} bold>
                {row}
              </Text>
            ))}
          </Box>
          <Box flexDirection="column" marginLeft={2} flexShrink={1}>
            <Text wrap="truncate-end">
              <Text color={stateColor} bold>
                {stateWord}
              </Text>
              <Text dimColor>{stateNote}</Text>
            </Text>
            <Text wrap="truncate-end">
              <Text dimColor>hit </Text>
              <Text bold color={hitColor(cache?.hitPct ?? null)}>
                {cache?.hitPct == null ? '–' : `${cache.hitPct}%`}
              </Text>
              {tier !== 'narrow' && <Text dimColor> last · </Text>}
              {tier !== 'narrow' && (
                <Text bold color={hitColor(sessionHit)}>
                  {sessionHit === null ? '–' : `${sessionHit}%`}
                </Text>
              )}
              {tier !== 'narrow' && <Text dimColor> session</Text>}
            </Text>
            <Text dimColor wrap="truncate-end">
              TTL {ttl.label}
              {tier === 'narrow' ? '' : ` · ${ttl.source}`}
            </Text>
          </Box>
        </Box>
        {gauge(
          'countdown',
          leftIn,
          isWarm ? remaining / ttl.ms : 0,
          isWarm ? (isLow ? FILL.low : FILL.warm) : FILL.cold,
          stateColor,
          pingMarks,
          // The shine runs once across the bar with the minute flash.
          minuteNow !== null && now < shineStart + SHINE_MS ? Math.floor(progress(shineStart, now, SHINE_MS) * (leftIn + 2)) - 1 : null,
        )}
        {status.kind === 'expired' && rewriteTokens > 0 && (
          <Text color="warning" wrap="truncate-end">
            next message re-writes ≈ {stake}
          </Text>
        )}
        {isWarm &&
          rewriteTokens > 0 &&
          packed(
            'expiry',
            null,
            [
              { text: `expiry costs a re-write of ≈ ${stake}`, dim: true },
              dimPart(pingMarks.length > 0 && tier !== 'narrow' ? '┃ keepwarm pings here' : ''),
            ],
            leftIn,
          )}
      </Box>
    )

    // --- keepwarm -----------------------------------------------------------------------------
    const pingIn = isWarm ? Math.max(0, remaining - ttl.ms * PING_SHARE) : 0
    const isAutoOn = keep.auto !== null
    const isSpinning = isKeeping && animations && hasClient
    const keepCard = (
      <Box borderStyle="round" borderColor="claude" borderDimColor={!isKeeping && !isAutoOn} paddingX={1} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          {/* While keepwarm runs the arrow turns (option animations), in a Client of its own. */}
          <Box flexDirection="row" flexShrink={1}>
            {isSpinning && h('Client', { key: 'keep-spin', module: './spin.tsx', width: 1 })}
            <Text wrap="truncate-end">
              <Text color="claude" bold>
                {`${isSpinning ? ' ' : '↻ '}Keepwarm${isAutoOn ? ' auto' : isKeeping ? ' on' : ''}`}
              </Text>
              <Text dimColor>
                {isAutoOn
                  ? ` · breaks up to ${durationLabel(keep.auto ?? 0)}`
                  : isKeeping && keep.until !== null
                    ? ` until ${hhmm(keep.until)}`
                    : ` off${keep.pings > 0 && tier !== 'narrow' ? ` · last run ${keep.pings} pings` : ''}`}
              </Text>
            </Text>
          </Box>
          {isKeeping || isAutoOn ? (
            <Button key="keepwarm-stop" plain hotkey="s" onPress={() => pressKeepWarm($, null)}>
              <Text color="claude" bold>
                Stop
              </Text>
            </Button>
          ) : (
            canKeep && (
              <Button key="keepwarm-start" plain hotkey="w" onPress={() => pressKeepWarm($, 2 * HOUR)}>
                <Text color="claude" bold>
                  Keep warm 2h
                </Text>
              </Button>
            )
          )}
        </Box>
        <Text dimColor wrap="wrap">
          {isAutoOn
            ? isKeeping
              ? `${keep.pausePings}/${MAX_PINGS} pings this break · ${keep.pings} in all · next if away ~${remainingLabel(pingIn)}`
              : 'Waiting for the next answer.'
            : isKeeping
            ? `${keep.pings}/${MAX_PINGS} pings · ${short(keep.readTokens)} read · next ~${remainingLabel(pingIn)}`
            : !isKeepwarmOn
              ? 'Off in /config (option Keepwarm).'
              : canKeep
              ? 'Break ahead? A ping reads at ≤ 1/20 of a re-write.'
              : !isInteractive
                ? 'Interactive sessions only.'
                : ttl.ms < HOUR
                  ? `Not worth it at a ${ttl.label} TTL.`
                  : 'Available once the cache is warm.'}
        </Text>
      </Box>
    )

    // --- context ------------------------------------------------------------------------------
    const percent = measure?.percent ?? null
    const auto = measure?.autoCompactPct ?? null
    const autoMarks: Mark[] = auto === null ? [] : [{ at: markAt(auto / 100, rightIn), color: 0xff6b81, theme: 'error' }]
    const promptsLeft = measure === null || measure.isAutoCompactOff ? null : compactForecast(measure.history, auto, measure.window)
    const contextCard = (
      <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Text wrap="truncate-end">
            <Text color="claude" bold>
              Context{' '}
            </Text>
            <Text bold>{percent === null ? '–' : `${percent}%`}</Text>
          </Text>
          <Text dimColor>{measure?.tokens == null ? '' : `${short(measure.tokens)} / ${short(measure.window)}`}</Text>
        </Box>
        {gauge('context', rightIn, (percent ?? 0) / 100, FILL.context, 'suggestion', autoMarks)}
        <Box flexDirection="row" justifyContent="space-between">
          <Text wrap="truncate-end">
            {auto !== null && <Text color="error">┃</Text>}
            <Text dimColor>
              {measure?.isAutoCompactOff ? 'auto-compact off' : auto === null ? 'auto-compact unknown' : ` auto-compact ${auto}%`}
            </Text>
            {promptsLeft !== null && (
              <Text color={promptsLeft <= 3 ? 'warning' : undefined} dimColor={promptsLeft > 3}>
                {promptsLeft === 0 ? ' · at the next prompt' : ` · in ≈ ${plural(promptsLeft, 'prompt')} at this pace`}
              </Text>
            )}
          </Text>
          <Text dimColor>{tier !== 'narrow' && measure !== null && measure.history.length > 2 ? `trend ${sparkline(measure.history)}` : ''}</Text>
        </Box>
      </Box>
    )

    // --- session ------------------------------------------------------------------------------
    // What caching saved: every input token at the base price against what reads and writes cost,
    // with the last request's model and the current TTL for the whole session (docs/how-it-works.md › What caching saved).
    const saving = cacheSaving(totals.main, readMultiplier(steps.at(-1)?.model ?? ''), writeMultiplier(ttl.ms))
    // Cost and saving count to a new value on the Overview (option animations): from what was on screen
    // – mid-count too – to the new figure; not on the first draw, after a reload or on another tab.
    const isCounting = animations && tab === 'overview'
    const usdNow = measure?.usd ?? null
    if (isCounting && usdNow !== null && shownUsd !== null && usdNow !== shownUsd) {
      usdFrom = tween(usdFrom, shownUsd, progress(usdStart, now, COUNT_MS))
      usdStart = now
      animate($, now + COUNT_MS + 50, now)
    }
    shownUsd = isCounting ? usdNow : null
    const usdShown = usdNow === null || !isCounting || now >= usdStart + COUNT_MS ? usdNow : tween(usdFrom, usdNow, progress(usdStart, now, COUNT_MS))
    if (!isCounting || usdNow === null) usdFrom = usdNow ?? 0
    if (isCounting && saving !== null && shownSaving !== null && saving !== shownSaving) {
      savingFrom = tween(savingFrom, shownSaving, progress(savingStart, now, COUNT_MS))
      savingStart = now
      animate($, now + COUNT_MS + 50, now)
    }
    shownSaving = isCounting ? saving : null
    const savingShown =
      saving === null || !isCounting || now >= savingStart + COUNT_MS ? saving : Math.round(tween(savingFrom, saving, progress(savingStart, now, COUNT_MS)))
    if (!isCounting || saving === null) savingFrom = saving ?? 0
    const errorCount = Object.values(health.errors).reduce((a, n) => a + n, 0)
    const stopCount = Object.values(health.stops).reduce((a, n) => a + n, 0)
    const issues = [
      errorCount > 0 ? plural(errorCount, 'API error') : '',
      stopCount > 0 ? plural(stopCount, 'unusual stop') : '',
    ]
      .filter(Boolean)
      .join(' · ')
    const limits = measure?.limits ?? []
    // Name (11) + bar + ' 100%' (5) + ' · resets Mon 17:10' (19): the bar takes what the column leaves.
    const limitBar = Math.max(6, Math.min(24, rightIn - 35))
    // Agent time: summed in turn.complete; state an older version wrote has no such fields (read as 0).
    const busyMs = totals.busyMs ?? 0
    const busyTurns = totals.busyTurns ?? 0
    // Since when agent time counts, when not since the session's start: a relaunch with history, or an update
    // to 0.13 mid-conversation (busySince). Unknown prompt history (promptBase null) gives no share either.
    const busyFrom = historySince ?? totals.busySince ?? null
    const isWholeSession = busyFrom === null && promptBase !== null
    // Prompts and their cost as the Health tab counts them ($.session.turns(), Claude Code's cost figure);
    // the time per prompt over the turns that time was measured on, which /clear resets with it.
    const promptCount = measure?.prompts ?? null
    const perPrompt = [
      measure?.usd != null && promptCount ? `${isPlan(measure) ? '≈ ' : ''}$${(measure.usd / promptCount).toFixed(2)}` : '',
      busyTurns > 0 ? clockLabel(busyMs / busyTurns) : '',
    ]
      .filter(Boolean)
      .join(' and ')
    const sessionCard = (
      <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Box flexShrink={0} marginRight={1}>
            <Text color="claude" bold>
              Session
            </Text>
          </Box>
          {saving !== null && savingShown !== null && (
            <Text bold color={savingShown >= 0 ? 'success' : 'warning'} wrap="truncate-end">
              {savingShown >= 0 ? `cache saved ${savingShown}%${tier === 'narrow' ? '' : ' of input cost'}` : `cache cost +${-savingShown}%`}
            </Text>
          )}
        </Box>
        {packed('usage', null, usageParts(totals.main).map(dimPart), rightIn)}
        {packed(
          'requests',
          null,
          [
            { text: `${totals.mainSteps} requests${historySince === null ? '' : ` since ${hhmm(historySince)}`}`, dim: true },
            {
              text: usdShown === null ? '–' : `${isPlan(measure) ? '≈ ' : ''}$${usdShown.toFixed(2)}`,
              bold: true,
              tail: measure?.usd == null ? undefined : costLabel(measure, tier !== 'narrow'),
            },
          ],
          rightIn,
        )}
        {busyTurns > 0 &&
          packed(
            'agent-time',
            null,
            [
              { text: promptCount ? plural(promptCount, 'prompt') : '', dim: true },
              // Kept in $.state: /clear, /resume, /branch and a relaunch start it over, as the requests above.
              { lead: 'agent time ', text: clockLabel(busyMs), bold: true, tail: busyFrom === null ? undefined : ` since ${hhmm(busyFrom)}` },
              { text: perPrompt === '' ? '' : `⌀ ${perPrompt} per prompt`, dim: true },
            ],
            rightIn,
          )}
        {totals.subSteps > 0 &&
          packed(
            'subagents',
            null,
            [
              ...usageParts(totals.sub).map((text, i) => ({ ...dimPart(text), lead: i === 0 ? 'subagents ' : undefined })),
              dimPart(plural(totals.subSteps, 'request')),
            ],
            rightIn,
          )}
        {issues !== '' &&
          packed(
            'issues',
            null,
            [
              { text: issues, color: 'warning' },
              { text: 'see 3: Health', color: 'warning' },
            ],
            rightIn,
            ' – ',
            'warning',
          )}
        {totals.mainSteps === 0 ? null : colds.length === 0 ? (
          <Text wrap="truncate-end">
            <Text dimColor>{'Cold       '}</Text>
            <Text color="success">None – warm for every request.</Text>
          </Text>
        ) : (
          <Box flexDirection="column">
            {packed(
              'cold-total',
              'Cold',
              [
                { text: `Total ${totals.coldCount}× · ${short(totals.coldWritten)} tokens`, color: 'warning', bold: true },
                dimPart(isKeepwarmOn && colds.some(c => c.cause === 'pause') ? '/keepwarm before a break prevents this' : ''),
                dimPart(totals.coldCount > 3 ? 'showing the last 3' : ''),
              ],
              rightIn,
            )}
            {colds.slice(-3).map((c, i) =>
              packed(
                `cold-${i}`,
                '',
                [
                  dimPart(hhmm(c.at)),
                  { text: short(c.written), color: 'warning', tail: ' re-written' },
                  {
                    text:
                      c.cause === 'model'
                        ? '(after a model switch)'
                        : c.cause === 'resume'
                          ? `(after resume${c.idleMs === null ? '' : `, ${duration(c.idleMs)} idle`})`
                          : `after ${duration(c.idleMs ?? 0)} idle`,
                    dim: true,
                  },
                ],
                rightIn,
                ' ',
              ),
            )}
          </Box>
        )}
        {limits.length === 0 &&
          packed(
            'no-limits',
            null,
            [
              dimPart('Plan limits: no reading'),
              dimPart('(no subscription, or no answer yet)'),
            ],
            rightIn,
            ' ',
          )}
        {limits.map(l => {
          const used = Math.max(0, Math.min(limitBar, Math.round((l.percentUsed / 100) * limitBar)))
          const full = limitForecast(measure?.limitStart?.[l.kind], l.percentUsed, now, l.resetsAt)

          const resets = l.resetsAt ? ` · resets ${resetLabel(l.resetsAt)}` : ''
          const fullText = full === null ? '' : `full ≈ ${hhmm(full)} at this pace`
          // The row as drawn: label (11), bar, ' 100%' (5), resets; the forecast needs ' · ' more.
          const rowW = 11 + limitBar + 5 + widthOf(resets)
          const isOwnLine = fullText !== '' && rowW + widthOf(` · ${fullText}`) > rightIn

          return (
            <Box key={`limit-${l.kind}`} flexDirection="column">
              <Text wrap="truncate-end">
                <Text dimColor>{limitName(l.kind).padEnd(11)}</Text>
                <Text color={l.percentUsed >= 90 ? 'error' : l.percentUsed >= 70 ? 'warning' : 'success'}>{'█'.repeat(used)}</Text>
                <Text color="inactive">{'░'.repeat(limitBar - used)}</Text>
                <Text bold> {right(`${l.percentUsed}%`, 4)}</Text>
                <Text dimColor>{resets}</Text>
                {fullText !== '' && !isOwnLine && <Text color="warning">{` · ${fullText}`}</Text>}
              </Text>
              {isOwnLine && (
                <Text wrap="truncate-end">
                  {label('')}
                  <Text color="warning">{fullText}</Text>
                </Text>
              )}
            </Box>
          )
        })}
      </Box>
    )

    // --- requests: one column per request, its height the share not read from the cache --------
    const chartRows = tier === 'narrow' ? 3 : 4
    const slots = Math.floor(fullIn / 2)
    const shown = steps.slice(-slots)
    const last = steps.at(-1)
    const lastHit = last === undefined ? null : hitPct(last)
    // The newest request column grows in on the Overview (option animations); not on the first draw.
    const isGrowing = animations && tab === 'overview'
    if (isGrowing && shownSteps !== null && totals.mainSteps > shownSteps) {
      growStart = now
      animate($, now + GROW_MS + 50, now)
    }
    // The request count, not the kept history (capped at STEPS_KEPT): it keeps growing past 80.
    shownSteps = isGrowing ? totals.mainSteps : null
    const grow = isGrowing && now < growStart + GROW_MS ? progress(growStart, now, GROW_MS) : 1
    const columns = shown.map((s, i) => {
      const all = s.input + s.read + s.write
      const hit = hitPct(s) ?? 100

      // The first write of a cache (session start, after /compact) is not a loss: drawn in blue.
      const color = s.kind === 'first' ? FILL.context : HEALTH[hitTier(hit)]

      const share = all > 0 ? (s.input + s.write) / all : 0

      return { share: i === shown.length - 1 ? share * grow : share, color }
    })
    const requestsCard = (
      <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between">
          <Box flexShrink={0} marginRight={1}>
            <Text color="claude" bold>
              Requests
            </Text>
          </Box>
          <Text dimColor wrap="truncate-end">
            {tier === 'wide'
              ? 'height = share not from cache · blue = first write · newest right'
              : tier === 'medium'
                ? 'height = not from cache · blue = first write'
                : 'not from cache'}
          </Text>
        </Box>
        {steps.length === 0 && (
          <Text dimColor wrap="wrap">
            {historySince === null
              ? 'No request measured yet.'
              : `No request since ${hhmm(historySince)}: Cache Meter keeps its history in memory only, so a resume or /tui starts it over.`}
          </Text>
        )}
        {steps.length > 0 && Raster && (
          <Box flexDirection="column">
            {/* One keyed Box per request column, in the flow: a keyed Box is a hover scope "while the
                pointer is anywhere over it" (types: BoxProps.key). An absolute Box would not do – the
                pointer on it counts as on its parent (types: BoxProps.position). Hovering a column
                (fullscreen renderer, which captures the mouse) reveals its row over the time line;
                the surface does it, no hook runs (types: BoxHoverProps.scope). */}
            <Box flexDirection="row">
              {slots > shown.length && (
                <Raster key="requests-empty" columns={(slots - shown.length) * 2} rows={chartRows} cells={rasterCells(columnCells([], (slots - shown.length) * 2, chartRows))} />
              )}
              {columns.map((c, i) => (
                <Box key={`req-${i}`} width={2} hover={{ scope: `cache-meter-req-${i}` }}>
                  <Raster key={`requests-${i}`} columns={2} rows={chartRows} cells={rasterCells(columnCells([c], 2, chartRows))} />
                </Box>
              ))}
            </Box>
            <Box flexDirection="row" justifyContent="space-between">
              <Text dimColor>{hhmm(shown[0]!.at)}</Text>
              <Text dimColor>{hhmm(shown.at(-1)!.at)}</Text>
            </Box>
            {shown.map((s, i) => (
              <Box
                key={`req-detail-${i}`}
                position="absolute"
                top={chartRows}
                left={0}
                width={fullIn}
                display="none"
                hover={{ scope: `cache-meter-req-${i}`, display: 'flex' }}
              >
                <Text wrap="truncate-end">{columnDetail(s, fullIn)}</Text>
              </Box>
            ))}
          </Box>
        )}
        {steps.length > 0 &&
          !Raster &&
          steps.slice(-4).map(s => (
            <Text wrap="truncate-end">
              <Text dimColor>{hhmm(s.at)} </Text>
              <Text>{right(short(s.input + s.read + s.write), 6)} </Text>
              <Text bold color={hitColor(hitPct(s))}>
                {right(hitPct(s) === null ? '–' : `${hitPct(s)}%`, 4)}
              </Text>
              <Text dimColor> hit · out {short(s.output)}</Text>
            </Text>
          ))}
        {last !== undefined && Raster && (
          <Text wrap="truncate-end">
            <Text dimColor>last {short(last.input + last.read + last.write)} in · </Text>
            <Text bold color={hitColor(lastHit)}>
              {lastHit === null ? '–' : `${lastHit}%`}
            </Text>
            <Text dimColor> hit · out {short(last.output)}</Text>
          </Text>
        )}
      </Box>
    )

    // --- context tab: where the context goes ---------------------------------------------------
    // One grid for every list in the tab: name · bar · tokens · share of each request · note. Name, bar and
    // figures never shrink, only the note gives way (minWidth 0), so a row cannot wrap: a long MCP note
    // used to squeeze the bar and push the figure onto a second line. One bar width per card (`noteW`),
    // so the figures of a card stay in one column.
    // A narrow pane gives the names half its width: their ends were what got lost, the bars stay readable.
    const nameW = tier === 'narrow' ? Math.floor(fullIn / 2) : Math.max(12, Math.min(30, Math.floor(fullIn * 0.36)))
    const itemRow = (
      key: string,
      name: string,
      tokens: number,
      top: number,
      opts: { share?: string; note?: string; noteW?: number; isPath?: boolean; color?: string; noteColor?: string } = {},
    ) => {
      const barW = Math.max(4, Math.min(24, fullIn - nameW - ROW_FIGURES - (opts.noteW ?? 0)))

      return (
        <Box key={key} flexDirection="row">
          <Box width={nameW} flexShrink={0}>
            {/* A path keeps its start (~/) and its file name; any other name its start. */}
            <Text wrap={opts.isPath ? 'truncate-middle' : 'truncate-end'}>{name}</Text>
          </Box>
          <Box key={`${key}-figures`} flexShrink={0}>
            <Text color={opts.color ?? 'suggestion'}> {barCells(tokens, top, barW)}</Text>
            <Text bold> {right(short(tokens), 6)}</Text>
            <Text dimColor>{right(opts.share ?? '', 5)}</Text>
          </Box>
          {opts.note !== undefined && opts.note !== '' && (
            <Box key={`${key}-note`} flexShrink={1} minWidth={0}>
              <Text color={opts.noteColor} dimColor={opts.noteColor === undefined} bold={opts.noteColor !== undefined} wrap="truncate-end">
                {` ${opts.note}`}
              </Text>
            </Box>
          )}
        </Box>
      )
    }
    // A small heading inside a card, with an optional dim note on the right that gives way first.
    const caption = (left: string, rightText = '', rightColor?: string) => (
      <Box flexDirection="row" justifyContent="space-between">
        <Box flexShrink={0}>
          <Text dimColor bold>
            {left}
          </Text>
        </Box>
        {rightText !== '' && (
          <Box flexShrink={1} minWidth={0} marginLeft={1}>
            <Text color={rightColor} dimColor={rightColor === undefined} wrap="truncate-start">
              {rightText}
            </Text>
          </Box>
        )}
      </Box>
    )
    // Every share in the tab has one base: the tokens each request carries (as the compact note and the
    // MCP share always had), from the last measure, else the sum of the used categories.
    const shareBase = measure?.tokens ?? (map?.categories.reduce((a, c) => a + c.tokens, 0) || 0)
    const shareOf = (tokens: number) => shareOfRequest(tokens, shareBase > 0 ? shareBase : null)
    const categories = map === null ? [] : foldSmall(map.categories, shareBase).slice(0, 8)
    const topCat = categories.reduce((a, c) => Math.max(a, c.tokens), 0)
    const topFile = map?.memoryFiles[0]?.tokens ?? 0
    const topServer = map?.mcpServers[0]?.tokens ?? 0
    const topAgent = map?.agents.reduce((a, c) => Math.max(a, c.tokens), 0) ?? 0
    // Tools whose results came to nothing (ToolSearch, an empty Read) say nothing about the context.
    const resultTools = Object.entries(results.byTool)
      .filter(([, v]) => v.tokens > 0)
      .sort((a, b) => b[1].tokens - a[1].tokens)
      .slice(0, 5)
    const topResult = resultTools[0]?.[1].tokens ?? 0
    const topLargest = results.largest[0]?.tokens ?? 0
    const maxCount = resultTools.reduce((a, [, v]) => Math.max(a, String(v.count).length + 1), 0)
    // Claude Code's own estimate of the conversation, as /context names the category.
    const messagesTokens = map?.categories.find(c => c.name === 'Messages')?.tokens ?? null
    const compactLine = compactNote(messagesTokens, measure?.tokens ?? null)
    // The note is information while auto-compact is far; it turns to a warning from half the way there.
    const isNearCompact = percent !== null && percent >= (auto ?? 100) / 2
    const skills = map?.skills ?? null
    const contextView = (
      <Box flexDirection="column">
        {contextCard}
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexShrink={0} marginRight={1}>
              <Text color="claude" bold>
                Where it goes
              </Text>
            </Box>
            <Text dimColor wrap="truncate-start">
              {map === null ? 'no reading yet' : `% of each request · ${map.detail === 'full' ? 'exact' : 'estimate'} ${hhmm(map.at)}`}
            </Text>
          </Box>
          {map === null && <Text dimColor>Claude Code reports it after the first answer.</Text>}
          {categories.map(c => itemRow(`cat-${c.name}`, c.name, c.tokens, topCat, { share: shareOf(c.tokens) }))}
          {compactLine !== null && (
            <Text color={isNearCompact ? 'warning' : undefined} dimColor={!isNearCompact} wrap="wrap">
              {compactLine}
            </Text>
          )}
          <Box flexDirection="row" justifyContent="space-between">
            <Text dimColor wrap="truncate-end">
              {tier === 'wide' ? 'Exact count: one API request per tool and memory file, as /context' : 'exact: 1 request per tool and file'}
            </Text>
            <Box flexShrink={0} marginLeft={2}>
              {isCounting ? (
                <Text color="claude">counting…</Text>
              ) : (
                <Button key="context-exact" plain hotkey="x" onPress={() => countExactly($)}>
                  <Text color="claude" bold>
                    Count exactly
                  </Text>
                </Button>
              )}
            </Box>
          </Box>
        </Box>
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexShrink={0} marginRight={1}>
              <Text color="claude" bold>
                What the conversation holds
              </Text>
            </Box>
            <Text dimColor wrap="truncate-start">
              {results.since === null ? 'since the start' : `since the compact at ${hhmm(results.since)}`}
            </Text>
          </Box>
          {resultTools.length === 0 ? (
            <Text dimColor>no tool results yet</Text>
          ) : (
            <Box flexDirection="column">
              {caption('Tool results by tool', '≈ characters ÷ 4')}
              {resultTools.map(([tool, v]) => itemRow(`tool-${tool}`, shortTool(tool), v.tokens, topResult, { share: shareOf(v.tokens), note: `${v.count}×`, noteW: maxCount + 1 }))}
              {caption('Largest single results')}
              {/* A single result that floods the context – the toast's own threshold, against the window now – in
                  the warning colour and with a "!" in the note column, so the colour is not the only sign. */}
              {results.largest.map((l, i) => {
                const isHog = isContextHog(l.tokens, measure?.window ?? 0)

                return itemRow(`large-${i}`, fitLabel(l.label, nameW), l.tokens, topLargest, {
                  share: shareOf(l.tokens),
                  noteW: maxCount + 1,
                  isPath: true,
                  ...(isHog ? { color: 'warning', note: '!', noteColor: 'warning' } : {}),
                })
              })}
            </Box>
          )}
        </Box>
        {map !== null && (
          <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
            <Text color="claude" bold>
              Heaviest items
            </Text>
            {caption('Memory files', 'CLAUDE.md and rules')}
            {map.memoryFiles.length === 0 && <Text dimColor>none</Text>}
            {map.memoryFiles.slice(0, 5).map((f, i) => itemRow(`memory-${i}`, homePath(f.name), f.tokens, topFile, { share: shareOf(f.tokens), isPath: true }))}
            {caption('MCP servers', map.deferredMcpTools > 0 ? `${map.deferredMcpTools} more tools behind tool search` : '')}
            {map.mcpServers.length === 0 && <Text dimColor>none loaded</Text>}
            {/* Its tools and calls on a dim line beneath: beside the bar they left a narrow pane no room for it. */}
            {map.mcpServers.slice(0, 5).map(m => (
              <Box key={`mcp-${m.name}-block`} flexDirection="column">
                {itemRow(`mcp-${m.name}`, m.name, m.tokens, topServer, { share: shareOf(m.tokens) })}
                <Text key={`mcp-${m.name}-note`} dimColor wrap="truncate-end">
                  {'  '}
                  {mcpNote(m.tools, m.toolNames, health.toolCalls ?? {}, measure?.prompts == null || promptBase === null ? null : measure.prompts - promptBase)}
                </Text>
              </Box>
            ))}
            {skills === null
              ? caption('Skills', '–')
              : caption(
                  'Skills',
                  `${skills.included} of ${skills.total} listed · ${short(skills.tokens)}`,
                  skills.included < skills.total ? 'warning' : undefined,
                )}
            {skills !== null && skills.included < skills.total && <Text dimColor>the rest did not fit the listing budget</Text>}
            {map.agents.length > 0 && caption('Agents')}
            {/* A plugin's agent by its own name: "plugin:agent" cut at the end left four rows alike. */}
            {map.agents.slice(0, 4).map((a, i) => itemRow(`agent-${i}`, a.name.slice(a.name.lastIndexOf(':') + 1), a.tokens, topAgent, { share: shareOf(a.tokens) }))}
          </Box>
        )}
      </Box>
    )

    // --- health tab: rates, stops, errors, server-side tools, Claude Code's cache verdict ---------
    const age = measure?.startedAt == null ? null : Math.max(0, now - measure.startedAt)
    const hours = age === null ? 0 : age / HOUR
    const prompts = measure?.prompts ?? null
    const usd = measure?.usd ?? null
    const tokensAll = totals.main.input + totals.main.read + totals.main.write + totals.main.output
    const subErrors = tally(health.subErrors, errorLabel)
    const serverNames = Object.entries(health.serverTools).sort((a, b) => b[1].ms - a[1].ms)
    const lastCheck = health.checks.last
    const unexpected = health.unexpected ?? { count: 0, written: 0, lastAt: null, lastIdleMs: null }
    const notice = health.notice ?? { sent: 0, lastReason: null }
    const subagentTtl = (await readState($, ttlConfigA)).enable1h ? HOUR : FIVE_MIN
    const agentRows = Object.values(agents)
      .sort((a, b) => b.input + b.read + b.write + b.output - (a.input + a.read + a.write + a.output))
      .slice(0, 5)
    // Three Health rows whose words, separator and its colour depend on one state: decided together here.
    type Row = { parts: Part[]; sep: string; sepColor?: ThemeKey }
    const budgetRow: Row =
      budget <= 0
        ? { parts: [dimPart('off'), dimPart('option sessionBudget warns at 80 % and 100 %')], sep: ' – ' }
        : usd === null
          ? { parts: [dimPart('cost unknown yet'), dimPart(`budget $${budget.toFixed(2)}`)], sep: ' · ' }
          : { parts: [{ text: `${Math.round((usd / budget) * 100)}% of $${budget.toFixed(2)}`, color: ({ 100: 'error', 80: 'warning', 0: 'success' } as const)[budgetLevel(usd, budget)] }], sep: ' · ' }
    const lastMiss = `${unexpected.lastAt === null ? '' : `last ${hhmm(unexpected.lastAt)}`}${unexpected.lastIdleMs == null ? '' : ` after ${duration(unexpected.lastIdleMs)} idle`}`.trim()
    const warmRow: Row =
      unexpected.count === 0 && totals.mainSteps === 0
        ? { parts: [dimPart('no request measured yet')], sep: ' · ' }
        : unexpected.count === 0
          ? { parts: [{ text: 'none', color: 'success' }, { text: 'every warm request read the cache', color: 'success' }], sep: ' – ', sepColor: 'success' }
          : {
              parts: [
                { text: `${unexpected.count}× re-written while warm`, color: 'warning' },
                { text: `${short(unexpected.written)} tokens`, color: 'warning' },
                { text: lastMiss, color: 'warning' },
              ],
              sep: ' · ',
              sepColor: 'warning',
            }
    const noticeRow: Row = !expiryNotice
      ? { parts: [dimPart('off'), dimPart('option expiryNotice sends a notification before the cache expires')], sep: ' – ' }
      : notice.lastReason !== null
        ? { parts: [{ text: `not sent: ${notice.lastReason}`, color: 'warning' }, { text: `${notice.sent} sent`, color: 'warning' }], sep: ' · ', sepColor: 'warning' }
        : { parts: [{ text: 'on', color: 'success' }, { text: `${notice.sent} sent`, color: 'success' }], sep: ' · ', sepColor: 'success' }
    const healthView = (
      <Box flexDirection="column">
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
          {/* The one place in the pane that names the report: the session's stats as Markdown on your own clipboard. */}
          <Box flexDirection="row" justifyContent="space-between">
            <Box flexShrink={0} marginRight={1}>
              <Text color="claude" bold>
                Session
              </Text>
            </Box>
            <Text dimColor wrap="truncate-end">
              {tier === 'narrow' ? '/tokens report' : 'copy as Markdown: /tokens report'}
            </Text>
          </Box>
          <Text wrap="truncate-end">
            {label('Age')}
            <Text bold>{age === null ? '–' : duration(age)}</Text>
            <Text dimColor>{measure?.startedAt == null ? '' : ` · since ${hhmm(measure.startedAt)}`}</Text>
          </Text>
          {packed('prompts', 'Prompts', [{ text: String(prompts ?? '–'), bold: true }, { text: `${totals.mainSteps} requests${historySince === null ? '' : ` since ${hhmm(historySince)}`}`, dim: true }], fullIn)}
          {packed(
            'agent',
            'Agent time',
            busyTurns === 0
              ? [{ text: '–', bold: true }, dimPart('counted from the next answer')]
              : [
                  { text: clockLabel(busyMs), bold: true, tail: busyFrom === null ? undefined : ` since ${hhmm(busyFrom)}` },
                  { text: `⌀ ${clockLabel(busyMs / busyTurns)}/prompt`, dim: true },
                  { text: isWholeSession && age !== null && age > 0 && busyMs <= age ? `${Math.round((busyMs / age) * 100)}% of the session` : '', dim: true },
                ],
            fullIn,
          )}
          {packed(
            'cost',
            'Cost',
            [
              { text: usd === null ? '–' : `${isPlan(measure) ? '≈ ' : ''}$${usd.toFixed(2)}`, bold: true, tail: usd === null ? undefined : costLabel(measure, false) },
              { text: usd !== null && hours >= 0.05 ? `$${(usd / hours).toFixed(2)}/h` : '', dim: true },
              { text: usd !== null && prompts ? `$${(usd / prompts).toFixed(2)}/prompt` : '', dim: true },
            ],
            fullIn,
          )}
          {packed('budget', 'Budget', budgetRow.parts, fullIn, budgetRow.sep)}
          {packed(
            'tokens',
            'Tokens',
            [
              { text: prompts && totals.mainSteps > 0 ? short(Math.round(tokensAll / prompts)) : '–', bold: true, tail: ' per prompt' },
              dimPart('(main conversation, in + out)'),
            ],
            fullIn,
            ' ',
          )}
        </Box>
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
          <Text color="claude" bold>
            Requests
          </Text>
          <Text wrap="truncate-end">
            {label('Stops')}
            {stopCount === 0 ? (
              <Text color="success">all normal</Text>
            ) : (
              <Text color="warning">{tally(health.stops, stopLabel)}</Text>
            )}
          </Text>
          {packed(
            'errors',
            'Errors',
            [
              errorCount === 0 ? { text: 'none', color: 'success' } : { text: tally(health.errors, errorLabel), color: 'error' },
              { text: subErrors === '' ? '' : `subagents: ${subErrors}`, dim: true },
            ],
            fullIn,
          )}
          {packed(
            'server',
            'Server',
            serverNames.length === 0
              ? [dimPart('no server-side tool calls'), dimPart('(advisor, …)')]
              : serverNames.map(([n, v]) => ({ text: `${n} ${v.count}× · ${duration(v.ms)}` })),
            fullIn,
            serverNames.length === 0 ? ' ' : '  ',
          )}
          {health.lastServerTools !== null &&
            packed(
              'server-last',
              '',
              health.lastServerTools.calls.map((c, i) => ({
                lead: i === 0 ? `last ${hhmm(health.lastServerTools!.at)}: ` : undefined,
                text: `${c.name} ${c.ms === null ? '–' : duration(c.ms)}`,
                dim: true,
              })),
              fullIn,
              ', ',
            )}
        </Box>
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
          <Text color="claude" bold>
            Subagents
          </Text>
          {agentRows.length === 0 && <Text dimColor>none this session</Text>}
          {agentRows.map(a => {
            // Subagents fall outside the main conversation's TTL bucket: five minutes by default, one hour
            // with ENABLE_PROMPT_CACHING_1H (prompt-caching › Subagents and the cache, › Choose the TTL
            // yourself). subagentPromptCacheTtl and an agent's own cacheTtl are not read: an estimate.
            const saved = cacheSaving(a, readMultiplier(a.model), writeMultiplier(subagentTtl))
            const hit = hitPct(a)

            return packed(
              `agent-${a.label}`,
              null,
              [
                { text: a.label },
                { text: short(a.input + a.read + a.write + a.output), bold: true, tail: ' tok' },
                { text: `${a.steps} req`, dim: true },
                { text: hit === null ? '–' : `${hit}%`, color: hitColor(hit), tail: ' hit' },
                { text: saved === null ? '' : saved >= 0 ? `cache saved ${saved}%` : `cache cost +${-saved}%`, dim: true },
              ],
              fullIn,
            )
          })}
          {Object.keys(agents).length > agentRows.length && (
            <Text dimColor>+{Object.keys(agents).length - agentRows.length} more</Text>
          )}
        </Box>
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column">
          <Text color="claude" bold>
            Cache check
          </Text>
          {lastCheck === null && lastResumeAt !== null ? (
            <Text dimColor wrap="wrap">
              Resumed {hhmm(lastResumeAt)} – Claude Code gave no verdict on the cache then; the countdown counts from its last answer.
            </Text>
          ) : lastCheck === null ? (
            <Text dimColor wrap="wrap">
              No model switch or resume yet – Claude Code reports its own verdict on the cache then.
            </Text>
          ) : (
            <Box flexDirection="column">
              <Text wrap="truncate-end">
                <Text color={health.checks.differed === 0 ? 'success' : 'warning'} bold>
                  {health.checks.differed === 0
                    ? `Claude Code agreed ${health.checks.agreed} of ${health.checks.agreed} times`
                    : `Claude Code differed ${health.checks.differed} of ${health.checks.agreed + health.checks.differed} times`}
                </Text>
              </Text>
              <Text dimColor wrap="wrap">
                last {hhmm(lastCheck.at)} ({lastCheck.source === 'model' ? 'model switch' : 'resume'}): Claude Code {lastCheck.engineWarm ? 'warm' : 'cold'},
                Cache Meter {lastCheck.ourWarm ? 'warm' : 'cold'}
              </Text>
            </Box>
          )}
          {packed('warm-miss', 'Warm miss', warmRow.parts, fullIn, warmRow.sep, warmRow.sepColor)}
          {/* The cause is why this row exists: it wraps under the value rather than losing its end. */}
          {unexpected.count > 0 && (
            <Box marginLeft={11}>
              <Text dimColor wrap="wrap">
                {unexpected.lastCause ?? 'after seconds: model, effort, fast mode (on or off) or the tool set changed (not CLAUDE.md edits); after minutes: the cache lives shorter than assumed (option cacheTtl)'}
              </Text>
            </Box>
          )}
          {packed('notice', 'Notice', noticeRow.parts, fullIn, noticeRow.sep, noticeRow.sepColor)}
        </Box>
      </Box>
    )

    // Clicks reach a pane only in Claude Code's fullscreen renderer, which captures the mouse
    // (fullscreen › Use the mouse); in the classic renderer the terminal keeps it. The VS Code panel takes
    // clicks and Enter on a focused button, but has no hotkeys and no Ctrl+X Tab (interface › Draw in the
    // VS Code extension: "buttons have no hotkeys"), so its hints name clicks only.
    const isVscode = e.surface === 'vscode'
    const canClick = e.viewport?.isFullscreen === true || isVscode
    const dockLine = e.props.placement === 'inline' && e.surface === 'terminal' ? dockTip(e.viewport?.isFullscreen, e.viewport?.columns, cols >= 108 ? 'line' : 'short') : null
    const tabButton = (id: typeof tab, name: string, hotkey: string, warn = false) => (
      <Button
        key={`tab-${id}`}
        plain
        hotkey={hotkey}
        onPress={() => {
          tab = id
          $.ui.invalidate('ui.render')
        }}
      >
        <Text bold={tab === id} dimColor={tab !== id} color={warn ? 'warning' : tab === id ? 'claude' : undefined}>
          {name}
          {warn ? ' !' : ''}
        </Text>
      </Button>
    )

    // The café under the request chart (option animations): only docked, where the pane has the room's
    // height; the outer Box takes it, and the café grows into what the cards leave (BoxProps.flexGrow).
    const showCafe = animations && hasClient && e.props.placement === 'dock' && tab === 'overview'

    return (
      <Box flexDirection="column" minHeight={showCafe ? e.props.scroll.bodyRows : undefined}>
        <Box flexDirection="row" justifyContent="space-between">
          {/* The header needs about 47 columns: below 50 the title shrinks to its mark and the gaps to
              one, below 36 the tab names shorten – measured in tmux, the title wrapped at 48 and a tab
              was cut at 30. */}
          <Box flexDirection="row" columnGap={cols < 50 ? 1 : 2} flexShrink={0}>
            <Text color="claude" bold>
              {cols < 50 ? '◉' : '◉ Cache Meter'}
            </Text>
            {tabButton('overview', cols < 36 ? 'Over' : 'Overview', '1')}
            {tabButton('context', cols < 36 ? 'Ctx' : 'Context', '2')}
            {tabButton('health', 'Health', '3', issues !== '')}
          </Box>
          {/* The key hint sits in the header too: the footer is the first row a too-tall tab cuts off. */}
          <Text wrap="truncate-end">
            {tier === 'wide' && <Text dimColor>prompt cache · tokens · </Text>}
            {tier === 'narrow' || isVscode ? null : e.props.isFocused ? (
              <Text color="claude" bold>
                {tier === 'wide' ? 'keys here · ↓ scroll · esc' : '↓ scroll · esc'}
              </Text>
            ) : (
              <Text dimColor>{tier === 'wide' ? 'ctrl+x, tab: keys here' : 'ctrl+x tab: keys'}</Text>
            )}
          </Text>
        </Box>
        {tab === 'overview' &&
          (tier === 'wide' ? (
            <Box key="columns" flexDirection="row" columnGap={1}>
              <Box flexDirection="column" width={left}>
                {cacheCard}
                {keepCard}
              </Box>
              <Box flexDirection="column" width={rightW}>
                {contextCard}
                {sessionCard}
              </Box>
            </Box>
          ) : (
            <Box flexDirection="column">
              {cacheCard}
              {keepCard}
              {contextCard}
              {sessionCard}
            </Box>
          ))}
        {tab === 'overview' && requestsCard}
        {showCafe &&
          h('Client', {
            key: 'cafe',
            module: './cafe.tsx',
            props: { state: cafeState(status.kind, isLow, Object.keys(openTurns).length > 0, heartbeat !== null && heartbeat.until > now, brewedAt !== null && now - brewedAt < BREW_MS) },
            flexGrow: 1,
          })}
        {tab === 'context' && contextView}
        {tab === 'health' && healthView}
        {/* Above the prompt in a terminal, the Overview says how the pane gets beside the chat. */}
        {tab === 'overview' && dockLine !== null && (
          <Text dimColor wrap="truncate-end">
            {dockLine}
          </Text>
        )}
        <Box flexDirection="row" justifyContent="space-between">
          {/* Ctrl+X Tab walks the focus band → each open pane → prompt (keybindings › abovePrompt:focus), so
              the pane says when it has the keyboard (Pane.isFocused): digits typed before that reach the chat. */}
          {isVscode ? (
            <Text dimColor wrap="truncate-end">
              {tier === 'narrow' ? 'click a tab' : `click a tab or /tokens ${TABS.filter(t => t !== tab).join(' | ')}`}
            </Text>
          ) : e.props.isFocused ? (
            <Text color="claude" bold wrap="truncate-end">
              {tier === 'narrow'
                ? 'keys here · 1–3 · ↓ · esc'
                : `keys here · 1–3 switch tabs · ↓ pgdn end scroll · tab + enter${isKeeping || keep.auto !== null ? ' · s stop' : canKeep ? ' · w keep warm' : ''} · esc back to the prompt`}
            </Text>
          ) : (
            <Text dimColor wrap="truncate-end">
              {tier === 'narrow'
                ? `${canClick ? 'click a tab · ' : ''}ctrl+x tab: keys`
                : `${canClick ? 'click a tab or ' : ''}/tokens ${TABS.filter(t => t !== tab).join(' | ')} · ctrl+x, then tab: keys here (again if another pane lights up)`}
            </Text>
          )}
          {/* The hint truncates; the button keeps its width and a gap (it ran into the hint at ~80 columns). */}
          <Box flexShrink={0} marginLeft={2}>
            <Button key="pane-compact" plain hotkey="c" onPress={() => compactNow($)}>
              Compact
            </Button>
          </Box>
        </Box>
      </Box>
    )
  })
}

// Keeps the Overview redrawing every ANIM_FRAME_MS until `until` (the latest end asked for); one train
// at a time, so animations that overlap share it instead of stacking timers.
function animate($: EngineInterface, until: number, now: number) {
  if (!animations) return
  // A train that went quiet – a refused timer runs never (types: $.clock.after) – would block every
  // later animation: one without a frame for three frame lengths past its end is taken as gone.
  if (isAnimPending && now > animEnd + 3 * ANIM_FRAME_MS) isAnimPending = false
  animEnd = Math.max(animEnd, until)
  if (isAnimPending) return
  isAnimPending = true
  $.clock.after(ANIM_FRAME_MS, () => animTick($))
}

async function animTick($: EngineInterface) {
  let isGoing = false
  try {
    $.ui.invalidate('ui.render')
    const now = await $.clock.now()
    isGoing = now < animEnd
    if (isGoing) $.clock.after(ANIM_FRAME_MS, () => animTick($))
  } finally {
    if (!isGoing) isAnimPending = false
  }
}

