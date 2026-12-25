import { registerHooks } from 'node:module';

/** Swap the runtime of this child's daemon or probe for a fictional one. */
export function replaceRuntime(fixture: string): void {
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
          url: new URL(fixture, import.meta.url).href,
          shortCircuit: true,
        };
      return nextResolve(specifier, context);
    },
  });
}
