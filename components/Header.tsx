'use client';

import React, { useEffect, useState, useCallback } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Code2,
  Search,
  Moon,
  Sun,
  ArrowUpRight,
  Menu,
  X,
  Archive,
  Layers,
  Database,
  Cpu,
  Monitor,
  RotateCcw,
  TrendingUp,
} from 'lucide-react';
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_STEPS,
  FontScaleStep,
  applyFontScale,
  formatFontScalePercent,
  readStoredFontScale,
  stepFontScale,
} from '@/lib/fontScale';

interface HeaderProps {
  postCount?: number;
}

const MIN_SCALE = FONT_SCALE_STEPS[0];
const MAX_SCALE = FONT_SCALE_STEPS[FONT_SCALE_STEPS.length - 1];

export default function Header(_props: HeaderProps) {
  const pathname = usePathname() || '/';
  const [isDark, setIsDark] = useState(false);
  const [fontScale, setFontScale] = useState<FontScaleStep>(DEFAULT_FONT_SCALE);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileFontOpen, setMobileFontOpen] = useState(false);

  const applyTheme = useCallback((dark: boolean) => {
    setIsDark(dark);
    const root = document.documentElement;
    root.classList.add('theme-switching');
    if (dark) {
      root.classList.add('dark');
      localStorage.setItem('theme', 'dark');
    } else {
      root.classList.remove('dark');
      localStorage.setItem('theme', 'light');
    }
    void root.offsetHeight;
    requestAnimationFrame(() => {
      root.classList.remove('theme-switching');
    });
  }, []);

  const updateFontScale = useCallback((nextScale: number) => {
    const applied = applyFontScale(nextScale);
    setFontScale(applied);
  }, []);

  useEffect(() => {
    const storedTheme = localStorage.getItem('theme');
    const dark = storedTheme === 'dark';
    setIsDark(dark);
    document.documentElement.classList.toggle('dark', dark);

    const storedScale = readStoredFontScale();
    setFontScale(storedScale);
    document.documentElement.style.setProperty('--font-scale', String(storedScale));
  }, []);

  useEffect(() => {
    setMobileMenuOpen(false);
    setMobileFontOpen(false);
  }, [pathname]);

  useEffect(() => {
    function onToggleEvent() {
      const next = !document.documentElement.classList.contains('dark');
      applyTheme(next);
    }
    function onFontScaleEvent(e: Event) {
      const custom = e as CustomEvent<FontScaleStep>;
      if (typeof custom.detail === 'number') {
        setFontScale(custom.detail);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        onToggleEvent();
      }
    }
    window.addEventListener('onecoder:toggle-theme', onToggleEvent);
    window.addEventListener('onecoder:font-scale-changed', onFontScaleEvent);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('onecoder:toggle-theme', onToggleEvent);
      window.removeEventListener('onecoder:font-scale-changed', onFontScaleEvent);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [applyTheme]);

  function openSearch() {
    window.dispatchEvent(new CustomEvent('onecoder:open-search'));
  }

  const isHome = pathname === '/' || pathname === '';
  const isAi = pathname.startsWith('/topics/ai');
  const isJava = pathname.startsWith('/topics/java');
  const isDatabase = pathname.startsWith('/topics/database');
  const isGespLegacy =
    pathname.startsWith('/topics/gesp') ||
    pathname.startsWith('/topics/csp') ||
    pathname.startsWith('/categories/GESP');
  const isArchives = pathname.startsWith('/archives');
  const isCustomScale = fontScale !== DEFAULT_FONT_SCALE;
  const canShrink = fontScale > MIN_SCALE;
  const canGrow = fontScale < MAX_SCALE;

  return (
    <>
      <header
        className="sticky top-0 z-30 h-[52px] backdrop-blur-md transition-colors"
        style={{
          backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 95%, transparent)',
          boxShadow: 'inset 0 -1px 0 var(--border-hairline)',
        }}
      >
        <div className="h-full max-w-[1680px] mx-auto grid grid-cols-[auto_1fr_auto] lg:grid-cols-[288px_minmax(0,1fr)_auto] items-center px-3 lg:px-0 lg:pr-6 gap-2 lg:gap-0">
          {/* Left Brand Column (288px aligned with desktop sidebar) */}
          <div
            className="h-full flex items-center gap-2 lg:gap-2.5 lg:px-4 lg:border-r lg:bg-[var(--bg-subtle)]"
            style={{
              borderColor: 'var(--border-hairline)',
            }}
          >
            <button
              type="button"
              onClick={() => {
                setMobileFontOpen(false);
                setMobileMenuOpen(v => !v);
              }}
              aria-label={mobileMenuOpen ? '关闭导航菜单' : '打开导航菜单'}
              aria-expanded={mobileMenuOpen}
              className="lg:hidden inline-flex items-center justify-center w-[34px] h-[34px] rounded-[7px] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              {mobileMenuOpen ? <X className="w-4 h-4" /> : <Menu className="w-4 h-4" />}
            </button>

            <Link href="/" prefetch={false} className="inline-flex items-center gap-2 group">
              <span
                className="w-[26px] h-[26px] rounded-[6px] grid place-items-center flex-shrink-0 transition-transform group-hover:scale-[1.03] bg-[#0F172A] text-white dark:bg-[#1A263C] dark:text-[#2DD4BF] dark:ring-1 dark:ring-white/15"
                aria-hidden="true"
              >
                <Code2 className="w-3.5 h-3.5 stroke-[2.4]" />
              </span>
              <span className="flex items-center gap-2">
                <strong className="text-[15px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)] whitespace-nowrap">
                  OneCoder
                </strong>
                <span
                  className="hidden sm:inline font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded-[4px] bg-[var(--bg-surface)] text-[var(--ink-muted)] whitespace-nowrap"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  始于 2012
                </span>
              </span>
            </Link>
          </div>

          {/* Center Command Search Trigger */}
          <div className="flex items-center justify-end lg:justify-start lg:px-5 min-w-0 gap-1.5">
            <button
              type="button"
              onClick={openSearch}
              aria-label="打开全站命令搜索面板 (⌘K)"
              className="hidden sm:flex items-center justify-between gap-2.5 w-full max-w-[400px] h-[34px] px-3 pr-2.5 rounded-[7px] text-[13px] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] bg-[var(--bg-subtle)] transition-all cursor-pointer"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <Search className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">
                  搜索文章、技术栈或题号…
                </span>
              </span>
              <kbd className="wb-kbd">⌘K</kbd>
            </button>

            <button
              type="button"
              onClick={openSearch}
              aria-label="搜索全站"
              className="sm:hidden flex-shrink-0 inline-flex items-center justify-center w-[34px] h-[34px] rounded-[7px] bg-[var(--bg-surface)] text-[var(--ink-primary)]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <Search className="w-4 h-4" />
            </button>
          </div>

          {/* Right Pure Engineering Navigation + Utility + Sibling Ecosystem Links */}
          <nav aria-label="主导航" className="flex items-center gap-1">
            <Link
              href="/"
              prefetch={false}
              className={`hidden md:inline-flex items-center px-2.5 py-1.5 rounded-[6px] wb-nav-link transition-colors ${
                isHome
                  ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                  : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              style={isHome ? { boxShadow: '0 0 0 1px var(--border-hairline)' } : undefined}
            >
              首页
            </Link>
            <Link
              href="/topics/ai/"
              prefetch={false}
              className={`hidden md:inline-flex items-center px-2.5 py-1.5 rounded-[6px] wb-nav-link transition-colors ${
                isAi
                  ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                  : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              style={isAi ? { boxShadow: '0 0 0 1px var(--border-hairline)' } : undefined}
            >
              AI 工程
            </Link>
            <Link
              href="/topics/java/"
              prefetch={false}
              className={`hidden md:inline-flex items-center px-2.5 py-1.5 rounded-[6px] wb-nav-link transition-colors ${
                isJava
                  ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                  : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              style={isJava ? { boxShadow: '0 0 0 1px var(--border-hairline)' } : undefined}
            >
              Java / Spring
            </Link>
            <Link
              href="/topics/database/"
              prefetch={false}
              className={`hidden xl:inline-flex items-center px-2.5 py-1.5 rounded-[6px] wb-nav-link transition-colors ${
                isDatabase
                  ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                  : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              style={isDatabase ? { boxShadow: '0 0 0 1px var(--border-hairline)' } : undefined}
            >
              SQL / 数据库
            </Link>
            <Link
              href="/topics/gesp/"
              prefetch={false}
              title="本站历史 GESP / CSP 信奥归档（新文章已迁至 wiki.coderli.com）"
              className={`hidden md:inline-flex items-center gap-1 px-2.5 py-1.5 rounded-[6px] wb-nav-link transition-colors whitespace-nowrap ${
                isGespLegacy
                  ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                  : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              style={isGespLegacy ? { boxShadow: '0 0 0 1px var(--border-hairline)' } : undefined}
            >
              <span>GESP/信奥</span>
              <span
                className="inline-flex items-center px-1 py-[1px] rounded-[4px] text-[10px] font-bold leading-none"
                style={{
                  backgroundColor: 'var(--contest-bg)',
                  color: 'var(--contest-fg)',
                  boxShadow: 'inset 0 0 0 1px var(--contest-bd)',
                }}
              >
                旧
              </span>
            </Link>
            <Link
              href="/archives/"
              prefetch={false}
              className={`hidden xl:inline-flex items-center px-2.5 py-1.5 rounded-[6px] wb-nav-link transition-colors ${
                isArchives
                  ? 'font-semibold text-[var(--ink-primary)] bg-[var(--bg-surface)]'
                  : 'font-medium text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
              }`}
              style={isArchives ? { boxShadow: '0 0 0 1px var(--border-hairline)' } : undefined}
            >
              归档
            </Link>

            <span
              className="hidden md:block w-px h-[18px] mx-1"
              style={{ backgroundColor: 'var(--border-hairline)' }}
              aria-hidden="true"
            />

            {/* Desktop Global Personal Font-Size Adjuster */}
            <div
              role="group"
              aria-label="全站字体大小调节（仅对当前浏览器生效）"
              className="hidden sm:inline-flex items-center h-[30px] rounded-[6px] bg-[var(--bg-subtle)] p-[2px]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <button
                type="button"
                disabled={!canShrink}
                onClick={() => updateFontScale(stepFontScale(fontScale, -1))}
                aria-label="缩小字体"
                title="缩小全站字体（仅对当前浏览器生效）"
                className="inline-flex items-center justify-center h-[26px] px-2 rounded-[4px] text-[12px] font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                A-
              </button>
              <button
                type="button"
                onClick={() => updateFontScale(DEFAULT_FONT_SCALE)}
                aria-label={`当前字号 ${formatFontScalePercent(fontScale)}，点击恢复默认字号`}
                title={`当前字号 ${formatFontScalePercent(fontScale)}（仅本机生效），点击恢复 100%`}
                className={`inline-flex items-center justify-center h-[26px] min-w-[34px] px-1.5 rounded-[4px] font-mono tnum text-[11px] font-semibold transition-colors cursor-pointer ${
                  isCustomScale
                    ? 'text-[var(--brand)] bg-[var(--brand-surface)]'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]'
                }`}
              >
                {isCustomScale ? formatFontScalePercent(fontScale) : 'Aa'}
              </button>
              <button
                type="button"
                disabled={!canGrow}
                onClick={() => updateFontScale(stepFontScale(fontScale, 1))}
                aria-label="放大字体"
                title="放大全站字体（仅对当前浏览器生效）"
                className="inline-flex items-center justify-center h-[26px] px-2 rounded-[4px] text-[12px] font-semibold text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-35 disabled:pointer-events-none transition-colors cursor-pointer"
              >
                A+
              </button>
            </div>

            <button
              type="button"
              onClick={() => applyTheme(!isDark)}
              aria-label={isDark ? '切换至浅色模式' : '切换至深色模式'}
              title={isDark ? '切换至浅色模式 (⌥T)' : '切换至深色模式 (⌥T)'}
              className="flex-shrink-0 grid place-items-center w-[34px] h-[34px] sm:w-8 sm:h-8 rounded-[7px] sm:rounded-[6px] bg-[var(--bg-surface)] sm:bg-transparent text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer sm:shadow-none"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>

            {/* Restrained Sibling-Site Links: 投资站 + 信奥 Wiki */}
            <a
              href="https://invest.coderli.com/?utm_source=coderli_header"
              target="_blank"
              rel="noopener noreferrer"
              className="hidden xl:inline-flex items-center gap-1 ml-0.5 px-2.5 py-1.5 rounded-[7px] text-[12.5px] font-medium whitespace-nowrap text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] bg-[var(--bg-surface)] transition-colors"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <TrendingUp className="w-3.5 h-3.5 text-[var(--contest-fg)]" />
              <span>投资站</span>
              <ArrowUpRight className="w-3 h-3 opacity-75" />
            </a>

            <a
              href="https://wiki.coderli.com/?utm_source=coderli_header"
              target="_blank"
              rel="noopener noreferrer"
              title="GESP / CSP / NOIP 最新考纲精讲、真题与算法可视化已迁至独立新站"
              className="inline-flex items-center gap-1 ml-0.5 px-2.5 py-1.5 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap transition-opacity hover:opacity-90"
              style={{
                backgroundColor: 'var(--brand)',
                color: 'var(--brand-cta-text)',
              }}
            >
              <span>信奥 Wiki</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
          </nav>
        </div>
      </header>

      {/* Mobile Quick Font-Size Bar */}
      {mobileFontOpen && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setMobileFontOpen(false)}
            className="sm:hidden fixed inset-0 top-[52px] z-20 bg-black/30 backdrop-blur-[1px]"
          />
          <div
            className="sm:hidden fixed inset-x-0 top-[52px] z-30 border-b px-3.5 py-2.5 flex items-center justify-between gap-2 shadow-lg"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[var(--ink-primary)]">字体大小调节</div>
              <div className="text-[11px] text-[var(--ink-muted)]">仅对当前浏览器生效，不影响他人</div>
            </div>
            <div
              role="group"
              aria-label="移动端字号调节"
              className="inline-flex items-center rounded-[7px] bg-[var(--bg-subtle)] p-0.5 flex-shrink-0 divide-x divide-[var(--border-hairline)]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <button
                type="button"
                disabled={!canShrink}
                onClick={() => updateFontScale(stepFontScale(fontScale, -1))}
                className="h-[32px] px-3 text-[13px] font-semibold text-[var(--ink-primary)] disabled:opacity-35"
              >
                A-
              </button>
              <button
                type="button"
                onClick={() => updateFontScale(DEFAULT_FONT_SCALE)}
                className={`h-[32px] min-w-[48px] px-2 font-mono tnum text-[12px] font-semibold ${
                  isCustomScale ? 'text-[var(--brand)] bg-[var(--brand-surface)]' : 'text-[var(--ink-muted)]'
                }`}
              >
                {formatFontScalePercent(fontScale)}
              </button>
              <button
                type="button"
                disabled={!canGrow}
                onClick={() => updateFontScale(stepFontScale(fontScale, 1))}
                className="h-[32px] px-3 text-[13px] font-semibold text-[var(--ink-primary)] disabled:opacity-35"
              >
                A+
              </button>
            </div>
          </div>
        </>
      )}

      {/* Mobile Navigation Drawer (Pure Engineering + Sibling Ecosystem incl. Invest) */}
      {mobileMenuOpen && (
        <>
          <div
            aria-hidden="true"
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden fixed inset-0 top-[52px] z-20 bg-black/35 backdrop-blur-[1px]"
          />
          <div
            className="lg:hidden fixed inset-x-0 top-[52px] z-30 border-b px-4 py-3.5 space-y-3 shadow-lg max-h-[calc(100vh-52px)] overflow-y-auto"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
            }}
          >
            <div className="grid grid-cols-2 gap-1.5">
              <Link href="/" prefetch={false} className="wb-sb-item" data-active={isHome}>
                <span className="flex items-center gap-2">
                  <Layers className="w-3.5 h-3.5" />
                  <span>全部工程</span>
                </span>
              </Link>
              <Link href="/topics/ai/" prefetch={false} className="wb-sb-item" data-active={isAi}>
                <span className="flex items-center gap-2">
                  <Cpu className="w-3.5 h-3.5" />
                  <span>AI 工程</span>
                </span>
              </Link>
              <Link href="/topics/java/" prefetch={false} className="wb-sb-item" data-active={isJava}>
                <span className="flex items-center gap-2">
                  <Monitor className="w-3.5 h-3.5" />
                  <span>Java / Spring</span>
                </span>
              </Link>
              <Link href="/topics/database/" prefetch={false} className="wb-sb-item" data-active={isDatabase}>
                <span className="flex items-center gap-2">
                  <Database className="w-3.5 h-3.5" />
                  <span>SQL / 数据库</span>
                </span>
              </Link>
              <Link
                href="/topics/python-data/"
                prefetch={false}
                className="wb-sb-item"
                data-active={pathname.startsWith('/topics/python-data')}
              >
                <span className="flex items-center gap-2">
                  <Code2 className="w-3.5 h-3.5" />
                  <span>Python 数据</span>
                </span>
              </Link>
              <Link href="/topics/gesp/" prefetch={false} className="wb-sb-item" data-active={isGespLegacy}>
                <span className="flex items-center gap-1.5 min-w-0">
                  <Archive className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="truncate">GESP/信奥</span>
                  <span
                    className="inline-flex items-center px-1 py-[1px] rounded-[4px] text-[10px] font-bold leading-none flex-shrink-0"
                    style={{
                      backgroundColor: 'var(--contest-bg)',
                      color: 'var(--contest-fg)',
                      boxShadow: 'inset 0 0 0 1px var(--contest-bd)',
                    }}
                  >
                    旧
                  </span>
                </span>
              </Link>
              <Link href="/archives/" prefetch={false} className="wb-sb-item" data-active={isArchives}>
                <span className="flex items-center gap-2">
                  <Archive className="w-3.5 h-3.5" />
                  <span>全站归档</span>
                </span>
              </Link>
            </div>

            {/* Sibling Ecosystem Sites */}
            <div
              className="rounded-[10px] p-3 space-y-2 bg-[var(--bg-subtle)]"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <div className="text-[11.5px] font-semibold text-[var(--ink-muted)]">
                旗下独立站点生态
              </div>
              <div className="grid grid-cols-1 gap-1.5">
                <a
                  href="https://wiki.coderli.com/?utm_source=coderli_mobile"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between px-2.5 py-2 rounded-[7px] bg-[var(--bg-surface)] text-[12.5px]"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  <div>
                    <div className="font-semibold text-[var(--ink-primary)]">OneCoder 信奥 Wiki（新站）</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">GESP/CSP 考纲 · 真题 · 6 大算法工具</div>
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-[var(--brand)] flex-shrink-0" />
                </a>
                <a
                  href="https://invest.coderli.com/?utm_source=coderli_mobile"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between px-2.5 py-2 rounded-[7px] bg-[var(--bg-surface)] text-[12.5px]"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  <div>
                    <div className="font-semibold text-[var(--ink-primary)]">OneCoder 投资洞察</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">基金持仓 · 龙虎榜 · 盘面数据</div>
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-[var(--contest-fg)] flex-shrink-0" />
                </a>
                <a
                  href="https://oi.coderli.com/debug-answers/?utm_source=coderli_mobile"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center justify-between px-2.5 py-2 rounded-[7px] bg-[var(--bg-surface)] text-[12.5px]"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  <div>
                    <div className="font-semibold text-[var(--ink-primary)]">OI-Game 互动闯关站</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">代码除虫答案库 · 240 关免费练</div>
                  </div>
                  <ArrowUpRight className="w-3.5 h-3.5 text-[var(--brand)] flex-shrink-0" />
                </a>
              </div>
            </div>

            {/* Font-Size Row inside Mobile Drawer */}
            <div
              className="pt-2.5 border-t flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <span className="text-[12.5px] font-medium text-[var(--ink-secondary)]">字号调节（仅本机）</span>
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={!canShrink}
                  onClick={() => updateFontScale(stepFontScale(fontScale, -1))}
                  className="h-[30px] px-2.5 rounded-[6px] text-[12.5px] font-semibold bg-[var(--bg-subtle)] text-[var(--ink-primary)] disabled:opacity-35"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  A-
                </button>
                <button
                  type="button"
                  onClick={() => updateFontScale(DEFAULT_FONT_SCALE)}
                  className={`h-[30px] px-2.5 rounded-[6px] font-mono tnum text-[12px] font-semibold inline-flex items-center gap-1 ${
                    isCustomScale
                      ? 'bg-[var(--brand-surface)] text-[var(--brand)]'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                  }`}
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  {formatFontScalePercent(fontScale)}
                  {isCustomScale && <RotateCcw className="w-3 h-3" />}
                </button>
                <button
                  type="button"
                  disabled={!canGrow}
                  onClick={() => updateFontScale(stepFontScale(fontScale, 1))}
                  className="h-[30px] px-2.5 rounded-[6px] text-[12.5px] font-semibold bg-[var(--bg-subtle)] text-[var(--ink-primary)] disabled:opacity-35"
                  style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
                >
                  A+
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
