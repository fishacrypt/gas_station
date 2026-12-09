/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#080A08',
        surface: '#171B18',
        raised: '#1E231F',
        lime: { DEFAULT: '#B8FF36', dim: '#8FCC24' },
        volt: '#E7FF54',
        paper: '#F4F5F0',
        mute: '#858D85',
        line: 'rgba(244,245,240,0.08)',
        danger: '#FF5C5C',
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'sans-serif'],
        sans: ['"DM Sans"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'Menlo', 'monospace'],
      },
      boxShadow: {
        glow: '0 0 32px -8px rgba(184,255,54,0.45)',
      },
      keyframes: {
        pulseDot: { '0%,100%': { opacity: '1' }, '50%': { opacity: '0.35' } },
        dash: { to: { strokeDashoffset: '-24' } },
      },
      animation: {
        pulseDot: 'pulseDot 2s ease-in-out infinite',
        dash: 'dash 1.6s linear infinite',
      },
    },
  },
  plugins: [],
}
