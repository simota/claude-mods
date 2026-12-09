// Transcribed from d60ed70 mods/sandbox-lens/hooks/parse.ts:41 (no masking existed yet).
const EXAMPLE_CHARS = 80
export function exampleOf(command: string): string {
  return command.length > EXAMPLE_CHARS ? `${command.slice(0, EXAMPLE_CHARS)}…` : command
}
