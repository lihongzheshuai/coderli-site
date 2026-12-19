import fs from 'fs';
import path from 'path';
import matter from 'gray-matter';
import yaml from 'js-yaml';

const postsDir = path.join(process.cwd(), '_posts');
const outputFile = path.join(process.cwd(), 'public', 'search-index.json');

function safeMatter(raw) {
  return matter(raw, {
    engines: {
      yaml: {
        parse: (str) => yaml.load(str, { json: true }),
      },
    },
  });
}

function cleanExcerpt(content) {
  let text = content;
  if (text.includes('<!--more-->')) {
    text = text.split('<!--more-->')[0];
  } else if (text.includes('<!-- more -->')) {
    text = text.split('<!-- more -->')[0];
  }
  text = text
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+[^<>]*)?\/?>/g, ' ')
    .replace(/{%.*?%}/g, '')
    .replace(/{{.*?}}/g, '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\$([^$\n]+)\$/g, (_, expr) =>
      expr
        .replace(/\\times\b/g, '×')
        .replace(/\\cdot\b/g, '·')
        .replace(/\\le(?:q)?\b/g, '≤')
        .replace(/\\ge(?:q)?\b/g, '≥')
        .replace(/\\sigma\b/g, 'σ')
        .replace(/\\sqrt\{([^{}]+)\}/g, (__, inner) => (inner.length <= 2 ? `√${inner}` : `√(${inner})`))
        .replace(/\\log\b/g, 'log')
        .replace(/\\[a-zA-Z]+/g, '')
        .replace(/[{}]/g, '')
    )
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*>\s*/gm, '')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();

  if (text.length <= 160) return text;
  return text.slice(0, 160).trim() + '...';
}

function extractFirstImage(content) {
  const match = content.match(/!\[.*?\]\((.*?)(?:\s+".*?")?\)/);
  if (!match) return null;
  let url = match[1].trim();
  if (url.startsWith('../images/')) {
    url = url.replace('../images/', '/images/');
  } else if (url.startsWith('images/')) {
    url = '/' + url;
  }
  return url;
}

function resolveTopic(categories = [], tags = [], title = '') {
  const cat0 = categories[0] || '';
  const cat1 = categories[1] || '';
  const titleLower = title.toLowerCase();
  const tagsLower = tags.map(t => String(t).toLowerCase());

  // 1. CSP / NOIP
  const isCspNoipCategory = cat0 === 'CSP/NOIP' || cat0 === 'NOIP' || cat0 === 'CSP';
  const hasNoip = titleLower.includes('noip') || titleLower.includes('noi-p') || tagsLower.some(t => t.includes('noip'));
  const hasCsp = titleLower.includes('csp') || tagsLower.some(t => t.includes('csp'));

  if (isCspNoipCategory || (!titleLower.includes('gesp') && (hasNoip || hasCsp || tagsLower.some(t => t.includes('信奥'))))) {
    let sub = 'CSP-J';
    if (cat1 === 'NOIP' || (hasNoip && !hasCsp)) {
      sub = 'NOIP';
    } else if (cat1 === 'CSP-S' || titleLower.includes('csp-s') || tagsLower.some(t => t.includes('csp-s')) || titleLower.includes('提高组')) {
      sub = 'CSP-S';
    } else if (cat1 === 'CSP-J' || titleLower.includes('csp-j') || tagsLower.some(t => t.includes('csp-j')) || titleLower.includes('普及组')) {
      sub = 'CSP-J';
    }

    return {
      topic: 'csp',
      topicName: 'CSP / NOIP 信奥竞赛',
      subtopic: sub,
      previewGraphic: {
        symbol: sub === 'NOIP' ? '⌘ NOIP' : sub === 'CSP-S' ? '⌘ CSP-S' : '⌘ CSP-J',
        title: sub === 'NOIP' ? 'NOIP 全国联赛真题' : sub === 'CSP-S' ? 'CSP-S 提高级题解' : 'CSP-J 入门级题解',
        desc: '历年 CSP-J/S 与 NOIP 经典真题推导与专项强化',
      },
    };
  }

  const combinedStr = [...categories, ...tags, title].map(s => String(s).toLowerCase()).join(' ');

  if (combinedStr.includes('gesp')) {
    const level = categories.find(c => ['一级', '二级', '三级', '四级', '五级', '六级', '七级', '八级'].includes(c)) ||
      (title.includes('一级') ? '一级' : title.includes('二级') ? '二级' : title.includes('三级') ? '三级' : title.includes('四级') ? '四级' : title.includes('五级') ? '五级' : title.includes('六级') ? '六级' : title.includes('七级') ? '七级' : title.includes('八级') ? '八级' : '考级题解');
    return {
      topic: 'gesp',
      topicName: 'GESP 编程与算法',
      subtopic: level,
      previewGraphic: { symbol: level.includes('级') ? level : 'GESP', title: 'C++ 算法考级专栏', desc: '真题分析、矩阵探测与递归回溯' },
    };
  }

  if (combinedStr.includes('csp') || combinedStr.includes('noip') || combinedStr.includes('noi') || combinedStr.includes('信奥')) {
    return {
      topic: 'csp',
      topicName: 'CSP / NOIP 信奥竞赛',
      subtopic: '真题解析',
      previewGraphic: { symbol: '⌘ CSP', title: '信息学奥赛题解', desc: '历年 CSP-J/S 与 NOIP 经典真题推导' },
    };
  }

  const isAiCategory =
    cat0 === 'AI工程' ||
    cat0 === 'AI与大模型' ||
    cat0 === 'AI前沿' ||
    cat0 === '大模型' ||
    cat0.toUpperCase() === 'AI';
  const hasAiTag = tagsLower.some(t =>
    ['ai', 'llm', 'agent', 'rag', 'mcp', '大模型', 'ai工程', 'ai agent', 'vllm', 'context engineering'].includes(t)
  );
  if (isAiCategory || (!combinedStr.includes('java') && !combinedStr.includes('spring') && hasAiTag)) {
    return {
      topic: 'ai',
      topicName: 'AI 工程与大模型实战',
      subtopic: categories[1] || 'AI 工程实战',
      previewGraphic: { symbol: '✦ AI', title: 'AI 工程与 Agent 实战', desc: 'LLM 架构、MCP 协议、RAG 与 Agent 生产落地' },
    };
  }

  const isDbCategory =
    cat0 === '数据库技术' ||
    cat0 === '数据库' ||
    cat0 === 'SQL与数据库优化实战系列' ||
    cat0.toLowerCase() === 'mysql' ||
    cat0.toLowerCase() === 'sql' ||
    cat0.toLowerCase() === 'postgresql';
  const hasDbSignal =
    !combinedStr.includes('java') &&
    !combinedStr.includes('spring') &&
    !combinedStr.includes('netty') &&
    (combinedStr.includes('mysql') ||
      combinedStr.includes('postgresql') ||
      combinedStr.includes('innodb') ||
      combinedStr.includes('sql') ||
      combinedStr.includes('redis') ||
      combinedStr.includes('数据库'));
  if (isDbCategory || hasDbSignal) {
    return {
      topic: 'database',
      topicName: '数据库技术',
      subtopic: categories[1] || 'MySQL 与 SQL 优化',
      previewGraphic: { symbol: 'DB SQL', title: '数据库技术与 SQL 优化', desc: 'MySQL、InnoDB 索引、执行计划、事务锁与 PostgreSQL 实战' },
    };
  }

  if (combinedStr.includes('java') || combinedStr.includes('spring') || combinedStr.includes('netty') || combinedStr.includes('log') || combinedStr.includes('junit')) {
    const sub = categories[1] || (title.includes('日志') ? '日志篇' : '架构实践');
    return {
      topic: 'java',
      topicName: 'Java 架构演进与实战',
      subtopic: sub,
      previewGraphic: { symbol: '{ } Java', title: 'Java 服务端架构', desc: 'Spring、Netty、日志框架与工程化实战' },
    };
  }

  if (combinedStr.includes('leetcode') || combinedStr.includes('算法') || combinedStr.includes('动态规划') || combinedStr.includes('贪心') || combinedStr.includes('排序')) {
    return {
      topic: 'algo',
      topicName: '算法与 LeetCode 专题',
      subtopic: '核心算法',
      previewGraphic: { symbol: '🧮 Algo', title: '数据结构与算法', desc: '双指针、回溯剪枝、图论与搜索' },
    };
  }

  return {
    topic: 'python-data',
    topicName: 'Python 与数据工程',
    subtopic: '技术实战',
    previewGraphic: { symbol: '🐍 Python', title: 'Python 与大数据', desc: 'MySQL、Hadoop、自动化与基础工具' },
  };
}

const files = fs.readdirSync(postsDir);
const items = [];

for (const file of files) {
  if (!file.endsWith('.md')) continue;
  const fullPath = path.join(postsDir, file);
  const raw = fs.readFileSync(fullPath, 'utf8');

  const dateMatch = file.match(/^(\d{4}-\d{2}-\d{2})-(.+)\.md$/);
  const fileDate = dateMatch ? dateMatch[1] : '';
  const slug = dateMatch ? dateMatch[2] : file.replace(/\.md$/, '');

  const { data, content } = safeMatter(raw);

  let categories = [];
  if (Array.isArray(data.categories)) categories = data.categories.map(String);
  else if (typeof data.categories === 'string') categories = data.categories.split(',').map(s => s.trim()).filter(Boolean);

  let tags = [];
  if (Array.isArray(data.tags)) tags = data.tags.map(String);
  else if (typeof data.tags === 'string') tags = data.tags.split(',').map(s => s.trim()).filter(Boolean);

  let postDate = fileDate;
  if (data.date) {
    if (typeof data.date === 'string') postDate = data.date.slice(0, 10);
    else if (data.date instanceof Date) postDate = data.date.toISOString().slice(0, 10);
  }

  const title = data.title ? String(data.title) : slug;
  const { topic, topicName, subtopic, previewGraphic } = resolveTopic(categories, tags, title);

  let previewImg = null;
  if (data.image && typeof data.image === 'string') previewImg = data.image;
  else previewImg = extractFirstImage(content);

  const pinned = !!(
    data.pin === true ||
    data.featured === true ||
    data.top === true ||
    (typeof data.top === 'number' && data.top > 0) ||
    (typeof data.pin === 'number' && data.pin > 0)
  );
  const pinOrder = typeof data.top === 'number'
    ? data.top
    : typeof data.pin === 'number'
    ? data.pin
    : pinned
    ? 1
    : 0;

  items.push({
    id: slug,
    slug,
    title,
    date: postDate,
    categories,
    tags,
    topic,
    topicName,
    subtopic,
    previewImg,
    previewGraphic,
    readTime: `${Math.max(2, Math.ceil(content.length / 450))} 分钟`,
    excerpt: cleanExcerpt(content),
    series: typeof data.series === 'string' && data.series.trim() ? data.series.trim() : undefined,
    pinned,
    pinOrder,
  });
}

items.sort((a, b) => {
  const ap = a.pinned ? (a.pinOrder || 1) : 0;
  const bp = b.pinned ? (b.pinOrder || 1) : 0;
  if (ap !== bp) return bp - ap;
  return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
});

fs.mkdirSync(path.dirname(outputFile), { recursive: true });
fs.writeFileSync(outputFile, JSON.stringify(items), 'utf8');

console.log(`Successfully generated search-index.json with ${items.length} posts! File size: ${(fs.statSync(outputFile).size / 1024).toFixed(1)} KB`);
