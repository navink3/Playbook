/**
 * Confirming an email address after signing up on screen (EMAIL_VERIFICATION required, the
 * default): the form says to check the email, the link is read from Mailpit (shared, so found by
 * recipient), and the person enters the password they chose and presses "Confirm my email address"
 * on the page it opens, which signs them in and takes them on.
 */
import { expect as baseExpect, type Page } from '@playwright/test';

const expect = baseExpect.configure({ timeout: 60_000 });
const MAILPIT = 'http://localhost:8025';

/** The newest confirmation link emailed to an address, as a path inside Playbook. */
export async function confirmationPath(page: Page, to: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const search = await page.request.get(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}" subject:"Confirm your email address"`)}`,
        );
        const { messages } = (await search.json()) as { messages: { ID: string }[] };
        if (!messages[0]) return undefined;
        const message = await page.request.get(`${MAILPIT}/api/v1/message/${messages[0].ID}`);
        const { Text } = (await message.json()) as { Text: string };
        link = /https?:\/\/\S+\/verify-email\?\S+/.exec(Text)?.[0];
        return link;
      },
      { timeout: 30_000 },
    )
    .toBeTruthy();
  const url = new URL(link!);
  return `${url.pathname}${url.search}`;
}

/**
 * After "Create account": the form says to check the email; the link from it, with the password
 * chosen, confirms the address. The caller then checks where the person landed.
 */
export async function confirmSignUp(page: Page, email: string, password: string): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeVisible();
  await page.goto(await confirmationPath(page, email));
  await expect(
    page.getByRole('heading', { level: 1, name: 'Confirm your email address' }),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(page).not.toHaveURL(/\/verify-email/);
}
