import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useOpenRequests } from './open-request'
import { Check, ChevronDown, ChevronRight, Cpu, Star } from 'lucide-react'
import { usePiStore, type PiModel } from '../../store'
import { useKeepInWindow } from './keep-in-window'
import { describeModel, effortLabel, keyOf } from './model-info'
import {
  favoriteModels,
  lastModel,
  recentModels,
  rememberModel,
  rememberRecentModel,
  rememberThinkingLevel,
  thinkingLevelFor,
  toggleFavorite
} from './memory'
import menuStyles from './menu.module.css'
import controlStyles from './controls.module.css'
import styles from './model-menu.module.css'

// Sessions that get the remembered model: decided when the store first holds the session. openSession stores
// a new session without a file and a resumed one with it; later get_state answers (which report a file for new
// sessions too) and re-activating a session from the sidebar don't count, and one the phone started keeps the phone's
// choice. Each key is used up once applied.
const awaitingModel = new Set<string>()
usePiStore.subscribe((s, prev) => {
  for (const [key, session] of Object.entries(s.sessions))
    if (!prev.sessions[key] && session.sessionFile === undefined && !session.fromPhone) awaitingModel.add(key)
})

type Flyout = 'effort' | 'more' | undefined

/**
 * One button "<model> · <effort>" with a popover: favorite (or recent) models, a Thinking flyout and a
 * "More models" flyout with search. Mount with `key={sessionKey}` so a new session starts fresh.
 */
export function ModelMenu({ sessionKey }: { sessionKey?: string }): React.JSX.Element {
  const session = usePiStore((s) => (sessionKey ? s.sessions[sessionKey] : undefined))
  const listModels = usePiStore((s) => s.listModels)
  const listThinkingLevels = usePiStore((s) => s.listThinkingLevels)
  const setModel = usePiStore((s) => s.setModel)
  const setThinkingLevel = usePiStore((s) => s.setThinkingLevel)
  const refreshState = usePiStore((s) => s.refreshState)
  const [models, setModels] = useState<PiModel[]>([])
  const [levels, setLevels] = useState<string[]>([])
  const [favorites, setFavorites] = useState(favoriteModels)
  const [error, setError] = useState<string>()
  const [open, setOpen] = useState(false)
  const [flyout, setFlyout] = useState<Flyout>()
  const [active, setActive] = useState(0)
  const [subActive, setSubActive] = useState(0)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const side = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const id = useId()

  const current = session?.model
  const currentKey = current && keyOf(current)

  useEffect(() => {
    if (!sessionKey) return
    let live = true
    void listModels(sessionKey).then(async (r) => {
      if (!live) return
      if (!r.ok) return setError(`Couldn't list models: ${r.error}`)
      setModels(r.data.models)
      if (r.data.models.length === 0) return setError('No models available. Configure one in Pi.')
      if (!awaitingModel.delete(sessionKey)) return
      // A remembered model Pi no longer lists is skipped silently (the session keeps Pi's default). One that is
      // listed but fails to switch is a real error: the store shows it in the session.
      const last = lastModel()
      if (last && r.data.models.some((m) => keyOf(m) === keyOf(last))) {
        const s = await setModel(sessionKey, last.provider, last.id)
        if (!s.ok) return
      }
      // Then the level last picked for that model (Pi's own default when none was).
      const model = usePiStore.getState().sessions[sessionKey]?.model
      const level = model && thinkingLevelFor(keyOf(model))
      if (level) await setThinkingLevel(sessionKey, level)
      await refreshState(sessionKey)
    })
    return () => {
      live = false
    }
  }, [sessionKey, listModels, setModel, setThinkingLevel, refreshState])

  // Levels belong to the current model: fetch them again whenever it changes.
  useEffect(() => {
    if (!sessionKey || !currentKey) return
    let live = true
    void listThinkingLevels(sessionKey).then((r) => {
      if (!live) return
      if (r.ok) setLevels(r.data.levels)
      else {
        setLevels([])
        setError(`Couldn't list thinking levels: ${r.error}`)
      }
    })
    return () => {
      live = false
    }
  }, [sessionKey, currentKey, listThinkingLevels])

  const available = new Map(models.map((m) => [keyOf(m), m]))
  const pickAvailable = (keys: (string | undefined)[]): PiModel[] =>
    keys.flatMap((k) => {
      const m = k === undefined ? undefined : available.get(k)
      return m ? [m] : []
    })
  // Starred models (a starred one Pi no longer lists is hidden, not dropped); until any is starred, recent ones.
  const starred = pickAvailable(favorites)
  const top = starred.length > 0 ? starred : pickAvailable([...new Set([currentKey, ...recentModels()])]).slice(0, 3)
  const topKeys = new Set(top.map(keyOf))
  const q = query.trim().toLowerCase()
  const others = models.filter((m) => !topKeys.has(keyOf(m))).sort((a, b) => a.provider.localeCompare(b.provider))
  const shownOthers = q ? others.filter((m) => `${m.name} ${m.provider}`.toLowerCase().includes(q)) : others
  // Pi reports ["off"] for a model without reasoning support.
  const hasEffort = levels.length > 1
  const rows: ('effort' | 'more' | PiModel)[] = [
    ...top,
    ...(hasEffort ? ['effort' as const] : []),
    ...(others.length > 0 ? ['more' as const] : [])
  ]

  const currentModel = currentKey ? available.get(currentKey) : undefined
  const name = currentModel?.name ?? current?.id ?? (session ? 'Model' : (lastModel()?.name ?? 'Model'))
  const level = session?.thinkingLevel
  const label = hasEffort && level ? `${name} · ${effortLabel(level)}` : name

  const why = !session ? 'Choose a folder first' : session.status === 'exited' ? 'Pi has exited' : undefined
  // While Pi works the effort can still change (Pi reads it each turn); the model can't.
  const busy = session !== undefined && session.status !== 'idle'
  const busyNote = "Can't change the model while Pi is working"
  // A control that becomes disabled (Pi exited) closes its menu, so nothing in it can be picked; a run that starts
  // closes More models. Starring can shrink a list under the highlight: keep it on a row.
  if (open && why) setOpen(false)
  if (flyout === 'more' && busy) setFlyout(undefined)
  if (subActive > 0 && flyout === 'more' && subActive >= shownOthers.length) setSubActive(shownOthers.length - 1)
  if (active > 0 && active >= rows.length) setActive(rows.length - 1)

  const show = (): void => {
    setActive(
      Math.max(
        0,
        top.findIndex((m) => keyOf(m) === currentKey)
      )
    )
    setFlyout(undefined)
    setOpen(true)
  }
  // /model in the composer: open as a click would, once per request, never while the chip is disabled.
  const requested = useOpenRequests()
  const [seenRequest, setSeenRequest] = useState(requested)
  if (requested !== seenRequest) {
    setSeenRequest(requested)
    if (!why && !open) show()
  }
  const close = (): void => {
    setOpen(false)
    button.current?.focus()
  }
  const openFlyout = (f: Flyout): void => {
    if (f === 'more' && busy) return
    setQuery('')
    setSubActive(f === 'effort' ? Math.max(0, levels.indexOf(level ?? '')) : 0)
    setFlyout(f)
  }

  const pickModel = async (m: PiModel): Promise<void> => {
    if (busy) return
    close()
    if (!sessionKey || keyOf(m) === currentKey) return
    setError(undefined)
    const r = await setModel(sessionKey, m.provider, m.id)
    if (!r.ok) return setError(`Couldn't switch to ${m.name}: ${r.error}`)
    rememberModel({ provider: m.provider, id: m.id, name: m.name })
    rememberRecentModel(keyOf(m))
    // The level last picked for this model; otherwise Pi's (it may change the level with the model).
    const level = thinkingLevelFor(keyOf(m))
    if (level) {
      const t = await setThinkingLevel(sessionKey, level)
      if (!t.ok) setError(`Couldn't set thinking to ${effortLabel(level)}: ${t.error}`)
    }
    await refreshState(sessionKey)
  }
  const pickLevel = async (next: string): Promise<void> => {
    close()
    if (!sessionKey) return
    setError(undefined)
    const r = await setThinkingLevel(sessionKey, next)
    if (!r.ok) return setError(`Couldn't set thinking to ${effortLabel(next)}: ${r.error}`)
    // Pi may clamp a level the model lacks without saying so: show and remember the level it reports.
    await refreshState(sessionKey)
    const s = usePiStore.getState().sessions[sessionKey]
    if (s?.model && s.thinkingLevel) rememberThinkingLevel(keyOf(s.model), s.thinkingLevel) // new sessions start at it
  }
  const activate = (row: (typeof rows)[number]): void => {
    if (row === 'effort' || row === 'more') openFlyout(row)
    else void pickModel(row)
  }

  // Focus follows the active row; the More flyout keeps focus in its search box (its rows are aria-activedescendant).
  useEffect(() => {
    if (!open) return
    if (flyout === 'more') search.current?.focus()
    else {
      const sel = flyout === 'effort' ? `[data-sub="${subActive}"]` : `[data-row="${active}"]`
      ;(root.current?.querySelector<HTMLElement>(sel) ?? popover.current)?.focus()
    }
  }, [open, flyout, active, subActive])

  useEffect(() => {
    if (flyout === 'more') document.getElementById(`${id}-o${subActive}`)?.scrollIntoView?.({ block: 'nearest' })
  }, [flyout, subActive, id])

  // Close on a click elsewhere or when focus moves out (Tab past the last star).
  useEffect(() => {
    if (!open) return
    const outside = (e: Event): void => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  useKeepInWindow(popover, open, rows.length)

  // A flyout opens to the right; when there's no room, to the left; when neither fits (a phone-width window), over the menu.
  useLayoutEffect(() => {
    const el = side.current
    if (!el) return
    const place = (): void => {
      for (const s of ['right', 'left', 'over']) {
        el.dataset.side = s
        const r = el.getBoundingClientRect()
        if (r.left >= 8 && r.right <= window.innerWidth - 8) return
      }
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [flyout])

  const onKey = (e: KeyboardEvent): void => {
    const k = e.key
    const target = e.target as HTMLElement
    // Enter and Space on a star button press the star.
    if ((k === 'Enter' || k === ' ') && target.dataset.star !== undefined) return
    const step = (i: number, count: number): number =>
      Math.max(
        0,
        (
          {
            ArrowDown: Math.min(count - 1, i + 1),
            ArrowUp: i - 1,
            Home: 0,
            End: count - 1
          } as Record<string, number>
        )[k]
      )
    const moves = ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(k)
    if (k === 'Escape') close()
    else if (flyout === 'effort') {
      if (moves) setSubActive(step(subActive, levels.length))
      else if ((k === 'Enter' || k === ' ') && levels[subActive]) void pickLevel(levels[subActive])
      else if (k === 'ArrowLeft') setFlyout(undefined)
      else return
    } else if (flyout === 'more') {
      const atStart = target !== search.current || search.current.selectionStart === 0
      if (moves && (k === 'ArrowDown' || k === 'ArrowUp' || target !== search.current))
        setSubActive(step(subActive, shownOthers.length))
      else if (k === 'Enter' && shownOthers[subActive]) void pickModel(shownOthers[subActive])
      else if (k === 'ArrowLeft' && atStart) setFlyout(undefined)
      else return
    } else {
      const row = rows[active]
      if (moves) setActive(step(active, rows.length))
      else if ((k === 'Enter' || k === ' ') && row) activate(row)
      else if (k === 'ArrowRight' && (row === 'effort' || row === 'more')) openFlyout(row)
      else return
    }
    e.preventDefault()
    e.stopPropagation() // Esc here closes the menu; it must not also stop a run
  }

  const starButton = (m: PiModel): React.JSX.Element => {
    const on = favorites.includes(keyOf(m))
    return (
      <button
        type="button"
        data-star
        className={styles.star}
        aria-label={`Star ${m.name}`}
        aria-pressed={on}
        title={on ? 'Remove from favorites' : 'Add to favorites'}
        onClick={() => setFavorites(toggleFavorite(keyOf(m)))}
      >
        <Star size={14} aria-hidden fill={on ? 'currentColor' : 'none'} />
      </button>
    )
  }
  const modelText = (m: PiModel): React.JSX.Element => (
    <>
      <span className={styles.check}>{keyOf(m) === currentKey && <Check size={14} aria-hidden />}</span>
      <span className={styles.text}>
        <span className={styles.name} data-name>
          {m.name}
        </span>
        <span className={styles.desc}>{describeModel(m)}</span>
      </span>
    </>
  )

  const listId = `${id}-more`
  return (
    <>
      <div ref={root} className={menuStyles.root}>
        <button
          ref={button}
          type="button"
          className={menuStyles.button}
          aria-label={`Model: ${label}`}
          title={why ?? (current ? `${current.provider} / ${current.id}` : 'Choose a model')}
          disabled={why !== undefined}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => (open ? setOpen(false) : show())}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && !open) {
              e.preventDefault()
              show()
            }
          }}
        >
          <Cpu size={14} aria-hidden />
          <span className={menuStyles.label}>{label}</span>
          <ChevronDown size={12} aria-hidden />
        </button>
        {open && (
          <div
            ref={popover}
            role="menu"
            aria-label="Models"
            tabIndex={-1}
            className={`${menuStyles.popover} ${styles.popover}`}
            onKeyDown={onKey}
          >
            {top.length > 0 && (
              <div className={styles.models}>
                {top.map((m, i) => (
                  <div key={keyOf(m)} className={styles.row}>
                    <div
                      role="menuitemradio"
                      aria-checked={keyOf(m) === currentKey}
                      aria-label={`${m.name}, ${describeModel(m)}`}
                      aria-disabled={busy || undefined}
                      title={busy ? busyNote : undefined}
                      tabIndex={i === active && !flyout ? 0 : -1}
                      data-row={i}
                      data-active={i === active}
                      className={styles.item}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseMove={() => !flyout && setActive(i)}
                      onClick={() => void pickModel(m)}
                    >
                      {modelText(m)}
                    </div>
                    {starButton(m)}
                  </div>
                ))}
              </div>
            )}
            <div className={styles.footer}>
              {rows.slice(top.length).map((row, j) => {
                const i = top.length + j
                const isEffort = row === 'effort'
                return (
                  <div
                    key={String(row)}
                    role="menuitem"
                    aria-label={isEffort ? `Thinking: ${level ? effortLabel(level) : 'default'}` : 'More models'}
                    aria-haspopup={isEffort ? 'menu' : undefined}
                    aria-expanded={flyout === row}
                    aria-disabled={(!isEffort && busy) || undefined}
                    title={!isEffort && busy ? busyNote : undefined}
                    tabIndex={i === active && !flyout ? 0 : -1}
                    data-row={i}
                    data-active={i === active || flyout === row}
                    className={`${styles.item} ${styles.sub}`}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setActive(i)
                      if (flyout === row) setFlyout(undefined)
                      else openFlyout(row === 'effort' ? 'effort' : 'more')
                    }}
                  >
                    <span className={styles.name}>{isEffort ? 'Thinking' : 'More models'}</span>
                    {isEffort && level && <span className={styles.value}>{effortLabel(level)}</span>}
                    <ChevronRight size={14} aria-hidden className={styles.chevron} />
                  </div>
                )
              })}
            </div>
            {flyout === 'effort' && (
              <div ref={side} role="menu" aria-label="Thinking" className={`${menuStyles.popover} ${styles.flyout}`}>
                {levels.map((l, i) => (
                  <div
                    key={l}
                    role="menuitemradio"
                    aria-checked={l === level}
                    tabIndex={-1}
                    data-sub={i}
                    data-active={i === subActive}
                    className={styles.item}
                    onMouseDown={(e) => e.preventDefault()}
                    onMouseMove={() => setSubActive(i)}
                    onClick={() => void pickLevel(l)}
                  >
                    <span className={styles.check}>{l === level && <Check size={14} aria-hidden />}</span>
                    <span className={styles.name}>{effortLabel(l)}</span>
                  </div>
                ))}
              </div>
            )}
            {flyout === 'more' && (
              <div ref={side} className={`${menuStyles.popover} ${styles.flyout} ${styles.more}`}>
                <input
                  ref={search}
                  className={menuStyles.search}
                  aria-label="Search models"
                  placeholder="Search models…"
                  role="combobox"
                  aria-expanded
                  aria-controls={listId}
                  aria-activedescendant={shownOthers[subActive] ? `${id}-o${subActive}` : undefined}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value)
                    setSubActive(0)
                  }}
                />
                <div id={listId} role="listbox" aria-label="More models" className={menuStyles.list}>
                  {shownOthers.length === 0 && <div className={menuStyles.empty}>No matches</div>}
                  {shownOthers.map((m, i) => (
                    <Fragment key={keyOf(m)}>
                      {m.provider !== shownOthers[i - 1]?.provider && (
                        <div className={menuStyles.group} role="presentation">
                          {m.provider}
                        </div>
                      )}
                      <div className={styles.row}>
                        <div
                          id={`${id}-o${i}`}
                          role="option"
                          aria-label={`${m.name}, ${describeModel(m)}`}
                          aria-selected={keyOf(m) === currentKey}
                          data-active={i === subActive}
                          className={styles.item}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseMove={() => setSubActive(i)}
                          onClick={() => void pickModel(m)}
                        >
                          {modelText(m)}
                        </div>
                        {starButton(m)}
                      </div>
                    </Fragment>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      {error && (
        <span role="alert" className={controlStyles.error}>
          {error}
        </span>
      )}
    </>
  )
}
