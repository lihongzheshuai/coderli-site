import type { Metadata } from 'next';
import Script from 'next/script';
import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';
import './globals.css';
import Header from '@/components/Header';
import Footer from '@/components/Footer';
import SearchModal from '@/components/SearchModal';
import CopyCodeHandler from '@/components/CopyCodeHandler';
import AnalyticsTracker from '@/components/AnalyticsTracker';

import { getAllPosts } from '@/lib/posts';

export const metadata: Metadata = {
  title: 'OneCoder · 现代软件工程与 AI 架构笔记',
  description:
    'OneCoder（李宏哲）独立技术博客，始于 2012 年。专注 AI Agent 上下文工程、MCP 协议、Java / Spring Boot 架构演进、MySQL 与达梦 SQL 优化及 Python 数据工程实战。旗下另设信奥 Wiki（wiki.coderli.com）、OI-Game（oi.coderli.com）与投资洞察（invest.coderli.com）。',
  keywords: [
    'OneCoder',
    'AI工程',
    'Agent',
    'MCP协议',
    'Java架构',
    'Spring Boot',
    'JVM',
    'Netty',
    'SQL优化',
    'MySQL',
    '达梦数据库',
    'Python数据工程',
  ],
  authors: [{ name: 'OneCoder', url: 'https://www.coderli.com' }],
  creator: 'OneCoder',
  publisher: 'OneCoder',
  metadataBase: new URL('https://www.coderli.com'),
  alternates: {
    canonical: '/',
    types: {
      'application/rss+xml': 'https://www.coderli.com/rss.xml',
    },
  },
  openGraph: {
    title: 'OneCoder · 现代软件工程与 AI 架构笔记',
    description:
      '始于 2012 年的独立工程技术博客：连载 AI Agent 工程、Java / Spring 架构演进、SQL 与数据库调优及 Python 数据工程实战。',
    url: 'https://www.coderli.com/',
    siteName: 'OneCoder',
    locale: 'zh_CN',
    type: 'website',
    images: [
      {
        url: '/images/onecoder_tech_default_cover.png',
        width: 1200,
        height: 630,
        alt: 'OneCoder 现代软件工程与 AI 架构笔记',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'OneCoder · 现代软件工程与 AI 架构笔记',
    description:
      '始于 2012 年的独立工程技术博客：连载 AI Agent 工程、Java / Spring 架构演进、SQL 与数据库调优及 Python 数据工程实战。',
    images: ['/images/onecoder_tech_default_cover.png'],
  },
  icons: {
    icon: [
      { url: '/favicon.svg', type: 'image/svg+xml' },
      { url: '/icon.svg', type: 'image/svg+xml' },
    ],
    shortcut: '/favicon.svg',
    apple: '/icon.svg',
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const posts = getAllPosts();
  const postCount = posts.length;

  return (
    <html lang="zh-CN" className="scroll-smooth" suppressHydrationWarning>
      <head>
        {/* Instant Theme & Personal Font-Scale Restoration (strictly localStorage, client-only) */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{if(localStorage.getItem('theme')==='dark'){document.documentElement.classList.add('dark');}var fs=parseFloat(localStorage.getItem('onecoder_font_scale'));if(fs>=0.85&&fs<=1.25){document.documentElement.style.setProperty('--font-scale',String(fs));}}catch(e){}})();`,
          }}
        />
        {/* Google AdSense Global Client Script */}
        <script
          async
          src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-7615326632728696"
          crossOrigin="anonymous"
        />
        {/* Google Verification */}
        <meta name="google-site-verification" content="EQxpnRQ0t7ULCtknIN_oBRlo8FXtZsL-OaiUcI50_wU" />
        <link rel="alternate" type="text/plain" title="LLMs Index" href="https://www.coderli.com/llms.txt" />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              '@context': 'https://schema.org',
              '@graph': [
                {
                  '@type': 'WebSite',
                  '@id': 'https://www.coderli.com/#website',
                  url: 'https://www.coderli.com/',
                  name: 'OneCoder',
                  alternateName: ['OneCoder 技术博客', 'coderli.com'],
                  description:
                    '始于 2012 年的独立工程技术博客，专注 AI Agent 工程、Java / Spring 架构演进、MySQL 与达梦 SQL 调优及 Python 数据工程实战。',
                  inLanguage: 'zh-CN',
                  publisher: { '@id': 'https://www.coderli.com/#author' },
                },
                {
                  '@type': 'Person',
                  '@id': 'https://www.coderli.com/#author',
                  name: 'OneCoder',
                  url: 'https://www.coderli.com/',
                  image: 'https://www.coderli.com/images/onecoder/avatar.png',
                  sameAs: [
                    'https://github.com/lihongzheshuai',
                    'https://github.com/lihongzheshuai/yummy-code',
                    'https://twitter.com/wushikezuohehe',
                    'https://wiki.coderli.com/',
                    'https://oi.coderli.com/',
                    'https://invest.coderli.com/',
                  ],
                },
              ],
            }).replace(/</g, '\\u003c'),
          }}
        />

        {/* Google Analytics (GA4) */}
        <Script
          strategy="afterInteractive"
          src="https://www.googletagmanager.com/gtag/js?id=G-5L9P03RR0R"
        />
        <Script
          id="google-analytics"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `
              window.dataLayer = window.dataLayer || [];
              function gtag(){dataLayer.push(arguments);}
              gtag('js', new Date());
              gtag('config', 'G-5L9P03RR0R');
            `,
          }}
        />

        {/* 百度统计 (Baidu Tongji) */}
        <Script
          id="baidu-tongji"
          strategy="afterInteractive"
          dangerouslySetInnerHTML={{
            __html: `
              var _hmt = _hmt || [];
              (function() {
                var hm = document.createElement("script");
                hm.src = "https://hm.baidu.com/hm.js?c38895d905174718ae7d95e42ce528c7";
                var s = document.getElementsByTagName("script")[0];
                s.parentNode.insertBefore(hm, s);
              })();
            `,
          }}
        />
      </head>
      <body className="min-h-screen flex flex-col font-sans bg-[var(--bg-canvas)] text-[var(--ink-primary)] selection:bg-[#0D9488] selection:text-white antialiased">
        <AnalyticsTracker />
        <Header postCount={postCount} />
        <main className="flex-1">{children}</main>
        <Footer />
        <SearchModal />
        <CopyCodeHandler />
        <Analytics />
        <SpeedInsights />
      </body>
    </html>
  );
}
