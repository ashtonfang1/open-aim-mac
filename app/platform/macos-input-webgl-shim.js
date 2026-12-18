/**
 * Step 2 (open-aim macOS port): Main-World Input, Pointer-Lock, Retina DPR &
 * WebGL2 / ANGLE Metal Compatibility Shim.
 *
 * Injected into the page's main world before game scripts run (via preload
 * webFrame.executeJavaScript, with dom-ready fallback). Idempotent.
 */
(function installOpenVaimMacStep2Shim(globalScope) {
  'use strict';

  const win = globalScope || (typeof window !== 'undefined' ? window : null);
  if (!win || win.__openVaimMacStep2Active) {
    return win && win.__openVaimMacStep2Api;
  }

  // Allow automated verification on non-macOS test runners when __OPENVAIM_FORCE_MAC_SHIM__ is set.
  const isMacUserAgent = Boolean(
    win.__OPENVAIM_FORCE_MAC_SHIM__ ||
    (typeof navigator !== 'undefined' && /Mac|Darwin/i.test(navigator.platform || navigator.userAgent || ''))
  );
  if (!isMacUserAgent) {
    return null;
  }

  win.__openVaimMacStep2Active = true;

  const DPR_STORAGE_KEY = 'openvaim.mac.dprMode';
  const VALID_DPR_MODES = {
    performance: 1.0, // 1:1 logical pixels — maximum competitive FPS on Retina displays
    balanced: 1.5,    // Default: crisp crosshair & edges at ~56% of 2x Retina GPU fill cost
    native: Infinity  // Full 2.0x+ native Retina pixel density
  };

  const state = {
    dprMode: 'balanced',
    nativeDevicePixelRatio: Number(win.devicePixelRatio) || 1,
    rawUnadjustedSupported: null,
    pointerLockFallbacks: 0,
    lastPointerLockAt: -Infinity,
    warpSpikesFiltered: 0,
    trackpadInertiaWheelFiltered: 0,
    webglContextsTuned: 0,
    heldKeyCodes: new Map()
  };

  // Load persisted Retina DPR mode preference.
  try {
    const saved = win.localStorage && win.localStorage.getItem(DPR_STORAGE_KEY);
    if (saved && Object.prototype.hasOwnProperty.call(VALID_DPR_MODES, saved)) {
      state.dprMode = saved;
    }
  } catch (_) {}

  // ---------------------------------------------------------------------------
  // 1. Retina devicePixelRatio Smart Cap
  // ---------------------------------------------------------------------------
  const nativeDprDescriptor = Object.getOwnPropertyDescriptor(win, 'devicePixelRatio');
  const readNativeDpr = () => {
    if (nativeDprDescriptor && typeof nativeDprDescriptor.get === 'function') {
      const val = Number(nativeDprDescriptor.get.call(win));
      if (val > 0) return val;
    }
    return state.nativeDevicePixelRatio || 1;
  };

  function computeEffectiveDpr(rawDpr, mode) {
    const cap = VALID_DPR_MODES[mode] !== undefined ? VALID_DPR_MODES[mode] : 1.5;
    if (!Number.isFinite(cap)) return rawDpr;
    return Math.min(rawDpr, cap);
  }

  try {
    Object.defineProperty(win, 'devicePixelRatio', {
      configurable: true,
      enumerable: true,
      get() {
        const raw = readNativeDpr();
        state.nativeDevicePixelRatio = raw;
        return computeEffectiveDpr(raw, state.dprMode);
      }
    });
  } catch (_) {
    // Leave native DPR if host environment froze window.devicePixelRatio.
  }

  function setDprMode(nextMode) {
    if (!Object.prototype.hasOwnProperty.call(VALID_DPR_MODES, nextMode)) {
      return state.dprMode;
    }
    state.dprMode = nextMode;
    try {
      if (win.localStorage) win.localStorage.setItem(DPR_STORAGE_KEY, nextMode);
    } catch (_) {}
    // Notify Three.js resize listeners so renderer.setPixelRatio(window.devicePixelRatio) updates live.
    try {
      if (typeof win.Event === 'function' && typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new win.Event('resize'));
        win.dispatchEvent(new win.CustomEvent('openvaim:mac-dpr-changed', {
          detail: { dprMode: state.dprMode, effectiveDpr: win.devicePixelRatio, nativeDpr: readNativeDpr() }
        }));
      }
    } catch (_) {}
    return state.dprMode;
  }

  // ---------------------------------------------------------------------------
  // 2. Pointer Lock `unadjustedMovement: true` Safe Fallback
  // ---------------------------------------------------------------------------
  const ElementProto = win.Element && win.Element.prototype;
  if (ElementProto && typeof ElementProto.requestPointerLock === 'function' && !ElementProto.__openvaimMacPatched) {
    const origRequestPointerLock = ElementProto.requestPointerLock;

    ElementProto.requestPointerLock = function macSafeRequestPointerLock(options) {
      const wantsUnadjusted = Boolean(options && typeof options === 'object' && options.unadjustedMovement);

      // If we already proved this Chromium build on macOS rejects unadjustedMovement,
      // skip straight to standard requestPointerLock() with zero rejection latency.
      if (wantsUnadjusted && state.rawUnadjustedSupported === false) {
        state.pointerLockFallbacks += 1;
        const cleanOpts = Object.assign({}, options);
        delete cleanOpts.unadjustedMovement;
        const hasRemainingKeys = Object.keys(cleanOpts).length > 0;
        return hasRemainingKeys
          ? origRequestPointerLock.call(this, cleanOpts)
          : origRequestPointerLock.call(this);
      }

      try {
        const result = arguments.length > 0
          ? origRequestPointerLock.call(this, options)
          : origRequestPointerLock.call(this);

        if (result && typeof result.then === 'function') {
          return result.then(
            (val) => {
              if (wantsUnadjusted) state.rawUnadjustedSupported = true;
              return val;
            },
            (err) => {
              const errName = (err && err.name) || '';
              if (wantsUnadjusted && (errName === 'NotSupportedError' || errName === 'TypeError' || /not supported/i.test(String(err && err.message)))) {
                state.rawUnadjustedSupported = false;
                state.pointerLockFallbacks += 1;
                return origRequestPointerLock.call(this);
              }
              throw err;
            }
          );
        }

        if (wantsUnadjusted && state.rawUnadjustedSupported === null) {
          state.rawUnadjustedSupported = true;
        }
        return result;
      } catch (syncErr) {
        const errName = (syncErr && syncErr.name) || '';
        if (wantsUnadjusted && (errName === 'NotSupportedError' || errName === 'TypeError' || /not supported/i.test(String(syncErr && syncErr.message)))) {
          state.rawUnadjustedSupported = false;
          state.pointerLockFallbacks += 1;
          return origRequestPointerLock.call(this);
        }
        throw syncErr;
      }
    };
    ElementProto.__openvaimMacPatched = true;
  }

  // ---------------------------------------------------------------------------
  // 3. Pointer-Lock Acquisition Warp Spike Filter & Coalesced Event Safety
  // ---------------------------------------------------------------------------
  const nowMs = () => (win.performance && typeof win.performance.now === 'function'
    ? win.performance.now()
    : Date.now());

  const doc = win.document;
  const isPointerLocked = () => Boolean(doc && doc.pointerLockElement);

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('pointerlockchange', () => {
      if (doc.pointerLockElement) {
        state.lastPointerLockAt = nowMs();
        state._warpFilteredThisLock = false;
      }
    }, true);

    // Capture-phase guard against macOS Quartz single-frame cursor-recenter warp spikes
    // emitted within the first 35ms of entering pointer lock.
    const filterInitialLockWarp = (event) => {
      if (!isPointerLocked() || state._warpFilteredThisLock) return;
      const elapsed = nowMs() - state.lastPointerLockAt;
      if (elapsed < 0 || elapsed > 35) return;

      const mx = Number(event.movementX) || 0;
      const my = Number(event.movementY) || 0;
      const thresholdX = Math.max(220, (Number(win.innerWidth) || 1280) * 0.35);
      const thresholdY = Math.max(180, (Number(win.innerHeight) || 720) * 0.35);

      if (Math.abs(mx) >= thresholdX || Math.abs(my) >= thresholdY) {
        state._warpFilteredThisLock = true;
        state.warpSpikesFiltered += 1;
        if (typeof event.stopImmediatePropagation === 'function') {
          event.stopImmediatePropagation();
        }
      }
    };

    win.addEventListener('mousemove', filterInitialLockWarp, true);
    win.addEventListener('pointermove', filterInitialLockWarp, true);

    // -------------------------------------------------------------------------
    // 4. Trackpad Momentum Tail Guard While Aiming (Weapon-Wheel Protection)
    // -------------------------------------------------------------------------
    // Discrete mouse wheels emit stepped notches (typically |deltaY| >= 12 or deltaMode === 1).
    // macOS trackpads emit a 600ms inertia decay tail of tiny pixel deltas (|deltaY| < 4)
    // that otherwise rapidly cycles weapons while pointer-locked.
    let lastWheelAllowedAt = -Infinity;
    win.addEventListener('wheel', (event) => {
      if (!isPointerLocked()) return;
      const isPixelMode = event.deltaMode === 0;
      const absY = Math.abs(Number(event.deltaY) || 0);
      const absX = Math.abs(Number(event.deltaX) || 0);
      const mag = Math.max(absY, absX);
      if (!isPixelMode) return; // Line/page stepped gaming mouse wheel: zero delay!

      if (mag > 0 && mag < 4.5) {
        state.trackpadInertiaWheelFiltered += 1;
        event.preventDefault();
        if (typeof event.stopImmediatePropagation === 'function') {
          event.stopImmediatePropagation();
        }
        return;
      }

      // For trackpad two-finger flicks (pixel mode, moderate delta), enforce a 110ms
      // weapon-cycle cooldown while leaving discrete high-delta mouse notches instant.
      if (mag < 28) {
        const t = nowMs();
        if (t - lastWheelAllowedAt < 110) {
          state.trackpadInertiaWheelFiltered += 1;
          event.preventDefault();
          if (typeof event.stopImmediatePropagation === 'function') {
            event.stopImmediatePropagation();
          }
          return;
        }
        lastWheelAllowedAt = t;
      }
    }, { capture: true, passive: false });

    // -------------------------------------------------------------------------
    // 5. macOS Stuck Movement Key Cleanup on Command-Chord / Focus Loss
    // -------------------------------------------------------------------------
    // On macOS AppKit/Chromium, holding W/A/S/D and pressing Command (Meta) or
    // Cmd+Tab swallows the subsequent keyup event, leaving the player walking forever.
    const releaseAllTrackedKeys = () => {
      if (state.heldKeyCodes.size === 0) return;
      const entries = Array.from(state.heldKeyCodes.values());
      state.heldKeyCodes.clear();
      if (typeof win.KeyboardEvent !== 'function') return;
      for (const info of entries) {
        try {
          const syntheticUp = new win.KeyboardEvent('keyup', {
            key: info.key,
            code: info.code,
            keyCode: info.keyCode,
            which: info.keyCode,
            bubbles: true,
            cancelable: true
          });
          (doc.activeElement || doc).dispatchEvent(syntheticUp);
          win.dispatchEvent(syntheticUp);
        } catch (_) {}
      }
    };

    win.addEventListener('keydown', (event) => {
      if (!event || !event.code) return;
      if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
        // When Command goes down while movement keys are held in-round, macOS will not
        // fire keyup for non-modifier keys released before Command is lifted.
        if (isPointerLocked() && state.heldKeyCodes.size > 0) {
          releaseAllTrackedKeys();
        }
        return;
      }
      if (!event.metaKey) {
        state.heldKeyCodes.set(event.code, {
          key: event.key || '',
          code: event.code,
          keyCode: event.keyCode || 0
        });
      }
    }, true);

    win.addEventListener('keyup', (event) => {
      if (!event || !event.code) return;
      state.heldKeyCodes.delete(event.code);
      if (event.code === 'MetaLeft' || event.code === 'MetaRight') {
        releaseAllTrackedKeys();
      }
    }, true);

    win.addEventListener('blur', releaseAllTrackedKeys);
    doc.addEventListener('visibilitychange', () => {
      if (doc.hidden) releaseAllTrackedKeys();
    });
  }

  // Ensure PointerEvent.prototype.getCoalescedEvents exists so high-polling input loops never throw.
  if (win.PointerEvent && win.PointerEvent.prototype && typeof win.PointerEvent.prototype.getCoalescedEvents !== 'function') {
    win.PointerEvent.prototype.getCoalescedEvents = function fallbackCoalescedEvents() {
      return [this];
    };
  }

  // ---------------------------------------------------------------------------
  // 6. WebGL2 / ANGLE Metal High-Performance Context Tuning
  //    (Covers both HTMLCanvasElement and OffscreenCanvas!)
  // ---------------------------------------------------------------------------
  function patchCanvasGetContext(CanvasCtor) {
    if (!CanvasCtor || !CanvasCtor.prototype || typeof CanvasCtor.prototype.getContext !== 'function') {
      return;
    }
    if (CanvasCtor.prototype.__openvaimMacWebglPatched) return;

    const origGetContext = CanvasCtor.prototype.getContext;
    CanvasCtor.prototype.getContext = function macTunedGetContext(contextType, contextAttributes) {
      if (contextType === 'webgl2' || contextType === 'webgl' || contextType === 'experimental-webgl') {
        const attrs = (contextAttributes && typeof contextAttributes === 'object')
          ? Object.assign({}, contextAttributes)
          : {};
        if (!attrs.powerPreference) {
          attrs.powerPreference = 'high-performance';
        }
        state.webglContextsTuned += 1;
        return origGetContext.call(this, contextType, attrs);
      }
      return arguments.length > 1
        ? origGetContext.call(this, contextType, contextAttributes)
        : origGetContext.call(this, contextType);
    };
    CanvasCtor.prototype.__openvaimMacWebglPatched = true;
  }

  patchCanvasGetContext(win.HTMLCanvasElement);
  patchCanvasGetContext(win.OffscreenCanvas);

  // ---------------------------------------------------------------------------
  // 7. Overscroll Rubber-Band CSS Guard
  // ---------------------------------------------------------------------------
  function injectOverscrollGuardCss() {
    if (!doc || !doc.head || doc.getElementById('openvaim-macos-step2-css')) return;
    const style = doc.createElement('style');
    style.id = 'openvaim-macos-step2-css';
    style.textContent = [
      'html, body {',
      '  overscroll-behavior: none !important;',
      '  -webkit-user-drag: none;',
      '}'
    ].join('\n');
    doc.head.appendChild(style);
  }

  if (doc) {
    if (doc.head) {
      injectOverscrollGuardCss();
    } else if (typeof doc.addEventListener === 'function') {
      doc.addEventListener('DOMContentLoaded', injectOverscrollGuardCss, { once: true });
    }
  }

  const api = {
    getState() {
      return {
        dprMode: state.dprMode,
        effectiveDpr: win.devicePixelRatio,
        nativeDpr: readNativeDpr(),
        rawUnadjustedSupported: state.rawUnadjustedSupported,
        pointerLockFallbacks: state.pointerLockFallbacks,
        warpSpikesFiltered: state.warpSpikesFiltered,
        trackpadInertiaWheelFiltered: state.trackpadInertiaWheelFiltered,
        webglContextsTuned: state.webglContextsTuned
      };
    },
    getDprMode() {
      return state.dprMode;
    },
    setDprMode
  };

  win.__openVaimMacStep2Api = api;
  return api;
})(typeof globalThis !== 'undefined' ? globalThis : window);
