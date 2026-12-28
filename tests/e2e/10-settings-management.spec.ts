import { expect, test, type APIRequestContext } from '@playwright/test';
import { ADMIN, login } from './helpers';

/**
 * Uncovered user-facing settings journeys:
 *  - self profile name + UI language switch and persistence
 *  - password change (wrong current password rejected, valid change works, restored)
 *  - label CRUD with visibility/color and confirmation delete
 *  - shop rename + confirmation delete
 *  - preferences + notification switches and lead time persistence
 *  - admin member management: role, deactivate/reactivate, delete
 */
test.describe.configure({ mode: 'serial' });

const NEW_FIRST_NAME = 'Alexandra';
const TEMP_PASSWORD = 'Profile-Passw0rd!';
const NEW_LABEL = `E2E managed label ${Date.now()}`;
const RENAMED_LABEL = `${NEW_LABEL} (renamed)`;
const NEW_SHOP = `E2E managed shop ${Date.now()}`;
const RENAMED_SHOP = `${NEW_SHOP} (renamed)`;

async function openProfile(page: import('@playwright/test').Page) {
  await login(page);
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.locator('a[href="/settings/profile"]').filter({ hasText: 'Your Profile' }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible();
}

test('profile: rename and switch UI language, persisted across reload', async ({ page }) => {
  await openProfile(page);
  const firstName = page.getByLabel('First name', { exact: false });
  await expect(firstName).toHaveValue(ADMIN.firstName);

  try {
    await firstName.fill(NEW_FIRST_NAME);
    await page.getByLabel('Language').selectOption('nl');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Opgeslagen')).toBeVisible();
    // Dutch UI takes effect immediately, including the profile hero title.
    await expect(page.getByRole('heading', { name: new RegExp(NEW_FIRST_NAME) })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Opslaan', exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByRole('heading', { name: new RegExp(NEW_FIRST_NAME) })).toBeVisible();
    // After reload the whole UI is Dutch ("Voornaam" / "Taal") — select by structure.
    const reloadedForm = page.locator('main main').first();
    await expect(reloadedForm.locator('input[type="text"]').first()).toHaveValue(NEW_FIRST_NAME);
    await expect(reloadedForm.locator('select').first()).toHaveValue('nl');
  } finally {
    // Restore with locale-independent selectors: the UI is in Dutch right now,
    // and restoring English must succeed even if an assertion above failed.
    // ProfileView renders bare <label> rows inside a nested <main> (no <section>),
    // so select by structure, not by tag.
    const profileForm = page.locator('main main').first();
    await profileForm.locator('input[type="text"]').first().fill(ADMIN.firstName);
    await profileForm.locator('select').first().selectOption('en');
    await page.getByRole('button', { name: /^(Opslaan|Save)$/ }).click();
    await expect(page.getByText(/^(Opgeslagen|Saved)$/)).toBeVisible();
    await expect(page.getByRole('heading', { name: `${ADMIN.firstName} ${ADMIN.lastName}` })).toBeVisible();
  }
});

test('profile: wrong current password is rejected, valid change works and is restored', async ({ page }) => {
  await openProfile(page);
  const currentPassword = page.getByLabel('Current Password', { exact: true });
  const newPassword = page.getByLabel('New Password', { exact: true });
  const confirmPassword = page.getByLabel('Confirm Password', { exact: true });
  const changeButton = page.getByRole('button', { name: /Change Password/i });

  // Wrong current password must fail closed (server-side oldPassword check).
  await currentPassword.fill('not-the-current-password');
  await newPassword.fill(TEMP_PASSWORD);
  await confirmPassword.fill(TEMP_PASSWORD);
  await changeButton.click();
  await expect(page.getByText('Current password is incorrect')).toBeVisible();

  // Correct current password changes it (and re-authenticates the session).
  await currentPassword.fill(ADMIN.password);
  await changeButton.click();
  await expect(page.getByText('Password updated successfully')).toBeVisible();
  await expect(currentPassword).toHaveValue('');

  // The new password must actually work for a fresh login.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.getByRole('button', { name: /Log out/i }).click();
  await expect(page.locator('#login-email')).toBeVisible();
  await login(page, ADMIN.email, TEMP_PASSWORD);
  await expect(page.getByRole('navigation', { name: 'Primary' })).toBeVisible();

  // Restore the shared admin password for the remaining specs.
  await page.getByRole('link', { name: 'Settings' }).click();
  await page.locator('a[href="/settings/profile"]').filter({ hasText: 'Your Profile' }).click();
  await page.getByLabel('Current Password', { exact: true }).fill(TEMP_PASSWORD);
  await page.getByLabel('New Password', { exact: true }).fill(ADMIN.password);
  await page.getByLabel('Confirm Password', { exact: true }).fill(ADMIN.password);
  await page.getByRole('button', { name: /Change Password/i }).click();
  await expect(page.getByText('Password updated successfully')).toBeVisible();
});

test('labels: create with visibility and color, edit, and delete with confirmation', async ({ page }) => {
  await login(page);
  await page.goto('/settings/labels');
  await expect(page.getByPlaceholder('Search labels...')).toBeVisible();

  // Create a private label with a chosen color.
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const newLabelCard = page.getByRole('article').filter({ hasText: 'New label' });
  await expect(newLabelCard).toBeVisible();
  await newLabelCard.getByPlaceholder('Label Name').fill(NEW_LABEL);
  await newLabelCard.getByRole('button', { name: '#ef4444', exact: true }).click();
  await newLabelCard.getByRole('button', { name: 'Private', exact: true }).click();
  await newLabelCard.getByRole('button', { name: 'Save', exact: true }).click();

  const row = page.getByRole('article').filter({ hasText: NEW_LABEL });
  await expect(row).toContainText('Private');
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: NEW_LABEL })).toContainText('Private');

  // Rename and change visibility to Family.
  const persisted = page.getByRole('article').filter({ hasText: NEW_LABEL });
  await persisted.getByRole('button', { name: `Edit label: ${NEW_LABEL}` }).click();
  await persisted.getByPlaceholder('Label Name').fill(RENAMED_LABEL);
  await persisted.getByRole('button', { name: 'Family', exact: true }).click();
  await persisted.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_LABEL })).toContainText('Family');
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_LABEL })).toContainText('Family');

  // Delete through confirmation dialog.
  const renamed = page.getByRole('article').filter({ hasText: RENAMED_LABEL });
  await renamed.getByRole('button', { name: `Edit label: ${RENAMED_LABEL}` }).click();
  await renamed.getByRole('button', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_LABEL })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_LABEL })).toHaveCount(0);
});

test('shops: create, rename with color, and delete through confirmation', async ({ page }) => {
  await login(page);
  await page.goto('/settings/shops');
  await expect(page.getByPlaceholder('Search shops...')).toBeVisible();

  // Header input pre-fills the add-shop dialog; Enter saves.
  await page.locator('.safe-top input[type="text"]').first().fill(NEW_SHOP);
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('textbox')).toHaveValue(NEW_SHOP);
  await dialog.getByRole('textbox').press('Enter');
  const row = page.getByRole('article').filter({ hasText: NEW_SHOP });
  await expect(row).toBeVisible();

  // Rename via the pencil button and pick a new color.
  await row.getByRole('button', { name: `Edit ${NEW_SHOP}` }).click();
  const editDialog = page.getByRole('dialog');
  await editDialog.getByRole('textbox').fill(RENAMED_SHOP);
  await editDialog.getByRole('button', { name: '#22c55e', exact: true }).click();
  await editDialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_SHOP })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_SHOP })).toBeVisible();

  // Delete with confirmation.
  await page.getByRole('article').filter({ hasText: RENAMED_SHOP })
    .getByRole('button', { name: `Edit ${RENAMED_SHOP}` }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_SHOP })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: RENAMED_SHOP })).toHaveCount(0);
});

test('preferences and notifications: setting changes persist across reload', async ({ page }) => {
  await login(page);
  await page.goto('/settings/preferences');
  const firstDay = page.getByLabel('First day of week');
  await expect(firstDay).toBeVisible();
  await firstDay.selectOption('0'); // Sunday
  await expect(firstDay).toHaveValue('0');

  // Preferences has no link to Notifications; navigate via the settings home.
  await page.getByRole('link', { name: 'Settings', exact: true }).first().click();
  // The header bell and the settings home card share the name 'Notifications'.
  await page.locator('a[href="/settings/notifications"]').filter({ hasText: 'Notifications' }).first().click();
  const reminders = page.getByLabel('Task reminders');
  const leadTime = page.getByLabel('Reminder lead time');
  await expect(reminders).toBeChecked();
  await reminders.uncheck();
  await expect(page.getByText('Notification preferences saved')).toBeVisible();
  await leadTime.selectOption('30');
  await expect(page.getByText('Notification preferences saved')).toBeVisible();
  await expect(leadTime).toHaveValue('30');
  await expect(reminders).not.toBeChecked();

  await page.reload();
  await expect(reminders).not.toBeChecked();
  await expect(leadTime).toHaveValue('30');

  // Restore defaults so header reminder badges and calendar week start stay consistent.
  await reminders.check();
  await expect(page.getByText('Notification preferences saved')).toBeVisible();
  await leadTime.selectOption('15');
  await expect(page.getByText('Notification preferences saved')).toBeVisible();
  await page.goto('/settings/preferences');
  await expect(page.getByLabel('First day of week')).toHaveValue('0');
  await page.getByLabel('First day of week').selectOption('1');
  await expect(page.getByLabel('First day of week')).toHaveValue('1');
});

async function createMember(request: APIRequestContext, email: string, name: string) {
  const auth = await request.post('/api/collections/users/auth-with-password', {
    data: { identity: ADMIN.email, password: ADMIN.password },
  });
  expect(auth.ok()).toBeTruthy();
  const { token } = await auth.json();
  const headers = { Authorization: `Bearer ${token}` };
  const invite = await request.post('/api/invites/create', { headers, data: { type: 'human' } });
  expect(invite.ok()).toBeTruthy();
  const { code } = await invite.json();
  const register = await request.post('/api/register', {
    data: { email, password: 'Member-Passw0rd!', passwordConfirm: 'Member-Passw0rd!', name, invite_code: code },
  });
  expect(register.status(), await register.text()).toBe(201);
}

test('members: admin promotes, deactivates, reactivates and deletes a member', async ({ page, request }) => {
  const email = `e2e-manage-${Date.now()}@example.com`;
  const fullName = 'Nora Managed';
  await createMember(request, email, fullName);

  await login(page);
  await page.goto('/settings/members');
  await expect(page.getByPlaceholder('Search members...')).toBeVisible();
  const memberCard = page.getByRole('article').filter({ hasText: fullName });
  await expect(memberCard).toContainText('Member');
  await expect(memberCard).toContainText('Active');

  await memberCard.getByRole('button', { name: `Manage ${fullName}` }).click();
  // Promote to admin.
  await memberCard.getByRole('button', { name: 'Make admin' }).click();
  await expect(page.getByText('Admin updated')).toBeVisible();
  await expect(page.getByRole('article').filter({ hasText: fullName })).toContainText('Admin');

  // Deactivate, then reactivate.
  const card = page.getByRole('article').filter({ hasText: fullName });
  await card.getByRole('button', { name: 'Deactivate' }).click();
  await expect(page.getByRole('article').filter({ hasText: fullName })).toContainText('Disabled');
  await page.getByRole('article').filter({ hasText: fullName })
    .getByRole('button', { name: 'Activate' }).click();
  await expect(page.getByRole('article').filter({ hasText: fullName })).toContainText('Active');

  // Delete with confirmation.
  await page.getByRole('article').filter({ hasText: fullName })
    .getByRole('button', { name: 'Delete Member' }).click();
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.getByRole('article').filter({ hasText: fullName })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('article').filter({ hasText: fullName })).toHaveCount(0);
});
