import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { STARTER_CATALOG, findStarter } from '../src/core/index.ts';

const distDir = resolve(import.meta.dirname, '../dist');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

let server;
let baseUrl;

test.beforeAll(async () => {
  server = createServer(async (req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    try {
      const file = await readFile(join(distDir, rel));
      res.writeHead(200, { 'Content-Type': MIME[extname(rel)] || 'application/octet-stream' });
      res.end(file);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.afterAll(async () => {
  await new Promise((r) => server?.close(r));
});

const STARTER_INDEX_URL =
  'https://raw.githubusercontent.com/agent-sciences/systems/main/index.json';

// The starter repository as it is once published: every built-in starter, at this build's
// revision. The app reads this list before it offers a starter's 3-line prompt. A test that
// registers its own route for raw.githubusercontent.com answers for this address instead.
test.beforeEach(async ({ page }) => {
  await page.route(STARTER_INDEX_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(STARTER_CATALOG),
    }),
  );
});

const undoButton = (page) => page.locator('.bar-history').getByRole('button', { name: 'Undo' });

/**
 * Adds a step from the palette: a click picks the step type up, and a click on a slot in the
 * flow places it. `slot` is 'end' (the default), 'start', or the zero-based position of a slot
 * between two steps. A workflow with no steps has one place a step can go, so there the first
 * click places it.
 */
async function placeFromPalette(page, name, slot = 'end') {
  const blank = (await page.locator('.flow-card').count()) === 0;
  await page
    .getByRole('navigation', { name: 'Add a step' })
    .getByRole('button', { name, exact: true })
    .click();
  if (blank) return;
  const target =
    slot === 'end'
      ? page.locator('.flow-drop-end')
      : slot === 'start'
        ? page.locator('.flow-drop-start')
        : page.locator('.flow-insert').nth(slot);
  await target.click();
}

const heading = (page, name) => page.getByRole('heading', { name, level: 1 });

/** Verifies a split step card's left Pattern pane (pattern name, actors, config, role; no step #). */
async function expectCardPattern(card, patternName, opts = {}) {
  await expect(card.locator('.flow-pattern-name')).toHaveText(patternName);
  if (opts.actors !== undefined) {
    await expect(card.locator('.flow-agent-badge')).toHaveText(opts.actors);
  }
  if (opts.config !== undefined) {
    await expect(card.locator('.flow-pattern-config')).toContainText(opts.config);
  }
  if (opts.role !== undefined) {
    await expect(card).toHaveAttribute('data-role', opts.role);
  }
}

/** Opens the menu behind the workflow title. */
async function openMenu(page) {
  const menu = page.getByRole('dialog', { name: 'Workflows' });
  if ((await menu.count()) === 0) await page.locator('.title-switch').click();
  await expect(menu).toBeVisible();
  return menu;
}

async function chooseFromMenu(page, name) {
  const menu = await openMenu(page);
  await menu.getByRole('button', { name, exact: true }).click();
  await expect(menu).toHaveCount(0);
}

/** Renames the workflow in place, in the top bar. */
async function renameWorkflow(page, name) {
  const input = page.getByLabel('Workflow name');
  if ((await input.count()) === 0) {
    await page.getByRole('button', { name: 'Rename workflow' }).click();
  }
  await input.fill(name);
  await input.press('Enter');
  await expect(input).toHaveCount(0);
}

/** Opens the right panel on the workflow's own details. */
async function openDetails(page) {
  await chooseFromMenu(page, 'Workflow details');
  const panel = page.getByRole('complementary', { name: 'Workflow details' });
  await expect(panel).toBeVisible();
  return panel;
}

async function openRun(page) {
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: /^Run “/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The platform choice in the top bar: a select labelled "Run on". */
function barPlatform(page) {
  return page.locator('.studio-header').getByLabel('Run on');
}

async function openChecks(page) {
  const panel = page.getByRole('dialog', { name: 'Platform checks' });
  if ((await panel.count()) === 0) await page.locator('.checks-chip').click();
  await expect(panel).toBeVisible();
  return panel;
}

/** Opens the inspector's "Advanced" fold (workflow details or step settings) if it is closed. */
async function openAdvanced(page) {
  const fold = page.locator('.inspector details.advanced-fold');
  if (!(await fold.evaluate((el) => el.open))) await fold.locator('summary').click();
}

async function openPromptPreview(page) {
  const preview = page.locator('.run-preview');
  if ((await preview.getAttribute('open')) === null) await preview.locator('summary').click();
  return page.getByLabel('Compiled prompt');
}

const clipboard = (page) => page.evaluate(() => navigator.clipboard.readText());

test('one screen: the editor at rest, with Run as a dialog that copies the prompt and says what to do next', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(baseUrl);
  await expect(heading(page, 'Write a story')).toBeVisible();

  // The editor is the landing page: the flow reads cleanly at rest without inline "+" clutter
  await expect(page.locator('.flow-card')).toHaveCount(4);
  await expect(page.locator('.flow-insert').first()).toBeHidden();
  await expect(page.getByRole('button', { name: '+ Add step' })).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'Add a step' })).toBeVisible();
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit workflow' })).toHaveCount(0);
  await expect(page.locator('.checks-chip')).toHaveText('Ready');

  // Run asks for the inputs and the platform. The dialog takes focus, on the first input
  const runButton = page.getByRole('button', { name: 'Run', exact: true });
  const run = await openRun(page);
  await expect(run.getByRole('heading', { name: 'Run “Write a story”' })).toBeVisible();
  const topic = run.getByLabel('Topic');
  await expect(topic).toHaveValue('A bear');
  await expect(topic).toBeFocused();
  await expect(run.getByLabel('Where will you run this?')).toHaveValue('chatgpt-paid');
  await expect(run).not.toContainText('Loaded from');

  // A starter that is on GitHub unmodified, with a short input, on a chat platform: the
  // 3-line prompt is what gets copied (defaulting to the raw README URL), and the dialog says so
  await topic.fill('A walrus');
  await expect(run.locator('.run-what')).toContainText('Copies a 3-line prompt');
  const prompt = await openPromptPreview(page);
  await expect(prompt).toHaveText(
    [
      'Please run the agent system defined at the URL below, using the inputs provided.',
      'URL: https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
      'Topic: A walrus',
    ].join('\n'),
  );
  // Download .md stays available and the full prompt can be inspected without touching the clipboard
  await expect(run.getByRole('button', { name: 'Download .md' })).toBeVisible();
  await run.getByRole('button', { name: /Switch to full prompt/ }).click();
  await expect(prompt).toContainText('## Step 1 · Generate premises');
  expect(await clipboard(page)).toBe('');
  await run.getByRole('button', { name: 'Switch to 3-line prompt' }).click();
  await expect(prompt).toContainText(
    'URL: https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
  );

  // What to do in ChatGPT before sending is one line above the copy button, where it is read
  // before the prompt leaves the page
  const setup = run.locator('.run-setup');
  await expect(setup).toHaveText('In ChatGPT, Work mode gives best results');
  const setupBox = await setup.boundingBox();
  const copyBox = await run.getByRole('button', { name: 'Copy prompt' }).boundingBox();
  expect(setupBox.y + setupBox.height).toBeLessThanOrEqual(copyBox.y);

  // Copying lists what to do next, with the platform's setup step as a step of its own
  await run.getByRole('button', { name: 'Copy prompt' }).click();
  const next = run.locator('.next-step');
  await expect(next).toContainText('Copied.');
  await expect(next.locator('li')).toHaveCount(3);
  await expect(next.getByRole('link', { name: /Open ChatGPT/ })).toHaveAttribute(
    'href',
    'https://chatgpt.com/',
  );
  await expect(next.locator('li').nth(1)).toHaveText('Switch from Chat to Work mode.');
  await expect(next.locator('li').nth(2)).toHaveText('Paste the prompt and send it.');
  expect(await clipboard(page)).toBe(await prompt.innerText());

  // The full prompt is one click away: it is copied at once and becomes the choice
  await run.getByRole('button', { name: 'Copy the full prompt instead' }).click();
  expect(await clipboard(page)).toContain('- **Topic**: A walrus');
  await expect(prompt).toContainText('## Step 1 · Generate premises');
  await expect(run.getByRole('button', { name: 'Copy the 3-line prompt instead' })).toBeVisible();
  await expect(run.getByRole('button', { name: 'Download .md' })).toBeVisible();

  // The Advanced fold switches the 3-line prompt to the GitHub page URL if desired
  await run.getByRole('button', { name: 'Copy the 3-line prompt instead' }).click();
  await run.locator('.run-advanced summary').click();
  await run.getByLabel('The 3-line prompt links to').selectOption('tree');
  await expect(prompt).toContainText(
    'URL: https://github.com/agent-sciences/systems/tree/main/write-a-story',
  );

  // Even after explicitly choosing 3-line, pasting a long input or switching to a coding
  // platform resets back to the full prompt so nothing is silently dropped
  await topic.fill('A'.repeat(120));
  await expect(run.locator('.run-what')).toContainText('a long input does not fit');
  await expect(prompt).toContainText('A'.repeat(120));
  await topic.fill('A walrus');
  await run.getByRole('button', { name: /Switch to full prompt/ }).click();
  await run.getByRole('button', { name: 'Switch to 3-line prompt' }).click();
  await run.getByLabel('Where will you run this?').selectOption('claude-code');
  await expect(run.locator('.run-what')).toContainText('instructions for Claude Code');
  await expect(prompt).toContainText('/tmp/agent-system-write-a-story-');
  await run.getByLabel('Where will you run this?').selectOption('chatgpt-paid');

  // Escape closes the dialog and focus goes back to the Run button
  await page.keyboard.press('Escape');
  await expect(run).toHaveCount(0);
  await expect(runButton).toBeFocused();

  // A long or multi-line input defaults to the full prompt, and switching to the short
  // GitHub-link prompt carries the user's explicit input verbatim instead of dropping it
  await openRun(page);
  await topic.fill('A walrus\nwho keeps a lighthouse');
  await expect(run.locator('.run-what')).toContainText('a long input does not fit');
  await expect(await openPromptPreview(page)).toContainText('who keeps a lighthouse');
  await run.getByRole('button', { name: 'Copy the GitHub-link prompt instead' }).click();
  await expect(run.locator('.run-what')).toContainText('included verbatim');
  expect(await clipboard(page)).toContain('Topic:\nA walrus\nwho keeps a lighthouse');
  await page.keyboard.press('Escape');

  // Where the 3-line prompt would leave out platform instructions, the full prompt is the
  // default, and the next steps have no setup step
  await openRun(page);
  await topic.fill('A walrus');
  const platform = run.getByLabel('Where will you run this?');
  await platform.selectOption('free-single-chat');
  await expect(run.locator('.run-what')).toContainText('instructions for Free / Single chat');
  await expect(await openPromptPreview(page)).toContainText('Single-chat staged walkthrough');
  await run.getByRole('button', { name: 'Copy prompt' }).click();
  await expect(next.locator('li')).toHaveCount(2);
  await expect(next.getByRole('link')).toHaveText(['Open ChatGPT ↗', 'Open Claude ↗']);
  await platform.selectOption('claude-code');
  await run.getByRole('button', { name: 'Copy prompt' }).click();
  await expect(next.locator('li')).toHaveText([
    'Open Claude Code in your project folder.',
    'Paste the prompt and send it.',
  ]);

  // The dialog and the top bar share one platform choice, remembered between visits
  await platform.selectOption('free-single-chat');
  await page.keyboard.press('Escape');
  await expect(barPlatform(page)).toHaveValue('free-single-chat');
  await page.reload();
  await expect(barPlatform(page)).toHaveValue('free-single-chat');
  await openRun(page);
  await platform.selectOption('chatgpt-paid');
  await page.keyboard.press('Escape');

  // A host page that names no starter repository never offers a link that may be dead
  await page.evaluate(() => {
    delete document.body.dataset.starterRepo;
  });
  await openRun(page);
  await expect(run.locator('.run-what')).toHaveCount(0);
  await expect(run.getByRole('button', { name: /instead/ })).toHaveCount(0);
  await expect(await openPromptPreview(page)).toContainText('## Step 1 · Generate premises');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    document.body.dataset.starterRepo = 'agent-sciences/systems';
  });

  // Edits exist only here, so the 3-line prompt (which would run the original) is not offered
  await renameWorkflow(page, 'My story');
  await openRun(page);
  await expect(run.locator('.run-what')).toContainText('Your edits are not on GitHub');
  await expect(run.getByRole('button', { name: /instead/ })).toHaveCount(0);
  await expect(await openPromptPreview(page)).toContainText('# My story');
});

test('starters open without blockers; a blocker names the platform and offers a switch; Share builds a GitHub page', async ({
  page,
}) => {
  await page.goto(baseUrl);

  // Other workflows are one menu away
  await chooseFromMenu(page, 'Create an image');
  await expect(heading(page, 'Create an image')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('system')).toBe('create-an-image');

  // A starter opens without blockers on the default platform; a blocker appears only when
  // the user says they are on a platform that cannot run it
  const run = await openRun(page);
  const copy = run.getByRole('button', { name: 'Copy prompt' });
  await expect(copy).toBeEnabled();
  await run.getByLabel('Where will you run this?').selectOption('claude-paid');
  await expect(run.getByRole('alert')).toContainText('Won’t run on Claude (Paid)');
  await expect(copy).toBeDisabled();
  await expect(page.locator('.flow-finding.sev-hard')).toContainText('image generation');
  await run.getByRole('button', { name: 'Switch to ChatGPT (Paid)' }).click();
  await expect(copy).toBeEnabled();
  await expect(run.getByRole('alert')).toHaveCount(0);
  await run.getByRole('button', { name: 'Close' }).click();

  // Share dialog: publishing takes a pasted GitHub link and builds the 3-line prompt and a
  // non-localhost Edit link, with no leftover mode parameter
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const shareDialog = page.getByRole('dialog');
  await shareDialog.getByRole('button', { name: 'Publish to GitHub' }).click();
  await shareDialog.getByLabel('Your GitHub repository').fill('https://github.com/dcx/test-261130');
  await expect(shareDialog).toContainText(
    'URL: https://raw.githubusercontent.com/dcx/test-261130/main/create-an-image/README.md',
  );
  await expect(shareDialog).toContainText('github.com/dcx/test-261130/tree/main/create-an-image');
  await shareDialog.getByText('Preview the GitHub page').click();
  await expect(shareDialog).toContainText('https://agent-sciences.github.io/builder/?repo=');
  await expect(shareDialog).toContainText('agent runs');
  await expect(shareDialog).not.toContainText('mode=edit');
  await expect(shareDialog).not.toContainText('http://127.0.0.1');
  await shareDialog.getByRole('button', { name: 'Close' }).click();
});

test('links: run=1 or task= opens the Run dialog prefilled, and starter= works beside system=', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?starter=prover&task=Prove+sqrt(2)+is+irrational&run=1`);
  const run = page.getByRole('dialog', { name: 'Run “The prover”' });
  await expect(run).toBeVisible();
  await expect(run.getByLabel('Problem')).toHaveValue('Prove sqrt(2) is irrational');
  await expect(await openPromptPreview(page)).toContainText('Problem: Prove sqrt(2) is irrational');

  // Closing the dialog drops run=1 and task=, so a reload does not reopen it, and keeps the
  // workflow. The input stays filled in for this visit
  await page.keyboard.press('Escape');
  await expect(run).toHaveCount(0);
  await expect(heading(page, 'The prover')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('run')).toBeNull();
  expect(new URL(page.url()).searchParams.get('task')).toBeNull();
  expect(new URL(page.url()).searchParams.get('starter')).toBe('prover');
  await openRun(page);
  await expect(run.getByLabel('Problem')).toHaveValue('Prove sqrt(2) is irrational');
  await page.keyboard.press('Escape');
  await page.reload();
  await expect(heading(page, 'The prover')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The prover sits at the top of the 5 practical starters
  const menu = await openMenu(page);
  await expect(menu.locator('.menu-item[aria-current]')).toHaveText('The prover');
  await expect(menu.locator('.menu-list .menu-item')).toHaveText([
    'The prover',
    'Write a story',
    'Prepare meeting minutes',
    'Create an image',
    'Review a draft',
  ]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  // A link that carries an input means "run this with it", with or without run=1: the input
  // shows nowhere but in the Run dialog. This is the essay's "Try now" link
  await page.goto(`${baseUrl}/?starter=prover&task=Prove+sqrt(2)+is+irrational`);
  await expect(run).toBeVisible();
  await expect(run.getByLabel('Problem')).toHaveValue('Prove sqrt(2) is irrational');
  await page.keyboard.press('Escape');
  await expect(heading(page, 'The prover')).toBeVisible();

  // A link with neither opens the editor
  await page.goto(`${baseUrl}/?system=review-a-draft`);
  await expect(heading(page, 'Review a draft')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The spellings and aliases from before launch are gone: a starter has one ID, and it is
  // named by system= or starter=
  await page.goto(`${baseUrl}/?system=ams-prover`);
  await expect(page.locator('.load-error')).toContainText('ams-prover');
  await page.goto(`${baseUrl}/?recipe=prover`);
  await expect(heading(page, 'Write a story')).toBeVisible();
});

test('a link that cannot be opened says so in place of a workflow, and never opens Run on another one', async ({
  page,
}) => {
  const story = findStarter('write-a-story');
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    const url = route.request().url();
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url === STARTER_INDEX_URL) return json(STARTER_CATALOG);
    // A package published before schema 3
    if (url.endsWith('/alice/older/main/index.json')) {
      return json({ schemaVersion: 2, name: 'Older', description: '', workflows: [] });
    }
    if (url.endsWith('/alice/older/main/story/system.json')) {
      return json({ ...story, schemaVersion: 2 });
    }
    return route.fulfill({ status: 404, body: 'Not found' });
  });
  await page.route('https://api.github.com/**', (route) =>
    route.fulfill({ status: 404, body: 'Not found' }),
  );

  const failure = page.locator('.load-error');
  const expectNothingElse = async () => {
    await expect(heading(page, 'Couldn’t open workflow')).toBeVisible();
    await expect(page.locator('.flow-card')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Share', exact: true })).toBeDisabled();
    await expect(page.locator('.checks-chip')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Rename workflow' })).toHaveCount(0);
    await expect(page.locator('.palette')).toHaveAttribute('inert', '');
  };

  // A repository that is not there, on a link that asks to run it: the failure stands where
  // the flow would, names what was asked for, and no dialog opens over a different workflow
  await page.goto(`${baseUrl}/?repo=alice/missing&ref=main&path=prover&run=1&task=x`);
  await expect(failure).toBeVisible();
  await expect(failure).toHaveAttribute('role', 'alert');
  await expect(failure.getByRole('heading')).toHaveText('This workflow couldn’t be opened');
  await expect(failure).toContainText('alice/missing / prover');
  await expect(failure).toContainText('Could not find prover/system.json');
  await expectNothingElse();
  // The keyboard cannot reach the hidden default workflow either
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.flow-card')).toHaveCount(0);

  // A workflow or a list from before schema 3 says so in plain words
  await page.goto(`${baseUrl}/?repo=alice/older&ref=main&path=story&run=1`);
  await expect(failure).toContainText(
    'This workflow was made with an earlier version of Agent Systems Studio and can’t be opened here.',
  );
  await expect(failure).not.toContainText('schemaVersion');
  await expectNothingElse();
  await page.goto(`${baseUrl}/?repo=alice/older&ref=main`);
  await expect(failure).toContainText(
    'The workflow list in alice/older was made with an earlier version of Agent Systems Studio',
  );
  await expectNothingElse();

  // An unknown starter, a draft from another browser and a broken shared link do the same
  await page.goto(`${baseUrl}/?system=anything-unknown&run=1`);
  await expect(failure).toContainText('anything-unknown');
  await expect(failure).toContainText('No starter workflow has that name.');
  await expectNothingElse();
  await page.goto(`${baseUrl}/?draft=missing-123`);
  await expect(failure).toContainText('missing-123');
  await expect(failure).toContainText('Drafts are saved only in the browser where they were made');
  await expectNothingElse();
  await page.goto(`${baseUrl}/#s=not-a-workflow`);
  await page.reload();
  await expect(failure).toContainText('The shared link');
  await expect(failure).toContainText(/incomplete or damaged|not valid JSON/);
  await expectNothingElse();

  // "Open a starter" opens the list of workflows, with nothing marked as the one on screen
  await page.goto(`${baseUrl}/?system=anything-unknown&run=1`);
  await failure.getByRole('button', { name: 'Open a starter' }).click();
  const menu = page.getByRole('dialog', { name: 'Workflows' });
  await expect(menu).toBeVisible();
  await expect(menu.locator('.menu-item[aria-current]')).toHaveCount(0);
  // Nothing in it acts on a workflow, since none is on screen
  await expect(menu.getByRole('button', { name: 'Workflow details' })).toHaveCount(0);
  await expect(menu.locator('.menu-tools')).toHaveCount(0);
  await expect(menu.getByRole('button', { name: 'New blank workflow' })).toBeVisible();
  await menu.getByRole('button', { name: 'Prepare meeting minutes', exact: true }).click();
  await expect(heading(page, 'Prepare meeting minutes')).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(page.locator('.flow-card')).toHaveCount(3);
  // The run=1 that failed does not come back to open Run on the workflow chosen instead
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled();
  await expect(page.locator('.palette')).not.toHaveAttribute('inert', '');

  // "Try again" asks for the same address once more
  await page.goto(`${baseUrl}/?repo=alice/missing&ref=main&path=prover`);
  await expect(failure).toBeVisible();
  const reloaded = page.waitForEvent('load');
  await failure.getByRole('button', { name: 'Try again' }).click();
  await reloaded;
  await expect(failure).toContainText('alice/missing / prover');
});

test('a starter’s 3-line prompt is offered only while the starter repository lists it unchanged', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  let answer = { status: 404, body: 'Not found' };
  await page.route(STARTER_INDEX_URL, (route) =>
    route.fulfill({ contentType: 'application/json', ...answer }),
  );

  const expectFullPromptOnly = async () => {
    await expect(heading(page, 'Write a story')).toBeVisible();
    const run = await openRun(page);
    // Nothing explains a choice that was never on offer, and nothing claims edits
    await expect(run.locator('.run-what')).toHaveCount(0);
    await expect(run.getByRole('button', { name: /instead/ })).toHaveCount(0);
    await run.getByRole('button', { name: 'Copy prompt' }).click();
    await expect(run.locator('.next-step')).toContainText('Copied');
    const copied = await clipboard(page);
    expect(copied).toContain('## Step 1 · Generate premises');
    expect(copied).not.toContain('raw.githubusercontent.com');
    await page.keyboard.press('Escape');
  };

  // The repository is missing or private: the link would be dead, so the full prompt is copied
  await page.goto(baseUrl);
  await expectFullPromptOnly();

  // It cannot be reached at all
  await page.unroute(STARTER_INDEX_URL);
  await page.route(STARTER_INDEX_URL, (route) => route.abort());
  await page.goto(baseUrl);
  await expectFullPromptOnly();
  await page.unroute(STARTER_INDEX_URL);
  await page.route(STARTER_INDEX_URL, (route) =>
    route.fulfill({ contentType: 'application/json', ...answer }),
  );

  // It holds an older copy of this starter: its link would run a different workflow
  const stale = structuredClone(STARTER_CATALOG);
  stale.workflows.find((entry) => entry.id === 'write-a-story').revision = '000000000000';
  answer = { status: 200, body: JSON.stringify(stale) };
  await page.goto(baseUrl);
  await expectFullPromptOnly();
  // A starter it does hold at this build's revision keeps its 3-line prompt
  await chooseFromMenu(page, 'Create an image');
  const run = await openRun(page);
  await expect(run.locator('.run-what')).toContainText('Copies a 3-line prompt');
  await page.keyboard.press('Escape');

  // Once the repository lists the starter unchanged, the 3-line prompt is the default again
  answer = { status: 200, body: JSON.stringify(STARTER_CATALOG) };
  await page.goto(baseUrl);
  await expect(heading(page, 'Write a story')).toBeVisible();
  await openRun(page);
  await expect(run.locator('.run-what')).toContainText('Copies a 3-line prompt');
  await run.getByRole('button', { name: 'Copy prompt' }).click();
  await expect(run.locator('.next-step')).toContainText('Copied');
  expect(await clipboard(page)).toContain(
    'URL: https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
  );
});

test('a copy of a starter in the starter repository opens as the built-in starter', async ({
  page,
}) => {
  const prover = findStarter('prover');
  const requested = [];
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    const url = route.request().url();
    requested.push(url);
    const json = (body) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (url.endsWith('/agent-sciences/systems/main/index.json')) return json(STARTER_CATALOG);
    if (url.endsWith('/agent-sciences/systems/main/prover/system.json')) return json(prover);
    if (url.endsWith('/alice/systems/main/prover/system.json')) return json(prover);
    return route.fulfill({ status: 404, body: 'Not found' });
  });

  // The article opens the workflow diagram and keeps its example ready for Run.
  const articleLink = `${baseUrl}/?repo=agent-sciences%2Fsystems&ref=main&path=prover&run=0&task=An+article+problem`;
  await page.goto(articleLink);
  await expect(heading(page, 'The prover')).toBeVisible();
  expect(requested.length).toBeGreaterThan(0);
  await expect(page).toHaveURL(articleLink);
  await expect(page.locator('.flow-card').first()).toBeVisible();
  await expect(page.locator('.run-dialog')).toHaveCount(0);
  await page.reload();
  await expect(heading(page, 'The prover')).toBeVisible();
  await expect(page.locator('.run-dialog')).toHaveCount(0);
  await openRun(page);
  await expect(page.getByRole('dialog').getByRole('textbox').first()).toHaveValue(
    'An article problem',
  );
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(articleLink);

  // It is the built-in workflow: the starter list, no second list, no "loaded from"
  const menu = await openMenu(page);
  await expect(menu.locator('.menu-list')).toHaveCount(1);
  await expect(menu.locator('.menu-source')).toHaveCount(0);
  await expect(menu.locator('.menu-item[aria-current]')).toHaveText('The prover');
  await page.keyboard.press('Escape');
  const run = await openRun(page);
  await expect(run).not.toContainText('Loaded from');
  await expect(run.locator('.run-what')).toContainText('Copies a 3-line prompt');
  await page.keyboard.press('Escape');

  // Edits made this way are the starter's edits, whichever link is used next
  await renameWorkflow(page, 'My prover');
  expect(new URL(page.url()).searchParams.get('draft')).toBeTruthy();
  await page.reload();
  await expect(heading(page, 'My prover')).toBeVisible();
  await expect(run).toHaveCount(0);
  await openRun(page);
  await expect(run.getByRole('textbox').first()).toHaveValue('An article problem');
  await page.keyboard.press('Escape');
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(heading(page, 'My prover')).toBeVisible();

  // Opening the article again shows the published workflow and preserves the earlier edits.
  await page.goto(articleLink);
  await expect(heading(page, 'The prover')).toBeVisible();
  await expect(run).toHaveCount(0);
  await openRun(page);
  await expect(run.getByRole('textbox').first()).toHaveValue('An article problem');
  await expect(run).toContainText('Run “The prover”');
  await page.keyboard.press('Escape');
  await renameWorkflow(page, 'Independent article copy');
  await page.reload();
  await expect(heading(page, 'Independent article copy')).toBeVisible();
  await expect(run).toHaveCount(0);
  await openRun(page);
  await expect(run.getByRole('textbox').first()).toHaveValue('An article problem');
  await page.keyboard.press('Escape');
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(heading(page, 'My prover')).toBeVisible();

  // The same file in someone else's repository stays theirs
  await page.goto(`${baseUrl}/?repo=alice/systems&ref=main&path=prover`);
  await expect(heading(page, 'The prover')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('repo')).toBe('alice/systems');
  await openRun(page);
  await expect(run).toContainText('Loaded from alice/systems / prover');
});

test('first edit from a two-input article link survives refresh and preserves the published example', async ({
  page,
}) => {
  const workflow = findStarter('prover');
  workflow.inputs.push({ id: 'evidence', name: 'Evidence' });
  await page.route('https://raw.githubusercontent.com/alice/systems/**', (route) =>
    route.request().url().endsWith('/prover/system.json')
      ? route.fulfill({ json: workflow })
      : route.fulfill({ status: 404, body: 'Not found' }),
  );
  const article = `${baseUrl}/?repo=alice/systems&ref=main&path=prover&run=0&input.${workflow.inputs[0].id}=A+problem&input.evidence=Line+1%0ALine+2`;
  await page.goto(article);
  await expect(heading(page, 'The prover')).toBeVisible();
  await expect(page).toHaveURL(article);

  await renameWorkflow(page, 'My article edit');
  const draft = page.url();
  expect(new URL(draft).searchParams.get('draft')).toBeTruthy();
  await page.reload();
  await expect(heading(page, 'My article edit')).toBeVisible();
  await expect(page.locator('.run-dialog')).toHaveCount(0);
  const run = await openRun(page);
  await expect(run.getByRole('textbox').first()).toHaveValue('A problem');
  await expect(run.getByRole('textbox', { name: 'Evidence' })).toHaveValue('Line 1\nLine 2');

  await page.goto(article);
  await expect(heading(page, 'The prover')).toBeVisible();
  await expect(page.locator('.run-dialog')).toHaveCount(0);
  await page.goto(draft);
  await expect(heading(page, 'My article edit')).toBeVisible();
  await page.locator('.edited-reset-btn').click();
  await expect(heading(page, 'The prover')).toBeVisible();
  expect(new URL(page.url()).searchParams.has('draft')).toBe(false);
  await page.reload();
  await expect(heading(page, 'The prover')).toBeVisible();
  await openRun(page);
  await expect(run.getByRole('textbox', { name: 'Evidence' })).toHaveValue('Line 1\nLine 2');
});

test('phone and tablet: one top row, the flow fits, and Run is in reach with its copy button in view', async ({
  page,
}) => {
  for (const [width, height] of [
    [390, 800],
    [768, 1024],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(baseUrl);
    await expect(heading(page, 'Write a story')).toBeVisible();
    const header = await page.locator('.studio-header').boundingBox();
    expect(header.height).toBeLessThanOrEqual(60);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    // Every card stays inside the screen, at full text size
    await page.locator('.flow-card').last().scrollIntoViewIfNeeded();
    const boxes = await page
      .locator('.flow-card')
      .evaluateAll((cards) => cards.map((c) => c.getBoundingClientRect().right));
    for (const right of boxes) expect(right).toBeLessThanOrEqual(width);
    const nameSize = await page
      .locator('.flow-name')
      .first()
      .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(nameSize).toBeGreaterThanOrEqual(16);

    // Undo and redo leave the bar on both; on a phone only the title and Run remain
    const phone = width < 760;
    await expect(page.locator('.bar-history')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeVisible();
    for (const control of ['.checks-chip', '.bar-share', '.bar-rename']) {
      if (phone) await expect(page.locator(control)).toBeHidden();
      else await expect(page.locator(control)).toBeVisible();
    }

    // Run: a sheet over the whole screen on a phone, with the copy button in view and no
    // field focused (which would raise the keyboard over it)
    const run = await openRun(page);
    await expect(run.getByRole('button', { name: 'Copy prompt' })).toBeInViewport();
    if (phone) {
      const sheet = await run.boundingBox();
      expect(sheet).toEqual({ x: 0, y: 0, width, height });
      await expect(run.getByLabel('Topic')).not.toBeFocused();
    }
    await page.keyboard.press('Escape');

    // On a tablet, opening the right drawer overlays the canvas without squeezing cards narrow
    if (!phone) {
      await page.locator('.flow-card-main').first().click();
      await expect(page.getByRole('complementary', { name: 'Step settings' })).toBeVisible();
      const cardBox = await page.locator('.flow-card').first().boundingBox();
      expect(cardBox.width).toBeGreaterThanOrEqual(300);
      await page.keyboard.press('Escape');
    }
  }
});

test('phone: a step’s settings open as a sheet, the title menu holds what left the top bar, and a blocker shows by the title', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${baseUrl}/?system=create-an-image`);
  await expect(page.locator('.flow-card')).toHaveCount(4);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);

  // Selecting a step opens its settings over the whole screen; Close goes back to the flow
  await page.locator('.flow-card-main', { hasText: 'Write image brief' }).click();
  const sheet = page.getByRole('complementary', { name: 'Step settings' });
  const sheetBox = await sheet.boundingBox();
  expect(sheetBox.y).toBe(0);
  expect(sheetBox.height).toBeGreaterThanOrEqual(790);
  const stepName = page.getByLabel('Step name');
  await expect(stepName).toBeInViewport();
  expect((await stepName.boundingBox()).width).toBeGreaterThan(300);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.flow-card').first()).toBeInViewport();

  // Undo, redo, rename, Share and the platform checks are in the title menu
  let menu = await openMenu(page);
  for (const name of ['Undo', 'Redo', 'Rename', 'Share']) {
    await expect(menu.getByRole('button', { name, exact: true })).toBeVisible();
  }
  const menuBox = await menu.boundingBox();
  expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(390);

  // The checks open from there. A blocker is flagged beside the title with a tappable icon,
  // since the chip that would say so is not on screen
  const alert = page.getByRole('button', { name: 'This workflow has a problem' });
  await expect(alert).toHaveCount(0);
  await menu.getByRole('button', { name: 'Ready · ChatGPT (Paid)' }).click();
  const checks = page.getByRole('dialog', { name: 'Platform checks' });
  await expect(checks).toBeVisible();
  await checks.getByLabel('Where will you run this?').selectOption('claude-paid');
  await checks.getByRole('button', { name: 'Close' }).click();
  await expect(alert).toBeVisible();
  await expect(alert).toBeFocused();
  // Tapping the alert opens Platform checks directly, and Escape returns focus to it
  await alert.click();
  await expect(checks).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(checks).toHaveCount(0);
  await expect(alert).toBeFocused();
  menu = await openMenu(page);
  await expect(menu.getByRole('button', { name: 'Won’t run on Claude (Paid)' })).toBeVisible();

  // A warning is flagged there too, in its own colour: on a phone it would otherwise show
  // only once Run is open. "The prover" opens with one on ChatGPT (Paid)
  await page.keyboard.press('Escape');
  await chooseFromMenu(page, 'The prover');
  const warning = page.getByRole('button', { name: 'This workflow has a warning' });
  menu = await openMenu(page);
  await menu.getByRole('button', { name: /Claude \(Paid\)/ }).click();
  await checks.getByLabel('Where will you run this?').selectOption('chatgpt-paid');
  await checks.getByRole('button', { name: 'Close' }).click();
  await expect(warning).toBeVisible();
  await expect(warning).toHaveClass(/is-warning/);
  await expect(alert).toHaveCount(0);
  await warning.click();
  await expect(checks).toContainText('may hit rate limits on ChatGPT (Paid)');
  await page.keyboard.press('Escape');
  // A workflow with nothing to say shows neither mark
  await chooseFromMenu(page, 'Write a story');
  await expect(warning).toHaveCount(0);
  await expect(alert).toHaveCount(0);
  menu = await openMenu(page);

  // Rename from the menu edits the title in place
  await menu.getByRole('button', { name: 'Rename', exact: true }).click();
  const title = page.getByLabel('Workflow name');
  await expect(title).toBeFocused();
  await title.fill('Phone story');
  await title.press('Enter');
  await expect(heading(page, 'Phone story')).toBeVisible();

  // Switching workflows closes the menu after the choice
  await chooseFromMenu(page, 'Prepare meeting minutes');
  await expect(heading(page, 'Prepare meeting minutes')).toBeVisible();
});

test('title: clicking it switches workflows, the pencil or a double-click renames, Escape cancels', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const title = page.locator('.title-switch');
  const input = page.getByLabel('Workflow name');

  // One click opens the menu and renames nothing
  await title.click();
  await expect(page.getByRole('dialog', { name: 'Workflows' })).toBeVisible();
  await expect(input).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(title).toBeFocused();

  // The pencil renames in place; Enter commits as one undo step
  await page.getByRole('button', { name: 'Rename workflow' }).click();
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Write a story');
  await input.fill('A bear story');
  await input.press('Enter');
  await expect(heading(page, 'A bear story')).toBeVisible();
  await expect(page.locator('.bar-edited')).toContainText('Edited');
  await undoButton(page).click();
  await expect(heading(page, 'Write a story')).toBeVisible();
  await expect(page.locator('.bar-edited')).toHaveCount(0);

  // A double-click renames too, and clicking away commits
  await title.dblclick();
  await expect(input).toBeFocused();
  await expect(page.getByRole('dialog', { name: 'Workflows' })).toHaveCount(0);
  await input.fill('Another name');
  await page.locator('.flow-card-main').first().click();
  await expect(heading(page, 'Another name')).toBeVisible();

  // Escape cancels the rename and leaves the right panel open
  const panel = page.getByRole('complementary', { name: 'Step settings' });
  await expect(panel).toBeVisible();
  await page.getByRole('button', { name: 'Rename workflow' }).click();
  await input.fill('Never mind');
  await input.press('Escape');
  await expect(heading(page, 'Another name')).toBeVisible();
  await expect(panel).toBeVisible();

  // Undo and redo sit beside the title, and name their shortcuts
  await expect(undoButton(page)).toHaveAttribute('title', /Z/);
  const [titleBox, undoBox] = [await title.boundingBox(), await undoButton(page).boundingBox()];
  expect(
    Math.abs(titleBox.y + titleBox.height / 2 - (undoBox.y + undoBox.height / 2)),
  ).toBeLessThan(6);
});

test('editing safety: Backspace deletes a step cleanly, typing undoes in one step, the folder name cleans on blur without remounting the diagram', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await expect(page.locator('.flow-card')).toHaveCount(4);

  // Mark the mounted diagram so we can verify editing the folder name does NOT remount it
  await page.locator('.flow').evaluate((el) => {
    el.dataset.mountToken = 'keep-me';
  });

  // The folder name must NOT swallow spaces/hyphens while typing, and must clean on blur
  await openDetails(page);
  await openAdvanced(page);
  const slugInput = page.getByLabel('Folder name');
  await slugInput.click();
  await slugInput.press('End');
  await slugInput.type(' new-2');
  await expect(slugInput).toHaveValue('write-a-story new-2');
  await slugInput.blur();
  await expect(slugInput).toHaveValue('write-a-story-new-2');
  await expect(page.locator('.flow')).toHaveAttribute('data-mount-token', 'keep-me');

  // Reset back to base so subsequent assertions start clean
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(slugInput).toHaveValue('write-a-story');

  // Grouped undo: typing multiple characters into Step name undoes in ONE Undo click
  await page.locator('.flow-card-main', { hasText: 'Generate premises' }).click();
  const stepNameInput = page.getByLabel('Step name');
  await stepNameInput.click();
  await stepNameInput.press('End');
  await stepNameInput.type(' fast');
  await expect(stepNameInput).toHaveValue('Generate premises fast');
  await undoButton(page).click();
  await expect(stepNameInput).toHaveValue('Generate premises');

  // Keyboard Backspace deletes the selected step cleanly, and Undo restores it
  await page.locator('.flow-card-main', { hasText: 'Write the story' }).click();
  await page.keyboard.press('Backspace');
  await expect(page.locator('.flow-card')).toHaveCount(3);
  await expect(page.locator('.flow-card', { hasText: 'Write the story' })).toHaveCount(0);
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await undoButton(page).click();
  await expect(page.locator('.flow-card')).toHaveCount(4);
});

test('per-workflow drafts survive switching, reload, stale-source updates, and GitHub catalog workflows', async ({
  page,
}) => {
  const indexJson = JSON.stringify({
    schemaVersion: 3,
    name: 'Mock Repo Catalog',
    description: 'Two workflows',
    workflows: [
      {
        id: 'wf-one',
        name: 'Workflow One',
        description: 'First',
        path: 'wf-one',
        revision: 'aaaaaaaaaaaa',
      },
      {
        id: 'wf-two',
        name: 'Workflow Two',
        description: 'Second',
        path: 'wf-two',
        revision: 'bbbbbbbbbbbb',
      },
    ],
  });
  const wfOneJson = JSON.stringify({
    schemaVersion: 3,
    id: 'wf-one',
    name: 'Workflow One',
    description: 'First test workflow',
    inputs: [{ id: 'topic', name: 'Topic', sample: 'A bear', shared: false, required: true }],
    outputName: 'Result',
    outputStepId: 's1',
    steps: [
      {
        id: 's1',
        kind: 'single',
        name: 'Draft',
        outputMode: 'single',
        task: 'Write something short.',
        inputs: ['$input:topic'],
        outputLabel: 'Result',
      },
    ],
  });

  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/index.json')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: indexJson });
    }
    if (url.endsWith('/wf-one/system.json')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: wfOneJson });
    }
    return route.fulfill({ status: 404, body: 'Not found' });
  });

  // 1. Edit a starter, switch to another starter and to a new blank workflow: nothing is
  // discarded, and a reload restores the draft
  await page.goto(baseUrl);
  await renameWorkflow(page, 'My Bear Story');
  await expect(page.locator('.edited-chip')).toContainText('Edited');
  await chooseFromMenu(page, 'Prepare meeting minutes');
  await expect(heading(page, 'Prepare meeting minutes')).toBeVisible();
  // A new blank workflow saves nothing until the first edit, so repeats do not pile up drafts
  for (let i = 0; i < 3; i++) {
    await chooseFromMenu(page, 'New blank workflow');
    await page.getByLabel('Workflow name').press('Escape');
  }
  await expect(heading(page, 'Untitled workflow')).toBeVisible();
  let menu = await openMenu(page);
  await expect(menu.getByRole('group', { name: 'Your drafts' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await renameWorkflow(page, 'Scratch flow');
  menu = await openMenu(page);
  await expect(menu.getByRole('group', { name: 'Your drafts' })).toBeVisible();
  await expect(menu.locator('.draft-item-row')).toHaveCount(1);
  await expect(menu.locator('.menu-item[aria-current]')).toContainText('Scratch flow');
  await page.keyboard.press('Escape');

  // Reloading the bare URL brings back the blank draft automatically, not in rename mode
  await page.reload();
  await expect(heading(page, 'Scratch flow')).toBeVisible();

  // Deleting a draft from the menu offers Undo, and Undo brings it back
  menu = await openMenu(page);
  await menu.getByRole('button', { name: 'Delete draft Scratch flow' }).click();
  await expect(page.getByText(/Deleted draft/)).toBeVisible();
  await expect(heading(page, 'Write a story')).toHaveCount(0);
  menu = await openMenu(page);
  await expect(menu.locator('.draft-item-row')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.locator('.draft-bar').getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(heading(page, 'Scratch flow')).toBeVisible();
  menu = await openMenu(page);
  await expect(menu.locator('.draft-item-row')).toHaveCount(1);

  // Switching back to Write a story restores My Bear Story automatically, marked as edited
  await expect(menu.locator('.menu-item', { hasText: 'Write a story' })).toContainText('Edited');
  await menu.locator('.menu-item', { hasText: 'Write a story' }).click();
  await expect(heading(page, 'My Bear Story')).toBeVisible();
  await expect(page.locator('.edited-chip')).toContainText('Edited');

  // Stale-source draft conflict offers Open my edits / Discard without silently hiding the draft
  await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('agent-systems:v3:drafts') || '{}');
    if (raw['starter:write-a-story']) {
      raw['starter:write-a-story'].baseRevision = 'older-version-hash';
      localStorage.setItem('agent-systems:v3:drafts', JSON.stringify(raw));
    }
  });
  await page.reload();
  await expect(heading(page, 'Write a story')).toBeVisible();
  const staleBar = page.getByText(/You have edits based on an older version/i);
  await expect(staleBar).toBeVisible();

  // Editing the current version must not overwrite, delete, or hide the older edits
  await openDetails(page);
  await page.getByLabel('One-line description').fill('A changed description');
  await page.getByRole('button', { name: 'Output Finished story' }).click();
  await page.getByLabel('Final output name').fill('Finished story!');
  await expect(staleBar).toBeVisible();
  const parkedName = await page.evaluate(() => {
    const raw = JSON.parse(localStorage.getItem('agent-systems:v3:drafts') || '{}');
    return raw['stale:starter:write-a-story']?.system?.name;
  });
  expect(parkedName).toBe('My Bear Story');
  await page.reload();
  await expect(staleBar).toBeVisible();

  await page.getByRole('button', { name: 'Open my edits' }).click();
  await expect(heading(page, 'My Bear Story')).toBeVisible();
  await expect(staleBar).toHaveCount(0);

  // Undoing "Open my edits" parks the older edits again so a reload never loses them
  await undoButton(page).click();
  await expect(heading(page, 'Write a story')).toBeVisible();
  await expect(staleBar).toBeVisible();
  await page.reload();
  await expect(staleBar).toBeVisible();
  await page.getByRole('button', { name: 'Open my edits' }).click();
  await expect(heading(page, 'My Bear Story')).toBeVisible();
  await expect(staleBar).toHaveCount(0);

  // 2. A workflow from GitHub: the Run dialog says where it came from and defaults to the
  // 3-line prompt; its repository's list is in the title menu
  await page.goto(`${baseUrl}/?repo=alice/mock-systems&ref=main`);
  await expect(heading(page, 'Workflow One')).toBeVisible();
  await expect(page.locator('.trust-bar')).toHaveCount(0);
  const run = await openRun(page);
  await expect(run).toContainText('Loaded from alice/mock-systems / wf-one. Review the prompt');
  await expect(run.locator('.run-what')).toContainText('Copies a 3-line prompt');
  await expect(await openPromptPreview(page)).toContainText(
    'URL: https://raw.githubusercontent.com/alice/mock-systems/main/wf-one/README.md',
  );
  await page.keyboard.press('Escape');
  menu = await openMenu(page);
  await expect(menu.locator('.menu-source')).toHaveText('From alice/mock-systems / wf-one');
  await expect(menu.locator('.menu-heading').first()).toHaveText(
    'Mock Repo Catalog (alice/mock-systems)',
  );
  await expect(menu.locator('.menu-item[aria-current]')).toHaveText('Workflow One');
  await page.keyboard.press('Escape');

  // Editing keeps the ?repo= address and is restored on reload
  await renameWorkflow(page, 'Edited Workflow One');
  expect(new URL(page.url()).searchParams.get('repo')).toBe('alice/mock-systems');
  await page.reload();
  await expect(heading(page, 'Edited Workflow One')).toBeVisible();
  await expect(page.locator('.edited-chip')).toContainText('Edited');
  await openRun(page);
  await expect(run.locator('.run-what')).toContainText('Your edits are not on GitHub');
  await page.keyboard.press('Escape');

  // 3. A direct #s= link keeps its fragment until the first edit (opening Run is not an
  // edit), then clears it without adding ?draft=, and survives reload
  const encodedShare = await page.evaluate(() => {
    const wf = {
      schemaVersion: 3,
      id: 'shared-demo',
      name: 'Shared Demo',
      description: 'Direct share link test',
      inputs: [{ id: 'topic', name: 'Topic', sample: 'A bear', shared: false, required: true }],
      outputName: 'Result',
      outputStepId: 's1',
      steps: [
        {
          id: 's1',
          kind: 'single',
          name: 'Draft',
          outputMode: 'single',
          task: 'Write a line.',
          inputs: ['$input:topic'],
          outputLabel: 'Result',
        },
      ],
    };
    const bytes = new TextEncoder().encode(JSON.stringify(wf));
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '');
  });
  await page.goto(`${baseUrl}/#s=${encodedShare}`);
  await expect(heading(page, 'Shared Demo')).toBeVisible();
  await openRun(page);
  await expect(run).toContainText('Loaded from Direct shared link');
  await page.keyboard.press('Escape');
  expect(new URL(page.url()).hash).toBe(`#s=${encodedShare}`);
  await renameWorkflow(page, 'Edited Shared Demo');
  expect(new URL(page.url()).hash).toBe('');
  expect(new URL(page.url()).search).toBe('');
  await page.reload();
  await expect(heading(page, 'Edited Shared Demo')).toBeVisible();
});

test('flow is readable, routes skip and retry edges, and supports insert and duplicate', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await expect(page.locator('.flow-card')).toHaveCount(4);

  // Cards are laid out top to bottom at full text size
  const nameSize = await page
    .locator('.flow-name')
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(nameSize).toBeGreaterThanOrEqual(16);
  const tops = await page
    .locator('.flow-card')
    .evaluateAll((cards) => cards.map((card) => card.getBoundingClientRect().top));
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);

  // The diagram scrolls inside its own area, so the last step is reachable and the page stays put
  await page.setViewportSize({ width: 1280, height: 640 });
  const scroll = await page.locator('.flow-scroll').evaluate((el) => ({
    client: el.clientHeight,
    scroll: el.scrollHeight,
    bottom: el.getBoundingClientRect().bottom,
  }));
  expect(scroll.scroll).toBeGreaterThan(scroll.client);
  expect(scroll.bottom).toBeLessThanOrEqual(640);
  await page.locator('.flow-card').last().scrollIntoViewIfNeeded();
  await expect(page.locator('.flow-card').last()).toBeInViewport();
  await page.setViewportSize({ width: 1500, height: 1000 });

  // "Write a story" has three direct connections and one skip edge drawn in the gutter
  await expect(page.locator('.flow-wire-next')).toHaveCount(3);
  await expect(page.locator('.flow-wire-skip')).toHaveCount(1);
  await expect(page.locator('.flow-label-gutter')).toHaveText('Winning sketch');

  // Selecting a step changes no card's height and moves nothing: Duplicate and Delete float
  // above the selected card, in the gap between rows, clear of the connector and its "+"
  const cardBoxes = () =>
    page.locator('.flow-card').evaluateAll((cards) =>
      cards.map((card) => {
        const rect = card.getBoundingClientRect();
        return [Math.round(rect.top), Math.round(rect.height)];
      }),
    );
  const atRest = await cardBoxes();
  await page.locator('.flow-card-main').nth(1).click();
  const actions = page.locator('.flow-card.selected .flow-card-actions');
  await expect(actions.getByRole('button')).toHaveText(['Branch', 'Duplicate', 'Delete']);
  expect(await cardBoxes()).toEqual(atRest);
  const selectedBox = await page.locator('.flow-card.selected').boundingBox();
  const actionsBox = await actions.boundingBox();
  const aboveBox = await page.locator('.flow-card').first().boundingBox();
  expect(actionsBox.y).toBeGreaterThanOrEqual(aboveBox.y + aboveBox.height);
  expect(actionsBox.y + actionsBox.height).toBeLessThanOrEqual(selectedBox.y);
  // Keep Duplicate/Delete clear of the vertical connector running down the middle of the gap
  expect(actionsBox.x + actionsBox.width).toBeLessThan(aboveBox.x + aboveBox.width / 2);
  await page.keyboard.press('Escape');
  expect(await cardBoxes()).toEqual(atRest);

  // Drag a step onto the connection between "Choose a premise" and "Write the story"
  const palette = page.getByRole('navigation', { name: 'Add a step' });
  const betweenSlot = page.locator('.flow-insert').nth(1);
  await expect(betweenSlot).toBeHidden();
  await palette.getByRole('button', { name: 'Outside check' }).hover();
  await page.mouse.down();
  const secondCard = await page.locator('.flow-card').nth(1).boundingBox();
  const thirdCard = await page.locator('.flow-card').nth(2).boundingBox();
  const midX = secondCard.x + secondCard.width / 2;
  const midY = (secondCard.y + secondCard.height + thirdCard.y) / 2;
  await page.mouse.move(midX, midY, { steps: 8 });
  await page.mouse.move(midX + 1, midY + 1);
  await expect(betweenSlot).toBeVisible();
  await expect(betweenSlot).toHaveClass(/drop-over/);
  await page.mouse.up();
  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expectCardPattern(page.locator('.flow-card').nth(2), 'Outside check', {
    actors: '1',
    config: 'max 1 retry',
    role: 'verify',
  });
  await expect(page.locator('.flow-wire-retry')).toHaveCount(1);
  await expect(page.getByLabel('Step name')).toHaveValue('Outside check');

  // Duplicate the selected step: the copy says that nothing reads it yet. Then undo both edits
  await page.getByRole('button', { name: 'Duplicate' }).click();
  await expect(page.locator('.flow-card.selected')).toContainText(
    'Nothing reads this step’s output yet',
  );
  await expect(page.locator('.flow-unread')).toHaveCount(1);
  await expect(page.locator('.flow-card')).toHaveCount(6);
  await undoButton(page).click();
  await undoButton(page).click();
  await expect(page.locator('.flow-card')).toHaveCount(4);

  // Place a step at the end from the palette; it becomes the final output
  await page.keyboard.press('Escape');
  await placeFromPalette(page, 'Outside check');
  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expect(page.locator('.flow-card').last()).toContainText('Final output');
  await undoButton(page).click();
  await expect(page.locator('.flow-card')).toHaveCount(4);

  // Bare /studio/ opens "Write a story" cleanly (not The prover), even though The prover
  // sits first in the list
  await page.goto(baseUrl);
  await expect(heading(page, 'Write a story')).toBeVisible();
  await expect(page.locator('.checks-chip')).toHaveText('Ready');
  const titleMenu = await openMenu(page);
  await expect(titleMenu.locator('.menu-list .menu-item').first()).toHaveText('The prover');
  await page.keyboard.press('Escape');

  // A retry loop is drawn for workflows that have one, with wording that matches the target step
  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes`);
  await expect(page.locator('.flow-wire-retry')).toHaveCount(1);
  await expect(page.locator('.flow-label-gutter.retry')).toHaveText('Send back (max 1)');

  await page.goto(`${baseUrl}/?system=prover`);
  await expect(page.locator('.flow-wire-retry')).toHaveCount(1);
  await expect(page.locator('.flow-label-gutter.retry')).toHaveText('Explore again (max 1)');

  // Independent steps share a row
  const parallelFirstRow = {
    schemaVersion: 3,
    id: 'two-parallel-start',
    name: 'Two parallel branches',
    description: 'Two independent first-row steps feeding one synthesizer.',
    inputs: [{ id: 'case', name: 'Case', sample: 'A mystery', shared: true, required: true }],
    outputName: 'Synthesis',
    outputStepId: 'merge',
    steps: [
      {
        id: 'left',
        kind: 'single',
        name: 'Angle A',
        task: 'Investigate from angle A.',
        inputs: ['$input:case'],
        outputLabel: 'Notes A',
      },
      {
        id: 'right',
        kind: 'single',
        name: 'Angle B',
        task: 'Investigate from angle B.',
        inputs: ['$input:case'],
        outputLabel: 'Notes B',
      },
      {
        id: 'merge',
        kind: 'single',
        name: 'Combine findings',
        task: 'Combine both reports.',
        inputs: ['left', 'right'],
        outputLabel: 'Synthesis',
      },
    ],
  };
  const encodedParallel = Buffer.from(JSON.stringify(parallelFirstRow), 'utf8').toString(
    'base64url',
  );
  await page.goto(`${baseUrl}/#s=${encodedParallel}`);
  const rowTops = await page
    .locator('.flow-card')
    .evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().top)));
  expect(rowTops[0]).toBe(rowTops[1]);
  expect(rowTops[2]).toBeGreaterThan(rowTops[0]);
});

test('the platform is a labelled choice in the top bar; the chip beside it states readiness, and its panel holds the findings, the estimate and other platforms', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=create-an-image`);
  const chip = page.locator('.checks-chip');
  // The chip is a status and nothing else: it does not name the platform, which a reader took
  // for part of a status and not for something they could change
  await expect(chip).toHaveText('Ready');
  // The choice is the one select in the bar, with its label beside it
  const platform = barPlatform(page);
  await expect(page.locator('.studio-header select')).toHaveCount(1);
  await expect(page.locator('.bar-platform')).toHaveText(/^Run on/);
  await expect(platform).toHaveValue('chatgpt-paid');
  await expect(platform.locator('option')).toHaveText([
    'ChatGPT (Paid)',
    'Claude (Paid)',
    'Free / Single chat',
    'Claude Code',
    'Codex',
    'Microsoft Copilot Cowork',
    'Microsoft Copilot Chat (Tasks)',
    'Paid Microsoft Copilot Chat',
  ]);

  // The panel does not repeat the choice; it takes focus, so Escape closes it
  const panel = await openChecks(page);
  await expect(panel.getByLabel('Where will you run this?')).toBeHidden();
  await expect(panel).toBeFocused();
  await expect(panel).toContainText('No problems on ChatGPT (Paid).');
  await expect(panel).toContainText('About 6–8 agent runs.');

  // Saying you are on Claude turns the chip into a blocker and marks the step in plain words
  await platform.selectOption('claude-paid');
  await expect(chip).toHaveText('Won’t run on Claude (Paid)');
  await expect(page.locator('.flow-card', { hasText: 'Generate image' })).toContainText(
    'Needs image generation, which Claude (Paid) can’t do',
  );

  // Each finding links to its step
  await expect(panel).toContainText('does not support image generation');
  await panel.getByRole('button', { name: 'Generate image' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByLabel('Step name')).toHaveValue('Generate image');

  // Back on ChatGPT the workflow is ready. Other platforms can be checked too, with each
  // result beside its box. The chip keeps its own answer and names their problems beside it
  await openChecks(page);
  await platform.selectOption('chatgpt-paid');
  await expect(chip).toHaveText('Ready');
  const others = panel.getByRole('group', { name: 'Also show problems on' });
  await expect(others.getByRole('checkbox')).toHaveCount(7);
  await panel.getByRole('checkbox', { name: 'Claude (Paid)' }).check();
  await panel.getByRole('checkbox', { name: 'Codex' }).check();
  await expect(panel.locator('.also-check-row', { hasText: 'Claude (Paid)' })).toContainText(
    '1 problem',
  );
  await expect(panel.locator('.also-check-row', { hasText: 'Claude Code' })).not.toContainText(
    'problem',
  );
  await expect(panel.locator('.warn-also').first()).toContainText('On Claude (Paid)');
  await expect(panel.locator('.warn-also').first()).toContainText(
    'does not support image generation',
  );
  const chipText = chip.locator('.checks-chip-text');
  const chipAlso = chip.locator('.checks-chip-also');
  await expect(chipText).toHaveText('Ready');
  await expect(chipAlso).toHaveText('2 problems on 2 other platforms');

  // The step they concern says so on its card, under nothing of its own on ChatGPT
  const imageCard = page.locator('.flow-card', {
    hasText: 'Generate image',
  });
  await expect(imageCard.locator('.flow-finding')).toHaveText(
    'Won’t run on Claude (Paid) or Codex',
  );
  await expect(page.locator('.flow-finding-also')).toHaveCount(1);

  // With one other platform failing, the chip names it
  await panel.getByRole('checkbox', { name: 'Codex' }).uncheck();
  await expect(chipAlso).toHaveText('1 problem on Claude (Paid)');
  await expect(imageCard.locator('.flow-finding')).toHaveText('Won’t run on Claude (Paid)');

  // Escape closes the panel and gives focus back to the chip
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(chip).toBeFocused();

  // The step's settings give the reason, and Share says it before anything is sent
  await imageCard.locator('.flow-card-main').click();
  await expect(page.locator('.inspector .finding-banner')).toContainText(
    'Claude (Paid) does not support image generation',
  );
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const shareChecks = page.locator('.share-checks');
  await expect(shareChecks).toContainText('People you share this with may hit these');
  await expect(shareChecks).toContainText('Claude (Paid) does not support image generation');
  await expect(shareChecks.locator('li')).toHaveCount(1);
  // …and leads back to the checks, where the box can be cleared
  await shareChecks.getByRole('button', { name: 'Show platform checks' }).click();
  await expect(shareChecks).toHaveCount(0);
  await expect(panel).toBeVisible();
  await panel.getByRole('checkbox', { name: 'Claude (Paid)' }).uncheck();
  await expect(chipAlso).toHaveCount(0);
  await expect(page.locator('.flow-finding-also')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Rate-limit warnings count in the chip, and the setup tip is listed with them
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(chip).toHaveText('1 warning');
  await openChecks(page);
  await expect(panel).toContainText('Whole workflow');
  await expect(panel).toContainText('rate limits');
  await expect(panel).toContainText(
    'In ChatGPT, Work mode gives best results. Chat mode runs every step in one chat, with no separate agents.',
  );
  await expect(panel).toContainText('About 13–26 agent runs.');

  // Free tier: step-specific degradation is stated on the card, not hidden in a tooltip
  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes`);
  await openChecks(page);
  await platform.selectOption('free-single-chat');
  await expect(page.locator('.flow-card').first()).toContainText(
    'Runs in one chat, so workers are not isolated',
  );
  await expect(page.locator('.flow-card').nth(2)).toContainText(
    'Runs in the same chat as the drafter (not independent)',
  );
  await expect(chip).toHaveText('2 warnings');
  await expect(platform).toHaveValue('free-single-chat');
});

test('Reset can be undone, and the safety banners sit between the top bar and the canvas', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await renameWorkflow(page, 'My Bear Story');
  await expect(page.locator('.edited-chip')).toContainText('Edited');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(heading(page, 'Write a story')).toBeVisible();
  const bar = page.locator('.draft-bar');
  await expect(bar).toContainText('Reset to the original version.');
  const [header, banner, canvas] = [
    await page.locator('.studio-header').boundingBox(),
    await bar.boundingBox(),
    await page.locator('.workspace').boundingBox(),
  ];
  expect(banner.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
  expect(canvas.y).toBeGreaterThanOrEqual(banner.y + banner.height - 1);
  await page.getByRole('button', { name: 'Undo reset' }).click();
  await expect(heading(page, 'My Bear Story')).toBeVisible();
  await expect(page.locator('.edited-chip')).toContainText('Edited');
});

test('the Run dialog shows at most one notice, in plain words, one line per kind of warning', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes&run=1`);
  const run = page.getByRole('dialog', { name: /^Run “/ });
  const platform = run.getByLabel('Where will you run this?');
  await expect(platform.locator('option')).toHaveText([
    'ChatGPT (Paid)',
    'Claude (Paid)',
    'Free / Single chat',
    'Claude Code',
    'Codex',
    'Microsoft Copilot Cowork',
    'Microsoft Copilot Chat (Tasks)',
    'Paid Microsoft Copilot Chat',
  ]);
  const notices = run.locator('.finding-banner');
  await expect(notices).toHaveCount(0);
  // The one thing to do in the chat app first is not one of the notices: it has its own line on
  // the copy button, only for a platform that needs it
  await expect(run.locator('.run-setup')).toContainText('Work mode gives best results');
  await platform.selectOption('claude-code');
  await expect(run.locator('.run-setup')).toHaveCount(0);
  await platform.selectOption('claude-paid');
  await expect(run.locator('.run-setup')).toHaveCount(0);
  await platform.selectOption('chatgpt-paid');
  await expect(run.locator('.run-setup')).toBeVisible();

  // The transcript is supplied by the user, so the short prompt can travel without the demo.
  await expect(run.locator('.run-what')).toContainText('Copies a 3-line prompt');
  await expect(run.getByLabel('Meeting transcript')).toHaveValue('');
  const transcript = await run.getByLabel('Meeting transcript').boundingBox();
  expect(transcript.height).toBeLessThanOrEqual(220);

  // Two steps have distinct step-specific free-tier warnings; both lines appear in one banner
  await platform.selectOption('free-single-chat');
  await expect(notices).toHaveCount(1);
  await expect(notices).toContainText('Extract separately:');
  await expect(notices).toContainText('Runs in one chat, so workers are not isolated.');
  await expect(notices).toContainText('Verify minutes:');
  await expect(notices).toContainText('Runs in the same chat as the drafter (not independent).');
  await expect(run.getByRole('button', { name: 'Copy prompt' })).toBeEnabled();

  // A warning about the whole workflow keeps its sentence and counts agent runs
  await platform.selectOption('chatgpt-paid');
  await page.keyboard.press('Escape');
  await chooseFromMenu(page, 'The prover');
  await openRun(page);
  await expect(notices).toHaveCount(1);
  await expect(notices).toHaveText('About 13–26 agent runs may hit rate limits on ChatGPT (Paid).');
  // The prover includes a 1-click fast-trial nudge to Write a story / Prepare meeting minutes
  await expect(run.locator('.run-fast-nudge')).toContainText('30–60s live trial');
  await run.locator('.run-fast-nudge').getByRole('button', { name: 'Write a story' }).click();
  await expect(run.getByRole('heading', { name: 'Run “Write a story”' })).toBeVisible();
});

test('a blank workflow is the input node, an end slot and one line; the palette adds the first step', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');

  // No picker in the canvas: the 5 core step types are already on screen, in the palette
  const flow = page.locator('.flow');
  await expect(flow.locator('.flow-input')).toHaveText('InputTopic · given to every step');
  await expect(flow.getByRole('button', { name: '+ Add step' })).toBeVisible();
  await expect(flow.locator('.flow-empty-hint')).toHaveText('Add your first step from the left.');
  await expect(page.locator('.flow-card')).toHaveCount(0);
  await expect(flow.locator('.flow-output')).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Step types' })).toHaveCount(0);
  expect((await flow.innerText()).split('\n').filter(Boolean).length).toBeLessThanOrEqual(6);

  // A blank workflow has one place a step can go, so a click in the palette places it at
  // once: nothing is picked up and no slot is asked for. It is wired to the input, and its
  // settings open
  const chooseRow = page
    .getByRole('navigation', { name: 'Add a step' })
    .getByRole('button', { name: 'Choose', exact: true });
  await chooseRow.click();
  await expect(chooseRow).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.canvas-status')).toHaveText(/^Added Choose\./);
  await expect(page.locator('.canvas-status')).not.toContainText('final output');
  await expect(page.locator('.flow-card')).toHaveCount(1);
  await expectCardPattern(page.locator('.flow-card'), 'Choose', {
    actors: '1',
    config: 'winner only',
    role: 'converge',
  });
  await expect(page.locator('.flow-empty-hint')).toHaveCount(0);
  await expect(page.locator('.flow-wire-input')).toHaveCount(1);
  // With a step there is a result, so the output node appears and "+ Add step" steps aside on desktop
  await expect(flow.locator('.flow-output')).toHaveText('OutputChosen brief');
  await expect(flow.getByRole('button', { name: '+ Add step' })).toBeHidden();
  await expect(page.locator('.flow-wire-output')).toHaveCount(1);
  const panel = page.getByRole('complementary', { name: 'Step settings' });
  await expect(panel.getByLabel('Step name')).toHaveValue('Choose');

  // The example fills in the step cleanly
  await panel.getByLabel('Start from an example').selectOption({ label: 'Shortlist top 2' });
  await expect(page.locator('.flow-card')).toContainText('Shortlist top 2');
  await expectCardPattern(page.locator('.flow-card'), 'Choose', {
    actors: '1',
    config: 'top 2 only',
    role: 'converge',
  });
  await expect(panel.getByLabel('Step name')).toHaveValue('Shortlist top 2');
});

test('palette: unified Explore · Develop · Converge · Verify rail; a click picks one up and a click on a slot places it', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const palette = page.getByRole('navigation', { name: 'Add a step' });
  const items = palette.locator('.palette-btn');
  const cards = page.locator('.flow-card');
  const status = page.locator('.canvas-status');
  const slots = page.locator('.flow [data-slot]');

  // At rest: 4 functional headings and 10 orthogonal rail blocks, all visible above the fold
  await expect(palette.locator('.palette-group-title')).toHaveText([
    'Explore options',
    'Develop the work',
    'Converge on one',
    'Verify the result',
  ]);
  await expect(palette.locator('.palette-name')).toHaveText([
    'Sample diverse ideas',
    'Work apart',
    'Work alone',
    'Divide the work',
    'Work together',
    'Choose',
    'Combine',
    'Ask me',
    'Outside check',
    'Test a counterexample',
  ]);
  for (const help of await palette.locator('.palette-help').all()) await expect(help).toBeVisible();
  await expect(palette.getByRole('heading')).toHaveText('Add a step');
  await expect(palette.getByRole('tooltip')).toHaveCount(0);
  // A row is named by its component name alone, and described by what it does
  const workApart = palette.locator('.palette-btn[data-pattern="work-apart"]');
  const outsideCheck = palette.locator('.palette-btn[data-pattern="outside-check"]');
  const workTogether = palette.locator('.palette-btn[data-pattern="work-together"]');
  const chooseBtn = palette.locator('.palette-btn[data-pattern="choose"]');
  await expect(workApart).toHaveAccessibleName('Work apart');
  await expect(workApart).toHaveAccessibleDescription(/^3 isolated · optional roles/);
  // No name or description is cut short, and all 10 rows (including VERIFY) fit above the fold at 1440x900
  for (const selector of ['.palette-name', '.palette-help']) {
    for (const clipped of await palette
      .locator(selector)
      .evaluateAll((els) => els.map((el) => el.scrollWidth > el.clientWidth))) {
      expect(clipped).toBe(false);
    }
  }
  const lastRow = await items.last().boundingBox();
  expect(lastRow.y + lastRow.height).toBeLessThan(768);

  // When to use a pattern appears on keyboard focus and on hover
  await page.locator('.bar-run').focus();
  await workApart.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(workApart).toBeFocused();
  const tip = palette.getByRole('tooltip');
  await expect(tip).toHaveCount(1);
  await expect(tip).toContainText('Use to prevent groupthink');
  await expect(tip).toContainText('Click to pick up, or drag into the flow.');
  await outsideCheck.hover();
  await expect(
    palette.getByRole('tooltip').filter({ hasText: 'Use before anything final' }),
  ).toBeVisible();
  await page.mouse.move(700, 500);
  await page.locator('.bar-run').focus();

  // A click adds nothing. It picks the pattern up: the row is marked, the flow shows every
  // place a step can go, and one line says what to do next
  await expect(slots.first()).toBeHidden();
  await workApart.click();
  await expect(cards).toHaveCount(4);
  await expect(page.locator('.edited-chip')).toHaveCount(0);
  await expect(undoButton(page)).toBeDisabled();
  await expect(workApart).toHaveAttribute('aria-pressed', 'true');
  await expect(workApart).toHaveClass(/held/);
  await expect(items.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toContainText('Click a + to place Work apart · Esc to cancel');
  await expect(slots).toHaveCount(5);
  await expect(slots).toHaveText([
    '+ Place here as first step',
    '+',
    '+',
    '+',
    '+ Place here as last step',
  ]);
  for (const slot of await slots.all()) await expect(slot).toBeVisible();
  expect(
    await page
      .locator('.flow-insert')
      .first()
      .evaluate((el) => getComputedStyle(el, '::after').content),
  ).toBe('"Place here"');
  expect((await page.locator('.flow-insert').first().boundingBox()).width).toBeGreaterThan(100);
  await workApart.hover();
  await expect(palette.getByRole('tooltip')).toHaveCount(0);
  await expect(page.getByRole('complementary')).toHaveCount(0);

  // Putting it back: Escape, a second click on the row, a click on the empty canvas, or
  // selecting something in the flow. None of them edits the workflow
  const expectPutBack = async () => {
    await expect(workApart).toHaveAttribute('aria-pressed', 'false');
    await expect(slots.first()).toBeHidden();
    await expect(status).toHaveText('');
    await expect(cards).toHaveCount(4);
    await expect(page.locator('.edited-chip')).toHaveCount(0);
    await expect(undoButton(page)).toBeDisabled();
  };
  await page.keyboard.press('Escape');
  await expectPutBack();
  await expect(workApart).toBeFocused();
  await workApart.click();
  await workApart.click();
  await expectPutBack();
  await workApart.click();
  await page.locator('.flow-scroll').click({ position: { x: 24, y: 300 } });
  await expectPutBack();
  await workApart.click();
  await status.getByRole('button', { name: 'Cancel' }).click();
  await expectPutBack();
  await workApart.click();
  await cards.nth(0).locator('.flow-card-main').click();
  await expect(workApart).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByLabel('Step name')).toHaveValue('Generate premises');
  await page.keyboard.press('Escape');
  await expectPutBack();

  // A click on another row swaps what is held
  await workApart.click();
  await outsideCheck.click();
  await expect(workApart).toHaveAttribute('aria-pressed', 'false');
  await expect(outsideCheck).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toContainText('Click a + to place Outside check');

  // A click on a slot places it there. "Choose a premise" feeds two steps; the new step goes
  // on its way to "Write the story" and the other reader is left as it was
  await page.locator('.flow-insert').nth(1).click();
  await expect(cards).toHaveCount(5);
  await expectCardPattern(cards.nth(2), 'Outside check', { role: 'verify' });
  await expectCardPattern(page.locator('.flow-card.selected'), 'Outside check');
  await expect(page.getByLabel('Step name')).toHaveValue('Outside check');
  await expect(outsideCheck).toHaveAttribute('aria-pressed', 'false');
  await expect(slots.first()).toBeHidden();
  await expect(page.locator('.flow-unread')).toHaveCount(0);
  await expect(page.locator('.flow-wire-retry')).toHaveCount(1);
  await expect(status).toContainText('Added Outside check after Choose a premise.');
  await expect(status).not.toContainText('final output');
  await expect(cards.nth(2)).toHaveClass(/flash/);
  await expect(page.locator('.flow-label.flash')).toHaveText([
    'Winning sketch',
    'Send back (max 1)',
    'Verified result',
  ]);
  await expect(page.locator('.flow-card.flash')).toHaveCount(0, { timeout: 4000 });
  await expect(page.locator('.flow-label.flash')).toHaveCount(0);
  await expect(status).toContainText('Added Outside check');
  await status.getByRole('button', { name: 'Undo' }).click();
  await expect(cards).toHaveCount(4);
  await expect(status).toHaveText('');
  await expect(page.locator('.edited-chip')).toHaveCount(0);

  // Placed after the last step, it takes over the result, and the line says so
  await placeFromPalette(page, 'Work alone', 'end');
  await expect(cards).toHaveCount(5);
  await expectCardPattern(cards.last(), 'Work alone', { role: 'develop' });
  await expect(cards.last()).toContainText('Final output');
  await expect(status).toContainText(
    'Added Work alone after Edit the story. It now produces the final output.',
  );
  await expect(page.locator('.flow-output')).toHaveClass(/flash/);
  await expect(page.locator('.flow-output')).toBeInViewport();
  await page.getByLabel('Step name').fill('Proofread');
  await expect(status).toHaveText('');
  await undoButton(page).click();
  await undoButton(page).click();
  await expect(cards).toHaveCount(4);

  // Placed before the first step, it reads the input and the old first step reads it
  await placeFromPalette(page, 'Work apart', 'start');
  await expectCardPattern(cards.first(), 'Work apart', { actors: '3', role: 'explore' });
  await expect(status).toContainText('Added Work apart at the start.');
  await expect(status).not.toContainText('final output');
  await expect(page.locator('.flow-unread')).toHaveCount(0);
  await status.getByRole('button', { name: 'Dismiss' }).click();
  await expect(status).toHaveText('');
  await undoButton(page).click();
  await expect(cards).toHaveCount(4);

  // From the keyboard: Enter picks up and focus moves to the first slot; Tab walks the slots
  // in flow order; Enter places, and focus follows the step to its card
  await workTogether.focus();
  await page.keyboard.press('Enter');
  await expect(workTogether).toHaveAttribute('aria-pressed', 'true');
  await expect(slots.nth(0)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(slots.nth(1)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(slots.nth(2)).toBeFocused();
  await expect(slots.nth(2)).toHaveAccessibleName(
    'Insert a step between Choose a premise and Write the story',
  );
  await page.keyboard.press('Enter');
  await expect(cards).toHaveCount(5);
  await expectCardPattern(cards.nth(2), 'Work together', { role: 'develop' });
  await expect(cards.nth(2).locator('.flow-card-main')).toBeFocused();
  await undoButton(page).click();
  // Escape from a slot puts the component back and returns focus to its exact data-pattern row
  await chooseBtn.focus();
  await page.keyboard.press(' ');
  await expect(slots.nth(0)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(chooseBtn).toBeFocused();
  await expect(chooseBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(cards).toHaveCount(4);

  // Every core block can be placed
  for (const name of ['Work alone', 'Work apart', 'Work together', 'Choose', 'Outside check']) {
    await placeFromPalette(page, name);
  }
  await expect(cards).toHaveCount(9);
  await expect(page.locator('.checks-chip')).not.toContainText('to fix');

  // Switching workflows puts back whatever is held
  await items.nth(0).click();
  await chooseFromMenu(page, 'The prover');
  await expect(items.nth(0)).toHaveAttribute('aria-pressed', 'false');
  await expect(status).toHaveText('');
});

test('“Ready” does not cover a step nobody has written: the chip, the card and the Run dialog say so', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const chip = page.locator('.checks-chip');
  const cards = page.locator('.flow-card');
  await expect(chip).toHaveText('Ready');

  // A step with the wording its type starts with is not finished, and a step added by mistake
  // looks exactly like this. The workflow still compiles, so it is a warning and not a blocker
  await placeFromPalette(page, 'Work apart');
  await expect(chip).toHaveText('1 step needs configuration');
  await expect(chip).toHaveClass(/sev-warning/);
  await expect(cards.last().locator('.flow-finding')).toHaveText('Needs configuration');
  // …and its default instructions are drawn as a placeholder, not as the step's task
  await expect(cards.last().locator('.flow-task')).toHaveClass(/is-default/);
  await expect(cards.first().locator('.flow-task')).not.toHaveClass(/is-default/);
  const panel = page.getByRole('complementary', { name: 'Step settings' });
  await expect(panel).toContainText(
    '"Work apart" still has its default instructions. Replace them with what this step should do, or start from an example.',
  );
  const checks = await openChecks(page);
  await expect(checks.locator('.warn-item.sev-warning')).toHaveCount(1);
  await expect(checks.locator('.warn-item.sev-warning')).toContainText(
    'still has its default instructions',
  );
  await page.keyboard.press('Escape');
  const run = await openRun(page);
  await expect(run.locator('.finding-banner.sev-warning')).toHaveText(
    'Work apart: Needs configuration.',
  );
  await expect(run.getByRole('button', { name: 'Copy prompt' })).toBeEnabled();
  await page.keyboard.press('Escape');

  // A second one is counted; a platform's own warning beside them makes it plain "warnings"
  await placeFromPalette(page, 'Work alone');
  await expect(chip).toHaveText('2 steps need configuration');
  await barPlatform(page).selectOption('free-single-chat');
  await expect(chip).toHaveText(/^\d+ warnings$/);
  await barPlatform(page).selectOption('chatgpt-paid');
  await undoButton(page).click();
  await expect(chip).toHaveText('1 step needs configuration');

  // Saying what the step should do clears it; so does starting from an example
  await cards.last().locator('.flow-card-main').click();
  await panel.getByLabel('What should each isolated agent do?').fill('Suggest a title.');
  await expect(chip).toHaveText('Ready');
  await expect(cards.last().locator('.flow-finding')).toHaveCount(0);
  await placeFromPalette(page, 'Outside check');
  await expect(chip).toHaveText('1 step needs configuration');
  await panel.getByLabel('Start from an example').selectOption({ label: 'Check brief & clarity' });
  await expect(chip).toHaveText('Ready');

  // No starter opens in this state
  for (const starter of STARTER_CATALOG.workflows) {
    await page.goto(`${baseUrl}/?system=${starter.id}`);
    await expect(heading(page, starter.name)).toBeVisible();
    await expect(page.locator('.flow-finding', { hasText: 'instructions' })).toHaveCount(0);
    await expect(page.locator('.flow-task.is-default')).toHaveCount(0);
    await expect(chip).not.toContainText('instructions');
  }
});

test('a workflow says what it is: its description is above the flow and in the Run dialog', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=prover`);
  const about = page.locator('.flow-about');
  const text = findStarter('prover').description;
  expect(text).toContain('simplified teaching version');

  // Above the input node, so it is read before any step
  await expect(about).toHaveText(text);
  const aboutBox = await about.boundingBox();
  const inputBox = await page.locator('.flow-input').boundingBox();
  expect(aboutBox.y + aboutBox.height).toBeLessThanOrEqual(inputBox.y);
  // The connectors still meet their cards with the line above them
  const firstCard = await page.locator('.flow-card').first().boundingBox();
  const wire = await page.locator('.flow-wire-input').first().boundingBox();
  expect(Math.abs(wire.y + wire.height - firstCard.y)).toBeLessThanOrEqual(4);

  // Under the title of the Run dialog too, which is where a "Try now" link lands
  const run = await openRun(page);
  await expect(run.locator('.run-about')).toHaveText(text);
  await page.keyboard.press('Escape');

  // A click opens Workflow details, where it is edited; the line follows the edit
  await about.click();
  const details = page.getByRole('complementary', { name: 'Workflow details' });
  await details.getByLabel('One-line description (optional)').fill('Proves things.');
  await expect(about).toHaveText('Proves things.');

  // With no description there is no line, in either place
  await details.getByLabel('One-line description (optional)').fill('');
  await expect(about).toHaveCount(0);
  await openRun(page);
  await expect(run.locator('.run-about')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');
  await expect(about).toHaveCount(0);
});

test('small conventions: a blank workflow’s chip does not read as a menu, and Undo of an added step closes its panel', async ({
  page,
}) => {
  await page.goto(baseUrl);

  // Undoing an added step leaves nothing selected, so the right panel closes instead of
  // falling back to the workflow's details
  await placeFromPalette(page, 'Choose');
  await expect(page.getByRole('complementary', { name: 'Step settings' })).toBeVisible();
  await undoButton(page).click();
  await expect(page.locator('.flow-card')).toHaveCount(4);
  await expect(page.getByRole('complementary')).toHaveCount(0);
  // Redo brings the step back without opening anything
  await page.locator('.bar-history').getByRole('button', { name: 'Redo' }).click();
  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expect(page.getByRole('complementary')).toHaveCount(0);
  // The same from the line that announced it
  await undoButton(page).click();
  await placeFromPalette(page, 'Choose');
  await page.locator('.canvas-status').getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('complementary')).toHaveCount(0);
  // A panel that is open on something else stays as it is
  await page.locator('.flow-card-main', { hasText: 'Write the story' }).click();
  await page.getByLabel('Step name').fill('Write it');
  await page.locator('.flow-card-main', { hasText: 'Edit the story' }).click();
  await undoButton(page).click();
  await expect(page.getByLabel('Step name')).toHaveValue('Edit the story');

  // With no steps the chip states that the workflow is not ready, and its panel says why. It
  // used to read "Add a step", which beside a caret looked like a menu of steps to add
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');
  const chip = page.locator('.checks-chip');
  await expect(chip).toHaveText('Not ready');
  const checks = await openChecks(page);
  await expect(checks).toContainText('Add at least one step to run or share this workflow.');
  await expect(checks.getByLabel('Where will you run this?')).toBeHidden();
  await expect(barPlatform(page)).toBeVisible();
});

test('step cards cannot be dragged for now; steps still come from the palette by drag or click', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const cards = page.locator('.flow-card');
  await expect(cards).toHaveCount(4);
  for (const index of [0, 1, 2, 3]) {
    await expect(cards.nth(index)).toHaveAttribute('draggable', 'false');
  }
  expect(
    await cards
      .first()
      .locator('.flow-card-main')
      .evaluate((el) => getComputedStyle(el).cursor),
  ).not.toBe('grab');
  await expect(page.locator('.palette-btn').first()).toHaveAttribute('draggable', 'true');
});

// Moving a step by dragging its card is switched off in App.tsx (STEP_DRAG_ENABLED). This test
// covers it and runs again when that switch is turned back on.
test.skip('a step card can be dragged to another slot: it keeps its settings, a line says where it went, and Undo puts it back', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const cards = page.locator('.flow-card');
  const names = () => page.locator('.flow-card .flow-name').allInnerTexts();
  const original = ['Generate premises', 'Choose a premise', 'Write the story', 'Edit the story'];
  expect(await names()).toEqual(original);

  // A card says it can be picked up
  const edit = page.locator('.flow-card', { hasText: 'Edit the story' });
  await expect(edit).toHaveAttribute('draggable', 'true');
  expect(await edit.locator('.flow-card-main').evaluate((el) => getComputedStyle(el).cursor)).toBe(
    'grab',
  );

  // In the air: the card dims, the flow shows the slots it can go to, and the slots that would
  // put it back where it is (beside itself, and the end for the last step) are not offered
  const first = await cards.nth(0).boundingBox();
  const second = await cards.nth(1).boundingBox();
  const gapX = first.x + first.width / 2;
  const gapY = (first.y + first.height + second.y) / 2;
  const slots = page.locator('.flow-insert');
  await edit.locator('.flow-name').hover();
  await page.mouse.down();
  await page.mouse.move(gapX, gapY, { steps: 8 });
  await page.mouse.move(gapX + 1, gapY + 1);
  await expect(edit).toHaveClass(/is-moving/);
  await expect(slots.nth(0)).toBeVisible();
  await expect(slots.nth(0)).toHaveClass(/drop-over/);
  await expect(slots.nth(1)).toBeVisible();
  await expect(slots.nth(2)).toBeHidden();
  await expect(page.locator('[data-drop-slot="end"]')).toBeHidden();
  await expect(page.locator('[data-drop-slot="start"]')).toBeVisible();
  await page.mouse.up();

  // Dropped: the same step, with its own wording, in its new place. The line says where it
  // went and what produces the result now; nothing is opened or selected for the user
  expect(await names()).toEqual([
    'Generate premises',
    'Edit the story',
    'Choose a premise',
    'Write the story',
  ]);
  await expect(cards.nth(1)).toContainText('Edit for clarity, continuity, and economy');
  await expect(cards).toHaveCount(4);
  await expect(page.locator('.flow-card.is-moving')).toHaveCount(0);
  await expect(page.locator('.flow-card.selected')).toHaveCount(0);
  const status = page.locator('.canvas-status');
  await expect(status).toContainText(
    'Moved Edit the story after Generate premises. Write the story now produces the final output.',
  );
  await expect(cards.nth(3)).toContainText('Final output');
  await expect(page.locator('.checks-chip')).toHaveText('Ready');

  // One Undo puts it back
  await status.getByRole('button', { name: 'Undo' }).click();
  expect(await names()).toEqual(original);
  await expect(cards.nth(3)).toContainText('Final output');

  // Onto another card: it goes straight after that step
  const premises = await cards.nth(0).boundingBox();
  await edit.locator('.flow-name').hover();
  await page.mouse.down();
  await page.mouse.move(premises.x + premises.width / 2, premises.y + premises.height / 2, {
    steps: 8,
  });
  await page.mouse.move(premises.x + premises.width / 2 + 1, premises.y + premises.height / 2 + 1);
  await expect(cards.nth(0)).toHaveClass(/drop-after/);
  await page.mouse.up();
  expect((await names())[1]).toBe('Edit the story');
  await undoButton(page).click();
  expect(await names()).toEqual(original);

  // A click is still a click: it opens the step
  await edit.locator('.flow-card-main').click();
  await expect(page.getByLabel('Step name')).toHaveValue('Edit the story');
  await page.keyboard.press('Escape');

  // Moving the step a check sends work back to below the check ends that loop, and says so
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(page.locator('.flow-label-gutter.retry')).toHaveCount(1);
  const explore = cards.nth(0);
  await page.locator('.flow-output-row').scrollIntoViewIfNeeded();
  await explore.scrollIntoViewIfNeeded();
  await explore.locator('.flow-name').hover();
  await page.mouse.down();
  const exploreBox = await explore.boundingBox();
  await page.mouse.move(exploreBox.x + exploreBox.width / 2 + 12, exploreBox.y + 30, { steps: 3 });
  const endSlot = page.locator('[data-drop-slot="end"]');
  await expect(endSlot).toBeVisible();
  await endSlot.hover();
  const endBox = await endSlot.boundingBox();
  await page.mouse.move(endBox.x + endBox.width / 2 + 1, endBox.y + endBox.height / 2 + 1);
  await expect(endSlot).toHaveClass(/drop-over/);
  await page.mouse.up();
  await expect(status).toContainText('It now produces the final output.');
  await expect(status).toContainText('Removed retry loop on');
  await expect(page.locator('.flow-label-gutter.retry')).toHaveCount(0);
  await status.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.flow-label-gutter.retry')).toHaveCount(1);

  // With one step there is nowhere to move it, so its card is not draggable
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');
  await placeFromPalette(page, 'Work alone');
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toHaveAttribute('draggable', 'false');
});

test('palette: a step type can be dragged onto a between-step drop bar or onto the end drop bar', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const palette = page.getByRole('navigation', { name: 'Add a step' });
  const slot = page.locator('.flow-insert').first();

  // Drop targets stay hidden at rest on desktop, appear wide while dragging, and light up under pointer
  await expect(slot).toBeHidden();
  const first = await page.locator('.flow-card').nth(0).boundingBox();
  const second = await page.locator('.flow-card').nth(1).boundingBox();
  const gapX = first.x + first.width / 2;
  const gapY = (first.y + first.height + second.y) / 2;

  const source = palette.getByRole('button', { name: 'Work apart' });
  await source.hover();
  await page.mouse.down();
  await page.mouse.move(gapX, gapY, { steps: 8 });
  // A second move over the slot is what makes the browser report the drag as being over it
  await page.mouse.move(gapX + 1, gapY + 1);
  await expect(slot).toBeVisible();
  await expect(slot).toHaveClass(/drop-over/);
  expect((await slot.boundingBox()).width).toBeGreaterThan(100);
  await page.mouse.up();

  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expectCardPattern(page.locator('.flow-card').nth(1), 'Work apart', {
    actors: '3',
    config: 'isolated',
    role: 'explore',
  });
  await expectCardPattern(page.locator('.flow-card.selected'), 'Work apart');
  await expect(page.locator('.flow-unread')).toHaveCount(0);
  await expect(page.locator('.flow-insert').first()).toBeHidden();

  // Onto the end drop bar (between the last step and Output): the new step becomes the final output
  const endSlot = page.locator('[data-drop-slot="end"]');
  await expect(endSlot).toBeHidden();
  await page.locator('.flow-output-row').scrollIntoViewIfNeeded();
  const outsideCheck = palette.getByRole('button', { name: 'Outside check' });
  await outsideCheck.hover();
  const sourceBox = await outsideCheck.boundingBox();
  await page.mouse.down();
  await page.mouse.move(
    sourceBox.x + sourceBox.width / 2 + 12,
    sourceBox.y + sourceBox.height / 2,
    {
      steps: 3,
    },
  );
  await expect(endSlot).toBeVisible();
  await endSlot.hover();
  const target = await endSlot.boundingBox();
  await page.mouse.move(target.x + target.width / 2 + 1, target.y + target.height / 2 + 1);
  await expect(endSlot).toHaveClass(/drop-over/);
  await page.mouse.up();

  await expect(page.locator('.flow-card')).toHaveCount(6);
  await expectCardPattern(page.locator('.flow-card').last(), 'Outside check', {
    role: 'verify',
  });
  await expect(page.locator('.flow-card').last()).toContainText('Final output');
});

test('output node: the flow ends in the result, a step added at the end takes its connector, and it opens the output settings', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=write-a-story`);
  const node = page.locator('.flow-output');
  const wire = page.locator('.flow-wire-output');
  const cards = page.locator('.flow-card');
  const box = (locator) => locator.boundingBox();
  const wireEnds = () =>
    wire.evaluate((path) => {
      const origin = path.ownerSVGElement.getBoundingClientRect();
      const a = path.getPointAtLength(0);
      const b = path.getPointAtLength(path.getTotalLength());
      return {
        from: [a.x + origin.left, a.y + origin.top],
        to: [b.x + origin.left, b.y + origin.top],
      };
    });
  const near = (a, b) => Math.abs(a - b) <= 3;

  // On desktop the result sits straight below the final step with no "+ Add step" box interrupting the wire
  await expect(node).toHaveText('OutputFinished story');
  await expect(page.getByRole('button', { name: '+ Add step' })).toBeHidden();
  const inputNode = await box(page.locator('.flow-input'));
  const first = await box(cards.first());
  const last = await box(cards.last());
  let out = await box(node);
  expect(out.y).toBeGreaterThan(last.y + last.height);
  expect(
    Math.abs(out.y - (last.y + last.height) - (first.y - (inputNode.y + inputNode.height))),
  ).toBeLessThanOrEqual(4);
  let ends = await wireEnds();
  expect(near(ends.from[1], last.y + last.height)).toBe(true);
  expect(near(ends.from[0], last.x + last.width / 2)).toBe(true);
  expect(near(ends.to[1], out.y)).toBe(true);

  // A step placed after the last step goes between it and the node: the connector now leaves
  // the new step, so what became the result is on the page, and one line says that it moved
  const before = out.y;
  await placeFromPalette(page, 'Work alone');
  await expect(cards).toHaveCount(5);
  await expectCardPattern(cards.last(), 'Work alone', { actors: '1', role: 'develop' });
  await expect.poll(async () => (await box(node)).y).toBeGreaterThan(before);
  const added = await box(cards.last());
  await expect
    .poll(async () => near((await wireEnds()).from[1], added.y + added.height))
    .toBe(true);
  await expect(page.locator('.canvas-status')).toContainText(
    'Added Work alone after Edit the story. It now produces the final output.',
  );
  await expect(node).toHaveClass(/flash/);
  await expect(node).toBeInViewport();
  await page.keyboard.press('Escape');
  await undoButton(page).click();
  await expect(cards).toHaveCount(4);
  await expect(page.locator('.canvas-status')).toHaveText('');

  // Clicking the node opens what the workflow gives back; the settings left Workflow details
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await node.getByRole('button').click();
  const panel = page.getByRole('complementary', { name: 'Workflow output' });
  await expect(panel).toBeVisible();
  await expect(node).toHaveClass(/selected/);
  await expect(panel.getByRole('heading')).toHaveText('What the workflow gives back');
  const name = panel.getByLabel('Final output name');
  await expect(name).toHaveValue('Finished story');
  await name.fill('Manuscript');
  await expect(node).toHaveText('OutputManuscript');

  // Choosing an earlier step as the result sends the connector round the steps after it,
  // down the right-hand side, and into the node from the right
  await panel.getByLabel('Output step').selectOption({ label: '2. Choose a premise' });
  await expect(cards.nth(1)).toContainText('Final output');
  const second = await box(cards.nth(1));
  out = await box(node);
  await expect
    .poll(async () => near((await wireEnds()).from[0], second.x + second.width))
    .toBe(true);
  ends = await wireEnds();
  expect(ends.from[1]).toBeGreaterThan(second.y);
  expect(ends.from[1]).toBeLessThan(second.y + second.height);
  expect(near(ends.to[0], out.x + out.width)).toBe(true);
  expect(near(ends.to[1], out.y + out.height / 2)).toBe(true);
  // …clear of every card it passes
  const path = await wire.getAttribute('d');
  const gutterX = Math.max(...[...path.matchAll(/[ML] ([\d.]+) /g)].map((m) => Number(m[1])));
  for (let i = 2; i < 4; i++) {
    const card = await box(cards.nth(i));
    const origin = await page.locator('.flow').boundingBox();
    expect(origin.x + gutterX).toBeGreaterThan(card.x + card.width);
  }

  // Escape closes the panel; selecting a step leaves the node unselected
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary')).toHaveCount(0);
  await expect(node).not.toHaveClass(/selected/);

  // On a phone the node is there too, inside the page's width
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(node).toHaveText('OutputProof or gap report');
  out = await box(node);
  expect(out.x).toBeGreaterThanOrEqual(0);
  expect(out.x + out.width).toBeLessThanOrEqual(390);
  await expect(wire).toHaveCount(1);
});

test('cards, workflow brief, and input node: split Pattern vs. Task panes with category roles and above-the-fold overview', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const cards = page.locator('.flow-card');
  await expect(cards).toHaveCount(4);

  // Unified Workflow Start Card holds title, description, run scale, example link, and integrated Input dock
  const brief = page.locator('.flow-brief');
  await expect(brief).toBeVisible();
  await expect(brief.locator('.flow-brief-title')).toHaveText('Write a story');
  await expect(brief).toContainText('4 steps');
  await expect(brief).toContainText('4 agent runs');
  const exampleBtn = brief.getByRole('button', { name: 'See example output' });
  await expect(exampleBtn).toBeVisible();
  await expect(brief.locator('.flow-input')).toBeVisible();
  await expect(page.locator('.flow-step-num')).toHaveCount(0);

  // Horizontal split card: left tinted Pattern pane (icon, pattern name, actor count, config; no step #)
  // separated from right white Task body (step name + up to 2 lines of prompt)
  const first = cards.first();
  await expect(first.locator('.flow-name')).toHaveText('Generate premises');
  await expect(first.locator('.flow-sym')).toHaveAttribute('data-icon', 'unusual');
  await expectCardPattern(first, 'Sample diverse ideas', {
    actors: '1',
    config: '5 options',
    role: 'explore',
  });
  const patternBox = await first.locator('.flow-card-pattern').boundingBox();
  const bodyBox = await first.locator('.flow-card-body').boundingBox();
  expect(patternBox.x + patternBox.width).toBeLessThanOrEqual(bodyBox.x + 1);
  expect(patternBox.width / (patternBox.width + bodyBox.width)).toBeLessThan(0.3);
  const task = first.locator('.flow-task');
  const taskLines = await task.evaluate(
    (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
  );
  expect(taskLines).toBeLessThan(2.5);
  await expect(page.locator('.flow')).not.toContainText('Reads:');
  await expect(cards.nth(1).locator('.flow-sym')).toHaveAttribute('data-icon', 'choose');
  await expectCardPattern(cards.nth(1), 'Choose', {
    actors: '1',
    config: 'winner only',
    role: 'converge',
  });
  await expect(cards.nth(3).locator('.flow-sym')).toHaveAttribute('data-icon', 'single');
  await expectCardPattern(cards.nth(3), 'Work alone', {
    actors: '1',
    config: 'fresh context',
    role: 'develop',
  });
  await expect(cards.nth(3)).toContainText('Final output');
  for (const height of await cards.evaluateAll((els) => els.map((el) => el.offsetHeight))) {
    expect(height).toBeLessThanOrEqual(128);
  }

  // The input node names the input. Topic goes to chosen steps: a connector to the first
  // step, and a chip on the later step that also reads it. The step that does not, has none
  const node = page.locator('.flow-input');
  await expect(node).toHaveText('InputTopic');
  await expect(page.locator('.flow-wire-input')).toHaveCount(1);
  await expect(cards.nth(2).locator('.flow-chip')).toHaveText('+ Topic');
  await expect(page.locator('.flow-chip')).toHaveCount(1);

  // Selecting the node opens the inputs in the right panel
  await node.getByRole('button').click();
  const panel = page.getByRole('complementary', { name: 'Workflow inputs' });
  await expect(panel.getByRole('heading', { name: 'What the user gives it' })).toBeVisible();
  await expect(panel.getByLabel('Input name')).toHaveValue('Topic');
  await expect(node).toHaveClass(/selected/);

  // Giving the input to every step says so on the node and removes the chip
  await panel.getByRole('checkbox', { name: 'Give this to every step' }).check();
  await expect(node).toHaveText('InputTopic · given to every step');
  await expect(page.locator('.flow-chip')).toHaveCount(0);
  await undoButton(page).click();
  await expect(page.locator('.flow-chip')).toHaveCount(1);

  // A second input gets its own line and defaults to shared: false (for private/holdout inputs)
  await panel.getByRole('button', { name: '+ Add input' }).click();
  await expect(node.locator('.flow-input-line')).toHaveCount(2);
  await expect(node).toContainText('Inputs');
  await expect(
    panel.getByRole('checkbox', { name: 'Give this to every step' }).nth(1),
  ).not.toBeChecked();
  await panel.getByLabel('Input name').first().fill('Subject');
  await expect(node.locator('.flow-input-line').first()).toHaveText('Subject');
  await expect(cards.nth(2).locator('.flow-chip')).toHaveText('+ Subject');

  // Selecting a step takes the panel over; Escape closes it
  await cards.first().locator('.flow-card-main').click();
  await expect(panel).toHaveCount(0);
  await expect(node).not.toHaveClass(/selected/);

  // A workflow whose input goes to every step: one line that says so, and no chips
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(page.locator('.flow-input')).toHaveText('InputProblem · given to every step');
  await expect(page.locator('.flow-chip')).toHaveCount(0);
  await expectCardPattern(page.locator('.flow-card').nth(2), 'Outside check', {
    actors: '1',
    config: 'max 1 retry',
    role: 'verify',
  });
  // An outside check shows its acceptance rule
  await expect(page.locator('.flow-card').nth(2).locator('.flow-task')).toContainText(
    'Accept only a complete, sound proof',
  );

  // Two steps in the first row each get a connector from the node
  const twoFirstRow = {
    schemaVersion: 3,
    id: 'two-first-row',
    name: 'Two first row',
    description: 'Two independent first-row steps.',
    inputs: [{ id: 'topic', name: 'Topic', sample: 'x', shared: true, required: true }],
    outputName: 'Out',
    outputStepId: 'm',
    steps: [
      { id: 'a', kind: 'single', name: 'Left', task: 'Do left.', inputs: ['$input:topic'] },
      { id: 'b', kind: 'single', name: 'Right', task: 'Do right.', inputs: ['$input:topic'] },
      { id: 'm', kind: 'single', name: 'Merge', task: 'Merge.', inputs: ['a', 'b'] },
    ],
  };
  const encodedTwo = Buffer.from(JSON.stringify(twoFirstRow), 'utf8').toString('base64url');
  await page.goto(`${baseUrl}/#s=${encodedTwo}`);
  await expect(page.locator('.flow-wire-input')).toHaveCount(2);
});

test('examples: offered while a step’s wording is untouched, then moved under Advanced', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await placeFromPalette(page, 'Work apart');
  const panel = page.getByRole('complementary', { name: 'Step settings' });
  const picker = panel.getByLabel('Start from an example');
  const task = panel.getByLabel('What should each isolated agent do?');

  // A new step offers its type's examples above the name and the task
  await expect(picker).toBeVisible();
  await expect(picker.locator('option')).toHaveText([
    'Choose an example…',
    'Specialist angles',
    'Competing approaches',
  ]);
  const [pickerBox, nameBox] = [
    await picker.boundingBox(),
    await panel.getByLabel('Step name').boundingBox(),
  ];
  expect(pickerBox.y).toBeLessThan(nameBox.y);

  // One example, then another: the picker stays, and the second replaces the first whole
  await picker.selectOption({ label: 'Specialist angles' });
  await expect(panel.getByLabel('Step name')).toHaveValue('Review from angles');
  await expect(panel.getByLabel(/Give each agent a different angle/)).toHaveValue(
    /What already works/,
  );
  await expect(picker).toBeVisible();
  await expect(picker).toHaveValue('angles');
  await picker.selectOption({ label: 'Competing approaches' });
  await expect(panel.getByLabel('Step name')).toHaveValue('Explore approaches');
  await expect(panel.getByLabel(/Give each agent a different angle/)).toHaveValue('');
  await expect(picker).toHaveValue('competing');
  await expect(page.locator('.flow-card.selected')).toContainText('Explore approaches');

  // Applying an example is one undo step
  await undoButton(page).click();
  await expect(panel.getByLabel('Step name')).toHaveValue('Review from angles');
  await expect(picker).toHaveValue('angles');

  // A setting that is not wording leaves the picker at the top while detaching the exact preset match
  await panel.getByLabel('Number of agents').fill('5');
  await expect(picker).toBeVisible();
  await expect(picker).toHaveValue('');

  // Once the task is the author's own, the picker moves under Advanced, so an example never
  // replaces their words unasked
  await task.fill('Read the draft as a first-time reader would.');
  await expect(picker).toBeHidden();
  await openAdvanced(page);
  await expect(picker).toBeVisible();
  await expect(picker.locator('option').first()).toHaveText('Replace this step’s wording with…');
  // Undoing the edit brings it back to the top
  await undoButton(page).click();
  await expect(picker).toHaveValue('');
  expect((await picker.boundingBox()).y).toBeLessThan(
    (await panel.getByLabel('Step name').boundingBox()).y,
  );

  // Editing the angles counts as the author's wording too, and so does an acceptance rule
  await panel.getByLabel(/Give each agent a different angle/).fill('Only one angle.');
  await expect(picker.locator('option').first()).toHaveText('Replace this step’s wording with…');
  await placeFromPalette(page, 'Outside check');
  await expect(picker.locator('option').first()).toHaveText('Choose an example…');
  await panel.getByLabel('What must be true to accept?').fill('Accept only if it reads well.');
  await expect(picker.locator('option').first()).toHaveText('Replace this step’s wording with…');
});

test('phone: no rail; the "+" in the flow opens the 10 patterns across 4 roles as a bottom sheet', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(baseUrl);
  await expect(page.getByRole('navigation', { name: 'Add a step' })).toBeHidden();
  expect((await page.locator('.workspace').boundingBox()).width).toBe(390);
  // On a phone (no rail), both inline "+" buttons and "+ Add step" stay visible
  await expect(page.getByRole('button', { name: '+ Add step' })).toBeVisible();

  await page
    .getByRole('button', { name: 'Insert a step between Generate premises and Choose a premise' })
    .click();
  const sheet = page.getByRole('dialog', { name: 'Add a step' });
  await expect(sheet.locator('.step-menu-title')).toHaveText([
    'Suggested next',
    'Explore options',
    'Develop the work',
    'Converge on one',
    'Verify the result',
  ]);
  // After Sample diverse ideas (competing candidates), compact Suggested next pills offer Choose, Ask me, Work together
  await expect(sheet.locator('.step-menu-pill')).toHaveText(['Choose', 'Ask me', 'Work together']);
  // Zero duplicate data-pattern attributes inside the menu
  await expect(sheet.locator('[data-pattern="choose"]')).toHaveCount(1);
  await expect(sheet).not.toContainText('Use when');
  await expect(sheet).not.toContainText('Start from');
  const box = await sheet.boundingBox();
  expect(box.x).toBe(0);
  expect(box.width).toBe(390);
  expect(Math.round(box.y + box.height)).toBe(800);
  await sheet.locator('.step-menu-main[data-pattern="unusual-options"]').click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expect(page.locator('.flow-card').nth(1).locator('.flow-sym')).toHaveAttribute(
    'data-icon',
    'unusual',
  );

  // A blank workflow has no rail to point at and stays calm (no red warning icon by the title)
  await page.getByRole('complementary').getByRole('button', { name: 'Close' }).click();
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');
  await expect(page.getByRole('button', { name: 'This workflow has a problem' })).toHaveCount(0);
  await expect(page.locator('.flow-empty-hint')).toHaveText('Add your first step.', {
    useInnerText: true,
  });
  await page.getByRole('button', { name: '+ Add step' }).click();
  await sheet.locator('.step-menu-main[data-pattern="work-alone"]').click();
  await expect(page.locator('.flow-card')).toHaveCount(1);
});

/** A mocked two-workflow repository, with the second workflow under a group heading. */
async function mockRepo(page) {
  const indexJson = JSON.stringify({
    schemaVersion: 3,
    name: 'Mock Repo Catalog',
    description: 'Two workflows',
    workflows: [
      { id: 'wf-one', name: 'Workflow One', description: 'First', path: 'wf-one', revision: 'a1' },
      {
        id: 'wf-two',
        name: 'Workflow Two',
        description: 'Second',
        path: 'wf-two',
        revision: 'b2',
        group: 'Experiments',
      },
    ],
  });
  const workflow = (id, name) =>
    JSON.stringify({
      schemaVersion: 3,
      id,
      name,
      description: `${name} for tests`,
      inputs: [{ id: 'topic', name: 'Topic', sample: 'A bear', shared: false, required: true }],
      outputName: 'Result',
      outputStepId: 's1',
      steps: [
        {
          id: 's1',
          kind: 'single',
          name: 'Draft',
          outputMode: 'single',
          task: 'Write something short.',
          inputs: ['$input:topic'],
          outputLabel: 'Result',
        },
      ],
    });
  await page.route('https://raw.githubusercontent.com/**', async (route) => {
    const url = route.request().url();
    const json = (body) => route.fulfill({ status: 200, contentType: 'application/json', body });
    if (url.endsWith('/alice/mock-systems/main/index.json')) return json(indexJson);
    if (url.endsWith('/alice/mock-systems/main/wf-one/system.json')) {
      return json(workflow('wf-one', 'Workflow One'));
    }
    if (url.endsWith('/alice/flows/dev/write-a-story/system.json')) {
      return json(workflow('write-a-story', 'Story From A Link'));
    }
    return route.fulfill({ status: 404, body: 'Not found' });
  });
}

test('authoring from blank: named in the title, folder name follows the name, angles in view, input reaches every step', async ({
  page,
}) => {
  await page.goto(baseUrl);
  await chooseFromMenu(page, 'New blank workflow');

  // No alarm and no text to delete before a step exists; the title is ready to be typed
  await expect(page.locator('.checks-chip')).toHaveText('Not ready');
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
  await expect(page.getByRole('complementary')).toHaveCount(0);
  const name = page.getByLabel('Workflow name');
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('');
  await expect(name).toHaveAttribute('placeholder', 'Untitled workflow');

  // Naming the workflow names its folder, until the folder name is edited by hand
  await name.fill('Improve a blog post draft');
  await name.press('Enter');
  await expect(heading(page, 'Improve a blog post draft')).toBeVisible();
  const details = await openDetails(page);
  await expect(details.getByLabel('Workflow name')).toHaveCount(0);
  await expect(details.getByLabel('One-line description')).toHaveValue('');
  await openAdvanced(page);
  const folder = page.getByLabel('Folder name');
  await expect(folder).toHaveValue('improve-a-blog-post-draft');
  // The output's settings live on the output node, not here
  await expect(details.getByLabel('Final output name')).toHaveCount(0);
  await expect(details.getByLabel('Output step')).toHaveCount(0);
  await folder.fill('my-folder');
  await folder.blur();
  await renameWorkflow(page, 'Improve a post');
  await expect(folder).toHaveValue('my-folder');

  // Emptying the name keeps a valid workflow: the default name is stored and shown
  await renameWorkflow(page, '');
  await expect(heading(page, 'Untitled workflow')).toBeVisible();
  await renameWorkflow(page, 'Improve a post');

  // The angles example shows its angles straight away; Enter starts a new one, and the number
  // of agents keeps up
  await placeFromPalette(page, 'Work apart');
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  const example = inspector.getByLabel('Start from an example');
  await example.selectOption({ label: 'Specialist angles' });
  const angles = inspector.getByLabel(/Give each agent a different angle/);
  await expect(angles).toBeVisible();
  await expect(angles).toHaveValue(/What already works/);
  await angles.focus();
  await angles.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
  await angles.press('Enter');
  await angles.pressSequentially('Tone and voice.');
  await expect(inspector.getByLabel('Number of agents')).toHaveValue('4');
  await expectCardPattern(page.locator('.flow-card').first(), 'Work apart', {
    actors: '4',
    config: '4 angles · isolated',
    role: 'explore',
  });

  // A later step still sees what the user supplied, and the final output is named once.
  // Each new step goes after the one that is selected, which is the one just added
  await placeFromPalette(page, 'Work alone');
  await example.selectOption({ label: 'Draft from brief' });
  await expect(inspector.getByRole('checkbox', { name: /Topic/ })).toBeChecked();
  await placeFromPalette(page, 'Outside check');
  await example.selectOption({ label: 'Verify against source' });
  await expect(page.locator('.flow-card .flow-name')).toHaveText([
    'Review from angles',
    'Write draft',
    'Verify source',
  ]);
  await inspector
    .getByLabel('What must be true to accept?')
    .fill('Accept only if every claim matches the draft.');
  await expect(page.locator('.flow-card').last()).toContainText(
    'Accept only if every claim matches the draft.',
  );
  await openAdvanced(page);
  const outLabel = inspector.getByLabel('Name of this step’s output');
  await outLabel.fill('');
  await outLabel.pressSequentially('Verified post');

  // A workflow that is not on GitHub copies the full prompt and offers nothing else
  const run = await openRun(page);
  await expect(run.locator('.run-what')).toHaveCount(0);
  const prompt = await openPromptPreview(page);
  await expect(prompt).toContainText('forward the verified `Draft` as `Verified post`');
  // Avoids "verified Verified post" stutter
  await expect(prompt).toContainText('present **Verified post**');
  await expect(prompt).not.toContainText('verified **Verified post**');
  await expect(prompt).not.toContainText('owner, and date');
  expect(await prompt.innerText()).not.toContain('\n\n\n');

  // The dialog is wide enough to read the prompt in place
  expect((await prompt.boundingBox()).width).toBeGreaterThan(600);
  await page.keyboard.press('Escape');
  await expect(run).toHaveCount(0);

  // The draft is still there after a reload, and so is its name
  await page.reload();
  await expect(heading(page, 'Improve a post')).toBeVisible();
});

test('a draft left with an empty step name is not lost on reload', async ({ page }) => {
  await page.goto(baseUrl);
  const details = await openDetails(page);
  await details.getByLabel('One-line description').fill('An edit that must survive');
  await page.locator('.flow-card-main', { hasText: 'Generate premises' }).click();
  await page.getByLabel('Step name').fill('');
  await expect(page.locator('.checks-chip')).toHaveText('1 problem to fix');
  await page.reload();
  await expect(page.locator('.edited-chip')).toContainText('Edited');
  await expect(page.locator('.checks-chip')).toHaveText('1 problem to fix');
  await expect((await openDetails(page)).getByLabel('One-line description')).toHaveValue(
    'An edit that must survive',
  );
});

test('a row with more steps than fit scrolls the whole flow instead of wrapping', async ({
  page,
}) => {
  // Five-step workflow with a three-wide middle row and labeled connectors
  const threeWide = {
    schemaVersion: 3,
    id: 'three-wide',
    name: 'Three wide',
    description: 'Three parallel branches.',
    inputs: [{ id: 'topic', name: 'Topic', sample: 'x', shared: false, required: true }],
    outputName: 'Out',
    outputStepId: 'm',
    steps: [
      {
        id: 'a',
        kind: 'single',
        name: 'Alpha',
        task: 'Do the thing for Alpha.',
        inputs: ['$input:topic'],
        outputLabel: 'Alpha out',
      },
      {
        id: 'b',
        kind: 'single',
        name: 'Bravo',
        task: 'Do the thing for Bravo.',
        inputs: ['a'],
        outputLabel: 'Bravo out',
      },
      {
        id: 'c',
        kind: 'single',
        name: 'Charlie',
        task: 'Do the thing for Charlie.',
        inputs: ['a'],
        outputLabel: 'Charlie out',
      },
      {
        id: 'd',
        kind: 'single',
        name: 'Delta',
        task: 'Do the thing for Delta.',
        inputs: ['a'],
        outputLabel: 'Delta out',
      },
      {
        id: 'm',
        kind: 'single',
        name: 'Merge',
        task: 'Do the thing for Merge.',
        inputs: ['b', 'c', 'd'],
        outputLabel: 'Merge out',
      },
    ],
  };
  const encoded = Buffer.from(JSON.stringify(threeWide), 'utf8').toString('base64url');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(`${baseUrl}/#s=${encoded}`);
  await expect(page.locator('.flow-card')).toHaveCount(5);

  // At phone width the three parallel cards stay on one line, no label overlaps a card,
  // and the flow scrolls sideways without widening the page
  await expect
    .poll(async () => {
      const tops = await page
        .locator('.flow-row')
        .nth(1)
        .locator('.flow-card')
        .evaluateAll((cards) => cards.map((card) => Math.round(card.getBoundingClientRect().top)));
      return new Set(tops).size;
    })
    .toBe(1);
  const overlapStats = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.flow-card')].map((el) =>
      el.getBoundingClientRect(),
    );
    const labels = [...document.querySelectorAll('.flow-label')].map((el) =>
      el.getBoundingClientRect(),
    );
    let hits = 0;
    for (const l of labels) {
      for (const c of cards) {
        if (
          Math.min(l.right, c.right) - Math.max(l.left, c.left) > 1 &&
          Math.min(l.bottom, c.bottom) - Math.max(l.top, c.top) > 1
        ) {
          hits++;
        }
      }
    }
    return { labelCount: labels.length, hits };
  });
  expect(overlapStats.labelCount).toBeGreaterThan(0);
  expect(overlapStats.hits).toBe(0);
  const scroller = page.locator('.flow-scroll');
  expect(await scroller.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

test('right panel: absent until something is selected; basics first, inputs always visible, the rest under Advanced', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes`);
  const anyPanel = page.getByRole('complementary');
  await expect(anyPanel).toHaveCount(0);
  // With no panel the flow has the whole window beside the step palette
  const rail = (await page.getByRole('navigation', { name: 'Add a step' }).boundingBox()).width;
  const canvasWidth = (await page.locator('.workspace').boundingBox()).width;
  expect(canvasWidth).toBe(1500 - rail);

  await page.locator('.flow-card-main', { hasText: 'Verify minutes' }).click();
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await expect(inspector).toBeVisible();
  expect((await page.locator('.workspace').boundingBox()).width).toBeLessThan(canvasWidth);

  // The title is a breadcrumb back to the workflow
  const title = inspector.getByRole('heading', { level: 2 });
  await expect(title).toContainText('Prepare meeting minutes');
  await expect(title).toContainText('Verify minutes');

  // Name, acceptance criterion, retry controls, and what the step sees (no top-level morph dropdown)
  await expect(inspector.getByLabel('Step name')).toBeVisible();
  await expect(inspector.getByLabel('How to check')).toHaveCount(0);
  await expect(inspector.getByLabel('What must be true to accept?')).toBeVisible();
  await expect(inspector.getByLabel('If rejected, send back to')).toHaveValue('draft');
  await expect(inspector.getByLabel('Max retries')).toHaveValue('1');
  // The reviewer's custom procedure and Change step type are expert settings under Advanced
  await expect(inspector.getByLabel('Custom review procedure (optional)')).toBeHidden();
  await expect(inspector.getByText('What this step sees')).toBeVisible();
  await expect(inspector.getByRole('checkbox', { name: /Draft minutes/ })).toBeChecked();

  // This step has wording of its own, so examples wait under Advanced with the other expert settings
  await expect(inspector.getByLabel('Start from an example')).toBeHidden();
  await expect(inspector.getByLabel('Number of outside reviewers')).toBeHidden();
  await inspector.getByText('Advanced', { exact: true }).click();
  await expect(inspector.getByLabel('Change step type')).toHaveValue('outside-check');
  await expect(inspector.getByLabel('Number of outside reviewers')).toBeVisible();
  await expect(inspector.getByLabel('Start from an example')).toBeVisible();
  await expect(inspector.getByLabel('Name of this step’s output')).toHaveValue('Verified minutes');
  await expect(inspector.getByLabel('Custom review procedure (optional)')).toBeVisible();
  await expect(inspector.getByText('Instructions this step will be given')).toBeVisible();
  // No second task box unless a loaded workflow already carries an override
  await expect(inspector.getByText('Replace the task wording')).toHaveCount(0);

  // Advanced stays open while moving between steps
  await page.locator('.flow-card-main', { hasText: 'Extract separately' }).click();
  await expect(inspector.getByLabel('How work is split')).toHaveCount(0);
  await expect(inspector.getByLabel('Change step type')).toHaveValue('work-apart');
  await expect(inspector.getByLabel('Name of this step’s output')).toBeVisible();

  // A number can be typed digit by digit, and is brought into range when the field is left
  const agents = inspector.getByLabel('Number of agents');
  await agents.fill('');
  await agents.pressSequentially('12');
  await expect(agents).toHaveValue('12');
  await expectCardPattern(
    page.locator('.flow-card', { hasText: 'Extract separately' }),
    'Work apart',
    {
      actors: '12',
      config: '3 angles · isolated',
      role: 'explore',
    },
  );
  await agents.fill('99');
  await agents.blur();
  await expect(agents).toHaveValue('32');

  // The breadcrumb goes to the workflow's own details, which no longer hold the name
  await inspector.getByRole('button', { name: 'Prepare meeting minutes' }).click();
  const details = page.getByRole('complementary', { name: 'Workflow details' });
  await expect(details).toBeVisible();
  await expect(details.getByLabel('Workflow name')).toHaveCount(0);
  await expect(details.getByLabel('One-line description')).toBeVisible();
  // The inputs have their own node in the flow, so they are not repeated here
  await expect(details.getByText('What the user gives it')).toHaveCount(0);

  // The panel closes on its own button, on Escape, and on a click on the empty canvas
  await details.getByRole('button', { name: 'Close' }).click();
  await expect(anyPanel).toHaveCount(0);
  await page.locator('.flow-card-main').first().click();
  await expect(inspector).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(anyPanel).toHaveCount(0);
  await page.locator('.flow-card-main').first().click();
  await expect(inspector).toBeVisible();
  await page.locator('.flow-scroll').click({ position: { x: 12, y: 12 } });
  await expect(anyPanel).toHaveCount(0);

  // Below about 1100px the panel overlays the canvas as a drawer
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.locator('.flow-card-main').first().click();
  await expect(inspector).toBeVisible();
  expect((await page.locator('.workspace').boundingBox()).width).toBe(1000 - rail);
  expect((await inspector.boundingBox()).x).toBeGreaterThan(600);
});

test('Open takes one pasted link; dialogs take focus, close on Escape and give focus back', async ({
  page,
}) => {
  await mockRepo(page);
  await page.goto(baseUrl);
  const title = page.locator('.title-switch');
  await chooseFromMenu(page, 'Load your own…');
  const dialog = page.getByRole('dialog', { name: 'Load your own workflow' });
  const link = dialog.getByLabel('GitHub link, or owner/repo');
  await expect(link).toBeFocused();
  await expect(dialog.getByLabel('Branch or commit')).toBeHidden();
  await expect(dialog).not.toContainText('raw.githubusercontent.com');

  // The page behind is inert, so Tab never reaches a control outside the dialog. (Between
  // laps focus may rest on the browser's own controls, which the page reports as <body>.)
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    const stayedOut = await page.evaluate(() => {
      const active = document.activeElement;
      return !active || active === document.body || Boolean(active.closest('dialog'));
    });
    expect(stayedOut).toBe(true);
  }

  // Focus goes back to the title, whose menu the dialog was opened from
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(title).toBeFocused();

  // One pasted link carries the repository, the branch and the folder
  await chooseFromMenu(page, 'Load your own…');
  await link.fill('https://github.com/alice/flows/tree/dev/write-a-story');
  await expect(dialog).toContainText('Opens alice/flows › dev › write-a-story.');
  await dialog.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(heading(page, 'Story From A Link')).toBeVisible();
  const params = new URL(page.url()).searchParams;
  expect(params.get('repo')).toBe('alice/flows');
  expect(params.get('ref')).toBe('dev');
  expect(params.get('path')).toBe('write-a-story');
});

test('top bar: the tool is named, the workflow picker is labelled "System", and "Load your own…" opens the dialog; the extras give way on a narrower window', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(baseUrl);
  const bar = page.locator('.studio-header');
  await expect(bar.locator('.brand-name')).toHaveText('Agent Systems Studio');
  // The logo is the Agent Sciences mark, white on a green tile, with no letter in it
  const mark = bar.locator('.brand-mark');
  await expect(mark).toHaveText('');
  await expect(mark.locator('svg path')).toHaveCount(1);
  expect(
    await mark.evaluate((el) => [
      getComputedStyle(el).backgroundColor,
      getComputedStyle(el.querySelector('svg')).fill,
    ]),
  ).toEqual(['rgb(0, 77, 42)', 'rgb(255, 255, 255)']);
  const [tile, glyph] = [await mark.boundingBox(), await mark.locator('svg').boundingBox()];
  expect(Math.abs(tile.x + tile.width / 2 - (glyph.x + glyph.width / 2))).toBeLessThan(0.75);
  expect(Math.abs(tile.y + tile.height / 2 - (glyph.y + glyph.height / 2))).toBeLessThan(0.75);
  // The tab's icon is the same mark on the same tile, served beside the page
  const icon = page.locator('link[rel="icon"]');
  await expect(icon).toHaveAttribute('type', 'image/svg+xml');
  const iconUrl = await icon.evaluate((el) => el.href);
  expect(iconUrl).toBe(new URL('favicon.svg', baseUrl).href);
  const iconFile = await page.request.get(iconUrl);
  expect(iconFile.ok()).toBe(true);
  expect(iconFile.headers()['content-type']).toContain('image/svg+xml');
  const iconSvg = await iconFile.text();
  expect(iconSvg).toContain('fill="#004d2a"');
  expect(iconSvg).toContain('d="M283 0l135 233h-79l-56-97-56 97h-79z');
  // The open workflow is drawn as a control: bordered, with the name and a chevron inside. Its
  // label, "System", stands outside to the left, set like "Run on" at the other end of the bar
  const picker = bar.locator('.title-switch');
  await expect(picker).toHaveText('Write a story');
  await expect(picker.locator('svg')).toHaveCount(1);
  const label = bar.locator('.title-label');
  await expect(label).toHaveText('System');
  const [labelBox, pickerBox] = [await label.boundingBox(), await picker.boundingBox()];
  expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(pickerBox.x);
  const runOn = bar.getByText('Run on', { exact: true });
  const type = (el) => getComputedStyle(el).fontSize + getComputedStyle(el).color;
  expect(await label.evaluate(type)).toBe(await runOn.evaluate(type));
  await expect(heading(page, 'Write a story')).toHaveText('Write a story');
  expect(await picker.evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth))).toBe(1);
  await picker.click();
  await expect(page.locator('.title-menu')).toBeVisible();
  await page.keyboard.press('Escape');

  // Bringing in a workflow of your own has a button of its own, and the same name in the menu
  await bar.getByRole('button', { name: 'Load your own…' }).click();
  const load = page.getByRole('dialog', { name: 'Load your own workflow' });
  await expect(load.getByLabel('GitHub link, or owner/repo')).toBeFocused();
  await load.getByRole('button', { name: 'Close' }).click();
  const menu = await openMenu(page);
  await expect(menu.locator('.menu-item-name').first()).toHaveText('Load your own…');
  await page.keyboard.press('Escape');

  // A long name on the longest platform still shows whole at a common laptop width
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`${baseUrl}/?starter=prepare-meeting-minutes`);
  await barPlatform(page).selectOption('free-single-chat');
  const name = page.locator('.title-text');
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // Narrower, the tool's name and the Load button go first (the mark and the menu remain),
  // then the two small labels; nothing runs off the bar
  for (const [width, shown] of [
    [1279, { name: false, load: false, labels: true }],
    [1100, { name: false, load: false, labels: false }],
  ]) {
    await page.setViewportSize({ width, height: 768 });
    await expect(bar.locator('.brand-name')).toBeHidden();
    await expect(bar.getByRole('button', { name: 'Load your own…' })).toBeHidden();
    await expect(bar.locator('.title-label')).toBeVisible({ visible: shown.labels });
    await expect(bar.getByText('Run on', { exact: true })).toBeVisible({ visible: shown.labels });
    await expect(barPlatform(page)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test('Share: a link to edit, or publishing to GitHub as ordered steps', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(baseUrl);
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');

  // Two choices, side by side
  const choices = dialog.locator('.share-choice');
  await expect(choices).toHaveCount(2);
  const [left, right] = [await choices.nth(0).boundingBox(), await choices.nth(1).boundingBox()];
  expect(Math.abs(left.y - right.y)).toBeLessThan(2);
  await expect(choices.nth(0)).toContainText('Share a link to edit');
  await expect(choices.nth(1)).toContainText('Publish to GitHub so anyone can run it from chat');

  // The link carries the workflow and opens Studio
  await choices.nth(0).getByRole('button', { name: 'Copy link' }).click();
  await expect(choices.nth(0).getByRole('status')).toHaveText('Link copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    'https://agent-sciences.github.io/builder/#z=',
  );

  // Publishing: where it will live, download, upload, share. Nothing downloads without a repo
  await choices.nth(1).getByRole('button', { name: 'Publish to GitHub' }).click();
  const steps = dialog.locator('.publish-steps > li');
  await expect(steps).toHaveCount(4);
  await expect(steps.nth(0)).toContainText('Say where it will live');
  await expect(steps.nth(1).getByRole('button', { name: 'Download .zip' })).toBeDisabled();
  await expect(steps.nth(1)).toContainText('Enter the repository first.');
  await expect(steps.nth(0).getByLabel('Branch')).toBeHidden();

  await steps.nth(0).getByLabel('Your GitHub repository').fill('alice/flows');
  await expect(steps.nth(0)).toContainText(
    'It will go in alice/flows, in a folder called write-a-story.',
  );
  // The upload link always points at the repository root; the folder is dragged onto it
  await expect(steps.nth(2).getByRole('link', { name: /upload page/ })).toHaveAttribute(
    'href',
    'https://github.com/alice/flows/upload/main',
  );
  await expect(steps.nth(2)).toContainText('drag the write-a-story folder onto it');
  await expect(steps.nth(3)).toContainText(
    'URL: https://raw.githubusercontent.com/alice/flows/main/write-a-story/README.md',
  );
  await expect(steps.nth(3)).toContainText('github.com/alice/flows/tree/main/write-a-story');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    steps.nth(1).getByRole('button', { name: 'Download .zip' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('write-a-story-for-github.zip');
  const zip = (await readFile(await download.path())).toString('latin1');
  for (const name of ['README.md', 'diagram.svg', 'system.json', 'example-run.md']) {
    expect(zip).toContain(`write-a-story/${name}`);
  }
  expect(zip).not.toContain('index.json');
});

test('Share regenerates index.json when publishing into a repository that is already loaded', async ({
  page,
}) => {
  await mockRepo(page);
  await page.goto(`${baseUrl}/?repo=alice/mock-systems&ref=main`);
  await expect(page.getByRole('heading', { name: 'Workflow One', level: 1 })).toBeVisible();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const steps = dialog.locator('.publish-steps > li');

  // Opened from a repository, so the steps are open and already say where it lives
  await expect(steps.nth(0).getByLabel('Your GitHub repository')).toHaveValue('alice/mock-systems');
  await expect(steps.nth(0)).toContainText(
    'This repository already lists 2 workflows; its list will be updated too.',
  );
  await expect(steps.nth(2)).toContainText('drag the wf-one folder and index.json onto it');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    steps.nth(1).getByRole('button', { name: 'Download .zip' }).click(),
  ]);
  const zip = (await readFile(await download.path())).toString('latin1');
  expect(zip).toContain('wf-one/system.json');
  expect(zip).toContain('index.json');
  // Both workflows are still listed, and the second keeps its group
  expect(zip).toContain('"id": "wf-two"');
  expect(zip).toContain('"group": "Experiments"');

  // A different repository has no list to update
  await steps.nth(0).getByLabel('Your GitHub repository').fill('bob/elsewhere');
  await expect(steps.nth(2)).not.toContainText('index.json');
});

test('title menu: one place to switch workflows, with a loaded repository above the starters', async ({
  page,
}) => {
  await mockRepo(page);
  await page.goto(`${baseUrl}/?repo=alice/mock-systems&ref=main`);
  await expect(heading(page, 'Workflow One')).toBeVisible();
  // There is no sidebar, and no Open button in the bar
  await expect(page.locator('.sidebar')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0);

  let menu = await openMenu(page);
  const repoList = menu.getByRole('group', { name: 'Mock Repo Catalog (alice/mock-systems)' });
  const starters = menu.getByRole('group', { name: 'Starter workflows' });

  // The repository's workflows use the same list, including a collapsible group
  await expect(repoList.locator('.menu-item[aria-current]')).toHaveText('Workflow One');
  await expect(repoList.locator('details.group-fold summary')).toHaveText('Experiments (1)');

  // The 5 practical starters are in the same menu, with The prover first
  await expect(starters.locator('.menu-item')).toHaveText([
    'The prover',
    'Write a story',
    'Prepare meeting minutes',
    'Create an image',
    'Review a draft',
  ]);
  await expect(starters.getByRole('button', { name: 'Write a story' })).toBeVisible();
  await expect(starters.getByRole('button', { name: 'Create an image' })).toBeVisible();
  await expect(starters.getByRole('button', { name: 'Review a draft' })).toBeVisible();

  // Each row is a name and nothing else
  await expect(starters.locator('.menu-item').nth(1)).toHaveText('Write a story');

  // Opening a starter keeps the repository in the menu
  await starters.getByRole('button', { name: 'Write a story' }).click();
  await expect(heading(page, 'Write a story')).toBeVisible();
  menu = await openMenu(page);
  await expect(repoList.getByRole('button', { name: 'Workflow One' })).toBeVisible();
  await expect(menu.locator('.menu-source')).toHaveCount(0);

  // The file actions follow the lists
  for (const name of ['New blank workflow', 'Load your own…', 'Workflow details']) {
    await expect(menu.getByRole('button', { name, exact: true })).toBeVisible();
  }
  await menu.getByRole('button', { name: 'Load your own…' }).click();
  await expect(page.getByRole('dialog', { name: 'Load your own workflow' })).toBeVisible();
});

test('small conventions: Escape closes the checks from anywhere; a click outside closes a menu; a failed copy opens the preview', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=prover`);
  const checks = await openChecks(page);
  await page.locator('.flow-card-main').first().focus();
  await page.keyboard.press('Escape');
  await expect(checks).toHaveCount(0);

  const menu = await openMenu(page);
  await page.locator('.flow-scroll').click({ position: { x: 480, y: 420 } });
  await expect(menu).toHaveCount(0);

  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error('blocked')) },
    });
  });
  await page.goto(`${baseUrl}/?system=write-a-story&run=1`);
  await expect(page.locator('.run-preview')).not.toHaveAttribute('open', '');
  await page.getByRole('button', { name: 'Copy prompt' }).click();
  await expect(page.getByText('Your browser blocked copying.')).toBeVisible();
  await expect(page.locator('.run-preview')).toHaveAttribute('open', '');
  await expect(page.getByLabel('Compiled prompt')).toBeVisible();
});

test('palette drag-and-drop: open canvas, start bar, and dropping onto a step card', async ({
  page,
}) => {
  await page.goto(baseUrl);
  const palette = page.getByRole('navigation', { name: 'Add a step' });

  // Dragging directly onto a step card highlights it ("Insert below") and inserts after it
  const source = palette.getByRole('button', { name: 'Outside check' });
  const card = page.locator('.flow-card[data-step-id="select"]');
  await source.hover();
  await page.mouse.down();
  const cardBox = await card.boundingBox();
  await page.mouse.move(cardBox.x + cardBox.width / 2, cardBox.y + cardBox.height / 2, {
    steps: 8,
  });
  await page.mouse.move(cardBox.x + cardBox.width / 2 + 1, cardBox.y + cardBox.height / 2 + 1);
  await expect(card).toHaveClass(/drop-after/);
  await page.mouse.up();

  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expectCardPattern(page.locator('.flow-card').nth(2), 'Outside check', {
    role: 'verify',
  });
  await expect(page.locator('.flow-unread')).toHaveCount(0);
  await undoButton(page).click();
  await expect(page.locator('.flow-card')).toHaveCount(4);

  // Dragging onto the start drop bar between Input and Row 1 prepends a new first step
  const startSource = palette.getByRole('button', { name: 'Work alone' });
  const startSlot = page.locator('[data-drop-slot="start"]');
  await startSource.hover();
  await page.mouse.down();
  // Move into the canvas first so dragstart fires and the start drop bar becomes active
  const firstCardBox = await page.locator('.flow-card').first().boundingBox();
  await page.mouse.move(firstCardBox.x + firstCardBox.width / 2, firstCardBox.y, { steps: 6 });
  const startBox = await startSlot.boundingBox();
  await page.mouse.move(startBox.x + startBox.width / 2, startBox.y + startBox.height / 2, {
    steps: 6,
  });
  await page.mouse.move(startBox.x + startBox.width / 2 + 1, startBox.y + startBox.height / 2 + 1);
  await expect(startSlot).toHaveClass(/drop-over/);
  await page.mouse.up();

  await expect(page.locator('.flow-card')).toHaveCount(5);
  await expectCardPattern(page.locator('.flow-card').first(), 'Work alone', { role: 'develop' });
  await expect(page.locator('.flow-unread')).toHaveCount(0);

  // On a blank workflow, dropping anywhere on the open canvas adds the first step
  const menu = await openMenu(page);
  await menu.getByRole('button', { name: 'New blank workflow' }).click();
  await expect(page.locator('.flow-card')).toHaveCount(0);
  const blankCanvas = page.locator('.flow-scroll');
  const canvasBox = await blankCanvas.boundingBox();
  const exploreBtn = palette.getByRole('button', { name: 'Work apart' });
  await exploreBtn.hover();
  await page.mouse.down();
  await page.mouse.move(canvasBox.x + canvasBox.width - 60, canvasBox.y + 320, { steps: 8 });
  await page.mouse.move(canvasBox.x + canvasBox.width - 59, canvasBox.y + 321);
  await expect(blankCanvas).toHaveClass(/canvas-drop-over/);
  await page.mouse.up();

  await expect(page.locator('.flow-card')).toHaveCount(1);
  await expectCardPattern(page.locator('.flow-card').first(), 'Work apart', {
    actors: '3',
    role: 'explore',
  });
});

test('example runs: view packaged examples from canvas and Run dialog, edit outputs, and persist across reloads', async ({
  page,
}) => {
  await page.goto(baseUrl);

  // Clicking "See example output" below the output node opens the recorded run with fresh metadata
  await page.getByRole('button', { name: 'See example output' }).click();
  const dialog = page.getByRole('dialog', { name: 'Example run: “Write a story”' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('A bear');
  await expect(dialog.locator('.example-meta')).toContainText('Claude Fable 5.2 High');
  await expect(dialog.locator('.example-stale')).toHaveCount(0);
  await expect(dialog.locator('.example-card-output')).toContainText('Every Two Hours');

  // "Run workflow" switches smoothly into the Run dialog, which also links back to the example
  await dialog.getByRole('button', { name: 'Run workflow' }).click();
  const run = page.getByRole('dialog', { name: 'Run “Write a story”' });
  await expect(run).toBeVisible();
  await run.getByRole('button', { name: 'See an example run' }).click();
  await expect(dialog).toBeVisible();

  // "Edit example" jumps to the Output inspector where the final example can be edited
  await dialog.getByRole('button', { name: 'Edit example' }).click();
  const outPanel = page.getByRole('complementary', { name: 'Workflow output' });
  await expect(outPanel).toBeVisible();
  await outPanel
    .getByLabel('Example final output (optional)')
    .fill('Custom finished story result.');
  await outPanel.getByLabel('Example note (optional)').fill('Recorded on GPT-5.');

  // Clicking inside the output node keeps the Output panel open
  await page.locator('.flow-output').click();
  await expect(outPanel).toBeVisible();

  // Add an intermediate step's example output and verify both edits persist across reload
  await page.locator('.flow-card-main', { hasText: 'Generate premises' }).click();
  const stepPanel = page.getByRole('complementary', { name: 'Step settings' });
  const fold = stepPanel.locator('details.example-fold');
  await fold.locator('summary').click();
  await fold.getByLabel('Sample output from this step (optional)').fill('Custom 5 bear premises.');
  await expect(fold.locator('summary')).toContainText('included');
  await page.reload();

  await page.getByRole('button', { name: 'See example output' }).click();
  const reloadedDialog = page.getByRole('dialog', { name: 'Example run: “Write a story”' });
  await expect(reloadedDialog).toContainText('Recorded on GPT-5.');
  await expect(reloadedDialog.locator('.example-meta')).toHaveCount(0);
  await expect(reloadedDialog).toContainText('Custom 5 bear premises.');
  await expect(reloadedDialog.locator('.example-card-output')).toContainText(
    'Custom finished story result.',
  );
  await page.keyboard.press('Escape');
  await expect(reloadedDialog).toHaveCount(0);

  // A brand-new workflow hides "See example output" until the author adds one
  const menu = await openMenu(page);
  await menu.getByRole('button', { name: 'New blank workflow' }).click();
  await placeFromPalette(page, 'Work alone');
  await expect(page.getByRole('button', { name: 'See example output' })).toHaveCount(0);
  await page.locator('.flow-output-main').click();
  await page
    .getByRole('complementary', { name: 'Workflow output' })
    .getByLabel('Example final output (optional)')
    .fill('First custom output example.');
  await expect(page.getByRole('button', { name: 'See example output' })).toBeVisible();
});

test('separate example and comparison buttons open the walkthrough and a read-only split screen', async ({
  page,
}) => {
  const label = 'Compare with simple prompting';
  await page.goto(`${baseUrl}/?system=write-a-story`);
  await page.getByRole('button', { name: 'See example output' }).click();
  const example = page.getByRole('dialog', { name: /Example run/ });
  await expect(example.getByRole('region', { name: 'Final output' })).toBeVisible();
  await expect(example).not.toContainText('Windfalls');
  await page.keyboard.press('Escape');

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const compare = page.getByRole('button', { name: label });
    await expect(compare.locator('svg')).toHaveCount(1);
    await compare.click();
    const comparison = page.getByRole('dialog', { name: label });
    const left = comparison.getByRole('region', { name: 'With the system', exact: true });
    const right = comparison.getByRole('region', { name: 'Without the system', exact: true });
    await expect(left.getByRole('heading', { name: 'Every Two Hours' })).toBeVisible();
    await expect(right.getByRole('heading', { name: 'Windfalls' })).toBeVisible();
    await expect(left.locator('.example-meta')).toHaveText('Claude Fable 5.2 High');
    await expect(right.locator('.example-meta')).toHaveText('Claude Fable 5.2 High');
    await expect(comparison.getByRole('button')).toHaveCount(1);
    const l = await left.boundingBox();
    const r = await right.boundingBox();
    expect(r.y).toBe(l.y);
    expect(r.x).toBeGreaterThanOrEqual(l.x + l.width - 1);
    expect(r.x + r.width).toBeLessThanOrEqual(width);
    await comparison.getByRole('button', { name: 'Close' }).click();
  }

  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes`);
  const compare = page.getByRole('button', { name: label });
  await expect(compare).toBeEnabled();
  await compare.click();
  await expect(
    page.getByRole('region', { name: 'With the system', exact: true }).getByRole('table'),
  ).toHaveCount(1);
  await expect(
    page.getByRole('region', { name: 'Without the system', exact: true }).getByRole('table'),
  ).toHaveCount(2);
  // The two recordings use different Markdown ranks for this same section.
  const decisions = page
    .getByRole('dialog', { name: label })
    .getByRole('heading', { name: 'Decisions', exact: true });
  await expect(decisions).toHaveCount(2);
  const [workflowStyle, directStyle] = await decisions.evaluateAll((headings) =>
    headings.map((heading) => {
      const text = getComputedStyle(heading);
      const pane = getComputedStyle(heading.closest('section'));
      return [
        text.fontFamily,
        text.fontSize,
        text.fontWeight,
        text.lineHeight,
        text.margin,
        text.color,
        pane.backgroundColor,
        pane.borderColor,
        pane.padding,
      ];
    }),
  );
  expect(workflowStyle).toEqual(directStyle);
  await page.keyboard.press('Escape');
  await page.locator('.flow-output-main').click();
  const panel = page.getByRole('complementary', { name: 'Workflow output' });
  await panel.getByRole('button', { name: 'Edit single-prompt answer' }).click();
  await panel.getByRole('button', { name: 'Remove answer' }).click();
  await expect(compare).toBeDisabled();
  await panel.getByRole('button', { name: 'Add single-prompt answer' }).click();
  await panel.getByLabel('Single-prompt answer', { exact: true }).fill('Saturday was deferred.');
  await panel.getByLabel('Single-prompt model').fill('Claude Fable 5.2 Extra');
  await panel.getByRole('button', { name: 'Save answer' }).click();
  await expect(compare).toBeDisabled();
  await panel.getByLabel('Single-prompt model').fill('Claude Fable 5.2 High');
  await panel.getByRole('button', { name: 'Save answer' }).click();
  await page.reload();
  await compare.click();
  await expect(page.getByRole('region', { name: 'Without the system' })).toContainText(
    'Saturday was deferred.',
  );

  await page.goto(`${baseUrl}/?system=create-an-image`);
  await compare.click();
  for (const name of ['With the system', 'Without the system']) {
    const image = page.getByRole('region', { name, exact: true }).getByRole('img');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((el) => el.naturalWidth)).toBeGreaterThan(0);
  }
});

test('v3.0 components, compact Suggested next pills, trait-driven inspectors, Change step type, and restricted inputs', async ({
  page,
}) => {
  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes`);

  // Hovering the edge after Work apart (with roles) reveals "+"; its menu leads with
  // compact Suggested next pills ("Combine", "Choose", "Ask me") and zero duplicate data-pattern attrs
  await page.locator('.flow-edge-zone').first().hover();
  const insertBetween = page.getByRole('button', {
    name: 'Insert a step between Extract separately and Draft minutes',
  });
  await expect(insertBetween).toBeVisible();
  await insertBetween.click();
  const stepMenu = page.getByRole('dialog', { name: 'Add a step' });
  await expect(stepMenu).toBeVisible();
  await expect(stepMenu.locator('.step-menu-pill')).toHaveText(['Combine', 'Choose', 'Ask me']);
  await expect(stepMenu.locator('[data-pattern="combine"]')).toHaveCount(1);
  await page.keyboard.press('Escape');

  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').fill('Lean pipeline');
  await page.getByLabel('Workflow name').press('Enter');

  const inspector = page.getByRole('complementary', { name: 'Step settings' });

  // 1. Sample diverse ideas has its own locked identity (no Output morph dropdown) and clean Advanced -> Change step type
  await placeFromPalette(page, 'Sample diverse ideas');
  await expect(inspector.locator('.eyebrow')).toContainText('Sample diverse ideas');
  await expect(inspector.getByRole('combobox', { name: /^Output/ })).toHaveCount(0);
  await expect(inspector.getByLabel('How many')).toHaveValue('5');
  await expect(page.locator('.flow-card').first().locator('.flow-sym')).toHaveAttribute(
    'data-icon',
    'unusual',
  );
  await expectCardPattern(page.locator('.flow-card').first(), 'Sample diverse ideas', {
    actors: '1',
    config: '5 options',
    role: 'explore',
  });

  // Inline "Manage inputs" link beside a disabled shared input checkbox jumps to Workflow inputs
  await inspector.getByRole('button', { name: 'Manage inputs' }).click();
  const inputsPanel = page.getByRole('complementary', { name: 'Workflow inputs' });
  await expect(inputsPanel).toBeVisible();
  await inputsPanel.getByRole('button', { name: '+ Add input' }).click();
  await expect(
    inputsPanel.getByRole('checkbox', { name: 'Give this to every step' }).nth(1),
  ).not.toBeChecked();
  // Removing a middle input and adding another never creates a duplicate input ID
  await inputsPanel.getByRole('button', { name: '+ Add input' }).click();
  await inputsPanel.getByRole('button', { name: 'Remove Input 2' }).click();
  await inputsPanel.getByRole('button', { name: '+ Add input' }).click();
  await expect(page.locator('.checks-chip')).not.toContainText('problem');
  await page.locator('.flow-card-main').first().click();

  // 2. Divide the work: Split into parts has upper-limit cap toggle; Work each apart offers item-list picker when 2+ inputs & Max items under Advanced
  await placeFromPalette(page, 'Divide the work');
  await expect(inspector.locator('.eyebrow')).toContainText('Split into parts');
  await expectCardPattern(page.locator('.flow-card').nth(1), 'Split into parts', {
    actors: '1',
    config: 'up to 4 parts',
    role: 'develop',
  });
  const splitCapCheck = inspector.getByLabel(/Use as an upper limit/);
  await expect(splitCapCheck).toBeChecked();
  await splitCapCheck.uncheck();
  await expectCardPattern(page.locator('.flow-card').nth(1), 'Split into parts', {
    config: '4 parts',
  });

  await page.locator('.flow-card-main').nth(2).click();
  await expect(inspector.locator('.eyebrow')).toContainText('Work each apart');
  await expect(inspector.getByLabel('Number of agents')).toHaveCount(0);
  await expect(inspector.getByLabel('Which input holds the items?')).toBeVisible();
  await expectCardPattern(page.locator('.flow-card').nth(2), 'Work each apart', {
    actors: '1/item',
    config: 'isolated',
    role: 'develop',
  });
  await openAdvanced(page);
  await expect(inspector.getByLabel('Max items to process')).toHaveValue('8');

  // 3. Work together: Peer rounds min 2 + helper hint + top-level roles syncing Team size
  await placeFromPalette(page, 'Work together');
  const rounds = inspector.getByRole('spinbutton', { name: 'Peer rounds' });
  await expect(rounds).toHaveValue('2');
  await rounds.fill('1');
  await rounds.blur();
  await expect(rounds).toHaveValue('2');
  await expect(inspector).toContainText(
    'Round 1 runs blind; Rounds 2+ let teammates critique peers’ notes before a final synthesis.',
  );
  await inspector
    .getByLabel(/Give each teammate a different role/)
    .fill('Lead architect\nRed-team skeptic\nEdge-case tester\nUser advocate');
  await expect(inspector.getByLabel('Team size')).toHaveValue('4');
  await expectCardPattern(page.locator('.flow-card').nth(3), 'Work together', {
    actors: '4',
    config: '4 roles · blind R1 → R2',
    role: 'develop',
  });

  // 4. Choose surfaces top-level How many options to keep + dynamic chooseHint + 1-click Switch to Combine / Switch to Choose
  await placeFromPalette(page, 'Choose');
  const keepCount = inspector.getByRole('spinbutton', { name: 'How many options to keep' });
  await expect(keepCount).toBeVisible();
  await expect(keepCount).toHaveValue('1');
  await expect(inspector).toContainText('Passes only the winning option forward.');
  await keepCount.fill('3');
  await expect(inspector).toContainText('Passes only the top 3 options forward.');
  await inspector.getByRole('button', { name: 'Switch to Combine' }).click();
  await expect(inspector.locator('.eyebrow')).toContainText('Combine');
  await expect(inspector).toContainText(
    'Merges all upstream outputs while keeping genuine disagreements visible.',
  );
  await expect(page.locator('.flow-card').nth(4).locator('.flow-sym')).toHaveAttribute(
    'data-icon',
    'synthesize',
  );
  await expectCardPattern(page.locator('.flow-card').nth(4), 'Combine', {
    actors: '1',
    config: 'keeps disagreements',
    role: 'converge',
  });
  await inspector.getByRole('button', { name: 'Switch to Choose' }).click();
  await expect(inspector.locator('.eyebrow')).toContainText('Choose');

  await placeFromPalette(page, 'Ask me');
  await expect(inspector.locator('.eyebrow')).toContainText('Ask me');
  await expect(inspector.getByText('This step needs')).toHaveCount(0);
  await expectCardPattern(page.locator('.flow-card').nth(5), 'Ask me', {
    actors: 'You',
    config: 'pauses chat',
    role: 'converge',
  });
  await expect(inspector).toContainText('pauses the conversation to wait for your reply');
  await inspector
    .getByLabel('What should the user choose or approve?')
    .fill('Pick the strongest option.');
  await expect(page.locator('.flow-card').nth(5)).toContainText('Pauses for your reply');

  // 5. Test a counterexample: dedicated Verify component, always-visible retry hint, multi-judge badge & binary ACCEPT/REJECT
  await placeFromPalette(page, 'Test a counterexample');
  await expect(inspector.locator('.eyebrow')).toContainText('Test a counterexample');
  await expect(inspector.getByLabel('How to check')).toHaveCount(0);
  await expect(inspector).toContainText('Loops back to this step on REJECT');
  const retrySelect = inspector.getByLabel('If rejected, send back to');
  const prevRetryTarget = await retrySelect.inputValue();
  await retrySelect.selectOption('');
  await expect(inspector).toContainText(
    'Pick an earlier step to add a verified retry loop, or leave blank to stop downstream steps on REJECT.',
  );
  await retrySelect.selectOption(prevRetryTarget);
  await openAdvanced(page);
  await inspector.getByRole('spinbutton', { name: 'Number of outside reviewers' }).fill('2');
  await expectCardPattern(page.locator('.flow-card').nth(6), 'Test a counterexample', {
    actors: '2',
    config: '2 judges · max 1 retry',
    role: 'verify',
  });
  await expect(inspector.locator('.step-instructions')).toContainText('flipped scenarios');
  await expect(inspector.locator('.step-instructions')).toContainText('Return ACCEPT or REJECT');
  await expect(inspector.locator('.step-instructions')).not.toContainText('REVISE');

  // 6. Advanced -> Change step type safely converts Sample diverse ideas -> Work alone AND Generate image -> Outside check with zero main-session bleed
  await page.locator('.flow-card-main').first().click();
  await openAdvanced(page);
  await inspector.getByLabel('Change step type').selectOption('work-alone');
  await expect(inspector.locator('.eyebrow')).toContainText('Work alone');
  await expect(inspector.getByLabel('Step name')).toHaveValue('Work alone');
  await expect(inspector.getByLabel('How many')).toHaveCount(0);
  await expect(page.locator('.checks-chip')).not.toContainText('to fix');

  await inspector.getByLabel('Start from an example').selectOption('image');
  await expectCardPattern(page.locator('.flow-card').first(), 'Work alone', {
    actors: '1',
    config: 'main session',
    role: 'develop',
  });
  await openAdvanced(page);
  await inspector.getByLabel('Change step type').selectOption('outside-check');
  await expect(inspector.locator('.eyebrow')).toContainText('Outside check');
  await expect(inspector.locator('.step-instructions')).not.toContainText('main session');
  await expect(inspector.locator('.step-instructions')).toContainText('1 independent evaluator');

  // Review a draft starter opens cleanly with first-class Combine (synthesize icon) and Test a counterexample
  await page.goto(`${baseUrl}/?starter=review-a-draft`);
  await expect(heading(page, 'Review a draft')).toBeVisible();
  await expect(page.locator('.flow-card')).toHaveCount(3);
  await expect(page.locator('.flow-card').nth(1).locator('.flow-sym')).toHaveAttribute(
    'data-icon',
    'synthesize',
  );
  await expectCardPattern(page.locator('.flow-card').nth(1), 'Combine', {
    actors: '1',
    config: 'keeps disagreements',
    role: 'converge',
  });
  await expectCardPattern(page.locator('.flow-card').nth(2), 'Test a counterexample', {
    actors: '1',
    config: 'max 1 retry',
    role: 'verify',
  });
});

test('Phase B: VERIFY visible above the fold at 1024x768, 2-step Divide the work with single Undo, and edge-derived boundary cues', async ({
  page,
}) => {
  // 1. At 1024x768, all 4 groups including VERIFY stay visible above the fold with zero text clipping
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(baseUrl);
  const palette = page.getByRole('navigation', { name: 'Add a step' });
  const verifySection = palette.locator('.palette-group[data-role="verify"]');
  await expect(verifySection).toBeVisible();
  const verifyBox = await verifySection.boundingBox();
  expect(verifyBox.y + verifyBox.height).toBeLessThanOrEqual(768);
  for (const selector of ['.palette-name', '.palette-help']) {
    for (const clipped of await palette
      .locator(selector)
      .evaluateAll((els) => els.map((el) => el.scrollWidth > el.clientWidth))) {
      expect(clipped).toBe(false);
    }
  }

  // 2. Edge-derived Receives winner only badge in Inspector disappears immediately if candidates bypass Choose
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await page.locator('.flow-card-main', { hasText: 'Write the story' }).click();
  await expect(inspector).toContainText('Clear scope.');
  await expect(inspector.locator('.boundary-pill')).toHaveText('Receives winner only');
  // Wire Generate premises directly into Write the story -> badge vanishes immediately
  await inspector.getByLabel(/1\. Generate premises/).check();
  await expect(inspector.locator('.boundary-pill')).toHaveCount(0);
  await inspector.getByLabel(/1\. Generate premises/).uncheck();
  await expect(inspector.locator('.boundary-pill')).toHaveText('Receives winner only');

  // 3. 2-step Divide the work: 1-click on blank workflow adds both wired steps, opens Split into parts, and single Undo removes both
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');
  await palette.locator('.palette-btn[data-pattern="split-and-map"]').click();
  await expect(page.locator('.flow-card')).toHaveCount(2);
  await expect(page.locator('.flow-card').nth(0)).toContainText('Split into parts');
  await expect(page.locator('.flow-card').nth(1)).toContainText('Work each apart');
  await expect(inspector.getByLabel('Step name')).toHaveValue('Split into parts');
  await expect(page.locator('.canvas-status')).toContainText(
    'Added Split into parts → Work each apart.',
  );
  await page.locator('.canvas-status').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.flow-card')).toHaveCount(0);
});

test('M1/B2/B4/B5/B8/B9/M2/M4/M5 functional regressions: graph normalization, unified diagnostics, sharing, branching, and SafeMarkdown', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

  // 1. M1: Unwiring Step 1 on The prover prunes Judge's retry cleanly with an undoable status notice
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(page.locator('.flow-wire-retry')).toHaveCount(1);
  await page.locator('.flow-card-main', { hasText: 'Prove' }).click();
  const inspector = page.getByRole('complementary', { name: 'Step settings' });
  await inspector.getByLabel(/1\. Explore/).uncheck();
  await expect(page.locator('.flow-wire-retry')).toHaveCount(0);
  await expect(page.locator('.canvas-status')).toContainText(/Removed retry loop on Judge/);
  // Clicking Undo in canvas-status restores both the wire and the retry loop
  await page.locator('.canvas-status').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.flow-wire-retry')).toHaveCount(1);

  // 2. B5: Switching starters via The prover's fast-trial nudge inside RunDialog clears prior "Copied. Next:"
  const run = await openRun(page);
  await run.getByRole('button', { name: 'Copy prompt' }).click();
  await expect(run.locator('.next-step')).toContainText('Copied. Next:');
  await run.getByRole('button', { name: 'Write a story' }).click();
  await expect(run).toContainText('Run “Write a story”');
  await expect(run.locator('.next-step')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // 3. B2: Clearing Task shows inline red error on card + Inspector + clickable ChecksChip jump + unified Run/Share banners
  await page.locator('.flow-card-main', { hasText: 'Write the story' }).click();
  await inspector.getByLabel('What should this agent do?').fill('');
  await expect(
    page.locator('.flow-card', { hasText: 'Write the story' }).locator('.flow-finding.sev-hard'),
  ).toBeVisible();
  await expect(inspector.locator('.finding-banner.sev-hard')).toBeVisible();
  // Deselect and jump back via clickable ChecksChip validation error
  await page.keyboard.press('Escape');
  const checks = await openChecks(page);
  await checks.getByRole('button', { name: 'Write the story' }).click();
  await expect(inspector.getByLabel('Step name')).toHaveValue('Write the story');
  // Both Run and Share stay enabled and display clickable "Fix in <step name>" blocker banners
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const shareDialog = page.getByRole('dialog');
  await expect(shareDialog.locator('.finding-banner.sev-hard')).toContainText(
    /Fix 1 problem before sharing/,
  );
  await expect(shareDialog.getByRole('button', { name: 'Close' }).locator('svg')).toHaveCount(1);
  await shareDialog.getByRole('button', { name: 'Fix in Write the story' }).click();
  await expect(inspector.getByLabel('Step name')).toHaveValue('Write the story');
  // Restore task via Undo
  await undoButton(page).click();
  await expect(page.locator('.checks-chip')).toHaveText('Ready');

  // B6: Starter step with custom wording ("Generate premises") keeps its name across Change step type
  await page.locator('.flow-card-main', { hasText: 'Generate premises' }).click();
  await openAdvanced(page);
  await inspector.getByLabel('Change step type').selectOption('work-apart');
  await expect(inspector.getByLabel('Step name')).toHaveValue('Generate premises');
  await undoButton(page).click();
  await page.keyboard.press('Escape');

  // 4. B4 & M2: Typing '..' in ShareModal Folder shows inline error without unmounting publish steps; Copy link produces #z=
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const share = page.getByRole('dialog');
  await share.getByRole('button', { name: 'Copy link' }).click();
  await expect(share.locator('.share-choice').first().getByRole('status')).toHaveText(
    'Link copied.',
  );
  const copiedShareUrl = await page.evaluate(() => navigator.clipboard.readText());
  expect(copiedShareUrl).toContain('https://agent-sciences.github.io/builder/#z=');
  expect(copiedShareUrl.length).toBeLessThan(2200);
  await share.getByRole('button', { name: 'Publish to GitHub' }).click();
  await share.getByLabel('Your GitHub repository').fill('alice/flows');
  await share.locator('details summary', { hasText: 'Advanced' }).click();
  await share.getByLabel('Folder', { exact: true }).fill('..');
  await expect(share.locator('#share-publish-steps')).toBeVisible();
  await expect(share.locator('.finding-banner.sev-hard')).toContainText(
    /stay inside the repository/,
  );
  await expect(share.getByRole('button', { name: 'Download .zip' })).toBeDisabled();
  await page.keyboard.press('Escape');

  // 5. B9: Editing after Reset dismisses the "Undo reset" banner
  await page.locator('.flow-card-main', { hasText: 'Write the story' }).click();
  await inspector.getByLabel('Step name').fill('Draft story v2');
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Undo reset' })).toBeVisible();
  await inspector.getByLabel('Step name').fill('Fresh post-reset name');
  await expect(page.getByRole('button', { name: 'Undo reset' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await page.getByRole('button', { name: 'Dismiss' }).click();

  // 6. M4 canvas winner-only pill & M5 Branch + multi-sink Combine + 1-click Withhold + Back link
  await expect(
    page.locator('.flow-card', { hasText: 'Write the story' }).locator('.boundary-pill'),
  ).toHaveText('winner only');

  // Blank workflow: empty-canvas palette tooltip reads "Click to add as first step."
  await chooseFromMenu(page, 'New blank workflow');
  await page.getByLabel('Workflow name').press('Escape');
  await expect(page.locator('.palette-tip-action').first()).toContainText(
    'Click to add as first step.',
  );
  // Add first step, then test 1-click "Withhold from this step" and Manage inputs -> Back link
  await page.locator('.palette-btn[data-pattern="work-alone"]').click();
  await expect(inspector.getByRole('button', { name: 'Withhold from this step' })).toBeVisible();
  await inspector.getByRole('button', { name: 'Manage inputs' }).click();
  const inputsPanel = page.getByRole('complementary', { name: 'Workflow inputs' });
  await expect(inputsPanel.getByRole('button', { name: /← Back to Work alone/ })).toBeVisible();
  await inputsPanel.getByRole('button', { name: /← Back to Work alone/ }).click();
  await expect(inspector.getByLabel('Step name')).toBeVisible();
  await inspector.getByRole('button', { name: 'Withhold from this step' }).click();
  await expect(
    inspector.locator('.finding-banner.sev-warning', { hasText: /receives no inputs/ }),
  ).toBeVisible();
  await undoButton(page).click();

  // Branch from Step 1 -> 2 parallel cards in Row 1 -> desktop end connector "+" leads with Combine and wires BOTH branches!
  await page.locator('.flow-card-main').first().click();
  await page.locator('.flow-card-actions').getByRole('button', { name: 'Branch' }).click();
  await page
    .locator('.step-menu')
    .getByRole('button', { name: /Work apart/ })
    .click();
  await expect(page.locator('.flow-card')).toHaveCount(2);
  await page.locator('.flow-cap-zone').last().hover();
  await page.getByRole('button', { name: 'Add a step before the output' }).click();
  const suggested = page.locator('.step-menu-suggested .step-menu-pill');
  await expect(suggested.first()).toContainText('Combine');
  await suggested.first().click();
  await expect(page.locator('.flow-card')).toHaveCount(3);
  await expect(inspector.getByLabel(/1\. Work alone/)).toBeChecked();
  await expect(inspector.getByLabel(/2\. Work apart/)).toBeChecked();
  // Fan-in card toolbar docks below Combine so both incoming edge labels stay unclipped
  const combineCardBox = await page.locator('.flow-card.selected').boundingBox();
  const fanInActionsBox = await page.locator('.flow-card-actions.is-fan-in').boundingBox();
  expect(fanInActionsBox.y).toBeGreaterThanOrEqual(combineCardBox.y + combineCardBox.height);

  // 7. B8: Imported workflow with instructionsOverride shows top-level override notice banner
  const overrideWf = {
    schemaVersion: 3,
    id: 'override-check',
    name: 'Override check',
    description: 'Tests override banner.',
    inputs: [{ id: 'input', name: 'Input', shared: true, required: true }],
    outputName: 'Result',
    steps: [
      {
        id: 'step_1',
        kind: 'single',
        name: 'Custom step',
        task: 'Visible task text.',
        instructionsOverride: 'Hidden custom override prompt.',
        inputs: ['$input:input'],
        outputLabel: 'Result',
      },
    ],
  };
  const encodedOverride = Buffer.from(JSON.stringify(overrideWf), 'utf8').toString('base64url');
  await page.goto(`${baseUrl}/#s=${encodedOverride}`);
  await page.locator('.flow-card-main', { hasText: 'Custom step' }).click();
  await expect(inspector.locator('.finding-banner.sev-warning')).toContainText(
    /Custom instruction override is active/,
  );
  await inspector.getByRole('button', { name: 'Clear override' }).click();
  await expect(inspector.locator('.finding-banner.sev-warning')).toHaveCount(0);

  // 8. ExampleDialog renders styled Markdown (table borders/padding + sticky footer, zero raw ### or |---|)
  await page.goto(`${baseUrl}/?system=prepare-meeting-minutes`);
  await page.getByRole('button', { name: 'See example output' }).click();
  const exampleDialog = page.getByRole('dialog');
  await expect(exampleDialog.locator('.safe-md table.safe-md-table')).toHaveCount(1);
  await expect(exampleDialog.locator('.safe-md h4', { hasText: 'Action items' })).toBeVisible();
  await expect(exampleDialog.locator('.safe-md')).not.toContainText('### Action items');
  await expect(exampleDialog.locator('.safe-md')).not.toContainText('| --- |');
  const thPadding = await exampleDialog
    .locator('.safe-md-table th')
    .first()
    .evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  expect(thPadding).toBeGreaterThanOrEqual(8);
  await expect(exampleDialog.getByRole('button', { name: 'Run workflow' })).toBeInViewport();
  await page.keyboard.press('Escape');

  // 9. OpenRepoModal uses SVG CloseIcon and includes a working Cancel button
  const menu = await openMenu(page);
  await menu.getByRole('button', { name: 'Load your own…' }).click();
  const openModal = page.getByRole('dialog');
  await expect(openModal.getByRole('button', { name: 'Close' }).locator('svg')).toHaveCount(1);
  await openModal.getByRole('button', { name: 'Cancel' }).click();
  await expect(openModal).toHaveCount(0);

  // 10. Commit 3 responsive & layout gates: 1024x768 Undo/Redo + retry gutter label + full-width retry select + mobile sticky Close
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto(`${baseUrl}/?system=prover`);
  await expect(page.locator('.bar-history')).toBeVisible();
  await page.locator('.flow-card-main', { hasText: 'Judge' }).click();
  await expect(page.locator('.flow-label-gutter.retry')).toBeVisible();
  // Clearing Judge's retry keeps "If rejected, send back to" full width (not clamped to 104px)
  const retrySelect = inspector.getByLabel('If rejected, send back to');
  await retrySelect.selectOption('');
  expect((await retrySelect.boundingBox()).width).toBeGreaterThan(220);
  await undoButton(page).click();

  // At 390x800, scrolling StepInspector down keeps its sticky Close button inside the viewport
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('.flow-card-main', { hasText: 'Judge' }).click();
  await inspector.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  const closeBtnBox = await inspector.getByRole('button', { name: 'Close' }).boundingBox();
  expect(closeBtnBox.y).toBeGreaterThanOrEqual(0);
  expect(closeBtnBox.y).toBeLessThan(80);
});

test('chat attachments follow authored source settings through copy, reload and an explicit example', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(baseUrl + '/?system=prepare-meeting-minutes&run=1');
  const run = page.getByRole('dialog', { name: 'Run “Prepare meeting minutes”' });
  const transcript = run.getByLabel('Meeting transcript', { exact: true });
  const copy = run.getByRole('button', { name: 'Copy prompt', exact: true });
  await expect(transcript).toHaveValue('');
  await expect(run).toContainText('Paste or attach Meeting transcript');
  await copy.click();
  expect(await clipboard(page)).toContain('Required: “Meeting transcript”');
  expect(await clipboard(page)).not.toContain('Maya (Clinic Lead)');
  await expect(run.getByRole('status')).toContainText('include the required inputs');

  await run.getByRole('button', { name: 'Use example' }).click();
  await expect(transcript).toHaveValue(/Maya \(Clinic Lead\)/);
  await copy.click();
  expect(await clipboard(page)).toContain('Maya (Clinic Lead)');
  await run.locator('input[type=file]').setInputFiles({
    name: 'notes.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Pier 46 approved.\nBert owns booking.'),
  });
  await expect(transcript).toHaveValue('Pier 46 approved.\nBert owns booking.');
  await run.getByLabel('Where will you run this?').selectOption('free-single-chat');
  await copy.click();
  expect(await clipboard(page)).toContain('Pier 46 approved.');
  expect(await clipboard(page)).not.toContain('Before Step 1');
  await page.keyboard.press('Escape');

  await page.setViewportSize({ width: 1400, height: 900 });
  await page.locator('.flow-input').getByRole('button').click();
  const panel = page.getByRole('complementary', { name: 'Workflow inputs' });
  await panel.getByLabel('Input source').selectOption('attachment');
  await panel.getByLabel('Required', { exact: true }).uncheck();
  await page.reload();
  await page.locator('.flow-input').getByRole('button').click();
  await expect(panel.getByLabel('Input source')).toHaveValue('attachment');
  await expect(panel.getByLabel('Required', { exact: true })).not.toBeChecked();
  await openRun(page);
  await expect(run.locator('.run-input')).toHaveCount(0);
  await expect(run).toContainText('Optional. Attach Meeting transcript');
  await copy.click();
  const optional = await clipboard(page);
  expect(optional).toContain('Optional: “Meeting transcript”');
  expect(optional).not.toContain('Stop and wait');
  expect(optional).not.toContain('Maya (Clinic Lead)');
  await page.keyboard.press('Escape');
  await panel.getByLabel('Required', { exact: true }).check();
  await page.goto(
    baseUrl + '/?system=prepare-meeting-minutes&run=1&input.transcript=Ignored+URL+text',
  );
  await copy.click();
  const required = await clipboard(page);
  expect(required).toContain('Required: “Meeting transcript” (a readable attachment)');
  expect(required).not.toContain('Ignored URL text');
});

test('repeated rounds keep their columns, and step text is read as Markdown', async ({ page }) => {
  const task = (id) => `**Coordinator:** hand over the list. **Worker:** do \`${id}\`.`;
  const single = (id, inputs, extra = {}) => ({
    id,
    kind: 'single',
    name: id,
    task: task(id),
    inputs,
    outputLabel: `${id} out`,
    ...extra,
  });
  const each = (id, list) => ({
    id,
    kind: 'map',
    name: id,
    task: task(id),
    inputs: [list],
    listInput: list,
    maxItems: 3,
    outputLabel: `${id} out`,
  });
  const rounds = {
    schemaVersion: 3,
    id: 'rounds',
    name: 'Rounds',
    description: '',
    inputs: [{ id: 'topic', name: 'Topic', sample: '', shared: true, required: true }],
    outputName: 'Result',
    steps: [
      single('seed', []),
      each('expand-1', 'seed'),
      single('keep-1', ['seed', 'expand-1']),
      each('expand-2', 'expand-1'),
      single('keep-2', ['keep-1', 'expand-2']),
      each('expand-3', 'expand-2'),
      single('keep-3', ['keep-2', 'expand-3']),
      single('finish', ['keep-3'], { executionContext: 'main-session' }),
    ],
  };
  const encoded = Buffer.from(JSON.stringify(rounds), 'utf8').toString('base64url');
  await page.goto(`${baseUrl}/#s=${encoded}`);
  await expect(page.locator('.flow-card')).toHaveCount(8);

  // The kept lists go down the left and the expansions down the right, first and last rounds
  // included; the seed and the finish stay centred between them.
  const centre = (id) =>
    page.locator(`.flow-card[data-step-id="${id}"]`).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return Math.round(box.left + box.width / 2);
    });
  const keeps = await Promise.all(['keep-1', 'keep-2', 'keep-3'].map(centre));
  const expands = await Promise.all(['expand-1', 'expand-2', 'expand-3'].map(centre));
  expect(new Set(keeps).size).toBe(1);
  expect(new Set(expands).size).toBe(1);
  expect(keeps[0]).toBeLessThan(expands[0]);
  for (const id of ['seed', 'finish']) {
    const x = await centre(id);
    expect(x).toBeGreaterThan(keeps[0]);
    expect(x).toBeLessThan(expands[0]);
  }

  // The seed reaches the first kept list straight down the empty column, not round the gutter,
  // and no label lies over a card.
  await expect(page.locator('.flow-wire-drop')).toHaveCount(1);
  await expect(page.locator('.flow-wire-skip')).toHaveCount(0);
  await expect(page.locator('.flow-label-drop')).toHaveText('seed out');
  const dropLabel = await page.locator('.flow-label-drop').boundingBox();
  expect(Math.abs(dropLabel.x + dropLabel.width / 2 - keeps[0])).toBeLessThan(2);
  const overlaps = await page.evaluate(() => {
    const boxes = (selector) =>
      [...document.querySelectorAll(selector)].map((el) => el.getBoundingClientRect());
    let hits = 0;
    for (const l of boxes('.flow-label')) {
      for (const c of boxes('.flow-card')) {
        if (
          Math.min(l.right, c.right) - Math.max(l.left, c.left) > 1 &&
          Math.min(l.bottom, c.bottom) - Math.max(l.top, c.top) > 1
        ) {
          hits++;
        }
      }
    }
    return hits;
  });
  expect(overlaps).toBe(0);

  // A card reads its task as Markdown, still on two lines
  const preview = page.locator('.flow-card[data-step-id="keep-1"] .flow-task');
  await expect(preview.locator('strong').first()).toHaveText('Coordinator:');
  await expect(preview.locator('code')).toHaveText('keep-1');
  await expect(preview).not.toContainText('**');
  const previewLines = await preview.evaluate(
    (el) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight),
  );
  expect(previewLines).toBeLessThan(2.5);

  // So do the step's instructions in the inspector
  await page.locator('.flow-card[data-step-id="keep-1"] .flow-card-main').click();
  await openAdvanced(page);
  const instructions = page
    .getByRole('complementary', { name: 'Step settings' })
    .locator('.step-instructions');
  await expect(instructions.locator('strong', { hasText: 'How to run:' })).toBeVisible();
  await expect(instructions.locator('strong', { hasText: 'Worker:' })).toBeVisible();
  await expect(instructions).not.toContainText('**');
});

test('M365 targets appear in every selector and copy full target-specific prompts', async ({
  page,
}) => {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto(`${baseUrl}/?system=write-a-story&run=1`);
  const run = page.getByRole('dialog', { name: /^Run “/ });
  const platform = run.getByLabel('Where will you run this?');
  const expectedOptions = [
    'ChatGPT (Paid)',
    'Claude (Paid)',
    'Free / Single chat',
    'Claude Code',
    'Codex',
    'Microsoft Copilot Cowork',
    'Microsoft Copilot Chat (Tasks)',
    'Paid Microsoft Copilot Chat',
  ];
  await expect(platform).toHaveValue('chatgpt-paid');
  expect(await platform.locator('option').allTextContents()).toEqual(expectedOptions);

  const targets = [
    ['m365-cowork', 'Microsoft Copilot Cowork'],
    ['m365-chat-tasks', 'Microsoft Copilot Chat (Tasks)'],
    ['m365-chat', 'Paid Microsoft Copilot Chat'],
  ];
  for (const [id, label] of targets) {
    await platform.selectOption(id);
    await expect(run.locator('.run-what')).toContainText('Copies the full prompt');
    const preview = await openPromptPreview(page);
    await expect(preview).toContainText(label);
    await expect(run.locator('.preview-switch')).toHaveCount(1);
    await expect(run.getByRole('button', { name: 'Copy the 3-line prompt instead' })).toBeVisible();
    await run.getByRole('button', { name: /Switch to 3-line prompt/ }).click();
    await expect(preview).toContainText('URL: https://raw.githubusercontent.com/');
    await expect(run.locator('.run-advanced')).toBeVisible();
    await run.getByRole('button', { name: /Switch to full prompt/ }).click();
    await expect(preview).toContainText(label);
    await run.getByRole('button', { name: 'Copy prompt' }).click();
    await expect(run.locator('.next-step')).toContainText('Copied');
    await expect(run.getByRole('link', { name: /Open Microsoft Copilot/ })).toHaveAttribute(
      'href',
      'https://copilot.cloud.microsoft/',
    );
  }

  await page.keyboard.press('Escape');
  const bar = barPlatform(page);
  expect(await bar.locator('option').allTextContents()).toEqual(expectedOptions);
  const panel = await openChecks(page);
  const panelPlatform = panel.locator('.checks-platform select');
  expect(await panelPlatform.locator('option').allTextContents()).toEqual(expectedOptions);
});
