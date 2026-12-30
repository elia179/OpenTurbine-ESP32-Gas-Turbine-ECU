// Use the same reveal path as a user on short viewports. Focus then pins the
// visible action bar while Playwright performs its pointer/stability checks.
async function clickSaveControls(page, selector = '#btn-save') {
  const handle = page.getByRole('button', {name:/Show save controls/});
  if (await handle.isVisible()) await handle.click();
  const save = page.locator(selector);
  await save.focus();
  await save.click();
}

async function waitForEditorBaseline(page, route) {
  await page.waitForFunction(route => {
    if (!window.OTScrollControls) return false;
    if (route === 'hardware') return typeof _hardwareModelSnap !== 'undefined' && _hardwareModelSnap !== null;
    if (route === 'sequence') return typeof _sequenceEditSnap !== 'undefined' && _sequenceEditSnap !== null;
    return typeof _fieldSnap !== 'undefined' && Object.keys(_fieldSnap).length > 0;
  }, route);
}

// Controllers and Safety keep search and filters folded until asked for.
async function openConfigFinder(page) {
  if (await page.locator('#cfg-finder').isHidden()) await page.locator('#cfg-find-toggle').click();
}
async function clickConfigFilter(page, selector) {
  await openConfigFinder(page);
  await page.locator(selector).click();
}

// Two browser notices that do not describe a page fault:
// - a resize reported in the next frame instead of the current one;
// - WebKit wording a same-origin read cancelled by navigation as an access
//   control failure. A real one is impossible for the page's own origin.
function isBrowserNotice(engineName, message, base) {
  return message === 'ResizeObserver loop completed with undelivered notifications.' ||
    (engineName === 'webkit' && message.includes(new URL(base).host + '/api/') &&
      message.endsWith('due to access control checks.'));
}

module.exports = {clickSaveControls, waitForEditorBaseline, openConfigFinder, clickConfigFilter, isBrowserNotice};
