import { expect, test, type Locator, type Page } from '@playwright/test';
import { ADMIN, expectNoHorizontalOverflow, login } from './helpers';

/**
 * Uncovered user-facing journeys on tasks, groceries and calendar:
 *  - task card editors: due date/time, recurrence, priority, focus, flag + comment validation
 *  - sub-task creation, completion and confirmed deletion from the parent card
 *  - groceries: shop assignment, shop chip filter, category sort, restock completed items
 *  - calendar: creating a timed event from an hour slot, all views, search/filter
 *  - calendar ICS export + .ics file import with preview and visible calendar result
 */
test.describe.configure({ mode: 'serial' });

const STAMP = Date.now();
const TASK_TITLE = `E2E rich task ${STAMP}`;
const SUBTASK_TITLE = `E2E sub-task ${STAMP}`;
const GROCERY_SHOP = `E2E shop for groceries ${STAMP}`;
const GROCERY_A = `E2E apples ${STAMP}`;
const GROCERY_B = `E2E Zebrabar cereal ${STAMP}`;
const TIMED_EVENT = `E2E timed standup ${STAMP}`;
const ICS_EVENT = `E2E imported appointment ${STAMP}`;

function localDate(offsetDays: number) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function shortDate(offsetDays: number) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(d);
}

async function quickAdd(page: Page, text: string) {
  await page.locator('.safe-top input[type="text"]').first().fill(text);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
}

async function pinnedCard(page: Page, title: string): Promise<Locator> {
  const card = page.locator('[data-component="CompactTaskCard"]').filter({ hasText: title }).first();
  await expect(card).toBeVisible();
  const testId = await card.getAttribute('data-testid');
  return page.getByTestId(testId!);
}

test('task editor: schedule, repeat, priority, focus and flag persist after reload', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Tasks' }).click();
  await expect(page.getByPlaceholder('Search tasks…')).toBeVisible();
  await quickAdd(page, TASK_TITLE);
  const task = await pinnedCard(page, TASK_TITLE);

  await task.getByRole('button', { name: 'Open Editor' }).click();
  // Due date + time + weekly recurrence.
  await task.getByRole('button', { name: 'Edit schedule' }).click();
  await task.getByLabel('Due date').fill(localDate(1));
  await task.getByLabel('Due time').fill('14:30');
  await task.getByLabel('Repeat interval').selectOption('week');
  await expect(task.getByLabel('Due date')).toHaveValue(localDate(1));
  await expect(task.getByLabel('Repeat interval')).toHaveValue('week');

  // Priority and flag + comment (flag requires a comment).
  await task.getByRole('button', { name: 'Edit priority' }).click();
  await task.getByRole('button', { name: 'High', exact: true }).click();

  await task.getByRole('button', { name: 'Toggle flag' }).click();
  await task.getByRole('button', { name: 'Add comment & flag' }).click();
  await expect(task.getByText('Add a comment before flagging this task.')).toBeVisible();
  await task.getByRole('textbox', { name: 'Comment' }).fill('Waiting on the plumber');
  await task.getByRole('button', { name: 'Add comment & flag' }).click();
  await expect(task.getByRole('textbox', { name: 'Comment' })).toHaveCount(0);
  // Saving a flag comment may already collapse the editor; only close it when it is still open.
  const closeEditor = task.getByRole('button', { name: 'Close Editor' });
  if (await closeEditor.count() && await closeEditor.first().isVisible()) await closeEditor.first().click();
  // Focus moves the task into the Focus section; assert it appears there.
  await task.getByRole('button', { name: 'Open Editor' }).click();
  await task.getByRole('button', { name: 'Toggle focus' }).click();
  await expect(page.getByRole('heading', { name: /Focus \(/ })).toBeVisible();

  // Visible chips reflect the saved attributes.
  await expect(task.getByRole('button', { name: 'Priority: High' })).toBeVisible();
  // The comment chip and the action-bar button share the accessible name 'Comment'.
  await expect(task.getByRole('button', { name: 'Comment', exact: true }).first()).toBeVisible();
  await expect(task.getByRole('button', { name: /Weekly|Every week/i }).first()).toBeVisible();
  await expect(task.getByText(shortDate(1)).first()).toBeVisible();

  await page.reload();
  const reloaded = await pinnedCard(page, TASK_TITLE);
  await expect(reloaded.getByRole('button', { name: 'Priority: High' })).toBeVisible();
  await expect(reloaded.getByRole('button', { name: 'Comment', exact: true }).first()).toBeVisible();
  await expect(reloaded.getByRole('button', { name: /Weekly|Every week/i }).first()).toBeVisible();
  await expect(reloaded.getByText(shortDate(1)).first()).toBeVisible();
  await expectNoHorizontalOverflow(page, 'tasks with rich attributes');
});

test('subtasks: create, complete and delete a sub-task from the parent card', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Tasks' }).click();
  await expect(page.getByPlaceholder('Search tasks…')).toBeVisible();
  const task = await pinnedCard(page, TASK_TITLE);
  await task.getByRole('button', { name: 'Open Editor' }).click();
  await task.getByRole('button', { name: 'View sub-tasks' }).click();
  await expect(task.getByText(/Sub-tasks \(0\)/)).toBeVisible();

  await task.getByRole('textbox', { name: 'New sub-task title' }).fill(SUBTASK_TITLE);
  await task.getByRole('textbox', { name: 'New sub-task title' }).press('Enter');
  await expect(task.getByText(SUBTASK_TITLE)).toBeVisible();
  await expect(task.getByText('0/1')).toBeVisible();
  // Saving a flag comment may already collapse the editor; only close it when it is still open.
  const closeEditor = task.getByRole('button', { name: 'Close Editor' });
  if (await closeEditor.count() && await closeEditor.first().isVisible()) await closeEditor.first().click();

  await page.reload();
  const parent = await pinnedCard(page, TASK_TITLE);
  await expect(parent.getByText('0/1')).toBeVisible();
  await parent.getByRole('button', { name: 'Open Editor' }).click();
  await parent.getByRole('button', { name: 'View sub-tasks' }).click();
  await expect(parent.getByText(SUBTASK_TITLE)).toBeVisible();
  await parent.getByRole('button', { name: 'Mark sub-task as done' }).click();
  await expect(parent.getByText('1/1')).toBeVisible();

  // Delete the sub-task through its confirmation dialog.
  await parent.getByRole('button', { name: 'Edit subtasks' }).click();
  await parent.getByRole('button', { name: 'Delete subtask' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText(SUBTASK_TITLE);
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(parent.getByText(SUBTASK_TITLE)).toHaveCount(0);
  await expect(parent.getByText(/Sub-tasks \(0\)/)).toBeVisible();
});

test('groceries: shop assignment, shop chip filter, category sort and restock', async ({ page }) => {
  await login(page);
  // Create a dedicated shop via the Shops screen.
  await page.goto('/settings/shops');
  await expect(page.getByPlaceholder('Search shops...')).toBeVisible();
  await quickAdd(page, GROCERY_SHOP);
  await page.getByRole('dialog').getByRole('textbox').press('Enter');
  await expect(page.getByRole('article').filter({ hasText: GROCERY_SHOP })).toBeVisible();

  await page.getByRole('link', { name: 'Groceries' }).click();
  await expect(page.getByPlaceholder('Search items…')).toBeVisible();
  await quickAdd(page, GROCERY_A);
  await quickAdd(page, GROCERY_B);
  const itemA = page.locator('.app-card').filter({ hasText: GROCERY_A }).first();
  const itemB = page.locator('.app-card').filter({ hasText: GROCERY_B }).first();
  await expect(itemA).toBeVisible();
  await expect(itemB).toBeVisible();

  // Assign GROCERY_A to the new shop via its shop editor.
  await itemA.getByRole('button', { name: 'Open Editor' }).click();
  await itemA.getByRole('button', { name: 'Select shop' }).click();
  await itemA.getByRole('button', { name: GROCERY_SHOP, exact: true }).click();
  // Close the editor first: a chip click with the editor open clears the shop instead of filtering.
  await itemA.getByRole('button', { name: 'Close Editor' }).first().click();
  const shopChip = itemA.getByRole('button', { name: GROCERY_SHOP, exact: true }).first();
  await expect(shopChip).toBeVisible();

  // Clicking the shop chip filters the list to that shop only.
  await shopChip.click();
  await expect(page.getByTestId('active-filter-chips')).toContainText(GROCERY_SHOP);
  await expect(itemA).toBeVisible();
  await expect(itemB).toHaveCount(0);
  await page.getByTestId('active-filter-chips').getByRole('button', { name: 'Remove' }).click();
  await expect(itemB).toBeVisible();

  // Sort by category shows section headers.
  await page.getByRole('combobox', { name: 'Sort' }).selectOption('category');
  await expect(page.getByText(/Fruit|Produce|Food/i).first()).toBeVisible();

  // Check off the shop item, then restock all completed groceries.
  await itemA.getByRole('button', { name: 'Mark as Done' }).click();
  await expect(itemA).toHaveCount(0);
  const completed = page.getByRole('button', { name: 'Completed (1)' });
  await expect(completed).toBeVisible();
  await page.getByRole('button', { name: 'Restock' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Restock all completed groceries?');
  await dialog.getByRole('button', { name: 'Restock', exact: true }).click();
  await expect(page.getByText('Groceries restocked')).toBeVisible();
  await expect(page.locator('.app-card').filter({ hasText: GROCERY_A })).toBeVisible();
});

test('calendar: create timed event from an hour slot, switch views and filter by search', async ({ page }) => {
  await login(page);
  await page.getByRole('link', { name: 'Calendar' }).click();
  await expect(page.getByTestId('calendar-period-title')).toBeVisible();
  await page.getByRole('combobox', { name: 'Calendar view' }).selectOption('day');
  await expect(page.getByTestId('calendar-day-time-grid')).toBeVisible();

  // Inline creation from a concrete hour slot creates a timed event.
  await page.getByTestId('calendar-slot-09').first().click();
  const inline = page.getByPlaceholder('New event…');
  await expect(inline).toBeVisible();
  await inline.fill(TIMED_EVENT);
  await inline.press('Enter');
  await expect(page.getByText(TIMED_EVENT).first()).toBeVisible();

  // Switching to week / month keeps the newly created event visible.
  await page.getByRole('combobox', { name: 'Calendar view' }).selectOption('week');
  await expect(page.getByTestId('calendar-week-time-grid')).toBeVisible();
  await expect(page.getByText(TIMED_EVENT).first()).toBeVisible();
  await page.getByRole('combobox', { name: 'Calendar view' }).selectOption('month');
  await expect(page.getByTestId('calendar-month-grid')).toBeVisible();
  await expect(page.getByText(TIMED_EVENT).first()).toBeVisible();

  // Calendar search narrows visible items.
  await page.getByPlaceholder('Search calendar…').fill(TIMED_EVENT);
  await expect(page.getByText(TIMED_EVENT).first()).toBeVisible();
  await expect(page.getByText('E2E calendar entry')).toHaveCount(0);
  await page.getByPlaceholder('Search calendar…').fill('');
  await expect(page.getByText('E2E calendar entry')).toBeVisible();
  await expectNoHorizontalOverflow(page, 'calendar month with timed event');
});

test('calendar ICS: export downloads a calendar and importing an .ics creates a visible event', async ({ page }) => {
  await login(page);
  await page.goto('/settings/preferences');
  await expect(page.getByRole('button', { name: 'Export as .ics' })).toBeVisible();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export as .ics' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^todoless-export-.*\.ics$/);
  const exportPath = await download.path();
  expect(exportPath).toBeTruthy();
  const exported = await (await import('node:fs/promises')).readFile(exportPath!, 'utf8');
  expect(exported).toMatch(/^BEGIN:VCALENDAR/);
  expect(exported).toContain('BEGIN:VEVENT');

  // Import a fresh .ics with one event not yet in the calendar.
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 2);
  const stamp = `${tomorrow.getFullYear()}${String(tomorrow.getMonth() + 1).padStart(2, '0')}${String(tomorrow.getDate()).padStart(2, '0')}`;
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//TodoLess E2E//EN',
    'BEGIN:VEVENT',
    `UID:e2e-import-${STAMP}@todoless.test`,
    `DTSTAMP:${stamp}T090000Z`,
    `DTSTART:${stamp}T100000Z`,
    `DTEND:${stamp}T110000Z`,
    `SUMMARY:${ICS_EVENT}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  await page.getByRole('button', { name: 'Import Calendar (.ics)' }).click();
  // ImportDialog renders a plain overlay div (no role="dialog" yet; tracked on the follow-up card).
  const dialog = page.locator('div.fixed.inset-0.z-50').first();
  await expect(dialog).toContainText('Import Calendar (.ics)');
  await dialog.locator('#ics-file-input').setInputFiles({
    name: 'e2e-import.ics',
    mimeType: 'text/calendar',
    buffer: Buffer.from(ics, 'utf8'),
  });
  await expect(dialog).toContainText('1 events found');
  await expect(dialog.getByRole('table')).toContainText(ICS_EVENT);
  await dialog.getByRole('button', { name: 'Import 1 events' }).click();
  await expect(dialog).toContainText('Import complete');
  await expect(dialog).toContainText('1 created · 0 updated');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();

  // The imported event can be found in the calendar search.
  await page.getByRole('link', { name: 'Calendar' }).click();
  await expect(page.getByPlaceholder('Search calendar…')).toBeVisible();
  await page.getByPlaceholder('Search calendar…').fill(ICS_EVENT);
  await expect(page.getByText(ICS_EVENT).first()).toBeVisible();
  expect(await page.request.get('/api/setup-status')).toBeOK();
});
