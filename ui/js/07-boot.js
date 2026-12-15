addEventListener('DOMContentLoaded', () => {
  hydrateIcons();
  originalListMarkup = document.querySelector('.list-card').innerHTML;
  wireEvents();
  render();
  send({ cmd: 'init' });
});