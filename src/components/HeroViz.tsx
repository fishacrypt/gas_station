import { motion, useReducedMotion } from 'framer-motion'

/** Node layout in a 520x440 viewBox. Labels describe the real flow: signed request -> relayer -> forwarder -> vault reimburses. */
const NODES = [
  { id: 'app', x: 90, y: 70, label: 'APPLICATION', sub: 'registers + funds' },
  { id: 'user', x: 90, y: 330, label: 'USER WALLET', sub: 'signs once' },
  { id: 'relayer', x: 270, y: 200, label: 'GAS RELAYER', sub: 'pays network fee' },
  { id: 'vault', x: 430, y: 80, label: 'SPONSOR VAULT', sub: 'reimburses' },
  { id: 'chain', x: 430, y: 330, label: 'QMS BLOCKCHAIN', sub: 'enforces quotas' },
] as const

const EDGES: { from: (typeof NODES)[number]['id']; to: (typeof NODES)[number]['id']; delay: number }[] = [
  { from: 'user', to: 'relayer', delay: 0 },
  { from: 'relayer', to: 'chain', delay: 0.8 },
  { from: 'chain', to: 'vault', delay: 1.6 },
  { from: 'vault', to: 'relayer', delay: 2.4 },
  { from: 'app', to: 'vault', delay: 3.2 },
]

const pos = (id: string) => NODES.find((n) => n.id === id)!

export default function HeroViz() {
  const reduce = useReducedMotion()
  return (
    <div className="glass relative aspect-[520/440] w-full overflow-hidden rounded-2xl paper-illustration">
      <div className="grid-bg absolute inset-0 opacity-60" aria-hidden />
      <svg viewBox="0 0 520 440" className="relative h-full w-full" role="img" aria-label="Flow: user wallet signs a request, the relayer submits it to the QMS blockchain, and the sponsor vault reimburses the relayer.">
        <defs>
          <radialGradient id="glow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#2855D9" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#2855D9" stopOpacity="0" />
          </radialGradient>
        </defs>
        {EDGES.map((e) => {
          const a = pos(e.from)
          const b = pos(e.to)
          return (
            <g key={`${e.from}-${e.to}`}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke="#2855D9" strokeOpacity="0.28" strokeWidth="1" strokeDasharray="4 8" className={reduce ? '' : 'animate-dash'} />
              {!reduce && (
                <motion.circle
                  r="3.5"
                  fill="#E9BD5D"
                  initial={{ cx: a.x, cy: a.y, opacity: 0 }}
                  animate={{ cx: [a.x, b.x], cy: [a.y, b.y], opacity: [0, 1, 1, 0] }}
                  transition={{ duration: 2.4, delay: e.delay, repeat: Infinity, repeatDelay: 2.4, ease: 'easeInOut' }}
                />
              )}
            </g>
          )
        })}
        {/* wireframe hex rings around the relayer */}
        <g transform={`translate(${pos('relayer').x} ${pos('relayer').y})`} fill="none" stroke="#2855D9" strokeOpacity="0.35">
          <circle r="78" fill="url(#glow)" stroke="none" />
          <polygon points="0,-46 40,-23 40,23 0,46 -40,23 -40,-23" />
          <polygon points="0,-62 54,-31 54,31 0,62 -54,31 -54,-31" strokeDasharray="2 6" />
        </g>
        {NODES.map((n) => (
          <g key={n.id} transform={`translate(${n.x} ${n.y})`}>
            <rect x="-56" y="-22" width="112" height="44" rx="6" fill="#FFFDF7" stroke="#2855D9" strokeOpacity={n.id === 'relayer' ? 0.9 : 0.45} />
            <circle cx="-44" cy="-10" r="2.5" fill="#2855D9" />
            <text y="-6" x="-36" fill="#20211F" fontSize="9" fontFamily="JetBrains Mono, monospace" letterSpacing="0.8">
              {n.label}
            </text>
            <text y="10" x="-36" fill="#77766F" fontSize="8.5" fontFamily="JetBrains Mono, monospace">
              {n.sub}
            </text>
          </g>
        ))}
        <text x="180" y="290" fill="#E9BD5D" fontSize="8.5" fontFamily="JetBrains Mono, monospace" opacity="0.85">EIP-712 request</text>
        <text x="330" y="270" fill="#E9BD5D" fontSize="8.5" fontFamily="JetBrains Mono, monospace" opacity="0.85">execute()</text>
        <text x="372" y="205" fill="#E9BD5D" fontSize="8.5" fontFamily="JetBrains Mono, monospace" opacity="0.85">credit</text>
      </svg>
      <p className="absolute bottom-3 left-4 font-mono text-[10px] uppercase tracking-[0.1em] text-mute">Illustration of the execution flow</p>
    </div>
  )
}
