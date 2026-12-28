/** Opens the real TUI over the fictional account: node dist/test/fixtures/tui-demo-cli.js */
import { runTui } from '../../src/tui.js';
import { demoCall, demoNow } from './tui-demo.js';

const started = Date.now();
await runTui({
  label: 'demonstração',
  call: demoCall,
  now: () => demoNow + Date.now() - started,
});
