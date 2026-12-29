// ── Config schema — maps UI field key → JSON path + metadata ──
const ALL_CONFIG_SCHEMA = [
// OT_CONTROLLERS_ONLY_BEGIN
  { title: 'Engine Protection Limits', id: 'engine-limits', sectionNote:'N1 is core-shaft speed; N2 is output-shaft speed. TOT is turbine-outlet temperature; TIT is turbine-inlet temperature. Limits also set the Dashboard bars and warning colours, even when shutdown is off.', fields: [
    { key:'rpm_limit',          path:['engine','rpm_limit'],          label:'Maximum N1 Speed', unit:'RPM', desc:'The ECU shuts down above this speed when the switch above is on.', step:1000, min:1000, basic:true },
    { key:'n2_rpm_limit',       path:['engine','n2_rpm_limit'],       label:'Maximum N2 Speed', unit:'RPM', zeroOff:true, desc:'The ECU shuts down above this speed when the switch above is on.', step:1000, min:0, basic:true },
    { key:'min_rpm',            path:['engine','min_rpm'],            label:'Minimum Running N1 Speed', unit:'RPM', zeroOff:true, desc:'After startup, a lower N1 speed than this shuts the engine down when the switch above is on.', step:1000, min:0, basic:true },
    { key:'eg_src',             path:['safety','egt_source'],         label:'Temperature Source for Safeties', type:'select', options:[{v:0,l:'Automatic: TOT if fitted, otherwise TIT'},{v:1,l:'Turbine outlet temperature (TOT)'},{v:2,l:'Turbine inlet temperature (TIT)'}], desc:'The temperature used for the limits below, and for cooldown and light-off checks.', basic:true },
    { key:'tot_limit',          path:['engine','tot_limit'],          label:'Outlet Temperature Limit (TOT)', unitType:'temp', zeroOff:true, desc:'The ECU shuts down above this temperature when the switch above is on. 0 removes the limit.', step:10, min:0, basic:true },
    { key:'sf_tit',             path:['safety','tit_limit_c'],        label:'Inlet Temperature Limit (TIT)', unitType:'temp', zeroOff:true, wrapId:'field-sf-tit', desc:'The ECU shuts down above this temperature when the switch above is on. 0 removes the limit.', step:10, min:0, basic:true },
    { key:'sf_sg_en', path:['sequence','startup','startup_egt_guard_enabled'], label:'Enable separate startup temperature guard', type:'checkbox', protectionToggle:true, desc:'When enabled, these startup-only trips replace normal overtemperature shutdown and temperature fuel limiting during Startup. In Running the normal protections take over. When disabled, normal temperature protection also applies during Startup.', basic:true },
    { key:'sf_st', path:['sequence','startup','startup_egt_limit_c'], label:'Immediate Startup Trip', unitType:'temp', zeroOff:true, desc:'Shuts down as soon as the temperature reaches this. Use the engine maker’s starting limit.', step:10, min:0, basic:true },
    { key:'sf_sd', path:['sequence','startup','startup_egt_dwell_c'], label:'Sustained Startup Temperature', unitType:'temp', zeroOff:true, desc:'Shuts down if the temperature stays at or above this for the time below. Cooling below it restarts the time.', step:10, min:0, basic:true },
    { key:'sf_sm', path:['sequence','startup','startup_egt_dwell_ms'], label:'Allowed Time Above Threshold (ms)', desc:'How long the temperature may stay above the sustained limit. The immediate limit does not wait.', step:100, min:1, max:600000, basic:true },
    { key:'sf_p1en', path:['safety', 'p1_trip_enabled'], legacyThreshold:['safety', 'p1_trip_bar'], label:'Pressure 1 fault shutdown', type:'checkbox', protectionToggle:true, basic:true, desc:'Automatic protection can be switched off without clearing its saved limit.' },
    { key:'sf_p2en', path:['safety', 'p2_trip_enabled'], legacyThreshold:['safety', 'p2_trip_bar'], label:'Pressure 2 fault shutdown', type:'checkbox', protectionToggle:true, basic:true, desc:'Automatic protection can be switched off without clearing its saved limit.' },
    { key:'sf_tqen', path:['safety', 'torque_trip_enabled'], legacyThreshold:['safety', 'torque_trip_nm'], label:'Torque fault shutdown', type:'checkbox', protectionToggle:true, basic:true, desc:'Automatic protection can be switched off without clearing its saved limit.' },
    { key:'sf_us_en', path:['safety', 'underspeed_enabled'], legacyThreshold:['engine', 'min_rpm'], label:'N1 underspeed shutdown', type:'checkbox', protectionToggle:true, basic:true, desc:'Automatic protection can be switched off without clearing its saved limit.' },
    { key:'sf_st_en', path:['sequence', 'startup', 'startup_egt_immediate_enabled'], legacyThreshold:['sequence', 'startup', 'startup_egt_limit_c'], label:'Immediate startup overtemperature', type:'checkbox', protectionToggle:true, basic:true, desc:'Automatic protection can be switched off without clearing its saved limit.' },
    { key:'sf_sd_en', path:['sequence', 'startup', 'startup_egt_dwell_enabled'], legacyThreshold:['sequence', 'startup', 'startup_egt_dwell_c'], label:'Sustained startup temperature', type:'checkbox', protectionToggle:true, basic:true, desc:'Automatic protection can be switched off without clearing its saved limit.' },
    { key:'sf_p1t',             path:['safety','p1_trip_bar'],        label:'P1 High-Pressure Shutdown', unitType:'press', zeroOff:true, desc:'Shuts down when P1 stays above this for the confirmation time and the switch is on.', step:0.1, min:0, max:1000, basic:true },
    { key:'sf_p2t',             path:['safety','p2_trip_bar'],        label:'P2 High-Pressure Shutdown', unitType:'press', zeroOff:true, desc:'Shuts down when P2 stays above this for the confirmation time and the switch is on.', step:0.1, min:0, max:1000, basic:true },
    { key:'sf_tqt',             path:['safety','torque_trip_nm'],     label:'Shaft-Torque Hard Shutdown', unit:'Nm', zeroOff:true, desc:'Shuts down when torque stays above this for the confirmation time and the switch is on.', step:1, min:0, max:1000000 },
    { key:'sf_p1d',             path:['safety','p1_trip_confirm_ms'], label:'Pressure 1 Hard-Trip Confirmation (ms)', desc:'How long P1 must stay above the limit before shutdown. 0 is immediate.', step:25, min:0, max:60000 },
    { key:'sf_p2d',             path:['safety','p2_trip_confirm_ms'], label:'Pressure 2 Hard-Trip Confirmation (ms)', desc:'How long P2 must stay above the limit before shutdown. 0 is immediate.', step:25, min:0, max:60000 },
    { key:'sf_tqd',             path:['safety','torque_trip_confirm_ms'], label:'Torque Hard-Trip Confirmation (ms)', desc:'How long torque must stay above the limit before shutdown. 0 is immediate.', step:25, min:0, max:60000 },
    { key:'tot_safe_margin',    path:['engine','tot_safe_margin'],    label:'Temperature Warning Margin', unitType:'temp_delta', desc:'Temperature warnings start this far below the limit. Fuel limiting also starts here unless you set its own start point.', step:5, min:0, basic:true },
  ]},
  { title: 'Oil Pressure Control', id: 'oil-config-section', sectionNote:'Normal pressure-controller behavior for the primary oil system. Additional oil-system targets and pump limits stay in their individual controller cards above.', fields: [
    { key:'oil_tm',  path:['oil','use_throttle_map'],   label:'Increase Oil Pressure with Throttle', desc:'Raise the oil-pressure target as throttle increases. Leave disabled for one constant running target.', type:'checkbox' },
    { key:'oil_mm',  path:['oil','map_min'],            label:'Normal Running Oil Pressure', unitType:'press', desc:'Target at idle and throughout running when throttle-based pressure is disabled. Keep it above the Running Low-Pressure Limit.', step:0.1, min:0, max:20, basic:true },
    { key:'oil_mx',  path:['oil','map_max'],            label:'Full-Throttle Oil Pressure', unitType:'press', desc:'Target at full throttle when throttle-based pressure is enabled.', step:0.1, min:0, max:20, wrapId:'field-oil_mx' },
    { key:'oil_as',  path:['oil','adjust_scale'],       label:'Oil Pressure Response Gain', desc:'How strongly pump output reacts to pressure error. Higher responds faster but can oscillate. Technical name: proportional or P gain.', step:0.05,min:0 },
    { key:'oil_mp',  path:['oil','min_pct'],            label:'Minimum Automatic Pump Output (%)', desc:'Lowest output used by automatic pressure regulation. Startup steps can still command a higher output.', step:1, min:0, max:100 },
    { key:'oa_db',   path:['oil_advanced','deadband_bar'], label:'No-Correction Pressure Band', unitType:'press', desc:'No small pump corrections are made while pressure is within this distance of the target. Technical name: deadband.', step:0.05, min:0 },
    { key:'oil_fd',  path:['oil','failsafe_delay_ms'],  label:'Pressure-Sensor Fault Delay (ms)', desc:'How long invalid oil-pressure feedback is tolerated before automatic pressure regulation stops and the fixed fallback output below takes over.', step:100, min:0 },
    { key:'oil_fp',  path:['oil','failsafe_pct'],       label:'Fixed Pump Output After Pressure-Sensor Failure (%)', desc:'Open-loop pump output used after oil-pressure feedback has remained invalid for the fault delay above. This is separate from windmilling protection.', step:5, min:0, max:100 },
  ]},
  { title: 'Oil Pressure Safety', id: 'oil-safety-section', sectionNote:'Oil pressure needed before ignition is set in Sequence.', fields: [
    { key:'oil_rm',  path:['oil','running_min'],        label:'Shared Oil Low-Pressure Limit', unitType:'press', desc:'The lowest oil pressure the startup steps accept while accelerating and in Final Startup Checks. Without an oil-pressure controller it is also the low-pressure shutdown limit.', step:0.1, min:0, max:20, basic:true },
    { key:'sf_oil_modes', path:['safety','oil_pressure_modes'], label:'Monitor during', type:'select', basic:true, options:[{v:4,l:'Running'},{v:2,l:'Startup'},{v:6,l:'Startup and Running'}], desc:'When this protection watches the oil. Building pressure before ignition has its own target in Sequence.' },
    { key:'sf_lo_d', path:['safety','low_oil_confirm_ms'], label:'Fault Confirmation Time (ms)', desc:'How long low oil must last before shutdown. Returning to normal restarts the time. 0 adds no delay.', step:1, min:0, max:60000, basic:true },
    { key:'oil_ufd', path:['oil_advanced','pump_underflow_delay_ms'], label:'Low Oil-Flow Confirmation Delay (ms)', desc:'How long a monitored main or scavenge pump may remain below its own Hardware minimum-flow value before the ECU confirms a flow fault.', step:100, min:100, max:60000 },
    { key:'oil_ufs', path:['oil_advanced','shutdown_on_underflow'], label:'Shutdown on Confirmed Low Oil Flow', type:'checkbox', protectionToggle:true, desc:'Off (default): report a warning and keep running. On: a confirmed low/no-flow fault requests an engine shutdown. Configure and test each pump flow meter in Hardware before enabling this.' },
  ]},
  { title: 'Throttle Response', id: 'throttle', sectionNote:'How fast fuel may move and how the lever responds.', fields: [
    { key:'th_ru', path:['throttle','ramp_up_ms'],   label:'Full Opening Time (ms)', desc:'Time for the fuel/throttle output to move from 0 to 100%. A larger value opens more gently.', step:50, min:0, basic:true },
    { key:'th_rd', path:['throttle','ramp_down_ms'], label:'Full Closing Time (ms)', desc:'Time for the fuel/throttle output to move from 100% to 0. A smaller value closes faster.', step:50, min:0, basic:true },
    { key:'th_ex', path:['throttle','expo'],         label:'Low-Throttle Sensitivity', desc:'Softens response near idle while preserving full travel. 0 is linear; 1 is maximum softening. Technical name: throttle expo.', step:0.05, min:0, max:1 },
  ]},
  { title: 'Shared Fuel-Limiting Settings', id:'fuel-limiting-settings', sectionNote:'Shared by the enabled gradual fuel limiters below.', fields: [
    { key:'pb_min', path:['throttle','pullback_min_pct'], label:'Minimum Fuel During Gradual Protection (%)', desc:'Lowest main-fuel demand permitted by gradual fuel limiting. Choose a measured stable-running minimum. Fault shutdown and STOP can still cut fuel completely.', step:1, min:0, max:100, basic:true },
  ]},
  { title: 'Gradual Fuel Limit Protection', id: 'gradual-protection', sectionNote:'Fuel limiting eases fuel back as a value nears its limit. Shutdown is separate and has its own switch.', fields: [
    { key:'pb_n1e', path:['throttle','pullback_n1'], modePath:['throttle','pullback_n1_mode'], label:'N1 Fuel-Limiting Mode', type:'pullback_mode', desc:'Off disables gradual fuel limiting; it does not change the separate N1 overspeed safety switch. Simple uses measured N1. Predictive uses N1 acceleration to act earlier. The maximum causes shutdown only when N1 overspeed safety is enabled.' },
    { key:'pb_n1s', path:['throttle','pullback_n1_soft_rpm'], label:'Begin N1 Throttle Reduction', unit:'RPM', desc:'N1 speed where gradual fuel reduction begins.', step:500, min:0, max:1000000000 },
    { key:'pb_n1h', path:['throttle','pullback_n1_hard_rpm'], label:'Full N1 Throttle Reduction', unit:'RPM', desc:'N1 speed where the gradual reduction reaches its full effect. Hard shutdown protection remains separate.', step:500, min:0, max:1000000000 },
    { key:'pb_n1l', path:['throttle','pullback_n1_lookahead_ms'], label:'N1 Prediction Time (ms)', desc:'How far into the future predictive N1 limiting projects the measured shaft acceleration.', step:100, min:0, max:5000 },
    { key:'pb_n1str', path:['throttle','pullback_n1_strength'], label:'N1 Reduction Strength', desc:'1.0 reaches the configured fuel floor at the full-reduction speed. Lower is gentler; higher reaches the floor sooner.', step:0.1, min:0, max:5 },
    { key:'pb_n2e', path:['throttle','pullback_n2'], modePath:['throttle','pullback_n2_mode'], label:'N2 Fuel-Limiting Mode', type:'pullback_mode', desc:'Off disables gradual fuel limiting; it does not change the separate N2 overspeed safety switch. Simple uses measured N2; Predictive uses N2 acceleration to act earlier.' },
    { key:'pb_n2s', path:['throttle','pullback_n2_soft_rpm'], label:'Begin N2 Throttle Reduction', unit:'RPM', desc:'N2 speed where gradual fuel reduction begins.', step:500, min:0, max:1000000000 },
    { key:'pb_n2h', path:['throttle','pullback_n2_hard_rpm'], label:'Full N2 Throttle Reduction', unit:'RPM', desc:'N2 speed where gradual reduction reaches its full effect.', step:500, min:0, max:1000000000 },
    { key:'pb_n2l', path:['throttle','pullback_n2_lookahead_ms'], label:'N2 Prediction Time (ms)', desc:'How far into the future predictive N2 limiting projects measured shaft acceleration.', step:100, min:0, max:5000 },
    { key:'pb_n2str', path:['throttle','pullback_n2_strength'], label:'N2 Reduction Strength', desc:'Strength of N2 fuel reduction within its configured band.', step:0.1, min:0, max:5 },
    { key:'pb_egte', path:['throttle','pullback_egt'], modePath:['throttle','pullback_egt_mode'], label:'Temperature Fuel-Limiting Mode', type:'pullback_mode', desc:'Off disables gradual fuel limiting; it does not change the separate engine overtemperature safety switch. Simple uses measured temperature; Predictive also uses its rate of rise.' },
    { key:'pb_egts', path:['throttle','pullback_egt_soft_c'], label:'Begin Temperature Reduction', unitType:'temp', desc:'Temperature where gradual fuel reduction begins.', step:10, min:0, max:100000 },
    { key:'pb_egth', path:['throttle','pullback_egt_hard_c'], label:'Full Temperature Reduction', unitType:'temp', desc:'Temperature where gradual reduction reaches its full effect.', step:10, min:0, max:100000 },
    { key:'pb_egtl', path:['throttle','pullback_egt_lookahead_ms'], label:'Temperature Prediction Time (ms)', desc:'How far ahead predictive temperature limiting projects the current rise rate.', step:100, min:0, max:5000 },
    { key:'pb_egtstr', path:['throttle','pullback_egt_strength'], label:'Temperature Reduction Strength', desc:'Strength of temperature-based fuel reduction within its configured band.', step:0.1, min:0, max:5 },
    { key:'pb_p1e', path:['throttle','pullback_p1'], modePath:['throttle','pullback_p1_mode'], label:'Pressure 1 Fuel-Limiting Mode', type:'pullback_mode', desc:'Off disables anticipatory fuel limiting. Simple uses measured pressure; Predictive also uses its rate of rise. The separate hard-pressure shutdown remains independent.' },
    { key:'pb_p1s', path:['throttle','pullback_p1_soft_bar'], label:'Begin P1 Fuel Reduction', unitType:'press', desc:'P1 pressure where gradual fuel reduction begins. Set it below the full-reduction pressure and below any independent P1 hard shutdown.', step:0.1, min:0, max:1000 },
    { key:'pb_p1h', path:['throttle','pullback_p1_hard_bar'], label:'Full P1 Fuel Reduction', unitType:'press', desc:'P1 pressure where gradual protection reaches its configured maximum fuel reduction. The independent P1 shutdown limit can still cut fuel completely.', step:0.1, min:0, max:1000 },
    { key:'pb_p1l', path:['throttle','pullback_p1_lookahead_ms'], label:'Pressure 1 Prediction Time (ms)', desc:'Look-ahead used only for this pressure input.', step:100, min:0, max:5000 },
    { key:'pb_p1str', path:['throttle','pullback_p1_strength'], label:'Pressure 1 Reduction Strength', desc:'Strength of this pressure input’s fuel reduction.', step:0.1, min:0, max:5 },
    { key:'pb_p2e', path:['throttle','pullback_p2'], modePath:['throttle','pullback_p2_mode'], label:'Pressure 2 Fuel-Limiting Mode', type:'pullback_mode', desc:'Off disables anticipatory fuel limiting. Simple uses measured pressure; Predictive also uses its rate of rise. The separate hard-pressure shutdown remains independent.' },
    { key:'pb_p2s', path:['throttle','pullback_p2_soft_bar'], label:'Begin P2 Fuel Reduction', unitType:'press', desc:'P2 pressure where gradual fuel reduction begins. Set it below the full-reduction pressure and below any independent P2 hard shutdown.', step:0.1, min:0, max:1000 },
    { key:'pb_p2h', path:['throttle','pullback_p2_hard_bar'], label:'Full P2 Fuel Reduction', unitType:'press', desc:'P2 pressure where gradual protection reaches its configured maximum fuel reduction. The independent P2 shutdown limit can still cut fuel completely.', step:0.1, min:0, max:1000 },
    { key:'pb_p2l', path:['throttle','pullback_p2_lookahead_ms'], label:'Pressure 2 Prediction Time (ms)', desc:'Look-ahead used only for this pressure input.', step:100, min:0, max:5000 },
    { key:'pb_p2str', path:['throttle','pullback_p2_strength'], label:'Pressure 2 Reduction Strength', desc:'Strength of this pressure input’s fuel reduction.', step:0.1, min:0, max:5 },
    { key:'pb_tqe', path:['throttle','pullback_torque'], modePath:['throttle','pullback_torque_mode'], label:'Shaft-Torque Fuel-Limiting Mode', type:'pullback_mode', desc:'Off disables anticipatory fuel limiting. Simple uses measured torque; Predictive also uses its rate of rise. The separate hard over-torque shutdown remains independent.' },
    { key:'pb_tqs', path:['throttle','pullback_torque_soft_nm'], label:'Begin Torque Fuel Reduction', unit:'Nm', desc:'Measured shaft torque where gradual fuel reduction begins. Set it below the full-reduction torque and below any independent torque hard shutdown.', step:1, min:0, max:1000000 },
    { key:'pb_tqh', path:['throttle','pullback_torque_hard_nm'], label:'Full Torque Fuel Reduction', unit:'Nm', desc:'Measured shaft torque where gradual protection reaches its configured maximum fuel reduction. The independent torque shutdown can still cut fuel completely.', step:1, min:0, max:1000000 },
    { key:'pb_tql', path:['throttle','pullback_torque_lookahead_ms'], label:'Torque Prediction Time (ms)', desc:'Look-ahead used only for measured shaft torque.', step:100, min:0, max:5000 },
    { key:'pb_tqstr', path:['throttle','pullback_torque_strength'], label:'Torque Reduction Strength', desc:'Strength of torque-based fuel reduction within its band.', step:0.1, min:0, max:5 },
    { key:'rl_ramp', path:['throttle','pullback_near_limit_rampup_ms'], label:'Near-Limit Full Opening Time (ms)', desc:'Slower full-opening time used near the predicted speed limit. Larger values make the approach gentler.', step:100, min:0 },
    { key:'rl_zone', path:['throttle','pullback_approach_zone_rpm'], label:'Begin Prediction This Far Below Limit (RPM)', desc:'Distance below the gradual limit where the ECU starts slowing fuel increases. 0 chooses this distance automatically.', step:500, min:0 },
    { key:'rl_acc', path:['throttle','rpm_accel_filter'], label:'Speed-Change Smoothing (0-1)', desc:'Smooths the estimated rate of RPM change. Lower values are steadier but slower; higher values react faster but pass more sensor noise.', step:0.01, min:0.02, max:1 },
  ]},
  { title: 'Reduced-Power Mode', id:'reduced-power-section', sectionNote:'Turned on from Tools, by a switch, or by the ECU after it loses a sensor that an enabled protection or controller needs.', fields: [
    { key:'lm_mt', path:['limp_mode','max_throttle_pct'], label:'Maximum Fuel Output (%)', desc:'The most fuel allowed in Reduced-Power Mode, whether you turn it on or the ECU does after losing a needed sensor. A high value also allows high fuel with that sensor lost.', step:5, min:0, max:100, basic:true },
  ]},
  { title: 'Idle', id:'idle-control-cfg-section', sectionNote:'Choose the idle fuel source.', fields: [
    { key:'fi_mode', path:['dynamic_idle','fuel_mode'], label:'Idle Mode', type:'select', options:[{v:1,l:'Off — no idle floor'},{v:2,l:'Fixed fuel percentage'},{v:3,l:'Input channel'},{v:4,l:'Automatic Idle'}], desc:'Sets the Running fuel floor. Controllers with Use idle fuel checked follow this source whenever active.', basic:true },
    { key:'fi_fixed', path:['dynamic_idle','fixed_fuel_pct'], label:'Fixed Idle Fuel (%)', desc:'Sets the idle value for active linked controllers and the Running floor. Nonzero values are raised to the pump minimum when needed.', step:0.01, min:0, max:100, basic:true },
    { key:'fi_input', path:['dynamic_idle','input_id'], label:'Idle Input Channel', type:'select', string:true, options:()=>idleInputOptions(), desc:'Automatic uses the input assigned the Idle purpose in Hardware. An explicit choice uses that exact fitted input; it never silently changes to another sensor.', basic:true },
    { key:'fi_low', path:['dynamic_idle','input_low'], label:'Idle Input Low', desc:'Input reading mapped to the calibrated pump minimum. Readings outside the selected endpoints are clamped. Reversed endpoints invert the mapping.', step:0.001, min:-1000000000, max:1000000000, basic:true },
    { key:'fi_high', path:['dynamic_idle','input_high'], label:'Idle Input High', desc:'Input reading mapped to Maximum Normal Idle Fuel Output. Use the units shown beside the field. Low and high must differ.', step:0.001, min:-1000000000, max:1000000000, basic:true },
    { key:'th_mx', path:['throttle','idle_max_pct'], label:'Maximum Normal Idle Fuel Output (%)', desc:'Upper endpoint for Input channel mode. Automatic Idle multiplies this base ceiling by Maximum Fuel Range Multiplier, capped at 100%; its summary shows the resulting range. The low end is the calibrated pump minimum. Fixed mode uses its own percentage; Off adds no floor. STOP and hard protection may still cut fuel.', step:1, min:0, max:100, basic:true },
    { key:'di_src', path:['dynamic_idle','source'], label:'Idle Feedback Source', type:'select', options:[{v:0,l:'N1 core speed'},{v:1,l:'N2 output-shaft speed'},{v:2,l:'P1 pressure (experimental)'},{v:3,l:'P2 pressure (experimental)'}], desc:'Choose the fitted feedback used to regulate idle. Pressure feedback is experimental and requires separate stand validation.', basic:true },
    { key:'di_tr', path:['dynamic_idle','target_rpm'],    label:'Idle Target (N1/N2)', unit:'RPM', desc:'Used when the selected feedback source is N1 or N2.', step:500, min:0, basic:true },
    { key:'di_tp', path:['dynamic_idle','target_pressure_bar'], label:'Idle Target (P1/P2)', unitType:'press', desc:'Used when the selected feedback source is P1 or P2.', step:0.01, min:0, max:1000, basic:true },
    { key:'di_ru', path:['dynamic_idle','ramp_up_ms'],    label:'Fuel Increase Time (ms)', desc:'How quickly automatic idle control may increase fuel.', step:500, min:0 },
    { key:'di_rd', path:['dynamic_idle','ramp_down_ms'],  label:'Fuel Decrease Time (ms)', desc:'How quickly automatic idle control may reduce fuel.', step:500, min:0 },
    { key:'di_db', path:['dynamic_idle','deadband_rpm'],  label:'No-Correction Band (N1/N2)', unit:'RPM', desc:'Used for an N1/N2 feedback source.', step:100, min:0, basic:true },
    { key:'di_rl', path:['dynamic_idle','rpm_limit'],     label:'Stop Controlling Above (N1/N2)', unit:'RPM', desc:'Used for an N1/N2 feedback source. 0 disables automatic idle correction.', step:1000, min:0, basic:true },
    { key:'di_pd', path:['dynamic_idle','pressure_deadband_bar'], label:'No-Correction Band (P1/P2)', unitType:'press', desc:'Used for a P1/P2 feedback source.', step:0.01, min:0, max:1000, basic:true },
    { key:'di_pl', path:['dynamic_idle','pressure_limit_bar'], label:'Stop Controlling Above (P1/P2)', unitType:'press', desc:'Used for a P1/P2 feedback source. 0 disables automatic idle correction.', step:0.1, min:0, max:1000, basic:true },
    { key:'di_mx', path:['dynamic_idle','max_multiplier'],label:'Maximum Fuel Range Multiplier', desc:'Lets the controller add more fuel above the configured maximum idle output.', step:0.05, min:1, max:3 },
    { key:'di_ig', path:['dynamic_idle','i_gain'],       label:'Long-Term Correction Strength', desc:'Removes a persistent speed error caused by changing accessory load. 0 disables this correction. Start small: 0.05–0.15. Technical name: integral gain.', step:0.01, min:0, max:2 },
    { key:'di_im', path:['dynamic_idle','i_max'],        label:'Maximum Long-Term Correction', desc:'Limits how much fuel the long-term correction may add or remove. 0.10 means 10% of the available fuel range.', step:0.01, min:0, max:0.5 },
    { key:'di_mode', path:['dynamic_idle','idle_mode'], label:'Idle-Control Method', type:'select', options:[{v:0,l:'Standard idle control (default)'},{v:1,l:'Predictive fast-deceleration control'}], desc:'Standard control corrects present feedback error and does not apply a predictive fuel drop. Predictive control adds optional learned fast-deceleration behavior.', basic:true },
    { key:'di_de', path:['dynamic_idle','decel_enter_rpm'], label:'Fast-Deceleration Entry Above Target (RPM)', zeroOff:true, desc:'Predictive deceleration catch can begin when RPM is at least this far above idle. 0 disables the fast-deceleration fuel drop.', step:100, min:0 },
    { key:'di_dd', path:['dynamic_idle','decel_drop_pct'], label:'Fast-Deceleration Fuel Reduction (%)', zeroOff:true, desc:'How far below learned steady-idle fuel the controller may drop. 0 disables the fast-deceleration fuel drop.', step:0.5, min:0 },
    { key:'di_lk', path:['dynamic_idle','lookahead_ms'], label:'Idle Speed Prediction Time (ms)', desc:'How far ahead predictive idle control estimates shaft speed.', step:100, min:0 },
    { key:'di_sb', path:['dynamic_idle','settle_band_rpm'], label:'Settled Speed Band (RPM)', desc:'The ECU considers idle stable and learns the required fuel output while RPM is within this distance of target.', step:100, min:0 },
    { key:'di_fr', path:['dynamic_idle','full_response_rpm'], label:'Speed Error for Full Correction (RPM)', desc:'RPM error where automatic idle control reaches its maximum correction rate.', step:500, min:0 },
    { key:'di_tu', path:['dynamic_idle','trim_up_pct_s'], label:'Maximum Fuel Correction Increase (%/s)', desc:'Fastest rate at which predictive idle control may add fuel.', step:0.5, min:0 },
    { key:'di_td', path:['dynamic_idle','trim_down_pct_s'], label:'Maximum Fuel Correction Decrease (%/s)', desc:'Fastest rate at which predictive idle control may remove fuel.', step:0.5, min:0 },
    { key:'di_lr', path:['dynamic_idle','learn_rate'], label:'Steady-Idle Learning Speed (0-1)', desc:'How quickly the learned steady-idle fuel output adapts after speed settles. Smaller values are steadier.', step:0.01, min:0 },
    { key:'di_la', path:['dynamic_idle','learn_accel_max'], label:'Maximum Speed Change While Learning (RPM/s)', desc:'The ECU learns steady-idle fuel only while RPM is changing more slowly than this value.', step:100, min:0 },
    { key:'di_pde', path:['dynamic_idle','pressure_decel_enter_bar'], label:'Catch Entry Above Target', unitType:'press', zeroOff:true, desc:'Predictive pressure deceleration catch can begin this far above target. 0 disables the fast-deceleration fuel drop.', step:0.01, min:0 },
    { key:'di_psb', path:['dynamic_idle','pressure_settle_band_bar'], label:'Settled Pressure Band', unitType:'press', desc:'Pressure band in which the ECU may learn the steady-idle fuel demand.', step:0.01, min:0 },
    { key:'di_pfr', path:['dynamic_idle','pressure_full_response_bar'], label:'Pressure Error for Full Correction', unitType:'press', desc:'Pressure error where predictive idle reaches its configured correction rate.', step:0.01, min:0 },
    { key:'di_plr', path:['dynamic_idle','pressure_learn_rate_max_bar_s'], label:'Maximum Pressure Change While Learning', unitType:'press_rate', desc:'Learning pauses while pressure changes faster than this value.', step:0.01, min:0 },
  ]},
  { title: 'Combustion & Startup Protection', id: 'safety-monitor', sectionNote:'Combustion-loss shutdown works separately from automatic relight.', fields: [
    { key:'sf_ci', path:['safety','check_interval_ms'],    label:'Safety Check Interval (ms)', desc:'How often general safety conditions are evaluated. Hard overspeed and current-delay timing run independently. Restricted to 10-250 ms so protection cannot be delayed by configuration.', step:10, min:10, max:250 },
    { key:'sf_fo', path:['safety','flameout_shutdown_ms'], label:'Combustion-Loss Shutdown Delay (ms)', desc:'How long combustion must be lost before the ECU cuts fuel and shuts down. Automatic relight has its own timing.', step:200, min:100, basic:true },
    { key:'sf_fs', path:['safety','flameout_source'],      label:'How Combustion Loss Is Detected', type:'select', options:[{v:0,l:'Best available: flame, then N1, then EGT'},{v:1,l:'Flame sensor reports no flame'},{v:2,l:'N1 speed falls too low'},{v:3,l:'Engine temperature falls'}], desc:'Signal used to decide that combustion has been lost while RUNNING. A flame sensor is the most direct evidence; N1 is the preferred fallback. EGT-only detection is available when neither is fitted.', basic:true },
    { key:'sf_fn', path:['safety','flameout_n1_min_rpm'],  label:'N1 Flameout RPM', desc:'For N1-source flameout: declare flameout if N1 stays below this RPM. 0 uses Min RPM. This is delayed by Flameout Delay.', step:1000, min:0, basic:true },
    { key:'sf_eb', path:['safety','flameout_egt_below_c'],  label:'Low EGT for Flameout', unitType:'temp', zeroOff:true, desc:'For EGT-source flameout: combustion loss is suspected when selected EGT is below this value and still falling while RUNNING. The condition must persist for the Combustion-Loss Confirmation Time. 0 disables this low-temperature condition.', step:10, min:0, basic:true },
    { key:'sf_ef', path:['safety','flameout_egt_fall_rate_c_s'], label:'Rapid EGT Fall for Flameout', unitType:'temp_rate', zeroOff:true, desc:'For EGT-source flameout: also suspect combustion loss if selected EGT falls faster than this rate, even before it reaches the low-EGT threshold. Default 50 °C/s. 0 disables this rapid-fall condition.', step:5, min:0, basic:true },
    { key:'sf_hs', path:['sequence','startup','pre_start_egt_limit_c'], label:'Pre-Start EGT Maximum', unitType:'temp', zeroOff:true, desc:'START is blocked above this temperature. The normal temperature rise at ignition does not count. 0 turns the check off.', step:10, min:0, basic:true },
  ]},
  { title: 'Automatic Relight', id:'relight-section', sectionNote:'Fires the igniter by itself when the flame is lost while Running. If the engine does not recover before the relight timeout, the ECU cuts fuel and shuts down with a fault.', fields: [
    { key:'rl_en', path:['relight','enabled'],      label:'Enable Automatic Relight', desc:'Monitor the selected relight trigger independently and automatically fire the selected ignition output. This does not enable, disable, or delay the separate combustion-loss shutdown protection.', type:'checkbox', basic:true },
    { key:'rl_oid', path:['relight','output_id'], label:'Ignition Output to Use', type:'select', string:true, options:()=>ignitionOutputOptions(['relight','output_id']), desc:'Exact fitted ignition device energized during the relight attempt. Removing it leaves this subsystem visibly unresolved; another output is never selected silently.' },
    { key:'rl_ts', path:['relight','trigger_source'], label:'How Relight Is Triggered', type:'select', options:[{v:0,l:'Best available: flame, then N1, then EGT'},{v:1,l:'Flame sensor reports no flame'},{v:2,l:'N1 speed falls below recovery speed'},{v:3,l:'Engine temperature falls'}], desc:'Independent source that starts the automatic relight timer. It may be different from the source used by Combustion Loss protection.' },
    { key:'rl_td', path:['relight','trigger_confirm_ms'], label:'Relight Trigger Confirmation (ms)', desc:'How long the relight trigger must remain continuously true before ignition starts automatically. Use a short nonzero value to reject one noisy sample.', step:50, min:0, max:60000 },
    { key:'rl_tb', path:['relight','trigger_egt_below_c'], label:'Low EGT to Trigger Relight', unitType:'temp', zeroOff:true, desc:'For an EGT relight trigger: start the confirmation timer when selected EGT is at or below this value and still falling. 0 disables this condition.', step:10, min:0 },
    { key:'rl_tf', path:['relight','trigger_egt_fall_rate_c_s'], label:'Rapid EGT Fall to Trigger Relight', unitType:'temp_rate', zeroOff:true, desc:'For an EGT relight trigger: start the confirmation timer when temperature falls at least this quickly. 0 disables this condition.', step:5, min:0 },
    { key:'rl_cs', path:['relight','confirm_source'], label:'How Successful Relight Is Confirmed', type:'select', options:[{v:0,l:'Match the relight trigger sensor'},{v:1,l:'Flame sensor detects flame'},{v:2,l:'N1 speed recovers'},{v:3,l:'Engine temperature rises'}], desc:'Independent signal that confirms combustion has returned and allows ignition to turn off.' },
    { key:'rl_mr', path:['relight','min_rpm'],            label:'Minimum N1 to Fire Relight Ignition', unit:'RPM', desc:'The ECU will not energize automatic relight below this healthy N1 speed or below Minimum Running N1, whichever is higher. If N1 falls below the effective floor during an attempt, ignition is cut and the engine shuts down. Choose a speed that proves adequate self-sustaining airflow.', step:1000, min:1, basic:true },
    { key:'rl_cr', path:['relight','confirm_rpm'],         label:'N1 Relight Trigger / Recovery Speed', unit:'RPM', desc:'With N1 triggering, relight starts after speed falls below this value but remains above Minimum N1 to Fire. With N1 confirmation, ignition stays on until speed recovers above it.', step:1000, min:1, basic:true },
    { key:'rl_tr', path:['relight','tot_rise_c'],          label:'EGT Recovery Rise', unitType:'temp_delta', desc:'For EGT relight confirmation: igniter stays on until selected EGT rises this much above the temperature at relight start. 0 prevents EGT-rise confirmation. Set too low and EGT noise/throttle changes can false-confirm; too high can reject a real relight. Verify on a real start.', step:5, min:0, basic:true },
    { key:'rl_to', path:['relight','relight_timeout_ms'], label:'Relight Timeout (ms)',      desc:'Maximum relight time after a flameout. If combustion is not restored, ignition is cut and the engine shuts down. 0 uses the hard 30-second maximum; shorter configured values win.', step:100, min:0, max:30000 },
  ]},
// OT_CONTROLLERS_ONLY_END
  { title: 'ECU Runtime', sectionNote:'Advanced control-loop scheduling. Logging frequency and channel selection are configured on the Log page.', fields: [
    { key:'tm_lh', path:['telemetry','control_loop_hz'], label:'ECU Loop Target', desc:'Main control-loop target frequency. Default 300 Hz. Choose a value the ECU can keep up with. Live loop metrics below show that. A very high target does not make sensors or servos react faster. Recommended range: 200-500 Hz. Takes effect after a reboot.', step:50, min:50, max:1000, basic:true },
  ]},
  { title: 'External display references', sectionNote:'Display-only warning references sent with MAVLink channel metadata. Every fitted named input and output is available automatically. These references do not enable protection or trigger shutdown.', fields: [
    { key:'cl_n1', path:['cluster','n1_warn_rpm'],  label:'N1 Warn RPM',   desc:'N1 warning-zone start on the external cluster. 0 selects an automatic value at 90% of configured Maximum N1 Speed, even if N1 overspeed safety is off. This changes only cluster presentation.', step:500, min:0 },
    { key:'cl_n2', path:['cluster','n2_warn_rpm'],  label:'N2 Warn RPM',   desc:'N2 warning-zone start on the external cluster. This field appears only when N2 feedback is fitted and changes only cluster presentation.', step:500, min:0 },
    { key:'cl_tw', path:['cluster','tot_warn_c'],   label:'EGT Warn',   unitType:'temp',  zeroOff:true, desc:'Selected engine-temperature display warning threshold. 0 = auto (selected EGT limit minus safety margin).', step:10, min:0 },
    { key:'cl_ow', path:['cluster','oil_warn_bar'], label:'Oil Warn',   unitType:'press', desc:'Oil pressure display warning threshold. 0 = auto (running minimum)', step:0.1, min:0 },
  ]},
// OT_CONTROLLERS_ONLY_BEGIN
  { title: 'Windmilling Oil Protection', id:'windmilling-oil-section', sectionNote:'Optional bearing protection while a shaft is still turning in standby, for example from airflow, vehicle movement, or residual momentum after shutdown. Off by default. When enabled, it uses a fixed/floor pump output or the matching oil-pressure controller.', fields: [
    { key:'so_en', path:['standby_oil','enabled'], label:'Enable Windmilling Oil Protection', type:'checkbox', desc:'Allow the selected oil pump to run automatically in STANDBY or FAULT while the selected healthy shaft is above the threshold. Leave this off when the engine does not need pressure lubrication while windmilling.' },
    { key:'so_oid', path:['standby_oil','output_id'], label:'Oil Pump to Protect', type:'select', string:true, options:()=>outputOptionsForPurpose(['standby_oil','output_id'],'oil_pump','Choose oil pump'), desc:'Exact fitted oil-pump device commanded by windmilling protection. With one pump it is selected automatically; with several, choose the pump feeding the windmilling shaft.' },
    { key:'so_src', path:['standby_oil','source'], label:'Shaft to Monitor', type:'select', options:[{v:0,l:'Core shaft (N1)'},{v:1,l:'Power/output shaft (N2)'},{v:2,l:'Either fitted shaft'}], desc:'Choose which shaft can automatically request protective oil flow.' },
    { key:'so_rl', path:['standby_oil','rpm_limit'], label:'Start Oil Pump Above', unit:'RPM', desc:'Oil protection starts when the selected shaft exceeds this speed while the ECU is in standby. Keep it below that shaft\'s maximum speed or the protection can never activate.', step:10, min:0 },
    { key:'so_fp', path:['standby_oil','feed_pct'],  label:'Windmilling Fixed / Minimum Pump Output (%)', desc:'Used as the fixed windmilling output when the pressure target is 0, or as the minimum pump output while pressure is regulated.', step:5, min:0, max:100 },
    { key:'so_fb', path:['standby_oil','feed_bar'],  label:'Optional Windmilling Oil Pressure Target', unitType:'press', desc:'Above 0: use the normal automatic oil-pressure regulator to hold this target, with the fixed/minimum output as its floor. At 0: command only the fixed output. Pressure mode requires a fitted oil-pressure sensor and Oil pressure loop enabled in Hardware.', step:0.1, min:0, max:20 },
  ]},
  { title: 'Manual Relight', id:'manual-relight-section', fields: [
    { key:'ms_oid', path:['misc','igniter_on_start_output_id'], label:'START Relight Output', type:'select', string:true, options:()=>ignitionOutputOptions(['misc','igniter_on_start_output_id']), desc:'Exact fitted ignition device held on while START is held during RUNNING. This may be different from the automatic-relight output.' },
    { key:'ms_is', path:['misc','igniter_on_start'],      label:'Igniter on START (running)', desc:'Fire igniter while START button is held during RUNNING — manual relight aid. Disable if accidental button presses are a concern.', type:'checkbox' },
  ]},
  { title: 'RPM Sensor Fault Detection', fields: [
    { key:'rh_jt', path:['rpm_health','jump_threshold'],   label:'Maximum RPM Change Rate', desc:'Maximum plausible shaft acceleration or deceleration, expressed as a fraction of that shaft\'s configured RPM limit per second. Example: 0.40 with a 100,000 RPM limit allows 40,000 RPM/s (4,000 RPM between 100 ms samples). Jump checking starts only after the previous accepted reading is above 500 RPM, so the first rise from zero does not fault.', step:0.05, min:0.05, max:1 },
    { key:'rh_zs', path:['rpm_health','zero_stuck_ticks'], label:'Zero Readings Before Fault', desc:'Number of consecutive zero readings required before a running RPM sensor is declared stuck at zero.', step:1, min:1 },
  ]},
  { title: 'Afterburner — Ignition Method', id: 'ab-ign-section', fields: [
    { key:'ab_ut',   path:['afterburner','use_torch'],         label:'Use Torch',           type:'checkbox', desc:'Spike main fuel demand through the turbine section to push burning exhaust into the AB duct. Configure torch timing in the fields below.', basic:true },
    { key:'ab_ui',   path:['afterburner','use_igniter'],       label:'Use AB Igniter',      type:'checkbox', desc:'Fire the dedicated afterburner igniter installed in Hardware during the ignition window. Can be used alone or with torch.', basic:true },
    { key:'ab_tpct', path:['afterburner','torch_spike_pct'],   label:'Torch Spike %',       desc:'Extra main-fuel-metering demand during the torch window. Higher values introduce more fuel. Typical: 20–40%.', step:5, min:0, max:100 },
    { key:'ab_tms',  path:['afterburner','torch_duration_ms'], label:'Torch Duration (ms)', desc:'How long to hold the fuel spike before cutting back. Typical: 300–600 ms.', step:50, min:0, max:3000 },
    { key:'ab_lpp',  path:['afterburner','lightup_pump_pct'],  label:'Light-Up Pump %', desc:'AB fuel pump demand used while the light-up sequence is trying to establish a confirmed flame.', step:5, min:0, max:100 },
  ]},
  { title: 'Afterburner — Flame Confirmation', id: 'ab-flame-section', fields: [
    { key:'ab_fm',  path:['afterburner','flame_mode'],          label:'Light-up Evidence',    type:'select', options:[{v:0,l:'Verified flame sensor OFF → ON'},{v:1,l:'EGT-rise verification'},{v:2,l:'Timed assumption — unverified'},{v:3,l:'Externally conditioned flame level'}], desc:'Verified sensor mode rejects an input already ON before fuel. External level mode is for a separate flame controller whose asserted level is itself trusted. Timed mode provides no flame evidence.', basic:true },
    { key:'ab_tr',  path:['afterburner','tot_rise_deg_c'],      label:'EGT Rise', unitType:'temp_delta', desc:'Minimum selected EGT rise required to confirm ignition (EGT Rise mode). Typical: 20-50 C. Too low can false-confirm on noise/throttle changes; too high can reject a real light. Verify on a real start.', step:5, min:0 },
    { key:'ab_tw',  path:['afterburner','tot_rise_window_ms'],  label:'EGT Rise Window (ms)',desc:'The required EGT rise must be measured within this time after the first afterburner fuel command. Zero uses the overall confirmation timeout.', step:100, min:0 },
    { key:'ab_ams', path:['afterburner','assume_ignited_ms'],   label:'Unverified Timed Delay (ms)',desc:'Delay before continuing without verifying flame. This is not flame confirmation. Typical starting point: 1000-2000 ms, verified on a restrained test setup.', step:100, min:0 },
    { key:'ab_fto', path:['afterburner','flame_timeout_ms'],    label:'Confirmation Timeout (ms)', desc:'Overall deadline from the first afterburner fuel command. It includes any sequence steps before the verification card. Exceeding it cuts afterburner fuel and ignition.', step:200, min:0, max:3600000 },
  ]},
  { title: 'Afterburner — Running', id: 'ab-run-section', fields: [
    { key:'ab_pcm', path:['afterburner','pump_control_mode'],     label:'Pump Command Source',   type:'select', options:[{v:0,l:'Fixed Max Output'},{v:1,l:'Follow Main Throttle'},{v:2,l:'Dedicated AB Input'}], desc:'Choose how AB pump flow is commanded while lit. Dedicated AB Input uses the analog, RC, PWM-duty, or I2C AB command configured in Hardware.' },
    { key:'ab_pmn', path:['afterburner','pump_min_pct'],         label:'Afterburner Fuel Pump Min %', desc:'Minimum afterburner fuel-pump demand for a variable command source. With a missing servo-PWM afterburner input, demand fails to this minimum.', step:5, min:0, max:100 },
    { key:'ab_pmx', path:['afterburner','pump_max_pct'],         label:'Afterburner Fuel Pump Max %', desc:'Maximum afterburner fuel-pump demand. Fixed Max Output holds this value while the afterburner is running.', step:5, min:0, max:100 },
    { key:'ab_mo',  path:['afterburner','main_fuel_offset_pct'], label:'Main Fuel Offset %',    desc:'Adds to main fuel while AB is running. A negative value may reduce fuel, but a running pump is held at its calibrated reliable minimum; an Off command remains Off. 0 = none.', step:2, min:-20, max:50 },
    { key:'ab_sms', path:['afterburner','stabilize_ms'],         label:'Stabilize Hold (ms)',   desc:'Hold time after confirmed ignition before declaring the afterburner Running. Typical: 500-2000 ms.', step:100, min:0, max:3600000 },
  ]},
  { title: 'Afterburner Protection', id: 'ab-protection-section', sectionNote:'Independent temperature and flame-loss protection for the afterburner. Ignition commands and flame-confirmation setup remain in the afterburner controller.', fields: [
    { key:'ab_tgm',  path:['afterburner','torch_guard_mode'],  label:'Torch Temperature Guard', type:'select', options:[{v:0,l:'Automatic margin below engine limit'},{v:1,l:'Custom torch-only cut'},{v:2,l:'Off — no torch-only cut'}], desc:'Automatic ends the torch pulse at the selected engine-temperature limit minus its warning margin. Custom uses the cut temperature below. Off applies no torch-only temperature cut. Engine overtemperature shutdown has its own enable switch.', basic:true },
    { key:'ab_ttl',  path:['afterburner','torch_tot_limit'],   label:'Custom Torch EGT Cut',  unitType:'temp', desc:'A positive value ends the torch pulse above this temperature; unavailable temperature feedback also ends it. Zero applies no torch-only cut. The main-engine overtemperature limit and enable switch are separate.', step:10, min:0 },
    { key:'ab_smt', path:['afterburner','stabilize_max_tot'],    label:'Stabilize Max EGT',  unitType:'temp', zeroOff:true, desc:'AB faults if selected EGT exceeds this during the stabilize hold. 0 = disabled.', step:10, min:0, max:100000 },
    { key:'ab_fld', path:['afterburner','flame_loss_delay_ms'], label:'Running Flame-Loss Delay (ms)', desc:'When flame-sensor verification is selected, shut down only the afterburner if its flame signal is absent or unhealthy for this long while Running. Default 1000 ms. The main engine keeps running.', step:100, min:0, max:60000 },
  ]},
  { title: 'Auxiliary Protection', id: 'safety-ext-section', sectionNote:'Each protection has its own limit and confirmation time.', fields: [
    { key:'sf_ot',  path:['safety','oil_temp_limit_c'],         label:'Oil Temp Limit',     unitType:'temp',  zeroOff:true, desc:'Shuts down above this oil temperature when the switch is on. 0 removes the limit.', step:5, min:0, basic:true },
    { key:'sf_ot_d', path:['safety','oil_temp_confirm_ms'], label:'Oil-Temperature Confirmation (ms)', desc:'High oil temperature must persist for this time before shutdown.', step:100, min:0, max:60000 },
    { key:'sf_fp',  path:['safety','fuel_press_min_bar'],       label:'Minimum Running Fuel Pressure',     unitType:'press', desc:'Shuts down below this fuel pressure when the switch is on. 0 removes the limit.', step:0.1, min:0, basic:true },
    { key:'sf_fp_modes', path:['safety','fuel_pressure_modes'], label:'Monitor during', type:'select', basic:true, options:[{v:4,l:'Running'},{v:2,l:'Startup'},{v:6,l:'Startup and Running'}], desc:'Choose when this protection monitors pressure. The confirmation timer starts when monitoring begins and resets outside these phases. An active pressure condition while stopped does not prevent START.' },
    { key:'sf_fp_d', path:['safety','fuel_press_confirm_ms'], label:'Fuel-Pressure Confirmation (ms)', desc:'Low fuel pressure must persist for this time during the selected monitoring phases before fault shutdown.', step:50, min:0, max:60000 },
    { key:'sf_bv',  path:['safety','batt_volt_min_v'],          label:'Minimum Supply Voltage (V)',          desc:'Shuts down below this voltage when the switch is on. 0 removes the limit.', step:0.1, min:0, basic:true },
    { key:'sf_bv_d', path:['safety','batt_low_confirm_ms'], label:'Bus-Voltage Confirmation (ms)', desc:'Low battery or bus voltage must persist for this time before shutdown.', step:100, min:0, max:60000 },
    { key:'sf_sg',  path:['safety','surge_detect_rpm_variance'],label:'Experimental Surge Detection (RPM²)', desc:'Experimental statistical N1-instability detector over a 10-sample rolling window, not an RPM limit. It requires tuning from recorded stable and surge data for this exact engine. 500,000 RPM² corresponds to about 707 RPM standard deviation. 0 disables it.', step:10000, min:0 },
  ]},
  { title: 'Automatic N2 Speed Control', id: 'governor-cfg-section', sectionNote:'Enable this controller in Hardware > Controllers. Generator/turboshaft setup uses proportional Main Fuel. Prop Pitch may be proportional, or an on/off relay using deliberate fine/coarse control and the N2 no-correction band. Overspeed fuel pullback remains separate.', fields: [
    { key:'gv_tr', path:['governor','target_rpm'],   label:'Target N2 RPM',      desc:'Power turbine (N2) speed setpoint for the governor. Set to your rated output shaft RPM. 0 = governor disabled. In prop-pitch mode the governor adds propeller load to hold this speed, so set it to your rated power-turbine RPM — too low can over-load and stall the core.',                                                             step:100,   min:0, basic:true },
    { key:'gv_bd', path:['governor','band_rpm'],     label:'No-Correction Speed Band (RPM)', desc:'The controller makes no correction while N2 is within this distance above or below the target. A small band prevents hunting. Typical: 200–500 RPM.', step:50, min:0, max:1000000000 },
    { key:'gv_kp', path:['governor','kp'], label:'Fuel Change at 1,000 RPM Error (%/s)', scale:100000, desc:'Fuel correction rate produced by a 1,000 RPM error outside the no-correction band. Example: 25 means fuel changes 25 percentage points per second at that error. Start around 10-25 and increase only while checking for hunting.', step:5, min:0, max:0.01 },
    { key:'gv_pk', path:['governor','pitch_kp'], label:'Pitch Change at 1,000 RPM Error (%/s)', scale:100000, desc:'Requested propeller-pitch correction rate at a 1,000 RPM error. A nonzero value selects pitch-primary control when a proportional pitch actuator is fitted. Actual movement is also limited by Full Propeller-Pitch Travel Time.', step:5, min:0, max:0.01 },
    { key:'gv_pr', path:['governor','pitch_ramp_sec'], label:'Full Propeller-Pitch Travel Time (s)', desc:'Shortest allowed time for the pitch actuator to travel through its full range. This prevents abrupt load changes. 0 allows immediate movement. Typical: 1–5 s.', step:0.5, min:0 },
  ]},
  { title: 'RC / Servo Signal Loss Detection', id: 'rc-pwm-section', sectionNote:'Receiver-pulse endpoints are calibrated independently on the Calibration page; this timeout also protects registry PWM-duty inputs.', fields: [
    { key:'rc_fs', path:['rc_input','failsafe_ms'], label:'Signal-Loss Timeout (ms)', desc:'Marks a receiver input invalid when no valid pulse arrives in time. A lost operator-throttle signal returns main fuel toward the calibrated minimum output; STOP still performs the immediate fuel cut.', step:50, min:100 },
  ]},
// OT_CONTROLLERS_ONLY_END
];

// Enable and method are separate fields so each edit is reviewable and retained.
for(const section of ALL_CONFIG_SCHEMA)section.fields=section.fields.flatMap(field=>
  field.type==='pullback_mode' ? [
    {key:field.key+'_on',path:field.path,label:field.label.replace('Mode','Enabled'),type:'checkbox',protectionToggle:true,basic:true,desc:'Switch gradual fuel limiting on or off independently of fault shutdown. All limits and the selected method are retained.'},
    {...field,path:field.modePath,modePath:undefined,type:'select',basic:true,label:field.label.replace('Mode','Method'),options:[{v:0,l:'Simple — measured value'},{v:1,l:'Predictive — measured value and rate of change'}],desc:'Simple reacts to the measured value. Predictive also uses its rate of change. The separate enable switch controls whether fuel limiting acts.'}
  ] : [field]);

// The old all-in-one Config page is intentionally split by ownership. Keep a
// single field definition source so labels, validation, live-edit rules and
// serialization cannot drift between the two pages.
const safetyPage = location.pathname === '/safety.html';
const CONFIG_SURFACE = window.OT_CONFIG_SURFACE || 'controllers';
const SYSTEM_SECTIONS = new Set([
  'ECU Runtime',
  'External display references'
]);
const SCHEMA = ALL_CONFIG_SCHEMA.filter(section =>
  CONFIG_SURFACE === 'system'
    ? SYSTEM_SECTIONS.has(section.title)
    : !SYSTEM_SECTIONS.has(section.title));

let cfg      = {};
let isLocked = false;
let runtimeMode = 'STANDBY';
let runtimeDevMode = false;
let runtimeLiveTuning = false;
// OT_CONTROLLERS_ONLY_BEGIN
const LIVE_CONFIG_KEYS = new Set([
  'th_ru','th_rd','th_mx','fi_fixed','gv_tr','gv_bd','gv_kp','gv_pk','gv_pr',
  'di_tr','di_tp','di_ru','di_rd','di_db','di_rl','di_pd','di_pl','di_mx','di_ig','di_im',
  'di_de','di_dd','di_lk','di_sb','di_fr','di_tu','di_td','di_lr','di_la',
  'di_pde','di_psb','di_pfr','di_plr'
]);
// OT_CONTROLLERS_ONLY_END
let _cfgDirty = false;
let _controllerRulesDirty = false;
let _controllerRulesSnap = [];
let _controllerHardwareDirty = false;
let _controllerHardwareSnap = {controllers:{}, safety:{}, oil_loops:[]};
let _systemHardwareDirty = false;
const _systemHardwareChangedPaths = new Set();
const _systemHardwareOriginalValues = new Map();

window.addEventListener('beforeunload', event => {
  if (!_cfgDirty) return;
  event.preventDefault();
  event.returnValue = '';
});
document.addEventListener('click', async event => {
  const link = event.target.closest?.('a[href]');
  if (!link || !_cfgDirty || event.defaultPrevented || event.button !== 0 ||
      event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || link.target === '_blank') return;
  const url = new URL(link.href, location.href);
  if (url.origin !== location.origin || (url.pathname === location.pathname && url.search === location.search) || window.OTIsSamePageWarningLink?.(link, url)) return;
  event.preventDefault();
  if (await OTDialog.confirm('This page has unsaved changes. Leave and discard them?',
      {title:'Unsaved changes', confirmText:'Discard and leave', danger:true})) {
    _clearDirty();
    location.href = url.href;
  }
}, true);

// ── Per-field changed-state tracking (mirrors hardware.html) ──
let _fieldSnap = {};
let _fieldBaseSnap = {};
let _collectedFields = new Set();
let _idleInputSnap = {};

function _snapshotFields() {
  _idleInputSnap = JSON.parse(JSON.stringify({input_id:cfg?.dynamic_idle?.input_id || '',
    input_low:cfg?.dynamic_idle?.input_low ?? 0, input_high:cfg?.dynamic_idle?.input_high ?? 1}));
  _fieldSnap = {};
  _fieldBaseSnap = {};
  _collectedFields.clear();
  SCHEMA.forEach(section=>section.fields.forEach(field=>{
    _fieldBaseSnap['cf-'+field.key] = getPath(cfg,field.path);
  }));
  document.querySelectorAll('input[id^="cf-"], select[id^="cf-"]')
    .forEach(el => {
      _fieldSnap[el.id] = (el.type === 'checkbox') ? el.checked : el.value;
    });
}

function _getFieldLabel(el) {
  let p = el.parentElement;
  while (p && !p.classList.contains('cfg-field')) p = p.parentElement;
  if (p) {
    const lbl = p.querySelector('.cfg-label');
    if (lbl) {
      const clean = lbl.cloneNode(true);
      clean.querySelectorAll('.live-val').forEach(node => node.remove());
      const label = clean.textContent.trim().replace(/\s*\([^()]*\)\s*$/, '');
      const section = p.closest('.cfg-section')?.dataset.section;
      return section ? `${section} / ${label}` : label;
    }
  }
  return el.id.replace(/^cf-/, '').replace(/_/g, ' ');
}

function _formatValue(el, rawVal) {
  if (el.type === 'checkbox') return rawVal ? 'ON' : 'OFF';
  if (el.tagName === 'SELECT') {
    const opt = Array.from(el.options).find(o => String(o.value) === String(rawVal));
    return opt ? opt.text.trim() : (rawVal !== '' ? rawVal : '(empty)');
  }
  return rawVal !== '' && rawVal !== undefined ? String(rawVal) : '(empty)';
}

// OT_CONTROLLERS_ONLY_BEGIN
const VARIABLE_RESET_CHOICES = [[2,'Startup'],[4,'Running'],[8,'Shutdown'],[1,'Standby']];
function variableResetModes(row) { return Number(row.reset_modes ?? 2) & 15; }
function variableResetSummary(row) {
  const modes = VARIABLE_RESET_CHOICES.filter(([bit])=>variableResetModes(row)&bit).map(([,label])=>label);
  return modes.length ? 'Reset on '+modes.join(', ') : 'Reset on power-up only';
}
function _controllerHardwareChanges() {
  const changes = [];
  const current = hwCfg || {};
  const labels = {
    controllers:{dynamic_idle:'Automatic Idle', governor:'N2 governor', oil_loop:'Oil-pressure controller'},
    safety:{overspeed:'N1 overspeed shutdown', n2_overspeed:'N2 overspeed shutdown',
      overtemp:'Engine overtemperature shutdown', low_oil:'Low oil pressure shutdown',
      oil_zero:'No oil pressure shutdown', flameout:'Combustion loss shutdown',
      hot_start:'Hot-start protection', oil_temp_high:'High oil temperature shutdown',
      fuel_press_low:'Low fuel pressure shutdown', batt_low:'Low supply voltage shutdown',
      surge:'Surge detection shutdown'}
  };
  for (const section of ['controllers', 'safety']) {
    if ((section==='safety')!==safetyPage) continue;
    const before = _controllerHardwareSnap[section] || {};
    const after = current[section] || {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if(key.endsWith('_variable')){
        const name=id=>(hwCfg.variables||[]).find(v=>v.id===id)?.name||'Fixed value';
        if((before[key]||'')!==(after[key]||''))changes.push({key:'__'+key,label:key.replaceAll('_',' '),was:name(before[key]),now:name(after[key])});
        continue;
      }
      if (!!before[key] === !!after[key]) continue;
      changes.push({key:`__${section}_${key}`, label:labels[section][key] ||
        `${section === 'safety' ? 'Safety' : 'Controller'} / ${key.replace(/_/g, ' ')}`,
      was:before[key] ? 'On' : 'Off', now:after[key] ? 'On' : 'Off', inactive:false});
    }
  }
  const oldVariables = new Map((_controllerHardwareSnap.variables || []).map(row=>[row.id,row]));
  const newVariables = new Map((current.variables || []).map(row=>[row.id,row]));
  const describeVariable = row => row ? `${row.name} · initial ${row.initial} · range ${row.minimum}–${row.maximum} · ${variableResetSummary(row)}` : '(none)';
  if(!safetyPage)for (const id of new Set([...oldVariables.keys(),...newVariables.keys()])) {
    const before = oldVariables.get(id),after = newVariables.get(id);
    if(JSON.stringify(before)!==JSON.stringify(after))
      changes.push({key:'__variable_'+id,label:'Internal variable',was:describeVariable(before),now:describeVariable(after),inactive:false});
  }
  const oldLoops = _controllerHardwareSnap.oil_loops || [];
  const newLoops = current.oil_loops || [];
  const loopLabels = {enabled:'Enabled', pressure_input:'Pressure input', pump_output:'Pump output',
    target_source:'Target source', target_variable:'Pressure variable', target_bar:'Target pressure', target_high_bar:'High target pressure',
    speed_min_rpm:'Minimum speed', speed_max_rpm:'Maximum speed'};
  const nameForLoop = loop => {
    const outputs = hwCfg?.channel_registry?.outputs || [];
    const output = outputs.find(row => String(row.id) === String(loop.pump_output));
    return output?.name || loop.pump_output || loop.id || 'Oil pump';
  };
  const display = value => value === undefined || value === null || value === '' ? '(none)'
    : typeof value === 'boolean' ? (value ? 'On' : 'Off') : String(value);
  const loopIdentity = (loop, index) => String(loop?.id || `#${index}`);
  const oldById = new Map(oldLoops.map((loop, index) => [loopIdentity(loop, index), loop]));
  const newById = new Map(newLoops.map((loop, index) => [loopIdentity(loop, index), loop]));
  for (const id of new Set([...oldById.keys(), ...newById.keys()])) {
    const before = oldById.get(id), after = newById.get(id);
    const index = Math.max(0, newLoops.findIndex((loop, i) => loopIdentity(loop, i) === id),
      oldLoops.findIndex((loop, i) => loopIdentity(loop, i) === id));
    if (!before || !after) {
      changes.push({key:`__oil_loop_${index}`, label:`Oil-pressure controller ${index + 1}`,
        was:before ? `Removed: ${nameForLoop(before)}` : '(none)',
        now:after ? `Added: ${nameForLoop(after)}` : '(none)', inactive:false});
      continue;
    }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (key==='controller_id'||JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
      changes.push({key:`__oil_loop_${index}_${key}`,
        label:`Oil-pressure controller ${index + 1} / ${loopLabels[key] || key.replace(/_/g, ' ')}`,
        was:key==='target_source'?['Fixed pressure','Main fuel demand','N1','N2','Internal variable'][Number(before[key])]||display(before[key]):
          key==='target_variable'?oldVariables.get(before[key])?.name||display(before[key]):display(before[key]),
        now:key==='target_source'?['Fixed pressure','Main fuel demand','N1','N2','Internal variable'][Number(after[key])]||display(after[key]):
          key==='target_variable'?newVariables.get(after[key])?.name||display(after[key]):display(after[key]),inactive:false});
    }
  }
  return changes;
}

function _controllerRuleChanges() {
  const changes = [];
  const normalize=rule=>{
    const next={...rule,enabled:rule.enabled!==false};
    if (!next.use_idle_as_mapping_minimum) delete next.use_idle_as_mapping_minimum;
    if (!next.use_idle_rpm_as_target_minimum) delete next.use_idle_rpm_as_target_minimum;
    if(!window.OTControllerTiming?.scheduled(rule))return next;
    next.activate_events=OTControllerTiming.starts(rule);delete next.activate_event;return next;
  };
  const beforeRules = _controllerRulesSnap.map(normalize);
  const afterRules = (cfg.rules || []).map(normalize);
  const fieldLabels = {activate_events:'Activate when',activate_event:'Activate when',deactivate_events:'Deactivate when',name:'Name', enabled:'Enabled', kind:'Control method', source:'Input',
    target:'Output', op:'Direction', threshold:'Switch point', hysteresis:'Hysteresis', confirm_ms:'Condition confirmation time',
    on_value:'On output', off_value:'Off output', input_min:'Input low', input_max:'Input high',
    low_variable:'Low output source',high_variable:'High output source',output_min:'Output low', output_max:'Output high', mode_mask:'Operating states',
    use_idle_as_mapping_minimum:'Use idle fuel',
    use_idle_rpm_as_target_minimum:'Use idle RPM',
    target_source_type:'Target selection', target_source:'Target input', target_fixed:'Fixed target',
    target_low:'Low target', target_high:'High target', target_input_min:'Target input low',
    target_input_max:'Target input high', response_gain:'Immediate response',
    integral_gain:'Correction rate', deadband:'Target deadband'};
  for(const [k,v] of Object.entries(fieldLabels))fieldLabels[k+'_variable']=v+' source';
  const nameFor = (id, direction) => {
    const rows = hwCfg?.channel_registry?.[direction] || [];
    return rows.find(row => String(row.id) === String(id))?.name || (hwCfg.variables||[]).find(row=>row.id===id)?.name || id || '(none)';
  };
  const format = (key, value, rule={}) => {
    const events=window.OTControllerTiming?.events||['Sequencer block','Entering Startup','Entering Running','Entering Shutdown','Entering Standby'];
    if(key==='activate_event')return events[Number(value)]||'Existing operating-state selection';
    if(key==='activate_events'||key==='deactivate_events')return events.filter((_,i)=>Number(value)&(1<<i)).join(' or ')||'(none)';
    if (key === 'confirm_ms') return `${Number(value||0)} ms`;
    if (key === 'enabled') return value !== false ? 'On' : 'Off';
    if(key.endsWith('_variable'))return value?nameFor(value,'inputs'):'Fixed value';
    if (key === 'use_idle_as_mapping_minimum') return value === true ? 'On' : 'Off';
    if (key === 'use_idle_rpm_as_target_minimum') return value === true ? 'On' : 'Off';
    if (key === 'kind') return [controllerSwitchInput(rule.source)?'Switch state':'On / Off with hysteresis', 'Map input to output',
      'Hold a feedback target', 'Fixed output'][Number(value)] || String(value);
    if (key === 'op') return controllerSwitchInput(rule.source)?(Number(value)===1?'Switch is OFF':'Switch is ON'):(Number(value)===1?'Input is below threshold':'Input is above threshold');
    if (key === 'target_source_type') return ['Fixed value', 'Input switch', 'Variable input', 'Internal variable'][Number(value)] || String(value);
    if (key === 'mode_mask') return [[1,'Standby'],[2,'Startup'],[4,'Running'],[8,'Shutdown']]
      .filter(([bit]) => Number(value) & bit).map(([,label]) => label).join(', ') || '(none)';
    if (key === 'source' || key === 'target_source') return nameFor(value, 'inputs');
    if (key === 'target') return value === 'request_fault' ? 'Request Fault Shutdown' : value === 'request_shutdown' ? 'Request Normal Shutdown' : nameFor(value, 'outputs');
    if(['on_value','off_value'].includes(key)&&(['request_shutdown','request_fault'].includes(String(rule.target))||[4,11].includes(Number(hwCfg?.channel_registry?.outputs?.find(row=>String(row.id)===String(rule.target))?.driver))))
      return Number(value)>=.5?'ON':'OFF';
    if (['response_gain','integral_gain'].includes(key)) {
      const meta=controllerInputDisplay(rule.source);
      return `${Number((Number(value)*100/meta.scale).toFixed(4))}% / ${meta.unit||'unit'}${key==='integral_gain'?' / s':''}`;
    }
    const variable = (hwCfg.variables || []).find(row=>row.id===rule.target);
    if (variable && ['on_value','off_value','output_min','output_max'].includes(key)) {
      return Number((variable.minimum+Number(value)*(variable.maximum-variable.minimum)).toPrecision(7));
    }
    if (['on_value','off_value','output_min','output_max'].includes(key))
      return `${Number((Number(value) * 100).toFixed(4))}%`;
    const source=controllerFieldInput(rule,key);
    if(source.id && value!==undefined && value!==null) {
      const meta=controllerInputDisplay(source.id);
      return `${Number(controllerValueToDisplay(value,source.id,source.delta).toFixed(4))}${meta.unit?' '+meta.unit:''}`;
    }
    return value === undefined || value === null || value === '' ? '(none)' : String(value);
  };
  const matchedOld = new Set();
  const matched = afterRules.map(after => {
    const oldIndex = beforeRules.findIndex((before, i) => !matchedOld.has(i) &&
      (before.controller_id&&after.controller_id?Number(before.controller_id)===Number(after.controller_id):String(before.target || '') === String(after.target || '')));
    if (oldIndex >= 0) matchedOld.add(oldIndex);
    return oldIndex;
  });
  matched.forEach((oldIndex, index) => {
    if (oldIndex >= 0 || !beforeRules[index] || matchedOld.has(index) ||
        String(beforeRules[index].name || '') !== String(afterRules[index].name || '')) return;
    matched[index] = index;
    matchedOld.add(index);
  });
  afterRules.forEach((after, index) => {
    const before = beforeRules[matched[index]];
    const ruleName = after?.name || before?.name || `Controller ${index + 1}`;
    if (!before) {
      changes.push({key:`__simple_control_${index}`, label:`New controller / ${ruleName}`,
        was:'Not present', now:'Created', inactive:false});
      return;
    }
    const switchRule=Number(after.kind||0)===0&&controllerSwitchInput(after.source);
    if(switchRule&&['op','threshold','hysteresis'].some(key=>JSON.stringify(before[key])!==JSON.stringify(after[key]))){
      const condition=rule=>controllerSwitchInput(rule.source)&&controllerSwitchSettingsReady(rule)?format('op',rule.op,rule):`${Number(rule.op||0)===1?'Below':'Above'} ${rule.threshold??0}, hysteresis ${rule.hysteresis??0}`;
      changes.push({key:`__simple_control_${index}_condition`,label:`Controller / ${ruleName} / Switch condition`,was:condition(before),now:condition(after),inactive:false});
    }
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (key==='controller_id'||JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
      if(switchRule&&['op','threshold','hysteresis'].includes(key))continue;
      changes.push({key:`__simple_control_${index}_${key}`,
        label:`Controller / ${ruleName} / ${fieldLabels[key] || key.replace(/_/g, ' ')}`,
        was:format(key, before[key],before), now:format(key, after[key],after), inactive:false});
    }
  });
  beforeRules.forEach((before, index) => {
    if (matchedOld.has(index)) return;
    changes.push({key:`__simple_control_removed_${index}`, label:`Deleted controller / ${before.name || `Controller ${index + 1}`}`,
      was:'Present', now:'Deleted', inactive:false});
  });
  return changes;
}
// OT_CONTROLLERS_ONLY_END

function _buildChanges() {
  const changes = [];
  document.querySelectorAll('input[id^="cf-"], select[id^="cf-"]')
    .forEach(el => {
      if (['cf-fi_input','cf-fi_low','cf-fi_high'].includes(el.id)) return;
      if (!(el.id in _fieldSnap)) return;
      if (CONFIG_SURFACE==='controllers' && !!el.closest('[data-group="safety"]')!==safetyPage) return;
      const cur  = (el.type === 'checkbox') ? el.checked : el.value;
      const snap = _fieldSnap[el.id];
      if (OTFieldValueEqual(el,cur,snap)) return;
      const wrap = el.closest('.cfg-field');
      const inactive = _fieldIsHardwareInactive(wrap);
      changes.push({
        key:   el.id.slice(3),
        label: _getFieldLabel(el),
        was:   _formatValue(el, snap),
        now:   _formatValue(el, cur),
        inactive,
        inactiveReason: inactive ? _fieldInactiveReason(wrap) : '',
      });
    });
// OT_CONTROLLERS_ONLY_BEGIN
  if(!safetyPage)for (const [key,label] of [['input_id','Idle Input Channel'],['input_low','Idle Input Low'],['input_high','Idle Input High']]) {
    if (!Number(cfg?.dynamic_idle?.fuel_mode || 0)) continue;
    const fieldKey = {input_id:'fi_input',input_low:'fi_low',input_high:'fi_high'}[key];
    const el = document.getElementById('cf-'+fieldKey);
    const unchangedRange = el && key!=='input_id' && String(cfg?.dynamic_idle?.input_id||'')===_idleInputSnap.input_id && OTFieldValueEqual(el,el.value,_fieldSnap[el.id]);
    const current = unchangedRange ? _idleInputSnap[key] : el ? (key === 'input_id' ? el.value : _fieldFromDisplay({key:fieldKey},Number(el.value))) : cfg?.dynamic_idle?.[key] ?? (key === 'input_id' ? '' : key === 'input_low' ? 0 : 1);
    if (String(current) === String(_idleInputSnap[key])) continue;
    const display = (value,id) => {
      if (key === 'input_id') return value ? controllerChannelName(simpleControlInputs().find(row=>row.id===value)) || `Missing input: ${value}` : 'Automatic: configured Idle Input';
      const meta = controllerInputDisplay(id);
      return `${Number(controllerValueToDisplay(value,id).toFixed(4))}${meta.unit ? ' '+meta.unit : ''}`;
    };
    changes.push({key:'fi_'+key,label:'Idle / '+label,was:display(_idleInputSnap[key],_idleInputSnap.input_id),now:display(current,cfg?.dynamic_idle?.input_id),inactive:false});
  }
  if (!safetyPage && _controllerRulesDirty) changes.push(..._controllerRuleChanges());
  if (_controllerHardwareDirty) changes.push(..._controllerHardwareChanges());
// OT_CONTROLLERS_ONLY_END
// OT_SYSTEM_ONLY_BEGIN
  if (_systemHardwareDirty) {
    for (const path of _systemHardwareChangedPaths) {
      const original = _systemHardwareOriginalValues.get(path);
      const current = getPath(hwCfg, path.split('.'));
      if (OTConfigEqual(original,current)) continue;
      const labels = {
        profile_id:'Engine / Wi-Fi name', profile_desc:'Engine description',
        wifi_password:'Wi-Fi access password', wifi_tx_power_dbm:'Wi-Fi transmit power',
        'cluster_serial.enabled':'Instrument cluster', 'cluster_serial.baud':'Instrument cluster baud rate',
        'cluster_serial.interval_ms':'Instrument cluster update interval',
        'mavlink.enabled':'MAVLink telemetry', 'mavlink.baud':'MAVLink baud rate',
        'mavlink.interval_ms':'MAVLink update interval'
      };
      const display = value => path === 'wifi_password'
        ? (value ? 'Protected network' : 'Open network')
        : typeof value === 'boolean' ? (value ? 'Enabled' : 'Disabled')
        : String(value ?? '(empty)');
      changes.push({key:'__system_hardware_' + path, label:labels[path] || path,
        was:display(original), now:display(current), inactive:false});
    }
  }
// OT_SYSTEM_ONLY_END
  return changes;
}

function _refreshChangedBorders() {
  document.querySelectorAll('.config-group.group-changed').forEach(group => group.classList.remove('group-changed'));
  const changedGroups = new Set();
  document.querySelectorAll('input[id^="cf-"], select[id^="cf-"]')
    .forEach(el => {
      if (!(el.id in _fieldSnap)) return;
      if (CONFIG_SURFACE==='controllers' && !!el.closest('[data-group="safety"]')!==safetyPage) return;
      const cur = (el.type === 'checkbox') ? el.checked : el.value;
      const changed = !OTFieldValueEqual(el,cur,_fieldSnap[el.id]);
      el.classList.toggle('field-changed', changed);
      if (changed) {
        const group = el.closest('.config-group');
        if (group) changedGroups.add(group);
      }
    });
  changedGroups.forEach(group => group.classList.add('group-changed'));
  for (const [key,name] of [['fi_input','input_id'],['fi_low','input_low'],['fi_high','input_high']]) {
    const el = document.getElementById('cf-'+key);
    if (!el) continue;
    if (!Number(cfg?.dynamic_idle?.fuel_mode || 0)) { el.classList.remove('field-changed'); continue; }
    const current = name === 'input_id' ? el.value : _fieldFromDisplay({key},Number(el.value));
    const changed = String(current) !== String(_idleInputSnap[name]);
    el.classList.toggle('field-changed',changed);
    if (changed) el.closest('.config-group')?.classList.add('group-changed');
  }
  _updateWorkspaceState();
  if (_workspaceFilter === 'changed') _scheduleWorkspaceRefresh();
}

function _clearChangedBorders() {
  document.querySelectorAll('.field-changed').forEach(el => el.classList.remove('field-changed'));
  document.querySelectorAll('.group-changed').forEach(group => group.classList.remove('group-changed'));
}

let _cfgSavePending = false;

function showSettingsLock() {
  document.getElementById('lock-warn').style.display = isLocked || runtimeLiveTuning ? '' : 'none';
// OT_CONTROLLERS_ONLY_BEGIN
  const running = runtimeMode === 'RUNNING', tunable = CONFIG_SURFACE === 'controllers' && !safetyPage;
  const box = document.getElementById('lock-warn');
  box.classList.toggle('live', runtimeLiveTuning && tunable);
  document.getElementById('lock-warn-text').textContent = runtimeLiveTuning && tunable
    ? 'Live tuning is on. Highlighted fuel, idle and governor values reach the running engine when you save. They are stored when the engine has stopped.'
    : 'Read-only while the engine is active.' + (!running ? '' : tunable ? ' Fuel, idle and governor values can be tuned live.'
      : ' Fuel, idle and governor values can be tuned live on Controllers.');
  let button = document.getElementById('btn-live-tuning');
  if (!button) {
    box.insertAdjacentHTML('beforeend', '<button type="button" id="btn-live-tuning" onclick="toggleLiveTuning()"></button>');
    button = box.lastElementChild;
  }
  button.hidden = !running || !tunable || runtimeDevMode;
  button.textContent = runtimeLiveTuning ? 'Turn off' : 'Allow live tuning';
  OTLockControls(document.getElementById('controller-overview'), isLocked || running, 'button');
  if (runtimeLiveTuning) queueMicrotask(applyDeveloperLiveFields);
// OT_CONTROLLERS_ONLY_END
}
// OT_CONTROLLERS_ONLY_BEGIN
// Only the two fuel endpoints of a mapped Main Fuel controller changed: these
// can be saved on their own, also while the engine runs.
function mainFuelTuning() {
  const rules = cfg.rules || [], without = ({output_min, output_max, ...rest}) => JSON.stringify(rest);
  if (rules.length !== _controllerRulesSnap.length) return null;
  const changed = rules.filter((rule, i) => JSON.stringify(rule) !== JSON.stringify(_controllerRulesSnap[i]));
  if (changed.length !== 1) return null;
  const rule = changed[0], before = _controllerRulesSnap[rules.indexOf(rule)];
  const purpose = hwCfg?.channel_registry?.outputs?.find(row => row.id === rule.target)?.purpose;
  if (purpose !== 'main_fuel' || Number(rule.kind) !== 1 || !rule.controller_id || without(rule) !== without(before)) return null;
  return {controller_id:rule.controller_id, output_min:Number(rule.output_min ?? 0), output_max:Number(rule.output_max ?? 1)};
}
async function toggleLiveTuning() {
  const on = !runtimeLiveTuning;
  if (on && !await OTDialog.confirm(
    'Each save reaches the running engine at once. Change one value in small steps and keep STOP within reach.\n\nShutdown limits stay active. Live tuning turns off when the engine stops.',
    {title:'Allow live tuning?', confirmText:'Allow live tuning'})) return;
  try {
    const response = await fetch('/api/command', {method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({cmd:'SET_LIVE_TUNING', iParam:on ? 1 : 0}), signal:AbortSignal.timeout(2500)});
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.ok !== true) throw new Error(body.error || body.reason || 'HTTP ' + response.status);
    setTimeout(pollStatusHeartbeat, 200);
  } catch (error) { alert('Live tuning was not changed: ' + error.message); }
}
// OT_CONTROLLERS_ONLY_END
function _markDirty() {
// OT_CONTROLLERS_ONLY_BEGIN
  if (_controllerRulesDirty) _controllerRulesDirty = _controllerRuleChanges().length > 0;
  if (_controllerHardwareDirty) _controllerHardwareDirty = _controllerHardwareChanges().length > 0;
// OT_CONTROLLERS_ONLY_END
  _cfgDirty = _buildChanges().length > 0;
  const btn  = document.getElementById('btn-save');
  const discard = document.getElementById('btn-discard');
  const bar  = document.querySelector('.save-bar');
  const msg  = document.getElementById('save-msg');
  if (btn) { btn.disabled = !_cfgDirty || isLocked || _cfgSavePending; btn.classList.toggle('primary',_cfgDirty); }
  if (discard) discard.disabled = !_cfgDirty || _cfgSavePending;
  if (bar) bar.classList.toggle('is-dirty',_cfgDirty);
  if (msg) msg.textContent = _cfgDirty ? 'Unsaved changes' : 'No unsaved changes';
  _refreshChangedBorders();
}
function _clearDirty() {
// OT_CONTROLLERS_ONLY_BEGIN
  window.OTUnits?.baseline(hwCfg,cfg);
// OT_CONTROLLERS_ONLY_END
  _cfgDirty = false;
  _controllerRulesDirty = false;
  _controllerHardwareDirty = false;
  _systemHardwareDirty = false;
  _systemHardwareChangedPaths.clear();
  _systemHardwareOriginalValues.clear();
// OT_CONTROLLERS_ONLY_BEGIN
  _controllerRulesSnap = JSON.parse(JSON.stringify(cfg?.rules || []));
  _controllerHardwareSnap = JSON.parse(JSON.stringify({controllers:hwCfg?.controllers || {},
    safety:hwCfg?.safety || {}, oil_loops:hwCfg?.oil_loops || [], variables:hwCfg?.variables || []}));
// OT_CONTROLLERS_ONLY_END
  const btn = document.getElementById('btn-save');
  const discard = document.getElementById('btn-discard');
  const bar = document.querySelector('.save-bar');
  if (btn) { btn.disabled = true; btn.classList.remove('primary'); }
  if (discard) discard.disabled = true;
  if (bar) bar.classList.remove('is-dirty');
  _snapshotFields();
  _clearChangedBorders();
  _updateWorkspaceState();
}

async function reloadConfigPage() {
  if (_cfgSavePending) return;
  if (_cfgDirty && !await OTDialog.confirm('Discard every unsaved configuration change?', {
    title:'Discard changes', confirmLabel:'Discard', danger:true
  })) return;
  _clearDirty();
  location.reload();
}
