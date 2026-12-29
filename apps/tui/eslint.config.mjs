import shared from '../../eslint.config.mjs';

export default [
  ...shared,
  {
    files: ['{src,test}/**/*.ts'],
    // Control characters are the language of a terminal: this package reads and writes them.
    rules: { 'no-control-regex': 'off' },
  },
];
