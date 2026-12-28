function setBuzzerEnabled(val) {
  if (!cfg.buzzer) cfg.buzzer = {};
  cfg.buzzer.enabled = val;
  if (!val) cfg.buzzer.pin = -1;
  updateGroupEnabled('grp-buzzer', val);
  dirty(); refreshAllPins(); updateSaveButton();
}
function setSafety(key, val, cardId) {
  setNested('safety', key, val);
  setSafetyUI(key, val, cardId);
}
function setSafetyUI(key, val, cardId) {
  const map = {
    overspeed:'f-saf-overspeed', overtemp:'f-saf-overtemp', low_oil:'f-saf-lowoil',
    n2_overspeed:'f-saf-n2overspeed',
    oil_zero:'f-saf-oilzero', flameout:'f-saf-flameout',
    hot_start:'f-saf-hotstart', oil_temp_high:'f-saf-oiltemphi',
    fuel_press_low:'f-saf-fuelpresslo', batt_low:'f-saf-battlo', surge:'f-saf-surge',
  };
  chk(map[key], val);
  const card = document.getElementById(cardId);
  if (card) card.classList.toggle('disabled-safety', !val);
}

function updateSafetyPrerequisites(markDirty) {
  const requirements = {
    overspeed: ['n1_rpm', 'sc-overspeed', 'N1 RPM sensor required'],
    n2_overspeed: ['n2_rpm', 'sc-n2overspeed', 'N2 RPM sensor required'],
    overtemp: ['egt_source', 'sc-overtemp', 'TOT or TIT sensor required'],
    low_oil: ['oil_safety_low', 'sc-lowoil', 'Oil pressure sensor or low-oil switch required'],
    oil_zero: ['oil_safety_zero', 'sc-oilzero', 'Oil pressure sensor or zero-oil switch required'],
    flameout: ['combustion_source', 'sc-flameout', 'Flameout safety requires a flame sensor, N1 RPM, TOT, or TIT sensor'],
    hot_start: ['egt_source', 'sc-hotstart', 'TOT or TIT sensor required'],
    oil_temp_high: ['oil_temp', 'sc-oiltemphi', 'Oil temperature sensor required'],
    fuel_press_low: ['fuel_press', 'sc-fuelpresslo', 'Fuel pressure sensor required'],
    batt_low: ['batt_voltage', 'sc-battlo', 'Battery voltage sensor required'],
    surge: ['n1_rpm', 'sc-surge', 'N1 RPM sensor required'],
  };
  const inputs = {
    overspeed:'f-saf-overspeed', overtemp:'f-saf-overtemp', low_oil:'f-saf-lowoil',
    n2_overspeed:'f-saf-n2overspeed',
    oil_zero:'f-saf-oilzero', flameout:'f-saf-flameout',
    hot_start:'f-saf-hotstart',
    oil_temp_high:'f-saf-oiltemphi', fuel_press_low:'f-saf-fuelpresslo',
    batt_low:'f-saf-battlo', surge:'f-saf-surge',
  };
  const availableBySensor = sensor => {
    if (sensor === 'combustion_source') {
      return registryHasPurpose('input','flame') || registryHasPurpose('input','n1_speed') ||
        registryHasPurpose('input','tot') || registryHasPurpose('input','tit');
    }
    if (sensor === 'egt_source') {
      return registryHasPurpose('input','tot') || registryHasPurpose('input','tit');
    }
    if (sensor === 'n1_rpm') {
      return registryHasPurpose('input','n1_speed');
    }
    if (sensor === 'n2_rpm') return registryHasPurpose('input','n2_speed');
    if (sensor === 'oil_press') {
      return registryHasPurpose('input','oil_pressure');
    }
    if (sensor === 'oil_safety_low') {
      return availableBySensor('oil_press') || hardwareHasDiRole('low_oil_switch') || registryHasPurpose('input','low_oil_switch') || hardwareHasDiRole('oil_zero_switch') || registryHasPurpose('input','oil_zero_switch');
    }
    if (sensor === 'oil_safety_zero') {
      return availableBySensor('oil_press') || hardwareHasDiRole('oil_zero_switch') || registryHasPurpose('input','oil_zero_switch');
    }
    if (sensor === 'tit') return registryHasPurpose('input','tit');
    if (sensor === 'oil_temp') return registryHasPurpose('input','oil_temperature');
    if (sensor === 'fuel_press') return registryHasPurpose('input','fuel_pressure');
    if (sensor === 'batt_voltage') return registryHasPurpose('input','battery_voltage');
    return false;
  };
  for (const [key, [sensor, cardId, reason]] of Object.entries(requirements)) {
    const available = availableBySensor(sensor);
    const input = document.getElementById(inputs[key]);
    const card = document.getElementById(cardId);
    if (input) input.disabled = !available;
    if (card) card.title = available ? '' : reason;
    if (!available && cfg.safety?.[key]) {
      cfg.safety[key] = false;
      setSafetyUI(key, false, cardId);
      if (markDirty) dirty();
    }
  }
}

async function setController(key, val) {
  if (!val && cfg.controllers?.[key]) {
    const label = controllerLabel(key);
    if (!await OTDialog.confirm(`Disable ${label}?\n\nIts tuning values stay saved, but the controller will no longer act until enabled again.`, {
      title: 'Disable controller?', confirmText: 'Disable', danger: true
    })) {
      renderHardwareWorkflowSummaries();
      return;
    }
  }
  setNested('controllers', key, val);
  if (key === 'oil_loop' && val && typeof ensureOilLoops === 'function') ensureOilLoops();
  updateHardwarePrerequisites(true);
}

function updateHardwarePrerequisites(markDirty) {
  const sensors = cfg.sensors || {};
  const acts = cfg.actuators || {};
  if (!cfg.controllers) cfg.controllers = {};

  const controllerNeeds = {
    oil_loop: {id: 'f-ctrl-oil', ...controllerAvailability('oil_loop')},
    dynamic_idle: {id: 'f-ctrl-idle', ...controllerAvailability('dynamic_idle')},
    governor: {id: 'f-ctrl-gov', ...controllerAvailability('governor')}
  };
  for (const [key, requirement] of Object.entries(controllerNeeds)) {
    const input = document.getElementById(requirement.id);
    if (input) {
      input.disabled = !requirement.ok;
      input.title = requirement.ok ? '' : requirement.reason;
      const card = input.closest('.hw-item-card');
      if (card) {
        card.style.opacity = requirement.ok ? '' : '.5';
        card.title = requirement.ok ? '' : requirement.reason;
      }
    }
    if (!requirement.ok && cfg.controllers[key]) {
      cfg.controllers[key] = false;
      if (input) input.checked = false;
      if (markDirty) dirty();
    }
  }

  const currentOwners = [
    ['oil_pump', 'en-oilpumpcurrent', 'grp-oilpumpcurrent'],
    ['glow_plug', 'en-glowcurrent', 'grp-glowcurrent']
  ];
  for (const [key, inputId, groupId] of currentOwners) {
    const parentFitted = !!acts[key]?.enabled;
    const input = document.getElementById(inputId);
    if (input) {
      input.disabled = !parentFitted;
      input.title = parentFitted ? '' : 'Requires its parent actuator to be fitted.';
    }
    if (!parentFitted && acts[key]?.has_current) {
      acts[key].has_current = false;
      if (input) input.checked = false;
      setOptionalGroupVisible(groupId, false);
      if (markDirty) dirty();
    }
  }
}

// Write an oil-pump inline current sensor field into actuators.oil_pump
// field: 'pin' | 'mv_a' | 'zero_v' | 'max_a'
async function setActCurrentSensor(actKey, field, val) {
  if (field === 'pin' && !await acceptPinChange(val)) { refreshAllPins(); renderRegistryInventory(); return; }
  if (!cfg.actuators) cfg.actuators = {};
  if (!cfg.actuators[actKey]) cfg.actuators[actKey] = {};
  const keyMap = { pin: 'current_pin', mv_a: 'current_mv_a',
                   zero_v: 'current_zero_v', max_a: 'current_max_a',
                   ready_a: 'current_ready_a' };
  const key = keyMap[field] || field;
  cfg.actuators[actKey][key] = val;
  const row = (registryRoot().outputs || []).find(c => registryCoreActuatorKey(c) === actKey);
  if (row && ['current_pin','current_mv_a','current_zero_v','current_ready_a','current_max_a','current_trip_delay_ms'].includes(key)) row[key] = val;
  if (field === 'pin') { refreshAllPins(); renderRegistryInventory(); }
  dirty();
}
