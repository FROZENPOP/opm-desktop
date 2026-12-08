import { Component, createRef, type ReactNode } from 'react'
import styles from './feature-boundary.module.css'

interface Props {
  /** Shown to the user: which section failed. */
  name: string
  /** A change (e.g. the active session) clears a failure, so a section broken by one session recovers on another. */
  resetKey?: unknown
  children: ReactNode
}

interface State {
  error?: Error
  attempt: number
  /** Set by "Try again": after the next render, focus follows the outcome instead of dropping to <body>. */
  retried: boolean
}

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'

/** Contains a render error to one section of the shell. The store (and any Pi run) lives outside React and is unaffected. */
export class FeatureBoundary extends Component<Props, State> {
  state: State = { attempt: 0, retried: false }
  private section = createRef<HTMLDivElement>()
  private retry = createRef<HTMLButtonElement>()

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  componentDidUpdate(prev: Props): void {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState((s) => ({ error: undefined, attempt: s.attempt + 1 }))
      return
    }
    if (!this.state.retried) return
    if (this.state.error) this.retry.current?.focus()
    else this.section.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus()
    this.setState({ retried: false })
  }

  render(): ReactNode {
    const { error, attempt } = this.state
    return (
      // display: contents keeps the wrapper out of the shell's flex layout.
      <div ref={this.section} key={error ? 'failed' : attempt} className={styles.section}>
        {error ? (
          <div role="alert" className={styles.failed}>
            <strong>{this.props.name} failed to render.</strong>
            <code className={styles.message}>{error.message}</code>
            <button
              ref={this.retry}
              type="button"
              onClick={() => this.setState({ error: undefined, attempt: attempt + 1, retried: true })}
            >
              Try again
            </button>
          </div>
        ) : (
          this.props.children
        )}
      </div>
    )
  }
}
