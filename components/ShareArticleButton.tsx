'use client';

import React, { useState } from 'react';
import { Check, Copy, Share2 } from 'lucide-react';

export interface ShareArticleButtonProps {
  title: string;
  slug: string;
  excerpt?: string;
  variant?: 'header' | 'rail' | 'footer' | 'card';
}

export function buildArticleShareText(title: string, slug: string, excerpt?: string): string {
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim();
  const cleanSlug = String(slug || '').replace(/^\/+|\/+$/g, '');
  const url = `https://www.coderli.com/${cleanSlug}/`;
  const cleanExcerpt = String(excerpt || '')
    .replace(/\s+/g, ' ')
    .trim();
  const shortExcerpt =
    cleanExcerpt.length > 120 ? `${cleanExcerpt.slice(0, 119).trim()}…` : cleanExcerpt;

  const headline = cleanTitle.startsWith('【') ? cleanTitle : `【${cleanTitle}】`;
  if (shortExcerpt) {
    return `${headline}\n${shortExcerpt}\n阅读原文：${url}`;
  }
  return `${headline}\n阅读原文：${url}`;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export default function ShareArticleButton({
  title,
  slug,
  excerpt,
  variant = 'header',
}: ShareArticleButtonProps) {
  const [copied, setCopied] = useState(false);
  const shareText = buildArticleShareText(title, slug, excerpt);

  const handleCopy = async (e: React.MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const ok = await copyTextToClipboard(shareText);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    }
  };

  if (variant === 'card') {
    return (
      <button
        type="button"
        onClick={handleCopy}
        title="一键复制文章标题、简介与链接"
        aria-label={`一键分享 ${title}`}
        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] text-[11.5px] font-medium transition-colors cursor-pointer ${
          copied
            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] hover:text-[var(--brand)] hover:bg-[var(--brand-surface)]'
        }`}
        style={{
          boxShadow: copied
            ? 'inset 0 0 0 1px rgba(16, 185, 129, 0.35)'
            : 'inset 0 0 0 1px var(--border-hairline)',
        }}
      >
        {copied ? (
          <>
            <Check className="w-3 h-3 flex-shrink-0" />
            <span>已复制</span>
          </>
        ) : (
          <>
            <Share2 className="w-3 h-3 flex-shrink-0" />
            <span>分享</span>
          </>
        )}
      </button>
    );
  }

  if (variant === 'rail') {
    return (
      <button
        type="button"
        onClick={handleCopy}
        title="复制文章标题、简介与链接，方便直接粘贴转发"
        className={`flex items-center justify-center gap-1.5 w-full py-2 px-2.5 rounded-[6px] text-[12px] font-semibold transition-colors cursor-pointer ${
          copied
            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
            : 'bg-[var(--brand-surface)] text-[var(--brand)] hover:opacity-90'
        }`}
        style={{
          boxShadow: copied
            ? 'inset 0 0 0 1px rgba(16, 185, 129, 0.35)'
            : 'inset 0 0 0 1px var(--brand-border)',
        }}
      >
        {copied ? (
          <>
            <Check className="w-3.5 h-3.5 flex-shrink-0" />
            <span>已复制分享文案</span>
          </>
        ) : (
          <>
            <Share2 className="w-3.5 h-3.5 flex-shrink-0" />
            <span>一键分享（标题+简介+链接）</span>
          </>
        )}
      </button>
    );
  }

  if (variant === 'footer') {
    return (
      <div
        className="my-6 rounded-[8px] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3.5"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          boxShadow: '0 0 0 1px var(--border-hairline)',
        }}
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)] mb-1">
            <Share2 className="w-3.5 h-3.5 text-[var(--brand)] flex-shrink-0" />
            <span>一键分享本文（含标题、简介与链接，复制即粘贴）</span>
          </div>
          <p className="text-[12px] text-[var(--ink-muted)] line-clamp-2 leading-relaxed font-mono">
            {title.startsWith('【') ? title : `【${title}】`} · https://www.coderli.com/{slug.replace(/^\/+|\/+$/g, '')}/
          </p>
        </div>

        <button
          type="button"
          onClick={handleCopy}
          className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap flex-shrink-0 transition-colors cursor-pointer ${
            copied
              ? 'bg-emerald-600 text-white'
              : 'bg-[var(--brand)] text-white hover:opacity-90'
          }`}
        >
          {copied ? (
            <>
              <Check className="w-3.5 h-3.5 flex-shrink-0" />
              <span>已复制，去粘贴吧</span>
            </>
          ) : (
            <>
              <Copy className="w-3.5 h-3.5 flex-shrink-0" />
              <span>复制分享文案</span>
            </>
          )}
        </button>
      </div>
    );
  }

  // Default: variant === 'header'
  return (
    <button
      type="button"
      onClick={handleCopy}
      title="一键复制文章标题、简介与链接，方便转发到微信群/QQ群"
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-semibold whitespace-nowrap transition-colors cursor-pointer ${
        copied
          ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
          : 'bg-[var(--brand-surface)] text-[var(--brand)] hover:opacity-90'
      }`}
      style={{
        boxShadow: copied
          ? 'inset 0 0 0 1px rgba(16, 185, 129, 0.35)'
          : 'inset 0 0 0 1px var(--brand-border)',
      }}
    >
      {copied ? (
        <>
          <Check className="w-3.5 h-3.5 flex-shrink-0" />
          <span>已复制分享文案</span>
        </>
      ) : (
        <>
          <Share2 className="w-3.5 h-3.5 flex-shrink-0" />
          <span>一键分享</span>
        </>
      )}
    </button>
  );
}
