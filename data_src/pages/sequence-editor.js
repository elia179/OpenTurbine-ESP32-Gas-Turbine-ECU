// Shared HTML-escape for every card/params/selector renderer in this page.
// (Was previously a local inside buildCard, which left buildParamsHtml's
// uses unresolved — a ReferenceError that blanked the whole sequence list.)
function esc(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function setOutputAction(tab, idx) {
  ensureActionSlots(tab);
  return hwCfg[actionKey(tab, 'enter')]?.[idx]?.[0] || null;
}

function sequenceDigitalInputLabel(index) {
  return String(hwCfg.di_channels?.[index]?.label || '').trim() || `DI-${Number(index)+1}`;
}
function sequenceSensorLabel(key, fallback) {
  return getEnabledSensors().find(s=>s.key===key)?.label || fallback || key;
}
function sequenceTemperatureLabel() {
  const source=Number(cfg?.safety?.egt_source || 0);
  return sequenceSensorLabel(source===2 ? 'tit' : source===1 || registryInputPurpose('tot') ? 'tot' : 'tit','EGT');
}
function sequenceParamLabel(param) {
  const key=param.key;
  let sensor = key.startsWith('final_check_p1') ? 'p1' : key.startsWith('final_check_p2') ? 'p2'
    : key.startsWith('final_check_n1') ? 'n1_rpm' : key.startsWith('final_check_n2') ? 'n2_rpm'
    : key.startsWith('final_check_flame') ? 'flame' : key.startsWith('final_check_oil') ? 'oil_press' : '';
  const name=key.startsWith('final_check_egt') ? sequenceTemperatureLabel() : sensor ? sequenceSensorLabel(sensor) : '';
  return name ? `${name} — ${param.label}` : param.label;
}

function sequenceBlockLabel(bname, tab, idx) {
  if (bname !== 'SetOutput') return (BLOCKS[bname] || customBlocks[bname])?.label ?? bname;
  const meta = sideActionMeta(setOutputAction(tab, idx));
  return meta ? `Set ${meta.label}` : 'Set Output';
}

function variableName(id) {
  return id && hwCfg.variables?.find(v=>v.id===id)?.name;
}
function attachVariable(el,obj,key,label,refresh,min,max) {
  if(!el)return;
  if(el.parentElement.classList.contains('var-number'))el.parentElement.replaceWith(el);
  if(!hwCfg.variables?.length&&!obj[key])return;
  const holder=document.createElement('span');
  holder.innerHTML=variableNumber('<input>',label,obj[key],'',min??(el.min===''?-1e6:+el.min),max??(el.max===''?1e6:+el.max));
  const wrap=holder.firstChild;
  el.replaceWith(wrap);
  wrap.firstChild.replaceWith(el);
  wrap.lastChild.onchange=function(){
    if(this.value)obj[key]=this.value;else delete obj[key];
    wrap.classList.toggle('linked',!!this.value);
    refresh();
    if(wrap.isConnected)window.OTVariableLinks?.(wrap.parentElement,hwCfg.variables,true);
  };
}
// Stable per-block file positions, independent of which fields are visible.
const stepSources={
  OilPrime:'startup_oil_demand startup_oil_pct oil_arm_timeout_ms',
  StarterSpin:'starter_demand ramp_pct_per_s pre_ign_rpm starter_timeout_ms pulsed_assist_pwm_pct pulsed_assist_until_rpm pulsed_assist_on_ms pulsed_assist_off_ms',
  TempConfirm:'temp_confirm_target temp_confirm_timeout',FlameConfirm:'flame_timeout_ms',
  Spool:'rpm_target rpm_timeout_ms',ModifiedIdle:'modified_idle_multiplier',
  RPMDrop:'rpm_drop_threshold rpm_drop_timeout_ms',
  CooldownSpin:'cooldown_starter_pct cooldown_oil_pct cooldown_oil_pressure_bar tot_cooldown_target cooldown_timeout_ms',
  WaitTOTCool:'wait_tot_target wait_tot_timeout',GovernorHold:'gov_hold_timeout_ms gov_hold_band_rpm',
  OilPumpOn:'oil_pump_on_pct',ThrottleSet:'throttle_set_pct',FuelPump2Set:'fp2_demand_pct',
  FuelPumpRamp:'fp2_start_pct fp2_end_pct fp2_ramp_ms',FuelPulse:'fuel_pulse_ms fuel_off_ms'
};
function linkStepFields(card,tab,i,name){
  if(!hwCfg.variables?.length)return;
  const bind=(el,obj,key,label)=>attachVariable(el,obj,key,label,()=>renderFast(tab));
  const num=sel=>card.querySelector(sel);
  const wait=hwCfg[waitInputSeqKey(tab)][i];
  stepSources[name]?.split(' ').forEach((key,k)=>{
    const el=num('input[id$="-'+key+'"]'),p=BLOCKS[name]?.params?.find(p=>p.key===key);
    if(!el||!p)return;
    const refs=wait.param_variables||[];
    attachVariable(el,refs,k,p.label,()=>{
      wait.param_variables=Array.from(refs,id=>id||'');
      while(wait.param_variables.length&&!wait.param_variables.at(-1))wait.param_variables.pop();
      if(!wait.param_variables.length)delete wait.param_variables;
      renderFast(tab);
    },p.min,p.max);
  });
  if(name==='TimedDelay')bind(num('input[id$="-timed_delay_ms"]'),wait,'time_variable','Delay (s)');
  if(['WaitForInput','WaitForInputOff'].includes(name))bind(num('input[onchange*="timeout_ms"]'),wait,'time_variable','Maximum wait (ms)');
  for(const phase of ['enter','exit']){
    const rows=hwCfg[actionKey(tab,phase)][i]||[];
    rows.forEach((row,n)=>{
      const main=name==='SetOutput'&&phase==='enter'&&!n;
      const el=main?num('input[oninput*="updateSetOutput"][min]:not([step="0.1"])'):num(`input[oninput*=",'${phase}',${n},null,"]`);
      bind(el,row,'value_variable','Output value');
      if(main)bind(num('input[step="0.1"][oninput*="updateSetOutput"]'),row,'ramp_variable','Speed change time (s)');
    });
  }
}
function sequenceOutputSummary(tab, idx) {
  const action = setOutputAction(tab, idx);
  const meta = sideActionMeta(action);
  if (!meta) return '';
  const value = actionDisplayValue(action, action.value);
  const command = variableName(action.value_variable)||(meta.variable ? String(value) : meta.mode === 'pct' ? value+'%' : value ? 'ON' : 'OFF');
  if(action.ramp_variable)return command+' in '+variableName(action.ramp_variable)+' s';
  const ramp = meta.key === 'starter' && action.transition_ms > 0;
  return ramp ? command+' in '+seqRound(action.transition_ms/1000)+' s' : command;
}

function startupWaitChoice(name,tab,idx) {
  if(tab!=='startup'||!['WaitForInput','WaitForInputOff','FlameConfirm','TempConfirm'].includes(name)) return null;
  ensureWaitInputSlots(tab);
  const optional=name.startsWith('WaitForInput');
  const action=hwCfg.startup_wait_inputs[idx]?.timeout_action;
  return {optional, action:action==='fault'||(optional&&action==='continue')?action:'abort'};
}

function buildCard(bname, idx, tab) {
  const def = BLOCKS[bname] || customBlocks[bname];
  const card = document.createElement('div');
  const setOutputMissing = bname === 'SetOutput' && !sideActionMeta(setOutputAction(tab, idx));
  const hardwareMissing = !def || setOutputMissing || !!(def.visibleIf && !def.visibleIf(hwCfg));
  card.className = `block-card${hardwareMissing ? ' block-hardware-missing' : ''}`;
  card.dataset.block = bname;
  card.dataset.idx   = idx;
  card.dataset.tab   = tab;
  markSequenceCard(card);

  // Build condition text for WHILE blocks
  const hw = flattenHw();
  const inputWait = bname === 'WaitForInput' || bname === 'WaitForInputOff'
    ? (ensureWaitInputSlots(tab), hwCfg[waitInputSeqKey(tab)][idx]) : null;
  const linked=hwCfg[waitInputSeqKey(tab)]?.[idx]?.param_variables?.map(variableName).filter(Boolean);
  const condText = linked?.length?linked.join(' · '):bname === 'SetOutput' ? sequenceOutputSummary(tab, idx) : bname === 'TimedDelay'
    ? `Wait ${variableName(hwCfg[waitInputSeqKey(tab)]?.[idx]?.time_variable)||seqRound(timedDelayValue(tab, idx) / 1000)} s`
    : inputWait ? `Until ${sequenceDigitalInputLabel(Number(inputWait.channel))} ${bname === 'WaitForInputOff' ? 'inactive' : inputWait.active ? 'active' : 'inactive'}`
    : (def ? (def.condition ? def.condition(hw) : null) : null);

  // Timeout badge
  const timeoutAction = startupWaitChoice(bname,tab,idx)?.action || def?.timeout_action;
  let toPill = '';
  if (timeoutAction === 'fault')    toPill = `<span class="timeout-pill fault" title="If the maximum wait expires, the sequencer reports a fault.">Timeout: fault</span>`;
  else if (timeoutAction === 'abort')   toPill = `<span class="timeout-pill abort" title="If the maximum wait expires, this sequence aborts.">Timeout: abort</span>`;
  else if (timeoutAction === 'continue')toPill = `<span class="timeout-pill cont" title="If the maximum wait expires, continue to the next block.">Timeout: continue</span>`;
  // A timed hold completing normally (for example AB stabilization) is not a timeout failure.
  if (bname === 'OilPrime' && !sensorEnabled('oil_press')) toPill = '';
  if (bname === 'WaitTOTCool') toPill = tab === 'startup'
    ? `<span class="timeout-pill abort" title="A hot or unhealthy temperature reading aborts startup after the maximum wait.">Timeout: abort</span>`
    : `<span class="timeout-pill cont" title="Shutdown continues after the maximum wait, even without a cool reading.">Timeout: continue</span>`;

  const kindLabel = {while:'Wait', wait:'Delay', action:'Action', check:'Check'}[def?.type] || def?.type;
  const badgeClass = def?.type === 'wait' ? 'badge-delay' : def?.badgeClass;
  const badge = def ? `<span class="block-badge ${esc(badgeClass)}">${esc(kindLabel)}</span>` : '';
  const condHtml = condText ? `<span class="block-cond">${esc(condText)}</span>` : '';
  card.innerHTML = `
  <div class="block-header" title="${esc(def?.desc || 'Sequence block')}" onclick="toggleParams(this)">
    <button type="button" class="blk-btn drag-handle" onclick="event.stopPropagation()" title="Drag to reorder; arrow keys also work" aria-label="Drag to reorder block; use up and down arrow keys"><span class="drag-grip" aria-hidden="true"></span></button>
    <span class="step-index">${String(idx+1).padStart(2,'0')}</span>
    ${badge}
    <button type="button" class="block-name" aria-expanded="false">${esc(sequenceBlockLabel(bname, tab, idx))}</button>
    ${condHtml}
    ${toPill}
    ${bname === 'SetOutput' ? '<span class="timeout-pill abort" data-starter-ramp-warning hidden>Starter ramp overlap</span>' : ''}
    ${hardwareMissing ? `<span class="block-hardware-pill">${def ? 'Missing hardware' : 'Unknown block'}</span>` : ''}
  </div>
  ${buildParamsHtml(bname, idx, tab)}
  <div class="block-actions">
      ${customBlocks[bname] ? `<button class="blk-btn" onclick="editCustomBlock('${bname}','${tab}')">Edit</button>` : ''}
      <button type="button" class="blk-btn bip-btn" aria-label="Explain ${esc(sequenceBlockLabel(bname, tab, idx))}" aria-expanded="false" title="Explain this block" onclick="showBlockInfo('${bname}',this)">Info</button>
      <button class="blk-btn del" title="Remove this sequence block" aria-label="Remove this sequence block" onclick="removeBlock('${tab}',${idx})">Remove</button>
  </div>
  <div class="block-info-panel" hidden></div>`;
  const addActions = card.querySelector('.side-actions-compact');
  if (addActions) {
    card.querySelector('.block-actions').prepend(...addActions.children);
    addActions.remove();
  }

  const ref=window.OTControllerTiming?.parse(bname);
  const controller=ref?(cfg.rules||[]).find(r=>Number(r.controller_id)===ref.id):null;
  if(controller&&(controller.enabled===false||!window.OTControllerTiming.selected(controller,ref))){
    card.style.opacity='.55';
    const note=document.createElement('p');note.textContent=controller.enabled===false?'Controller disabled — this block is inactive.':'Controller timing changed — this block is inactive and can be removed.';card.append(note);
  }
  wireBlockDragHandle(card, tab, idx);

  return card;
}

function wireBlockDragHandle(card, tab, originalIdx) {
  const handle = card.querySelector('.drag-handle');
  if (!handle) return;
  handle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    moveBlock(tab, originalIdx, event.key === 'ArrowUp' ? -1 : 1);
  });
  handle.addEventListener('pointerdown', event => {
    if (event.button !== undefined && event.button !== 0) return;
    const list = card.parentElement;
    if (!list) return;
    event.preventDefault();
    event.stopPropagation();
    card.classList.add('block-dragging');

    const move = pointerEvent => {
      pointerEvent.preventDefault();
      const target = document.elementFromPoint(pointerEvent.clientX, pointerEvent.clientY)?.closest('.block-card');
      if (!target || target === card || target.parentElement !== list) return;
      const bounds = target.getBoundingClientRect();
      list.insertBefore(card, pointerEvent.clientY < bounds.top + bounds.height / 2 ? target : target.nextSibling);
    };
    const finish = pointerEvent => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', finish);
      document.removeEventListener('pointercancel', finish);
      card.classList.remove('block-dragging');
      if(pointerEvent.type==='pointercancel'){renderWithLiveIdle(tab);return;}
      const newIdx = Array.from(list.children).filter(node => node.classList?.contains('block-card')).indexOf(card);
      if (newIdx >= 0 && newIdx !== originalIdx) moveBlockTo(tab, originalIdx, newIdx);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', finish);
    document.addEventListener('pointercancel', finish);
  });
}

function buildSideActionsHtml(tab, idx) {
  ensureActionSlots(tab);
  const acts = getEnabledActuators();
  const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const addButton = (phase, label, enabled = true) =>
    `<button class="blk-btn" type="button" onclick="addSideAction('${tab}',${idx},'${phase}')" ${enabled ? '' : 'disabled'}>${label}</button>`;
  const primaryActions = hwCfg[seqKey(tab)]?.[idx] === 'SetOutput' ? 1 : 0;
  const compact = (hwCfg[actionKey(tab, 'enter')]?.[idx]?.length || 0) <= primaryActions &&
    !hwCfg[actionKey(tab, 'exit')]?.[idx]?.length;
  if (compact) {
    return `<div class="side-actions-compact">
      ${addButton('enter', '+ Start action')}
      ${addButton('exit', '+ End action')}
    </div>`;
  }
  const phaseHtml = (phase, title) => {
    const key = actionKey(tab, phase);
    const allRows = hwCfg[key]?.[idx] || [];
    const offset = phase === 'enter' ? primaryActions : 0;
    const rows = allRows.map((a, ai) => ({a, ai})).filter(row => row.ai >= offset && actionAllowed(row.a));
    const rowHtml = rows.map(row => {
      const a = row.a;
      const ai = row.ai;
      const selectedMeta = sideActionMeta(a);
      const missingTarget = !selectedMeta ? String(a.target || ACT_KEY_BY_ENUM[Number(a.act)] || 'unknown') : '';
      const missingOption = missingTarget ? `<option value="${esc(missingTarget)}" selected disabled>Missing output: ${esc(missingTarget)}</option>` : '';
      const opts = missingOption + acts.map(meta => `<option value="${esc(meta.target)}" ${selectedMeta && String(meta.target)===String(selectedMeta.target)?'selected':''}>${esc(meta.label)}</option>`).join('');
      const val = actionDisplayValue(a, a.value);
      const valCtrl = !selectedMeta
        ? `<input class="param-input" type="text" value="Unavailable until an output is selected" disabled>`
        : selectedMeta.mode === 'pct'
        ? `<div style="display:flex;align-items:center;gap:.35rem"><input class="param-input" style="flex:1" type="number" min="${selectedMeta.variable?.minimum??0}" max="${selectedMeta.variable?.maximum??100}" step="${selectedMeta.variable?'any':1}" value="${val}" aria-label="${selectedMeta.variable?'Variable value':'Output demand from 0 to 100 percent'}" oninput="updateSideAction('${tab}',${idx},'${phase}',${ai},null,this.value)"><span class="param-label" >${esc(selectedMeta.variable ? '' : '%')}</span></div>`
        : `<select class="param-input" onchange="updateSideAction('${tab}',${idx},'${phase}',${ai},null,this.value)">
             <option value="1" ${val ? 'selected' : ''}>ON</option>
             <option value="0" ${!val ? 'selected' : ''}>OFF</option>
           </select>`;
      return `<div class="param-field">
        <span class="param-label">Also set</span>
        <select class="param-input" onchange="updateSideAction('${tab}',${idx},'${phase}',${ai},this.value,null)">${opts}</select>
        <span class="param-label">${selectedMeta?.variable ? 'Value' : selectedMeta?.mode === 'pct' ? 'Demand (0–100%)' : 'State'}</span>
        ${valCtrl}
        <button class="blk-btn del" type="button" onclick="removeSideAction('${tab}',${idx},'${phase}',${ai})">Remove</button>
      </div>`;
    }).join('');
    const canAdd = allRows.length < 4;
    return `<div style="margin-top:.55rem">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:.6rem;margin-bottom:.25rem">
        <span class="param-label">${title}</span>
        ${addButton(phase, '+ Action', canAdd)}
      </div>
      ${rowHtml}
    </div>`;
  };
  return `<div class="side-actions">
    ${phaseHtml('enter', 'At block start')}
    ${phaseHtml('exit', 'After block completes')}
  </div>`;
}

function addSideAction(tab, idx, phase) {
  ensureActionSlots(tab);
  const acts = getEnabledActuators();
  if (!acts.length) return;
  const key = actionKey(tab, phase);
  const rows = hwCfg[key][idx];
  if (rows.length >= 4) return;
  const first = acts[0];
  rows.push({ act: first.actuator, target:first.target, value: first.variable ? actionStoredValue({target:first.target},first.variable.initial) : first.mode === 'pct' ? 0.5 : 1 });
  renderFast(tab);
}

function removeSideAction(tab, idx, phase, actionIdx) {
  ensureActionSlots(tab);
  const key = actionKey(tab, phase);
  hwCfg[key]?.[idx]?.splice(actionIdx, 1);
  renderFast(tab);
}

function updateSideAction(tab, idx, phase, actionIdx, newAct, newValue) {
  ensureActionSlots(tab);
  const key = actionKey(tab, phase);
  const row = hwCfg[key]?.[idx]?.[actionIdx];
  if (!row) return;
  let needsRender = false;
  if (newAct !== null && newAct !== undefined) {
    const previousMeta = sideActionMeta(row);
    const previousDisplay = actionDisplayValue(row, row.value);
    const meta = getEnabledActuators().find(a => String(a.target || '') === String(newAct || ''));
    if (!meta) return;
    delete row.value_variable; delete row.ramp_variable;
    row.act = meta.actuator;
    row.target = meta.target;
    // A Boolean ON and a proportional 1%/100% command are not interchangeable.
    // Preserve only transitions with the same electrical semantics; otherwise
    // reset to the de-energized value and require a deliberate new command.
    row.value = meta.variable ? actionStoredValue(row, meta.variable.initial) : !previousMeta?.variable && previousMeta?.mode === meta.mode ? actionStoredValue(row, previousDisplay) : 0;
    needsRender = true;
  }
  if (newValue !== null && newValue !== undefined) {
    row.value = actionStoredValue(row, newValue);
  }
  if (needsRender) renderFast(tab);
  else {
    markSequenceDirty('Sequence edited — save to apply');
    refreshStarterRampPreviews(tab);
  }
}

// Flatten relevant hw/config values for condition labels
function flattenHw() {
  const su = cfg?.sequence?.startup ?? {};
  const sd = cfg?.sequence?.shutdown ?? {};
  const en = cfg?.engine ?? {};
  const ms = cfg?.misc ?? {};
  return {
    oil_arm_min_bar:      paramVals['OilPrime.oil_arm_min_bar'] ?? 1.5,
    pre_ign_rpm:          su.pre_ign_rpm ?? 5000,
    flame_required_count: su.flame_required_count ?? 3,
    post_ign_dwell_ms:    ms.post_ign_dwell_ms ?? su.post_ign_dwell_ms ?? 1000,
    timed_delay_ms:       paramVals['TimedDelay.timed_delay_ms'] ?? 1000,
    temp_confirm_target:  paramVals['TempConfirm.temp_confirm_target'] ?? 200,
    rpm_target:           su.rpm_target ?? 32000,
    safety_hold_ms:       su.safety_hold_ms ?? 1000,
    rpm_drop_threshold:   sd.rpm_drop_threshold ?? 5000,
    tot_cooldown_target:  en.tot_cooldown_target ?? 150,
    rpm_zero_threshold:   sd.rpm_zero_threshold ?? 100,
    final_stop_speed_source: sd.final_stop_speed_source ?? 0,
    wait_for_input_ch:    su.wait_for_input_ch ?? 0,
    wait_for_input_state: su.wait_for_input_state !== false,
    fuel_pulse_ms:        paramVals['FuelPulse.fuel_pulse_ms']   ?? 200,
    wait_tot_target:      paramVals['WaitTOTCool.wait_tot_target'] ?? 150,
    throttle_set_pct:     paramVals['ThrottleSet.throttle_set_pct'] ?? 10,
    gov_hold_band_rpm:    paramVals['GovernorHold.gov_hold_band_rpm'] ?? 500,
  };
}

function _buildHwWarningHtml(def) {
  if (!def?.hwWarnings?.length) return '';
  return (def.hwWarnings)
    .filter(w => !w.check(hwCfg))
    .map(w => {
      const isError = w.level === 'error';
      const bg  = isError ? 'rgba(220,50,50,.1)'  : 'rgba(255,180,0,.08)';
      const bdr = isError ? 'rgba(220,50,50,.55)' : 'rgba(255,180,0,.45)';
      const col = isError ? '#f06060'             : '#ffc840';
      return `<div style="font-size:.8rem;color:${col};background:${bg};border:1px solid ${bdr};border-radius:5px;padding:.35rem .65rem;margin-bottom:.4rem;line-height:1.5">${w.msg}</div>`;
    })
    .join('');
}

function isIgnitionBlock(bname) {
  return ['IgniterOn','IgniterOff','ABIgnOn','ABIgnOff'].includes(bname);
}

const BLOCK_OUTPUT_PURPOSES = {
  IgniterOn:['igniter','ab_igniter','glow_plug'], IgniterOff:['igniter','ab_igniter','glow_plug'],
  ABIgnOn:['igniter','ab_igniter','glow_plug'], ABIgnOff:['igniter','ab_igniter','glow_plug'],
  FuelOpen:['fuel_shutoff'], FuelSolClose:['fuel_shutoff'], FuelPulse:['fuel_shutoff'],
  StarterEnOn:['starter_enable'], StarterEnOff:['starter_enable'], StarterOff:['starter'],
  OilPumpOn:['oil_pump'], OilPumpOff:['oil_pump'],
  CoolFanOn:['cooling_fan'], CoolFanOff:['cooling_fan'],
  AirstarterOn:['air_starter'], AirstarterOff:['air_starter'],
  ABPumpOn:['ab_pump'], ABPumpOff:['ab_pump'],
  OilScavengeOn:['scavenge_pump'], OilScavengeOff:['scavenge_pump'],
  DrainValveOpen:['drain_valve'], DrainValveClose:['drain_valve'],
  BleedOpen:['bleed_valve'], BleedClose:['bleed_valve'],
  FuelPumpRamp:['fuel_pump'], FuelPump2Set:['fuel_pump'], FuelPump2On:['fuel_pump'], FuelPump2Off:['fuel_pump'],
  ABSolOpen:['ab_valve'], ABSolClose:['ab_valve'], ThrottleSet:['main_fuel'],
};

const PROPORTIONAL_OUTPUT_BLOCKS = new Set(['FuelPumpRamp','FuelPump2Set','ThrottleSet']);

function compatibleBlockOutputs(bname) {
  const purposes = BLOCK_OUTPUT_PURPOSES[bname];
  if (!purposes) return [];
  return (hwCfg.channel_registry?.outputs || []).filter(channel =>
    registryChannelInstalled(channel) && !String(channel.mirror_of || '') &&
    (!isIgnitionBlock(bname) || purposes.includes(String(channel.purpose || ''))) &&
    (!PROPORTIONAL_OUTPUT_BLOCKS.has(bname) || [5,6].includes(Number(channel.driver))) &&
    (bname !== 'ThrottleSet' || String(channel.purpose || '') === 'main_fuel'));
}

function suggestedBlockOutputs(bname) {
  const purposes = BLOCK_OUTPUT_PURPOSES[bname] || [];
  return compatibleBlockOutputs(bname).filter(channel =>
    purposes.includes(String(channel.purpose || '')));
}

function preferredLegacyTarget(bname, tab, idx, outputs) {
  // Old files had only a device category. It is safe to migrate that category
  // automatically only when it resolves to one physical device. With several
  // candidates, leave the reference visibly unresolved for the user to choose.
  if (isIgnitionBlock(bname)) {
    const legacy = Number(hwCfg[ignitionTargetSeqKey(tab)]?.[idx] ?? 0);
    const purpose = legacy === 1 ? 'ab_igniter' : legacy === 2 ? 'glow_plug' : 'igniter';
    const category = outputs.filter(output => String(output.purpose || '') === purpose);
    if (category.length === 1) return String(category[0].id || '');
    const suggested = suggestedBlockOutputs(bname);
    return suggested.length === 1 ? String(suggested[0].id || '') : '';
  }
  const suggested = suggestedBlockOutputs(bname);
  return suggested.length === 1 ? String(suggested[0].id || '') : '';
}

function migrateLegacyDeviceTargets() {
  ['startup','shutdown','afterburner','ab-shut'].forEach(tab => {
    ensureDeviceTargetSlots(tab);
    (hwCfg[seqKey(tab)] || []).forEach((bname, idx) => {
      if (!BLOCK_OUTPUT_PURPOSES[bname] || hwCfg[deviceTargetSeqKey(tab)][idx]) return;
      hwCfg[deviceTargetSeqKey(tab)][idx] = preferredLegacyTarget(
        bname, tab, idx, compatibleBlockOutputs(bname));
    });
  });
}

function deviceTargetInfo(targetId) {
  const output = (hwCfg.channel_registry?.outputs || []).find(row => String(row?.id || '') === String(targetId || ''));
  if (!output) return targetId ? 'Referenced device is missing. Restore it or choose another output.' : 'Choose the physical output this step commands.';
  const driver = Number(output.driver);
  const signal = [4,11].includes(driver) ? 'on/off output' : driver === 5 ? 'PWM output' : driver === 6 ? 'servo / ESC output' : 'configured output';
  return `${registryLabel(output, output.id)} · ${signal}`;
}

function wetGlowTimingWarning(bname, idx, tab, targetId) {
  if (bname !== 'IgniterOn') return '';
  const glow = hwCfg.actuators?.glow_plug || {};
  const output = (hwCfg.channel_registry?.outputs || []).find(row => String(row?.id || '') === String(targetId || ''));
  if (String(output?.purpose || '') !== 'glow_plug' || Number(glow.type || 0) !== 2) return '';
  const seq = hwCfg[seqKey(tab)] || [];
  const delayMs = Number(glow.fuel_delay_ms ?? 8000);
  let waitMs = 0;
  const fuelOrConfirm = new Set(['FuelOpen', 'FuelPumpIdle', 'FuelPulse', 'TempConfirm', 'FlameConfirm', 'Spool']);
  for (let i = idx + 1; i < seq.length; i++) {
    const nm = seq[i];
    if (nm === 'TimedDelay') waitMs += Number(timedDelayValue(tab, i) || 0);
    if (fuelOrConfirm.has(nm)) break;
  }
  if (waitMs >= delayMs) return '';
  const delayS = (delayMs / 1000).toFixed(delayMs % 1000 ? 1 : 0);
  const waitS = (waitMs / 1000).toFixed(waitMs % 1000 ? 1 : 0);
  return `<span class="param-desc" style="display:block;font-size:.8rem;color:var(--yellow);line-height:1.35;margin-top:.22rem">Wet-glow pilot-fuel delay starts when this plug is turned on (${delayS} s), but the next fuel or confirmation step is about ${waitS} s away. Add a Timed Delay after this On command if pilot fuel must be flowing first.</span>`;
}

function buildDeviceTargetHtml(bname, idx, tab) {
  if (!BLOCK_OUTPUT_PURPOSES[bname]) return '';
  ensureDeviceTargetSlots(tab);
  const avail = compatibleBlockOutputs(bname);
  const suggested = suggestedBlockOutputs(bname);
  const suggestedIds = new Set(suggested.map(output => String(output.id || '')));
  const other = avail.filter(output => !suggestedIds.has(String(output.id || '')));
  let target = String(hwCfg[deviceTargetSeqKey(tab)]?.[idx] || '');
  // Keep the selector visible and consistent even with one choice. Selecting
  // the sole compatible device here also covers newly restored old files and
  // blocks rendered before a separate migration pass.
  if (!target && suggested.length === 1) {
    target = String(suggested[0].id || '');
    hwCfg[deviceTargetSeqKey(tab)][idx] = target;
    if (isIgnitionBlock(bname)) {
      const output = suggested[0];
      hwCfg[ignitionTargetSeqKey(tab)][idx] = output.purpose === 'ab_igniter' ? 1 : output.purpose === 'glow_plug' ? 2 : 0;
    }
  }
  const exists = avail.some(output => String(output.id || '') === target);
  const missing = target && !exists
    ? `<option value="${esc(target)}" selected>Missing device: ${esc(target)}</option>` : '';
  const choose = !target ? '<option value="" selected>— Choose output —</option>' : '';
  const group = (label, rows) => rows.length ? `<optgroup label="${esc(label)}">${rows.map(output => `<option value="${esc(output.id)}" ${target===String(output.id)?'selected':''}>${esc(registryLabel(output, output.id))}</option>`).join('')}</optgroup>` : '';
  const opts = group('Suggested', suggested) + group('Other fitted outputs', other);
  const wetWarn = wetGlowTimingWarning(bname, idx, tab, target);
  return `<div class="param-field" style="margin-bottom:.55rem">
    <span class="param-label">Output device</span>
    <select class="param-input" onchange="setDeviceTarget('${tab}',${idx},this.value)">${missing}${choose}${opts}</select>
    <span class="param-desc" style="display:block;font-size:.8rem;color:${target && !exists ? '#f06060' : 'var(--dim)'};line-height:1.35;margin-top:.18rem">${esc(deviceTargetInfo(target))}</span>
    ${wetWarn}
  </div>`;
}

function setDeviceTarget(tab, idx, value) {
  ensureDeviceTargetSlots(tab);
  ensureIgnitionTargetSlots(tab);
  hwCfg[deviceTargetSeqKey(tab)][idx] = String(value || '');
  const output = (hwCfg.channel_registry?.outputs || []).find(row => String(row?.id || '') === String(value || ''));
  if (output && isIgnitionBlock(hwCfg[seqKey(tab)]?.[idx])) {
    hwCfg[ignitionTargetSeqKey(tab)][idx] = output.purpose === 'ab_igniter' ? 1 : output.purpose === 'glow_plug' ? 2 : 0;
  }
  renderFast(tab);
}

function buildParamsHtml(bname, idx, tab) {
  const def = BLOCKS[bname] || customBlocks[bname];
  const unavailableHtml = !def
    ? `<div style="font-size:.8rem;color:#f06060;background:rgba(220,50,50,.1);border:1px solid rgba(220,50,50,.55);border-radius:5px;padding:.35rem .65rem;margin-bottom:.4rem;line-height:1.5">This block is not supported by the current firmware. Remove it before saving.</div>`
    : def.visibleIf && !def.visibleIf(hwCfg)
      ? `<div style="font-size:.8rem;color:#f06060;background:rgba(220,50,50,.1);border:1px solid rgba(220,50,50,.55);border-radius:5px;padding:.35rem .65rem;margin-bottom:.4rem;line-height:1.5">This block cannot run with the current Hardware inventory. Restore its required device or remove this block before saving.</div>`
      : '';
  const choice = startupWaitChoice(bname,tab,idx);
  const picker = choice ? `<label class="param-field"><span class="param-label">On timeout</span>
    <select class="param-input" data-wait-action onchange="setWaitInputField('startup',${idx},'timeout_action',this.value)">
      <option value="abort">Abort sequence</option>
      <option value="fault"${choice.action==='fault'?' selected':''}>Fault shutdown</option>
      ${choice.optional?`<option value="continue"${choice.action==='continue'?' selected':''}>Continue anyway</option>`:''}
    </select></label>` : '';
  const outcome = tab === 'startup' && def?.type === 'while' && (def._custom || def.timeout_action === 'abort' || bname === 'WaitTOTCool') && !(bname === 'OilPrime' && !sensorEnabled('oil_press'))
    ? ({abort:'Startup stops. After an ignition attempt or detected heat, the shutdown sequence runs. Otherwise the ECU returns to Standby.',
        fault:'Startup stops and fault shutdown begins. The fault stays latched until acknowledged.',
        continue:choice ? 'End actions run and startup continues without the input signal.' : 'The block runs its steps and startup continues even if the condition was not met.'})[choice?.action || def.timeout_action || 'abort'] : '';
  const warningHtml = unavailableHtml + _buildHwWarningHtml(def) +
    (outcome ? '<div class="block-desc" data-help><strong>On timeout</strong> · '+outcome+'</div>' : '');
  const resolvedHtml = bname === 'SafetyHold' ? '' :
    `<div class="resolved-block-actions">${buildResolvedActionsHtml(bname,idx,tab)}</div>`;
  const sideHtml = resolvedHtml + buildSideActionsHtml(tab, idx);
  if (bname === 'SetOutput') {
    return `<div class="block-params">${warningHtml}${buildSetOutputHtml(tab, idx)}${sideHtml}</div>`;
  }
  const ignitionHtml = buildDeviceTargetHtml(bname, idx, tab);
  if (def?._custom) {
    return `<div class="block-params"><div class="block-desc">${esc(def.desc)}</div>${warningHtml}${sideHtml}</div>`;
  }
  if (bname === 'WaitForInput' || bname === 'WaitForInputOff') {
    ensureWaitInputSlots(tab);
    const wait = hwCfg[waitInputSeqKey(tab)][idx];
    const channels = Array.from({length:4}, (_, channel) => {
      const fitted = Number(hwCfg.di_channels?.[channel]?.pin ?? -1) >= 0;
      return `<option value="${channel}"${Number(wait.channel) === channel ? ' selected' : ''}>${esc(sequenceDigitalInputLabel(channel))}${fitted ? '' : ' — not fitted'}</option>`;
    }).join('');
    const state = bname === 'WaitForInputOff' ? '' : `<div class="param-field"><span class="param-label">Wait until</span><select class="param-input" onchange="setWaitInputField('${tab}',${idx},'active',this.value==='1')"><option value="1"${wait.active ? ' selected' : ''}>Active</option><option value="0"${wait.active ? '' : ' selected'}>Inactive</option></select></div>`;
    return `<div class="block-params"><div class="block-desc">${esc(def.desc)}</div>${warningHtml}
      <div class="param-grid"><div class="param-field"><span class="param-label">Digital input</span><select class="param-input" onchange="setWaitInputField('${tab}',${idx},'channel',+this.value)">${channels}</select></div>
      ${state}<div class="param-field"><span class="param-label">Maximum wait <span class="param-unit">(ms)</span></span><input class="param-input" type="number" min="500" max="60000" step="500" value="${Number(wait.timeout_ms)}" onchange="setWaitInputField('${tab}',${idx},'timeout_ms',+this.value)"></div>${picker}</div>${sideHtml}</div>`;
  }
  const hasSharedParams = !!def?.params?.some(p => p.configKey && !(bname === 'TimedDelay' && p.key === 'timed_delay_ms'));
  const sharedNoteHtml = hasSharedParams
    ? `<div class="block-desc">${(hwCfg[seqKey(tab)] || []).filter(name => name === bname).length > 1 ? '<strong style="color:var(--text-2)">Shared with the other steps of this type.</strong> ' : ''}Typed settings are shared across matching blocks. Variable selections, timed delays and output devices apply to this card only.</div>`
    : '';
  if (!def || def.params.length === 0) {
    const settingsLinks = def?.settingsInControllers ? BLOCK_INFO[bname]?.links : null;
    const noParams = settingsLinks?.length
      ? `<div class="bip-links">${settingsLinks.map(({url,label})=>`<a class="bip-link" href="${esc(url)}">${esc(label)}</a>`).join('')}</div>`
      : '<em style="font-size:.8rem;color:var(--dim)">No configurable parameters.</em>';
    return `<div class="block-params"><div class="block-desc">${esc(def?.desc ?? '')}</div>${warningHtml}${ignitionHtml}${noParams}${sideHtml}</div>`;
  }
  const renderInput = p => {
    // visibleIf - skip this param if hw condition is false
    if (p.visibleIf && !p.visibleIf(hwCfg)) return '';
    const vk  = bname + '.' + p.key;
    const perSlotDelay = bname === 'TimedDelay' && p.key === 'timed_delay_ms';
    const val = perSlotDelay ? timedDelayValue(tab, idx) : (paramVals[vk] === undefined ? p.def : paramVals[vk]);
    // showWhen - compute initial visibility
    const isVisible = !p.showWhen || p.showWhen(paramVals, bname);
    const hiddenStyle = isVisible ? '' : ' style="display:none"';
    if (p.type === 'bool') {
      const checked = val ? 'checked' : '';
      const boolDescHtml = p.desc ? `<span class="param-desc seq-param-check-help">${p.desc}</span>` : '';
      return `<div class="param-field" id="pf-${tab}-${idx}-${bname}-${p.key}" data-bname="${bname}" data-pkey="${p.key}"${hiddenStyle}>
        <label class="seq-param-check">
          <input type="checkbox" id="p-${tab}-${idx}-${bname}-${p.key}" ${checked}
            onchange="onParamChangeBool('${bname}','${p.key}','${p.configKey??''}',this.checked)">
          <span class="param-label">${esc(sequenceParamLabel(p))}</span>
        </label>${boolDescHtml}
      </div>`;
    }
    if (p.type === 'select') {
      const opts = (p.options || []).map(o =>
        `<option value="${o.v}" ${val == o.v ? 'selected' : ''}>${o.l}</option>`
      ).join('');
      const selDescHtml = p.desc ? `<span class="param-desc" style="display:block;font-size:.8rem;color:var(--dim);line-height:1.35;margin-bottom:.18rem">${p.desc}</span>` : '';
      return `<div class="param-field" id="pf-${tab}-${idx}-${bname}-${p.key}" data-bname="${bname}" data-pkey="${p.key}"${hiddenStyle}>
        <span class="param-label">${esc(sequenceParamLabel(p))}</span>
        ${selDescHtml}<select class="param-input" id="p-${tab}-${idx}-${bname}-${p.key}"
          onchange="onParamChangeSelect('${bname}','${p.key}','${p.configKey??''}',this.value)">${opts}</select>
      </div>`;
    }
    const descHtml = p.desc ? `<span class="param-desc" style="display:block;font-size:.8rem;color:var(--dim);line-height:1.35;margin-bottom:.18rem">${p.desc}</span>` : '';
    const displayVal = seqDisplayValue(p, val);
    const unitLabel = seqUnitLabel(p);
    return `<div class="param-field" id="pf-${tab}-${idx}-${bname}-${p.key}" data-bname="${bname}" data-pkey="${p.key}"${hiddenStyle}>
      <span class="param-label">${esc(sequenceParamLabel(p))}${unitLabel ? ` <span class="param-unit">(${unitLabel})</span>` : ''}</span>
      ${descHtml}<input class="param-input" type="number" id="p-${tab}-${idx}-${bname}-${p.key}"
        min="${seqDisplayAttr(p, p.min)}" max="${seqDisplayAttr(p, p.max)}" step="${seqDisplayStep(p)}" value="${displayVal}"
        ${p.optional ? 'placeholder="No limit" title="Leave blank for no limit"' : ''}
        oninput="if (!this.validity.badInput) onParamChange('${bname}','${p.key}','${p.configKey??''}',this.value,'${tab}',${idx})">
    </div>`;
  };
  const oilLimit = ['Spool','SafetyHold'].includes(bname) && sensorEnabled('oil_press')
    ? `<div class="bip-links"><a class="bip-link" data-shared-oil-limit href="/safety.html#cf-oil_rm">Shared Oil Low-Pressure Limit · ${seqRound(cfg?.oil?.running_min ?? 2.8)} bar</a></div>`
    : '';
  if (bname === 'SafetyHold') {
    const timerParams = def.params.filter(p => p.key.startsWith('safety_hold_'));
    const exitParams = def.params.filter(p => p.key.startsWith('safety_turn_off_') && p.visibleIf(hwCfg));
    const grid = params => `<div class="param-grid seq-final-check-grid">${params.map(renderInput).join('')}</div>`;
    const group = (title, content) => `<div style="margin-bottom:.8rem"><div class="param-label" style="margin-bottom:.35rem">${title}</div>${content}</div>`;
    return `<div class="block-params">
      <div class="block-desc">${esc(def.desc)}</div>${warningHtml}
      ${group('Sensor checks', `<p class="block-desc" data-final-check-status aria-live="polite">${finalCheckSelectionText()}</p>
        <p class="block-desc">Limits include the entered values. Leave a limit blank to leave that side open.</p>
        ${finalCheckParameterGroups().map(grid).join('')}
        ${oilLimit ? `<div class="seq-final-oil-reference" ${finalCheckUsesSharedOilLimit() ? '' : 'hidden'}>${oilLimit}</div>` : ''}`)}
      ${group('Timing', `<p class="block-desc">All selected checks must pass together for the stable time. A failed check restarts that timer. The overall timeout keeps counting from when this card begins and triggers a fault if it expires.</p>${grid(timerParams)}`)}
      ${exitParams.length ? group('Optional output actions on exit', grid(exitParams)) : ''}
      ${sideHtml}
    </div>`;
  }
  return `<div class="block-params">
    <div class="block-desc">${esc(def.desc ?? '')}</div>
    ${warningHtml}${ignitionHtml}${sharedNoteHtml}<div class="param-grid">${def.params.map(renderInput).join('')}${picker}</div>${oilLimit}${sideHtml}
  </div>`;
}

function finalCheckSelectionText() {
  const count = Object.values(finalCheckSensors).filter(p =>
    p.visibleIf() && (paramVals['SafetyHold.' + p.key] ?? p.def)).length;
  return count ? `${count} sensor ${count === 1 ? 'check' : 'checks'} selected.`
    : 'No sensor checks selected. Enable at least one fitted sensor check for a normal start.';
}

function finalCheckUsesSharedOilLimit() {
  return !!paramVals['SafetyHold.final_check_oil_enabled'] &&
    paramVals['SafetyHold.final_check_oil_use_shared_min'] !== false;
}

function finalCheckParameterGroups() {
  const groups = [];
  for (const param of BLOCKS.SafetyHold.params) {
    if (!param.key.startsWith('final_check_') || !param.visibleIf()) continue;
    if (param.key.endsWith('_enabled')) groups.push([]);
    groups[groups.length - 1].push(param);
  }
  return groups;
}

function setWaitInputField(tab, idx, field, value) {
  ensureWaitInputSlots(tab);
  const wait = hwCfg[waitInputSeqKey(tab)][idx];
  if (field === 'channel') wait.channel = Math.max(0, Math.min(3, Number(value) || 0));
  else if (field === 'active') wait.active = !!value;
  else if (field === 'timeout_action') {
    if(value==='abort') delete wait.timeout_action;
    else wait.timeout_action=value;
  }
  else if (field === 'timeout_ms') wait.timeout_ms = Math.max(500, Math.min(60000, Number(value) || 30000));
  renderFast(tab);
}

function buildSetOutputHtml(tab, idx) {
  ensureActionSlots(tab);
  const acts = getEnabledActuators();
  const key = actionKey(tab, 'enter');
  let row = hwCfg[key][idx][0];
  if (!row && acts.length) {
    const first = acts[0];
    row = {act:first.actuator, target:first.target, value:first.variable ? actionStoredValue({target:first.target},first.variable.initial) : first.mode === 'pct' ? 0 : 1};
    hwCfg[key][idx][0] = row;
  }
  if (!row) return '<div class="block-hardware-pill">No fitted outputs</div>';
  const meta = sideActionMeta(row);
  const missingTarget = !meta ? String(row.target || ACT_KEY_BY_ENUM[Number(row.act)] || 'unknown') : '';
  const missingOption = missingTarget ? `<option value="${esc(missingTarget)}" selected disabled>Missing output: ${esc(missingTarget)}</option>` : '';
  const option = item => `<option value="${esc(item.target)}" ${item.target === meta?.target ? 'selected' : ''}>${esc(item.choiceLabel || item.label)}</option>`;
  const groups = new Set(acts.map(item => item.group).filter(Boolean));
  const options = missingOption + acts.filter(item => !item.group).map(option).join('') +
    [...groups].map(group => `<optgroup label="${esc(group)}">${acts.filter(item => item.group === group).map(option).join('')}</optgroup>`).join('');
  const display = actionDisplayValue(row, row.value);
  const demandHelp = meta?.variable ? 'Sets the internal variable to this value.' : meta?.mode === 'pct' ? '0% is off. 100% is the configured full output.'
    : meta?.help || (meta?.ignition ? 'Turns ignition on or off. Hardware sets its output level and ramp-up time.' : 'Turns the output on or off.');
  const demand = !meta
    ? `<input class="param-input" type="text" value="Unavailable until an output is selected" disabled>`
    : meta.mode === 'pct'
    ? `<div style="display:flex;align-items:center;gap:.35rem"><input class="param-input" type="number" min="${meta.variable?.minimum??0}" max="${meta.variable?.maximum??100}" step="${meta.variable?'any':1}" value="${display}" aria-label="${meta.variable?'Variable value':'Output demand in percent'}" oninput="updateSetOutput('${tab}',${idx},null,this.value)"><span class="param-unit">${esc(meta.variable?'':'%')}</span></div>`
    : `<select class="param-input" aria-label="Output command" onchange="updateSetOutput('${tab}',${idx},null,this.value)"><option value="1" ${display?'selected':''}>ON</option><option value="0" ${!display?'selected':''}>OFF</option></select>`;
  const starterTransition = meta?.key === 'starter' && meta.mode === 'pct'
    ? `<div class="param-field" title="Time to reach the new starter demand. Set 0 for an immediate change."><span class="param-label">Speed change time <span class="param-unit">(s)</span></span>
        <input class="param-input" type="number" min="0" max="60" step="0.1" value="${Math.max(0, Number(row.transition_ms) || 0) / 1000}"
          aria-label="Speed change time in seconds" oninput="updateSetOutput('${tab}',${idx},null,null,this.value)"></div>`
    : '';
  const previousRamp = starterTransition
    ? `<p class="block-desc" style="margin:0 0 .35rem" data-starter-ramp-previous hidden></p>
       <p class="block-desc" style="margin:0 0 .55rem;color:var(--yellow)" data-starter-ramp-explanation hidden>This ramp continues from the demand the previous ramp reached. No extra wait is required.</p>` : '';
  return `${previousRamp}<div class="param-grid">
    <div class="param-field" title="Select which fitted output this card commands."><span class="param-label">${meta?.variable?'Variable':'Output device'}</span><select class="param-input" aria-label="Output device" onchange="updateSetOutput('${tab}',${idx},this.value,null)">${options}</select></div>
    <div class="param-field" title="${esc(demandHelp)}"><span class="param-label">${meta?.variable ? 'Value' : meta?.mode === 'pct' ? 'Demand (0–100%)' : 'Command'}</span>${demand}</div>
    ${starterTransition}
  </div>${starterTransition ? '<p class="block-desc" style="margin:.55rem 0 0" data-starter-ramp-preview></p>' : ''}`;
}

function updateSetOutput(tab, idx, newTarget, newValue, newTransitionSeconds = null) {
  ensureActionSlots(tab);
  const key = actionKey(tab, 'enter');
  const row = hwCfg[key]?.[idx]?.[0];
  if (!row) return;
  if (newTarget !== null && newTarget !== undefined) {
    const previousMeta = sideActionMeta(row);
    const previous = actionDisplayValue(row, row.value);
    const meta = getEnabledActuators().find(item => String(item.target) === String(newTarget));
    if (!meta) return;
    delete row.value_variable; delete row.ramp_variable;
    row.act = meta.actuator;
    row.target = meta.target;
    row.value = meta.variable ? actionStoredValue(row, meta.variable.initial) : !previousMeta?.variable && previousMeta?.mode === meta.mode ? actionStoredValue(row, previous) : 0;
    if (meta.key !== 'starter' || meta.mode !== 'pct') delete row.transition_ms;
    else if (!Number.isFinite(Number(row.transition_ms))) row.transition_ms = 0;
    renderFast(tab);
    return;
  }
  if (newTransitionSeconds !== null && newTransitionSeconds !== undefined) {
    row.transition_ms = Math.round(Math.max(0, Math.min(60, Number(newTransitionSeconds) || 0)) * 1000);
  } else {
    row.value = actionStoredValue(row, newValue);
  }
  const summary = document.querySelector(`#list-${tab} .block-card[data-idx="${idx}"] .block-cond`);
  if (summary) summary.textContent = sequenceOutputSummary(tab, idx);
  markSequenceDirty('Sequence edited — save to apply');
  refreshStarterRampPreviews(tab);
}

function toggleParams(header) {
  const panel = header.closest('.block-card')?.querySelector('.block-params');
  if (panel) setBlockOpen(panel,!panel.classList.contains('open'));
}

function setBlockOpen(panel,open=true) {
  if (!panel) return;
  panel.classList.toggle('open',open);
  const card=panel.closest('.block-card');
  card.querySelector('.block-name').setAttribute('aria-expanded',String(open));
  if(!open){
    card.querySelector('.block-info-panel').hidden=true;
    card.querySelector('.bip-btn').setAttribute('aria-expanded','false');
  }
}

function onParamChange(bname, pkey, configKey, rawVal, tab, idx) {
  const allBlocks = {...BLOCKS, ...customBlocks};
  const pdef = allBlocks[bname]?.params?.find(p => p.key === pkey);
  if (!pdef) return;
  const val = seqStoredValue(pdef, rawVal);
  if (val === undefined) return;
  if (bname === 'TimedDelay' && pkey === 'timed_delay_ms' && tab !== undefined) {
    ensureDelaySlots(tab);
    hwCfg[delaySeqKey(tab)][idx] = val;
    const card = document.querySelector(`#list-${tab} .block-card[data-idx="${idx}"]`);
    const summary = card?.querySelector('.block-cond');
    if (summary) summary.textContent = `Wait ${seqRound(val / 1000)} s`;
    markSequenceDirty('Sequence edited — save to apply');
    refreshStarterRampPreviews(tab);
    return;
  }
  const vk  = bname + '.' + pkey;
  paramVals[vk] = val;
  if (configKey) setConfigVal(configKey, val);
  refreshParamVisibility(bname);
}

function onParamChangeSelect(bname, pkey, configKey, rawVal) {
  const val = parseInt(rawVal);
  const vk  = bname + '.' + pkey;
  paramVals[vk] = val;
  if (configKey) setConfigVal(configKey, val);
  refreshParamVisibility(bname);
}

function refreshParamVisibility(bname) {
  document.querySelectorAll('.block-card .resolved-block-actions').forEach(holder=>{
    const card=holder.closest('.block-card');
    holder.innerHTML=buildResolvedActionsHtml(card.dataset.block,Number(card.dataset.idx),card.dataset.tab);
  });
  Object.keys(SEQ_ACTION_KEYS).forEach(refreshStarterRampPreviews);
  if (bname === 'SafetyHold') {
    const status = finalCheckSelectionText();
    document.querySelectorAll('[data-final-check-status]').forEach(el => { el.textContent = status; });
    document.querySelectorAll('.seq-final-oil-reference').forEach(el => { el.hidden = !finalCheckUsesSharedOilLimit(); });
  }
  const def = BLOCKS[bname] || customBlocks[bname];
  if (!def) return;
  def.params.forEach(p => {
    if (!p.showWhen) return;
    const show = p.showWhen(paramVals, bname);
    document.querySelectorAll(`.param-field[data-bname="${bname}"][data-pkey="${p.key}"]`)
      .forEach(el => { el.style.display = show ? '' : 'none'; });
  });
}

function onParamChangeBool(bname, pkey, configKey, checked) {
  const vk = bname + '.' + pkey;
  paramVals[vk] = checked;
  // Shared setting: sync checkboxes in every card showing this parameter.
  document.querySelectorAll(`.param-field[data-bname="${bname}"][data-pkey="${pkey}"]`).forEach(pf => {
    const cb  = pf.querySelector('input[type="checkbox"]');
    if (cb)  cb.checked = checked;
  });
  if (configKey) setConfigVal(configKey, checked);

  refreshParamVisibility(bname);
}

// ------ Sequence order edits ---------------------------------------------------------------------------------------------------------------------------------------------------------
function moveBlock(tab, idx, dir) {
  moveBlockTo(tab, idx, idx + dir);
}

function moveBlockTo(tab, idx, ni) {
  const key = seqKey(tab);
  const seq = hwCfg[key];
  if (!seq) return;
  if (ni < 0 || ni >= seq.length) return;
  ensureDelaySlots(tab);
  ensureActionSlots(tab);
  ensureIgnitionTargetSlots(tab);
  ensureDeviceTargetSlots(tab);
  ensureWaitInputSlots(tab);
  const reorder = rows => {
    if (!Array.isArray(rows)) return;
    const [item] = rows.splice(idx, 1);
    rows.splice(ni, 0, item);
  };
  reorder(seq);
  reorder(hwCfg[delaySeqKey(tab)]);
  reorder(hwCfg[ignitionTargetSeqKey(tab)]);
  reorder(hwCfg[deviceTargetSeqKey(tab)]);
  reorder(hwCfg[waitInputSeqKey(tab)]);
  for (const phase of ['enter','exit']) {
    const ak = actionKey(tab, phase);
    if (!ak || !hwCfg[ak]) continue;
    reorder(hwCfg[ak]);
  }
  renderFast(tab);
}

async function removeBlock(tab, idx) {
  const name = hwCfg[seqKey(tab)]?.[idx] || 'this block';
  const required=window.OTControllerTiming?.required(cfg.rules).find(b=>b.key===name&&b.rule.enabled!==false);
  if (!required && !await OTDialog.confirm(`Remove "${customBlocks[name]?.label || name}" from this sequence?`, {
    title: 'Remove sequence block?', confirmText: 'Remove block', danger: true
  })) return;
  removeBlockSlot(tab, idx, required && name);
  renderFast(tab);
}

function removeBlockSlot(tab, idx, controllerKey) {
  ensureDelaySlots(tab);
  ensureActionSlots(tab);
  ensureIgnitionTargetSlots(tab);
  ensureDeviceTargetSlots(tab);
  ensureWaitInputSlots(tab);
  if(controllerKey){
    const stem=seqKey(tab).slice(0,-4),saved={};
    for(const suffix of ['delay_ms','ignition_target','device_target','wait_inputs','enter_actions','exit_actions'])
      saved[suffix]=cloneSequenceJson(hwCfg[stem+'_'+suffix][idx]);
    pendingControllerSlots.set(controllerKey,saved);
  }
  hwCfg[seqKey(tab)].splice(idx, 1);
  hwCfg[delaySeqKey(tab)].splice(idx, 1);
  hwCfg[ignitionTargetSeqKey(tab)].splice(idx, 1);
  hwCfg[deviceTargetSeqKey(tab)].splice(idx, 1);
  hwCfg[waitInputSeqKey(tab)].splice(idx, 1);
  for (const phase of ['enter','exit']) {
    const ak = actionKey(tab, phase);
    if (ak && hwCfg[ak]) hwCfg[ak].splice(idx, 1);
  }
}

function addBlock(tab, selectedValue = '') {
  const sel   = document.getElementById('add-' + tab + '-sel');
  const selected = selectedValue || sel.value;
  if (!selected) return;
  const [bname, presetTarget = ''] = selected.split('::');
  if(window.OTControllerTiming?.parse(bname)&&OTControllerTiming.placed(hwCfg,bname)){
    OTDialog.alert('This controller block is already placed. Remove it from its current sequence to move it.');return;
  }
  if((hwCfg[seqKey(tab)]||[]).length>=32){OTDialog.alert('32 blocks used. Add a start or end action to an existing block, or remove a block.');return;}

  const key = seqKey(tab);
  if (!hwCfg[key]) hwCfg[key] = [];
  hwCfg[key].push(bname);
  ensureDelaySlots(tab);
  ensureActionSlots(tab);
  ensureIgnitionTargetSlots(tab);
  ensureDeviceTargetSlots(tab);
  ensureWaitInputSlots(tab);
  hwCfg[delaySeqKey(tab)][hwCfg[key].length - 1] =
    bname === 'TimedDelay' ? (cfg?.sequence?.startup?.timed_delay_ms || 1000) : 0;
  hwCfg[ignitionTargetSeqKey(tab)][hwCfg[key].length - 1] = 0;
  const choices = suggestedBlockOutputs(bname);
  hwCfg[deviceTargetSeqKey(tab)][hwCfg[key].length - 1] = choices.length === 1 ? String(choices[0].id || '') : '';
  if (bname === 'SetOutput') {
    const acts = getEnabledActuators();
    const first = acts.find(item => String(item.target) === presetTarget) || acts[0];
    if (first) hwCfg[actionKey(tab, 'enter')][hwCfg[key].length - 1] = [{
      act:first.actuator, target:first.target, value:first.variable ? actionStoredValue({target:first.target},first.variable.initial) : first.mode === 'pct' ? 0 : 1
    }];
  }
  renderFast(tab);
  renderPendingControllers();
}

function closeBlockPicker() {
  const dialog = document.getElementById('block-picker-dlg');
  if (dialog) dialog.style.display = 'none';
}
function openBlockPicker(tab) {
  const select = document.getElementById('add-' + tab + '-sel');
  const dialog = document.getElementById('block-picker-dlg');
  const list = document.getElementById('block-picker-list');
  if (!select || !dialog || !list) return;
  const names = {startup:'Startup',shutdown:'Shutdown',afterburner:'Afterburner light-up','ab-shut':'Afterburner light-off'};
  document.getElementById('block-picker-title').textContent = `Add ${names[tab] || ''} block`;
  list.innerHTML = '';
  Array.from(select.options).filter(option => option.value && !option.disabled).forEach(option => {
    const value = option.value;
    const bname = value.split('::')[0];
    const def = BLOCKS[bname] || customBlocks[bname] || {};
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'block-picker-option';
    const title = document.createElement('strong');
    title.textContent = option.textContent.replace(/^\[[^\]]+\]\s*/, '');
    const detail = document.createElement('small');
    const kind = option.textContent.match(/^\[([^\]]+)\]/)?.[1] || 'BLOCK';
    detail.textContent = `${kind} — ${def.desc || 'Add this block to the sequence.'}`;
    button.append(title, detail);
    button.addEventListener('click', () => {
      closeBlockPicker();
      const index = hwCfg[seqKey(tab)]?.length || 0;
      addBlock(tab, value);
      const card = document.querySelector(`#list-${tab} .block-card[data-idx="${index}"]`);
      if (!card) return;
      setBlockOpen(card.querySelector('.block-params'));
      card.querySelector('.block-name').focus({preventScroll:true});
      card.scrollIntoView({block:'start'});
    });
    if (customBlocks[bname]) {
      const row = document.createElement('div');
      row.className = 'block-picker-custom';
      const edit = document.createElement('button');
      edit.type = 'button';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', 'Edit ' + title.textContent);
      edit.addEventListener('click', () => { closeBlockPicker(); editCustomBlock(bname, tab); });
      row.append(button, edit);
      list.append(row);
    } else list.append(button);
  });
  if (!list.children.length) list.textContent = 'No blocks are currently available for the fitted hardware.';
  dialog.style.display = 'flex';
  list.querySelector('button')?.focus();
}

const _typeLabel = {while:'UNTIL', action:'ACTION', wait:'TIMED', check:'CHECK'};

function populateAddSelects() {
  const lists = {startup: STARTUP_BLOCKS, shutdown: SHUTDOWN_BLOCKS, afterburner: AFTERBURNER_BLOCKS, 'ab-shut': AB_SHUT_BLOCKS};
  ['startup','shutdown','afterburner','ab-shut'].forEach(tab => {
    const sel = document.getElementById('add-' + tab + '-sel');
    sel.innerHTML = '<option value="">- select block to add -</option>';
    const allBlocks = {...BLOCKS, ...customBlocks};
    const blockList = lists[tab];
    blockList.forEach(b => {
      const def = allBlocks[b];
      if (b === 'SetOutput') {
        getEnabledActuators().filter(meta => !meta.component).forEach(meta => {
          const o = document.createElement('option');
          o.value = `SetOutput::${meta.target}`;
          o.text = `[ACTION] Set ${meta.label}`;
          sel.appendChild(o);
        });
        return;
      }
      // Device-targeted actions may deliberately use another fitted output;
      // their purpose match is a suggestion, not a hard UI restriction.
      if (BLOCK_OUTPUT_PURPOSES[b]) {
        if (!compatibleBlockOutputs(b).length) return;
      } else if (def?.visibleIf && !def.visibleIf(hwCfg)) return;
      const o = document.createElement('option');
      o.value = b;
      const tag = def ? `[${(_typeLabel[def.type] ?? def.type.toUpperCase())}] ` : '';
      o.text = tag + (def?.label ?? b);
      sel.appendChild(o);
    });
    Object.entries(customBlocks).forEach(([k, def]) => {
      const o = document.createElement('option');
      o.value = k; o.text = '[CUSTOM] ' + def.label;
      sel.appendChild(o);
    });
  });
}

function updateBlockPreview(tab) {
  const sel   = document.getElementById('add-' + tab + '-sel');
  const prev  = document.getElementById('preview-' + tab);
  if (!prev) return;
  const bname = sel?.value?.split('::')[0];
  const def   = bname ? (BLOCKS[bname] || customBlocks[bname]) : null;
  if (!bname || !def) { prev.innerHTML = ''; return; }
  const typeMap = {while:'UNTIL - waits for a condition', action:'ACTION - completes after commanding an output', wait:'TIMED - waits for a set duration', check:'CHECK - verifies a condition before proceeding'};
  const typeStr = typeMap[def.type] ?? def.type.toUpperCase();
  const esc = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  prev.innerHTML = `<strong style="color:var(--text)">${esc(typeStr)}</strong> &nbsp;*&nbsp; ${esc(def.desc ?? '')}`;
}

// ------ Custom block dialog ------------------------------------------------------------------------------------------------------------------------------------------------------------
let _customDlgTab = 'startup';
let _cblkSteps    = [];   // [{type:'set_act',act,val} | {type:'delay_ms',val}]
let _editingKey   = null; // null = new block, string = editing existing

// ------ Sensor / actuator lists from hwCfg ------------------------------------------------------------------------------------------------------------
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
const SEQUENCE_CORE_OUTPUT_IDS = new Set([
  'main_fuel_output','main_fuel','main_starter','starter','starter_main','starter_enable',
  'oil_pump','oil_pump_main','cooling_fan','cooling_fan_main','oil_scavenge_main',
  'scavenge_pump','bleed_valve','bleed_valve_main','igniter','ab_igniter','igniter2_main',
  'main_fuel_shutoff','fuel_shutoff','ab_solenoid','air_starter','fuel_pump','ab_pump',
  'prop_pitch','glow_plug'
]);
const SEQUENCE_CORE_OUTPUT_PURPOSES = new Set([
  'main_fuel','fuel_shutoff','starter','starter_enable','oil_pump','scavenge_pump',
  'cooling_fan','bleed_valve','fuel_pump','igniter','ab_igniter','ab_valve','glow_plug','ab_pump',
  'prop_pitch','air_starter'
]);
function registryOutputCoreBound(channel) {
  if (!channel?.id) return false;
  const id = String(channel.id);
  const purpose = String(channel.purpose || '');
  if (!SEQUENCE_CORE_OUTPUT_PURPOSES.has(purpose)) return false;
  const bindingKey = ({main_fuel:'main_fuel_output',fuel_shutoff:'main_fuel_shutoff',starter:'main_starter',
    starter_enable:'starter_enable_output',oil_pump:'primary_oil_pump',scavenge_pump:'primary_scavenge_pump',
    cooling_fan:'primary_cooling_fan',bleed_valve:'primary_bleed_valve',fuel_pump:'primary_aux_fuel_pump',
    igniter:'primary_igniter',ab_igniter:'primary_secondary_igniter',ab_valve:'primary_ab_valve',
    glow_plug:'primary_glow_plug',ab_pump:'primary_ab_pump',prop_pitch:'primary_prop_pitch',
    air_starter:'primary_air_starter'})[purpose];
  const binding = bindingKey && (hwCfg.channel_registry?.bindings || []).find(row => String(row?.key || '') === bindingKey);
  if (binding) return String(binding.channel || '') === id;
  if (SEQUENCE_CORE_OUTPUT_IDS.has(id)) return true;
  const peers = (hwCfg.channel_registry?.outputs || []).filter(item =>
    registryChannelInstalled(item) && !String(item.mirror_of || '') &&
    String(item.purpose || '') === purpose);
  const preferred = peers.find(item => SEQUENCE_CORE_OUTPUT_IDS.has(String(item.id || '')));
  return preferred ? preferred === channel : peers.length === 1 && peers[0] === channel;
}
function registryInputPurpose(purpose) {
  const channel = (hwCfg.channel_registry?.inputs || []).find(row =>
    registryChannelInstalled(row) && String(row.purpose || row.id || '') === purpose);
  if (channel) return channel;
  const phaseSpeed = window.OTPhaseSpeedInput(hwCfg);
  return phaseSpeed?.purpose === purpose ? phaseSpeed : null;
}
function registryOutputPurpose(purpose) {
  return (hwCfg.channel_registry?.outputs || []).find(channel =>
    registryChannelInstalled(channel) && !String(channel.mirror_of || '') &&
    String(channel.purpose || channel.id || '') === purpose) || null;
}
function sequenceHasAfterburner() {
  return !!(registryOutputPurpose('ab_igniter') || registryOutputPurpose('ab_pump') || registryOutputPurpose('ab_valve'));
}

function getEnabledSensors() {
  const s  = hwCfg.sensors    || {};
  const hw = hwCfg;
  const list = [];
  const sourceFor = purpose => registryInputPurpose(purpose)?.id || '';
  if (registryInputPurpose('oil_temperature'))
                                  list.push({key:'oil_temp', source:sourceFor('oil_temperature'), label:'Oil Temp', unit:'deg C', def:50, step:1});
  if (registryInputPurpose('n1_speed'))
                                  list.push({key:'n1_rpm', source:sourceFor('n1_speed'), label:'N1 RPM', unit:'rpm', def:5000, step:100});
  if (registryInputPurpose('n2_speed'))
                                  list.push({key:'n2_rpm', source:sourceFor('n2_speed'), label:'N2 RPM', unit:'rpm', def:5000, step:100});
  if (registryInputPurpose('tot')) list.push({key:'tot', source:sourceFor('tot'), label:'TOT', unit:'deg C', def:200, step:5});
  if (registryInputPurpose('tit')) list.push({key:'tit', source:sourceFor('tit'), label:'TIT', unit:'deg C', def:300, step:5});
  if (registryInputPurpose('oil_pressure')) list.push({key:'oil_press', source:sourceFor('oil_pressure'), label:'Oil Pressure', unit:'bar', def:2.0, step:0.1});
  if (registryInputPurpose('fuel_pressure')) list.push({key:'fuel_press', source:sourceFor('fuel_pressure'), label:'Fuel Pressure', unit:'bar', def:1.0, step:0.1});
  if (registryInputPurpose('battery_voltage')) list.push({key:'batt_voltage', source:sourceFor('battery_voltage'), label:'Battery Voltage', unit:'V', def:10, step:0.1});
  if (registryInputPurpose('flame')) list.push({key:'flame', source:sourceFor('flame'), label:'Flame Detected', unit:'', def:1, bool:true});
  if (registryInputPurpose('throttle')) list.push({key:'throttle_in', source:sourceFor('throttle'), label:'Throttle Input', unit:'%', def:0, step:1});
  if (registryInputPurpose('idle')) list.push({key:'idle_in', source:sourceFor('idle'), label:'Idle Input', unit:'%', def:0, step:1});
  if (hw.mavlink?.enabled && Number(hw.mavlink.rx_pin ?? -1) >= 0)
    list.push({key:'mavlink_throttle', source:'mavlink_throttle', virtual:true, label:'MAVLink throttle demand', unit:'%', def:0, step:1});
  const pressure1 = registryInputPurpose('p1_pressure');
  const pressure2 = registryInputPurpose('p2_pressure');
  if (pressure1) list.push({key:'p1', source:pressure1.id, label:registryLabel(pressure1, 'Pressure 1'), unit:'bar', def:0, step:0.1});
  if (pressure2) list.push({key:'p2', source:pressure2.id, label:registryLabel(pressure2, 'Pressure 2'), unit:'bar', def:0, step:0.1});
  if (registryInputPurpose('fuel_flow')) list.push({key:'fuel_flow', source:sourceFor('fuel_flow'), label:'Fuel Flow', unit:'L/min', def:0, step:0.001});
  if (registryInputPurpose('torque')) list.push({key:'torque', source:sourceFor('torque'), label:'Torque', unit:'Nm', def:0, step:1});
  if (registryInputPurpose('thrust')) list.push({key:'thrust', source:sourceFor('thrust'), label:'Thrust', unit:'N', def:0, step:1});
  (hw.di_channels || []).forEach((ch, idx) => {
    if ((ch?.pin ?? -1) >= 0 && idx < 4) list.push({key:'di' + idx, label:ch.label || `DI Channel ${idx + 1}`, unit:'', def:1, bool:true});
  });
  if (registryInputPurpose('ab_flame'))
                                  list.push({key:'ab_flame', source:sourceFor('ab_flame'), label:'AB Flame', unit:'', def:1, bool:true});
  if ((hw.ab_trigger?.input_pin ?? -1) >= 0 || registryInputPurpose('ab_command'))
                                  list.push({key:'ab_input', source:sourceFor('ab_command'), label:'AB Input', unit:'%', def:50, step:1});
  const legacyCurrent = {glow_plug:'glow_current',igniter:'igniter_current',
    ab_igniter:'igniter2_current',oil_pump:'oil_pump_current'};
  for (const output of hw.channel_registry?.outputs || []) {
    if (!registryChannelInstalled(output) || !output.has_current || !((output.current_pin ?? -1) >= 0)) continue;
    const source = '@' + output.id;
    const legacy = registryOutputCoreBound(output) ? legacyCurrent[output.purpose] : '';
    list.push({key:source, source, legacy, label:registryLabel(output, output.id) + ' current',
      unit:'A', def:1, step:0.1});
  }
  if ((hw.controls?.start_pin ?? -1) >= 0 || registryInputPurpose('start_switch'))
                                  list.push({key:'start_switch', source:sourceFor('start_switch'), label:'Start Switch', unit:'', def:1, bool:true});
  if ((hw.controls?.stop_pin ?? -1) >= 0 || registryInputPurpose('stop_switch'))
                                  list.push({key:'stop_switch', source:sourceFor('stop_switch'), label:'Stop Switch', unit:'', def:1, bool:true});
  (hw.channel_registry?.inputs || []).forEach((c, i) => {
    if (!registryChannelInstalled(c)) return;
    if (list.some(sensor => !sensor.virtual && sensor.source === c.id)) return;
    const role = String(c.role || '');
    const binary = window.OTRegistryInputIsBinary(c);
    const unit = binary ? '' : role === 'speed' ? 'rpm' : role === 'pressure' ? 'bar' : role === 'temperature' ? 'deg C' : role === 'voltage' ? 'V' : role === 'flow' ? 'L/min' : role === 'current' ? 'A' : role === 'torque' ? 'Nm' : role === 'thrust' ? 'N' : role === 'operator' ? '%' : role === 'generic' ? '0-1' : '';
    const step = role === 'speed' ? 100 : role === 'flow' ? 0.001 : role === 'generic' ? 0.01 : 1;
    const key = list.some(sensor => sensor.key === c.id) ? '#'+c.id : c.id;
    list.push({key, source:c.id, label:registryLabel(c, `Input ${i+1}`), unit, def:binary ? 1 : 0, step, bool:binary});
  });
  for (const variable of hw.variables || []) list.push({key:variable.id,source:variable.id,label:variable.name,unit:"",def:variable.initial,step:.01,virtual:true,bool:false});
  return list.map(meta => ({...meta,
    label: meta.source && !meta.virtual ? registryLabel(
      (hw.channel_registry?.inputs || []).find(c => c.id === meta.source), meta.label) : meta.label
  }));
}

function getEnabledActuators() {
  const a    = hwCfg.actuators || {};
  const hasAB = sequenceHasAfterburner();
  const list = [];
  const coreOutput = purpose => (hwCfg.channel_registry?.outputs || []).find(channel =>
    registryChannelInstalled(channel) && !String(channel.mirror_of || '') &&
    String(channel.purpose || '') === purpose && registryOutputCoreBound(channel));
  const isOnOff = act => !act || act.type === 2;
  const effectiveAct = (fallbackActuator, purpose) => {
    const registry = coreOutput(purpose);
    return registry ? { ...fallbackActuator, enabled:true, type: [4,11].includes(Number(registry.driver)) ? 2 : (Number(registry.driver) === 5 ? 1 : 0) } : null;
  };
  const outputName = (purpose, fallback) => {
    const row = coreOutput(purpose);
    return row ? registryLabel(row, fallback) : fallback;
  };
  const throttleAct = effectiveAct(a.throttle, 'main_fuel');
  const starterAct = effectiveAct(a.starter, 'starter');
  const oilPumpAct = effectiveAct(a.oil_pump, 'oil_pump');
  const propPitchAct = effectiveAct(a.prop_pitch, 'prop_pitch');
  const targetFor = purpose => coreOutput(purpose)?.id || '';
  // Always-present outputs (if hardware enabled)
  if (throttleAct) list.push({key:'throttle', target:targetFor('main_fuel'), label:outputName('main_fuel', 'Main Fuel Metering'), mode:isOnOff(throttleAct) ? 'relay':'pct'});
  if (starterAct) list.push({key:'starter', target:targetFor('starter'), label:outputName('starter', 'Starter'), mode:isOnOff(starterAct) ? 'relay':'pct'});
  if (coreOutput('starter_enable')) list.push({key:'starter_en', target:targetFor('starter_enable'), label:outputName('starter_enable', 'Starter Enable'), mode:'relay'});
  if (oilPumpAct) list.push({key:'oil_pump', target:targetFor('oil_pump'), label:outputName('oil_pump', 'Oil Pump'), mode:isOnOff(oilPumpAct) ? 'relay':'pct'});
  if (coreOutput('fuel_shutoff')) list.push({key:'fuel_sol', target:targetFor('fuel_shutoff'), label:outputName('fuel_shutoff', 'Main Fuel Shutoff'), mode:'relay'});
  if (coreOutput('igniter')) list.push({key:'igniter', target:targetFor('igniter'), label:outputName('igniter', 'Igniter'), mode:'relay', ignition:true});
  if (coreOutput('ab_igniter')) list.push({key:'igniter2', target:targetFor('ab_igniter'), label:outputName('ab_igniter', hasAB ? 'Afterburner Igniter' : 'Secondary Igniter'), mode:'relay', ignition:true});
  if (coreOutput('air_starter')) list.push({key:'airstarter_sol', target:targetFor('air_starter'), label:outputName('air_starter', 'Air Starter Valve'), mode:'relay'});
  if (coreOutput('cooling_fan')) list.push({key:'cool_fan', target:targetFor('cooling_fan'), label:outputName('cooling_fan', 'Cooling Fan'), mode:'relay'});
  if (coreOutput('scavenge_pump')) list.push({key:'oil_scavenge_pump', target:targetFor('scavenge_pump'), label:outputName('scavenge_pump', 'Oil Scavenge Pump'), mode:'relay'});
  if (coreOutput('bleed_valve')) list.push({key:'bleed_valve', target:targetFor('bleed_valve'), label:outputName('bleed_valve', 'Bleed Valve'), mode:'relay'});
  if (coreOutput('glow_plug')) {
    const glow = {key:'glow_plug', target:targetFor('glow_plug'), label:outputName('glow_plug', 'Glow Plug'), mode:'relay', ignition:true};
    list.push(glow);
    if (Number(a.glow_plug?.type) === 2 && Number(a.glow_plug?.fuel_pin ?? -1) >= 0) {
      const group = glow.label === 'Glow Plug' ? 'Wet Glow' : glow.label;
      Object.assign(glow, {group, label:group, help:'Starts heating and applies the configured pilot-fuel delay.'});
      for (const [component, label] of [['heat','Heater only'],['fuel','Pilot fuel only']])
        list.push({...glow, component, key:`@wet_glow_${component}`, target:`@wet_glow_${component}`,
          label:`${group} · ${label}`, choiceLabel:label, help:'Commands this part directly at its configured output level.'});
    }
  }
  const fuelPump2Act = effectiveAct(a.fuel_pump2, 'fuel_pump');
  if (fuelPump2Act) list.push({key:'fuel_pump2', target:targetFor('fuel_pump'), label:outputName('fuel_pump', 'Secondary / Auxiliary Fuel Pump'), mode:isOnOff(fuelPump2Act) ? 'relay':'pct'});
  if (propPitchAct) list.push({key:'prop_pitch', target:targetFor('prop_pitch'), label:outputName('prop_pitch', 'Propeller Pitch'), mode:isOnOff(propPitchAct) ? 'relay':'pct'});
  // AB outputs
  if (hasAB && coreOutput('ab_valve')) list.push({key:'ab_sol', target:targetFor('ab_valve'), label:outputName('ab_valve', 'Afterburner Fuel Valve'), mode:'relay'});
  const abPumpAct = effectiveAct(a.ab_pump, 'ab_pump');
  if (hasAB && abPumpAct) list.push({key:'ab_pump', target:targetFor('ab_pump'), label:outputName('ab_pump', 'Afterburner Fuel Metering'), mode:isOnOff(abPumpAct) ? 'relay':'pct'});
  (hwCfg.channel_registry?.outputs || []).forEach((c, i) => {
    if (!registryChannelInstalled(c) || String(c.mirror_of || '') || registryOutputCoreBound(c)) return;
    const relay = [4,11].includes(Number(c.driver));
    const ignition = ['igniter','ab_igniter','glow_plug'].includes(String(c.purpose || ''));
    const key = list.some(output => output.key === c.id) ? '#'+c.id : c.id;
    list.push({key, target:c.id, label:registryLabel(c, `Output ${i+1}`), mode:relay || ignition ? 'relay':'pct', ignition, actuator:64+i});
  });
  (hwCfg.variables || []).forEach((variable,index)=>list.push({key:variable.id,target:variable.id,label:variable.name,group:"Internal variables",mode:"pct",actuator:104+index,variable}));
  return list.map(meta => ({
    ...meta,
    actuator: meta.actuator ?? ACT_ENUM[meta.component ? 'glow_plug' : meta.key],
  }));
}

// ------ Dialog open / close ---------------------------------------------------------------------------------------------------------------------------------------------------------
let customLinks={};
function customNumbers(def={}){
  customLinks={};
  for(const [id,key,label] of [['dur','time_variable','Time (ms)'],['cond-val','threshold_variable','Threshold'],['stable-ms','stable_variable','Stable time (ms)']]){
    if(def[key])customLinks[key]=def[key];
    attachVariable(document.getElementById('cblk-'+id),customLinks,key,label,updateCustomCondPreview);
  }
  updateCustomCondPreview();
}
function openCustomBlockDialog(tab) {
  const count = Object.keys(hwCfg.custom_blocks || {}).length;
  if (count >= MAX_CUSTOM_BLOCKS) {
    alert(`Maximum custom blocks reached (${MAX_CUSTOM_BLOCKS}). Edit or remove an existing custom block before adding another.`);
    return;
  }
  _customDlgTab = tab;
  _cblkSteps    = [];
  _editingKey   = null;
  document.getElementById('cblk-dlg-title').textContent = 'New Custom Block';
  document.getElementById('cblk-confirm-btn').textContent = 'Add Block';
  document.getElementById('cblk-delete-btn').hidden = true;
  document.getElementById('cblk-label').value = '';
  document.getElementById('cblk-desc').value  = '';
  document.getElementById('cblk-type').value  = 'action';
  document.getElementById('cblk-dur').value   = 1000;
  document.getElementById('cblk-timeout-action').value = 'abort';
  document.getElementById('cblk-cond-val').value = 100;
  document.getElementById('cblk-cond-state').value = '1';
  document.getElementById('cblk-stable-ms').value = 0;
  document.getElementById('cblk-relative').checked = false;
  _buildCondSensorSelect(null);
  updateCustomBlockTypeUI();
  customNumbers();
  _renderStepRows();
  document.getElementById('custom-dlg').style.display = 'flex';
}

function editCustomBlock(key, tab) {
  const def = hwCfg.custom_blocks?.[key];
  if (!def) return;
  _customDlgTab = tab;
  _cblkSteps = JSON.parse(JSON.stringify(def.steps || []));
  _editingKey   = key;
  document.getElementById('cblk-dlg-title').textContent = 'Edit Custom Block';
  document.getElementById('cblk-confirm-btn').textContent = 'Update Block';
  document.getElementById('cblk-delete-btn').hidden = false;
  document.getElementById('cblk-label').value = def.label || '';
  document.getElementById('cblk-desc').value  = def.desc  || '';
  document.getElementById('cblk-type').value  = def.type  || 'action';
  document.getElementById('cblk-dur').value = def.type === 'while' ? ((def.timeout_ms ?? 10000) || 30000) : (def.duration_ms ?? 1000);
  document.getElementById('cblk-timeout-action').value = def.timeout_action || 'abort';
  document.getElementById('cblk-cond-val').value = def.condition?.value ?? 100;
  document.getElementById('cblk-cond-state').value = def.condition?.value === 0 ? '0' : '1';
  document.getElementById('cblk-stable-ms').value = def.condition?.stable_ms ?? 0;
  document.getElementById('cblk-relative').checked = !!def.condition?.relative_to_entry;
  _buildCondSensorSelect(def.condition?.source || def.condition?.sensor, def.condition?.exact_input);
  if (def.condition?.op) document.getElementById('cblk-cond-op').value = def.condition.op;
  updateCustomBlockTypeUI();
  customNumbers(def);
  _renderStepRows();
  document.getElementById('custom-dlg').style.display = 'flex';
}

function closeCustomBlockDialog() {
  document.getElementById('custom-dlg').style.display = 'none';
}

async function deleteCustomBlock() {
  const key = _editingKey;
  const def = hwCfg.custom_blocks?.[key];
  if (!def) return;
  const tabs = ['startup','shutdown','afterburner','ab-shut'];
  const placements = tabs.flatMap(tab => (hwCfg[seqKey(tab)] || []).flatMap((block, index) =>
    block === key ? [{tab, index}] : []));
  const count = placements.length;
  const summary = count ? ` This removes ${count} sequence ${count === 1 ? 'placement' : 'placements'}.` : '';
  if (!await OTDialog.confirm(`Delete "${def.label || key}"?${summary}`, {confirmText:'Delete block', danger:true})) return;
  for (const {tab,index} of placements.reverse()) removeBlockSlot(tab,index);
  delete hwCfg.custom_blocks[key];
  delete customBlocks[key];
  refreshCustomBlockDraft();
}

// ------ Condition sensor select ---------------------------------------------------------------------------------------------------------------------------------------------
function conditionSensor(sensors, id, exact) {
  if (!id) return;
  if (id === 'mavlink_throttle' && exact === false)
    return sensors.find(s => s.virtual && s.source === id);
  return sensors.find(s => !s.virtual && s.source === id) || (!exact && sensors.find(s =>
    s.key === id || (s.legacy && [s.legacy, s.legacy + '_main'].includes(id))));
}

function _buildCondSensorSelect(selectedKey, exact) {
  const sel = document.getElementById('cblk-cond-sensor');
  const sensors = getEnabledSensors();
  const selected = conditionSensor(sensors, selectedKey, exact);
  const missing = selectedKey && !selected
    ? `<option value="${sensors.some(s => s.key === selectedKey) ? '' : esc(selectedKey)}" selected>Missing input: ${esc(selectedKey)}</option>` : '';
  sel.innerHTML = sensors.length || missing
    ? missing + sensors.map(s => `<option value="${esc(s.key)}" ${s===selected?'selected':''}>${esc(s.label)}</option>`).join('')
    : '<option value="">No sensors enabled</option>';
  updateCustomCondUI();
}

function updateCustomCondUI() {
  const sensors = getEnabledSensors();
  const key = document.getElementById('cblk-cond-sensor').value;
  const s = sensors.find(s => s.key === key);
  const threshold = document.getElementById('cblk-cond-val');
  const op = document.getElementById('cblk-cond-op');
  const previous = op.value;
  const switchState = customConditionUsesSwitchState(sensors, s);
  threshold.step = s?.step ?? 'any';
  document.getElementById('cblk-cond-unit').textContent = s?.unit ? `(${s.unit})` : '';
  document.getElementById('cblk-cond-op-field').style.display = switchState ? 'none' : '';
  document.getElementById('cblk-cond-val-field').style.display = switchState ? 'none' : '';
  document.getElementById('cblk-cond-state-field').style.display = switchState ? '' : 'none';
  if (switchState) {
    op.innerHTML = '<option value="==">==</option>';
  } else {
    op.innerHTML =
      `<option value="<">&lt;</option><option value=">">&gt;</option><option value="<=">&lt;=</option><option value=">=">&gt;=</option>` +
      (s?.bool ? '<option value="==">==</option>' : '');
    if (s?.bool) threshold.step = 'any';
  }
  if ([...op.options].some(option => option.value === previous)) op.value = previous;
  updateCustomCondPreview();
}

function customConditionUsesSwitchState(sensors, sensor) {
  if (!sensor?.bool || document.getElementById('cblk-relative').checked) return false;
  const saved = hwCfg.custom_blocks?.[_editingKey]?.condition;
  if (saved && conditionSensor(sensors, saved.source || saved.sensor, saved.exact_input) === sensor)
    return saved.op === '==' && [0,1].includes(saved.value);
  return true;
}

function updateCustomCondPreview() {
  window.OTVariableLinks?.(document.getElementById('custom-dlg'),hwCfg.variables,true);
  const sensors = getEnabledSensors();
  const sKey = document.getElementById('cblk-cond-sensor').value;
  const s    = sensors.find(s => s.key === sKey);
  const op   = document.getElementById('cblk-cond-op').value;
  const val  = variableName(customLinks.threshold_variable)||document.getElementById('cblk-cond-val').value;
  const prev = document.getElementById('cblk-cond-preview');
  if (s) {
    prev.style.display = '';
    const state = document.getElementById('cblk-cond-state').value === '1' ? 'ON' : 'OFF';
    const quantity = document.getElementById('cblk-relative').checked ? `change in ${s.label}` : s.label;
    prev.textContent = customConditionUsesSwitchState(sensors, s) ? `Wait until ${s.label} is ${state}` :
      `Wait until ${quantity} ${op} ${val}${s.unit ? ' ' + s.unit : ''}`;
  } else {
    prev.style.display = 'none';
  }
}

// ------ Type UI visibility ------------------------------------------------------------------------------------------------------------------------------------------------------------
function updateCustomBlockTypeUI() {
  const type = document.getElementById('cblk-type').value;
  // Steps section: visible for action and while (while can also have steps on completion)
  document.getElementById('cblk-steps-section').style.display   = type !== 'wait' ? '' : 'none';
  document.getElementById('cblk-cond-section').style.display    = type === 'while' ? '' : 'none';
  document.getElementById('cblk-timer-section').style.display   = type !== 'action' ? '' : 'none';
  document.getElementById('cblk-timeout-action-wrap').style.display = type === 'while' ? '' : 'none';
  document.getElementById('cblk-timer-label').textContent =
    type === 'wait' ? 'Duration (ms)' : 'Timeout (ms)';
  document.getElementById('cblk-dur').min = type === 'while' ? 1 : 100;
  if (type === 'while') updateCustomCondPreview();
}

// ------ Steps list ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
function _renderStepRows() {
  const acts = getEnabledActuators();
  const container = document.getElementById('cblk-outputs');
  const empty     = document.getElementById('cblk-outputs-empty');
  container.innerHTML = '';
  _cblkSteps.forEach((step, i) => {
    const row = document.createElement('div');
    row.className = 'cblk-output-row';
    const isDelay = step.type === 'delay_ms';
    if (isDelay) {
      row.innerHTML = `
        <button type="button" class="step-grip"></button>
        <span class="cblk-step-badge" style="background:rgba(0,240,160,0.1);color:var(--green);border:1px solid rgba(0,240,160,0.3)">DELAY</span>
        <input type="number" min="10" max="600000" step="50" value="${step.val??500}"
          oninput="updateStepVal(${i},+this.value)" placeholder="ms" aria-label="Delay (ms)">
        <span style="font-size:.8rem;color:var(--dim);align-self:center">ms</span>
        <button class="cblk-rm-btn" aria-label="Remove step ${i+1}" onclick="removeStep(${i})">×</button>`;
    } else {
      const act = acts.find(a => step.target ? a.target === step.target : a.key === step.act);
      const mode = act?.mode ?? 'relay';
      const missingKey = step.target || step.act;
      const missing = !act && missingKey
        ? `<option value="${esc(step.act || missingKey)}" data-target="${esc(step.target || missingKey)}" selected>Missing output: ${esc(missingKey)}</option>` : '';
      const actOpts = missing + acts.map(a =>
        `<option value="${esc(a.key)}" data-target="${esc(a.target || '')}" ${a===act?'selected':''}>${esc(a.label)}</option>`
      ).join('');
      const valCtrl = mode === 'relay'
        ? `<select onchange="updateStepVal(${i},+this.value)" aria-label="Output state">
             <option value="1" ${step.val?'selected':''}>ON</option>
             <option value="0" ${!step.val?'selected':''}>OFF</option>
           </select>`
        : `<input type="number" min="${act?.variable?.minimum??0}" max="${act?.variable?.maximum??100}" step="${act?.variable?'any':5}" value="${act?.variable?actionDisplayValue({target:act.target},(step.val??50)/100):step.val??50}"
             oninput="updateStepVal(${i},+this.value)" placeholder="${esc(act?.variable?'':'%')}" aria-label="Output value">
           <span style="font-size:.8rem;color:var(--dim);align-self:center">${esc(act?.variable?'':'%')}</span>`;
      row.innerHTML = `
        <button type="button" class="step-grip"></button>
        <span class="cblk-step-badge" style="background:rgba(56,200,255,0.1);color:var(--blue);border:1px solid rgba(56,200,255,0.3)">SET</span>
        <span style="flex:1;min-width:0"><select aria-label="Output device" onchange="updateStepAct(${i},this.value)" style="width:100%">${actOpts}</select></span>
        ${valCtrl}
        <button class="cblk-rm-btn" aria-label="Remove step ${i+1}" onclick="removeStep(${i})">×</button>`;
    }
    const [moves,badge]=row.children;
    const remove=row.lastElementChild;
    const header=document.createElement('div');
    header.className='step-head';
    badge.prepend((i+1)+' · ');
    header.append(badge,moves,remove);
    moves.hidden=_cblkSteps.length<2;
    row.prepend(header);
    OTStepGrip(row,_cblkSteps,i,_renderStepRows);
    if(!isDelay)row.children[1].className='step-output';
    attachVariable(row.querySelector('input[type=number]'),step,'value_variable',isDelay?'Delay (ms)':'Output value',()=>{});
    container.appendChild(row);
  });
  window.OTVariableLinks?.(container,hwCfg.variables,true);
  empty.style.display = _cblkSteps.length ? 'none' : '';
}

function addCustomStep(type) {
  if (_cblkSteps.length >= MAX_CUSTOM_STEPS) {
    alert(`Maximum custom steps reached (${MAX_CUSTOM_STEPS}).`);
    return;
  }
  if (type === 'delay_ms') {
    _cblkSteps.push({type:'delay_ms', val:500});
  } else {
    const acts = getEnabledActuators();
    if (!acts.length) { alert('No actuators enabled in hardware configuration.'); return; }
    _cblkSteps.push({type:'set_act', act: acts[0].key, target: acts[0].target || undefined, val: acts[0].mode === 'relay' ? 1 : 50});
  }
  _renderStepRows();
}
function removeStep(i) {
  _cblkSteps.splice(i, 1);
  _renderStepRows();
}
function updateStepAct(i, key) {
  const acts = getEnabledActuators();
  const act  = acts.find(a => a.key === key);
  _cblkSteps[i] = {type:'set_act', act: key, target: act?.target || undefined, val: act?.mode === 'relay' ? 1 : 50};
  _renderStepRows();
}
function updateStepVal(i, val) {
  const step = _cblkSteps[i];
  const meta = sideActionMeta(step);
  step.val = meta?.variable ? 100*actionStoredValue(step,val) : val;
}

// ------ Build runtime block def from raw stored def ---------------------------------------------------------------------------------
function buildRuntimeBlockDef(key, def) {
  const badgeMap = {action:'badge-action', wait:'badge-wait', while:'badge-while'};
  const sensors  = getEnabledSensors();
  const acts     = getEnabledActuators();
  let condFn = null;
  if (def.condition) {
    const s = conditionSensor(sensors, def.condition.source || def.condition.sensor, def.condition.exact_input);
    const sLabel = s ? s.label : `Missing input: ${def.condition.source || def.condition.sensor}`;
    const unit   = s?.unit ?? '';
    const timeoutMs = (def.timeout_ms ?? 10000) || 30000;
    const quantity = def.condition.relative_to_entry ? `Change in ${sLabel}` : sLabel;
    const hold = def.stable_variable||def.condition.stable_ms > 0 ? ` for ${variableName(def.stable_variable)||def.condition.stable_ms} ms` : '';
    const switchState = s?.bool && !def.condition.relative_to_entry && def.condition.op === '==' && [0,1].includes(def.condition.value);
    const comparison = switchState ? `${sLabel} is ${def.condition.value === 1 ? 'ON' : 'OFF'}` :
      `${quantity} ${def.condition.op} ${variableName(def.threshold_variable)||def.condition.value}${unit ? ' '+unit : ''}`;
    condFn = () => `${comparison}${hold} · ${variableName(def.time_variable)||timeoutMs} ms timeout`;
  } else if (def.type === 'wait') {
    condFn = () => `${variableName(def.time_variable)||(def.duration_ms??1000)} ms`;
  }
  const rawSteps = def.type === 'wait' ? [] : (def.steps || []);
  const stepLines = rawSteps.map((s, idx) => {
    if (s.type === 'delay_ms') return `${idx+1}. DELAY ${variableName(s.value_variable)||s.val} ms`;
    const a = acts.find(a => s.target ? a.target === s.target : a.key === s.act);
    const valStr = variableName(s.value_variable) || (a?.variable ? actionDisplayValue({target:a.target},s.val/100) : a?.mode === 'relay' ? (s.val ? 'ON' : 'OFF') : `${s.val}%`);
    return `${idx+1}. SET ${a?.label ?? ('Missing output: ' + (s.target || s.act))} -> ${valStr}`;
  });
  const fullDesc = [def.desc, ...stepLines].filter(Boolean).join('\n');
  return {
    label: def.label,
    type: def.type,
    badgeClass: badgeMap[def.type] || 'badge-action',
    condition: condFn,
    timeout_action: def.type === 'while' ? (def.timeout_action || 'abort') : null,
    desc: fullDesc || def.label,
    params: [],
    _custom: true,
    _def: def,
  };
}

// ------ Confirm (add / update) ------------------------------------------------------------------------------------------------------------------------------------------------
function confirmCustomBlock() {
  if (!_editingKey && (hwCfg[seqKey(_customDlgTab)] || []).length >= 32) {
    OTDialog.alert('32 blocks used. Add a start or end action to an existing block, or remove a block.');
    return;
  }
  const label = document.getElementById('cblk-label').value.trim();
  if (!label) { alert('Enter a block name.'); return; }
  const type = document.getElementById('cblk-type').value;
  const desc = document.getElementById('cblk-desc').value.trim();
  const bytes=value=>new TextEncoder().encode(value).length;
  if(bytes(label)>MAX_CUSTOM_LABEL_LEN||bytes(desc)>MAX_CUSTOM_DESC_LEN){alert(`Shorten the block name to ${MAX_CUSTOM_LABEL_LEN} UTF-8 bytes and description to ${MAX_CUSTOM_DESC_LEN} UTF-8 bytes. Accented characters and symbols can use more than one byte.`);return;}
  if (!_editingKey && Object.keys(hwCfg.custom_blocks || {}).length >= MAX_CUSTOM_BLOCKS) {
    alert(`Maximum custom blocks reached (${MAX_CUSTOM_BLOCKS}). Edit or remove an existing custom block before adding another.`);
    return;
  }
  if (_cblkSteps.length > MAX_CUSTOM_STEPS) {
    alert(`Custom blocks can contain at most ${MAX_CUSTOM_STEPS} steps.`);
    return;
  }
  if (type === 'action' && _cblkSteps.length === 0) {
    alert('Add at least one step (Set Actuator or Delay) before saving an action block.');
    return;
  }

  const rawDef = { label, type, desc };
  if(type!=='action'&&customLinks.time_variable)rawDef.time_variable=customLinks.time_variable;
  const duration = document.getElementById('cblk-dur');
  const durationMs = duration.valueAsNumber;
  if (type !== 'action' && (!Number.isInteger(durationMs) || durationMs < Number(duration.min) || durationMs > Number(duration.max))) {
    alert(`Enter a whole number of milliseconds from ${duration.min} to ${duration.max} for the ${type === 'while' ? 'timeout' : 'duration'}.`);
    return;
  }
  if (type !== 'wait') rawDef.steps = JSON.parse(JSON.stringify(_cblkSteps));

  if (type === 'while') {
    const sKey = document.getElementById('cblk-cond-sensor').value;
    const sensors = getEnabledSensors();
    const selectedSensor = sensors.find(s => s.key === sKey);
    if (!selectedSensor) { alert('Select a fitted sensor for the condition.'); return; }
    const switchState = customConditionUsesSwitchState(sensors, selectedSensor);
    if(!switchState&&customLinks.threshold_variable)rawDef.threshold_variable=customLinks.threshold_variable;
    if(customLinks.stable_variable)rawDef.stable_variable=customLinks.stable_variable;
    const threshold = switchState ? Number(document.getElementById('cblk-cond-state').value) :
      document.getElementById('cblk-cond-val').valueAsNumber;
    if (!Number.isFinite(threshold)) {
      alert('Enter a numeric threshold for the condition.');
      return;
    }
    const stable = document.getElementById('cblk-stable-ms');
    const stableMs = stable.valueAsNumber;
    if (!Number.isInteger(stableMs) || stableMs < Number(stable.min) || stableMs > Number(stable.max)) {
      alert(`Enter a whole number of milliseconds from ${stable.min} to ${stable.max} for the stable time.`);
      return;
    }
    if (stableMs > durationMs) { alert('Stable time must fit within the condition timeout.'); return; }
    rawDef.condition = {
      sensor: sKey,
      op:     document.getElementById('cblk-cond-op').value,
      value: threshold,
      stable_ms: stableMs,
      relative_to_entry: document.getElementById('cblk-relative').checked,
    };
    if (selectedSensor?.source) rawDef.condition.source = selectedSensor.source;
    if (selectedSensor.virtual) rawDef.condition.exact_input = false;
    else if (hwCfg.channel_registry?.inputs?.some(input => input.id === selectedSensor.source)) rawDef.condition.exact_input = true;
    rawDef.timeout_ms      = durationMs;
    rawDef.timeout_action  = document.getElementById('cblk-timeout-action').value;
  } else if (type === 'wait') {
    rawDef.duration_ms = durationMs;
  }

  const key = _editingKey || ('custom_' + Date.now());
  if (!hwCfg.custom_blocks) hwCfg.custom_blocks = {};
  hwCfg.custom_blocks[key] = rawDef;
  customBlocks[key] = buildRuntimeBlockDef(key, rawDef);

  if (!_editingKey) {
    const sk = seqKey(_customDlgTab);
    if (!hwCfg[sk]) hwCfg[sk] = [];
    hwCfg[sk].push(key);
  }

  refreshCustomBlockDraft();
}

function refreshCustomBlockDraft() {
  closeCustomBlockDialog();
  populateAddSelects();
  markSequenceDirty('Sequence edited — save to apply');
  renderAllTabsWithLiveIdle();
}

// ------ Sequence validation ------------------------------------------------------------------------------------------------------------------------------------------------------------
function startupOilCommanded(hw) {
  return ['startup_enter_actions','startup_exit_actions'].some(key =>
    (hw[key] || []).flat().some(action => action.value > 0 && sideActionMeta(action)?.key === 'oil_pump'));
}

function _validateSequence(blocks) {
  const warnings = [];
  const has = b => blocks.includes(b);
  if (actuatorEnabled('oil_pump') && !has('OilPrime') && !has('OilPumpOn') && !startupOilCommanded(hwCfg)) {
    warnings.push('No startup oil pump command. Verify pre-lubrication before ignition if required.');
  }
  // FuelOpen before StarterSpin risks unspun fuel ingestion
  if (has('FuelOpen') && has('StarterSpin')) {
    const fuelIdx   = blocks.indexOf('FuelOpen');
    const startIdx  = blocks.indexOf('StarterSpin');
    if (fuelIdx < startIdx) {
      warnings.push('Main Fuel Shutoff opens before Set Starter. Check airflow before admitting fuel.');
    }
  }
  return warnings;
}
