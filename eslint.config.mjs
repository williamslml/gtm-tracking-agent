import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const unused = { argsIgnorePattern: '^_', varsIgnorePattern: '^_' };
const node = ['scripts/*.mjs', 'plugin/scripts/*.mjs', 'sdk/build.cjs', '*.mjs'];

/** Lo único del navegador que usa el SDK: otro nombre es un error de escritura o una dependencia nueva. */
const browser = Object.fromEntries(
  [
    'document',
    'globalThis',
    'history',
    'IntersectionObserver',
    'location',
    'MutationObserver',
    'Node',
    'Promise',
    'Proxy',
    'Reflect',
    'setInterval',
    'setTimeout',
    'Storage',
    'URL',
    'URLSearchParams',
    'window',
    'console',
  ].map((name) => [name, 'readonly'])
);

export default tseslint.config(
  // Lo generado y lo publicado se comprueba comparándolo con su fuente.
  { ignores: ['plugin/server/', 'plugin/evals/', 'sdk/dist/', 'sdk/releases/'] },
  { linterOptions: { reportUnusedDisableDirectives: 'error' } },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { rules: { '@typescript-eslint/no-unused-vars': ['error', unused] } },
  {
    files: ['server/**/*.ts', 'scripts/*.mjs', 'plugin/scripts/*.mjs', 'sdk/build.cjs'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: {
      '@typescript-eslint/await-thenable': 'error',
      '@typescript-eslint/no-base-to-string': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/only-throw-error': 'error',
      '@typescript-eslint/switch-exhaustiveness-check': ['error', { considerDefaultExhaustiveForUnions: true }],
    },
  },
  // Los nombres sin definir ya los encuentra TypeScript, que además conoce los de Node.
  { files: node, rules: { 'no-undef': 'off' } },
  // El hook busca caracteres de control a propósito.
  { files: ['plugin/scripts/*.mjs'], rules: { 'no-control-regex': 'off' } },
  {
    files: ['sdk/*.cjs'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    // Se publica tal cual y corre en navegadores antiguos: ES5 a propósito, con `var`, `this` guardado y `catch (e)`.
    files: ['sdk/tracking-sdk.js'],
    languageOptions: { sourceType: 'script', ecmaVersion: 5, globals: browser },
    rules: {
      'no-var': 'off',
      'no-empty': ['error', { allowEmptyCatch: true }],
      '@typescript-eslint/no-this-alias': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { ...unused, caughtErrors: 'none' }],
    },
  }
);
