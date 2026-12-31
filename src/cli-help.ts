import { MAX_WAIT_ACK_MS } from './request-fields.js';

/** The JSON command reference, also returned for --help and -h anywhere before --. */
export function help(): Record<string, unknown> {
  return {
    ok: true,
    data: {
      name: 'whatscli-next',
      output: 'JSON',
      commands: {
        start: '[--foreground] [--offline] [--allow-jid JID]',
        status: '',
        stop: '',
        backup: '--out NEW_PRIVATE_DIRECTORY [--with-media]',
        'pair qr': '',
        'pair code': '--phone INTERNATIONAL_DIGITS',
        chats:
          '[--unread true|false|unknown|not-true] [--archived true|false|unknown|not-true] [--observed-only] [--with-messages] [--kind all|direct,group,broadcast,other] [--include contact,last-message[-text]] [--limit 100] [--offset 0] [--max-text N]',
        chat: '--jid JID',
        resolve: '--phone +INTERNATIONAL_DIGITS',
        contact: '--jid PN_OR_LID_JID',
        contacts:
          '--query TEXT [--limit 20] [--offset 0] (never addressing or authorization)',
        messages:
          '--jid JID ([--has media|documents|links] [--limit 20] [--offset 0 | --before MESSAGE_ID|NEXT | --after MESSAGE_ID|NEXT|none | --since DAY|INSTANT] [--include receipt-people] [--max-text N] | --days YYYY-MM) [--time-zone IANA]',
        incoming:
          '--jid JID [--after MESSAGE_ID|none] [--limit 20] [--max-text N]',
        search:
          '--query TEXT [--jid JID] [--limit 20] [--offset 0] [--max-text N]',
        send: '--jid JID --key KEY --text TEXT [--quote-id ID --quote-from-me true|false [--quote-participant JID]] [--wait-ack-ms MS]',
        'send-file':
          '--jid JID --key KEY --file PATH [--mime MIME] [--caption TEXT] [--wait-ack-ms MS]',
        'send-sticker':
          '--jid JID --key KEY (--file WEBP | --sticker SHA256 [--without-sound]) [--quote-id ... as in send] [--wait-ack-ms MS]',
        stickers: '[--favorites | --recent] [--limit 20]',
        'favorite-sticker':
          '--key KEY (--sticker SHA256 | --jid, --id ... as in react) [--remove]',
        'send-contact':
          '--jid JID --key KEY --name NAME --phone +INTERNATIONAL_DIGITS [--wait-ack-ms MS]',
        react:
          '--jid JID --key KEY --id MESSAGE_ID --from-me true|false [--participant JID] (--emoji EMOJI | --remove) [--wait-ack-ms MS] (the other person sees it)',
        download: '--jid, --id ... as in react --out PATH [--sound]',
        'media status|on|off': '(keeping files)',
        'media delete-all': '--confirm-files COUNT',
        archive: '--jid JID --key KEY [--if-latest-incoming MESSAGE_ID|none]',
        unarchive: '--jid JID --key KEY [--if-latest-incoming MESSAGE_ID|none]',
        read: '--jid JID --key KEY [--if-latest-incoming MESSAGE_ID|none]',
        unread: '--jid JID --key KEY [--if-latest-incoming MESSAGE_ID|none]',
        request: '--key KEY',
        events: '[--after SEQUENCE] [--tail 1-100] [--kind KIND]',
        group: '--jid GROUP_JID [--members]',
        reconnect: '',
        resync: '',
        'observability enable': '',
        'observability disable': '',
        'observability status': '',
        'observability query':
          '[--from UTC_ISO] [--to UTC_ISO] [--command ACTION] [--origin ORIGIN] [--code CODE] [--correlation ID] [--limit 100] [--cursor CURSOR]',
      },
      globalOption:
        '--account NAME | --data-dir PATH (env: WHATSCLI_ACCOUNT, WHATSCLI_DATA_DIR)',
      expectAccountOption:
        '--expect-account DIGITS|PN_JID (env: WHATSCLI_EXPECT_ACCOUNT); fails with ACCOUNT_MISMATCH before any I/O if linked account differs.',
      waitAckOption: `--wait-ack-ms 0..${MAX_WAIT_ACK_MS} (agents: 5000); waits for server ack/error without resending. request --key remains the source of truth.`,
      ifLatestIncomingOption:
        '--if-latest-incoming ID|none checks local latestIncoming (latest stored, not newest timestamp) before read/archive; on PRECONDITION_FAILED run details.next, then details.retry.',
      nextField:
        'details.next / data.next: command to run next, after the program and --account/--data-dir (plus --expect-account, except on start); fill any <placeholder> with one shell word. For start, keep the options it last ran with (--allow-jid, --offline).',
      maxTextOption:
        '--max-text N (env: WHATSCLI_MAX_TEXT; chats, messages, incoming, search); cuts text and quotes to N chars with textTruncated: true.',
      linkedPeerField:
        'linkedPeer (on chat/messages/incoming): the other half of a proven person, already included in the answer.',
      helpOption: '--help | -h',
    },
  };
}
