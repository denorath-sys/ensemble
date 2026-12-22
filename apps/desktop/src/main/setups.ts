import type { AgentAdapter, SignIn, SetupStatus } from '@ensemble/adapters'
import { UserError } from '@ensemble/core'
import { shell } from 'electron'
import type { AgentSetup } from '../api'

const NOT_INSTALLED: SetupStatus = { installed: false, version: null, signedIn: false, billing: null }

/** Which model the user chose, where an agent leaves that to the user. */
export interface ModelChoices { read(id: string): string | null; save(id: string, model: string): void }

/** Keeps track of which agents are installed and signed in, and runs their own setup commands. */
export class Setups {
  private readonly items: Map<string, { adapter: AgentAdapter; setup: AgentSetup; checked: boolean; signIn: SignIn | null }>
  private readonly onChange: () => void
  private readonly choices: ModelChoices

  constructor(adapters: AgentAdapter[], onChange: () => void, choices: ModelChoices) {
    this.onChange = onChange
    this.choices = choices
    for (const adapter of adapters) adapter.chooseModel?.(choices.read(adapter.id))
    this.items = new Map(adapters.map((adapter) => [adapter.id, {
      adapter, checked: false, signIn: null,
      setup: { ...NOT_INSTALLED, id: adapter.id, name: adapter.name, note: adapter.note, usage: [], busy: null, problem: null }
    }]))
  }

  /** An agent installed from the catalogue while the app runs. */
  add(adapter: AgentAdapter): void {
    this.items.set(adapter.id, {
      adapter, checked: false, signIn: null,
      setup: { ...NOT_INSTALLED, id: adapter.id, name: adapter.name, note: adapter.note, usage: [], busy: null, problem: null }
    })
    this.onChange()
  }

  async list(recheck = false): Promise<AgentSetup[]> {
    await Promise.all([...this.items].map(([id, item]) => (recheck || !item.checked) && !item.setup.busy ? this.check(id) : null))
    if (recheck) this.onChange()
    return [...this.items.values()].map((i) => i.setup)
  }

  async requireReady(id: string): Promise<void> {
    const item = this.item(id)
    // Always asked again: the user may have signed out elsewhere.
    await this.check(id)
    if (!item.setup.installed || !item.setup.signedIn) {
      this.onChange()
      throw new UserError(`Set up ${item.adapter.name} first.`)
    }
  }

  async install(id: string): Promise<void> {
    const { adapter, setup } = this.item(id)
    if (setup.busy) return
    this.update(id, { busy: 'installing', problem: null })
    try {
      await adapter.install()
    } catch (error) {
      console.error('Install failed', error)
      this.update(id, { problem: `${adapter.name} could not be installed. Check your internet connection and try again.` })
    }
    // Two agents can share a program, so the others are looked at again too.
    await Promise.all([...this.items].map(([other, item]) => (other === id || !item.setup.busy ? this.check(other) : null)))
    this.update(id, { busy: null })
  }

  async connect(id: string): Promise<void> {
    const { adapter, setup } = this.item(id)
    if (setup.busy || !adapter.connect) return
    this.update(id, { busy: 'connecting', problem: null })
    let problem: string | null = null
    await adapter.connect().catch((error) => {
      console.error('Connecting failed', error)
      problem = 'That did not work. Open the program yourself and try again.'
    })
    await this.check(id)
    this.update(id, { busy: null, problem })
  }

  async chooseModel(id: string, model: string): Promise<void> {
    const { adapter, setup } = this.item(id)
    if (!adapter.chooseModel || !setup.models?.some((m) => m.id === model)) throw new UserError('This model is not there any more.')
    this.choices.save(id, model)
    adapter.chooseModel(model)
    await this.check(id)
    this.onChange()
  }

  /** The app is quitting. */
  async close(): Promise<void> {
    await Promise.all([...this.items.values()].map(({ adapter }) => adapter.close?.().catch((error) => { console.error('Closing failed', error) })))
  }

  /** Returns once the sign-in page is open. The result arrives through onChange. */
  async signIn(id: string): Promise<void> {
    const item = this.item(id)
    if (item.setup.busy) return
    this.update(id, { busy: 'signing_in', problem: null })
    try {
      item.signIn = await item.adapter.signIn()
    } catch (error) {
      console.error('Sign-in failed', error)
      return this.update(id, { busy: null, problem: 'Sign-in could not be started.' })
    }
    void item.signIn.done.then(async () => {
      const cancelled = item.signIn === null
      item.signIn = null
      await this.check(id)
      this.update(id, {
        busy: null,
        problem: item.setup.signedIn || cancelled ? null : 'Sign-in was not completed. Please try again.'
      })
    })
  }

  async reopenSignIn(id: string): Promise<void> {
    const url = await this.item(id).signIn?.url
    if (!url) throw new UserError('The sign-in page is not ready yet.')
    if (new URL(url).protocol !== 'https:') throw new UserError('The sign-in page could not be opened.')
    await shell.openExternal(url)
  }

  cancelSignIn(id: string): void {
    const item = this.item(id)
    const { signIn } = item
    item.signIn = null
    signIn?.cancel()
  }

  cancelAll(): void {
    for (const id of this.items.keys()) this.cancelSignIn(id)
  }

  private async check(id: string): Promise<void> {
    const item = this.item(id)
    const status = await item.adapter.status().catch((error) => {
      console.error('Status check failed', error)
      return { ...NOT_INSTALLED, need: null }
    })
    item.checked = true
    item.setup = { ...item.setup, ...status }
    if (status.signedIn) void this.readUsage(id)
    else item.setup.usage = []
  }

  /** Takes a moment, so nothing waits for it. The screen is told when it is there. */
  private async readUsage(id: string): Promise<void> {
    const { adapter, setup } = this.item(id)
    if (!adapter.usage) return
    const usage = await adapter.usage().catch((error) => {
      console.error('Usage could not be read', error)
      return []
    })
    if (JSON.stringify(usage) !== JSON.stringify(setup.usage)) this.update(id, { usage })
  }

  private update(id: string, change: Partial<AgentSetup>): void {
    const item = this.item(id)
    item.setup = { ...item.setup, ...change }
    this.onChange()
  }

  private item(id: string) {
    const item = this.items.get(id)
    if (!item) throw new UserError('Unknown agent.')
    return item
  }
}
