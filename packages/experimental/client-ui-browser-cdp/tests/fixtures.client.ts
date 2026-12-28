/** A WebSocket the test drives. */

export class FakeSocket extends EventTarget {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  static get last(): FakeSocket {
    const socket = FakeSocket.all.at(-1)
    if (socket === undefined) throw new Error('no socket was opened')
    return socket
  }

  readyState = 0
  binaryType = ''
  readonly sent: { type: string }[] = []

  constructor(readonly url: string) {
    super()
    FakeSocket.all.push(this)
  }

  send(text: string): void { this.sent.push(JSON.parse(text) as { type: string }) }

  close(code = 1000): void {
    this.readyState = 3
    this.dispatchEvent(Object.assign(new Event('close'), { code }))
  }

  open(): void {
    this.readyState = 1
    this.dispatchEvent(new Event('open'))
  }

  receive(data: string): void { this.dispatchEvent(new MessageEvent('message', { data })) }
}
