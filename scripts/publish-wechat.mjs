/**
 * OneCoder 微信公众号自动排版与草稿箱发布流水线 (终极微信高保真排版版)
 * 1. 采用 mdnice 同款底层逻辑: 逐行 &nbsp; 物理缩进 + <br/> 绝对换行，彻底根除代码粘连
 * 2. 彻底消除幽灵空圆点: 列表标签之间剔除所有空白符，微信端列表 100% 严整对齐
 * 3. MathJax 全量 LaTeX 宏包支持 (AllPackages) + 像素级尺寸计算 (px)
 * 4. 移动端极简设计，自适应防溢出，阅读体验沉浸规整
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync, execFileSync } from 'child_process';
import { createRequire } from 'module';
const require = createRequire(import.meta.url);
const matter = require('gray-matter');
const yaml = require('js-yaml');
const hljs = require('highlight.js');
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkRehype from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';

// MathJax SVG components (AllPackages for full LaTeX compatibility)
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { SVG } from 'mathjax-full/js/output/svg.js';
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const tex = new TeX({ packages: AllPackages });
const svgJax = new SVG({ fontCache: 'none' });
const mathDoc = mathjax.document('', { InputJax: tex, OutputJax: svgJax });

function convertExToPx(svgStr) {
  return svgStr
    .replace(/(width|height)=["']([0-9\.]+)ex["']/g, (_, prop, val) => `${prop}="${(parseFloat(val) * 9.2).toFixed(1)}px"`)
    .replace(/vertical-align:\s*(-?[0-9\.]+)ex/g, (_, val) => `vertical-align: ${(parseFloat(val) * 9.2).toFixed(1)}px`);
}

function renderLatexToSvg(rawLatex, display = false) {
  try {
    let clean = rawLatex.trim();
    clean = clean.replace(/\\mathcal\{O\}/g, 'O');
    clean = clean.replace(/\\text\{([^\}]+)\}/g, '$1');
    const node = mathDoc.convert(clean, { display });
    let svg = adaptor.innerHTML(node);
    svg = convertExToPx(svg);

    // WeChat HTML purifier compatibility: inline MathJax CSS properties directly onto SVG elements.
    // In particular, <rect data-frame="true"> and <line data-line> in tables/arrays require fill="none"
    // and stroke-width="70px", otherwise they inherit fill="currentColor" (black) and render as solid black blocks.
    svg = svg
      .replace(/<rect([^>]*data-frame[^>]*)>/g, '<rect$1 fill="none" stroke="currentColor" stroke-width="70px">')
      .replace(/<rect([^>]*class="[^"]*mjx-solid[^"]*"[^>]*)>/g, (m) => m.includes('fill=') ? m : m.replace('<rect', '<rect fill="none" stroke="currentColor" stroke-width="70px"'))
      .replace(/<line([^>]*data-line[^>]*)>/g, '<line$1 fill="none" stroke="currentColor" stroke-width="70px">')
      .replace(/<line([^>]*class="[^"]*mjx-solid[^"]*"[^>]*)>/g, (m) => m.includes('stroke-width') ? m : m.replace('<line', '<line fill="none" stroke="currentColor" stroke-width="70px"'))
      .replace(/class="mjx-dashed"/g, 'class="mjx-dashed" stroke-dasharray="140"')
      .replace(/class="mjx-dotted"/g, 'class="mjx-dotted" stroke-linecap="round" stroke-dasharray="0,140"');

    if (!display) {
      if (!svg.includes('display:')) {
        svg = svg.replace('<svg style="', '<svg style="display: inline-block; margin: 0 1.5px; max-width: 100%; ');
      }
    } else {
      svg = `<section style="text-align: center; margin: 16px 0; overflow-x: auto; -webkit-overflow-scrolling: touch; padding: 6px 0; max-width: 100%;">${svg}</section>`;
    }
    return svg;
  } catch (err) {
    console.warn(`[MathJax Error for: ${rawLatex}]:`, err.message);
    return `<code>${rawLatex}</code>`;
  }
}

const envFile = '/home/ubuntu/.wechat_env';
if (fs.existsSync(envFile)) {
  const envContent = fs.readFileSync(envFile, 'utf8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const [k, ...vs] = trimmed.split('=');
      const v = vs.join('=').replace(/^["']|["']$/g, '');
      if (!process.env[k]) {
        process.env[k] = v;
      }
    }
  }
}

const APP_ID = process.env.WECHAT_APP_ID;
const APP_SECRET = process.env.WECHAT_APP_SECRET;
const PROXY_URL = process.env.WECHAT_PROXY_URL ? process.env.WECHAT_PROXY_URL.replace(/\/$/, '') : '';
const PROXY_TOKEN = process.env.WECHAT_PROXY_TOKEN || 'onecoder-wechat-proxy-secret';
const SITE_URL = process.env.SITE_URL || 'https://www.coderli.com';

function safeMatter(raw) {
  return matter(raw, {
    engines: {
      yaml: {
        parse: (str) => yaml.load(str, { json: true }),
      },
    },
  });
}

function decodeHtmlEntities(text) {
  return text
    .replace(/&#x([0-9a-fA-F]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

// ---------------------------------------------------------------------------
// 1. WeChat API Request Helpers
// ---------------------------------------------------------------------------

async function getAccessToken() {
  let url = '';
  const headers = {};

  if (PROXY_URL) {
    url = `${PROXY_URL}/token?appid=${APP_ID}&secret=${APP_SECRET}`;
    headers['x-proxy-token'] = PROXY_TOKEN;
    console.log(`[WeChat] Requesting token via Proxy: ${PROXY_URL}`);
  } else {
    url = `https://api.weixin.qq.com/cgi-bin/token?grant_type=client_credential&appid=${APP_ID}&secret=${APP_SECRET}`;
    console.log(`[WeChat] Requesting token directly from api.weixin.qq.com`);
  }

  const res = await fetch(url, { headers });
  const data = await res.json();

  if (!data.access_token) {
    throw new Error(`Failed to get access_token: ${JSON.stringify(data)}`);
  }

  return data.access_token;
}

async function requestWechatApi(endpoint, options = {}) {
  let url = '';
  const headers = options.headers || {};

  if (PROXY_URL) {
    url = `${PROXY_URL}/wechat/api${endpoint}`;
    headers['x-proxy-token'] = PROXY_TOKEN;
  } else {
    url = `https://api.weixin.qq.com${endpoint}`;
  }

  const res = await fetch(url, {
    ...options,
    headers,
  });

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json') || contentType.includes('text/plain')) {
    return await res.json();
  }
  return await res.text();
}

// ---------------------------------------------------------------------------
// 2. Upload Material / Image to WeChat CDN & Material Library
// ---------------------------------------------------------------------------

function getCachedMediaId(filePath) {
  const key = `COVER_MEDIA_ID:${path.basename(filePath)}`;
  return getCachedImageUrl(key);
}

function setCachedMediaId(filePath, mediaId) {
  const key = `COVER_MEDIA_ID:${path.basename(filePath)}`;
  setCachedImageUrl(key, mediaId);
}

async function uploadPermanentImage(token, filePath) {
  const cached = getCachedMediaId(filePath);
  if (cached) {
    console.log(`[WeChat] Reusing existing permanent material: ${path.basename(filePath)} (MediaId: ${cached})`);
    return { mediaId: cached };
  }

  console.log(`[WeChat] Uploading permanent image to WeChat: ${filePath}`);
  const fileBuffer = fs.readFileSync(filePath);
  const fileName = path.basename(filePath);

  const formData = new FormData();
  formData.append('media', new Blob([fileBuffer]), fileName);

  const endpoint = `/cgi-bin/material/add_material?access_token=${token}&type=image`;
  const data = await requestWechatApi(endpoint, {
    method: 'POST',
    body: formData,
  });

  if (!data.media_id) {
    throw new Error(`Failed to upload permanent image: ${JSON.stringify(data)}`);
  }

  console.log(`[WeChat] Image uploaded to Material Library. MediaId: ${data.media_id}, URL: ${data.url}`);
  setCachedMediaId(filePath, data.media_id);
  return { mediaId: data.media_id, url: data.url };
}

async function uploadNewspicPermanentImage(token, filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Newspic image not found: ${filePath}`);
  }
  const ext = path.extname(filePath).toLowerCase();
  if (!['.jpg', '.jpeg', '.png'].includes(ext)) {
    throw new Error(`Newspic image must be .jpg/.jpeg/.png (got ${ext}): ${filePath}`);
  }
  const fileBuffer = fs.readFileSync(filePath);
  if (fileBuffer.length > 10 * 1024 * 1024) {
    throw new Error(`Newspic image exceeds 10MB WeChat limit (${(fileBuffer.length / 1024 / 1024).toFixed(2)}MB): ${filePath}`);
  }
  const hash16 = crypto.createHash('sha256').update(fileBuffer).digest('hex').slice(0, 16);
  const fileName = path.basename(filePath);
  const cacheKey = `NEWSPIC_MEDIA_ID:${fileName}:${hash16}`;
  const cached = getCachedImageUrl(cacheKey);
  if (cached) {
    console.log(`[WeChat] Reusing cached newspic permanent material: ${fileName} (MediaId: ${cached})`);
    return { mediaId: cached };
  }

  const mime = ext === '.png' ? 'image/png' : 'image/jpeg';
  console.log(`[WeChat] Uploading newspic image to WeChat Material Library (${(fileBuffer.length / 1024).toFixed(1)} KB): ${fileName}`);
  const formData = new FormData();
  formData.append('media', new Blob([fileBuffer], { type: mime }), fileName);

  const endpoint = `/cgi-bin/material/add_material?access_token=${token}&type=image`;
  const data = await requestWechatApi(endpoint, {
    method: 'POST',
    body: formData,
  });

  if (!data.media_id) {
    throw new Error(`Failed to upload newspic permanent image (${fileName}): ${JSON.stringify(data)}`);
  }

  console.log(`[WeChat] Newspic image uploaded. MediaId: ${data.media_id}`);
  setCachedImageUrl(cacheKey, data.media_id);
  return { mediaId: data.media_id, url: data.url };
}

function fitNewspicTitle(title, maxChars = 20) {
  const clean = String(title || '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean);
  if (chars.length <= maxChars) return clean;
  const trimmed = chars.slice(0, maxChars - 1).join('') + '…';
  console.warn(`[WeChat] Newspic title exceeded ${maxChars} chars (${chars.length}); trimmed to: ${trimmed}`);
  return trimmed;
}

async function publishNewspicDraft({
  token,
  title,
  content,
  images,
  baseDir,
  coverInfo = null,
  needOpenComment = 1,
  onlyFansCanComment = 0,
}) {
  if (!Array.isArray(images) || images.length === 0) {
    throw new Error('Newspic draft requires at least 1 image in images list.');
  }
  if (images.length > 20) {
    throw new Error(`WeChat newspic supports at most 20 images (got ${images.length}).`);
  }

  const imageList = [];
  for (const imgSpec of images) {
    const rawPath = typeof imgSpec === 'string' ? imgSpec : (imgSpec.path || imgSpec.file || '');
    const resolved = path.isAbsolute(rawPath) ? rawPath : path.resolve(baseDir || process.cwd(), rawPath);
    const uploaded = await uploadNewspicPermanentImage(token, resolved);
    imageList.push({ image_media_id: uploaded.mediaId });
  }

  const cleanTitle = fitNewspicTitle(title, 20);
  // Newspic body supports pure plain text (strip accidental HTML tags without eating C++ << / >> or templates)
  const cleanContent = String(content || '')
    .replace(/<\/?(?:p|div|span|section|br|hr|strong|em|b|i|u|a|img|ul|ol|li|h[1-6]|pre|code|blockquote|table|thead|tbody|tr|td|th|style|script)\b[^>]*\/?>/gi, '')
    .replace(/\r\n/g, '\n')
    .trim();

  const article = {
    article_type: 'newspic',
    title: cleanTitle,
    content: cleanContent,
    need_open_comment: needOpenComment,
    only_fans_can_comment: onlyFansCanComment,
    image_info: {
      image_list: imageList,
    },
  };
  if (coverInfo && Array.isArray(coverInfo.crop_percent_list) && coverInfo.crop_percent_list.length > 0) {
    article.cover_info = coverInfo;
  }

  console.log(`[WeChat] Submitting newspic draft (${imageList.length} images) to WeChat Drafts...`);
  const endpoint = `/cgi-bin/draft/add?access_token=${token}`;
  const draftRes = await requestWechatApi(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ articles: [article] }),
  });

  if (!draftRes.media_id) {
    throw new Error(`Failed to create WeChat newspic draft: ${JSON.stringify(draftRes)}`);
  }

  console.log(`====================================================`);
  console.log(`🎉 成功推送【贴图 / 图片消息（newspic）】到微信公众号草稿箱！`);
  console.log(`Article Type: newspic`);
  console.log(`Article Title: ${cleanTitle}`);
  console.log(`Image Count: ${imageList.length}`);
  console.log(`WeChat Media ID: ${draftRes.media_id}`);
  console.log(`Image Media IDs: ${imageList.map((x) => x.image_media_id).join(', ')}`);
  console.log(`请在手机“订阅号助手” App 或微信公众平台草稿箱中查看并群发！`);
  console.log(`====================================================`);
  return { mediaId: draftRes.media_id, title: cleanTitle, imageList };
}

const SITE_DIR = process.env.CODERLI_SITE_DIR || '/home/ubuntu/coderli-site';
const IMAGE_CACHE_FILE = path.join(SITE_DIR, '.wechat_img_cache.json');

function getCachedImageUrl(src) {
  if (fs.existsSync(IMAGE_CACHE_FILE)) {
    try {
      const cache = JSON.parse(fs.readFileSync(IMAGE_CACHE_FILE, 'utf8'));
      return cache[src];
    } catch {}
  }
  return null;
}

function setCachedImageUrl(src, wxUrl) {
  let cache = {};
  if (fs.existsSync(IMAGE_CACHE_FILE)) {
    try {
      cache = JSON.parse(fs.readFileSync(IMAGE_CACHE_FILE, 'utf8'));
    } catch {}
  }
  cache[src] = wxUrl;
  fs.writeFileSync(IMAGE_CACHE_FILE, JSON.stringify(cache, null, 2));
}

function getLocalImageDimensions(src) {
  try {
    let localFilePath = src;
    if (src.startsWith('/') && !src.startsWith('/home') && !src.startsWith('/tmp')) {
      localFilePath = path.join(SITE_DIR, 'public', src.replace(/^\//, ''));
    } else if (!path.isAbsolute(localFilePath)) {
      localFilePath = path.join(SITE_DIR, 'public', src.replace(/^\.?\/?/, ''));
    }
    if (!fs.existsSync(localFilePath)) return null;
    const out = execFileSync(
      'python3',
      ['-c', 'import sys; from PIL import Image; im=Image.open(sys.argv[1]); print(im.size[0], im.size[1])', localFilePath],
      { encoding: 'utf8', timeout: 5000 }
    ).trim();
    const [w, h] = out.split(/\s+/).map(Number);
    if (w > 0 && h > 0) {
      // WeChat body images cap at 1080px wide; align data-w with actual uploaded width
      const clampedW = Math.min(w, 1080);
      const clampedH = Math.round(h * (clampedW / w));
      return { w: clampedW, h: clampedH, ratio: (h / w).toFixed(6) };
    }
  } catch {}
  return null;
}

function isValidImageMagic(buf) {
  if (!buf || buf.length < 100) return false;
  // JPEG (FF D8 FF), PNG (89 50 4E 47), GIF (47 49 46 38), WEBP (RIFF....WEBP)
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  const isGif = buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
  const isWebp = buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf.length > 12 && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50;
  return isJpeg || isPng || isGif || isWebp;
}

async function fetchAndVerifyWechatImageUrl(rawUrl, retries = 3) {
  const url = String(rawUrl || '').replace(/^http:\/\//i, 'https://');
  if (!url.includes('mmbiz.qpic.cn') && !url.includes('mmbiz.qlogo.cn')) {
    return { ok: false, status: 0, bytes: 0, reason: 'non-wechat-domain', url };
  }
  let lastErr = '';
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const res = await fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.48',
          'Referer': 'https://mp.weixin.qq.com/',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      if (res.status === 200 && isValidImageMagic(buf)) {
        return { ok: true, status: 200, bytes: buf.length, url };
      }
      lastErr = `HTTP ${res.status} (${buf.length} bytes, magic=${isValidImageMagic(buf)})`;
    } catch (e) {
      lastErr = e.message || String(e);
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 1200 * attempt));
    }
  }
  return { ok: false, status: 0, bytes: 0, reason: lastErr, url };
}

function optimizeBodyImageBuffer(fileBuffer, ext) {
  // Normalize WEBP -> PNG and downscale oversized (>1080px wide) infographics so WeChat CDN
  // /640?from=appmsg dynamic transcoding finishes instantaneously instead of timing out cold in App.
  if (ext === 'gif') return { buffer: fileBuffer, ext, resized: false };
  const scratchDir = process.env.TMPDIR || '/home/ubuntu/.hermes/cache/scratch';
  try { fs.mkdirSync(scratchDir, { recursive: true }); } catch {}
  const stamp = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const tmpIn = path.join(scratchDir, `wx_opt_in_${stamp}.${ext || 'png'}`);
  const outExt = (ext === 'jpg' || ext === 'jpeg') ? 'jpg' : 'png';
  const tmpOut = path.join(scratchDir, `wx_opt_out_${stamp}.${outExt}`);
  try {
    fs.writeFileSync(tmpIn, fileBuffer);
    const pyCode = [
      'import sys',
      'from PIL import Image',
      'src, dst, fmt = sys.argv[1], sys.argv[2], sys.argv[3]',
      'im = Image.open(src)',
      'w, h = im.size',
      'need_save = (src.lower().endswith(".webp") or w > 1080)',
      'if not need_save:',
      '    print(f"KEEP {w} {h}")',
      'else:',
      '    if w > 1080:',
      '        nh = max(1, round(h * 1080 / w))',
      '        im = im.resize((1080, nh), Image.Resampling.LANCZOS)',
      '        w, h = 1080, nh',
      '    if fmt == "jpg":',
      '        if im.mode not in ("RGB", "L"):',
      '            im = im.convert("RGB")',
      '        im.save(dst, "JPEG", quality=90, optimize=True)',
      '    else:',
      '        if im.mode == "P":',
      '            im = im.convert("RGBA")',
      '        im.save(dst, "PNG", optimize=True)',
      '    print(f"RESIZED {w} {h}")',
    ].join('\n');
    const out = execFileSync('python3', ['-c', pyCode, tmpIn, tmpOut, outExt], { encoding: 'utf8', timeout: 20000 }).trim();
    if (out.startsWith('RESIZED') && fs.existsSync(tmpOut)) {
      const optBuf = fs.readFileSync(tmpOut);
      console.log(`[WeChat] Optimized image for fast CDN transcoding (${out}, ${(fileBuffer.length / 1024).toFixed(0)}KB -> ${(optBuf.length / 1024).toFixed(0)}KB)`);
      return { buffer: optBuf, ext: outExt, resized: true };
    }
  } catch (e) {
    console.warn(`[WeChat] Image optimization skipped (${e.message}), using original buffer.`);
  } finally {
    try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch {}
    try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch {}
  }
  return { buffer: fileBuffer, ext, resized: false };
}

async function resolveAndUploadImage(token, src, { skipMaterialLibrary = false, bypassCache = false } = {}) {
  try {
    if (!bypassCache) {
      const cached = getCachedImageUrl(src);
      if (cached) {
        const probe = await fetchAndVerifyWechatImageUrl(cached, 2);
        if (probe.ok) {
          console.log(`[WeChat] Using verified cached WeChat CDN url for: ${src}`);
          return cached;
        }
        console.warn(`[WeChat] Cached CDN url failed verification (${probe.reason}), re-uploading: ${src}`);
      }
    }

    let fileBuffer;
    let fileName = 'image.png';

    if (src.startsWith('http://') || src.startsWith('https://')) {
      console.log(`[WeChat] Downloading external image (IPv4): ${src}`);
      const scratchDir = process.env.TMPDIR || '/home/ubuntu/.hermes/cache/scratch';
      try { fs.mkdirSync(scratchDir, { recursive: true }); } catch {}
      const tmpDownload = path.join(scratchDir, `wx_dl_${Date.now()}_${Math.random().toString(36).slice(2)}`);
      execSync(`curl -4 -sS -L --max-time 15 -H "Referer: https://www.luogu.com.cn/" -H "User-Agent: Mozilla/5.0" ${JSON.stringify(src)} -o ${JSON.stringify(tmpDownload)}`);
      fileBuffer = fs.readFileSync(tmpDownload);
      try { fs.unlinkSync(tmpDownload); } catch {}
      const urlPath = new URL(src).pathname;
      fileName = path.basename(urlPath) || 'diagram.png';
      if (!fileName.includes('.')) fileName += '.png';
    } else {
      let localFilePath = src;
      if (src.startsWith('/') && !src.startsWith('/home') && !src.startsWith('/tmp')) {
        localFilePath = path.join(SITE_DIR, 'public', src.replace(/^\//, ''));
      } else if (!path.isAbsolute(localFilePath)) {
        const cleanPath = src.replace(/^\.?\/?/, '');
        localFilePath = path.join(SITE_DIR, 'public', cleanPath);
      }
      if (!fs.existsSync(localFilePath)) {
        console.warn(`[WeChat] Local image not found: ${localFilePath}`);
        return null;
      }
      fileBuffer = fs.readFileSync(localFilePath);
      fileName = path.basename(localFilePath);
    }

    let ext = path.extname(fileName).toLowerCase().replace('.', '') || 'png';
    // Convert WEBP -> PNG and cap oversized width at 1080px for fast WeChat CDN /640 rendering
    const opt = optimizeBodyImageBuffer(fileBuffer, ext);
    fileBuffer = opt.buffer;
    if (ext === 'webp' && opt.ext === 'png') {
      fileName = fileName.replace(/\.webp$/i, '.png');
    }
    ext = opt.ext;
    const mime = (ext === 'jpg' || ext === 'jpeg') ? 'image/jpeg' : (ext === 'gif' ? 'image/gif' : 'image/png');

    console.log(`[WeChat] Uploading article image (${fileName}) to WeChat CDN...`);
    const formCdn = new FormData();
    formCdn.append('media', new Blob([fileBuffer], { type: mime }), fileName);
    const cdnRes = await requestWechatApi(`/cgi-bin/media/uploadimg?access_token=${token}`, {
      method: 'POST',
      body: formCdn
    });

    if (!skipMaterialLibrary) {
      try {
        const formMat = new FormData();
        formMat.append('media', new Blob([fileBuffer], { type: mime }), fileName);
        const matRes = await requestWechatApi(`/cgi-bin/material/add_material?access_token=${token}&type=image`, {
          method: 'POST',
          body: formMat
        });
        if (matRes && matRes.media_id) {
          console.log(`[WeChat] Registered to WeChat Material Library (MediaId: ${matRes.media_id})`);
        }
      } catch (e) {
        console.warn(`[WeChat] Material library register warning:`, e.message);
      }
    }

    if (cdnRes && cdnRes.url) {
      console.log(`[WeChat] Image uploaded successfully -> ${cdnRes.url}`);
      // Pre-warm both /0 and /640 CDN variants immediately upon upload
      const warm0 = await fetchAndVerifyWechatImageUrl(cdnRes.url, 3);
      const url640 = cdnRes.url.replace(/\/0(\?|$)/, '/640$1');
      const warm640 = url640 !== cdnRes.url ? await fetchAndVerifyWechatImageUrl(url640, 3) : warm0;
      if (!warm0.ok || !warm640.ok) {
        console.warn(`[WeChat] Post-upload CDN warm warning: /0=${warm0.ok} (${warm0.reason || warm0.bytes}B), /640=${warm640.ok} (${warm640.reason || warm640.bytes}B)`);
      } else {
        console.log(`[WeChat] Pre-warmed CDN variants OK (/0: ${warm0.bytes}B, /640: ${warm640.bytes}B)`);
      }
      setCachedImageUrl(src, cdnRes.url);
      return cdnRes.url;
    }
    return null;
  } catch (err) {
    console.warn(`[WeChat] Failed to process image (${src}):`, err.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// 3. Format Markdown into WeChat Rich HTML (mdnice Compatible Code & Lists)
// ---------------------------------------------------------------------------

/**
 * WeChat's ProseMirror editor and mobile client break <ul>/<ol> lists when
 * multi-<section> code/sample cards are nested inside <li>.
 * Hoist any <pre><code>...</code></pre> out of <li> to top-level while
 * preserving surrounding list items and <ol start="N"> numbering.
 */
function hoistCodeBlocksFromLists(html) {
  if (!html.includes('<pre><code')) return html;

  function processSegment(segment) {
    if (!segment.includes('<pre><code')) return segment;

    const listTagRe = /<(\/)?(ul|ol)(\b[^>]*)>/gi;
    let out = '';
    let pos = 0;
    const len = segment.length;

    while (pos < len) {
      listTagRe.lastIndex = pos;
      const openMatch = listTagRe.exec(segment);
      if (!openMatch) {
        out += segment.slice(pos);
        break;
      }
      if (openMatch[1]) {
        // Unexpected closing tag; emit verbatim
        out += segment.slice(pos, openMatch.index + openMatch[0].length);
        pos = openMatch.index + openMatch[0].length;
        continue;
      }

      const listTag = openMatch[2].toLowerCase();
      const openAttrs = openMatch[3] || '';
      const listStart = openMatch.index;
      const innerStart = openMatch.index + openMatch[0].length;

      // Find matching closing </ul> or </ol> tracking depth of same/any list tags
      let depth = 1;
      let scanPos = innerStart;
      let listEnd = -1;
      let closeEnd = -1;
      while (depth > 0) {
        listTagRe.lastIndex = scanPos;
        const m = listTagRe.exec(segment);
        if (!m) break;
        if (m[1]) depth--;
        else depth++;
        scanPos = m.index + m[0].length;
        if (depth === 0) {
          listEnd = m.index;
          closeEnd = scanPos;
        }
      }

      if (listEnd === -1) {
        out += segment.slice(pos);
        break;
      }

      out += segment.slice(pos, listStart);
      const inner = segment.slice(innerStart, listEnd);
      pos = closeEnd;

      if (!inner.includes('<pre><code')) {
        out += `<${listTag}${openAttrs}>${inner}</${listTag}>`;
        continue;
      }

      // Extract direct child <li>...</li> elements
      const liRe = /<(\/)?li(\b[^>]*)>/gi;
      const items = [];
      let liDepth = 0;
      let curLiOpenEnd = -1;
      let curLiAttrs = '';
      let mLi;
      while ((mLi = liRe.exec(inner)) !== null) {
        if (!mLi[1]) {
          if (liDepth === 0) {
            curLiAttrs = mLi[2] || '';
            curLiOpenEnd = mLi.index + mLi[0].length;
          }
          liDepth++;
        } else {
          liDepth--;
          if (liDepth === 0 && curLiOpenEnd !== -1) {
            items.push({ attrs: curLiAttrs, body: inner.slice(curLiOpenEnd, mLi.index) });
            curLiOpenEnd = -1;
          }
        }
      }

      if (items.length === 0) {
        out += `<${listTag}${openAttrs}>${inner}</${listTag}>`;
        continue;
      }

      // Determine starting number if <ol start="N">
      const startMatch = openAttrs.match(/\bstart=["']?(\d+)["']?/i);
      const baseStart = startMatch ? parseInt(startMatch[1], 10) : 1;
      const cleanAttrs = openAttrs.replace(/\s*\bstart=["']?\d+["']?/i, '');

      const makeOpenTag = (idx) => {
        if (listTag === 'ol' && idx > 1) {
          return `<ol${cleanAttrs} start="${idx}">`;
        }
        return `<${listTag}${cleanAttrs}>`;
      };

      let buffered = [];
      let bufferStartNum = baseStart;
      let curNum = baseStart;

      const flushBuffer = () => {
        if (buffered.length > 0) {
          out += `${makeOpenTag(bufferStartNum)}${buffered.join('')}</${listTag}>`;
          buffered = [];
        }
      };

      const preSplitRe = /(<pre><code(?:\s+class="[^"]+")?>[\s\S]*?<\/code><\/pre>)/g;

      for (const item of items) {
        // First recursively process any nested lists inside this <li>
        const processedBody = processSegment(item.body);

        if (!processedBody.includes('<pre><code')) {
          if (buffered.length === 0) bufferStartNum = curNum;
          buffered.push(`<li${item.attrs}>${processedBody}</li>`);
          curNum++;
          continue;
        }

        const parts = processedBody.split(preSplitRe);
        let emittedLeadLi = false;

        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (!part || !part.trim()) continue;

          if (/^<pre><code(?:\s+class="[^"]+")?>[\s\S]*?<\/code><\/pre>$/.test(part)) {
            flushBuffer();
            out += `\n${part}\n`;
          } else if (!emittedLeadLi && i === 0) {
            // Text before the first <pre> stays as the bullet label
            let lead = part.trim();
            // Unwrap single outer <p>...</p> for tight bullet label rendering
            const singleP = lead.match(/^<p>([\s\S]*?)<\/p>$/);
            if (singleP && !singleP[1].includes('<p>')) {
              lead = singleP[1].trim();
            }
            if (lead) {
              if (buffered.length === 0) bufferStartNum = curNum;
              buffered.push(`<li${item.attrs}>${lead}</li>`);
              emittedLeadLi = true;
            }
            flushBuffer();
          } else {
            // Trailing explanation after a hoisted code block
            flushBuffer();
            const tail = part.trim();
            if (/^<(p|ul|ol|blockquote|table|section|div|h[1-6])\b/i.test(tail)) {
              out += `\n${tail}\n`;
            } else {
              out += `\n<p>${tail}</p>\n`;
            }
          }
        }
        curNum++;
      }

      flushBuffer();
    }

    return out;
  }

  return processSegment(html);
}

async function formatMarkdownForWechat(rawContent, token, metadata = {}) {
  let content = rawContent;

  // 1. Clean Liquid tags & comments & ending boilerplate
  content = content.replace(/{%.*?%}/g, '');
  content = content.replace(/{{.*?}}/g, '');
  content = content.replace(/<!--\s*more\s*-->/g, '');
  // Remove "考点归纳与备考建议" ending section
  content = content.replace(/\n*---\s*\n+###?\s*考点归纳与备考建议[\s\S]*$/g, '');
  content = content.replace(/###?\s*考点归纳与备考建议[\s\S]*$/g, '');

  // 2. Pre-process LaTeX Math with MathJax SVG
  content = content.replace(/\$\$([\s\S]*?)\$\$/g, (_, math) => {
    return renderLatexToSvg(math, true);
  });

  content = content.replace(/\$([^\$\n]+?)\$/g, (_, math) => {
    return renderLatexToSvg(math, false);
  });

  // 3. Render Markdown to Base HTML
  const processor = unified()
    .use(remarkParse)
    .use(remarkGfm)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeStringify, { allowDangerousHtml: true });

  const file = await processor.process(content);
  let html = String(file);

  // 3b. Hoist <pre><code> blocks out of <ul>/<ol>/<li> so WeChat's ProseMirror
  // editor never breaks lists or strips dark code card styles when nested inside <li>.
  html = hoistCodeBlocksFromLists(html);

  // 4. Transform Code Blocks using mdnice's Proven Architecture:
  // - Line-by-line syntax highlighting
  // - Leading spaces strictly preserved via &nbsp;
  // - Line breaks explicitly enforced via <br/> (WeChat can NEVER collapse <br/>)
  const codeBlockRegex = /<pre><code(?:\s+class="language-([a-zA-Z0-9_-]+)")?>([\s\S]*?)<\/code><\/pre>/g;
  const matches = Array.from(html.matchAll(codeBlockRegex));

  const hljsThemeMap = {
    'hljs-keyword': 'color: #f97583; font-weight: bold;',
    'hljs-built_in': 'color: #79b8ff;',
    'hljs-type': 'color: #b392f0; font-weight: bold;',
    'hljs-number': 'color: #79b8ff;',
    'hljs-string': 'color: #9ecbff;',
    'hljs-comment': 'color: #8b949e; font-style: italic;',
    'hljs-title': 'color: #b392f0; font-weight: bold;',
    'hljs-meta': 'color: #f97583; font-weight: bold;',
    'hljs-meta-keyword': 'color: #f97583; font-weight: bold;',
    'hljs-meta-string': 'color: #9ecbff;',
    'hljs-params': 'color: #e6edf3;',
    'hljs-function': 'color: #e6edf3;',
    'hljs-variable': 'color: #79b8ff;',
    'hljs-literal': 'color: #79b8ff;',
  };

  for (const match of matches) {
    const fullMatch = match[0];
    const rawLang = match[1] || 'cpp';
    let lang = rawLang.toLowerCase();

    if (['c++', 'cpp'].includes(lang)) lang = 'cpp';
    if (['c#', 'csharp'].includes(lang)) lang = 'csharp';
    if (['sh', 'bash', 'shell'].includes(lang)) lang = 'bash';

    const cleanCode = decodeHtmlEntities(match[2]).trim();
    const lines = cleanCode.split('\n');

    // Special handling for Sample Data (text / plaintext / sample / input / output)
    // Translucent neutral tint adapts natively to BOTH Light Mode and WeChat Dark Mode
    if (['text', 'plaintext', 'output', 'input', 'sample'].includes(lang)) {
      const cleanLines = lines.map((l) => {
        if (!l || l.trim() === '') return '&nbsp;';
        return l.replace(/ /g, '&nbsp;');
      }).join('<br/>');

      // IMPORTANT: Never put single quotes (e.g. 'Courier New') inside style="..." —
      // WeChat's server-side sanitizer wipes the entire style attribute to style="" whenever single quotes appear!
      const sampleBox = `<section style="margin: 10px 0 18px 0; padding: 12px 14px; background-color: rgba(128, 128, 128, 0.09); border: 1px solid rgba(128, 128, 128, 0.24); border-radius: 6px; text-align: left; font-family: Consolas, Monaco, Menlo, monospace; font-size: 14px; line-height: 1.65; color: #262626;"><p style="margin: 0; padding: 0; font-family: Consolas, Monaco, Menlo, monospace; font-size: 14px; line-height: 1.65; color: #262626; text-align: left; word-break: break-all;">${cleanLines}</p></section>`;
      html = html.replace(fullMatch, () => sampleBox);
      continue;
    }

    const defaultCodeStyle = 'color: #e6edf3;';
    const highlightedLines = lines.map((line) => {
      if (!line || line.trim() === '') {
        return `<span style="${defaultCodeStyle}">&nbsp;</span>`;
      }

      let hl = '';
      try {
        hl = hljs.highlight(line, { language: lang }).value;
      } catch {
        hl = line.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      }

      // Flatten nested <span> tags into flat (style, text) tokens
      const stack = [defaultCodeStyle];
      const rawTokens = [];
      const tokenRegex = /(<span\s+class="([^"]+)">)|(<\/span>)|([^<]+)/g;
      let tokMatch;
      while ((tokMatch = tokenRegex.exec(hl)) !== null) {
        if (tokMatch[1]) {
          const cls = tokMatch[2];
          const sty = hljsThemeMap[cls] || stack[stack.length - 1] || defaultCodeStyle;
          stack.push(sty);
        } else if (tokMatch[3]) {
          if (stack.length > 1) stack.pop();
        } else if (tokMatch[4]) {
          rawTokens.push({ style: stack[stack.length - 1], text: tokMatch[4] });
        }
      }

      // Absorb pure-space tokens into adjacent tokens so WeChat ProseMirror editor
      // never sees a standalone whitespace-only <span> between two tokens (e.g. return 0, using namespace)
      const nonEmptyTokens = [];
      let pendingLeadingSpaces = '';
      for (const tok of rawTokens) {
        if (/^[ ]+$/.test(tok.text)) {
          if (nonEmptyTokens.length > 0) {
            nonEmptyTokens[nonEmptyTokens.length - 1].text += tok.text;
          } else {
            pendingLeadingSpaces += tok.text;
          }
        } else {
          if (pendingLeadingSpaces) {
            tok.text = pendingLeadingSpaces + tok.text;
            pendingLeadingSpaces = '';
          }
          nonEmptyTokens.push({ style: tok.style, text: tok.text });
        }
      }
      if (pendingLeadingSpaces) {
        nonEmptyTokens.push({ style: defaultCodeStyle, text: pendingLeadingSpaces });
      }

      // Merge adjacent tokens that share the exact same style
      const mergedTokens = [];
      for (const tok of nonEmptyTokens) {
        if (mergedTokens.length > 0 && mergedTokens[mergedTokens.length - 1].style === tok.style) {
          mergedTokens[mergedTokens.length - 1].text += tok.text;
        } else {
          mergedTokens.push(tok);
        }
      }

      return mergedTokens
        .map((tok) => `<span style="${tok.style} font-size: 13.5px; font-family: Consolas, Monaco, Menlo, monospace;">${tok.text.replace(/ /g, '&nbsp;')}</span>`)
        .join('');
    });

    const codeBody = highlightedLines.join('<br/>');

    // IMPORTANT: Never use single quotes inside style="..." (WeChat strips the whole style attribute to style="").
    const macCodeCard = `<section style="margin: 16px 0 22px 0; border-radius: 8px; overflow: hidden; background-color: #1e242b; border: 1px solid rgba(128, 128, 128, 0.28);"><section style="padding: 9px 14px; background-color: #171c22; border-bottom: 1px solid rgba(255, 255, 255, 0.08); text-align: left; line-height: 1.2;"><p style="margin: 0; padding: 0; line-height: 1.2; text-align: left;"><span style="color: #ff5f56; font-size: 12px; margin-right: 6px;">●</span><span style="color: #ffbd2e; font-size: 12px; margin-right: 6px;">●</span><span style="color: #27c93f; font-size: 12px; margin-right: 10px;">●</span><span style="color: #8b949e; font-size: 11.5px; font-family: Consolas, Monaco, Menlo, monospace; text-transform: uppercase; font-weight: 600; letter-spacing: 0.5px;">${lang}</span></p></section><section style="margin: 0; padding: 14px 16px; overflow-x: auto; background-color: #1e242b; text-align: left; font-family: Consolas, Monaco, Menlo, monospace; font-size: 13.5px; line-height: 1.65; color: #e6edf3;"><p style="margin: 0; padding: 0; font-family: Consolas, Monaco, Menlo, monospace; font-size: 13.5px; line-height: 1.65; color: #e6edf3; text-align: left; word-break: break-all;">${codeBody}</p></section></section>`;

    html = html.replace(fullMatch, () => macCodeCard);
  }

  // 5. Transform Images: upload both local & remote images to WeChat CDN & Material Library
  // Match standalone <p><img ...></p> first so we never create illegal nested <p><p><img></p></p>
  const pImgRegex = /<p>\s*<img\s+([^>]*?)src=["']([^"']+)["']([^>]*?)>\s*<\/p>|<img\s+([^>]*?)src=["']([^"']+)["']([^>]*?)>/g;
  const imgMatches = Array.from(html.matchAll(pImgRegex));

  for (const match of imgMatches) {
    const fullImg = match[0];
    const src = match[2] || match[5];

    if (!src || src.includes('mmbiz.qpic.cn')) {
      continue;
    }

    const dims = getLocalImageDimensions(src);
    const dimAttrs = dims ? ` data-w="${dims.w}" data-ratio="${dims.ratio}"` : '';

    if (token) {
      let wxUrlRaw = await resolveAndUploadImage(token, src);
      if (!wxUrlRaw) {
        // Retry once bypassing cache in case of transient upload error
        wxUrlRaw = await resolveAndUploadImage(token, src, { bypassCache: true });
      }
      if (!wxUrlRaw) {
        throw new Error(`[WeChat] Aborting draft publish: failed to upload body image to WeChat CDN (${src})`);
      }
      const wxUrl = wxUrlRaw.replace(/^http:\/\//i, 'https://');
      const dType = /\.jpe?g/i.test(src) || wxUrl.includes('mmbiz_jpg') ? 'jpeg' : 'png';
      const imgTag = `<section style="text-align: center; margin: 16px 0;"><img class="rich_pages wxw-img" data-type="${dType}" src="${wxUrl}"${dimAttrs} style="width: 100%; max-width: 100%; height: auto; border-radius: 6px; box-shadow: 0 2px 6px rgba(0,0,0,0.08); display: block;" /></section>`;
      html = html.replace(fullImg, () => imgTag);
      continue;
    }

    const fallbackTag = `<section style="text-align: center; margin: 16px 0;"><img src="${src}"${dimAttrs} style="width: 100%; max-width: 100%; height: auto; border-radius: 6px; display: block;" /></section>`;
    html = html.replace(fullImg, () => fallbackTag);
  }

  // 6. Clean Editorial Typography optimized for Mobile WeChat (Dual Light & Dark Mode Native)
  // - Larger, breathable 16.5px body type (left-aligned, no justify rivers)
  // - Translucent RGBA tints & hairline borders so WeChat Dark Mode blends natively without glaring white slabs
  // - Zero decorative clutter (no opening headerCard, no emoji prefixes on headings)
  html = html.replace(/<h2>(.*?)<\/h2>/g, '<h2 style="font-size: 19px; font-weight: 700; color: #0d9488; border-left: 3.5px solid #0d9488; padding-left: 11px; margin: 32px 0 14px 0; line-height: 1.4; letter-spacing: 0.4px;">$1</h2>');
  html = html.replace(/<h3>(.*?)<\/h3>/g, '<h3 style="font-size: 17px; font-weight: 700; color: #1a1a1a; margin: 24px 0 10px 0; padding-bottom: 6px; border-bottom: 1px solid rgba(128, 128, 128, 0.22); line-height: 1.45; letter-spacing: 0.3px;">$1</h3>');
  html = html.replace(/<h4>(.*?)<\/h4>/g, '<h4 style="font-size: 16px; font-weight: 700; color: #262626; margin: 18px 0 8px 0; line-height: 1.45;">$1</h4>');
  html = html.replace(/<h5>(.*?)<\/h5>/g, '<p style="font-size: 15.5px; font-weight: 700; color: #262626; margin: 14px 0 6px 0; text-align: left; line-height: 1.5;">$1</p>');

  html = html.replace(/<hr\s*\/?>/gi, '<section style="border-top: 1px solid rgba(128, 128, 128, 0.22); margin: 26px 0; height: 1px; line-height: 1px;">&nbsp;</section>');

  // Use <section> instead of <blockquote> to avoid WeChat Web Editor's 300-character blockquote limit,
  // with translucent teal wash that renders gracefully in both Light Mode and Dark Mode.
  html = html.replace(/<blockquote>([\s\S]*?)<\/blockquote>/g, (_, inner) => {
    const styledInner = inner.replace(/<p>([\s\S]*?)<\/p>/g, '<p style="font-size: 15.5px; line-height: 1.8; color: #2c2c2c; margin: 6px 0; letter-spacing: 0.4px; text-align: left; word-break: break-word;">$1</p>');
    return `<section style="border-left: 3.5px solid #0d9488; background-color: rgba(13, 148, 136, 0.08); padding: 12px 16px; margin: 18px 0; color: #2c2c2c; font-size: 15.5px; border-radius: 0 6px 6px 0; line-height: 1.8;">${styledInner}</section>`;
  });

  html = html.replace(/<p>([\s\S]*?)<\/p>/g, '<p style="font-size: 16.5px; line-height: 1.85; color: #262626; margin: 16px 0; letter-spacing: 0.5px; text-align: left; word-break: break-word;">$1</p>');
  // CommonMark CJK punctuation fix: remark-parse leaves **...）**字 unparsed when closing ** touches CJK punctuation + CJK char.
  // Safely convert stray **...** inside text nodes (never touching tags, <svg>, or <code>).
  html = html.replace(/(<(?:svg|code)\b[\s\S]*?<\/(?:svg|code)>|<[^>]+>)|(\*\*([^*\n<]{1,80}?)\*\*)/gi, (full, tagOrBlock, boldMatch, inner) => {
    if (tagOrBlock) return tagOrBlock;
    return `<strong style="font-weight: 700; color: #1a1a1a;">${inner}</strong>`;
  });
  html = html.replace(/<strong>([\s\S]*?)<\/strong>/g, '<strong style="font-weight: 700; color: #1a1a1a;">$1</strong>');

  // 6b. WeChat external-link policy: WeChat articles do NOT allow clicking external non-WeChat <a> links
  // in body text (actionable external URLs live in "阅读原文" / content_source_url),
  // whereas internal WeChat Official Account links (mp.weixin.qq.com) ARE natively clickable and MUST be preserved.
  html = html.replace(/<a\s+[^>]*href=["'](https?:\/\/[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, text) => {
    if (/^https?:\/\/mp\.weixin\.qq\.com\//i.test(href)) {
      return `<a href="${href}" style="color: #0d9488; font-weight: 600; text-decoration: underline;">${text}</a>`;
    }
    const cleanText = text.replace(/^(?:点击直达|点击查看|点击进入|点击访问)\s*/u, '');
    return `<strong style="color: #0d9488; font-weight: 700;">${cleanText}</strong>`;
  });
  html = html.replace(/[（(]\s*(?:<code[^>]*>)?https?:\/\/[^\s<）)]+(?:<\/code>)?\s*[）)]/gi, '');
  // Clean web-only "在网站阅读的同学也可直接点击..." parentheticals from WeChat output
  html = html.replace(/[（(]在网站阅读的同学也可直接点击[^）)]*[）)]/gi, '');

  // 7. CRITICAL FIX: Eliminate phantom bullets in lists (larger 16px legible list scale)
  html = html.replace(/<ul([^>]*)>[\s\r\n]*/gi, '<ul$1 style="padding-left: 22px; margin: 14px 0; font-size: 16px; color: #262626; line-height: 1.85; letter-spacing: 0.4px;">');
  html = html.replace(/[\s\r\n]*<\/ul>/gi, '</ul>');
  html = html.replace(/<ol([^>]*)>[\s\r\n]*/gi, '<ol$1 style="padding-left: 22px; margin: 14px 0; font-size: 16px; color: #262626; line-height: 1.85; letter-spacing: 0.4px;">');
  html = html.replace(/[\s\r\n]*<\/ol>/gi, '</ol>');
  html = html.replace(/<\/li>[\s\r\n]*<li\b/gi, '</li><li');
  html = html.replace(/<li(\b[^>]*)>[\s\r\n]*/gi, '<li$1 style="margin: 8px 0;">');
  html = html.replace(/[\s\r\n]*<\/li>/gi, '</li>');

  // Tables (transparent background + translucent header & hairlines for Light/Dark native parity)
  html = html.replace(/<table>([\s\S]*?)<\/table>/g, '<section style="overflow-x: auto; -webkit-overflow-scrolling: touch; margin: 18px 0; border: 1px solid rgba(128, 128, 128, 0.24); border-radius: 8px;"><table style="width: 100%; border-collapse: collapse; font-size: 14.5px; line-height: 1.65; text-align: left; background-color: transparent;">$1</table></section>');
  html = html.replace(/<th>(.*?)<\/th>/g, '<th style="padding: 10px 12px; background-color: rgba(128, 128, 128, 0.10); font-weight: 700; color: #1a1a1a; border-bottom: 1px solid rgba(128, 128, 128, 0.24);">$1</th>');
  html = html.replace(/<td>(.*?)<\/td>/g, '<td style="padding: 9px 12px; border-bottom: 1px solid rgba(128, 128, 128, 0.14); color: #262626;">$1</td>');

  // Inline code snippets (translucent teal tint adapts cleanly to Light & Dark)
  html = html.replace(/<code>([^<]+)<\/code>/g, '<code style="background-color: rgba(13, 148, 136, 0.11); color: #0d9488; padding: 2px 6px; border-radius: 4px; font-family: Consolas, Monaco, Menlo, monospace; font-size: 14.5px; margin: 0 2px;">$1</code>');

  // 8. Clean Multi-Link Direct QR Cards + Footer Call-to-Action (no redundant opening header card)
  const promoSpecs = collectPromoQrSpecs(rawContent, metadata);
  const renderedQrCards = await renderAndUploadPromoQrCards(token, promoSpecs, { dryRun: Boolean(metadata.dryRun) });

  const hasCustomSource = Boolean(metadata.sourceUrl);
  const rawSourceTitle = (metadata.sourceLabel || '').trim();
  const sourceTitle = rawSourceTitle
    ? (/^[《「【]/.test(rawSourceTitle) ? rawSourceTitle : `「${rawSourceTitle}」`)
    : (hasCustomSource ? '「本文主推在线互动页」' : '「本文完整网页版」');

  let qrCardsHtml = '';
  if (renderedQrCards.length > 0) {
    const cardsMarkup = renderedQrCards.map((card) => {
      const safeUrl = (card.imgUrl || '').replace(/^http:\/\//i, 'https://');
      return `<p style="margin: 10px 0; text-align: center;"><img class="rich_pages wxw-img" data-type="png" src="${safeUrl}" alt="${card.title}" data-w="900" data-ratio="0.244444" style="width: 100%; max-width: 100%; height: auto; border-radius: 8px; display: block;" /></p>`;
    }).join('');
    qrCardsHtml = `<section style="margin-bottom: 20px; padding: 16px 16px 12px 16px; background-color: rgba(128, 128, 128, 0.06); border-radius: 10px; border: 1px solid rgba(128, 128, 128, 0.20); text-align: left;">` +
      `<p style="font-size: 16px; font-weight: 700; color: #1a1a1a; margin: 0 0 6px 0; line-height: 1.45;">本文配套直达通道（长按识别二维码）</p>` +
      `<p style="font-size: 14px; color: #666666; margin: 0 0 12px 0; line-height: 1.65;">微信正文不支持直接点击外链，每张卡片已配独立二维码，长按即可直达；左下角<strong style="color: #0d9488; font-weight: 700;">「阅读原文」</strong>同步绑定${sourceTitle}。</p>` +
      `${cardsMarkup}` +
      `</section>`;
  } else {
    qrCardsHtml = hasCustomSource
      ? `<section style="margin-bottom: 20px; padding: 16px 18px; background-color: rgba(13, 148, 136, 0.08); border-radius: 8px; border-left: 3.5px solid #0d9488; text-align: left;">
          <p style="font-size: 16px; font-weight: 700; color: #1a1a1a; margin: 0 0 6px 0; line-height: 1.5;">如何进入${sourceTitle}？</p>
          <p style="font-size: 15px; color: #475569; margin: 0; line-height: 1.7;">请滑至本文最底部，点击左下角蓝字<strong style="color: #0d9488; font-weight: 700;">「阅读原文」</strong>即可 1 秒免登录直达。</p>
        </section>`
      : `<section style="margin-bottom: 20px; padding: 16px 18px; background-color: rgba(13, 148, 136, 0.08); border-radius: 8px; border-left: 3.5px solid #0d9488; text-align: left;">
          <p style="font-size: 16px; font-weight: 700; color: #1a1a1a; margin: 0 0 6px 0; line-height: 1.5;">查看完整网页版与往期系统真题</p>
          <p style="font-size: 15px; color: #475569; margin: 0; line-height: 1.7;">请滑至文末点击左下角蓝字<strong style="color: #0d9488; font-weight: 700;">「阅读原文」</strong>，支持电脑端全局搜索与一键复制代码。</p>
        </section>`;
  }

  const safeQrUrl = metadata.qrcodeUrl ? metadata.qrcodeUrl.replace(/^http:\/\//i, 'https://') : '';
  const footerCard = `<section style="margin-top: 32px; padding-top: 22px; border-top: 1px solid rgba(128, 128, 128, 0.22); text-align: center;">${qrCardsHtml}${safeQrUrl ? `<p style="margin: 18px 0 6px 0; text-align: center;"><img class="rich_pages wxw-img" data-type="jpeg" src="${safeQrUrl}" data-w="258" data-ratio="1.000000" style="width: 136px; height: 136px; padding: 6px; background-color: #ffffff; border-radius: 8px; border: 1px solid rgba(128, 128, 128, 0.20); display: inline-block;" /></p><p style="margin: 6px 0 0 0; font-size: 13.5px; color: #666666; line-height: 1.6; text-align: center;">长按关注「亲子编程 GESP」公众号 · 每日 GESP / CSP 备考干货</p>` : ''}</section>`;

  return `
    <section style="font-family: -apple-system, BlinkMacSystemFont, Roboto, Arial, sans-serif; font-size: 16.5px; color: #262626; line-height: 1.85; letter-spacing: 0.5px; max-width: 100%; margin: 0 auto; padding: 0 6px; box-sizing: border-box; word-break: break-word;">
      ${html}
      ${footerCard}
    </section>
  `;
}

// ---------------------------------------------------------------------------
// 3b. Multi-Link Direct QR Card Engine (OI / Wiki / Tools / Blog)
// ---------------------------------------------------------------------------

const QR_CARD_RENDERER = '/home/ubuntu/scripts/wechat_publisher/render_link_qr_card.py';

function normalizePromoUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (!['http:', 'https:'].includes(u.protocol)) return '';
    u.hash = '';
    const host = u.host.toLowerCase();
    // Preserve exact path for QQ short links (trailing slash causes HTTP 404 on qm.qq.com / pd.qq.com!)
    if (host === 'qm.qq.com' || host === 'pd.qq.com') {
      return `${u.protocol}//${host}${u.pathname}${u.search}`;
    }
    const pathname = u.pathname === '/' ? '/' : u.pathname.replace(/\/+$/, '/');
    return `${u.protocol}//${host}${pathname}${u.search}`;
  } catch {
    return '';
  }
}

function isStaticAssetUrl(url) {
  return /\.(png|jpe?g|webp|gif|svg|css|js|ico|pdf|zip|xml|txt)(\?|$)/i.test(url) || /\/images\//i.test(url);
}

function classifyPromoLink(url, hintLabel = '', metadata = {}) {
  const cleanLabel = String(hintLabel || '').replace(/^[《「【\s]+|[》」】\s]+$/g, '').trim();
  let host = '';
  let pathname = '';
  try {
    const u = new URL(url);
    host = u.host.toLowerCase();
    pathname = u.pathname.toLowerCase();
  } catch {}

  if (host === 'oi.coderli.com') {
    if (pathname.startsWith('/assess')) {
      return {
        url,
        tag: '在线自测',
        title: cleanLabel && cleanLabel.length <= 20 ? cleanLabel : 'GESP 考前 1 分钟免费摸底测',
        desc: '免登录即测即出分 · 自动生成能力雷达诊断报告',
        accent: 'slate_blue',
        bucket: 'oi_assess',
      };
    }
    if (pathname.startsWith('/gesp')) {
      return {
        url,
        tag: '真题题库',
        title: cleanLabel && cleanLabel.length <= 20 ? cleanLabel : 'GESP 1~8 级 108 套官方真题库',
        desc: '2023–2026 历年单选与判断详解 · 免费在线刷题',
        accent: 'slate_blue',
        bucket: 'oi',
      };
    }
    return {
      url,
      tag: 'OI-Game 闯关',
      title: 'OI-Game 免费刷题闯关站',
      desc: '108 套 GESP 真题 + 240 关考纲阶梯闯关与错题本',
      accent: 'slate_blue',
      bucket: 'oi',
    };
  }

  if (host === 'wiki.coderli.com') {
    if (pathname.startsWith('/tools')) {
      return {
        url,
        tag: '免费可视化工具',
        title: cleanLabel && cleanLabel.length <= 20 ? cleanLabel : '6 大信奥算法可视化实验室',
        desc: '进制、位运算、ASCII、排序与 BFS 动画免登录演示',
        accent: 'muted_teal',
        bucket: 'wiki_tools',
      };
    }
    return {
      url,
      tag: '信奥 Wiki',
      title: cleanLabel && cleanLabel.length <= 20 ? cleanLabel : '信奥知识库 · 698 篇精讲题解',
      desc: '按 GESP 1~8 级考纲归类 · 含 C++11 全中文注释代码',
      accent: 'muted_teal',
      bucket: 'wiki',
    };
  }

  if (host === 'www.coderli.com' || host === 'coderli.com') {
    const isThisPost = metadata.blogPermalink && normalizePromoUrl(metadata.blogPermalink) === normalizePromoUrl(url);
    return {
      url,
      tag: isThisPost ? '网页完整版' : '技术博客',
      title: isThisPost
        ? '本文网页完整版（一键复制代码）'
        : (cleanLabel && cleanLabel.length <= 20 ? cleanLabel : 'OneCoder 技术与信奥博客'),
      desc: isThisPost
        ? '支持电脑端大屏排版、全局搜索与完整 C++11 代码复制'
        : '考前冲刺清单、真题速览与完整体系专栏',
      accent: 'muted_indigo',
      bucket: 'blog',
    };
  }

  if (host === 'qm.qq.com') {
    return {
      url,
      tag: '免费交流群',
      title: cleanLabel && cleanLabel.length <= 20 ? cleanLabel : 'GESP / CSP 信奥交流 QQ 群',
      desc: '群号 688906745 · 真题答疑、考情互助与每日速递',
      accent: 'muted_teal',
      bucket: 'qq_group',
    };
  }

  if (host === 'invest.coderli.com') {
    return {
      url,
      tag: '免费数据工具',
      title: cleanLabel && cleanLabel.length <= 20 ? cleanLabel : '投资实验 · A 股公开数据工具箱',
      desc: '公募全量重仓、基金撞车检测与盘后游资机构榜',
      accent: 'slate_blue',
      bucket: 'invest',
    };
  }

  return {
    url,
    tag: '直达通道',
    title: cleanLabel || host || '点击直达配套页面',
    desc: '微信内长按右侧二维码识别，直接打开对应网页',
    accent: 'slate_blue',
    bucket: host || 'other',
  };
}

function collectPromoQrSpecs(markdownContent, metadata = {}) {
  if (metadata.disableQrCards) return [];

  const cards = [];
  const seenUrl = new Set();
  const seenBucket = new Set();

  const addSpec = (rawSpec, { allowSameBucket = false } = {}) => {
    if (!rawSpec || !rawSpec.url) return;
    const norm = normalizePromoUrl(rawSpec.url);
    if (!norm || isStaticAssetUrl(norm)) return;
    // Skip internal mp.weixin.qq.com links (already natively clickable in WeChat prose!)
    if (/^https?:\/\/mp\.weixin\.qq\.com\//i.test(norm)) return;
    if (seenUrl.has(norm)) return;
    const classified = classifyPromoLink(norm, rawSpec.title || rawSpec.label || '', metadata);
    const cleanTitle = String(rawSpec.title || classified.title || '')
      .replace(/^[《「【\s]+|[》」】\s]+$/g, '')
      .trim() || classified.title;
    const spec = {
      url: norm,
      tag: rawSpec.tag || classified.tag,
      title: cleanTitle,
      desc: rawSpec.desc || classified.desc,
      accent: rawSpec.accent || classified.accent,
      bucket: rawSpec.bucket || classified.bucket,
    };
    if (!allowSameBucket && seenBucket.has(spec.bucket)) return;
    seenUrl.add(norm);
    seenBucket.add(spec.bucket);
    cards.push(spec);
  };

  // 1. Explicit frontmatter promo_links (highest priority)
  if (Array.isArray(metadata.promoLinks)) {
    for (const item of metadata.promoLinks) {
      if (typeof item === 'string') {
        addSpec({ url: item }, { allowSameBucket: true });
      } else if (item && item.url) {
        addSpec(item, { allowSameBucket: true });
      }
    }
  }

  // 2. Primary source_url (from frontmatter, e.g. permanent /assess/<slug> or /tools/)
  if (metadata.sourceUrl) {
    addSpec({ url: metadata.sourceUrl, title: metadata.sourceLabel || '' });
  }

  // 2b. Prioritize this article's own full web permalink ONLY for non-OI blog posts (never leak www into OI/GESP drafts)
  const preTopicText = [
    metadata.title || '',
    metadata.slug || '',
    ...(Array.isArray(metadata.tags) ? metadata.tags : []),
    ...(Array.isArray(metadata.categories) ? metadata.categories : []),
  ].join(' ');
  const isOiHint = /GESP|CSP|NOIP|信奥|算法|C\+\+|编程|oi\.coderli|wiki\.coderli/i.test(preTopicText)
    || seenBucket.has('oi') || seenBucket.has('oi_assess') || seenBucket.has('wiki') || seenBucket.has('wiki_tools');
  if (!isOiHint && metadata.blogPermalink && !seenBucket.has('blog')) {
    addSpec({ url: metadata.blogPermalink });
  }

  // 3. Auto-extract any coderli.com URLs mentioned inside Markdown body before link stripping
  const mdText = String(markdownContent || '');
  const mdLinkRe = /\[([^\]]{1,60})\]\((https?:\/\/(?:oi|wiki|www|invest)\.coderli\.com[^\s)]*)\)/gi;
  let m;
  while ((m = mdLinkRe.exec(mdText)) !== null) {
    addSpec({ url: m[2], label: m[1] });
  }
  const bareUrlRe = /https?:\/\/(?:oi|wiki|www|invest)\.coderli\.com[^\s)"'<>]*/gi;
  while ((m = bareUrlRe.exec(mdText)) !== null) {
    addSpec({ url: m[0] });
  }

  // 4. Smart ecosystem completion for GESP / CSP / NOIP / OI articles
  const isOiArticle = isOiHint || seenBucket.has('oi') || seenBucket.has('oi_assess') || seenBucket.has('wiki') || seenBucket.has('wiki_tools');

  if (isOiArticle) {
    // Ensure OI-Game practice entry exists
    if (!seenBucket.has('oi') && !seenBucket.has('oi_assess')) {
      addSpec({ url: 'https://oi.coderli.com/' });
    }
    // Ensure Wiki interactive tools / knowledge base entry exists
    if (!seenBucket.has('wiki_tools') && !seenBucket.has('wiki')) {
      addSpec({ url: 'https://wiki.coderli.com/tools/' });
    }
    // Always include direct GESP QQ Group QR card (no verbose group-number prose needed in body!)
    if (!seenBucket.has('qq_group')) {
      addSpec({ url: 'https://qm.qq.com/q/kJZQQiRMSk' });
    }
  }

  // Ensure qq_group card is preserved inside the 4-card cap for OI articles
  if (isOiArticle && cards.length > 4) {
    const qqCard = cards.find((c) => c.bucket === 'qq_group');
    const rest = cards.filter((c) => c.bucket !== 'qq_group').slice(0, qqCard ? 3 : 4);
    return qqCard ? [...rest, qqCard] : rest;
  }

  return cards.slice(0, 4);
}

async function renderAndUploadPromoQrCards(token, specs, { dryRun = false } = {}) {
  if (!Array.isArray(specs) || specs.length === 0) return [];
  if (!fs.existsSync(QR_CARD_RENDERER)) {
    console.warn(`[WeChat] QR card renderer not found: ${QR_CARD_RENDERER}`);
    return [];
  }

  const results = [];
  for (const spec of specs) {
    try {
      const cardPath = execFileSync('python3', [
        QR_CARD_RENDERER,
        '--url', spec.url,
        '--tag', spec.tag,
        '--title', spec.title,
        '--desc', spec.desc,
        '--accent', spec.accent || 'slate_blue',
      ], { encoding: 'utf8', timeout: 15000 }).trim();

      if (!cardPath || !fs.existsSync(cardPath)) continue;
      if (dryRun) {
        results.push({ ...spec, imgUrl: cardPath });
      } else {
        const cdnUrl = await resolveAndUploadImage(token, cardPath, { skipMaterialLibrary: true });
        if (cdnUrl) {
          results.push({ ...spec, imgUrl: cdnUrl });
        }
      }
    } catch (e) {
      console.warn(`[WeChat] Failed to render/upload QR card for ${spec.url}:`, e.message);
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// 4. Main Publishing Pipeline
// ---------------------------------------------------------------------------

function getWechatTitleUnits(str) {
  let units = 0;
  for (const ch of String(str || '')) {
    units += ch.codePointAt(0) > 127 ? 2 : 1;
  }
  return units;
}

function fitWechatTitle(rawTitle, maxUnits = 128) {
  let title = String(rawTitle || '').trim();
  if (getWechatTitleUnits(title) <= maxUnits) return title;
  // Compact spaces around slashes/ASCII before resorting to truncation
  const compacted = title.replace(/\s+\/\s+/g, '/').replace(/\s+/g, ' ').trim();
  if (getWechatTitleUnits(compacted) <= maxUnits) return compacted;
  let out = '';
  let units = 0;
  for (const ch of compacted) {
    const w = ch.codePointAt(0) > 127 ? 2 : 1;
    if (units + w > maxUnits - 2) break;
    out += ch;
    units += w;
  }
  console.warn(`[WeChat] Title exceeded 64 full-width chars (${getWechatTitleUnits(title)} units); compacted to: ${out}…`);
  return `${out}…`;
}

async function main() {
  const args = process.argv.slice(2);
  let targetFile = '';
  let cliWechatTitle = '';
  let forceNewspic = false;
  let dryRun = false;
  let updateMediaId = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--wechat-title' && i + 1 < args.length) {
      cliWechatTitle = args[++i];
    } else if (args[i] === '--update-media-id' && i + 1 < args.length) {
      updateMediaId = args[++i];
    } else if (args[i] === '--newspic') {
      forceNewspic = true;
    } else if (args[i] === '--dry-run') {
      dryRun = true;
    } else if (!targetFile) {
      targetFile = args[i];
    }
  }
  if (!targetFile) {
    console.error('Usage: node scripts/publish-wechat.mjs <path-to-markdown> [--wechat-title <title>] [--dry-run]');
    console.error('       node scripts/publish-wechat.mjs --newspic <manifest.json|newspic.md> [--wechat-title <title>]');
    process.exit(1);
  }

  const filePath = path.isAbsolute(targetFile) ? targetFile : path.join(process.cwd(), targetFile);
  if (!fs.existsSync(filePath)) {
    console.error(`File not found: ${filePath}`);
    process.exit(1);
  }

  console.log(`=== OneCoder WeChat Publisher ===`);
  console.log(`Reading input: ${targetFile}`);

  // Native WeChat Picture Message (小绿书 / newspic) mode via JSON manifest
  if (forceNewspic && filePath.toLowerCase().endsWith('.json')) {
    const manifest = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const token = await getAccessToken();
    await publishNewspicDraft({
      token,
      title: cliWechatTitle || manifest.wechat_title || manifest.title,
      content: manifest.content || manifest.caption || '',
      images: manifest.images || [],
      baseDir: path.dirname(filePath),
      coverInfo: manifest.cover_info || null,
      needOpenComment: manifest.need_open_comment ?? 1,
      onlyFansCanComment: manifest.only_fans_can_comment ?? 0,
    });
    return;
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const { data, content } = safeMatter(raw);

  // Native WeChat Picture Message (小绿书 / newspic) mode via Markdown frontmatter
  if (forceNewspic || String(data.article_type || '').toLowerCase() === 'newspic') {
    const token = await getAccessToken();
    await publishNewspicDraft({
      token,
      title: cliWechatTitle || data.wechat_title || data.title,
      content,
      images: data.images || [],
      baseDir: path.dirname(filePath),
      coverInfo: data.cover_info || null,
      needOpenComment: data.need_open_comment ?? 1,
      onlyFansCanComment: data.only_fans_can_comment ?? 0,
    });
    return;
  }

  const filename = path.basename(filePath);
  const dateMatch = filename.match(/^(\d{4}-\d{2}-\d{2})-(.+)\.md$/);
  const slug = data.slug || (dateMatch ? dateMatch[2] : filename.replace(/\.md$/, ''));

  const blogPermalink = `${SITE_URL}/${slug}/`;
  const postUrl = data.source_url || blogPermalink;

  if (dryRun) {
    const wechatHtml = await formatMarkdownForWechat(content, null, {
      title: data.title || slug,
      author: data.author || 'OneCoder',
      categories: data.categories || [],
      tags: data.tags || [],
      slug,
      qrcodeUrl: '/images/wechat_qrcode.jpg',
      sourceUrl: data.source_url || '',
      sourceLabel: data.source_label || '',
      promoLinks: data.promo_links || [],
      disableQrCards: Boolean(data.disable_qr_cards),
      blogPermalink,
      postUrl,
      dryRun: true,
    });
    const outPreview = `/home/ubuntu/.hermes/cache/scratch/wechat_dryrun_${slug}.html`;
    fs.writeFileSync(outPreview, wechatHtml, 'utf8');
    console.log(`[DRY-RUN] Generated WeChat HTML (${wechatHtml.length} chars) -> ${outPreview}`);
    return;
  }

  const token = await getAccessToken();

  // 1. Resolve Cover Image (Exam Solution vs Practice vs Dedicated)
  let thumbMediaId = null;
  const title = data.title || '';
  const rawTags = data.tags || [];
  const tagsStr = Array.isArray(rawTags) ? rawTags.join(' ') : String(rawTags);

  const isKnowledge = title.includes('考点精讲') || title.includes('考点讲解') || tagsStr.includes('考点精讲') || tagsStr.includes('考点讲解') || slug.includes('-knowledge-');
  const isNOIP = !isKnowledge && (title.includes('NOIP') || tagsStr.includes('NOIP'));
  const isCSPExam = !isKnowledge && !isNOIP && (title.includes('【CSP真题】') || title.includes('【CSP-J真题】') || title.includes('【CSP-S真题】') || ((title.includes('CSP') || slug.startsWith('csp-')) && title.includes('真题')));
  const isGESPExam = !isKnowledge && !isNOIP && !isCSPExam && (title.includes('【GESP真题】') || (!title.includes('【GESP/CSP练习】') && (tagsStr.includes('真题') || title.includes('真题'))));

  const knowledgeCover = path.join(SITE_DIR, 'public', 'images', 'gesp_csp_knowledge_default_cover.png');
  const noipExamCover = path.join(SITE_DIR, 'public', 'images', 'noip_exam_default_cover.png');
  const cspExamCover = path.join(SITE_DIR, 'public', 'images', 'csp_exam_default_cover.png');
  const examCover = path.join(SITE_DIR, 'public', 'images', 'gesp_exam_default_cover.png');
  const fixedUniversalCover = path.join(SITE_DIR, 'public', 'images', 'gesp_csp_default_cover.png');
  const dedicatedCover = path.join(SITE_DIR, 'public', 'images', 'covers', `${slug}.png`);
  const explicitCover = data.cover
    ? (path.isAbsolute(data.cover) ? data.cover : path.join(SITE_DIR, 'public', 'images', data.cover))
    : null;

  const baseCandidates = isKnowledge ? [
    knowledgeCover,
    fixedUniversalCover,
    examCover,
    dedicatedCover,
  ] : (isNOIP ? [
    noipExamCover,
    cspExamCover,
    examCover,
    fixedUniversalCover,
    dedicatedCover,
  ] : (isCSPExam ? [
    cspExamCover,
    examCover,
    fixedUniversalCover,
    dedicatedCover,
  ] : (isGESPExam ? [
    examCover,
    fixedUniversalCover,
    cspExamCover,
    dedicatedCover,
  ] : [
    fixedUniversalCover,
    examCover,
    cspExamCover,
    dedicatedCover,
  ])));
  const coverCandidates = explicitCover ? [explicitCover, ...baseCandidates] : baseCandidates;

  for (const candidate of coverCandidates) {
    if (fs.existsSync(candidate)) {
      try {
        const coverRes = await uploadPermanentImage(token, candidate);
        thumbMediaId = coverRes.mediaId;
        break;
      } catch (e) {
        console.warn(`Failed to upload cover ${candidate}:`, e.message);
      }
    }
  }

  if (!thumbMediaId) {
    throw new Error('Could not upload any cover image for WeChat article.');
  }

  // 2. Upload QR Code
  let qrcodeUrl = '';
  const qrcodeLocal = path.join(SITE_DIR, 'public', 'images', 'wechat_qrcode.jpg');
  if (fs.existsSync(qrcodeLocal)) {
    try {
      qrcodeUrl = await resolveAndUploadImage(token, qrcodeLocal);
    } catch (e) {
      console.warn('QR code upload failed:', e.message);
    }
  }

  // 3. Format Markdown into WeChat Rich HTML
  console.log(`[WeChat] Converting Markdown & LaTeX to MathJax SVG Rich Text...`);
  const wechatHtml = await formatMarkdownForWechat(content, token, {
    title: data.title || slug,
    author: data.author || 'OneCoder',
    categories: data.categories || [],
    tags: data.tags || [],
    slug,
    qrcodeUrl,
    sourceUrl: data.source_url || '',
    sourceLabel: data.source_label || '',
    promoLinks: data.promo_links || [],
    disableQrCards: Boolean(data.disable_qr_cards),
    blogPermalink,
    postUrl,
    dryRun: false,
  });

  // 4. Create Draft via WeChat Official API
  console.log(`[WeChat] Submitting article to WeChat Drafts...`);

  const wechatTitle = fitWechatTitle(cliWechatTitle || data.wechat_title || data.title || slug, 128);
  const articleObj = {
    title: wechatTitle,
    author: data.author || 'OneCoder',
    digest: data.excerpt || (wechatTitle ? `${wechatTitle} - C++ 完整题解与考点剖析` : ''),
    content: wechatHtml,
    content_source_url: postUrl,
    thumb_media_id: thumbMediaId,
    need_open_comment: 1,
    only_fans_can_comment: 0,
  };

  await createOrUpdateDraftWithVerify(token, { updateMediaId, articleObj, wechatTitle, postUrl });
}

async function verifyAndWarmDraft(token, mediaId, expectedImgCount) {
  console.log(`[WeChat Verify & Warm] Reading back draft ${mediaId.slice(0, 16)}... via draft/get...`);
  const getRes = await requestWechatApi(`/cgi-bin/draft/get?access_token=${token}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ media_id: mediaId }),
  });
  const newsItem = getRes && Array.isArray(getRes.news_item) ? getRes.news_item[0] : null;
  if (!newsItem) {
    throw new Error(`[WeChat Verify & Warm] draft/get returned empty news_item: ${JSON.stringify(getRes)}`);
  }

  const storedHtml = newsItem.content || '';
  const thumbUrl = (newsItem.thumb_url || '').replace(/^http:\/\//i, 'https://');
  const previewUrl = (newsItem.url || '').replace(/^http:\/\//i, 'https://');

  const imgTags = storedHtml.match(/<img\b[^>]*>/gi) || [];
  const imgUrls = [];
  for (const tag of imgTags) {
    const m = tag.match(/\b(?:data-src|src)=["']([^"']+)["']/i);
    if (m && m[1]) imgUrls.push(m[1].replace(/^http:\/\//i, 'https://'));
  }

  const issues = [];
  if (!thumbUrl) issues.push('missing thumb_url');
  if (imgTags.length < expectedImgCount) {
    issues.push(`image count dropped by WeChat (${imgTags.length} stored < ${expectedImgCount} submitted)`);
  }
  const nonWechatImgs = imgUrls.filter((u) => !u.includes('mmbiz.qpic.cn') && !u.includes('mmbiz.qlogo.cn'));
  if (nonWechatImgs.length > 0) {
    issues.push(`non-WeChat image URLs remaining: ${nonWechatImgs.join(', ')}`);
  }
  if (storedHtml.includes('<p><p')) issues.push('nested <p><p detected');
  if (storedHtml.includes('style=""')) issues.push('WeChat stripped inline style to empty style=""');

  // Pre-warm every stored /640?from=appmsg URL, its /0 original, and thumb_url so 订阅号助手 App
  // never hits cold CDN transcoding on first open.
  const urlsToWarm = [];
  if (thumbUrl) urlsToWarm.push({ label: 'thumb', url: thumbUrl });
  imgUrls.forEach((u, idx) => {
    urlsToWarm.push({ label: `img[${idx}]/stored`, url: u });
    const orig = u.replace(/\/640(\?|$)/, '/0$1');
    if (orig !== u) urlsToWarm.push({ label: `img[${idx}]/orig`, url: orig });
  });

  const failedImgs = [];
  let warmedOk = 0;
  for (const item of urlsToWarm) {
    const res = await fetchAndVerifyWechatImageUrl(item.url, 3);
    if (res.ok) {
      warmedOk++;
    } else {
      failedImgs.push(`${item.label}: ${res.reason}`);
    }
  }

  // Also trigger one lightweight GET against the official draft preview page to prime WeChat's preview layer
  if (previewUrl) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      await fetch(previewUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
        },
        signal: controller.signal,
      });
      clearTimeout(timer);
    } catch {}
  }

  if (failedImgs.length > 0) {
    issues.push(`CDN image fetch failed (${failedImgs.join('; ')})`);
  }

  if (issues.length > 0) {
    throw new Error(`[WeChat Verify & Warm] Draft verification FAILED for ${mediaId}: ${issues.join(' | ')}`);
  }

  console.log(
    `[WeChat Verify & Warm] ✅ Verified & CDN pre-warmed: ${imgTags.length}/${expectedImgCount} body imgs + thumb_url (${warmedOk}/${urlsToWarm.length} CDN URLs HTTP 200 valid image bytes).`
  );
}

async function createOrUpdateDraftWithVerify(token, { updateMediaId, articleObj, wechatTitle, postUrl }) {
  const expectedImgCount = (articleObj.content.match(/<img\b[^>]*>/gi) || []).length;

  if (updateMediaId) {
    const endpoint = `/cgi-bin/draft/update?access_token=${token}`;
    const updRes = await requestWechatApi(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ media_id: updateMediaId, index: 0, articles: articleObj }),
    });
    if (updRes.errcode && updRes.errcode !== 0) {
      throw new Error(`Failed to update WeChat draft: ${JSON.stringify(updRes)}`);
    }
    await verifyAndWarmDraft(token, updateMediaId, expectedImgCount);
    console.log(`====================================================`);
    console.log(`🎉 成功原地更新微信公众号草稿（已完成回读校验 + CDN 预热）！`);
    console.log(`Article Title: ${wechatTitle}`);
    console.log(`WeChat Media ID: ${updateMediaId}`);
    console.log(`Blog Permalink: ${postUrl}`);
    console.log(`====================================================`);
    return updateMediaId;
  }

  const draftPayload = { articles: [articleObj] };
  const endpoint = `/cgi-bin/draft/add?access_token=${token}`;
  const draftRes = await requestWechatApi(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(draftPayload),
  });

  if (!draftRes.media_id) {
    throw new Error(`Failed to create WeChat draft: ${JSON.stringify(draftRes)}`);
  }

  await verifyAndWarmDraft(token, draftRes.media_id, expectedImgCount);

  console.log(`====================================================`);
  console.log(`🎉 成功推送到微信公众号草稿箱（已完成回读校验 + CDN 预热）！`);
  console.log(`Article Title: ${wechatTitle}`);
  console.log(`WeChat Media ID: ${draftRes.media_id}`);
  console.log(`Blog Permalink: ${postUrl}`);
  console.log(`请在手机“订阅号助手” App 或微信公众平台草稿箱中查看并群发！`);
  console.log(`====================================================`);
  return draftRes.media_id;
}

main().catch((err) => {
  console.error(`❌ [WeChat Publish Error]:`, err);
  process.exit(1);
});
