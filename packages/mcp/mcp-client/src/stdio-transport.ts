/**
 * Stdio transport that also ends the processes its server started. The SDK signals only the process it spawned, so
 * a server behind a shell wrapper would keep running, and hold the pipes that confirm closure.
 *
 * @module
 */

import { setTimeout as delay } from 'node:timers/promises'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import {
  createProcessInspector, type ProcessIdentity, type ProcessInspector,
} from '@deepseek-ai/dsh-subprocess-local/process-inspector'

/** How long descendants may exit by themselves after stdin closes; the SDK signals its own child after the same time. */
const STDIN_GRACE_MS = 2_000
/** How long signalled descendants may take before SIGKILL. */
const TERM_GRACE_MS = 1_000
const POLL_MS = 100

/** The SDK's reaper for the temporary process of protocol negotiation; its type declaration marks it private. */
const sdkDispose: unknown = Reflect.get(StdioClientTransport.prototype, '_dispose')

/** Processes below one server, observed before it closes: once their parent exits, nothing links them to it. */
class ServerDescendants {
  private constructor(
    private readonly inspector: ProcessInspector,
    private readonly root: ProcessIdentity,
    private members: ProcessIdentity[],
  ) {}

  /**
   * Observe the descendants of a running server.
   * @param pid - the spawned process; null when it is not running.
   * @returns the observed descendants, or undefined when there are none or the process table cannot be read.
   */
  static observe(pid: number | null): ServerDescendants | undefined {
    if (pid === null) return undefined
    try {
      const inspector = createProcessInspector()
      const tree = inspector.snapshot().tree(pid)
      const root = tree.find(member => member.pid === pid)
      const members = tree.filter(member => member.pid !== pid)
      return root === undefined || members.length === 0 ? undefined : new ServerDescendants(inspector, root, members)
    } catch {
      // Without a process table, closing falls back to the SDK's own child.
      return undefined
    }
  }

  /** End every descendant that still runs: SIGTERM, then SIGKILL after {@link TERM_GRACE_MS}. */
  async end(): Promise<void> {
    try {
      await this.stop()
    } catch (_processTableUnreadable) {
      // Closing continues without the table. Closure stays unconfirmed when a survivor holds the pipes.
    }
  }

  private async stop(): Promise<void> {
    this.refresh()
    this.signal('SIGTERM')
    const deadline = Date.now() + TERM_GRACE_MS
    while (this.members.length > 0 && Date.now() < deadline) {
      await delay(POLL_MS)
      this.refresh()
    }
    this.signal('SIGKILL')
  }

  /** Keep the members that still run, and add what they or the server started since the last observation. */
  private refresh(): void {
    if (this.members.length === 0) return
    const snapshot = this.inspector.snapshot()
    const running = new Map<number, ProcessIdentity>()
    for (const parent of [...this.members, this.root]) {
      if (!snapshot.alive(parent)) continue
      for (const member of snapshot.tree(parent.pid)) {
        if (member.pid !== this.root.pid && snapshot.alive(member)) running.set(member.pid, member)
      }
    }
    this.members = [...running.values()]
  }

  private signal(signal: 'SIGTERM' | 'SIGKILL'): void {
    for (const member of this.members) {
      // A member can exit between the identity check and the signal.
      try { this.inspector.signalProcess(member, signal) } catch { continue }
    }
  }
}

/** The SDK's stdio transport, extended to the whole process tree of the server. */
export class McpStdioTransport extends StdioClientTransport {
  override async close(): Promise<void> {
    const descendants = ServerDescendants.observe(this.pid)
    const closing = super.close()
    if (descendants !== undefined) {
      await Promise.race([closing, delay(STDIN_GRACE_MS, undefined, { ref: false })])
      await descendants.end()
    }
    await closing
  }
}

// Negotiation runs on a second transport of the same class, but only when the class itself owns `_dispose`.
Object.defineProperty(McpStdioTransport.prototype, '_dispose', {
  configurable: true,
  writable: true,
  async value(this: McpStdioTransport): Promise<void> {
    const descendants = ServerDescendants.observe(this.pid)
    await Promise.all([typeof sdkDispose === 'function' ? Reflect.apply(sdkDispose, this, []) : this.close(), descendants?.end()])
  },
})
