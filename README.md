# OneCoder Blog (`coderli-site`)

> **OneCoder** 个人技术与信息学竞赛博客（[https://www.coderli.com](https://www.coderli.com)）—— 基于 **Next.js 14 App Router 静态导出（`output: 'export'`）** 构建的 **Workbench Pro v2.0** 现代技术知识库，承载 1,000+ 篇原创博文（覆盖 GESP 1–8 级考级真题与考纲精讲、CSP/NOIP 信奥竞赛、算法专题、Java 架构与数据工程）。

---

## 核心特性

- **Workbench Pro v2.0 阅读体验**
  - **Light Precision × Dark Craft 双主题**：支持浅色 / 深色无闪烁切换，桌面端三栏工作台与移动端抽屉导航。
  - **单用户全局字号调节**：默认基准字号 110%，内置 5 档安全字号缩放（`85%` / `92%` / `100%` / `108%` / `116%`），仅保存于当前浏览器 `localStorage`（`onecoder_font_scale`），不影响其他访客与 CDN 缓存。
  - **零运行时重渲染负担**：构建期完成 Markdown AST 解析、Shiki 代码高亮与 KaTeX 数学公式静态渲染（零客户端 `katex.js`），内置一键复制代码与实时滚动高亮目录（TOC）。
- **全站静态导出 + 边缘性能安全**
  - 采用 `output: 'export'` + `trailingSlash: true`，100% 兼容 2012 年以来的历史永久链接（`/:slug/`），零 404 迁移。
  - 静态托管于 **Vercel** 并前置 **Cloudflare CDN**；`vercel.json` 统一配置安全响应头（CSP、HSTS/Frame/Sniff/Referrer/Permissions）与资源长效缓存。
  - 动静分离：阅读量统计、读者留言与访问分析通过独立后端服务（`api.coderli.com`）以 SWR 异步交互完成。
- **原生 SEO / GEO（AI 搜索引擎优化）资产体系**
  - 构建前（`prebuild`）自动生成全站搜索索引 `public/search-index.json`（支持 `Ctrl+K` / `/` 毫秒级全站检索）、`public/rss.xml`、`public/llms.txt`、`public/llms-full.txt`，以及每篇文章对应的干净 Markdown 镜像 `/md/[slug].md`（配置 `Content-Type: text/markdown` 与 `X-Robots-Tag: noindex, follow`）。
  - 全站输出结构化 `JSON-LD`、规范 `Canonical` / `OpenGraph`，并内置 **IndexNow** 主动推送脚本。
- **单一信源 · 微信公众号同步管线**
  - 以 `_posts/` 为唯一内容信源，内置 `scripts/publish-wechat.mjs` 一键将 Markdown 博文推送至微信公众号草稿箱：
    - 自动转存外链与本地图片至微信 CDN / 永久素材库；
    - LaTeX 公式自动转矢量 SVG，代码块自动渲染为暗色卡片并兼容微信 ProseMirror 编辑器（自动将列表内嵌代码块提升至顶层）；
    - 自动清理微信正文不可点击外链，将目标链接统一绑定至左下角 **「阅读原文」**（`content_source_url`）并在文末生成醒目引导卡片。

---

## 技术栈

| 维度 | 选型 |
| :--- | :--- |
| 框架与语言 | Next.js `14.2.35`（App Router, Static Export）、React 18、TypeScript 5.5 |
| 样式与图标 | Tailwind CSS `3.4`、CSS Variables 主题系统、`lucide-react` |
| 内容渲染引擎 | `gray-matter`、`js-yaml`、`unified`、`remark-parse`、`remark-gfm`、`remark-math`、`remark-rehype`、`rehype-slug`、`rehype-autolink-headings`、`rehype-katex`、`shiki` |
| 数据交互 | `swr`（对接 `api.coderli.com` 阅读量 / 评论 / 统计接口） |
| 托管与分发 | Vercel + Cloudflare CDN + IndexNow |

---

## 目录结构

```text
coderli-site/
├── _posts/                         # 博文 Markdown 源文件（YYYY-MM-DD-<slug>.md，1,000+ 篇）
├── app/                            # Next.js App Router 页面与布局
│   ├── layout.tsx                  # 全局壳层（字体、主题防闪烁脚本、Meta、Header/Footer）
│   ├── page.tsx                    # 首页（Workbench 工作台、可抓取分类树、筛选信息流）
│   ├── [slug]/page.tsx             # 文章详情页（静态生成、TOC、代码复制、评论、关联推荐）
│   ├── topics/[topic]/page.tsx     # 5 大核心主题专栏（gesp / csp / algo / java / python-data）
│   ├── categories/                 # 分类总览与多级子分类页（[...category]）
│   ├── tags/                       # 标签云与标签聚合页（[tag]）
│   ├── archives/page.tsx           # 全站时间线归档页
│   └── sitemap.ts                  # 动态生成 sitemap.xml
├── components/                     # UI 与交互组件
│   ├── Header.tsx / Footer.tsx     # 顶栏（含全局搜索触发器、主题/字号调节）与页脚
│   ├── WorkbenchHome.tsx           # 首页工作台主视图
│   ├── CategoryNavTree.tsx         # 侧栏多级分类导航树
│   ├── ArticleCard.tsx             # 轻量文章卡片
│   ├── TOC.tsx / CopyCodeHandler.tsx / LatexText.tsx
│   ├── SearchModal.tsx             # 全局搜索弹窗（Ctrl+K / /）
│   ├── ViewCounter.tsx / Comments.tsx / AnalyticsTracker.tsx
│   ├── RelatedPosts.tsx / PostNavigation.tsx / OiGamePromo.tsx / GoogleAd.tsx
├── lib/
│   ├── posts.ts                    # Markdown 解析、Shiki/KaTeX 渲染、分类/标签/关联文章索引
│   ├── workbench.ts                # 首页工作台数据聚合与排序逻辑
│   ├── categories.ts               # 分类路由编码辅助
│   └── fontScale.ts                # 客户端本地字号档位管理（localStorage）
├── scripts/
│   ├── build-search-index.mjs      # 构建期生成 public/search-index.json
│   ├── build-seo-geo-assets.mjs    # 构建期生成 llms.txt、llms-full.txt、rss.xml 与 public/md/*.md
│   ├── publish-wechat.mjs          # Markdown -> 微信公众号草稿箱一键发布脚本
│   ├── submit-indexnow.mjs         # IndexNow URL 主动推送脚本（Bing / ChatGPT Search 等）
│   ├── vercel-ignore-build.sh      # Vercel 智能跳过非站点代码改动的构建检查脚本
│   ├── wechat-proxy-server.mjs     # 微信 API 代理辅助脚本
│   └── schema-{mysql,postgres}.sql # 评论/阅读量后端库表结构参考
├── public/
│   ├── images/                     # 静态插图、专题封面与速查信息图
│   ├── robots.txt / ads.txt        # 爬虫协议与广告验证文件
│   └── (构建期产物)                 # search-index.json、rss.xml、llms*.txt、md/（git 忽略）
├── types/                          # TypeScript 类型定义
├── next.config.mjs                 # 静态导出、trailingSlash、环境变量映射
├── vercel.json                     # 安全响应头、缓存策略与 ignoreCommand 配置
└── tailwind.config.ts              # Tailwind 主题与排版配置
```

---

## 本地开发与构建

### 1. 环境准备

- Node.js `>= 20`
- 包管理器：`pnpm`（推荐，项目锁文件为 `pnpm-lock.yaml`）或 `npm`

```bash
pnpm install
```

### 2. 环境变量

按需复制 `.env.example` 为 `.env.local` 并填入配置（严禁将任何真实密钥提交到仓库）：

| 变量名 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `API_BASE_URL` / `NEXT_PUBLIC_API_BASE_URL` | 阅读量、留言与统计后端地址 | `https://api.coderli.com` |
| `API_TOKEN` / `NEXT_PUBLIC_API_TOKEN` | 调用后端接口的鉴权 Token（可选） | `""` |
| `NEXT_PUBLIC_SITE_URL` | 站点 Canonical 根域名 | `https://www.coderli.com` |

### 3. 常用命令

```bash
# 启动本地开发服务器（默认监听 http://localhost:3001）
pnpm dev

# 仅执行 TypeScript 静态类型检查
npx tsc --noEmit

# 全量生产构建（自动先运行 prebuild：生成搜索索引 + SEO/GEO 资产，再导出静态站至 out/）
pnpm build
# 或
npm run build

# 代码规范检查
pnpm lint
```

---

## 内容写作与发布流程

### 1. 新增博文

在 `_posts/` 下按 `YYYY-MM-DD-<slug>.md` 命名创建文件（URL 将自动生成为 `https://www.coderli.com/<slug>/`）：

```yaml
---
layout: post
title: "文章标题"
date: 2026-11-30 09:00:00 +0800
updated: 2026-11-30 12:00:00 +0800   # 可选，用于 sitemap lastmod 与文章更新时间展示
author: OneCoder
comments: true
math: true                            # 若含 LaTeX 公式设为 true
categories: [GESP, C++]
tags: [GESP, C++, 算法]
excerpt: "一句话核心摘要（用于 SEO description、卡片摘要与公众号摘要）"
previewImg: "/images/example-cover.png"
cover: "example-cover.png"            # 可选：公众号草稿箱自定义封面图
source_url: "https://oi.coderli.com/assess/..."   # 可选：覆盖公众号左下角「阅读原文」链接
source_label: "《配套在线自测标题》"                 # 可选：公众号文末引导卡片展示名称
---
```

### 2. 本地校验与上线

```bash
# 1. 类型检查 + 静态导出构建
npx tsc --noEmit && npm run build

# 2. 提交并推送至 main 分支（触发 Vercel 自动构建上线）
git add _posts/YYYY-MM-DD-<slug>.md public/images/...
git commit -m "docs: publish <slug>"
git push origin main

# 3. 推送最新链接至 IndexNow（加速 Bing / ChatGPT Search 收录）
node scripts/submit-indexnow.mjs --latest 20
```

> **Vercel 智能跳过构建**：`vercel.json` 配置了 `scripts/vercel-ignore-build.sh`。仅修改文档（如 `README.md`）或非站点构建脚本时，Vercel 会自动跳过构建；如需强制触发或跳过构建，可在 commit message 中加入 `[build]` / `[rebuild]` 或 `[skip-build]` / `[skip ci]`。

### 3. 同步推送至微信公众号草稿箱

配置好公众号凭证后，直接以同一份 Markdown 源文件执行发布：

```bash
node scripts/publish-wechat.mjs _posts/YYYY-MM-DD-<slug>.md
```

脚本会自动完成图片上传、公式转 SVG、列表内嵌代码块提升、外链净化与「阅读原文」引导卡生成，并将成品写入公众号草稿箱。详细配置见 [`WECHAT_SETUP_GUIDE.md`](./WECHAT_SETUP_GUIDE.md)。

---

## 关联站点与延伸文档

- **主站博客**：[https://www.coderli.com](https://www.coderli.com)
- **信奥知识库 Wiki**：[https://wiki.coderli.com](https://wiki.coderli.com)
- **信奥互动闯关与免登录自测平台**：[https://oi.coderli.com](https://oi.coderli.com)
- **仓库延伸文档**：
  - [`WECHAT_SETUP_GUIDE.md`](./WECHAT_SETUP_GUIDE.md) — 微信公众号 API 与代理配置说明
  - [`DATABASE_GUIDE.md`](./DATABASE_GUIDE.md) — 独立后端评论与阅读量数据库配置说明
  - [`TECH_SPEC.md`](./TECH_SPEC.md) — 站点演进与架构设计历史规格文档

---

## License

站内原创文章与视觉素材版权归 **OneCoder** 所有，未经授权禁止商业转载。
