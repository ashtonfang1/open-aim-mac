/**
 * Step 2 (open-aim macOS port): Zero-Round-Overhead macOS Display, Input &
 * VALORANT RiotUserSettings.ini Import Drawer.
 *
 * Design rules matching open-aim's architecture (`page-watch.js` / `player-tools.js`):
 *  - Completely dormant (hidden, zero intervals, zero RAF, zero observers) while
 *    pointer lock is active in a round.
 *  - Toggled on demand in the Lobby via `Option+Command+M` (`Alt+Meta+KeyM`) or
 *    via `window.__openVaimMacPanel.toggle()`, and adds a compact "macOS" button
 *    into the top lobby bar or player-tools container if present.
 */
(function installOpenVaimMacPanel(globalScope) {
  'use strict';

  const win = globalScope || (typeof window !== 'undefined' ? window : null);
  if (!win || !win.document || win.__openVaimMacPanel) return;

  const isMac = Boolean(
    win.__OPENVAIM_FORCE_MAC_SHIM__ ||
    (typeof navigator !== 'undefined' && /Mac|Darwin/i.test(navigator.platform || navigator.userAgent || ''))
  );
  if (!isMac) return;

  const doc = win.document;
  const PANEL_ID = 'openvaim-mac-tuning-drawer';
  const PILL_ID = 'openvaim-mac-lobby-pill';

  let isOpen = false;

  function getMacBridge() {
    return win.openVaimMac || null;
  }

  function getShimApi() {
    return win.__openVaimMacStep2Api || null;
  }

  function closePanel() {
    isOpen = false;
    const el = doc.getElementById(PANEL_ID);
    if (el) el.style.display = 'none';
  }

  async function refreshDiagnostics() {
    const diagEl = doc.getElementById('openvaim-mac-diag-line');
    if (!diagEl) return;

    const shimState = getShimApi() ? getShimApi().getState() : null;
    const bridge = getMacBridge();
    let displayInfo = null;
    if (bridge && typeof bridge.getDisplayInfo === 'function') {
      try {
        displayInfo = await bridge.getDisplayInfo();
      } catch (_) {}
    }

    const hz = (displayInfo && displayInfo.displayFrequency) ? `${displayInfo.displayFrequency}Hz` : 'Auto Hz';
    const arch = (displayInfo && displayInfo.arch) || (bridge && bridge.arch) || 'macOS';
    const dprText = shimState
      ? `DPR ${Number(shimState.effectiveDpr).toFixed(2)}x (native ${Number(shimState.nativeDpr).toFixed(2)}x)`
      : `DPR ${Number(win.devicePixelRatio || 1).toFixed(2)}x`;
    const rawStatus = shimState
      ? (shimState.rawUnadjustedSupported === true
          ? 'Raw pointer: active'
          : (shimState.rawUnadjustedSupported === false ? 'Pointer lock: macOS standard (disable OS pointer accel)' : 'Pointer lock: ready'))
      : 'Pointer lock: ready';

    diagEl.textContent = `${arch} • ${hz} • ${dprText} • ${rawStatus}`;

    // Sync active buttons
    if (shimState) {
      doc.querySelectorAll('[data-mac-dpr]').forEach((btn) => {
        const active = btn.getAttribute('data-mac-dpr') === shimState.dprMode;
        btn.style.background = active ? '#ff4655' : 'rgba(255,255,255,0.08)';
        btn.style.borderColor = active ? '#ff4655' : 'rgba(255,255,255,0.16)';
      });
    }
    if (displayInfo) {
      doc.querySelectorAll('[data-mac-fsmode]').forEach((btn) => {
        const active = btn.getAttribute('data-mac-fsmode') === displayInfo.fullscreenMode;
        btn.style.background = active ? '#ff4655' : 'rgba(255,255,255,0.08)';
        btn.style.borderColor = active ? '#ff4655' : 'rgba(255,255,255,0.16)';
      });
    }
  }

  function ensurePanelDom() {
    let drawer = doc.getElementById(PANEL_ID);
    if (drawer) return drawer;

    drawer = doc.createElement('div');
    drawer.id = PANEL_ID;
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-label', 'openVaim macOS Settings');
    drawer.style.cssText = [
      'position:fixed',
      'top:56px',
      'right:18px',
      'width:360px',
      'max-width:calc(100vw - 36px)',
      'z-index:2147483640',
      'background:rgba(15, 20, 28, 0.96)',
      'border:1px solid rgba(255, 70, 85, 0.45)',
      'border-radius:10px',
      'padding:14px 16px',
      'color:#ece8e1',
      'font:12.5px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
      'box-shadow:0 18px 42px rgba(0,0,0,0.55)',
      'display:none',
      'user-select:none'
    ].join(';');

    const btnStyle = [
      'flex:1',
      'padding:6px 8px',
      'border-radius:6px',
      'border:1px solid rgba(255,255,255,0.16)',
      'background:rgba(255,255,255,0.08)',
      'color:#fff',
      'font-size:11.5px',
      'font-weight:600',
      'cursor:pointer'
    ].join(';');

    drawer.innerHTML = [
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">',
      '  <strong style="font-size:13.5px;letter-spacing:0.03em;color:#fff;">macOS Input &amp; Display Tuning</strong>',
      '  <button type="button" id="openvaim-mac-close" style="background:none;border:none;color:#9aa4b2;font-size:16px;cursor:pointer;padding:2px 6px;">&times;</button>',
      '</div>',
      '<div id="openvaim-mac-diag-line" style="font-size:11px;color:#9aa4b2;margin-bottom:12px;">Detecting display &amp; input...</div>',

      '<div style="margin-bottom:11px;">',
      '  <div style="font-size:11.5px;font-weight:600;margin-bottom:5px;color:#cbd5e1;">Retina Render Scale (WebGL2 Fill Rate)</div>',
      '  <div style="display:flex;gap:6px;">',
      `    <button type="button" data-mac-dpr="performance" style="${btnStyle}">1.0x Max FPS</button>`,
      `    <button type="button" data-mac-dpr="balanced" style="${btnStyle}">1.5x Balanced</button>`,
      `    <button type="button" data-mac-dpr="native" style="${btnStyle}">2.0x Retina</button>`,
      '  </div>',
      '</div>',

      '<div style="margin-bottom:11px;">',
      '  <div style="font-size:11.5px;font-weight:600;margin-bottom:5px;color:#cbd5e1;">Fullscreen Behavior (F11 / &#8963;&#8984;F)</div>',
      '  <div style="display:flex;gap:6px;">',
      `    <button type="button" data-mac-fsmode="simple-borderless" style="${btnStyle}">Instant (Esc-Safe)</button>`,
      `    <button type="button" data-mac-fsmode="native-space" style="${btnStyle}">macOS Space</button>`,
      '  </div>',
      '</div>',

      '<div style="display:flex;gap:6px;margin-bottom:10px;">',
      `  <button type="button" id="openvaim-mac-fs-toggle" style="${btnStyle}">Toggle Fullscreen</button>`,
      `  <button type="button" id="openvaim-mac-import-ini" style="${btnStyle};background:rgba(255,70,85,0.22);border-color:rgba(255,70,85,0.6);">Import RiotUserSettings.ini</button>`,
      '</div>',

      '<div id="openvaim-mac-status-msg" style="font-size:11px;color:#94a3b8;">',
      '  Tip: For 1:1 raw VALORANT aim on macOS, turn off <em>Pointer acceleration</em> in System Settings &rarr; Mouse &rarr; Advanced. Shortcut: &#8997;&#8984;M.',
      '</div>'
    ].join('');

    doc.body.appendChild(drawer);

    drawer.querySelector('#openvaim-mac-close').addEventListener('click', closePanel);

    drawer.querySelectorAll('[data-mac-dpr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-mac-dpr');
        const shim = getShimApi();
        if (shim) shim.setDprMode(mode);
        refreshDiagnostics();
      });
    });

    drawer.querySelectorAll('[data-mac-fsmode]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const mode = btn.getAttribute('data-mac-fsmode');
        const bridge = getMacBridge();
        if (bridge && typeof bridge.setFullscreenMode === 'function') {
          await bridge.setFullscreenMode(mode);
        }
        refreshDiagnostics();
      });
    });

    drawer.querySelector('#openvaim-mac-fs-toggle').addEventListener('click', async () => {
      const bridge = getMacBridge();
      if (bridge && typeof bridge.toggleFullScreen === 'function') {
        await bridge.toggleFullScreen();
        refreshDiagnostics();
      }
    });

    drawer.querySelector('#openvaim-mac-import-ini').addEventListener('click', async () => {
      const statusEl = drawer.querySelector('#openvaim-mac-status-msg');
      const bridge = getMacBridge();
      if (!bridge || typeof bridge.pickValorantIni !== 'function') {
        statusEl.textContent = 'VALORANT .ini bridge unavailable (ensure Step 1 is applied).';
        return;
      }
      const res = await bridge.pickValorantIni();
      if (res && res.ok) {
        statusEl.style.color = '#4ade80';
        statusEl.textContent = 'Staged RiotUserSettings.ini! Open Settings -> Import from VALORANT to apply.';
      } else if (res && !res.canceled) {
        statusEl.style.color = '#f87171';
        statusEl.textContent = res.reason || 'Could not stage RiotUserSettings.ini.';
      }
    });

    return drawer;
  }

  function togglePanel() {
    if (doc.pointerLockElement) return;
    const drawer = ensurePanelDom();
    isOpen = !isOpen;
    drawer.style.display = isOpen ? 'block' : 'none';
    if (isOpen) {
      refreshDiagnostics();
    }
  }

  function attachLobbyPillIfPresent() {
    if (!doc.body || doc.getElementById(PILL_ID)) return true;
    // The real open-aim lobby bar is `.es-bar` inside `.hall-topnav > .hall-topnav-right`.
    // Attach to the persistent right cluster, because syncBar() rebuilds `.es-bar` children.
    const hostBar = doc.querySelector('.hall-topnav > .hall-topnav-right, .hall-topnav-right, .es-bar, .lobby-bar, #lobby-bar, [data-lobby-bar], .player-tools-header');
    if (!hostBar) return false;

    const pill = doc.createElement('button');
    pill.id = PILL_ID;
    pill.type = 'button';
    pill.textContent = 'macOS';
    pill.title = 'macOS Display, Input & VALORANT .ini Tools (Option+Cmd+M)';
    pill.style.cssText = [
      'margin-left:8px',
      'padding:4px 9px',
      'border-radius:6px',
      'border:1px solid rgba(255,70,85,0.45)',
      'background:rgba(15,20,28,0.75)',
      'color:#ece8e1',
      'font-size:11.5px',
      'font-weight:600',
      'cursor:pointer'
    ].join(';');
    pill.addEventListener('click', togglePanel);
    hostBar.appendChild(pill);
    return true;
  }

  function watchForLobbyPill() {
    if (attachLobbyPillIfPresent()) return;
    if (typeof win.MutationObserver !== 'function' || !doc.documentElement) return;
    const observer = new win.MutationObserver(() => {
      if (attachLobbyPillIfPresent()) observer.disconnect();
    });
    observer.observe(doc.documentElement, { childList: true, subtree: true });
    win.setTimeout(() => observer.disconnect(), 60000);
  }

  // Close automatically whenever pointer lock engages (entering a round).
  doc.addEventListener('pointerlockchange', () => {
    if (doc.pointerLockElement && isOpen) {
      closePanel();
    }
  });

  // Keyboard shortcut in lobby: Option + Command + M (`Alt + Meta + KeyM`)
  win.addEventListener('keydown', (event) => {
    if (doc.pointerLockElement) return;
    if (event.metaKey && event.altKey && !event.ctrlKey && event.code === 'KeyM') {
      event.preventDefault();
      togglePanel();
    } else if (isOpen && event.key === 'Escape') {
      closePanel();
    }
  });

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', watchForLobbyPill, { once: true });
  } else {
    watchForLobbyPill();
  }

  win.__openVaimMacPanel = {
    open() {
      if (!isOpen) togglePanel();
    },
    close: closePanel,
    toggle: togglePanel,
    refresh: refreshDiagnostics
  };
})(typeof globalThis !== 'undefined' ? globalThis : window);
