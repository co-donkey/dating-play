/* ==========================================================================
   0元打球 — Landing Page 交互
   无依赖，原生 JS。所有动效均遵循 prefers-reduced-motion。
   ========================================================================== */
(function () {
  'use strict';

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ------------------------------------------------------------------
     1. 导航栏滚动阴影
     ------------------------------------------------------------------ */
  var nav = document.getElementById('nav');
  var onScroll = function () {
    if (!nav) return;
    nav.classList.toggle('is-stuck', window.scrollY > 8);
  };
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ------------------------------------------------------------------
     2. 移动端菜单
     ------------------------------------------------------------------ */
  var toggle = document.getElementById('nav-toggle');
  var links = document.getElementById('nav-links');

  if (toggle && links) {
    var setMenu = function (open) {
      toggle.setAttribute('aria-expanded', String(open));
      toggle.setAttribute('aria-label', open ? '关闭菜单' : '打开菜单');
      links.classList.toggle('is-open', open);
    };

    toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      setMenu(toggle.getAttribute('aria-expanded') !== 'true');
    });

    // 点击菜单项后收起
    links.addEventListener('click', function (e) {
      if (e.target.closest('a')) setMenu(false);
    });

    // 点击页面其他区域收起
    document.addEventListener('click', function (e) {
      if (!links.contains(e.target) && !toggle.contains(e.target)) setMenu(false);
    });

    // Esc 收起并把焦点还给按钮
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && toggle.getAttribute('aria-expanded') === 'true') {
        setMenu(false);
        toggle.focus();
      }
    });

    // 视口回到桌面宽度时重置
    window.addEventListener('resize', function () {
      if (window.innerWidth > 768) setMenu(false);
    });
  }

  /* ------------------------------------------------------------------
     3. 滚动显现
     ------------------------------------------------------------------ */
  var revealEls = document.querySelectorAll('.reveal');

  if (revealEls.length) {
    if (reduceMotion || !('IntersectionObserver' in window)) {
      revealEls.forEach(function (el) { el.classList.add('is-visible'); });
    } else {
      // 先给 <html> 加 .js-reveal：CSS 只有在看到这个类时才会把 .reveal 设为 opacity:0。
      // 这样即使本脚本抛错或被拦截，内容也不会永远隐藏。
      document.documentElement.classList.add('js-reveal');

      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          var el = entry.target;
          var delay = parseInt(el.dataset.revealDelay || '0', 10);
          window.setTimeout(function () {
            el.classList.add('is-visible');
          }, delay);
          io.unobserve(el);
        });
      }, { threshold: 0.12, rootMargin: '0px 0px -8% 0px' });

      revealEls.forEach(function (el, i) {
        // 同一网格内的元素依次错开，形成轻量 stagger
        el.dataset.revealDelay = String((i % 4) * 70);
        io.observe(el);
      });

      // 兜底：3 秒后仍未显现的元素强制显示，避免个别浏览器漏触发
      window.setTimeout(function () {
        revealEls.forEach(function (el) {
          if (!el.classList.contains('is-visible')) el.classList.add('is-visible');
        });
      }, 3000);
    }
  }

  /* ------------------------------------------------------------------
     4. 数字滚动
     ------------------------------------------------------------------ */
  var statNums = document.querySelectorAll('.stat-num[data-count]');

  var animateCount = function (el) {
    var target = parseInt(el.dataset.count, 10) || 0;
    var suffix = el.dataset.suffix || '';
    if (reduceMotion || target === 0) {
      el.textContent = String(target) + suffix;
      return;
    }
    var duration = 1200;
    var start = null;

    var step = function (ts) {
      if (start === null) start = ts;
      var p = Math.min((ts - start) / duration, 1);
      // easeOutExpo
      var eased = p === 1 ? 1 : 1 - Math.pow(2, -10 * p);
      el.textContent = String(Math.round(target * eased)) + suffix;
      if (p < 1) window.requestAnimationFrame(step);
    };
    window.requestAnimationFrame(step);
  };

  if (statNums.length) {
    if (!('IntersectionObserver' in window)) {
      statNums.forEach(animateCount);
    } else {
      var statIo = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          animateCount(entry.target);
          statIo.unobserve(entry.target);
        });
      }, { threshold: 0.5 });

      statNums.forEach(function (el) { statIo.observe(el); });
    }
  }

  /* ------------------------------------------------------------------
     5. FAQ 手风琴
        使用原生 <details name="faq"> 做互斥展开；
        这里只补一条兜底：多个浏览器不支持 name 属性时手动互斥。
     ------------------------------------------------------------------ */
  var faqItems = Array.prototype.slice.call(document.querySelectorAll('.faq-item'));
  var supportsDetailsName = (function () {
    try {
      var d = document.createElement('details');
      d.name = 'test';
      d.open = true;
      return 'name' in d;
    } catch (err) {
      return false;
    }
  })();

  if (faqItems.length && !supportsDetailsName) {
    faqItems.forEach(function (item) {
      item.addEventListener('toggle', function () {
        if (!item.open) return;
        faqItems.forEach(function (other) {
          if (other !== item) other.open = false;
        });
      });
    });
  }

  /* ------------------------------------------------------------------
     6. 平滑滚动补偿（无 smooth-scroll 支持时）
     ------------------------------------------------------------------ */
  if (!('scrollBehavior' in document.documentElement.style) && !reduceMotion) {
    document.querySelectorAll('a[href^="#"]').forEach(function (a) {
      a.addEventListener('click', function (e) {
        var id = a.getAttribute('href');
        if (!id || id === '#') return;
        var target = document.querySelector(id);
        if (!target) return;
        e.preventDefault();
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    });
  }
})();
