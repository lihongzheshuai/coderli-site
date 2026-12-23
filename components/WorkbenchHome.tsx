'use client';

import React, { useState, useMemo, useCallback } from 'react';
import Link from 'next/link';
import {
  Code2,
  Cpu,
  Monitor,
  Database,
  Filter,
  AlignJustify,
  ChevronRight,
  SearchX,
  ArrowUpRight,
  Layers,
} from 'lucide-react';
import type { PostCardMeta } from '@/types/post';
import {
  getBadgeMeta,
  formatReadTimeCompact,
  type WorkbenchSidebarStats,
} from '@/lib/workbench';
import GoogleAd from '@/components/GoogleAd';
import ShareArticleButton from '@/components/ShareArticleButton';

type ScopeFilter =
  | { kind: 'all' }
  | { kind: 'ai' }
  | { kind: 'java' }
  | { kind: 'database' }
  | { kind: 'python-data' }
  | { kind: 'algo' }
  | { kind: 'series'; series: string };

export interface FeaturedSeriesItem {
  name: string;
  topic: PostCardMeta['topic'];
  topicName: string;
  count: number;
  latestDate: string;
  latestSlug: string;
  latestTitle: string;
  latestExcerpt: string;
}

interface WorkbenchHomeProps {
  initialPosts: PostCardMeta[];
  stats: WorkbenchSidebarStats;
  featuredSeries?: FeaturedSeriesItem[];
}

const PAGE_SIZE = 15;
const ENGINEERING_TOPICS = new Set(['ai', 'java', 'database', 'python-data', 'algo']);

function formatSeriesBadge(topic: PostCardMeta['topic']): { label: string; pill: string; stripe: string } {
  if (topic === 'ai') return { label: 'AI 工程', pill: 'wb-pill-ai', stripe: '#6366F1' };
  if (topic === 'database') return { label: 'SQL / 数据库', pill: 'wb-pill-gesp', stripe: '#14B8A6' };
  if (topic === 'python-data') return { label: 'Python 数据', pill: 'wb-pill-contest', stripe: '#D97706' };
  return { label: 'Java / Spring', pill: 'wb-pill-arch', stripe: '#3B82F6' };
}

function shortSeriesTitle(name: string): string {
  return name.replace(/(?:实战)?系列$/, '').trim();
}

export default function WorkbenchHome({
  initialPosts,
  stats,
  featuredSeries = [],
}: WorkbenchHomeProps) {
  const [allPosts, setAllPosts] = useState<PostCardMeta[]>(initialPosts);
  const [hasLoadedFull, setHasLoadedFull] = useState(false);
  const [isLoadingFull, setIsLoadingFull] = useState(false);

  const [scope, setScope] = useState<ScopeFilter>({ kind: 'all' });
  const [quickQuery, setQuickQuery] = useState('');
  const [compact, setCompact] = useState(false);
  const [page, setPage] = useState(1);

  const engineeringTotal = stats.engTotal + stats.algoCount;
  const legacyOiTotal = stats.gespTotal + stats.cspCount + stats.noipCount;

  const ensureFullIndex = useCallback(async () => {
    if (hasLoadedFull || isLoadingFull) return;
    setIsLoadingFull(true);
    try {
      const res = await fetch('/search-index.json', { cache: 'force-cache' });
      if (res.ok) {
        const raw: any[] = await res.json();
        const mapped: PostCardMeta[] = raw
          .filter(item => item && item.slug && ENGINEERING_TOPICS.has(item.topic))
          .map(item => ({
            slug: item.slug,
            title: item.title || item.slug,
            date: item.date || '',
            tags: Array.isArray(item.tags) ? item.tags.slice(0, 6) : [],
            readTime: item.readTime || '5 分钟',
            excerpt: item.excerpt || '',
            topic: item.topic || 'java',
            topicName: item.topicName || '技术笔记',
            subtopic: item.subtopic || '工程实战',
            series: item.series || undefined,
            seriesOrder: typeof item.seriesOrder === 'number' ? item.seriesOrder : undefined,
            previewImg: item.previewImg || null,
            previewGraphic: {
              symbol: item.previewGraphic?.symbol || 'OneCoder',
              title: item.previewGraphic?.title || '工程实战',
            },
          }));
        setAllPosts(mapped);
        setHasLoadedFull(true);
      }
    } catch {
      // Keep initial posts if offline
    } finally {
      setIsLoadingFull(false);
    }
  }, [hasLoadedFull, isLoadingFull]);

  function handleSelectScope(next: ScopeFilter) {
    setScope(next);
    setPage(1);
    if (next.kind !== 'all') {
      ensureFullIndex();
    }
  }

  function handleScopeLinkClick(e: React.MouseEvent<HTMLAnchorElement>, next: ScopeFilter) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    handleSelectScope(next);
  }

  function handleQuickFilter(val: string) {
    setQuickQuery(val);
    setPage(1);
    if (val.trim().length > 0) {
      ensureFullIndex();
    }
  }

  function handlePageChange(nextPage: number) {
    setPage(nextPage);
    if (nextPage > 1) {
      ensureFullIndex();
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function resetAll() {
    setScope({ kind: 'all' });
    setQuickQuery('');
    setPage(1);
  }

  const isUnfiltered = scope.kind === 'all' && !quickQuery.trim();

  const filteredPosts = useMemo(() => {
    const q = quickQuery.trim().toLowerCase();
    return allPosts.filter(post => {
      if (scope.kind === 'ai' && post.topic !== 'ai') return false;
      if (scope.kind === 'java' && post.topic !== 'java') return false;
      if (scope.kind === 'database' && post.topic !== 'database') return false;
      if (scope.kind === 'python-data' && post.topic !== 'python-data') return false;
      if (scope.kind === 'algo' && post.topic !== 'algo') return false;
      if (scope.kind === 'series') {
        if (post.series !== scope.series) return false;
      }

      if (q) {
        const haystack = `${post.title} ${post.slug} ${post.excerpt} ${post.series || ''} ${(post.tags || []).join(' ')}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [allPosts, scope, quickQuery]);

  const totalCountDisplay = hasLoadedFull
    ? filteredPosts.length
    : isUnfiltered
    ? engineeringTotal
    : filteredPosts.length;

  const totalPages = Math.max(1, Math.ceil(totalCountDisplay / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pagePosts = filteredPosts.slice(startIdx, startIdx + PAGE_SIZE);

  const paneTitle = useMemo(() => {
    switch (scope.kind) {
      case 'ai':
        return 'AI 工程与大模型实战';
      case 'java':
        return 'Java / Spring 架构与源码笔记';
      case 'database':
        return 'SQL 与数据库优化实战';
      case 'python-data':
        return 'Python 与数据工程实战';
      case 'algo':
        return '经典算法与工程实践';
      case 'series':
        return scope.series;
      default:
        return '现代软件工程与 AI 架构笔记';
    }
  }, [scope]);

  const yearsSince2012 = Math.max(14, new Date().getFullYear() - 2012);

  return (
    <div className="max-w-[1680px] mx-auto grid grid-cols-1 lg:grid-cols-[288px_minmax(0,1fr)] min-h-[calc(100vh-52px)]">
      {/* =========================================================
          LEFT STICKY PURE ENGINEERING SIDEBAR (Desktop lg+)
         ========================================================= */}
      <aside
        aria-label="工程专栏导航"
        className="hidden lg:flex flex-col justify-between gap-3 px-2.5 py-3 border-r sticky top-[52px] h-[calc(100vh-52px)] overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="space-y-3.5">
          {/* Group 1: Pure Engineering Tracks (sum strictly equals engineeringTotal) */}
          <div>
            <div className="flex items-center justify-between px-2.5 pb-1.5 wb-sb-group-title font-semibold tracking-[0.04em] text-[var(--ink-muted)]">
              <span>工程与架构</span>
              <span className="font-mono tnum">{engineeringTotal}</span>
            </div>

            <a
              href="/"
              onClick={e => handleScopeLinkClick(e, { kind: 'all' })}
              className="wb-sb-item"
              data-active={scope.kind === 'all'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--brand)' }} />
                <span className="truncate">全部工程文章</span>
              </span>
              <span className="font-mono tnum wb-sb-count">{engineeringTotal}</span>
            </a>

            <a
              href="/topics/ai/"
              onClick={e => handleScopeLinkClick(e, { kind: 'ai' })}
              className="wb-sb-item"
              data-active={scope.kind === 'ai'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--ai-fg)' }} />
                <span className="truncate">AI 工程与大模型</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">{stats.aiCount}</span>
            </a>

            <a
              href="/topics/java/"
              onClick={e => handleScopeLinkClick(e, { kind: 'java' })}
              className="wb-sb-item"
              data-active={scope.kind === 'java'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--arch-fg)' }} />
                <span className="truncate">Java / Spring 架构</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">{stats.javaCount}</span>
            </a>

            <a
              href="/topics/database/"
              onClick={e => handleScopeLinkClick(e, { kind: 'database' })}
              className="wb-sb-item"
              data-active={scope.kind === 'database'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--brand)' }} />
                <span className="truncate">SQL / 数据库优化</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">{stats.databaseCount}</span>
            </a>

            <a
              href="/topics/python-data/"
              onClick={e => handleScopeLinkClick(e, { kind: 'python-data' })}
              className="wb-sb-item"
              data-active={scope.kind === 'python-data'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--contest-fg)' }} />
                <span className="truncate">Python 与数据工程</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">{stats.pythonDataCount}</span>
            </a>

            <a
              href="/topics/algo/"
              onClick={e => handleScopeLinkClick(e, { kind: 'algo' })}
              className="wb-sb-item"
              data-active={scope.kind === 'algo'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <span className="w-[7px] h-[7px] rounded-full flex-shrink-0" style={{ backgroundColor: 'var(--ink-faint)' }} />
                <span className="truncate">经典算法与工程实践</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">{stats.algoCount}</span>
            </a>
          </div>

          {/* Group 2: All Active Engineering Series (count matches exact rows shown) */}
          {featuredSeries.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-2.5 pb-1.5 wb-sb-group-title font-semibold tracking-[0.04em] text-[var(--ink-muted)]">
                <span>热更连载专栏</span>
                <span className="font-mono tnum">{featuredSeries.length}</span>
              </div>
              <div className="space-y-0.5">
                {featuredSeries.map(s => {
                  const active = scope.kind === 'series' && scope.series === s.name;
                  return (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => handleSelectScope({ kind: 'series', series: s.name })}
                      className="wb-sb-item w-full text-left cursor-pointer"
                      data-active={active}
                      title={`${s.name}（共 ${s.count} 篇）`}
                    >
                      <span className="truncate">{shortSeriesTitle(s.name)}</span>
                      <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">{s.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* Bottom: Developer Community Card + Sibling Ecosystem Referral Card + AdSense */}
        <div className="space-y-2.5 flex-shrink-0 pt-1">
          <div className="wb-card p-3 space-y-2">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[11px] font-bold tracking-[0.03em] text-[var(--ink-muted)]">
                开发者技术交流社群
              </span>
              <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-[var(--brand-surface)] text-[var(--brand)]">
                免费开放
              </span>
            </div>
            <p className="text-[11.5px] text-[var(--ink-muted)] leading-snug">
              AI 工程、Java / Spring 架构、达梦 SQL 与实战源码交流，每日同步新文章。
            </p>
            <div className="flex flex-col gap-1.5">
              <a
                href="https://pd.qq.com/s/ctfe3n3i9t"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between px-2.5 py-1.5 rounded-[7px] text-[12px] font-semibold transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--brand)',
                  color: 'var(--brand-cta-text)',
                }}
              >
                <span>QQ 频道 · Java C++开发者乐园</span>
                <ArrowUpRight className="w-3.5 h-3.5 flex-shrink-0" />
              </a>
              <a
                href="https://qm.qq.com/q/qwy4BSW9La"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-between px-2.5 py-1.5 rounded-[7px] text-[12px] font-semibold bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:text-[var(--brand)] transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
              >
                <span>Java / AI QQ 群（982860385）</span>
                <ArrowUpRight className="w-3.5 h-3.5 flex-shrink-0" />
              </a>
            </div>
          </div>

          <div className="wb-card p-3 space-y-1.5">
            <div className="text-[11px] font-bold tracking-[0.03em] text-[var(--ink-muted)] mb-1">
              旗下独立站点生态
            </div>

            <a
              href="https://wiki.coderli.com/?utm_source=coderli_sidebar"
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-start justify-between gap-2 px-2 py-1.5 rounded-[7px] hover:bg-[var(--bg-subtle)] transition-colors"
            >
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors">
                  OneCoder 信奥 Wiki
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
                  GESP/CSP 考纲 · 真题 · 算法工具
                </div>
              </div>
              <ArrowUpRight className="w-3.5 h-3.5 text-[var(--brand)] flex-shrink-0 mt-0.5" />
            </a>

            <a
              href="https://invest.coderli.com/?utm_source=coderli_sidebar"
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-start justify-between gap-2 px-2 py-1.5 rounded-[7px] hover:bg-[var(--bg-subtle)] transition-colors border-t"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors">
                  投资数据实验室
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
                  龙虎榜 · 公募重仓 · 期货与宏观
                </div>
              </div>
              <ArrowUpRight className="w-3.5 h-3.5 text-[var(--contest-fg)] flex-shrink-0 mt-0.5" />
            </a>

            <a
              href="https://oi.coderli.com/debug-answers/?utm_source=coderli_sidebar"
              target="_blank"
              rel="noopener noreferrer"
              className="group flex items-start justify-between gap-2 px-2 py-1.5 rounded-[7px] hover:bg-[var(--bg-subtle)] transition-colors border-t"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors">
                  OI-Game 互动闯关站
                </div>
                <div className="text-[11px] text-[var(--ink-muted)] truncate mt-0.5">
                  代码除虫答案库 · 240 关免费练
                </div>
              </div>
              <ArrowUpRight className="w-3.5 h-3.5 text-[var(--brand)] flex-shrink-0 mt-0.5" />
            </a>

            <Link
              href="/topics/gesp/"
              prefetch={false}
              className="flex items-center justify-between pt-2 mt-1 border-t border-dashed text-[11px] font-medium text-[var(--ink-muted)] hover:text-[var(--brand)] transition-colors"
              style={{ borderColor: 'var(--border-strong)' }}
            >
              <span>历史信奥文章归档（{legacyOiTotal} 篇）</span>
              <span>→</span>
            </Link>
          </div>

          <GoogleAd
            slot="6734143049"
            format="auto"
            variant="sidebar"
            minHeight={160}
            instanceKey="home-sidebar"
            label="赞助推荐"
          />
        </div>
      </aside>

      {/* =========================================================
          RIGHT MAIN PURE ENGINEERING WORKBENCH PANE
         ========================================================= */}
      <div className="px-3 sm:px-5 lg:px-7 py-4 lg:py-5 min-w-0">
        {/* Global Pinned Migration Notice Banner (Visible Above the Fold on Desktop & Mobile) */}
        <section
          aria-label="信奥专栏迁移公告"
          className="rounded-[10px] px-4 py-3.5 sm:px-5 sm:py-4 mb-4 border-l-[4px]"
          style={{
            backgroundColor: 'var(--contest-bg)',
            borderLeftColor: 'var(--contest-fg)',
            boxShadow: 'inset 0 0 0 1px var(--contest-bd)',
          }}
        >
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex items-center px-2 py-0.5 rounded-[5px] text-[11px] font-bold tracking-[0.02em] bg-amber-700 text-white dark:bg-amber-400 dark:text-slate-950"
                >
                  站点分流公告
                </span>
                <span className="text-[14px] sm:text-[14.5px] font-bold text-[var(--ink-primary)] leading-snug">
                  寻找 GESP / CSP / NOIP 考纲与题解？信奥专栏已整体升级至独立百科新站
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed">
                主站 <strong className="font-mono text-[var(--ink-primary)]">www.coderli.com</strong> 现专注 AI 工程、Java/Spring 与数据库后端实战；全部最新 GESP 1–8 级考纲、每日洛谷题解与 6 大免费算法可视化工具均集中更新于{' '}
                <strong className="font-mono text-[var(--brand)]">wiki.coderli.com</strong>，本站保留历史信奥归档供查阅。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href="https://wiki.coderli.com/?utm_source=coderli_home_notice"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--brand)',
                  color: 'var(--brand-cta-text)',
                }}
              >
                <span>前往信奥 Wiki（新站）</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="https://oi.coderli.com/?utm_source=coderli_home_notice"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-2 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:text-[var(--brand)] transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
              >
                <span>OI-Game 刷题</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <Link
                href="/topics/gesp/"
                prefetch={false}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-[7px] text-[12px] font-semibold whitespace-nowrap text-[var(--contest-fg)] hover:underline"
              >
                <span>历史信奥归档（旧 · {legacyOiTotal} 篇）→</span>
              </Link>
            </div>
          </div>
        </section>

        {/* Editorial Engineering Masthead + KPI Tiles */}
        <div className="wb-masthead p-4 sm:p-5 lg:p-6 mb-5">
          <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div
                className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold mb-2.5 bg-[var(--brand-surface)] text-[var(--brand)] whitespace-nowrap"
                style={{ boxShadow: '0 0 0 1px var(--brand-border)' }}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)]" />
                <span>ONECODER ENGINEERING · 始于 2012</span>
              </div>
              <h1 className="text-[21px] sm:text-[25px] font-bold tracking-[-0.025em] leading-tight text-[var(--ink-primary)]">
                {paneTitle}
              </h1>
              <p className="text-[13.5px] text-[var(--ink-secondary)] mt-1.5 max-w-3xl leading-relaxed">
                14 年一线技术沉淀：专注 AI Agent 工程、Java / Spring 架构与 MySQL / 达梦调优。
                <span className="hidden sm:inline whitespace-nowrap text-[var(--ink-muted)]">
                  {' '}按 <kbd className="wb-kbd mx-0.5">⌘K</kbd> 毫秒直达任意专栏。
                </span>
              </p>

              {/* Pure Engineering Quick Scope Pills */}
              <div className="flex flex-wrap items-center gap-2 mt-3.5">
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'ai' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--ai-bg)] text-[var(--ai-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--ai-bd)' }}
                >
                  AI 工程 ({stats.aiCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'java' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--arch-bg)] text-[var(--arch-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--arch-bd)' }}
                >
                  Java / Spring ({stats.javaCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'database' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--brand-surface)] text-[var(--brand)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--brand-border)' }}
                >
                  SQL / 数据库 ({stats.databaseCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'python-data' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--contest-bg)] text-[var(--contest-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--contest-bd)' }}
                >
                  Python 数据 ({stats.pythonDataCount})
                </button>
              </div>
            </div>

            {/* Right: 3 Elevated Engineering KPI Stat Tiles */}
            <div className="grid grid-cols-3 gap-2.5 shrink-0 xl:w-[320px]">
              <div className="wb-kpi-tile p-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: '#14B8A6' }} />
                <div className="font-mono tnum text-[19px] sm:text-[21px] font-bold leading-none text-[var(--ink-primary)] mt-0.5">
                  {engineeringTotal.toLocaleString()}
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mt-1.5">工程深度文</div>
              </div>
              <div className="wb-kpi-tile p-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: '#3B82F6' }} />
                <div className="font-mono tnum text-[19px] sm:text-[21px] font-bold leading-none text-[var(--ink-primary)] mt-0.5">
                  {featuredSeries.length}
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mt-1.5">热更连载</div>
              </div>
              <div className="wb-kpi-tile p-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: '#6366F1' }} />
                <div className="font-mono tnum text-[19px] sm:text-[21px] font-bold leading-none text-[var(--ink-primary)] mt-0.5">
                  {yearsSince2012} 年
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mt-1.5">持续写作</div>
              </div>
            </div>
          </div>
        </div>

        {/* Full-Width 4-Column Active Engineering Series Showcase (elevated directly on canvas) */}
        {isUnfiltered && featuredSeries.length > 0 && (
          <section aria-label="热更工程连载专栏" className="mb-5">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10.5px] font-bold uppercase tracking-[0.07em] px-2 py-0.5 rounded-[5px] bg-[var(--brand-surface)] text-[var(--brand)]">
                  ACTIVE SERIES
                </span>
                <h2 className="text-[15.5px] font-bold text-[var(--ink-primary)]">
                  热更工程连载专栏
                </h2>
              </div>
              <span className="text-[12px] text-[var(--ink-muted)]">
                每日定时深耕 4 大核心技术线，点击卡片追更最新一期
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
              {featuredSeries.slice(0, 4).map(s => {
                const meta = formatSeriesBadge(s.topic);
                const preview = (s.latestExcerpt || s.latestTitle)
                  .replace(/^《[^》]+》第\s*\d+\s*篇[：:]\s*/, '')
                  .trim();
                return (
                  <Link
                    key={s.name}
                    href={`/${s.latestSlug}/`}
                    prefetch={false}
                    className="wb-card group relative overflow-hidden p-3.5 pt-4 flex flex-col justify-between gap-2.5 hover:shadow-[var(--shadow-card-hover)] transition-all"
                  >
                    <div
                      className="absolute top-0 left-0 right-0 h-[3px]"
                      style={{ backgroundColor: meta.stripe }}
                    />
                    <div>
                      <div className="flex items-center justify-between gap-1.5 mb-2">
                        <span className={`wb-pill ${meta.pill}`}>{meta.label}</span>
                        <span className="font-mono tnum text-[11px] font-semibold text-[var(--ink-muted)]">
                          连载 · {s.count} 篇
                        </span>
                      </div>
                      <div className="text-[14.5px] font-bold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors line-clamp-1">
                        {shortSeriesTitle(s.name)}
                      </div>
                      <p className="text-[12.5px] text-[var(--ink-muted)] line-clamp-2 mt-1.5 leading-relaxed">
                        {preview}
                      </p>
                    </div>
                    <div
                      className="flex items-center justify-between text-[11.5px] pt-2 border-t"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      <span className="font-mono tnum text-[var(--ink-faint)]">{s.latestDate}</span>
                      <span className="font-semibold text-[var(--brand)] inline-flex items-center gap-0.5">
                        进入连读
                        <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {/* Filter Tabs & Density Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-2.5">
          <div
            role="tablist"
            aria-label="工程专栏筛选"
            className="flex items-center gap-0.5 p-[3px] rounded-[8px] overflow-x-auto no-scrollbar"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              boxShadow: '0 0 0 1px var(--border-hairline)',
            }}
          >
            {(
              [
                { kind: 'all', label: '全部工程' },
                { kind: 'ai', label: 'AI 工程' },
                { kind: 'java', label: 'Java / Spring' },
                { kind: 'database', label: 'SQL / 数据库' },
                { kind: 'python-data', label: 'Python 数据' },
                { kind: 'algo', label: '经典算法' },
              ] as const
            ).map(tab => {
              const active = scope.kind === tab.kind;
              return (
                <button
                  key={tab.kind}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleSelectScope({ kind: tab.kind })}
                  className={`flex-shrink-0 px-2.5 sm:px-3 py-1 rounded-[6px] text-[12.5px] transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                      : 'font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                  style={
                    active
                      ? { boxShadow: '0 0 0 1px var(--border-strong), 0 1px 2px rgba(15,23,42,0.06)' }
                      : undefined
                  }
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <label
              className="flex-1 sm:flex-initial flex items-center gap-1.5 h-[34px] sm:h-[32px] px-2.5 rounded-[7px] bg-[var(--bg-surface)] focus-within:ring-2 focus-within:ring-[var(--brand)]"
              style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
            >
              <Filter className="w-3.5 h-3.5 text-[var(--ink-muted)] flex-shrink-0" />
              <span className="sr-only">在当前列表内快速过滤</span>
              <input
                type="search"
                value={quickQuery}
                onChange={e => handleQuickFilter(e.target.value)}
                placeholder="页内筛选标题或关键词…"
                className="w-full sm:w-[190px] bg-transparent border-none outline-none text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-faint)]"
              />
            </label>

            <button
              type="button"
              onClick={() => setCompact(v => !v)}
              aria-pressed={compact}
              className="hidden sm:inline-flex items-center gap-1.5 h-[32px] px-2.5 rounded-[7px] text-[12px] font-medium bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <AlignJustify className="w-3.5 h-3.5" />
              <span>{compact ? '卡片流视图' : '紧凑索引表'}</span>
            </button>
          </div>
        </div>

        {/* Pure Engineering Article Feed + Staggered Native In-Feed AdSense */}
        <div className="wb-card overflow-hidden">
          {compact ? (
            <div
              aria-hidden="true"
              className="hidden md:grid grid-cols-[100px_116px_minmax(0,1fr)_90px_58px_18px] items-center gap-3 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)] border-b"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <span>专栏</span>
              <span>系列 / 方向</span>
              <span>文章标题</span>
              <span className="text-right">发布日期</span>
              <span className="text-right">时长</span>
              <span />
            </div>
          ) : (
            <div
              className="flex items-center justify-between px-4 sm:px-5 py-2.5 text-[12px] text-[var(--ink-muted)] border-b"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <span className="font-semibold text-[var(--ink-secondary)]">
                工程实战最新文章 · 按更新时间倒序
              </span>
              <span className="font-mono tnum text-[11.5px]">
                第 {safePage} / {totalPages} 页 · 共 {totalCountDisplay.toLocaleString()} 篇
              </span>
            </div>
          )}

          {isLoadingFull && pagePosts.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--ink-muted)]">
              正在检索全部 {engineeringTotal.toLocaleString()} 篇工程索引…
            </div>
          ) : pagePosts.length === 0 ? (
            <div className="py-12 px-6 text-center" role="status" aria-live="polite">
              <div
                className="w-10 h-10 rounded-[10px] mx-auto mb-3 grid place-items-center text-[var(--ink-muted)] bg-[var(--bg-subtle)]"
                style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
              >
                <SearchX className="w-5 h-5" />
              </div>
              <h3 className="text-[15px] font-semibold text-[var(--ink-primary)] mb-1">
                当前筛选下暂无匹配文章
              </h3>
              <p className="text-[13px] text-[var(--ink-muted)] mb-3.5">
                试试清除筛选条件，或直接点击下方高频工程关键词：
              </p>
              <div className="inline-flex flex-wrap gap-2 justify-center">
                <button
                  type="button"
                  onClick={resetAll}
                  className="px-3 py-1 rounded-[6px] text-[12px] font-medium bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:text-[var(--brand)] cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  重置全部筛选
                </button>
                {['Spring Boot', 'EXPLAIN', 'Agent', 'ThreadLocal'].map(kw => (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => {
                      setScope({ kind: 'all' });
                      handleQuickFilter(kw);
                    }}
                    className="px-3 py-1 rounded-[6px] text-[12px] font-mono bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:text-[var(--brand)] cursor-pointer"
                    style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                  >
                    {kw}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div>
              {pagePosts.map((post, idx) => {
                const badge = getBadgeMeta(post);
                const pillCls =
                  post.topic === 'ai'
                    ? 'wb-pill-ai'
                    : post.topic === 'database'
                    ? 'wb-pill-gesp'
                    : post.topic === 'python-data' || post.topic === 'algo'
                    ? 'wb-pill-contest'
                    : 'wb-pill-arch';

                // Strictly staggered vertically below sidebar ad (after 4th and 10th article)
                const showTopFeedAd = idx === 3 && pagePosts.length >= 6;
                const showMidFeedAd = idx === 9 && pagePosts.length >= 12;

                return (
                  <React.Fragment key={post.slug}>
                    {compact ? (
                      <Link
                        href={`/${post.slug}/`}
                        prefetch={false}
                        title={post.title}
                        className="group flex flex-wrap md:grid md:grid-cols-[100px_116px_minmax(0,1fr)_90px_58px_18px] items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 border-b last:border-b-0 hover:bg-[var(--bg-hover)] transition-colors"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <span className={`wb-pill ${pillCls} order-1`}>{badge.label}</span>

                        <span className="hidden md:inline-flex items-center gap-1.5 min-w-0 order-2 text-[12px] text-[var(--ink-muted)] truncate">
                          {post.topic === 'ai' ? (
                            <Cpu className="w-3.5 h-3.5 flex-shrink-0" />
                          ) : post.topic === 'database' ? (
                            <Database className="w-3.5 h-3.5 flex-shrink-0" />
                          ) : post.topic === 'java' ? (
                            <Monitor className="w-3.5 h-3.5 flex-shrink-0" />
                          ) : (
                            <Code2 className="w-3.5 h-3.5 flex-shrink-0" />
                          )}
                          <span className="truncate">
                            {post.series ? shortSeriesTitle(post.series) : post.subtopic || '工程实战'}
                          </span>
                        </span>

                        <div className="order-3 flex-[1_0_100%] md:flex-initial min-w-0">
                          <div className="wb-table-title font-medium text-[var(--ink-primary)] group-hover:text-[var(--brand)] line-clamp-2 md:line-clamp-1 transition-colors">
                            {post.title}
                          </div>
                        </div>

                        <time
                          dateTime={post.date}
                          className="order-2 md:order-4 ml-auto md:ml-0 text-right font-mono tnum text-[11.5px] md:text-[12px] text-[var(--ink-muted)] whitespace-nowrap"
                        >
                          {post.date}
                        </time>

                        <span className="hidden md:block order-5 text-right font-mono tnum text-[12px] text-[var(--ink-muted)] whitespace-nowrap">
                          {formatReadTimeCompact(post.readTime)}
                        </span>

                        <span
                          aria-hidden="true"
                          className="hidden md:grid place-items-center order-6 text-[var(--ink-faint)] opacity-70 group-hover:opacity-100 group-hover:text-[var(--brand)] transition-colors"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </span>
                      </Link>
                    ) : (
                      <div
                        className="wb-feed-row group px-4 sm:px-5 py-3.5 sm:py-4 border-b last:border-b-0 hover:bg-[var(--bg-hover)] transition-colors"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 sm:gap-4">
                          <Link
                            href={`/${post.slug}/`}
                            prefetch={false}
                            title={post.title}
                            className="min-w-0 flex-1 block"
                          >
                            <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                              <span className={`wb-pill ${pillCls}`}>{badge.label}</span>
                              {post.series ? (
                                <span
                                  className="text-[11px] font-medium px-2 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]"
                                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                                >
                                  {shortSeriesTitle(post.series)}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-muted)]">
                                  <Layers className="w-3 h-3" />
                                  <span>{post.subtopic || '工程实战'}</span>
                                </span>
                              )}
                            </div>

                            <h3 className="text-[15.5px] sm:text-[16px] font-semibold tracking-[-0.012em] leading-snug text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors line-clamp-2">
                              {post.title}
                            </h3>

                            {post.excerpt && (
                              <p className="text-[13px] text-[var(--ink-muted)] line-clamp-2 mt-1 leading-relaxed">
                                {post.excerpt}
                              </p>
                            )}
                          </Link>

                          <div className="flex sm:flex-col items-center sm:items-end justify-between sm:justify-start gap-1.5 shrink-0 sm:pt-1">
                            <time
                              dateTime={post.date}
                              className="font-mono tnum text-[12px] font-medium text-[var(--ink-secondary)] whitespace-nowrap"
                            >
                              {post.date}
                            </time>
                            <div className="inline-flex items-center gap-2 text-[11.5px] text-[var(--ink-muted)] font-mono tnum">
                              <span>{formatReadTimeCompact(post.readTime)}</span>
                              <ShareArticleButton
                                title={post.title}
                                slug={post.slug}
                                excerpt={post.excerpt}
                                variant="card"
                              />
                              <Link
                                href={`/${post.slug}/`}
                                prefetch={false}
                                className="hidden sm:inline-flex items-center gap-0.5 font-sans font-semibold text-[var(--brand)] opacity-85 group-hover:opacity-100"
                              >
                                阅读
                                <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                              </Link>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {showTopFeedAd && (
                      <GoogleAd
                        slot="9656071817"
                        format="fluid"
                        layoutKey="-eu-2+fi-5k-by"
                        variant="in-feed"
                        minHeight={104}
                        instanceKey={`feed-ad-1-p${safePage}-${scope.kind}`}
                        label="赞助推荐 · 信息流精选"
                      />
                    )}

                    {showMidFeedAd && (
                      <GoogleAd
                        slot="2477304429"
                        format="auto"
                        variant="in-feed"
                        minHeight={104}
                        instanceKey={`feed-ad-2-p${safePage}-${scope.kind}`}
                        label="赞助推荐 · 开发者生态"
                      />
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}

          {/* Table Pagination Footer */}
          <div
            className="px-3.5 py-2.5 border-t flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--ink-muted)]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <span className="font-mono tnum">
              {pagePosts.length > 0
                ? `显示 ${startIdx + 1}–${startIdx + pagePosts.length} / 共 ${totalCountDisplay.toLocaleString()} 篇工程文章`
                : '0 条匹配结果'}
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => handlePageChange(safePage - 1)}
                className="px-2.5 py-1 rounded-[5px] text-[11.5px] font-medium bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
              >
                上一页
              </button>
              <span className="font-mono tnum px-2 text-[11.5px]">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => handlePageChange(safePage + 1)}
                className="px-2.5 py-1 rounded-[5px] text-[11.5px] font-medium bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
              >
                下一页
              </button>
            </div>
          </div>
        </div>

        {/* Bottom Ecosystem Strip: WeChat + Developer Community + Full Sibling Sites */}
        <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="wb-card p-3.5 flex items-center gap-3.5">
            <img
              src="/images/wechat_qrcode.jpg"
              alt="GESP / 信奥学习公众号二维码"
              loading="lazy"
              className="w-14 h-14 rounded-[6px] flex-shrink-0 object-cover"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                GESP / 信奥学习公众号
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                微信扫码关注，同步获取 GESP 1～8 级考纲精讲、真题解析与家长备考精选。
              </p>
            </div>
          </div>

          <div className="wb-card p-3.5 flex items-center gap-3.5">
            <img
              src="/images/java_qq_channel_qr.png"
              alt="Java C++开发者乐园 QQ频道二维码"
              loading="lazy"
              className="w-14 h-14 rounded-[6px] flex-shrink-0 object-contain bg-white p-0.5"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                开发者交流（QQ 频道 &amp; QQ 群）
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                QQ 频道号 <span className="font-mono text-[var(--ink-primary)]">coderlicom</span> · Java / AI QQ 群 <span className="font-mono text-[var(--ink-primary)]">982860385</span>
              </p>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[12px] font-medium">
                <a
                  href="https://pd.qq.com/s/ctfe3n3i9t"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[var(--brand)] hover:underline"
                >
                  <span>加入 QQ 频道</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
                <a
                  href="https://qm.qq.com/q/qwy4BSW9La"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[var(--ink-secondary)] hover:text-[var(--brand)] hover:underline"
                >
                  <span>一键加群</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
                <a
                  href="https://github.com/lihongzheshuai"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[var(--ink-muted)] hover:text-[var(--brand)]"
                >
                  <span>GitHub</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>
          </div>

          <div className="wb-card p-3.5 flex flex-col justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                OneCoder 独立子站矩阵
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                信奥考级、互动刷题与公开市场数据均已拆分独立垂直站点运行。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] font-medium">
              <a
                href="https://wiki.coderli.com/?utm_source=coderli_strip"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[var(--brand)] hover:underline"
              >
                <span>信奥 Wiki</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="https://invest.coderli.com/?utm_source=coderli_strip"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[var(--contest-fg)] hover:underline"
              >
                <span>投资数据实验室</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="https://oi.coderli.com/debug-answers/?utm_source=coderli_strip"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[var(--ink-secondary)] hover:text-[var(--brand)]"
              >
                <span>OI-Game</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </div>

        {/* Bottom Multiplex Recommendation Grid */}
        <GoogleAd
          slot="9994356075"
          format="autorelaxed"
          variant="banner"
          instanceKey="home-bottom-multiplex"
          label="广告推荐"
        />
      </div>
    </div>
  );
}
