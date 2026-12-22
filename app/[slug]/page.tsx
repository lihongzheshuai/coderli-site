import React from 'react';
import { notFound } from 'next/navigation';
import Link from 'next/link';
import type { Metadata } from 'next';
import {
  ChevronLeft,
  BookOpen,
  Info,
  Github,
  MessageSquare,
  FileText,
  ArrowUpRight,
  ShieldCheck,
} from 'lucide-react';
import {
  getAllPosts,
  getPostBySlug,
  getSiblingSeriesPosts,
  resolveSeoCoverImage,
  stripHtmlAndLatexForPlainText,
} from '@/lib/posts';
import {
  extractProblemId,
  formatReadTimeCompact,
  formatCompactTitle,
  buildSeoPageTitle,
  getWikiDeepUrl,
} from '@/lib/workbench';
import TOC from '@/components/TOC';
import GoogleAd from '@/components/GoogleAd';
import ViewCounter from '@/components/ViewCounter';
import Comments from '@/components/Comments';
import LatexText from '@/components/LatexText';
import PostNavigation from '@/components/PostNavigation';
import RelatedPosts from '@/components/RelatedPosts';
import OiGamePromo from '@/components/OiGamePromo';
import ShareArticleButton from '@/components/ShareArticleButton';

interface PageProps {
  params: { slug: string };
}

export const dynamicParams = true;
export const revalidate = false;

export async function generateStaticParams() {
  const posts = getAllPosts();
  return posts.map(p => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const post = await getPostBySlug(params.slug);
  if (!post) {
    return { title: '文章未找到 · OneCoder' };
  }

  const canonicalPath = `/${post.slug}/`;
  const canonicalUrl = post.canonical || `https://www.coderli.com${canonicalPath}`;
  const markdownUrl = `https://www.coderli.com/md/${post.slug}.md`;
  const coverUrl = resolveSeoCoverImage(post);
  const cleanTitle = stripHtmlAndLatexForPlainText(post.title);
  const seoTitle = buildSeoPageTitle(cleanTitle, post.topic, post.subtopic);
  const modifiedDate = post.updatedDate || post.date;

  return {
    title: {
      absolute: seoTitle,
    },
    description: post.excerpt,
    keywords: Array.from(new Set([...post.tags, ...post.categories, post.topicName, 'OneCoder'])),
    alternates: {
      canonical: post.canonical || canonicalPath,
      types: {
        'text/markdown': markdownUrl,
      },
    },
    openGraph: {
      title: seoTitle,
      description: post.excerpt,
      url: canonicalUrl,
      siteName: 'OneCoder',
      locale: 'zh_CN',
      type: 'article',
      publishedTime: post.date,
      modifiedTime: modifiedDate,
      authors: [post.author],
      section: post.topicName,
      tags: post.tags,
      images: [{ url: coverUrl, alt: cleanTitle }],
    },
    twitter: {
      card: 'summary_large_image',
      title: seoTitle,
      description: post.excerpt,
      images: [coverUrl],
    },
  };
}

export default async function PostPage({ params }: PageProps) {
  const post = await getPostBySlug(params.slug);
  if (!post) {
    notFound();
  }

  const allPosts = getAllPosts();
  const series = getSiblingSeriesPosts(post, allPosts, 10);
  const problemId = extractProblemId(post.title, post.slug);
  const isOiTrack = post.topic === 'gesp' || post.topic === 'csp' || post.topic === 'algo';
  const wikiDeepUrl = getWikiDeepUrl(post.topic, post.subtopic);
  const exactWikiTarget =
    post.canonical && post.canonical.includes('wiki.coderli.com')
      ? post.canonical
      : wikiDeepUrl;

  const canonicalUrl = `https://www.coderli.com/${post.slug}/`;
  const markdownUrl = `https://www.coderli.com/md/${post.slug}.md`;
  const coverPath = resolveSeoCoverImage(post);
  const absoluteCoverUrl = coverPath.startsWith('http')
    ? coverPath
    : `https://www.coderli.com${coverPath}`;
  const cleanTitle = stripHtmlAndLatexForPlainText(post.title);
  const modifiedDate = post.updatedDate || post.date;
  const programmingLanguage = isOiTrack
    ? 'C++11'
    : post.topic === 'java'
    ? 'Java'
    : post.topic === 'database'
    ? 'SQL'
    : post.topic === 'ai'
    ? 'Python / TypeScript'
    : post.topic === 'python-data'
    ? 'Python'
    : undefined;
  const educationalLevel =
    post.topic === 'gesp' && post.subtopic?.includes('级')
      ? `GESP ${post.subtopic}`
      : post.topic === 'csp'
      ? post.subtopic || 'CSP-J/S'
      : undefined;

  const jsonLdGraph: Record<string, any>[] = [
    {
      '@type': 'TechArticle',
      '@id': `${canonicalUrl}#article`,
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': canonicalUrl,
      },
      headline: cleanTitle,
      description: post.excerpt,
      image: [absoluteCoverUrl],
      datePublished: post.date,
      dateModified: modifiedDate,
      ...(post.wordCount ? { wordCount: post.wordCount } : {}),
      ...(post.readMinutes ? { timeRequired: `PT${post.readMinutes}M` } : {}),
      ...(programmingLanguage ? { programmingLanguage } : {}),
      ...(educationalLevel ? { educationalLevel } : {}),
      encoding: {
        '@type': 'MediaObject',
        encodingFormat: 'text/markdown',
        contentUrl: markdownUrl,
      },
      author: {
        '@type': 'Person',
        '@id': 'https://www.coderli.com/#author',
        name: post.author || 'OneCoder',
        url: 'https://www.coderli.com/',
      },
      publisher: {
        '@type': 'Person',
        '@id': 'https://www.coderli.com/#author',
        name: 'OneCoder',
        url: 'https://www.coderli.com/',
      },
      articleSection: [post.topicName, post.subtopic, ...post.categories].filter(Boolean),
      keywords: Array.from(new Set([...post.tags, ...post.categories])).join(', '),
      inLanguage: 'zh-CN',
      isPartOf: { '@id': 'https://www.coderli.com/#website' },
    },
    {
      '@type': 'BreadcrumbList',
      '@id': `${canonicalUrl}#breadcrumb`,
      itemListElement: [
        {
          '@type': 'ListItem',
          position: 1,
          name: '首页',
          item: 'https://www.coderli.com/',
        },
        {
          '@type': 'ListItem',
          position: 2,
          name: post.topicName,
          item: `https://www.coderli.com/topics/${post.topic}/`,
        },
        {
          '@type': 'ListItem',
          position: 3,
          name: cleanTitle,
          item: canonicalUrl,
        },
      ],
    },
  ];

  if (post.faqItems && post.faqItems.length >= 2) {
    jsonLdGraph.push({
      '@type': 'FAQPage',
      '@id': `${canonicalUrl}#faq`,
      mainEntity: post.faqItems.map(item => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      })),
    });
  }

  const articleJsonLd = {
    '@context': 'https://schema.org',
    '@graph': jsonLdGraph,
  };

  return (
    <div className="max-w-[1680px] mx-auto grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_288px] xl:grid-cols-[288px_minmax(0,1fr)_288px] min-h-[calc(100vh-52px)]">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(articleJsonLd).replace(/</g, '\\u003c'),
        }}
      />

      {/* =========================================================
          LEFT STICKY SERIES SIDEBAR (xl+)
         ========================================================= */}
      <aside
        aria-label="同级章节连读"
        className="hidden xl:flex flex-col gap-5 px-2.5 py-4 border-r sticky top-[52px] h-[calc(100vh-52px)] overflow-y-auto"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="space-y-4">
          {/* Same-level / same-series sibling list */}
          <div>
            <div className="flex items-center justify-between px-2.5 pb-1.5 wb-sb-group-title font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              <span className="truncate">{series.heading}</span>
              <span className="font-mono tnum flex-shrink-0">{series.totalInSeries} 篇</span>
            </div>
            <div className="space-y-0.5">
              {series.items.map((item, idx) => {
                const isCurrent = item.slug === post.slug;
                return (
                  <Link
                    key={item.slug}
                    href={`/${item.slug}/`}
                    prefetch={false}
                    className="wb-sb-item"
                    data-active={isCurrent}
                    title={item.title}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="font-mono tnum wb-sb-count text-[var(--ink-faint)] flex-shrink-0">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <span className="truncate">{formatCompactTitle(item.title)}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>

          {/* Quick Navigation */}
          <div>
            <div className="px-2.5 pb-1.5 wb-sb-group-title font-semibold uppercase tracking-[0.04em] text-[var(--ink-muted)]">
              快速导航
            </div>
            <Link href="/" prefetch={false} className="wb-sb-item">
              <span className="flex items-center gap-2 min-w-0">
                <ChevronLeft className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">返回全站索引大厅</span>
              </span>
            </Link>
            <Link href={`/topics/${post.topic}/`} prefetch={false} className="wb-sb-item">
              <span className="flex items-center gap-2 min-w-0">
                <BookOpen className="w-3.5 h-3.5 flex-shrink-0" />
                <span className="truncate">查看「{post.topicName}」全集</span>
              </span>
            </Link>
            {isOiTrack && (
              <a
                href={wikiDeepUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="wb-sb-item"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <ArrowUpRight className="w-3.5 h-3.5 flex-shrink-0" />
                  <span className="truncate">
                    {post.topic === 'gesp' && post.subtopic?.includes('级')
                      ? `GESP ${post.subtopic} Wiki 知识库`
                      : post.subtopic === 'NOIP'
                      ? 'NOIP 真题 Wiki 知识库'
                      : 'GESP / CSP Wiki 知识库'}
                  </span>
                </span>
              </a>
            )}
          </div>
        </div>

        {/* Bottom Exam Standard Notice */}
        <div className="wb-card p-3 flex-shrink-0">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--brand)] mb-1">
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{isOiTrack ? 'C++11 考场规范' : 'OneCoder 工程规范'}</span>
          </div>
          <p className="text-[11.5px] text-[var(--ink-muted)] leading-relaxed">
            {isOiTrack
              ? '所有题解遵循严格 C++11 标准，禁用流加速与输入判空，本地实测 AC。'
              : '原创工程实践与源码级拆解，配套代码同步归档至 GitHub。'}
          </p>
        </div>
      </aside>

      {/* =========================================================
          CENTER READING WORKBENCH CANVAS (Elevated Editorial Sheet)
         ========================================================= */}
      <article className="w-full max-w-[856px] mx-auto px-3 sm:px-6 lg:px-7 py-4 lg:py-6 min-w-0">
        <div className="wb-card px-4 sm:px-7 lg:px-9 py-5 lg:py-7">
        {/* Compact Breadcrumb + One-Click Share */}
        <div className="flex items-center justify-between gap-2 mb-2.5 flex-wrap">
          <nav
            aria-label="面包屑导航"
            className="flex items-center gap-1.5 font-mono tnum text-[12px] text-[var(--ink-muted)] flex-wrap"
          >
            <Link href="/" prefetch={false} className="hover:text-[var(--brand)] transition-colors">
              首页
            </Link>
            <span>/</span>
            <Link
              href={`/topics/${post.topic}/`}
              prefetch={false}
              className="hover:text-[var(--brand)] transition-colors"
            >
              {post.topicName}
            </Link>
            <span>/</span>
            <span>
              {post.subtopic} · 发布于 {post.date}
              {post.updatedDate && post.updatedDate !== post.date ? ` · 更新于 ${post.updatedDate}` : ''}
            </span>
          </nav>
          <ShareArticleButton
            title={post.title}
            slug={post.slug}
            excerpt={post.excerpt}
            variant="header"
          />
        </div>

        {/* Article Title */}
        <h1 className="wb-article-h1 font-semibold tracking-[-0.02em] text-[var(--ink-primary)] mb-3.5">
          <LatexText text={post.title} />
        </h1>

        {/* 4-Cell Structured Fact Strip */}
        <div
          className="grid grid-cols-2 sm:grid-cols-4 rounded-[8px] overflow-hidden mb-4"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            boxShadow: '0 0 0 1px var(--border-hairline)',
          }}
        >
          <div
            className="px-3 py-2 border-b sm:border-b-0 border-r"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <span className="block text-[11px] text-[var(--ink-muted)] mb-0.5">所属专题</span>
            <span className="block text-[12.5px] font-semibold text-[var(--ink-primary)] truncate">
              {post.topic === 'gesp' && post.subtopic?.includes('级')
                ? `GESP ${post.subtopic}`
                : post.series
                ? post.topicName
                : post.subtopic || post.topicName}
            </span>
          </div>
          <div
            className="px-3 py-2 border-b sm:border-b-0 sm:border-r"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <span className="block text-[11px] text-[var(--ink-muted)] mb-0.5">
              {problemId ? '题号标识' : post.series ? '所属系列' : '核心标签'}
            </span>
            <span className="block text-[12.5px] font-semibold font-mono text-[var(--ink-primary)] truncate">
              {problemId || post.series || post.tags[0] || post.topicName}
            </span>
          </div>
          <div
            className="px-3 py-2 border-r"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <span className="block text-[11px] text-[var(--ink-muted)] mb-0.5">代码 / 阅读</span>
            <span className="block text-[12.5px] font-semibold font-mono tnum text-[var(--ink-primary)]">
              {isOiTrack ? 'C++11 · ' : ''}
              {formatReadTimeCompact(post.readTime)}
            </span>
          </div>
          <div className="px-3 py-2">
            <span className="block text-[11px] text-[var(--ink-muted)] mb-0.5">累计阅读</span>
            <span className="block text-[12.5px] font-semibold text-[var(--ink-primary)]">
              <ViewCounter slug={post.slug} plain />
            </span>
          </div>
        </div>

        {/* Prominent Migration Banner on Historical GESP/CSP Posts -> Channel Organic Search to wiki.coderli.com */}
        {isOiTrack && (
          <div
            className="rounded-[10px] px-4 py-3.5 mb-5 border-l-[4px]"
            style={{
              backgroundColor: 'var(--contest-bg)',
              borderLeftColor: 'var(--contest-fg)',
              boxShadow: 'inset 0 0 0 1px var(--contest-bd)',
            }}
          >
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="inline-flex items-center px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold bg-amber-700 text-white dark:bg-amber-400 dark:text-slate-950"
                  >
                    旧站归档 · 已迁移升级
                  </span>
                  <strong className="text-[13.5px] font-bold text-[var(--ink-primary)]">
                    信奥 / GESP 专栏已迁至独立百科新站 OneCoder 信奥 Wiki
                  </strong>
                </div>
                <p className="text-[12.5px] text-[var(--ink-secondary)] leading-relaxed">
                  本文保留于主站历史归档；最新 GESP 1–8 级考纲精讲、每日洛谷题解、历年真题与 6 大算法可视化工具均集中更新于{' '}
                  <strong className="font-mono text-[var(--brand)]">wiki.coderli.com</strong>。
                </p>
              </div>
              <div className="flex flex-wrap sm:flex-col items-stretch gap-1.5 shrink-0">
                <a
                  href={exactWikiTarget}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1 px-3.5 py-2 rounded-[7px] text-[12.5px] font-semibold whitespace-nowrap transition-opacity hover:opacity-90"
                  style={{
                    backgroundColor: 'var(--brand)',
                    color: 'var(--brand-cta-text)',
                  }}
                >
                  <span>去信奥 Wiki 看新版</span>
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </a>
                <a
                  href="https://oi.coderli.com/?utm_source=coderli_post_banner"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-[7px] text-[12px] font-semibold whitespace-nowrap bg-[var(--bg-surface)] text-[var(--ink-primary)] hover:text-[var(--brand)] transition-colors"
                  style={{ boxShadow: '0 0 0 1px var(--border-strong)' }}
                >
                  <span>OI-Game 免费刷题</span>
                  <ArrowUpRight className="w-3 h-3" />
                </a>
              </div>
            </div>
          </div>
        )}

        {/* Horizontal Series Progress Banner (Stitch Editorial Pattern) */}
        {post.series && series.items.length > 0 && (
          <div
            className="rounded-[8px] px-3.5 py-2.5 mb-4"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              boxShadow: '0 0 0 1px var(--border-hairline)',
            }}
          >
            <div className="flex items-center justify-between gap-2 mb-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <BookOpen className="w-3.5 h-3.5 text-[var(--brand)] flex-shrink-0" />
                <span className="text-[12px] font-semibold text-[var(--ink-primary)] truncate">
                  系列连载 · {post.series}
                </span>
              </div>
              <span className="font-mono tnum text-[11px] text-[var(--ink-muted)] flex-shrink-0">
                已发布 {series.totalInSeries} 篇
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {series.items.map((item, idx) => {
                const isCurrent = item.slug === post.slug;
                return (
                  <Link
                    key={item.slug}
                    href={`/${item.slug}/`}
                    prefetch={false}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[5px] text-[12px] transition-colors ${
                      isCurrent
                        ? 'font-semibold text-[var(--brand)] bg-[var(--brand-surface)]'
                        : 'font-medium text-[var(--ink-secondary)] bg-[var(--bg-surface-elevated)] hover:text-[var(--brand)]'
                    }`}
                    style={{
                      boxShadow: isCurrent
                        ? 'inset 0 0 0 1px var(--brand-border)'
                        : '0 0 0 1px var(--border-hairline)',
                    }}
                  >
                    <span className="font-mono tnum text-[11px] opacity-75">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="max-w-[380px] truncate">{formatCompactTitle(item.title)}</span>
                  </Link>
                );
              })}
            </div>
          </div>
        )}

        {/* TL;DR Takeaway Box (Stitch Mint-Rail Callout) */}
        {post.excerpt && (
          <div
            className="rounded-[8px] px-4 py-3 mb-5 border-l-[3px]"
            style={{
              backgroundColor: 'var(--brand-surface)',
              borderLeftColor: 'var(--brand)',
              boxShadow: 'inset 0 0 0 1px var(--brand-border)',
            }}
          >
            <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--brand)] mb-1">
              <Info className="w-3.5 h-3.5 flex-shrink-0" />
              <span>TL;DR · 核心摘要</span>
            </div>
            <p className="wb-tldr-text text-[var(--ink-primary)]">
              <LatexText text={post.excerpt} />
            </p>
          </div>
        )}

        {/* Tags Inline Strip */}
        {post.tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 mb-5">
            {post.tags.slice(0, 8).map(t => (
              <Link
                key={t}
                href={`/tags/${encodeURIComponent(t)}/`}
                prefetch={false}
                className="px-2 py-0.5 rounded-[4px] font-mono text-[11px] bg-[var(--bg-subtle)] text-[var(--ink-muted)] hover:text-[var(--brand)] transition-colors"
                style={{ boxShadow: 'inset 0 0 0 1px var(--border-hairline)' }}
              >
                #{t}
              </Link>
            ))}
          </div>
        )}

        {/* Google Ad Slot 1: Top in-article native unit */}
        <GoogleAd
          slot="1669039692"
          format="fluid"
          layout="in-article"
          label="广告推荐"
        />

        {/* Article HTML Body split cleanly mid-article (before 2nd H2, or middle H3 on solution posts) */}
        {(() => {
          const html = post.contentHtml;
          const h2Matches = Array.from(html.matchAll(/<h2\b[^>]*>/gi));
          const h3Matches = Array.from(html.matchAll(/<h3\b[^>]*>/gi));
          let splitIdx: number | null = null;
          if (h2Matches.length >= 2 && html.length >= 1200 && typeof h2Matches[1].index === 'number') {
            splitIdx = h2Matches[1].index;
          } else if (h3Matches.length >= 3 && html.length >= 1200) {
            const target = h3Matches[Math.floor(h3Matches.length / 2)];
            if (typeof target?.index === 'number') splitIdx = target.index;
          }
          if (splitIdx !== null && splitIdx > 200) {
            const part1 = html.slice(0, splitIdx);
            const part2 = html.slice(splitIdx);
            return (
              <>
                <div
                  className="prose max-w-none"
                  dangerouslySetInnerHTML={{ __html: part1 }}
                />
                {/* Google Ad Slot 2: True mid-article in-article native unit */}
                <GoogleAd
                  slot="2477304429"
                  format="fluid"
                  layout="in-article"
                  instanceKey="mid-article"
                  label="广告推荐"
                />
                <div
                  className="prose max-w-none"
                  dangerouslySetInnerHTML={{ __html: part2 }}
                />
              </>
            );
          }
          return (
            <>
              <div
                className="prose max-w-none"
                dangerouslySetInnerHTML={{ __html: html }}
              />
              {/* Fallback for very short posts */}
              <GoogleAd
                slot="2477304429"
                format="fluid"
                layout="in-article"
                instanceKey="post-body-fallback"
                label="广告推荐"
              />
            </>
          );
        })()}

        {/* OI-Game Banner */}
        <OiGamePromo variant="banner" />

        {/* Resource & Community Callouts (Clean SVG Icons, Zero Emojis) */}
        <div className="my-7 grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="wb-card p-4">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)] mb-1.5">
              <Github className="w-4 h-4 text-[var(--brand)]" />
              <span>开源代码与考纲字典</span>
            </div>
            <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
              配套题解代码归档于{' '}
              <a
                href="https://github.com/lihongzheshuai/yummy-code"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--brand)] font-medium hover:underline"
              >
                yummy-code 仓库
              </a>
              ，完整知识点索引见{' '}
              <a
                href="https://wiki.coderli.com/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--brand)] font-medium hover:underline"
              >
                GESP Wiki
              </a>
              。
            </p>
          </div>

          <div className="wb-card p-4">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink-primary)] mb-1.5">
              <MessageSquare className="w-4 h-4 text-[var(--brand)]" />
              <span>技术交流与考级答疑</span>
            </div>
            <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
              欢迎加入{' '}
              <a
                href="https://qm.qq.com/q/fykBPjH8ru"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--brand)] font-medium hover:underline"
              >
                C++ GESP/CSP 群（688906745）
              </a>{' '}
              或{' '}
              <a
                href="https://qm.qq.com/q/qwy4BSW9La"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--brand)] font-medium hover:underline"
              >
                Java/Python 群（982860385）
              </a>
              。
            </p>
          </div>
        </div>

        {/* Google Ad Slot 3: Post footer Multiplex recommendation grid */}
        <GoogleAd
          slot="9994356075"
          format="autorelaxed"
          instanceKey="footer-multiplex"
          label="广告推荐"
        />

        {/* One-Click Share Banner (Title + Excerpt + URL) */}
        <ShareArticleButton
          title={post.title}
          slug={post.slug}
          excerpt={post.excerpt}
          variant="footer"
        />

        {/* Prev / Next Navigation */}
        <PostNavigation prevPost={post.prevPost || null} nextPost={post.nextPost || null} />

        {/* Related Posts */}
        {post.relatedPosts && post.relatedPosts.length > 0 && (
          <RelatedPosts posts={post.relatedPosts} />
        )}

        {/* Compact Author Card */}
        <div
          className="mt-8 p-4 sm:p-5 rounded-[8px] flex items-center gap-4"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            boxShadow: '0 0 0 1px var(--border-hairline)',
          }}
        >
          <img
            src="/images/onecoder/avatar.png"
            alt="OneCoder"
            className="w-12 h-12 rounded-full object-cover flex-shrink-0"
            style={{ boxShadow: '0 0 0 2px var(--brand)' }}
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-0.5">
              <h4 className="font-semibold text-[14px] text-[var(--ink-primary)]">OneCoder</h4>
              <span className="font-mono text-[11px] text-[var(--ink-faint)]">始于 2012</span>
            </div>
            <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed">
              持续记录 C++ GESP/CSP 信奥算法、Java 服务端架构与 Python 工程实战。官方唯一域名：coderli.com
            </p>
          </div>
        </div>

        {/* Comments Section (Phase 1 XSS-hardened) */}
        <Comments slug={post.slug} postTitle={post.title} />
        </div>
      </article>

      {/* =========================================================
          RIGHT STICKY TOC & UTILITY RAIL (lg+)
         ========================================================= */}
      <aside
        aria-label="本文目录与工具"
        className="hidden lg:flex flex-col gap-3.5 px-4 py-5 border-l sticky top-[52px] h-[calc(100vh-52px)] overflow-y-auto"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="max-h-[26vh] overflow-y-auto pr-1 flex-shrink-0">
          <TOC toc={post.toc} />
        </div>

        {/* Sticky Right-Rail Migration & Cross-Site Referral Card */}
        {isOiTrack ? (
          <div
            className="rounded-[9px] p-3.5 border-l-[3px] flex-shrink-0 space-y-2"
            style={{
              backgroundColor: 'var(--contest-bg)',
              borderLeftColor: 'var(--contest-fg)',
              boxShadow: 'inset 0 0 0 1px var(--contest-bd)',
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span
                className="inline-flex items-center px-1.5 py-0.5 rounded-[4px] text-[10.5px] font-bold bg-amber-700 text-white dark:bg-amber-400 dark:text-slate-950"
              >
                新站迁移提示
              </span>
              <span className="font-mono text-[10.5px] font-semibold text-[var(--contest-fg)]">
                wiki.coderli.com
              </span>
            </div>
            <p className="text-[12px] text-[var(--ink-secondary)] leading-relaxed">
              最新 GESP 1–8 级考纲精讲、历年真题与每日题解已整体迁移至独立站 <strong className="text-[var(--ink-primary)]">OneCoder 信奥 Wiki</strong>。
            </p>
            <a
              href={exactWikiTarget}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-1 w-full py-1.5 px-3 rounded-[6px] text-[12px] font-semibold transition-opacity hover:opacity-90"
              style={{
                backgroundColor: 'var(--brand)',
                color: 'var(--brand-cta-text)',
              }}
            >
              <span>直达信奥 Wiki 新版</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </a>
            <a
              href="https://wiki.coderli.com/tools/?utm_source=coderli_post_rail"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-1 w-full px-2.5 py-1.5 rounded-[6px] text-[11.5px] font-medium bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--brand)] transition-colors"
              style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
            >
              <span>6 大免费算法可视化工具</span>
              <ArrowUpRight className="w-3 h-3 flex-shrink-0" />
            </a>
          </div>
        ) : (
          <div
            className="rounded-[9px] p-3 flex-shrink-0 space-y-2"
            style={{
              backgroundColor: 'var(--brand-surface)',
              boxShadow: 'inset 0 0 0 1px var(--brand-border)',
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <span className="text-[11.5px] font-bold text-[var(--brand)]">
                寻找 GESP / 信奥内容？
              </span>
              <span className="font-mono text-[10px] text-[var(--ink-muted)]">已迁至新站</span>
            </div>
            <p className="text-[11.5px] text-[var(--ink-secondary)] leading-snug">
              GESP 1–8 级考纲、真题与题解已独立迁至信奥 Wiki，本站专注后端工程。
            </p>
            <div className="grid grid-cols-2 gap-1.5">
              <a
                href="https://wiki.coderli.com/?utm_source=coderli_eng_rail"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center justify-center gap-0.5 py-1.5 px-2 rounded-[6px] text-[11.5px] font-semibold transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--brand)',
                  color: 'var(--brand-cta-text)',
                }}
              >
                <span>信奥 Wiki</span>
                <ArrowUpRight className="w-3 h-3" />
              </a>
              <Link
                href="/topics/gesp/"
                prefetch={false}
                className="flex items-center justify-center py-1.5 px-2 rounded-[6px] text-[11.5px] font-medium bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--brand)] transition-colors"
                style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
              >
                历史归档(旧)
              </Link>
            </div>
          </div>
        )}

        {/* Google Ad Slot 4: Desktop sticky right-rail ad positioned above the fold directly below TOC */}
        <GoogleAd
          slot="6734143049"
          format="auto"
          variant="sidebar"
          instanceKey="post-sidebar-sticky"
          label="广告推荐"
        />

        <OiGamePromo
          variant="sidebar"
          contextLabel={post.topic === 'gesp' && post.subtopic ? `GESP ${post.subtopic}` : undefined}
        />

        {/* Compact WeChat QR */}
        <div
          className="rounded-[8px] p-3 flex items-center gap-2.5"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            boxShadow: '0 0 0 1px var(--border-hairline)',
          }}
        >
          <img
            src="/images/wechat_qrcode.jpg"
            alt="OneCoder 公众号二维码"
            loading="lazy"
            className="w-11 h-11 rounded-[5px] flex-shrink-0 object-cover"
          />
          <div className="min-w-0">
            <div className="text-[12px] font-semibold text-[var(--ink-primary)]">学习公众号</div>
            <div className="text-[11px] text-[var(--ink-muted)] leading-snug">
              扫码订阅考纲精讲
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <ShareArticleButton
            title={post.title}
            slug={post.slug}
            excerpt={post.excerpt}
            variant="rail"
          />
          <a
            href={`/md/${post.slug}.md`}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-1.5 w-full py-1.5 px-2.5 rounded-[6px] text-[12px] font-medium bg-[var(--bg-canvas)] text-[var(--ink-secondary)] hover:text-[var(--ink-primary)] transition-colors"
            style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>本篇纯 Markdown (AI 友好)</span>
          </a>
          <a
            href="/llms.txt"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center justify-center gap-1.5 w-full py-1.5 px-2.5 rounded-[6px] text-[12px] font-medium bg-[var(--bg-canvas)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition-colors"
            style={{ boxShadow: '0 0 0 1px var(--border-hairline)' }}
          >
            <FileText className="w-3.5 h-3.5" />
            <span>全站 AI 知识库目录</span>
          </a>
        </div>
      </aside>
    </div>
  );
}
