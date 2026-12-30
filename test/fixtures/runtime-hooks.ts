import { registerHooks } from 'node:module';

// Swaps the runtime of this child's daemon or probe for a fictional one, which
// the importer names: `runtime-hooks.js?runtime=events`.
const name = new URL(import.meta.url).searchParams.get('runtime');
const parents = ['daemon', 'probe'].map(
  (entry) => new URL(`../../src/${entry}.js`, import.meta.url).href,
);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === './runtime.js' &&
      parents.includes(context.parentURL ?? '')
    )
      return {
        url: new URL(`./${name}-runtime.js`, import.meta.url).href,
        shortCircuit: true,
      };
    return nextResolve(specifier, context);
  },
});
