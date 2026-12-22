import React from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { BookOpen, Trophy, Code2, Cpu, Monitor, Database, ArrowUpRight } from 'lucide-react';
import { getAllPosts, sortPostsWithPinnedFirst, toPostCardMeta } from '@/lib/posts';
import GoogleAd from '@/components/GoogleAd';
import TopicPostList from '@/components/TopicPostList';
import PopularTagsCard from '@/components/PopularTagsCard';
import OiGamePromo from '@/components/OiGamePromo';

const topicMetaMap: Record<
  string,
  { name: string; desc: string }
> = {
  gesp: {
    name: 'GESP 考级真题专栏',
    desc: '从一级到八级，包含历年官方真题推导、八方向矩阵探测、几何浮点计算、DFS 递归搜索与剪枝实战。',
  },
  ai: {
    name: 'AI 工程与大模型实战',
    desc: '聚焦大模型应用工程化落地：MCP 协议、AI Agent 编排、RAG 混合检索、推理优化与企业级安全合规实践。',
  },
  java: {
    name: 'Java 架构演进与实战',
    desc: '系统梳理 Java 基础、Log 日志门面演进、Spring 核心、Netty 高性能网络通信与 JVM 字节码研究。',
  },
  database: {
    name: '数据库技术',
    desc: '系统梳理 MySQL InnoDB 索引、执行计划 EXPLAIN、SQL 优化、事务与锁、PostgreSQL 与 Redis 实战。',
  },
  csp: {
    name: 'CSP / NOIP 信奥竞赛',
    desc: '信息学奥赛初赛与复赛真题解析，包含数论、贪心、枚举与搜索图论算法。',
  },
  algo: {
    name: '算法专题与 LeetCode',
    desc: '常用数据结构、双指针滑动窗口、动态规划与二分搜索。',
  },
  'python-data': {
    name: 'Python 与数据工程',
    desc: 'Python 实用技术库、MySQL 高性能架构、PostgreSQL、Hadoop/Spark 大数据。',
  },
};

function renderTopicIcon(key: string, className = 'w-4 h-4') {
  switch (key) {
    case 'gesp':
      return <BookOpen className={className} />;
    case 'csp':
      return <Trophy className={className} />;
    case 'algo':
      return <Code2 className={className} />;
    case 'ai':
      return <Cpu className={className} />;
    case 'java':
      return <Monitor className={className} />;
    default:
      return <Database className={className} />;
  }
}

export async function generateStaticParams() {
  return [
    { topic: 'gesp' },
    { topic: 'ai' },
    { topic: 'java' },
    { topic: 'database' },
    { topic: 'csp' },
    { topic: 'algo' },
    { topic: 'python-data' },
  ];
}

export async function generateMetadata({ params }: { params: { topic: string } }): Promise<Metadata> {
  const meta = topicMetaMap[params.topic];
  if (!meta) return { title: '专题 · OneCoder' };
  const canonicalPath = `/topics/${params.topic}/`;
  return {
    title: `${meta.name} · OneCoder`,
    description: meta.desc,
    alternates: {
      canonical: canonicalPath,
    },
    openGraph: {
      title: `${meta.name} · OneCoder`,
      description: meta.desc,
      url: `https://www.coderli.com${canonicalPath}`,
      siteName: 'OneCoder',
      locale: 'zh_CN',
      type: 'website',
    },
  };
}

export default function TopicPage({ params }: { params: { topic: string } }) {
  const meta = topicMetaMap[params.topic];
  if (!meta) notFound();

  const allPosts = getAllPosts();
  const topicPosts = sortPostsWithPinnedFirst(allPosts.filter(p => p.topic === params.topic));

  const subtopics = Array.from(new Set(topicPosts.map(p => p.subtopic))).filter(Boolean);
  if (params.topic === 'csp') {
    const desiredOrder = ['CSP-J', 'CSP-S', 'NOIP'];
    subtopics.sort((a, b) => {
      const ia = desiredOrder.indexOf(a);
      const ib = desiredOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
  } else if (params.topic === 'gesp') {
    const levelOrder = ['一级', '二级', '三级', '四级', '五级', '六级', '七级', '八级'];
    subtopics.sort((a, b) => {
      const ia = levelOrder.indexOf(a);
      const ib = levelOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
  } else if (params.topic === 'ai') {
    const aiSeriesOrder = [
      'MCP 协议实战系列',
      'Agent 上下文工程系列',
      '生产级 RAG 检索系列',
      '大模型推理与部署系列',
      'AI 安全与企业网关系列',
    ];
    subtopics.sort((a, b) => {
      const ia = aiSeriesOrder.indexOf(a);
      const ib = aiSeriesOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });
  }

  const canonicalUrl = `https://www.coderli.com/topics/${params.topic}/`;
  const topicJsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': `${canonicalUrl}#collection`,
        url: canonicalUrl,
        name: `${meta.name} · OneCoder`,
        description: meta.desc,
        inLanguage: 'zh-CN',
        isPartOf: { '@id': 'https://www.coderli.com/#website' },
        mainEntity: { '@id': `${canonicalUrl}#list` },
      },
      {
        '@type': 'ItemList',
        '@id': `${canonicalUrl}#list`,
        name: `${meta.name}精选文章列表`,
        numberOfItems: Math.min(topicPosts.length, 25),
        itemListElement: topicPosts.slice(0, 25).map((p, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: p.title,
          url: `https://www.coderli.com/${p.slug}/`,
        })),
      },
      {
        '@type': 'BreadcrumbList',
        '@id': `${canonicalUrl}#breadcrumb`,
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首页', item: 'https://www.coderli.com/' },
          { '@type': 'ListItem', position: 2, name: '专题专栏', item: 'https://www.coderli.com/categories/' },
          { '@type': 'ListItem', position: 3, name: meta.name, item: canonicalUrl },
        ],
      },
    ],
  };

  return (
    <div className="max-w-[1360px] mx-auto px-4 md:px-7 py-6">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(topicJsonLd).replace(/</g, '\\u003c'),
        }}
      />
      <nav
        aria-label="面包屑导航"
        className="flex items-center gap-1.5 font-mono text-[12px] text-[var(--ink-muted)] mb-4"
      >
        <Link href="/" prefetch={false} className="hover:text-[var(--brand)]">
          首页
        </Link>
        <span>/</span>
        <span>专题专栏</span>
        <span>/</span>
        <span className="text-[var(--ink-primary)] font-medium">{meta.name}</span>
      </nav>

      {/* Prominent Migration Banner for Historical GESP / CSP Topic Archives */}
      {(params.topic === 'gesp' || params.topic === 'csp') && (
        <section
          aria-label="信奥专栏已迁至独立新站"
          className="rounded-[10px] px-4 py-3.5 sm:px-5 sm:py-4 mb-5 border-l-[4px]"
          style={{
            backgroundColor: 'var(--contest-bg)',
            borderLeftColor: 'var(--contest-fg)',
            boxShadow: 'inset 0 0 0 1px var(--contest-bd)',
          }}
        >
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="inline-flex items-center px-2 py-0.5 rounded-[5px] text-[11px] font-bold bg-amber-700 text-white dark:bg-amber-400 dark:text-slate-950"
                >
                  旧站归档专栏
                </span>
                <strong className="text-[14px] font-bold text-[var(--ink-primary)]">
                  本页仅保留历史文章归档，最新 GESP / CSP / NOIP 内容已整体迁至 OneCoder 信奥 Wiki
                </strong>
              </div>
              <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed">
                新站按 1–8 级电子教材目录排版，每日持续更新考纲精讲与洛谷题解，并配套 6 大免费算法可视化交互工具与 OI-Game 240 关闯关。
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <a
                href={params.topic === 'csp' ? 'https://wiki.coderli.com/csp/?utm_source=coderli_topic' : 'https://wiki.coderli.com/gesp/?utm_source=coderli_topic'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3.5 py-2 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--brand)',
                  color: 'var(--brand-cta-text)',
                }}
              >
                <span>前往信奥 Wiki 新站</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <a
                href="https://oi.coderli.com/?utm_source=coderli_topic"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-3 py-2 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:text-[var(--brand)] transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
              >
                <span>OI-Game 刷题</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
          </div>
        </section>
      )}

      {/* Topic Header */}
      <div className="wb-card p-5 sm:p-6 mb-6">
        <div className="flex flex-wrap items-center gap-2.5 mb-2">
          <span
            className="w-8 h-8 rounded-[7px] grid place-items-center text-[var(--brand)]"
            style={{
              backgroundColor: 'var(--brand-surface)',
              boxShadow: 'inset 0 0 0 1px var(--brand-border)',
            }}
          >
            {renderTopicIcon(params.topic, 'w-4 h-4')}
          </span>
          <h1 className="text-[20px] sm:text-[23px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
            {meta.name}
          </h1>
          <span className="wb-pill wb-pill-gesp font-mono tnum">
            {topicPosts.length} 篇
          </span>
        </div>
        <p className="text-[13.5px] text-[var(--ink-muted)] max-w-3xl leading-relaxed">
          {meta.desc}
        </p>
      </div>

      {/* Main Content & Sidebar */}
      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-6 items-start">
        <div>
          <TopicPostList
            posts={topicPosts.map(toPostCardMeta)}
            subtopics={subtopics}
            filterLabel={params.topic === 'ai' || params.topic === 'java' || params.topic === 'database' ? '专题系列筛选' : '子分支筛选'}
          />
        </div>

        <aside className="lg:sticky lg:top-[68px] space-y-4">
          <div className="wb-card p-4">
            <h4
              className="text-[13px] font-semibold text-[var(--ink-primary)] mb-2.5 pb-2 border-b"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              其他核心专题
            </h4>
            <div className="space-y-0.5">
              {Object.entries(topicMetaMap).map(([key, item]) => {
                if (key === params.topic) return null;
                return (
                  <Link
                    key={key}
                    href={`/topics/${key}/`}
                    prefetch={false}
                    className="wb-sb-item"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="text-[var(--ink-muted)] flex-shrink-0">
                        {renderTopicIcon(key, 'w-3.5 h-3.5')}
                      </span>
                      <span className="truncate">{item.name}</span>
                    </span>
                    <span className="font-mono tnum text-[11.5px] text-[var(--ink-faint)]">
                      {allPosts.filter(p => p.topic === key).length}
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>

          <OiGamePromo variant="sidebar" />

          <GoogleAd
            slot="6734143049"
            minHeight={220}
            label="广告位 4 · 侧边栏吸顶"
          />

          <PopularTagsCard limit={20} />
        </aside>
      </div>
    </div>
  );
}
