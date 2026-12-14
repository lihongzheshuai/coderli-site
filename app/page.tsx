import React from 'react';
import { getAllPosts, getWorkbenchStats, sortPostsWithPinnedFirst, toPostCardMeta } from '@/lib/posts';
import WorkbenchHome, { type FeaturedSeriesItem } from '@/components/WorkbenchHome';

export const revalidate = false; // Static export

export default function HomePage() {
  const posts = getAllPosts();
  const stats = getWorkbenchStats(posts);
  // Dedicated pinned spotlight guides rendered in compact strip above the featured/recent showcase
  const pinnedPosts = sortPostsWithPinnedFirst(posts.filter(p => p.pinned)).map(toPostCardMeta);
  // Chronological initial feed (pinned guides shown above showcase to avoid duplication); full index lazy-loads on filter/pagination
  const initialPosts = posts.filter(p => !p.pinned).slice(0, 20).map(toPostCardMeta);

  // Aggregate real active series from post frontmatter (zero hardcoded mock data)
  const seriesMap = new Map<string, FeaturedSeriesItem>();
  for (const p of posts) {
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
  const featuredSeries = Array.from(seriesMap.values())
    .sort((a, b) => (a.latestDate < b.latestDate ? 1 : -1))
    .slice(0, 4);

  // Latest GESP / CSP spotlight guides (exclude pinned guide so it isn't duplicated above the feed)
  const spotlightPosts = posts
    .filter(p => (p.topic === 'gesp' || p.topic === 'csp') && !p.pinned)
    .slice(0, 4)
    .map(toPostCardMeta);

  const homeJsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'CollectionPage',
        '@id': 'https://www.coderli.com/#home-collection',
        url: 'https://www.coderli.com/',
        name: 'OneCoder · 全站题解与技术索引',
        description:
          '始于 2012 年的独立技术知识库：涵盖 GESP C++ 1-8级考纲精讲与真题题解、CSP-J/S & NOIP 信奥算法、AI 工程实战、Java 架构演进与 Python 数据工程实战。',
        inLanguage: 'zh-CN',
        isPartOf: { '@id': 'https://www.coderli.com/#website' },
        mainEntity: { '@id': 'https://www.coderli.com/#latest-list' },
      },
      {
        '@type': 'ItemList',
        '@id': 'https://www.coderli.com/#latest-list',
        name: 'OneCoder 最新原创文章与信奥题解',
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
        pinnedPosts={pinnedPosts}
        stats={stats}
        featuredSeries={featuredSeries}
        spotlightPosts={spotlightPosts}
      />
    </>
  );
}
