// Inlined by build_web_sources.py. Keep the first request behind the HTML
// transfer, including when a browser preloads ordinary script tags.
document.addEventListener('DOMContentLoaded', async () => {
  document.body.inert = true;
  window.OTReadAsset = async url => {
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, 450));
      try {
        const response = await fetch(url, {signal: AbortSignal.timeout(8000)});
        if (response.ok) {
          const text = await response.text();
          if (text) return text;
        }
      } catch {}
    }
    throw Error(url);
  };
  try {
    const s = document.createElement('script');
    s.setAttribute('data-ot-version','20261127a');
    /* APP */
    s.text = await OTReadAsset('/theme.js?v=20261127a');
    document.head.appendChild(s);
    if (!window.OTBoot) throw Error('Theme unavailable');
    await OTBoot;
  } catch {
    document.documentElement.classList.add('ot-theme-ready');
    document.body.replaceChildren(document.querySelector('nav'));
    document.body.insertAdjacentHTML('beforeend', '<p role="alert">Could not load the ECU interface. Check the connection.</p><button onclick="location.reload()">Reload interface</button>');
  } finally {
    document.body.inert = false;
  }
}, {once:true});
