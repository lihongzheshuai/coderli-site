'use client';

/**
 * AnalyticsTracker (No-Op Guard)
 * GA4 Enhanced Measurement, modern Baidu Tongji (hm.js), and @vercel/analytics/next
 * all natively listen to Next.js App Router History API pushState transitions.
 * Manually firing _hmt.push(['_trackPageview']) or gtag('config') on pathname changes
 * double-counts SPA navigations, so this component intentionally defers to native trackers.
 */
export default function AnalyticsTracker() {
  return null;
}
