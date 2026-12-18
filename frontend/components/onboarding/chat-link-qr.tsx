'use client'

import { useEffect, useState } from 'react'
import QRCode from 'qrcode'

/** The chat link as a QR code, drawn in the browser so the address never leaves it. */
export function ChatLinkQr({ url, alt }: { url: string; alt: string }) {
  const [source, setSource] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    QRCode.toDataURL(url, { margin: 1, width: 176, errorCorrectionLevel: 'M' })
      .then((dataUrl) => { if (live) setSource(dataUrl) })
      .catch(() => { if (live) setSource(null) })
    return () => { live = false }
  }, [url])
  // eslint-disable-next-line @next/next/no-img-element -- a data URL made here, which next/image cannot optimise
  return source ? <img src={source} alt={alt} width={176} height={176} className="size-44 rounded-md border border-border bg-white p-1" /> : <div className="size-44 rounded-md border border-border bg-muted/40" aria-hidden />
}
