// Runs every tools/ui_*.cjs page audit.
//   node tools/run_ui_audits.cjs               all of them
//   node tools/run_ui_audits.cjs --shard 2/6   one of six parts, for parallel CI jobs
//   add --list to print the names only
// A failure does not stop the rest, so one run names every broken audit.
const { spawnSync } = require('node:child_process');
const { readdirSync } = require('node:fs');
const { join } = require('node:path');

const toolsDir = __dirname;
// Rough seconds on a GitHub runner, used only to balance the parts. An audit
// that is not listed still runs and counts as a typical one.
const TYPICAL = 20;
const SECONDS = {
  'ui_scroll_controls_audit.cjs': 196,
  'ui_cross_browser_matrix.cjs': 132,
  'ui_oil_workflow_audit.cjs': 128,
  'ui_config_save_lifecycle_audit.cjs': 75,
  'ui_tools_consistency_audit.cjs': 72,
  'ui_latest_pcb_audit.cjs': 71,
  'ui_read_retry_audit.cjs': 64,
  'ui_restore_recovery_audit.cjs': 59,
  'ui_smoke_test.cjs': 56,
  'ui_navigation_layout_audit.cjs': 55,
  'ui_sequence_placement_recap_audit.cjs': 54,
  'ui_manual_controls_oil_navigation_audit.cjs': 52,
  'ui_dashboard_warning_layout_audit.cjs': 46,
  'ui_session_settings_save_audit.cjs': 44,
  'ui_internal_variables_audit.cjs': 43,
  'ui_prehardware_ux_audit.cjs': 42,
  'ui_protection_toggles_audit.cjs': 39,
  'ui_switch_safety_audit.cjs': 39,
  'ui_oil_warning_policy_audit.cjs': 38,
  'ui_run_link_audit.cjs': 38,
  'ui_protection_navigation_audit.cjs': 37,
  'ui_controller_activation_audit.cjs': 35,
};

function shardOf(scripts, index, count) {
  const parts = Array.from({ length: count }, () => ({ load: 0, names: [] }));
  const weight = name => SECONDS[name] || TYPICAL;
  for (const name of [...scripts].sort((a, b) => weight(b) - weight(a) || (a < b ? -1 : 1))) {
    const part = parts.reduce((least, p) => (p.load < least.load ? p : least));
    part.names.push(name);
    part.load += weight(name);
  }
  return parts[index - 1].names.sort();
}

let scripts = readdirSync(toolsDir).filter(name => /^ui_.*\.cjs$/.test(name)).sort();
const args = process.argv.slice(2);
const at = args.indexOf('--shard');
if (at >= 0) {
  const match = /^(\d+)\/(\d+)$/.exec(args[at + 1] || '');
  const [index, count] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  if (index < 1 || index > count) {
    console.error('Use --shard INDEX/COUNT, for example --shard 2/6');
    process.exit(2);
  }
  scripts = shardOf(scripts, index, count);
}
if (args.includes('--list')) {
  console.log(scripts.join('\n'));
  process.exit(0);
}

const failed = [];
for (const script of scripts) {
  process.stdout.write(`\n=== ${script} ===\n`);
  const result = spawnSync(process.execPath, [join(toolsDir, script)], {
    stdio: 'inherit',
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    failed.push(script);
    if (process.env.GITHUB_ACTIONS) console.log(`::error title=Page audit failed::${script}`);
  }
}

if (failed.length) {
  console.error(`\n${failed.length} of ${scripts.length} UI audit programs failed:\n  ${failed.join('\n  ')}`);
  process.exit(1);
}
process.stdout.write(`\nAll ${scripts.length} UI audit programs passed.\n`);
