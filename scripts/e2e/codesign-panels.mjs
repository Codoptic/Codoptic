/**
 * Real-browser check of the Codesign side panels: Properties first, then the rest as they are built.
 * Run against a server started with CODOPTIC_STATE_DIR set to a temporary folder, after `codesign-panels-seed.ts`:
 *   CODESIGN_BASE=http://127.0.0.1:3261 CODESIGN_ID=<id> CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-panels.mjs
 * It changes only the seeded design.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://127.0.0.1:3261';
const id = process.env.CODESIGN_ID;
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-panels-shots');
if (!id) throw new Error('Set CODESIGN_ID to the seeded design id.');
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
async function open(theme) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((t) => {
    // Only the editor page has storage; the sandboxed board frames do not.
    if (window.top !== window) return;
    localStorage.setItem('codoptic:ui-preferences:v1', JSON.stringify({ theme: t }));
  }, theme);
  const page = await context.newPage();
  page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
  return { page, context };
}
const getDesign = (page) => page.evaluate(async (d) => (await (await fetch(`/api/codesign/${d}`)).json()).design, id);
const findEl = (root, pred) => {
  let hit = null;
  const walk = (n) => {
    if (!n || hit) return;
    if (n.tag && pred(n)) hit = n;
    (n.children ?? []).forEach((c) => c.tag && walk(c));
  };
  walk(root);
  return hit;
};

const { page, context } = await open('dark');
await page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('[data-board]', { timeout: 300000 });
const frame = page.frameLocator('iframe[title="Home"]');
await frame.locator('h1').first().waitFor({ timeout: 120000 });
await page.waitForTimeout(1200);
const d0 = await getDesign(page);
const heading = findEl(d0.boards[0].root, (n) => n.tag === 'h1');
const boardBox = await frame.locator(`[data-cid="${heading.id}"]`).boundingBox();

// 1. Select the heading, open the Properties tab.
await page.mouse.click(boardBox.x + 8, boardBox.y + boardBox.height / 2);
// A click picks the outermost element, so the heading is chosen from its Layers row, which selects exactly that element.
await page.getByRole('button', { name: 'Show the panel' }).click();
await page.getByRole('tab', { name: 'Layers' }).click();
await page.getByRole('treeitem', { name: /^Bread that is ready/ }).first().click();
await page.waitForTimeout(600);
const outlineBox = await page.locator('[data-element]').first().boundingBox();
const headingBox = await frame.locator('h1').first().boundingBox();
const onHeading = [outlineBox?.x - headingBox?.x, outlineBox?.y - headingBox?.y, outlineBox?.width - headingBox?.width].every((d) => Math.abs(d) < 2);
check('outline: the selection outline sits on the heading with the panel open', onHeading, JSON.stringify({ outlineBox, headingBox }));
await page.getByRole('tab', { name: 'Properties' }).click();
await page.waitForSelector('section[aria-label="Properties"] h2', { timeout: 60000 });
check('select: the Properties tab shows the selected heading', (await page.locator('section[aria-label="Properties"] h2').textContent())?.length > 0);
check('fields: a heading shows position and size and text, and More holds the rest', (await page.locator('section[aria-label="Position and size"]').count()) === 1 && (await page.locator('section[aria-label="Text"]').count()) === 1 && (await page.locator('section[aria-label="Properties"] details summary').textContent()) === 'More' && (await page.locator('section[aria-label="Properties"]').getByText('Custom value').count()) === 0);
const xyRow = await Promise.all(['prop-x', 'prop-y', 'prop-w', 'prop-h'].map((i) => page.locator(`#${i}`).boundingBox()));
check('fields: X, Y, W and H sit in one row of four', xyRow.every((b) => b && Math.abs(b.y - xyRow[0].y) < 2) && xyRow[3].x > xyRow[0].x, xyRow.map((b) => Math.round(b?.x ?? -1)).join(','));
await page.screenshot({ path: join(shots, 'properties-1440-dark-open.png') });

// 2. Type a font size and press Enter: one change, saved.
const size = page.getByLabel('Size', { exact: true });
await size.click();
await size.fill('52');
await size.press('Enter');
await page.waitForTimeout(2500);
const afterType = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('typing: Enter sets the font size on the element', /^52px$/.test(afterType?.style?.['font-size'] ?? ''), afterType?.style?.['font-size'] ?? 'none');

// 3. Arrow keys step the value, ten with Shift.
await size.focus();
await page.keyboard.press('ArrowUp');
await page.keyboard.press('Shift+ArrowUp');
await page.waitForTimeout(2500);
const afterArrow = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('arrows: Up adds one and Shift+Up adds ten', afterArrow?.style?.['font-size'] === '63px', afterArrow?.style?.['font-size'] ?? 'none');

// 4. One Undo (the toolbar's Take back) takes the arrow presses back as one step.
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const afterUndo = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('history: one Take back undoes the run of arrow presses', afterUndo?.style?.['font-size'] === '52px', afterUndo?.style?.['font-size'] ?? 'none');

// 5. Drag on a label scrubs the value and is one step.
const dragLabel = page.getByText('Line height', { exact: true });
const lb = await dragLabel.boundingBox();
await page.mouse.move(lb.x + 4, lb.y + lb.height / 2);
await page.mouse.down();
await page.mouse.move(lb.x + 30, lb.y + lb.height / 2, { steps: 6 });
await page.mouse.move(lb.x + 50, lb.y + lb.height / 2, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(2500);
const afterDrag = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('drag: dragging the Line height label changes the value', (afterDrag?.style?.['line-height'] ?? '') !== '', afterDrag?.style?.['line-height'] ?? 'none');
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const afterDragUndo = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('drag: one Take back undoes the whole drag', (afterDragUndo?.style?.['line-height'] ?? '') === (afterUndo?.style?.['line-height'] ?? ''), afterDragUndo?.style?.['line-height'] ?? 'none');

// 6. A colour from the design's palette (under More for a heading), then a token name typed in the font box is kept as the token.
await page.locator('section[aria-label="Properties"] details summary').click();
const palette = page.getByRole('group', { name: 'Fill colour colours from the design' });
await palette.getByRole('button', { name: /^Use / }).first().click();
await page.waitForTimeout(2500);
const afterToken = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('tokens: a palette colour is saved as the token', /^var\(--/.test(afterToken?.style?.['background-color'] ?? ''), afterToken?.style?.['background-color'] ?? 'none');
// The font box names the token it uses; typing a plain font detaches it, and Reset clears it.
const fontBox = page.getByLabel('Font', { exact: true });
check('tokens: a font that comes from a token shows its name in the box', (await fontBox.inputValue()) !== '' && (await fontBox.inputValue()) !== 'Courier New' || (await fontBox.inputValue()) === 'font-display', await fontBox.inputValue());
await fontBox.fill('Georgia');
await fontBox.press('Enter');
await page.waitForTimeout(2000);
const detached = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id);
check('tokens: typing a plain font detaches it from the token', detached?.style?.['font-family'] === 'Georgia', detached?.style?.['font-family'] ?? 'none');
await page.screenshot({ path: join(shots, 'properties-1440-dark-tokens.png') });


// Layers: names, follow the canvas, hide, lock, rename, keyboard moves, drag, and the picture.
await page.getByRole('tab', { name: 'Layers' }).click();
const tree = page.getByRole('tree', { name: /^Layers of/ });
await tree.waitFor({ timeout: 60000 });
const layerRows = tree.getByRole('treeitem');
const rowCount = await layerRows.count();
check('layers: the board is listed as a tree of named elements', rowCount > 10, `${rowCount} rows`);
const rowNames = await layerRows.evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
check('layers: names are words or box kinds a person knows', rowNames.some((n) => n === 'Row' || n === 'Picture' || n === 'Column') && rowNames.some((n) => /Bread|Tidewater|Order/.test(n ?? '')), rowNames.slice(0, 6).join(' | '));
// Clicking a row selects that element on the canvas.
const navRow = layerRows.nth(1);
const navName = await navRow.getAttribute('aria-label');
const navId = await navRow.getAttribute('data-layer');
await navRow.click();
await page.waitForTimeout(800);
check('layers: a click in the list selects the element on the canvas', (await page.locator(`[data-element="${navId}"]`).count()) === 1, navName ?? '');
// Hide it: the canvas no longer shows it. Show it again.
const navHide = navRow.getByRole('button', { name: `Hide ${navName}` });
await navHide.click();
await page.waitForTimeout(2500);
const hiddenNow = await frame.locator(`[data-cid="${navId}"]`).isVisible().catch(() => false);
check('hide: a hidden element is not drawn on the board', !hiddenNow);
await navRow.getByRole('button', { name: `Show ${navName}` }).click();
await page.waitForTimeout(2500);
check('hide: showing it again draws it', await frame.locator(`[data-cid="${navId}"]`).isVisible().catch(() => false));
// Lock, then unlock.
await navRow.getByRole('button', { name: `Lock ${navName}` }).click();
await page.waitForTimeout(2000);
check('lock: the element is locked in the design', findEl((await getDesign(page)).boards[0].root, (n) => n.id === navId)?.locked === true);
await navRow.getByRole('button', { name: `Unlock ${navName}` }).click();
await page.waitForTimeout(2000);
// Rename with F2.
await navRow.focus();
await page.keyboard.press('F2');
await page.getByLabel(`New name for ${navName}`).fill('Top bar');
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
check('rename: F2 renames the element, and the list shows the name', findEl((await getDesign(page)).boards[0].root, (n) => n.id === navId)?.name === 'Top bar' && (await layerRows.nth(1).getAttribute('aria-label')) === 'Top bar');
// Keyboard move: Alt+Down moves the second element below the third, one Take back puts it back.
const before = (await getDesign(page)).boards[0].root.children.filter((c) => c.tag).map((c) => c.id);
await navRow.focus();
await page.keyboard.press('Alt+ArrowDown');
await page.waitForTimeout(2500);
const after = (await getDesign(page)).boards[0].root.children.filter((c) => c.tag).map((c) => c.id);
check('move: Alt+Down moves an element below its next sibling', after[0] === before[1] && after[1] === before[0], `${before.slice(0, 2).join(',')} -> ${after.slice(0, 2).join(',')}`);
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const restored = (await getDesign(page)).boards[0].root.children.filter((c) => c.tag).map((c) => c.id);
check('move: one Take back puts the order back', JSON.stringify(restored) === JSON.stringify(before));
// Drag: drag the third top-level row onto the top edge of the first.
// Top-level rows only (level 2 in the tree); the list is depth-first, so index them by level.
const topIdx = await layerRows.evaluateAll((els) => els.map((e, i) => (e.getAttribute('aria-level') === '2' ? i : -1)).filter((i) => i >= 0));
// Two rows that are both in the visible part of the list: the second top-level element onto the top edge of the first.
const rowA = layerRows.nth(topIdx[0]);
const rowB = layerRows.nth(topIdx[1]);
await rowB.dragTo(rowA, { targetPosition: { x: 40, y: 4 } });
await page.waitForTimeout(2500);
const dragged = (await getDesign(page)).boards[0].root.children.filter((c) => c.tag).map((c) => c.id);
check('drag: dropping a row on the top edge of another moves it before that one', dragged[0] === before[1] && dragged[1] === before[0], `order is now ${dragged.slice(0, 2).join(',')}`);
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
// Multi-select with Command: two rows are both selected.
await layerRows.nth(topIdx[0]).click();
await layerRows.nth(topIdx[1]).click({ modifiers: ['Meta'] });
await page.waitForTimeout(800);
const selectedRows = await tree.locator('[aria-selected="true"]').count();
check('multi-select: Command-click adds a row to the selection', selectedRows === 2, `${selectedRows} selected`);
await page.screenshot({ path: join(shots, 'layers-1440-dark.png') });

// History: looking changes nothing; naming a point; going back is one new step.
await page.getByRole('tab', { name: 'History' }).click();
const steps = page.getByRole('list', { name: 'Steps' }).getByRole('listitem');
await steps.first().waitFor({ timeout: 60000 });
const stepCount = await steps.count();
const stepText = await steps.first().textContent();
check('history: each change is listed in plain words with who made it', stepCount >= 4 && /You/.test(stepText ?? ''), `${stepCount} steps, first: ${stepText?.slice(0, 60)}`);
const revBefore = (await getDesign(page)).revision;
await page.getByRole('button', { name: 'Look at the design after Changed font size' }).last().click();
await page.waitForTimeout(1500);
check('history: looking at an earlier point says nothing has changed', (await page.getByText('Nothing has changed.').count()) === 1);
const revLook = (await getDesign(page)).revision;
check('history: looking at an earlier point does not change the design', revLook === revBefore, `revision ${revBefore} -> ${revLook}`);
await page.screenshot({ path: join(shots, 'history-1440-dark-look.png') });
await page.getByRole('button', { name: 'Close', exact: true }).click();
// Name a version, then see it in the list.
await page.getByLabel('Name this point').fill('Before the rewrite');
await page.getByRole('button', { name: 'Name', exact: true }).click();
await page.waitForTimeout(1500);
check('history: a point can be named as a version', (await page.getByRole('list', { name: 'Named versions' }).getByText('Before the rewrite').count()) === 1);
// Compare the named version with now, side by side: two boards drawn.
await page.getByRole('button', { name: 'Compare', exact: true }).click();
await page.waitForTimeout(1500);
const compareFrames = await page.getByRole('group', { name: 'Compare with a named version' }).count().catch(() => 0);
const compareDrawn = await page.locator('iframe[title^="Named version of"], iframe[title^="Now of"]').count();
check('history: a named version can be compared with now side by side', compareFrames + compareDrawn >= 2 || compareDrawn === 2, `${compareDrawn} boards drawn`);
await page.getByRole('button', { name: 'Compare', exact: true }).click();
// Going back to the font-size point is one new step; one Take back returns to where it was.
// First make the size differ from that point (60px), so going back is a real change.
// Select the heading again: earlier checks left another element selected.
await page.getByRole('tab', { name: 'Layers' }).click();
await page.getByRole('treeitem', { name: /^Bread that is ready/ }).first().click();
await page.getByRole('tab', { name: 'Properties' }).click();
await page.getByLabel('Size', { exact: true }).click();
await page.getByLabel('Size', { exact: true }).fill('60');
await page.getByLabel('Size', { exact: true }).press('Enter');
await page.waitForTimeout(2500);
const headingBefore = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id)?.style?.['font-size'];
await page.getByRole('tab', { name: 'History' }).click();
await page.getByRole('button', { name: 'Look at the design after Changed font size' }).last().click();
await page.getByRole('button', { name: 'Go back to this point' }).click();
await page.waitForTimeout(2500);
const headingBack = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id)?.style?.['font-size'];
// The step holds the typing and the arrow presses on the heading (one burst), so it ends at 63px; going back returns that end state.
check('history: going back puts the design at that point', headingBack === '63px' && headingBefore === '60px', `font size ${headingBefore} -> ${headingBack}`);
const lastStep = await steps.first().textContent();
check('history: going back is a new step in the list', /Went back to/.test(lastStep ?? ''), lastStep?.slice(0, 60));
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const headingUndone = findEl((await getDesign(page)).boards[0].root, (n) => n.id === heading.id)?.style?.['font-size'];
check('history: that step can be taken back', headingUndone === headingBefore, `${headingUndone}`);
await page.screenshot({ path: join(shots, 'history-1440-dark.png') });

// Picture and link: the groups appear for them, and changing the alt text or the address is one change each.
await page.getByRole('tab', { name: 'Layers' }).click();
// The picture is the last row; the list only draws the rows in view, so scroll it to the bottom first.
await page.getByRole('tree', { name: /^Layers of/ }).evaluate((el) => { el.scrollTop = el.scrollHeight; });
await page.waitForTimeout(400);
await page.getByRole('treeitem', { name: /^Loaf photo/ }).first().click();
await page.getByRole('tab', { name: 'Properties' }).click();
const pictureGroup = page.locator('section[aria-label="Picture"]');
check('picture: the Picture group shows for an image', (await pictureGroup.count()) === 1);
await page.locator('#prop-alt').fill('Sourdough loaf on a board');
await page.locator('#prop-alt').press('Enter');
await page.waitForTimeout(2000);
const pic = findEl((await getDesign(page)).boards[0].root, (n) => n.id === 'ld-pic');
check('picture: the alt text is saved on the image', pic?.attrs?.alt === 'Sourdough loaf on a board', pic?.attrs?.alt ?? 'none');
await page.getByRole('tab', { name: 'Layers' }).click();
await page.getByRole('tree', { name: /^Layers of/ }).evaluate((el) => { el.scrollTop = 0; });
await page.waitForTimeout(400);
await page.getByRole('treeitem', { name: /^Menu/ }).first().click();
await page.getByRole('tab', { name: 'Properties' }).click();
check('link: the Link group shows for a link, and not the Picture group', (await page.locator('section[aria-label="Link"]').count()) === 1 && (await page.locator('section[aria-label="Picture"]').count()) === 0);
await page.locator('#prop-link').fill('https://example.com/menu');
await page.locator('#prop-link').press('Enter');
await page.waitForTimeout(800);
check('link: an address outside the design is refused with the reason', (await page.locator('section[aria-label="Properties"] [role="alert"]').textContent())?.includes('inside the design') === true);
await page.locator('#prop-link').fill('#menu-page');
await page.locator('#prop-link').press('Enter');
await page.waitForTimeout(2000);
const menu = findEl((await getDesign(page)).boards[0].root, (n) => n.tag === 'a' && n.attrs?.href === '#menu-page');
const hrefs = []; const walkA = (n) => { if (n.tag === 'a') hrefs.push(n.name ?? '' + ':' + (n.attrs?.href ?? '')); (n.children ?? []).forEach((c) => { if ('tag' in c) walkA(c); }); }; walkA((await getDesign(page)).boards[0].root);
check('link: an address inside the design is saved on the link', menu?.attrs?.href === '#menu-page', `${menu?.attrs?.href ?? 'none'} | ${hrefs.join(' ; ').slice(0, 300)}`);

// Find across fonts: the font token is found and replaced on every board, then one Take back restores it.
await page.getByRole('tab', { name: 'Find' }).click();
await page.locator('#find-kind').selectOption('font');
await page.locator('#find-query').fill('Courier');
await page.locator('#find-replacement').fill('Georgia');
await page.waitForTimeout(800);
const fontStatus = await page.locator('section[aria-label="Find and replace"] [role="status"]').textContent();
check('find: a font is found by name', /^\d+ match/.test(fontStatus ?? ''), fontStatus);
await page.getByRole('button', { name: /^Replace in \d+ places?$/ }).click();
await page.waitForTimeout(2500);
const fontTokens = (await getDesign(page)).tokens.filter((t) => t.kind === 'font').map((t) => t.value);
check('find: the font token changes to the replacement', fontTokens.some((v) => v.includes('Georgia')), fontTokens.join(' | '));
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const fontTokensBack = (await getDesign(page)).tokens.filter((t) => t.kind === 'font').map((t) => t.value);
check('find: one Take back restores the font', fontTokensBack.some((v) => v.includes('Courier')), fontTokensBack.join(' | '));
await page.locator('#find-kind').selectOption('text');
await page.locator('#find-query').fill('');
await page.locator('#find-replacement').fill('');

// Comments: add, reply, resolve, reopen, and send to the chat as a draft (words to read first, not a change).
await page.getByRole('tab', { name: 'Layers' }).click();
await page.getByRole('treeitem', { name: /^Bread that is ready/ }).first().click();
await page.getByRole('tab', { name: 'Comments' }).click();
await page.getByLabel('New comment').fill('Check this line height on phones');
await page.getByRole('button', { name: 'Add comment', exact: true }).click();
await page.waitForTimeout(2000);
const commentItem = page.getByRole('list', { name: 'Comments on this board' }).getByRole('listitem').first();
check('comments: a comment on the selected element is added and listed', (await commentItem.textContent())?.includes('Check this line height on phones') === true);
check('comments: it names the element it is pinned to by its text', (await commentItem.textContent())?.includes('Bread that is ready') === true, (await commentItem.textContent())?.slice(0, 80));
await commentItem.getByRole('button', { name: 'Reply', exact: true }).click();
await page.getByLabel('Reply', { exact: true }).fill('Agreed, I will check it');
await page.getByRole('button', { name: 'Send reply', exact: true }).click();
await page.waitForTimeout(2000);
check('comments: a reply is added under the comment', (await page.getByRole('list', { name: 'Comments on this board' }).textContent())?.includes('Agreed, I will check it') === true);
await page.getByRole('list', { name: 'Comments on this board' }).getByRole('listitem').first().getByRole('button', { name: 'Resolve', exact: true }).click();
await page.waitForTimeout(2000);
check('comments: resolving hides the comment until it is shown', (await page.getByRole('list', { name: 'Comments on this board' }).textContent())?.includes('Check this line height') !== true);
await page.getByRole('button', { name: 'Show resolved', exact: true }).click();
await page.waitForTimeout(800);
const resolvedItem = page.getByRole('list', { name: 'Comments on this board' }).getByRole('listitem').first();
check('comments: a resolved comment shows as resolved', (await resolvedItem.textContent())?.includes('resolved') === true);
await resolvedItem.getByRole('button', { name: 'Reopen', exact: true }).click();
await page.waitForTimeout(2000);
await page.getByRole('list', { name: 'Comments on this board' }).getByRole('listitem').first().getByRole('button', { name: 'Send to chat', exact: true }).click();
await page.waitForTimeout(800);
await page.getByRole('tab', { name: 'Comments' }).click();
await page.waitForTimeout(800);
await page.screenshot({ path: join(shots, 'comments-1440-dark.png') });
await page.getByRole('tab', { name: 'Chat' }).click();
await page.waitForTimeout(800);
const chatDraft = await page.locator('#codesign-chat-input').inputValue();
check('comments: sending to the chat puts the words in the message box, quoted', chatDraft.includes('"Check this line height on phones"'), chatDraft.slice(0, 80));
await page.screenshot({ path: join(shots, 'comments-1440-dark-chat.png') });

// Find and replace: every match on every board, one History step, and one Take back puts it back.
await page.getByRole('tab', { name: 'Find' }).click();
await page.locator('#find-query').fill('Harbour');
await page.getByLabel('Replace with').fill('Harbor');
await page.waitForTimeout(1000);
const findStatus = await page.locator('section[aria-label="Find and replace"] [role="status"]').textContent();
check('find: the matches are listed with a count', /^\d+ match/.test(findStatus ?? ''), findStatus);
await page.screenshot({ path: join(shots, 'find-1440-dark.png') });
await page.getByRole('button', { name: /^Replace in \d+ places?$/ }).click();
await page.waitForTimeout(2500);
const harbour = JSON.stringify((await getDesign(page)).boards.map((b) => b.root));
check('find: the replacement reaches the board', !harbour.includes('Harbour') && harbour.includes('Harbor'));
await page.getByRole('tab', { name: 'History' }).click();
const topStep = await page.getByRole('list', { name: 'Steps' }).getByRole('listitem').first().textContent();
check('find: the replacement is one History step with a plain label', /Replaced “Harbour” with “Harbor” in \d+ places?/.test(topStep ?? ''), topStep?.slice(0, 80));
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const harbourBack = JSON.stringify((await getDesign(page)).boards.map((b) => b.root));
check('find: one Take back restores every match', harbourBack.includes('Harbour'));

// Tokens: changing a colour token changes the board on the canvas; one Take back puts it back.
await page.getByRole('tab', { name: 'Tokens' }).click();
const accentInput = page.getByLabel('Value of colour-accent');
await accentInput.waitFor({ timeout: 60000 });
const accentBefore = (await getDesign(page)).tokens.find((t) => t.name === 'colour-accent').value;
const d1 = await getDesign(page);
const usesAccent = [];
const scan = (n) => { if (!n || !n.tag) return; for (const [prop, v] of Object.entries(n.style ?? {})) if (/var\(--colour-accent\)/.test(v)) usesAccent.push({ id: n.id, prop }); (n.children ?? []).forEach(scan); };
d1.boards.forEach((b) => scan(b.root));
const sample = usesAccent.find((u) => u.prop === 'background-color' || u.prop === 'color');
await accentInput.fill('#ff0000');
await accentInput.press('Enter');
await page.waitForTimeout(2500);
const accentNow = (await getDesign(page)).tokens.find((t) => t.name === 'colour-accent').value;
check('tokens: changing a colour value saves the new value', accentNow === '#ff0000', accentNow);
if (sample) {
  const prop = sample.prop === 'background-color' ? 'backgroundColor' : 'color';
  const computed = await frame.locator(`[data-cid="${sample.id}"]`).evaluate((el, p) => getComputedStyle(el)[p], prop);
  check('tokens: the board shows the new colour where the token is used', computed === 'rgb(255, 0, 0)', computed);
} else check('tokens: the board shows the new colour where the token is used', false, 'no element uses the token');
await page.getByRole('button', { name: 'Take back' }).click();
await page.waitForTimeout(2500);
const accentBack = (await getDesign(page)).tokens.find((t) => t.name === 'colour-accent').value;
check('tokens: one Take back puts the colour back', accentBack === accentBefore, accentBack);
await page.screenshot({ path: join(shots, 'tokens-1440-dark.png') });

await page.getByRole('button', { name: 'Hide the panel' }).click().catch(() => {});
await context.close();

// Light theme, same panel.
const light = await open('light');
await light.page.goto(`${base}/codesign/${id}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await light.page.waitForSelector('[data-board]', { timeout: 300000 });
await light.page.frameLocator('iframe[title="Home"]').locator('h1').first().waitFor({ timeout: 120000 });
await light.page.waitForTimeout(1200);
const lbox = await light.page.frameLocator('iframe[title="Home"]').locator(`[data-cid="${heading.id}"]`).boundingBox();
await light.page.mouse.click(lbox.x + 8, lbox.y + lbox.height / 2);
await light.page.getByRole('button', { name: 'Show the panel' }).click();
await light.page.getByRole('tab', { name: 'Layers' }).click();
await light.page.getByRole('treeitem', { name: /^Bread that is ready/ }).first().click();
await light.page.waitForTimeout(600);
await light.page.getByRole('tab', { name: 'Properties' }).click();
await light.page.waitForSelector('section[aria-label="Properties"] h2', { timeout: 60000 });
await light.page.screenshot({ path: join(shots, 'properties-1440-light.png') });
await light.page.getByRole('tab', { name: 'Tokens' }).click();
await light.page.waitForTimeout(800);
await light.page.screenshot({ path: join(shots, 'tokens-1440-light.png') });
await light.page.getByRole('tab', { name: 'Layers' }).click();
await light.page.getByRole('tree', { name: /^Layers of/ }).waitFor({ timeout: 60000 });
await light.page.screenshot({ path: join(shots, 'layers-1440-light.png') });
await light.page.getByRole('tab', { name: 'History' }).click();
await light.page.getByRole('list', { name: 'Steps' }).waitFor({ timeout: 60000 });
await light.page.waitForTimeout(800);
await light.page.screenshot({ path: join(shots, 'history-1440-light.png') });
await light.page.getByRole('tab', { name: 'Comments' }).click();
await light.page.getByRole('list', { name: 'Comments on this board' }).waitFor({ timeout: 60000 });
await light.page.screenshot({ path: join(shots, 'comments-1440-light.png') });
await light.page.getByRole('tab', { name: 'Find' }).click();
await light.page.locator('#find-query').fill('Bakery');
await light.page.waitForTimeout(800);
await light.page.screenshot({ path: join(shots, 'find-1440-light.png') });
// A phone-width window: the tab row must not scroll sideways, and every tab keeps its name.
await light.page.setViewportSize({ width: 340, height: 760 });
await light.page.waitForTimeout(800);
const tabRow = await light.page.locator('[role="tablist"][aria-label="Panel"]').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
const unnamed = await light.page.locator('[role="tablist"][aria-label="Panel"] [role="tab"]').evaluateAll((els) => els.filter((e) => !(e.getAttribute('aria-label') || '').trim()).length);
check('narrow: the tabs do not scroll sideways at 340 px', tabRow.scroll <= tabRow.client + 1, JSON.stringify(tabRow));
check('narrow: every tab has a name for a screen reader', unnamed === 0, `${unnamed} unnamed`);
await light.page.screenshot({ path: join(shots, 'properties-340-light.png') });
await light.page.setViewportSize({ width: 1440, height: 900 });
await light.context.close();

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
