const assert=require('node:assert/strict'),fs=require('node:fs'),{gunzipSync}=require('node:zlib');
const {chromium,firefox,webkit}=require('playwright');
const {waitForEditorBaseline}=require('./save_controls_helper.cjs');
(async()=>{
 globalThis.OT_UI_SIM_PORT=15129;await import('./ui_mock_server.mjs');const base='http://127.0.0.1:15129';
 for(const [name,type] of Object.entries({chromium,firefox,webkit})){
  const browser=await type.launch();
  try{for(const packed of [false,true]){
   const p=await browser.newPage();await p.addInitScript(()=>{localStorage.setItem('ot_beta_notice_ack_v1','1');localStorage.setItem('ot_theme_onboarded_v1','1');});
   await p.addInitScript(()=>{
    const native=window.fetch.bind(window);
    window.fetch=(input,init={})=>{
     const url=new URL(typeof input==='string'?input:input.url,location.href);
     if(url.pathname!=='/api/__body_timeout_probe')return native(input,init);
     const stream=new ReadableStream({start(controller){
      const abort=()=>controller.error(new DOMException('Probe transport aborted','AbortError'));
      if(init.signal?.aborted)abort();else init.signal?.addEventListener('abort',abort,{once:true});
     }});
     return Promise.resolve(new Response(stream,{status:200,headers:{'Content-Type':url.searchParams.get('csv')?'text/csv':'application/json'}}));
    };
   });
   if(packed)await p.route(/\/(?:system\.html|app\.js|theme\.js|ui_dialog\.js)(?:\?.*)?$/,r=>{const file=new URL(r.request().url()).pathname.split('/').pop();return r.fulfill({contentType:file.endsWith('html')?'text/html':'application/javascript',body:gunzipSync(fs.readFileSync('data/'+file+'.gz'))});});
   await p.request.post(base+'/__sim/scenario/minimal');await p.goto(base+'/system.html');await p.waitForFunction(()=>typeof startSystemOTA==='function'&&runtimeMode==='STANDBY'&&!!document.getElementById('ota-btn'));await waitForEditorBaseline(p,'system');
   await p.evaluate(async()=>{
    const fetchBefore=window.fetch, readBefore=window.OTReadJson, timerBefore=window.setTimeout;
    const busy='START transition or another configuration update is in progress';
    const patch={profile_desc:'Changed description'};
    const endpoint='/api/hardware?source=system';
    const response=(body,status=200)=>new Response(JSON.stringify(body),{status});
    const requests=[];
    try{
     window.setTimeout=(fn,ms,...args)=>timerBefore(fn,[200,400,800].includes(ms)?1:ms,...args);
     window.fetch=async (url,options)=>{
      requests.push([url,options.body]);
      return requests.length===1 ? response({error:busy},409) : response({ok:true});
     };
     const saved=await window.OTSavePatch(endpoint,patch,false,'ecualpha',41);
     if(!saved.data.ok||requests.length!==2||requests.some(([url,body])=>
      url!==endpoint+'&ecu_id=ecualpha&boot_count=41'||body!==JSON.stringify(patch)))
      throw Error('A refused write did not retry with the exact ECU, boot and payload');
     for(const [ecu,message,count] of [['ecualpha',busy,4],['ecualpha','The ECU restarted.',1],['',busy,1]]){
      let writes=0;
      window.fetch=async()=>{writes++;return response({error:message},409);};
      const {response:rejected}=await window.OTSavePatch(endpoint,patch,true,ecu,41);
      if(rejected.status!==409||writes!==count)throw Error('Save retry admission or attempt limit was bypassed');
     }
     let writes=0;
     window.fetch=async()=>{writes++;throw new TypeError('Save response lost');};
     window.OTReadJson=async url=>url==='/api/ecu_config'
      ? {ecu:'ecualpha',value:{hardware:patch}} : {ecu:'ecualpha',value:{restart_pending:true}};
     const verified=await window.OTSavePatch(endpoint,patch,false,'ecualpha',41);
     if(writes!==1||!verified.data.verified||!verified.data.reboot)
      throw Error('An ambiguous write was resent or failed to verify against storage');
    }finally{window.fetch=fetchBefore;window.OTReadJson=readBefore;window.setTimeout=timerBefore;}
   });
   await p.evaluate(async()=>{
    for(const [method,suffix]of [['POST',''],['GET','?csv=1']]){
     const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),25);
     const timeout=new Promise((_,reject)=>setTimeout(()=>reject(new Error(method+' body timeout was detached at headers')),1500));
     let aborted=false;
     try{await Promise.race([fetch('/api/__body_timeout_probe'+suffix,{method,signal:controller.signal}).then(r=>r.text()),timeout]);}
     catch(error){if(!controller.signal.aborted||!['AbortError','TypeError'].includes(error.name))throw error;aborted=true;}
     finally{clearTimeout(timer);}
     if(!aborted)throw Error(method+' stalled body accepted');
    }
   });
   const result=await p.evaluate(async()=>{
    const actualFetch=window.fetch,actualTimer=window.setTimeout,actualXHR=window.XMLHttpRequest,actualOverlay=window.OTShowRebootOverlay,actualAlert=window.alert;const overlays=[];const result=[];const ecu='0123456789ab';
    window.OTShowRebootOverlay=options=>overlays.push(options.expectedEcu);
    try{
     const messages=[];
     window.alert=message=>messages.push(message);
     window.fetch=()=>{throw Error('A pending draft must not reach the update endpoint');};
     _cfgDirty=true;
     await startSystemOTA({files:[new File(['image'],'firmware.bin')],value:'chosen'});
     startSystemWebAssetsUpdate({files:[new File(['asset'],'theme.js.gz')],value:'chosen'});
     if(messages.length!==2||messages.some(message=>!message.includes('Save or discard'))||!_cfgDirty)throw Error('Updates did not explain or preserve pending edits');
     _cfgDirty=false;
     for(const body of ['{}','null','not JSON','{"ok":false,"error":"denied"}','{"ok":"true"}','{"ok":true}','{"ok":true,"reboot":false}']){
      let writes=0;window.fetch=async()=>{if(!document.getElementById('cfg-form').inert)throw Error('Editor remained active during upload');writes++;return new Response(body,{status:200});};
      await startSystemOTA({files:[new File(['image'],'firmware.bin')],value:'chosen'});
      const expected=body.includes('"ok":false')?'Error':'Unconfirmed';
      if(writes!==1||document.getElementById('ota-state').textContent!==expected||document.getElementById('ota-btn').disabled||document.getElementById('cfg-form').inert)throw Error('invalid firmware acknowledgement accepted/retried or editor stayed locked');
      result.push(body);
     }
     let writes=0;window.fetch=async()=>{writes++;return new Response('{"ok":true}',{status:503});};
     await startSystemOTA({files:[new File(['image'],'firmware.bin')],value:'chosen'});
     if(writes!==1||document.getElementById('ota-state').textContent!=='Error')throw Error('HTTP rejection accepted');
     window.setTimeout=(fn,ms,...args)=>actualTimer(fn,ms===20000?10:ms===800?1:ms,...args);
     for(const bodyStall of [false,true]){
      let writes=0;
      window.fetch=async(url,options)=>{writes++;const stalled=()=>new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('timeout','AbortError'))));return bodyStall?{ok:true,json:stalled}:stalled();};
      await startSystemOTA({files:[new File(['image'],'firmware.bin')],value:'chosen'});
      if(writes!==5||document.getElementById('ota-state').textContent!=='Unconfirmed'||overlays.length)throw Error('stalled final update not bounded or outcome misreported');
     }
     // Only the deliberate stalls need an artificially short network deadline.
     window.setTimeout=(fn,ms,...args)=>actualTimer(fn,ms===800?1:ms,...args);
     let finalAttempts=0;
     window.fetch=async()=>{
      if (++finalAttempts===1) throw new TypeError('final response lost');
      return new Response('{"ok":false,"error":"no upload in progress"}',{status:409});
     };
     await startSystemOTA({files:[new File(['image'],'firmware.bin')],value:'chosen'});
     if(finalAttempts!==2||document.getElementById('ota-state').textContent!=='Unconfirmed')throw Error('a rejected retry cannot prove the original final chunk failed');
     for (const ready of [true,false]) {
      const sent=[];
      window.fetch=async url=>{
       const u=new URL(url,location.origin);
       const headers={'X-OpenTurbine-ECU':ecu};
       if(u.pathname==='/api/device_info')return new Response(JSON.stringify({ota_allowed:ready,outputs_active:false}),{headers});
       const offset=Number(u.searchParams.get('offset'));
       sent.push(offset);
       return offset===4096 ? new Response('{"ok":false,"error":"Unexpected firmware chunk offset"}',{status:409,headers})
        : new Response('{"ok":true}',{headers});
      };
      await startSystemOTA({files:[new File([new Uint8Array(9000)],'firmware.bin')],value:'chosen'});
      if(JSON.stringify(sent)!==(ready?'[0,4096,0,4096]':'[0,4096]')||overlays.length)throw Error('Incorrect upload restart '+sent);
     }
     const offsets=[];window.fetch=async url=>{
      const query=new URL(url,location.origin).searchParams;
      if(query.get('ecu_id')!==ecu)throw Error('Firmware request changed its ECU');
      offsets.push(Number(query.get('offset')));
      if(offsets.length===1)throw new TypeError('lost response');
      return new Response(JSON.stringify({ok:true,reboot:query.get('final')==='1'}),{status:200,headers:{'X-OpenTurbine-ECU':ecu}});
     };
     await startSystemOTA({files:[new File([new Uint8Array(9000)],'firmware.bin')],value:'chosen'});
     const firmwareState=document.getElementById('ota-state').textContent;
     if(JSON.stringify(offsets)!=='[0,0,4096,8192]'||overlays.length!==1||!firmwareState.startsWith('Done'))throw Error(`Firmware chunk retry or progress wrong: offsets ${offsets.join(', ')}, overlays ${overlays}, state ${firmwareState}`);
     let wrongEcuWrites=0;
     window.fetch=async()=>{wrongEcuWrites++;return new Response('{"ok":true}',{
      headers:{'X-OpenTurbine-ECU':'abcdef012345'}});};
     await startSystemOTA({files:[new File([new Uint8Array(4097)],'firmware.bin')],value:'chosen'});
     if(wrongEcuWrites!==1||!document.getElementById('ota-msg').textContent.includes('different ECU'))
      throw Error('Firmware upload continued after another ECU answered');
     const names=['calibration.html.gz','controllers.html.gz','hardware.html.gz','index.html.gz','log.html.gz','sequence.html.gz','app.js.gz','style.css.gz','system.html.gz','theme.js.gz','ui_dialog.js.gz','tools.html.gz'];
     const files=names.map(name=>new File(['x'],name));
     let wrongAssetWrites=0;
     window.XMLHttpRequest=class{
      constructor(){this.upload={};}
      open(_,url){if(new URL(url,location.origin).searchParams.get('ecu_id')!==ecu)throw Error('Web request changed its ECU');}
      setRequestHeader(){}
      getResponseHeader(){return 'abcdef012345';}
      send(){wrongAssetWrites++;this.status=409;this.responseText='{"restart":true}';this.onload();}
     };
     startSystemWebAssetsUpdate({files,value:'chosen'});
     if(wrongAssetWrites!==1||!document.getElementById('assets-msg').textContent.includes('different ECU'))
      throw Error('Web upload restarted on a different ECU');
     for(const [status,body,success] of [[200,'{}',false],[200,'null',false],[200,'{"ok":"true"}',false],[500,'{"ok":true}',false],[200,'{"ok":true}',true]]){
      let writes=0;window.XMLHttpRequest=class{constructor(){this.upload={};}open(){}setRequestHeader(){}getResponseHeader(){return ecu;}send(){writes++;this.status=status;this.responseText=success&&writes===files.length?'{"ok":true,"reboot":true}':body;queueMicrotask(()=>this.onload());}};
      startSystemWebAssetsUpdate({files,value:'chosen'});
      for(let n=0;n<100&&!/^(Error|Done)/.test(document.getElementById('assets-state').textContent);n++)await new Promise(resolve=>actualTimer(resolve,5));
      if(writes!==(success?12:1)||document.getElementById('assets-state').textContent.startsWith('Done')!==success)throw Error('web assets accepted bad acknowledgement/HTTP status');
     }
     for(const final of ['not JSON','{"ok":true}','{"ok":true,"reboot":false}']){
      let assetWrites=0;
      window.XMLHttpRequest=class{
       constructor(){this.upload={};}
       open(){} setRequestHeader(){} getResponseHeader(){return ecu;}
       send(){this.status=200;this.responseText=++assetWrites===files.length?final:'{"ok":true}';queueMicrotask(()=>this.onload());}
      };
      startSystemWebAssetsUpdate({files,value:'chosen'});
      for(let n=0;n<100&&document.getElementById('assets-state').textContent!=='Unconfirmed';n++)await new Promise(resolve=>actualTimer(resolve,5));
      if(assetWrites!==files.length||document.getElementById('assets-state').textContent!=='Unconfirmed')throw Error('missing final web update confirmation misreported: '+final);
     }
     if(JSON.stringify(overlays)!==JSON.stringify([ecu,ecu]))throw Error('wrong reboot count or ECU');return result.length;
    }finally{window.fetch=actualFetch;window.setTimeout=actualTimer;window.XMLHttpRequest=actualXHR;window.OTShowRebootOverlay=actualOverlay;window.alert=actualAlert;}
   });assert.equal(result,7);console.log(`${name} ${packed?'compressed':'source'}: strict firmware/web acknowledgements, bounded header/body stalls, exact-offset retries and complete progress passed`);await p.close();
  }}finally{await browser.close();}
 }
 process.exit(0);
})().catch(e=>{console.error(e);process.exit(1)});
