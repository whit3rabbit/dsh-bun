/** One browser per live Agent, started by the first call that needs it. @module */

import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { SessionResources } from '@deepseek-ai/dsh-experimental-browser-use-runtime'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { startAddressProxy, type AddressResolver } from './address-proxy.ts'
import type { ResolvedConfig } from './config.ts'
import { findBrowser, isExecutableFile } from './executable.ts'
import { launchBrowser } from './launch.ts'
import { PageActions } from './page.ts'
import { SitePolicy } from './policy.ts'
import { BrowserTabs, type Tab, type Viewport } from './tabs.ts'

/** A running browser and the operations on it. */
export interface AgentBrowser {
  readonly tabs: BrowserTabs
  readonly page: PageActions
  /** Size of the last image shown to the model, whose pixels its coordinates mean. */
  readonly images: WeakMap<Tab, Viewport>
}

/** The fields of the Web app's command line that name the harness; other profiles do not provide it. */
interface WebAddresses {
  readonly trustedHosts?: readonly string[]
  readonly publicUrl?: string
}

/** Every Agent's browser and site policy. */
export class BrowserSessions {
  private readonly policies = new WeakMap<Agent, SitePolicy>()
  private readonly resources: SessionResources<AgentBrowser>

  /**
   * @param ctx - provider context.
   * @param config - resolved plugin configuration.
   * @param profileRoot - directory for throwaway profiles.
   * @param resolve - name resolution; replaced only by tests.
   */
  constructor(
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
    private readonly profileRoot: string,
    private readonly resolve?: AddressResolver,
  ) {
    this.resources = new SessionResources<AgentBrowser>(ctx, {
      label: 'browser-cdp', exclusive: false, open: (agent, signal) => this.open(agent, signal),
    })
  }

  /**
   * Site policy of an Agent. It exists before the browser does and ends with the Agent.
   * @param agent - live Agent.
   * @returns the Agent's policy.
   */
  policy(agent: Agent): SitePolicy {
    let policy = this.policies.get(agent)
    if (policy === undefined) {
      const { config } = this
      policy = new SitePolicy(
        () => ({
          localOnly: config.localOnly.get(),
          allowLoopbackWithoutPrompt: config.allowLoopbackWithoutPrompt.get(),
          allowedOrigins: config.allowedOrigins.get(),
          blockedOrigins: config.blockedOrigins.get(),
        }),
        () => ({ port: this.ctx.get('webServer')?.port, hosts: this.harnessHosts() }),
      )
      this.policies.set(agent, policy)
    }
    return policy
  }

  /**
   * Use an Agent's browser after its earlier calls finish.
   * @param agent - live Agent.
   * @param signal - cancellation of the call.
   * @param operation - work on the browser.
   * @returns the operation's result.
   */
  run<R>(agent: Agent, signal: AbortSignal, operation: (browser: AgentBrowser, signal: AbortSignal) => Promise<R>): Promise<R> {
    return this.resources.run(agent, signal, operation)
  }

  /**
   * End every browser.
   * @returns when all processes exited.
   */
  dispose(): Promise<void> {
    return this.resources.dispose()
  }

  /**
   * Host names that lead to the harness. Read here rather than set by the bundle's configuration, which a profile patch
   * for any other field would replace.
   */
  private harnessHosts(): string[] {
    const startup = this.ctx.get('webStartup') as WebAddresses | undefined
    const { trustedHosts = [], publicUrl } = startup ?? {}
    return [...this.config.harnessHosts, ...trustedHosts, ...publicUrl === undefined ? [] : [new URL(publicUrl).host]]
  }

  private async open(agent: Agent, signal: AbortSignal) {
    const { config } = this
    const executable = await findBrowser(config.executablePath, {
      platform: process.platform, env: process.env, home: homedir(), usable: isExecutableFile,
    })
    const policy = this.policy(agent)
    const proxy = await startAddressProxy({ policy, connectTimeoutMs: config.operationTimeoutMs, resolve: this.resolve })
    try {
      const launched = await launchBrowser({
        executable, profileRoot: this.profileRoot, proxyPort: proxy.port, headless: config.headless,
        disableChromiumSandbox: config.disableChromiumSandbox, timeoutMs: config.operationTimeoutMs,
        shutdownGraceMs: config.shutdownGraceMs,
      }, signal)
      const close = async (): Promise<void> => {
        await launched.close()
        await proxy.close()
      }
      try {
        const viewport = { width: config.viewportWidth, height: config.viewportHeight }
        const tabs = await BrowserTabs.open(launched.connection, policy, config, viewport)
        return { value: { tabs, page: new PageActions(tabs), images: new WeakMap<Tab, Viewport>() }, close }
      } catch (error: unknown) {
        await launched.close()
        throw error
      }
    } catch (error: unknown) {
      await proxy.close()
      throw error
    }
  }
}
