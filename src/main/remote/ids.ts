// Opaque ids main hands out and the phone sends back. Paths and Pi's own names never travel as ids.
import { randomBytes } from 'node:crypto'

/**
 * A new id. Random and never reused, in this run of the app or another: an id the phone kept can only name what it
 * was made for, or nothing.
 */
export const randomId = (prefix: string): string => prefix + randomBytes(12).toString('base64url')

/** Two-way map from a value's key to its id, stable for the app's run. */
export class IdMap<V> {
  private byId = new Map<string, V>()
  private byKey = new Map<string, string>()
  constructor(private prefix: string) {}

  id(key: string, value: V): string {
    let id = this.byKey.get(key)
    if (!id) {
      id = randomId(this.prefix)
      this.byKey.set(key, id)
    }
    this.byId.set(id, value)
    return id
  }

  /** Makes `key` name an existing id, whatever it named before. */
  bind(key: string, id: string): void {
    this.byKey.set(key, id)
  }

  /** The key gets a new id the next time it is asked for one. */
  unbind(key: string): void {
    this.byKey.delete(key)
  }

  get(id: string): V | undefined {
    return this.byId.get(id)
  }

  idOf(key: string): string | undefined {
    return this.byKey.get(key)
  }
}

/** A model as Pi reports it (get_state, get_available_models, set_model). */
export interface PiModel {
  provider: string
  id: string
  name?: string
  input?: string[]
  contextWindow?: number
}

export function isPiModel(v: unknown): v is PiModel {
  const m = v as Partial<PiModel> | null
  return typeof m === 'object' && m !== null && typeof m.provider === 'string' && typeof m.id === 'string'
}

/** Main's ids for Pi's models. What Pi said about a model once (name, image input) is kept for later mentions. */
export class ModelRegistry {
  private ids = new IdMap<PiModel>('m-')

  remote(m: PiModel): { id: string; name: string; provider: string; images: boolean } {
    const key = `${m.provider}\0${m.id}`
    const known = this.ids.get(this.ids.idOf(key) ?? '')
    const merged: PiModel = {
      provider: m.provider,
      id: m.id,
      name: m.name ?? known?.name,
      input: m.input ?? known?.input,
      contextWindow: m.contextWindow ?? known?.contextWindow
    }
    const id = this.ids.id(key, merged)
    return { id, name: merged.name || merged.id, provider: merged.provider, images: merged.input?.includes('image') ?? false }
  }

  pi(id: string): PiModel | undefined {
    return this.ids.get(id)
  }
}
