import React from 'react';
import type { Metadata } from 'next';

const TARGET_URL = 'https://oi.coderli.com/debug-answers/';

export const revalidate = false;

export const metadata: Metadata = {
  title: '正在前往 OI-Game 代码除虫答案与免登录试玩站…',
  description:
    'OneCoder 公众号《代码除虫大作战》等小绿书互动题答案解析已升级迁移至 OI-Game（oi.coderli.com/debug-answers/），支持免登录试玩真实代码除虫工坊。',
  robots: { index: false, follow: true },
  alternates: { canonical: TARGET_URL },
};

export default function GespDebugAnswersRedirectPage() {
  return (
    <div className="max-w-[640px] mx-auto px-4 py-16 text-center">
      <meta httpEquiv="refresh" content={`0;url=${TARGET_URL}`} />
      <script
        dangerouslySetInnerHTML={{
          __html: `window.location.replace(${JSON.stringify(TARGET_URL)});`,
        }}
      />
      <div className="wb-card p-6 sm:p-8 space-y-4">
        <div className="text-3xl">🐛</div>
        <h1 className="text-xl font-bold text-[var(--ink-primary)]">
          代码除虫答案库已迁移升级至 OI-Game 闯关站
        </h1>
        <p className="text-sm text-[var(--ink-muted)] leading-relaxed">
          所有小绿书《代码除虫大作战》《人脑当编译器》《考场生死2选1》完整答案与 C++11 修复代码已迁至
          <strong className="text-[var(--ink-primary)]"> oi.coderli.com/debug-answers/</strong>，现支持免登录直接试玩真实除虫关卡！
        </p>
        <div className="pt-2">
          <a
            href={TARGET_URL}
            className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg bg-[#2563eb] hover:bg-[#1d4ed8] text-white text-sm font-bold transition-colors"
          >
            立即前往 OI-Game 答案与试玩页 ➔
          </a>
        </div>
      </div>
    </div>
  );
}
