// The same active-loop selection drives inline and save-dialog warnings.
// Retained legacy values and disabled/missing controllers have no authority.
function configuredOilPressureLoops() {
  return (hwCfg.oil_loops || []).flatMap((loop,index)=>{
    if (loop.enabled !== true) return [];
    const pump = controllerOutputs('oil_pump').find(row=>String(row.id)===String(loop.pump_output));
    const pressure = controllerInputs('oil_pressure').find(row=>String(row.id)===String(loop.pressure_input));
    return pump && pressure ? [{loop,index,pump,pressure}] : [];
  });
}
function activeOilPressureLoops() {
  return hwCfg.controllers?.oil_loop===true ? configuredOilPressureLoops() : [];
}
function oilPressureControlOwnsProtection() {
  return hwCfg.controllers?.oil_loop===true && controllerOutputs('oil_pump').length>0 && controllerInputs('oil_pressure').length>0;
}
// OT_CONTROLLERS_ONLY_BEGIN
function oilWarningCentiBar(value) {
  // Hardware stores these settings as integer centibar after float32 parsing.
  // Match that representation, including values typed between UI step points.
  return Math.max(0,Math.min(2000,Math.trunc(Math.fround(Math.fround(Number(value))*100))));
}
function oilPressureTargetWarnings() {
  return activeOilPressureLoops().flatMap(({loop,index,pump})=>{
    if (!(Number(loop.low_pressure_response ?? 2)>0)) return [];
    const target = oilWarningCentiBar(loop.target_bar ?? 2.5);
    const variable = (hwCfg.variables || []).find(v=>v.id===loop.target_variable);
    const minimumCenti = Number(loop.target_source)===4 && variable ? oilWarningCentiBar(variable.minimum) :
      Number(loop.target_source || 0)===0 ? target : Math.min(target,oilWarningCentiBar(loop.target_high_bar ?? target/100));
    const minimum = minimumCenti/100, limit = oilWarningCentiBar(loop.low_pressure_bar ?? 1)/100;
    if (!(limit>0 && minimum<limit)) return [];
    const targetDescription = Number(loop.target_source)===4 && variable ? ' pressure variable can reach '+minimum+' bar, below' : ' running pressure target ('+minimum+' bar) is below';
    return [{index, msg:controllerChannelName(pump)+targetDescription+' its enabled low-pressure limit ('+limit+' bar).',
      links:[{url:'/controllers.html#oil-loop-controller-'+index,label:'Open '+controllerChannelName(pump)+' pressure target'},
             {url:'/safety.html#oil-loop-protection-'+index,label:'Open '+controllerChannelName(pump)+' low-pressure protection'}]}];
  });
}
// Gradual fuel reduction must act before the shutdown it is meant to avoid.
// N1 and N2 have their own checks with the shaft limits.
function lateFuelReductionWarnings(settings) {
  const throttle=settings.throttle || {}, safety=settings.safety || {};
  const hasTot=hasRegistryInput('tot'),hasTit=hasRegistryInput('tit');
  const tit=hasTit&&(Number(safety.egt_source || 0)===2||!hasTot);
  return [
    ['egt','Temperature',hasTot||hasTit,'c',!!hwCfg.safety?.overtemp,tit?safety.tit_limit_c:settings.engine?.tot_limit],
    ['p1','Pressure 1',hasRegistryInput('p1_pressure'),'bar',!!safety.p1_trip_enabled,safety.p1_trip_bar],
    ['p2','Pressure 2',hasRegistryInput('p2_pressure'),'bar',!!safety.p2_trip_enabled,safety.p2_trip_bar],
    ['torque','Torque',hasRegistryInput('torque'),'nm',!!safety.torque_trip_enabled,safety.torque_trip_nm]
  ].filter(([id,,fitted,unit,shutdown,limit])=>{
    const start=Number(throttle[`pullback_${id}_soft_${unit}`]),full=Number(throttle[`pullback_${id}_hard_${unit}`]);
    return fitted&&shutdown&&throttle['pullback_'+id]&&Number(limit)>0&&(start>=Number(limit)||full>Number(limit));
  }).map(([id,name])=>({key:`warn-${id}-pullback-trip`,
    msg:`${name} fuel reduction starts or reaches its full effect too late: the shutdown limit comes first. Set both reduction points below the shutdown limit.`}));
}
function preStartTemperatureWarning(settings) {
  if (!hwCfg.safety?.hot_start) return null;
  const hasTot=hasRegistryInput('tot'),hasTit=hasRegistryInput('tit');
  const preference=Number(settings.safety?.egt_source || 0);
  const source=preference===1&&hasTot?1:preference===2&&hasTit?2:hasTot?1:hasTit?2:0;
  if (!source) return null;
  const startup=settings.sequence?.startup || {};
  let trip=0,kind='normal';
  if (startup.startup_egt_guard_enabled) {
    if(startup.startup_egt_immediate_enabled){trip=Number(startup.startup_egt_limit_c)||0;kind='immediate';}
    else if(startup.startup_egt_dwell_enabled){trip=Number(startup.startup_egt_dwell_c)||0;kind='dwell';}
  } else if (hwCfg.safety?.overtemp) trip=Number(source===1?settings.engine?.tot_limit:settings.safety?.tit_limit_c)||0;
  const preStart=Number(startup.pre_start_egt_limit_c)||0;
  if (!(preStart>0 && trip>0 && preStart>=trip)) return null;
  return {kind,msg:kind==='dwell'
    ? 'Pre-Start EGT Maximum is at/above the enabled sustained-startup threshold. A start may enter its timed temperature guard immediately; review both limits and the allowed time.'
    : 'Pre-Start EGT Maximum is at/above the enabled startup shutdown limit. A start may begin at its shutdown threshold; review both settings.'};
}
function hasStartupWarningStep(name) { return (hwCfg.startup_seq || []).includes(name); }

// ── Cross-parameter inline validation warnings ────────────────
// Called after renderForm() and after any field edit.
// Reads values directly from the form inputs so they stay in sync.
const INLINE_WARNING_DESTINATIONS = {
  'warn-preignrpm':'/sequence.html#starter-target',
  'warn-idlelimit':'#cf-di_tr', 'warn-n1-pullback-trip':'/safety.html#cf-pb_n1e',
  'warn-governor-zero':'#controller-overview', 'warn-standby-oil-rpm':'#cf-so_rl',
  'warn-standby-oil-output':'#cf-so_fp', 'warn-standby-oil-device':'#cf-so_oid',
  'warn-standby-oil-loop':'/controllers.html#controller-overview',
  'warn-ab-main-fuel-floor':'#cf-ab_mo', 'warn-n2-pullback-trip':'/safety.html#cf-pb_n2e',
  'warn-egt-pullback-trip':'/safety.html#cf-pb_egte', 'warn-p1-pullback-trip':'/safety.html#cf-pb_p1e',
  'warn-p2-pullback-trip':'/safety.html#cf-pb_p2e', 'warn-torque-pullback-trip':'/safety.html#cf-pb_tqe',
  'warn-n2-governor-trip':'#controller-overview', 'warn-n2-cluster-trip':'/system.html#cf-cl_n2',
  'warn-prestart-egt-limit':'/safety.html#cf-sf_hs', 'warn-tot-zero':'/safety.html#cf-tot_limit',
  'warn-tit-zero':'/safety.html#cf-sf_tit', 'warn-oil-zero':'/safety.html#oil-pressure-protection'
};

// OT_CONTROLLERS_ONLY_END
// OT_SYSTEM_ONLY_BEGIN
const INLINE_WARNING_DESTINATIONS={'warn-n2-cluster-trip':'#cf-cl_n2'};
// OT_SYSTEM_ONLY_END
function runValidation() {
  // Helper: read a numeric value from a form field by SCHEMA key
  function fv(key) {
    const el = document.getElementById('cf-' + key);
    if (!el) return undefined;
    const v = parseFloat(el.value);
    return isNaN(v) ? undefined : v;
  }

  // Build warnings list: { sectionTitle, message }
  const warnings = [];
  const n2RpmLimit = fv('n2_rpm_limit') ?? cfg?.engine?.n2_rpm_limit;
// OT_CONTROLLERS_ONLY_BEGIN
  const hasOilPressure = hasRegistryInput('oil_pressure');

  // Pre-ignition RPM comes from the loaded config (sequence.html param, not a config-form field)
  const preIgnRpmVal   = (cfg?.sequence?.startup?.pre_ign_rpm) ?? undefined;
  const spoolRpmTarget = (cfg?.sequence?.startup?.rpm_target)  ?? undefined;

  const idleTargetRpm  = fv('di_tr');          // dynamic_idle.target_rpm
  const rpmLimit       = fv('rpm_limit');


  // Compute startup values from cfg (these live in sequence/hardware, not config form)
  const startupCfg  = cfg?.sequence?.startup ?? {};
  const computedPreIgnRpm     = startupCfg.pre_ign_rpm     ?? preIgnRpmVal;
  const computedSpoolRpmTarget= startupCfg.rpm_target      ?? spoolRpmTarget;

  // 1. preIgnRpm > spoolRpmTarget
  if (hasStartupWarningStep('StarterSpin') && hasStartupWarningStep('Spool') && hasRegistryInput('n1_speed') && computedPreIgnRpm !== undefined && computedSpoolRpmTarget !== undefined
      && computedPreIgnRpm > computedSpoolRpmTarget) {
    warnings.push({
      section: 'Engine Protection Limits',
      key:     'warn-preignrpm',
      msg:     '⚠ Pre-ignition RPM is above spool target — the later spool stage may already be satisfied and skip its intended acceleration step'
    });
  }

  // 2. Idle target must remain below the shaft limit it actually uses.
  const idleSource = Number(document.getElementById('cf-di_src')?.value || 0);
  const idleComparisonLimit = idleSource === 1 ? n2RpmLimit : (idleSource === 0 ? rpmLimit : 0);
  const inlineIdleSourceAvailable = [hasRegistryInput('n1_speed'), hasRegistryInput('n2_speed'),
    hasRegistryInput('p1_pressure'), hasRegistryInput('p2_pressure')][idleSource] === true;
  if (hwCfg.controllers?.dynamic_idle && inlineIdleSourceAvailable &&
      idleTargetRpm !== undefined && idleComparisonLimit !== undefined &&
      idleComparisonLimit > 0 && idleTargetRpm >= idleComparisonLimit) {
    warnings.push({
      section: 'Idle',
      key:     'warn-idlelimit',
      msg:     '⚠ Idle target is at or above the selected shaft’s configured maximum. Review the target and the shaft limit in Safety.'
    });
  }

  const n1PullbackEnabled = !!document.getElementById('cf-pb_n1e_on')?.checked;
  const n1PullbackSoft = fv('pb_n1s'), n1PullbackFull = fv('pb_n1h');
  if (hasRegistryInput('n1_speed') && n1PullbackEnabled && rpmLimit > 0 &&
      ((n1PullbackSoft > 0 && n1PullbackSoft >= rpmLimit) ||
       (n1PullbackFull > 0 && n1PullbackFull >= rpmLimit))) {
    const n1LimitLabel = hwCfg.safety?.overspeed
      ? 'the hard N1 shutdown limit'
      : 'Maximum N1 Speed';
    warnings.push({section:'Engine Protection Limits', key:'warn-n1-pullback-trip',
      msg:`⚠ N1 pullback starts or reaches full effect at/above ${n1LimitLabel}. Set both pullback points below that limit.`});
  }

  const governorTargetNow = fv('gv_tr');
  if (hwCfg.controllers?.governor && hasRegistryInput('n2_speed') &&
      !(governorTargetNow > 0)) {
    warnings.push({section:'Automatic N2 Speed Control', key:'warn-governor-zero',
      msg:'⚠ Automatic N2 speed control is enabled in Hardware, but Target N2 RPM is 0. The controller remains inactive until a rated target is entered.'});
  }

  const standbyOilEnabledNow = !!document.getElementById('cf-so_en')?.checked;
  const standbySourceNow = Number(document.getElementById('cf-so_src')?.value || 0);
  const standbyRpmNow = fv('so_rl') || 0;
  const standbyLimitsNow = standbySourceNow === 0 ? [rpmLimit || 0] :
                           standbySourceNow === 1 ? [n2RpmLimit || 0] :
                           [rpmLimit || 0, n2RpmLimit || 0];
  const usableStandbyLimitsNow = standbyLimitsNow.filter(v => v > 0);
  const inlineStandbySourceAvailable = standbySourceNow === 0 ? hasRegistryInput('n1_speed') :
    standbySourceNow === 1 ? hasRegistryInput('n2_speed') :
    (hasRegistryInput('n1_speed') || hasRegistryInput('n2_speed'));
  if (standbyOilEnabledNow && inlineStandbySourceAvailable && usableStandbyLimitsNow.length && usableStandbyLimitsNow.every(limit => standbyRpmNow >= limit)) {
    warnings.push({section:'Windmilling Oil Protection', key:'warn-standby-oil-rpm',
      msg:'⚠ Start threshold is at/above every selected shaft limit, so windmilling oil protection can never activate.'});
  }
  if (standbyOilEnabledNow && inlineStandbySourceAvailable && (fv('so_fp') || 0) <= 0 && (fv('so_fb') || 0) <= 0) {
    warnings.push({section:'Windmilling Oil Protection', key:'warn-standby-oil-output',
      msg:'⚠ Pump output and pressure target are both zero; this protection would command no oil.'});
  }
  const standbyPumpId = String(document.getElementById('cf-so_oid')?.value || '');
  const standbyPumps = (hwCfg?.channel_registry?.outputs || []).filter(row =>
    row?.installed !== false && !String(row?.mirror_of || '') &&
    String(row?.purpose || '') === 'oil_pump');
  const standbyPump = standbyPumps.find(row => String(row.id || '') === standbyPumpId);
  if (standbyOilEnabledNow && !standbyPump) {
    warnings.push({section:'Windmilling Oil Protection', key:'warn-standby-oil-device',
      msg:standbyPumps.length > 1
        ? '⚠ Choose which exact oil pump windmilling protection controls.'
        : standbyPumps.length === 1
          ? '⚠ The selected oil pump is missing or incompatible.'
          : '⚠ Fit an oil pump before enabling windmilling oil protection.'});
  } else if (standbyOilEnabledNow && standbyPump && (fv('so_fb') || 0) > 0) {
    const matchingLoop = configuredOilPressureLoops().some(({loop})=>String(loop.pump_output)===standbyPumpId);
    if (!matchingLoop) warnings.push({section:'Windmilling Oil Protection', key:'warn-standby-oil-loop',
      msg:'⚠ This pressure target needs an enabled oil-pressure controller using the same pump. Otherwise use a fixed output.'});
  }

  const abMainOffsetNow = fv('ab_mo') || 0;
  const mainFuelMinimumNow = Number(cfg?.throttle?.fuel_pump_min_pct || 0);
  if (hasActualAfterburnerHardware() && abMainOffsetNow < 0 && mainFuelMinimumNow > 0) {
    const floorStartsBelow = Math.min(100, mainFuelMinimumNow - abMainOffsetNow);
    warnings.push({section:'Afterburner — Running', key:'warn-ab-main-fuel-floor',
      msg:`⚠ Negative AB coordination reaches the reliable-fuel floor below ${floorStartsBelow.toFixed(1)}% main-fuel command. The running output will hold ${mainFuelMinimumNow.toFixed(1)}% rather than turn off.`});
  }

  // N2 control targets should leave operating margin below the independent trip.
  if (hwCfg.safety?.n2_overspeed && n2RpmLimit > 0) {
    const pbEnabled = !!document.getElementById('cf-pb_n2e_on')?.checked;
    const pbSoft = fv('pb_n2s'), pbFull = fv('pb_n2h');
    if (pbEnabled && ((pbSoft > 0 && pbSoft >= n2RpmLimit) ||
                      (pbFull > 0 && pbFull >= n2RpmLimit))) {
      warnings.push({section:'Engine Protection Limits', key:'warn-n2-pullback-trip',
        msg:'⚠ N2 pullback starts or reaches full effect at/above the hard N2 shutdown limit. Set both pullback points below the trip.'});
    }
    const govTarget = fv('gv_tr'), govBand = fv('gv_bd') || 0;
    if (hwCfg.controllers?.governor && govTarget > 0 && govTarget + govBand >= n2RpmLimit) {
      warnings.push({section:'Automatic N2 Speed Control', key:'warn-n2-governor-trip',
        msg:'⚠ Governor target plus its no-correction band reaches the hard N2 shutdown limit. Leave operating margin below the trip.'});
    }
  }
// OT_CONTROLLERS_ONLY_END
  if (hwCfg.safety?.n2_overspeed && n2RpmLimit > 0) {
    const n2Warn = fv('cl_n2');
    if (hwCfg.mavlink?.enabled && hasRegistryInput('n2_speed') && n2Warn > 0 && n2Warn >= n2RpmLimit) {
      warnings.push({section:'External display references', key:'warn-n2-cluster-trip',
        msg:'⚠ Cluster N2 warning is at/above the hard shutdown limit, so the display may not warn before the ECU trips.'});
    }
  }

// OT_CONTROLLERS_ONLY_BEGIN
  const egtSourceVal = Number((document.getElementById('cf-eg_src') || {}).value || cfg?.safety?.egt_source || 0);
  const hasTotHw = hasRegistryInput('tot');
  const hasTitHw = hasRegistryInput('tit');
  const effectiveEgt = egtSourceVal === 1 && hasTotHw ? 1 :
                       egtSourceVal === 2 && hasTitHw ? 2 :
                       hasTotHw ? 1 :
                       hasTitHw ? 2 : 0;

  // 5. Safety-zero: selected EGT limit = 0 disables overtemperature protection
  const totLimitVal = fv('tot_limit');
  const totLimitCanonical = totLimitVal !== undefined ? _fieldFromDisplay(_fieldDef('tot_limit') || {}, totLimitVal) : undefined;
  const titLimitVal = fv('sf_tit');
  const titLimitCanonical = titLimitVal !== undefined ? _fieldFromDisplay(_fieldDef('sf_tit') || {}, titLimitVal) : undefined;
  const canonical = key => {
    const field=_fieldDef(key), value=fv(key);
    return value===undefined ? getPath(cfg,field?.path || []) : _fieldFromDisplay(field || {},value);
  };
  const checked = (key,fallback) => document.getElementById('cf-'+key)?.checked ?? fallback;
  const currentStartup=cfg.sequence?.startup || {};
  const inlineTemperatureWarning=preStartTemperatureWarning({...cfg,
    engine:{...cfg.engine,tot_limit:totLimitCanonical},
    safety:{...cfg.safety,egt_source:egtSourceVal,tit_limit_c:titLimitCanonical},
    sequence:{...cfg.sequence,startup:{...currentStartup,
      pre_start_egt_limit_c:canonical('sf_hs'),
      startup_egt_guard_enabled:checked('sf_sg_en',currentStartup.startup_egt_guard_enabled),
      startup_egt_immediate_enabled:checked('sf_st_en',currentStartup.startup_egt_immediate_enabled),
      startup_egt_dwell_enabled:checked('sf_sd_en',currentStartup.startup_egt_dwell_enabled),
      startup_egt_limit_c:canonical('sf_st'),startup_egt_dwell_c:canonical('sf_sd')}}});
  if(inlineTemperatureWarning)warnings.push({targetId:'protection-egt',key:'warn-prestart-egt-limit',msg:inlineTemperatureWarning.msg});
  const reduction={};
  for (const [id,key,unit] of [['egt','egt','c'],['p1','p1','bar'],['p2','p2','bar'],['torque','tq','nm']]) {
    reduction['pullback_'+id]=checked(`pb_${key}e_on`,cfg.throttle?.['pullback_'+id]);
    reduction[`pullback_${id}_soft_${unit}`]=canonical(`pb_${key}s`);
    reduction[`pullback_${id}_hard_${unit}`]=canonical(`pb_${key}h`);
  }
  lateFuelReductionWarnings({engine:{tot_limit:totLimitCanonical ?? cfg.engine?.tot_limit},throttle:reduction,
    safety:{egt_source:egtSourceVal,tit_limit_c:titLimitCanonical ?? cfg.safety?.tit_limit_c,
      p1_trip_enabled:checked('sf_p1en',cfg.safety?.p1_trip_enabled),p1_trip_bar:canonical('sf_p1t'),
      p2_trip_enabled:checked('sf_p2en',cfg.safety?.p2_trip_enabled),p2_trip_bar:canonical('sf_p2t'),
      torque_trip_enabled:checked('sf_tqen',cfg.safety?.torque_trip_enabled),torque_trip_nm:canonical('sf_tqt')}})
    .forEach(w=>warnings.push({section:'Engine Protection Limits',key:w.key,msg:'⚠ '+w.msg}));
  if (hwCfg.safety?.overtemp && effectiveEgt === 1 && totLimitCanonical !== undefined && Math.abs(totLimitCanonical) < 0.001) {
    warnings.push({
      section: 'Engine Protection Limits',
      key:     'warn-tot-zero',
      msg:     '⚠ TOT Limit is 0 - overtemperature protection is DISABLED for the selected engine temperature source.'
    });
  }
  if (hwCfg.safety?.overtemp && effectiveEgt === 2 && titLimitCanonical !== undefined && Math.abs(titLimitCanonical) < 0.001) {
    warnings.push({
      section: 'Engine Protection Limits',
      key:     'warn-tit-zero',
      msg:     '⚠ TIT Limit is 0 - overtemperature protection is DISABLED for the selected engine temperature source.'
    });
  }

  // An enabled general oil-pressure protection needs a usable trip point.
  const oilRunningVal = fv('oil_rm');
  if (!oilPressureControlOwnsProtection() && hwCfg.safety?.low_oil && hasOilPressure && oilRunningVal !== undefined && oilRunningVal === 0) {
    warnings.push({
      section: 'Oil Pressure Safety',
      key:     'warn-oil-zero',
      msg:     '⚠ Low-Pressure Limit is 0 — oil pressure fault protection has no trip point. Set a value before enabling low-oil safety.'
    });
  }

  oilPressureTargetWarnings().forEach(w=>warnings.push({key:'warn-oil-loop-'+w.index, msg:w.msg, targetId:'oil-loop-controller-'+w.index, links:w.links}));

// OT_CONTROLLERS_ONLY_END
  // Clear all existing inline warnings
  document.querySelectorAll('.cfg-inline-warn,[data-inline-warning-count]').forEach(el => el.remove());
  const warningCounts=new Map();

  // Render each warning below the relevant section title
  warnings.forEach(w => {
    // Find the cfg-section whose cfg-title text matches the section name
    const sections = document.querySelectorAll('.cfg-section');
    let targetSection = w.targetId ? document.getElementById(w.targetId) : null;
    sections.forEach(sec => {
      if (!w.targetId && sec.dataset.section === w.section) {
        targetSection = sec;
      }
    });
    if (!targetSection) return;
    const titleEl = targetSection.querySelector(w.targetId ? ':scope > summary' : '.cfg-title');
    if (!titleEl) return;
    // Avoid duplicate
    if (targetSection.querySelector('[data-warnkey="' + w.key + '"]')) return;
    const div = document.createElement(w.links ? 'div' : 'a');
    div.className = 'cfg-inline-warn';
    if (!w.links) div.href = INLINE_WARNING_DESTINATIONS[w.key] || '#' + targetSection.id;
    div.setAttribute('data-ot-warning-link', '');
    div.setAttribute('data-warnkey', w.key);
    div.style.cssText = 'display:block;font-size:.8rem;color:var(--yellow);background:rgba(255,196,0,.08);border:1px solid rgba(255,196,0,.3);border-radius:5px;padding:.28rem .65rem;margin:.3rem 0 .4rem;line-height:1.4';
    div.textContent = w.msg + (w.links ? ' ' : ' Review configuration →');
    if (w.links) w.links.forEach((link,index)=>{
      if(index)div.append(' · ');
      const a=document.createElement('a');a.href=link.url;a.textContent=link.label;a.setAttribute('data-ot-warning-link','');div.append(a);
    });
    titleEl.insertAdjacentElement('afterend', div);
    for(let parent=div.parentElement;parent;parent=parent.parentElement){
      if(parent.matches('details.config-group,details.protection-card'))warningCounts.set(parent,(warningCounts.get(parent)||0)+1);
    }
  });
  warningCounts.forEach((count,card)=>{
    const summary=card.querySelector(':scope > summary');if(!summary)return;
    const badge=document.createElement('span');badge.className='cfg-warning-count';badge.dataset.inlineWarningCount=String(count);
    badge.textContent=count+(count===1?' warning':' warnings');badge.title='Open this card to review its settings warnings';
    const end=summary.querySelector('.group-meta,.protection-card-chevron,.group-chevron');
    if(end)end.before(badge);else summary.append(badge);
  });
}

// Hook runValidation into all number inputs after form render
function hookValidation() {
  document.querySelectorAll(':is(#cfg-form,#internal-variables) input[type="number"]').forEach(inp => {
    inp.addEventListener('input', runValidation);
  });
}

// ── Save validation ───────────────────────────────────────────
// OT_CONTROLLERS_ONLY_BEGIN
let _reviewedWarnings = '';
async function validateBeforeSave(cfg) {
  const errors = [];
  for(const v of hwCfg.variables||[]) {
    if(v.minimum>=v.maximum||v.initial<v.minimum||v.initial>v.maximum)
      errors.push(v.name+': maximum must exceed minimum and the initial value must be within that range.');
  }
  const startup=cfg.sequence?.startup||{};
  if(startup.startup_egt_guard_enabled){
    const hard=startup.startup_egt_immediate_enabled?Number(startup.startup_egt_limit_c)||0:0,timed=startup.startup_egt_dwell_enabled?Number(startup.startup_egt_dwell_c)||0:0;
    if(startup.startup_egt_immediate_enabled&&hard<=0)errors.push('Immediate startup overtemperature: set a positive limit or switch it off.');
    if(startup.startup_egt_dwell_enabled&&timed<=0)errors.push('Sustained startup temperature: set a positive limit or switch it off.');
    if(hard<=0&&timed<=0)errors.push('Startup temperature protection: set an immediate or sustained trip threshold.');
    if(timed>0&&!(Number(startup.startup_egt_dwell_ms)>0))errors.push('Startup temperature protection: choose a positive allowed time.');
    if(hard>0&&timed>=hard)errors.push('Startup temperature protection: sustained threshold must be below the immediate trip, or switch either individual protection off.');
    if(!controllerInputs('tot').length&&!controllerInputs('tit').length)errors.push('Startup temperature protection: fit a TOT or TIT input, or turn the guard off.');
  }
  for(const [flag,field,name] of [['p1_trip_enabled','p1_trip_bar','Pressure 1'],['p2_trip_enabled','p2_trip_bar','Pressure 2'],['torque_trip_enabled','torque_trip_nm','Torque']])
    if(cfg.safety?.[flag]&&!(Number(cfg.safety[field])>0))errors.push(name+' fault shutdown: set a positive limit or switch it off.');
  if(cfg.safety?.underspeed_enabled&&!(Number(cfg.engine?.min_rpm)>0))errors.push('N1 underspeed: set a positive minimum or switch it off.');
  const warns  = [];

  function gv(obj, ...keys) {
    return keys.reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), obj);
  }

  const rpmLimit   = gv(cfg, 'engine', 'rpm_limit');
  const n2RpmLimit = gv(cfg, 'engine', 'n2_rpm_limit');
  const minRpm     = gv(cfg, 'engine', 'min_rpm');
  const idleTarget = gv(cfg, 'dynamic_idle', 'target_rpm');
  const idleSource = Number(gv(cfg, 'dynamic_idle', 'source') || 0);
  const hasN1 = hasRegistryInput('n1_speed');
  const hasN2 = hasRegistryInput('n2_speed');
  const hasP1 = hasRegistryInput('p1_pressure');
  const hasP2 = hasRegistryInput('p2_pressure');
  const hasFlame = hasRegistryInput('flame');
  const hasAnyIdleRpm = hasN1 || hasN2;

  const windmillEnabled = !!gv(cfg, 'standby_oil', 'enabled');
  const windmillPumpId = String(gv(cfg, 'standby_oil', 'output_id') || '');
  const fittedOutputs = _independentFittedOutputs();
  const fittedOilPumps = fittedOutputs.filter(row => String(row?.purpose || '') === 'oil_pump');
  const windmillPump = fittedOutputs.find(row => String(row.id || '') === windmillPumpId);
  if (windmillEnabled && !windmillPump)
    errors.push(fittedOilPumps.length
      ? 'Windmilling Oil Protection: choose the fitted output this protection should command.'
      : 'Windmilling Oil Protection: choose a fitted output or turn this optional protection off.');
  if (windmillEnabled && windmillPump && Number(gv(cfg, 'standby_oil', 'feed_bar') || 0) > 0) {
    const matchingLoop = configuredOilPressureLoops().some(({loop})=>String(loop.pump_output)===windmillPumpId);
    if (!matchingLoop)
      errors.push('Windmilling Oil Protection: its pressure target needs an enabled oil-pressure controller using the same pump. Use a fixed output or configure that loop.');
  }

  const customControls = _controllerRulesDirty && Array.isArray(cfg.rules) ? cfg.rules : [];
  const installedInputs = new Set(simpleControlInputs().map(row => String(row.id || '')));
  const availableOutputs = new Set(simpleControlOutputs().map(row => String(row.id || '')));
  const claimedOutputs = new Set();
  customControls.forEach((control, index) => {
    const label = String(control.name || `Custom controller ${index + 1}`);
    if(new TextEncoder().encode(String(control.name||'')).length>23)errors.push(`${label}: shorten the controller name to 23 UTF-8 bytes. Accented characters and symbols can use more than one byte.`);
    const output = String(control.target || '');
    const kind = Number(control.kind || 0);
    if(kind===0&&(!Number.isInteger(Number(control.confirm_ms??0))||Number(control.confirm_ms??0)<0||Number(control.confirm_ms??0)>60000))
      errors.push(`${label}: condition confirmation must be a whole number from 0 to 60000 ms.`);
    if(window.OTControllerTiming?.scheduled(control)){
      if(!OTControllerTiming.starts(control))errors.push(`${label}: choose when this controller activates.`);
      if(!(Number(control.deactivate_events)&31))errors.push(`${label}: choose when this controller deactivates.`);
      if(OTControllerTiming.starts(control)&Number(control.deactivate_events)&30)errors.push(`${label}: activation and deactivation cannot use the same state entry.`);
    }

    if (!window.OTControllerTiming?.scheduled(control) && (Number(control.mode_mask ?? 4) & 0x0f) === 0)
      errors.push(`${label}: select at least one operating state.`);
    if (kind !== 3 && !installedInputs.has(String(control.source || '')))
      errors.push(`${label}: choose a fitted input or feedback signal.`);
    if (kind===0 && controllerSwitchInput(control.source) && !controllerSwitchSettingsReady(control))
      errors.push(`${label}: choose Switch is ON/OFF or select Use switch state to replace its older numeric switch settings.`);
    if (!availableOutputs.has(output))
      errors.push(`${label}: its output is unavailable or already belongs to a dedicated controller.`);
    if (control.enabled !== false && !['request_shutdown','request_fault'].includes(output) && claimedOutputs.has(output) && !window.OTControllerTiming?.scheduled(control))
      errors.push(`${label}: migrate activation timing before sharing this output with another controller.`);
    if (control.enabled !== false) claimedOutputs.add(output);
    if (kind === 1 && Number(control.input_min) === Number(control.input_max))
      errors.push(`${label}: mapped input low and high cannot be equal.`);
    if (kind === 2) {
      const targetType = Number(control.target_source_type || 0);
      if (targetType !== 0 && !installedInputs.has(String(control.target_source || '')))
        errors.push(`${label}: choose a fitted target-source input.`);
      if (targetType === 3 && !(hwCfg.variables || []).some(v=>v.id===control.target_source))
        errors.push(`${label}: choose an internal target variable.`);
      if (targetType === 2 && Number(control.target_input_min) === Number(control.target_input_max))
        errors.push(`${label}: target-source input low and high cannot be equal.`);
      if (Number(control.output_min) > Number(control.output_max))
        errors.push(`${label}: minimum output must not exceed maximum output.`);
    }
  });

  if (hasN1 && rpmLimit !== undefined && minRpm !== undefined && minRpm >= rpmLimit)
    errors.push('Min RPM (' + minRpm + ') must be below RPM Limit (' + rpmLimit + ').');
  if (hwCfg.safety?.n2_overspeed && (!hasN2 || !(Number(n2RpmLimit) > 0)))
    errors.push('N2 overspeed safety requires a fitted N2 RPM input and a Maximum N2 Speed above 0.');
  const idleSourceAvailable = [hasN1, hasN2, hasP1, hasP2][idleSource] === true;
  if (Number(cfg.dynamic_idle?.fuel_mode || 0) === 0 && displayedIdleMode() === 0 &&
      String(document.getElementById('cf-th_mx')?.value) !== String(_fieldSnap['cf-th_mx']))
    errors.push('Choose an Idle Mode before changing Idle settings. Startup currently supplies the Running idle value; it will not be converted to a guessed percentage.');
  const automaticIdleError = Number(cfg.dynamic_idle?.fuel_mode || 0) === 4 ? automaticIdleRequirements() : '';
  if (automaticIdleError) errors.push(automaticIdleError);
  if (Number(cfg.dynamic_idle?.fuel_mode || 0) === 3) {
    const inputId = String(cfg.dynamic_idle.input_id || '');
    if (inputId ? !installedInputs.has(inputId) : !controllerInputs('idle').length)
      errors.push('Idle: choose a fitted input channel, configure an Idle Input in Hardware, or select another Idle Mode.');
    if (inputId && Number(cfg.dynamic_idle.input_low ?? 0) === Number(cfg.dynamic_idle.input_high ?? 1))
      errors.push('Idle Input Low and High must differ.');
  }
  if (hwCfg.controllers?.dynamic_idle && !idleSourceAvailable && !automaticIdleError)
    errors.push('Automatic Idle feedback source is not configured. Choose an available N1, N2, P1, or P2 source before saving.');

  const assistEnabled = !!gv(cfg, 'starter_control', 'pulsed_assist_enabled');
  const starter = registryOutputByPurpose('starter');
  if (assistEnabled && (!starter || ![5,6].includes(Number(starter.driver)) || !hasN1))
    errors.push('Pulsed Starter Assist requires a proportional servo/PWM starter and an N1 speed input.');
  const assistThreshold = Number(gv(cfg, 'starter_control', 'pulsed_assist_until_rpm') || 0);
  const starterTarget = Number(gv(cfg, 'sequence', 'startup', 'pre_ign_rpm') || 0);
  if (assistEnabled && starterTarget > 0 && assistThreshold >= starterTarget)
    warns.push('Pulsed Starter Assist threshold is at or above the StarterSpin target. Normal ramped starter control will not run before the block completes.');

  if (gv(cfg, 'relight', 'enabled')) {
    const relightMin = Number(gv(cfg, 'relight', 'min_rpm') || 0);
    const relightConfirm = Number(gv(cfg, 'relight', 'confirm_rpm') || 0);
    const relightTriggerSource = Number(gv(cfg, 'relight', 'trigger_source') || 0);
    const relightConfirmSource = Number(gv(cfg, 'relight', 'confirm_source') || 0);
    const automaticSource = hasFlame ? 1 : (hasN1 ? 2 : ((hasRegistryInput('tot') || hasRegistryInput('tit')) ? 3 : 0));
    const effectiveTriggerSource = relightTriggerSource || automaticSource;
    const effectiveConfirmSource = relightConfirmSource || effectiveTriggerSource;
    if (relightMin <= 0)
      errors.push('Automatic relight requires an explicit Minimum N1 to Fire Relight Ignition above 0 RPM.');
    if (effectiveConfirmSource === 2 && relightConfirm <= 0)
      errors.push('N1-based relight confirmation requires an explicit N1 Recovery Confirmation above 0 RPM.');
    if (!effectiveTriggerSource)
      errors.push('Automatic relight requires its own fitted flame, N1, TOT, or TIT trigger source.');
    if (effectiveTriggerSource === 3 &&
        Number(gv(cfg, 'relight', 'trigger_egt_below_c') || 0) <= 0 &&
        Number(gv(cfg, 'relight', 'trigger_egt_fall_rate_c_s') || 0) <= 0)
      errors.push('EGT-triggered automatic relight requires a low-temperature threshold, a fall-rate threshold, or both.');
    const minimumRunningN1 = Number(gv(cfg, 'engine', 'min_rpm') || 0);
    const effectiveRelightMin = Math.max(relightMin, minimumRunningN1);
    if (effectiveTriggerSource === 2 && relightConfirm <= effectiveRelightMin)
      errors.push('N1-triggered automatic relight needs its trigger/recovery speed above the effective minimum firing speed, creating a usable relight band.');
    if (relightMin > 0 && minimumRunningN1 > 0 && relightMin < minimumRunningN1)
      warns.push(`Minimum N1 to fire relight is below Minimum Running N1. The ECU will use ${Math.round(minimumRunningN1)} RPM as the automatic-relight floor.`);
    if (effectiveConfirmSource === 2 && relightConfirm < effectiveRelightMin)
      warns.push('N1 recovery confirmation is below the effective speed allowed to fire relight ignition. Normally set recovery at or above that firing floor.');
  }

  if (hwCfg.controllers?.dynamic_idle && cfg.safety?.underspeed_enabled && idleSource === 0 && idleSourceAvailable &&
      hasAnyIdleRpm && idleTarget !== undefined && minRpm !== undefined && idleTarget < minRpm)
    warns.push('N1 idle target (' + idleTarget + ' RPM) is below the enabled N1 underspeed trip (' + minRpm + ' RPM). Raise the target or review N1 underspeed in Safety.');

  if (hwCfg.controllers?.dynamic_idle) {
    const idleDeadband = Number(gv(cfg, 'dynamic_idle', idleSource >= 2 ? 'pressure_deadband_bar' : 'deadband_rpm') || 0);
    const idleCutoff = Number(gv(cfg, 'dynamic_idle', idleSource >= 2 ? 'pressure_limit_bar' : 'rpm_limit') || 0);
    const selectedTarget = Number(gv(cfg, 'dynamic_idle', idleSource >= 2 ? 'target_pressure_bar' : 'target_rpm') || 0);
    if (idleCutoff > 0 && selectedTarget + idleDeadband >= idleCutoff)
      warns.push('Automatic Idle target plus its no-correction band reaches Stop Controlling Above. The controller may release before settling at its target.');
  }

  if (hwCfg.safety?.n2_overspeed && Number(n2RpmLimit) > 0) {
    const pbN2Enabled = !!gv(cfg, 'throttle', 'pullback_n2');
    const pbN2Soft = Number(gv(cfg, 'throttle', 'pullback_n2_soft_rpm') || 0);
    const pbN2Full = Number(gv(cfg, 'throttle', 'pullback_n2_hard_rpm') || 0);
    if (pbN2Enabled && ((pbN2Soft > 0 && pbN2Soft >= n2RpmLimit) ||
                        (pbN2Full > 0 && pbN2Full >= n2RpmLimit)))
      warns.push('N2 pullback should begin and reach full effect below Maximum N2 Speed (' + n2RpmLimit + ' RPM), otherwise the hard shutdown can occur before gradual reduction is effective.');
    const governorTarget = Number(gv(cfg, 'governor', 'target_rpm') || 0);
    const governorBand = Number(gv(cfg, 'governor', 'band_rpm') || 0);
    if (hwCfg.controllers?.governor && governorTarget > 0 && governorTarget + governorBand >= n2RpmLimit)
      warns.push('Governor target plus no-correction band (' + (governorTarget + governorBand) + ' RPM) reaches Maximum N2 Speed (' + n2RpmLimit + ' RPM). Leave operating margin below the hard trip.');
    if (hwCfg.controllers?.dynamic_idle && idleSource === 1 && Number(idleTarget) >= n2RpmLimit)
      warns.push('N2-based idle target (' + idleTarget + ' RPM) is at or above Maximum N2 Speed (' + n2RpmLimit + ' RPM).');
    const clusterN2Warn = Number(gv(cfg, 'cluster', 'n2_warn_rpm') || 0);
    if (hwCfg.mavlink?.enabled && hasN2 && clusterN2Warn > 0 && clusterN2Warn >= n2RpmLimit)
      warns.push('Cluster N2 warning (' + clusterN2Warn + ' RPM) is at or above Maximum N2 Speed (' + n2RpmLimit + ' RPM), so the display may not warn before shutdown.');
  }
  const pbN1Enabled = !!gv(cfg, 'throttle', 'pullback_n1');
  const pbN1Soft = Number(gv(cfg, 'throttle', 'pullback_n1_soft_rpm') || 0);
  const pbN1Full = Number(gv(cfg, 'throttle', 'pullback_n1_hard_rpm') || 0);
  if (hasN1 && pbN1Enabled && Number(rpmLimit) > 0 &&
      ((pbN1Soft > 0 && pbN1Soft >= rpmLimit) ||
       (pbN1Full > 0 && pbN1Full >= rpmLimit))) {
    const consequence = hwCfg.safety?.overspeed
      ? 'the hard shutdown can occur before gradual reduction is effective'
      : 'gradual reduction cannot finish before the configured maximum';
    warns.push('N1 pullback should begin and reach full effect below Maximum N1 Speed (' + rpmLimit + ' RPM), otherwise ' + consequence + '.');
  }
  const governorTarget = Number(gv(cfg, 'governor', 'target_rpm') || 0);
  if (hwCfg.controllers?.governor && hasN2 && governorTarget <= 0)
    warns.push('Automatic N2 speed control is enabled in Hardware, but Target N2 RPM is 0. The governor remains inactive until you enter the rated output-shaft speed.');

  // Windmilling oil protection must be able to trigger and command oil.
  const standbyEnabled = !!gv(cfg, 'standby_oil', 'enabled');
  const standbySource = Number(gv(cfg, 'standby_oil', 'source') || 0);
  const standbyRpm = Number(gv(cfg, 'standby_oil', 'rpm_limit') || 0);
  const standbyPct = Number(gv(cfg, 'standby_oil', 'feed_pct') || 0);
  const standbyBar = Number(gv(cfg, 'standby_oil', 'feed_bar') || 0);
  const sourceLimits = standbySource === 0 ? [Number(rpmLimit) || 0] :
                       standbySource === 1 ? [Number(n2RpmLimit) || 0] :
                       [Number(rpmLimit) || 0, Number(n2RpmLimit) || 0];
  const usableLimits = sourceLimits.filter(v => v > 0);
  const standbySourceAvailable = standbySource === 0 ? hasN1 :
                                 standbySource === 1 ? hasN2 : (hasN1 || hasN2);
  if (standbyEnabled && standbySourceAvailable && usableLimits.length && usableLimits.every(limit => standbyRpm >= limit))
    warns.push('Windmilling-oil start threshold (' + standbyRpm + ' RPM) is at or above every selected shaft limit. The protective oil pump can never start; use a threshold well below normal shaft speed.');
  if (standbyEnabled && standbySourceAvailable && standbyPct <= 0 && standbyBar <= 0)
    warns.push('Windmilling-oil protection commands neither pump output nor pressure. Set a protective pump percentage or pressure target, or it will run without delivering oil.');

  const hasOilPressure = hasRegistryInput('oil_pressure');
  const oilRunning = gv(cfg, 'oil', 'running_min');
  const oilWarnings = oilPressureTargetWarnings();
  warns.push(...oilWarnings.map(w=>w.msg));

  // EGT / temperature cross-checks
  const totLimit    = gv(cfg, 'engine', 'tot_limit');
  const titLimit    = gv(cfg, 'safety', 'tit_limit_c');
  const totMargin   = gv(cfg, 'engine', 'tot_safe_margin');
  const sourcePref = gv(cfg, 'safety', 'egt_source') || 0;
  const hasTotHw = hasRegistryInput('tot');
  const hasTitHw = hasRegistryInput('tit');
  const primaryLimit = sourcePref === 1 && hasTotHw ? totLimit :
                       sourcePref === 2 && hasTitHw ? titLimit :
                       hasTotHw ? totLimit :
                       hasTitHw ? titLimit : undefined;
  const primaryLabel = sourcePref === 2 && hasTitHw ? 'TIT' :
                       sourcePref === 1 && hasTotHw ? 'TOT' :
                       hasTotHw ? 'TOT' : (hasTitHw ? 'TIT' : 'EGT');
  if (Number(primaryLimit)>0 && totMargin !== undefined && totMargin >= primaryLimit)
    errors.push('EGT Soft Margin (' + totMargin + '°) must be less than selected ' + primaryLabel + ' limit (' + primaryLimit + '°).');
  warns.push(...lateFuelReductionWarnings(cfg).map(w=>w.msg));
  const temperatureWarning=preStartTemperatureWarning(cfg);
  if(temperatureWarning)warns.push(temperatureWarning.msg);

  // AB pump range — backend rejects max < min; name the fields before submit
  const abPmn = gv(cfg, 'afterburner', 'pump_min_pct');
  const abPmx = gv(cfg, 'afterburner', 'pump_max_pct');
  if (hasActualAfterburnerHardware() && abPmn !== undefined && abPmx !== undefined && abPmx < abPmn)
    errors.push('Afterburner Fuel Pump Max % (' + abPmx + ') is below Min % (' + abPmn + '). Swap them.');
  const abMainOffset = Number(gv(cfg, 'afterburner', 'main_fuel_offset_pct') || 0);
  const mainFuelMinimum = Number(gv(cfg, 'throttle', 'fuel_pump_min_pct') || 0);
  if (hasActualAfterburnerHardware() && abMainOffset < 0 && mainFuelMinimum > 0)
    warns.push('Negative AB main-fuel coordination will hold a running pump at its ' + mainFuelMinimum.toFixed(1) + '% reliable minimum rather than turn it off.');

  // Throttle pullback ordering — backend rejects hard limits at/below the
  // soft/start limit; catch each pair here with a named message.
  const pbPairs = [
    ['pullback_n1', hasN1, 'pullback_n1_soft_rpm', 'pullback_n1_hard_rpm', 'N1 Pullback Start', 'N1 Pullback Full'],
    ['pullback_n2', hasN2, 'pullback_n2_soft_rpm', 'pullback_n2_hard_rpm', 'N2 Pullback Start', 'N2 Pullback Full'],
    ['pullback_egt', hasTotHw || hasTitHw, 'pullback_egt_soft_c', 'pullback_egt_hard_c', 'EGT Pullback Start', 'EGT Pullback Full'],
    ['pullback_p1', hasP1, 'pullback_p1_soft_bar', 'pullback_p1_hard_bar', 'P1 Pullback Start', 'P1 Pullback Full'],
    ['pullback_p2', hasP2, 'pullback_p2_soft_bar', 'pullback_p2_hard_bar', 'P2 Pullback Start', 'P2 Pullback Full'],
    ['pullback_torque', hasRegistryInput('torque'), 'pullback_torque_soft_nm', 'pullback_torque_hard_nm', 'Torque Pullback Start', 'Torque Pullback Full'],
  ];
  pbPairs.forEach(([enabledKey, hardwareAvailable, softKey, fullKey, l1, l2]) => {
    const enabled = !!gv(cfg, 'throttle', enabledKey);
    const soft = gv(cfg, 'throttle', softKey), full = gv(cfg, 'throttle', fullKey);
    if (hardwareAvailable && enabled && soft !== undefined && full !== undefined && soft > 0 && full > 0 && full <= soft)
      errors.push(l2 + ' (' + full + ') must be above ' + l1 + ' (' + soft + ').');
  });

  if (hwCfg.safety?.overtemp && primaryLimit !== undefined && primaryLimit === 0)
    warns.push(primaryLabel + ' shutdown is enabled with a zero limit. Set its positive trip limit in Safety or switch that protection off.');
  if (!oilPressureControlOwnsProtection() && hwCfg.safety?.low_oil && hasOilPressure && oilRunning !== undefined && oilRunning === 0)
    warns.push('General oil pressure protection is enabled with a zero Low-Pressure Limit. Set its positive trip limit in Safety or switch that protection off.');

  if (hasActualAfterburnerHardware() &&
      Number(gv(cfg, 'afterburner', 'flame_mode')) === 2) {
    warns.push('Afterburner uses a timed assumption with no flame verification. A failed light-up can continue feeding fuel.');
    if (Number(gv(cfg, 'afterburner', 'stabilize_max_tot')) === 0)
      warns.push('Afterburner timed assumption is combined with disabled stabilization EGT protection. Fit flame/EGT feedback or configure a verified stabilization limit.');
  }

  if (errors.length) {
    await OTDialog.alert('Cannot save — fix these errors:\n\n' + errors.map(e => '• ' + e).join('\n'), {
      title:'Settings need attention', links:OTValidationLinks(errors)
    });
    return false;
  }
  if (warns.length) {
    // Between small live tuning steps, ask again only about something new.
    const review = warns.join('\n');
    if (runtimeLiveTuning && review === _reviewedWarnings) return true;
    const accepted = await OTDialog.confirm('Warnings:\n\n' + warns.map(w => '• ' + w).join('\n'), {
      title:'Review safety warnings', confirmLabel:'Save anyway', danger:true,
      links:[...oilWarnings.flatMap(w=>w.links),...OTValidationLinks(warns)]
    });
    if (accepted) _reviewedWarnings = review;
    return accepted;
  }
  return true;
}

// ── Save ──────────────────────────────────────────────────────
// OT_CONTROLLERS_ONLY_END
function collectConfigFields() {
  SCHEMA.forEach(sec => {
    sec.fields.forEach(f => {
      const el = document.getElementById('cf-' + f.key);
      if (!el) return;
      // Old-file choices are interpreted for display only. Only an explicit
      // mode/channel action may replace their stored behavior.
      if (!Number(cfg?.dynamic_idle?.fuel_mode || 0) && ['fi_mode','fi_input','fi_low','fi_high'].includes(f.key)) return;
      const shown = el.type === 'checkbox' ? el.checked : el.value;
      if (el.id in _fieldSnap && OTFieldValueEqual(el, shown, _fieldSnap[el.id])) {
        // A rounded display is not an edit. If a staged edit was reverted,
        // restore its exact saved value rather than the rounded presentation.
        if (_collectedFields.has(el.id)) {
          if (_fieldBaseSnap[el.id] !== undefined) setPath(cfg, f.path, _fieldBaseSnap[el.id]);
          else {
            const parent=getPath(cfg,f.path.slice(0,-1));
            if(parent && typeof parent==='object') delete parent[f.path[f.path.length-1]];
          }
        }
        _collectedFields.delete(el.id);
        return;
      }
      _collectedFields.add(el.id);
      if (f.type === 'checkbox') {
        setPath(cfg, f.path, el.checked);
      } else if (f.string) {
        setPath(cfg, f.path, String(el.value || ''));
      } else {
        let v = parseFloat(el.value);
        if (!isNaN(v)) {
          v = _fieldFromDisplay(f, v);
          setPath(cfg, f.path, v);
        }
      }
    });
  });

}

// Stage 1: collect form values into cfg, validate, then show recap modal.
async function saveConfig() {
  if (_cfgSavePending) return;
  if (!_buildChanges().length) { _markDirty(); return; }
  if (isLocked) { alert('Settings are locked - stop the engine first. While it runs, some values can be changed with live tuning on Controllers.'); return; }
  collectConfigFields();

  // Safety/controller cross-checks belong to Controllers. System has only
  // device fields and ordinary HTML range constraints; do not force unrelated
  // engine safety acknowledgements for a Wi-Fi name or loop-rate change.
  if (CONFIG_SURFACE === 'controllers' && !await validateBeforeSave(cfg)) return;
// OT_CONTROLLERS_ONLY_BEGIN
  if(window.OTUnits && !await OTUnits.review(hwCfg,cfg))return;
// OT_CONTROLLERS_ONLY_END
  if (CONFIG_SURFACE === 'system') {
    // Legacy or future-hardware values elsewhere on System must not block an
    // unrelated Appearance save. Validate only controls changed in this edit.
    const invalid = Array.from(document.querySelectorAll('#cfg-form input:invalid, #cfg-form select:invalid, #internal-variables input:invalid'))
      .find(element => {
        if(!element.classList.contains('field-changed'))return false;
        const validity=element.validity;
        // Engineering-value steps are useful arrow increments. Converted
        // temperatures/pressures need not land on that browser step grid.
        const convertedField=!!_fieldDef(element.id.replace(/^cf-/,''))?.unitType;
        const otherError=['badInput','valueMissing','rangeOverflow','rangeUnderflow','patternMismatch','typeMismatch','tooLong','tooShort','customError'].some(key=>validity[key]);
        return otherError || !convertedField || !validity.stepMismatch;
      });
    if (invalid) {
      invalid.reportValidity();
      invalid.focus();
      return;
    }
    if (_systemHardwareChangedPaths.has('wifi_password')) {
      const password = String(hwCfg.wifi_password ?? '');
      if (password && (new TextEncoder().encode(password).length < 8 || new TextEncoder().encode(password).length > 63)) {
        alert('Wi-Fi password must be empty for an open network, or 8–63 UTF-8 bytes.');
        return;
      }
    }
  }

  // Build the change list for the recap
  const changes = _buildChanges();
  const cleanup=_controllerRulesDirty&&window.OTControllerTiming?OTControllerTiming.cleanup(cfg.rules,hwCfg):{removed:[]};
  window._otControllerCleanupReview=cleanup.removed.slice();
  if(cleanup.removed.length){
    _controllerHardwareDirty=true;
    changes.push({key:'controller_links',label:'Inactive controller sequence blocks',was:`${cleanup.removed.length} linked block(s)`,now:'Remove these blocks; retain every other sequence action'});
  }
  if (!changes.length) {
    _markDirty(); // No difference means no recap, network write or reboot.
    return;
  }

  const modal    = document.getElementById('save-recap-modal');
  const body     = document.getElementById('save-recap-body');
  const subtitle = document.getElementById('save-recap-subtitle');
  const inactiveChanges = changes.filter(change => change.inactive);
  const renamedWifi = _systemHardwareChangedPaths.has('profile_id')
    ? String(hwCfg.profile_id || 'OpenTurbine').trim() || 'OpenTurbine' : '';
  const liveSystemEdit = changes.every(change =>
    ['__system_hardware_profile_desc','__system_hardware_mavlink.interval_ms'].includes(change.key));
  subtitle.textContent = changes.length + ' field' + (changes.length > 1 ? 's' : '') +
    ' will be updated on the device.' +
    (renamedWifi ? ` The ECU will restart as Wi-Fi network “${renamedWifi}”. Connect to it after the restart.` :
      liveSystemEdit ? '' :
      _controllerHardwareDirty || _systemHardwareDirty ? ' The ECU will restart.' :
      runtimeMode !== 'RUNNING' && (hwCfg?.platform === 'esp32' ||
        hwCfg?._pcb_profile?.fixed_functions?.power_stage) ? ' The ECU will restart.' : '') +
    (inactiveChanges.length
      ? ` ${inactiveChanges.length} amber-marked value${inactiveChanges.length === 1 ? ' is' : 's are'} being saved for future hardware and will remain inactive for now.`
      : '');

  if(_controllerRulesDirty&&(cfg.rules||[]).some(r=>r.enabled!==false&&window.OTControllerTiming?.status(r,hwCfg)==='Sequence needs setup'))
    subtitle.textContent+=' Sequence needs attention: after saving, open Sequence and place the required controller blocks. Affected controllers stay inactive until setup is complete, or disable the controller.';

  const rows = changes.map(c =>
    `<tr>
      <td>${_escHtml(c.label)}${c.inactive ? '<br><span style="color:var(--yellow);font-size:.8rem">Inactive with current hardware</span>' : ''}</td>
      <td class="val-was">${_escHtml(c.was)}</td>
      <td class="val-now">${_escHtml(c.now)}</td>
    </tr>`
  ).join('');
  body.innerHTML =
    `<table class="save-recap-table">
      <thead><tr><th>Setting</th><th>Was</th><th>Now</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  modal.style.display = 'flex';
}

function _cancelSaveRecap() {
  if (_cfgSavePending) return;
  document.getElementById('save-recap-modal').style.display = 'none';
  const cb = document.getElementById('save-recap-confirm-btn');
  if (cb) cb.disabled = false;
}

// OT_CONTROLLERS_ONLY_BEGIN
async function _saveControllerChanges(payload, saveMsg, confirmButton) {
  if (typeof stopGlobalTelemetry === 'function') stopGlobalTelemetry();
  await new Promise(resolve => setTimeout(resolve, 150));
  // The hardware API merges objects but replaces whole arrays. Never send
  // a stale copy of the other editor's settings with an unrelated save.
  const hardwarePatch = {};
  const section = safetyPage ? 'safety' : 'controllers';
  const before = _controllerHardwareSnap[section] || {};
  const delta = Object.fromEntries(Object.entries(hwCfg[section] || {}).filter(([k,v])=>before[k]!==v));
  if(Object.keys(delta).length) hardwarePatch[section]=delta;
  if(!safetyPage && !OTConfigEqual(hwCfg.variables||[],_controllerHardwareSnap.variables||[]))
    hardwarePatch.variables = hwCfg.variables || [];
  if(!OTConfigEqual(hwCfg.oil_loops||[],_controllerHardwareSnap.oil_loops||[])){
    const r=await fetch('/api/hardware',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!r.ok || !OTConfigEqual((await r.json()).oil_loops||[],_controllerHardwareSnap.oil_loops||[]))
      throw Error('Oil controller settings changed or could not be verified. Reload before saving.');
    hardwarePatch.oil_loops=hwCfg.oil_loops||[];
  }
  if(window._otControllerCleanupReview?.length){
    const response=await fetch('/api/hardware',{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw Error('Could not read the current sequence; nothing has been written');
    const fresh=await response.json(),cleanup=OTControllerTiming.cleanup(cfg.rules,fresh);
    const expected=window._otControllerCleanupReview.slice().sort();
    if(JSON.stringify(cleanup.removed.slice().sort())!==JSON.stringify(expected))
      throw Error('Sequence changed since the review. Reload Controllers and review the changes again.');
    Object.assign(hardwarePatch,cleanup.patch);
  }
  const expectedEcu = window.OTConfigEditor.requireEcu();
  const {response, data} = await window.OTSaveHardwarePatch(hardwarePatch, 'controllers', payload, expectedEcu);
  const rebooting = data.reboot === true;
  window.OTSetup?.mark(safetyPage ? 'safety' : 'config', response);
  _clearDirty();
  window.OTShowSaveNotice(saveMsg, rebooting ? 'Saved — ECU restarting…' : window.OTSavedMessage(data));
  saveMsg.style.color = 'var(--green)';
  if (confirmButton) confirmButton.disabled = rebooting;
  if (rebooting) window.OTShowRebootOverlay?.({returnPath:location.pathname, expectedEcu});
  else if (typeof startTelemetryBoot === 'function') startTelemetryBoot();
}

// OT_CONTROLLERS_ONLY_END
// OT_SYSTEM_ONLY_BEGIN
async function _saveSystemChanges(payload, saveMsg, confirmButton) {
  if (typeof stopGlobalTelemetry === 'function') stopGlobalTelemetry();
  await new Promise(resolve => setTimeout(resolve, 150));
  const hardwarePatch = {};
  for (const path of _systemHardwareChangedPaths) {
    const value = getPath(hwCfg, path.split('.'));
    if (value !== undefined) setPath(hardwarePatch, path.split('.'), value);
  }
  const expectedEcu = window.OTConfigEditor.requireEcu();
  const {data} = await window.OTSaveHardwarePatch(hardwarePatch, 'system', payload, expectedEcu);
  if (data.apply_generation) saveMsg.textContent = 'Saved — applying…';
  const applied = await window.OTConfirmConfigApply(data, expectedEcu);
  const rebooting = data.reboot === true;
  const nextWifiName = _systemHardwareChangedPaths.has('profile_id')
    ? String(hwCfg.profile_id || 'OpenTurbine').trim() || 'OpenTurbine' : '';
  _clearDirty();
  window.OTShowSaveNotice(saveMsg, rebooting ? 'Saved — ECU restarting…'
    : applied ? 'Saved and applied' : window.OTSavedMessage(data));
  saveMsg.style.color = 'var(--green)';
  if (confirmButton) confirmButton.disabled = rebooting;
  if (rebooting) window.OTShowRebootOverlay?.({nextWifiName, returnPath:'/system.html', expectedEcu});
  else if (typeof startTelemetryBoot === 'function') startTelemetryBoot();
}

// A durable save owns both editing surfaces until its acknowledgement arrives.
// Inert also protects controls recreated by telemetry/dependency rerenders.
// OT_SYSTEM_ONLY_END
function _setConfigSavePending(pending) {
  _cfgSavePending = pending;
  for (const id of ['cfg-form', 'controller-overview']) {
    const surface = document.getElementById(id);
    if (surface) { surface.inert = pending; surface.setAttribute('aria-busy', String(pending)); }
  }
  document.querySelector('.cfg-workspace')?.toggleAttribute('inert', pending);
  const save = document.getElementById('btn-save');
  const discard = document.getElementById('btn-discard');
  if (save) save.disabled = pending || isLocked || !_cfgDirty;
  if (discard) discard.disabled = pending || !_cfgDirty;
}

// Stage 2: user confirmed — actually send to device.
async function _doSave() {
  if (_cfgSavePending) return;
  if (!_buildChanges().length) { _markDirty(); return; }
  if (isLocked) {
    document.getElementById('save-msg').textContent = 'Settings are locked — stop the engine before saving.';
    return;
  }
  _setConfigSavePending(true);
  try { await _performConfigSave(); }
  catch (error) {
    const msg = document.getElementById('save-msg');
    msg.textContent = '✗ ' + error;
    msg.style.color = '#f55';
    const confirm = document.getElementById('save-recap-confirm-btn');
    if (confirm) confirm.disabled = false;
    window.OTShowSaveRollback(error, () => startTelemetryBoot());
  } finally { _setConfigSavePending(false); }
}

async function _performConfigSave() {
  const cb = document.getElementById('save-recap-confirm-btn');
  if (cb) cb.disabled = true;
  document.getElementById('save-recap-modal').style.display = 'none';
  const saveMsg = document.getElementById('save-msg');
  saveMsg.textContent = 'Saving…';
  saveMsg.style.color = '';
  // PATCH exactly the fields shown in the recap. Sending the complete Settings
  // tree made a one-field edit a ~9 KiB upload, increased Classic ESP32 TCP/RAM
  // pressure, and could overwrite a newer edit made from another browser.
  const payload = {};
  const changedKeys = new Set(_buildChanges().map(change => change.key));
// OT_CONTROLLERS_ONLY_BEGIN
  const runningLive = runtimeLiveTuning;
// OT_CONTROLLERS_ONLY_END
  SCHEMA.forEach(section => section.fields.forEach(field => {
    if (!changedKeys.has(field.key)) return;
// OT_CONTROLLERS_ONLY_BEGIN
    if (runningLive && !LIVE_CONFIG_KEYS.has(field.key)) return;
// OT_CONTROLLERS_ONLY_END
    const value = field.path.reduce((obj, key) => obj?.[key], cfg);
    if (value !== undefined) setPath(payload, field.path, value);

  }));
  // A save that also changes hardware goes to another route, which needs the complete rules.
  const ruleNumbers = !safetyPage && _controllerRulesDirty && (runningLive || !_controllerHardwareDirty) &&
    numberChanges(cfg.rules, _controllerRulesSnap, 'controller_id', LIVE_RULE_KEYS);
  if (ruleNumbers) payload.live = {rules:ruleNumbers};
  else if (!safetyPage && _controllerRulesDirty) {
    payload.rules = JSON.parse(JSON.stringify(cfg.rules || []));
    payload.controller_schema = Number(cfg.controller_schema || 1);
  }
// OT_CONTROLLERS_ONLY_BEGIN
  // The ECU refuses oil settings other than these numbers until the engine has stopped.
  if (runningLive && _controllerHardwareDirty)
    (payload.live ||= {}).oil_loops = numberChanges(hwCfg.oil_loops, _controllerHardwareSnap.oil_loops, 'id', LIVE_OIL_KEYS);
// OT_CONTROLLERS_ONLY_END
  if ((_controllerHardwareDirty && !payload.live?.oil_loops) || _systemHardwareDirty) {
    try {
      return await (_controllerHardwareDirty
        ? _saveControllerChanges(payload, saveMsg, cb)
        : _saveSystemChanges(payload, saveMsg, cb));
    } catch (error) {
      if (!error.rebooting && typeof startTelemetryBoot === 'function') startTelemetryBoot();
      throw error;
    }
  }
  // A Classic ESP32 can be close to its largest-contiguous-block limit while
  // a live REST response owns its transmit buffer. Pause new polling briefly
  // for the durable transaction, then resume telemetry automatically.
  const pauseTelemetry = typeof stopGlobalTelemetry === 'function';
  const sendSave = async () => {
    if (typeof window.OTSaveConfigPatch !== 'function')
      throw new Error('Shared save support did not load; reload this page and retry');
    const expectedEcu = window.OTConfigEditor.requireEcu();
    const { response, data } = await window.OTSaveConfigPatch(payload, expectedEcu);
    if (response?.ok && data?.ok === true) return {response, data, expectedEcu};
    throw new Error(data?.error || data?.reason || ('HTTP ' + (response?.status || 0)));
  };
  const finishSave = () => sendSave().then(async ({response, data:d, expectedEcu}) => {
    if (d.ok) {
      if (d.apply_generation) saveMsg.textContent = d.persist === 'deferred_until_safe'
        ? 'Applying live changes…' : 'Saved — applying…';
      const applied = await window.OTConfirmConfigApply(d, expectedEcu);
      if (CONFIG_SURFACE === 'controllers' && d.persist !== 'deferred_until_safe') {
        window.OTSetup?.mark(safetyPage ? 'safety' : 'config', response);
      }
      // Firmware returns success after validation and queueing. Ordinary saves
      // are already durable; Developer-Mode live tuning is deliberately kept
      // out of flash until the engine reaches a safe mode.
      // A full immediate /api/config reread is both unnecessary (PATCH contains
      // no stale sibling fields) and unreliable on Classic while the prior
      // large response finishes releasing its bounded shared-buffer lease.
      renderForm();
      _applyAllVisibility();
      _clearDirty();
      applyView();
      hookValidation();
// OT_CONTROLLERS_ONLY_BEGIN
      applyDeveloperLiveFields();
// OT_CONTROLLERS_ONLY_END
      runValidation();
      if (d.reboot) {
        saveMsg.textContent = '✓ Saved — ECU rebooting…';
        saveMsg.style.color = 'var(--green)';
        if (cb) cb.disabled = true;
        window.OTShowRebootOverlay?.({returnPath:location.pathname, expectedEcu});
        return;
      }
      window.OTShowSaveNotice(saveMsg, d.warn ? 'Saved — ' + d.warn :
        (d.persist === 'deferred_until_safe'
          ? (applied ? 'Applied live · saves when stopped' : 'Live update queued · flash save deferred until STOP')
          : d.live_now ? 'Applied live' : applied ? 'Saved and applied' : window.OTSavedMessage(d)));
      saveMsg.style.color = d.warn ? 'var(--yellow)' : 'var(--green)';
      if (cb) cb.disabled = false;
    } else {
      saveMsg.textContent = '✗ ' + JSON.stringify(d);
      saveMsg.style.color = '#f55';
      if (cb) cb.disabled = false;
    }
  }).catch(e => {
    saveMsg.textContent = e.message;
    saveMsg.style.color = '#f55';
    if (cb) cb.disabled = false;
  }).finally(() => {
    if (pauseTelemetry && typeof startTelemetryBoot === 'function') startTelemetryBoot();
  });
  // Let the current REST response finish before opening LittleFS.
  if (pauseTelemetry) {
    const idle = typeof window.OTWaitForTelemetryIdle === 'function'
      ? window.OTWaitForTelemetryIdle(1600) : Promise.resolve(true);
    await idle.catch(() => {});
    stopGlobalTelemetry();
    // TCP acknowledgement/destruction can trail a completed response briefly
    // on Classic. Wait for a useful contiguous block instead of racing
    // LittleFS and returning a low-memory save error. This is bounded so a
    // status fault cannot hang Save.
    for (let attempt = 0; attempt < 16; attempt++) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 750);
        let status;
        try {
          status = await fetch('/api/status', { cache:'no-store', signal:controller.signal }).then(r => r.ok ? r.json() : null);
        } finally { clearTimeout(timeout); }
        if (status && Number(status.max_alloc_heap) >= 12000) break;
      } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    return finishSave();
  } else return finishSave();
}
