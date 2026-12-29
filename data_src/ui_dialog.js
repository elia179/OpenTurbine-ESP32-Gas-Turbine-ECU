(function () {
  'use strict';

  // Only commit on release over a sibling. A cancelled gesture leaves the draft intact.
  window.OTStepGrip = (row, steps, index, render) => {
    const grip=row.querySelector('.step-grip');
    grip.title='Drag to reorder or use the up and down arrow keys';
    grip.setAttribute('aria-label','Reorder step '+(index+1));
    grip.setAttribute('aria-keyshortcuts','ArrowUp ArrowDown');
    grip.innerHTML='<span class="drag-grip" aria-hidden="true"></span>';
    const move=to=>{
      const list=row.parentElement;
      if(!row.isConnected||grip.disabled||to===index||to<0||to>=steps.length)return;
      steps.splice(to,0,steps.splice(index,1)[0]);
      render();
      list.querySelectorAll('.step-grip')[to]?.focus();
    };
    grip.onkeydown=e=>{
      if(e.key==='ArrowUp'||e.key==='ArrowDown'){
        e.preventDefault();
        move(index+(e.key==='ArrowUp'?-1:1));
      }
    };
    grip.onpointerdown=e=>{
      if(!e.isPrimary||e.button!==0||grip.disabled)return;
      const rows=Array.from(row.parentElement.children).filter(el=>el.querySelector('.step-grip'));
      if(rows.length<2)return;
      grip.setPointerCapture(e.pointerId);
      const clear=()=>rows.forEach(el=>el.classList.remove('step-before','step-after'));
      const over=ev=>{
        const hit=document.elementFromPoint(ev.clientX,ev.clientY);
        return rows.findIndex(el=>el.contains(hit));
      };
      grip.onpointermove=ev=>{
        if(ev.pointerId!==e.pointerId)return;
        clear();
        const i=over(ev);
        if(i>=0&&i!==index)rows[i].classList.add(i<index?'step-before':'step-after');
      };
      grip.onpointerup=grip.onlostpointercapture=grip.onpointercancel=ev=>{
        if(ev.pointerId!==e.pointerId)return;
        clear();
        grip.onpointermove=grip.onpointerup=grip.onlostpointercapture=grip.onpointercancel=null;
        if(ev.type==='pointerup')move(over(ev));
      };
    };
  };

  // Compare the consumers in the edited profile, including the other editor.
  // A Set Variable destination writes a number and implies no unit by itself.
  const uses=(h,c)=>{
    const map=new Map();
    if(!h?.variables?.length)return map;
    function add(id,u,name,hash,sequence=false){
      if(!id||!u||u==='?')return;
      if(!map.has(id))map.set(id,[]);
      map.get(id).push({u,name,url:(sequence?'/sequence.html#':'/controllers.html#')+hash});
    }
    const purpose=id=>h.channel_registry?.inputs?.find(x=>x.id===id)?.purpose||id||'';
    const sensor=(id,delta=false)=>{
      const p=purpose(id);
      if(/^\$/.test(p))return '';
      if(/pressure|^(oil_press|fuel_press|p1|p2)$/.test(p))return 'b';
      if(/temperature|^(tot|tit|oil_temp)$/.test(p))return delta?'D':'C';
      if(/_speed$|_rpm$/.test(p))return 'r';
      if(/^(throttle|idle)(_in)?$|^ab_input$|^mavlink_throttle$/.test(p))return '%';
      if(/current|^@/.test(p))return 'A';
      if(/flow/.test(p))return 'f';
      return ({battery_voltage:'V',batt_voltage:'V',thrust:'N',torque:'t'})[p];
    };
    ['rpm','pressure','fuel'].forEach((key,i)=>add(h.controllers?.['idle_'+key+'_variable'],'rb%'[i],['Idle speed','Idle pressure','Idle fuel'][i],'cf-'+['di_tr','di_tp','fi_fixed'][i]));
    (h.oil_loops||[]).forEach((loop,i)=>{
      if(+loop.target_source===4)add(loop.target_variable,'b',(h.channel_registry?.outputs?.find(x=>x.id===loop.pump_output)?.name||'Oil pump')+' pressure target','oil-loop-controller-'+i);
    });
    (c.rules||[]).forEach((r,i)=>{
      const unit=sensor(r.source),k=+r.kind,t=+r.target_source_type||0;
      const field=(key,u,label)=>add(key==='target_source'?r.target_source:r[key+'_variable'],u,(r.name||'Controller '+(i+1))+' / '+(label||key.replaceAll('_',' ')),'rule-'+i);
      field('high','%','output high');
      if(k!==3&&!r.use_idle_as_mapping_minimum)field('low','%','output low');
      if(k===0){
        field('threshold',unit);field('hysteresis',sensor(r.source,true));field('confirm_ms','m');
      }else if(k===1){
        field('input_min',unit);field('input_max',unit);
      }else if(k===2){
        field('deadband',sensor(r.source,true));field('response_gain','g');field('integral_gain','i');
        if(!t||t===3)field(t?'target_source':'target_fixed',unit,'target');
        else{
          if(t!==2||!r.use_idle_rpm_as_target_minimum)field('target_low',unit);
          field('target_high',unit);
          if(t===2)for(const key of ['target_input_min','target_input_max'])field(key,sensor(r.target_source));
        }
      }
    });
    const types={OilPrime:'b%m',StarterSpin:'%prm%rmm',TempConfirm:'Cm',FlameConfirm:'m',Spool:'rm',ModifiedIdle:'x',RPMDrop:'rm',CooldownSpin:'%%bCm',WaitTOTCool:'Cm',GovernorHold:'mr',OilPumpOn:'%',ThrottleSet:'%',FuelPump2Set:'%',FuelPumpRamp:'%%m',FuelPulse:'mm'};
    for(const [key,tab] of Object.entries({startup:'startup',shutdown:'shutdown',ab:'afterburner',ab_shut:'ab-shut'})){
      (h[key+'_seq']||[]).forEach((block,i)=>{
        const w=h[key+'_wait_inputs']?.[i]||{},d=h.custom_blocks?.[block];
        const at=(id,u,what)=>add(id,u,tab+' '+(i+1)+' / '+(d?.label||block.replace(/([a-z])([A-Z])/g,'$1 $2'))+' '+what,'slot-'+tab+'-'+i,true);
        const action=a=>{
          if(a.enabled===false)return;
          if(!String(a.target||a.act).startsWith('$'))at(a.value_variable,a.type==='delay_ms'?'m':'%','value');
          at(a.ramp_variable,'s','ramp');
        };
        at(w.time_variable,block==='TimedDelay'?'s':'m','time');
        w.param_variables?.forEach((id,j)=>at(id,types[block]?.[j],''));
        for(const phase of ['enter','exit'])h[key+'_'+phase+'_actions']?.[i]?.forEach(action);
        if(d){
          at(d.threshold_variable,sensor(d.condition?.source||d.condition?.sensor,d.condition?.relative_to_entry),'threshold');
          at(d.time_variable,'m','time');at(d.stable_variable,'m','stable time');
          d.steps?.forEach(action);
        }
      });
    }
    return map;
  };
  let saved=new Map();
  window.OTUnits={
    baseline(h,c){saved=uses(h,c);},
    async review(h,c){
      const label=u=>({b:'bar',C:'°C',D:'°C change',s:'seconds',m:'ms',p:'%/s',t:'Nm',f:'L/min',r:'RPM',g:'gain',i:'gain/s',x:'multiplier'})[u]||u;
      const messages=[],links=[];
      for(const [id,rows] of uses(h,c)){
        const v=h.variables.find(x=>x.id===id);
        const old=saved.get(id)||[];
        const distinct=[...new Set(rows.map(x=>x.u))];
        if(!v||distinct.length<2||distinct.every(u=>old.some(x=>x.u===u)))continue;
        messages.push('\u201c'+v.name+'\u201d uses different units ('+distinct.map(label).join(' and ')+').');
        for(const u of distinct){
          const x=rows.find(y=>y.u===u);
          links.push({label:x.name+' ('+label(u)+')',url:x.url,keepDraft:true});
        }
      }
      return !messages.length||OTDialog.confirm(messages.join('\n')+'\n\nEach field uses the same number without conversion. The dashboard will show it without a unit. Keep these uses?',{title:'Different units for one variable',links,confirmText:links.length>2?'Keep all':'Keep both',cancelLabel:'Go back'});
    }
  };

  // Decorate only the editor that just rendered. No telemetry or polling.
  window.OTVariableLinks = function(root,rows,external=false) {
    if(!rows?.length)return;
    for(const field of root.querySelectorAll('select')) {
      const wrap=field.closest('.var-number');
      const v=rows.find(row=>row.id===field.value);
      const old=field.nextElementSibling;
      if(old?.classList.contains('variable-settings')){
        old.remove();
        field.removeAttribute('title');
      }
      if(wrap){
        field.title='Choose a variable whose range fits this field, or keep the typed number.';
        // Keep full ranges in the menu without clipping the selected name on phones.
        field.querySelector('option[label]')?.removeAttribute('label');
        if(v)field.selectedOptions[0].label=v.name;
      }
      if(!v)continue;
      const link=document.createElement('a');
      link.className='variable-settings';
      link.href=(external?'/controllers.html':'')+'#var-'+encodeURIComponent(v.id);
      if(external)link.target='_blank';
      link.textContent=wrap?'Variable settings · '+v.minimum+'–'+v.maximum:'Variable settings';
      link.title=field.title=v.name+' starts at '+v.initial+' and can change between '+v.minimum+' and '+v.maximum+'.';
      if(!external)link.onclick=()=>{if(location.hash===link.hash)revealConfigDeepLink();};
      field.after(link);
    }
  };


  // Bound automatically generated display names without splitting UTF-8 text.
  // User-entered names are validated separately and are never shortened here.
  window.OTTruncateUtf8 = function(value, maxBytes) {
    const encoder=new TextEncoder();let bytes=0,result='';
    for(const character of String(value??'')) {
      const length=encoder.encode(character).length;
      if(bytes+length>maxBytes)break;
      result+=character;bytes+=length;
    }
    return result;
  };

  window.OTRegistryInputIsBinary = function(channel) {
    const id = String(channel?.id || '');
    const role = String(channel?.role || '');
    const purpose = String(channel?.purpose || '');
    return [0,8].includes(Number(channel?.driver)) ||
      ['digital_switch','switch','fault','estop','inhibit_start','low_oil_switch','oil_zero_switch','sequence_gate','ab_arm','ab_fire','limp_mode','flame'].includes(role) ||
      ['digital_switch','fault','start_switch','stop_switch','emergency_stop','inhibit_start','low_oil_switch','oil_zero_switch','sequence_gate','ab_arm','ab_fire','limp_mode','flame','ab_flame'].includes(purpose) ||
      (!purpose && ['start_switch','stop_switch','emergency_stop'].includes(id));
  };

  // A phase-torque pickup can supply a built-in RPM input without a separate registry card.
  window.OTPhaseSpeedInput = function(hardware) {
    const inputs = hardware?.channel_registry?.inputs || [];
    const torque = inputs.find(row => row?.installed !== false && row?.purpose === 'torque' &&
      Number(row.driver) === 2 && Number(row.torque_interface) === 2);
    const source = Number(torque?.phase_speed_source);
    if (source !== 1 && source !== 2) return null;
    const purpose = source === 1 ? 'n1_speed' : 'n2_speed';
    if (inputs.some(row => row?.installed !== false && row?.purpose === purpose)) return null;
    return {id:source === 1 ? 'n1_rpm' : 'n2_rpm', name:source === 1 ? 'N1 RPM' : 'N2 RPM',
      purpose, role:'speed', driver:2, pin:torque.pin};
  };

  // Compare the edited fields with the stored file, allowing for the ECU's
  // floating-point precision. Arrays must have the same length and order.
  window.OTStoredFieldsMatch = function matches(stored, edited) {
    if (Array.isArray(edited)) return Array.isArray(stored) && stored.length === edited.length &&
      edited.every((value, index) => matches(stored[index], value));
    if (edited && typeof edited === 'object') return stored && typeof stored === 'object' &&
      !Array.isArray(stored) && Object.entries(edited).every(([key, value]) => matches(stored[key], value));
    if (typeof edited === 'number' && typeof stored === 'number')
      return Math.abs(stored - edited) <= Math.max(1e-6, Math.abs(edited) * 1e-6);
    return stored === edited;
  };

  // Verify an ambiguous response by reading flash from the same ECU. Never
  // replay a write automatically or infer success from connectivity alone.
  async function verifyStoredPatch(url, patch, expectedEcu) {
    if (!expectedEcu || !Object.keys(patch).length) return null;
    const {value, ecu} = await window.OTReadJson('/api/ecu_config', {
      attempts: 10, timeoutMs: 3000, budgetMs: 22000, withEcu: true
    });
    if (ecu !== expectedEcu) return null;
    const hardware = url.split('?')[0] === '/api/hardware';
    const {_settings_patch: settingsPatch, channel_registry_calibration: calibration, ...fields} = patch;
    if (!window.OTStoredFieldsMatch(hardware ? value?.hardware : value?.settings, fields) ||
        (settingsPatch && !window.OTStoredFieldsMatch(value?.settings, settingsPatch))) return null;
    if (hardware && calibration) {
      const {id, direction, _capture, ...values} = calibration;
      const channels = value?.hardware?.channel_registry?.[direction === 'output' ? 'outputs' : 'inputs'];
      const channel = channels?.find(entry => entry.id === id);
      if (!channel || !window.OTStoredFieldsMatch(channel, values)) return null;
    }
    const status = await window.OTReadJson('/api/status', {attempts:1, timeoutMs:1800, withEcu:true}).catch(() => null);
    if (status?.ecu && status.ecu !== expectedEcu) return null;
    return {response:new Response(null, {headers:{'X-OpenTurbine-ECU':ecu}}),
      data:{ok:true, verified:true, reboot:status?.ecu === ecu && status.value?.restart_pending === true}};
  }

  window.OTSavePatch = async function (url, patch, returnRejections = false, expectedEcu = '', expectedBoot) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const query = new URLSearchParams();
      if (expectedEcu) query.set('ecu_id',expectedEcu);
      if (Number.isInteger(expectedBoot)) query.set('boot_count',expectedBoot);
      const target = query.size ? url + (url.includes('?') ? '&' : '?') + query.toString() : url;
      const request = {
        method:'PATCH', headers:{'Content-Type':'application/json'},
        body:JSON.stringify(patch), signal:controller.signal
      };
      let response, data;
      for (const delay of [0, 200, 400, 800]) {
        if (delay) await new Promise(resolve => setTimeout(resolve, delay));
        response = await fetch(target, request);
        data = await response.json().catch(() => null);
        // The apply gate refused the request before any write. Every attempt
        // still checks the ECU identity and any supplied capture boot count.
        const rejectedBeforeWrite = expectedEcu && response.status === 409 &&
          data?.error === 'START transition or another configuration update is in progress';
        if (!rejectedBeforeWrite) break;
      }
      // Some pages render validation rejections themselves; preserve their response contract.
      if ((!response.ok || data?.ok === false) && returnRejections) return {response, data:data ?? {}};
      if (!response.ok || data?.ok === false) {
        const detail = [data?.error || data?.reason, data?.detail].filter(Boolean).join('. ');
        const error = new Error(detail || `Save HTTP ${response.status}`);
        error.rebooting = data?.rebooting === true;
        error.expectedEcu = expectedEcu;
        throw error;
      }
      if (data?.ok === true) return {response, data};
    } catch (error) {
      if (!controller.signal.aborted && !(error instanceof TypeError)) throw error;
    } finally { clearTimeout(timeout); }
    const verified = await verifyStoredPatch(url, patch, expectedEcu).catch(() => null);
    if (verified) return verified;
    throw new Error('Save unconfirmed. Edits kept. Reconnect to the same ECU and check saved values before retrying.');
  };

  window.OTSavedMessage = (data = {}) => data.applying === true
    ? 'Saved · ECU applying changes…'
    : data.verified ? 'Saved to ECU storage' : 'Saved';

  window.OTConfirmConfigApply = async function (data, expectedEcu, failureMessage) {
    const generation = data?.apply_generation;
    if (!Number.isInteger(generation) || generation <= 0) return false;
    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const status = await window.OTReadJson('/api/status?apply_generation=' + generation,
        {withEcu:true, attempts:1, timeoutMs:1500}).catch(() => null);
      if (status?.ecu && status.ecu !== expectedEcu)
        throw new Error('The connected ECU changed before apply was confirmed. Reconnect to the original ECU and reload.');
      if (status?.ecu === expectedEcu) {
        if (Number.isInteger(data.apply_boot) && status.value?.boot_count !== data.apply_boot)
          throw new Error('The ECU restarted before apply was confirmed. Reload and verify the saved values.');
        if (status.value?.apply_result === 'applied') return true;
        if (status.value?.apply_result === 'failed')
          throw new Error(failureMessage || 'The ECU could not apply the changes. Reload and verify the saved values before retrying.');
      }
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    throw new Error('The ECU acknowledged the save, but apply could not be confirmed. Reload and verify the saved values before retrying.');
  };

  // A page changing Hardware and Settings sends both diffs in one request.
  window.OTSaveHardwarePatch = function (patch, source = '', settings = null, expectedEcu = '', expectedBoot) {
    const payload = settings && Object.keys(settings).length ? {...patch, _settings_patch:settings} : patch;
    const url = '/api/hardware' + (source ? '?source=' + encodeURIComponent(source) : '');
    const save = () => window.OTSavePatch(url, payload, false, expectedEcu, expectedBoot);
    return window.OTWithTelemetryPaused ? window.OTWithTelemetryPaused(save) : save();
  };

  // Configuration reads can briefly compete with another page's snapshot.
  // Retry only reads, honour the ECU's delay, and bound the whole operation.
  window.OTReadJson = async function(url, {attempts = 5, timeoutMs = 8000, budgetMs = 25000, withEcu = false} = {}) {
    const deadline = Date.now() + budgetMs;
    let lastError;
    for (let attempt = 0; attempt < attempts; ++attempt) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(timeoutMs, remaining));
      let delay = 350 + attempt * 250 + Math.random() * 250;
      try {
        const response = await fetch(url, {cache:'no-store', signal:controller.signal});
        if (response.ok) {
          const value = JSON.parse(await response.text());
          return withEcu ? {value, ecu:response.headers.get('X-OpenTurbine-ECU')} : value;
        }
        // Drain the rejection before waiting so it does not retain a socket.
        const body = await response.text();
        let detail;
        try { detail = JSON.parse(body); } catch (_) {}
        const error = new Error(detail?.error || url + ' returned HTTP ' + response.status);
        error.retryableRead = [409, 429, 503].includes(response.status);
        const seconds = Number(response.headers.get('Retry-After'));
        if (Number.isFinite(seconds) && seconds > 0)
          delay = Math.max(delay, Math.min(seconds * 1000, 3000));
        throw error;
      } catch (error) {
        lastError = error;
        const retryable = error.retryableRead === true ||
          (error.retryableRead === undefined && (error instanceof TypeError || error.name === 'AbortError'));
        if (!retryable || pageFetchController.signal.aborted || attempt + 1 >= attempts) throw error;
      } finally { clearTimeout(timer); }
      if (deadline - Date.now() <= delay) break;
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    throw lastError || new Error(url + ' read timed out');
  };

  // Abort API reads that are still in flight when leaving a page. Otherwise
  // they can occupy the Classic ESP32's small TCP pool behind the next page
  // load. Combine this page-lifetime signal with caller timeout signals.
  const nativeFetch = window.fetch.bind(window);
  let pageFetchController = new AbortController();
  let pendingPageFetches = 0;
  let largeReadChain = Promise.resolve();
  const pageFetchWaiters = new Set();
  const waitForPageFetches = (timeoutMs) => {
    if (!pendingPageFetches) return Promise.resolve(true);
    return new Promise(resolve => {
      const done = value => {
        clearTimeout(timer);
        pageFetchWaiters.delete(done);
        resolve(value);
      };
      const timer = setTimeout(() => done(false), timeoutMs);
      pageFetchWaiters.add(done);
    });
  };
  window.fetch = (input, init = {}) => {
    const requestUrl = typeof input === 'string' ? input : input.url;
    const method = String(init.method || (typeof input !== 'string' && input.method) || 'GET').toUpperCase();
    const pathname = new URL(requestUrl, location.href).pathname;
    // ECUs can share the same access-point IP. Load the saved configuration
    // from the connected ECU when opening a page or checking before a save.
    const configRead = method === 'GET' && (pathname === '/api/config' || pathname === '/api/hardware');
    const requestController = new AbortController();
    const signals = [pageFetchController.signal, init.signal].filter(Boolean);
    const abort = () => requestController.abort();
    for (const signal of signals) {
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    pendingPageFetches++;
    const performFetch = () => nativeFetch(input, {
      ...init, ...(configRead ? {cache:'no-store'} : {}), signal: requestController.signal
    })
      .then(async response => {
        // Do not report a JSON fetch as settled merely because its headers
        // arrived. Navigation must wait until the small ECU response body has
        // actually drained from the Classic's one-shot HTTP connection.
        if (response.headers.get('content-type')?.includes('application/json')) {
          // Keep the caller's abort signal connected through mutation ACK
          // bodies too. Resolving at headers then removing this listener let
          // a truncated firmware/save acknowledgement wait indefinitely.
          await response.clone().text();
        } else if (method === 'GET' && pathname.startsWith('/api/')) {
          // CSV and binary API downloads need the same timeout/navigation
          // lifetime. Native link downloads are unaffected by this wrapper.
          await response.clone().arrayBuffer();
        }
        if (response.ok && (configRead || (method === 'GET' &&
            (pathname === '/api/data' || pathname === '/api/telemetry' || pathname === '/api/session/status')))) {
          window.OTSetup.scope(response);
        }
        return response;
      })
      .finally(() => {
        signals.forEach(signal => signal.removeEventListener('abort', abort));
        pendingPageFetches = Math.max(0, pendingPageFetches - 1);
        if (!pendingPageFetches) {
          for (const done of [...pageFetchWaiters]) done(true);
        }
      });
    // Config, hardware, and the full telemetry snapshot are deliberately large
    // and share one bounded response buffer on Classic ESP32. Page scripts may
    // ask for them from independent startup tasks, so serialize them here
    // without making every caller know about the transport constraint.
    const largeRead = configRead || (method === 'GET' && pathname === '/api/data');
    if (!largeRead) return performFetch();
    const queued = largeReadChain.catch(() => {}).then(performFetch);
    largeReadChain = queued.then(() => undefined, () => undefined);
    // A caller's deadline also applies while waiting for the shared read slot.
    // Keep the physical queue intact, but settle the cancelled caller promptly;
    // its already-aborted signal prevents a later queued request being sent.
    return new Promise((resolve, reject) => {
      const cancelled = () => reject(new DOMException('The read was aborted', 'AbortError'));
      if (requestController.signal.aborted) cancelled();
      else requestController.signal.addEventListener('abort', cancelled, {once:true});
      queued.then(value => {
        requestController.signal.removeEventListener('abort', cancelled);
        resolve(value);
      }, error => {
        requestController.signal.removeEventListener('abort', cancelled);
        reject(error);
      });
    });
  };
  const abortPageFetches = () => pageFetchController.abort();
  const waitForWindowLoad = (timeoutMs) => {
    if (document.readyState === 'complete') return Promise.resolve(true);
    return new Promise(resolve => {
      const done = value => {
        clearTimeout(timer);
        window.removeEventListener('load', loaded);
        resolve(value);
      };
      const loaded = () => done(true);
      const timer = setTimeout(() => done(false), timeoutMs);
      window.addEventListener('load', loaded, { once: true });
    });
  };
  window.addEventListener('pagehide', abortPageFetches);
  window.addEventListener('pageshow', event => {
    if (event.persisted && pageFetchController.signal.aborted) {
      pageFetchController = new AbortController();
    }
  });
  let navigationStarting = false;
  let navigationNotice;
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    navigationStarting = false;
    navigationNotice?.remove();
    document.documentElement.style.cursor = '';
  });
  window.OTIsSamePageWarningLink = (anchor, target) => {
    if (!anchor.hasAttribute('data-ot-warning-link') || target.origin !== location.origin || target.pathname !== location.pathname) return false;
    const current = new URL(location.href);
    const destination = new URL(target.href);
    current.searchParams.delete('v');
    destination.searchParams.delete('v');
    return current.search === destination.search;
  };
  function installWarningNavigation(root = document) {
    const bannerSelector = '[id$="banner"], .error-banner, .warning-banner, .cfg-inline-warn, .fault-actions';
    root.querySelectorAll(`${bannerSelector.split(', ').map(selector => selector + ' a[href]').join(', ')}`)
      .forEach(anchor => {
        if (!anchor.hasAttribute('data-ot-warning-link')) anchor.setAttribute('data-ot-warning-link', '');
      });
    const missingActions = {
      'config-storage-banner':['/system.html#system-backup-restore','Review backup and restore'],
      'limited-run-banner':['/tools.html','Review reduced-power diagnostics'],
      'surge-warn-banner':['/log.html','Review event evidence']
    };
    Object.entries(missingActions).forEach(([id, [url, label]]) => {
      const banner = document.getElementById(id);
      if (!banner || banner.querySelector('a[href]')) return;
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.setAttribute('data-ot-warning-link', '');
      anchor.style.cssText = 'color:inherit;text-decoration:underline;margin-left:.5rem';
      anchor.textContent = label + ' →';
      banner.appendChild(anchor);
    });
  }
  const startWarningNavigation = () => {
    installWarningNavigation();
    new MutationObserver(() => installWarningNavigation()).observe(document.body, {childList:true, subtree:true});
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startWarningNavigation, {once:true});
  else startWarningNavigation();
  document.addEventListener('click', async event => {
    const anchor = event.target.closest?.('nav a[href], a[data-ot-warning-link][href]');
    if (!anchor || event.defaultPrevented || event.button !== 0 || event.metaKey
        || event.ctrlKey || event.shiftKey || event.altKey || anchor.target === '_blank') return;
    const target = new URL(anchor.href, location.href);
    if (target.origin !== location.origin) return;
    // Local warning links reveal a Sequence tab without stopping its polling.
    if (window.OTIsSamePageWarningLink(anchor, target)) {
      event.preventDefault();
      if (target.hash === location.hash) window.dispatchEvent(new Event('hashchange'));
      else location.hash = target.hash;
      requestAnimationFrame(() => {
        const element = document.getElementById(decodeURIComponent(target.hash.slice(1)));
        if (!element) return;
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          if (parent.tagName === 'DETAILS') parent.open = true;
        }
        element.scrollIntoView({behavior:'smooth', block:'center'});
        element.focus({preventScroll:true});
      });
      return;
    }
    const release = document.querySelector('script[data-ot-version]')?.dataset.otVersion;
    if (release) target.searchParams.set('v', release);
    if (target.href === location.href) return;
    event.preventDefault();
    if (navigationStarting) return;
    navigationStarting = true;
    document.documentElement.style.cursor = 'progress';
    navigationNotice = document.createElement('div');
    navigationNotice.className = 'ot-navigation-notice';
    navigationNotice.setAttribute('role', 'status');
    navigationNotice.textContent = 'Loading\u2026';
    document.body.appendChild(navigationNotice);
    window.dispatchEvent(new Event('ot:navigation-prepare'));
    // The navigation bar can be clicked while the Classic is still streaming
    // this page's CSS/JS. Finish load-blocking files before leaving so Chrome
    // does not abandon a LittleFS response and occupy a scarce TCP connection.
    await Promise.all([
      waitForWindowLoad(6000),
      waitForPageFetches(4000),
      typeof window.OTWaitForTelemetryIdle === 'function'
        ? window.OTWaitForTelemetryIdle(1600) : Promise.resolve(true),
      typeof window.OTWaitForPageTelemetryIdle === 'function'
        ? window.OTWaitForPageTelemetryIdle(1600) : Promise.resolve(true)
    ]);
    // Stop page-local polling only after its current complete REST response
    // has drained; abandoning a large response mid-frame can retain a scarce
    // Classic TCP connection until the stack releases it.
    window.dispatchEvent(new Event('ot:navigation-start'));
    abortPageFetches();
    // Give AsyncTCP one scheduling window to process request completion and
    // cancellation before opening the replacement page.
    setTimeout(() => location.assign(target.href), 200);
  });

  // Phones: focus on a text field opens the keyboard. Tapping away must close
  // it, and nothing but a tap on a field may open it again.
  const touchOnly=()=>matchMedia('(pointer:coarse)').matches;
  const typing=el=>!!el?.matches?.('textarea,input:not([type=checkbox],[type=radio],[type=button],[type=range],[type=color],[type=file])');
  function returnFocus(el) {
    if(touchOnly()&&typing(el))document.activeElement?.blur();
    else el?.focus?.({preventScroll:true});
  }
  let tappedAway=null,tappedAt=0;
  document.addEventListener('pointerdown',event=>{
    const active=document.activeElement;
    tappedAway=event.pointerType==='touch'&&typing(active)&&!typing(event.target)?active:null;
    tappedAt=Date.now();
  },true);
  const justLeft=()=>tappedAway&&Date.now()-tappedAt<1000;
  // pointerup follows a tap, not a scroll.
  document.addEventListener('pointerup',event=>{
    if(justLeft()&&!event.target.closest('button,a,select,summary,input'))tappedAway.blur();
  },true);
  document.addEventListener('click',event=>{
    // Free space inside a label belongs to its field and would focus it again.
    if(justLeft()&&!event.target.closest('button,a,select,summary,input')&&typing(event.target.closest('label')?.control))event.preventDefault();
  },true);
  document.addEventListener('focusin',event=>{
    if(justLeft()&&typing(event.target)&&!event.target.closest('.ot-dialog-overlay'))event.target.blur();
  });

  // One keyboard-focus rule for confirmations and the existing page modals.
  const modalSelector='.ot-dialog-overlay,.save-recap-backdrop,.registry-add-backdrop,#block-picker-dlg,#custom-dlg,[role="dialog"][aria-modal="true"]';
  const watchedModals=new WeakSet();
  const visibleModal=el=>el.getClientRects().length&&getComputedStyle(el).visibility!=='hidden';
  function topModal() {
    return Array.from(document.querySelectorAll(modalSelector)).filter(visibleModal)
      .sort((a,b)=>(parseInt(getComputedStyle(a).zIndex)||0)-(parseInt(getComputedStyle(b).zIndex)||0)).pop();
  }
  function modalTargets(modal) {
    return Array.from(modal.querySelectorAll('button,input,select,textarea,a[href],[tabindex]'))
      .filter(el=>!el.disabled&&el.tabIndex>=0&&!el.closest('[inert]')&&visibleModal(el));
  }
  function focusModal(modal,last=false) {
    const targets=modalTargets(modal);
    let target=last?targets[targets.length-1]:targets[0];
    if(touchOnly()&&typing(target)&&!modal.matches('.ot-dialog-overlay'))target=null;
    if(!target)modal.tabIndex=-1;
    (target||modal).focus({preventScroll:true});
  }
  function watchModal(modal) {
    if(watchedModals.has(modal))return;
    watchedModals.add(modal);
    if(!modal.hasAttribute('role'))modal.setAttribute('role','dialog');
    modal.setAttribute('aria-modal','true');
    let open=false,previous=null;
    new MutationObserver(()=>{
      const shown=!!visibleModal(modal);
      if(shown&&!open){previous=document.activeElement;if(topModal()===modal&&!modal.contains(previous))focusModal(modal);}
      else if(!shown&&open&&(modal.contains(document.activeElement)||document.activeElement===document.body)&&previous?.isConnected&&!previous.closest('[inert]')&&visibleModal(previous))returnFocus(previous);
      open=shown;
    }).observe(modal,{attributes:true,attributeFilter:['style','class']});
  }
  document.addEventListener('focusin',event=>{
    const modal=topModal();if(modal&&!modal.contains(event.target))focusModal(modal);
  },true);
  document.addEventListener('keydown',event=>{
    if(event.key!=='Tab')return;
    const modal=topModal();if(!modal)return;
    const targets=modalTargets(modal),index=targets.indexOf(document.activeElement);
    if(index<0||event.shiftKey&&index===0||!event.shiftKey&&index===targets.length-1){event.preventDefault();focusModal(modal,event.shiftKey);}
  },true);
  const watchPageModals=()=>document.querySelectorAll(modalSelector).forEach(watchModal);
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',watchPageModals,{once:true});else watchPageModals();

  let activeResolve = null;
  let previousFocus = null;
  let activeOptions = null;

  function ensureDialog() {
    let overlay = document.getElementById('ot-app-dialog');
    if (overlay) return overlay;

    const style = document.createElement('style');
    style.textContent = `
      .ot-dialog-overlay{position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:1rem;background:rgba(0,0,0,.76)}
      .ot-dialog-overlay.show{display:flex}
      .ot-dialog-card{width:min(620px,96vw);max-height:88vh;display:flex;flex-direction:column;background:var(--surface,#17171a);color:var(--text,#f5f5f7);border:1px solid var(--border-light,#42424a);border-radius:10px;box-shadow:0 20px 70px rgba(0,0,0,.55)}
      .ot-dialog-header{padding:1rem 1.1rem .7rem;font-size:.9rem;font-weight:800}
      .ot-dialog-message{padding:.25rem 1.1rem 1rem;color:var(--text-2,#cecdd4);font-size:.82rem;line-height:1.55;white-space:pre-wrap;overflow:auto}
      .ot-dialog-links{display:none;flex-wrap:wrap;gap:.45rem;padding:0 1.1rem 1rem}
      .ot-dialog-links button{min-height:36px;padding:.35rem .65rem;font-size:.8rem;background:transparent;color:var(--cyan,#36dfe8);border:1px solid var(--border-light,#42424a)}
      .ot-dialog-input{box-sizing:border-box;margin:0 1.1rem 1rem;width:calc(100% - 2.2rem);max-width:calc(100% - 2.2rem);min-width:0;min-height:44px;padding:.55rem .7rem;background:var(--bg,#101012);color:var(--text,#f5f5f7);border:1px solid var(--border-light,#42424a);border-radius:6px;font:inherit}
      .ot-dialog-check{display:none;align-items:center;gap:.5rem;margin:0 1.1rem 1rem;color:var(--text-2,#cecdd4);font-size:.8rem;line-height:1.4}
      .ot-dialog-check input{flex:0 0 auto}
      .ot-dialog-actions{display:flex;justify-content:flex-end;gap:.6rem;padding:.85rem 1.1rem;border-top:1px solid var(--border,#313135)}
      .ot-dialog-actions button{min-height:44px}
      .ot-dialog-actions .danger{background:var(--red,#ff4d5f);border-color:var(--red,#ff4d5f);color:#fff}
      @media(max-width:520px){.ot-dialog-overlay{align-items:flex-end;padding:.6rem}.ot-dialog-card{width:100%;max-height:92vh}.ot-dialog-actions{flex-wrap:wrap}.ot-dialog-actions button{flex:1 1 120px}}
    `;
    document.head.appendChild(style);

    overlay = document.createElement('div');
    overlay.id = 'ot-app-dialog';
    overlay.className = 'ot-dialog-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'ot-dialog-title');
    overlay.setAttribute('aria-describedby', 'ot-dialog-message');
    overlay.innerHTML = `
      <div class="ot-dialog-card">
        <div class="ot-dialog-header" id="ot-dialog-title"></div>
        <div class="ot-dialog-message" id="ot-dialog-message"></div>
        <div class="ot-dialog-links" id="ot-dialog-links"></div>
        <input class="ot-dialog-input" id="ot-dialog-input" type="text" style="display:none">
        <label class="ot-dialog-check" id="ot-dialog-check-wrap"><input id="ot-dialog-check" type="checkbox"><span id="ot-dialog-check-label"></span></label>
        <div class="ot-dialog-actions">
          <button type="button" id="ot-dialog-cancel" style="display:none">Cancel</button>
          <button type="button" id="ot-dialog-confirm">OK</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    watchModal(overlay);
    overlay.addEventListener('keydown', event => {
      if (event.key === 'Escape' && document.getElementById('ot-dialog-cancel').style.display !== 'none') finish(false);
    });
    document.getElementById('ot-dialog-cancel').addEventListener('click', () => finish(false));
    document.getElementById('ot-dialog-confirm').addEventListener('click', () => finish(true));
    return overlay;
  }

  function finish(accepted) {
    const overlay = document.getElementById('ot-app-dialog');
    if (!overlay) return;
    const input = document.getElementById('ot-dialog-input');
    const value = accepted ? (input.style.display === 'none' ? true : input.value) : false;
    if (accepted && activeOptions?.rememberKey && document.getElementById('ot-dialog-check')?.checked) {
      try { localStorage.setItem(activeOptions.rememberKey, '1'); } catch (_) {}
    }
    overlay.classList.remove('show');
    returnFocus(previousFocus);
    const resolve = activeResolve;
    activeResolve = null;
    activeOptions = null;
    if (resolve) resolve(value);
  }

  function open(message, options) {
    const overlay = ensureDialog();
    if (activeResolve) activeResolve(false);
    activeOptions = options;
    previousFocus = document.activeElement;
    document.getElementById('ot-dialog-title').textContent = options.title || 'OpenTurbine';
    document.getElementById('ot-dialog-message').textContent = String(message || '');
    const links = document.getElementById('ot-dialog-links');
    links.replaceChildren();
    const linkItems = Array.isArray(options.links) ? options.links : [];
    linkItems.forEach(item => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = String(item?.label || 'Open setting');
      button.addEventListener('click', () => {
        const selector = String(item?.target || '');
        const route = String(item?.url || '');
        finish(false);
        if (route) {
          const destination = new URL(route, location.href);
          if (destination.origin === location.origin) {
            // Use the normal warning-link path: same-page links reveal the
            // field without reloading drafts; cross-page links retain the
            // existing unsaved-change guard.
            if(item.keepDraft&&destination.pathname!==location.pathname){
              window.open(destination.href,'_blank','noopener');return;
            }
            const anchor=document.createElement('a');anchor.href=destination.href;anchor.setAttribute('data-ot-warning-link','');
            document.body.appendChild(anchor);anchor.click();anchor.remove();
          }
          return;
        }
        if (selector.startsWith('#') && typeof window.revealConfigDeepLink==='function') {
          if(location.hash===selector)window.dispatchEvent(new Event('hashchange'));
          else location.hash=selector;
          return;
        }
        setTimeout(() => {
          const target = selector ? document.querySelector(selector) : null;
          if (!target) return;
          for (let parent = target.parentElement; parent; parent = parent.parentElement) {
            if (parent.tagName === 'DETAILS') parent.open = true;
          }
          target.scrollIntoView({behavior:'smooth', block:'center'});
          target.focus({preventScroll:true});
          target.closest('.cfg-field')?.classList.add('deep-link-target');
          setTimeout(() => target.closest('.cfg-field')?.classList.remove('deep-link-target'), 1800);
        }, 0);
      });
      links.appendChild(button);
    });
    links.style.display = linkItems.length ? 'flex' : 'none';
    const input = document.getElementById('ot-dialog-input');
    input.style.display = options.prompt ? '' : 'none';
    input.value = options.value || '';
    input.placeholder = options.placeholder || '';
    const checkWrap = document.getElementById('ot-dialog-check-wrap');
    const check = document.getElementById('ot-dialog-check');
    checkWrap.style.display = options.checkboxLabel ? 'flex' : 'none';
    check.checked = false;
    document.getElementById('ot-dialog-check-label').textContent = options.checkboxLabel || '';
    const cancel = document.getElementById('ot-dialog-cancel');
    cancel.style.display = options.cancel ? '' : 'none';
    cancel.textContent = options.cancelLabel || 'Cancel';
    const confirm = document.getElementById('ot-dialog-confirm');
    confirm.textContent = options.confirmText || options.confirmLabel || 'OK';
    confirm.classList.toggle('danger', !!options.danger);
    overlay.classList.add('show');
    setTimeout(() => (options.prompt ? input : confirm).focus(), 0);
    return new Promise(resolve => { activeResolve = resolve; });
  }

  window.OTDialog = {
    alert(message, options = {}) {
      return open(message, {title:'Attention required', confirmLabel:'OK', ...options});
    },
    confirm(message, options = {}) {
      return open(message, {title:'Confirm action', cancel:true, confirmLabel:'Continue', ...options});
    },
    prompt(message, options = {}) {
      return open(message, {title:'Confirmation required', cancel:true, prompt:true, confirmLabel:'Confirm', ...options});
    }
  };

  const validationRoutes = [
    [/^Temperature fuel reduction/,'#cf-pb_egte','Temperature fuel reduction'],
    [/^Pressure 1 fuel reduction/,'#cf-pb_p1e','Pressure 1 fuel reduction'],
    [/^Pressure 2 fuel reduction/,'#cf-pb_p2e','Pressure 2 fuel reduction'],
    [/^Torque fuel reduction/,'#cf-pb_tqe','Torque fuel reduction'],
    [/Windmilling/i,'#cf-so_en','Windmilling oil'],
    [/custom controller|operating state|fitted input|feedback signal|output is unavailable|owns this output|mapped input|target-source/i,'#controller-overview','Custom controllers'],
    [/N2 Pullback Full|N2 pullback should/i,'#cf-pb_n2e','N2 pullback'],
    [/Cluster N2/i,'/system.html#cf-cl_n2','N2 display warning'],
    [/Governor target plus/i,'#controller-overview','N2 controller'],
    [/N2-based idle target/i,'#cf-di_tr','N2 idle target'],
    [/N2 overspeed|Maximum N2/i,'#cf-n2_rpm_limit','N2 protection'],
    [/N1 pullback/i,'#cf-pb_n1e','N1 pullback'],
    [/Automatic Idle|Idle target/i,'#cf-di_src','Automatic idle'],
    [/Pulsed Starter/i,'/sequence.html#starter-assist','Starter assist in Sequence'],
    [/relight/i,'#cf-rl_en','Automatic relight'],
    [/Oil Arm|startup oil-pressure minimum/i,'/sequence.html#oil-arm-min','Startup oil pressure in Sequence'],
    [/Normal Running Oil Pressure|Running Oil \(/i,'/controllers.html#oil-pressure-control','Normal running oil pressure'],
    [/Low-Pressure Limit|Running Low-Pressure (?:Limit|Shutdown)|Running Oil Min|oil pressure fault|General oil pressure protection/i,'/safety.html#oil-pressure-protection','Running low-pressure limit'],
    [/Pre-Start EGT/i,'#cf-sf_hs','Pre-start temperature'],
    [/STARTUP EGT limit|startup hard EGT/i,'#cf-sf_st','STARTUP EGT limit'],
    [/EGT Soft/i,'#cf-tot_safe_margin','Temperature warning margin'],
    [/TIT Limit/i,'#cf-sf_tit','TIT limit'],
    [/TOT Limit|over-temperature/i,'#cf-tot_limit','TOT limit'],
    [/Afterburner|AB /i,'#cf-ab_pcm','Afterburner'],
    [/EGT Pullback Full/i,'#cf-pb_egte','Temperature pullback'],
    [/P1 Pullback Full/i,'#cf-pb_p1e','P1 pullback'],
    [/P2 Pullback Full/i,'#cf-pb_p2e','P2 pullback'],
    [/Torque Pullback Full/i,'#cf-pb_tqe','Torque pullback'],
    [/Governor target/i,'#controller-overview','N2 controller'],
    [/Min RPM/i,'#cf-min_rpm','Minimum running speed']
  ];
  const relatedRoutes = [
    [/Pulsed Starter Assist threshold/i,'/sequence.html#starter-target','StarterSpin N1 target in Sequence'],
    [/Startup oil-pressure minimum.*Running Low-Pressure (?:Limit|Shutdown)/i,'/safety.html#oil-pressure-protection','Running low-pressure limit'],
    [/Normal Running Oil Pressure.*Full-Throttle Oil Pressure/i,'/controllers.html#oil-pressure-control','Full-throttle oil pressure'],
    [/Normal Running Oil Pressure.*Running Low-Pressure (?:Limit|Shutdown)/i,'/safety.html#oil-pressure-protection','Running low-pressure limit'],
    [/Governor target plus/i,'#controller-overview','N2 controller']
  ];
  // Make a setup area read-only while the engine is active. Cards can still be
  // opened to look at them, and controls drawn later are covered as well.
  window.OTLockControls = (root, locked, buttons = '') => {
    if (!root || !!root._otLock === !!locked) return;
    const apply = root._otApplyLock = () => root.querySelectorAll('input,select,textarea' + (buttons && ',' + buttons)).forEach(el => {
      if (root._otLock && !el.closest('[data-lock-keep],[data-applies-live]')) {
        if (!el.disabled) { el.disabled = true; el.dataset.otLocked = ''; }
      } else if ('otLocked' in el.dataset) { el.disabled = false; delete el.dataset.otLocked; }
    });
    root._otLock?.disconnect();
    root._otLock = locked ? new MutationObserver(apply) : null;
    root._otLock?.observe(root, {childList:true, subtree:true});
    apply();
  };
  window.OTToggleLiveTuning = async on => {
    if (on && !await OTDialog.confirm(
      'Each save reaches the running engine at once. Change one value in small steps and keep STOP within reach.\n\nShutdown limits stay active. Live tuning turns off when the engine stops.',
      {title:'Allow live tuning?', confirmText:'Allow live tuning'})) return;
    try {
      const response = await fetch('/api/command', {method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({cmd:'SET_LIVE_TUNING', iParam:on ? 1 : 0}), signal:AbortSignal.timeout(2500)});
      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.ok !== true) throw new Error(body.error || body.reason || 'HTTP ' + response.status);
      await new Promise(done => setTimeout(done, 200));
    } catch (error) { alert('Live tuning was not changed: ' + error.message); }
  };
  window.OTValidationLinks = messages => {
    const seen = new Set();
    return messages.flatMap(message => [validationRoutes.find(route => route[0].test(message)),
      ...relatedRoutes.filter(route => route[0].test(message))])
      .filter(route => route && !seen.has(route[1]) && seen.add(route[1]))
      .map(route => ({[route[1].startsWith('/') ? 'url' : 'target']:route[1], label:'Open ' + route[2]}));
  };

  let setupEcu = '';
  const setupKey = ecu => 'openturbine_setup_progress_v2:' + ecu;
  const setupIdentity = response => {
    const id = response?.headers?.get('X-OpenTurbine-ECU') || '';
    return /^[0-9a-f]{12}$/.test(id) ? id : '';
  };
  const notifySetupChange = () => window.dispatchEvent(new Event('ot-setup-change'));
  window.OTConnectedEcuId = () => setupEcu;
  let editorEcu = '';
  let editorEcuChanged = false;
  window.addEventListener('ot-setup-change', () => {
    if (editorEcu && setupEcu !== editorEcu) editorEcuChanged = true;
  });
  window.OTConfigEditor = {
    async load(paths, {optionalLastRead = false, attempts = 5} = {}) {
      editorEcu = '';
      const values = [];
      let ecu;
      for (const [index, path] of paths.entries()) {
        let snapshot;
        try {
          snapshot = await window.OTReadJson(path, {withEcu:true, attempts});
        } catch (error) {
          if (!optionalLastRead || index === 0 || index !== paths.length - 1) throw error;
          values.push({});
          break;
        }
        if (!/^[0-9a-f]{12}$/.test(snapshot.ecu) || (ecu && ecu !== snapshot.ecu))
          throw new Error('The connected ECU changed while loading. Reload this page.');
        ecu = snapshot.ecu;
        values.push(snapshot.value);
      }
      if (ecu !== setupEcu) throw new Error('The connected ECU changed while loading. Reload this page.');
      editorEcu = ecu;
      editorEcuChanged = false;
      return values;
    },
    requireEcu() {
      if (!editorEcu || editorEcuChanged || editorEcu !== setupEcu)
        throw new Error('The connected ECU changed. Reload this page before saving.');
      return editorEcu;
    }
  };
  window.OTSetup = {
    scope(response) {
      const ecu = setupIdentity(response);
      if (ecu === setupEcu) return;
      setupEcu = ecu;
      notifySetupChange();
    },
    mark(step, response) {
      const ecu = response === undefined ? setupEcu : setupIdentity(response);
      if (!ecu) return;
      try {
        const key = setupKey(ecu);
        const state = JSON.parse(localStorage.getItem(key) || '{}');
        // An upstream commissioning change makes selected later evidence stale.
        // Keep this conservative: these are browser activity marks, never a
        // substitute for the operator's physical verification.
        const invalidates = {
          hardware: ['config', 'calibration', 'sequence', 'tools', 'safety'],
          safety: ['tools'],
          config: ['tools'],
          calibration: ['tools'],
          sequence: ['tools']
        };
        (invalidates[step] || []).forEach(key => delete state[key]);
        state[step] = Date.now();
        localStorage.setItem(key, JSON.stringify(state));
        if (ecu === setupEcu) notifySetupChange();
      } catch (_) {}
    },
    clear(response) {
      const ecu = response === undefined ? setupEcu : setupIdentity(response);
      if (!ecu) return;
      try {
        localStorage.removeItem(setupKey(ecu));
        if (ecu === setupEcu) notifySetupChange();
      } catch (_) {}
    },
    state() {
      try { return setupEcu ? JSON.parse(localStorage.getItem(setupKey(setupEcu)) || '{}') : {}; }
      catch (_) { return {}; }
    }
  };

  // Existing alert call sites stop their operation immediately after showing the
  // message. Replacing the browser primitive here preserves that control flow
  // while making every message persistent and immune to browser suppression.
  window.alert = function (message) { window.OTDialog.alert(message); };
})();

// Where a fault is fixed. Beside the setting links above, and here because
// app.js would otherwise need another flash block. Used by the Dashboard only.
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
