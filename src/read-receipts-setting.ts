import { getBinaryNodeChild } from 'baileys';
import type { BinaryNode, WASocket } from 'baileys';

/**
 * Whether the account shows read receipts, as its privacy settings say. With
 * them off, WhatsApp hides those of other people too, in direct chats. Null
 * until WhatsApp answers, or when the last question failed: it is asked once
 * for each connection and each notice of a change, and never again by itself.
 */
export class ReadReceiptsSetting {
  value: boolean | null = null;
  private asked = 0;

  constructor(private readonly onChange: () => void) {}

  /** Never rejects: nothing waits for the answer. */
  async ask(socket: WASocket): Promise<void> {
    const turn = ++this.asked;
    let value: boolean | null = null;
    try {
      const { readreceipts } = await socket.fetchPrivacySettings(true);
      if (readreceipts === 'all') value = true;
      if (readreceipts === 'none') value = false;
    } catch {
      // Not observed.
    }
    if (turn !== this.asked || value === this.value) return;
    this.value = value;
    this.onChange();
  }

  /** The SDK reads this notice without telling of it. */
  follow(socket: WASocket, isOwner: () => boolean): void {
    socket.ws.on('CB:notification,type:account_sync', (node: BinaryNode) => {
      if (isOwner() && getBinaryNodeChild(node, 'privacy'))
        void this.ask(socket);
    });
  }
}
