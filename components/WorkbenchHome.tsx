'use client';

import React, { useState, useMemo, useCallback } from 'react';
import Link from 'next/link';
import {
  Menu,
  BookOpen,
  Trophy,
  Star,
  Code2,
  Cpu,
  Monitor,
  Database,
  Filter,
  AlignJustify,
  PenLine,
  ChevronRight,
  SearchX,
  ArrowUpRight,
  Pin,
} from 'lucide-react';
import type { PostCardMeta } from '@/types/post';
import {
  GESP_LEVELS,
  extractProblemId,
  classifyPostKind,
  getBadgeMeta,
  formatReadTimeCompact,
  formatCompactTitle,
  type WorkbenchSidebarStats,
} from '@/lib/workbench';
import { getCategoryLink } from '@/lib/categories';
import OiGamePromo from '@/components/OiGamePromo';
import GoogleAd from '@/components/GoogleAd';
import ShareArticleButton from '@/components/ShareArticleButton';

type ScopeFilter =
  | { kind: 'all' }
  | { kind: 'gesp-level'; level: string }
  | { kind: 'gesp-other' }
  | { kind: 'csp' }
  | { kind: 'noip' }
  | { kind: 'algo' }
  | { kind: 'ai' }
  | { kind: 'java' }
  | { kind: 'database' }
  | { kind: 'python-data' };

type TypeTab = 'all' | 'syllabus' | 'problem' | 'arch';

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
  pinnedPosts?: PostCardMeta[];
  stats: WorkbenchSidebarStats;
  featuredSeries?: FeaturedSeriesItem[];
  spotlightPosts?: PostCardMeta[];
}

const PAGE_SIZE = 15;

export default function WorkbenchHome({
  initialPosts,
  pinnedPosts = [],
  stats,
  featuredSeries = [],
  spotlightPosts = [],
}: WorkbenchHomeProps) {
  const [allPosts, setAllPosts] = useState<PostCardMeta[]>(initialPosts);
  const [hasLoadedFull, setHasLoadedFull] = useState(false);
  const [isLoadingFull, setIsLoadingFull] = useState(false);

  const [scope, setScope] = useState<ScopeFilter>({ kind: 'all' });
  const [typeTab, setTypeTab] = useState<TypeTab>('all');
  const [quickQuery, setQuickQuery] = useState('');
  const [compact, setCompact] = useState(false);
  const [page, setPage] = useState(1);

  const ensureFullIndex = useCallback(async () => {
    if (hasLoadedFull || isLoadingFull) return;
    setIsLoadingFull(true);
    try {
      const res = await fetch('/search-index.json', { cache: 'force-cache' });
      if (res.ok) {
        const raw: any[] = await res.json();
        const mapped: PostCardMeta[] = raw
          .filter(item => item && item.slug)
          .map(item => ({
            slug: item.slug,
            title: item.title || item.slug,
            date: item.date || '',
            tags: Array.isArray(item.tags) ? item.tags.slice(0, 6) : [],
            readTime: item.readTime || '5 分钟',
            excerpt: item.excerpt || '',
            topic: item.topic || 'gesp',
            topicName: item.topicName || '技术笔记',
            subtopic: item.subtopic || '精讲',
            pinned: !!item.pinned || undefined,
            pinOrder: typeof item.pinOrder === 'number' ? item.pinOrder : item.pinned ? 1 : undefined,
            previewImg: item.previewImg || null,
            previewGraphic: {
              symbol: item.previewGraphic?.symbol || 'OneCoder',
              title: item.previewGraphic?.title || '技术专题',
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

  // Progressive enhancement: crawlers & Cmd/Ctrl/middle clicks follow real static hub URLs;
  // normal left-clicks filter the workbench instantaneously without page reload.
  function handleScopeLinkClick(e: React.MouseEvent<HTMLAnchorElement>, next: ScopeFilter) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) {
      return;
    }
    e.preventDefault();
    handleSelectScope(next);
  }

  function handleSelectType(next: TypeTab) {
    setTypeTab(next);
    setPage(1);
    if (next !== 'all') {
      ensureFullIndex();
    }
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
    setTypeTab('all');
    setQuickQuery('');
    setPage(1);
  }

  const isUnfiltered = scope.kind === 'all' && typeTab === 'all' && !quickQuery.trim();
  const showPinnedBanner = isUnfiltered && pinnedPosts.length > 0;
  const pinnedSlugSet = useMemo(() => new Set(pinnedPosts.map(p => p.slug)), [pinnedPosts]);

  const filteredPosts = useMemo(() => {
    const q = quickQuery.trim().toLowerCase();
    return allPosts.filter(post => {
      // Avoid duplicating pinned banner posts inside the default chronological stream
      if (showPinnedBanner && pinnedSlugSet.has(post.slug)) return false;

      // 1. Sidebar scope match
      if (scope.kind === 'gesp-level') {
        if (post.topic !== 'gesp' || post.subtopic !== scope.level) return false;
      } else if (scope.kind === 'gesp-other') {
        const known = GESP_LEVELS.some(l => l.level === post.subtopic);
        if (post.topic !== 'gesp' || known) return false;
      } else if (scope.kind === 'csp') {
        if (post.topic !== 'csp' || post.subtopic === 'NOIP') return false;
      } else if (scope.kind === 'noip') {
        if (post.topic !== 'csp' || post.subtopic !== 'NOIP') return false;
      } else if (scope.kind === 'algo') {
        if (post.topic !== 'algo') return false;
      } else if (scope.kind === 'ai') {
        if (post.topic !== 'ai') return false;
      } else if (scope.kind === 'java') {
        if (post.topic !== 'java') return false;
      } else if (scope.kind === 'database') {
        if (post.topic !== 'database') return false;
      } else if (scope.kind === 'python-data') {
        if (post.topic !== 'python-data') return false;
      }

      // 2. Segmented type match
      if (typeTab !== 'all') {
        const k = classifyPostKind(post);
        if (k !== typeTab) return false;
      }

      // 3. Inline query match
      if (q) {
        const haystack = `${post.title} ${post.slug} ${post.excerpt} ${post.subtopic} ${(post.tags || []).join(' ')}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }

      return true;
    });
  }, [allPosts, scope, typeTab, quickQuery, showPinnedBanner, pinnedSlugSet]);

  const totalCountDisplay = hasLoadedFull
    ? filteredPosts.length
    : isUnfiltered
    ? Math.max(0, stats.total - pinnedPosts.length)
    : filteredPosts.length;

  const totalPages = Math.max(1, Math.ceil(totalCountDisplay / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const startIdx = (safePage - 1) * PAGE_SIZE;
  const pagePosts = filteredPosts.slice(startIdx, startIdx + PAGE_SIZE);

  const paneTitle = useMemo(() => {
    switch (scope.kind) {
      case 'gesp-level':
        return `GESP ${scope.level} 专题索引`;
      case 'gesp-other':
        return 'GESP 综合考纲与专题';
      case 'csp':
        return 'CSP-J / S 竞赛真题索引';
      case 'noip':
        return 'NOIP 全国联赛真题索引';
      case 'algo':
        return 'LeetCode 与经典算法索引';
      case 'ai':
        return 'AI 工程与大模型实战';
      case 'java':
        return 'Java 服务端架构与日志笔记';
      case 'database':
        return '数据库技术与 SQL 优化';
      case 'python-data':
        return 'Python 与数据工程实战';
      default:
        return '全站题解与技术索引';
    }
  }, [scope]);

  const yearsSince2012 = Math.max(14, new Date().getFullYear() - 2012);

  return (
    <div className="max-w-[1680px] mx-auto grid grid-cols-1 lg:grid-cols-[288px_minmax(0,1fr)] min-h-[calc(100vh-52px)]">
      {/* =========================================================
          LEFT STICKY WORKBENCH SIDEBAR (Desktop lg+)
         ========================================================= */}
      <aside
        aria-label="知识库分类树"
        className="hidden lg:flex flex-col justify-between gap-3 px-2.5 py-3 border-r sticky top-[52px] h-[calc(100vh-52px)] overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div>
          {/* Root All Articles Node */}
          <div
            className="mb-2.5 pb-2.5 border-b"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <a
              href="/archives/"
              onClick={e => handleScopeLinkClick(e, { kind: 'all' })}
              className="wb-sb-item"
              data-active={scope.kind === 'all'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Menu className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">全部原创文章</span>
              </span>
              <span className="font-mono tnum wb-sb-count opacity-80">
                {stats.total.toLocaleString()}
              </span>
            </a>
          </div>

          {/* Group 1: GESP C++ Levels 1-8 (Stitch 2-Col Compact Grid — keeps all 3 tracks above the fold) */}
          <div className="mb-3">
            <div className="flex items-center justify-between px-2.5 pb-1.5 wb-sb-group-title font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              <Link
                href="/topics/gesp/"
                prefetch={false}
                className="hover:text-[var(--brand)] transition-colors"
              >
                GESP C++ 考级
              </Link>
              <span className="font-mono tnum">{stats.gespTotal}</span>
            </div>
            <div className="grid grid-cols-2 gap-1 px-1 mb-1">
              {GESP_LEVELS.map(spec => {
                const cnt = stats.gespLevels[spec.level] || 0;
                const active = scope.kind === 'gesp-level' && scope.level === spec.level;
                const levelHref = getCategoryLink('GESP', spec.level);
                return (
                  <a
                    key={spec.level}
                    href={levelHref}
                    onClick={e => handleScopeLinkClick(e, { kind: 'gesp-level', level: spec.level })}
                    className="wb-level-chip"
                    data-active={active}
                    title={`${spec.label} (${cnt} 篇)`}
                  >
                    <span className="truncate">{spec.level}</span>
                    <span className="font-mono tnum text-[11.5px] opacity-70 flex-shrink-0">
                      {cnt}
                    </span>
                  </a>
                );
              })}
            </div>
            {stats.gespOther > 0 && (
              <a
                href="/topics/gesp/"
                onClick={e => handleScopeLinkClick(e, { kind: 'gesp-other' })}
                className="wb-sb-item"
                data-active={scope.kind === 'gesp-other'}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <BookOpen className="w-4 h-4 flex-shrink-0" />
                  <span className="truncate">GESP 综合与考前策略</span>
                </span>
                <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                  {stats.gespOther}
                </span>
              </a>
            )}
          </div>

          {/* Group 2: Informatics Contests */}
          <div className="mb-3">
            <div className="flex items-center justify-between px-2.5 pb-1.5 wb-sb-group-title font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              <Link
                href="/topics/csp/"
                prefetch={false}
                className="hover:text-[var(--brand)] transition-colors"
              >
                信息学竞赛
              </Link>
              <span className="font-mono tnum">{stats.contestTotal}</span>
            </div>
            <a
              href="/topics/csp/"
              onClick={e => handleScopeLinkClick(e, { kind: 'csp' })}
              className="wb-sb-item"
              data-active={scope.kind === 'csp'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Trophy className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">CSP-J / S 竞赛真题</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.cspCount}
              </span>
            </a>
            <a
              href="/categories/CSP/NOIP/NOIP/"
              onClick={e => handleScopeLinkClick(e, { kind: 'noip' })}
              className="wb-sb-item"
              data-active={scope.kind === 'noip'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Star className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">NOIP 全国联赛</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.noipCount}
              </span>
            </a>
            <a
              href="/topics/algo/"
              onClick={e => handleScopeLinkClick(e, { kind: 'algo' })}
              className="wb-sb-item"
              data-active={scope.kind === 'algo'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Code2 className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">LeetCode / 经典算法</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.algoCount}
              </span>
            </a>
          </div>

          {/* Group 3: Engineering & Architecture */}
          <div>
            <div className="flex items-center justify-between px-2.5 pb-1.5 wb-sb-group-title font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              <Link
                href="/categories/"
                prefetch={false}
                className="hover:text-[var(--brand)] transition-colors"
              >
                工程与架构
              </Link>
              <span className="font-mono tnum">{stats.engTotal}</span>
            </div>
            <a
              href="/topics/ai/"
              onClick={e => handleScopeLinkClick(e, { kind: 'ai' })}
              className="wb-sb-item"
              data-active={scope.kind === 'ai'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Cpu className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">AI 工程与大模型</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.aiCount}
              </span>
            </a>
            <a
              href="/topics/java/"
              onClick={e => handleScopeLinkClick(e, { kind: 'java' })}
              className="wb-sb-item"
              data-active={scope.kind === 'java'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Monitor className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">Java 架构与日志</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.javaCount}
              </span>
            </a>
            <a
              href="/topics/database/"
              onClick={e => handleScopeLinkClick(e, { kind: 'database' })}
              className="wb-sb-item"
              data-active={scope.kind === 'database'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Database className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">数据库技术</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.databaseCount}
              </span>
            </a>
            <a
              href="/topics/python-data/"
              onClick={e => handleScopeLinkClick(e, { kind: 'python-data' })}
              className="wb-sb-item"
              data-active={scope.kind === 'python-data'}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Code2 className="w-4 h-4 flex-shrink-0" />
                <span className="truncate">Python 与数据工程</span>
              </span>
              <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)]">
                {stats.pythonDataCount}
              </span>
            </a>
          </div>
        </div>

        {/* Bottom Compact OI-Game Card + Sticky Sidebar AdSense Slot */}
        <div className="space-y-2.5 flex-shrink-0 pt-2">
          <OiGamePromo variant="compact" />
          <GoogleAd
            slot="6734143049"
            format="auto"
            variant="sidebar"
            minHeight={180}
            instanceKey="home-sidebar"
            label="赞助推荐"
          />
        </div>
      </aside>

      {/* =========================================================
          RIGHT MAIN INDEX WORKBENCH PANE (v3.0 Editorial Magazine)
         ========================================================= */}
      <div className="px-3 sm:px-5 lg:px-7 py-4 lg:py-5 min-w-0">
        {/* Bold Editorial Masthead Banner + Quick Jump + KPI Tiles */}
        <div className="wb-masthead p-4 sm:p-5 lg:p-6 mb-5">
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-full text-[11px] font-mono font-semibold mb-2.5 bg-[var(--brand-surface)] text-[var(--brand)]"
                   style={{ boxShadow: '0 0 0 1px var(--brand-border)' }}>
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--brand)]" />
                <span>ONECODER ARCHIVE · 始于 2012 · 严格 C++11 / AI / JAVA</span>
              </div>
              <h1 className="text-[22px] sm:text-[26px] font-bold tracking-[-0.025em] leading-tight text-[var(--ink-primary)]">
                {paneTitle}
              </h1>
              <p className="text-[13.5px] text-[var(--ink-secondary)] mt-1.5 max-w-2xl leading-relaxed">
                系统沉淀 CCF GESP 1~8 级与 CSP/NOIP 信奥真题解析，同步连载 AI 大模型工程与现代 Java 架构实战笔记。
                <span className="hidden sm:inline whitespace-nowrap text-[var(--ink-muted)]">
                  {' '}按 <kbd className="wb-kbd mx-0.5">⌘K</kbd> 毫秒直达任意题号。
                </span>
              </p>

              {/* Quick Scope Pills */}
              <div className="flex flex-wrap items-center gap-2 mt-3.5">
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'gesp-level', level: '六级' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--brand-surface)] text-[var(--brand)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--brand-border)' }}
                >
                  GESP 真题精讲 ({stats.gespTotal})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'ai' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--ai-bg)] text-[var(--ai-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--ai-bd)' }}
                >
                  AI 工程连载 ({stats.aiCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'java' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--arch-bg)] text-[var(--arch-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--arch-bd)' }}
                >
                  Java 架构实战 ({stats.javaCount})
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectScope({ kind: 'csp' })}
                  className="px-3 py-1 rounded-full text-[12px] font-semibold bg-[var(--contest-bg)] text-[var(--contest-fg)] hover:opacity-90 transition-opacity cursor-pointer"
                  style={{ boxShadow: '0 0 0 1px var(--contest-bd)' }}
                >
                  CSP / NOIP ({stats.cspCount + stats.noipCount})
                </button>
              </div>
            </div>

            {/* Right: 3 Elevated KPI Stat Tiles */}
            <div className="grid grid-cols-3 gap-2.5 shrink-0 xl:w-[320px]">
              <div className="wb-kpi-tile p-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: 'var(--brand)' }} />
                <div className="font-mono tnum text-[20px] sm:text-[22px] font-bold leading-none text-[var(--ink-primary)] mt-0.5">
                  {stats.total.toLocaleString()}
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mt-1.5">原创文章</div>
              </div>
              <div className="wb-kpi-tile p-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: 'var(--arch-fg)' }} />
                <div className="font-mono tnum text-[20px] sm:text-[22px] font-bold leading-none text-[var(--ink-primary)] mt-0.5">
                  {stats.gespTotal}
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mt-1.5">GESP 考级</div>
              </div>
              <div className="wb-kpi-tile p-3 relative overflow-hidden">
                <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: 'var(--contest-fg)' }} />
                <div className="font-mono tnum text-[20px] sm:text-[22px] font-bold leading-none text-[var(--ink-primary)] mt-0.5">
                  {yearsSince2012}年
                </div>
                <div className="text-[11px] font-medium text-[var(--ink-muted)] mt-1.5">持续沉淀</div>
              </div>
            </div>
          </div>
        </div>

        {/* Compact Horizontal Pinned Spotlight Strip (Above Featured & Recent Showcase) */}
        {showPinnedBanner && (
          <section aria-label="置顶导引" className="space-y-2.5 mb-4">
            {pinnedPosts.map(pinPost => {
              const cleanTitle = pinPost.title.replace(/^【置顶】\s*/, '');
              return (
                <Link
                  key={pinPost.slug}
                  href={`/${pinPost.slug}/`}
                  prefetch={false}
                  title={pinPost.title}
                  className="wb-pinned-banner group flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-4 px-4 py-2.5 sm:py-3"
                >
                  <div className="min-w-0 flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 flex-1">
                    <span className="wb-pill wb-pill-pin shrink-0 self-start sm:self-center">
                      <Pin className="w-3 h-3" />
                      <span>置顶导引</span>
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[14.5px] sm:text-[15px] font-bold leading-snug text-[var(--ink-primary)] group-hover:text-[var(--brand)] line-clamp-2 sm:line-clamp-1 transition-colors">
                        {cleanTitle}
                      </div>
                      {pinPost.excerpt && (
                        <p className="text-[12px] leading-relaxed text-[var(--ink-muted)] line-clamp-2 sm:line-clamp-1 mt-0.5">
                          {pinPost.excerpt}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0 pl-0 sm:pl-2">
                    <span className="font-mono tnum text-[11.5px] text-[var(--ink-muted)] whitespace-nowrap">
                      更新 {pinPost.date}
                    </span>
                    <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-[7px] text-[12px] font-semibold bg-[var(--brand)] text-white group-hover:opacity-95 transition-opacity whitespace-nowrap">
                      <span>进入总库</span>
                      <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                    </span>
                  </div>
                </Link>
              );
            })}
          </section>
        )}

        {/* Stitch Editorial Featured Series & GESP Spotlight Shelf (Default View Only) */}
        {scope.kind === 'all' && typeTab === 'all' && !quickQuery.trim() && (featuredSeries.length > 0 || spotlightPosts.length > 0) && (
          <section
            aria-label="精选技术连载与考级聚焦"
            className="grid grid-cols-1 xl:grid-cols-12 gap-3.5 mb-5"
          >
            {/* Left 7 cols: Ongoing Technical Series Showcase */}
            <div className="xl:col-span-7 wb-card p-4 sm:p-4.5 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10.5px] font-bold uppercase tracking-[0.07em] px-2 py-0.5 rounded-[5px] bg-[var(--brand-surface)] text-[var(--brand)]">
                    FEATURED SERIES
                  </span>
                  <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
                    精选工程连载与专题
                  </h2>
                </div>
                <div className="flex items-center gap-2.5 text-[12px] font-medium">
                  <Link href="/topics/ai/" prefetch={false} className="text-[var(--ink-secondary)] hover:text-[var(--brand)] transition-colors">
                    AI 工程 ({stats.aiCount})
                  </Link>
                  <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
                  <Link href="/topics/java/" prefetch={false} className="text-[var(--ink-secondary)] hover:text-[var(--brand)] transition-colors">
                    Java 架构 ({stats.javaCount})
                  </Link>
                  <span className="text-[var(--border-strong)]" aria-hidden="true">·</span>
                  <Link href="/topics/database/" prefetch={false} className="text-[var(--ink-secondary)] hover:text-[var(--brand)] transition-colors">
                    数据库 ({stats.databaseCount})
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {featuredSeries.slice(0, 2).map(s => (
                  <Link
                    key={s.name}
                    href={`/${s.latestSlug}/`}
                    prefetch={false}
                    className="wb-series-card group p-3.5 pt-4 flex flex-col justify-between gap-2.5"
                  >
                    <div
                      className="absolute top-0 left-0 right-0 h-[3px]"
                      style={{ backgroundColor: s.topic === 'ai' ? 'var(--ai-fg)' : 'var(--arch-fg)' }}
                    />
                    <div>
                      <div className="flex items-center justify-between gap-1.5 mb-2">
                        <span className={`wb-pill ${s.topic === 'ai' ? 'wb-pill-ai' : 'wb-pill-arch'}`}>
                          {s.topicName}
                        </span>
                        <span className="font-mono tnum text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                          连载 · {s.count} 篇
                        </span>
                      </div>
                      <div className="text-[15px] font-bold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors line-clamp-1">
                        {s.name}
                      </div>
                      <p className="text-[12.5px] text-[var(--ink-muted)] line-clamp-2 mt-1.5 leading-relaxed">
                        {(s.latestExcerpt || formatCompactTitle(s.latestTitle)).replace(/^《[^》]+》第\s*\d+\s*篇[：:]\s*/, '')}
                      </p>
                    </div>
                    <div className="flex items-center justify-between text-[11.5px] pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                      <span className="font-mono tnum text-[var(--ink-faint)]">更新 {s.latestDate}</span>
                      <span className="font-semibold text-[var(--brand)] inline-flex items-center gap-0.5">
                        进入连读 <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                      </span>
                    </div>
                  </Link>
                ))}

                {featuredSeries.length < 2 && (
                  <Link
                    href="/topics/java/"
                    prefetch={false}
                    className="wb-series-card group p-3.5 pt-4 flex flex-col justify-between gap-2.5"
                  >
                    <div className="absolute top-0 left-0 right-0 h-[3px]" style={{ backgroundColor: 'var(--arch-fg)' }} />
                    <div>
                      <div className="flex items-center justify-between gap-1.5 mb-2">
                        <span className="wb-pill wb-pill-arch">Java 架构</span>
                        <span className="font-mono tnum text-[11px] font-semibold px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-secondary)]">
                          {stats.javaCount} 篇沉淀
                        </span>
                      </div>
                      <div className="text-[15px] font-bold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors line-clamp-1">
                        现代 Java 服务端架构与源码演进
                      </div>
                      <p className="text-[12.5px] text-[var(--ink-muted)] line-clamp-2 mt-1.5 leading-relaxed">
                        涵盖虚拟线程并发、JVM 底层机制、高可用中间件与工程重构复盘。
                      </p>
                    </div>
                    <div className="flex items-center justify-between text-[11.5px] pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                      <span className="font-mono tnum text-[var(--ink-faint)]">持续更新中</span>
                      <span className="font-semibold text-[var(--brand)] inline-flex items-center gap-0.5">
                        浏览专栏 <ChevronRight className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </Link>
                )}
              </div>
            </div>

            {/* Right 5 cols: GESP / CSP Latest Spotlight */}
            <div className="xl:col-span-5 wb-card p-4 sm:p-4.5 flex flex-col justify-between gap-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[10.5px] font-bold uppercase tracking-[0.07em] px-2 py-0.5 rounded-[5px] bg-[var(--brand-surface)] text-[var(--brand)]">
                    GESP / CSP
                  </span>
                  <h2 className="text-[15px] font-bold text-[var(--ink-primary)]">
                    近期信奥考级精选
                  </h2>
                </div>
                <Link href="/topics/gesp/" prefetch={false} className="text-[12px] font-semibold text-[var(--brand)] hover:underline">
                  考级全集 →
                </Link>
              </div>

              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {spotlightPosts.slice(0, 4).map((sp, spIdx) => (
                  <Link
                    key={sp.slug}
                    href={`/${sp.slug}/`}
                    prefetch={false}
                    className="group flex items-center justify-between gap-2.5 py-2 first:pt-0.5 last:pb-0.5"
                  >
                    <div className="min-w-0 flex items-center gap-2">
                      <span className="font-mono tnum text-[11px] font-bold text-[var(--ink-faint)] w-4 shrink-0">
                        0{spIdx + 1}
                      </span>
                      <span className="wb-pill wb-pill-gesp flex-shrink-0">
                        {getBadgeMeta(sp).label.replace(/^GESP\s*/, '')}
                      </span>
                      <span className="text-[13px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] truncate transition-colors">
                        {formatCompactTitle(sp.title)}
                      </span>
                    </div>
                    <span className="font-mono tnum text-[11px] text-[var(--ink-faint)] flex-shrink-0">
                      {sp.date.slice(5)}
                    </span>
                  </Link>
                ))}
              </div>

              <a
                href="https://oi.coderli.com/?utm_source=coderli_spotlight"
                target="_blank"
                rel="noopener noreferrer"
                className="group px-3 py-2 rounded-[8px] flex items-center justify-between gap-2 text-[12px] transition-colors"
                style={{
                  backgroundColor: 'var(--brand-surface)',
                  boxShadow: '0 0 0 1px var(--brand-border)',
                }}
              >
                <span className="font-medium text-[var(--ink-primary)] truncate">
                  配套 <strong className="text-[var(--brand)]">240 关互动刷题</strong> + 108 套真题实战
                </span>
                <span className="inline-flex items-center gap-0.5 font-bold text-[var(--brand)] flex-shrink-0">
                  <span>去刷题</span>
                  <ArrowUpRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" />
                </span>
              </a>
            </div>
          </section>
        )}

        {/* Mobile-Only Horizontal Scrollable GESP Level Strip */}
        <div
          role="group"
          aria-label="GESP 等级快捷筛选"
          className="flex lg:hidden items-center gap-1.5 overflow-x-auto no-scrollbar -mx-3 px-3 pb-1.5 mb-2.5"
        >
          <button
            type="button"
            onClick={() => handleSelectScope({ kind: 'all' })}
            className="flex-shrink-0 min-h-[34px] px-3 rounded-[7px] text-[12.5px] font-medium transition-colors"
            style={
              scope.kind === 'all'
                ? {
                    backgroundColor: 'var(--brand-surface)',
                    color: 'var(--brand)',
                    fontWeight: 600,
                    boxShadow: '0 0 0 1px var(--brand-border)',
                  }
                : {
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                    boxShadow: '0 0 0 1px var(--border-hairline)',
                  }
            }
          >
            全部
          </button>
          {GESP_LEVELS.map(spec => {
            const active = scope.kind === 'gesp-level' && scope.level === spec.level;
            return (
              <button
                key={spec.level}
                type="button"
                onClick={() => handleSelectScope({ kind: 'gesp-level', level: spec.level })}
                className="flex-shrink-0 min-h-[34px] px-3 rounded-[7px] text-[12.5px] font-medium transition-colors"
                style={
                  active
                    ? {
                        backgroundColor: 'var(--brand-surface)',
                        color: 'var(--brand)',
                        fontWeight: 600,
                        boxShadow: '0 0 0 1px var(--brand-border)',
                      }
                    : {
                        backgroundColor: 'var(--bg-subtle)',
                        color: 'var(--ink-secondary)',
                        boxShadow: '0 0 0 1px var(--border-hairline)',
                      }
                }
              >
                {spec.level}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => handleSelectScope({ kind: 'csp' })}
            className="flex-shrink-0 min-h-[34px] px-3 rounded-[7px] text-[12.5px] font-medium transition-colors"
            style={
              scope.kind === 'csp'
                ? {
                    backgroundColor: 'var(--brand-surface)',
                    color: 'var(--brand)',
                    fontWeight: 600,
                    boxShadow: '0 0 0 1px var(--brand-border)',
                  }
                : {
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                    boxShadow: '0 0 0 1px var(--border-hairline)',
                  }
            }
          >
            CSP
          </button>
          <button
            type="button"
            onClick={() => handleSelectScope({ kind: 'java' })}
            className="flex-shrink-0 min-h-[34px] px-3 rounded-[7px] text-[12.5px] font-medium transition-colors"
            style={
              scope.kind === 'java'
                ? {
                    backgroundColor: 'var(--brand-surface)',
                    color: 'var(--brand)',
                    fontWeight: 600,
                    boxShadow: '0 0 0 1px var(--brand-border)',
                  }
                : {
                    backgroundColor: 'var(--bg-subtle)',
                    color: 'var(--ink-secondary)',
                    boxShadow: '0 0 0 1px var(--border-hairline)',
                  }
            }
          >
            Java
          </button>
        </div>

        {/* Filter & Density Toolbar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 mb-2.5">
          <div
            role="tablist"
            aria-label="内容类型筛选"
            className="grid grid-cols-4 sm:inline-flex items-center gap-0.5 p-[3px] rounded-[7px]"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              boxShadow: '0 0 0 1px var(--border-hairline)',
            }}
          >
            {(
              [
                { id: 'all', label: '最新更新' },
                { id: 'syllabus', label: '考纲精讲' },
                { id: 'problem', label: '真题题解' },
                { id: 'arch', label: '架构工程' },
              ] as const
            ).map(tab => {
              const active = typeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => handleSelectType(tab.id)}
                  className={`min-h-[30px] sm:min-h-0 px-2 sm:px-3 py-1 rounded-[5px] text-[12px] transition-colors cursor-pointer ${
                    active
                      ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface-elevated)]'
                      : 'font-medium text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                  }`}
                  style={
                    active
                      ? { boxShadow: '0 0 0 1px var(--border-hairline), 0 1px 2px rgba(15,23,42,0.06)' }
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
              className="flex-1 sm:flex-initial flex items-center gap-1.5 h-[34px] sm:h-[30px] px-2.5 rounded-[6px] bg-[var(--bg-canvas)] focus-within:ring-2 focus-within:ring-[var(--brand)]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <Filter className="w-3.5 h-3.5 text-[var(--ink-muted)] flex-shrink-0" />
              <span className="sr-only">在当前列表内快速过滤</span>
              <input
                type="search"
                value={quickQuery}
                onChange={e => handleQuickFilter(e.target.value)}
                placeholder="过滤当前列表…"
                className="w-full sm:w-[176px] bg-transparent border-none outline-none text-[12.5px] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)]"
              />
            </label>

            <button
              type="button"
              onClick={() => setCompact(v => !v)}
              aria-pressed={compact}
              className="hidden sm:inline-flex items-center gap-1.5 h-[30px] px-2.5 rounded-[6px] text-[12px] font-medium bg-[var(--bg-subtle)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] transition-colors cursor-pointer"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <AlignJustify className="w-3.5 h-3.5" />
              <span>{compact ? '卡片流视图' : '紧凑索引表'}</span>
            </button>
          </div>
        </div>

        {/* v3.0 Editorial Article Feed + In-Feed Native Monetization Ads */}
        <div className="wb-card overflow-hidden">
          {/* Desktop Header (Compact Table Mode Only) */}
          {compact ? (
            <div
              aria-hidden="true"
              className="hidden md:grid grid-cols-[88px_96px_minmax(0,1fr)_90px_58px_18px] items-center gap-3 px-3.5 py-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)] border-b"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-strong)',
              }}
            >
              <span>级别 / 专栏</span>
              <span>题号 / 类型</span>
              <span>标题与核心考点</span>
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
                精选内容清单 · 按更新时间倒序
              </span>
              <span className="font-mono tnum text-[11.5px]">
                第 {safePage} / {totalPages} 页 · 共 {totalCountDisplay.toLocaleString()} 篇
              </span>
            </div>
          )}

          {isLoadingFull && pagePosts.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--ink-muted)]">
              正在检索全站 {stats.total.toLocaleString()} 篇索引…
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
                试试清除筛选条件，或直接点击下方高频考点：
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
                {['P17456', '同余', '二分', 'SLF4J'].map(kw => (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => {
                      setScope({ kind: 'all' });
                      setTypeTab('all');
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
                const pid = extractProblemId(post.title, post.slug);
                const kind = classifyPostKind(post);
                const pillCls =
                  post.topic === 'ai'
                    ? 'wb-pill-ai'
                    : badge.track === 'gesp'
                    ? 'wb-pill-gesp'
                    : badge.track === 'contest'
                    ? 'wb-pill-contest'
                    : 'wb-pill-arch';

                const showTopFeedAd = idx === 3 && pagePosts.length >= 6;
                const showMidFeedAd = idx === 9 && pagePosts.length >= 12;

                return (
                  <React.Fragment key={post.slug}>
                    {compact ? (
                      <Link
                        href={`/${post.slug}/`}
                        prefetch={false}
                        title={post.title}
                        className={`group flex flex-wrap md:grid md:grid-cols-[88px_96px_minmax(0,1fr)_90px_58px_18px] items-center justify-between gap-x-3 gap-y-1.5 px-3.5 py-2 border-b last:border-b-0 hover:bg-[var(--bg-hover)] transition-colors ${
                          post.pinned ? 'wb-pinned-row' : ''
                        }`}
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <span className={`wb-pill ${post.pinned ? 'wb-pill-pin' : pillCls} order-1`}>
                          {post.pinned ? (
                            <>
                              <Pin className="w-3 h-3" />
                              <span>置顶</span>
                            </>
                          ) : (
                            badge.label
                          )}
                        </span>

                        <span className="hidden md:inline-flex items-center gap-1.5 min-w-0 order-2">
                          {post.pinned ? (
                            <span className={`wb-pill ${pillCls}`}>{badge.label}</span>
                          ) : pid ? (
                            <span className="font-mono tnum text-[12px] font-semibold text-[var(--ink-primary)]">
                              {pid}
                            </span>
                          ) : kind === 'syllabus' ? (
                            <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)] truncate">
                              <PenLine className="w-3.5 h-3.5 flex-shrink-0" />
                              <span>考纲精讲</span>
                            </span>
                          ) : kind === 'arch' ? (
                            <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)] truncate">
                              <Monitor className="w-3.5 h-3.5 flex-shrink-0" />
                              <span className="truncate">{post.series ? '专题连载' : post.subtopic || '工程实战'}</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)] truncate">
                              <Code2 className="w-3.5 h-3.5 flex-shrink-0" />
                              <span>题解笔记</span>
                            </span>
                          )}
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
                        className={`wb-feed-row group px-4 sm:px-5 py-3.5 sm:py-4 border-b last:border-b-0 hover:bg-[var(--bg-hover)] transition-colors ${
                          post.pinned ? 'wb-pinned-row' : ''
                        }`}
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 sm:gap-4">
                          <Link
                            href={`/${post.slug}/`}
                            prefetch={false}
                            title={post.title}
                            className="min-w-0 flex-1 block"
                          >
                            {/* Top Meta Chip Row */}
                            <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
                              {post.pinned && (
                                <span className="wb-pill wb-pill-pin">
                                  <Pin className="w-3 h-3" />
                                  <span>置顶</span>
                                </span>
                              )}
                              <span className={`wb-pill ${pillCls}`}>{badge.label}</span>
                              {pid && (
                                <span
                                  className="font-mono tnum text-[11px] font-bold px-1.5 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] text-[var(--ink-primary)]"
                                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                                >
                                  {pid}
                                </span>
                              )}
                              {post.series && (
                                <span
                                  className="text-[11px] font-medium px-2 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] text-[var(--ink-secondary)]"
                                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                                >
                                  连载 · {post.series}
                                </span>
                              )}
                              {!pid && !post.series && (
                                <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--ink-muted)]">
                                  {kind === 'syllabus' ? (
                                    <>
                                      <PenLine className="w-3 h-3" />
                                      <span>考纲精讲</span>
                                    </>
                                  ) : kind === 'arch' ? (
                                    <>
                                      <Monitor className="w-3 h-3" />
                                      <span>{post.subtopic || '工程实战'}</span>
                                    </>
                                  ) : (
                                    <>
                                      <Code2 className="w-3 h-3" />
                                      <span>题解笔记</span>
                                    </>
                                  )}
                                </span>
                              )}
                            </div>

                            {/* Prominent Article Headline */}
                            <h3 className="text-[15.5px] sm:text-[16px] font-semibold tracking-[-0.012em] leading-snug text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors line-clamp-2">
                              {post.title}
                            </h3>

                            {/* Rich Editorial Summary Excerpt */}
                            {post.excerpt && (
                              <p className="text-[13px] text-[var(--ink-muted)] line-clamp-2 mt-1 leading-relaxed">
                                {post.excerpt}
                              </p>
                            )}
                          </Link>

                          {/* Right Column: Clean Date, Reading Time, One-Click Share & Action Cue */}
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
                                className="hidden sm:inline-flex items-center gap-0.5 font-sans font-semibold text-[var(--brand)] opacity-80 group-hover:opacity-100"
                              >
                                阅读
                                <ChevronRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                              </Link>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* High-Viewability Native In-Feed Ad #1 (After 4th Article) */}
                    {showTopFeedAd && (
                      <GoogleAd
                        slot="9656071817"
                        format="fluid"
                        layoutKey="-eu-2+fi-5k-by"
                        variant="in-feed"
                        minHeight={104}
                        instanceKey={`feed-ad-1-p${safePage}-${scope.kind}-${typeTab}`}
                        label="赞助推荐 · 信息流精选"
                      />
                    )}

                    {/* High-Viewability Native In-Feed Ad #2 (After 10th Article) */}
                    {showMidFeedAd && (
                      <GoogleAd
                        slot="2477304429"
                        format="auto"
                        variant="in-feed"
                        minHeight={104}
                        instanceKey={`feed-ad-2-p${safePage}-${scope.kind}-${typeTab}`}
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
                ? `显示 ${startIdx + 1}–${startIdx + pagePosts.length} / 共 ${totalCountDisplay.toLocaleString()} 篇原创内容`
                : '0 条匹配结果'}
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => handlePageChange(safePage - 1)}
                className="px-2.5 py-1 rounded-[5px] text-[11.5px] font-medium bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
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
                className="px-2.5 py-1 rounded-[5px] text-[11.5px] font-medium bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
              >
                下一页
              </button>
            </div>
          </div>
        </div>

        {/* Secondary Utility Strip: WeChat QR + QQ Community + Full Archives */}
        <div className="mt-5 grid grid-cols-1 md:grid-cols-3 gap-3">
          <div className="wb-card p-3.5 flex items-center gap-3.5">
            <img
              src="/images/wechat_qrcode.jpg"
              alt="OneCoder GESP/CSP 学习公众号二维码"
              loading="lazy"
              className="w-14 h-14 rounded-[6px] flex-shrink-0 object-cover"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            />
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                GESP / CSP 学习公众号
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                微信扫码关注，同步获取每日考纲精讲与真题解析推送。
              </p>
            </div>
          </div>

          <div className="wb-card p-3.5 flex flex-col justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                技术交流与考级答疑群
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                C++ GESP/CSP 群（688906745）· Java/Python 群（982860385）
              </p>
            </div>
            <div className="flex items-center gap-3 text-[12px] font-medium">
              <a
                href="https://qm.qq.com/q/fykBPjH8ru"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[var(--brand)] hover:underline"
              >
                <span>加入信奥群</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="https://github.com/lihongzheshuai/yummy-code"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-0.5 text-[var(--ink-secondary)] hover:text-[var(--brand)]"
              >
                <span>GitHub 开源题库</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>

          <div className="wb-card p-3.5 flex flex-col justify-between gap-2">
            <div>
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">
                全站目录与专题直达
              </div>
              <p className="text-[12px] text-[var(--ink-muted)] mt-0.5 leading-snug">
                始于 2012 年的全部 {stats.total.toLocaleString()} 篇技术笔记按年份与多级目录归档。
              </p>
            </div>
            <div className="flex items-center gap-3 text-[12px] font-medium">
              <Link href="/archives/" prefetch={false} className="text-[var(--brand)] hover:underline">
                年份归档 →
              </Link>
              <Link href="/categories/" prefetch={false} className="text-[var(--ink-secondary)] hover:text-[var(--brand)]">
                多级分类
              </Link>
              <Link href="/tags/" prefetch={false} className="text-[var(--ink-secondary)] hover:text-[var(--brand)]">
                全部标签
              </Link>
            </div>
          </div>
        </div>

        {/* Bottom Horizontal Banner AdSense Unit */}
        <GoogleAd
          slot="6416549436"
          format="auto"
          variant="banner"
          minHeight={95}
          instanceKey="home-bottom-banner"
          label="赞助推荐 · 合作伙伴"
        />
      </div>
    </div>
  );
}
