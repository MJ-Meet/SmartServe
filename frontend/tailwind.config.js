/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        canvas: {
          DEFAULT: '#FAF8F5',
          subtle: '#F3EFE9',
          surface: '#FFFFFF',
        },
        ink: {
          DEFAULT: '#181512',
          secondary: '#575049',
          muted: '#7A7269',
        },
        brand: {
          DEFAULT: '#C65327',
          hover: '#A9431C',
          soft: '#FCEEE8',
          border: '#F3CBB9',
        },
        sage: {
          DEFAULT: '#1D7455',
          soft: '#E7F5EF',
        },
        line: {
          DEFAULT: '#E7E1D8',
          strong: '#D4CBC0',
        },
      },
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        serif: ['"Fraunces"', 'Georgia', 'serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(24, 21, 18, 0.04), 0 8px 24px -12px rgba(24, 21, 18, 0.08)',
        elevated: '0 2px 6px rgba(24, 21, 18, 0.05), 0 20px 44px -18px rgba(24, 21, 18, 0.14)',
      },
      keyframes: {
        'fade-up': {
          '0%': { opacity: '0', transform: 'translateY(12px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'pulse-soft': {
          '0%, 100%': { opacity: '1' },
          '50%': { opacity: '0.45' },
        },
      },
      animation: {
        'fade-up': 'fade-up 0.55s cubic-bezier(0.16, 1, 0.3, 1) forwards',
        'pulse-soft': 'pulse-soft 2.2s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
