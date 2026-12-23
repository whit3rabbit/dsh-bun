/** How the Tauri shell starts its sidecar, for scripts that check a built desktop app without opening a window. */
import type { Server } from 'bun'

/** Arguments the shell passes; keep in step with `apps/desktop/src-tauri/src/main.rs`. */
export const SIDECAR_ARGS = ['web', '--no-open', '--port', '0']
/** Variable the shell sets, which selects the desktop defaults. */
export const SIDECAR_ENV = { DSH_DESKTOP: '1' }

/** Text of every reply from {@link serveMockModel}. */
export const MOCK_REPLY = 'mock model reply'

/**
 * Serve an OpenAI-compatible model on loopback that answers each request with {@link MOCK_REPLY}.
 * @returns the running server, which the caller stops.
 */
export function serveMockModel(): Server<undefined> {
  return Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => {
      const chunk = (delta: object, reason: string | null): string => `data: ${JSON.stringify({
        id: 'mock', object: 'chat.completion.chunk', created: 1, model: 'mock-1', choices: [{ index: 0, delta, finish_reason: reason }],
      })}\n\n`
      const body = `${chunk({ role: 'assistant', content: MOCK_REPLY }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
}

/**
 * Build a patch layer that selects a model served by {@link serveMockModel}. The key is read from `MOCK_KEY`.
 * @param port - the mock server's port.
 * @returns the YAML text of the layer.
 */
export function mockModelPatch(port: number): string {
  return `- id: llm-pi-ai
  config:
    providers:
      mock:
        api: openai-completions
        baseURL: http://127.0.0.1:${String(port)}/v1
        apiKeyEnv: MOCK_KEY
        models: [{ id: mock-1 }]
- id: agent-default-model
  config: { provider: mock, model: mock-1 }
`
}
