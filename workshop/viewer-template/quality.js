// Pick the file before the first video request. The same preference applies to both dates.
window.R360Video = (() => {
  const key = 'robot360.dataSaver';
  const network = navigator.connection;
  let saver = Math.min(innerWidth, innerHeight) < 520 || !!network?.saveData ||
    ['slow-2g', '2g', '3g'].includes(network?.effectiveType);
  try {
    const saved = sessionStorage.getItem(key);
    if (saved !== null) saver = saved === '1';
  } catch { }
  return {
    get saver() { return saver; },
    choose(track) { return saver && track.mobile ? track.mobile : track.video; },
    set(on) {
      saver = on;
      try { sessionStorage.setItem(key, on ? '1' : '0'); } catch { }
    },
  };
})();
