import { Component, Fragment, type ReactNode } from 'react'
import styles from './feature-boundary.module.css'

interface Props {
  /** Shown to the user: which section failed. */
  name: string
  children: ReactNode
}

interface State {
  error?: Error
  attempt: number
}

/** Contains a render error to one section of the shell. The store (and any Pi run) lives outside React and is unaffected. */
export class FeatureBoundary extends Component<Props, State> {
  state: State = { attempt: 0 }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  render(): ReactNode {
    const { error, attempt } = this.state
    if (!error) return <Fragment key={attempt}>{this.props.children}</Fragment>
    return (
      <div role="alert" className={styles.failed}>
        <strong>{this.props.name} failed to render.</strong>
        <code className={styles.message}>{error.message}</code>
        <button type="button" onClick={() => this.setState({ error: undefined, attempt: attempt + 1 })}>
          Try again
        </button>
      </div>
    )
  }
}
