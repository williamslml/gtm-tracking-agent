// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  // *.cjs/*.mjs quedan fuera (postcss/tailwind config, next.config.mjs) — el
  // resto del repo es TS/TSX, esos son la excepción CommonJS/ESM suelta.
  // lib/shared/: copias generadas de shared/account-rules (`npm run sync:account-rules`);
  // no se editan acá y se lintean en su fuente.
  { ignores: ['.next/**', 'node_modules/**', 'coverage/**', '**/*.cjs', '**/*.mjs', 'lib/shared/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Solo las 2 reglas clásicas de react-hooks (rules-of-hooks/exhaustive-deps)
    // — v7 de la lib trae un `configs['recommended-latest']` con formato legacy
    // (plugins como array de strings, no compatible con flat config directo) y
    // un set mucho más amplio pensado para React Compiler, fuera de alcance acá.
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
    },
  },
  prettier
);
