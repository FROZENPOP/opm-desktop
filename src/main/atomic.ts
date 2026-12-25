import { rename, writeFile } from 'node:fs/promises'

/** Replaces the file in one step, so a crash mid-write never leaves half a JSON file. */
export async function writeAtomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${process.pid}.tmp`
  await writeFile(tmp, data, { encoding: 'utf8', mode: 0o600 })
  await rename(tmp, path)
}
