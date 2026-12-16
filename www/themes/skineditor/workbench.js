/* Presentation-only behavior: the color theme switch and the help dialog. */
(function () {
  'use strict';
  var themeKey = 'sd2snes-skineditor-theme';
  var appearance = document.getElementById('appearance');
  function theme(value) {
    document.documentElement.dataset.theme = value;
    appearance.setAttribute('aria-label', 'Switch to ' + (value === 'dark' ? 'light' : 'dark') + ' theme');
    appearance.title = appearance.getAttribute('aria-label');
    document.querySelector('meta[name="theme-color"]').content = value === 'dark' ? '#272727' : '#fcfcfc';
  }
  theme(document.documentElement.dataset.theme || 'light');
  var system = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
  appearance.addEventListener('click', function () {
    var value = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    theme(value);
    // (switching to the system's own theme follows the system again, also when it changes)
    try {
      if (system && (system.matches ? 'dark' : 'light') === value) {
        localStorage.removeItem(themeKey);
      } else {
        localStorage.setItem(themeKey, value);
      }
    } catch (e) { /* preference is optional */ }
  });
  if (system && system.addEventListener) {
    system.addEventListener('change', function () {
      var kept = null;
      try { kept = localStorage.getItem(themeKey); } catch (e) { /* none */ }
      if (!kept) {
        theme(system.matches ? 'dark' : 'light');
      }
    });
  }

  var guide = document.getElementById('guide');
  document.querySelectorAll('[data-open-guide]').forEach(function (button) {
    button.addEventListener('click', function () { guide.showModal(); });
  });
  guide.addEventListener('click', function (event) {
    var box = guide.getBoundingClientRect();
    if (event.target === guide && (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom)) {
      guide.close();
    }
  });
  var narrow = matchMedia('(max-width: 820px)');
  function orientation() {
    document.querySelector('.tabbar').setAttribute('aria-orientation', narrow.matches ? 'horizontal' : 'vertical');
  }
  narrow.addEventListener('change', orientation);
  orientation();
})();
