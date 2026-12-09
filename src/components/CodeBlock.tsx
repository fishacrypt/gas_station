import { useState } from 'react'
import { Check, Copy } from 'lucide-react'

export default function CodeBlock({ code, title }: { code: string; title?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(code).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-ink">
      <div className="flex items-center justify-between border-b border-line bg-surface/60 px-4 py-2">
        <span className="label">{title ?? 'code'}</span>
        <button type="button" onClick={copy} className="flex min-h-[32px] items-center gap-1.5 text-xs text-mute hover:text-lime" aria-label="Copy code">
          {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-relaxed text-paper/85"><code>{code}</code></pre>
    </div>
  )
}
