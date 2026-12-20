'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Search,
  Home,
  ArrowLeft,
  ArrowUpRight,
  Compass,
  BookOpen,
  Gamepad2,
  TrendingUp,
} from 'lucide-react';

interface SmartHint {
  badge: string;
  title: string;
  desc: string;
  links: Array<{ label: string; href: string; external?: boolean; icon: 'wiki' | 'oi' | 'invest' | 'topic' }>;
}

function detectSmartHint(path: string): SmartHint | null {
  const lower = path.toLowerCase();
  if (!lower || lower === '/' || lower === '/404' || lower === '/404/') return null;

  if (/(gesp|csp|noip|luogu|debug-answer|oi-game|信奥|题解|考纲)/.test(lower)) {
    return {
      badge: '智能迁移动向提示',
      title: '你在找 GESP / CSP / 信奥算法或代码除虫内容吗？',
      desc: 'OneCoder 信奥内容已独立升级为「信奥 Wiki 知识库」与「OI-Game 刷题闯关站」，内容更全且支持免费在线练习。',
      links: [
        { label: '前往信奥 Wiki（考纲 / 真题 / 工具）', href: 'https://wiki.coderli.com/?utm_source=coderli_404', external: true, icon: 'wiki' },
        { label: '前往 OI-Game（240关闯关 / 代码除虫）', href: 'https://oi.coderli.com/?utm_source=coderli_404', external: true, icon: 'oi' },
      ],
    };
  }

  if (/(lhb|fund|invest|etf|stock|futures|alert|youzi|龙虎榜|基金)/.test(lower)) {
    return {
      badge: '智能迁移动向提示',
      title: '你在找 A 股龙虎榜、公募基金重仓或市场温度计吗？',
      desc: '所有量化公开数据研报与免费交互查询工具均托管在独立的 OneCoder 投研数据站。',
      links: [
        { label: '前往投研站免费自查工具（/tools/）', href: 'https://invest.coderli.com/tools/?utm_source=coderli_404', external: true, icon: 'invest' },
        { label: '查看最新每日 / 周末复盘研报', href: 'https://invest.coderli.com/?utm_source=coderli_404', external: true, icon: 'invest' },
      ],
    };
  }

  if (/(spring|java|jvm|netty|mybatis|tomcat|maven|gradle)/.test(lower)) {
    return {
      badge: '猜你在找',
      title: '看起来你在找 Java / Spring Boot 架构系列文章',
      desc: '该链接可能已调整 slug，可以直接进入 Java / Spring 专栏目录或用上方搜索框定位原文。',
      links: [
        { label: '浏览 Java / Spring Boot 全部文章', href: '/topics/java/', icon: 'topic' },
      ],
    };
  }

  if (/(sql|mysql|postgres|innodb|redis|oracle|dm|达梦|database)/.test(lower)) {
    return {
      badge: '猜你在找',
      title: '看起来你在找 SQL 与数据库性能调优实战文章',
      desc: '可直接进入 SQL / 数据库调优专栏查找对应章节。',
      links: [
        { label: '浏览 SQL / 数据库专栏', href: '/topics/database/', icon: 'topic' },
      ],
    };
  }

  if (/(ai|llm|agent|mcp|rag|vllm|prompt|openai|claude|gemini)/.test(lower)) {
    return {
      badge: '猜你在找',
      title: '看起来你在找 AI Agent / MCP 工程实战文章',
      desc: '可直接进入 AI 工程专栏浏览最新连载。',
      links: [
        { label: '浏览 AI 工程专栏', href: '/topics/ai/', icon: 'topic' },
      ],
    };
  }

  return null;
}

export default function NotFoundInteractive() {
  const router = useRouter();
  const [missingPath, setMissingPath] = useState<string>('');

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const p = window.location.pathname + (window.location.search || '');
      setMissingPath(decodeURIComponent(p));
    }
  }, []);

  const hint = detectSmartHint(missingPath);

  const openSearch = () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('onecoder:open-search'));
    }
  };

  return (
    <div className="space-y-4">
      {missingPath && missingPath !== '/404/' && missingPath !== '/404' && (
        <div
          className="inline-flex flex-wrap items-center gap-2 max-w-full px-3 py-1.5 rounded-[7px] text-[12.5px] font-mono"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            boxShadow: 'inset 0 0 0 1px var(--border-hairline)',
          }}
        >
          <span className="text-[var(--ink-muted)] font-sans font-medium">请求路径：</span>
          <code className="text-rose-600 dark:text-rose-400 break-all">{missingPath}</code>
        </div>
      )}

      {/* Primary action bar: Search + Home + Back */}
      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <button
          type="button"
          onClick={openSearch}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-[8px] text-[13.5px] font-semibold transition-opacity hover:opacity-90 cursor-pointer"
          style={{
            backgroundColor: 'var(--brand)',
            color: 'var(--brand-cta-text)',
          }}
        >
          <Search className="w-4 h-4" />
          <span>全站搜索文章</span>
          <kbd className="ml-1 px-1.5 py-0.5 text-[11px] font-mono rounded bg-white/15 text-white/95">
            ⌘K
          </kbd>
        </button>

        <Link
          href="/"
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-[8px] text-[13.5px] font-medium bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors"
          style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
        >
          <Home className="w-4 h-4 text-[var(--brand)]" />
          <span>返回博客首页</span>
        </Link>

        <button
          type="button"
          onClick={() => router.back()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-[8px] text-[13.5px] font-medium bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
        >
          <ArrowLeft className="w-4 h-4" />
          <span>返回上一页</span>
        </button>
      </div>

      {/* Smart path-aware recovery callout */}
      {hint && (
        <div
          className="mt-4 p-4 rounded-[10px] flex flex-col gap-3"
          style={{
            backgroundColor: 'var(--brand-surface)',
            boxShadow: 'inset 0 0 0 1px var(--brand-border)',
          }}
        >
          <div className="flex items-start gap-2.5">
            <Compass className="w-4 h-4 text-[var(--brand)] mt-0.5 flex-shrink-0" />
            <div className="min-w-0">
              <div className="text-[11.5px] font-bold uppercase tracking-wider text-[var(--brand)] mb-0.5">
                {hint.badge}
              </div>
              <div className="text-[14.5px] font-semibold text-[var(--ink-primary)]">
                {hint.title}
              </div>
              <p className="text-[12.5px] text-[var(--ink-secondary)] mt-0.5 leading-relaxed">
                {hint.desc}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pl-6">
            {hint.links.map((item) => {
              const Icon =
                item.icon === 'wiki'
                  ? BookOpen
                  : item.icon === 'oi'
                  ? Gamepad2
                  : item.icon === 'invest'
                  ? TrendingUp
                  : Compass;
              return item.external ? (
                <a
                  key={item.href}
                  href={item.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-[12.5px] font-semibold bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:text-[var(--brand)] transition-colors"
                  style={{ boxShadow: '0 0 0 1px var(--brand-border)' }}
                >
                  <Icon className="w-3.5 h-3.5 text-[var(--brand)]" />
                  <span>{item.label}</span>
                  <ArrowUpRight className="w-3.5 h-3.5 opacity-70" />
                </a>
              ) : (
                <Link
                  key={item.href}
                  href={item.href}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-[12.5px] font-semibold bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:text-[var(--brand)] transition-colors"
                  style={{ boxShadow: '0 0 0 1px var(--brand-border)' }}
                >
                  <Icon className="w-3.5 h-3.5 text-[var(--brand)]" />
                  <span>{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
