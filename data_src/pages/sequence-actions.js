// One command model feeds both expanded blocks and the final-state recap.
// Commands describe requested logical states, not measured electrical feedback.
function resolveSequenceActions(tab, sequence) {
  const acts=getEnabledActuators(), ignition=new Set();
  const byKey=key=>acts.find(a=>a.key===key), byId=id=>acts.find(a=>a.target===id);
  const param=(name,key,fallback)=>paramVals[name+'.'+key]??fallback;
  return sequence.map((name,index)=>{
    const rows=[];
    const source=k=>variableName(hwCfg[waitInputSeqKey(tab)]?.[index]?.param_variables?.[k]);
    const write=(meta,value,phase='entry',note='')=>{
      if(!meta)return;
      rows.push({meta,value,phase,note});
      for(const output of hwCfg.channel_registry?.outputs||[]){
        if(!registryChannelInstalled(output) || output.mirror_of!==meta.target)continue;
        rows.push({meta:{target:output.id,key:output.id,label:output.name||output.id,
          purpose:output.purpose,mode:[4,11].includes(Number(output.driver))?'relay':'pct'},
          value,phase,note:`Follows “${meta.label}”`});
      }
      if(meta.ignition){if(Number(value)>0)ignition.add(meta.target);else if(Number(value)===0)ignition.delete(meta.target);}
    };
    const set=(key,value,phase,note)=>write(byKey(key),value,phase,note);
    const selected=()=>{
      const id=hwCfg[deviceTargetSeqKey(tab)]?.[index];
      if(id)return byId(id);
      if(isIgnitionBlock(name))return byKey(['igniter','igniter2','glow_plug'][Number(hwCfg[ignitionTargetSeqKey(tab)]?.[index]??0)]);
      return byId(registryOutputPurpose(BLOCK_OUTPUT_PURPOSES[name]?.[0])?.id);
    };
    const clearIgnition=()=>{for(const id of [...ignition])write(byId(id),0,'exit','Release ignition energized by this sequence');};
    if(BLOCK_OUTPUT_PURPOSES[name]){
      let value=/(?:Off|Close)$/.test(name)?0:1;
      if(name==='OilPumpOn')value=source(0)||Number(param(name,'oil_pump_on_pct',100))/100;
      if(name==='ThrottleSet')value=source(0)||Number(param(name,'throttle_set_pct',10))/100;
      if(name==='FuelPump2Set')value=source(0)||Number(param(name,'fp2_demand_pct',0))/100;
      if(name==='FuelPumpRamp')value=source(0)||Number(param(name,'fp2_start_pct',0))/100;
      write(selected(),value);
    }
    if(name==='OilPrime'){
      set('oil_pump',sensorEnabled('oil_press')&&hwCfg.controllers?.oil_loop?`Pressure control: ${source(0)||param(name,'startup_oil_demand',2.5)} bar`:source(1)||Number(param(name,'startup_oil_pct',80))/100,'during','Build oil pressure before ignition; Bench Mode or bypassed feedback uses the configured fixed pump duty');
      if(param(name,'oil_prime_use_scavenge',false))set('oil_scavenge_pump',1);
    }
    if(name==='StarterSpin'){set('starter',source(0)||Number(param(name,'starter_demand',60))/100,'during','Ramps to configured demand');set('starter_en',1);}
    if(name==='FuelPumpIdle'||name==='ModifiedIdle'){
      const minimum=cfg?.throttle?.fuel_pump_min_pct??0;
      const maximum=cfg?.throttle?.idle_max_pct??50;
      const input=registryInputPurpose('idle')||hwCfg.sensors?.idle_input?.enabled;
      set('throttle',(input?`${minimum}–${maximum}% (idle input)`:`${name==='ModifiedIdle'?minimum:maximum}% (fixed)`)+(name==='ModifiedIdle'?' × '+param(name,'modified_idle_multiplier',1):''),'during','Temporary startup command');
    }
    if(name==='Spool')set('throttle',Number(cfg?.throttle?.fuel_pump_min_pct??0)/100);
    if(name==='ImmediateCut')for(const key of ['throttle','fuel_sol','igniter','igniter2','glow_plug','starter','starter_en','fuel_pump2','ab_sol','ab_pump'])set(key,0);
    if(name==='ABIgnite'){
      if(cfg.afterburner?.use_torch??true)set('throttle',`+${Number(cfg.afterburner?.torch_spike_pct??30)}% ignition offset`,'during','Temporary offset; normal demand remains separately controlled');
      if(cfg.afterburner?.use_igniter)set('igniter2',1,'during');
    }
    const ref=window.OTControllerTiming?.parse(name),rule=ref&&(cfg.rules||[]).find(r=>Number(r.controller_id)===ref.id);
    if(rule&&rule.enabled!==false&&OTControllerTiming.selected(rule,ref)){
      write(byId(rule.target),ref.on?`Controlled by “${rule.name}”`:Number((hwCfg.channel_registry?.outputs||[]).find(c=>c.id===rule.target)?.safe_demand??0));
      if(rows.length)rows[rows.length-1].controller=ref.on?rule.controller_id:null;
    }
    const side=phase=>{for(const action of hwCfg[actionKey(tab,phase)]?.[index]||[])
      if(action.enabled!==false)write(sideActionMeta(action),variableName(action.value_variable)||Number(action.value)||0,phase==='enter'?'entry':'exit','Added side action');};
    side('enter');
    // Firmware reasserts the protective cut after entry side actions.
    if(name==='ImmediateCut')for(const key of ['throttle','fuel_sol','igniter','igniter2','glow_plug','starter','starter_en','fuel_pump2','ab_sol','ab_pump']){
      const meta=byKey(key);
      if(meta){for(let i=rows.length-1;i>=0;i--)if(rows[i].meta.target===meta.target && rows[i].phase==='entry')rows.splice(i,1);set(key,0);}
    }
    const custom=hwCfg.custom_blocks?.[name];
    if(custom&&custom.type!=='wait')for(const step of custom.steps||[]){
      if(step.type==='set_act'){
        const meta=step.target?byId(step.target):byKey(step.act);
        write(meta,variableName(step.value_variable)||(meta?.mode==='pct'?Number(step.val)/100:Number(step.val)),'during','Custom step');
      }
    }
    if(name==='FuelPulse')write(selected(),0,'exit');
    if(name==='FuelPumpRamp')write(selected(),Number(param(name,'fp2_end_pct',80))/100,'exit','Ramp end');
    if(name==='ABIgnite'){
      // Removing an additive offset is not a command to turn the fuel pump off.
      if(cfg.afterburner?.use_torch??true)set('throttle','Ignition offset removed','exit');
    }
    if(name==='Spool'){
      if(param(name,'spool_cut_starter_on_exit',true))set('starter',0,'exit');
      if(param(name,'spool_cut_starter_en_on_exit',true))set('starter_en',0,'exit');
    }
    if(name==='OilPrime'&&param(name,'oil_prime_use_scavenge',false))set('oil_scavenge_pump',0,'exit');
    if(name==='ABFlameConfirm'||name==='FlameConfirm'&&param(name,'flame_turn_off_igniter',true))clearIgnition();
    if(name==='SafetyHold'){
      if(param(name,'safety_turn_off_starter',true))set('starter',0,'exit');
      if(param(name,'safety_turn_off_starter_en',true))set('starter_en',0,'exit');
      if(param(name,'safety_turn_off_igniter',true))clearIgnition();
    }
    if(name==='CooldownSpin'){
      if(param(name,'cooldown_use_starter',true)){
        set('starter',Number(param(name,'cooldown_starter_pct',40))/100,'during','After ignition attempt or recorded heat; skipped in Bench Mode');set('starter_en',1,'during');
        set('starter',0,'exit');set('starter_en',0,'exit');
      }
      if(param(name,'cooldown_use_oil_pump',true)){
        set('oil_pump',sensorEnabled('oil_press')?`Pressure control: ${param(name,'cooldown_oil_pressure_bar',2)} bar`:Number(param(name,'cooldown_oil_pct',30))/100,'during','After ignition attempt or recorded heat; skipped in Bench Mode');
        if(!param(name,'cooldown_keep_oil_on_exit',false))set('oil_pump',0,'exit');
      }
      if(param(name,'cooldown_use_scavenge',false)){
        set('oil_scavenge_pump',1,'during');set('oil_scavenge_pump',0,'exit');
      }
    }
    if(name==='FinalStop'){
      set('oil_pump',0,'during','After shaft-stop condition or timeout');
      if(Number(param(name,'oil_scavenge_ms',0))>0)set('oil_scavenge_pump',1,'during','Configured extra scavenge period');
      set('oil_scavenge_pump',0,'exit');
    }
    side('exit');
    if(name==='ImmediateCut'){
      const hazardous=new Set(['main_fuel','fuel_shutoff','fuel_pump','pilot_fuel','igniter','ab_igniter','ab_valve','ab_pump','glow_plug','starter','starter_enable','air_starter']);
      for(const output of hwCfg.channel_registry?.outputs||[]){
        if(!registryChannelInstalled(output) || !hazardous.has(output.purpose))continue;
        const meta=byId(output.id)||{target:output.id,key:output.id,label:output.name||output.id,purpose:output.purpose,mode:[4,11].includes(Number(output.driver))?'relay':'pct'};
        for(let i=rows.length-1;i>=0;i--)if(rows[i].meta.target===meta.target)rows.splice(i,1);
        write(meta,0,'entry','Protective shutdown cut');
      }
    }
    return rows;
  });
}

function sequenceActionValue(meta,value) {
  if(typeof value==='string')return value;
  if(meta.variable)return String(actionDisplayValue(meta,value));
  if(meta.mode==='pct')return `${Math.round(value*100)}%`;
  return (['fuel_sol','airstarter_sol','ab_sol','bleed_valve','drain_valve'].includes(meta.key)||['fuel_shutoff','air_starter','ab_valve','bleed_valve','drain_valve'].includes(meta.purpose))?value>=.5?'OPEN':'CLOSED':value>=.5?'ON':'OFF';
}

function refreshStarterRampPreviews(tab) {
  const list = document.getElementById('list-' + tab);
  if (!list?.querySelector('[data-starter-ramp-preview]')) return;
  const sequence = hwCfg[seqKey(tab)] || [];
  const commands = resolveSequenceActions(tab, sequence);
  let demand = tab === 'startup' ? 0 : null;
  let previous = null;

  sequence.forEach((name, index) => {
    const card = list.children[index];
    const preview = card?.querySelector('[data-starter-ramp-preview]');
    const starterWrites = commands[index].filter(row => row.meta.key === 'starter');
    if (!preview) {
      // Other blocks can replace the starter demand or hand it to a controller.
      if (starterWrites.length) {
        previous = null;
        demand = null;
      } else if (previous && name === 'TimedDelay') {
        if(hwCfg[waitInputSeqKey(tab)]?.[index]?.time_variable)previous.variable=true;
        else previous.elapsed += Number(timedDelayValue(tab, index));
      } else if (previous && BLOCKS[name]?.type !== 'action') {
        previous.variable = true;
      }
      return;
    }

    const action = hwCfg[actionKey(tab, 'enter')][index][0];
    const warning = card.querySelector('[data-starter-ramp-warning]');
    if(action.ramp_variable||action.value_variable){
      previous=demand=null;
      preview.textContent='Uses the variable value at the start of this step.';
      card.querySelector('[data-starter-ramp-previous]').hidden=warning.hidden=true;
      return;
    }
    const target = (Number(action.value) || 0) * 100;
    const duration = Math.max(0, Number(action.transition_ms) || 0);
    const details = [];
    let remaining = 0;
    if (previous) {
      if (previous.duration && previous.from !== previous.target) {
        remaining = Math.max(0, previous.duration - previous.elapsed);
      }
      demand = previous.target;
      if (remaining) {
        demand = previous.variable || previous.from === null ? null
          : previous.target + (previous.from - previous.target) * remaining / previous.duration;
      }
    }

    if (demand !== null) {
      details.push(`Start ≈${seqRound(demand)}%`);
      if (duration) {
        const rate = (target - demand) * 1000 / duration;
        const roundedRate = seqRound(rate);
        details.push(`Rate ${Number(roundedRate) > 0 ? '+' : ''}${roundedRate} pp/s`);
      }
    } else if (remaining && previous.variable) {
      details.push('Start depends on the preceding wait');
    } else {
      details.push('Starts at current demand');
    }

    const overlap = remaining > 0 && !previous.variable;
    const previousLine = card.querySelector('[data-starter-ramp-previous]');
    previousLine.hidden = !previous;
    previousLine.style.color = overlap ? 'var(--yellow)' : '';
    if (previous) {
      previousLine.textContent = `Previous target ${seqRound(previous.target)}%` +
        (previous.duration ? ` over ${seqRound(previous.duration / 1000)} s` : '') +
        (overlap ? ` · ≈${seqRound(remaining / 1000)} s left` : '');
    }
    preview.textContent = details.join(' · ');
    if (overlap) warning.textContent = `Ramp overlap · ≈${seqRound(remaining / 1000)} s left`;
    warning.hidden = !overlap;
    card.querySelector('[data-starter-ramp-explanation]').hidden = !overlap;

    // Only a single starter write on this card gives the following card a
    // reliable target. A disabled primary action contributes no write.
    if (action.enabled === false || starterWrites.length !== 1) {
      previous = null;
      demand = null;
    } else {
      previous = {from:demand, target, duration, elapsed:0, variable:false};
    }
  });
}

function buildResolvedActionsHtml(name,index,tab) {
  if((BLOCK_OUTPUT_PURPOSES[name] && !['FuelPulse','FuelPumpRamp'].includes(name)) || name==='SetOutput' || OTControllerTiming.parse(name))return '';
  const sequence=hwCfg[seqKey(tab)]||[];
  const rows=resolveSequenceActions(tab,sequence)[index]||[];
  if(!rows.length)return '';
  const phases={entry:'On entry',during:'While this block runs',exit:'On exit'};
  return `<div class="sequence-actions" aria-label="Commands in this block"><div class="cfg-title">Commands in this block</div>${Object.entries(phases).map(([phase,label])=>{
    const actions=rows.filter(row=>row.phase===phase);
    return actions.length?`<div class="sequence-action-phase">${label}</div><div class="sequence-action-grid">${actions.map(row=>`<div class="sequence-action-card"><span class="block-badge badge-action">ACTION</span><strong>${esc(row.meta.label)}</strong><span class="sequence-action-value">${esc(sequenceActionValue(row.meta,row.value))}</span>${row.note?`<small>${esc(row.note)}</small>`:''}</div>`).join('')}</div>`:'';
  }).join('')}<p class="block-desc">Commands shown here are built into this block; they are not measured output feedback.${name==='ImmediateCut'?' Oil pumping is retained during rotor slowdown; this block does not command it OFF.':''}</p></div>`;
}
