// Fades a map's poster (public/maps/poster.css) once the live map is drawn (#1574). Both map engines
// hide #msg with style.display = 'none' when the first frame is ready; that is the only signal used,
// so the engines themselves stay untouched. If the map fails, #msg shows the error and the still stays.
(() => {
  const poster = document.querySelector('.map-poster');
  const msg = document.getElementById('msg');
  if (!poster || !msg) return;
  const root = poster.parentElement;
  const still = new Image();
  still.onload = () => root.classList.add('has-poster');
  still.onerror = () => poster.remove();   // no still for this map yet: keep the plain wait message
  still.src = poster.dataset.src;
  poster.style.backgroundImage = `url("${poster.dataset.src}")`;

  const done = () => {
    root.classList.remove('has-poster');
    poster.classList.add('gone');
    setTimeout(() => poster.remove(), 1000);
    obs.disconnect();
  };
  const obs = new MutationObserver(() => { if (msg.style.display === 'none') done(); });
  obs.observe(msg, { attributes: true, attributeFilter: ['style'] });
  if (msg.style.display === 'none') done();

  // Touch screens: the hint speaks of scrolling and clicking.
  const hint = document.getElementById('hint');
  if (hint && matchMedia('(hover: none)').matches) {
    hint.textContent = hint.textContent.replace(/^Scroll to zoom/, 'Pinch to zoom').replace(/click a/g, 'tap a');
  }
})();
