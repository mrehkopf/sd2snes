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
  appearance.addEventListener('click', function () {
    var value = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    theme(value);
    try { localStorage.setItem(themeKey, value); } catch (e) { /* preference is optional */ }
  });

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
