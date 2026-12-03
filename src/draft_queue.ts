/** Coalesce pending writes by receipt identity, never by transcript text. */
export class DraftQueue<Receipt extends {sessionID: string}, Entry extends {final: boolean}> {
  private pending = new Map<Receipt, Entry>()

  get size() { return this.pending.size }

  enqueue(receipt: Receipt, create: () => Entry) {
    if (!this.pending.has(receipt)) this.pending.set(receipt, create())
  }

  hasSession(sessionID: string) {
    return Array.from(this.pending.keys()).some(receipt => receipt.sessionID === sessionID)
  }

  flush(sessionID: string | undefined, write: (receipt: Receipt, entry: Entry) => "blocked" | "written") {
    for (const [receipt, entry] of [...this.pending]) {
      if (receipt.sessionID !== sessionID || this.pending.get(receipt) !== entry) continue
      if (write(receipt, entry) === "written" && entry.final && this.pending.get(receipt) === entry) {
        this.pending.delete(receipt)
      }
    }
  }

  clear() { this.pending.clear() }
}
