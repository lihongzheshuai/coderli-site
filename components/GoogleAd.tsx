'use client';

import React, { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

interface GoogleAdProps {
  slot: string;
  format?: 'auto' | 'fluid' | 'rectangle' | 'autorelaxed';
  layout?: string;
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
  layout,
  layoutKey,
  responsive = true,
  className = '',
  label = '广告推荐',
  variant = 'banner',
  instanceKey = 'default',
}: GoogleAdProps) {
  const pathname = usePathname();
  const adRef = useRef<HTMLModElement | null>(null);
  const pushedKeyRef = useRef<string | null>(null);
  const compositeKey = `${pathname}-${slot}-${instanceKey}`;
  const resolvedLayout = layout ?? (format === 'fluid' && !layoutKey ? 'in-article' : undefined);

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
      : 'wb-ad-shell wb-ad-banner my-6';

  return (
    <div
      className={`${variantCls} text-center overflow-hidden ${className}`}
      aria-label={label}
    >
      <ins
        key={compositeKey}
        ref={adRef}
        className="adsbygoogle block w-full"
        style={{ display: 'block', textAlign: 'center' }}
        data-ad-client="ca-pub-7615326632728696"
        data-ad-slot={slot}
        data-ad-format={format}
        data-ad-layout={format === 'autorelaxed' ? undefined : resolvedLayout}
        data-ad-layout-key={format === 'autorelaxed' ? undefined : layoutKey}
        data-full-width-responsive={format === 'fluid' || format === 'autorelaxed' ? undefined : responsive ? 'true' : 'false'}
      />
    </div>
  );
}
