/* global window, document */
(function () {
  var STORAGE_KEY = 'duovocab-theme';
  var root = document.documentElement;
  var mediaQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

  function getSavedTheme() {
    try {
      var value = window.localStorage.getItem(STORAGE_KEY);
      return value === 'dark' || value === 'light' ? value : null;
    } catch {
      return null;
    }
  }

  function saveTheme(theme) {
    try {
      window.localStorage.setItem(STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures (e.g. private browsing restrictions)
    }
  }

  function getSystemTheme() {
    return mediaQuery && mediaQuery.matches ? 'dark' : 'light';
  }

  function resolveTheme() {
    return getSavedTheme() || getSystemTheme();
  }

  function updateToggleButton(theme) {
    var button = document.querySelector('[data-theme-toggle]');
    if (!button) return;
    var isDark = theme === 'dark';
    button.setAttribute('aria-pressed', String(isDark));
    button.setAttribute(
      'aria-label',
      isDark ? 'Switch to light theme' : 'Switch to dark theme'
    );
    button.setAttribute(
      'title',
      isDark ? 'Switch to light theme' : 'Switch to dark theme'
    );
  }

  function applyTheme(theme) {
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    updateToggleButton(theme);
  }

  // Apply immediately in <head> to prevent flash of wrong theme
  applyTheme(resolveTheme());

  function init() {
    var button = document.querySelector('[data-theme-toggle]');
    if (button) {
      updateToggleButton(root.getAttribute('data-theme') || resolveTheme());
      button.addEventListener('click', function () {
        var current = root.getAttribute('data-theme') || resolveTheme();
        var next = current === 'dark' ? 'light' : 'dark';
        saveTheme(next);
        applyTheme(next);
      });
    }

    if (mediaQuery) {
      var handleSystemChange = function () {
        if (!getSavedTheme()) {
          applyTheme(getSystemTheme());
        }
      };
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', handleSystemChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(handleSystemChange);
      }
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
