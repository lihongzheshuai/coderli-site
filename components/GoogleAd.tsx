'use client';

import React, { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

interface GoogleAdProps {
  slot: string;
  format?: 'auto' | 'fluid' | 'rectangle';
  layoutKey?: string;
  responsive?: boolean;
  minHeight?: number;
  className?: string;
  label?: string;
  variant?: 'banner' | 'in-feed' | 'sidebar';
  instanceKey?: string;
}

export default function GoogleAd({
  slot,
  format = 'auto',
  layoutKey,
  responsive = true,
  minHeight = 100,
  className = '',
  label = '赞助推荐',
  variant = 'banner',
  instanceKey = 'default',
}: GoogleAdProps) {
  const pathname = usePathname();
  const adRef = useRef<HTMLModElement | null>(null);
  const pushedKeyRef = useRef<string | null>(null);
  const compositeKey = `${pathname}-${slot}-${instanceKey}`;

  useEffect(() => {
    if (pushedKeyRef.current === compositeKey) return;
    try {
      if (typeof window !== 'undefined') {
        const adsbygoogle = (window as any).adsbygoogle || [];
        adsbygoogle.push({});
        pushedKeyRef.current = compositeKey;
      }
    } catch {
      // Ignore Adsbygoogle duplicate push errors on SPA navigation
    }
  }, [compositeKey]);

  const variantCls =
    variant === 'in-feed'
      ? 'wb-ad-shell wb-ad-infeed'
      : variant === 'sidebar'
      ? 'wb-ad-shell wb-ad-sidebar mt-3'
      : 'wb-ad-shell wb-ad-banner my-4';

  return (
    <div
      className={`${variantCls} text-center overflow-hidden ${className}`}
      aria-label={label}
    >
      <div className="flex items-center justify-between gap-2 mb-1.5 text-[10.5px] font-mono text-[var(--ink-faint)]">
        <span className="inline-flex items-center gap-1.5">
          <span
            className="inline-block w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: 'var(--brand)', opacity: 0.65 }}
          />
          <span className="uppercase tracking-[0.06em]">{label}</span>
        </span>
        <span className="px-1.5 py-0.5 rounded-[4px] bg-[var(--bg-canvas)] text-[9.5px] uppercase tracking-[0.05em]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}>
          AD
        </span>
      </div>

      <div style={{ minHeight: `${minHeight}px` }} className="w-full">
        <ins
          key={compositeKey}
          ref={adRef}
          className="adsbygoogle block w-full"
          style={{ display: 'block', minHeight: `${minHeight}px` }}
          data-ad-client="ca-pub-7615326632728696"
          data-ad-slot={slot}
          data-ad-format={format}
          data-ad-layout-key={layoutKey}
          data-full-width-responsive={responsive ? 'true' : 'false'}
        />
      </div>
    </div>
  );
}
