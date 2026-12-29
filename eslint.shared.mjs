/**
 * Rules that the CLI, the terminal interface and the desktop app share. Each one stops a mistake
 * that the compiler accepts. The messages written here say what to do instead, for a person or
 * an agent.
 * A second `no-restricted-syntax` replaces the first one, so each block lists all it needs.
 */
export const casts = {
  selector:
    'TSAsExpression[expression.type="TSAsExpression"][expression.typeAnnotation.type="TSUnknownKeyword"]',
  message:
    '`as unknown as` turns off the check. Test the value and let its type follow, or correct the type where it is declared.',
};

const called = (name) =>
  `:matches(CallExpression > MemberExpression.callee[property.name="${name}"], CallExpression > ObjectExpression > Property[key.name="${name}"][value.value=true])`;
export const leftOut = [
  {
    selector: called('only'),
    message:
      '`only` does nothing here, or leaves the other tests out. To run one test, use `--test-name-pattern`.',
  },
  {
    selector: `:matches(${called('skip')}, ${called('todo')})`,
    message:
      'A test that does not run protects nothing. Correct it, or give the condition and the reason: `skip: condition && "why"`.',
  },
];

/** `eslint-disable RULE`, on a line or a file. ESLint reads `eslint RULE: "off"` only in a block. */
const exception = ({ type, value }) =>
  /^\s*eslint-disable/.test(value) ||
  (type === 'Block' && /^\s*eslint\s/.test(value));
const complete = /^\s*eslint(-disable\S*)?\s+[@\w"'][^]*?\s--\s+\S/;

/** An exception names its rule and says why, or the next reader cannot tell if it still holds. */
const reasons = {
  create: (context) => ({
    Program() {
      for (const comment of context.sourceCode.getAllComments())
        if (exception(comment) && !complete.test(comment.value))
          context.report({
            // Before the first line, where the comment itself cannot turn this off.
            loc: { line: 0, column: 0 },
            message: `Line ${comment.loc.start.line}: name the rule and give the reason: \`eslint-disable-next-line RULE -- why\`.`,
          });
    },
  }),
};

export const plugins = { project: { rules: { reasons } } };

/** For all TypeScript, tests included. */
export const everywhere = {
  'project/reasons': 'error',
  // A forgotten await is no type error and fails silently.
  '@typescript-eslint/no-floating-promises': [
    'error',
    {
      allowForKnownSafeCalls: [
        { from: 'package', name: 'test', package: 'node:test' },
      ],
    },
  ],
  '@typescript-eslint/no-misused-promises': 'error',
  // A promise returned from a `try` without `await` never reaches its `catch`.
  '@typescript-eslint/return-await': [
    'error',
    'error-handling-correctness-only',
  ],
  // A new command or state must be handled everywhere, or have a `default`.
  '@typescript-eslint/switch-exhaustiveness-check': [
    'error',
    { considerDefaultExhaustiveForUnions: true },
  ],
  // What is left to do is an issue, where it is seen.
  'no-warning-comments': ['error', { location: 'anywhere' }],
  // Injected arguments and object-rest omissions are intentional in I/O fixtures.
  '@typescript-eslint/no-unused-vars': [
    'error',
    { argsIgnorePattern: '^_', ignoreRestSiblings: true },
  ],
  eqeqeq: ['error', 'always', { null: 'ignore' }],
};

/** For the code that a person runs. Tests read answers of any shape. */
export const product = {
  // An `any` turns the compiler off for all that it touches, with no word of it.
  '@typescript-eslint/no-unsafe-argument': 'error',
  '@typescript-eslint/no-unsafe-assignment': 'error',
  '@typescript-eslint/no-unsafe-call': 'error',
  '@typescript-eslint/no-unsafe-member-access': 'error',
  '@typescript-eslint/no-unsafe-return': 'error',
  '@typescript-eslint/use-unknown-in-catch-callback-variable': 'error',
  // What a library leaves behind still works, until the update that removes it.
  '@typescript-eslint/no-deprecated': 'error',
  // An object in a text is "[object Object]", in a message or in a key.
  '@typescript-eslint/no-base-to-string': 'error',
  '@typescript-eslint/restrict-template-expressions': 'error',
};
