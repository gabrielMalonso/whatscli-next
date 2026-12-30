import type { RequestRecord } from '../../../src/store-types.js';
import { rich } from './tui-bubble.js';
import type { Model } from './tui-model.js';
import { clock, color, dayLabel, icon } from './tui-parts.js';
import type { Rect, View } from './tui-parts.js';
import { clip, safeText, wrapSpans } from './tui-screen.js';
import type { Attempt } from './tui-types.js';

function describe(
  attempt: Attempt,
  request: RequestRecord | undefined,
): [string, string] {
  const operation = request?.operation;
  switch (attempt.kind) {
    case 'send':
      return [
        icon.send,
        operation?.kind === 'send' ? operation.text : 'Mensagem',
      ];
    case 'send-file':
      return [
        icon.file,
        operation?.kind === 'send-file'
          ? `Arquivo ${operation.path.split('/').at(-1)}${operation.caption ? `: ${operation.caption}` : ''}`
          : 'Arquivo',
      ];
    case 'send-media':
      return [
        icon.file,
        operation?.kind === 'send-media' && operation.caption
          ? `Arquivo: ${operation.caption}`
          : 'Arquivo',
      ];
    case 'forward':
      return [
        icon.send,
        operation?.kind === 'forward' && operation.text
          ? `Encaminhou: ${operation.text}`
          : 'Encaminhou uma mensagem',
      ];
    case 'send-contact':
      return [
        icon.contact,
        operation?.kind === 'send-contact'
          ? `Contato ${operation.name}`
          : 'Contato',
      ];
    case 'react':
      return [
        icon.reaction,
        operation?.kind !== 'react'
          ? 'Reação'
          : 'emoji' in operation
            ? `Reagiu com ${operation.emoji}`
            : 'Removeu a reação',
      ];
    case 'delete':
      return [icon.deleted, 'Apagou uma mensagem para todos'];
    case 'edit':
      return [
        icon.edited,
        operation?.kind === 'edit' ? `Editou: ${operation.text}` : 'Editou',
      ];
    case 'pin-message':
      return [
        icon.pin,
        operation?.kind === 'pin-message' && !operation.value
          ? 'Desafixou uma mensagem'
          : 'Fixou uma mensagem',
      ];
    case 'star':
      return [
        icon.star,
        operation?.kind === 'star' && !operation.value
          ? 'Desfavoritou uma mensagem'
          : 'Favoritou uma mensagem',
      ];
    case 'favorite-sticker':
      return [
        icon.star,
        operation?.kind === 'favorite-sticker' && !operation.value
          ? 'Tirou uma figurinha das favoritas'
          : 'Favoritou uma figurinha',
      ];
    case 'save-contact':
      return [icon.contact, 'Salvou um contato'];
    case 'delete-for-me':
      return [icon.deleted, 'Apagou uma mensagem para mim'];
    case 'pin':
      return [
        icon.pin,
        operation?.kind === 'pin' && !operation.value ? 'Desafixou' : 'Fixou',
      ];
    case 'archive': {
      const undo = operation?.kind === 'archive' && !operation.value;
      return [
        undo ? icon.unarchive : icon.archive,
        undo ? 'Desarquivou' : 'Arquivou',
      ];
    }
    case 'mark-read': {
      const undo = operation?.kind === 'mark-read' && !operation.value;
      return [
        undo ? icon.unopened : icon.opened,
        undo ? 'Marcou como não lida' : 'Marcou como lida',
      ];
    }
  }
}

function outcome(request: RequestRecord | undefined): [string, number] {
  if (!request) return ['', color.muted];
  // An accepted archive or read mark needs no second line.
  if (request.appStateResponse?.status === 'version-matched')
    return ['', color.muted];
  if (request.read === 'read') return ['Lida', color.read];
  if (request.delivery === 'delivered') return ['Entregue', color.muted];
  if (request.acceptance === 'server-ack') return ['Enviada', color.muted];
  return request.errorObserved || request.attempt === 'uncertain'
    ? ['Não confirmado', color.warning]
    : ['Sem confirmação ainda', color.muted];
}

export function drawAgents(
  view: View,
  model: Model,
  area: Rect,
  now: Date,
): void {
  const { canvas, hits } = view;
  const { x, w, h } = area;
  canvas.fill(x, 0, w, h, color.panel);
  // Nothing under the panel takes a click.
  hits.push({ x, y: 0, w, h });
  for (let y = 0; y < h; y++) canvas.text(x, y, '▏', { fg: 0x2c2f2f });
  canvas.text(x + 3, 1, 'O que os agentes fizeram', {
    fg: color.text,
    bold: true,
  });
  canvas.text(x + w - 3, 1, '✕', { fg: color.muted });
  hits.push({ x: x + w - 5, y: 0, w: 5, h: 3, action: { do: 'agents' } });
  const attempts = model.agentAttempts;
  if (!attempts.length)
    canvas.text(x + 3, 4, clip('Nenhuma ação registrada nesta conta.', w - 5), {
      fg: color.muted,
    });
  model.agentScroll = Math.max(
    0,
    Math.min(model.agentScroll, attempts.length - 1),
  );
  let y = 3;
  let day = '';
  canvas.clipRows(3, h, () => {
    for (const attempt of attempts.slice(model.agentScroll)) {
      if (y >= h) break;
      const date = new Date(attempt.at);
      const label = dayLabel(date, now);
      if (label !== day) {
        day = label;
        canvas.text(x + 3, y, label, { fg: color.faint });
        y += 2;
      }
      const request = model.requests.get(attempt.key);
      const [mark, text] = describe(attempt, request);
      const jid = request?.route?.jid ?? attempt.jid;
      const name = attempt.jid ? model.personName(attempt.jid) : 'Figurinhas';
      const start = y;
      canvas.text(x + 3, y, mark, { fg: color.agentText });
      const time = clock(date);
      canvas.text(x + w - 3 - time.length, y, time, { fg: color.muted });
      canvas.text(x + 6, y, clip(name, w - 16), {
        fg: color.text,
        bold: true,
      });
      const lines = wrapSpans(rich(safeText(text).replace(/\s+/g, ' ')), w - 9);
      for (const [index, line] of lines.slice(0, 2).entries())
        canvas.spans(
          x + 6,
          ++y,
          index === 1 && lines.length > 2 ? [...line, { text: '…' }] : line,
          { fg: 0xc3c6c6 },
        );
      const [result, tone] = outcome(request);
      if (result) canvas.text(x + 6, ++y, result, { fg: tone });
      if (jid)
        hits.push({
          x,
          y: start,
          w,
          h: y - start + 1,
          action: { do: 'open', jid },
        });
      y += 2;
    }
  });
}
