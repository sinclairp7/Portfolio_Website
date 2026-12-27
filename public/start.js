// Pressing Enter on the title screen works like PRESS START
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.repeat) return;
  // If a menu link or button is focused, let Enter open that instead
  if (e.target.closest && e.target.closest('a, button')) return;
  window.location.href = '/about/';
});