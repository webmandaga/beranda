/* ==========================================================================
   Tombol "Bagikan" untuk halaman statis (a/… , p/…)
   Diindeks: memuat assets/theme.css.
   Goal: parity dengan share bar SPA di index.html (WhatsApp, Facebook, X,
   Telegram, Instagram, TikTok, Salin link, Lainnya/Web Share API).
   URL yang dibagikan = <link rel="canonical"> (URL absolut artikel statis),
   BUKAN URL hash SPA.
   ========================================================================== */
(function () {
  'use strict';

  var wrap = document.getElementById('share-wrap');
  var toggle = document.getElementById('share-toggle');
  var menu = document.getElementById('share-menu');
  if (!wrap || !toggle || !menu) return;

  /* ---- URL & judul ---- */
  var canon = document.querySelector('link[rel="canonical"]');
  var url = canon ? canon.href : location.href;
  var title = (document.querySelector('h1.page-title') || {}).textContent || document.title;

  var u = encodeURIComponent(url);
  var t = encodeURIComponent(title);

  function setHref(id, href) {
    var el = document.getElementById(id);
    if (el) el.href = href;
  }
  setHref('sh-wa', 'https://wa.me/?text=' + t + '%0A' + u);
  setHref('sh-fb', 'https://www.facebook.com/sharer/sharer.php?u=' + u);
  setHref('sh-x', 'https://twitter.com/intent/tweet?text=' + t + '&url=' + u);
  setHref('sh-tg', 'https://t.me/share/url?url=' + u + '&text=' + t);

  /* ---- Toast ---- */
  var toast = document.getElementById('share-toast');
  var toastTimer = null;
  function showToast(msg) {
    if (!toast) return;
    toast.textContent = msg;
    toast.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toast.classList.remove('show'); }, 2600);
  }

  /* ---- Salin tautan ---- */
  function copyLink(msg) {
    function fallback() {
      var ta = document.createElement('textarea');
      ta.value = url;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) { /* abaikan */ }
      ta.remove();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).catch(fallback);
    } else {
      fallback();
    }
    showToast(msg || 'Link disalin');
  }

  var copy = document.getElementById('sh-copy');
  if (copy) copy.addEventListener('click', function () { copyLink('Link disalin'); });

  var ig = document.getElementById('sh-ig');
  if (ig) ig.addEventListener('click', function () {
    copyLink('Link disalin. Tempel di Instagram (story, bio, atau pesan).');
  });

  var tt = document.getElementById('sh-tt');
  if (tt) tt.addEventListener('click', function () {
    copyLink('Link disalin. Tempel di TikTok (bio atau komentar).');
  });

  /* ---- Web Share API (tombol "Lainnya...") ---- */
  var native = document.getElementById('sh-native');
  if (native && navigator.share) {
    native.hidden = false;
    native.addEventListener('click', function () {
      navigator.share({ title: title, url: url }).catch(function () { });
    });
  }

  /* ---- Buka/tutup menu ---- */
  function setOpen(open) {
    if (open) {
      var r = toggle.getBoundingClientRect();
      // Jika ruang di bawah tidak cukup, menu dibuka ke atas.
      wrap.classList.toggle('up', window.innerHeight - r.bottom < 380 && r.top > 380);
    }
    wrap.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
  }

  toggle.addEventListener('click', function (e) {
    e.stopPropagation();
    setOpen(!wrap.classList.contains('open'));
  });
  menu.addEventListener('click', function () { setTimeout(function () { setOpen(false); }, 50); });
  document.addEventListener('click', function (e) {
    if (!wrap.contains(e.target)) setOpen(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && wrap.classList.contains('open')) {
      setOpen(false);
      toggle.focus();
    }
  });
})();
