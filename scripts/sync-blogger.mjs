// Sinkron feed Blogger -> data/*.json + halaman artikel lengkap (a/... dan p/...) + sitemap.xml
// Dijalankan oleh GitHub Actions (Node 20+, tanpa dependensi).

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';

/* ---------------------------------------------------------------------------
   KONFIGURASI SITUS (sumber kebenaran tunggal untuk domain)
   Isi site.config.json. Untuk pindah domain, ubah HANYA file itu.
   Env SITE_URL (opsional) untuk override sementara, mis. saat uji coba.
   --------------------------------------------------------------------------- */
const CONFIG_FILE = 'site.config.json';

async function loadSiteConfig() {
  let fileCfg = {};
  try {
    fileCfg = JSON.parse(await readFile(CONFIG_FILE, 'utf8'));
  } catch {
    console.warn(`${CONFIG_FILE} tidak terbaca, pakai default/env.`);
  }
  const siteUrl = (process.env.SITE_URL || fileCfg.siteUrl || '').trim().replace(/\/?$/, '/');
  if (!/^https:\/\//.test(siteUrl)) {
    console.error(`Domain situs belum diisi. Set siteUrl di ${CONFIG_FILE} (mis. https://domain.sch.id/) atau env SITE_URL.`);
    process.exit(1);
  }
  return {
    siteUrl,
    siteName: fileCfg.siteName || 'MAN 2 Grobogan',
    defaultImage: process.env.DEFAULT_IMAGE || fileCfg.defaultImage || 'assets/logo.webp'
  };
}

const cfg = await loadSiteConfig();
const SITE_URL = cfg.siteUrl;
// Path relatif diubah ke URL absolut memakai domain dari site.config.json,
// supaya og:image / favicon / JSON-LD tetap benar setelah pindah domain.
const DEFAULT_IMAGE = /^https?:\/\//.test(cfg.defaultImage)
  ? cfg.defaultImage
  : new URL(cfg.defaultImage, SITE_URL).href;
const SITE_NAME = cfg.siteName;

const BLOGS = {
  berita: 'beritamandaga.blogspot.com',
  mading: 'madingmandaga.blogspot.com',
  foto: 'fotomandaga.blogspot.com',
  video: 'videomandaga.blogspot.com'
};
const INFO_HOST = 'infomandaga.blogspot.com';
const POST_LIMIT = 300;

/* Tag bersama: font + design system. Halaman dalam WAJIB memuat Poppins;
   tanpa ini browser jatuh ke sans-serif default dan tampilan berbeda dari beranda. */
const FONT_LINKS = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,300..900&family=Poppins:wght@300;400;500;600;700;800&display=swap" rel="stylesheet">`;
/* Design system dimuat dengan path RELATIF terhadap kedalaman halaman.
   Alasannya:
   - halaman dalam berada di /p/<slug>/ (2 level) dan /a/<kunci>/<id>/ (3 level);
   - URL absolut menggagalkan pratinjau lokal & domain uji,
   - path relatif tetap benar walau domain berubah.
   Fungsi ini menghasilkan "../../assets/theme.css" dsb. sesuai kedalaman. */
/* Tulis ulang src gambar lokal (assets/...) agar valid di kedalaman halaman.
   Di beranda & rute hash -> 'assets/...'; di p/<slug>/ (2 level) -> '../../assets/...'. */
function fixAssetSrc(html, depth) {
  const pre = depth ? '../'.repeat(depth) : '';
  return String(html || '').replace(
    /\b(src|href)="assets\//g,
    (_, attr) => `${attr}="${pre}assets/`
  );
}

function jsHref(relPath) {
  const depth = String(relPath || '').split('/').filter(Boolean).length;
  return depth ? '../'.repeat(depth) + 'assets/share.js' : 'assets/share.js';
}

function themeHref(relPath) {
  const depth = String(relPath || '').split('/').filter(Boolean).length;
  return depth ? '../'.repeat(depth) + 'assets/theme.css' : 'assets/theme.css';
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function textOf(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/* Thumbnail Blogger dalam dua format:
   - path style : .../s72-c/NAMA.jpg  -> ganti segmen /s72-c/ jadi /w640/
   - query style: .../IMGID=s72-c    -> ganti =s72-c jadi =w640
   Yang tidak tergantikan berakhir sebagai og:image berukuran 72px, sehingga
   WhatsApp/Telegram tidak menampilkan foto artikel (butuh >=300px). */
function upgradeBloggerImage(url) {
  let u = String(url || '');
  if (!u) return u;
  // query style: =s72-c, =s220-c, =s72, =w120-h120-c, dll
  u = u.replace(/=[sw]\d+(-h\d+)?(-c)?(\?|$)/, (m, _h, _c, end) => '=w640' + end);
  // path style: /s72-c/ -> /w640/
  u = u.replace(/\/s\d+(-h\d+)?(-c)?\//, '/w640/');
  return u;
}

function thumbOf(e, html) {
  if (e['media$thumbnail']) return upgradeBloggerImage(e['media$thumbnail'].url);
  const m = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  if (m) return upgradeBloggerImage(m[1]);
  const y = html.match(/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,})/);
  if (y) return `https://img.youtube.com/vi/${y[1]}/hqdefault.jpg`;
  return DEFAULT_IMAGE;
}

function norm(e) {
  const html = (e.content && e.content.$t) || (e.summary && e.summary.$t) || '';
  const pid = ((e.id && e.id.$t) || '').match(/post-(\d+)/);
  const link = (e.link || []).find((l) => l.rel === 'alternate');
  const text = textOf(html);
  return {
    id: pid ? pid[1] : '',
    title: e.title.$t,
    published: e.published ? e.published.$t : '',
    url: link ? link.href : '',
    html,
    // Label Blogger (term = nama label). Dipakai untuk memilih headline.
    labels: (e.category || []).map((c) => c.term || ''),
    thumb: thumbOf(e, html).replace(
      // Blog lama memakai logo dari i.ibb.co.com; ganti dengan aset lokal.
      'https://i.ibb.co.com/KcywhB2N/logo.png',
      DEFAULT_IMAGE
    ),
    excerpt: text.length > 140 ? text.slice(0, 140).trim() + '…' : text,
    description: text.length > 200 ? text.slice(0, 200).trim() + '…' : text
  };
}

async function fetchAll(host, limit) {
  const out = [];
  const step = 100;
  for (let start = 1; out.length < limit; start += step) {
    const url = `https://${host}/feeds/posts/default?alt=json&max-results=${step}&start-index=${start}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${host}: HTTP ${res.status}`);
    const data = await res.json();
    const entries = (data.feed && data.feed.entry) || [];
    entries.forEach((e) => out.push(norm(e)));
    if (entries.length < step) break;
  }
  return out.slice(0, limit);
}

function fmtDate(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' });
  } catch {
    return iso;
  }
}

function cleanBody(html) {
  return String(html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
}

const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self'; frame-src https://www.youtube.com https://www.youtube-nocookie.com https://drive.google.com https://docs.google.com https://www.google.com https://player.vimeo.com https://www.blogger.com; object-src 'none'; base-uri 'self'; form-action 'none'";

/* Skema JSON-LD.
   Halaman profil (p/…) BUKAN artikel berita — memakai NewsArticle di sana
   memberi sinyal yang salah ke mesin pencari. Samakan dengan tipe yang sebenarnya. */
function jsonLd({ title, description, image, pageUrl, date, type = 'NewsArticle', breadcrumb }) {
  const base = {
    '@context': 'https://schema.org',
    '@type': type,
    headline: title,
    name: title,
    description: description || SITE_NAME,
    image: [image],
    mainEntityOfPage: { '@type': 'WebPage', '@id': pageUrl },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: SITE_URL },
    isPartOf: { '@type': 'WebSite', name: SITE_NAME, url: SITE_URL }
  };
  if (type === 'NewsArticle' || type === 'BlogPosting') {
    base.datePublished = date;
    base.dateModified = date;
    base.author = { '@type': 'Organization', name: SITE_NAME, url: SITE_URL };
  }
  if (breadcrumb && breadcrumb.length) {
    base.breadcrumb = {
      '@type': 'BreadcrumbList',
      itemListElement: breadcrumb.map((b, i) => ({
        '@type': 'ListItem',
        position: i + 1,
        name: b.name,
        item: b.url
      }))
    };
  }
  return JSON.stringify(base).replace(/</g, '\\u003c');
}

/* ---------------------------------------------------------------------------
   BAGIKAN (parity dengan share bar SPA di index.html)
   Ikon SVG inline (tanpa CDN) supaya CSP 'self' tetap aman.
   URL yang dibagikan diambil dari <link rel="canonical"> oleh assets/share.js.
   --------------------------------------------------------------------------- */
const ICON = {
  wa: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>',
  fb: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/></svg>',
  tg: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z"/></svg>',
  ig: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077"/></svg>',
  tt: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/></svg>',
  link: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>',
  more: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6 10c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm12 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm-6 0c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/></svg>',
  caret: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6 1.41-1.41z"/></svg>'
};

function shareBar() {
  return `<div class="share-bar" id="share-bar">
      <div class="share-wrap" id="share-wrap">
        <button type="button" class="share-toggle" id="share-toggle" aria-haspopup="true" aria-expanded="false" aria-controls="share-menu">
          <span class="share-ico" aria-hidden="true">${ICON.share}</span> Bagikan <span class="share-caret" aria-hidden="true">${ICON.caret}</span>
        </button>
        <div class="share-menu" id="share-menu">
          <a id="sh-wa" class="share-item" target="_blank" rel="noopener"><span class="si-ico sh-wa">${ICON.wa}</span>WhatsApp</a>
          <a id="sh-fb" class="share-item" target="_blank" rel="noopener"><span class="si-ico sh-fb">${ICON.fb}</span>Facebook</a>
          <a id="sh-x" class="share-item" target="_blank" rel="noopener"><span class="si-ico sh-x">${ICON.x}</span>X (Twitter)</a>
          <a id="sh-tg" class="share-item" target="_blank" rel="noopener"><span class="si-ico sh-tg">${ICON.tg}</span>Telegram</a>
          <button type="button" id="sh-ig" class="share-item"><span class="si-ico sh-ig">${ICON.ig}</span>Instagram</button>
          <button type="button" id="sh-tt" class="share-item"><span class="si-ico sh-tt">${ICON.tt}</span>TikTok</button>
          <div class="share-sep"></div>
          <button type="button" id="sh-copy" class="share-item"><span class="si-ico sh-copy">${ICON.link}</span>Salin link</button>
          <button type="button" id="sh-native" class="share-item" hidden><span class="si-ico sh-native">${ICON.more}</span>Lainnya...</button>
        </div>
      </div>
    </div>`;
}

function articlePage({ title, description, image, pageUrl, date, body, type = 'NewsArticle', breadcrumb, showDate = true, assetPath, depth = 0, withShare = null, shareJsPath = '' }) {
  const t = esc(title);
  const d = esc(description || SITE_NAME);
  const dt = fmtDate(date);
  const img = esc(image);
  const url = esc(pageUrl);
  const ld = jsonLd({ title, description, image, pageUrl, date, type, breadcrumb });
  /* Tombol "Bagikan" hanya untuk halaman berita (a/…). Halaman profil (p/…)
     bukaneated berita -> tanpa share. */
  const showShare = withShare === null ? (type === 'NewsArticle' || type === 'BlogPosting') : withShare;
  const shareMarkup = showShare ? shareBar() : '';
  const shareScript = showShare ? `<script src="${shareJsPath || jsHref('x/'.repeat(depth + 1))}" defer></script>` : '';
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${t} - ${SITE_NAME}</title>
<meta name="description" content="${d}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:image" content="${esc(img)}">
<meta property="og:url" content="${esc(url)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${t}">
<meta name="twitter:description" content="${d}">
<meta name="twitter:image" content="${esc(img)}">
<script type="application/ld+json">${ld}</script>
<link rel="icon" href="${DEFAULT_IMAGE}" type="image/webp">
${FONT_LINKS}
<link rel="stylesheet" href="${assetPath || themeHref('')}">
<style>
  /* Penyesuaian khusus halaman artikel (selebihnya ada di assets/theme.css) */
  @media (max-width:600px){ .page-card { padding:22px 18px; } .page-title { font-size:1.25rem; } }
</style>
</head>
<body>
<a class="skip-link" href="#main">Lewati ke konten utama</a>
<div class="page-shell">
  <main class="page-main" id="main">
    <a href="${SITE_URL}" class="page-back">&larr; Kembali ke beranda</a>
    ${breadcrumb && breadcrumb.length ? `<nav class="breadcrumb" aria-label="Remah roti"><ol>${breadcrumb.map((b, i) => (i === breadcrumb.length - 1
      ? `<li aria-current="page">${esc(b.name)}</li>`
      : `<li><a href="${esc(b.url)}">${esc(b.name)}</a></li>`)).join('')}</ol></nav>` : ''}
    <article class="page-card">
      ${showDate && dt ? `<span class="page-date">${esc(dt)}</span>` : ''}
      <h1 class="page-title">${t}</h1>
      <div class="prose">${fixAssetSrc(cleanBody(body || ''), depth)}</div>
      ${shareMarkup}
    </article>
    <p class="page-foot">&copy; ${new Date().getFullYear()} MAN 2 Grobogan. <a href="${SITE_URL}">Kunjungi situs utama</a></p>
  </main>
</div>
${shareMarkup ? '<div class="share-toast" id="share-toast" role="status" aria-live="polite"></div>' : ''}
${shareScript}
</body>
</html>
`;
}

function listPage({ title, description, image, pageUrl, items, assetPath }) {
  const t = esc(title);
  const d = esc(description || SITE_NAME);
  const rows = items.map((it) => {
    const u = esc(it.url);
    const dt = fmtDate(it.date);
    return `    <li class="item"><a href="${u}"><span class="date">${esc(dt)}</span><span class="t">${esc(it.title)}</span></a></li>`;
  }).join('\n');
  const ld = jsonLd({ title, description, image, pageUrl, type: 'CollectionPage', date: '' });
  return `<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>${t} - ${SITE_NAME}</title>
<meta name="description" content="${d}">
<link rel="canonical" href="${esc(pageUrl)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${t}">
<meta property="og:description" content="${d}">
<meta property="og:image" content="${esc(image)}">
<meta property="og:url" content="${esc(pageUrl)}">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">${ld}</script>
<link rel="icon" href="${DEFAULT_IMAGE}" type="image/webp">
${FONT_LINKS}
<link rel="stylesheet" href="${assetPath || themeHref('')}">
<style>
  @media (max-width:600px){ .page-card { padding:24px 18px; } }
</style>
</head>
<body>
<a class="skip-link" href="#main">Lewati ke konten utama</a>
<div class="page-shell">
  <main class="page-main" id="main">
    <a href="${SITE_URL}" class="page-back">&larr; Kembali ke beranda</a>
    <div class="page-card">
      <h1 class="page-title">${t}</h1>
      <ul class="page-list">
${rows}
      </ul>
    </div>
    <p class="page-foot">&copy; ${new Date().getFullYear()} MAN 2 Grobogan. <a href="${SITE_URL}">Kunjungi situs utama</a></p>
  </main>
</div>
</body>
</html>
`;
}

async function writePage(rel, html) {
  await mkdir(rel, { recursive: true });
  await writeFile(`${rel}/index.html`, html);
}

/* Ambil isi halaman dari folder content/ (sumber kebenaran lokal).
   Dipakai untuk halaman yang postingnya di Blogger sengaja dikosongkan. */
async function localContent(slug) {
  try {
    const html = await readFile(`content/${slug}.html`, 'utf8');
    return html.trim() ? html : null;
  } catch {
    return null;
  }
}

/* ---------- Meta deskripsi per halaman profil ---------- */
const PAGE_DESC = {
  'sejarah-madrasah': 'Sejarah berdirinya MAN 2 Grobogan, Madrasah Aliyah Negeri di Gubug, Grobogan: perjalanan, tokoh, dan perkembangannya hingga kini.',
  'visi-misi-dan-tujuan': 'Visi dan misi MAN 2 Grobogan: arah pendidikan dan operasional berbasis nilai keislaman untuk membentuk insan yang unggul, mandiri, dan profetis.',
  'sambutan-kepala-madrasah': 'Sambutan Kepala Madrasah MAN 2 Grobogan: visi, arah pendidikan, dan harapan bagi peserta didik serta warga madrasah.',
  'struktur-organisasi': 'Struktur organisasi dan kepemimpinan MAN 2 Grobogan lengkap: kepala madrasah, komite sekolah, serta pembagian tugas.',
  'guru-dan-tenaga-kependidikan': 'Daftar guru dan tenaga kependidikan MAN 2 Grobogan: lengkap dengan jabatan, mata pelajaran yang diampu, dan kontak resmi madrasah.',
  'sarana-dan-prasarana': 'Sarana dan prasarana MAN 2 Grobogan: ruang kelas, laboratorium, masjid sekolah, perpustakaan, dan fasilitas pendukung kegiatan belajar.',
  'identitas-madrasah': 'Identitas resmi MAN 2 Grobogan: NPSN, kode POSIX, alamat, telepon, email, jam operasional, dan data resmi madrasah.',
  'kurikulum': 'Kurikulum MAN 2 Grobogan: struktur rompel, mata pelajaran, pembelajaran mikro, serta pendekatan yang dipakai di kelas.',
  'kalender-akademik': 'Kalender akademik MAN 2 Grobogan tahun pelajaran berjalan: semester, hari efektif, libur, dan agenda penting.',
  'program-pembelajaran': 'Program pembelajaran MAN 2 Grobogan: pembelajaran terdiferensiasi, penguatan karakter, dan pembelajaran berbasis proyek.',
  'dokumen-akademik': 'Dokumen akademik MAN 2 Grobogan: daftar dokumen kurikulum, perangkat pembelajaran, administrasi sekolah, dan panduan layanan.',
  'asesmen-dan-evaluasi': 'Asesmen dan evaluasi di MAN 2 Grobogan: format asesmen sumatif, ASAS berbasis gawai, serta pedoman penilaian.',
  'unduhan-akademik': 'Unduhan dokumen akademik MAN 2 Grobogan: berkas RPP, soal, jadwal, dan formulir yang dapat diunduh langsung.',
  'osim': 'OSIM MAN 2 Grobogan: struktur organisasi siswa, program kegiatan, agenda, dan cara bergabung ke kepengurusan.',
  'ekstrakurikuler': 'Ekstrakurikuler MAN 2 Grobogan: pilihan kegiatan minat dan bakat siswa, mulai pramuka, bulu tangkis, hingga olahraga dan seni.',
  'tata-tertib-siswa': 'Tata tertib siswa MAN 2 Grobogan: aturan kedisiplinan, seragam, kehadiran, dan konsekuensi bagi peserta didik.',
  'bkkonseling': 'Bimbingan dan konseling MAN 2 Grobogan: layanan BK, layanan homeroom, layanan konseling pribadi, dan rujukan kasus.',
  'prestasi-siswa': 'Prestasi siswa MAN 2 Grobogan: penghargaan akademik dan nonakademik, juara tingkat kabupaten, provinsi, hingga nasional.',
  'alumni': 'Alumni MAN 2 Grobogan: jejak angkatan, testimoni, dan program jejaring untuk menjaga kelanjutan alumni.',
  'pengumuman': 'Lowongan guru MAN 2 Grobogan 2026: formasi Sosiologi, Seni Budaya, dan Informatika. Pendaftaran 30 November - 12 Desember 2026, seleksi 14 Desember 2026.',
  'agenda': 'Agenda kegiatan MAN 2 Grobogan: jadwal acara, seminar, kegiatan madrasah, dan acara warga sekolah.',
  'prestasi': 'Prestasi MAN 2 Grobogan: rangkuman penghargaan madrasah dalam berbagai bidang, akademik dan nonakademik.',
  'arsip': 'Arsip publikasi MAN 2 Grobogan: kumpulan dokumen, laporan, dan publikasi madrasah yang dapat diunduh.'
};
/* Ringkasan isi + nama situs, untuk halaman tanpa deskripsi manual. */
function buildPageDesc(title, body) {
  const text = textOf(String(body || '').replace(/<[^>]+>/g, ' '));
  const core = text.length > 150 ? text.slice(0, 150).trim() + '…' : text.trim();
  const base = `${title} — MAN 2 Grobogan.`;
  return core ? `${core} ${base}` : base;
}

const sitemapUrls = [];
function addSitemap(url) { sitemapUrls.push(url); }

const BLOG_META = {
  berita: { title: 'Berita MAN 2 Grobogan', desc: 'Kabar terbaru, kegiatan, dan prestasi MAN 2 Grobogan.' },
  mading: { title: 'Mading MAN 2 Grobogan', desc: 'Karya dan informasi dari mading madrasah MAN 2 Grobogan.' },
  foto: { title: 'Galeri Foto MAN 2 Grobogan', desc: 'Dokumentasi foto kegiatan MAN 2 Grobogan.' },
  video: { title: 'Galeri Video MAN 2 Grobogan', desc: 'Dokumentasi video kegiatan MAN 2 Grobogan.' }
};

async function main() {
  await rm('data', { recursive: true, force: true });
  await rm('a', { recursive: true, force: true });
  await rm('p', { recursive: true, force: true });
  await mkdir('data', { recursive: true });
  await mkdir('a', { recursive: true });
  await mkdir('p', { recursive: true });

  addSitemap(SITE_URL);

  /* Kandidat hero beranda: postingan berlabel "Headline" (case-insensitive).
     Dikumpulkan dari SEMUA blog, lalu diambil yang paling baru. Lihat Opsi B
     di catatan: label "Headline" di infomandaga pun bisa jadi hero global. */
  const heroCandidates = [];

  for (const [key, host] of Object.entries(BLOGS)) {
    const posts = await fetchAll(host, POST_LIMIT);
    const index = posts.map(({ id, title, published, thumb, excerpt }) => ({ id, title, published, thumb, excerpt }));
    await writeFile(`data/${key}.json`, JSON.stringify(index));
    // Artikel berlabel "Headline" dari blog berita/mading/foto/video jadi kandidat hero.
    {
      const byDate = posts.slice().sort((a, b) => new Date(b.published) - new Date(a.published));
      const pick = byDate.find((p) => (p.labels || []).some((l) => l.toLowerCase() === 'headline'));
      if (pick) {
        heroCandidates.push({
          id: pick.id,
          title: pick.title,
          published: pick.published,
          thumb: pick.thumb,
          excerpt: pick.excerpt,
          url: pick.id ? `${SITE_URL}a/${key}/${pick.id}/` : pick.url
        });
      }
    }
    await mkdir(`data/${key}`, { recursive: true });
    for (const p of posts) {
      if (!p.id) continue;
      await writeFile(`data/${key}/${p.id}.json`, JSON.stringify({ title: p.title, published: p.published, html: p.html }));
      const pageUrl = `${SITE_URL}a/${key}/${p.id}/`;
      await writePage(`a/${key}/${p.id}`, articlePage({
        title: p.title,
        description: p.description,
        image: p.thumb,
        pageUrl,
        date: p.published,
        body: p.html,
        assetPath: themeHref(`a/${key}/${p.id}`),
        shareJsPath: jsHref(`a/${key}/${p.id}`),
        depth: 2
      }));
      addSitemap(pageUrl);
    }
    const meta = BLOG_META[key] || { title: key, desc: '' };
    const listUrl = `${SITE_URL}a/${key}/`;
    await writePage(`a/${key}`, listPage({
      title: meta.title,
      description: meta.desc,
      image: DEFAULT_IMAGE,
      pageUrl: listUrl,
      items: posts.map((p) => ({ title: p.title, date: p.published, url: `${SITE_URL}a/${key}/${p.id}/` })),
      assetPath: themeHref(`a/${key}`)
    }));
    addSitemap(listUrl);
    console.log(`${key}: ${posts.length} postingan`);
  }

  /* Breadcrumb: tentukan induk halaman sesuai lokasi di menu, bukan asumsi
     semua halaman p/ berada di bawah "Profil Madrasah". */
  const MENU_PARENT = {
    profil: ['sejarah-madrasah', 'visi-misi-dan-tujuan', 'sambutan-kepala-madrasah',
             'struktur-organisasi', 'guru-dan-tenaga-kependidikan', 'sarana-dan-prasarana',
             'identitas-madrasah'],
    akademik: ['kurikulum', 'kalender-akademik', 'jadwal-pelajaran', 'jadwal-asesmen-summatif',
               'program-pembelajaran', 'dokumen-akademik', 'asesmen-dan-evaluasi', 'unduhan-akademik'],
    kesiswaan: ['osim', 'ekstrakurikuler', 'tata-tertib-siswa', 'bkkonseling', 'prestasi-siswa', 'alumni'],
    publikasi: ['pengumuman', 'agenda', 'prestasi', 'arsip']
  };
  const PARENT_INFO = {
    profil: { label: 'Profil Madrasah', url: `${SITE_URL}p/identitas-madrasah/` },
    akademik: { label: 'Akademik', url: `${SITE_URL}p/kurikulum/` },
    kesiswaan: { label: 'Kesiswaan', url: `${SITE_URL}p/osim/` },
    publikasi: { label: 'Publikasi', url: `${SITE_URL}p/pengumuman/` }
  };
  function parentKey(slug) {
    for (const [k, list] of Object.entries(MENU_PARENT)) {
      if (list.includes(slug)) return k;
    }
    return 'profil';
  }
  function parentLabel(slug) { return PARENT_INFO[parentKey(slug)].label; }
  function parentUrl(slug) { return PARENT_INFO[parentKey(slug)].url; }

  const pages = await fetchAll(INFO_HOST, 500);
  const map = {};
  for (const p of pages) {
    const m = p.url.match(/\/([^\/]+)\.html$/);
    if (!m) continue;
    const slug = m[1];
    // Override judul halaman statis bila perlu agar lebih ringkas/sesuai.
    const titleOverride = {
      'visi-misi-dan-tujuan': 'Visi dan Misi'
    };
    const title = titleOverride[slug] || p.title;
    // Isi lokal (content/<slug>.html) mengalahkan Blogger bila ada.
    const body = await localContent(slug) || p.html;
    map[slug] = { title, published: p.published, url: p.url, html: body };
    const pageUrl = `${SITE_URL}p/${slug}/`;
    // Halaman info berlabel "Headline" (mis. lowongan guru) juga kandidat hero.
    if ((p.labels || []).some((l) => l.toLowerCase() === 'headline')) {
      heroCandidates.push({
        id: slug,
        title,
        published: p.published,
        thumb: p.thumb,
        excerpt: p.excerpt || textOf(String(body || '').replace(/<[^>]+>/g, ' ')).slice(0, 200),
        url: pageUrl
      });
    }
    // Halaman profil BUKAN berita: meta description generik ("MAN 2 Grobogan")
    // untuk 24 halaman sekaligus merusak cuplikan di hasil pencarian.
    // Pakai deskripsi khusus per halaman; fallback = ringkasan isi + nama situs.
    const metaDesc = PAGE_DESC[slug] || buildPageDesc(title, body);
    await writePage(`p/${slug}`, articlePage({
      title,
      description: metaDesc,
      image: p.thumb,
      pageUrl,
      date: p.published,
      body,
      type: 'WebPage',
      showDate: false,
      assetPath: themeHref(`p/${slug}`),
      depth: 2,
      breadcrumb: [
        { name: 'Beranda', url: SITE_URL },
        { name: parentLabel(slug), url: parentUrl(slug) },
        { name: title, url: pageUrl }
      ]
    }));
    addSitemap(pageUrl);
  }
  await writeFile('data/info.json', JSON.stringify(map));
  console.log(`info: ${Object.keys(map).length} halaman`);

  // Pilih hero terbaru dari seluruh kandidat (berita + infomandaga).
  if (heroCandidates.length) {
    const hero = heroCandidates.slice().sort(
      (a, b) => new Date(b.published) - new Date(a.published)
    )[0];
    await writeFile('data/headline.json', JSON.stringify(hero));
    console.log(`headline: ${hero.title} (${hero.url})`);
  }

  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemapUrls.map((u) => `  <url><loc>${esc(u)}</loc></url>`).join('\n')}\n</urlset>\n`;
  await writeFile('sitemap.xml', sitemap);
  console.log(`sitemap: ${sitemapUrls.length} URL`);

  await writeFile('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${SITE_URL}sitemap.xml\n`);

  await applySiteUrlToIndex();
  console.log(`index.html: domain diselaraskan ke ${SITE_URL}`);
}

/* Selaraskan domain di index.html (canonical + siteUrl + og:image) dengan SITE_URL.
   Aset logo memakai path relatif sehingga ikut otomatis saat pindah domain. */
async function applySiteUrlToIndex() {
  const file = 'index.html';
  let html;
  try {
    html = await readFile(file, 'utf8');
  } catch {
    console.warn('index.html tidak ditemukan, dilewati.');
    return;
  }
  const updated = html
    .replace(/<link rel="canonical" href="[^"]*">/, `<link rel="canonical" href="${esc(SITE_URL)}">`)
    .replace(/<meta property="og:image" content="[^"]*">/, `<meta property="og:image" content="${esc(new URL('assets/logo.webp', SITE_URL).href)}">`)
    .replace(/siteUrl:\s*'[^']*'/, `siteUrl: '${SITE_URL}'`);
  if (updated !== html) await writeFile(file, updated);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
