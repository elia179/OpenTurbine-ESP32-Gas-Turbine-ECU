let _engineFileRestoreBusy = false;
let _engineFileBackupBusy = false;
let _engineFileBackupNoticeTimer;
let _factoryResetPending = false;
window.addEventListener('ot-setup-change', () => {
  if (!window.OTConnectedEcuId()) return;
  try {
    if (sessionStorage.getItem('ot_restore_verified') !== window.OTConnectedEcuId()) return;
    window._otRestoredEngineVerified = true;
    sessionStorage.removeItem('ot_restore_verified');
  } catch (_) {}
});
// ── Dev Mode toggle ───────────────────────────────────────────
// ── Live sensor badge helpers ─────────────────────────────────
// Map from field key → function that returns badge text from telemetry data
function liveSensorFitted(d, telemetryKey, sensorKey, hwFlatKey) {
  if (d && d[telemetryKey] !== undefined) return !!d[telemetryKey];
  const hw = hwCfg || {};
  const sensors = hw.sensors || {};
  return !!(sensors[sensorKey]?.enabled || hw[hwFlatKey] || hw[telemetryKey]);
}
const LIVE_BADGE_KEYS = {
  'rpm_limit': d => liveSensorFitted(d, 'has_n1', 'n1_rpm', 'has_n1_rpm') && d.n1 !== undefined
    ? 'live: ' + fmtInt(d.n1) + ' RPM' : null,
  'n2_rpm_limit': d => liveSensorFitted(d, 'has_n2', 'n2_rpm', 'has_n2_rpm') && d.n2 !== undefined
    ? 'live: ' + fmtInt(d.n2) + ' RPM' : null,
  'tot_limit': d => liveSensorFitted(d, 'has_tot', 'tot', 'has_tot') && d.tot !== undefined
    ? 'live: ' + toDispTemp(Number(d.tot)).toFixed(1) + '\u00a0' + dispTempUnit() : null,
  'sf_tit': d => liveSensorFitted(d, 'has_tit', 'tit', 'has_tit') && d.tit !== undefined
    ? 'live: ' + toDispTemp(Number(d.tit)).toFixed(1) + '\u00a0' + dispTempUnit() : null,
  'oil_rm': d => liveSensorFitted(d, 'has_oil_press', 'oil_press', 'has_oil_press') && d.oil !== undefined
    ? 'live: ' + toDispPress(Number(d.oil)).toFixed(2) + '\u00a0' + dispPressUnit() : null,
  'oil_mm': d => liveSensorFitted(d, 'has_oil_press', 'oil_press', 'has_oil_press') && d.oil !== undefined
    ? 'live: ' + toDispPress(Number(d.oil)).toFixed(2) + '\u00a0' + dispPressUnit() : null,
};

function injectLiveBadges() {
  Object.keys(LIVE_BADGE_KEYS).forEach(key => {
    const inp = document.getElementById('cf-' + key);
    if (!inp) return;
    const field = inp.closest('.cfg-field');
    if (!field) return;
    const labelEl = field.querySelector('.cfg-label');
    if (!labelEl || labelEl.querySelector('.live-val')) return; // already injected
    const span = document.createElement('span');
    span.className = 'live-val';
    span.id = 'live-' + key;
    span.textContent = '';
    labelEl.appendChild(span);
  });
}

let liveFuelMappingMinimum = '';
let liveFuelMappingControllerId;
function updateLiveBadges(d) {
  const minimum = d.main_fuel_mapping_minimum;
  liveFuelMappingMinimum = Number.isFinite(minimum) && minimum >= 0
    ? String(Math.round(minimum * 1000) / 10) : '';
  liveFuelMappingControllerId = d.main_fuel_mapping_controller_id;
  document.querySelectorAll('[data-idle-mapping-value]').forEach(input => {
    const value = Number(input.dataset.idleMappingValue) === liveFuelMappingControllerId ? liveFuelMappingMinimum : '';
    if (input.value !== value) input.value = value;
  });
  Object.entries(LIVE_BADGE_KEYS).forEach(([key, fn]) => {
    const el = document.getElementById('live-' + key);
    if (!el) return;
    const text = fn(d);
    el.textContent = text || '';
  });
}

// ── Compact telemetry integration — track locked state ──────
let configTelemetryInstallAttempts = 0;
let lockShown = null;
function installConfigTelemetryExtension() {
const _base = window.applyData;
if (typeof _base !== 'function') {
  // The shared bootstrap loads app.js from the ECU before ot-ready. On a
  // cold/mobile connection that synchronous asset request can finish after
  // this page listener. Retry briefly instead of permanently missing the live
  // mode/lock extension for the lifetime of the page.
  if (configTelemetryInstallAttempts++ < 100)
    setTimeout(installConfigTelemetryExtension, 25);
  return;
}
if (_base._configExtended) return;
window.applyData = function(d) {
  const merged = _base(d);
  if (!merged) return;
  d = merged;
  updateLiveBadges(d);
  runtimeMode = d.mode || 'STANDBY';
  runtimeDevMode = !!d.dev_mode;
  const liveRun = !configLockedBy(d) && runtimeMode === 'RUNNING';
  const liveChanged = liveRun !== runtimeLiveTuning;
  runtimeLiveTuning = liveRun;
  const locked = configLockedBy(d);
  if (locked !== isLocked && cfg.profile_id) {
    isLocked = locked;
    // The first telemetry frame can arrive after the user starts editing.
    // A lock-status refresh must never discard those page-owned changes.
    if (!_cfgDirty) {
      renderForm();
      _applyAllVisibility();
      _clearDirty();
      applyView();
      hookValidation();
      revealConfigDeepLink();
    }
    const saveButton = document.getElementById('btn-save');
    if (saveButton) saveButton.disabled = _cfgSavePending || locked || !_cfgDirty;
    showSettingsLock();
    runValidation();
  }

  // RC/PWM input capability from the current hardware topology.
  if (d.rc_pwm_active !== undefined && d.rc_pwm_active !== rcPwmActive) {
    rcPwmActive = !!d.rc_pwm_active;
    applyRcPwmVisibility();
  }

  // Governor / glow / safety-ext / starter-assist flags from hardware telemetry
  let extChanged = false;
  if (d.has_governor !== undefined && !!d.has_governor !== _hasGovernorCfg) {
    _hasGovernorCfg = !!d.has_governor; extChanged = true;
  }
  if (d.has_pulsed_starter_assist !== undefined && !!d.has_pulsed_starter_assist !== _hasStarterSupportCfg) {
    _hasStarterSupportCfg = !!d.has_pulsed_starter_assist; extChanged = true;
  }
  const hasSafetyExt = !!(hasRegistryInput('oil_temperature','battery_voltage','fuel_pressure','tit','n1_speed'));
  if (hasSafetyExt !== _hasSafetyExtCfg) {
    _hasSafetyExtCfg = hasSafetyExt; extChanged = true;
  }
  // Show/hide TIT limit field based on whether TIT sensor is fitted
  if (d.has_tit !== undefined) {
    const titField = document.getElementById('field-sf-tit');
    if (titField) setCfgFieldVisibleByElement(titField, hasRegistryInput('tit'));
  }
  if (extChanged) { applyExtSectionVisibility(); applyHwConditions(); }
// OT_CONTROLLERS_ONLY_BEGIN
  applyDeveloperLiveFields();
// OT_CONTROLLERS_ONLY_END
  if (liveChanged || locked !== lockShown) { lockShown = locked; showSettingsLock(); }

  // Lock badge
  const badge = document.getElementById('cfg-lock-badge');
  if (badge) {
    if (runtimeMode === 'STARTUP' || runtimeMode === 'SHUTDOWN') {
      badge.textContent  = 'Read-only (engine active)';
      badge.style.color  = 'var(--dim)';
    } else if (liveRun) {
      badge.textContent  = 'Limited live tuning';
      badge.style.color  = 'var(--dim)';
    } else if (locked) {
      badge.textContent  = 'Locked';
      badge.style.color  = 'var(--dim)';
    } else {
      badge.textContent  = 'Editable';
      badge.style.color  = 'var(--green)';
    }
    badge.hidden=badge.textContent==='Editable';
  }

  // Loop diagnostics and factory reset / restore button state
  updateLoopDiagnostics(d);
  const frBtn = document.getElementById('btn-factory-reset');
  if (frBtn) frBtn.disabled = _factoryResetPending || !['STANDBY', 'FAULT'].includes(runtimeMode);
  if (CONFIG_SURFACE === 'system') updateEngineFileButtons();

  // Dev Mode button label
};
window.applyData._configExtended = true;
// app.js is injected by the shared page bootstrap. Its compact
// can deliver the first complete frame before this page-specific listener runs.
// Replay the already merged snapshot immediately so mode locks, fitted-feature
// visibility, and live badges are correct on the first rendered frame rather
// than waiting for the next telemetry interval.
if (typeof _lastData !== 'undefined' && _lastData) window.applyData(_lastData);
// Controllers and System do not hold a live telemetry stream merely to learn the ECU mode.
// Prime the compact status state now; the shared 3 s status heartbeat keeps it
// current while this page remains open.
pollStatusHeartbeat();
if (CONFIG_SURFACE === 'system') {
  // Let the two configuration documents finish before polling diagnostics.
  let leaving = false;
  window.addEventListener('ot:navigation-prepare', () => { leaving = true; });
  window.addEventListener('pageshow', () => { leaving = false; });
  const refresh = () => {
    if (!leaving && cfg.profile_id && hwCfg.profile_id && !_cfgSavePending && !_engineFileRestoreBusy && !_engineFileBackupBusy)
      pollSystemTelemetry();
  };
  setInterval(refresh, 2000);
  document.addEventListener('ot:config-loaded', refresh, {once:true});
}
}
document.addEventListener('ot-ready', installConfigTelemetryExtension, { once:true });

function updateLoopDiagnostics(d) {
  if (!d) return;
  const fmtMs = v => Number.isFinite(v) ? v.toFixed(3) + ' ms' : '-';
  const fmtInt = v => Number.isFinite(v) ? v.toLocaleString() : '-';
  const setValue = (id, key, format) => {
    // The shared status heartbeat contains mode and lock state but deliberately
    // omits loop diagnostics. Preserve the last valid diagnostics sample when
    // that partial frame arrives instead of flashing every value back to '-'.
    if (d[key] === undefined || d[key] === null) return;
    const value = Number(d[key]);
    if (!Number.isFinite(value)) return;
    const el = document.getElementById(id);
    if (el) el.textContent = format(value);
  };
  setValue('diag-loop-hz', 'loop_hz', value => value.toFixed(1) + ' Hz');
  setValue('diag-loop-period', 'loop_period_ms', value => value.toFixed(2) + ' ms');
  setValue('diag-loop-period-max', 'loop_period_max_ms', fmtMs);
  setValue('diag-loop-avg', 'loop_exec_avg_ms', fmtMs);
  setValue('diag-loop-max', 'loop_exec_max_ms', fmtMs);
  setValue('diag-loop-overruns', 'loop_overrun_count', fmtInt);
  setValue('diag-loop-count', 'loop_counter', fmtInt);
  setValue('diag-loop-sensors', 'loop_sensors_ms', fmtMs);
  setValue('diag-loop-sequencer', 'loop_sequencer_ms', fmtMs);
  setValue('diag-loop-controllers', 'loop_controllers_ms', fmtMs);
  setValue('diag-loop-actuators', 'loop_actuators_ms', fmtMs);
  setValue('diag-loop-logging', 'loop_logging_ms', fmtMs);
  setValue('diag-loop-led', 'loop_led_ms', fmtMs);
  const hz = Number(d.loop_hz);
  const stateEl = document.getElementById('loop-diag-state');
  if (stateEl && Number.isFinite(hz) && hz > 0) {
    // Compare with the saved target, not an unsaved edit.
    const target = Number(_fieldSnap['cf-tm_lh']);
    const keepsUp = !(target > 0) || hz >= target * .9;
    const color = keepsUp ? 'var(--green)' : 'var(--yellow)';
    stateEl.textContent = keepsUp ? 'Keeps up' : 'Below target';
    stateEl.style.color = stateEl.style.borderColor = color;
    const note = document.getElementById('loop-diag-note');
    if (note) note.hidden = keepsUp;
  }
}
window.updateLoopDiagnostics = updateLoopDiagnostics;

// OT_SYSTEM_ONLY_BEGIN
async function factoryReset() {
  if (_factoryResetPending) return;
  if (typeof runtimeMode !== 'undefined' && runtimeMode !== 'STANDBY' && runtimeMode !== 'FAULT') {
    alert('Factory reset is only permitted in STANDBY or FAULT.');
    return;
  }
  const draftWarning = _cfgDirty ? '\n\nUnsaved System edits will also be discarded.' : '';
  if (!await OTDialog.confirm('⚠ Factory Reset\n\nThis will permanently ERASE:\n• Engine settings and sequences\n• Hardware assignments\n• All calibration\n• Wi-Fi password\n• Event and session logs\n\nDownload a complete engine file first if you may need this setup.' + draftWarning, {
    title: 'Factory reset this ECU?', confirmText: 'Continue', danger: true
  })) return;
  const typed = await OTDialog.prompt('Type RESET to erase this ECU and reboot with built-in defaults.', {
    title: 'Final factory-reset confirmation', confirmText: 'Erase and reset', placeholder: 'RESET'
  });
  if (typed !== 'RESET') {
    alert('Factory reset cancelled. Nothing was erased.');
    return;
  }
  if (!systemMaintenanceAllowed()) {
    alert('Factory reset is only permitted in STANDBY or FAULT.');
    return;
  }
  if (_factoryResetPending) return;
  const msg = document.getElementById('factory-reset-msg');
  const btn = document.getElementById('btn-factory-reset');
  const expectedEcu = window.OTConnectedEcuId?.();
  _factoryResetPending = true;
  if (btn) btn.disabled = true;
  if (msg) {
    msg.textContent = 'Waiting for the ECU to confirm the reset…';
    msg.style.color = 'var(--dim)';
    msg.style.display = '';
  }
  const reply = await (async () => {
    const response = await fetch('/api/factory_reset', {method:'POST', signal:AbortSignal.timeout(20000)});
    return {response, data:await response.json()};
  })().catch(() => null);
  if (reply?.response.ok && reply.data?.ok === true) {
    window.OTSetup?.clear(reply.response);
    _clearDirty();
    if (msg) msg.textContent = 'Factory reset accepted. The ECU is restarting.';
    window.OTShowRebootOverlay?.({
      returnPath:'/system.html', expectedEcu,
      message:'Factory reset accepted. The ECU is restarting.',
      detail:'The ECU Wi-Fi name or password may have changed.'
    });
    return;
  }
  _factoryResetPending = false;
  if (btn) btn.disabled = !systemMaintenanceAllowed();
  if (msg) {
    const rejection = reply?.data?.error || reply?.data?.reason ||
      (reply?.data?.ok === false ? 'The ECU rejected the reset.' : '');
    msg.textContent = rejection || 'Reset unconfirmed. Reconnect to the ECU and check its setup before retrying. The Wi-Fi name or password may have changed.';
    msg.style.color = rejection ? 'var(--red)' : 'var(--yellow)';
  }
}

// Limit imports to display settings. Never transfer safety acknowledgements.
function dashboardKeys(profile) {
  return ['ot_dashboard_hidden_cards_v1','ot_dashboard_card_order_v1','ot_dashboard_card_views_v1',
    'ot_units','ot_auto_scroll_controls','ot_theme',
    `ot_dashboard_sparklines_v2:${location.host}:${profile.trim()}:display-ranges-v1`];
}
function dashboardBackup(profile) {
  try { return dashboardKeys(profile).map(key => localStorage.getItem(key)); }
  catch { return undefined; }
}
async function restoreDashboard(input) {
  const file = input.files[0];
  input.value = '';
  if (!file || _engineFileRestoreBusy || _engineFileBackupBusy) return;
  const msg = document.getElementById('cfg-backup-msg');
  try {
    const values = JSON.parse(await file.text())._backup_meta?.dashboard_v1;
    const profile = hwCfg.profile_id;
    const keys = dashboardKeys(profile);
    if (!Array.isArray(values) || values.length !== keys.length ||
        !values.every((v,i) => {
          if (v === null) return true;
          if (typeof v !== 'string' || v.length > 32768) return false;
          if (i === 4) return ['0','1'].includes(v);
          if (i === 5) return /^[a-z]+$/.test(v);
          const x = JSON.parse(v);
          if (i < 2) return Array.isArray(x) && x.every(id=>typeof id==='string');
          return x && typeof x==='object' && !Array.isArray(x) &&
            (i!==3 || [undefined,'C','F'].includes(x.temp) && [undefined,'bar','psi'].includes(x.press));
        })) throw Error('Choose a System backup with dashboard settings.');
    if (!await OTDialog.confirm('Replace this browser’s card sizes, order, hidden cards, detail, units, scales, theme and auto-scroll? Engine settings stay unchanged.',{title:'Restore dashboard only?'})) return;
    const previous = dashboardBackup(profile);
    const apply = data => keys.forEach((key,i)=>data[i]===null ? localStorage.removeItem(key) : localStorage.setItem(key,data[i]));
    try { apply(values); } catch {
      if (previous) apply(previous);
      throw Error('Could not save dashboard settings in this browser.');
    }
    msg.textContent = 'Dashboard restored. Reload any open dashboard tabs.';
    msg.style.color = '';
  } catch (e) {
    msg.textContent = e.message;
    msg.style.color = 'var(--red)';
  }
  msg.style.display = '';
}
function compactEngineFileForRestore(text) {
  const root = JSON.parse(text);
  delete root._backup_meta;
  const registry = root?.hardware?.channel_registry;
  const defaults = {
    pulses_per_unit:1,
    analog_zero_mv:0, analog_mv_per_unit:1000, analog_divider:1,
    digital_threshold_raw:2048, digital_hysteresis_raw:64,
    torque_interface:0, hx711_clk:-1, hx711_scale:1, hx711_zero:0,
    temp_interface:0, spi_clk:-1, spi_cs:-1, spi_miso:-1, spi_mosi:-1,
    tc_type:'K', temp_resolution:10, ntc_beta:3950, ntc_r0:10000,
    ntc_r_fixed:10000, ntc_pullup:true,
    force_safe_on_fault:false, min_run_demand:0,
    // Keep explicit safe demand and PWM timing. Omitting safe demand can
    // change prop-pitch park, and key presence selects custom PWM timing.
    invert:false, pullup:false, pulldown:false,
    has_current:false, current_pin:-1, current_mv_a:100,
    current_zero_v:1.65, current_max_a:0,
    has_flow_monitor:false, minimum_flow_l_min:0
  };
  for (const channel of [...(registry?.inputs || []), ...(registry?.outputs || [])]) {
    if (!channel || typeof channel !== 'object') continue;
    for (const [key, value] of Object.entries(defaults)) {
      if (Object.is(channel[key], value)) delete channel[key];
    }
  }
  return JSON.stringify(root);
}

function updateEngineFileButtons() {
  const busy = _engineFileBackupBusy || _engineFileRestoreBusy;
  const backup = document.getElementById('cfg-backup-btn');
  const restore = document.getElementById('cfg-restore-btn');
  if (backup) backup.disabled = busy;
  if (restore) restore.disabled = busy || !['STANDBY', 'FAULT'].includes(runtimeMode);
}

async function backupConfig() {
  if (_engineFileBackupBusy || _engineFileRestoreBusy) return;
  window._otRestoredEngineVerified = false;
  const expectedEcu = window.OTConnectedEcuId();
  _engineFileBackupBusy = true;
  clearTimeout(_engineFileBackupNoticeTimer);
  updateEngineFileButtons();
  const msg = document.getElementById('cfg-backup-msg');
  const state = document.getElementById('cfg-backup-state');
  if (state) { state.textContent = 'Reading backup…'; state.className = 'tool-state active'; }
  if (msg) msg.style.display = 'none';
  const fetchEngineFile = async () => {
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const cfgRes = await fetch('/api/ecu_config', {cache:'no-store', signal:AbortSignal.timeout(20000)});
        if (!cfgRes.ok) throw new Error('HTTP ' + cfgRes.status);
        return {savedFile:await cfgRes.blob(), ecu:cfgRes.headers.get('X-OpenTurbine-ECU')};
      } catch (error) {
        lastError = error;
        if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 700 * (attempt + 1)));
      }
    }
    throw lastError || new Error('No response');
  };
  return fetchEngineFile()
    .then(async ({savedFile, ecu}) => {
      if (expectedEcu && ecu && ecu !== expectedEcu)
        throw new Error('The connected ECU changed. Reconnect and reload System before downloading a backup.');
      const cfg = await savedFile.text().then(text => JSON.parse(text)).catch(() => null);
      const profileId = cfg?.hardware?.profile_id;
      const complete = typeof profileId === 'string' && profileId.trim() &&
        profileId === cfg?.settings?.profile_id;
      if (!complete) return {blob:savedFile, profilePart:'recovery_', complete:false};
      // Live status only annotates the backup; losing it must not discard a
      // complete engine file that has already been read successfully.
      const sample = await window.OTReadJson('/api/status', {
        withEcu:true, attempts:1, timeoutMs:3000
      }).catch(() => null);
      const live = ecu && sample?.ecu === ecu ? sample.value || {} : {};
      cfg._backup_meta = {
        dashboard_v1: dashboardBackup(profileId),
        timestamp:    new Date().toISOString(),
        fw_version:   live.fw_version || 'unknown',
        profile:      (cfg.hardware || {}).profile_id || 'unknown',
        uptime_s:     live.uptime_s  || 0
      };
      const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
      const profile = String(cfg._backup_meta.profile || 'OpenTurbine')
        .replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'OpenTurbine';
      const profilePart = /^openturbine$/i.test(profile) ? '' : profile + '_';
      return {blob, profilePart, complete:true};
    })
    .then(({blob, profilePart, complete}) => {
      const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const url  = URL.createObjectURL(blob);
      const a    = document.createElement('a');
      a.href     = url;
      a.download = 'OpenTurbine_' + profilePart + ts + '.json';
      a.click();
      URL.revokeObjectURL(url);
      if (state) {
        state.textContent = complete ? 'Download started' : 'Recovery copy started';
        state.className   = complete ? 'tool-state done' : 'tool-state fault';
      }
      if (msg) {
        msg.textContent = complete
          ? 'Download started. Confirm the complete engine file appears in Downloads before relying on it.'
          : 'Recovery copy started. The saved engine file is damaged or incomplete. Keep this copy for diagnosis and use a complete engine file to restore the ECU.';
        msg.style.color = complete ? 'var(--green)' : 'var(--yellow)';
        msg.style.display = '';
      }
      if (complete) _engineFileBackupNoticeTimer = setTimeout(() => {
        // A restore may have started or failed after the backup download.
        // Never clear that newer operation's status or error message.
        if (state?.textContent !== 'Download started') return;
        if (state) {
          state.textContent = 'Ready';
          state.className   = 'tool-state off';
        }
        if (msg) msg.style.display = 'none';
      }, 3000);
    })
    .catch(e => {
      if (state) { state.textContent = 'Error'; state.className = 'tool-state fault'; }
      if (msg) {
        msg.textContent = 'Backup failed: ' + e.message;
        msg.style.color = 'var(--red)';
        msg.style.display = '';
      }
    })
    .finally(() => {
      _engineFileBackupBusy = false;
      updateEngineFileButtons();
    });
}
window.backupConfig = backupConfig;

async function restoreConfig(input) {
  const file = input.files[0];
  if (!file) return;
  if (_engineFileRestoreBusy || _engineFileBackupBusy) { input.value = ''; return; }
  window._otRestoredEngineVerified = false;
  const msg = document.getElementById('cfg-backup-msg');
  const state = document.getElementById('cfg-backup-state');
  if (typeof runtimeMode !== 'undefined' && !['STANDBY', 'FAULT'].includes(runtimeMode)) {
    alert('Engine must be in STANDBY (or FAULT) to restore an engine file.');
    input.value = '';
    return;
  }
  // Own the operation before opening an asynchronous confirmation dialog.
  _engineFileRestoreBusy = true;
  clearTimeout(_engineFileBackupNoticeTimer);
  updateEngineFileButtons();
  const failRestore = (message, unconfirmed = false) => {
    _engineFileRestoreBusy = false;
    if (state) {
      state.textContent = unconfirmed ? 'Unconfirmed' : 'Error';
      state.className = 'tool-state fault';
    }
    if (msg) {
      msg.textContent = (unconfirmed ? '' : 'Restore failed: ') + message;
      msg.style.color = 'var(--red)';
      msg.style.display = '';
    }
    updateEngineFileButtons();
    input.value = '';
  };
  let confirmed = false, incoming, ecu, bootCount;
  try {
    const content = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      const failure = () => reject(new Error('Could not read the engine file. Select the file again to retry.'));
      reader.onerror = reader.onabort = failure;
      reader.onload = () => resolve(reader.result);
      try { reader.readAsText(file); } catch (_) { failure(); }
    });
    try { incoming = JSON.parse(content); }
    catch (_) { throw new Error('Select a valid OpenTurbine engine file (.json).'); }
    if (![incoming?.hardware, incoming?.settings].every(value => value && typeof value === 'object' && !Array.isArray(value)))
      throw new Error('The file must contain hardware and settings.');
    const profile = incoming.hardware.profile_id;
    if (profile && incoming.settings.profile_id && profile !== incoming.settings.profile_id)
      throw new Error('The hardware and settings sections name different engines. Select a complete backup.');
    ecu = window.OTConfigEditor.requireEcu();
    const status = await window.OTReadJson('/api/status', {withEcu:true, timeoutMs:2500, budgetMs:5000});
    if (status.ecu && status.ecu !== ecu) throw new Error('The connected ECU changed. Reload System before restoring.');
    bootCount = status.value.boot_count;
    const board = await window.OTReadJson('/api/device_info', {withEcu:true, attempts:1, timeoutMs:1800}).catch(() => null);
    if (board?.ecu && board.ecu !== ecu) throw new Error('The connected ECU changed. Reload System before restoring.');
    const chip = incoming.hardware.platform === 'esp32s3' ? 'ESP32-S3' :
      incoming.hardware.platform === 'esp32' ? 'ESP32' : '';
    const destination = board?.value?.chip || '';
    const boardInfo = `Engine: ${profile || 'Unknown'}\nBackup board: ${chip || 'Unknown'}\nConnected board: ${destination || 'Unknown'}`;
    const warning = chip && destination && chip !== destination
      ? '\n\nThis backup came from a different chip. Review its GPIO assignments. The ECU validates them before replacing the current setup.' : '';
    const drafts = _cfgDirty ? ' Unsaved System edits will be discarded.' : '';
    confirmed = await OTDialog.confirm(`Restore “${file.name}”?\n\n${boardInfo}${warning}\n\nThis replaces the engine setup and restarts the ECU. Event and session logs are kept.${drafts}`, {
      title: 'Restore complete engine file?', confirmText: 'Restore and reboot', danger: true
    });
  } catch (error) {
    failRestore(error.message);
    return;
  } finally {
    if (!confirmed) {
      _engineFileRestoreBusy = false;
      updateEngineFileButtons();
      input.value = '';
    }
  }
  if (!confirmed) return;
  // Telemetry can change while the confirmation is open.
  if (!['STANDBY', 'FAULT'].includes(runtimeMode)) {
    _engineFileRestoreBusy = false;
    updateEngineFileButtons();
    input.value = '';
    if (state) { state.textContent = 'Blocked'; state.className = 'tool-state fault'; }
    if (msg) {
      msg.textContent = 'Engine must be in STANDBY (or FAULT) to restore an engine file.';
      msg.style.color = 'var(--red)';
      msg.style.display = '';
    }
    return;
  }
  if (state) {
    state.textContent = 'Restoring…';
    state.className   = 'tool-state active';
  }
  if (msg) {
    msg.textContent = 'Sending engine file…';
    msg.style.color = '';
    msg.style.display = '';
  }
  let acknowledged = false;
  try {
    const query = new URLSearchParams({ecu_id:ecu});
    if (Number.isInteger(bootCount)) query.set('boot_count', bootCount);
    const payload = compactEngineFileForRestore(JSON.stringify(incoming));
    const submitted = JSON.parse(payload);
    const send = async () => {
      if (window.OTConfigEditor.requireEcu() !== ecu)
        throw new Error('The connected ECU changed. Reload System before restoring.');
      const response = await fetch('/api/ecu_config?' + query.toString(), {
        method:'POST', headers:{'Content-Type':'application/json'},
        body:payload, signal:AbortSignal.timeout(15000)
      });
      return {response, data:await response.json().catch(() => null)};
    };
    const sendRestore = async () => {
      const reply = await send();
      // Retry only an explicit rejection before the ECU opened the upload.
      if (Number.isInteger(bootCount) && reply.response.status === 503 && reply.data?.retryable === true) {
        if (msg) msg.textContent = 'ECU busy. Retrying the restore…';
        await new Promise(resolve => setTimeout(resolve, 1000));
        return send();
      }
      return reply;
    };
    const reply = await (window.OTWithTelemetryPaused ? window.OTWithTelemetryPaused(sendRestore) : sendRestore())
      .catch(error => {
        if (error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error.name)) return null;
        throw error;
      });
    if (reply && (!reply.response.ok || reply.data?.ok === false)) {
      const detail = reply.data?.detail === 'profile_desc'
        ? 'Engine description must fit within 63 UTF-8 bytes.' : reply.data?.detail;
      throw new Error((reply.data?.error || reply.data?.reason || ('HTTP ' + reply.response.status)) +
        (detail ? ': ' + detail : ''));
    }
    acknowledged = reply?.data?.ok === true;
    const nextName = incoming.hardware.profile_id;
    const nextWifiName = nextName && nextName !== hwCfg?.profile_id ? nextName : '';
    if (acknowledged && !Number.isInteger(bootCount)) {
      window.OTSetup?.clear(reply.response);
      _clearDirty();
      if (state) { state.textContent = 'Saved — ECU restarting…'; state.className = 'tool-state done'; }
      if (msg) msg.textContent = 'Engine file saved. Check the setup after the ECU restarts.';
      window.OTShowRebootOverlay?.({returnPath:'/system.html#system-backup-restore', expectedEcu:ecu, nextWifiName});
      return;
    }
    if (msg) msg.textContent = nextWifiName
      ? `After the restart, connect to Wi-Fi “${nextWifiName}” to verify the engine file.`
      : 'Waiting for the ECU to restart and verify the engine file…';
    const verify = async () => {
      if (!Number.isInteger(bootCount)) return null;
      const deadline = Date.now() + 35000;
      while (Date.now() < deadline) {
        try {
          const status = await window.OTReadJson('/api/status', {withEcu:true, attempts:1, timeoutMs:1800});
          if (status.ecu === ecu && Number.isInteger(status.value.boot_count) &&
              status.value.boot_count !== bootCount && !status.value.restart_pending) {
            if (status.value.config_storage_fault || status.value.profile_match === false) return null;
            const saved = await window.OTReadJson('/api/ecu_config', {withEcu:true, attempts:1, timeoutMs:3500});
            if (saved.ecu === ecu) {
              const {stats, ...settings} = submitted.settings;
              return window.OTStoredFieldsMatch(saved.value?.hardware, submitted.hardware) &&
                window.OTStoredFieldsMatch(saved.value?.settings, settings)
                ? new Response(null, {headers:{'X-OpenTurbine-ECU':ecu}}) : null;
            }
          }
        } catch (_) {} // Reconnect and retry reads only.
        await new Promise(resolve => setTimeout(resolve, 1100));
      }
      return null;
    };
    const verified = await (window.OTWithTelemetryPaused ? window.OTWithTelemetryPaused(verify) : verify());
    if (!verified) {
      failRestore(acknowledged
        ? 'The ECU saved the file, but its loaded setup could not be verified. Reconnect and download the current engine file to check it.'
        : 'Restore outcome is unconfirmed. The file was not sent again. Reconnect and download the current engine file to verify it before retrying.', true);
      return;
    }
    window.OTSetup?.clear(verified);
    _clearDirty();
    // Reload editor values from the verified board before allowing another save.
    try { sessionStorage.setItem('ot_restore_verified', ecu); } catch (_) {}
    history.replaceState(history.state, '', '#system-backup-restore');
    location.reload();
  } catch (error) {
    failRestore(error.message);
  } finally {
    input.value = '';
  }
}
window.restoreConfig = restoreConfig;

let _systemTelemetryInFlight = false;
async function pollSystemTelemetry() {
  if (CONFIG_SURFACE !== 'system' || _systemTelemetryInFlight || document.hidden) return;
  _systemTelemetryInFlight = true;
  try {
    const r = await fetch('/api/loop_diagnostics', { cache: 'no-store', signal:AbortSignal.timeout(2500) });
    if (r.ok) {
      const d = await r.json();
      window._lastSystemData = d;
      updateLoopDiagnostics(d);
    }
  } catch (_) {}
  finally {
    _systemTelemetryInFlight = false;
  }
}

// OT_SYSTEM_ONLY_END
// OT_CONTROLLERS_ONLY_BEGIN
function applyDeveloperLiveFields() {
  const liveRun = runtimeLiveTuning;
  const activeMode = ['STARTUP','RUNNING','SHUTDOWN'].includes(runtimeMode);
  SCHEMA.forEach(section => section.fields.forEach(field => {
    const el = document.getElementById('cf-' + field.key);
    const wrap = el?.closest('.cfg-field');
    if (!el || !wrap) return;
    const fieldLocked = activeMode && !(liveRun && LIVE_CONFIG_KEYS.has(field.key));
    if (fieldLocked) {
      el.dataset.activeLocked = '1';
      wrap.classList.add('feature-unavailable');
      wrap.title = runtimeMode === 'RUNNING'
        ? 'Stop the engine to change this setting.'
        : 'Settings are read-only during ' + runtimeMode + '.';
    } else if (el.dataset.activeLocked) {
      delete el.dataset.activeLocked;
      wrap.classList.remove('feature-unavailable');
      if (wrap.title.startsWith('Stop the engine') || wrap.title.startsWith('Settings are read-only')) wrap.title = '';
    }
    if (liveRun && LIVE_CONFIG_KEYS.has(field.key)) {
      wrap.title = 'Applies live through the existing controller limits.';
      wrap.dataset.appliesLive = '1';
    } else if (wrap.dataset.appliesLive) {
      delete wrap.dataset.appliesLive;
      if (wrap.title === 'Applies live through the existing controller limits.') wrap.title = '';
    }
  }));
  document.querySelectorAll('[data-live-rule]').forEach(field => field.toggleAttribute('data-applies-live', liveRun));
  _refreshDependencyEditability();
  document.getElementById('controller-overview')._otApplyLock?.();
}
// OT_CONTROLLERS_ONLY_END

// ── Oil throttle-map — show map-max only when enabled ────────
function applyOilMapVisibility() {
  const tmCb   = document.getElementById('cf-oil_tm');
  const mxWrap = document.getElementById('field-oil_mx');
  if (!tmCb || !mxWrap) return;
  const mxEl = document.getElementById('cf-oil_mx');
  function sync() {
    const hwAvailable = !_fieldIsHardwareInactive(tmCb.closest('.cfg-field'));
    const enabled = hwAvailable && !!tmCb.checked && !isLocked;
    mxWrap.style.display = '';
    mxWrap.dataset.logicalDisabled = tmCb.checked ? '0' : '1';
    mxWrap.title = !hwAvailable
      ? 'Oil pressure sensor is not configured in Hardware. Enable an oil pressure sensor to unlock Full-Throttle Oil Pressure.'
      : tmCb.checked
      ? 'Oil map maximum pressure at full throttle.'
      : 'Disabled because Increase Oil Pressure with Throttle is off. Turn it on to unlock Full-Throttle Oil Pressure.';
    if (mxEl) mxEl.disabled = !enabled;
    _refreshDependencyEditability();
  }
  tmCb.addEventListener('change', sync);
  sync();
}

// ── AB ignition method — conditional field visibility ─────────
function applyAbIgnitionParamVisibility() {
  const utEl = document.getElementById('cf-ab_ut');
  const fmEl = document.getElementById('cf-ab_fm');
  const useTorch  = utEl ? utEl.checked : false;
  const flameMode = fmEl ? parseInt(fmEl.value) : 2;
  function showF(key, show) {
    setCfgFieldHardHidden(key, !show);
    setCfgFieldVisible(key, show);
  }
  showF('ab_tpct', useTorch);
  showF('ab_tms',  useTorch);
  const guardMode = Number(document.getElementById('cf-ab_tgm')?.value ?? cfg?.afterburner?.torch_guard_mode ?? 0);
  showF('ab_tgm', useTorch);
  showF('ab_ttl', useTorch && guardMode === 1);
  showF('ab_tr',   flameMode === 1);
  showF('ab_tw',   flameMode === 1);
  showF('ab_ams',  flameMode === 2);
  showF('ab_fld',  flameMode === 0 || flameMode === 3);
  applyView();
}

function _cfgShowField(key, show) {
  setCfgFieldHardHidden(key, !show);
  setCfgFieldVisible(key, show);
}

function applyFlameoutRelightVisibility() {
  const flSrc = parseInt(document.getElementById('cf-sf_fs')?.value || '0', 10);
  const rlTriggerSrc = parseInt(document.getElementById('cf-rl_ts')?.value || '0', 10);
  const rlSrc = parseInt(document.getElementById('cf-rl_cs')?.value || '0', 10);
  const hasFlame = hasRegistryInput('flame');
  const hasN1 = hasRegistryInput('n1_speed');
  const hasTot = hasRegistryInput('tot');
  const hasTit = hasRegistryInput('tit');
  const hasEgt = hasTot || hasTit;
  const autoFlameSrc = hasFlame ? 1 : (hasN1 ? 2 : (hasEgt ? 3 : 0));
  const effFl = flSrc || autoFlameSrc;
  const effTrigger = rlTriggerSrc || autoFlameSrc;
  const effRl = rlSrc || effTrigger;
  _cfgShowField('sf_fn', effFl === 2);
  _cfgShowField('sf_eb', effFl === 3);
  _cfgShowField('sf_ef', effFl === 3);
  _cfgShowField('rl_tb', effTrigger === 3);
  _cfgShowField('rl_tf', effTrigger === 3);
  _cfgShowField('rl_cr', effTrigger === 2 || effRl === 2);
  _cfgShowField('rl_tr', effRl === 3);
  applyView();
}

// ── RC PWM section — show only when RC PWM is active ─────────
let rcPwmActive = false;
function applyRcPwmVisibility() {
  const sec = document.getElementById('rc-pwm-section');
  if (sec) {
    sec.dataset.forceHidden = rcPwmActive ? '0' : '1';
    sec.style.display = '';
  }
}

// ── AB sections — show only when hasAfterburner ───────────────
let hasAfterburnerCfg = false;
function applyAbCfgVisibility() {
  const ids = ['ab-ign-section','ab-flame-section','ab-run-section','ab-protection-section'];
  ids.forEach(id => {
    const sec = document.getElementById(id);
    if (sec) {
      sec.dataset.forceHidden = hasAfterburnerCfg ? '0' : '1';
      sec.style.display = '';
    }
  });
}

// ── Safety-ext / Governor / Glow / StarterAssist sections — show when hardware fitted ──
let _hasGovernorCfg = false, _hasSafetyExtCfg = false, _hasStarterSupportCfg = false;
function refreshFeatureCachesFromHardware() {
  const a = hwCfg.actuators || {};
  hasAfterburnerCfg = hasActualAfterburnerHardware();
  _hasGovernorCfg = !!hwCfg.controllers?.governor;
  const starterDriver = Number(registryOutputByPurpose('starter')?.driver);
  _hasStarterSupportCfg = !!(hasRegistryOutput('starter') && starterDriver !== 4 && hasRegistryInput('n1_speed'));
  // AB servo-PWM input uses the same shared RC failsafe timeout, so an
  // AB-only RC setup must still see the RC Input section.
  const registrySignalInput = (hwCfg.channel_registry?.inputs || []).some(input =>
    registryChannelInstalled(input) && [3, 7].includes(Number(input.driver)));
  const abRcPwm = !!(hasAfterburnerCfg &&
    (hwCfg.ab_trigger?.input_rc_pwm && (hwCfg.ab_trigger?.input_pin ?? -1) >= 0));
  rcPwmActive = !!(Number(registryInputByPurpose('throttle')?.driver) === 3 ||
                   Number(registryInputByPurpose('idle')?.driver) === 3 ||
                   registrySignalInput || abRcPwm);
  _hasSafetyExtCfg = !!(
    hasRegistryInput('tit') || hasRegistryInput('oil_temperature') ||
    hasRegistryInput('fuel_pressure') || hasRegistryInput('battery_voltage') ||
    hasRegistryInput('n1_speed')
  );
}
function applyExtSectionVisibility() {
  const anyExt = _hasSafetyExtCfg;
  const safetyExtSec = document.getElementById('safety-ext-section');
  if (safetyExtSec) { safetyExtSec.dataset.forceHidden = anyExt ? '0' : '1'; safetyExtSec.style.display = ''; }

  const govSec = document.getElementById('governor-cfg-section');
  if (govSec) { govSec.dataset.forceHidden = _hasGovernorCfg ? '0' : '1'; govSec.style.display = ''; }

  const supportSec = document.getElementById('starter-support-section');
  if (supportSec) { supportSec.dataset.forceHidden = _hasStarterSupportCfg ? '0' : '1'; supportSec.style.display = ''; }
}

// ── Hardware-conditional visibility ──────────────────────
// Loaded from /api/hardware at boot — hides sections/fields that don't apply
// to the fitted hardware without requiring the user to manage them.
let hwCfg = {};

function registryChannelInstalled(channel) {
  if (!channel || channel.installed === false) return false;
  const driver = Number(channel.driver);
  if (driver >= 8 && driver <= 11) {
    const address = Number(channel.i2c_address);
    const validAddress = driver === 10 ? address === 0x2A
      : (driver === 8 || driver === 11) ? address >= 0x20 && address <= 0x27
      : driver === 9 && address >= 0x10 && address <= 0x17;
    return validAddress && Number(channel.device_channel) >= 0;
  }
  const tempInterface = Number(channel.temp_interface || 0);
  if (tempInterface >= 1 && tempInterface <= 3) {
    return Number(channel.spi_clk) >= 0 && Number(channel.spi_cs) >= 0 &&
      Number(channel.spi_miso) >= 0 && (tempInterface !== 3 || Number(channel.spi_mosi) >= 0);
  }
  return Number(channel.pin) >= 0;
}
function registryInputByPurpose(...purposes) {
  const wanted = new Set(purposes.map(String));
  return (hwCfg.channel_registry?.inputs || []).find(channel =>
    registryChannelInstalled(channel) && wanted.has(String(channel.purpose || channel.id || '')));
}
function registryOutputByPurpose(...purposes) {
  const wanted = new Set(purposes.map(String));
  return (hwCfg.channel_registry?.outputs || []).find(channel =>
    registryChannelInstalled(channel) && !String(channel.mirror_of || '') &&
    wanted.has(String(channel.purpose || channel.id || '')));
}
// OT_CONTROLLERS_ONLY_BEGIN
function hasMonitoredOilFlowInputs(){
  return (hwCfg.channel_registry?.outputs||[]).some(output=>registryChannelInstalled(output)&&output.has_flow_monitor&&
    ((output.purpose==='oil_pump'&&hasRegistryInput('oil_flow'))||(output.purpose==='scavenge_pump'&&hasRegistryInput('scavenge_flow'))));
}
// OT_CONTROLLERS_ONLY_END
function hasRegistryInput(...purposes) { return !!registryInputByPurpose(...purposes); }
function hasRegistryOutput(...purposes) { return !!registryOutputByPurpose(...purposes); }
function hasActualAfterburnerHardware(hw = hwCfg) {
  return hasRegistryOutput('ab_igniter', 'ab_pump', 'ab_valve');
}

function applyHwConditions() {
  const hasOilPress    = hasRegistryInput('oil_pressure');
  const hasN1          = hasRegistryInput('n1_speed');
  const hasN2          = hasRegistryInput('n2_speed');
  const hasTot         = hasRegistryInput('tot');
  const hasTit         = hasRegistryInput('tit');
  const hasClusterSerial = !!hwCfg.mavlink?.enabled;
// OT_CONTROLLERS_ONLY_BEGIN
  const a  = hwCfg.actuators  || {};
  const hasOilTemp     = hasRegistryInput('oil_temperature');
  const hasFuelPress   = hasRegistryInput('fuel_pressure');
  const hasBattVolt    = hasRegistryInput('battery_voltage');
  const hasFlame       = hasRegistryInput('flame');
  const hasP1          = hasRegistryInput('p1_pressure');
  const hasP2          = hasRegistryInput('p2_pressure');
  const hasTorque      = hasRegistryInput('torque');
  const hasAB          = hasActualAfterburnerHardware();
  const hasAbFlame     = !!(hasAB && hasRegistryInput('ab_flame'));
  const abTriggerSource = Number(hwCfg.ab_trigger?.source ?? hwCfg.abTriggerSource ?? 0);
  const savedAbPumpSource = Number(getPath(cfg, ['afterburner', 'pump_control_mode']) ?? 0);
  const hasAbInput     = !!(hasAB && (hasRegistryInput('ab_command') ||
    ((hwCfg.ab_trigger?.input_pin ?? -1) >= 0 &&
     (abTriggerSource === 3 || savedAbPumpSource === 2))));
  const hasIgniter     = hasRegistryOutput('igniter');
  const hasIgniter2    = hasRegistryOutput('ab_igniter');
  const hasAbIgniter   = !!(hasAB && hasIgniter2);
  const hasThrottleOut = hasRegistryOutput('main_fuel');
  const hasThrottleInput = hasRegistryInput('throttle');
  const hasOilPump     = hasRegistryOutput('oil_pump');
  const oilPumpChannel = registryOutputByPurpose('oil_pump');
  const hasOilPumpCurrent = !!(a.oil_pump?.has_current || oilPumpChannel?.has_current);
  const hasStarter     = hasRegistryOutput('starter');
  const hasFuelSol     = hasRegistryOutput('fuel_shutoff');
  const hasPropPitch   = hasRegistryOutput('prop_pitch');
  const hasGlowPlug    = hasRegistryOutput('glow_plug');
  const hasFuelPump2   = hasRegistryOutput('fuel_pump');
  const hasCoolFan     = hasRegistryOutput('cooling_fan');
  const hasAirstarter  = hasRegistryOutput('air_starter');
  const hasOilScavenge = hasRegistryOutput('scavenge_pump');
  const hasMonitoredOilFlow=hasMonitoredOilFlowInputs();
  const hasBleedValve  = hasRegistryOutput('bleed_valve');
  const hasStarterEn   = hasRegistryOutput('starter_enable');
  const hasAbSol       = !!(hasAB && hasRegistryOutput('ab_valve'));
  const hasAbPump      = !!(hasAB && hasRegistryOutput('ab_pump'));
  const hasAbFuelHardware = hasAbSol || hasAbPump;
  const mainFuelChannel = registryOutputByPurpose('main_fuel');
  const driverIsOnOff = driver => [4,11].includes(Number(driver));
  const driverIsProportional = driver => [5,6].includes(Number(driver));
  const hasMeteringFuel = !!mainFuelChannel && driverIsProportional(mainFuelChannel.driver);
  const hasDynamicIdle = !!(hwCfg.controllers?.dynamic_idle &&
    hasMeteringFuel && (hasN1 || hasN2 || hasP1 || hasP2));
  const hasGovernorRequested = !!hwCfg.controllers?.governor;
  const registryPropPitch = registryOutputByPurpose('prop_pitch');
  const hasPitchAuthority = hasPropPitch && (driverIsOnOff(registryPropPitch?.driver) || driverIsProportional(registryPropPitch?.driver));
  const hasProportionalPropPitch = hasPropPitch && driverIsProportional(registryPropPitch?.driver);
  const hasGovernorControl = hasMeteringFuel || hasPitchAuthority;
  const hasGovernor = hasGovernorRequested && hasN2 && hasGovernorControl;
  const actuatorPurposes = {
    throttle: 'main_fuel', starter: 'starter', oil_pump: 'oil_pump', fuel_sol: 'fuel_shutoff',
    prop_pitch: 'prop_pitch', glow_plug: 'glow_plug', fuel_pump2: 'fuel_pump', cool_fan: 'cooling_fan',
    airstarter_sol: 'air_starter', oil_scavenge_pump: 'scavenge_pump', bleed_valve: 'bleed_valve',
    starter_en: 'starter_enable', ab_sol: 'ab_valve', ab_pump: 'ab_pump'
  };
  const actuatorType = key => {
    const driver = Number(registryOutputByPurpose(actuatorPurposes[key] || key)?.driver);
    return driverIsOnOff(driver) ? 2 : (driver === 5 ? 1 : (driver === 6 ? 0 : NaN));
  };
  const isOnOffType = key => Number(actuatorType(key)) === 2;

// OT_CONTROLLERS_ONLY_END
  function showField(key, show) {
    setCfgFieldVisible(key, show);
  }

  function ghostField(key, available, reason) {
    const el = document.getElementById('cf-' + key);
    const wrap = el?.closest('.cfg-field');
    if (!el || !wrap) return;
    if (!wrap.dataset.baseTitle) {
      const label = wrap.querySelector('.cfg-label')?.textContent?.trim() || '';
      const desc = wrap.querySelector('.cfg-desc')?.textContent?.trim() || wrap.getAttribute('title') || '';
      wrap.dataset.baseTitle = desc ? (label ? label + ': ' + desc : desc) : '';
    }
    wrap.dataset.hardwareUnavailable = available ? '0' : '1';
    wrap.dataset.inactiveReason = available ? '' : reason;
    if (!available) {
      wrap.title = reason;
    } else if (el.type === 'checkbox' && !el.checked) {
      const unlockHints = {
        oil_tm: 'Turn this on to unlock Full-Throttle Oil Pressure and make the oil-pressure target rise with throttle.',
        rl_en: 'Turn this on to run the independent automatic-relight detector and ignition attempt.',
        ab_ut: 'Turn this on to unlock torch fuel-spike duration and EGT cut settings.',
        ab_ui: 'Turn this on to fire the dedicated afterburner igniter during AB ignition.'
      };
      wrap.title = unlockHints[key] || wrap.dataset.baseTitle || '';
    } else {
      wrap.title = wrap.dataset.baseTitle || '';
    }
  }

// OT_CONTROLLERS_ONLY_BEGIN
  function ghostSectionByTitle(title, available, reason) {
    const sec = Array.from(document.querySelectorAll('.cfg-section'))
      .find(s => s.dataset.section === title);
    if (!sec) return;
    sec.dataset.hardwareUnavailable = available ? '0' : '1';
    sec.dataset.inactiveReason = available ? '' : reason;
    sec.title = available ? '' : reason;
  }

  function ghostSelectOption(key, value, available, reason) {
    const el = document.getElementById('cf-' + key);
    const opt = el?.querySelector(`option[value="${value}"]`);
    if (!opt) return;
    if (!opt.dataset.baseLabel) opt.dataset.baseLabel = opt.textContent;
    opt.dataset.hardwareUnavailable = available ? '0' : '1';
    opt.dataset.inactiveReason = available ? '' : reason;
    if (el && !available && String(el.value) === String(value)) {
      const wrap = el.closest('.cfg-field');
      if (wrap) wrap.title = reason;
    }
  }

  // ── Oil system: hide pressure-control fields when no sensor ──────────────
  // Without a sensor the closed-loop controller does not run; direct pump
  // output during startup and shutdown is configured on the Sequence page.
  const oilPressFields = ['oil_rm','oil_tm','oil_mm','oil_mx','oil_as','oil_mp','oa_db','oil_fd','oil_fp'];
  oilPressFields.forEach(k =>
    ghostField(k, hasOilPress, 'Oil pressure sensor is not configured in Hardware. Enable an oil pressure sensor to unlock closed-loop oil pressure settings.'));
  ghostField('oil_ufd', hasMonitoredOilFlow,
    'No pump has flow monitoring enabled with its matching flow-meter input in Hardware.');
  ghostField('oil_ufs', hasMonitoredOilFlow,
    'Configure and enable a pump flow monitor in Hardware before allowing low flow to request shutdown.');
  const oilMpEl  = document.getElementById('cf-oil_mp');
  if (oilMpEl) {
    const label = oilMpEl.closest('.cfg-field')?.querySelector('.cfg-label');
    if (label) label.textContent = 'Controller Minimum Duty %';
  }
  // Oil Target remains unavailable without pressure feedback; Advanced may
  // display it ghosted as reference, but it must never become editable.

  // Show/hide a no-sensor note inside the oil-pressure controller section.
  let oilNote = document.getElementById('hw-oil-no-sensor-note');
  if (!hasOilPress) {
    if (!oilNote) {
      oilNote = document.createElement('div');
      oilNote.id = 'hw-oil-no-sensor-note';
      oilNote.style.cssText = 'font-size:.8rem;color:var(--yellow);background:rgba(255,196,0,.07);border:1px solid rgba(255,196,0,.3);border-radius:5px;padding:.35rem .65rem;margin:.15rem 0 .45rem;line-height:1.5;grid-column:1/-1';
      oilNote.textContent = 'No oil pressure sensor — closed-loop running-pressure settings are inactive. Set startup oil-pump duty in Sequence > Build Oil Pressure.';
      // Insert after the oil-pressure controller title.
      const oilGrid = oilMpEl?.closest('.cfg-grid');
      if (oilGrid) oilGrid.prepend(oilNote);
    }
    oilNote.style.display = '';
  } else if (oilNote) {
    oilNote.style.display = 'none';
  }

  // ── Windmilling oil protection from N1/N2, no oil-pressure sensor required ─────
  const hasStandbyOilSource = hasN1 || hasN2;
  const hasStandbyOilActuator = _independentFittedOutputs().length > 0;
  const standbyOilAvailable = hasStandbyOilActuator && hasStandbyOilSource;
  const standbyOilEnabled = !!document.getElementById('cf-so_en')?.checked;
  ghostSectionByTitle('Windmilling Oil Protection', standbyOilAvailable,
    !hasStandbyOilActuator
      ? 'No fitted output is available. Add an oil pump (recommended) or another usable output in Hardware.'
      : 'No N1 or N2 RPM sensor is configured. Enable a shaft RPM sensor to unlock windmilling oil protection.');
  ghostField('so_en', standbyOilAvailable,
    'Windmilling oil protection needs a fitted output and at least one shaft RPM sensor.');
  ghostField('so_src', standbyOilAvailable && standbyOilEnabled,
    'Windmilling oil protection needs a fitted output and at least one shaft RPM sensor.');
  ghostSelectOption('so_src', 0, hasN1,
    'N1 RPM sensor is not configured in Hardware.');
  ghostSelectOption('so_src', 1, hasN2,
    'N2 RPM sensor is not configured in Hardware.');
  ghostSelectOption('so_src', 2, hasStandbyOilSource,
    'No N1 or N2 RPM sensor is configured in Hardware.');
  ['so_oid','so_rl','so_fp','so_fb'].forEach(k => ghostField(k, standbyOilAvailable && standbyOilEnabled,
    standbyOilEnabled
      ? 'Windmilling oil protection needs a fitted output and at least one shaft RPM sensor.'
      : 'Enable Windmilling Oil Protection to edit this setting.'));

// OT_CONTROLLERS_ONLY_END
  // ── Core sensor-dependent limits stay visible but ghosted so users can see
  // which common protections need hardware before they matter.
  const egtSel = Number((document.getElementById('cf-eg_src') || {}).value || 0);
  const egtSrc = egtSel === 1 && hasTot ? 1 :
                 egtSel === 2 && hasTit ? 2 :
                 hasTot ? 1 :
                 hasTit ? 2 : 0;
  const hasEgt = egtSrc !== 0;
// OT_CONTROLLERS_ONLY_BEGIN
  const usesTotEgt = egtSrc === 1;
  const usesTitEgt = egtSrc === 2;
  ghostField('eg_src', hasTot || hasTit, 'Primary engine temperature safety requires a configured TOT or TIT sensor.');
  ghostSelectOption('eg_src', 1, hasTot, 'TOT sensor is not configured in Hardware.');
  ghostSelectOption('eg_src', 2, hasTit, 'TIT sensor is not configured in Hardware.');
  ghostField('tot_limit', usesTotEgt, usesTitEgt ? 'TIT is selected as primary EGT; TIT Limit is used instead.' : 'TOT sensor is not configured in Hardware.');
  ['tot_safe_margin'].forEach(k =>
    ghostField(k, hasEgt, 'Selected EGT safety requires a configured TOT or TIT sensor.'));
  ghostField('sf_hs', hasEgt, 'Hot-start protection requires a configured TOT or TIT sensor.');
  ghostField('sf_sg_en', hasEgt, 'Fit a TOT or TIT input before enabling startup temperature protection.');
  ['sf_st_en','sf_sd_en','sf_st','sf_sd','sf_sm'].forEach(key=>ghostField(key,hasEgt,'Fit a TOT or TIT input. Disabled protection retains editable limits.'));
  refreshStartupGuardUi();
  ghostField('sf_ot', hasOilTemp, 'Oil temperature sensor is not configured in Hardware.');
  ghostField('sf_ot_d', hasOilTemp, 'Oil-temperature confirmation has no effect without an oil-temperature sensor.');
  ghostField('sf_fp', hasFuelPress, 'Fuel pressure sensor is not configured in Hardware.');
  ghostField('sf_fp_modes', hasFuelPress, 'Fit a fuel-pressure sensor to select its monitoring phases.');
  ghostField('sf_fp_d', hasFuelPress, 'Fuel-pressure confirmation has no effect without a fuel-pressure sensor.');
  ghostField('sf_bv', hasBattVolt, 'Battery voltage sensor is not configured in Hardware.');
  ghostField('sf_bv_d', hasBattVolt, 'Bus-voltage confirmation has no effect without a battery-voltage sensor.');
  ghostField('sf_tit', usesTitEgt, !hasTit ? 'TIT sensor is not configured in Hardware.' : 'TIT is not the selected primary engine temperature.');
  ghostField('sf_sg', hasN1, 'Surge detection requires an N1 RPM sensor.');
  ghostField('rh_jt', hasN1||hasN2, 'RPM health checks require an N1 or N2 RPM sensor.');
  ghostField('rh_zs', hasN1||hasN2, 'RPM health checks require an N1 or N2 RPM sensor.');
  ghostField('rc_fs',rcPwmActive,'Configure an RC/servo pulse or PWM-duty input in Hardware to use this timeout.');
  // Fuel response shaping and gradual protection are automatic whenever the
  // main-fuel output exists; users configure the behavior here without a
  // second internal-controller enable.
  ghostField('th_ru', hasThrottleOut, 'Main fuel metering output is not configured in Hardware.');
  ghostField('th_rd', hasThrottleOut, 'Main fuel metering output is not configured in Hardware.');
  ghostField('th_mx', hasThrottleOut, 'Main fuel metering output is not configured in Hardware.');
  ghostField('th_ex', hasThrottleOut && hasThrottleInput,
    !hasThrottleOut
      ? 'Main fuel metering output is not configured in Hardware.'
      : 'Low-throttle sensitivity only applies to a physical throttle input configured in Hardware.');
  const hasN1Pb = hasRegistryInput('n1_speed');
  const hasEgtPb = hasRegistryInput('tot', 'tit');
  ['pb_n1e','pb_n1s','pb_n1h','pb_n1l','pb_n1str','rl_ramp','rl_zone','rl_acc'].forEach(k =>
    ghostField(k, hasThrottleOut && hasN1Pb,
      !hasN1Pb ? 'N1 pullback requires an N1 RPM sensor in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  ['pb_n2e','pb_n2s','pb_n2h','pb_n2l','pb_n2str'].forEach(k =>
    ghostField(k, hasThrottleOut && hasN2,
      !hasN2 ? 'N2 pullback requires an N2 RPM sensor in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  ['pb_egte','pb_egts','pb_egth','pb_egtl','pb_egtstr'].forEach(k =>
    ghostField(k, hasThrottleOut && hasEgtPb,
      !hasEgtPb ? 'EGT pullback requires a TOT or TIT sensor in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  ['pb_p1e','pb_p1s','pb_p1h','pb_p1l','pb_p1str'].forEach(k =>
    ghostField(k, hasThrottleOut && hasP1,
      !hasP1 ? 'P1 pullback requires a P1 pressure sensor in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  ['pb_p2e','pb_p2s','pb_p2h','pb_p2l','pb_p2str'].forEach(k =>
    ghostField(k, hasThrottleOut && hasP2,
      !hasP2 ? 'P2 pullback requires a P2 pressure sensor in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  ['pb_tqe','pb_tqs','pb_tqh','pb_tql','pb_tqstr'].forEach(k =>
    ghostField(k, hasThrottleOut && hasTorque,
      !hasTorque ? 'Torque pullback requires a shaft-torque sensor in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  const hasAnyPullbackSource = hasN1Pb || hasN2 || hasEgtPb || hasP1 || hasP2 || hasTorque;
  ['pb_min'].forEach(k =>
    ghostField(k, hasThrottleOut && hasAnyPullbackSource,
      !hasAnyPullbackSource ? 'Pullback floor has no effect until an N1, N2, TOT, TIT, P1, P2, or torque sensor is configured in Hardware.' : 'Main fuel output is not configured in Hardware.'));
  const configurePullbackVisibility = (modeKey, normalKeys, predictiveKeys) => {
    const mode = Number(document.getElementById('cf-' + modeKey)?.value || 0);
    const enabled = true;
    const predictive = mode === 1;
    const checkbox=document.getElementById('cf-'+modeKey+'_on');
    if(checkbox){const method=document.getElementById('cf-'+modeKey),wrap=method?.closest('.cfg-field');checkbox.disabled=!!method?.disabled;ghostField(modeKey+'_on',wrap?.dataset.hardwareUnavailable!=='1',wrap?.dataset.inactiveReason||'Fit the matching input and main fuel output in Hardware.');}
    normalKeys.forEach(key => setCfgFieldHardHidden(key, !enabled));
    predictiveKeys.forEach(key => setCfgFieldHardHidden(key, !enabled || !predictive));
  };
  configurePullbackVisibility('pb_n1e',['pb_n1s','pb_n1h'],['pb_n1l','pb_n1str','rl_ramp','rl_zone','rl_acc']);
  configurePullbackVisibility('pb_n2e',['pb_n2s','pb_n2h'],['pb_n2l','pb_n2str']);
  configurePullbackVisibility('pb_egte',['pb_egts','pb_egth'],['pb_egtl','pb_egtstr']);
  configurePullbackVisibility('pb_p1e',['pb_p1s','pb_p1h'],['pb_p1l','pb_p1str']);
  configurePullbackVisibility('pb_p2e',['pb_p2s','pb_p2h'],['pb_p2l','pb_p2str']);
  configurePullbackVisibility('pb_tqe',['pb_tqs','pb_tqh'],['pb_tql','pb_tqstr']);
  ghostField('lm_mt', hasThrottleOut, 'Reduced-power mode requires a throttle/fuel output.');
  const hasAnyIgnitionOutput = hasIgniter || hasIgniter2 || hasGlowPlug;
  ghostField('ms_is', hasAnyIgnitionOutput, 'Igniter-on-START requires Igniter 1, Secondary Igniter, or Glow/Wet Glow to be configured in Hardware.');
  const manualRelightId = String((document.getElementById('cf-ms_oid') || {}).value || cfg?.misc?.igniter_on_start_output_id || '');
  const hasManualRelightOutput = _installedIgnitionOutputs().some(row => String(row.id || '') === manualRelightId);
  ghostField('ms_oid', hasAnyIgnitionOutput,
    hasAnyIgnitionOutput
      ? 'Choose the fitted ignition device controlled while START is held during RUNNING.'
      : 'START relight requires an Igniter, Afterburner Igniter, or Glow/Wet Glow output in Hardware.');
  ghostField('ms_is', hasManualRelightOutput,
    hasAnyIgnitionOutput
      ? 'Select a fitted START relight output first.'
      : 'Igniter-on-START requires a fitted ignition output in Hardware.');
  ghostField('tl_fp', hasFuelSol, 'Main Fuel Prime duration requires a main fuel shutoff output.');
  ghostField('tl_fs', hasFuelSol, 'Main Fuel Shutoff Pulse duration requires a main fuel shutoff output.');
  ghostField('tl_op', hasOilPump, 'Oil Prime duration requires an oil pump output.');
  ghostField('tl_ig', hasIgniter, 'Igniter 1 Test duration requires Igniter 1 to be configured in Hardware.');
  ghostField('tl_i2', hasIgniter2, 'Secondary Igniter Test duration requires Secondary Igniter to be configured in Hardware.');
  ghostField('tl_gl', hasGlowPlug, 'Glow Test duration requires a glow plug output.');
  ghostField('tl_gp', hasGlowPlug, 'Glow Test demand requires a glow plug output.');
  ghostField('tl_st', hasStarter, 'Starter Test duration requires a starter output.');
  ghostField('tl_sp', hasStarter && !isOnOffType('starter'), isOnOffType('starter')
    ? 'Starter is configured as relay/on-off. Starter Test % is ignored; use Starter Test ms to control pulse length.'
    : 'Starter Test demand requires a starter output.');
  ghostField('tl_it', hasThrottleOut, 'Idle Test duration requires a throttle/fuel output.');
  ghostField('tl_os', hasOilScavenge, 'Scavenge Test duration requires an oil scavenge pump output.');
  ghostField('tl_cf', hasCoolFan, 'Fan Test duration requires a cooling fan output.');
  ghostField('tl_as', hasAirstarter, 'Air Starter Valve Test duration requires an air starter valve output.');
  ghostField('tl_bv', hasBleedValve, 'Bleed Test duration requires a bleed valve output.');
  ghostField('tl_f2', hasFuelPump2, 'Secondary / Auxiliary Fuel Pump Test duration requires Secondary / Auxiliary Fuel Pump in Hardware.');
  ghostField('tl_f2p', hasFuelPump2 && !isOnOffType('fuel_pump2'), isOnOffType('fuel_pump2')
    ? 'Secondary / Auxiliary Fuel Pump is configured as relay/on-off. Test % is ignored; use test duration to control pulse length.'
    : 'Secondary / Auxiliary Fuel Pump Test demand requires Secondary / Auxiliary Fuel Pump in Hardware.');
  ghostField('tl_se', hasStarterEn, 'Starter Enable Test duration requires a starter enable output.');
  ghostField('tl_pp', hasPropPitch, 'Prop Pitch Test duration requires a prop-pitch actuator.');
  ghostField('tl_pq', hasPropPitch && !isOnOffType('prop_pitch'), isOnOffType('prop_pitch')
    ? 'Prop pitch is configured as relay/on-off. Prop Pitch Test % is ignored; use Prop Pitch Test ms to control pulse length.'
    : 'Prop Pitch Test demand requires a prop-pitch actuator.');
  ghostField('tl_abs', hasAbSol, 'The valve test requires an installed afterburner fuel shutoff valve.');
  ghostField('tl_abp', hasAbPump, 'The pump test requires an installed afterburner fuel pump.');
  ghostField('tl_abq', hasAbPump && !isOnOffType('ab_pump'), isOnOffType('ab_pump')
    ? 'The afterburner fuel pump is configured as relay/on-off. Pump Test % is ignored; use the test duration instead.'
    : 'Pump-test demand requires an installed afterburner fuel pump.');
  ['di_src','di_tr','di_tp','di_ru','di_rd','di_db','di_rl','di_pd','di_pl','di_mx','di_ig','di_im','di_mode','di_de','di_dd','di_lk','di_sb','di_fr','di_tu','di_td','di_lr','di_la','di_pde','di_psb','di_pfr','di_plr'].forEach(k =>
    ghostField(k, hasDynamicIdle, automaticIdleRequirements() || 'Select Automatic Idle under Idle Mode to use these settings.'));
  ghostSelectOption('di_src', 0, hasN1, 'N1 speed input is not configured in Hardware.');
  ghostSelectOption('di_src', 1, hasN2, 'N2 speed input is not configured in Hardware.');
  ghostSelectOption('di_src', 2, hasP1, 'P1 pressure input is not configured in Hardware.');
  ghostSelectOption('di_src', 3, hasP2, 'P2 pressure input is not configured in Hardware.');
  // Idle remains available for its normal fuel range even when automatic
  // feedback is off. Individual Automatic Idle fields are gated above.

  const starterAssistAvailable = _hasStarterSupportCfg;
  ['sa_en','sa_pc','sa_er','sa_on','sa_off'].forEach(k => ghostField(k, starterAssistAvailable,
    !hasStarter ? 'Pulsed Starter Assist requires a configured starter output.' :
    !hasN1 ? 'Pulsed Starter Assist requires N1 speed feedback.' :
    'Pulsed Starter Assist supports proportional servo/PWM starters only; relay/on-off starters are intentionally excluded.'));
  ghostSectionByTitle('Pulsed Starter Assist', starterAssistAvailable,
    'Requires a proportional servo/PWM starter output and N1 speed feedback. Relay/on-off starters are not supported.');

  ghostSectionByTitle('Automatic N2 Speed Control', hasGovernor,
    !hasGovernorRequested
      ? 'Automatic N2 speed control is not enabled in Hardware > Controllers.'
      : !hasN2
      ? 'Automatic N2 speed control requires an N2 RPM sensor.'
      : 'Automatic N2 speed control requires proportional main fuel or a supported proportional/relay prop-pitch actuator.');
  ['gv_tr','gv_bd','gv_kp'].forEach(k =>
    ghostField(k, hasGovernor, 'Automatic N2 speed control needs N2 RPM plus proportional main fuel or a supported prop-pitch actuator.'));
  ['gv_pk','gv_pr'].forEach(k =>
    ghostField(k, hasGovernor && hasProportionalPropPitch, hasProportionalPropPitch
      ? 'Automatic N2 speed control needs N2 RPM plus a usable control output.'
      : 'Prop-pitch governor fields require a proportional prop-pitch actuator in Hardware.'));

// OT_CONTROLLERS_ONLY_END
  // ── N2 / two-shaft fields ────────────────────────────────────────────────
  // N2 may be planned before a second shaft sensor is installed. Keep its
  // cluster threshold available in Explore, but inactive until N2 exists.
  setCfgFieldHardHidden('cl_n2', false);
  showField('cl_n2', true);
  ghostField('cl_n2', hasN2, 'N2 RPM sensor is not configured in Hardware.');
  const clusterSec = Array.from(document.querySelectorAll('.cfg-section'))
    .find(sec => sec.dataset.section === 'External display references');
  if (clusterSec) {
    clusterSec.dataset.forceHidden = hasClusterSerial ? '0' : '1';
    clusterSec.dataset.inactiveReason = hasClusterSerial ? '' : 'MAVLink is not configured in Hardware.';
    clusterSec.style.display = '';
  }
  ['rpm_limit','min_rpm','sf_us_en','cl_n1'].forEach(k =>
    ghostField(k, hasN1, 'N1 RPM sensor is not configured in Hardware. Standard timer/TOT setup does not use this value.'));
// OT_CONTROLLERS_ONLY_BEGIN
  ghostField('n2_rpm_limit', hasN2, 'N2 RPM sensor is not configured in Hardware. This hard power-turbine shutdown limit does not apply.');
  ghostField('sf_p1en', hasP1, 'Fit the matching sensor in Hardware before enabling this protection.');
  ghostField('sf_p1t', hasP1, 'P1 pressure sensor is not configured in Hardware. This hard shutdown limit does not apply.');
  ghostField('sf_p2en', hasP2, 'Fit the matching sensor in Hardware before enabling this protection.');
  ghostField('sf_p2t', hasP2, 'P2 pressure sensor is not configured in Hardware. This hard shutdown limit does not apply.');
  ghostField('sf_tqen', hasTorque, 'Fit the matching sensor in Hardware before enabling this protection.');
  ghostField('sf_tqt', hasTorque, 'Shaft-torque sensor is not configured in Hardware. This hard shutdown limit does not apply.');
  ghostField('sf_p1d', hasP1, 'Pressure 1 hard-trip confirmation has no fitted Pressure 1 input.');
  ghostField('sf_p2d', hasP2, 'Pressure 2 hard-trip confirmation has no fitted Pressure 2 input.');
  ghostField('sf_tqd', hasTorque, 'Torque hard-trip confirmation has no fitted torque input.');
  ghostField('sf_oil_modes', hasOilPress && !oilPressureControlOwnsProtection() || controllerInputs('low_oil_switch').length || controllerInputs('oil_zero_switch').length, 'Fit a low-oil switch to use this protection.');
  ghostField('sf_lo_d', hasOilPress && !oilPressureControlOwnsProtection() || controllerInputs('low_oil_switch').length || controllerInputs('oil_zero_switch').length, 'Fit a low-oil switch to use this protection.');
// OT_CONTROLLERS_ONLY_END
  ghostField('cl_tw', hasEgt, 'Cluster EGT warning needs a fitted TOT or TIT sensor.');
  ghostField('cl_ow', hasOilPress, 'Cluster oil warning needs a fitted oil pressure sensor.');
// OT_CONTROLLERS_ONLY_BEGIN

  ghostSelectOption('sf_fs', 1, hasFlame, 'Flame sensor is not configured in Hardware.');
  ghostSelectOption('sf_fs', 2, hasN1, 'N1 RPM sensor is not configured in Hardware.');
  ghostSelectOption('sf_fs', 3, hasEgt, 'No primary EGT source is configured in Hardware.');
  const hasFlameoutSource = hasFlame || hasN1 || hasEgt;
  ghostField('sf_fo', hasFlameoutSource, 'No flameout source is configured. Enable a flame sensor, N1 RPM sensor, or TOT/TIT EGT source in Hardware to unlock flameout monitoring.');
  ghostField('sf_fs', hasFlameoutSource, 'No flameout source is configured. Enable a flame sensor, N1 RPM sensor, or TOT/TIT EGT source in Hardware to unlock flameout monitoring.');
  ghostField('sf_fn', hasN1, 'N1 flameout threshold requires an N1 RPM sensor.');
  ghostField('sf_eb', hasEgt, 'The EGT flameout threshold requires a configured TOT or TIT sensor.');
  ghostField('sf_ef', hasEgt, 'The EGT flameout fall-rate condition requires a configured TOT or TIT sensor.');
  ghostSelectOption('rl_cs', 1, hasFlame, 'Flame sensor is not configured in Hardware.');
  ghostSelectOption('rl_cs', 2, hasN1, 'N1 RPM sensor is not configured in Hardware.');
  ghostSelectOption('rl_cs', 3, hasEgt, 'No primary EGT source is configured in Hardware.');
  ghostSelectOption('rl_ts', 1, hasFlame, 'Flame sensor is not configured in Hardware.');
  ghostSelectOption('rl_ts', 2, hasN1, 'N1 RPM sensor is not configured in Hardware.');
  ghostSelectOption('rl_ts', 3, hasEgt, 'No primary EGT source is configured in Hardware.');
  const relightOutputId = String((document.getElementById('cf-rl_oid') || {}).value || cfg?.relight?.output_id || '');
  const hasRelightIgnition = _installedIgnitionOutputs().some(row => String(row.id || '') === relightOutputId);
  const hasAutoRelightHardware = hasN1 && hasRelightIgnition;
  ghostField('rl_oid', hasN1 && hasAnyIgnitionOutput,
    !hasN1
      ? 'Auto-relight requires N1 RPM feedback so the ECU can prove the engine is still windmilling.'
      : 'Auto-relight requires Igniter 1, Secondary Igniter, or Glow/Wet Glow to be configured in Hardware.');
  ['rl_en','rl_ts','rl_td','rl_tb','rl_tf','rl_mr','rl_cs','rl_cr','rl_tr','rl_to'].forEach(k =>
    ghostField(k, hasAutoRelightHardware,
      !hasN1
        ? 'Auto-relight requires N1 RPM feedback so the ECU can prove the engine is still windmilling.'
        : 'Auto-relight requires the selected ignition output to be configured in Hardware.'));
  ghostField('rl_tr', hasAutoRelightHardware && hasEgt, 'EGT relight recovery requires N1, the selected ignition output, and a configured TOT or TIT sensor.');
  ghostField('rl_tb', hasAutoRelightHardware && hasEgt, 'An EGT relight trigger requires N1, the selected ignition output, and a configured TOT or TIT sensor.');
  ghostField('rl_tf', hasAutoRelightHardware && hasEgt, 'An EGT relight trigger requires N1, the selected ignition output, and a configured TOT or TIT sensor.');

  ghostSelectOption('ab_fm', 0, hasAbFlame, 'AB flame sensor is not configured in Hardware.');
  ghostSelectOption('ab_fm', 1, hasEgt, 'No primary EGT source is configured in Hardware.');
  ghostSelectOption('ab_pcm', 2, hasAbInput, 'Dedicated AB input is not configured in Hardware.');
  ['ab_mn','ab_mx'].forEach(k =>
    ghostField(k, hasN1, 'Afterburner N1 entry limits require an N1 RPM sensor.'));
  ghostField('ab_tt', hasThrottleOut && abTriggerSource === 1,
    abTriggerSource === 1
      ? 'Afterburner throttle trigger requires a fitted throttle/fuel output.'
      : 'Afterburner trigger source is not Throttle; change it in Hardware under Afterburner trigger and arm.');
  ghostField('ab_ui', hasAbIgniter, 'AB igniter output is not configured in Hardware.');
  ghostField('ab_ut', hasThrottleOut, 'Main throttle/fuel output is not configured in Hardware.');
  ghostField('ab_mt', hasEgt, 'No primary EGT source is configured in Hardware.');
  ghostField('ab_tpct', hasThrottleOut, 'Torch fuel spike requires a main throttle/fuel output.');
  ghostField('ab_tms', hasThrottleOut, 'Torch duration requires a main throttle/fuel output.');
  ghostField('ab_ttl', hasEgt && hasThrottleOut, 'Torch EGT protection needs a primary EGT source and a main fuel output.');
  ghostField('ab_tr', hasEgt, 'AB EGT-rise confirmation requires a configured TOT or TIT sensor.');
  ghostField('ab_tw', hasEgt, 'AB EGT-rise confirmation requires a configured TOT or TIT sensor.');
  ghostField('ab_smt', hasEgt, 'No primary EGT source is configured in Hardware.');
  ghostField('ab_fld', hasAbFlame, 'Running flame-loss shutdown requires a dedicated AB flame sensor.');
  const hasProportionalAbPump = hasAbPump && !isOnOffType('ab_pump');
  const relayAbPumpReason = 'The afterburner pump is configured as relay/on-off. It is ON during light-up and while the afterburner runs; percentage and command-source settings apply only to PWM or servo/ESC pumps.';
  ghostField('ab_lpp', hasProportionalAbPump, hasAbPump ? relayAbPumpReason : 'Light-up pump demand requires afterburner hardware and an AB pump output.');
  ['ab_pcm','ab_pmn','ab_pmx'].forEach(k =>
    ghostField(k, hasProportionalAbPump, hasAbPump ? relayAbPumpReason : 'AB fuel pump output is not configured in Hardware.'));
  ['ab_mo','ab_sms'].forEach(k =>
    ghostField(k, hasAbPump, 'AB fuel pump output is not configured in Hardware.'));
  // A lone igniter or flame sensor is not an operable afterburner. Apply this
  // last so individual dependency checks cannot accidentally unlock a field.
  ['Afterburner — Ignition Method','Afterburner — Flame Confirmation','Afterburner — Running'].forEach(title =>
    ghostSectionByTitle(title, hasAbFuelHardware,
      'Configure an afterburner fuel pump or fuel valve in Hardware before tuning afterburner operation.'));
// OT_CONTROLLERS_ONLY_END

  _refreshDependencyEditability();
}

// ── Re-render form when user switches units ───────────────────

// ── Shared re-render helper ──────────────────────────────
function _applyAllVisibility() {
  refreshFeatureCachesFromHardware();
  applyRcPwmVisibility();
  applyAbCfgVisibility();
  applyAbIgnitionParamVisibility();
  applyFlameoutRelightVisibility();
  applyExtSectionVisibility();
  applyHwConditions();
  applyOilMapVisibility();
  // Re-run view filter AFTER hw conditions — applyHwConditions() may un-hide expert-only
  // sections (e.g. Windmilling Oil Protection) which the basic view should still mask.
  applyView();
  refreshProtectionSummaries();
}

function _escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── Boot: load config + hardware config, then render ────────
function revealConfigDeepLink() {
  const id = decodeURIComponent(String(location.hash || '').replace(/^#/, ''));
  if (!id) return;
  // Stable oil links survive the move from legacy fields to named pump cards.
  const aliases = {
    'oil-pressure-control': document.querySelector('[id^="oil-loop-controller-"]') || document.querySelector('[data-purpose="oil_pump"]') || document.getElementById('controller-overview'),
    'oil-pressure-protection': (activeOilPressureLoops()[0] ? document.getElementById('oil-loop-protection-'+activeOilPressureLoops()[0].index) : null) || document.getElementById('protection-low_oil')
  };
  const target = aliases[id] || document.getElementById(id);
  if (!target) return;
  if (_searchQuery) { const search = document.getElementById('cfg-search'); if (search) search.value = ''; setConfigSearch(''); }
  if(CONFIG_SURFACE==='controllers' && !!target.closest('[data-group="safety"]')!==safetyPage){
    const path=safetyPage?'/controllers.html':'/safety.html';
    const url=path+location.search+location.hash;
    if(!_cfgDirty) location.replace(url);
    else {
      // Use the same discard dialog as normal navigation for legacy bookmarks.
      history.replaceState(null,'',location.pathname+location.search);
      const a=document.createElement('a');
      a.href=url;
      document.body.append(a);
      a.click();
      a.remove();
    }
    return;
  }
  const field = target.closest('.cfg-field');
  const revealTarget = field || target;
  const section = revealTarget.closest('.cfg-section');
  const group = revealTarget.closest('.config-group');
  const protectionCard = revealTarget.closest('.protection-card');
  const filtered = field?.classList.contains('filter-hidden') ||
    section?.classList.contains('filter-hidden') ||
    group?.classList.contains('filter-hidden');
  if (filtered || (field && _fieldIsHardwareInactive(field))) {
    setWorkspaceFilter('explore');
  }
  if (group) group.open = true;
  if (protectionCard) protectionCard.open = true;
  // System nests its configuration groups inside category details as well.
  if (revealTarget.tagName === 'DETAILS') revealTarget.open = true;
  for (let parent = revealTarget.parentElement; parent; parent = parent.parentElement) {
    if (parent.tagName === 'DETAILS') parent.open = true;
  }
  section?.classList.remove('filter-hidden');
  field?.classList.remove('filter-hidden');
  document.querySelectorAll('.deep-link-target').forEach(el => el.classList.remove('deep-link-target'));
  revealTarget.classList.add('deep-link-target');
  requestAnimationFrame(() => revealTarget.scrollIntoView({ behavior:'smooth', block:'center' }));
}

// OT_SYSTEM_ONLY_BEGIN
function systemMaintenanceAllowed() {
  return ['STANDBY', 'FAULT'].includes(runtimeMode);
}

function canStartSystemUpdate(input) {
  const reason = !systemMaintenanceAllowed() ? 'Updates can start in STANDBY or FAULT.' :
    _cfgSavePending ? 'Wait for the current save or update to finish.' :
    _cfgDirty ? 'Save or discard your System changes before starting an update.' : '';
  if (!reason) return true;
  input.value = '';
  alert(reason);
  return false;
}

function getSystemUpdateEcu(input) {
  try {
    return window.OTConfigEditor.requireEcu();
  } catch (error) {
    input.value = '';
    alert(error.message);
    return '';
  }
}

function systemUpdateEcuChanged(expectedEcu, responseEcu) {
  const connectedEcu = window.OTConnectedEcuId();
  return (responseEcu && responseEcu !== expectedEcu) || (connectedEcu && connectedEcu !== expectedEcu);
}

async function startSystemOTA(input) {
  const file = input.files?.[0];
  if (!file || !canStartSystemUpdate(input)) return;
  const expectedEcu = getSystemUpdateEcu(input);
  if (!expectedEcu) return;
  const btn = document.getElementById('ota-btn');
  const state = document.getElementById('ota-state');
  const track = document.getElementById('ota-prog-track');
  const fill = document.getElementById('ota-prog-fill');
  const msg = document.getElementById('ota-msg');
  _setConfigSavePending(true);
  btn.disabled = true;
  track.style.display = '';
  fill.style.width = '0%';
  state.textContent = 'Uploading…';
  state.className = 'maintenance-state';
  msg.style.display = 'none';
  const fail = (message, unconfirmed = false) => {
    state.textContent = unconfirmed ? 'Unconfirmed' : 'Error'; state.className = 'maintenance-state fault';
    msg.textContent = message; msg.style.color = unconfirmed ? 'var(--yellow)' : 'var(--red)'; msg.style.display = '';
    btn.disabled = false;
    _setConfigSavePending(false);
  };
  const unconfirmed = () => fail('Firmware update unconfirmed. Reconnect to the original ECU and check its firmware version before retrying.', true);
  input.value = '';
  try {
    if (file.size === 0) throw new Error('The selected firmware file is empty. Choose a complete firmware.bin and try again.');
    // Keep every request small. A single multi-megabyte multipart request can
    // exhaust or destabilize the Classic ESP32 network stack while flash is
    // being programmed; the bounded endpoint retains OTA state between chunks.
    const chunkSize = 4096;
    let restarted = false;
    upload: for (let offset = 0; offset < file.size;) {
      const end = Math.min(offset + chunkSize, file.size);
      const final = end === file.size;
      let response;
      let error;
      for (let attempt = 0; attempt < 5; attempt++) {
        if (systemUpdateEcuChanged(expectedEcu)) {
          if (final && error) return unconfirmed();
          throw new Error('A different ECU is connected. Reconnect to the original ECU before updating.');
        }
        const controller=new AbortController();
        const timeout=setTimeout(()=>controller.abort(),20000);
        let result;
        try {
          response = await fetch(`/api/firmware_chunk?offset=${offset}&final=${final ? 1 : 0}&ecu_id=${expectedEcu}`, {
            method:'POST', body:file.slice(offset, end), cache:'no-store', signal:controller.signal
          });
          result=await response.json().catch(error=>{
            if(controller.signal.aborted)throw error;
            return null;
          });
        } catch (caught) {
          error = caught;
          if (attempt < 4) {
            state.textContent=`Connection interrupted — retrying ${attempt + 1}/4…`;
            await new Promise(resolve => setTimeout(resolve, 800));
          }
          continue;
        } finally {clearTimeout(timeout);}
        if (systemUpdateEcuChanged(expectedEcu, response.headers?.get('X-OpenTurbine-ECU'))) {
          if (final) return unconfirmed();
          throw new Error('A different ECU is connected. Reconnect to the original ECU before updating.');
        }
        // Only transport loss is retried at this same idempotent chunk offset.
        // Received rejections and invalid acknowledgements stop immediately.
        if (!response.ok || result?.ok === false) {
          if (final && error) return unconfirmed();
          // A disconnect partway through a request discards the entire
          // staging session. Never replay a final commit or join a busy ECU.
          if (response.status === 409 && result?.error === 'Unexpected firmware chunk offset') {
            if (!final && offset && !restarted) {
              const info = await window.OTReadJson('/api/device_info', {withEcu:true, attempts:1, timeoutMs:3500});
              if (info.ecu === expectedEcu && info.value?.ota_allowed === true &&
                  info.value.outputs_active === false && !systemUpdateEcuChanged(expectedEcu)) {
                restarted = true;
                offset = 0;
                fill.style.width = '0%';
                state.textContent = 'Transfer interrupted. Restarting upload…';
                continue upload;
              }
            }
            throw new Error('Transfer interrupted. Reconnect and check the firmware version before starting the upload again.');
          }
          throw new Error(result?.error || `HTTP ${response.status}`);
        }
        if (result?.ok !== true || (final && result.reboot !== true)) {
          if (final) return unconfirmed();
          throw new Error('The ECU did not confirm an upload chunk. Reconnect and try again.');
        }
        error=null;
        break;
      }
      if (error || !response?.ok) {
        if (final) return unconfirmed();
        throw error || new Error('Firmware chunk rejected');
      }
      offset = end;
      const pct = Math.round(end / file.size * 100);
      fill.style.width = pct + '%';
      state.textContent = `Uploading ${pct}%`;
    }
    fill.style.width = '100%';
    state.textContent = 'Done — rebooting…'; state.className = 'maintenance-state done';
    msg.textContent = 'Firmware updated. Reconnect to the ECU Wi-Fi after it restarts.';
    msg.style.color = 'var(--green)'; msg.style.display = '';
    _setConfigSavePending(false);
    window.OTShowRebootOverlay?.({returnPath:'/system.html#manual-update-tools', expectedEcu});
  } catch (error) {
    fail('Firmware update failed: ' + (error?.message || 'network error — reconnect and try again'));
  }
}

function startSystemWebAssetsUpdate(input) {
  const files = Array.from(input.files || []);
  if (!files.length || !canStartSystemUpdate(input)) return;
  const required = ['calibration.html.gz','controllers.html.gz','hardware.html.gz','index.html.gz',
    'log.html.gz','sequence.html.gz','app.js.gz','style.css.gz','system.html.gz',
    'theme.js.gz','ui_dialog.js.gz','tools.html.gz'];
  const names = new Set(files.map(file => file.name));
  const missing = required.filter(name => !names.has(name));
  const invalid = files.filter(file => !required.includes(file.name));
  const empty = files.filter(file => file.size === 0);
  if (missing.length || invalid.length || empty.length || files.length !== required.length) {
    alert('Choose exactly the twelve generated data/*.gz web assets.\n\nMissing: ' +
      (missing.join(', ') || 'none') + '\nUnexpected: ' +
      (invalid.map(file => file.name).join(', ') || 'none') + '\nEmpty: ' +
      (empty.map(file => file.name).join(', ') || 'none'));
    input.value = '';
    return;
  }
  const expectedEcu = getSystemUpdateEcu(input);
  if (!expectedEcu) return;
  const btn = document.getElementById('assets-btn');
  const state = document.getElementById('assets-state');
  const track = document.getElementById('assets-prog-track');
  const fill = document.getElementById('assets-prog-fill');
  const msg = document.getElementById('assets-msg');
  _setConfigSavePending(true);
  btn.disabled = true;
  track.style.display = '';
  fill.style.width = '0%';
  state.textContent = 'Uploading…';
  state.className = 'maintenance-state';
  msg.style.display = 'none';
  const ordered = required.map(name => files.find(file => file.name === name));
  const totalBytes = ordered.reduce((sum, file) => sum + file.size, 0);
  let completedBytes = 0;
  let restarted = false;
  const fail = (message, unconfirmed = false) => {
    state.textContent = unconfirmed ? 'Unconfirmed' : 'Error'; state.className = 'maintenance-state fault';
    msg.textContent = message; msg.style.color = unconfirmed ? 'var(--yellow)' : 'var(--red)'; msg.style.display = '';
    btn.disabled = false;
    _setConfigSavePending(false);
  };
  const unconfirmed = () => fail('Web update unconfirmed. Reconnect to the original ECU and reload to check whether the new pages are installed.', true);
  const sendNext = (index, offset = 0, attempt = 0) => {
    const file = ordered[index];
    const end = Math.min(offset + 8192, file.size);
    const lastChunk = index + 1 === ordered.length && end === file.size;
    if (systemUpdateEcuChanged(expectedEcu)) {
      if (lastChunk && attempt > 0) return unconfirmed();
      return fail('A different ECU is connected. Reconnect to the original ECU before updating.');
    }
    const chunk = file.slice(offset, end);
    const xhr = new XMLHttpRequest();
    let retryScheduled = false;
    xhr.open('POST', '/api/web_asset_chunk?name=' + encodeURIComponent(file.name) +
      '&offset=' + offset + '&final=' + (end === file.size ? '1' : '0') +
      (index || offset ? '&resume=1' : '') + '&ecu_id=' + expectedEcu);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.timeout = 20000;
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable) return;
      const pct = Math.round((completedBytes + Math.min(event.loaded, chunk.size)) / totalBytes * 100);
      fill.style.width = pct + '%';
      state.textContent = 'Uploading ' + pct + '%';
    };
    xhr.onload = () => {
      try {
        if (systemUpdateEcuChanged(expectedEcu, xhr.getResponseHeader('X-OpenTurbine-ECU'))) {
          if (lastChunk) return unconfirmed();
          return fail('A different ECU is connected. Reconnect to the original ECU before updating.');
        }
        let result;
        try { result = JSON.parse(xhr.responseText); } catch (_) {}
        if (xhr.status < 200 || xhr.status >= 300 || result?.ok === false) {
          if (lastChunk && attempt > 0) return unconfirmed();
          if (xhr.status === 409 && result?.restart === true && !restarted) {
            restarted = true;
            completedBytes = 0;
            fill.style.width = '0%';
            state.textContent = 'Restarting upload…';
            return sendNext(0);
          }
          throw new Error(result?.restart ? 'Select the complete asset set again.' : result?.error || 'HTTP ' + xhr.status);
        }
        if (result?.ok !== true || (lastChunk && result.reboot !== true)) {
          if (lastChunk) return unconfirmed();
          throw new Error('The ECU did not confirm an upload chunk. Reconnect and try again.');
        }
        completedBytes += chunk.size;
        if (end < file.size) return sendNext(index, end);
        if (index + 1 < ordered.length) return sendNext(index + 1);
        fill.style.width = '100%';
        state.textContent = 'Done — rebooting…'; state.className = 'maintenance-state done';
        msg.textContent = 'Web pages updated; configuration and logs were retained.';
        msg.style.color = 'var(--green)'; msg.style.display = '';
        _setConfigSavePending(false);
        window.OTShowRebootOverlay?.({returnPath:'/system.html#manual-update-tools', expectedEcu});
      } catch (error) { fail('Web asset update failed: ' + error.message); }
    };
    const retryTransport = () => {
      if (retryScheduled) return;
      retryScheduled = true;
      if (attempt < 4) {
        state.textContent = `Connection interrupted — retrying ${attempt + 1}/4…`;
        setTimeout(() => sendNext(index, offset, attempt + 1), 800);
      } else if (lastChunk) {
        unconfirmed();
      } else {
        fail('Network error — reconnect and select the complete asset set again.');
      }
    };
    xhr.onerror = retryTransport;
    xhr.ontimeout = retryTransport;
    try { xhr.send(chunk); } catch (error) { fail('Web asset update failed: ' + error.message); }
  };
  sendNext(0);
  input.value = '';
}
// OT_SYSTEM_ONLY_END

// The complete config remains locked in every active mode. On this page,
// RUNNING exposes only the marked fields, and only after live tuning is allowed.
function configLockedBy(d) {
  return ['STARTUP','RUNNING','SHUTDOWN'].includes(d.mode)
    ? !(CONFIG_SURFACE === 'controllers' && d.mode === 'RUNNING' && (d.live_tuning || d.dev_mode))
    : !!(d.config_locked ?? d.locked);
}

// OT_CONTROLLERS_ONLY_BEGIN
function addLiveChange(c, hw, {live = {}, ...settings}) {
  for (const [section, values] of Object.entries(settings)) c[section] = {...c[section], ...values};
  for (const [rows, changes, id] of [[c.rules, live.rules, 'controller_id'], [hw.oil_loops, live.oil_loops, 'id']])
    for (const change of changes || []) Object.assign(rows?.find(row => String(row[id]) === String(change[id])) || {}, change);
}
// OT_CONTROLLERS_ONLY_END

document.addEventListener('ot-ready', () => {
(async () => {
  // These are the ECU's two largest configuration documents and share one
  // bounded transfer buffer. Read them in order so an ordinary page open never
  // has to recover from an expected HTTP 409 collision.
  const [c, hw] = await window.OTConfigEditor.load(['/api/config', '/api/hardware']);
// OT_CONTROLLERS_ONLY_BEGIN
  // Live changes are stored after the stop. Until then a classic ESP32 still
  // answers with the stored settings, so put the changes of this run on top.
  for (const change of await window.OTReadJson('/api/config?changes=1').then(Array.from).catch(() => [])) addLiveChange(c, hw, change);
// OT_CONTROLLERS_ONLY_END
  return [c, hw];
})()
  .then(([c, hw]) => {
    cfg   = c;
    hwCfg = hw;
    // Live data usually arrives before the settings. Draw them locked at once
    // instead of leaving fields editable until the next frame.
    if (typeof _lastData !== 'undefined' && _lastData?.mode) isLocked = configLockedBy(_lastData);
// OT_CONTROLLERS_ONLY_BEGIN
    migrateBuiltInOutputIds();
// OT_CONTROLLERS_ONLY_END

    const controllerMigrated = CONFIG_SURFACE === 'controllers' && !safetyPage && migrateLegacyControllerDefinitions();
    renderForm();
    _applyAllVisibility();
    _clearDirty();       // baseline after dependency selectors finish normalizing
    if (controllerMigrated) {
      _controllerRulesDirty = true;
      _controllerHardwareDirty = true;
      _markDirty();
      const badge = document.getElementById('cfg-state-badge');
      if (badge) { badge.textContent = 'Review migrated controls'; badge.dataset.state = 'dirty'; }
    }
    applyView();
    hookValidation();
    runValidation();
    document.dispatchEvent(new CustomEvent('ot:config-loaded', { detail:{ surface:CONFIG_SURFACE } }));
    if (typeof startTelemetryBoot === 'function') startTelemetryBoot();
    // Form controls are generated after load, so reveal the exact cross-page
    // destination only after rendering and dependency visibility are settled.
    revealConfigDeepLink();
    window.addEventListener('hashchange', revealConfigDeepLink);
  })
  .catch(e => {
    const msg = e && e.message ? e.message : e;
    document.getElementById('cfg-form').innerHTML =
      `<p style="color:var(--red);font-size:.85rem">Error loading config: ${_escHtml(msg || 'unknown error')}</p>`;
  });
}, { once:true });
