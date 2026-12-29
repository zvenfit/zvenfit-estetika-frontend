(function () {
  'use strict';

  var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var revealTargets = document.querySelectorAll([
    '.why-txt-wrap',
    '.services > .heading',
    '.services .tabs-menu',
    '.studio-about .image-2',
    '.studio-about .about-block',
    '.equipment > .equipment-txt-wrap',
    '.equipment-mobile > .equipment-txt-wrap',
    '.activity-block',
    '.brands > .h2',
    '.brands > .grid',
    '.qa > .heading',
    '.qa > .div-block',
    '.qa-mobile > .heading',
    '.qa-mobile > .div-block',
    '.footer-block',
  ].join(','));

  if (!reducedMotion && 'IntersectionObserver' in window) {
    document.documentElement.classList.add('motion-ready');

    var revealObserver = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) {
          return;
        }

        entry.target.classList.add('is-visible');
        revealObserver.unobserve(entry.target);
      });
    }, {
      threshold: 0.08,
      rootMargin: '0px 0px -6% 0px',
    });

    revealTargets.forEach(function (target) {
      target.classList.add('reveal-on-scroll');
      revealObserver.observe(target);
    });
  }

  var booking = document.querySelector('.mobile-booking-cta');
  var hero = document.querySelector('.home-hero');
  var footer = document.querySelector('#contact');

  if (!booking || !hero || !footer || !window.IntersectionObserver) {
    return;
  }

  // An instant anchor jump needs the bottom inset before the observer fires.
  if (location.hash === '#contact') {
    footer.classList.add('in-view');
  }
  if (reducedMotion) {
    document.querySelector('.menu_mobile a[href="#contact"]')?.addEventListener('click', () => {
      footer.classList.add('in-view');
    });
  }

  var bookingObserver = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      target.classList.toggle('in-view', isIntersecting);
    }
    var visible = !hero.matches('.in-view') && !footer.matches('.in-view');
    booking.classList.toggle('is-visible', visible);
    booking.setAttribute('aria-hidden', String(!visible));
    booking.tabIndex = visible ? 0 : -1;
  }, { threshold: 0.01 });

  bookingObserver.observe(hero);
  bookingObserver.observe(footer);
}());
