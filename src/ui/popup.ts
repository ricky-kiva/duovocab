// Placeholder entrypoint for Phase 3 popup shell
export function initPopup(): void {
  const root = document.getElementById('tab-home');
  if (root) {
    root.textContent = 'Duovocab';
  }
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initPopup);
  } else {
    initPopup();
  }
}
