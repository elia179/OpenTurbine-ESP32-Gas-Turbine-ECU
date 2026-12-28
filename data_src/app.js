'use strict';

// ── Channel label cache (updated from telemetry labels object) ─
const _labels = {
  tot:'TOT', tit:'TIT', n1:'N1', n2:'N2',
  oil_press:'Oil Press', oil_temp:'Oil Temp',
  p1:'Pressure 1', p2:'Pressure 2', fuel_press:'Fuel Press', fuel_flow:'Fuel Flow',
  stop:'Stop', start:'Start', ab_arm:'AB Arm'
};
function lbl(key) { return _labels[key] || key; }
function plainRegistryName(raw, fallback = '') {
  const text = String(raw || '').trim();
  const key = text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const direct = {
    user_throttle:'Throttle Input', operator_throttle:'Throttle Input', operator_thrott:'Throttle Input', throttle_input:'Throttle Input',
    user_idle:'Idle Input', operator_idle:'Idle Input', idle_input:'Idle Input',
    oil_pump:'Oil Pump', oil_pump_main:'Oil Pump', fuel_pump:'Secondary / Auxiliary Fuel Pump', main_fuel:'Main Fuel Metering',
    fuel_shutoff:'Main Fuel Shutoff', fuel_sol:'Main Fuel Shutoff', flame:'Flame Sensor', flame_main:'Flame Sensor',
    coolant_pump:'Coolant Pump', coolant_temperature:'Coolant Temperature',
    pilot_fuel:'Pilot Fuel', purge_valve:'Purge Valve', air_starter:'Air Starter',
    ab_pump:'Afterburner Fuel Pump', ab_solenoid:'Afterburner Fuel Valve', ab_igniter:'Afterburner Igniter',
    prop_pitch:'Prop Pitch', nozzle_actuator:'Nozzle Actuator'
  };
  if (direct[key]) return direct[key];
  if (key.includes('throttle') || key.includes('thrott')) return 'Throttle Input';
  if (key.includes('idle')) return 'Idle Input';
  if (key.includes('flame')) return 'Flame Sensor';
  if (key.includes('oil') && key.includes('pump')) return 'Oil Pump';
  if (key.includes('fuel') && key.includes('pump')) return 'Fuel Pump';
  const out = key.split('_').filter(Boolean).map(part => {
    const upper = {n1:'N1', n2:'N2', tot:'TOT', tit:'TIT', egt:'EGT', ab:'AB', rc:'RC', pwm:'PWM', adc:'ADC', esc:'ESC', gpio:'GPIO', rpm:'RPM'};
    return upper[part] || part.charAt(0).toUpperCase() + part.slice(1);
  }).join(' ');
  return out || fallback || text;
}
function registryDisplayName(c, fallback = 'Output') {
  // A display name is user text, including underscores and acronyms.
  return String(c?.name || '').trim() || plainRegistryName(c?.id, fallback);
}
function configuredRegistryOutput(d, purposes, ids = []) {
  const purposeSet = new Set(Array.isArray(purposes) ? purposes : [purposes]);
  const idSet = new Set(Array.isArray(ids) ? ids : [ids]);
  const outputs = (Array.isArray(d?.registry_outputs) ? d.registry_outputs : [])
    .filter(ch => ch && ch.installed !== false && ch.core !== false);
  const core = outputs.find(ch => ch.core === true && purposeSet.has(ch.purpose));
  if (core) return core;
  // Older telemetry lacks explicit ownership metadata.
  return outputs.find(ch => ch && idSet.has(String(ch.id || ''))) ||
    outputs.find(ch => ch && purposeSet.has(String(ch.purpose || '')));
}
function configuredOutputDemand(channel, fallbackDemand = 0) {
  const legacy = Number(fallbackDemand);
  const registry = Number(channel?.demand);
  return Math.max(0, Math.min(1, Math.max(
    Number.isFinite(legacy) ? legacy : 0,
    Number.isFinite(registry) ? registry : 0
  )));
}
function registryOutputIsRelay(ch) {
  const driver = Number(ch?.driver);
  return driver === 4 || driver === 11; // native GPIO relay or TCA9554 I2C relay
}
function currentReadingText(amps, healthy, digits = 1) {
  return healthy === true && Number.isFinite(amps) ? amps.toFixed(digits) + ' A' : 'N/A';
}
function relayDemandActive(demand) {
  return Number(demand) > 0;
}
function relayTwoPositionHigh(demand) {
  return Number(demand) >= 0.5;
}
function selectedEgtKey(d) {
  return d?.egt_source === 2 ? 'tit'
    : (d?.egt_source === 1 ? 'tot' : (d?.has_tot ? 'tot' : (d?.has_tit ? 'tit' : null)));
}
const SEQUENCE_BLOCK_LABELS = {
  OilPrime:'Build Oil Pressure', StarterSpin:'Spin Up Starter',
  FuelOpen:'Open Main Fuel Shutoff', FlameConfirm:'Wait for Flame',
  TempConfirm:'Wait for Temperature', TimedDelay:'Timed Delay',
  FuelPumpIdle:'Set Main Fuel for Idle', ModifiedIdle:'Set Main Fuel for Raised Idle', Spool:'Accelerate to Idle',
  SafetyHold:'Final Startup Checks', AirstarterOn:'Air Starter Valve Open', AirstarterOff:'Air Starter Valve Close',
  CoolFanOn:'Cooling Fan On', CoolFanOff:'Cooling Fan Off', IgniterOn:'Ignition Output On', IgniterOff:'Ignition Output Off',
  FuelSolClose:'Close Main Fuel Shutoff', StarterEnOn:'Starter Enable On', StarterEnOff:'Starter Enable Off',
  OilPumpOn:'Oil Pump On', OilPumpOff:'Oil Pump Off', OilScavengeOn:'Scavenge On', OilScavengeOff:'Scavenge Off',
  StarterOff:'Starter Off', ImmediateCut:'Cut Fuel and Ignition', RPMDrop:'Wait for Rotor to Slow',
  CooldownSpin:'Cooldown', FinalStop:'Wait for Complete Stop', FuelPulse:'Pulse Main Fuel Shutoff',
  WaitTOTCool:'Wait for Safe Restart Temperature', ThrottleSet:'Set Main Fuel Demand', SetOutput:'Set Output',
  WaitForInput:'Wait for Input', WaitForInputOff:'Wait for Input to Release',
  ABPumpOn:'Afterburner Fuel Pump On', ABPumpOff:'Afterburner Fuel Pump Off', ABIgnOn:'Afterburner Igniter On',
  ABIgnOff:'Afterburner Igniter Off', ABSolOpen:'Afterburner Fuel Valve Open', ABSolClose:'Afterburner Fuel Valve Close',
  ABCheckReady:'Check Afterburner Entry Conditions', ABIgnite:'Ignite Afterburner',
  ABFlameConfirm:'Wait for Afterburner Flame', ABStabilize:'Stabilize Afterburner',
  BleedOpen:'Bleed Valve Open', BleedClose:'Bleed Valve Close',
  FuelPumpRamp:'Secondary / Auxiliary Fuel Pump Ramp', FuelPump2Set:'Secondary / Auxiliary Fuel Pump Set',
  FuelPump2On:'Secondary / Auxiliary Fuel Pump On', FuelPump2Off:'Secondary / Auxiliary Fuel Pump Off',
  GovernorHold:'Wait for N2 Speed Control'
};
function sequenceBlockLabel(id) { return /^custom_/.test(id) ? 'Custom step' : SEQUENCE_BLOCK_LABELS[id] || id || '—'; }
function friendlyEventText(text) {
  const value = String(text || '');
  const match = /^(Seq|Aborted at|Shutdown fault at):\s*(.+)$/.exec(value);
  if (!match) return value;
  const prefix = match[1] === 'Seq' ? 'Sequence' : match[1];
  return `${prefix}: ${sequenceBlockLabel(match[2])}`;
}

// ── Unit preferences (persisted in localStorage) ─────────────
const _unitPrefs = (() => { try { return JSON.parse(localStorage.getItem('ot_units') || '{}'); } catch { return {}; } })();
function _saveUP() { try { localStorage.setItem('ot_units', JSON.stringify(_unitPrefs)); } catch {} }
function tempUnit()   { return _unitPrefs.temp  || 'C'; }
function pressUnit()  { return _unitPrefs.press || 'bar'; }
function setTempUnit(v, redraw = true)  { _unitPrefs.temp  = v; _saveUP(); applyUnitLabels(); if (redraw && _lastData) applyData(_lastData); }
function setPressUnit(v, redraw = true) { _unitPrefs.press = v; _saveUP(); applyUnitLabels(); if (redraw && _lastData) applyData(_lastData); }
function toDispTemp(c)   { return tempUnit()  === 'F'   ? c * 9/5 + 32  : c; }
function fromDispTemp(v) { return tempUnit()  === 'F'   ? (v - 32) * 5/9 : v; }
function toDispTempDelta(c)   { return tempUnit() === 'F' ? c * 9/5 : c; }
function fromDispTempDelta(v) { return tempUnit() === 'F' ? v * 5/9 : v; }
function toDispPress(b)  { return pressUnit() === 'psi' ? b * 14.5038   : b; }
function fromDispPress(v){ return pressUnit() === 'psi' ? v / 14.5038   : v; }
function dispTempUnit()  { return tempUnit()  === 'F'   ? '°F' : '°C'; }
function dispPressUnit() { return pressUnit() === 'psi' ? 'PSI' : 'bar'; }
function fmtInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '-';
}
function applyUnitLabels() {
  document.querySelectorAll('[data-unit="temp"]').forEach( el => el.textContent = dispTempUnit());
  document.querySelectorAll('[data-unit="press"]').forEach(el => el.textContent = dispPressUnit());
  const bt = document.getElementById('unit-temp-btn');
  if (bt) {
    bt.textContent = dispTempUnit();
    bt.title = `Currently displaying ${dispTempUnit()}. Click to use ${tempUnit() === 'C' ? '°F' : '°C'}.`;
  }
  const bp = document.getElementById('unit-press-btn');
  if (bp) {
    bp.textContent = dispPressUnit();
    bp.title = `Currently displaying ${dispPressUnit()}. Click to use ${pressUnit() === 'bar' ? 'PSI' : 'bar'}.`;
  }
}

document.addEventListener('click', event => {
  if (event.defaultPrevented || event.target.closest('a,button,input,select,textarea,label,summary,[role="button"]')) return;
  const card = event.target.closest('.card,.gs-banner');
  const details = card?.querySelector(':scope > .dashboard-card-details');
  if (!details?.getClientRects().length || window.getSelection()?.toString()) return;
  details.open = !details.open;
});

function applyContextTooltips(root = document) {
  root.querySelectorAll('.tool-card, .cfg-field, .hw-field, .hw-item-card').forEach(el => {
    if (el.title) return;
    const label = el.querySelector('.tool-name, .cfg-label, .hw-label, b')?.textContent?.trim() || '';
    const desc = el.querySelector('.tool-desc, .cfg-desc, .hw-desc')?.textContent?.trim() || '';
    if (desc) el.title = label ? label + ': ' + desc : desc;
  });
}
window.applyContextTooltips = applyContextTooltips;

function organizeDashboardCards() {
  const groups = {
    'temperature-cards': ['n1-card', 'n2-card', 'tot-card', 'tit-card'],
    'speed-cards': ['oil-card', 'oil-temp-card', 'oilpump-current-card'],
    'combustion-cards': ['flame-card', 'fuel-press-card', 'fuel-flow-card'],
    'pressure-cards': ['p1-card', 'p2-card'],
    'electrical-cards': ['batt-card', 'torque-card', 'thrust-card', 'glow-current-card',
      'igniter-current-card', 'igniter2-current-card']
  };
  Object.entries(groups).forEach(([targetId, cardIds]) => {
    const target = document.getElementById(targetId);
    if (!target) return;
    cardIds.forEach(cardId => {
      const card = document.getElementById(cardId);
      if (card) target.appendChild(card);
    });
  });
  const modeRow = document.querySelector('.mode-row');
  const advActSection = document.getElementById('adv-act-section');
  if (modeRow && advActSection) (document.getElementById('engine-grid') || modeRow).insertAdjacentElement('afterend', advActSection);
  if (modeRow) {
    let outputCards = document.getElementById('actuator-output-cards');
    if (!outputCards) {
      outputCards = document.createElement('section');
      outputCards.id = 'actuator-output-cards';
      outputCards.className = 'grid-2 telemetry';
    }
    ['throttle-output-card', 'oil-output-card'].forEach(cardId => {
      const card = document.getElementById(cardId);
      if (card) outputCards.appendChild(card);
    });
    const anchor = advActSection || modeRow;
    anchor.insertAdjacentElement('afterend', outputCards);
  }
  const fixedSections = {
    'switch-inputs-card':'di-states-wrap', 'governor-card':'governor-section',
    'actuator-outputs-card':'adv-act-section', 'afterburner-card':'ab-section'
  };
  Object.entries(fixedSections).forEach(([cardId, sectionId]) => {
    const card = document.getElementById(cardId);
    const section = document.getElementById(sectionId);
    if (card && section) section.appendChild(card);
  });
  const secondary = document.getElementById('dashboard-secondary-cards');
  if (secondary) ['last-event-card','uptime-card','hour-meter-card','relight-card',
    'extra-cooldown-card','system-card'].forEach(id => {
    const card = document.getElementById(id);
    if (card) secondary.appendChild(card);
  });
  initializeDashboardCardEditing();
  if (_dashboardCustomOrder) activateDashboardCustomLayout(false);
}

const DASHBOARD_CARD_PREF_KEY = 'ot_dashboard_hidden_cards_v1';
const DASHBOARD_ORDER_PREF_KEY = 'ot_dashboard_card_order_v1';
const DASHBOARD_VIEW_PREF_KEY = 'ot_dashboard_card_views_v1';
const DASHBOARD_CUSTOM_CARD_IDS = [
  'n1-card','n2-card','tot-card','tit-card','oil-card','oil-temp-card','oilpump-current-card',
  'flame-card','fuel-press-card','fuel-flow-card','p1-card','p2-card','batt-card','torque-card',
  'thrust-card','glow-current-card','igniter-current-card','igniter2-current-card',
  'throttle-output-card','oil-output-card','switch-inputs-card','governor-card',
  'actuator-outputs-card','afterburner-card','last-event-card','uptime-card',
  'hour-meter-card','relight-card','extra-cooldown-card','system-card',
  'dashboard-controls-card','getting-started-banner','run-summary-card','seq-progress-section','dashboard-warnings-card'
];
const dashboardCardCanHide = id => !['dashboard-controls-card','dashboard-warnings-card'].includes(id);
const dashboardCardIdAllowed = id => DASHBOARD_CUSTOM_CARD_IDS.includes(id) ||
  /^registry-(?:output-)?card-[a-zA-Z0-9_-]{1,64}$/.test(id) || /^internal-variable-[a-z0-9_]{1,18}$/.test(id);
function dashboardCardIds() {
  return [...DASHBOARD_CUSTOM_CARD_IDS, ...Array.from(document.querySelectorAll('.registry-input-card[id], .registry-output-card[id]:not(.registry-output-row), .internal-variable-card[id]'), card => card.id)];
}
let _dashboardCardViews = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem(DASHBOARD_VIEW_PREF_KEY) || '{}');
    return Object.fromEntries(Object.entries(parsed || {}).filter(([id, value]) =>
      dashboardCardIdAllowed(id) && id !== 'dashboard-warnings-card' && value && ['normal','reduced','minimal'].includes(value.detail) &&
      ['auto','small','medium','wide'].includes(value.size)));
  } catch (_) { return {}; }
})();
const DASHBOARD_LIMIT_FIELDS = {
  'n1-card':'rpm_limit', 'n2-card':'n2_rpm_limit',
  'tot-card':'tot_limit', 'tit-card':'sf_tit',
  'oil-card':'oil_rm', 'oil-temp-card':'sf_ot',
  'fuel-press-card':'sf_fp', 'batt-card':'sf_bv', 'p1-card':'sf_p1t', 'p2-card':'sf_p2t', 'torque-card':'sf_tqt'
};
let _dashboardHiddenCards = (() => {
  let hidden = new Set();
  try {
    const value = JSON.parse(localStorage.getItem(DASHBOARD_CARD_PREF_KEY) || '[]');
    if (Array.isArray(value)) hidden = new Set(value.filter(id => dashboardCardIdAllowed(id) && dashboardCardCanHide(id)));
  } catch (_) {}
  // Keep earlier Hide guide choices in the same list as other hidden cards.
  try {
    const key = 'ot_gs_dismissed';
    if (localStorage.getItem(key) === '1' || sessionStorage.getItem(key) === '1') {
      hidden.add('getting-started-banner');
      localStorage.setItem(DASHBOARD_CARD_PREF_KEY, JSON.stringify([...hidden]));
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    }
  } catch (_) {}
  return hidden;
})();
let _dashboardCustomOrder = (() => {
  try {
    const value = JSON.parse(localStorage.getItem(DASHBOARD_ORDER_PREF_KEY) || 'null');
    if (!Array.isArray(value) || !value.length) return null;
    const order = [...new Set(value.filter(dashboardCardIdAllowed))];
    // Older personal layouts kept these blocks above the movable cards.
    // Preserve that placement until the user chooses a different order.
    const migrated = order.includes('dashboard-controls-card') ? order :
      ['getting-started-banner','seq-progress-section','run-summary-card','dashboard-controls-card',...order];
    // Warnings previously stayed above even a personal layout. Preserve that
    // position until the user explicitly moves the new warnings slot.
    return migrated.includes('dashboard-warnings-card') ? migrated : ['dashboard-warnings-card',...migrated];
  } catch (_) { return null; }
})();

function dashboardCardLabel(card) {
  return (card.dataset.dashboardLabel || card.querySelector('.label')?.textContent || card.id)
    .replace(/\s+/g, ' ').trim() || card.id;
}

function saveDashboardCardPrefs() {
  try { localStorage.setItem(DASHBOARD_CARD_PREF_KEY, JSON.stringify([..._dashboardHiddenCards])); } catch (_) {}
}

function dashboardVariableCard(id) { return id.startsWith('internal-variable-'); }
function dashboardCardIsHidden(id) {
  return dashboardVariableCard(id) ? _dashboardCardViews[id]?.visible !== true : _dashboardHiddenCards.has(id);
}
function setDashboardVariableVisibility(id, visible) {
  _dashboardCardViews[id] = {...{detail:'normal',size:'auto'}, ..._dashboardCardViews[id], visible};
  try { localStorage.setItem(DASHBOARD_VIEW_PREF_KEY, JSON.stringify(_dashboardCardViews)); } catch (_) {}
}
function hideDashboardCard(id) {
  if (!dashboardCardCanHide(id)) return;
  if (dashboardVariableCard(id)) setDashboardVariableVisibility(id, false);
  else { _dashboardHiddenCards.add(id); saveDashboardCardPrefs(); }
  refreshDashboardCardVisibility();
}

function refreshDashboardCardVisibility() {
  refreshDashboardWarnings();
  const hiddenIds = dashboardCardIds().filter(dashboardCardIsHidden);
  dashboardCardIds().forEach(id => {
    if (!dashboardCardCanHide(id)) _dashboardHiddenCards.delete(id);
    document.getElementById(id)?.classList.toggle('dashboard-user-hidden', dashboardCardIsHidden(id));
  });
  const engineGrid = document.getElementById('engine-grid');
  let hasReadings = false;
  document.querySelectorAll('.telemetry-group').forEach(group => {
    const cards = Array.from(group.querySelectorAll('.dashboard-customizable-card'));
    const hasShownFittedCard = cards.some(card => card.style.display !== 'none' && !dashboardCardIsHidden(card.id));
    if (group.parentElement === engineGrid && group.style.display !== 'none' && hasShownFittedCard) hasReadings = true;
    group.classList.toggle('dashboard-group-user-empty', cards.length > 0 && !hasShownFittedCard);
  });
  engineGrid?.classList.toggle('dashboard-group-user-empty', !hasReadings);
  const restore = document.getElementById('dashboard-hidden-cards');
  const editing = document.body.classList.contains('dashboard-card-editing');
  const visibleHiddenCount = hiddenIds.filter(id => {
    const card = document.getElementById(id);
    return card && card.style.display !== 'none';
  }).length;
  const editButton = document.getElementById('dashboard-card-edit-btn');
  if (editButton) editButton.textContent = editing ? 'Done'
    : visibleHiddenCount ? `Edit cards (${visibleHiddenCount} hidden)` : 'Edit cards';
  const arrange = document.getElementById('dashboard-arrange-btn');
  if (arrange) arrange.hidden = !editing || !!_dashboardCustomOrder;
  const reset = document.getElementById('dashboard-reset-btn');
  if (reset) reset.hidden = !editing || (!_dashboardCustomOrder && !_dashboardHiddenCards.size && !Object.keys(_dashboardCardViews).length);
  if (!restore) return;
  restore.hidden = !editing || hiddenIds.length === 0;
  if (restore.hidden) {
    restore.replaceChildren();
    return;
  }
  // Keep the focused button attached through telemetry updates.
  if (restore.childElementCount === hiddenIds.length + 1 && hiddenIds.every((id,i) => {
    const button = restore.children[i+1];
    return button.dataset.card === id && button.textContent === 'Show ' + dashboardCardLabel(document.getElementById(id));
  })) return;
  restore.replaceChildren();
  const label = document.createElement('span');
  label.textContent = 'Show cards:';
  restore.appendChild(label);
  hiddenIds.forEach(id => {
    const card = document.getElementById(id);
    if (!card) return;
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.card = id;
    button.textContent = 'Show ' + dashboardCardLabel(card);
    button.addEventListener('click', () => {
      if (dashboardVariableCard(id)) setDashboardVariableVisibility(id, true);
      else { _dashboardHiddenCards.delete(id); saveDashboardCardPrefs(); }
      refreshDashboardCardVisibility();
    });
    restore.appendChild(button);
  });
}

function refreshDashboardWarnings() {
  const card = document.getElementById('dashboard-warnings-card');
  const content = document.getElementById('dashboard-warnings-content');
  if (!card || !content) return;
  // Existing telemetry code owns the banners' display states. Inspect those
  // states without polling, cloning banners or adding a mutation observer.
  const active = Array.from(content.children).some(banner => banner.style.display !== 'none' && !banner.hidden);
  card.style.display = active || document.body.classList.contains('dashboard-card-editing') ? '' : 'none';
}

function addCardSelect(card, settings, key, title, options) {
      const id=card.id;
      const label = document.createElement('label');
      label.append(title + ' ');
      const select = document.createElement('select');
      select.setAttribute('aria-label', title + ' for ' + dashboardCardLabel(card));
      select.dataset.dashboardSetting = key;
      options.forEach(([value, text]) => select.add(new Option(text, value)));
      select.addEventListener('change', () => {
        _dashboardCardViews[id] = {...{detail:'normal',size:'auto'}, ..._dashboardCardViews[id], [key]:select.value};
        try { localStorage.setItem(DASHBOARD_VIEW_PREF_KEY, JSON.stringify(_dashboardCardViews)); } catch (_) {}
        if (key === 'size' && !_dashboardCustomOrder) activateDashboardCustomLayout();
        applyDashboardCardView(card);
        refreshDashboardCardVisibility();
      });
      label.appendChild(select); settings.appendChild(label);
    }
function addChartChoice(card){
  const settings=card.querySelector('.dashboard-card-settings');
  if(!settings || settings.querySelector('[data-dashboard-setting="chart"]'))return;
  addCardSelect(card,settings,'chart','Graph',[['trend','Sparkline'],['bar','Bar'],['both','Both']]);
  applyDashboardCardView(card);
}
function initializeDashboardCardEditing() {
  dashboardCardIds().forEach(id => {
    const card = document.getElementById(id);
    if (!card || card.classList.contains('dashboard-customizable-card')) return;
    card.classList.add('dashboard-customizable-card');
    card._dashboardHome = document.createComment('dashboard home: ' + id);
    card.before(card._dashboardHome);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'dashboard-hide-card';
    button.textContent = '−';
    button.setAttribute('aria-label', 'Hide ' + dashboardCardLabel(card));
    button.title = 'Hide this card in this browser';
    button.addEventListener('click', event => {
      event.stopPropagation();
      hideDashboardCard(id);
    });
    if (dashboardCardCanHide(id)) card.appendChild(button);
    const drag = document.createElement('button');
    drag.type = 'button';
    drag.className = 'dashboard-drag-handle';
    drag.title = 'Drag to reorder; arrow keys also work';
    drag.setAttribute('aria-label', 'Drag to reorder ' + dashboardCardLabel(card) + '; use arrow keys');
    drag.innerHTML = '<span class="drag-grip" aria-hidden="true"></span>';
    wireDashboardDragHandle(card, drag);
    card.appendChild(drag);
    const primary = card.querySelector(':scope > .value, :scope > .flame-raw-val');
    if (primary) {
      primary.classList.add('dashboard-primary-value');
      const unit = document.createElement('span');
      unit.className = 'dashboard-minimal-unit';
      const units = {'n1-card':'RPM','n2-card':'RPM','tot-card':'temp','tit-card':'temp',
        'oil-temp-card':'temp','oil-card':'press','p1-card':'press','p2-card':'press',
        'fuel-press-card':'press','batt-card':'V','torque-card':'Nm','thrust-card':'N',
        'glow-current-card':'A','igniter-current-card':'A','igniter2-current-card':'A',
        'oilpump-current-card':'A','fuel-flow-card':'L/min'};
      const kind = units[id];
      if (kind === 'temp' || kind === 'press') unit.dataset.unit = kind;
      unit.textContent = kind === 'temp' ? dispTempUnit() : kind === 'press' ? dispPressUnit()
        : kind || card.dataset.dashboardUnit || '';
      primary.after(unit);
    }
    const settings = document.createElement('div');
    settings.className = 'dashboard-card-settings';
    if (primary) addCardSelect(card,settings,'detail', 'Detail', [['normal','Normal'],['reduced','Reduced'],['minimal','Minimal']]);
    if (id !== 'dashboard-warnings-card') addCardSelect(card,settings,'size', 'Size', [['auto','Original'],['small','Small'],['medium','Medium'],['wide','Wide']]);
    if (settings.childElementCount) card.appendChild(settings);
    applyDashboardCardView(card);
    if(card.querySelector('.sparkline') && card.querySelector('.gauge-bar-wrap'))addChartChoice(card);
    const limitField = DASHBOARD_LIMIT_FIELDS[id];
    if (limitField) {
      const links = document.createElement('div');
      links.className = 'dashboard-limit-edit-links';
      const editLink = document.createElement('a');
      editLink.href = '/safety.html#cf-' + limitField;
      editLink.textContent = 'Edit limit & safety →';
      editLink.title = 'Open this sensor’s limit and its safety switch on Safety';
      links.appendChild(editLink);
      if (id === 'tot-card' || id === 'tit-card') {
        const startupLink = document.createElement('a');
        startupLink.href = '/safety.html#cf-sf_st';
        startupLink.textContent = 'Edit STARTUP EGT limit →';
        startupLink.title = 'During STARTUP this limit replaces the normal TOT/TIT Dashboard reference';
        links.appendChild(startupLink);
      }
      card.appendChild(links);
    }
  });
  refreshDashboardCardVisibility();
}

function applyDashboardCardView(card) {
  const view = card.id === 'dashboard-warnings-card' ? {detail:'normal',size:'wide'}
    : _dashboardCardViews[card.id] || {detail:'normal',size:'auto'};
  card.dataset.dashboardDetail = view.detail;
  card.dataset.dashboardSize = view.size;
  const graph=card.querySelector('[data-dashboard-setting="chart"]');
  if(graph){
    graph.disabled=view.detail!=='normal';
    card.dataset.chart=view.detail==='reduced'?'bar':view.chart||'both';
  }
  card.querySelectorAll('[data-dashboard-setting]').forEach(select => {
    select.value = select===graph ? card.dataset.chart : view[select.dataset.dashboardSetting];
  });
}

function saveDashboardCardOrder() {
  const grid = document.getElementById('dashboard-custom-cards');
  if (!grid) return;
  const order = [...grid.children].map(card => card.id);
  // Registry cards may still be waiting for telemetry during an edit.
  _dashboardCustomOrder?.forEach((id,index) => {
    if (!order.includes(id)) order.splice(index,0,id);
  });
  _dashboardCustomOrder = order;
  try { localStorage.setItem(DASHBOARD_ORDER_PREF_KEY, JSON.stringify(_dashboardCustomOrder)); } catch (_) {}
}

function activateDashboardCustomLayout(save = true) {
  const section = document.getElementById('dashboard-custom-section');
  const grid = document.getElementById('dashboard-custom-cards');
  if (!section || !grid) return;
  const cards = dashboardCardIds().map(id => document.getElementById(id)).filter(Boolean);
  const saved = _dashboardCustomOrder;
  if (saved) {
    const rank = new Map(saved.map((id, index) => [id, index]));
    cards.sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity));
  } else {
    cards.sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  cards.forEach(card => grid.appendChild(card));
  document.getElementById('engine-grid')?.before(section);
  section.hidden = false;
  document.body.classList.add('dashboard-custom-layout');
  if (save) saveDashboardCardOrder();
  refreshDashboardCardVisibility();
}
window.activateDashboardCustomLayout = activateDashboardCustomLayout;

function resetDashboardLayout() {
  _dashboardCustomOrder = null;
  _dashboardHiddenCards.clear();
  _dashboardCardViews = {};
  try {
    localStorage.removeItem(DASHBOARD_ORDER_PREF_KEY);
    localStorage.removeItem(DASHBOARD_CARD_PREF_KEY);
    localStorage.removeItem(DASHBOARD_VIEW_PREF_KEY);
  } catch (_) {}
  document.body.classList.remove('dashboard-custom-layout');
  const section = document.getElementById('dashboard-custom-section');
  if (section) section.hidden = true;
  dashboardCardIds().forEach(id => {
    const card = document.getElementById(id);
    if (card?._dashboardHome?.parentNode) card._dashboardHome.after(card);
    if (card) applyDashboardCardView(card);
  });
  organizeDashboardCards();
  refreshDashboardCardVisibility();
}
window.resetDashboardLayout = resetDashboardLayout;

function wireDashboardDragHandle(card, handle) {
  const grid = () => document.getElementById('dashboard-custom-cards');
  const visibleCards = () => [...(grid()?.children || [])].filter(item =>
    item.style.display !== 'none' && !item.classList.contains('dashboard-user-hidden'));
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const cards = visibleCards();
    const index = cards.indexOf(card);
    const target = cards[index + (event.key === 'ArrowUp' ? -1 : 1)];
    if (!target) return;
    grid().insertBefore(card, event.key === 'ArrowUp' ? target : target.nextSibling);
    saveDashboardCardOrder();
    handle.focus();
  });
  handle.addEventListener('pointerdown', event => {
    if (event.button !== undefined && event.button !== 0) return;
    const list = grid();
    if (!list || card.parentElement !== list) return;
    event.preventDefault();
    event.stopPropagation();
    card.classList.add('dashboard-card-dragging');
    let changed = false;
    let pointerX = event.clientX;
    let pointerY = event.clientY;
    let scrollFrame = 0;
    const place = () => {
      const target = document.elementFromPoint(pointerX, pointerY)
        ?.closest('.dashboard-customizable-card');
      if (!target || target === card || target.parentElement !== list) return;
      const bounds = target.getBoundingClientRect();
      const before = pointerY < bounds.top + bounds.height / 3
        || (pointerY < bounds.bottom - bounds.height / 3
          && pointerX < bounds.left + bounds.width / 2);
      list.insertBefore(card, before ? target : target.nextSibling);
      changed = true;
    };
    const autoScroll = () => {
      const edge = 56;
      const speed = pointerY < edge ? -12 : pointerY > window.innerHeight - edge ? 12 : 0;
      if (speed) {
        window.scrollBy(0, speed);
        place();
      }
      scrollFrame = requestAnimationFrame(autoScroll);
    };
    const move = pointerEvent => {
      pointerEvent.preventDefault();
      pointerX = pointerEvent.clientX;
      pointerY = pointerEvent.clientY;
      place();
    };
    const finish = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', finish);
      cancelAnimationFrame(scrollFrame);
      card.classList.remove('dashboard-card-dragging');
      if (changed) saveDashboardCardOrder();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', finish);
    scrollFrame = requestAnimationFrame(autoScroll);
  });
}

function toggleDashboardCardEdit() {
  const editing = !document.body.classList.contains('dashboard-card-editing');
  document.body.classList.toggle('dashboard-card-editing', editing);
  const button = document.getElementById('dashboard-card-edit-btn');
  if (button) button.setAttribute('aria-pressed', editing ? 'true' : 'false');
  refreshDashboardCardVisibility();
}
window.toggleDashboardCardEdit = toggleDashboardCardEdit;

// ── Sparkline circular buffers ────────────────────────────────
function resolveCssColor(color) {
  const m = String(color || '').trim().match(/^var\((--[-_a-zA-Z0-9]+)\)$/);
  if (!m) return color;
  const v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
  return v || color;
}

// Trend graphs deliberately sample the already-received browser state at
// 1 Hz. Live numbers and indicators still update at 3 Hz; graph rendering
// never creates additional ECU requests or work.
const SPARK_LEN = 30;
const SPARK_SAMPLE_PERIOD_MS = 1000;
const SPARK_STORAGE_PREFIX = 'ot_dashboard_sparklines_v2';
const SPARK_MAX_AGE_MS = 15 * 60 * 1000;
let _sparkStorageKey = '';
let _storedSparks = {};
function sparkSeries(key) {
  const values = Array.isArray(_storedSparks[key]) ? _storedSparks[key] : [];
  return values.map(Number).filter(Number.isFinite).slice(-SPARK_LEN);
}
const _sparkN1       = sparkSeries('n1');
const _sparkN2       = sparkSeries('n2');
const _sparkTot      = sparkSeries('tot');
const _sparkTit      = sparkSeries('tit');
const _sparkOilTemp  = sparkSeries('oil_temp');
const _sparkBattVolt = sparkSeries('battery');
const _sparkTorque   = sparkSeries('torque');
const _sparkRegistryInputs = new Map();
let _lastSparkPersistMs = 0;
let _lastSparkSampleMs = 0;

function registryInputSparkSeries(id) {
  const key = 'regin:' + String(id || '');
  if (!_sparkRegistryInputs.has(key)) _sparkRegistryInputs.set(key, sparkSeries(key));
  return _sparkRegistryInputs.get(key);
}

function persistSparklineHistory(force = false) {
  if (!_sparkStorageKey) return;
  const now = Date.now();
  if (!force && now - _lastSparkPersistMs < 1000) return;
  _lastSparkPersistMs = now;
  const series = {
    n1:_sparkN1,n2:_sparkN2,tot:_sparkTot,tit:_sparkTit,oil_temp:_sparkOilTemp,
    battery:_sparkBattVolt,torque:_sparkTorque
  };
  _sparkRegistryInputs.forEach((values, key) => { series[key] = values; });
  try {
    localStorage.setItem(_sparkStorageKey, JSON.stringify({saved_at:now,series}));
  } catch {}
}

// Recent events are remembered here as they arrive, so the ECU never has to read its log.
let _events = null;
function showEvents(text) {
  setText('last-event', text || '—');
  if (!text || !_sparkStorageKey) return;
  const key = _sparkStorageKey + ':events', first = !_events;
  if (first) { try { _events = JSON.parse(localStorage.getItem(key)) || []; } catch { _events = []; } }
  if (_events[0]?.text === text) { if (!first) return; }
  else {
    // An event already present when the page opened has no known time.
    _events.unshift({text, at: first ? 0 : Date.now()});
    _events.length = Math.min(_events.length, 5);
    try { localStorage.setItem(key, JSON.stringify(_events)); } catch {}
  }
  const today = new Date().toDateString();
  const when = at => !at ? '—' : new Date(at).toDateString() === today
    ? new Date(at).toLocaleTimeString([], {hour12:false}) : new Date(at).toLocaleDateString([], {day:'numeric',month:'short'});
  setText('last-event-at', _events[1] ? when(_events[0].at) : '');
  document.getElementById('event-history').replaceChildren(..._events.slice(1).map(event => {
    const row = document.createElement('li'), time = document.createElement('time');
    time.textContent = when(event.at);
    row.append(event.text, time);
    return row;
  }));
}

function scopeSparklineHistory(profileId) {
  const profile = String(profileId || '').trim();
  if (!profile || _sparkStorageKey) return;
  _sensorRanges = null;
  _sparkStorageKey = `${SPARK_STORAGE_PREFIX}:${location.host}:${profile}`;
  try {
    const saved = JSON.parse(localStorage.getItem(_sparkStorageKey) || '{}');
    _storedSparks = saved.saved_at && Date.now() - Number(saved.saved_at) <= SPARK_MAX_AGE_MS
      ? (saved.series || {}) : {};
  } catch { _storedSparks = {}; }
  const restore = (arr, key) => arr.splice(0, arr.length, ...sparkSeries(key));
  restore(_sparkN1, 'n1'); restore(_sparkN2, 'n2'); restore(_sparkTot, 'tot');
  restore(_sparkTit, 'tit'); restore(_sparkOilTemp, 'oil_temp');
  restore(_sparkBattVolt, 'battery'); restore(_sparkTorque, 'torque');
}
window.addEventListener('pagehide', () => persistSparklineHistory(true));

function pushSparkline(arr, val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return;
  arr.push(n);
  while (arr.length > SPARK_LEN) arr.shift();
}

function drawSparkline(canvasId, data, color, scale = null) {
  const c = document.getElementById(canvasId);
  // Hidden trends keep their tiny browser history, but do no canvas work.
  if (!c || !c.getClientRects().length ||
      c.closest('[data-dashboard-detail="reduced"], [data-dashboard-detail="minimal"]')) return;
  const ctx = c.getContext('2d');
  const ratio=Math.min(2,window.devicePixelRatio || 1);
  const w=c.offsetWidth,h=c.offsetHeight;
  if(!w||!h)return;
  if(c.width!==Math.round(w*ratio))c.width=Math.round(w*ratio);
  if(c.height!==Math.round(h*ratio))c.height=Math.round(h*ratio);
  ctx.setTransform(ratio,0,0,ratio,0,0);
  ctx.clearRect(0, 0, w, h);
  if (!data.length) return;
  // Trends show recent variation. Give tiny fluctuations a minimum span
  // so noise around a steady reading does not fill the whole graph.
  const hi=Math.max(...data),lo=Math.min(...data);
  const center=(hi+lo)/2, half=Math.max((hi-lo)*.62,Math.abs(center)*.025,.01);
  const max = scale?.manual ? scale.max : center+half;
  const min = scale?.manual ? scale.min : center-half;
  const range = max - min || 1;
  ctx.strokeStyle = resolveCssColor(color);
  ctx.lineWidth = 1.55;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  data.forEach((v, i) => {
    const x = (i / Math.max(1, data.length - 1)) * w;
    const y = h - Math.max(0, Math.min(1, (v - min) / range)) * (h - 4) - 2;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  if (data.length > 1) {
    ctx.lineTo(w,h); ctx.lineTo(0,h);
    const fade=ctx.createLinearGradient(0,0,0,h);
    fade.addColorStop(0,ctx.strokeStyle); fade.addColorStop(1,'transparent');
    ctx.fillStyle=fade; ctx.globalAlpha=.16; ctx.fill(); ctx.globalAlpha=1;
  }
}

// Display-only sensor scales. They never write ECU configuration or commands.
// Raw ADC validity endpoints are not engineering-unit ranges: do not use them
// as a pressure/voltage scale. Auto follows recent valid readings; a reader
// can pin a labelled engineering-unit range in this browser instead.
const _sensorViews = new Map();
let _sensorRanges = null;
function sensorRangeStore() {
  return (_sparkStorageKey || `ot_dashboard:${location.host}`) + ':display-ranges-v1';
}
function sensorRanges() {
  if (_sensorRanges === null) {
    try { _sensorRanges = JSON.parse(localStorage.getItem(sensorRangeStore()) || '{}'); }
    catch { _sensorRanges = {}; }
    if (!_sensorRanges || typeof _sensorRanges !== 'object' || Array.isArray(_sensorRanges)) _sensorRanges = {};
  }
  return _sensorRanges;
}
function sensorDisplayValue(value, kind) {
  return kind === 'pressure' ? toDispPress(value) : kind === 'temperature' ? toDispTemp(value) : value;
}
function sensorBaseValue(value, kind) {
  return kind === 'pressure' ? value / toDispPress(1)
    : kind === 'temperature' ? (value - toDispTemp(0)) / (toDispTemp(1) - toDispTemp(0)) : value;
}
function sensorDisplayUnit(kind) {
  return kind === 'pressure' ? dispPressUnit() : kind === 'temperature' ? dispTempUnit()
    : ({voltage:'V',current:'A',flow:'L/min',torque:'Nm',thrust:'N',speed:'RPM',generic:'0–1'})[kind] || '';
}
function niceSensorCeiling(value) {
  if (!(value > 0)) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(value)));
  const ratio = value / power;
  return power * (ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10);
}
function sensorViewRange(key, values, reference = 0, normalized = false, limit = 0) {
  const saved = sensorRanges()[key];
  if (saved && Number.isFinite(saved.min) && Number.isFinite(saved.max) && saved.max > saved.min)
    return {min:saved.min,max:saved.max,manual:true};
  if (Number.isFinite(limit)&&limit>0)return {min:0,max:limit/.9,manual:false,limited:true};
  if (normalized) return {min:0,max:1,manual:false};
  const valid = values.filter(Number.isFinite);
  if (Number.isFinite(reference)) valid.push(reference);
  const lo = Math.min(0,...valid), hi = Math.max(0,...valid);
  return {min:lo < 0 ? -niceSensorCeiling(-lo * 1.1) : 0,
    max:hi > 0 ? niceSensorCeiling(hi * 1.1) : lo < 0 ? 0 : 1,manual:false};
}
function openSensorRange(key, trigger) {
  const view = _sensorViews.get(key);
  if (!view) return;
  let dialog = document.getElementById('sensor-range-dialog');
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'sensor-range-dialog';
    dialog.className = 'sensor-range-dialog';
    dialog.setAttribute('aria-labelledby','sensor-range-title');
    dialog.innerHTML = `<form><h2 id="sensor-range-title">Display range</h2>
      <p>Changes this browser's bar and trend view only—not sensor calibration, warnings or shutdown limits.</p>
      <div class="sensor-range-fields"><label>Low <input name="low" type="number" step="any" required></label>
      <label>High <input name="high" type="number" step="any" required></label></div>
      <p class="sensor-range-error" role="status"></p><div class="sensor-range-actions">
      <button type="button" data-range-auto>Use auto range</button><button type="button" data-range-cancel>Cancel</button>
      <button class="primary" type="submit">Save display range</button></div></form>`;
    document.body.appendChild(dialog);
    dialog.querySelector('[data-range-cancel]').onclick = () => dialog.close();
    dialog.addEventListener('close', () => {
      if (dialog._trigger?.isConnected) dialog._trigger.focus();
      else document.querySelector(`[data-sensor-range-key="${CSS.escape(dialog._key)}"]`)?.focus();
    });
    dialog.querySelector('[data-range-auto]').onclick = () => {
      delete sensorRanges()[dialog._key];
      try { localStorage.setItem(sensorRangeStore(),JSON.stringify(sensorRanges())); } catch {}
      dialog.close(); refreshSensorViews();
    };
    dialog.querySelector('form').onsubmit = event => {
      event.preventDefault();
      const current = _sensorViews.get(dialog._key);
      const low = sensorBaseValue(Number(dialog.querySelector('[name="low"]').value),current.kind);
      const high = sensorBaseValue(Number(dialog.querySelector('[name="high"]').value),current.kind);
      if (!Number.isFinite(low) || !Number.isFinite(high) || high <= low) {
        dialog.querySelector('.sensor-range-error').textContent = 'High must be greater than Low.';
        return;
      }
      sensorRanges()[dialog._key] = {min:low,max:high};
      try { localStorage.setItem(sensorRangeStore(),JSON.stringify(sensorRanges())); } catch {}
      dialog.close(); refreshSensorViews();
    };
  }
  dialog._key = key; dialog._trigger = trigger;
  const unit = sensorDisplayUnit(view.kind);
  dialog.querySelector('h2').textContent = `${view.name} display range (${unit})`;
  dialog.querySelector('[name="low"]').value = Number(sensorDisplayValue(view.range.min,view.kind).toPrecision(6));
  dialog.querySelector('[name="high"]').value = Number(sensorDisplayValue(view.range.max,view.kind).toPrecision(6));
  dialog.querySelector('.sensor-range-error').textContent = '';
  dialog.showModal();
}
function sensorCalibrationRange(channel) {
  if (!channel || ['generic','operator','flame'].includes(String(channel.role)) ||
      (Number(channel.temp_interface) === 4 && channel.ntc_use_point_table === false)) return null;
  const points=channel.calibration_points;
  const range=channel.cal_range || (Array.isArray(points)&&points.length>=2?[points[0].raw,points[points.length-1].raw]:null);
  return Array.isArray(range)&&range.length===2&&range.every(v=>Number.isFinite(Number(v)))&&Number(range[1])>Number(range[0])
    ? range.map(Number):null;
}
function sensorCalibrationChannel(channels, purpose) {
  const matches = (channels || []).filter(channel => channel.installed !== false && channel.purpose === purpose);
  return matches.length === 1 ? matches[0] : null;
}
function renderCalibrationCoverage(container, channel, healthy, formatRaw = null) {
  if (!container) return;
  let note=container.querySelector(':scope > .calibration-coverage-note');
  const range=sensorCalibrationRange(channel), raw=Number(channel?.raw);
  const outside=range&&healthy===true&&channel?.raw!=null&&Number.isFinite(raw)&&(raw<range[0]||raw>range[1]);
  if (!range||(!outside&&!formatRaw)) {
    note?.remove();return;
  }
  if(!note){note=document.createElement('div');note.className='calibration-coverage-note';container.appendChild(note);}
  note.textContent=formatRaw?`Calibrated: ${formatRaw(range[0])} – ${formatRaw(range[1])}${outside?' · estimated':''}`
    :'Outside calibrated range · estimated';
  note.title=outside?'Continues the end of the calibration curve as a straight line. Check against a known reference.'
    :'Range covered by the saved calibration points.';
}
function renderSensorView(card, key, name, value, healthy, kind, sample, reference = 0, canvasId = '', limit = 0, shutdownEnabled = false, channel = null) {
  if (!card) return;
  renderCalibrationCoverage(card,channel,healthy);
  const arr = registryInputSparkSeries('view:' + key);
  const valid = healthy !== false && value !== null && value !== undefined && Number.isFinite(Number(value));
  if (!valid) arr.length = 0; // Never carry a plausible line through a sensor fault.
  else if (sample) pushSparkline(arr,Number(value));
  const values = valid ? [...arr,Number(value)] : arr;
  const hasLimit=Number.isFinite(limit)&&limit>0;
  const range = sensorViewRange(key,values,reference,kind === 'generic',limit);
  _sensorViews.set(key,{name,kind,range});
  let wrap = card.querySelector('.sensor-view');
  if (!wrap) {
    wrap = document.createElement('div'); wrap.className = 'sensor-view';
    wrap.innerHTML = `<div class="gauge-bar-wrap sensor-view-track"><div class="gauge-bar"></div></div>
      <button type="button" class="sensor-view-scale"></button>`;
    const canvas = canvasId && document.getElementById(canvasId);
    if (canvas) card.insertBefore(wrap,canvas); else card.appendChild(wrap);
    if (!canvas) {
      const created = document.createElement('canvas'); created.className = 'sparkline';
      created.id = 'sensor-view-' + key.replace(/[^a-zA-Z0-9_-]/g,'_');
      wrap.appendChild(created);
    }
  }
  if(!card.dataset.chart)addChartChoice(card);
  const track = wrap.querySelector('.sensor-view-track');
  track.classList.toggle('sensor-view-unavailable',!valid);
  track.setAttribute('role','meter'); track.setAttribute('aria-label',`${name} display range`);
  track.setAttribute('aria-valuemin',sensorDisplayValue(range.min,kind));
  track.setAttribute('aria-valuemax',sensorDisplayValue(range.max,kind));
  if (valid) track.setAttribute('aria-valuenow',sensorDisplayValue(Number(value),kind));
  else track.removeAttribute('aria-valuenow');
  track.querySelector('.gauge-bar').style.width = valid
    ? Math.max(0,Math.min(100,(Number(value)-range.min)/(range.max-range.min)*100))+'%' : '0%';
  const fill=track.querySelector('.gauge-bar'),reading=card.querySelector('.value');
  const ratio=hasLimit&&valid?Number(value)/limit:0;
  fill.style.background=hasLimit&&valid?shutdownGaugeColor(ratio):'';
  if(reading&&['p1','p2','torque'].includes(key))reading.style.color=limitReadingColor(ratio);
  let marker=track.querySelector('.sensor-limit-marker');
  if(!marker){marker=document.createElement('span');marker.className='sensor-limit-marker';marker.setAttribute('aria-hidden','true');track.appendChild(marker);}
  const markerPosition=(limit-range.min)/(range.max-range.min)*100;
  marker.hidden=!hasLimit||markerPosition<0||markerPosition>100;
  marker.style.left=markerPosition+'%';
  track.title=hasLimit?(shutdownEnabled?'Shutdown limit':'Advisory limit — automatic shutdown off')+': '+Number(sensorDisplayValue(limit,kind).toPrecision(4))+' '+sensorDisplayUnit(kind)+'. Setting: Safety.':'Display range only — no shutdown limit set.';
  const outside = valid && (Number(value) < range.min || Number(value) > range.max);
  const format = val => Number(sensorDisplayValue(val,kind).toPrecision(4));
  const scaleButton = wrap.querySelector('button');
  scaleButton.textContent = `${format(range.min)}–${format(range.max)} ${sensorDisplayUnit(kind)} · ${range.manual?'fixed':range.limited?'limit scale':'auto'}${hasLimit?' · limit '+format(limit)+(shutdownEnabled?'':' (advisory)'):''}${hasLimit&&marker.hidden?' · limit outside view':''}${outside?' · outside view':''}`;
  scaleButton.title = hasLimit?'Saved limit controls warning colours and the marker. Select to change the display range; Use auto range restores the saved-limit scale.':'Display scale only—not a safe operating range. Select to set a fixed range or restore automatic scaling.';
  scaleButton.setAttribute('aria-label',`Set ${name} display range`);
  scaleButton.dataset.sensorRangeKey = key;
  scaleButton.onclick = () => openSensorRange(key,scaleButton);
  const canvas = canvasId ? document.getElementById(canvasId) : wrap.querySelector('canvas');
  canvas.setAttribute('role','img');
  canvas.setAttribute('aria-label',`${name}: up to 30 recent valid samples, sampled once per second`);
  canvas.title = 'Recent trend, about 30 seconds while connected. Sensor faults clear the trace.';
  drawSparkline(canvas.id,arr,'var(--accent)',range);
}
function renderAdditionalSensorViews(d,sample) {
  if (!isDashboardPage()) return;
  const rows = [
    ['oil','oil-card','oil','has_oil_press','oil_healthy','pressure','Oil pressure','oil_demand'],
    ['p1','p1-card','p1','has_p1','p1_healthy','pressure',lbl('p1')],
    ['p2','p2-card','p2','has_p2','p2_healthy','pressure',lbl('p2')],
    ['fuel-press','fuel-press-card','fuel_press','has_fuel_press','fuel_press_healthy','pressure','Fuel pressure'],
    ['batt','batt-card','batt_voltage','has_batt_voltage','batt_healthy','voltage','Battery voltage',null,'batt-sparkline'],
    ['torque','torque-card','torque','has_torque','torque_healthy','torque','Torque',null,'torque-sparkline'],
    ['thrust','thrust-card','thrust','has_thrust','thrust_healthy','thrust','Thrust'],
    ['glow-current','glow-current-card','glow_current_amps','has_glow_current','glow_current_healthy','current','Glow plug current'],
    ['igniter-current','igniter-current-card','igniter_current_amps','has_igniter_current','igniter_current_healthy','current','Igniter current'],
    ['igniter2-current','igniter2-current-card','igniter2_current_amps','has_igniter2_current','igniter2_current_healthy','current','Secondary igniter current'],
    ['oilpump-current','oilpump-current-card','oil_pump_current_amps','has_oil_pump_current','oil_pump_current_healthy','current','Oil pump current'],
    ['fuel-flow','fuel-flow-card','fuel_flow','has_fuel_flow','fuel_flow_healthy','flow','Fuel flow']
  ];
  rows.forEach(([key,id,field,fitted,health,kind,name,reference,canvas]) => {
    const card = document.getElementById(id);
    if (!card || !d[fitted]) return;
    const trip={p1:['p1_trip_bar',1],p2:['p2_trip_bar',2],torque:['torque_trip_nm',4]}[key];
    const purpose={oil:'oil_pressure','oil-temp':'oil_temperature',p1:'p1_pressure',p2:'p2_pressure',
      'fuel-press':'fuel_pressure',batt:'battery_voltage',torque:'torque',thrust:'thrust',
      'fuel-flow':'fuel_flow','glow-current':'glow_current','igniter-current':'igniter_current',
      'igniter2-current':'igniter2_current','oilpump-current':'oil_pump_current'}[key];
    const channel=sensorCalibrationChannel(d.registry_inputs,purpose);
    const reading = kind === 'current' && !(d[health] === true && Number.isFinite(d[field])) ? null : d[field];
    renderSensorView(card,key,name,reading,d[health],kind,sample,reference?Number(d[reference]):0,canvas,
      trip?Number(d[trip[0]]||0):0,trip?!!(Number(d.trip_enabled||0)&trip[1]):false,channel);
    if (d[health] === false && kind !== 'current') {
      const value = card.querySelector('.value');
      if (value) { value.textContent = kind === 'torque' || kind === 'thrust' ? 'N/A' : '—'; value.style.color = ''; }
    }
  });
}
function refreshSensorViews() {
  if (!_lastData) return;
  renderAdditionalSensorViews(_lastData,false);
  renderRegistryInputCards(_lastData,false);
}

// ── Compact live telemetry ────────────────────────────────────
// One bounded REST sample at 3 Hz keeps the controls and primary engine data
// visibly responsive on Classic. Browsers reuse the HTTP connection; only one
// request may be in flight, and every response is a complete JSON document.
// Optional diagnostics still rotate between frames to preserve the single-MSS
// payload and the fixed ECU memory envelope.
const LIVE_TELEMETRY_PERIOD_MS = 333;
let _lastMsgMs = 0;
let _restFallbackTimer = null;
let _restFallbackInFlight = false;
let _telemetryTextRevision = null;
let _pendingTelemetryTextRevision = null;
let _telemetryTextInFlight = false;
let _telemetryPauseDepth = 0;
let _lastUptimeS = null;
let _lastBootCount = null;
let _statusHeartbeatTimer = null;
let _statusHeartbeatInFlight = false;
let _staleTimer = null;
let _telemetryStale = false;
let _dashboardBootstrapTimer = null;
let _dashboardBootstrapRetryTimer = null;
let _dashboardSnapshotRequest = null;
let _dashboardSnapshotReady = false;
let _dashboardSnapshotEcu = '';
let _dashboardStartPending = '';

function isLiveTelemetryPage() {
  if (document.body?.dataset?.page === 'dashboard') return true;
  return location.pathname === '/' ||
    location.pathname === '/index.html' ||
    location.pathname === '/calibration.html';
}
function isDashboardPage() {
  if (document.body?.dataset?.page === 'dashboard') return true;
  return location.pathname === '/' || location.pathname === '/index.html';
}
function isConfigPage() {
  return location.pathname === '/config.html' ||
    location.pathname === '/controllers.html' || location.pathname === '/safety.html' ||
    location.pathname === '/system.html';
}
function isCalibrationPage() {
  return location.pathname === '/calibration.html';
}
function usesGlobalTelemetry() {
  return isLiveTelemetryPage();
}
function pageStartsTelemetryAfterSetup() {
  return isConfigPage() || isCalibrationPage();
}
function hasPageLocalTelemetry() {
  return location.pathname === '/hardware.html' ||
    location.pathname === '/sequence.html' ||
    location.pathname === '/tools.html';
}

function desiredPullPeriodMs() {
  if (!isLiveTelemetryPage()) return 2000;
  if (isConfigPage()) return 1000;
  return LIVE_TELEMETRY_PERIOD_MS;
}

function requestTelemetryNow() {
  return restTelemetryFallbackNow();
}

function waitForGlobalTelemetryIdle(timeoutMs = 1500) {
  if (!_restFallbackInFlight && !_telemetryTextInFlight) return Promise.resolve(true);
  return new Promise(resolve => {
    const started = Date.now();
    const poll = () => {
      if (!_restFallbackInFlight && !_telemetryTextInFlight) resolve(true);
      else if (Date.now() - started >= timeoutMs) resolve(false);
      else setTimeout(poll, 25);
    };
    poll();
  });
}
window.OTWaitForTelemetryIdle = waitForGlobalTelemetryIdle;

// Configuration writes briefly need the Classic ESP32's contiguous maintenance
// workspace. Pause new live requests, drain the current one, perform exactly one
// write, then resume the 3 Hz stream. Nested callers are safe and only the outer
// operation restarts telemetry.
async function withGlobalTelemetryPaused(work, timeoutMs = 2500) {
  _telemetryPauseDepth++;
  try {
    const idle = await waitForGlobalTelemetryIdle(timeoutMs);
    if (!idle) throw new Error('Live data stream did not become idle; save was not started');
    return await work();
  } finally {
    _telemetryPauseDepth = Math.max(0, _telemetryPauseDepth - 1);
    if (_telemetryPauseDepth === 0) {
      _lastMsgMs = 0;
      setTimeout(requestTelemetryNow, 0);
    }
  }
}
window.OTWithTelemetryPaused = withGlobalTelemetryPaused;

let telemetryBackoffUntil = 0;
let telemetryUnavailable = '';
async function restTelemetryFallbackNow() {
  if (!isLiveTelemetryPage() || document.hidden || _telemetryPauseDepth > 0 || _restFallbackInFlight || _telemetryTextInFlight) return;
  if (Date.now() < telemetryBackoffUntil) return;
  const freshForMs = Math.max(250, Math.floor(desiredPullPeriodMs() * 0.8));
  if (_lastMsgMs && Date.now() - _lastMsgMs < freshForMs) return;
  _restFallbackInFlight = true;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 1800);
  try {
    const r = await fetch('/api/telemetry', { cache: 'no-store', signal: controller.signal });
    if (r.ok) {
      const d = await r.json();
      const ecu = r.headers.get('X-OpenTurbine-ECU');
      if (isDashboardPage() && ecu && _dashboardSnapshotEcu && ecu !== _dashboardSnapshotEcu) {
        _dashboardSnapshotEcu = '';
        _dashboardSnapshotReady = false;
        _lastData = null;
        _lastUptimeS = null;
        setDashboardSnapshotLoading(true);
        loadDashboardSnapshot();
        return;
      }
      if (Number(d?.cv) === 2 && d.tr !== undefined)
        _pendingTelemetryTextRevision = Number(d.tr) >>> 0;
      _lastMsgMs = Date.now();
      telemetryUnavailable = '';
      setConnectionState(true, 'Connected');
      applyData(d);
    } else if (isDashboardPage()) {
      const busy = [409, 429, 503].includes(r.status);
      await r.text();
      telemetryUnavailable = busy ? 'ECU busy' : 'Live data unavailable';
      const retrySeconds = Number(r.headers.get('Retry-After')) || 1;
      telemetryBackoffUntil = Date.now() + Math.min(5000, Math.max(1000, retrySeconds * 1000));
      setConnectionState(false, telemetryUnavailable);
    }
  } catch (_) {
    telemetryUnavailable = 'Connection lost';
    if (isDashboardPage()) telemetryBackoffUntil = Date.now() + 1000;
    setConnectionState(false, 'Disconnected');
  } finally {
    clearTimeout(timeout);
    _restFallbackInFlight = false;
    if (!telemetryUnavailable && _telemetryPauseDepth === 0 && _pendingTelemetryTextRevision !== null &&
        _pendingTelemetryTextRevision !== _telemetryTextRevision)
      requestTelemetryTextRevision(_pendingTelemetryTextRevision);
  }
}

async function requestTelemetryTextRevision(revision) {
  const wanted = Number(revision) >>> 0;
  if (_telemetryTextRevision === wanted) return;
  _pendingTelemetryTextRevision = wanted;
  if (_telemetryPauseDepth > 0 || _telemetryTextInFlight) return;
  _telemetryTextInFlight = true;
  const requestedRevision = wanted;
  let succeeded = false;
  try {
    const r = await fetch('/api/telemetry_text', { cache:'no-store', signal:AbortSignal.timeout(2500) });
    if (r.ok) {
      const textState = await r.json();
      applyData(textState);
      _telemetryTextRevision = requestedRevision;
      succeeded = true;
    }
  } catch (_) {
    // The next 3 Hz frame retries because the accepted revision is unchanged.
  } finally {
    _telemetryTextInFlight = false;
    if (succeeded && _pendingTelemetryTextRevision !== null &&
        _pendingTelemetryTextRevision !== _telemetryTextRevision)
      requestTelemetryTextRevision(_pendingTelemetryTextRevision);
  }
}

function startRestFallbackTimer() {
  if (_restFallbackTimer || !isLiveTelemetryPage()) return;
  const period = Math.max(LIVE_TELEMETRY_PERIOD_MS, desiredPullPeriodMs());
  _restFallbackTimer = setInterval(restTelemetryFallbackNow, period);
}

function stopGlobalTelemetry() {
  if (_restFallbackTimer) { clearInterval(_restFallbackTimer); _restFallbackTimer = null; }
  if (_statusHeartbeatTimer) { clearInterval(_statusHeartbeatTimer); _statusHeartbeatTimer = null; }
  if (_dashboardBootstrapTimer) { clearTimeout(_dashboardBootstrapTimer); _dashboardBootstrapTimer = null; }
  if (_dashboardBootstrapRetryTimer) { clearTimeout(_dashboardBootstrapRetryTimer); _dashboardBootstrapRetryTimer = null; }
  _restFallbackInFlight = false;
}
function prepareGlobalTelemetryNavigation() {
  if (_restFallbackTimer) { clearInterval(_restFallbackTimer); _restFallbackTimer = null; }
  if (_statusHeartbeatTimer) { clearInterval(_statusHeartbeatTimer); _statusHeartbeatTimer = null; }
  if (_dashboardBootstrapTimer) { clearTimeout(_dashboardBootstrapTimer); _dashboardBootstrapTimer = null; }
  if (_dashboardBootstrapRetryTimer) { clearTimeout(_dashboardBootstrapRetryTimer); _dashboardBootstrapRetryTimer = null; }
}

function setConnectionState(ok, text) {
  const dot = document.getElementById('conn');
  const lbl = document.getElementById('conn-label');
  if (dot) dot.className = 'conn-dot ' + (ok ? 'connected' : 'disconnected');
  if (lbl) {
    lbl.textContent = text || (ok ? 'Connected' : 'Disconnected');
    lbl.style.color = ok ? 'var(--green)' : 'var(--yellow)';
  }
}

async function pollStatusHeartbeat() {
  if (_statusHeartbeatInFlight || document.hidden || _telemetryPauseDepth) return;
  _statusHeartbeatInFlight = true;
  try {
    const r = await fetch('/api/status', { cache:'no-store', signal:AbortSignal.timeout(2500) });
    if (!r.ok) throw new Error('ECU status unavailable');
    const status = await r.json();
    setConnectionState(true, 'Connected');
    window.OTShowMode?.(status.mode);
    if (isConfigPage()) applyData(status);
    window.OTUpdateLogLock?.(status, r.headers.get('X-OpenTurbine-ECU'));
  } catch (_) {
    setConnectionState(false, 'Disconnected');
  } finally {
    _statusHeartbeatInFlight = false;
  }
}

function startStatusHeartbeat() {
  if (usesGlobalTelemetry() || hasPageLocalTelemetry() || _statusHeartbeatTimer) return;
  pollStatusHeartbeat();
  _statusHeartbeatTimer = setInterval(pollStatusHeartbeat, 3000);
}

// ── Apply telemetry frame to DOM ──────────────────────────────
let _lastData = null;
function decodeCompactTelemetry(frame, previous) {
  if (!frame || Number(frame.cv) !== 2 || !Array.isArray(frame.v)) return frame;
  const v = frame.v;
  const amps = value => Number.isFinite(value) ? value / 10 : undefined;
  const out = {
    snapshot_id:frame.s,
    mode:['STANDBY','STARTUP','RUNNING','SHUTDOWN','FAULT'][Number(frame.m)] || 'UNKNOWN',
    n1:v[0], n2:v[1], n1_rpm_accel:v[2], n2_rpm_accel:v[3],
    tot:v[4], tit:v[5], oil:Number(v[6])/100,
    p1:Number(v[7])/100, p2:Number(v[8])/100,
    fuel_press:Number(v[9])/100, fuel_flow:Number(v[10])/10,
    oil_temp:v[11], batt_voltage:frame.bv ? Number(frame.bv[1])/100 : Number(v[12])/10,
    torque:Number(v[13])/10, thrust:Number(v[14])/10,
    throttle_input_raw:v[15], idle_input_raw:v[16],
    // RC PWM inputs use the same published raw slots; expose the explicit
    // microsecond names expected by the calibration controls as well.
    throttle_input_us:v[15], idle_input_us:v[16],
    throttle_input_norm:Number(v[17])/1000, rc_throttle_norm:Number(v[18])/1000,
    throttle_demand:Number(v[19])/1000, throttle_effective:Number(v[20])/1000,
    main_fuel_mapping_minimum:Number.isFinite(v[73]) ? v[73]/1000 : undefined,
    main_fuel_mapping_controller_id:v[74],
    oil_pct:Number(v[21])/10, oil_demand:Number(v[22])/100,
    prop_pitch_demand:Number(v[23])/1000, ab_fuel_offset:Number(v[24])/1000,
    starter_demand:Number(v[25])/1000, ab_pump_demand:Number(v[26])/1000,
    fuel_pump2_demand:Number(v[27])/1000, glow_plug_pct:Number(v[28])/10,
    wet_glow_fuel_pct:Number(v[29])/10,
    cool_fan_demand:Number(v[30])/1000, oil_scavenge_demand:Number(v[31])/1000,
    bleed_valve_demand:Number(v[32])/1000,
    glow_current_amps:amps(v[33]), igniter_current_amps:amps(v[34]),
    igniter2_current_amps:amps(v[35]), oil_pump_current_amps:amps(v[36]),
    max_n1:v[37], max_n2:v[38], max_tot:v[39], max_tit:v[40],
    max_p1:Number(v[41])/100, max_p2:Number(v[42])/100,
    max_oil_temp:v[43], max_batt_voltage:Number(v[44])/10,
    max_fuel_press:Number(v[45])/100, tot_rise_rate:v[46], egt_rise_rate:v[46],
    turbo_power_w:v[47], extra_cooldown_remaining_s:v[48], relight_attempts:v[49],
    flame_raw:v[50], oil_raw:v[51], p1_raw:v[52], p2_raw:v[53],
    fuel_press_raw:v[54], oil_temp_raw:v[55], batt_voltage_raw:v[56],
    batt_voltage_adc_mv:frame.bv?.[0],
    torque_raw:v[57], thrust_raw:v[58], fuel_flow_raw:v[59],
    glow_current_raw:v[60], igniter_current_raw:v[61], igniter2_current_raw:v[62],
    oil_pump_current_raw:v[63], last_run_flame_avg:Number(v[64])/10,
    last_run_flame_samples:v[65], min_oil:Number(v[66]) >= 0 ? Number(v[66])/100 : null,
    last_run_seconds:frame.rs, total_run_seconds:v[67], run_count:v[68], start_attempt_count:v[69],
    ab_seq_block_idx:v[70], ab_seq_block_total:v[71], ab_flame_raw:v[72],
    ri_on:frame.io, ri_ok:frame.ih, ro_on:frame.oo, di_on:frame.di,
    torque_phase_rpm:frame.pr,
    uptime_s:frame.u, boot_count:frame.bc, reset_reason:frame.rr,
    pcb_reset_required:frame.pbr === true,
    session_dropped_rows:frame.lg, session_queued_rows:frame.lq,
    session_logger_error:frame.lc,
    ab_mode:['Off','Arming','Igniting','Running','ShuttingDown','Fault'][Number(frame.am)] || 'Off'
  };
  if (Array.isArray(frame.sq)) {
    out.seq_block_idx = frame.sq[0];
    out.seq_block_total = frame.sq[1];
    out.seq_elapsed_s = frame.sq[2];
  }
  const bit = (mask, index) => ((Number(mask) >>> index) & 1) !== 0;
  const bools = [
    'fault_latched','dry_oil_stop_active','fault_clear_allowed','n1_healthy',
    'n2_healthy','tot_healthy','tit_healthy','oil_healthy','p1_healthy','p2_healthy',
    'fuel_press_healthy','fuel_flow_healthy','oil_temp_healthy','batt_healthy',
    'torque_healthy','thrust_healthy','flame_healthy','flame','starter_enabled',
    'fuel_sol_open','igniter_on','igniter2_on','stop_switch_active','start_switch_active',
    'start_switch_healthy','start_switch_ready','limp_mode','dynamic_idle_enabled',
    'manual_relight_active','oil_failsafe_active','standby_oil_feed_active','surge_detected'
  ];
  bools.forEach((name, index) => { out[name] = bit(frame.f, index); });
  const bools2 = [
    'dev_mode','bench_mode','relight_armed','extra_cooldown_active','ab_trigger_active',
    'ab_flame_on','ab_flame_healthy','ab_permitted','ab_execution_active','ab_sol_open',
    'glow_plug_hot','glow_current_healthy','igniter_current_healthy',
    'igniter2_current_healthy','oil_pump_current_healthy','oil_pump_overcurrent',
    'oil_flow_warning','airstarter_open','main_fuel_protection_active',
    'config_version_mismatch','throttle_input_valid','idle_input_valid','rc_throttle_valid',
    'rc_idle_valid','ab_arm_switch_on','config_storage_fault','hardware_ready','watchdog_ready',
    'recovery_lockout','session_logger_healthy','session_capture_active','limited_start_allowed'
  ];
  bools2.forEach((name, index) => { out[name] = bit(frame.g, index); });
  if (frame.sf != null) out.start_feedback = frame.sf;
  out.auto_limp = bit(frame.h,3);
  out.feedback_lost = bit(frame.h,4);
  out.stop_switch_configured = bit(frame.h, 0);
  out.stop_switch_healthy = bit(frame.h, 1);
  out.throttle_feedback_inhibited = bit(frame.h, 2);
  out.cool_fan_on = Number(v[30]) >= 50;
  out.oil_scavenge_on = Number(v[31]) >= 50;
  out.bleed_valve_open = Number(v[32]) >= 50;

  if (Array.isArray(frame.vv) && Array.isArray(previous?.internal_variables))
    out.internal_variables = previous.internal_variables.map((row,index)=>({...row,value:frame.vv[index]}));
  const priorInputs = Array.isArray(previous?.registry_inputs) ? previous.registry_inputs : [];
  const priorOutputs = Array.isArray(previous?.registry_outputs) ? previous.registry_outputs : [];
  if (Array.isArray(frame.iv)) out.registry_inputs = frame.iv.map((value, index) => ({
    id:priorInputs[index]?.id || String(index), value,
    raw:Array.isArray(frame.ir) ? frame.ir[index] : undefined,
    ...(frame.ia === undefined ? {} : {raw_fresh:bit(frame.ia,index)}),
    healthy:bit(frame.ih, index)
  }));
  if (Array.isArray(frame.ov)) out.registry_outputs = frame.ov.map((percent, index) => ({
    ...(frame.oa === undefined ? {} : {available:bit(frame.oa,index)}),
    id:priorOutputs[index]?.id || String(index), demand:Number(percent)/1000,
    current_amps:amps(frame.oc?.[index]),
    current_healthy:bit(frame.oh, index)
  }));
  return out;
}
function applyData(d) {
  d = decodeCompactTelemetry(d, _lastData);
  setTelemetryStale(false, 0);
  if (d?.profile_id) {
    scopeSparklineHistory(d.profile_id);
    setText('engine-identity',d.profile_id);
  }
  if (d?.startup_seq_count !== undefined) {
    const emptySequenceBanner = document.getElementById('empty-seq-banner');
    if (emptySequenceBanner) emptySequenceBanner.style.display = Number(d.startup_seq_count) > 0 ? 'none' : '';
  }
  let bootChanged = false;
  if (d && d.boot_count !== undefined) {
    const nextBootCount = Number(d.boot_count);
    if (Number.isFinite(nextBootCount) && _lastBootCount !== null && nextBootCount !== _lastBootCount) {
      _lastData = null;
      _lastUptimeS = null;
      _telemetryTextRevision = null;
      bootChanged = true;
    }
    if (Number.isFinite(nextBootCount)) _lastBootCount = nextBootCount;
  }
  if (d && d.uptime_s !== undefined && _lastUptimeS !== null) {
    const nextUptime = Number(d.uptime_s);
    if (Number.isFinite(nextUptime) && nextUptime <= 5 && _lastUptimeS > 5) {
      _lastData = null;
      _lastUptimeS = null;
      bootChanged = true;
    }
    if (Number.isFinite(nextUptime) && nextUptime < _lastUptimeS && (_lastUptimeS - nextUptime) < 30) {
      return null;
    }
  }
  if (d?.pcb_reset_required !== undefined)
    window.OTUpdatePcbResetBanner?.(d.pcb_reset_required === true);
  if (isDashboardPage()) {
    if (bootChanged) _dashboardSnapshotReady = false;
    const complete = !d?._snapshot_deferred && d?.rpm_limit !== undefined &&
      d?.labels && Array.isArray(d.registry_inputs) && Array.isArray(d.registry_outputs);
    if (complete) _dashboardSnapshotReady = true;
    setDashboardSnapshotLoading(!_dashboardSnapshotReady);
    if (!_dashboardSnapshotReady) {
      // Compact arrays contain values, not identities or fitted-device flags.
      // Never invent numbered cards or erase the input layout after reboot.
      loadDashboardSnapshot();
      return null;
    }
  }
  // Merge into _lastData rather than replace — fast frames only carry live
  // fields; slow fields (has_*, limits, max_oil_temp, etc.) must persist so
  // that applyData(_lastData) called by the unit-toggle buttons still has them.
  if (!_lastData) _lastData = {};
  applyFastDiscreteStates(d, _lastData);
  // di_channels: fast frames only carry {state,pin} — merge per-entry so the
  // label/role fields from the /api/data snapshot survive compact REST frames.
  if (d && Array.isArray(d.di_channels) && Array.isArray(_lastData.di_channels)) {
    d.di_channels = d.di_channels.map((ch, i) => Object.assign({}, _lastData.di_channels[i], ch));
  }
  if (d && Array.isArray(d.registry_inputs)) {
    d.registry_inputs = mergeTelemetryChannels(_lastData.registry_inputs, d.registry_inputs, !!d.labels || d._full_snapshot === true);
  }
  if (d && Array.isArray(d.registry_outputs)) {
    d.registry_outputs = mergeTelemetryChannels(_lastData.registry_outputs, d.registry_outputs, !!d.labels || d._full_snapshot === true);
  }
  Object.assign(_lastData, d);
  d = _lastData;
  if (typeof window.updateFirstRunForMode === 'function') {
    window.updateFirstRunForMode(d.mode);
  }
  if (d.uptime_s !== undefined && Number.isFinite(Number(d.uptime_s))) {
    _lastUptimeS = Number(d.uptime_s);
  }
  if (bootChanged && usesGlobalTelemetry() && !isDashboardPage()) {
    fetch('/api/data', { cache: 'no-store' })
      .then(r => r.json())
      .then(full => { try { applyData(full); } catch(e) {} })
      .catch(() => {});
  }
  // ── Channel labels ─────────────────────────────────────────
  if (d.labels) {
    Object.assign(_labels, d.labels);
    const sl = (id, txt) => { const e = document.getElementById(id); if (e) e.textContent = txt; };
    sl('lbl-n1',         lbl('n1') + ' RPM');
    sl('lbl-n2',         lbl('n2') + ' RPM');
    sl('lbl-tot',        lbl('tot'));
    sl('lbl-tit',        lbl('tit'));
    sl('lbl-oil',        lbl('oil_press'));
    sl('lbl-oil-temp',   lbl('oil_temp'));
    sl('lbl-p1',         lbl('p1'));         // unit shown by adjacent data-unit="press" span
    sl('lbl-p2',         lbl('p2'));
    sl('lbl-fuel-press', lbl('fuel_press'));
    sl('lbl-fuel-flow',  lbl('fuel_flow'));
    // These cards have no legacy label field. Use the fitted channel's
    // display name directly, without changing its purpose or control binding.
    const names = [
      ['n1','n1_speed',lbl('n1')], ['n2','n2_speed',lbl('n2')],
      ['tot','tot',lbl('tot')], ['tit','tit',lbl('tit')],
      ['oil','oil_pressure',lbl('oil_press')], ['oil-temp','oil_temperature',lbl('oil_temp')],
      ['p1','p1_pressure',lbl('p1')], ['p2','p2_pressure',lbl('p2')],
      ['fuel-press','fuel_pressure',lbl('fuel_press')], ['fuel-flow','fuel_flow',lbl('fuel_flow')],
      ['batt','battery_voltage','Battery'], ['torque','torque','Torque'],
      ['thrust','thrust','Thrust'], ['flame','flame','Flame'],
      ['throttle-output','main_fuel','Main Fuel Metering Output','registry_outputs'],
      ['oil-output','oil_pump','Oil Pump Output','registry_outputs']
    ];
    names.forEach(([key, purpose, fallback, collection = 'registry_inputs']) => {
      const channels = (d[collection] || []).filter(ch => ch.installed !== false && ch.purpose === purpose);
      sl('lbl-' + key, (channels.length === 1 ? registryDisplayName(channels[0],fallback) : fallback) + (['n1','n2'].includes(key) ? ' RPM' : ''));
      if (collection === 'registry_inputs' && channels.length === 1) {
        const labelKey = {oil:'oil_press','oil-temp':'oil_temp','fuel-press':'fuel_press','fuel-flow':'fuel_flow'}[key] || key;
        _labels[labelKey] = registryDisplayName(channels[0],fallback);
      }
    });
    document.querySelectorAll('[data-input-name]').forEach(label => {
      if (!label.dataset.defaultName) label.dataset.defaultName = label.textContent;
      const channels = (d.registry_inputs || []).filter(ch => ch.installed !== false && ch.purpose === label.dataset.inputName);
      label.textContent = channels.length === 1 ? registryDisplayName(channels[0],label.dataset.defaultName) : label.dataset.defaultName;
    });
    document.querySelectorAll('[data-output-name]').forEach(label => {
      if (!label.dataset.defaultName) label.dataset.defaultName = label.textContent;
      const channel = configuredRegistryOutput(d,label.dataset.outputName);
      label.textContent = registryDisplayName(channel,label.dataset.defaultName);
    });
    document.querySelectorAll('.dashboard-customizable-card').forEach(card => {
      card.querySelector('.dashboard-hide-card')?.setAttribute('aria-label','Hide ' + dashboardCardLabel(card));
      card.querySelector('.dashboard-drag-handle')?.setAttribute('aria-label','Drag to reorder ' + dashboardCardLabel(card) + '; use arrow keys');
      card.querySelectorAll('[data-dashboard-setting]').forEach(select =>
        select.setAttribute('aria-label',(select.dataset.dashboardSetting === 'detail' ? 'Detail' : select.dataset.dashboardSetting==='chart'?'Graph':'Size') + ' for ' + dashboardCardLabel(card)));
    });
  }
  // Coerce to Number so formatting works even if JSON sent as int
  setText('n1',  d.n1  !== undefined && d.n1_healthy !== false ? fmtInt(d.n1)  : '—');
  const n1Card = document.getElementById('n1-card');
  if (n1Card && d.has_n1 !== undefined) n1Card.style.display = d.has_n1 ? '' : 'none';
  setText('n2',  d.n2  !== undefined && d.n2_healthy !== false ? fmtInt(d.n2)  : '—');
  const n2Card = document.getElementById('n2-card');
  if (n2Card && d.has_n2 !== undefined) n2Card.style.display = d.has_n2 ? '' : 'none';
  setText('tot', d.tot !== undefined && d.tot_healthy !== false ? toDispTemp(Number(d.tot)).toFixed(0) : '—');
  const totCard = document.getElementById('tot-card');
  if (totCard && d.has_tot !== undefined) totCard.style.display = d.has_tot ? '' : 'none';
  setText('max-n1',  d.max_n1  !== undefined ? fmtInt(d.max_n1) : '—');
  setText('max-n2',  d.max_n2  !== undefined ? fmtInt(d.max_n2) : '—');
  if (d.n1_rpm_accel !== undefined) {
    const rate = Math.round(Number(d.n1_rpm_accel));
    setText('n1-rate-val', d.n1_healthy !== false && Number.isFinite(rate)
      ? (rate > 0 ? '+' : '') + fmtInt(rate) + ' rpm/s' : '—');
  }
  if (d.n2_rpm_accel !== undefined) {
    const rate = Math.round(Number(d.n2_rpm_accel));
    setText('n2-rate-val', d.n2_healthy !== false && Number.isFinite(rate)
      ? (rate > 0 ? '+' : '') + fmtInt(rate) + ' rpm/s' : '—');
  }
  setText('max-tot', d.max_tot !== undefined ? toDispTemp(Number(d.max_tot)).toFixed(0) : '—');
  setText('oil', d.oil !== undefined && d.oil_healthy !== false ? toDispPress(Number(d.oil)).toFixed(1) : '—');
  const oilCard = document.getElementById('oil-card');
  if (oilCard && d.has_oil_press !== undefined) oilCard.style.display = d.has_oil_press ? '' : 'none';
  setText('oil-demand-val', d.oil_demand !== undefined ? toDispPress(Number(d.oil_demand)).toFixed(1) : '—');
  const oilTargetRow=document.getElementById('oil-target-row');
  if(oilTargetRow)oilTargetRow.hidden=!(d.has_oil_pump && Number(d.oil_demand)>0);
  const baseThrottle = d.throttle_demand !== undefined ? Number(d.throttle_demand) : undefined;
  const throttleChannel = configuredRegistryOutput(d, 'main_fuel', ['main_fuel','main_fuel_output','throttle']);
  const legacyThrottle = d.throttle_effective !== undefined ? Number(d.throttle_effective) : baseThrottle;
  const effectiveThrottle = legacyThrottle !== undefined
    ? configuredOutputDemand(throttleChannel, legacyThrottle)
    : (throttleChannel ? configuredOutputDemand(throttleChannel) : undefined);
  clearBinaryStateText('throttle-demand');
  setText('throttle-demand', effectiveThrottle !== undefined
    ? (effectiveThrottle * 100).toFixed(1) + '%' : '—');
  const throttleOutputCard = document.getElementById('throttle-output-card');
  if (throttleOutputCard && d.has_throttle !== undefined) {
    throttleOutputCard.style.display = d.has_throttle ? '' : 'none';
  }
  for (const current of document.querySelectorAll('[data-current-of]')) {
    const channel = configuredRegistryOutput(d, current.dataset.currentOf);
    current.hidden = !channel?.has_current;
    if (!current.hidden) current.lastElementChild.textContent = currentReadingText(channel.current_amps, channel.current_healthy);
  }
  // Throttle gauge bar
  if (effectiveThrottle !== undefined) {
    const gb = document.getElementById('throttle-gauge-bar');
    if (gb) gb.style.width = (effectiveThrottle * 100).toFixed(1) + '%';
  }
  const feedbackInhibit = document.getElementById('throttle-feedback-inhibit-note');
  if (feedbackInhibit) {
    // Runtime limiter evidence, not an inference from fitted sensor flags:
    // unused telemetry sensors and an approved feedback fallback do not
    // imply that throttle movement is being held.
    feedbackInhibit.style.visibility = d.throttle_feedback_inhibited === true &&
      (d.mode === 'STARTUP' || d.mode === 'RUNNING') ? 'visible' : 'hidden';
  }
  if (d.oil_pct !== undefined) {
    const oilChannel = configuredRegistryOutput(d, 'oil_pump', ['oil_pump','oil_pump_main']);
    const oilPct = configuredOutputDemand(oilChannel, Number(d.oil_pct) / 100) * 100;
    const oilRelay = oilChannel ? registryOutputIsRelay(oilChannel) : false;
    if (oilRelay) setBinaryStateText('oil-pct', relayDemandActive(oilPct / 100));
    else {
      clearBinaryStateText('oil-pct');
      setText('oil-pct', oilPct + '%');
    }
    setGaugeBar('oil-output-gauge-bar', oilRelay ? (relayDemandActive(oilPct / 100) ? 100 : 0) : oilPct);
    const oilGauge = document.getElementById('oil-output-gauge-bar')?.parentElement;
    if (oilGauge) oilGauge.style.display = oilRelay ? 'none' : '';
  } else {
    clearBinaryStateText('oil-pct');
    setText('oil-pct', '—');
  }
  const oilOutputCard = document.getElementById('oil-output-card');
  if (oilOutputCard && d.has_oil_pump !== undefined) {
    oilOutputCard.style.display = d.has_oil_pump ? '' : 'none';
  }
  const speedGroup = document.getElementById('speed-group');
  if (speedGroup) {
    const hasOilSystem = d.has_oil_press || d.has_oil_temp || d.has_oil_pump_current;
    speedGroup.style.display = hasOilSystem ? '' : 'none';
  }
  const temperatureGroup = document.getElementById('temperature-group');
  if (temperatureGroup) temperatureGroup.style.display =
    (d.has_tot || d.has_tit || d.has_n1 || d.has_n2) ? '' : 'none';
  setText('uptime',      d.uptime_s !== undefined ? formatUptime(d.uptime_s)  : '—');
  showEvents(friendlyEventText(d.last_event));

  // Fuel-output sub-labels: calibrated minimum pump output + automatic idle target.
  // Non-standby commands below min-spin are displayed as zero after firmware
  // applies the same deadband used at the actuator output.
  if (d.fuel_pump_min_pct !== undefined) {
    setText('throttle-idle-floor', Number(d.fuel_pump_min_pct).toFixed(1));
  }
  // This is a physical output calibration, valid in every engine phase.
  // An unused legacy idle ceiling is not an active startup fuel command.
  const effectiveNote = document.getElementById('throttle-effective-note');
  if (effectiveNote) {
    const showEffective = baseThrottle !== undefined && effectiveThrottle !== undefined &&
      Math.abs(effectiveThrottle - baseThrottle) > 0.0005;
    effectiveNote.style.visibility = showEffective ? 'visible' : 'hidden';
    if (showEffective) setText('throttle-base-demand', (baseThrottle * 100).toFixed(1));
  }
  const diWrap = document.getElementById('throttle-di-wrap');
  if (diWrap) {
    const showDi = d.dynamic_idle_enabled && d.mode === 'RUNNING';
    diWrap.style.display = showDi ? '' : 'none';
    if (showDi && d.idle_target !== undefined) {
      setText('throttle-di-rpm', d.idle_target_unit === 'bar' ? toDispPress(Number(d.idle_target)).toFixed(2) : fmtInt(d.idle_target));
      setText('throttle-di-unit', d.idle_target_unit === 'bar' ? dispPressUnit() : (d.idle_target_unit || 'rpm'));
      setText('throttle-di-state', d.idle_controller_state || 'Off');
    }
  }
  const throttleCard = document.getElementById('throttle-output-card');
  if (throttleCard) {
    throttleCard.title = `Final command owner: ${d.throttle_command_owner || 'Unavailable'}. Actual fuel output remains subject to protection and calibrated hardware limits.`;
    setText('throttle-command-details', `Owner: ${d.throttle_command_owner || 'Unavailable'}. Safety limits and the calibrated hardware range remain authoritative.`);
  }
  const oilOwnerCard = document.getElementById('oil-output-card');
  if (oilOwnerCard) {
    oilOwnerCard.title = `Final command owner: ${d.oil_command_owner || 'Unavailable'}. Bearing oil pressure and configured fault protection remain authoritative.`;
    setText('oil-command-details', `Owner: ${d.oil_command_owner || 'Unavailable'}. Oil-pressure protection and the configured output range remain authoritative.`);
  }
  const pitchStatus = document.getElementById('adv-pitch');
  if (pitchStatus)
    pitchStatus.title = `Final command owner: ${d.prop_pitch_command_owner || 'Unavailable'}. 0% is fine/minimum load; 100% is coarse/maximum load.`;

  // Relight status — hide card entirely when relight is disabled in config
  const relightCard = document.getElementById('relight-card');
  if (relightCard && d.relight_enabled !== undefined) relightCard.style.display = d.relight_enabled ? '' : 'none';

  if (d.relight_armed !== undefined || d.relight_attempts !== undefined) {
    const armed    = !!d.relight_armed;
    const attempts = d.relight_attempts !== undefined ? d.relight_attempts : 0;
    setText('relight-status', armed
      ? (attempts > 0 ? 'Armed — ' + attempts + ' attempt' + (attempts !== 1 ? 's' : '') : 'Armed')
      : 'Disarmed');
  }

  // Observed running minimum, not the sequence's required-pressure threshold.
  const oilMinRow = document.getElementById('oil-min-bar-row');
  if (oilMinRow) {
    const available = d.min_oil !== undefined && d.min_oil !== null &&
      Number.isFinite(Number(d.min_oil)) && Number(d.min_oil) >= 0;
    oilMinRow.hidden = !available;
    if (available) setText('oil-min-bar-val', toDispPress(Number(d.min_oil)).toFixed(1));
  }

  // Oil failsafe indicator
  const failsafeNote = document.getElementById('oil-failsafe-note');
  if (failsafeNote) failsafeNote.style.visibility = d.oil_failsafe_active ? 'visible' : 'hidden';

  // Manual relight indicator
  const manualRelightNote = document.getElementById('manual-relight-note');
  if (manualRelightNote) manualRelightNote.style.visibility = d.manual_relight_active ? 'visible' : 'hidden';

  // Extra cooldown indicator + countdown
  const ecCard = document.getElementById('extra-cooldown-card');
  if (ecCard) ecCard.style.display = d.extra_cooldown_active ? '' : 'none';
  if (d.extra_cooldown_remaining_s !== undefined)
    setText('extra-cooldown-remaining', d.extra_cooldown_remaining_s);

  // Windmilling oil-protection indicator
  const standbyOilNote = document.getElementById('standby-oil-feed-note');
  if (standbyOilNote) standbyOilNote.style.visibility = d.standby_oil_feed_active ? 'visible' : 'hidden';

  // System stats — flash + log records
  if (d.flash_free_kb  !== undefined) setText('sys-flash-free',  d.flash_free_kb);
  if (d.flash_used_kb  !== undefined) setText('sys-flash-used',  d.flash_used_kb);
  if (d.flash_total_kb !== undefined) setText('sys-flash-total', d.flash_total_kb);
  if (d.log_records    !== undefined) setText('sys-log-records', d.log_records);
  if (d.log_max_records !== undefined) setText('sys-log-max',   d.log_max_records);
  if (d.boot_count     !== undefined) setText('sys-boot-count',  d.boot_count);
  if (d.reset_reason   !== undefined) {
    const reasons = ['Unknown','Power on','External reset','Software restart','Firmware crash',
      'Interrupt watchdog','Task watchdog','Watchdog','Wake from deep sleep','Low supply voltage','SDIO reset'];
    setText('sys-reset-reason', reasons[d.reset_reason] || `Unknown (${d.reset_reason})`);
  }

  // Flame progress bar + threshold marker
  if (d.has_flame === false) {
    setText('flame-raw-val', 'No data');
    const fill = document.getElementById('flame-bar-fill');
    if (fill) fill.style.width = '0%';
  } else if (d.flame_raw !== undefined) {
    const pct = Math.max(0, Math.min(100, (d.flame_raw / 4095) * 100));
    const fill = document.getElementById('flame-bar-fill');
    if (fill) {
      fill.style.width = pct + '%';
      fill.style.background = d.flame ? 'var(--green)' : 'var(--dim)';
    }
    setText('flame-raw-val', d.flame_raw + ' ADC');
  }
  if (d.flame_threshold !== undefined) {
    const thrPct = Math.max(0, Math.min(100, (d.flame_threshold / 4095) * 100));
    const mark = document.getElementById('flame-thr-mark');
    if (mark) mark.style.left = thrPct + '%';
    setText('flame-thr-label', 'thr: ' + d.flame_threshold);
  }

  // Pressure sensors — show/hide based on whether sensors are fitted
  const psSection = document.getElementById('pressure-section');
  if (psSection) psSection.style.display = (d.has_p1 || d.has_p2) ? '' : 'none';
  const p1Card = document.getElementById('p1-card');
  if (p1Card && d.has_p1 !== undefined) p1Card.style.display = d.has_p1 ? '' : 'none';
  const p2Card = document.getElementById('p2-card');
  if (p2Card && d.has_p2 !== undefined) p2Card.style.display = d.has_p2 ? '' : 'none';
  // A railed/disconnected optional pressure sensor now reports unhealthy —
  // show an explicit dash instead of a believable extrapolated number.
  const p1Ok = d.p1_healthy !== false, p2Ok = d.p2_healthy !== false;
  setText('p1', d.p1 !== undefined && p1Ok ? toDispPress(Number(d.p1)).toFixed(1) : '—');
  setText('p2', d.p2 !== undefined && p2Ok ? toDispPress(Number(d.p2)).toFixed(1) : '—');
  setText('max-p1', d.max_p1 !== undefined ? toDispPress(Number(d.max_p1)).toFixed(1) : '—');
  setText('max-p2', d.max_p2 !== undefined ? toDispPress(Number(d.max_p2)).toFixed(1) : '—');
  const p1El = document.getElementById('p1'), p2El = document.getElementById('p2');
  if (p1El) p1El.title = p1Ok ? '' : 'P1 sensor fault (railed/disconnected) — check wiring';
  if (p2El) p2El.title = p2Ok ? '' : 'P2 sensor fault (railed/disconnected) — check wiring';

  // Health dots
  // RPM health is only meaningful when the engine is running — zero RPM at standby is valid.
  // Pass null when not in an operational mode so the dot shows neutral (dim), not fault (red).
  const engineOp = (d.mode === 'RUNNING' || d.mode === 'STARTUP');
  // RPM health: green whenever the sensor has trustworthy data (any mode, so
  // live bench RPM shows green like every other sensor dot). A stopped shaft
  // reads 0 with no pulses (unhealthy) — show that as a red fault only while
  // operating; in STANDBY a still shaft is expected, so stay neutral (grey).
  setDot('n1-health',  d.n1_healthy ? true : (engineOp ? false : null), lbl('n1') + ' RPM');
  setDot('n2-health',  d.n2_healthy ? true : (engineOp ? false : null), lbl('n2') + ' RPM');
  setDot('tot-health', d.tot_healthy, lbl('tot'));
  setDot('oil-health', d.oil_healthy, lbl('oil_press'));
  setDot('p1-health', d.p1_healthy, lbl('p1'));
  setDot('p2-health', d.p2_healthy, lbl('p2'));
  // Flame dot: green = flame confirmed; red = no flame while the engine is
  // operating (running flameout cue); neutral = no flame otherwise (normal
  // at standby). Title set manually below to bypass setDot's generic
  // "sensor fault (check wiring)" text — flame-off is not a wiring fault.
  // Exception: a railed ADC at standby (flame_healthy=false) IS a wiring
  // hint — while running a strong flame can saturate legitimately, so the
  // rail check is only surfaced outside operational modes.
  const flameWiring = !engineOp && d.flame_healthy === false;
  setDot('flame-dot',  d.has_flame === false ? null
    : d.flame ? true : ((engineOp || flameWiring) ? false : null));
  {
    const flameDot = document.getElementById('flame-dot');
    if (flameDot) flameDot.title = d.has_flame === false ? 'Flame sensor'
      : flameWiring ? 'Flame sensor — ADC railed (check wiring)'
      : (d.flame ? 'Flame sensor — flame confirmed' : 'Flame sensor — no flame');
  }
  const flameCard = document.getElementById('flame-card');
  if (flameCard && d.has_flame !== undefined) flameCard.style.display = d.has_flame ? '' : 'none';
  const combustionGroup = document.getElementById('combustion-group');
  if (combustionGroup) combustionGroup.style.display =
    (d.has_flame || d.has_fuel_press || d.has_fuel_flow) ? '' : 'none';

  // Mode badge
  window.OTShowMode?.(d.mode);
  const badge = document.getElementById('mode-badge');
  if (badge) {
    badge.textContent = d.limp_override_sensor || d.auto_limp ? ((d.mode || '—') + ' · REDUCED POWER') : (d.mode || '—');
    badge.className   = 'mode-badge ' + (d.mode || '');
  }

  // Banners
  const devBanner   = document.getElementById('dev-banner');
  if (devBanner) devBanner.style.display = d.dev_mode ? '' : 'none';
  const benchBanner = document.getElementById('bench-banner');
  if (benchBanner) benchBanner.style.display = d.bench_mode ? '' : 'none';
  const limitedBanner = document.getElementById('limited-run-banner');
  if (limitedBanner) {
    const name = d.limp_override_sensor;
    limitedBanner.style.display = name || d.auto_limp ? '' : 'none';
    if (name || d.auto_limp) {
      const restored = !d.feedback_lost && (name ? d.start_feedback === 0 : d.mode === 'RUNNING');
      limitedBanner.textContent = 'REDUCED POWER · ' + (name || 'Feedback') +
        (restored ? ' recovered. ' : ' loss. ') + 'Fuel cap ' + d.limp_throttle_cap + '% until Standby. Afterburner off.';
    }
  }
  const storageBanner = document.getElementById('config-storage-banner');
  const loggingHealthBanner = document.getElementById('logging-health-banner');
  if (loggingHealthBanner) {
    const problems = [];
    const sessionDropped = Number(d.session_dropped_rows || 0);
    const eventDropped = Number(d.event_dropped_events || 0);
    if (sessionDropped > 0) problems.push('Session CSV dropped ' + sessionDropped + ' row' + (sessionDropped === 1 ? '' : 's') + '.');
    if (eventDropped > 0) problems.push('Event recorder dropped ' + eventDropped + ' event' + (eventDropped === 1 ? '' : 's') + '.');
    if (d.session_logger_healthy === false && !sessionDropped)
      problems.push(d.session_logger_error === 1 ? 'No session CSV. Insufficient RAM.' :
        d.session_logger_error === 8 ? 'No session CSV. Check selected fields.' : 'Session CSV incomplete.');
    if (d.event_recorder_healthy === false && !eventDropped) problems.push('Event log incomplete.');
    if (d.runtime_stats_healthy === false) problems.push('Run statistics unavailable.');
    if (problems.length) problems.push('Engine control is unaffected.');
    loggingHealthBanner.style.display = problems.length ? '' : 'none';
    const text = document.getElementById('logging-health-text');
    if (text && problems.length) text.textContent = problems.join(' ');
  }
  if (storageBanner) storageBanner.style.display = d.config_storage_fault ? '' : 'none';
  // Boot-config load warning (full frames: config_load_warning = string|null).
  // Dismiss hides it for this page load only; reappears on reload while it persists.
  const cfgLoadWarnBanner = document.getElementById('config-load-warn-banner');
  if (cfgLoadWarnBanner && d.config_load_warning !== undefined) {
    const warn = d.config_load_warning;
    if (warn) setText('config-load-warn-text', warn);
    const links = document.getElementById('config-load-warn-links');
    if (links) {
      links.replaceChildren();
      const routes = [
        [/\bn2_rpm_limit\b/, '/safety.html#cf-n2_rpm_limit', 'N2 speed limit'],
        [/\brpm_limit\b/, '/safety.html#cf-rpm_limit', 'N1 speed limit'],
        [/\btot_limit\b/, '/safety.html#cf-tot_limit', 'TOT limit'],
        [/\btit_limit_c\b/, '/safety.html#cf-sf_tit', 'TIT limit'],
        [/\boil_temp_limit_c\b/, '/safety.html#cf-sf_ot', 'Oil-temperature limit'],
        [/\btot_cooldown_target\b/, '/sequence.html#step-shutdown-CooldownSpin', 'Cooldown step']
      ].filter(([pattern])=>pattern.test(String(warn || '')));
      if (!routes.length) routes.push([null, '/safety.html#engine-limits', 'Review limits']);
      routes.forEach(([,url,label],index)=>{
        if(index)links.append(' · ');
        const a=document.createElement('a');a.href=url;a.textContent=label+' →';a.setAttribute('data-ot-warning-link','');a.style.marginLeft='.5rem';links.append(a);
      });
    }
    cfgLoadWarnBanner.style.display = (warn && !window._cfgLoadWarnDismissed) ? 'flex' : 'none';
  }

  // Live oil conflicts link both settings; no hidden legacy target is used.
  const oilWarnings = document.getElementById('oil-config-warnings');
  if (oilWarnings && Array.isArray(d.oil_config_conflicts)) {
    oilWarnings.replaceChildren();
    d.oil_config_conflicts.forEach(w => {
      if (!Number.isInteger(w.loop) || w.loop < 0 || w.loop >= 6) return;
      const row = document.createElement('p');
      row.textContent = String(w.pump || 'Oil pump') + ': running pressure target ' + toDispPress(Number(w.target_bar)).toFixed(1) +
        ' is below the low-pressure ' + (w.shutdown ? 'shutdown' : 'warning') + ' limit ' + toDispPress(Number(w.limit_bar)).toFixed(1) + ' ' + dispPressUnit() + '. ';
      [['Pressure target', '/controllers.html#oil-loop-controller-'], ['Low-pressure protection', '/safety.html#oil-loop-protection-']].forEach(([label, path], i) => {
        if (i) row.append(' · ');
        const link = document.createElement('a'); link.textContent = label; link.href = path + w.loop; row.append(link);
      });
      oilWarnings.append(row);
    });
    oilWarnings.hidden = !oilWarnings.childElementCount;
  }

  // Stop switch warning below start button
  const stopWarn = document.getElementById('stop-switch-warn');
  if (stopWarn) stopWarn.style.display = d.stop_switch_active ? 'block' : 'none';

  // Start/Stop buttons — disable + hardware glow when physical button is pressed
  const running = d.mode === 'RUNNING' || d.mode === 'STARTUP' || d.mode === 'SHUTDOWN';
  const startBtn = document.getElementById('btn-start');
  if (startBtn) {
    startBtn.textContent = _dashboardStartPending || (d.mode === 'STARTUP' ? 'Starting...' : 'START');
  }
  // Mirror the backend start-check reasons visible in telemetry, so
  // START is disabled with an explanation instead of accepting the click
  // and rejecting it server-side (backend remains the authority).
  const acknowledgeToStart = d.mode === 'FAULT' && d.fault_latched === true && d.fault_clear_allowed === true;
  const sequenceBlocksStart = d.seq_has_structural_errors || (d.seq_has_errors && !d.bench_mode);
  const sequenceIssue = Array.isArray(d.seq_issues) ? d.seq_issues.find(issue => issue?.error) : null;
  let startBlock = '';
  if (!running) {
    if (d.mode === 'FAULT')                startBlock = String(faultDescriptionText(d) || d.hardware_fault || d.last_event || 'ECU startup validation failed');
    else if (d.stop_switch_active)         startBlock = 'STOP switch is active';
    else if (d.config_storage_fault)      startBlock = 'Engine file storage fault. Review Backup & restore in System.';
    else if (d.profile_match === false)    startBlock = 'Profile mismatch — upload a matching config';
    // (boot config-load failure enters FAULT mode, caught above; telemetry
    // config_locked means "running, edits locked" and never applies here)
    else if (d.extra_cooldown_active)      startBlock = 'Extra cooldown is running. Press STOP to end it.';
    else if (sequenceBlocksStart)         startBlock = Number(d.startup_seq_count) === 0
      ? 'Startup sequence is empty.' : sequenceIssue?.msg || (d.seq_has_structural_errors
        ? 'Sequence setup needs attention.' : 'Startup sequence needs hardware that is not configured.');
    else if (Array.isArray(d.di_channels) &&
             d.di_channels.some(ch => ch && ch.pin >= 0 && ch.state && ch.role === 'inhibit_start'))
                                           startBlock = 'Start-inhibit input is active';
  }
  setDisabled('btn-start', !!_dashboardStartPending || running || (!!startBlock && !acknowledgeToStart));
  if (startBtn) startBtn.title = acknowledgeToStart ? 'Acknowledge the stopped-engine fault, then review start conditions.' : startBlock;
  const sbr = document.getElementById('start-block-reason');
  if (sbr) {
    // stop-switch has its own warning line — avoid doubling it
    const setupWarnings=(d.seq_issues||[]).filter(i=>!i.error && /inactive this run|Controller removed; block inactive/.test(i.msg||''));
    const emptyShown = startBlock === 'Startup sequence is empty.' && document.getElementById('empty-seq-banner');
    const show = (startBlock && !emptyShown && !d.stop_switch_active) || setupWarnings.length;
    // .stop-warn defaults to display:none in CSS, so an empty inline value
    // would leave the reason invisible even while START is disabled.
    sbr.style.display = show ? 'block' : 'none';
    if (show) {
      // The fault card above already gives the cause and the links.
      const explained = d.mode === 'FAULT' && !!d.fault_description;
      sbr.textContent = explained ? (acknowledgeToStart ? 'Clear the fault before starting.' : 'START is locked until the fault can be cleared.') : startBlock ? (acknowledgeToStart ? '⚠ Acknowledge fault before starting: ' : '⚠ START unavailable: ') + startBlock : '⚠ ' + setupWarnings.map(i=>i.msg).join('; ');
      const next = explained ? null : d.mode === 'FAULT' ? faultSettingsDestination(d, inputFaultContext(d)) :
        d.config_storage_fault || d.profile_match === false ? {url:'/system.html#system-backup-restore', label:'Open Backup & restore'} :
        d.extra_cooldown_active ? null :
        sequenceBlocksStart || setupWarnings.length ? {url:'/sequence.html#seq-validation-banner', label:'Review Sequence'} :
        startBlock === 'Start-inhibit input is active' ? {url:'/hardware.html#hardware-inputs-panel', label:'Review inputs'} : null;
      if (next) {
        const link = document.createElement('a');
        link.href = next.url;
        link.textContent = ' ' + next.label + ' →';
        sbr.appendChild(link);
      }
    }
  }
  const limitedAllowed = d.mode === 'STANDBY' && d.limited_start_allowed === true;
  setDisabled('btn-stop',  !running && !d.extra_cooldown_active);
  setHwActive('btn-start', !!d.start_switch_active);
  setHwActive('btn-stop',  !!d.stop_switch_active);

  // ── Sequence progress ─────────────────────────────────────
  const seqSection = document.getElementById('seq-progress-section');
  if (seqSection) {
    const abSeqActive = d.mode === 'RUNNING' && (d.ab_mode === 'Igniting' || d.ab_mode === 'ShuttingDown');
    const showingAB = abSeqActive && d.ab_seq_block_total > 0;
    const inSeq = showingAB || ((d.mode === 'STARTUP' || d.mode === 'SHUTDOWN') && d.seq_block_total > 0);
    seqSection.style.display = inSeq ? '' : 'none';
    clearInterval(_stepClock);
    if (inSeq) {
      const reason = (showingAB ? d.ab_seq_wait_reason : d.seq_wait_reason) || '';
      const id = showingAB ? d.ab_current_block : d.current_block;
      const delay = id === 'TimedDelay' && reason;
      const title = delay || (showingAB ? d.ab_block_label : d.block_label) || sequenceBlockLabel(id);
      setText('seq-block-name', title);
      const detail = reason === title ? '' : reason;
      const seconds = d.seq_elapsed_s;
      if (!showingAB && Number.isFinite(seconds)) {
        const start = performance.now();
        const paint = () => {
          const delta = (performance.now() - start) / 1000;
          if (delta > 1) return clearInterval(_stepClock);
          const time = Math.min(seconds + delta, parseFloat(delay) || Infinity);
          setText('seq-wait-reason', time.toFixed(1) + ' s' + (detail ? ' · ' + detail : ''));
        };
        paint();
        _stepClock = setInterval(paint, 100);
      } else setText('seq-wait-reason', detail);
      const step = (showingAB ? (d.ab_seq_block_idx || 0) : (d.seq_block_idx || 0)) + 1;
      const total = (showingAB ? d.ab_seq_block_total : d.seq_block_total) || 1;
      setText('seq-step-text', step + ' / ' + total);
      const pct = Math.round((step / total) * 100);
      const bar = document.getElementById('seq-progress-bar');
      if (bar) bar.style.width = pct + '%';
    }
  }

  // ── Fault description banner ──────────────────────────────
  const faultCard = document.getElementById('fault-card');
  if (faultCard) {
    const hasFaultDesc = d.fault_description && d.fault_description.length > 0;
    const showFault = (hasFaultDesc || limitedAllowed) &&
      (d.mode === 'FAULT' || d.mode === 'STANDBY' || d.mode === 'SHUTDOWN');
    faultCard.style.display = showFault ? '' : 'none';
    if (showFault) {
      const context = inputFaultContext(d);
      setText('fault-title', limitedAllowed ? 'Reduced-power start available' :
        d.fault_latched ? (d.mode === 'SHUTDOWN' ? 'Fault shutdown' : 'Fault latched') :
        d.fault_description?.startsWith('STARTUP_ABORT:') ? (d.mode === 'SHUTDOWN' ? 'Startup aborted — shutting down' : 'Startup aborted') : d.mode === 'FAULT' ? 'Fault' : 'Cannot start');
      faultCard.classList.toggle('reduced-start-available', limitedAllowed);
      const hardwareLink = document.getElementById('fault-hardware-link');
      if (hardwareLink) hardwareLink.hidden = !context;
      const checks=context?{}:faultChecks(d);
      for (const [id,check] of [['fault-calibration-link',checks.sensor],['fault-tools-link',checks.tool]]) {
        const link=document.getElementById(id);
        if(!link)continue;
        link.hidden=!check;
        if(check){link.href=check.url;link.textContent=check.label;}
      }
      const limitsLink=document.getElementById('fault-limits-link');
      if(limitsLink){
        const destination=faultSettingsDestination(d,context);
        limitsLink.hidden=(!!context&&!context.oil) ||
          destination.url===document.getElementById('fault-event-link')?.getAttribute('href');
        limitsLink.textContent=destination.label;
        limitsLink.href=destination.url;
      }
      setText('fault-desc-text', hasFaultDesc ? faultDescriptionText(d) :
        ('Cannot start normally: ' + (d.limited_start_sensor || 'a required sensor') +
         ' feedback is unavailable.'));
    }
  }
  const clearFaultButton = document.getElementById('btn-clear-fault');
  if (clearFaultButton) {
    clearFaultButton.style.display = d.fault_latched ? '' : 'none';
    clearFaultButton.disabled = !d.fault_clear_allowed;
    clearFaultButton.title = d.dry_oil_stop_active
      ? 'Oil-pump coastdown is still active; the fault cannot be cleared yet.'
      : (d.fault_clear_allowed
          ? 'Correct the cause before acknowledging this fault. The ECU checks readiness before returning to STANDBY.'
          : 'The ECU is not yet safe or ready to clear this fault.');
  }

  // ── Profile mismatch banner ───────────────────────────────
  const mismatchBanner = document.getElementById('profile-mismatch-banner');
  if (mismatchBanner) {
    const mismatch = d.profile_match === false && !d.config_storage_fault;
    mismatchBanner.style.display = mismatch ? 'block' : 'none';
  }

  // ── Config version mismatch banner ────────────────────────
  const verBanner = document.getElementById('config-version-banner');
  if (verBanner) verBanner.style.display = d.config_version_mismatch ? 'block' : 'none';

  // ── Hour meter ────────────────────────────────────────────
  if (d.start_attempt_count !== undefined) setText('hour-start-count', fmtInt(d.start_attempt_count));
  else if (d.run_count !== undefined) setText('hour-start-count', fmtInt(d.run_count));
  if (d.run_count !== undefined) setText('hour-run-count', fmtInt(d.run_count));
  if (d.total_run_seconds !== undefined) {
    const hrs = Math.floor(d.total_run_seconds / 3600);
    const mins = Math.floor((d.total_run_seconds % 3600) / 60);
    setText('hour-run-time', hrs + 'h ' + String(mins).padStart(2, '0') + 'm');
  }

  // ── EGT rate of rise ──────────────────────────────────────
  if (d.egt_rise_rate !== undefined || d.tot_rise_rate !== undefined) {
    const rate = Number(d.egt_rise_rate ?? d.tot_rise_rate);
    const rateText = toDispTempDelta(rate).toFixed(1) + ' ' + dispTempUnit() + '/s';
    const primary = selectedEgtKey(d);
    setText('tot-rise-rate-val', primary === 'tot' && d.tot_healthy !== false ? rateText : '—');
    setText('tit-rise-rate-val', primary === 'tit' && d.tit_healthy !== false ? rateText : '—');
  }

  // ── Color gauges + approach-to-limit warnings ────────────
  function showUnavailableReading(key) {
    const label = document.getElementById(key + '-abs-label');
    if (label) {
      label.textContent = 'N/A';
      label.title = 'Sensor reading unavailable';
    }
    const warning = document.getElementById(key + '-approach-warn');
    if (warning) warning.style.display = 'none';
  }
  function showUnavailableGauge(key) {
    setShutdownGaugeBar(key + '-gauge-bar', NaN, 0);
    showUnavailableReading(key);
  }
  if (d.n1_healthy === false) showUnavailableGauge('n1');
  else if (d.n1 !== undefined) {
    const n1Limit = Number(d.rpm_limit || 0);
    const n1LimitActive = d.rpm_limit_active === true;
    setShutdownGaugeBar('n1-gauge-bar', d.n1, n1Limit, n1LimitActive);
    const absLbl = document.getElementById('n1-abs-label');
    if (absLbl) absLbl.textContent = n1Limit > 0
      ? fmtInt(d.n1) + ' / ' + fmtInt(n1Limit) + ' RPM'
      : '';
  }
  if (d.n2_healthy === false) showUnavailableGauge('n2');
  else if (d.n2 !== undefined) {
    // This is the independent hard N2 shutdown limit. Gradual N2 pullback
    // points are separate control settings and must not be shown as a trip.
    const n2Limit = Number(d.n2_limit || 0);
    const n2LimitActive = d.n2_limit_active === true;
    setShutdownGaugeBar('n2-gauge-bar', d.n2, n2Limit, n2LimitActive);
    const absLbl = document.getElementById('n2-abs-label');
    if (absLbl) absLbl.textContent = n2Limit > 0
      ? fmtInt(d.n2) + ' / ' + fmtInt(n2Limit) + ' RPM'
      : '';
  }
  const selectedEgtSource = selectedEgtKey(d);
  const isPrimaryTot = selectedEgtSource === 'tot';
  const isPrimaryTit = selectedEgtSource === 'tit';
  const startupEgtLimit = d.mode === 'STARTUP' ? Number(d.startup_egt_limit || 0) : 0;

  if (d.tot_healthy === false) showUnavailableGauge('tot');
  else if (d.tot !== undefined) {
    const totLimit = Number(d.tot_limit || 0);
    const activeTotLimit = isPrimaryTot && startupEgtLimit > 0 ? startupEgtLimit : totLimit;
    const totLimitActive = d.egt_limit_active === true && isPrimaryTot && activeTotLimit > 0;
    setShutdownGaugeBar('tot-gauge-bar', d.tot, activeTotLimit, totLimitActive);
    const absLbl = document.getElementById('tot-abs-label');
    if (absLbl) absLbl.textContent = activeTotLimit > 0
      ? toDispTemp(Number(d.tot)).toFixed(0) + ' / ' + toDispTemp(activeTotLimit).toFixed(0)
        + ' ' + dispTempUnit()
      : '';
  }
  if (d.oil_healthy === false) {
    setLowLimitStatus('oil', NaN, 0, false, false);
    showUnavailableReading('oil');
  } else if (d.oil !== undefined) {
    const oilMin = Number(d.oil_running_min || 0);
    const oilAdvisory = oilMin > 0 && (d.mode === 'RUNNING' || d.mode === 'SHUTDOWN');
    const oilLimitActive = d.oil_running_min_active === true && oilAdvisory;
    setLowLimitStatus('oil', d.oil, oilMin, oilAdvisory, oilLimitActive);
    const absLbl = document.getElementById('oil-abs-label');
    if (absLbl?.title === 'Sensor reading unavailable') absLbl.removeAttribute('title');
    if (absLbl) absLbl.textContent = oilAdvisory
      ? toDispPress(Number(d.oil)).toFixed(1) + ' / ≥' + toDispPress(oilMin).toFixed(1)
        + ' ' + dispPressUnit()
      : '';
  }

  // ── Firmware version (shown once on first telemetry frame) ──
  if (d.fw_version) {
    const el = document.getElementById('fw-version');
    if (el && !el._set) { el.textContent = 'v' + d.fw_version; el._set = true; }
  }

  // ── Sparklines ────────────────────────────────────────────
  const sparkNow = Date.now();
  const sampleSparklines = !_lastSparkSampleMs ||
    sparkNow - _lastSparkSampleMs >= SPARK_SAMPLE_PERIOD_MS;
  if (sampleSparklines) {
    _lastSparkSampleMs = sparkNow;
    if (d.n1 !== undefined && d.n1_healthy !== false) {
      pushSparkline(_sparkN1, Number(d.n1));
      drawSparkline('n1-sparkline', _sparkN1, 'var(--accent)');
    } else if (d.n1_healthy === false) drawSparkline('n1-sparkline', [], 'var(--accent)');
    if (d.n2 !== undefined && d.n2_healthy !== false) {
      pushSparkline(_sparkN2, Number(d.n2));
      drawSparkline('n2-sparkline', _sparkN2, 'var(--accent)');
    } else if (d.n2_healthy === false) drawSparkline('n2-sparkline', [], 'var(--accent)');
    if (d.tot !== undefined && d.tot_healthy !== false) {
      pushSparkline(_sparkTot, Number(d.tot));
      drawSparkline('tot-sparkline', _sparkTot, 'var(--accent)');
    } else if (d.tot_healthy === false) drawSparkline('tot-sparkline', [], 'var(--accent)');
    if (d.tit !== undefined && d.tit_healthy !== false) {
      pushSparkline(_sparkTit, Number(d.tit));
      drawSparkline('tit-sparkline', _sparkTit, 'var(--accent)');
    } else if (d.tit_healthy === false) drawSparkline('tit-sparkline', [], 'var(--accent)');
    if (d.has_oil_temp && d.oil_temp !== undefined) {
      pushSparkline(_sparkOilTemp, Number(d.oil_temp));
      drawSparkline('oil-temp-sparkline', _sparkOilTemp, 'var(--accent)');
    }
    if (d.has_batt_voltage && d.batt_voltage !== undefined) {
      pushSparkline(_sparkBattVolt, Number(d.batt_voltage));
      drawSparkline('batt-sparkline', _sparkBattVolt, 'var(--accent)');
    }
    if (d.has_torque && d.torque !== undefined) {
      pushSparkline(_sparkTorque, Number(d.torque));
      drawSparkline('torque-sparkline', _sparkTorque, 'var(--accent)');
    }
  }
  const oilFlowWarning = document.getElementById('oil-flow-warning-note');
  if (oilFlowWarning) oilFlowWarning.style.visibility = d.oil_flow_warning ? 'visible' : 'hidden';
  renderRegistryOutputCards(d);
  renderInternalVariableCards(d);
  const registryInputCount = renderRegistryInputCards(d, sampleSparklines);
  persistSparklineHistory();

  // ── Extended sensors (oil temp, battery, torque, current sensors) ──
  const extSection = document.getElementById('ext-sensors-section');
  if (extSection) {
    const anyExt = d.has_batt_voltage || d.has_torque ||
                   d.has_glow_current || d.has_igniter_current ||
                   d.has_igniter2_current || registryInputCount > 0 || document.querySelector('.internal-variable-card');
    extSection.style.display = anyExt ? '' : 'none';
  }

  // Oil temperature card
  const oilTempCard = document.getElementById('oil-temp-card');
  if (oilTempCard) {
    oilTempCard.style.display = d.has_oil_temp ? '' : 'none';
    if (d.has_oil_temp) {
      setText('oil-temp', d.oil_temp !== undefined ? toDispTemp(Number(d.oil_temp)).toFixed(0) : '—');
      setText('max-oil-temp', d.max_oil_temp !== undefined ? toDispTemp(Number(d.max_oil_temp)).toFixed(0) : '—');
      setDot('oil-temp-health', d.oil_temp_healthy, lbl('oil_temp'));
      if (d.oil_temp !== undefined) {
        const oilTempLimit = Number(d.oil_temp_limit || 0);
        const oilTempLimitActive = d.oil_temp_limit_active === true;
        setShutdownGaugeBar('oil-temp-gauge-bar', d.oil_temp, oilTempLimit,
          oilTempLimitActive);
        const absLbl = document.getElementById('oil-temp-abs-label');
        if (absLbl) absLbl.textContent = oilTempLimit > 0
          ? toDispTemp(Number(d.oil_temp)).toFixed(0) + ' / '
            + toDispTemp(oilTempLimit).toFixed(0) + ' ' + dispTempUnit()

          : '';
      }
    }
  }

  // TIT card
  const titCard = document.getElementById('tit-card');
  if (titCard) {
    titCard.style.display = d.has_tit ? '' : 'none';
    if (d.has_tit) {
      setText('tit', d.tit !== undefined && d.tit_healthy !== false ? toDispTemp(Number(d.tit)).toFixed(0) : '—');
      setText('max-tit', d.max_tit !== undefined ? toDispTemp(Number(d.max_tit)).toFixed(0) : '—');
      setDot('tit-health', d.tit_healthy, lbl('tit'));
      if (d.tit_healthy === false) showUnavailableGauge('tit');
      else if (d.tit !== undefined) {
        const titLimit = Number(d.tit_limit || 0);
        const activeTitLimit = isPrimaryTit && startupEgtLimit > 0 ? startupEgtLimit : titLimit;
        const titLimitActive = d.egt_limit_active === true && isPrimaryTit && activeTitLimit > 0;
        setShutdownGaugeBar('tit-gauge-bar', d.tit, activeTitLimit, titLimitActive);
        const absLbl = document.getElementById('tit-abs-label');
        if (absLbl) absLbl.textContent = activeTitLimit > 0
          ? toDispTemp(Number(d.tit)).toFixed(0) + ' / ' + toDispTemp(activeTitLimit).toFixed(0)
            + ' ' + dispTempUnit()
          : '';
      }
    }
  }

  // Fuel pressure card
  const fuelPressCard = document.getElementById('fuel-press-card');
  if (fuelPressCard) {
    fuelPressCard.style.display = d.has_fuel_press ? '' : 'none';
    if (d.has_fuel_press) {
      setText('fuel-press', d.fuel_press !== undefined ? toDispPress(Number(d.fuel_press)).toFixed(1) : '—');
      setText('max-fuel-press', d.max_fuel_press !== undefined ? toDispPress(Number(d.max_fuel_press)).toFixed(1) : '—');
      setDot('fuel-press-health', d.fuel_press_healthy, lbl('fuel_press'));
      if (d.fuel_press !== undefined) {
        const fuelPressMin = Number(d.fuel_press_min || 0);
        const fuelAdvisory = fuelPressMin > 0 && d.mode === 'RUNNING';
        const fuelLimitActive = d.fuel_press_min_active === true && fuelAdvisory;
        setLowLimitStatus('fuel-press', d.fuel_press, fuelPressMin, fuelAdvisory, fuelLimitActive);
        const absLbl = document.getElementById('fuel-press-abs-label');
        if (absLbl) absLbl.textContent = fuelAdvisory
          ? toDispPress(Number(d.fuel_press)).toFixed(1) + ' / ≥' + toDispPress(fuelPressMin).toFixed(1)
            + ' ' + dispPressUnit()
          : fuelPressMin > 0 ? 'Configured minimum: ' + toDispPress(fuelPressMin).toFixed(1) + ' ' + dispPressUnit() : '';
      }
    }
  }

  // Battery voltage card
  const battCard = document.getElementById('batt-card');
  if (battCard) {
    battCard.style.display = d.has_batt_voltage ? '' : 'none';
    if (d.has_batt_voltage) {
      setText('batt-voltage', d.batt_voltage !== undefined ? Number(d.batt_voltage).toFixed(1) : '—');
      setText('max-batt-voltage', d.max_batt_voltage !== undefined ? Number(d.max_batt_voltage).toFixed(1) : '—');
      setDot('batt-health', d.batt_healthy, 'Battery voltage');
      {
        const battMin = Number(d.batt_volt_min || 0);
        const battLimitActive = d.batt_volt_min_active === true && battMin > 0;
        setText('batt-volt-min', battMin > 0
          ? battMin.toFixed(1) + ' V' : '');
        const battMinLabel = document.getElementById('batt-volt-min-label');
        if (battMinLabel) battMinLabel.hidden = !(battMin > 0);
        if (d.batt_voltage !== undefined) {
          setLowLimitStatus('batt-voltage', d.batt_voltage, battMin, battMin > 0,
            battLimitActive);
        }
      }
    }
  }

  // Torque / shaft power card
  const torqueCard = document.getElementById('torque-card');
  if (torqueCard) {
    torqueCard.style.display = d.has_torque ? '' : 'none';
    if (d.has_torque) {
      setText('torque', d.torque_healthy === true && Number.isFinite(d.torque) ? d.torque.toFixed(1) : 'N/A');
      setDot('torque-health', d.torque_healthy, 'Torque sensor');
      const registryInputs = Array.isArray(d.registry_inputs) ? d.registry_inputs : [];
      const phaseTorque = registryInputs.find(ch => String(ch?.purpose || '') === 'torque' &&
        Number(ch?.phase_speed_source || 0) > 0);
      const speedSource = Number(phaseTorque?.phase_speed_source || 0);
      const torqueSpeed = speedSource === 3
        ? registryInputs.find(ch => String(ch?.mirror_of || '') === String(phaseTorque?.id || '') &&
            String(ch?.purpose || '') === 'shaft_speed')
        : speedSource === 1 ? {value:d.n1,healthy:d.n1_healthy}
        : speedSource === 2 ? {value:d.n2,healthy:d.n2_healthy} : null;
      const speedRow = document.getElementById('torque-speed-row');
      if (speedRow) speedRow.style.display = torqueSpeed ? '' : 'none';
      const speed = torqueSpeed?.value;
      const speedAvailable = speed != null && Number.isFinite(Number(speed)) && torqueSpeed.healthy !== false;
      if (torqueSpeed) setText('torque-speed', speedAvailable ? fmtInt(Number(speed)) : 'N/A');
      const powerRow = document.getElementById('torque-power-row');
      // Shaft power is valid only when the phase-torque reference pickup also
      // supplies an explicitly selected speed. Never infer that an unrelated
      // N2 sensor is mounted on the torque-measurement shaft.
      if (powerRow) powerRow.style.display = speedSource > 0 ? '' : 'none';
      if (speedSource > 0) {
        const power = d.turbo_power_w;
        const powerAvailable = d.torque_healthy !== false && speedAvailable && Number(speed) > 0 &&
          power != null && Number.isFinite(Number(power));
        setText('turbo-power', powerAvailable ? (Number(power) / 1000).toFixed(2) : 'N/A');
      }
    }
  }
  const thrustCard = document.getElementById('thrust-card');
  if (thrustCard) {
    thrustCard.style.display = d.has_thrust ? '' : 'none';
    if (d.has_thrust) {
      setText('thrust', d.thrust_healthy === true && Number.isFinite(d.thrust) ? d.thrust.toFixed(1) : 'N/A');
      setDot('thrust-health', d.thrust_healthy, 'Thrust sensor');
    }
  }

  // Glow plug current card
  const glowCurCard = document.getElementById('glow-current-card');
  if (glowCurCard) {
    glowCurCard.style.display = d.has_glow_current ? '' : 'none';
    if (d.has_glow_current) {
      const reading = currentReadingText(d.glow_current_amps, d.glow_current_healthy);
      setText('glow-current-val', reading);
      const hot = reading !== 'N/A' && !!d.glow_plug_hot;
      // Not-hot is a normal state (plug off or still heating), not a sensor
      // fault — render neutral instead of the red fault dot.
      setDot('glow-hot-dot', hot ? true : null);   // set class only; title managed below
      const ghDot = document.getElementById('glow-hot-dot');
      if (ghDot) ghDot.title = reading === 'N/A' ? 'Current unavailable' : hot ? 'Glow plug — HOT (ready)' : 'Glow plug — cold / off';
      setText('glow-hot-label', reading === 'N/A' ? '' : hot ? 'HOT — ready' : 'not hot');
    }
  }

  // Igniter 1 / coil current card
  const ignCurCard = document.getElementById('igniter-current-card');
  if (ignCurCard) {
    ignCurCard.style.display = d.has_igniter_current ? '' : 'none';
    if (d.has_igniter_current) {
      setText('igniter-current-val', currentReadingText(d.igniter_current_amps, d.igniter_current_healthy));
    }
  }

  // secondary igniter coil current card
  const ign2CurCard = document.getElementById('igniter2-current-card');
  if (ign2CurCard) {
    ign2CurCard.style.display = d.has_igniter2_current ? '' : 'none';
    if (d.has_igniter2_current) {
      setText('igniter2-current-val', currentReadingText(d.igniter2_current_amps, d.igniter2_current_healthy));
    }
  }

  // Oil pump current card
  const oilpCurCard = document.getElementById('oilpump-current-card');
  if (oilpCurCard) {
    oilpCurCard.style.display = d.has_oil_pump_current ? '' : 'none';
    if (d.has_oil_pump_current) {
      const reading = currentReadingText(d.oil_pump_current_amps, d.oil_pump_current_healthy);
      setText('oilpump-current-val', reading);
      const oc = !!d.oil_pump_overcurrent;
      setDot('oilpump-oc-dot', reading === 'N/A' ? null : !oc);
      const ocDot = document.getElementById('oilpump-oc-dot');
      if (ocDot) ocDot.title = reading === 'N/A' ? 'Current unavailable' : oc ? 'Oil pump current — overcurrent' : 'Oil pump current — OK';
      setText('oilpump-oc-label', reading === 'N/A' ? '' : oc ? '⚠ OVERCURRENT' : 'OK');
    }
  }

  // Fuel flow card
  const fuelFlowCard = document.getElementById('fuel-flow-card');
  if (fuelFlowCard) {
    fuelFlowCard.style.display = d.has_fuel_flow ? '' : 'none';
    if (d.has_fuel_flow) {
      const ffOk = d.fuel_flow_healthy !== false;
      setText('fuel-flow-val', d.fuel_flow !== undefined && ffOk ? Number(d.fuel_flow).toFixed(2) : '—');
      setDot('fuel-flow-health', d.fuel_flow_healthy, lbl('fuel_flow'));
      const ffEl = document.getElementById('fuel-flow-val');
      if (ffEl) ffEl.title = ffOk ? '' : 'Fuel flow sensor fault (railed/disconnected) — check wiring';
    }
  }

  // ── General-purpose DI channel states ─────────────────────
  renderAdditionalSensorViews(d,sampleSparklines);
  if (d.di_channels) {
    const wrap = document.getElementById('di-states-wrap');
    if (wrap) {
      const registrySwitches = (Array.isArray(d.registry_inputs) ? d.registry_inputs : [])
        .filter(ch => ch && ch.id && !registryInputAlreadyHasCoreCard(ch) && window.OTRegistryInputIsBinary(ch));
      if (!registrySwitches.length) {
        const rows = d.di_channels.filter(ch => ch && ch.pin >= 0).map((ch, i) => ({
          name: (ch.label && ch.label.length) ? ch.label : ('DI-' + (i + 1)),
          on: !!ch.state,
          alarm: ch.role === 'fault' || ch.role === 'estop'
        }));
        renderSwitchInputStrip(rows);
      }
    }
  }

  // Surge warning banner
  const surgeBanner = document.getElementById('surge-warn-banner');
  if (surgeBanner) surgeBanner.style.display = d.surge_detected ? '' : 'none';

  // Governor status section
  const govSection = document.getElementById('governor-section');
  if (govSection) {
    govSection.style.display = d.has_governor ? '' : 'none';
    // Personal ordering can move the card outside its original section.
    const capabilityCard = document.getElementById('governor-card');
    if (capabilityCard) capabilityCard.style.display = d.has_governor ? '' : 'none';
    if (d.has_governor) {
      setText('gov-target-rpm', d.governor_target_rpm !== undefined ? fmtInt(d.governor_target_rpm) : '—');
      setText('gov-n2-actual', d.n2_healthy === false ? 'N/A' : d.n2 !== undefined ? fmtInt(d.n2) : '—');
      setText('gov-state', d.governor_controller_state || 'Off');
      const govMode = document.getElementById('gov-mode');
      if (govMode) {
        if (d.governor_mode) {
          govMode.textContent = d.governor_mode === 'pitch' ? 'PROPELLER-PITCH CONTROL' :
            d.governor_mode === 'two_position_pitch' ? 'FINE / COARSE PITCH CONTROL' : 'FUEL CONTROL';
          govMode.title = d.governor_mode === 'pitch' || d.governor_mode === 'two_position_pitch'
            ? 'When active, holds N2 by adjusting propeller pitch/load; throttle sets power.'
            : 'When active, holds N2 by adjusting fuel; Command details show the current output owner.';
          govMode.style.display = '';
        } else {
          govMode.style.display = 'none';
        }
      }
    }
  }

  // ── Advanced actuators section (glow, bleed, prop pitch, secondary / auxiliary fuel pump, fan, airstarter, scavenge)
  const advActSection = document.getElementById('adv-act-section');
  if (advActSection) {
    const anyAdv = d.has_starter   || d.has_starter_en || d.has_fuel_sol  || d.has_igniter
                || d.has_igniter2  || d.has_glow_plug  || d.has_bleed_valve || d.has_prop_pitch || d.has_fuel_pump2
                || d.has_cool_fan  || d.has_airstarter  || d.has_oil_scavenge
                || (d.pcb_profile_active&&(d.registry_outputs||[]).some(ch=>ch&&ch.id&&!['status_led','fault_led'].includes(ch.purpose)&&!registryOutputAlreadyHasCoreCard(ch)));
    advActSection.style.display = anyAdv ? '' : 'none';
    // Personal ordering can move the card outside its original section.
    const capabilityCard = document.getElementById('actuator-outputs-card');
    if (capabilityCard) capabilityCard.style.display = anyAdv ? '' : 'none';
    const actuatorIsRelay = type => Number(type) === 2;
    const updateConfiguredDemand = ({purposes, ids, fallbackDemand, binaryActive, fallbackRelay = true,
      valueId, unitId, barId, onLabel = 'ON', offLabel = 'OFF'}) => {
      const channel = configuredRegistryOutput(d, purposes, ids);
      const demand = configuredOutputDemand(channel, fallbackDemand);
      const relay = channel ? registryOutputIsRelay(channel) : fallbackRelay;
      const active = relay ? relayDemandActive(demand)
        : (binaryActive === undefined ? relayTwoPositionHigh(demand) : !!binaryActive);
      const pct = Math.round(demand * 100);
      if (relay) setBinaryStateText(valueId, active, onLabel, offLabel);
      else {
        clearBinaryStateText(valueId);
        setText(valueId, pct);
      }
      setText(unitId, relay ? '' : '%');
      setGaugeBar(barId, relay ? (active ? 100 : 0) : pct);
      const gauge = document.getElementById(barId)?.parentElement;
      if (gauge) gauge.style.display = relay ? 'none' : 'inline-block';
    };

    const advStarter = document.getElementById('adv-starter');
    if (advStarter) {
      advStarter.style.display = d.has_starter ? '' : 'none';
      if (d.has_starter && d.starter_demand !== undefined) {
        const channel = configuredRegistryOutput(d, 'starter', ['starter','main_starter','starter_main']);
        const demand = configuredOutputDemand(channel, d.starter_demand);
        const pct = Math.round(demand * 100);
        const relay = channel ? registryOutputIsRelay(channel) : actuatorIsRelay(d.starter_type);
        if (relay) setBinaryStateText('starter-pct', relayDemandActive(demand));
        else {
          clearBinaryStateText('starter-pct');
          setText('starter-pct', pct);
        }
        setText('starter-unit', relay ? '' : '%');
        setGaugeBar('starter-gauge-bar', relay ? (relayDemandActive(demand) ? 100 : 0) : pct);
        const gauge = document.getElementById('starter-gauge-bar')?.parentElement;
        if (gauge) gauge.style.display = relay ? 'none' : 'inline-block';
      }
    }

    const advStarterEn = document.getElementById('adv-starter-en');
    if (advStarterEn) {
      advStarterEn.style.display = d.has_starter_en ? '' : 'none';
      if (d.has_starter_en) {
        const channel = configuredRegistryOutput(d, 'starter_enable', ['starter_enable','starter_enable_main']);
        setBinaryStateText('starter-en-state', relayDemandActive(configuredOutputDemand(channel, d.starter_enabled ? 1 : 0)));
      }
    }

    const advFuelSol = document.getElementById('adv-fuel-sol');
    if (advFuelSol) {
      advFuelSol.style.display = d.has_fuel_sol ? '' : 'none';
      if (d.has_fuel_sol) {
        const channel = configuredRegistryOutput(d, 'fuel_shutoff', ['fuel_shutoff','main_fuel_shutoff','fuel_sol']);
        setBinaryStateText('fuel-sol-state', relayDemandActive(configuredOutputDemand(channel, d.fuel_sol_open ? 1 : 0)), 'OPEN', 'CLOSED');
      }
    }

    const advIgniter = document.getElementById('adv-igniter');
    if (advIgniter) {
      advIgniter.style.display = d.has_igniter ? '' : 'none';
      if (d.has_igniter) {
        const channel = configuredRegistryOutput(d, 'igniter', ['igniter','igniter_main']);
        setBinaryStateText('igniter-state', relayDemandActive(configuredOutputDemand(channel, d.igniter_on ? 1 : 0)));
      }
    }

    const advIgniter2 = document.getElementById('adv-igniter2');
    if (advIgniter2) {
      advIgniter2.style.display = d.has_igniter2 ? '' : 'none';
      if (d.has_igniter2) {
        const channel = configuredRegistryOutput(d, 'ab_igniter', ['ab_igniter','igniter2']);
        setBinaryStateText('igniter2-state', relayDemandActive(configuredOutputDemand(channel, d.igniter2_on ? 1 : 0)));
      }
    }

    const advGlow = document.getElementById('adv-glow');
    if (advGlow) {
      advGlow.style.display = d.has_glow_plug ? '' : 'none';
      if (d.has_glow_plug && d.glow_plug_pct !== undefined) {
        const glowChannel = configuredRegistryOutput(d, 'glow_plug', ['glow_plug','glow_plug_main']);
        const relay = glowChannel ? registryOutputIsRelay(glowChannel) : Number(d.glow_plug_output_type || 0) === 1;
        // Set Output actions address the configured registry channel while
        // dedicated glow blocks use the legacy core demand. Reflect whichever
        // command is actually active so an energized plug never reads OFF.
        const glowDemand = configuredOutputDemand(glowChannel, Number(d.glow_plug_pct) / 100);
        if (relay) setBinaryStateText('glow-pct', relayDemandActive(glowDemand));
        else {
          clearBinaryStateText('glow-pct');
          setText('glow-pct', Math.round(glowDemand * 100));
        }
        setText('glow-unit', relay ? '' : '%');
        setGaugeBar('glow-gauge-bar', relay ? (relayDemandActive(glowDemand) ? 100 : 0) : glowDemand * 100);
        const glowGauge = document.getElementById('glow-gauge-bar')?.parentElement;
        if (glowGauge) glowGauge.style.display = relay ? 'none' : 'inline-block';
        const wetGlowFuel = document.getElementById('wet-glow-fuel-wrap');
        if (wetGlowFuel) wetGlowFuel.style.display = d.has_wet_glow ? '' : 'none';
        if (d.has_wet_glow && d.wet_glow_fuel_pct !== undefined) {
          const wetChannel = configuredRegistryOutput(d, ['wet_glow_fuel','pilot_fuel'], ['wet_glow_fuel','pilot_fuel']);
          const wetRelay = wetChannel ? registryOutputIsRelay(wetChannel) : Number(d.wet_glow_fuel_type ?? 0) === 0;
          const wetPct = Number(d.wet_glow_fuel_pct);
          if (wetRelay) setBinaryStateText('wet-glow-fuel-pct', relayDemandActive(wetPct / 100));
          else {
            clearBinaryStateText('wet-glow-fuel-pct');
            setText('wet-glow-fuel-pct', Math.round(wetPct));
          }
          setText('wet-glow-fuel-unit', wetRelay ? '' : '%');
          setGaugeBar('wet-glow-fuel-gauge-bar', wetRelay ? (relayDemandActive(wetPct / 100) ? 100 : 0) : wetPct);
          const wetGauge = document.getElementById('wet-glow-fuel-gauge-bar')?.parentElement;
          if (wetGauge) wetGauge.style.display = wetRelay ? 'none' : 'inline-block';
        }
      }
    }

    const advBleed = document.getElementById('adv-bleed');
    if (advBleed) {
      advBleed.style.display = d.has_bleed_valve ? '' : 'none';
      if (d.has_bleed_valve) updateConfiguredDemand({
        purposes:'bleed_valve', ids:['bleed_valve','bleed_valve_main'],
        fallbackDemand:d.bleed_valve_demand ?? (d.bleed_valve_open ? 1 : 0),
        binaryActive:d.bleed_valve_open,
        valueId:'bleed-state', unitId:'bleed-unit', barId:'bleed-gauge-bar',
        onLabel:'OPEN', offLabel:'CLOSED'
      });
    }

    const advPitch = document.getElementById('adv-pitch');
    if (advPitch) {
      advPitch.style.display = d.has_prop_pitch ? '' : 'none';
      if (d.has_prop_pitch && d.prop_pitch_demand !== undefined) {
        const channel = configuredRegistryOutput(d, 'prop_pitch', ['prop_pitch','prop_pitch_main']);
        const demand = configuredOutputDemand(channel, d.prop_pitch_demand);
        const pct = Math.round(demand * 100);
        const relay = channel ? registryOutputIsRelay(channel) : actuatorIsRelay(d.prop_pitch_type);
        // Binary prop-pitch outputs are coarse/fine solenoids, not generic
        // on/off loads. Proportional servo/PWM installations retain 0-100%.
        clearBinaryStateText('pitch-pct');
        setText('pitch-pct', relay ? (relayTwoPositionHigh(demand) ? 'COARSE' : 'FINE') : pct);
        setText('pitch-unit', relay ? '' : '%');
        setGaugeBar('pitch-gauge-bar', relay ? (relayTwoPositionHigh(demand) ? 100 : 0) : pct);
        const gauge = document.getElementById('pitch-gauge-bar')?.parentElement;
        if (gauge) gauge.style.display = relay ? 'none' : 'inline-block';
      }
    }

    const advFp2 = document.getElementById('adv-fp2');
    if (advFp2) {
      advFp2.style.display = d.has_fuel_pump2 ? '' : 'none';
      if (d.has_fuel_pump2 && d.fuel_pump2_demand !== undefined) {
        const channel = configuredRegistryOutput(d, 'fuel_pump', ['fuel_pump','fuel_pump2']);
        const demand = configuredOutputDemand(channel, d.fuel_pump2_demand);
        const pct = Math.round(demand * 100);
        const relay = channel ? registryOutputIsRelay(channel) : actuatorIsRelay(d.fuel_pump2_type);
        if (relay) setBinaryStateText('fp2-pct', relayDemandActive(demand));
        else {
          clearBinaryStateText('fp2-pct');
          setText('fp2-pct', pct);
        }
        setText('fp2-unit', relay ? '' : '%');
        setGaugeBar('fp2-gauge-bar', relay ? (relayDemandActive(demand) ? 100 : 0) : pct);
        const gauge = document.getElementById('fp2-gauge-bar')?.parentElement;
        if (gauge) gauge.style.display = relay ? 'none' : 'inline-block';
      }
    }

    const advFan = document.getElementById('adv-coolfan');
    if (advFan) {
      advFan.style.display = d.has_cool_fan ? '' : 'none';
      if (d.has_cool_fan) updateConfiguredDemand({
        purposes:'cooling_fan', ids:['cooling_fan','cooling_fan_main','cool_fan'],
        fallbackDemand:d.cool_fan_demand ?? (d.cool_fan_on ? 1 : 0),
        binaryActive:d.cool_fan_on,
        valueId:'coolfan-state', unitId:'coolfan-unit', barId:'coolfan-gauge-bar'
      });
    }

    const advAir = document.getElementById('adv-airstarter');
    if (advAir) {
      advAir.style.display = d.has_airstarter ? '' : 'none';
      if (d.has_airstarter) {
        const channel = configuredRegistryOutput(d, 'air_starter', ['air_starter','airstarter_sol']);
        setBinaryStateText('airstarter-state', relayDemandActive(configuredOutputDemand(channel, d.airstarter_open ? 1 : 0)), 'OPEN', 'CLOSED');
      }
    }

    const advScav = document.getElementById('adv-scavenge');
    if (advScav) {
      advScav.style.display = d.has_oil_scavenge ? '' : 'none';
      if (d.has_oil_scavenge) updateConfiguredDemand({
        purposes:'scavenge_pump', ids:['scavenge_pump','oil_scavenge_main','oil_scavenge_pump'],
        fallbackDemand:d.oil_scavenge_demand ?? (d.oil_scavenge_on ? 1 : 0),
        binaryActive:d.oil_scavenge_on,
        valueId:'scavenge-state', unitId:'scavenge-unit', barId:'scavenge-gauge-bar'
      });
    }
  }

  // ── Afterburner card
  const abSection = document.getElementById('ab-section');
  if (abSection) {
    const hasAB = !!(d.has_ab_pump || d.has_ab_sol || d.has_ab_flame ||
      d.ab_trigger_source > 0 || d.ab_input_fitted);
    abSection.style.display = hasAB ? '' : 'none';
    // Personal ordering can move the card outside its original section.
    const capabilityCard = document.getElementById('afterburner-card');
    if (capabilityCard) capabilityCard.style.display = hasAB ? '' : 'none';
    if (hasAB) {
      const abMode = d.ab_mode || 'Off';
      const modeEl = document.getElementById('ab-mode-val');
      if (modeEl) {
        modeEl.textContent = abMode.toUpperCase();
        modeEl.className   = 'ab-mode-val ab-mode-' + abMode;
      }
      // These are operating states, so show words rather than health dots.
      // Normal inactive states remain neutral; only a missing expected flame
      // is red, while the arm permission is amber to distinguish it from motion.
      const setAbState = (id, text, tone, title) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.textContent = text;
        el.classList.remove('binary-state-active', 'binary-state-inactive', 'ab-state-caution', 'ab-state-danger');
        el.classList.add(tone);
        el.title = title;
      };
      const abValveChannel = configuredRegistryOutput(d, 'ab_valve', ['ab_solenoid','ab_sol','ab_valve']);
      const abValveOpen = relayDemandActive(configuredOutputDemand(abValveChannel, d.ab_sol_open ? 1 : 0));
      setAbState('ab-sol-state', abValveOpen ? 'VALVE OPEN' : 'VALVE CLOSED',
        abValveOpen ? 'binary-state-active' : 'binary-state-inactive',
        'Afterburner fuel valve — ' + (abValveOpen ? 'OPEN' : 'closed'));
      setAbState('ab-arm-state', d.ab_arm_switch_on ? 'ARMED' : 'OFF',
        d.ab_arm_switch_on ? 'ab-state-caution' : 'binary-state-inactive',
        'AB arm switch — ' + (d.ab_arm_switch_on ? 'ARMED' : 'off'));
      setAbState('ab-trig-state', d.ab_trigger_active ? 'ACTIVE' : 'IDLE',
        d.ab_trigger_active ? 'binary-state-active' : 'binary-state-inactive',
        'AB trigger — ' + (d.ab_trigger_active ? 'ACTIVE' : 'idle'));
      const abExpectFlame = abMode === 'Igniting' || abMode === 'Running';
      setAbState('ab-flame-state', d.has_ab_flame === false ? 'NOT FITTED'
          : (d.ab_flame_on ? 'CONFIRMED' : (abExpectFlame ? 'NOT DETECTED' : 'NONE')),
        d.has_ab_flame === false || (!d.ab_flame_on && !abExpectFlame) ? 'binary-state-inactive'
          : (d.ab_flame_on ? 'binary-state-active' : 'ab-state-danger'),
        d.has_ab_flame === false ? 'AB flame sensor not fitted'
          : (d.ab_flame_on ? 'AB flame — confirmed'
             : (abExpectFlame ? 'AB flame — NOT DETECTED while lit' : 'AB flame — no flame')));
      if (d.ab_pump_demand !== undefined) {
        const channel = configuredRegistryOutput(d, 'ab_pump', ['ab_pump','ab_pump_main']);
        const demand = configuredOutputDemand(channel, d.ab_pump_demand);
        const relay = channel ? registryOutputIsRelay(channel) : false;
        const pct = Math.round(demand * 100);
        if (relay) setBinaryStateText('ab-pump-demand', relayDemandActive(demand));
        else {
          clearBinaryStateText('ab-pump-demand');
          setText('ab-pump-demand', pct);
        }
        setText('ab-pump-unit', relay ? '' : '%');
        setGaugeBar('ab-pump-gauge-bar', relay ? (relayDemandActive(demand) ? 100 : 0) : pct);
        const gauge = document.getElementById('ab-pump-gauge-bar')?.parentElement;
        if (gauge) gauge.style.display = relay ? 'none' : 'inline-block';
      }
      const abOffset = Number(d.ab_fuel_offset || 0);
      const abOffsetRow = document.getElementById('ab-fuel-offset-row');
      if (abOffsetRow) abOffsetRow.style.visibility = Math.abs(abOffset) > 0.001 ? 'visible' : 'hidden';
      setText('ab-fuel-offset', Math.round(abOffset * 100));
      const abReason = document.getElementById('ab-state-reason');
      if (abReason) {
        const reason = abMode === 'Fault' ? d.ab_fault_reason :
          (abMode === 'Arming' ? d.ab_inhibit_reason : '');
        abReason.style.visibility = reason ? 'visible' : 'hidden';
        abReason.title = reason || '';
        abReason.textContent = reason || '';
      }

      // Manual FIRE is only meaningful when Hardware trigger source is Manual command only.
      const manualAb = Number(d.ab_trigger_source ?? 0) === 0;
      const canFire = manualAb && d.mode === 'RUNNING' && (abMode === 'Off' || abMode === 'Fault');
      setDisabled('btn-ab-fire', !canFire);
      const fireButton = document.getElementById('btn-ab-fire');
      if (fireButton) fireButton.title = !manualAb ? 'The configured afterburner trigger controls light-up.' :
        d.mode !== 'RUNNING' ? 'Manual afterburner light-up is available only while the engine is RUNNING.' :
        d.limp_mode ? 'Afterburner is unavailable in reduced-power mode.' :
        !d.has_ab_pump && !d.has_ab_sol ? 'Configure an afterburner fuel output in Hardware first.' :
        !canFire ? 'Wait for the afterburner to stop before requesting another light-up.' :
        'Review the live conditions before requesting the afterburner light-up sequence.';
      // STOP: only enabled when AB is active
      const abActive = abMode === 'Arming' || abMode === 'Igniting' || abMode === 'Running' || abMode === 'ShuttingDown';
      setDisabled('btn-ab-stop', !abActive);
    }
  }

  // ── Post-run summary + sequence timeline tracking ─────────
  _trackRunState(d);
  refreshDashboardCardVisibility();
  return d;
}

// ── Run state tracking ────────────────────────────────────────
let _prevMode        = null;
let _stepClock;
let _seqTimeline     = [];    // [{name, durationMs}] completed startup blocks
let _seqLastBlockIdx = -1;
let _seqBlockStart   = null;
let _seqCurBlockName = null;

function _trackRunState(d) {
  const mode = d.mode;
  const now  = Date.now();

  // ── Sequence timeline — track block transitions during STARTUP ──
  if (mode === 'STARTUP') {
    if (_prevMode !== 'STARTUP') {
      // New sequence starting — reset timeline
      _seqTimeline     = [];
      _seqLastBlockIdx = -1;
      _seqBlockStart   = now;
      _seqCurBlockName = null;
    }
    const idx = d.seq_block_idx !== undefined ? d.seq_block_idx : -1;
    if (idx > _seqLastBlockIdx) {
      if (_seqLastBlockIdx >= 0 && _seqCurBlockName) {
        // Previous block just completed — record it
        _seqTimeline.push({ name: _seqCurBlockName, durationMs: now - (_seqBlockStart || now) });
      }
      _seqLastBlockIdx = idx;
      _seqCurBlockName = null;
      _seqBlockStart   = now;
    }
    if (idx === _seqLastBlockIdx && d.current_block)
      _seqCurBlockName = (d.current_block === 'TimedDelay' && d.seq_wait_reason) || d.block_label || sequenceBlockLabel(d.current_block);
  }

  // Live timeline strip inside seq-progress section
  const liveStrip = document.getElementById('seq-timeline-strip');
  if (liveStrip) {
    if (mode === 'STARTUP' && _seqTimeline.length > 0) {
      liveStrip.style.display = 'flex';
      liveStrip.innerHTML = _seqTimeline.map(_timelinePill).join('');
    } else {
      liveStrip.style.display = 'none';
    }
  }

  // ── Post-run summary on transition back to idle ────────────
  const wasActive = _prevMode === 'RUNNING' || _prevMode === 'STARTUP' || _prevMode === 'SHUTDOWN';
  const nowIdle   = mode === 'STANDBY' || mode === 'FAULT';
  if (wasActive && nowIdle) {
    // Finalise timeline — push last block if we were in STARTUP
    if (_prevMode === 'STARTUP' && _seqCurBlockName) {
      _seqTimeline.push({ name: _seqCurBlockName, durationMs: now - (_seqBlockStart || now) });
    }
    _showRunSummary(d, d.last_run_seconds * 1000);
  }

  _prevMode = mode;
}



// Escape user-influenced strings (e.g. custom sequence block names) before
// interpolating into innerHTML. Shared site-wide: app.js loads before every
// page's inline script, so pages use this instead of defining their own copy.
function escapeHtmlText(v) {
  return String(v)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const _escapeHtml = escapeHtmlText;  // internal alias (pre-unification name)

function _timelinePill(b) {
  const duration = /^[\d.]+ s delay$/.test(b.name) ? '' : ' ' + (b.durationMs / 1000).toFixed(1) + ' s';
  return '<span class="timeout-pill">' + _escapeHtml(b.name) + duration + '</span>';
}

function _showRunSummary(d, durationMs) {
  const card = document.getElementById('run-summary-card');
  if (!card) return;

  const faultText = faultDescriptionText(d).trim();
  const lastEvent = String(d.last_event || '');
  const isAbort = !d.fault_latched && d.mode !== 'FAULT' &&
    (d.fault_description?.startsWith('STARTUP_ABORT:') || faultText.startsWith('Startup aborted') ||
     (!faultText && lastEvent.startsWith('Aborted')));
  const isFault  = d.mode === 'FAULT' || isAbort || faultText.length > 0 || lastEvent.startsWith('FAULT:');
  const titleEl  = document.getElementById('run-summary-title');
  if (titleEl) {
    titleEl.textContent = isFault ? (isAbort ? 'Run ended - Abort' : 'Run ended - Fault') : 'Run complete';
    titleEl.style.color = isFault ? 'var(--red)' : 'var(--green)';
  }

  const seconds = Math.round(durationMs / 1000);
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  const durStr = mins > 0 ? mins + 'm ' + secs + 's' : secs + 's';

  const stats = [
    Number.isFinite(seconds) ? { label: 'Running time', value: durStr } : null,
    (d.has_n1 && d.max_n1 !== undefined) ? { label: 'Peak ' + lbl('n1'),  value: fmtInt(d.max_n1) + ' RPM' } : null,
    (d.has_n2 && d.max_n2 !== undefined) ? { label: 'Peak ' + lbl('n2'),  value: fmtInt(d.max_n2) + ' RPM' } : null,
    (d.has_tot && d.max_tot !== undefined) ? { label: 'Peak ' + lbl('tot'), value: toDispTemp(Number(d.max_tot)).toFixed(0) + ' ' + dispTempUnit() } : null,
    (d.has_tit && d.max_tit !== undefined) ? { label: 'Peak ' + lbl('tit'), value: toDispTemp(Number(d.max_tit)).toFixed(0) + ' ' + dispTempUnit() } : null,
    (d.has_oil_press && d.min_oil !== undefined && d.min_oil !== null)
      ? { label: 'Minimum ' + lbl('oil_press'), value: toDispPress(Number(d.min_oil)).toFixed(1) + ' ' + dispPressUnit() } : null,
  ].filter(Boolean);

  const statsEl = document.getElementById('run-summary-stats');
  if (statsEl) {
    statsEl.innerHTML = stats.map(s =>
      `<span><span style="color:var(--dim)">${_escapeHtml(s.label)}:</span> <strong>${_escapeHtml(s.value)}</strong></span>`
    ).join('');
    if (isFault && faultText.length > 0) {
      const line = faultText.split('\n')[0];
      const faultEl = document.createElement('div');
      faultEl.style.cssText = 'width:100%;color:var(--red);font-size:.8rem;margin-top:.3rem';
      faultEl.textContent = (isAbort ? 'Abort: ' : 'Fault: ') + line;
      statsEl.appendChild(faultEl);
    }
  }

  // Sequence timeline
  const tlSection = document.getElementById('run-summary-timeline');
  const tlStrip   = document.getElementById('run-summary-timeline-strip');
  if (tlSection && tlStrip) {
    if (_seqTimeline.length > 0) {
      tlStrip.innerHTML = _seqTimeline.map(_timelinePill).join('');
      tlSection.open = false;
      tlSection.firstElementChild.textContent = `Startup steps (${_seqTimeline.length})`;
      tlSection.style.display = '';
    } else {
      tlSection.style.display = 'none';
    }
  }

  card.style.cursor = 'pointer';
  card.onclick = e => {
    if (!e.target.closest('button,a,details')) titleEl.click();
  };
  card.style.display = '';
}

function dismissRunSummary() {
  const card = document.getElementById('run-summary-card');
  if (card) card.style.display = 'none';
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function setBinaryStateText(id, active, onLabel = 'ON', offLabel = 'OFF') {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = active ? onLabel : offLabel;
  el.classList.toggle('binary-state-active', !!active);
  el.classList.toggle('binary-state-inactive', !active);
}

function clearBinaryStateText(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('binary-state-active', 'binary-state-inactive');
}

function setDot(id, ok, tooltip) {
  const el = document.getElementById(id);
  if (!el) return;
  // null/undefined → neutral gray dot (sensor not relevant in this mode)
  if (ok === null || ok === undefined) {
    el.className = 'dot';
    if (tooltip !== undefined) el.title = tooltip ? tooltip + ' — standby' : '';
  } else {
    el.className = 'dot ' + (ok ? 'ok' : 'fault');
    if (tooltip !== undefined) {
      el.title = ok
        ? tooltip + ' — OK'
        : tooltip + ' — sensor fault (check wiring)';
    }
  }
}

function setDisabled(id, dis) {
  const el = document.getElementById(id);
  if (el) el.disabled = dis;
}

function setHwActive(id, active) {
  const el = document.getElementById(id);
  if (!el) return;
  if (active) el.classList.add('hw-active');
  else        el.classList.remove('hw-active');
}

function setGaugeBar(id, pct) {
  const bar = document.getElementById(id);
  if (!bar) return;
  const clamped = Math.min(100, Math.max(0, pct));
  bar.style.width = clamped + '%';
  // Output bars show command percentage, not proximity to a safety trip.
  bar.className = 'gauge-bar';
}

function gaugeColor(from, to, percent) {
  return `color-mix(in srgb, var(--${to}) ${Math.round(percent * 100)}%, var(--${from}))`;
}

// Numbers stay legible in either chart view, independent of the display scale.
function limitReadingColor(ratio,low=false){
  if(!Number.isFinite(ratio))return '';
  if(low ? ratio<=1 : ratio>=1)return 'var(--red)';
  return (low ? ratio<=1.1 : ratio>=.9) ? 'var(--yellow)' : '';
}

function shutdownGaugeColor(ratio){
  return ratio<.7?'var(--green)':ratio<.8?gaugeColor('green','yellow',(ratio-.7)/.1):
    ratio<.95?'var(--yellow)':ratio<1?gaugeColor('yellow','red',(ratio-.95)/.05):'var(--red)';
}
// A configured threshold defines a visual advisory scale even if its safety
// switch is OFF. Only an enabled protection gets the shutdown marker.
function setShutdownGaugeBar(id, value, limit, safetyActive = false) {
  const bar = document.getElementById(id);
  if (!bar) return;
  const wrap = bar.parentElement;
  const readingEl = document.getElementById(id.replace(/-gauge-bar$/, ''));
  const threshold = Number(limit);
  const reading = Number(value);
  const guide=(safetyActive?'Enabled maximum shutdown limit. ':'Visual advisory only — automatic shutdown is off. ')+
    'Setting: Safety.';
  const label=document.getElementById(id.replace('-gauge-bar','-abs-label'));
  if(label)label.title=guide;
  const hasScale = Number.isFinite(threshold) && threshold > 0 && Number.isFinite(reading);
  wrap.style.visibility = hasScale ? 'visible' : 'hidden';
  wrap.classList.toggle('shutdown-limit-high', hasScale && safetyActive);
  if (!hasScale) {
    bar.style.width = '0%';
    bar.style.background = '';
    if (readingEl) readingEl.style.color = '';
    wrap.title = guide;
    return;
  }
  const ratio = Math.max(0, reading / threshold);
  if (readingEl) readingEl.style.color = limitReadingColor(ratio);
  bar.style.width = Math.min(100, ratio * 90) + '%';
  bar.className = 'gauge-bar';
  bar.style.background = shutdownGaugeColor(ratio);
  wrap.title = guide;
}

// A minimum alone cannot define a truthful full-width pressure/voltage bar.
// The existing critical boundary is unchanged; distinguish safety OFF in text.
function setLowLimitStatus(id, value, minimum, advisoryEnabled, safetyActive) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('low-limit-status');
  const ratio = Number(value) / Number(minimum);
  el.style.color = advisoryEnabled && value != null && minimum > 0 ? limitReadingColor(ratio,true) : '';
  el.title = !advisoryEnabled ? '' : safetyActive
    ? 'Enabled minimum shutdown limit' : 'Visual advisory only — automatic shutdown is off';
}

function formatUptime(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return h + 'h ' + m + 'm';
  if (m > 0) return m + 'm ' + sec + 's';
  return sec + 's';
}

// ── REST helpers ──────────────────────────────────────────────
// A busy ECU can refuse a connection. STOP and OFF are safe to repeat, START is not.
function fetchCommand(url, options, repeatable, retries = 4) {
  return fetch(url, options).catch(e => {
    if (!repeatable || !retries || options.signal.aborted) throw e;
    return new Promise(done => setTimeout(done, 250)).then(() => fetchCommand(url, options, repeatable, retries - 1));
  });
}
function sendCmd(url, expectedEcu = '', failures = 0) {
  const stopLabel = url === '/api/stop' ? 'STOP' : url === '/api/ab-stop' ? 'Afterburner STOP' : '';
  const stopUnconfirmed = `${stopLabel} unconfirmed. Check the ECU state or use physical STOP.`;
  const startCommand = url === '/api/start' || url === '/api/start-limited';
  const startUnconfirmed = 'START unconfirmed. Check the live ECU state before trying again.';
  let target = startCommand && expectedEcu ? url + '?ecu_id=' + encodeURIComponent(expectedEcu) : url;
  if (url === '/api/start-limited') target += (expectedEcu ? '&' : '?') + 'feedback=' + failures;
  const options = {method:'POST', ...((stopLabel || startCommand) ? {signal:AbortSignal.timeout(2500)} : {})};
  return fetchCommand(target, options, stopLabel)
    .then(async r => {
      let d = {};
      try { d = await r.json(); } catch {}
      if (!r.ok || d?.ok !== true) {
        const msg = d?.error || (r.ok && stopLabel ? stopUnconfirmed :
          r.ok && startCommand ? startUnconfirmed : 'HTTP ' + r.status);
        console.warn('Command failed', d);
        alert(msg);
        return {ok:false, error:msg};
      }
      return d;
    })
    .catch(e => {
      console.error('Network error', e);
      alert(stopLabel ? stopUnconfirmed : startCommand ? startUnconfirmed : 'Network error: ' + e.message);
      return { ok:false, error:e.message };
    });
}

async function clearFault() {
  if (!await OTDialog.confirm(
      'Clear the latched ECU fault?\n\nOnly continue after the cause has been inspected. The ECU will re-check fitted hardware, sensors, interlocks, and start conditions before it can run again.',
      {title:'Clear ECU fault', confirmLabel:'Clear fault'})) return;
  const result = await fetch('/api/command', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({cmd:'CLEAR_FAULT'}), signal:AbortSignal.timeout(2500)
  }).then(async response => {
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body?.ok !== true) throw new Error(body?.error || body?.reason ||
      (response.ok ? 'The response did not confirm the command. Check the live fault state.' : `HTTP ${response.status}`));
    return body;
  }).catch(error => {
    alert(error instanceof TypeError || ['AbortError','TimeoutError'].includes(error.name)
      ? 'Fault clear unconfirmed. Check the live fault state before trying again.'
      : 'Fault clear: ' + error.message);
    return null;
  });
  if (result) requestTelemetryNow();
  return !!result;
}

function sendAbCmd(cmd) {
  if (cmd === 'AB_STOP') return sendCmd('/api/ab-stop');
  fetch('/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmd })
  })
    .then(async r => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) throw new Error(d.error || d.reason || ('HTTP ' + r.status));
    })
    .catch(e => alert('Afterburner command failed: ' + e.message));
}

// Clear all session peak values (max N1/N2/TOT/TIT/pressures/battery) — the
// firmware command existed but had no web control, so a bench spike could
// only be cleared by reboot or cluster command.
async function resetPeaks() {
  if (!await OTDialog.confirm('Reset all session peak values (max RPM, temperatures, pressures)?', {
    title:'Reset session peaks', confirmLabel:'Reset peaks'
  })) return;
  fetch('/api/command', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cmd: 'RESET_PEAKS' })
  })
    .then(async r => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) throw new Error(d.error || d.reason || ('HTTP ' + r.status));
      requestTelemetryNow();
    })
    .catch(e => alert('Peak reset failed: ' + e.message));
}

// ── Boot: prime the dashboard, then continue bounded REST telemetry polling ─
function initializeSharedDom() {
  applyUnitLabels();
  organizeDashboardCards();
}
if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', initializeSharedDom, { once:true });
else
  initializeSharedDom();
function startDomEnhancements() {
  applyContextTooltips();
  new MutationObserver(records => {
    records.forEach(record => record.addedNodes.forEach(node => {
      if (node.nodeType === 1) applyContextTooltips(node);
    }));
  }).observe(document.body, { childList: true, subtree: true });
}
if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', startDomEnhancements, { once:true });
else
  startDomEnhancements();
window.addEventListener('focus', requestTelemetryNow);
window.addEventListener('pageshow', (e) => {
  // bfcache restore: pagehide stopped the timers, so restart the compact
  // telemetry path only on a real restored page.
  if (!e.persisted) return;
  if (usesGlobalTelemetry()) {
    if (isDashboardPage() && _lastData?.rpm_limit === undefined) loadDashboardSnapshot();
    startStaleMonitor();
    startRestFallbackTimer();
    requestTelemetryNow();
  } else if (!hasPageLocalTelemetry()) {
    startStatusHeartbeat();
  }
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    if (_statusHeartbeatTimer) pollStatusHeartbeat();
    if (isDashboardPage() && _lastData?.rpm_limit === undefined) loadDashboardSnapshot();
    requestTelemetryNow();
  }
});
window.addEventListener('pagehide', stopGlobalTelemetry);
window.addEventListener('ot:navigation-prepare', prepareGlobalTelemetryNavigation);
window.addEventListener('ot:navigation-start', stopGlobalTelemetry);

function setDashboardSnapshotLoading(loading) {
  document.body?.classList.toggle('dashboard-awaiting-snapshot', loading);
  let banner = document.getElementById('dashboard-loading-banner');
  if (!banner && loading) {
    banner = document.createElement('div');
    banner.id = 'dashboard-loading-banner';
    banner.className = 'control-empty';
    banner.setAttribute('role','status');
    banner.textContent = 'Loading dashboard configuration… Retrying automatically. STOP remains available.';
    document.querySelector('main')?.prepend(banner);
  }
  if (banner) banner.hidden = !loading;
  if (loading) {
    const start = document.getElementById('btn-start');
    const stop = document.getElementById('btn-stop');
    if (start) start.disabled = true;
    if (stop) stop.disabled = false;
  }
}
async function loadDashboardSnapshot(attempt = 0) {
  if (!isDashboardPage() || document.hidden) return false;
  if (_dashboardSnapshotRequest) return _dashboardSnapshotRequest;
  if (_dashboardBootstrapRetryTimer) return false;
  setDashboardSnapshotLoading(!_dashboardSnapshotReady);
  const retry = (waitMs = 0) => {
    if (!isDashboardPage() || document.hidden || _dashboardBootstrapRetryTimer) return;
    // The first full snapshot carries fitted hardware and limit scales, which
    // compact live frames cannot reconstruct. Retry even on HTTP/network
    // failures, then continue gently until a fresh browser gets those fields.
    _dashboardBootstrapRetryTimer = setTimeout(() => {
      _dashboardBootstrapRetryTimer = null;
      loadDashboardSnapshot(attempt + 1);
    }, Math.max(waitMs, attempt < 5 ? 350 + attempt * 200 : 10000));
  };
  _dashboardSnapshotRequest = (async () => {
  try {
    const response = await fetch('/api/data', {
      cache:'no-store', headers:{'X-OpenTurbine-Dashboard':'1'}, signal:AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      const retrySeconds = Number(response.headers.get('Retry-After')) || 0;
      retry(Math.min(10000, retrySeconds * 1000));
      return false;
    }
    const data = await response.json();
    if (data?._snapshot_deferred) { retry(); return false; }
    if (data?.rpm_limit === undefined || !data?.labels ||
        !Array.isArray(data.registry_inputs) || !Array.isArray(data.registry_outputs)) {
      retry(); return false;
    }
    _dashboardSnapshotEcu = response.headers.get('X-OpenTurbine-ECU') || '';
    applyData(data);
    return true;
  } catch (_) {
    retry();
    return false;
  } finally {
    _dashboardSnapshotRequest = null;
  }
  })();
  return _dashboardSnapshotRequest;
}

async function startTelemetryBoot() {
  if (!usesGlobalTelemetry()) {
    if (!hasPageLocalTelemetry()) startStatusHeartbeat();
    return;
  }
  if (isDashboardPage()) {
    // Load the one full dashboard snapshot before opening the compact live
    // transport. On Classic, starting this larger HTTP response 2.5 seconds
    // beside repeated live requests fragmented the small heap and could
    // leave later samples deferred. It also briefly rendered the
    // unconfigured/default dashboard layout. Sequential startup gives the UI
    // its labels and fitted-channel layout first, then keeps only the compact
    // 3 Hz stream active.
    await loadDashboardSnapshot();
  }
  startStaleMonitor();
  await restTelemetryFallbackNow();
  startRestFallbackTimer();
}

function setTelemetryStale(stale, ageMs = 0) {
  if (!isLiveTelemetryPage()) return;
  _telemetryStale = !!stale;
  document.body?.classList.toggle('telemetry-stale', _telemetryStale);
  let banner = document.getElementById('telemetry-stale-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'telemetry-stale-banner';
    banner.style.cssText = 'display:none;position:sticky;top:var(--nav,48px);z-index:95;padding:.65rem 1rem;text-align:center;background:#7f1d1d;color:#fff;border-bottom:2px solid #ef4444;font-weight:800';
    const nav = document.querySelector('nav');
    if (nav) nav.insertAdjacentElement('afterend', banner);
    else document.body.prepend(banner);
  }
  banner.style.display = _telemetryStale ? '' : 'none';
  if (_telemetryStale) {
    const stop = document.getElementById('btn-stop');
    if (stop) stop.disabled = false;
    const reason = telemetryUnavailable || 'Live data delayed';
    const message = _lastMsgMs ? `${reason} · Last reading ${formatTelemetryAge(ageMs)} ago` : `${reason} · Waiting for live readings`;
    if (banner.textContent !== message) banner.textContent = message;
    ['btn-start','btn-ab-fire'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.disabled = true;
      if (el && id === 'btn-ab-fire') el.title = 'Wait for fresh ECU readings before requesting light-up.';
    });
  }
}

function formatTelemetryAge(ageMs) {
  const totalSeconds = Math.max(0, Math.floor(Number(ageMs) / 1000));
  if (totalSeconds < 60) return `${totalSeconds} s`;
  const totalMinutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (totalMinutes < 60) return `${totalMinutes}m ${seconds}s`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m ${seconds}s`;
}

function startStaleMonitor() {
  if (_staleTimer || !isLiveTelemetryPage()) return;
  _staleTimer = setInterval(() => {
    if (document.hidden) return;
    if (!_lastMsgMs) {
      if (telemetryUnavailable) setTelemetryStale(true);
      return;
    }
    const age = Date.now() - _lastMsgMs;
    const staleAfter = Math.max(2500, desiredPullPeriodMs() * 3 + 500);
    setTelemetryStale(age > staleAfter, age);
  }, 500);
}

function mergeTelemetryChannels(previousRows, nextRows, completeSnapshot = false) {
  if (!Array.isArray(nextRows)) return nextRows;
  // A full snapshot is authoritative and may legitimately remove channels
  // after a hardware save/profile reset. Only compact rotating telemetry must
  // retain rows omitted from the current frame.
  if (completeSnapshot) return nextRows.map(row => row ? Object.assign({}, row) : row);
  const previous = Array.isArray(previousRows) ? previousRows : [];
  const prevById = new Map(previous
    .filter(row => row && row.id)
    .map(row => [String(row.id), row]));
  const merged = new Map(previous
    .filter(row => row && row.id)
    .map(row => [String(row.id), Object.assign({}, row)]));
  nextRows.forEach((row, index) => {
    if (!row) return row;
    const id = row.id ? String(row.id) : '';
    const prev = id ? prevById.get(id) : previous[index];
    if (id) merged.set(id, prev ? Object.assign({}, prev, row) : Object.assign({}, row));
  });
  // Compact telemetry deliberately rotates only a few registry channels per
  // frame. Preserve channels not present in this frame; otherwise the UI
  // alternates between partial hardware layouts every few seconds.
  return Array.from(merged.values());
}

function applyFastDiscreteStates(frame, previous) {
  if (!frame || !previous) return;
  const bit = (mask, index) => ((Number(mask) >>> index) & 1) !== 0;
  if (frame.ri_on !== undefined && Array.isArray(previous.registry_inputs)) {
    previous.registry_inputs.forEach((channel, index) => {
      if (!channel) return;
      if (window.OTRegistryInputIsBinary(channel)) channel.value = bit(frame.ri_on, index) ? 1 : 0;
      if (frame.ri_ok !== undefined)
        channel.healthy = bit(frame.ri_ok, index);
    });
  }
  if (frame.ro_on !== undefined && Array.isArray(previous.registry_outputs)) {
    previous.registry_outputs.forEach((channel, index) => {
      if (channel && registryOutputIsRelay(channel))
        channel.demand = bit(frame.ro_on, index) ? 1 : 0;
    });
  }
  if (frame.di_on !== undefined && Array.isArray(previous.di_channels)) {
    previous.di_channels.forEach((channel, index) => {
      if (channel) channel.state = bit(frame.di_on, index);
    });
  }
}

const DASHBOARD_CORE_OUTPUT_PURPOSES = new Set([
  'main_fuel','fuel_shutoff','starter','starter_enable','oil_pump','scavenge_pump',
  'cooling_fan','fuel_pump','igniter','ab_igniter','glow_plug','ab_pump','prop_pitch',
  'air_starter','bleed_valve','ab_valve','wet_glow_fuel'
]);
const DASHBOARD_CORE_OUTPUT_IDS = new Set([
  'main_fuel_output','main_fuel','throttle','main_starter','starter','starter_main',
  'starter_enable','starter_enable_main','oil_pump','oil_pump_main','fuel_shutoff',
  'main_fuel_shutoff','fuel_sol','igniter','igniter_main','ab_igniter','igniter2',
  'glow_plug','glow_plug_main','ab_pump','ab_pump_main','prop_pitch','prop_pitch_main',
  'fuel_pump','fuel_pump2','cooling_fan','cool_fan','air_starter','airstarter_sol',
  'scavenge_pump','oil_scavenge_pump','bleed_valve','bleed_valve_main',
  'ab_solenoid','ab_sol','wet_glow_fuel'
]);
function registryOutputAlreadyHasCoreCard(ch) {
  const id = String(ch?.id || '');
  const purpose = String(ch?.purpose || '');
  return ch?.core !== false && (DASHBOARD_CORE_OUTPUT_IDS.has(id) || DASHBOARD_CORE_OUTPUT_PURPOSES.has(purpose));
}
const DASHBOARD_CORE_INPUT_PURPOSES = new Set([
  'n1_speed','n2_speed','tot','tit','oil_pressure','oil_temperature','fuel_pressure',
  'fuel_flow','p1_pressure','p2_pressure','flame','torque','thrust','battery_voltage'
]);
const DASHBOARD_CORE_INPUT_IDS = new Set([
  'n1_main','primary_n1','n2_main','primary_n2','tot_main','primary_egt','tit_main',
  'oil_pressure_main','oil_temperature','fuel_pressure','fuel_flow','p1_main','p1',
  'p2_main','p2','flame_main','torque_main','thrust_main','battery_voltage','batt_voltage_main'
]);
function registryInputAlreadyHasCoreCard(ch) {
  const id = String(ch?.id || '');
  const purpose = String(ch?.purpose || '');
  return !!String(ch?.mirror_of || '') || DASHBOARD_CORE_INPUT_IDS.has(id) || DASHBOARD_CORE_INPUT_PURPOSES.has(purpose);
}
function registryInputIsOperator(ch) {
  const id = String(ch?.id || '');
  const role = String(ch?.role || '');
  const purpose = String(ch?.purpose || '');
  return role === 'operator' || purpose === 'throttle' || purpose === 'idle' ||
    id === 'operator_throttle' || id === 'operator_idle';
}
function registryInputValue(ch) {
  const value = Number(ch?.value);
  return ch?.healthy !== false && ch?.value != null && Number.isFinite(value) ? value : null;
}
function registryInputDisplay(ch) {
  const value = registryInputValue(ch);
  if (value === null) return {value:'N/A', unit:'', numeric:null};
  const role = String(ch?.role || '');
  const purpose = String(ch?.purpose || '');
  if (window.OTRegistryInputIsBinary(ch)) return {value:value >= 0.5 ? 'ON' : 'OFF', unit:'', numeric:value};
  if (role === 'temperature') return {value:toDispTemp(value).toFixed(0), unit:dispTempUnit(), numeric:value};
  if (role === 'pressure') return {value:toDispPress(value).toFixed(1), unit:dispPressUnit(), numeric:value};
  if (role === 'speed') return {value:fmtInt(value), unit:'RPM', numeric:value};
  if (role === 'voltage') return {value:value.toFixed(2), unit:'V', numeric:value};
  if (role === 'flow') return {value:value.toFixed(2), unit:'L/min', numeric:value};
  if (role === 'current') return {value:value.toFixed(2), unit:'A', numeric:value};
  if (role === 'torque') return {value:value.toFixed(1), unit:'Nm', numeric:value};
  if (role === 'thrust') return {value:value.toFixed(1), unit:'N', numeric:value};
  if (registryInputIsOperator(ch))
    return {value:(value * 100).toFixed(1), unit:'%', numeric:value};
  if (purpose === 'generic' || role === 'generic') return {value:value.toFixed(3), unit:'0-1', numeric:value};
  return {value:value.toFixed(2), unit:'', numeric:value};
}
function registryInputRangeText(ch) {
  const role = String(ch?.role || '');
  const purpose = String(ch?.purpose || '');
  if (window.OTRegistryInputIsBinary(ch)) return 'digital On/Off input';
  if (role === 'temperature') return purpose === 'coolant_temp' ? 'coolant temperature' : 'temperature input';
  if (role === 'pressure') return 'pressure input';
  if (role === 'speed') return 'speed input';
  if (role === 'voltage') return 'voltage input';
  if (role === 'flow') return 'flow input';
  if (role === 'current') return 'current input';
  if (role === 'operator' || purpose === 'throttle' || purpose === 'idle') return '0–100% command input';
  if (purpose === 'generic' || role === 'generic') return 'normalized automation input';
  return 'registry input';
}
function renderInternalVariableCards(d) {
  const parent = document.getElementById('electrical-cards');
  if (!parent) return;
  const rows = Array.isArray(d.internal_variables)?d.internal_variables:d.labels?[]:null;
  if (!rows) return;
  const wanted = new Set(rows.map(row=>'internal-variable-'+String(row.id).slice(1)));
  for (const card of document.querySelectorAll('.internal-variable-card'))
    if (!wanted.has(card.id)) { card._dashboardHome?.remove(); card.remove(); }
  let added = false;
  for (const row of rows) {
    const id = 'internal-variable-'+String(row.id).slice(1);
    let card = document.getElementById(id);
    if (!card) {
      card = document.createElement('div');
      card.id=id;card.className='card small internal-variable-card';
      card.innerHTML='<div class="label"></div><div class="value small"></div>';
      parent.appendChild(card);added=true;
    }
    card.querySelector('.label').textContent=row.name;
    const n=Number(row.value),u=row.unit;
    const value=u==='b'?toDispPress(n):u==='C'?toDispTemp(n):u==='D'?toDispTempDelta(n):n;
    const unit=u==='b'?dispPressUnit():u==='C'?dispTempUnit():u==='D'?'Δ'+dispTempUnit():
      ({'%':'%',r:'RPM',s:'s',m:'ms',V:'V',A:'A',N:'N',t:'Nm',f:'L/min',p:'%/s',x:'×'})[u]||'';
    card.querySelector('.value').textContent=row.value===null||!Number.isFinite(value)?'N/A':
      Number((value===n?value.toPrecision(6):value.toFixed(3)))+(unit?' '+unit:'');
  }
  if (added) {
    initializeDashboardCardEditing();
    if (_dashboardCustomOrder) activateDashboardCustomLayout(false);
  }
}
function renderRegistryInputCards(d, sampleSparklines = false) {
  const hostParent = document.getElementById('electrical-cards');
  if (!hostParent) return 0;
  let host = document.getElementById('registry-input-cards');
  if (!host) {
    host = document.createElement('div');
    host.id = 'registry-input-cards';
    host.style.display = 'contents';
    hostParent.appendChild(host);
  }
  const rows = (Array.isArray(d.registry_inputs) ? d.registry_inputs : [])
    .filter(ch => ch && ch.id && !registryInputAlreadyHasCoreCard(ch));
  const binaryRows = rows.filter(window.OTRegistryInputIsBinary);
  const operatorRows = rows.filter(ch => !window.OTRegistryInputIsBinary(ch) && registryInputIsOperator(ch));
  const cardRows = rows.filter(ch => !window.OTRegistryInputIsBinary(ch) && !registryInputIsOperator(ch));
  renderSwitchInputStrip(binaryRows.map(ch => {
    const value = registryInputValue(ch);
    return {
      name: registryDisplayName(ch, 'Switch'),
      on: value === null ? null : value >= 0.5,
      semantic: ['fault','estop','low_oil_switch','oil_zero_switch'].includes(String(ch.role || '')) ||
          ['stop_switch','emergency_stop'].includes(String(ch.purpose || '')) ? 'danger'
        : ['inhibit_start','sequence_gate','ab_arm'].includes(String(ch.role || '')) ||
            ['inhibit_start','sequence_gate','ab_arm'].includes(String(ch.purpose || '')) ? 'caution'
        : 'normal'
    };
  }));

  const operatorRow = document.getElementById('operator-input-row');
  const updateOperatorInput = (purpose, fallbackName) => {
    const ch = operatorRows.find(row => String(row.purpose || '') === purpose ||
      String(row.id || '') === `operator_${purpose}`);
    const wrap = document.getElementById(`operator-${purpose}-wrap`);
    const value = document.getElementById(`registry-input-value-operator_${purpose}`);
    if (wrap) wrap.style.display = ch ? '' : 'none';
    if (!ch) return false;
    const display = registryInputDisplay(ch);
    if (value) {
      value.textContent = display.value;
      value.classList.toggle('input-unhealthy', display.numeric === null);
      value.classList.toggle('input-healthy', display.numeric !== null);
      value.title = display.numeric === null
        ? `${registryDisplayName(ch, fallbackName)} unavailable`
        : `${registryDisplayName(ch, fallbackName)} live input`;
    }
    return true;
  };
  const hasThrottleInput = updateOperatorInput('throttle', 'Throttle Input');
  const hasIdleInput = updateOperatorInput('idle', 'Idle Input');
  if (operatorRow) operatorRow.style.display = hasThrottleInput || hasIdleInput ? '' : 'none';
  if (!cardRows.length) {
    document.querySelectorAll('.registry-input-card[id]').forEach(card => {
      card._dashboardHome?.remove(); card.remove();
    });
    host.innerHTML = '';
    // Operator inputs live compactly under Main Fuel Metering and binary
    // inputs have their own switch strip. Neither should expose an otherwise
    // empty full-size auxiliary-sensor group.
    return 0;
  }
  const wanted = new Set(cardRows.map(ch => 'registry-card-' + ch.id));
  document.querySelectorAll('.registry-input-card[id]').forEach(card => {
    if (!wanted.has(card.id)) { card._dashboardHome?.remove(); card.remove(); }
  });
  let added = false;
  cardRows.forEach((ch, i) => {
    const safeId = String(ch.id || `input_${i}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const cardId = 'registry-card-' + safeId;
    const name = registryDisplayName(ch, 'Input');
    const display = registryInputDisplay(ch);
    const range = registryInputRangeText(ch);
    const unavailable = display.numeric === null;
    let card = document.getElementById(cardId);
    if (!card) {
      card = document.createElement('div');
      card.id = cardId;
      card.className = 'card small registry-input-card';
      card.dataset.registryInputId = safeId;
      card.innerHTML = `
      <div class="label"> <span class="dot"></span></div>
      <div class="value small" id="registry-input-value-${safeId}"></div>
      <div class="peak-val"></div>
      <canvas class="sparkline" id="regin-spark-${escapeHtmlText(safeId)}"></canvas>`;
      card.dataset.dashboardUnit = display.unit || '';
      host.appendChild(card); added = true;
    }
    card.title = `${name} live value. ${range}.`;
    card.querySelector('.label').firstChild.textContent = name + ' ';
    const dot = card.querySelector('.dot');
    dot.classList.toggle('bad', unavailable);
    dot.title = unavailable ? 'Unavailable' : 'Healthy';
    card.querySelector('.value').textContent = display.value;
    card.querySelector('.peak-val').textContent = display.unit || range;
    const unit = card.querySelector('.dashboard-minimal-unit');
    if (unit) unit.textContent = display.unit || '';
  });
  if (added) {
    initializeDashboardCardEditing();
    if (_dashboardCustomOrder) activateDashboardCustomLayout(false);
  }
  cardRows.forEach((ch, i) => {
    const safeId = String(ch.id || `input_${i}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const display = registryInputDisplay(ch);
    const card = document.getElementById('registry-card-' + safeId);
    renderSensorView(card,'registry:'+String(ch.id),registryDisplayName(ch,'Input'),
      display.numeric,ch.healthy,String(ch.role || 'generic'),sampleSparklines,0,'regin-spark-'+safeId,0,false,ch);
  });
  return cardRows.length;
}
function renderSwitchInputStrip(rows) {
  const wrap = document.getElementById('di-states-wrap');
  const host = document.getElementById('di-state-items');
  if (!wrap || !host) return;
  wrap.style.display = rows.length ? '' : 'none';
    // Personal ordering can move the card outside its original section.
    const capabilityCard = document.getElementById('switch-inputs-card');
    if (capabilityCard) capabilityCard.style.display = rows.length ? '' : 'none';
  host.innerHTML = rows.map(row => {
    const cls = row.on === null ? ' is-caution' : !row.on ? '' : row.semantic === 'danger' ? ' is-alarm'
      : row.semantic === 'caution' ? ' is-caution' : ' is-on';
    const state = row.on === null ? 'N/A' : row.on ? 'ON' : 'OFF';
    return `<span class="switch-input-state${cls}" title="${escapeHtmlText(row.name)} is ${row.on === null ? 'unavailable' : state}">
      <span>${escapeHtmlText(row.name)}</span><strong>${state}</strong>
    </span>`;
  }).join('');
}
function registryOutputRangeText(ch) {
  const driver = Number(ch?.driver);
  if (driver === 4) return 'relay output';
  if (driver === 11) return 'I2C relay output';
  if (driver === 5) return `${Math.round(Number(ch?.min || 0) * 100)}–${Math.round(Number(ch?.max ?? 1) * 100)}% PWM range`;
  if (driver === 6) return `${Math.round(Number(ch?.min || 1000))}–${Math.round(Number(ch?.max || 2000))} us servo range`;
  return 'output range';
}
function renderRegistryOutputCards(d) {
  const outputCards = document.getElementById('actuator-output-cards');
  if (!outputCards) return;
  const grouped=!!d.pcb_profile_active;
  let host = document.getElementById('registry-output-cards');
  if (!host) {
    host = document.createElement('div');
    host.id = 'registry-output-cards';
    host.style.display = grouped?'grid':'contents';
    if(grouped){host.style.gap='.5rem';document.getElementById('actuator-outputs-card').appendChild(host);}
    else outputCards.appendChild(host);
  }
  const outputHost=grouped?document.getElementById('actuator-outputs-card'):outputCards;
  if(host.parentElement!==outputHost)outputHost.appendChild(host);
  host.style.display=grouped?'grid':'contents';host.style.gap=grouped?'.5rem':'';
  const rows = (Array.isArray(d.registry_outputs) ? d.registry_outputs : [])
    .filter(ch => ch?.id && ch.installed !== false && !['status_led','fault_led'].includes(ch.purpose) && !registryOutputAlreadyHasCoreCard(ch));
  const wanted = new Set(rows.map(ch => 'registry-output-card-' + ch.id));
  document.querySelectorAll('.registry-output-card[id]').forEach(card => {
    if (!wanted.has(card.id)) { card._dashboardHome?.remove(); card.remove(); }
  });
  let added = false;
  rows.forEach((ch, i) => {
    const driver = Number(ch.driver);
    const relay = registryOutputIsRelay(ch);
    const demand = Math.max(0, Math.min(1, Number(ch.demand || 0)));
    const pct = demand * 100;
    const id = String(ch.id || `output_${i}`).replace(/[^a-zA-Z0-9_-]/g, '_');
    const active = relayDemandActive(demand);
    const value = ch.available===false ? 'Unavailable' : relay ? (active ? 'ON' : 'OFF') : `${pct.toFixed(1)}%`;
    const valueClass = ch.available===false ? ' dashboard-card-warning' : relay ? (active ? ' binary-state-active' : ' binary-state-inactive') : '';
    const name = registryDisplayName(ch);
    const range = registryOutputRangeText(ch);
    let card = document.getElementById('registry-output-card-' + id);
    if (!card) {
      card = document.createElement('div');
      card.id = 'registry-output-card-' + id;
      card.className = grouped?'registry-output-card registry-output-row':'card small registry-output-card';
      card.dataset.registryOutputId = id;
      card.innerHTML = `
      <div class="label">${escapeHtmlText(name)}</div>
      <div class="value small${valueClass}">${value}</div>
      ${relay ? '' : '<div class="gauge-bar-wrap"><div class="gauge-bar"></div></div>'}
      <div class="oil-sub output-range"></div>
      <div class="oil-sub output-current"></div>`;
      host.appendChild(card); added = true;
    }
    if(grouped){card.classList.add('registry-output-row');card.classList.remove('card','small','dashboard-customizable-card');card._dashboardHome?.remove();card.querySelectorAll('.dashboard-hide-card,.dashboard-drag-handle,.dashboard-card-settings').forEach(el=>el.remove());if(card.parentElement!==host)host.appendChild(card);}
    card.title = `${name} current command. ${range}.`;
    card.querySelector('.label').textContent = name;
    const number = card.querySelector('.value');
    number.textContent = value;
    number.className = 'value small dashboard-primary-value' + valueClass;
    let gauge = card.querySelector('.gauge-bar-wrap');
    if (relay) gauge?.remove();
    else {
      if (!gauge) {
        gauge = document.createElement('div'); gauge.className = 'gauge-bar-wrap';
        gauge.innerHTML = '<div class="gauge-bar"></div>';
        card.querySelector('.output-range').before(gauge);
      }
      gauge.firstChild.style.width = (ch.available===false?0:pct) + '%';
    }
    card.querySelector('.output-range').textContent = ch.available===false ? 'Device unavailable - check Hardware.' : range;
    const current = card.querySelector('.output-current');
    current.classList.toggle('dashboard-card-warning',!!ch.has_current && ch.current_healthy === false);
    current.hidden = !ch.has_current;
    current.textContent = ch.has_current ? 'Current ' + currentReadingText(ch.current_amps, ch.current_healthy) : '';
  });
  if (added) {
    initializeDashboardCardEditing();
    if (_dashboardCustomOrder) activateDashboardCustomLayout(false);
  }
}
window.startTelemetryBoot = startTelemetryBoot;
function scheduleTelemetryBoot() {
  if (pageStartsTelemetryAfterSetup()) return;
  const delay = isDashboardPage() ? 0 : 400;
  const boot = () => setTimeout(startTelemetryBoot, delay);
  if (document.readyState === 'complete') boot();
  else window.addEventListener('load', boot, { once: true });
}
scheduleTelemetryBoot();

// Show the empty-sequence banner from the full dashboard snapshot. Fetching
// /api/hardware here raced /api/data for the ECU's single large-response
// buffer and produced harmless but user-visible 409 errors during navigation.
const _emptySeqBanner = document.getElementById('empty-seq-banner');
if (_emptySeqBanner) _emptySeqBanner.style.display = 'none';
window.OTSaveConfigPatch = function(patch, expectedEcu = '', expectedBoot) {
  return withGlobalTelemetryPaused(() => window.OTSavePatch('/api/config',patch,true,expectedEcu,expectedBoot));
};

// Fault presentation lives in the matched web bundle. Older human-readable
// device descriptions remain supported when only web files are updated.
function inputFaultContext(data) {
  const raw=String(data?.fault_description||'');
  const modern=/^(OIL_SWITCH|INPUT_FAULT|INPUT_UNAVAILABLE): ([\s\S]+)$/.exec(raw);
  if(modern)return {name:modern[2],oil:modern[1]==='OIL_SWITCH',unavailable:modern[1]==='INPUT_UNAVAILABLE'};
  const legacy=/^DI fault: channel (\d+) triggered$/.exec(raw);
  if(!legacy)return null;
  const channel=data?.di_channels?.[Number(legacy[1])-1];
  return {name:channel?.label||('Digital input '+legacy[1]),oil:['oil_zero_switch','low_oil_switch'].includes(channel?.role),pin:channel?.pin};
}
function faultSettingsDestination(data,context) {
  if(context?.oil)return {url:'/safety.html#protection-low_oil',label:'Open oil switch settings'};
  if(context)return {url:'/hardware.html#hardware-inputs-panel',label:'Check input hardware'};
  const raw=String(data?.fault_description || ''),code=raw.split(':',1)[0];
  const index=Number.isInteger(data?.oil_fault_loop)&&data.oil_fault_loop>=0&&data.oil_fault_loop<6?data.oil_fault_loop:null;
  if(code==='OIL_PRESSURE_LOW'||code==='OIL_FEEDBACK_LOST')return {
    url:index!==null?(code==='OIL_FEEDBACK_LOST'?'/controllers.html#oil-loop-controller-':'/safety.html#oil-loop-protection-')+index:code==='OIL_FEEDBACK_LOST'?'/controllers.html#oil-pressure-control':'/safety.html#oil-pressure-protection',
    label:code==='OIL_FEEDBACK_LOST'?'Open oil feedback settings':'Open oil pressure limit'};
  if(code==='STARTUP_ABORT'||code==='STARTUP_WAIT_FAULT')return {url:'/sequence.html#step-startup-'+encodeURIComponent(raw.slice(raw.indexOf(':')+1).split('\n',1)[0].trim()),label:'Open this startup step'};
  const tit=selectedEgtKey(data)==='tit';
  const fields={OVERSPEED:['rpm_limit','N1 speed limit'],N2_OVERSPEED:['n2_rpm_limit','N2 speed limit'],P1_HIGH:['sf_p1t','P1 limit'],P2_HIGH:['sf_p2t','P2 limit'],TORQUE_HIGH:['sf_tqt','torque limit'],
    OVERTEMP:tit?['sf_tit','TIT limit']:['tot_limit','TOT limit'],TIT_OVERTEMP:['sf_tit','TIT limit'],OIL_TEMP_HIGH:['sf_ot','oil temperature limit'],FUEL_PRESS_LOW:['sf_fp','fuel pressure limit'],BATT_LOW:['sf_bv','voltage limit'],
    UNDERSPEED:['min_rpm','minimum N1 speed'],FLAMEOUT:['sf_fo','flameout settings'],RELIGHT_FAILED:['rl_en','relight settings'],HOT_START:['sf_hs','start temperature limit'],SURGE:['sf_sg','surge settings'],
    STARTUP_OVERTEMP:['sf_st','startup temperature limit'],STARTUP_TEMP_DWELL:['sf_sd','startup temperature limit'],OIL_FLOW_LOW:['oil_ufd','oil flow settings']};
  const field=fields[code]||(raw.startsWith('Hot-start prevention')&&fields.HOT_START);
  if(field)return {url:(code==='RELIGHT_FAILED'?'/controllers.html#cf-':'/safety.html#cf-')+field[0],label:'Open '+field[1]};
  if(code==='LOW_OIL'||code==='OIL_ZERO')return {url:'/safety.html#protection-low_oil',label:'Open oil pressure limit'};
  if(code==='PCB_OUTPUT_STAGE_FAULT'||code==='PCB output stage')return {url:'/hardware.html#hardware-buses-editor',label:'Check PCB devices'};
  if(code==='OUTPUT_OVERCURRENT'||code==='I2C_OUTPUT_LOST'||raw.startsWith('I2C output '))return {url:'/hardware.html#hardware-outputs-panel',label:'Check output hardware'};
  if(code==='STARTUP_TEMP_SENSOR'||code==='MULTIPLE_SENSOR_FAILURE'||code==='STOP_INPUT_LOST'||raw.startsWith('STOP input device ')||data?.limited_start_allowed)
    return {url:'/hardware.html#hardware-inputs-panel',label:'Check input hardware'};
  if(code==='STARTUP_SEQUENCE_FAULT'||raw.startsWith('Startup sequence fault at '))return {url:'/sequence.html',label:'Review startup sequence'};
  if(code==='SHUTDOWN_SEQ_FAULT'||/^Cannot start: sequence (setup|requires)/.test(raw))return {url:'/sequence.html',label:'Open Sequence'};
  if(/^Cannot start: (Extra Cooldown|an actuator test)/.test(raw))return {url:'/tools.html',label:'Open Tools'};
  if(/^Cannot start: fitted PCB device/.test(raw))return {url:'/hardware.html#hardware-buses-editor',label:'Check PCB devices'};
  if(/^Cannot start: I2C output/.test(raw))return {url:'/hardware.html#hardware-outputs-panel',label:'Check output hardware'};
  if(/^Cannot start: .*(STOP switch|safety input|unhealthy or stale|Hardware page)/.test(raw)||code==='I2C_INTERLOCK_LOST')
    return {url:'/hardware.html#hardware-inputs-panel',label:'Check input hardware'};
  if(/^Cannot start: (the stored configuration|factory reset)/.test(raw))return {url:'/system.html#system-backup-restore',label:'Open Backup & restore'};
  if(data?.config_storage_fault||data?.profile_match===false)return {url:'/system.html#system-backup-restore',label:'Open Backup & restore'};
  return {url:'/log.html?view=events',label:'Open event log'};
}
// The sensor behind a fault and the test that proves the repair. Only parts
// fitted to this engine are offered.
function faultChecks(data) {
  const raw=String(data?.fault_description||''),[code,detail='']=raw.split('\n',1)[0].split(': '),egt=selectedEgtKey(data)==='tit'?'tit':'tot';
  const step={OilPrime:'LOW_OIL',OilPump:'LOW_OIL',FlameConfirm:'FLAMEOUT',Spool:'SPOOL',StarterSpin:'SPOOL',TempConfirm:'LIGHTOFF'}[detail.trim()];
  const [sensor,tool]={OVERSPEED:['n1'],UNDERSPEED:['n1'],SURGE:['n1'],SPOOL:['n1','starter'],N2_OVERSPEED:['n2'],P1_HIGH:['p1'],P2_HIGH:['p2'],TORQUE_HIGH:['torque'],
    OVERTEMP:[egt],HOT_START:[egt],STARTUP_OVERTEMP:[egt],STARTUP_TEMP_DWELL:[egt],STARTUP_TEMP_SENSOR:[egt],LIGHTOFF:[egt,'igniter'],TIT_OVERTEMP:['tit'],
    OIL_TEMP_HIGH:['oil_temp'],FUEL_PRESS_LOW:['fuel_press','fuel_sol'],BATT_LOW:['batt_voltage'],OIL_FLOW_LOW:['','oil_pump'],FLAMEOUT:['flame','igniter'],RELIGHT_FAILED:['flame','igniter'],
    LOW_OIL:['oil_press','oil_pump'],OIL_ZERO:['oil_press','oil_pump'],OIL_PRESSURE_LOW:['oil_press','oil_pump'],OIL_FEEDBACK_LOST:['oil_press']}[step||code]||[];
  const sensors={n1:['N1 sensor','input-n1_speed'],n2:['N2 sensor','input-n2_speed'],tot:['TOT sensor','input-tot'],tit:['TIT sensor','input-tit'],p1:['P1 sensor','p1-cal-row'],p2:['P2 sensor','p2-cal-row'],
    torque:['torque sensor','torque-cal-row'],oil_temp:['oil temperature sensor','oiltemp-cal-row'],fuel_press:['fuel pressure sensor','fuelpress-cal-row'],batt_voltage:['voltage reading','battvolt-cal-row'],
    flame:['flame sensor','flame-cal-row'],oil_press:['oil pressure sensor','oil-press-cal-row']};
  const tools={starter:['starter','START_TEST'],igniter:['igniter','IGN_TEST'],oil_pump:['oil pump','OIL_PRIME'],fuel_sol:['fuel supply','FUEL_PRIME']};
  const fitted=key=>key&&data?.['has_'+key]!==false;
  const s=fitted(sensor)&&sensors[sensor],t=fitted(tool)&&tools[tool];
  return {sensor:s&&{label:'Check '+s[0],url:(s[1].startsWith('input-')?'/hardware.html#':'/calibration.html#')+s[1]},
    tool:t&&{label:'Test '+t[0],url:'/tools.html#card-'+t[1]}};
}
function faultDescriptionText(data) {
  const input=inputFaultContext(data);
  if(input){const location=Number.isInteger(input.pin)&&input.pin>=0?' (GPIO '+input.pin+')':'';
    return input.name+location+(input.unavailable?': safety input became unavailable. Check its connection and Hardware assignment.':input.oil?': oil-pressure switch stayed ON for the configured confirmation time and requested fault shutdown. Check the oil supply and switch. Monitoring phases and confirmation time are in Safety → Oil pressure protection.':': switch requested fault shutdown. Check its wiring, polarity and assigned action in Hardware.');}

  const raw=String(data?.fault_description||'').replace(/^PCB output stage:/,'PCB_OUTPUT_STAGE_FAULT:');
  const match=/^([A-Z][A-Z0-9_]*)(?:: ([\s\S]*))?$/.exec(raw);
  if(!match)return raw;
  if(match[1]==='MULTIPLE_SENSOR_FAILURE')return `Reduced-power operation stopped: another required sensor failed while ${match[2]||'a sensor'} was overridden. Inspect both sensor circuits before restarting.`;
  if((match[1]==='STARTUP_ABORT'||match[1]==='STARTUP_WAIT_FAULT') && match[2]?.includes('\n'))
    return match[2].slice(match[2].indexOf('\n')+1);
  if(match[1]==='STARTUP_ABORT') {
    const block=match[2]||'UNKNOWN';
    const help={OilPrime:'Oil prime did not reach target pressure. Check oil level, pump wiring, duty and oil lines; use Oil Prime in Tools.',OilPump:'Oil prime did not reach target pressure. Check oil level, pump wiring, duty and oil lines; use Oil Prime in Tools.',FlameConfirm:'Flame was not detected in time. Check fuel supply, fuel shutoff, igniter and flame threshold; use Igniter Test in Tools.',Spool:'Spool RPM was not reached in time. Check starter, throttle calibration and fuel flow; review Sequence timeout.'};
    return `Startup aborted at sequence step: ${sequenceBlockLabel(block)}.\nWhat to do: ${help[block]||'Check the Event Log, sensors and actuators before retrying.'}`;
  }

  const messages={"PCB_OUTPUT_STAGE_FAULT":"PCB output stage stopped: inspect the reported driver/output fault and its wiring or load, then acknowledge the fault. Firmware clears and verifies recoverable driver faults with outputs off. Hard failures that stop the heartbeat, or hardware rail/heartbeat latch trips, require physical RESET (EN) or power-cycle.","STARTUP_OVERTEMP":"Startup overtemperature: the immediate starting temperature limit was reached. Inspect the fuel schedule, airflow and temperature settings before another start.","STARTUP_TEMP_DWELL":"Startup temperature stayed above its sustained limit for the allowed time. Check acceleration, airflow and fuel delivery before another start.","STARTUP_TEMP_SENSOR":"Startup temperature protection lost its selected sensor. Check wiring and sensor health before another start.","OVERSPEED":"Engine over-speed: RPM exceeded the safety limit.\nWhat to do: Wait for the engine to cool down fully. Check the N1 limit in Safety and verify throttle calibration before the next start.","N2_OVERSPEED":"N2 over-speed: power-turbine RPM exceeded its hard shutdown limit.\nWhat to do: Do not restart until the driven load, shaft, coupling, N2 pickup, governor or propeller control, and configured N2 limit have been inspected.","P1_HIGH":"P1 pressure remained above its hard shutdown limit.\nWhat to do: Inspect the pressure pickup and calibration, compressor system, fuel schedule, and configured P1 trip before restarting.","P2_HIGH":"P2 pressure remained above its hard shutdown limit.\nWhat to do: Inspect the pressure pickup and calibration, downstream restriction, fuel schedule, and configured P2 trip before restarting.","TORQUE_HIGH":"Shaft torque remained above its hard shutdown limit.\nWhat to do: Inspect the driven load, coupling and torque calibration, then verify the configured torque trip before restarting.","OVERTEMP":"Over-temperature: selected engine temperature source (TOT/TIT) exceeded the limit.\nWhat to do: Allow the engine to cool. Check your fuel flow, throttle calibration, and configured EGT limit. Inspect the turbine for damage if this was severe.","LOW_OIL":"Low oil pressure during operation.\nWhat to do: Do not restart until you have checked the oil level, oil pump, oil lines, and fittings for leaks. Verify oil pressure sensor calibration.","OIL_ZERO":"Oil pressure read near zero - possible pump failure or broken fitting.\nWhat to do: Inspect oil pump, lines, and fittings before any restart. Do not run the engine until oil supply is confirmed.","OIL_FLOW_LOW":"A monitored oil pump did not produce the configured minimum flow for the confirmation time.\nWhat to do: Check oil level, pump operation, filters, lines and flow-meter calibration before restarting.","FLAMEOUT":"Combustion-loss shutdown: the independent monitor confirmed loss for its configured time.\nWhat to do: Check fuel supply, fuel valve, and the selected flameout sensor/source. Inspect the cause before another start.","RELIGHT_FAILED":"Automatic relight failed: combustion did not recover within the configured relight window, or N1 fell below the safe firing speed.\nWhat to do: Check fuel delivery, the selected relight trigger and confirmation sensors, and the selected ignition device before restarting.","UNDERSPEED":"Under-speed: RPM dropped below the minimum running threshold.\nWhat to do: Check fuel supply and throttle settings. Verify the RPM sensor is reading correctly.","HOT_START":"Hot start aborted: exhaust temperature was still too high to start safely.\nWhat to do: Wait for the engine to cool further before attempting another start. Increase the cool-down time if this keeps happening.","TIT_OVERTEMP":"Turbine inlet temperature (TIT) exceeded the safety limit.\nWhat to do: Allow full cool-down. Check combustion system, fuel flow, and verify TIT limit is correct for your engine. Inspect turbine wheel for damage.","OIL_TEMP_HIGH":"Engine oil temperature too high.\nWhat to do: Allow the engine to cool down. Check oil cooler (if fitted), oil level, and flow rate. Reduce run duration until the cause is found.","FUEL_PRESS_LOW":"Fuel pressure dropped below the minimum threshold during operation.\nWhat to do: Check fuel tank level, fuel filter, pump, and lines. Inspect for leaks or blockages before attempting another run.","BATT_LOW":"Battery / bus voltage too low - risk of control system brownout.\nWhat to do: Charge or replace the battery. Check power wiring for resistance. Do not run the engine until the voltage is stable above the limit.","SURGE":"Compressor surge detected: N1 RPM is oscillating abnormally.\nWhat to do: The engine has been shut down to prevent compressor damage. Check throttle slew rate settings, compressor inlet for blockage, and reduce throttle advance rate to prevent recurrence.","OUTPUT_OVERCURRENT":"%s current remained above its configured shutdown limit.\nWhat to do: Check that output's load, driver, wiring and current-sensor calibration before restarting.","OIL_PRESSURE_LOW":"%s pressure remained below this oil loop's configured minimum.\nWhat to do: Check oil level, pump, lines, relief/accumulator arrangement and pressure-sensor calibration before clearing the fault.","OIL_FEEDBACK_LOST":"%s pressure feedback was lost for longer than this oil loop permits.\nWhat to do: Check the selected pressure sensor, wiring and calibration before clearing the fault."};
  const text=messages[match[1]];
  if(!text)return `Safety fault: ${raw}. Review the event log, wiring, calibration and limits before restarting.`;
  if(text.includes('%s'))return text.replace('%s',match[2]||(match[1]==='OUTPUT_OVERCURRENT'?'An output':'Oil system'));
  return text+(match[2]?'\n'+match[2]:'');
}
