/**
 * Nombres de tokens por rol (background/foreground/primary/etc.), nunca por
 * marca ni por la inspiración visual del diseño — ver CONVENTIONS.md y
 * TECH_STACK.md sección 3.4 (ahí vive el porqué de la paleta).
 * @type {import('tailwindcss').Config}
 */
module.exports = {
  darkMode: ['class'],
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}', './lib/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        background: 'oklch(var(--background) / <alpha-value>)',
        foreground: 'oklch(var(--foreground) / <alpha-value>)',
        card: 'oklch(var(--card) / <alpha-value>)',
        'card-foreground': 'oklch(var(--card-foreground) / <alpha-value>)',
        border: 'oklch(var(--border) / <alpha-value>)',
        divider: 'oklch(var(--divider) / <alpha-value>)',
        muted: 'oklch(var(--muted) / <alpha-value>)',
        'muted-foreground': 'oklch(var(--muted-foreground) / <alpha-value>)',
        primary: 'oklch(var(--primary) / <alpha-value>)',
        'primary-foreground': 'oklch(var(--primary-foreground) / <alpha-value>)',
        'primary-subtle': 'oklch(var(--primary-subtle) / <alpha-value>)',
        'primary-subtle-foreground': 'oklch(var(--primary-subtle-foreground) / <alpha-value>)',
        ring: 'oklch(var(--ring) / <alpha-value>)',
        destructive: 'oklch(var(--destructive) / <alpha-value>)',
        'destructive-foreground': 'oklch(var(--destructive-foreground) / <alpha-value>)',
        success: 'oklch(var(--success) / <alpha-value>)',
        'success-foreground': 'oklch(var(--success-foreground) / <alpha-value>)',
        warning: 'oklch(var(--warning) / <alpha-value>)',
        'warning-foreground': 'oklch(var(--warning-foreground) / <alpha-value>)',
        'success-subtle': 'oklch(var(--success-subtle) / <alpha-value>)',
        'success-subtle-foreground': 'oklch(var(--success-subtle-foreground) / <alpha-value>)',
        'warning-subtle': 'oklch(var(--warning-subtle) / <alpha-value>)',
        'warning-subtle-foreground': 'oklch(var(--warning-subtle-foreground) / <alpha-value>)',
        'warning-surface': 'oklch(var(--warning-surface) / <alpha-value>)',
        'warning-surface-foreground': 'oklch(var(--warning-surface-foreground) / <alpha-value>)',
        'destructive-subtle': 'oklch(var(--destructive-subtle) / <alpha-value>)',
        'destructive-subtle-foreground': 'oklch(var(--destructive-subtle-foreground) / <alpha-value>)',
        info: 'oklch(var(--info) / <alpha-value>)',
        'info-subtle': 'oklch(var(--info-subtle) / <alpha-value>)',
        'info-subtle-foreground': 'oklch(var(--info-subtle-foreground) / <alpha-value>)',
        // Colores de sintaxis del visor de código — rol propio, ver globals.css
        'code-tag': 'oklch(var(--code-tag) / <alpha-value>)',
        'code-keyword': 'oklch(var(--code-keyword) / <alpha-value>)',
        'code-string': 'oklch(var(--code-string) / <alpha-value>)',
        'code-number': 'oklch(var(--code-number) / <alpha-value>)',
        'code-comment': 'oklch(var(--code-comment) / <alpha-value>)',
      },
      borderRadius: {
        DEFAULT: '0.625rem',
      },
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
    },
  },
  plugins: [require('tailwindcss-animate')],
};
