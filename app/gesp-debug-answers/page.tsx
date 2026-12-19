import React from 'react';
import Link from 'next/link';
import fs from 'fs';
import path from 'path';
import type { Metadata } from 'next';
import { Bug, CheckCircle2, XCircle, Sparkles, Compass, Gamepad2, BookOpen } from 'lucide-react';

export const revalidate = false;

interface ChallengeItem {
  round: string;
  tag: string;
  is_finale?: boolean;
  title: string;
  answer: string;
  symptom?: string;
  bad_code?: string;
  good_code?: string;
  why: string[];
  takeaway: string;
}

interface DebugEpisode {
  id: string;
  issue_no: string;
  series: string;
  date: string;
  level: string;
  title: string;
  summary: string;
  answer_key: string;
  challenges: ChallengeItem[];
}

interface DebugAnswersData {
  title: string;
  subtitle: string;
  updated_at: string;
  episodes: DebugEpisode[];
}

function loadDebugAnswers(): DebugAnswersData {
  const filePath = path.join(process.cwd(), 'data', 'debug_answers.json');
  const raw = fs.readFileSync(filePath, 'utf-8');
  return JSON.parse(raw) as DebugAnswersData;
}

export const metadata: Metadata = {
  title: '代码除虫与信奥趣味互动题库 · 全系列答案解析 · OneCoder',
  description:
    'OneCoder 公众号小绿书《代码除虫大作战》《人脑当编译器》《考场生死2选1》《1分钟逻辑谜题》全系列完整答案与 C++11 实测修复代码汇总，最新一期置顶，按期号一键直达。',
  alternates: {
    canonical: '/gesp-debug-answers/',
  },
  openGraph: {
    title: '代码除虫与信奥趣味互动题库 · 全系列答案解析 · OneCoder',
    description:
      'OneCoder 公众号互动贴图全系列答案解析汇总，最新一期永久置顶，全部 C++11 代码经 g++ 零警告实测。',
    url: 'https://www.coderli.com/gesp-debug-answers/',
    siteName: 'OneCoder',
    locale: 'zh_CN',
    type: 'website',
  },
};

export default function GespDebugAnswersPage() {
  const data = loadDebugAnswers();
  const episodes = data.episodes || [];

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: data.title,
    description: data.subtitle,
    url: 'https://www.coderli.com/gesp-debug-answers/',
    dateModified: data.updated_at,
    inLanguage: 'zh-CN',
  };

  return (
    <div className="max-w-[980px] mx-auto px-4 md:px-6 py-6">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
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
        <Link href="/topics/gesp/" prefetch={false} className="hover:text-[var(--brand)]">
          GESP 信奥
        </Link>
        <span>/</span>
        <span className="text-[var(--ink-primary)] font-medium">互动题库答案汇总</span>
      </nav>

      {/* Hero + Episode Quick-Jump Directory */}
      <section className="wb-card p-5 sm:p-6 mb-6">
        <div className="flex flex-wrap items-center gap-2.5 mb-2.5">
          <span
            className="w-8 h-8 rounded-[7px] grid place-items-center text-[var(--brand)]"
            style={{
              backgroundColor: 'var(--brand-surface)',
              boxShadow: 'inset 0 0 0 1px var(--brand-border)',
            }}
          >
            <Bug className="w-4 h-4" />
          </span>
          <h1 className="text-[20px] sm:text-[23px] font-bold tracking-[-0.02em] text-[var(--ink-primary)]">
            {data.title}
          </h1>
          <span className="wb-pill wb-pill-gesp font-mono tnum">
            已收录 {episodes.length} 期 · 更新于 {data.updated_at}
          </span>
        </div>

        <p className="text-[13.5px] text-[var(--ink-muted)] leading-relaxed mb-4">
          {data.subtitle}
        </p>

        {/* Quick Jump Pills */}
        <div className="border-t border-[var(--border-subtle)] pt-3.5">
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-muted)] mb-2.5">
            <Compass className="w-3.5 h-3.5 text-[var(--brand)]" />
            <span>按期号快速跳转（最新一期默认置顶）</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {episodes.map((ep, idx) => (
              <a
                key={ep.id}
                href={`#${ep.id}`}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[7px] text-[12.5px] font-medium transition-colors border"
                style={
                  idx === 0
                    ? {
                        backgroundColor: 'var(--brand-surface)',
                        borderColor: 'var(--brand-border)',
                        color: 'var(--brand)',
                      }
                    : {
                        backgroundColor: 'var(--surface-subtle, transparent)',
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--ink-primary)',
                      }
                }
              >
                <span className="font-mono font-bold">{ep.issue_no}</span>
                <span>{ep.series}</span>
                {idx === 0 && (
                  <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--brand)] text-white font-semibold">
                    最新
                  </span>
                )}
              </a>
            ))}
          </div>
        </div>
      </section>

      {/* Episode Cards (Newest First) */}
      <div className="space-y-6">
        {episodes.map((ep, epIdx) => (
          <article
            key={ep.id}
            id={ep.id}
            className="wb-card p-5 sm:p-6 scroll-mt-20"
          >
            <header className="flex flex-wrap items-start justify-between gap-3 pb-4 mb-5 border-b border-[var(--border-subtle)]">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2 text-[12px]">
                  <span
                    className="font-mono font-bold px-2 py-0.5 rounded"
                    style={{
                      backgroundColor: 'var(--brand-surface)',
                      color: 'var(--brand)',
                      boxShadow: 'inset 0 0 0 1px var(--brand-border)',
                    }}
                  >
                    {ep.issue_no} · {ep.series}
                  </span>
                  <span className="text-[var(--ink-muted)] font-mono">{ep.date}</span>
                  <span className="text-[var(--ink-muted)]">·</span>
                  <span className="text-[var(--ink-muted)]">{ep.level}</span>
                  {epIdx === 0 && (
                    <span className="inline-flex items-center gap-1 text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      <Sparkles className="w-3 h-3" />
                      最新一期
                    </span>
                  )}
                </div>
                <h2 className="text-[18px] sm:text-[20px] font-bold text-[var(--ink-primary)] tracking-[-0.015em]">
                  {ep.title}
                </h2>
                <p className="text-[13.5px] text-[var(--ink-muted)] leading-relaxed">
                  {ep.summary}
                </p>
              </div>

              <div
                className="px-3.5 py-2 rounded-[8px] shrink-0"
                style={{
                  backgroundColor: 'var(--brand-surface)',
                  boxShadow: 'inset 0 0 0 1px var(--brand-border)',
                }}
              >
                <div className="text-[11px] font-semibold text-[var(--ink-muted)] mb-0.5">
                  本期总答案速查
                </div>
                <div className="font-mono text-[15px] font-bold text-[var(--brand)]">
                  {ep.answer_key}
                </div>
              </div>
            </header>

            <div className="space-y-5">
              {ep.challenges.map((ch, idx) => (
                <div
                  key={`${ep.id}-${idx}`}
                  className="rounded-[10px] border p-4 sm:p-5"
                  style={
                    ch.is_finale
                      ? {
                          borderColor: 'var(--brand-border)',
                          backgroundColor: 'var(--brand-surface)',
                        }
                      : {
                          borderColor: 'var(--border-subtle)',
                        }
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className="text-[11.5px] font-bold px-2 py-0.5 rounded"
                        style={
                          ch.is_finale
                            ? { backgroundColor: 'var(--brand)', color: '#ffffff' }
                            : {
                                backgroundColor: 'var(--brand-surface)',
                                color: 'var(--brand)',
                              }
                        }
                      >
                        {ch.round}
                      </span>
                      <span className="text-[12px] text-[var(--ink-muted)]">{ch.tag}</span>
                    </div>
                  </div>

                  <h3 className="text-[15.5px] sm:text-[16.5px] font-bold text-[var(--ink-primary)] mb-2">
                    {ch.title}
                  </h3>

                  <div className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="inline-flex items-center gap-1.5 text-[13px] font-bold px-2.5 py-1 rounded-[6px] bg-emerald-50 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800">
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      正确答案：{ch.answer}
                    </span>
                    {ch.symptom && (
                      <span className="text-[12.5px] text-[var(--ink-muted)]">
                        {ch.symptom}
                      </span>
                    )}
                  </div>

                  {/* Step-by-step explanation */}
                  <ul className="space-y-1.5 mb-3.5 text-[13.8px] leading-[1.65] text-[var(--ink-primary)]">
                    {ch.why.map((line, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="font-mono text-[12px] font-bold text-[var(--brand)] mt-0.5 shrink-0">
                          {i + 1}.
                        </span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>

                  {/* Bad vs Good C++11 Code Comparison */}
                  {(ch.bad_code || ch.good_code) && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-3.5">
                      {ch.bad_code && (
                        <div className="rounded-[8px] border border-rose-200/80 dark:border-rose-900/60 bg-rose-50/50 dark:bg-rose-950/25 overflow-hidden">
                          <div className="flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-bold text-rose-700 dark:text-rose-300 border-b border-rose-200/70 dark:border-rose-900/50">
                            <XCircle className="w-3.5 h-3.5" />
                            易错原代码
                          </div>
                          <pre
                            className="p-3 text-[12.2px] leading-[1.55] font-mono overflow-x-auto text-[var(--ink-primary)]"
                            style={{ fontVariantLigatures: 'none' }}
                          >
                            <code>{ch.bad_code}</code>
                          </pre>
                        </div>
                      )}
                      {ch.good_code && (
                        <div className="rounded-[8px] border border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/25 overflow-hidden">
                          <div className="flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-bold text-emerald-700 dark:text-emerald-300 border-b border-emerald-200/70 dark:border-emerald-900/50">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            修复后（g++ C++11 实测通过）
                          </div>
                          <pre
                            className="p-3 text-[12.2px] leading-[1.55] font-mono overflow-x-auto text-[var(--ink-primary)]"
                            style={{ fontVariantLigatures: 'none' }}
                          >
                            <code>{ch.good_code}</code>
                          </pre>
                        </div>
                      )}
                    </div>
                  )}

                  {/* One-line takeaway */}
                  <div className="text-[13px] font-semibold text-[var(--ink-primary)] bg-white/80 dark:bg-slate-900/50 border border-[var(--border-subtle)] rounded-[7px] px-3 py-2">
                    <span className="text-[var(--brand)] mr-1.5">一句话记住：</span>
                    {ch.takeaway}
                  </div>
                </div>
              ))}
            </div>
          </article>
        ))}
      </div>

      {/* Ecosystem CTA Footer Card */}
      <section className="wb-card p-5 sm:p-6 mt-6">
        <div className="text-[15px] font-bold text-[var(--ink-primary)] mb-3">
          还想继续闯关刷题？OneCoder 免费信奥工具矩阵
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <a
            href="https://oi.coderli.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-start gap-3 p-3.5 rounded-[9px] border border-[var(--border-subtle)] hover:border-[var(--brand)] transition-colors"
          >
            <span
              className="w-9 h-9 rounded-[8px] grid place-items-center shrink-0 text-[var(--brand)]"
              style={{ backgroundColor: 'var(--brand-surface)' }}
            >
              <Gamepad2 className="w-4 h-4" />
            </span>
            <div>
              <div className="text-[14px] font-bold text-[var(--ink-primary)]">
                OI-Game 信奥闯关站（oi.coderli.com）
              </div>
              <div className="text-[12.5px] text-[var(--ink-muted)] mt-0.5">
                免费在线刷 GESP 1–8 级 240 关真题、每日除虫悬赏、错题炼金与全真模考
              </div>
            </div>
          </a>

          <a
            href="https://wiki.coderli.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-start gap-3 p-3.5 rounded-[9px] border border-[var(--border-subtle)] hover:border-[var(--brand)] transition-colors"
          >
            <span
              className="w-9 h-9 rounded-[8px] grid place-items-center shrink-0 text-[var(--brand)]"
              style={{ backgroundColor: 'var(--brand-surface)' }}
            >
              <BookOpen className="w-4 h-4" />
            </span>
            <div>
              <div className="text-[14px] font-bold text-[var(--ink-primary)]">
                OneCoder 信奥 Wiki（wiki.coderli.com）
              </div>
              <div className="text-[12.5px] text-[var(--ink-muted)] mt-0.5">
                GESP 1–8 级考纲逐条解析、CSP/NOIP 真题库与 6 大免费算法可视化工具
              </div>
            </div>
          </a>
        </div>
      </section>
    </div>
  );
}
