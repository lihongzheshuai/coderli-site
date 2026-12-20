import type { Metadata } from 'next';
import Link from 'next/link';
import {
  AlertTriangle,
  Cpu,
  Coffee,
  Database,
  Archive,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Gamepad2,
  TrendingUp,
  Clock,
} from 'lucide-react';
import { getAllPosts, stripHtmlAndLatexForPlainText } from '@/lib/posts';
import NotFoundInteractive from '@/components/NotFoundInteractive';

export const metadata: Metadata = {
  title: '404 页面未找到 · OneCoder',
  description: '你访问的页面可能已迁移或不存在。可以通过全站搜索或下方导航直达 OneCoder 技术专栏、信奥 Wiki、OI-Game 与投研数据站。',
  robots: {
    index: false,
    follow: true,
  },
};

const CORE_TOPICS = [
  {
    href: '/topics/ai/',
    title: 'AI 工程与 Agent',
    desc: 'MCP 协议、上下文工程、RAG 检索优化与生产级 Agent 架构',
    icon: Cpu,
    badge: 'AI 实战',
  },
  {
    href: '/topics/java/',
    title: 'Java / Spring Boot',
    desc: 'Spring Boot 4.x 由浅入深连载、JVM 原理、并发与后端架构',
    icon: Coffee,
    badge: '后端核心',
  },
  {
    href: '/topics/database/',
    title: 'SQL / 数据库调优',
    desc: 'MySQL、InnoDB 索引、执行计划剖析、锁机制与达梦迁移实践',
    icon: Database,
    badge: '性能调优',
  },
  {
    href: '/archives/',
    title: '全站文章归档',
    desc: '始于 2012 年的完整技术沉淀，按时间线快速浏览全部博文',
    icon: Archive,
    badge: '完整目录',
  },
];

const ECOSYSTEM_SITES = [
  {
    name: '信奥 Wiki 知识库',
    domain: 'wiki.coderli.com',
    href: 'https://wiki.coderli.com/?utm_source=coderli_404',
    desc: 'GESP 1~8 级完整考纲与官方真题题解、CSP/NOIP 专题与 6 大免费算法可视化交互工具。',
    cta: '进入信奥 Wiki',
    icon: BookOpen,
  },
  {
    name: 'OI-Game 信奥远征',
    domain: 'oi.coderli.com',
    href: 'https://oi.coderli.com/?utm_source=coderli_404',
    desc: '免费 240 关游戏化刷题闯关、每日悬赏、代码除虫工坊、错题变式与 90/120 分钟全真模考。',
    cta: '进入在线闯关',
    icon: Gamepad2,
  },
  {
    name: 'OneCoder 投研数据站',
    domain: 'invest.coderli.com',
    href: 'https://invest.coderli.com/tools/?utm_source=coderli_404',
    desc: '免费公开数据工具：A 股公募重仓反查、多基金撞车检测、37 家游资 30 日雷达与收盘温度计。',
    cta: '打开免费自查工具',
    icon: TrendingUp,
  },
];

export default function NotFound() {
  const allPosts = getAllPosts();
  // Show latest 6 pure engineering/tech posts (exclude legacy GESP/CSP archives on main tech blog)
  const techPosts = allPosts
    .filter((p) => ['ai', 'java', 'database', 'python-data'].includes(p.topic))
    .slice(0, 6);

  return (
    <div className="max-w-[1080px] mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8" data-page="404">
      {/* AdSense Policy Guard: suppress any auto-injected ads on 404 error screens */}
      <style>{`ins.adsbygoogle, .google-auto-placed, .adsbygoogle-noablate { display: none !important; visibility: hidden !important; height: 0 !important; }`}</style>
      {/* Unmistakable 404 Hero Banner */}
      <section
        className="relative overflow-hidden rounded-[14px] p-6 sm:p-8"
        style={{
          backgroundColor: 'var(--bg-surface)',
          boxShadow: 'var(--shadow-card)',
        }}
      >
        {/* Top alert stripe for immediate 404 visual recognition */}
        <div
          className="absolute top-0 left-0 right-0 h-[4px]"
          style={{
            background: 'linear-gradient(90deg, #DC2626 0%, #F59E0B 45%, var(--brand) 100%)',
          }}
        />

        <div className="flex flex-col md:flex-row md:items-start gap-6">
          {/* Giant unmistakable 404 visual stamp */}
          <div
            className="flex-shrink-0 flex md:flex-col items-center justify-between md:justify-center gap-3 md:w-[168px] px-5 py-4 rounded-[12px] border"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'rgba(220, 38, 38, 0.28)',
            }}
          >
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11.5px] font-bold bg-rose-500/12 text-rose-600 dark:text-rose-400 border border-rose-500/25">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>HTTP 404</span>
            </div>
            <div className="font-mono tnum text-[52px] sm:text-[64px] font-black leading-none tracking-tight text-rose-600 dark:text-rose-400 select-none">
              404
            </div>
            <div className="hidden md:block text-[11px] font-mono uppercase tracking-widest text-[var(--ink-muted)]">
              Not Found
            </div>
          </div>

          {/* Clear explanation + Interactive recovery */}
          <div className="flex-1 min-w-0 space-y-3">
            <div>
              <h1 className="text-[22px] sm:text-[26px] font-bold tracking-tight text-[var(--ink-primary)] leading-snug">
                页面未找到（404）
              </h1>
              <p className="mt-1.5 text-[14px] text-[var(--ink-secondary)] leading-relaxed">
                你访问的链接可能已失效、拼写有误，或该类内容已升级迁移至 OneCoder 独立专题站点。可以直接用下方全站搜索定位原文，或从精选专栏继续浏览。
              </p>
            </div>

            <NotFoundInteractive />
          </div>
        </div>
      </section>

      {/* Main Blog Core Tech Columns */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-bold text-[var(--ink-primary)]">
            主站核心技术专栏
          </h2>
          <span className="text-[12px] text-[var(--ink-muted)]">
            www.coderli.com · 始于 2012
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
          {CORE_TOPICS.map((topic) => {
            const Icon = topic.icon;
            return (
              <Link
                key={topic.href}
                href={topic.href}
                className="group rounded-[10px] p-4 flex flex-col justify-between transition-all hover:-translate-y-0.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  boxShadow: 'var(--shadow-card)',
                }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2.5">
                    <span
                      className="w-8 h-8 rounded-[7px] grid place-items-center"
                      style={{
                        backgroundColor: 'var(--brand-surface)',
                        color: 'var(--brand)',
                      }}
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
                      {topic.badge}
                    </span>
                  </div>
                  <h3 className="text-[14.5px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors">
                    {topic.title}
                  </h3>
                  <p className="mt-1 text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                    {topic.desc}
                  </p>
                </div>
                <div className="mt-3 pt-2.5 border-t flex items-center gap-1 text-[12px] font-semibold text-[var(--brand)]" style={{ borderColor: 'var(--border-hairline)' }}>
                  <span>进入专栏</span>
                  <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-0.5 transition-transform" />
                </div>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Latest Fresh Tech Posts */}
      {techPosts.length > 0 && (
        <section className="space-y-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-bold text-[var(--ink-primary)]">
              最近更新的技术实战文章
            </h2>
            <Link
              href="/archives/"
              className="inline-flex items-center gap-1 text-[12.5px] font-medium text-[var(--brand)] hover:underline"
            >
              <span>查看全部归档</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {techPosts.map((post) => {
              const title = stripHtmlAndLatexForPlainText(post.title);
              return (
                <Link
                  key={post.slug}
                  href={`/${post.slug}/`}
                  className="group rounded-[10px] p-4 flex flex-col justify-between transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    boxShadow: 'var(--shadow-card)',
                  }}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--ink-muted)] mb-1.5">
                      <span className="font-semibold text-[var(--brand)]">
                        {post.topicName}
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono tnum">
                        <Clock className="w-3 h-3" />
                        {post.date}
                      </span>
                    </div>
                    <h3 className="text-[14px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors leading-snug line-clamp-2">
                      {title}
                    </h3>
                    {post.excerpt && (
                      <p className="mt-1.5 text-[12.5px] text-[var(--ink-muted)] line-clamp-2 leading-relaxed">
                        {post.excerpt}
                      </p>
                    )}
                  </div>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {/* OneCoder Ecosystem Matrix (Cross-Site Recovery & Discovery) */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <h2 className="text-[16px] font-bold text-[var(--ink-primary)]">
            OneCoder 旗下独立站点导航
          </h2>
          <span className="text-[12px] text-[var(--ink-muted)]">
            信奥考级 · 在线刷题 · 公开投研数据
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {ECOSYSTEM_SITES.map((site) => {
            const Icon = site.icon;
            return (
              <a
                key={site.domain}
                href={site.href}
                target="_blank"
                rel="noopener noreferrer"
                className="group rounded-[10px] p-4 flex flex-col justify-between transition-all hover:-translate-y-0.5"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  boxShadow: 'inset 0 0 0 1px var(--border-hairline)',
                }}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <div className="inline-flex items-center gap-2">
                      <Icon className="w-4 h-4 text-[var(--brand)]" />
                      <span className="text-[14px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors">
                        {site.name}
                      </span>
                    </div>
                    <ArrowUpRight className="w-3.5 h-3.5 text-[var(--ink-muted)] group-hover:text-[var(--brand)]" />
                  </div>
                  <div className="font-mono text-[11.5px] text-[var(--brand)] mb-1.5">
                    {site.domain}
                  </div>
                  <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
                    {site.desc}
                  </p>
                </div>
                <div className="mt-3 text-[12px] font-semibold text-[var(--ink-primary)] group-hover:text-[var(--brand)] transition-colors">
                  {site.cta} →
                </div>
              </a>
            );
          })}
        </div>
      </section>
    </div>
  );
}
