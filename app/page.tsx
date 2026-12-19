import React from 'react';
import { getAllPosts, getWorkbenchStats, toPostCardMeta } from '@/lib/posts';
import WorkbenchHome, { type FeaturedSeriesItem } from '@/components/WorkbenchHome';

export const revalidate = false; // Static export

const ENGINEERING_TOPICS = new Set(['ai', 'java', 'database', 'python-data', 'algo']);

export default function HomePage() {
  const posts = getAllPosts();
  const stats = getWorkbenchStats(posts);
  // Pure software engineering & AI architecture stream for main portal homepage
  // (Historical GESP/CSP posts remain 100% accessible via static URLs, /archives/, /topics/gesp/, and ⌘K search)
  const engineeringPosts = posts.filter(p => ENGINEERING_TOPICS.has(p.topic));
  const initialPosts = engineeringPosts.slice(0, 20).map(toPostCardMeta);

  // Aggregate all real active engineering series from post frontmatter
  const seriesMap = new Map<string, FeaturedSeriesItem>();
  for (const p of engineeringPosts) {
    if (!p.series) continue;
    const existing = seriesMap.get(p.series);
    if (!existing) {
      seriesMap.set(p.series, {
        name: p.series,
        topic: p.topic,
        topicName: p.topicName,
        count: 1,
        latestDate: p.date,
        latestSlug: p.slug,
        latestTitle: p.title,
        latestExcerpt: p.excerpt,
      });
    } else {
      existing.count += 1;
      if (p.date > existing.latestDate) {
        existing.latestDate = p.date;
        existing.latestSlug = p.slug;
        existing.latestTitle = p.title;
        existing.latestExcerpt = p.excerpt;
      }
    }
  }
  const featuredSeries = Array.from(seriesMap.values()).sort((a, b) =>
    a.latestDate < b.latestDate ? 1 : a.latestDate > b.latestDate ? -1 : b.count - a.count
  );

  const homeJsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': 'https://www.coderli.com/#home-collection',
        url: 'https://www.coderli.com/',
        name: 'OneCoder · 现代软件工程与 AI 架构笔记',
        description:
          '始于 2012 年的独立工程技术博客：专注 AI Agent 上下文工程、Java / Spring Boot 源码架构、MySQL 与达梦数据库 SQL 优化及 Python 数据工程实战。',
        inLanguage: 'zh-CN',
        isPartOf: { '@id': 'https://www.coderli.com/#website' },
        mainEntity: { '@id': 'https://www.coderli.com/#latest-list' },
      },
      {
        '@type': 'ItemList',
        '@id': 'https://www.coderli.com/#latest-list',
        name: 'OneCoder 最新工程实战文章',
        numberOfItems: initialPosts.length,
        itemListElement: initialPosts.map((p, idx) => ({
          '@type': 'ListItem',
          position: idx + 1,
          name: p.title,
          url: `https://www.coderli.com/${p.slug}/`,
        })),
      },
    ],
  };

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(homeJsonLd).replace(/</g, '\\u003c'),
        }}
      />
      <WorkbenchHome
        initialPosts={initialPosts}
        stats={stats}
        featuredSeries={featuredSeries}
      />
    </>
  );
}
