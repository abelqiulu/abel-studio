/** Per-request workspace `.env` reader so provider credentials take effect without restart. */
import fs from 'node:fs'
import path from 'node:path'

/**
 * Parses a `.env` file into key-value pairs without mutating `process.env`.
 *
 * @param content Raw UTF-8 contents of a `.env` file.
 * @returns Parsed environment entries with surrounding quotes stripped.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match || !match[1]) continue
    const key = match[1]
    let value = (match[2] ?? '').trim()
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2)
      || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1)
    } else {
      const inlineComment = value.indexOf(' #')
      if (inlineComment >= 0) value = value.slice(0, inlineComment).trim()
    }
    if (value) result[key] = value
  }
  return result
}

/**
 * Reads `<workspaceDir>/.env` fresh from disk on every call.
 *
 * @param workspaceDir Video project workspace directory, if known.
 * @returns Parsed key-value map, or an empty object when absent.
 */
export function loadWorkspaceEnv(workspaceDir?: string): Record<string, string> {
  if (!workspaceDir) return {}
  const envPath = path.join(workspaceDir, '.env')
  if (!fs.existsSync(envPath)) return {}
  try {
    return parseDotEnv(fs.readFileSync(envPath, 'utf8'))
  } catch {
    return {}
  }
}

/**
 * Resolves the first non-empty variable from `<workspaceDir>/.env`, falling back to `process.env`.
 * Workspace `.env` takes precedence so edits apply immediately without restarting the host process.
 *
 * @param workspaceDir Video project workspace directory, if known.
 * @param keys Candidate variable names in priority order.
 * @returns Resolved non-empty value, or `undefined` when unset.
 */
export function resolveWorkspaceEnvVar(
  workspaceDir: string | undefined,
  keys: readonly string[],
): string | undefined {
  const fileEnv = loadWorkspaceEnv(workspaceDir)
  for (const key of keys) {
    const fromFile = fileEnv[key]?.trim()
    if (fromFile) return fromFile
  }
  for (const key of keys) {
    const fromProcess = process.env[key]?.trim()
    if (fromProcess) return fromProcess
  }
  return undefined
}
