/* OpenTurbine UI theming — applies the saved appearance, renders the pickers,
   and drives the one-time first-run chooser. Loaded on every page. */
(function () {
  'use strict';
  var bootScript = document.currentScript;
  var KEY = 'ot_theme';
  var ONBOARD = 'ot_theme_onboarded_v1';
  // Sends STOP or an OFF command until the ECU confirms one. A request can be
  // refused by a busy ECU or get stuck on the way, so another one follows after
  // half a second while the first is still open. Never use this for START.
  window.OTRepeatCommand = function(url, options) {
    return new Promise(function(resolve, reject) {
      var open=[], sent=0, done=false, timer, reply;
      function settle(finish, value) {
        if(done)return;
        done=true;
        clearTimeout(timer);
        open.forEach(function(request){request.abort();});
        finish(value);
      }
      function next(delay) { clearTimeout(timer); if(sent<6)timer=setTimeout(send, delay); }
      function send() {
        var request=new AbortController();
        sent++;
        open.push(request);
        next(500);
        // In SHUTDOWN a second STOP also ends starter cooling, so the ECU must know a repeat.
        fetch(sent>1&&url==='/api/stop'?url+'?repeat=1':url, Object.assign({}, options, {signal:request.signal})).then(function(r) {
          open.splice(open.indexOf(request),1);
          // A refusal counts only when no other request can still succeed.
          if(r.ok||!open.length)settle(resolve, r);
          else reply=r;
        }, function(error) {
          open.splice(open.indexOf(request),1);
          if(done||open.length)return;
          if(reply)settle(resolve, reply);
          else if(sent<6)next(250);
          else settle(reject, error);
        });
      }
      options.signal.addEventListener('abort', function() {
        if(reply)settle(resolve, reply); else settle(reject, options.signal.reason||new Error('No answer'));
      }, {once:true});
      send();
    });
  };
  // Compare saved configuration values independently of object property order.
  window.OTConfigEqual = function equal(a,b) {
    if(a===b)return true;
    if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
    if(Array.isArray(a)!==Array.isArray(b))return false;
    var ak=Object.keys(a),bk=Object.keys(b);
    return ak.length===bk.length&&ak.every(function(k){return Object.prototype.hasOwnProperty.call(b,k)&&equal(a[k],b[k]);});
  };
  window.OTFieldValueEqual = function(el,a,b) {
    if(el.type==='number'&&String(a).trim()!==''&&String(b).trim()!==''){
      var x=Number(a),y=Number(b);
      return Number.isFinite(x)&&Number.isFinite(y)&&x===y;
    }
    return String(a)===String(b);
  };
  window.OTConfigPatchChanged = function changed(current,patch) {
    return Object.keys(patch).some(function(key){
      var next=patch[key],before=current&&current[key];
      return next&&typeof next==='object'&&!Array.isArray(next)
        ? changed(before,next) : !window.OTConfigEqual(before,next);
    });
  };

  // key, display name, tag, and a few colors for the swatch previews
  var THEMES = [
    { k: 'carbon',   n: 'Carbon',        t: 'clean',     bg: '#101012', tx: '#f5f5f7', dm: '#a0a0a8', ac: '#ee7620', gr: '#33cf7a', ye: '#ffcf4d', rd: '#ff4d5f' },
    { k: 'ember',    n: 'Ember',         t: 'warm',      bg: '#14100e', tx: '#fff6ea', dm: '#beb09f', ac: '#ffaa57', gr: '#54d992', ye: '#ffda65', rd: '#ff7477' },
    { k: 'slate',    n: 'Slate Teal',    t: 'cool',      bg: '#0e1519', tx: '#f1f7f9', dm: '#a6bbc5', ac: '#49d5cf', gr: '#64dc92', ye: '#ffd16a', rd: '#ff7683' },
    { k: 'midnight', n: 'Midnight',      t: 'deep blue', bg: '#0d1020', tx: '#f3f5ff', dm: '#a6b1d6', ac: '#aab5ff', gr: '#4fdfa7', ye: '#ffd46a', rd: '#ff768d' },
    { k: 'contrast', n: 'High Contrast', t: 'bright',    bg: '#000000', tx: '#ffffff', dm: '#c6c6d0', ac: '#ff982e', gr: '#00ed7f', ye: '#ffda00', rd: '#ff6579' },
    { k: 'daylight', n: 'Daylight',      t: 'light',     bg: '#f4f3f0', tx: '#1b1917', dm: '#615c54', ac: '#c65d12', gr: '#08773b', ye: '#896000', rd: '#bf2a3e' }
  ];
  var VALID = THEMES.map(function (t) { return t.k; });
  function meta(k) { for (var i = 0; i < THEMES.length; i++) if (THEMES[i].k === k) return THEMES[i]; return THEMES[0]; }

  function get() {
    try { var v = localStorage.getItem(KEY); if (v && VALID.indexOf(v) >= 0) return v; } catch (e) {}
    return 'carbon';
  }
  function apply(k) {
    if (VALID.indexOf(k) < 0) k = 'carbon';
    document.documentElement.setAttribute('data-theme', k);
    var preview=document.querySelector('#appearance-section .setting-preview');
    if(preview) preview.textContent=THEMES.find(function(t){return t.k===k;}).n;
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', meta(k).bg);
  }
  function markActive(k) {
    var all = document.querySelectorAll('[data-theme-key]');
    for (var i = 0; i < all.length; i++) {
      var selected = all[i].getAttribute('data-theme-key') === k;
      all[i].classList.toggle('active', selected);
      all[i].setAttribute('aria-pressed',String(selected));
    }
  }
  function set(k, silent) {
    if (VALID.indexOf(k) < 0) return;
    try { localStorage.setItem(KEY, k); } catch (e) {}
    apply(k);
    markActive(k);
    // Persist to the device so the theme travels inside ecu_config.json.
    if (!silent) { try { fetch('/api/theme?t=' + encodeURIComponent(k), { method: 'POST' }).catch(function () {}); } catch (e) {} }
  }
  var dashboardAccents = true;
  function applyDashboardAccents(show) {
    dashboardAccents = show !== false;
    if (dashboardAccents) document.documentElement.setAttribute('data-dashboard-accents', 'on');
    else document.documentElement.removeAttribute('data-dashboard-accents');
    var toggle = document.getElementById('ot-dashboard-simple');
    if (toggle) toggle.checked = !dashboardAccents;
  }
  function setDashboardAccents(show, silent) {
    applyDashboardAccents(show);
    if (!silent) { try { fetch('/api/theme?a=' + (dashboardAccents ? '1' : '0'), { method: 'POST' }).catch(function () {}); } catch (e) {} }
  }
  function setSimpleDashboard(simple, silent) {
    applyDashboardAccents(!simple);
    if (silent) return;
    // Appearance applies immediately and persists through its lightweight
    // endpoint, just like the theme tiles. It is not a pending form edit.
    try { fetch('/api/theme?a=' + (dashboardAccents ? '1' : '0'), { method: 'POST' }).catch(function () {}); } catch (e) {}
  }
  // Adopt device appearance so it follows the engine file to every browser.
  // A browser-local theme remains useful while viewing offline files, but the
  // dashboard decoration setting always comes from the connected ECU.
  function reconcileFromDevice() {
    var hasLocalTheme = false;
    try { hasLocalTheme = !!localStorage.getItem(KEY); } catch (e) {}
    try {
      fetch('/api/theme').then(function (r) { return r.json(); }).then(function (d) {
        if (!d) return;
        if (!hasLocalTheme && d.theme && VALID.indexOf(d.theme) >= 0) set(d.theme, true);
        applyDashboardAccents(d.dashboard_accents === true);
      }).catch(function () {});
    } catch (e) {}
  }

  /* ── theme tile: a mini preview in the theme's own colours ── */
  function tile(t) {
    return '<button class="ot-tile" type="button" data-theme-key="' + t.k + '" title="' + t.n + ' — ' + t.t +
      '" onclick="OTTheme.set(\'' + t.k + '\')" style="background:' + t.bg + '">' +
      '<span class="ot-tile-top" style="background:' + t.ac + '"></span>' +
      '<span class="ot-tile-dots"><i style="background:' + t.gr + '"></i><i style="background:' + t.ye +
        '"></i><i style="background:' + t.rd + '"></i></span>' +
      '<span class="ot-tile-name" style="color:' + t.tx + '">' + t.n +
        '<span class="ot-tile-tag" style="color:' + t.dm + '">' + t.t + '</span></span>' +
    '</button>';
  }

  /* ── Appearance strip (Tools page bottom) ── */
  function autoScrollControls() {
    try { return localStorage.getItem('ot_auto_scroll_controls') !== '0'; } catch (e) { return true; }
  }
  function setAutoScrollControls(enabled) {
    try { localStorage.setItem('ot_auto_scroll_controls', enabled ? '1' : '0'); } catch (e) {}
    if (window.OTScrollControls) window.OTScrollControls.refresh();
  }
  function renderPicker(el) {
    if (!el) return;
    el.innerHTML = '<div class="ot-appx-label">Appearance</div><div class="ot-appx-grid">' +
      THEMES.map(tile).join('') + '</div>' +
      '<label class="ot-dashboard-accent-option cfg-field" data-search="simple clean dashboard accents"><input id="ot-dashboard-simple" type="checkbox" ' +
      (!dashboardAccents ? 'checked ' : '') + 'oninput="event.stopPropagation()" onchange="event.stopPropagation();OTTheme.setSimpleDashboard(this.checked)">' +
      '<span><b class="cfg-label">Show simple, clean dashboard</b><small>Remove decorative group lines and card highlights. Turn this off to show accents from the selected theme.</small></span></label>' +
      '<label class="ot-dashboard-accent-option cfg-field" data-search="scroll automatic compact search save controls"><input id="ot-auto-scroll-controls" type="checkbox" ' +
      (autoScrollControls() ? 'checked ' : '') + 'oninput="event.stopPropagation()" onchange="event.stopPropagation();OTTheme.setAutoScrollControls(this.checked)">' +
      '<span><b class="cfg-label">Automatically show controls while scrolling</b><small>Off: keep search and save controls compact until you press the bottom Show controls button. Applies to all settings pages in this browser.</small></span></label>';
    markActive(get());
  }

  /* ── one-time first-run chooser (dashboard) ── */
  function maybeFirstRun() {
    try { if (localStorage.getItem(ONBOARD) === '1') return; } catch (e) {}
    var ov = document.getElementById('theme-firstrun');
    if (!ov) return;
    var grid = document.getElementById('theme-firstrun-grid');
    if (grid) grid.innerHTML = THEMES.map(tile).join('');
    markActive(get());
    ov.style.display = 'flex';
  }
  function finishFirstRun() {
    try { localStorage.setItem(ONBOARD, '1'); } catch (e) {}
    var ov = document.getElementById('theme-firstrun');
    if (ov) ov.style.display = 'none';
  }

  /* ── widget styles (kept here so style.css stays palette-only) ── */
  var css =
    '.ot-appx-label{font-size:.8rem;color:var(--dim);font-weight:600;margin-bottom:9px}' +
    '.ot-appx-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:9px}' +
    '.ot-tile{white-space:normal;padding:0;border:1px solid var(--border-light);border-radius:9px;overflow:hidden;cursor:pointer;text-align:left;display:flex;flex-direction:column;transition:transform .08s}' +
    '.ot-tile:hover{transform:translateY(-2px)}' +
    '.ot-tile.active{box-shadow:0 0 0 2px var(--accent);border-color:var(--accent)}' +
    '.ot-tile-top{display:grid;place-items:center end;height:24px;padding-right:8px}.ot-tile.active .ot-tile-top:after{content:"✓";font:bold 1rem/1 var(--font-ui);color:#111}' +
    '.ot-tile-dots{display:flex;gap:4px;padding:8px 9px 0}' +
    '.ot-tile-dots i{width:12px;height:12px;border-radius:3px;display:block}' +
    '.ot-tile-name{display:block;padding:6px 9px 9px;font-size:.8rem;font-weight:600;line-height:1.25}' +
    '.ot-tile-tag{display:block;font-weight:400;font-size:.8rem;margin-top:1px}' +
    '.ot-dashboard-accent-option{display:flex;align-items:flex-start;gap:.55rem;margin-top:1rem;padding:.75rem .8rem;border:1px solid var(--border);border-radius:var(--r-sm);background:var(--surface);cursor:pointer}' +
    '.ot-dashboard-accent-option input{margin:.15rem 0 0;flex:0 0 auto}' +
    '.ot-dashboard-accent-option span{display:flex;flex-direction:column;gap:.18rem;color:var(--text);font-size:.8rem}' +
    '.ot-dashboard-accent-option small{color:var(--dim);font-size:.8rem;line-height:1.4}' +
    '.theme-firstrun-overlay{position:fixed;inset:0;background:rgba(0,0,0,.72);display:none;align-items:center;justify-content:center;z-index:1100;padding:1rem}' +
    '.theme-firstrun-box{background:var(--surface-2);border:1px solid var(--border-light);border-radius:12px;padding:20px 22px;max-width:580px;width:100%;max-height:calc(100vh - 2rem);overflow:auto;box-shadow:0 24px 70px rgba(0,0,0,.6)}' +
    '.tfr-kicker{font-size:.8rem;font-weight:800;color:var(--accent);margin-bottom:.4rem}' +
    '.theme-firstrun-box h3{font-size:1.15rem;margin-bottom:.3rem}' +
    '.theme-firstrun-box p{font-size:.83rem;color:var(--text-2);margin-bottom:1rem;line-height:1.5}' +
    '.tfr-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:9px;margin-bottom:1.1rem}' +
    '.tfr-actions{display:flex;justify-content:flex-end}';
  try {
    var s = document.createElement('style');
    s.textContent = css;
    document.head.appendChild(s);
  } catch (e) {}

  window.OTTheme = {
    get: get, set: set, apply: apply, setDashboardAccents: setDashboardAccents,
    setSimpleDashboard: setSimpleDashboard, setAutoScrollControls: setAutoScrollControls,
    renderPicker: renderPicker, maybeFirstRun: maybeFirstRun, finishFirstRun: finishFirstRun,
    THEMES: THEMES
  };

  // Shared by every page, including the lightweight Hardware and Sequence
  // pages that intentionally do not load the dashboard telemetry script.
  window.OTShowSaveRollback = function (error, onReconnect) {
    if (!error?.rebooting) return false;
    window.OTShowRebootOverlay({
      expectedEcu:error.expectedEcu,
      message:'Changes weren’t saved. The ECU is restarting to restore the previous setup.',
      detail:error.message,
      onReconnect
    });
    return true;
  };
  window.OTShowSaveNotice = function (element, message) {
    try { sessionStorage.setItem('ot_saved', Date.now()); } catch (e) {}
    const badge = document.getElementById('cfg-state-badge');
    if (badge && badge.dataset.state !== 'dirty') badge.dataset.state = 'saved';
    clearTimeout(element._saveNoticeTimer);
    element.textContent = message;
    element.setAttribute('data-save-notice', '');
    element._saveNoticeTimer = setTimeout(function () { element.removeAttribute('data-save-notice'); }, 4500);
  };
  var pcbResetInstruction = 'The PCB outputs are locked. Check board power and connections, then press RESET (SW1) on the board or power-cycle it.';
  window.OTUpdatePcbResetBanner = function (required) {
    var banner = document.getElementById('pcb-reset-banner');
    if (!required) {
      if (banner) banner.remove();
      return;
    }
    var main = document.querySelector('main');
    if (banner || !main) return;
    banner = document.createElement('div');
    banner.id = 'pcb-reset-banner';
    banner.className = 'warn-banner';
    banner.setAttribute('role', 'alert');
    banner.textContent = pcbResetInstruction;
    main.prepend(banner);
  };
  window.OTShowRebootOverlay = function (options) {
    options = options || {};
    var nextWifiName = String(options.nextWifiName || '');
    var expectedEcu = options.expectedEcu || window.OTConnectedEcuId?.();
    var returnPath = options.returnPath || location.pathname || '/';
    var destination = new URL(returnPath, location.href);
    var seconds = Math.max(3, Number(options.seconds || 12));
    var esc = function (value) {
      return String(value).replace(/[&<>"']/g, function (ch) {
        return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];
      });
    };
    var overlay = document.getElementById('reboot-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'reboot-overlay';
      document.body.appendChild(overlay);
    }
    overlay.className = 'rebooting-overlay show';
    overlay.innerHTML = '<div class="spinner"></div><div class="reboot-title" role="status"></div>' +
      '<div id="reboot-wifi-note" style="font-size:.82rem;color:var(--text);max-width:32rem;text-align:center;line-height:1.45"></div>' +
      '<div id="reboot-timer" style="font-size:.85rem;color:var(--dim)"></div>';
    var note = overlay.querySelector('#reboot-wifi-note');
    var timer = overlay.querySelector('#reboot-timer');
    overlay.querySelector('.reboot-title').textContent = options.message || 'ECU restarting…';
    var target = 'http://192.168.4.1' + returnPath;
    note.innerHTML = nextWifiName
      ? 'Wi-Fi name changed. Connect to <strong>' + esc(nextWifiName) + '</strong>, then open <a href="' + target + '" style="color:var(--accent)">192.168.4.1</a>.'
      : 'Keep this page open. If needed, reopen <a href="' + target + '" style="color:var(--accent)">192.168.4.1</a>.';
    if (options.detail) note.prepend(document.createTextNode(options.detail + ' '));
    if (window._otRebootOverlayTimer) clearTimeout(window._otRebootOverlayTimer);
    var checkAt = Date.now() + seconds * 1000;
    var waitingForBoardReset = false;
    function countdown() {
      var remaining = Math.ceil((checkAt - Date.now()) / 1000);
      if (remaining > 0) {
        timer.textContent = 'Checking connection in ' + remaining + 's…';
        window._otRebootOverlayTimer = setTimeout(countdown, 1000);
        return;
      }
      window._otRebootOverlayTimer = null;
      async function poll() {
        if (!overlay.contains(timer)) return;
        if (!waitingForBoardReset)
          timer.textContent = nextWifiName ? 'Waiting for Wi-Fi “' + nextWifiName + '”…' : 'Waiting for the ECU…';
        try {
          var response = await fetch('/api/status', {cache:'no-store', signal:AbortSignal.timeout(2500)});
          var connectedEcu = response.headers.get('X-OpenTurbine-ECU');
          var status = response.ok ? await response.json() : null;
          if (status && expectedEcu && !connectedEcu) {
            var identity = await fetch('/api/telemetry', {cache:'no-store', signal:AbortSignal.timeout(2500)});
            connectedEcu = identity.ok ? identity.headers.get('X-OpenTurbine-ECU') : '';
            await identity.text();
          }
          if (!overlay.contains(timer)) return;
          if (status && expectedEcu && connectedEcu && connectedEcu !== expectedEcu) {
            timer.textContent = 'A different ECU is connected. Reconnect to the ECU that accepted the update.';
          }
          if (status && (!expectedEcu || connectedEcu === expectedEcu) && !status.restart_pending) {
            if (status.pcb_reset_required === true) {
              waitingForBoardReset = true;
              overlay.querySelector('.reboot-title').textContent = 'Board reset required';
              overlay.querySelector('.spinner')?.setAttribute('hidden', '');
              note.textContent = pcbResetInstruction;
              timer.textContent = 'Waiting for the board to reconnect after reset…';
              window._otRebootOverlayTimer = setTimeout(poll, 1500);
              return;
            }
            if (options.onReconnect) {
              overlay.classList.remove('show');
              options.onReconnect();
            } else if (destination.origin === location.origin &&
                       destination.pathname === location.pathname && destination.search === location.search) {
              // Assigning a URL with a fragment can keep the old document and overlay alive.
              if (destination.hash !== location.hash) history.replaceState(history.state, '', destination.href);
              location.reload();
            } else {
              location.assign(destination.href);
            }
            return;
          }
        } catch (_) {}
        if (overlay.contains(timer)) window._otRebootOverlayTimer = setTimeout(poll, 1500);
      }
      poll();
    }
    countdown();
    return overlay;
  };

  function initializeFullscreen() {
    var button = document.getElementById('dashboard-fullscreen-btn');
    var root = document.documentElement;
    if (!button || button._otFullscreenReady) return;
    var enter = root.requestFullscreen || root.webkitRequestFullscreen;
    var exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (!enter || !exit || document.fullscreenEnabled === false || document.webkitFullscreenEnabled === false) return;
    button._otFullscreenReady = true;
    button.hidden = false;
    function update() {
      var active = !!(document.fullscreenElement || document.webkitFullscreenElement);
      button.textContent = active ? 'Exit fullscreen' : 'Fullscreen';
      button.setAttribute('aria-pressed', String(active));
    }
    button.addEventListener('click', function () {
      function failed() {
        update();
        window.alert('This browser could not change fullscreen mode. Open the ECU directly in Chrome or another browser that supports fullscreen.');
      }
      try {
        // Call directly within the tap handler to retain user activation.
        var result = document.fullscreenElement || document.webkitFullscreenElement
          ? exit.call(document) : enter.call(root);
        if (result && result.catch) result.catch(failed);
      } catch (_) { failed(); }
    });
    document.addEventListener('fullscreenchange', update);
    document.addEventListener('webkitfullscreenchange', update);
    update();
  }
  apply(get());
  // Start one transfer at a time. Page editors wait for ot-ready so a
  // retry cannot race their initial configuration reads on Classic.
  async function loadBootAssets() {
    var version = (bootScript && bootScript.getAttribute('data-ot-version')) || '';
    var suffix = version ? '?v=' + encodeURIComponent(version) : '';
    // HTML documents are immutable within one installed web release, just
    // like the shared assets. Carry the release token on every local page
    // link so the ECU can give exact-version navigation a long browser cache.
    // Without this, pages age out after 60 seconds and the Classic repeatedly
    // retransfers up to 110 KiB from LittleFS during ordinary navigation.
    if (version) {
      function versionLocalLinks(root) {
        var links = root.matches && root.matches('a[href]')
          ? [root] : root.querySelectorAll ? root.querySelectorAll('a[href]') : [];
        Array.prototype.forEach.call(links, function (link) {
          var raw = link.getAttribute('href') || '';
          if (!raw || raw.charAt(0) !== '/' || raw.indexOf('//') === 0 || raw.indexOf('?v=') >= 0) return;
          var hashAt = raw.indexOf('#');
          var hash = hashAt >= 0 ? raw.slice(hashAt) : '';
          var path = hashAt >= 0 ? raw.slice(0, hashAt) : raw;
          if (path !== '/' && !/\.html$/.test(path)) return;
          link.setAttribute('href', path + '?v=' + encodeURIComponent(version) + hash);
        });
      }
      versionLocalLinks(document);
      new MutationObserver(function (records) {
        records.forEach(function (record) {
          Array.prototype.forEach.call(record.addedNodes, function (node) {
            // Telemetry replaces text and leaf indicators frequently.
            if (node.nodeType === 1 && node.isConnected && (node.childElementCount || node.localName === 'a')) versionLocalLinks(node);
          });
        });
      }).observe(document.documentElement, { childList: true, subtree: true });
    }
    function installCss(text) {
      if (!text) return;
      var workspaceStart = text.indexOf('/* OT_CONFIG_WORKSPACE\n');
      if (workspaceStart !== -1) {
        var workspace = document.querySelector('style[data-ot-config-workspace]');
        if (workspace && !workspace.textContent.trim()) {
          var cssStart = text.indexOf('\n', workspaceStart) + 1;
          workspace.textContent = text.slice(cssStart, text.indexOf('*/', cssStart));
        }
        text = text.slice(0, workspaceStart);
      }
      var style = document.createElement('style');
      style.setAttribute('data-ot-shared-css', 'true');
      style.textContent = text;
      document.head.appendChild(style);
    }
    function installScript(text, marker) {
      if (!text) return;
      var script = document.createElement('script');
      script.setAttribute(marker, 'true');
      script.textContent = text;
      document.head.appendChild(script);
    }
    const read = window.OTReadAsset;
    installCss(await read('/style.css' + suffix));
    installScript(await read('/ui_dialog.js' + suffix), 'data-ot-dialog');
    if (!window.OTDialog) throw Error('Dialog script unavailable');
    if (bootScript.hasAttribute('data-ot-app')) {
      installScript(await read('/app.js' + suffix), 'data-ot-shared-app');
      if (!window.OTSaveConfigPatch) throw Error('Application script unavailable');
    }
    reconcileFromDevice();
    renderPicker(document.getElementById('appearance-picker'));
    initializeFullscreen();
    setupNavigation(document.querySelector('nav'));
    var activePage = document.querySelector('nav a.active');
    if (activePage) {
      activePage.setAttribute('aria-current', 'page');
      var nav = activePage.closest('nav');
      var linkBounds = activePage.getBoundingClientRect();
      var navBounds = nav.getBoundingClientRect();
      if (linkBounds.right > navBounds.right) nav.scrollLeft += linkBounds.right - navBounds.right + 8;
    }
    document.documentElement.classList.add('ot-theme-ready');
    document.body.inert = false;
    document.dispatchEvent(new Event('ot-ready'));
  }
  // Five destinations. Setup holds the pages used to describe the engine, in
  // the order they are normally completed. The original links are moved, never
  // copied, so navigation guards and the current-page state keep working.
  function setupNavigation(nav) {
    if (!nav || nav.classList.contains('ot-nav')) return;
    var paths={Dashboard:'M4 4h7v9H4zM15 4h5v5h-5zM15 13h5v7h-5zM4 17h7v3H4z',Setup:'M4 7h16M4 17h16M8 4v6m8 4v6',Tools:'M14 5a5 5 0 0 1 6-2l-4 4 2 2 4-4a5 5 0 0 1-7 7L6 21a2 2 0 0 1-3-3l10-9z',Log:'M4 20V4m0 16h16M7 15l4-6 4 3 5-7',System:'M4 5h16v6H4zM4 14h16v6H4zM8 8h.1M8 17h.1'};
    var main=['Dashboard','Tools','Log','System'], group=['Hardware','Calibration','Controllers','Safety','Sequence'];
    function icon(name) {
      var svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox','0 0 24 24');
      svg.setAttribute('aria-hidden','true');
      var path=document.createElementNS(svg.namespaceURI,'path');
      path.setAttribute('d',paths[name]);
      svg.appendChild(path);
      return svg;
    }
    function make(tag,cls) {var el=document.createElement(tag);el.className=cls;return el;}
    var byName={};
    Array.from(nav.querySelectorAll('a')).forEach(function(a){byName[a.textContent.trim()]=a;});
    if (!byName.Controllers) return;
    var safety=byName.Safety=document.createElement('a');
    safety.href=byName.Controllers.getAttribute('href').replace('controllers.html','safety.html');
    safety.textContent='Safety';
    safety.title='Limits, shutdowns and lost signals';
    if(location.pathname==='/safety.html'){
      byName.Controllers.classList.remove('active');
      safety.className='active';
      document.title='OpenTurbine — Safety';
    }
    if (main.concat(group).some(function(n){return !byName[n];})) return;
    main.forEach(function(n){byName[n].prepend(icon(n));});
    var current=safety.className ? safety : nav.querySelector('a.active');
    var title=make('span','ot-page-name'), bar=make('div','ot-links'), more=make('button','ot-more');
    var panel=make('div',''), shade=make('div','ot-shade'), mode=make('span','ot-mode'), stop=make('button','ot-stop');
    title.setAttribute('aria-hidden','true');
    title.textContent=current ? current.textContent.trim() : '';
    more.type=stop.type='button';
    more.append(icon('Setup'),'Setup');
    panel.id='ot-more-pages';
    panel.setAttribute('role','group');
    panel.setAttribute('aria-label','Setup pages');
    group.forEach(function(n){panel.appendChild(byName[n]);});
    main.forEach(function(n){bar.appendChild(byName[n]);});
    byName.Dashboard.after(more);
    nav.classList.add('ot-nav');
    nav.prepend(title,bar);
    nav.append(mode,stop,shade,panel);
    document.documentElement.classList.add('ot-has-nav');
    // Setup pages keep their siblings in view as a row. Setup in the phone's
    // bottom bar opens the same links as a menu on every page.
    var inSetup=panel.contains(current);
    function show(open){
      more.setAttribute('aria-expanded',String(open));
      shade.hidden=!open;
      if(inSetup)panel.classList.toggle('ot-sheet',open);else panel.hidden=!open;
    }
    if (inSetup) {
      document.documentElement.classList.add('ot-in-setup');
      more.classList.add('active');
    }
    more.setAttribute('aria-controls',panel.id);
    show(false);
    more.onclick=function(){
      if(inSetup&&shade.hidden&&getComputedStyle(bar).position!=='fixed')scrollTo({top:0,behavior:'smooth'});
      else show(shade.hidden);
    };
    shade.onclick=function(){show(false);more.focus();};
    document.addEventListener('focusin',function(e){if(!shade.hidden&&!panel.contains(e.target)&&e.target!==more)show(false);});
    document.addEventListener('keydown',function(e){if(e.key==='Escape'&&!shade.hidden){show(false);more.focus();}});
    window.addEventListener('pagehide',function(){show(false);});
    // Every page already polls the engine state. Show it in one fixed place,
    // with STOP beside it whenever the engine is starting or running.
    var names={STANDBY:'Standby',STARTUP:'Starting',RUNNING:'Running',SHUTDOWN:'Stopping',FAULT:'Fault'};
    var stopInView=false, active=false;
    function drawStop(){stop.hidden=!active||stopInView;mode.hidden=stopInView;}
    window.OTShowMode=function(value){
      if(!names[value])return;
      if(mode.dataset.mode!==value){
        mode.dataset.mode=value;
        mode.textContent=names[value];
        stop.disabled=false;
      }
      active=value==='STARTUP'||value==='RUNNING';
      drawStop();
    };
    stop.textContent='Stop';
    stop.setAttribute('aria-label','Stop engine');
    stop.onclick=function(){
      stop.disabled=true;
      window.OTRepeatCommand('/api/stop',{method:'POST',signal:AbortSignal.timeout(2500)}).then(function(r){return r.ok?r.json():null;}).then(function(d){
        if(!d||d.ok!==true)throw Error();
      }).catch(function(){
        stop.disabled=false;
        window.alert('STOP unconfirmed. Check the ECU state or use physical STOP.');
      });
    };
    var pageStop=document.getElementById('btn-stop');
    if(pageStop&&window.IntersectionObserver)new IntersectionObserver(function(e){stopInView=e[e.length-1].isIntersecting;drawStop();}).observe(pageStop);
    drawStop();
  }

  // Shared short-viewport controls: all persistent save bars use one policy.
  function initializeScrollControls() {
    if (window.OTScrollControls) return;
    var bar = document.querySelector('.save-bar,.seq-save-bar');
    if (!bar) return;
    var workspace = document.querySelector('.cfg-workspace');
    var saveHandle = document.createElement('button');
    saveHandle.type = 'button'; saveHandle.className = 'ot-save-handle';
    bar.classList.add('ot-managed-save');
    document.body.appendChild(saveHandle);
    var modalSelector='.ot-dialog-overlay,.save-recap-backdrop,.registry-add-backdrop,#block-picker-dlg,#custom-dlg,[role="dialog"][aria-modal="true"]';
    var last = window.scrollY, distance = 0, direction = 0, revealedUntil = 0;
    function dirty() { return bar.classList.contains('is-dirty'); }
    var manualOpen = false;
    function reveal() {
      if (!autoScrollControls()) return;
      document.body.classList.remove('ot-controls-collapsed');
      revealedUntil = Date.now()+800; distance=0;
    }
    function needsAttention() {
      // A disabled Save button may mean validation failed, not that a save is
      // running. In particular, "review before saving" must still compact.
      var progress = Array.from(bar.querySelectorAll('.save-msg,.save-status,#save-status')).some(function(el){
        return /^\s*(?:saving|uploading|rebooting|restarting)(?:\s*(?:…|\.{3}|$)|\s+\d)/i.test(el.textContent);
      });
      return progress || !!bar.querySelector('[data-save-notice]') ||
        /failed|error|could not|cannot save|warning:/i.test(bar.textContent);
    }
    function pinned() {
      var active=document.activeElement;
      // Mouse/touch buttons retain focus after a click; that must not pin the
      // bars indefinitely. Preserve keyboard focus and active text editing.
      var editing=active && active.matches('input,select,textarea,[contenteditable="true"]');
      if (active && ((active!==bar && bar.contains(active) && (editing || active.matches(':focus-visible'))) || workspace && workspace.contains(active) && editing)) return true;
      if (needsAttention()) return true;
      return Array.from(document.querySelectorAll(modalSelector)).some(function(el){return el.getClientRects().length && getComputedStyle(el).visibility!=='hidden';});
    }
    function update() {
      var manual = !autoScrollControls();
      var short = manual || window.innerHeight <= 1000;
      saveHandle.textContent = dirty() ? 'Unsaved changes · Show save controls' : 'Show save controls';
      if (manual) saveHandle.textContent = manualOpen ? 'Hide controls' : (dirty() ? 'Unsaved changes · Show controls' : 'Show controls');
      saveHandle.setAttribute('aria-expanded', String(manual ? manualOpen : !document.body.classList.contains('ot-controls-collapsed')));
      document.body.classList.toggle('ot-manual-controls',manual);
      document.body.classList.toggle('ot-short-controls',short);
      document.body.classList.toggle('ot-has-unsaved',dirty());
      document.body.classList.toggle('ot-save-attention',needsAttention());
      document.documentElement.style.setProperty('--ot-save-space',(bar.offsetHeight+16)+'px');
      if (manual) {
        document.body.classList.toggle('ot-controls-collapsed', !manualOpen);
        return;
      }
      if (!short || pinned() || window.scrollY<32) {
        document.body.classList.remove('ot-controls-collapsed');distance=0;
      }
    }
    function scroll() {
      var y=Math.max(0,window.scrollY), delta=y-last; last=y;
      var next=delta>0?1:delta<0?-1:direction;
      if (next!==direction) {distance=0;direction=next;}
      distance+=Math.abs(delta);
      update();
      if (autoScrollControls() && distance>=48 && Date.now()>revealedUntil && !pinned() && window.innerHeight<=1000 && y>80) {
        document.body.classList.toggle('ot-controls-collapsed',direction>0); distance=0;
      }
    }
    saveHandle.onclick=function(){
      if (!autoScrollControls()) { manualOpen=!manualOpen; update(); return; }
      reveal();bar.setAttribute('tabindex','-1');bar.focus({preventScroll:true});
    };
    document.addEventListener('focusin',function(e){if(bar.contains(e.target)||workspace&&workspace.contains(e.target))reveal();else if(e.target.closest(modalSelector))update();});
    window.addEventListener('scroll',scroll,{passive:true});
    window.addEventListener('resize',function(){reveal();last=window.scrollY;update();},{passive:true});
    window.addEventListener('hashchange',reveal);
    document.querySelectorAll(modalSelector).forEach(function(el){new MutationObserver(update).observe(el,{attributes:true,attributeFilter:['style','class']});});
    if(window.ResizeObserver)new ResizeObserver(function(){requestAnimationFrame(update);}).observe(bar);
    new MutationObserver(update).observe(bar,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['class','disabled','data-save-notice']});
    window.OTScrollControls={reveal:reveal,refresh:function(){manualOpen=false;update();}};
    window.addEventListener('storage',function(e){if(e.key==='ot_auto_scroll_controls'){manualOpen=false;update();}});
    update();
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',initializeScrollControls,{once:true});
  else initializeScrollControls();
  window.OTBoot = loadBootAssets();
})();
