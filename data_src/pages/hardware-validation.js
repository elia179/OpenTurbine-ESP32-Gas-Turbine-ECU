// ═══════════════════════════════════════════════════
//  PIN CONFLICT DETECTION
// ═══════════════════════════════════════════════════
let _pinConflictBlocking = false;

function checkPinConflicts() {
  const conflicts = _checkGpioConflicts();
  const banner = document.getElementById('pin-conflict-banner');
  _pinConflictBlocking = conflicts.length > 0;
  const cards=[...document.querySelectorAll('.registry-card[data-registry-id]')];
  for(const card of cards) delete card.dataset.pinConflict;
  const open = banner.querySelector('details')?.open || conflicts.length < 4;
  banner.innerHTML = `<details${open?' open':''}><summary><strong>${conflicts.length} pin conflict${conflicts.length===1?'':'s'}</strong> · each pin can have one job</summary>` + conflicts.map(({pin, names, panels, owners}) => {
    const links = names.map((name,i) => {
      const card=owners[i]&&cards.find(c=>c.dataset.registryId===owners[i]&&c.dataset.registryDirection+'s'===panels[i]);
      if(card){
        card.dataset.pinConflict=pin;
        if(!card.id)card.id='pin-owner-'+cards.indexOf(card);
      }
      const target = card?card.id:panels[i] === 'profile' ? 'hardware-profile-section' : `hardware-${panels[i]}-panel`;
      return `<a data-ot-warning-link href="#${target}" style="color:inherit">${escapeHtmlText(name)}</a>`;
    });
    return `<div><strong>Pin conflict: GPIO ${pin}</strong><br>${links.join(' · ')}</div>`;
  }).join('') + '</details>';
  banner.style.display = _pinConflictBlocking ? '' : 'none';
  updateSaveButton();
}

// ── Per-field changed-state tracking ─────────────────────────
// Tracks two sets of elements:
//   f-*  : regular inputs/selects — yellow border on the control itself
//   en-* : sensor/actuator enable checkboxes — yellow border on the
//           containing .hw-item-card so the whole card highlights
let _fieldSnap = {};
let _hardwareModelSnap = null;
function hardwareEditState() {
  const state={...cfg};delete state._i2c_discovery;
  for(const key of ['cluster_serial','mavlink'])state[key]={...cfg[key],enabled:!!cfg[key]?.enabled};
  return state;
}
let _workflowSnap = {controllers:{}, safety:{}, devices:{}, controls:{}, labels:{}, ab_trigger:{}};

function _hardwareFieldUsesModelReview(el) {
  return /^(?:en-(?:i2c|spi)$|f-(?:i2c|spi)-)/.test(el.id);
}

function _snapshotFields() {
  _hardwareModelSnap = JSON.parse(JSON.stringify(hardwareEditState()));
  _fieldSnap = {};
  document.querySelectorAll(
    'input[id^="f-"], select[id^="f-"], textarea[id^="f-"], input[id^="en-"]'
  ).forEach(el => {
    _fieldSnap[el.id] = (el.type === 'checkbox') ? el.checked : el.value;
  });
  _registrySnap = JSON.parse(JSON.stringify(registryRoot()));
  _workflowSnap = JSON.parse(JSON.stringify({
    controllers: cfg.controllers || {},
    safety: cfg.safety || {},
    actuators: cfg.actuators || {},
    devices: {
      i2c: cfg.i2c || {}, spi: cfg.spi || {},
      cluster_serial: cfg.cluster_serial || {},
      mavlink: cfg.mavlink || {},
      status_led: cfg.actuators?.status_led || {},
      fault_led: cfg.actuators?.fault_led || {},
      buzzer: cfg.buzzer || {}
    },
    controls: cfg.controls || {},
    ab_trigger: cfg.ab_trigger || {},
    labels: {
      stop: cfg.labels?.stop,
      start: cfg.labels?.start
    }
  }));
}

function _refreshChangedBorders() {
  document.querySelectorAll('.hw-item-card.field-change-parent').forEach(card => card.classList.remove('field-change-parent', 'field-changed'));
  const changedCards = new Set();
  // f-* : border on the control itself
  document.querySelectorAll('input[id^="f-"], select[id^="f-"], textarea[id^="f-"]')
    .forEach(el => {
      if (!(el.id in _fieldSnap)) return;
      const cur = (el.type === 'checkbox') ? el.checked : el.value;
      const changed = !OTFieldValueEqual(el,cur,_fieldSnap[el.id]);
      el.classList.toggle('field-changed', changed);
      const card = el.closest('.hw-item-card');
      if (changed && card) changedCards.add(card);
    });
  // en-* : border on the nearest .hw-item-card
  document.querySelectorAll('input[id^="en-"]').forEach(el => {
    if (!(el.id in _fieldSnap)) return;
    const changed = String(el.checked) !== String(_fieldSnap[el.id]);
    let card = el.parentElement;
    while (card && !card.classList.contains('hw-item-card')) card = card.parentElement;
    if (changed && card) changedCards.add(card);
  });
  changedCards.forEach(card => card.classList.add('field-change-parent', 'field-changed'));
}

function _clearChangedBorders() {
  document.querySelectorAll('.field-changed').forEach(el => el.classList.remove('field-changed'));
}


function normalizeUnavailableInputBias() {
  (cfg.channel_registry?.inputs || []).forEach(channel => {
    if ([0,2].includes(Number(channel.driver)) && pinHasNoInternalPull(channel.pin)) {
      channel.pullup = false;
      channel.pulldown = false;
    }
  });
  for (const which of ['start','stop']) {
    if (pinHasNoInternalPull(cfg.controls?.[which + '_pin'])) {
      cfg.controls[which + '_pullup'] = false;
      cfg.controls[which + '_pulldown'] = false;
    }
  }
}
function reconcileRegistryDigitalInputs() {
  const inputs = cfg.channel_registry?.inputs;
  if (!Array.isArray(inputs)) return;
  (cfg.di_channels || []).forEach(di => {
    if (!di.registry_id) return;
    const source = inputs.find(channel => channel.id === di.registry_id);
    if (source && source.installed !== false && Number(source.driver) === 0 &&
        Number(source.pin ?? -1) >= 0 && ['fault','estop','inhibit_start','low_oil_switch',
          'oil_zero_switch','sequence_gate','ab_arm','ab_fire','limp_mode'].includes(source.role)) {
      Object.assign(di, {pin:source.pin,role:source.role,active_h:source.active_high !== false,label:source.name || source.id});
    } else {
      for (const key of Object.keys(di)) delete di[key];
      Object.assign(di, {pin:-1,role:'none'});
    }
  });
}
function dirty() {
  normalizeUnavailableInputBias();
  reconcileRegistryDigitalInputs();
  _hwDirty = !OTConfigEqual(hardwareEditState(),_hardwareModelSnap);
  document.querySelector('.save-bar').classList.toggle('is-dirty',_hwDirty);
  document.getElementById('btn-discard').disabled = !_hwDirty;
  _refreshChangedBorders();
  renderHardwareWorkflowSummaries();
  checkPinConflicts();
  updateSaveButton();
  showSaveState();
}
function clearDirty() {
  _hwDirty = false;
  document.querySelector('.save-bar').classList.remove('is-dirty');
  _snapshotFields();       // new baseline = what was just saved
  _clearChangedBorders();  // remove all changed-field highlights
  document.getElementById('btn-discard').disabled = true;
  updateSaveButton();
}
function showSaveProblem() {
  const problem = registryInvalidDetails()[0];
  if (problem) focusRegistryInvalid(problem);
  else document.getElementById('pin-conflict-banner').scrollIntoView({behavior:'smooth', block:'center'});
}
// A Save button that is off must say what is missing, and lead there. Set on
// an edit only, so the reason for a refused save stays readable.
function showSaveState() {
  const message = document.getElementById('save-msg');
  const reason = _hwDirty && (registryInvalidDetails()[0]?.text || (_pinConflictBlocking ? 'Two devices use the same pin' : ''));
  message.innerHTML = reason ? '<button type="button" class="save-problem" onclick="showSaveProblem()"></button>' : '';
  (message.firstChild || message).textContent = !_hwDirty ? 'No unsaved changes'
    : reason ? 'To save: ' + reason : 'Unsaved changes — review before saving';
}
function updateSaveButton() {
  const locked = (engineMode !== 'STANDBY' && engineMode !== 'FAULT');
  const hasConflict = _pinConflictBlocking;
  const registryInvalid = !!cfg && registryInvalidDetails().length > 0;
  document.getElementById('btn-save').disabled = _hwLoading || _hwSavePending || !_hwDirty || locked || hasConflict || registryInvalid;
  document.getElementById('standby-warn').style.display = locked ? '' : 'none';
  // A short connection gap reads UNKNOWN; it must not take a field from the user.
  if (engineMode !== 'UNKNOWN')
    OTLockControls(document.querySelector('main'), locked, "[onclick^='addRegistryChannel'],.remove-action");
}

function ensureAbTrig() { if (!cfg.ab_trigger) cfg.ab_trigger = {}; return cfg.ab_trigger; }
async function setAbTrig(key, val)     {
  if (isPinField(key) && !await acceptPinChange(val)) { refreshAllPins(); return; }
  ensureAbTrig()[key] = val; refreshAllPins(); dirty();
}
function setAbTrigBool(key, val) { ensureAbTrig()[key] = val; dirty(); }


function setAbTrigSrc(v) {
  const abt = ensureAbTrig();
  abt.source = v;
  if (v === 0) abt.requires_arm = false;
  refreshAllPins();
  dirty();
}
function setAbInputType(rcPwm) {
  setAbTrigBool('input_rc_pwm', rcPwm);
  refreshAllPins();
}
function setAbWorkflowThreshold(val) {
  const abt = ensureAbTrig();
  const n = Number(val);
  abt.input_threshold = abt.input_rc_pwm
    ? Math.max(0, Math.min(4095, Math.round(Math.max(0, Math.min(100, n)) * 4095 / 100)))
    : Math.max(0, Math.min(4095, Math.round(Math.max(0, Math.min(3.3, n)) * 4095 / 3.3)));
  dirty();
}
function setAbProfileThreshold(val) {
  const abt = ensureAbTrig();
  const n = Math.max(0, Math.min(100, Number(val) || 0));
  abt.input_threshold = Math.round(n * 4095 / 100);
  dirty();
}
