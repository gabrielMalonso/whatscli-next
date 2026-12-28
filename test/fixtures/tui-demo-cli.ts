/**
 * Opens the real TUI over the fictional account: node dist/test/fixtures/tui-demo-cli.js
 * With --new-message, a fictional message arrives after 8 seconds.
 */
import { parseArgs } from 'node:util';
import { runTui } from '../../src/tui.js';
import { demoCall, demoNow, receive } from './tui-demo.js';

const { values } = parseArgs({
  options: {
    'new-message': { type: 'boolean' },
    'no-notifications': { type: 'boolean' },
  },
});
const started = Date.now();
if (values['new-message'])
  setTimeout(() => receive(5, 'Já cheguei em casa, pode ligar'), 8000).unref();
await runTui({
  label: 'demonstração',
  notifications: !values['no-notifications'],
  call: demoCall,
  now: () => demoNow + Date.now() - started,
});
