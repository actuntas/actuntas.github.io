// Apply the saved theme before first paint to avoid a flash.
(function () {
  try {
    const saved = localStorage.getItem('finance.theme');
    if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  } catch { /* storage unavailable */ }
})();
