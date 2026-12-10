/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#f4f0e7',
        surface: '#eee9df',
        raised: '#fffdf7',
        lime: { DEFAULT: '#2855d9', dim: '#1739a4' },
        volt: '#e9bd5d',
        paper: '#20211f',
        mute: '#77766f',
        line: 'rgba(32,33,31,0.15)',
        danger: '#b53d36',
      },
      fontFamily: {
        display: ['"Space Grotesk"', 'sans-serif'],
        sans: ['"DM Sans"', 'sans-serif'],
        mono: ['"DM Mono"', 'Menlo', 'monospace'],
      },
      boxShadow: { glow: '3px 3px 0 rgba(32,33,31,0.14)' },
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
