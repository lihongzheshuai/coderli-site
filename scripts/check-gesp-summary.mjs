#!/usr/bin/env node
/**
 * Audit `_posts/2025-06-24-gesp-resource-summary.md` against all posts in `_posts/`:
 * 1. Verifies every internal `https://www.coderli.com/<slug>/` link points to a real post or known hub route.
 * 2. Detects any GESP syllabus / knowledge deep-dive / parent growth guide / GESP real exam / arsenal / secrets
 *    post not yet indexed in the pinned summary.
 */
import fs from 'fs';
import path from 'path';

const root = process.cwd();
const postsDir = path.join(root, '_posts');
const summaryPath = path.join(postsDir, '2025-06-24-gesp-resource-summary.md');

const summaryText = fs.readFileSync(summaryPath, 'utf8');
const allFiles = fs.readdirSync(postsDir).filter(f => f.endsWith('.md')).sort();

const allPosts = new Map();
for (const file of allFiles) {
  const slug = file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, '');
  const raw = fs.readFileSync(path.join(postsDir, file), 'utf8');
  const fm = raw.startsWith('---') ? (raw.split('---', 3)[1] || '') : '';
  const titleMatch = fm.match(/^title:\s*(.+)$/m);
  const title = titleMatch ? titleMatch[1].trim().replace(/^["']|["']$/g, '') : slug;
  const dateMatch = fm.match(/^date:\s*(.+)$/m);
  const date = dateMatch ? dateMatch[1].trim().replace(/^["']|["']$/g, '').slice(0, 10) : file.slice(0, 10);
  allPosts.set(slug, { file, slug, title, date, fm });
}

// 1. Check every internal link in summary
const knownRoutes = new Set(['categories', 'tags', 'topics', 'archives', 'about', 'md', 'gesp-resource-summary']);
const linkedSlugs = new Set();
const brokenLinks = [];
const linkRe = /https:\/\/www\.coderli\.com\/([^)\s/#]+)\/?/g;
let m;
while ((m = linkRe.exec(summaryText)) !== null) {
  const seg = m[1];
  linkedSlugs.add(seg);
  if (!knownRoutes.has(seg) && !allPosts.has(seg)) {
    brokenLinks.push(seg);
  }
}

// 2. Find unindexed high-value GESP posts
const missing = {
  parentGuides: [],
  knowledgeDeepDives: [],
  syllabus: [],
  secretsAndArsenal: [],
  gespRealExams: [],
};

for (const [slug, info] of allPosts.entries()) {
  if (slug === 'gesp-resource-summary' || linkedSlugs.has(slug)) continue;
  const { title, fm } = info;

  if (fm.includes('信奥成长指南') || slug === 'oi-game-free-gesp-platform-guide' || slug.startsWith('gesp-common-')) {
    missing.parentGuides.push(info);
  } else if (/^gesp-\d-knowledge-/.test(slug)) {
    missing.knowledgeDeepDives.push(info);
  } else if (/^gesp-\d-exam-syllabus-/.test(slug)) {
    missing.syllabus.push(info);
  } else if (/^gesp-(arsenal|secrets)-/.test(slug)) {
    missing.secretsAndArsenal.push(info);
  } else if (
    /^gesp-\d-/.test(slug) &&
    (title.includes('GESP真题') || title.includes('真题')) &&
    !title.includes('NOIP') &&
    !title.includes('【CSP')
  ) {
    missing.gespRealExams.push(info);
  }
}

console.log(`Audited summary: ${linkedSlugs.size} unique internal targets against ${allPosts.size} total posts.`);

let issues = 0;
if (brokenLinks.length > 0) {
  issues += brokenLinks.length;
  console.error(`\n[ERROR] Broken internal links (${brokenLinks.length}):`);
  for (const b of brokenLinks) console.error(`  - ${b}`);
} else {
  console.log('[OK] 0 broken internal links.');
}

for (const [bucket, list] of Object.entries(missing)) {
  if (list.length > 0) {
    issues += list.length;
    console.warn(`\n[WARN] Missing in summary [${bucket}] (${list.length}):`);
    for (const item of list) {
      console.warn(`  - ${item.date} | ${item.slug} | ${item.title}`);
    }
  } else {
    console.log(`[OK] 0 missing in [${bucket}].`);
  }
}

process.exit(issues > 0 ? 1 : 0);
