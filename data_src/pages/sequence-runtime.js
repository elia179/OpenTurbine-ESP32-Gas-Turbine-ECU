// ------ Compact REST polling for engine mode -------------------------------------------------------------------------------------------------------------------------------
function updateEngineMode(mode) {
  engineMode = mode;
  window.OTShowMode?.(mode);
  const active = (engineMode === 'STANDBY' || engineMode === 'FAULT');
  updateSequenceSaveControls();
  document.getElementById('standby-warn').style.display = active ? 'none' : '';
  if (!active) {
    setSaveStatus(`${engineMode} — Save in STANDBY or FAULT`);
  } else {
    const status = document.getElementById('save-status');
    if (status && / — Save in STANDBY or FAULT$/.test(status.textContent)) {
      setSaveStatus(_seqDirty ? 'Unsaved changes — save to apply' : 'No unsaved changes');
    }
  }
}

function refreshEngineStatus() {
  return seqStatusInFlight ??= readSequenceStatus().finally(() => { seqStatusInFlight = null; });
}

async function readSequenceStatus() {
  try {
    const r = await fetch('/api/status', { cache: 'no-store', signal:AbortSignal.timeout(1800) });
    if (!r.ok) throw new Error('Engine status unavailable');
    const d = await r.json();
    if (typeof d?.mode !== 'string' || !d.mode) throw new Error('Missing engine mode');
    setSeqConnectionState(true, 'Connected');
    window.OTUpdatePcbResetBanner?.(d.pcb_reset_required === true);
    updateEngineMode(d.mode);
    return true;
  } catch (_) {
    setSeqConnectionState(false, 'Disconnected');
    return false;
  }
}

let statusPollTimer = null;
let seqStatusInFlight = null;
window.OTWaitForPageTelemetryIdle = (timeoutMs = 1500) => new Promise(resolve => {
  const started = Date.now();
  const poll = () => {
    if (!seqStatusInFlight) resolve(true);
    else if (Date.now() - started >= timeoutMs) resolve(false);
    else setTimeout(poll, 25);
  };
  poll();
});
function setSeqConnectionState(ok, text) {
  const dot = document.getElementById('conn');
  const lbl = document.getElementById('conn-label');
  if (dot) dot.className = 'conn-dot ' + (ok ? 'connected' : 'disconnected');
  if (lbl) lbl.textContent = text || (ok ? 'Connected' : 'Disconnected');
}
function startStatusPoll() {
  if (statusPollTimer) return;
  refreshEngineStatus();
  statusPollTimer = setInterval(() => { if (!document.hidden) refreshEngineStatus(); }, 2000);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && statusPollTimer) refreshEngineStatus();
});
function stopStatusPoll() {
  if (!statusPollTimer) return;
  clearInterval(statusPollTimer);
  statusPollTimer = null;
}

function startSequenceTelemetryForPlatform() {
  startStatusPoll();
}
function stopSequenceTelemetry() {
  stopStatusPoll();
}
function prepareSequenceTelemetryNavigation() {
  stopStatusPoll();
}
window.addEventListener('pagehide', stopSequenceTelemetry);
window.addEventListener('ot:navigation-prepare', prepareSequenceTelemetryNavigation);
window.addEventListener('ot:navigation-start', stopSequenceTelemetry);
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  startSequenceTelemetryForPlatform();
});
// ------ Sequence validation banner ---------------------------------------------------------------------------------------------------------------------------------------
function sequenceIssueDestination(issue) {
  if (window.OTControllerTiming?.parse(issue.block)) return '#controller-pending-blocks';
  if (issue.block === 'Controllers') return '/controllers.html#controller-overview';
  const fields = {
    'P1 Hard Trip':'sf_p1t', 'P2 Hard Trip':'sf_p2t', 'Torque Hard Trip':'sf_tqt',
    'P1 Pullback':'pb_p1e', 'P2 Pullback':'pb_p2e', 'Torque Pullback':'pb_tqe',
    'N2 Pullback':'pb_n2e', 'N2 Overspeed':'n2_rpm_limit', Overspeed:'rpm_limit',
    Overtemp:'eg_src', DynamicIdle:'di_src',
    AutoRelight:'rl_en', 'Windmill Oil':'so_en',
    'Oil Temp':'sf_ot', 'Fuel Pressure':'sf_fp', Battery:'sf_bv',
    'Startup Temperature':'sf_sg_en', 'Hot Start':'sf_hs', Flameout:'sf_fs', Surge:'sf_sg'
  };
  if (!/Hard Trip$/.test(issue.block || '')) {
    if (/selected output.*missing/i.test(issue.msg || '')) return '/hardware.html#hardware-outputs-panel';
    if (/no .*sensor|no .*input/i.test(issue.msg || '')) return '/hardware.html#hardware-inputs-panel';
    if (/not configured in Hardware|no compatible fitted/i.test(issue.msg || '')) return '/hardware.html';
  }
  if (issue.block==='Oil Safety') return '/safety.html#oil-pressure-protection';
  if (fields[issue.block]) {
    const page = ['DynamicIdle','AutoRelight','Windmill Oil'].includes(issue.block) ? 'controllers' : 'safety';
    return '/' + page + '.html#cf-' + fields[issue.block];
  }
  if (['Governor','N2 Governor','N2 speed control'].includes(issue.block)) return '/controllers.html#controller-overview';
  if (issue.block === 'N2 Cluster Warning') return '/system.html#cf-cl_n2';
  if (['startup','shutdown'].includes(issue.block)) return '#tab-' + issue.block;
  if (issue.block === 'TimedDelay' && /^Timed light-up/i.test(issue.msg || '')) return '#step-startup-TimedDelay';
  if (issue.block === 'AB Trigger' || issue.block === 'Oil Sensor') return '/hardware.html#hardware-inputs-panel';
  if (['Afterburner','AB Pump','Starter'].includes(issue.block)) return '/hardware.html#hardware-outputs-panel';
  const custom = Object.hasOwn(customBlocks, issue.block);
  if (!BLOCKS[issue.block] && !custom) return '/hardware.html';
  const tabs = ['startup','shutdown','afterburner','ab-shut'];
  const placements = tabs.filter(tab => (hwCfg[seqKey(tab)] || []).includes(issue.block));
  // Every placement of a custom block edits the same definition.
  if (custom ? !placements.length : placements.length > 1) return '#seq-validation-banner';
  const tab = placements[0] || (issue.block.startsWith('AB') ? 'afterburner' : 'startup');
  return '#step-' + tab + '-' + encodeURIComponent(issue.block);
}

const sequenceMarks=new Map();
function markSequenceCard(card){
  const issue=sequenceMarks.get(card.dataset.block);
  if(issue){
    card.dataset.issue=issue.error?'error':'warn';
    card.setAttribute('aria-description',issue.msg);
  }else if(card.dataset.issue){
    delete card.dataset.issue;
    card.removeAttribute('aria-description');
  }
}
function _applySeqValidation(d) {
  const issues = [...new Map((d.seq_issues || []).map(issue =>
    [JSON.stringify([issue.block, issue.msg, !!issue.error]), issue])).values()];
  const blocked = !!(d.seq_has_structural_errors || (d.seq_has_errors && !d.bench_mode));
  const banner = document.getElementById('seq-validation-banner');
  if (!banner) return;
  const routes = issues.map(sequenceIssueDestination);
  const customDetails = issues.map(iss => {
    const saved = loadedHwCfg.custom_blocks?.[iss.block];
    const condition = saved?.condition;
    return {
      label: saved?.label || customBlocks[iss.block]?.label,
      source: condition?.source || condition?.sensor
    };
  });
  const ecu = window.OTConnectedEcuId?.();
  const state = JSON.stringify([blocked, issues, routes, customDetails, ecu]);
  if (banner.dataset.state === state) return;
  banner.dataset.state = state;
  const notesOpen = banner.querySelector('details')?.open;
  const firstError = routes[issues.findIndex((issue, index) => issue.error && routes[index] !== '#seq-validation-banner')];
  let html = !blocked ? '' : firstError
    ? `<a class="seq-val-start-blocked" data-ot-warning-link href="${firstError}">START blocked. Review error.</a>`
    : '<div class="seq-val-start-blocked">START blocked. Review setup.</div>';
  let notes = '';
  const noteIds = [];
  sequenceMarks.clear();
  for (const [index, iss] of issues.entries()) {
    const advisory = !iss.error && /^(Timed light-up|No starter action:.*manual spooling|Prop pitch uses relay|Relight uses the higher)/i.test(iss.msg || '');
    const cls = iss.error ? 'seq-val-error' : advisory ? 'seq-val-note' : 'seq-val-warn';
    const issueLabels = {
      AutoRelight:'Automatic Relight', Flameout:'Flameout Protection', Overtemp:'Overtemperature Protection',
      OilSafety:'Oil Protection', Battery:'Battery / Bus Protection', Governor:'Power-Turbine Governor',
      DynamicIdle:'Automatic Idle Control'
    };
    const {label: customLabel, source} = customDetails[index];
    const friendlyBlock = BLOCKS[iss.block]?.label || customLabel || issueLabels[iss.block] || iss.block || 'Sequence';
    const block = esc(friendlyBlock);
    const tripSensor = {'P1 Hard Trip':'P1', 'P2 Hard Trip':'P2', 'Torque Hard Trip':'torque'}[iss.block];
    const guidance = tripSensor && /without.*sensor/i.test(iss.msg || '')
      ? ` Assign the ${tripSensor} sensor in Hardware or switch off Fault shutdown. The Dashboard can still use the limit.` : '';
    const missingConditionInput = iss.msg === 'Custom while-block sensor is not configured';
    const message = missingConditionInput
      ? `${source ? `Input “${source}”` : 'The condition input'} is not configured. Edit this block to select a fitted input, or restore its assignment in Hardware.`
      : (iss.msg || '') + guidance;
    const msg = esc(message);
    const text = `<b>${block}</b> ${msg}`;
    const href = routes[index];
    const row = href === '#seq-validation-banner' ? `<div class="${cls}">${text}</div>`
      : `<a class="${cls}" data-ot-warning-link href="${href}">${text}</a>`;
    if(!advisory && iss.block && !sequenceMarks.get(iss.block)?.error)
      sequenceMarks.set(iss.block,{error:iss.error,msg:message});
    if (advisory) { notes += row; noteIds.push(JSON.stringify([iss.block, message])); }
    else html += row;
  }
  document.querySelectorAll('.block-card[data-block]').forEach(markSequenceCard);
  banner.innerHTML = html + (notes ? `<details${notesOpen ? ' open' : ''}><summary>Setup notes</summary>${notes}</details>` : '');
  if (!notes) return;
  const panel = banner.querySelector('details');
  const key = 'ot_seq_notes_' + ecu;
  let seen = [];
  try { if (ecu) seen = JSON.parse(localStorage.getItem(key) || '[]'); } catch {}
  const count = noteIds.filter(id => !Array.isArray(seen) || !seen.includes(id)).length;
  const badge = document.createElement('span');
  function markRead() {
    if (!panel.open) return;
    badge.remove();
    try { if (ecu) localStorage.setItem(key, JSON.stringify(noteIds)); } catch {}
  }
  if (panel.open) markRead();
  else if (count) {
    badge.textContent = ' · ' + count + ' new';
    badge.style.color = 'var(--accent)';
    panel.querySelector('summary').append(badge);
    panel.ontoggle = markRead;
  }
}

// ------ Init ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
document.addEventListener('ot-ready', async () => {
  await loadAll();
  startSequenceTelemetryForPlatform();
}, { once:true });
