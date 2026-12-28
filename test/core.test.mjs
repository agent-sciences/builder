import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  ALL_STARTERS,
  COMPONENT_ORDER,
  COMPONENT_REGISTRY,
  COMPONENT_ROLES,
  DEFAULT_PLATFORM,
  DEFAULT_STARTER,
  DEFAULT_STARTER_REPO,
  PLATFORM_ORDER,
  PRACTICAL_STARTERS,
  RAIL_ITEMS,
  SHARE_DECOMPRESS_LIMIT_BYTES,
  STARTER_CATALOG,
  STEP_KINDS,
  analyzeGraph,
  appendStep,
  applyStepExample,
  assessForAuthor,
  assessPlatform,
  assessPlatforms,
  buildBundleZip,
  buildGitHubBundle,
  buildMultiWorkflowRepo,
  buildUploadUrl,
  bytesToBase64Url,
  cleanExampleRun,
  compileCompletePrompt,
  compileReadmeSpec,
  compileShortPrompt,
  compileStepPreview,
  convertStepToComponent,
  createComponentStep,
  decodeShareFragment,
  deleteStep,
  deleteStepMutation,
  describeMove,
  describePlacement,
  diagnoseSystem,
  duplicateStep,
  effectiveStepInputs,
  encodeShareFragment,
  estimateCalls,
  fetchListedRevisions,
  findStarter,
  flowInputs,
  flowLayout,
  flowOutput,
  followOutputName,
  formatExampleRunDocument,
  formatMeta,
  hasDefaultWording,
  hasExampleRun,
  insertAfter,
  insertComponent,
  insertStepBetween,
  isCheckerOnlyInput,
  isExploratoryRetryTarget,
  isMainSessionStep,
  isPublishedStarter,
  isShareHash,
  isUnmodifiedStarter,
  loadFromGitHub,
  matchOfficialStarter,
  matchedComparison,
  matchesRecipeExactly,
  mergeRepoIndex,
  moveStep,
  newBlankSystem,
  nextWorkflowInput,
  normalizeSystem,
  parseGitHubLocation,
  parseRepoIndexJson,
  parseSystemJson,
  placeholderFindings,
  prependStep,
  railItemsByRole,
  removeWorkflowInput,
  recommendPlatforms,
  renderDarkModeSafeSvg,
  replaceStep,
  repoIndexSchema,
  resolveComponent,
  resolveMapListInput,
  resolveOutputStep,
  resolveRailItemId,
  sameExampleRun,
  setStepInputs,
  setWorkflowInputShared,
  stepCalls,
  stepExampleState,
  stepIconKind,
  stepMaxCalls,
  stepPatternSummary,
  stepReceivesWinnerOnly,
  suggestedRailItemsFor,
  systemPrinciples,
  systemRevision,
  validateSubdir,
  validateSystem,
  verifyPublishedReadme,
  withholdSharedInputFromStep,
  wouldCreateCycle,
} from '../src/core/index.ts';
import {
  STORAGE_DRAFTS,
  createLocalDraftKey,
  deleteDraft,
  getLastActiveDraftKey,
  loadDrafts,
  parkStaleDraft,
  parseDraftSystem,
  setLastActiveDraftKey,
  staleDraftKey,
  starterDraftKey,
  upsertDraft,
} from '../src/web/drafts.ts';
import {
  STORAGE_ALSO_CHECK,
  STORAGE_PLATFORM,
  loadAlsoCheck,
  loadPlatform,
  saveAlsoCheck,
  savePlatform,
} from '../src/web/prefs.ts';
import {
  applyWorkflowUndo,
  commitWorkflowChange,
  createInitialWorkflowState,
  flushWorkflowHistoryGroup,
  openParkedWorkflowEdits,
  openSourceWorkflowState,
  resetWorkflowToBase,
  undoWorkflowReset,
} from '../src/web/useWorkflowStore.ts';
import { flattenMarkdown, parseInlineMarkdown, parseSafeMarkdown } from '../src/web/markdown.ts';
import { main as cliMain } from '../src/cli.ts';

const execFileAsync = promisify(execFile);

describe('schema, starters, and share fragments', () => {
  it('validates all v3.0 practical starters cleanly with zero SVG truncation', () => {
    assert.deepEqual(STEP_KINDS, ['single', 'parallel', 'map', 'team', 'choose', 'human', 'check']);
    assert.equal(ALL_STARTERS.length, 5);
    assert.equal(RAIL_ITEMS.length, 10);
    for (const starter of ALL_STARTERS) {
      assert.equal(starter.schemaVersion, 3);
      assert.deepEqual(validateSystem(starter), [], `${starter.id} should be valid`);
      assert.equal(isUnmodifiedStarter(starter), true);
      const svg = renderDarkModeSafeSvg(starter);
      assert.equal(svg.includes('…'), false, `${starter.id} SVG should not clip labels with …`);
    }
    assert.equal(findStarter('review-a-draft')?.id, 'review-a-draft');
    const edited = findStarter('write-a-story');
    edited.steps[0].task = 'Modified task';
    assert.equal(isUnmodifiedStarter(edited), false);
  });

  it('catches cycles, self-retries, non-ancestor retries, rounds < 2, empty map inputs, and stray single fields', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    assert.equal(wouldCreateCycle(story, 'edit', 'premises'), true);
    assert.equal(wouldCreateCycle(story, 'premises', 'edit'), false);

    const prover = findStarter('prover');
    assert.ok(prover);
    const selfRetry = structuredClone(prover);
    selfRetry.steps[2].retry = { targetStepId: 'judge', maxRetries: 1 };
    assert.ok(validateSystem(selfRetry).some((i) => /cannot retry itself/.test(i.message)));

    const disconnectedRetry = structuredClone(prover);
    disconnectedRetry.steps[2].inputs = ['$input:problem'];
    assert.ok(validateSystem(disconnectedRetry).some((i) => /must feed into/.test(i.message)));

    // Work together enforces rounds >= 2 because Round 1 is blind
    const badRounds = structuredClone(prover);
    badRounds.steps[1].rounds = 1;
    assert.ok(validateSystem(badRounds).length > 0);

    // Work each apart (`map`) requires an upstream list or shared workflow input
    const emptyPerItem = {
      ...newBlankSystem('Per-item check'),
      inputs: [{ id: 'items', name: 'Items', shared: false, required: true }],
      steps: [
        {
          id: 'map',
          kind: 'map',
          name: 'Work each apart',
          task: 'Process your item.',
          inputs: [],
        },
      ],
    };
    assert.ok(validateSystem(emptyPerItem).some((i) => /one item per agent/i.test(i.message)));

    // Field exclusivity on `single`: itemCount forbidden on plain single; splitCap forbidden outside split
    const strayCount = {
      ...newBlankSystem('Stray itemCount'),
      steps: [
        {
          id: 's1',
          kind: 'single',
          name: 'Work alone',
          outputMode: 'single',
          itemCount: 5,
          task: 'Draft.',
          inputs: ['$input:topic'],
        },
      ],
    };
    assert.ok(validateSystem(strayCount).some((i) => /itemCount/.test(i.message)));

    const strayCap = {
      ...newBlankSystem('Stray splitCap'),
      steps: [
        {
          id: 's1',
          kind: 'single',
          name: 'Unusual',
          outputMode: 'unusual',
          itemCount: 5,
          splitCap: false,
          task: 'Ideate.',
          inputs: ['$input:topic'],
        },
      ],
    };
    assert.ok(validateSystem(strayCap).some((i) => /splitCap/.test(i.message)));
  });

  it('excludes visual layout and component provenance from revision hash and enforces param bounds', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const moved = {
      ...structuredClone(story),
      layout: { premises: { x: 999, y: 555 } },
    };
    assert.equal(systemRevision(story), systemRevision(moved));

    // Attaching or stripping component provenance must not change semantic revision
    const withProvenance = structuredClone(story);
    withProvenance.steps[0].component = { ref: 'org/verbalized-sampling@v1' };
    assert.equal(systemRevision(story), systemRevision(withProvenance));

    // Untrusted JSON with forbidden prototype keys or > 16 params is rejected
    const protoJson = JSON.stringify(withProvenance).replace(
      '"ref":"org/verbalized-sampling@v1"',
      '"ref":"evil/block@v1","params":{"__proto__":"polluted"}',
    );
    assert.throws(() => parseSystemJson(protoJson), /Invalid workflow JSON/);

    const tooManyParams = structuredClone(story);
    tooManyParams.steps[0].component = {
      ref: 'org/block@v1',
      params: Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${i}`, 'v'])),
    };
    assert.ok(validateSystem(tooManyParams).length > 0);
  });

  it('finds a starter by its one ID, with no aliases from before launch', () => {
    for (const starter of ALL_STARTERS) assert.equal(findStarter(starter.id)?.id, starter.id);
    for (const former of ['story-workshop', 'meeting-minutes', 'create-image', 'ams-prover']) {
      assert.equal(findStarter(former), undefined);
    }
    // A copy, so a caller cannot change the built-in starter
    assert.notEqual(findStarter('prover'), findStarter('prover'));
  });

  it('round-trips compressed direct Studio share fragments (#z=...) and legacy #s=...', async () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const url = await encodeShareFragment(story, 'https://agent-sciences.github.io/builder/');
    const hash = new URL(url).hash;
    assert.ok(hash.startsWith('#z='));
    assert.equal(isShareHash(hash), true);
    assert.ok(url.length < 2200, `expected compact #z= URL (<2200 chars), got ${url.length}`);
    const decoded = await decodeShareFragment(hash);
    assert.equal(systemRevision(decoded), systemRevision(story));
    assert.equal(hasExampleRun(decoded), false);

    // Backward compatibility: legacy uncompressed #s= links still decode cleanly
    const { exampleRun: _ex, layout: _lay, ...minimal } = story;
    const legacyHash = `#s=${bytesToBase64Url(new TextEncoder().encode(JSON.stringify(minimal)))}`;
    assert.equal(isShareHash(legacyHash), true);
    const legacyDecoded = await decodeShareFragment(legacyHash);
    assert.equal(systemRevision(legacyDecoded), systemRevision(story));

    // A link cut short or mangled says so in plain words, not in the decoder's
    await assert.rejects(() => decodeShareFragment('#s=%%%'), /incomplete or damaged/);
    await assert.rejects(
      () => decodeShareFragment(hash.slice(0, 40)),
      /incomplete or damaged|not valid JSON/,
    );
    assert.throws(() => parseSystemJson('{"schemaVersion": 3,'), /not valid JSON/);

    // Decompression-bomb guard: a tiny deflated payload expanding past 256 KB is rejected early
    const bombBytes = new TextEncoder().encode('A'.repeat(SHARE_DECOMPRESS_LIMIT_BYTES + 16_384));
    const bombStream = new Blob([bombBytes])
      .stream()
      .pipeThrough(new CompressionStream('deflate-raw'));
    const compressedBomb = new Uint8Array(await new Response(bombStream).arrayBuffer());
    const bombHash = `#z=${bytesToBase64Url(compressedBomb)}`;
    assert.ok(bombHash.length < 1500, 'bomb payload itself is tiny before inflation');
    await assert.rejects(() => decodeShareFragment(bombHash), /exceeds the maximum size/);
  });

  it('still opens a frozen schema 3 package: the contract with every workflow already on GitHub', async () => {
    // These two files stand for packages people have published. If this test fails, the change
    // that broke it needs a migration, not an edit to the fixtures.
    const fixtures = resolve(import.meta.dirname, 'fixtures');
    const workflow = parseSystemJson(
      await readFile(join(fixtures, 'schema-3-workflow.json'), 'utf8'),
    );
    assert.equal(workflow.steps.length, 10);
    assert.deepEqual(validateSystem(workflow), []);
    assert.equal(
      systemRevision(workflow),
      'a96c1f71adde3a616e179c5a6b8a2fc4adb5e0d896e44f85dbbad25bdf996664',
      'the revision of a published workflow must not change, or its links stop matching',
    );
    for (const platformId of PLATFORM_ORDER) {
      assert.ok(compileCompletePrompt(workflow, platformId).includes('Outside check'));
    }
    assert.ok(compileReadmeSpec(workflow).length > 0);
    assert.ok(renderDarkModeSafeSvg(workflow).startsWith('<svg'));

    const index = parseRepoIndexJson(
      await readFile(join(fixtures, 'schema-3-index.json'), 'utf8'),
      'owner/repo',
    );
    assert.deepEqual(
      index.workflows.map((entry) => entry.id),
      ['frozen-fixture', 'grouped'],
    );
    assert.equal(index.workflows[1].group, 'From the essay');
  });

  it('says in plain words when a file is from another schema version', async () => {
    const story = findStarter('write-a-story');
    const earlier = /made with an earlier version of Agent Systems Studio/;
    const newer = /made with a newer version of Agent Systems Studio/;
    assert.throws(() => parseSystemJson(JSON.stringify({ ...story, schemaVersion: 2 })), earlier);
    assert.throws(() => parseSystemJson(JSON.stringify({ ...story, schemaVersion: 4 })), newer);
    assert.throws(
      () => parseRepoIndexJson(JSON.stringify({ ...STARTER_CATALOG, schemaVersion: 2 }), 'a/b'),
      /The workflow list in a\/b was made with an earlier version/,
    );
    assert.throws(() => parseRepoIndexJson('{"schemaVersion":3}', 'a/b'), /Invalid index.json/);
    assert.throws(() => parseRepoIndexJson('not json', 'a/b'), /Invalid index.json in a\/b/);
    // A file with no usable version keeps the schema's own message.
    assert.throws(
      () => parseSystemJson(JSON.stringify({ ...story, schemaVersion: 'three' })),
      /Invalid workflow JSON \(schemaVersion\)/,
    );

    // The same message reaches someone who opens an older repository by link.
    const olderRepo = async (input) =>
      String(input).endsWith('/index.json')
        ? new Response(JSON.stringify({ schemaVersion: 2, workflows: [] }), { status: 200 })
        : new Response('Not found', { status: 404 });
    await assert.rejects(loadFromGitHub({ repo: 'a/b', ref: 'main' }, olderRepo), earlier);
    const olderWorkflow = async (input) =>
      String(input).endsWith('/story/system.json')
        ? new Response(JSON.stringify({ ...story, schemaVersion: 2 }), { status: 200 })
        : new Response('Not found', { status: 404 });
    await assert.rejects(
      loadFromGitHub({ repo: 'a/b', ref: 'main', path: 'story' }, olderWorkflow),
      earlier,
    );
  });

  it('offers a starter’s link only while the starter repository lists it unchanged', async () => {
    const indexUrl = 'https://raw.githubusercontent.com/agent-sciences/systems/main/index.json';
    const serving =
      (body, status = 200) =>
      async (input) => {
        assert.equal(String(input), indexUrl);
        return new Response(body, { status });
      };
    const listed = await fetchListedRevisions(
      'agent-sciences/systems',
      'main',
      serving(JSON.stringify(STARTER_CATALOG)),
    );
    assert.equal(Object.keys(listed).length, ALL_STARTERS.length);

    const story = findStarter('write-a-story');
    assert.equal(isPublishedStarter(story, listed), true);
    assert.equal(isPublishedStarter({ ...story, name: 'My story' }, listed), false);
    assert.equal(isPublishedStarter(story, { ...listed, 'write-a-story': '000000000000' }), false);
    assert.equal(isPublishedStarter(story, { prover: listed.prover }), false);
    assert.equal(isPublishedStarter(story, { 'write-a-story': 'a' }), false);
    assert.equal(isPublishedStarter(story, undefined), false);

    // A repository that is missing, private, older or unreachable lists nothing, and never throws.
    for (const fetcher of [
      serving('Not found', 404),
      serving('not json'),
      serving(JSON.stringify({ ...STARTER_CATALOG, schemaVersion: 2 })),
      async () => {
        throw new TypeError('Failed to fetch');
      },
    ]) {
      assert.equal(
        await fetchListedRevisions('agent-sciences/systems', 'main', fetcher),
        undefined,
      );
    }
    assert.equal(await fetchListedRevisions('not a repository'), undefined);
  });

  it('applies component recipes cleanly and resolves mini-topology icons', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    assert.equal(stepIconKind(story.steps[0]), 'unusual');
    assert.equal(stepIconKind(story.steps[2]), 'single');
    assert.equal(stepIconKind(story.steps[3]), 'single');
    const recipe = COMPONENT_REGISTRY['work-alone'].recipes.find((p) => p.id === 'image');
    assert.ok(recipe);
    const updated = recipe.apply(story.steps[2]);
    assert.deepEqual(updated.capabilities, ['image-generation']);
    assert.equal(updated.executionContext, 'main-session');
    assert.equal(updated.component, undefined);
  });

  it('deleteStep splices upstream inputs, clears retries, and keeps workflows valid', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);

    const withoutWrite = deleteStep(story, 'write');
    assert.equal(withoutWrite.steps.length, 3);
    assert.deepEqual(withoutWrite.steps.find((s) => s.id === 'edit')?.inputs, ['select']);
    assert.equal(withoutWrite.layout?.write, undefined);
    assert.deepEqual(validateSystem(withoutWrite), []);

    const withoutPremises = deleteStep(story, 'premises');
    assert.deepEqual(withoutPremises.steps.find((s) => s.id === 'select')?.inputs, [
      '$input:topic',
    ]);
    assert.deepEqual(validateSystem(withoutPremises), []);

    const withoutEdit = deleteStep(story, 'edit');
    assert.equal(withoutEdit.outputStepId, undefined);
    assert.equal(resolveOutputStep(withoutEdit)?.id, 'write');
    assert.deepEqual(validateSystem(withoutEdit), []);

    const minutes = findStarter('prepare-meeting-minutes');
    assert.ok(minutes);
    const withoutDraft = deleteStep(minutes, 'draft');
    const verify = withoutDraft.steps.find((s) => s.id === 'verify');
    assert.equal(verify?.kind, 'check');
    assert.equal(verify.retry, undefined);
    assert.ok(verify.inputs.includes('extract'));
    assert.deepEqual(validateSystem(withoutDraft), []);
  });

  it('lays the flow out top to bottom with skip and retry edges in gutters', () => {
    const story = findStarter('write-a-story');
    const layout = flowLayout(story);
    assert.deepEqual(layout.rows, [['premises'], ['select'], ['write'], ['edit']]);
    assert.deepEqual(layout.numberOf, { premises: 1, select: 2, write: 3, edit: 4 });
    const kinds = Object.fromEntries(layout.edges.map((e) => [`${e.from}>${e.to}`, e.kind]));
    assert.deepEqual(kinds, {
      'premises>select': 'next',
      'select>write': 'next',
      'select>edit': 'skip',
      'write>edit': 'next',
    });
    assert.equal(layout.skipLanes, 1);
    assert.equal(layout.retryLanes, 0);
    assert.equal(layout.edges.find((e) => e.kind === 'skip')?.label, 'Winning sketch');

    const proverWorkflow = findStarter('prover');
    const prover = flowLayout(proverWorkflow);
    const retry = prover.edges.find((e) => e.kind === 'retry');
    assert.deepEqual(
      [retry?.from, retry?.to, retry?.label],
      ['judge', 'explore', 'Explore again (max 1)'],
    );
    assert.equal(prover.retryLanes, 1);
    assert.match(renderDarkModeSafeSvg(proverWorkflow), />Explore again \(max 1\)</);

    const minutesWorkflow = findStarter('prepare-meeting-minutes');
    const minutesRetry = flowLayout(minutesWorkflow).edges.find((e) => e.kind === 'retry');
    assert.deepEqual(
      [minutesRetry?.from, minutesRetry?.to, minutesRetry?.label],
      ['verify', 'draft', 'Send back (max 1)'],
    );
    assert.match(renderDarkModeSafeSvg(minutesWorkflow), />Send back \(max 1\)</);

    // Parallel sibling steps share a row and compile with settled-wave isolation
    const siblingDag = {
      ...newBlankSystem('Parallel branches'),
      steps: [
        {
          id: 'branch-a',
          kind: 'single',
          name: 'Branch A',
          task: 'Draft angle A.',
          inputs: ['$input:topic'],
          outputLabel: 'Note A',
        },
        {
          id: 'branch-b',
          kind: 'single',
          name: 'Branch B',
          task: 'Draft angle B.',
          inputs: ['$input:topic'],
          outputLabel: 'Note B',
        },
        {
          id: 'merge',
          kind: 'single',
          name: 'Merge',
          task: 'Combine both branches.',
          inputs: ['branch-a', 'branch-b'],
          outputLabel: 'Merged',
        },
      ],
    };
    assert.deepEqual(flowLayout(siblingDag).rows, [['branch-a', 'branch-b'], ['merge']]);
    assert.match(
      compileCompletePrompt(siblingDag, 'chatgpt-paid'),
      /Parallel wave \(Step 1, Step 2\):.*run them independently with zero cross-visibility/,
    );

    // nextWorkflowInput avoids duplicate IDs after removing an earlier input
    let multiInput = appendStep(newBlankSystem('Inputs test'), 'work-alone').system;
    multiInput = { ...multiInput, inputs: [...multiInput.inputs, nextWorkflowInput(multiInput)] };
    multiInput = { ...multiInput, inputs: [...multiInput.inputs, nextWorkflowInput(multiInput)] };
    multiInput = {
      ...multiInput,
      inputs: multiInput.inputs.filter((inp) => inp.id !== 'input-2'),
    };
    const nextInp = nextWorkflowInput(multiInput);
    assert.equal(nextInp.id, 'input-4');
    assert.equal(nextInp.shared, false);
    assert.deepEqual(
      validateSystem({ ...multiInput, inputs: [...multiInput.inputs, nextInp] }),
      [],
    );

    // SVG badges pluralize retries and display multi-evaluator counterfactual counts without clipping
    const cfMulti = structuredClone(findStarter('review-a-draft'));
    cfMulti.steps[2].evaluators = 2;
    cfMulti.steps[2].retry.maxRetries = 2;
    const cfMultiSvg = renderDarkModeSafeSvg(cfMulti);
    assert.match(cfMultiSvg, />Counterfactual \(2\) · 2 retries</);
    assert.equal(cfMultiSvg.includes('…'), false);
    delete cfMulti.steps[2].retry;
    assert.match(renderDarkModeSafeSvg(cfMulti), />Counterfactual · 2 judges</);
    const multiRetryProver = structuredClone(proverWorkflow);
    multiRetryProver.steps[2].retry.maxRetries = 2;
    assert.match(renderDarkModeSafeSvg(multiRetryProver), />Uninvolved · max 2 retries</);

    const twoSkips = structuredClone(story);
    twoSkips.steps.find((s) => s.id === 'edit').inputs.push('premises');
    const lanes = flowLayout(twoSkips);
    assert.equal(lanes.skipLanes, 2);
    assert.notEqual(
      lanes.edges.find((e) => e.id === 'data:premises->edit')?.lane,
      lanes.edges.find((e) => e.id === 'data:select->edit')?.lane,
    );
  });

  it('keeps the rounds of a repeated workflow in columns', () => {
    const single = (id, inputs, extra = {}) => ({
      id,
      kind: 'single',
      name: id,
      task: `Do ${id}.`,
      inputs,
      outputLabel: `${id} out`,
      ...extra,
    });
    const each = (id, list) => ({
      id,
      kind: 'map',
      name: id,
      task: `Do ${id}.`,
      inputs: [list],
      listInput: list,
      maxItems: 3,
      outputLabel: `${id} out`,
    });
    // An unrolled loop: each round expands the round before it and adds to a kept list.
    const rounds = {
      ...newBlankSystem('Rounds'),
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
    assert.deepEqual(validateSystem(rounds), []);
    const layout = flowLayout(rounds);
    assert.deepEqual(layout.rows, [
      ['seed'],
      ['expand-1'],
      ['keep-1', 'expand-2'],
      ['keep-2', 'expand-3'],
      ['keep-3'],
      ['finish'],
    ]);
    // The first expansion and the last kept list take the columns they continue. The seed and
    // the finish are not the same kind of step as either column, so they stay centred.
    assert.deepEqual(layout.slots, [
      ['seed'],
      [null, 'expand-1'],
      ['keep-1', 'expand-2'],
      ['keep-2', 'expand-3'],
      ['keep-3', null],
      ['finish'],
    ]);
    // The seed reaches the first kept list down the column the row between leaves empty.
    const seedToKeep = layout.edges.find((e) => e.id === 'data:seed->keep-1');
    assert.deepEqual([seedToKeep?.kind, seedToKeep?.label], ['drop', 'seed out']);
    assert.equal(layout.skipLanes, 0);

    // A read that would have to pass through a card goes round in the gutter as before.
    const longRead = structuredClone(rounds);
    longRead.steps.find((s) => s.id === 'keep-2').inputs.push('seed');
    const longLayout = flowLayout(longRead);
    assert.equal(longLayout.edges.find((e) => e.id === 'data:seed->keep-2')?.kind, 'skip');
    assert.equal(longLayout.skipLanes, 1);

    // A last step of the same kind as the column it reads from goes on down that column.
    const likeFinish = structuredClone(rounds);
    delete likeFinish.steps.at(-1).executionContext;
    assert.deepEqual(flowLayout(likeFinish).slots.at(-1), ['finish', null]);

    // A step that could continue either column is centred under both, as a merge is.
    const twoLanes = {
      ...newBlankSystem('Two lanes'),
      steps: [
        single('a-1', []),
        single('b-1', []),
        single('a-2', ['a-1']),
        single('b-2', ['b-1']),
        single('merge', ['a-2', 'b-2']),
      ],
    };
    assert.deepEqual(flowLayout(twoLanes).slots, [['a-1', 'b-1'], ['a-2', 'b-2'], ['merge']]);

    // One wide row makes no column: a fan-out and its merge stay centred.
    const fanOut = {
      ...newBlankSystem('Fan out'),
      steps: [
        single('start', []),
        single('left', ['start']),
        single('right', ['start']),
        single('join', ['left', 'right']),
      ],
    };
    assert.deepEqual(flowLayout(fanOut).slots, [['start'], ['left', 'right'], ['join']]);

    // None of the built-in starters repeat rounds right now, so every starter keeps its rows as-is.
    for (const starter of ALL_STARTERS) {
      const starterLayout = flowLayout(starter);
      assert.deepEqual(starterLayout.slots, starterLayout.rows);
    }
  });

  it('inserts, appends, and duplicates steps while keeping workflows valid', () => {
    const story = findStarter('write-a-story');

    const inserted = insertStepBetween(story, 'outside-check', 'select', 'write');
    const added = inserted.system.steps.find((s) => s.id === inserted.stepId);
    assert.equal(added?.kind, 'check');
    assert.deepEqual(added.inputs, ['select']);
    assert.deepEqual(added.retry, { targetStepId: 'select', maxRetries: 1 });
    assert.deepEqual(inserted.system.steps.find((s) => s.id === 'write')?.inputs, [
      '$input:topic',
      inserted.stepId,
    ]);
    assert.deepEqual(inserted.system.steps.find((s) => s.id === 'edit')?.inputs, [
      'select',
      'write',
    ]);
    assert.deepEqual(validateSystem(inserted.system), []);

    const withPreset = insertStepBetween(story, 'work-alone', 'write', 'edit', 'edit');
    assert.equal(
      withPreset.system.steps.find((s) => s.id === withPreset.stepId)?.name,
      'Edit & polish',
    );
    assert.deepEqual(validateSystem(withPreset.system), []);

    const appended = appendStep(story, 'outside-check');
    assert.equal(appended.system.outputStepId, appended.stepId);
    assert.deepEqual(appended.system.steps.at(-1).inputs, ['edit']);
    assert.deepEqual(validateSystem(appended.system), []);

    // "Verify against source" explicitly attaches the unambiguous single non-shared source input
    const grounded = appendStep(story, 'outside-check', 'ground-source');
    assert.deepEqual(grounded.system.steps.at(-1).inputs, ['$input:topic', 'edit']);
    assert.deepEqual(validateSystem(grounded.system), []);

    const first = appendStep(newBlankSystem(), 'work-apart');
    assert.deepEqual(first.system.steps[0].inputs, ['$input:topic']);
    assert.deepEqual(validateSystem(first.system), []);

    const duplicated = duplicateStep(story, 'write');
    assert.ok(duplicated);
    const copy = duplicated.system.steps.find((s) => s.id === duplicated.stepId);
    assert.notEqual(copy.id, 'write');
    assert.equal(copy.name, 'Write the story copy');
    assert.deepEqual(copy.inputs, ['$input:topic', 'select']);
    assert.equal(resolveOutputStep(duplicated.system)?.id, 'edit');
    assert.deepEqual(validateSystem(duplicated.system), []);
    assert.equal(duplicateStep(story, 'missing'), undefined);
  });

  it('starts a blank workflow so every step sees the input and the output names agree', () => {
    const blank = newBlankSystem();
    assert.equal(blank.schemaVersion, 3);
    assert.equal(blank.name, 'Untitled workflow');
    assert.equal(blank.description, '');
    assert.equal(blank.inputs[0].shared, true);
    assert.deepEqual(
      validateSystem(blank).map((i) => i.message),
      ['Add at least one step to run or share this workflow.'],
    );

    let wf = appendStep(blank, 'work-apart').system;
    wf = appendStep(wf, 'choose').system;
    wf = appendStep(wf, 'work-alone').system;
    const prompt = compileCompletePrompt(wf, 'chatgpt-paid');
    assert.equal(prompt.match(/\*\*Topic\*\* \*\(system input\)\*/g)?.length, 3);
    assert.doesNotMatch(prompt, /\n\n\n/);

    let prev = blank;
    let next = followOutputName(prev, appendStep(prev, 'work-alone').system);
    assert.equal(next.outputName, 'Draft');
    prev = next;
    next = followOutputName(prev, appendStep(prev, 'outside-check').system);
    assert.equal(next.outputName, 'Verified result');
    prev = next;
    const relabel = (system, outputLabel) => ({
      ...system,
      steps: system.steps.map((s) => (s.kind === 'check' ? { ...s, outputLabel } : s)),
    });
    const cleared = followOutputName(prev, relabel(prev, ''));
    assert.equal(cleared.outputName, 'Final result');
    assert.equal(
      followOutputName(cleared, relabel(cleared, 'Verified post')).outputName,
      'Verified post',
    );
    assert.equal(
      followOutputName(prev, relabel(prev, 'Verified post')).outputName,
      'Verified post',
    );
    const named = { ...prev, outputName: 'Revised blog post' };
    assert.equal(followOutputName(prev, named).outputName, 'Revised blog post');
    assert.equal(
      followOutputName(named, relabel(named, 'Checked post')).outputName,
      'Revised blog post',
    );
    const minutes = findStarter('prepare-meeting-minutes');
    assert.equal(
      followOutputName(minutes, relabel(minutes, 'Checked')).outputName,
      minutes.outputName,
    );

    // Recipes carry domain-neutral wording
    const angles = COMPONENT_REGISTRY['work-apart'].recipes.find((p) => p.id === 'angles');
    const source = COMPONENT_REGISTRY['outside-check'].recipes.find(
      (p) => p.id === 'ground-source',
    );
    const presetText = JSON.stringify([
      angles.apply(appendStep(blank, 'work-apart').system.steps[0]),
      source.apply(appendStep(blank, 'outside-check').system.steps[0]),
    ]);
    assert.doesNotMatch(presetText, /decisions|commitments|owner|quote/i);
  });

  it('persists per-workflow drafts including blank workflows in v3 storage', () => {
    const map = new Map();
    const storage = {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, v),
      removeItem: (k) => map.delete(k),
    };

    const story = findStarter('write-a-story');
    assert.ok(story);
    const editedStory = structuredClone(story);
    editedStory.name = 'Custom story';

    const sKey = starterDraftKey(story.id);
    upsertDraft(
      {
        key: sKey,
        origin: { kind: 'starter', starterId: story.id },
        baseRevision: systemRevision(story),
        system: editedStory,
        updatedAt: 100,
      },
      storage,
    );
    const blank = newBlankSystem('Scratchpad');
    const bKey = createLocalDraftKey('blank');
    upsertDraft(
      {
        key: bKey,
        origin: { kind: 'blank', label: 'Blank draft' },
        baseRevision: systemRevision(blank),
        system: blank,
        updatedAt: 200,
      },
      storage,
    );
    setLastActiveDraftKey(bKey, storage);

    const raw = JSON.parse(map.get(STORAGE_DRAFTS));
    raw['corrupt:1'] = { key: 'corrupt:1', origin: { kind: 'blank', label: 'bad' }, system: {} };
    map.set(STORAGE_DRAFTS, JSON.stringify(raw));

    const loaded = loadDrafts(storage);
    assert.equal(loaded[sKey]?.system.name, 'Custom story');
    assert.equal(loaded[bKey]?.system.steps.length, 0);
    assert.equal(loaded['corrupt:1'], undefined);
    assert.equal(getLastActiveDraftKey(storage), bKey);

    const unnamed = appendStep({ ...blank, name: '', outputName: '' }, 'work-apart').system;
    unnamed.steps[0].name = '';
    unnamed.inputs[0].name = '';
    const uKey = `${bKey}-unnamed`;
    upsertDraft(
      {
        key: uKey,
        origin: { kind: 'blank', label: 'Blank draft' },
        baseRevision: '',
        system: unnamed,
        updatedAt: 250,
      },
      storage,
    );
    const kept = loadDrafts(storage)[uKey];
    assert.equal(kept?.system.name, '');
    assert.equal(kept?.system.steps[0].name, '');
    assert.equal(kept?.system.steps.length, 1);

    deleteDraft(uKey, storage, storage);
    deleteDraft(bKey, storage, storage);
    assert.equal(loadDrafts(storage)[bKey], undefined);
    assert.equal(getLastActiveDraftKey(storage), undefined);

    const parked = parkStaleDraft(sKey, storage);
    assert.equal(parked[sKey], undefined);
    assert.equal(parked[staleDraftKey(sKey)]?.system.name, 'Custom story');
  });
});

describe('platforms, warnings, and prompt compilation', () => {
  it('opens every starter without a blocker on the default platform', () => {
    assert.equal(DEFAULT_PLATFORM, 'chatgpt-paid');
    for (const starter of ALL_STARTERS) {
      const blockers = assessPlatform(starter, DEFAULT_PLATFORM).filter(
        (f) => f.severity === 'hard',
      );
      assert.deepEqual(blockers, [], `${starter.id} has a blocker on ${DEFAULT_PLATFORM}`);
    }
    for (const platformId of ['chatgpt-paid', 'claude-paid', 'free-single-chat', 'codex']) {
      for (const starter of ALL_STARTERS) {
        for (const finding of assessPlatform(starter, platformId)) {
          assert.ok(finding.short.length > 0 && finding.short.length <= 80, finding.code);
        }
      }
    }
  });

  it('warns the author about a step that still has the wording it was added with', () => {
    // No starter ships with one, on any platform
    for (const starter of ALL_STARTERS) {
      for (const platformId of PLATFORM_ORDER) {
        assert.deepEqual(placeholderFindings(starter, platformId), [], starter.id);
      }
    }

    const story = findStarter('write-a-story');
    const added = appendStep(story, 'work-apart');
    const findings = placeholderFindings(added.system, 'chatgpt-paid');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].stepId, added.stepId);
    assert.equal(findings[0].severity, 'warning');
    assert.equal(findings[0].code, 'placeholder-wording');
    assert.equal(findings[0].short, 'Needs configuration');
    assert.match(findings[0].message, /^"Work apart" still has its default instructions/);

    // It is about the author's work, not about a platform: the platform's own assessment (which
    // the CLI and the published README read) leaves it out, and the author's view adds it first
    assert.ok(
      !assessPlatform(added.system, 'chatgpt-paid').some((f) => f.code === 'placeholder-wording'),
    );
    const forAuthor = assessForAuthor(added.system, 'chatgpt-paid');
    assert.equal(forAuthor[0].code, 'placeholder-wording');
    assert.equal(forAuthor.length, assessPlatform(added.system, 'chatgpt-paid').length + 1);

    // A step started from an example, or with wording of its own, is written
    const fromExample = appendStep(story, 'work-apart', 'angles');
    assert.deepEqual(placeholderFindings(fromExample.system, 'chatgpt-paid'), []);
    const written = {
      ...added.system,
      steps: added.system.steps.map((step) =>
        step.id === added.stepId ? { ...step, task: 'Suggest a title.' } : step,
      ),
    };
    assert.deepEqual(placeholderFindings(written, 'chatgpt-paid'), []);

    // Every Layer-1 component starts as a placeholder until edited or given a recipe
    for (const compId of COMPONENT_ORDER) {
      const one = appendStep(newBlankSystem(), compId);
      assert.equal(placeholderFindings(one.system, 'claude-paid').length, 1, compId);
    }
  });

  it('splits code-execution (supported on web chat) from run-tests (coding agents only)', () => {
    const wf = appendStep(newBlankSystem('Sandbox check'), 'work-alone').system;
    wf.steps[0].capabilities = ['code-execution'];
    assert.equal(assessPlatform(wf, 'chatgpt-paid').filter((f) => f.severity === 'hard').length, 0);
    assert.equal(assessPlatform(wf, 'claude-paid').filter((f) => f.severity === 'hard').length, 0);

    wf.steps[0].capabilities = ['run-tests'];
    assert.ok(
      assessPlatform(wf, 'chatgpt-paid').some(
        (f) => f.severity === 'hard' && f.code === 'unsupported-run-tests',
      ),
    );
    assert.equal(assessPlatform(wf, 'claude-code').filter((f) => f.severity === 'hard').length, 0);
  });

  it('flags image-generation as hard-unsupported on Claude & Claude Code, supported on ChatGPT', () => {
    const img = findStarter('create-an-image');
    assert.ok(img);
    assert.equal(
      assessPlatform(img, 'chatgpt-paid').filter((f) => f.severity === 'hard').length,
      0,
    );
    assert.ok(
      assessPlatform(img, 'claude-paid').some(
        (f) => f.severity === 'hard' && f.code === 'unsupported-image-generation',
      ),
    );
    const multi = assessPlatforms(img, ['chatgpt-paid', 'claude-paid']);
    assert.equal(multi.hardCount, 1);
    assert.ok(multi.byStep['render']?.length >= 1);
  });

  it('surfaces ChatGPT Work tip, Claude Pro /config tip, human checkpoint note, and step-specific free warnings', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    assert.ok(
      assessPlatform(story, 'chatgpt-paid').some(
        (f) => f.code === 'setup-note' && /Work/i.test(f.message) && /Chat/i.test(f.message),
      ),
    );
    assert.ok(
      assessPlatform(story, 'claude-paid').some(
        (f) => f.code === 'setup-note' && /\/config/.test(f.message),
      ),
    );
    const prover = findStarter('prover');
    assert.ok(prover);
    const quota = assessPlatform(prover, 'chatgpt-paid').find((f) => f.code === 'quota-pressure');
    assert.equal(quota?.message, 'About 13–26 agent runs may hit rate limits on ChatGPT (Paid).');

    // Step-specific single-chat degradation on Outside check
    const checkWarn = assessPlatform(prover, 'free-single-chat').find(
      (f) => f.stepId === 'judge' && f.code === 'single-chat-degraded',
    );
    assert.match(checkWarn?.message ?? '', /not independent/);

    // Human checkpoint costs 0 agent runs and emits a reassuring info finding
    const humanFlow = appendStep(newBlankSystem('Human gate'), 'ask-me', 'ask-human').system;
    assert.equal(stepCalls(humanFlow.steps[0], humanFlow), 0);
    assert.ok(
      assessPlatform(humanFlow, 'chatgpt-paid').some(
        (f) => f.code === 'human-checkpoint' && f.severity === 'info',
      ),
    );
    assert.match(compileCompletePrompt(humanFlow, 'chatgpt-paid'), /STOP completely/);

    const freePrompt = compileCompletePrompt(story, 'free-single-chat', { topic: 'A bear' });
    assert.match(freePrompt, /Mandatory honesty disclosure/);
    assert.match(freePrompt, /\*\*Topic\*\*: A bear/);
  });

  it('fixes binary ACCEPT/REJECT, conditional onExhausted, verified stutter, backtracking wording, and counterfactuals', () => {
    const prover = findStarter('prover');
    const minutes = findStarter('prepare-meeting-minutes');
    const review = findStarter('review-a-draft');
    assert.ok(prover && minutes && review);

    const proverPrompt = compileCompletePrompt(prover, 'chatgpt-paid');
    // Binary ACCEPT / REJECT only — no unmapped REVISE state
    assert.doesNotMatch(proverPrompt, /`REVISE`/);
    assert.match(proverPrompt, /Return `ACCEPT` or `REJECT`/);
    // Backtracking to Work apart uses Ruled-out approaches
    assert.match(proverPrompt, /Ruled-out approaches/);
    // Conditional onExhausted prefix
    assert.match(
      proverPrompt,
      /If the retry limit is reached without acceptance: report the unresolved gap/,
    );
    // Blind Round 1 & team roles compiled on Work together
    assert.match(proverPrompt, /Round 1 runs blind and in parallel/);
    assert.match(proverPrompt, /- \*\*Team roles:\*\*/);
    // No doubled "verified Verified..." stutter on minutes or review
    const minutesPrompt = compileCompletePrompt(minutes, 'chatgpt-paid');
    assert.doesNotMatch(minutesPrompt, /verified \*\*Verified/i);
    assert.match(minutesPrompt, /Revision objections/);

    // Counterfactual check compiles built-in falsification procedure
    const reviewPrompt = compileCompletePrompt(review, 'chatgpt-paid');
    assert.match(reviewPrompt, /Construct 2–4 concrete flipped scenarios/);

    // Non-retry check explicitly specifies REJECT behavior
    const noRetryReview = structuredClone(review);
    delete noRetryReview.steps[2].retry;
    assert.match(
      compileCompletePrompt(noRetryReview, 'chatgpt-paid'),
      /On `REJECT`, do not forward the draft as approved; present the falsifying counterfactual/,
    );

    // Multi-evaluator checks use binary unanimous rule
    const multiEval = structuredClone(prover);
    multiEval.steps[2].evaluators = 3;
    assert.match(
      compileCompletePrompt(multiEval, 'chatgpt-paid'),
      /All evaluators must return `ACCEPT` to accept; if any evaluator returns `REJECT`/,
    );

    // Work each apart (`map`) infers call count and names the upstream split artifact
    let mapFlow = appendStep(newBlankSystem('Split & map'), 'split-into-parts').system;
    mapFlow = appendStep(mapFlow, 'work-each-apart').system;
    assert.equal(stepCalls(mapFlow.steps[1], mapFlow), 4);
    assert.match(
      compileCompletePrompt(mapFlow, 'chatgpt-paid'),
      /1 isolated fresh subagent per item from `Parts` \(Step 1 · Split into parts\)/,
    );

    // compileShortPrompt carries explicit multiline user inputs verbatim
    const longTranscript =
      'Line 1: Maya approved Tuesday hours.\nLine 2: Priya owns booking slots.';
    const shortWithInput = compileShortPrompt(
      minutes,
      'https://raw.githubusercontent.com/agent-sciences/systems/main/prepare-meeting-minutes/README.md',
      { transcript: longTranscript },
    );
    assert.ok(shortWithInput.includes('Line 1: Maya approved Tuesday hours.'));
    assert.equal(shortWithInput.includes('[paste or attach'), false);

    // Generic README shortPrompt (no explicit values) uses placeholder for long samples
    const genericShort = compileShortPrompt(
      minutes,
      'https://raw.githubusercontent.com/agent-sciences/systems/main/prepare-meeting-minutes/README.md',
    );
    assert.ok(genericShort.includes('[paste or attach meeting transcript below]'));

    // Call estimation stays accurate regardless of step array order
    assert.equal(estimateCalls(prover).baseCalls, 13);
    assert.equal(estimateCalls(prover).maxCallsWithRetries, 26);
    const reversed = { ...structuredClone(prover), steps: [...prover.steps].reverse() };
    assert.equal(estimateCalls(reversed).maxCallsWithRetries, 26);
    assert.match(
      compileStepPreview(prover, 'judge', 'claude-paid'),
      /If the retry limit is reached without acceptance/,
    );
  });

  it('pins every built-in starter: revision, compiled prompt on every registered platform, README spec and 3-line prompt', async () => {
    const snapshotPath = resolve(import.meta.dirname, 'starter-prompts.snapshot.json');
    const actual = Object.fromEntries(
      [...ALL_STARTERS]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((starter) => [
          starter.id,
          {
            revision: systemRevision(starter),
            prompts: Object.fromEntries(
              PLATFORM_ORDER.map((platformId) => [
                platformId,
                compileCompletePrompt(starter, platformId),
              ]),
            ),
            readmeSpec: compileReadmeSpec(starter),
            shortPrompt: compileShortPrompt(
              starter,
              `https://raw.githubusercontent.com/example/systems/main/${starter.id}/README.md`,
            ),
          },
        ]),
    );
    if (process.env.UPDATE_STARTER_SNAPSHOT) {
      await writeFile(snapshotPath, `${JSON.stringify(actual, null, 2)}\n`);
    }
    const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'));
    assert.deepEqual(Object.keys(actual), Object.keys(snapshot).sort());

    for (const starter of ALL_STARTERS) {
      const expected = snapshot[starter.id];
      const now = actual[starter.id];
      assert.equal(now.revision, expected.revision, `revision drifted for ${starter.id}`);
      assert.deepEqual(Object.keys(expected.prompts), [...PLATFORM_ORDER]);
      for (const platformId of PLATFORM_ORDER) {
        assert.equal(
          now.prompts[platformId],
          expected.prompts[platformId],
          `compiled prompt drifted for ${starter.id} on ${platformId}`,
        );
      }
      assert.equal(now.readmeSpec, expected.readmeSpec, `README spec drifted for ${starter.id}`);
      assert.equal(
        now.shortPrompt,
        expected.shortPrompt,
        `3-line prompt drifted for ${starter.id}`,
      );
    }
  });

  it('keeps every component name in COMPONENT_REGISTRY identical to its compiled prompt label', () => {
    for (const compId of COMPONENT_ORDER) {
      const { system, stepId } = appendStep(newBlankSystem('Label check'), compId);
      const step = system.steps.find((s) => s.id === stepId);
      assert.ok(step);
      const comp = resolveComponent(step);
      assert.equal(comp.id, compId);
      const prompt = compileCompletePrompt(system, DEFAULT_PLATFORM);
      assert.ok(
        prompt.includes(`## Step 1 · ${step.name} *(${comp.name})*`),
        `expected compiled prompt to use COMPONENT_REGISTRY.${compId}.name ("${comp.name}")`,
      );
    }
  });
});

describe('GitHub bundles, ZIP builder, and rate-limit-safe loader', () => {
  it('routes skip-column edges under the card row so labels never overlap intermediate cards', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const bundle = buildGitHubBundle(story, {
      repo: 'agent-sciences/systems',
      subdir: 'write-a-story',
    });
    assert.ok(bundle.svg.includes('fill: #F8F1EB;'));
    assert.ok(!bundle.svg.includes('<script'));
    assert.ok(!/href\s*=\s*["']https?:\/\//i.test(bundle.svg));
    assert.ok(bundle.svg.includes('>1. Sample diverse ideas</text>'));
    assert.ok(bundle.svg.includes('>Passes winner only</text>'));
    assert.ok(bundle.svg.lastIndexOf('Winning sketch') > bundle.svg.lastIndexOf('class="card"'));
    const matches = [
      ...bundle.svg.matchAll(
        /<text class="edge-label" x="\d+" y="(\d+)"[^>]*>Winning sketch<\/text>/g,
      ),
    ].map((m) => Number(m[1]));
    assert.equal(matches.length, 2);
    assert.ok(
      matches.some((y) => y > 150),
      `Expected skip-column Winning sketch label below cards (y > 150), got ${JSON.stringify(matches)}`,
    );
  });

  it('parses full GitHub URLs, tree/blob paths, and raw URLs cleanly', () => {
    assert.deepEqual(parseGitHubLocation('agent-sciences/systems'), {
      repo: 'agent-sciences/systems',
    });
    assert.deepEqual(
      parseGitHubLocation('https://github.com/agent-sciences/systems/tree/main/write-a-story'),
      { repo: 'agent-sciences/systems', ref: 'main', path: 'write-a-story' },
    );
    assert.deepEqual(
      parseGitHubLocation('https://github.com/agent-sciences/systems/blob/dev/prover/README.md'),
      { repo: 'agent-sciences/systems', ref: 'dev', path: 'prover' },
    );
    assert.deepEqual(
      parseGitHubLocation(
        'https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
      ),
      { repo: 'agent-sciences/systems', ref: 'main', path: 'write-a-story' },
    );
  });

  it('builds a valid pure-JS ZIP archive with PK headers and stored entries', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const bundle = buildGitHubBundle(story, {
      repo: 'agent-sciences/systems',
      subdir: 'write-a-story',
    });
    const zip = buildBundleZip({
      'write-a-story/README.md': bundle.readme,
      'write-a-story/diagram.svg': bundle.svg,
      'write-a-story/system.json': bundle.json,
      ...(bundle.exampleRunMd ? { 'write-a-story/example-run.md': bundle.exampleRunMd } : {}),
    });
    assert.equal(zip[0], 0x50);
    assert.equal(zip[1], 0x4b);
    assert.equal(zip[2], 0x03);
    assert.equal(zip[3], 0x04);
    const decoded = new TextDecoder().decode(zip);
    assert.ok(decoded.includes('write-a-story/README.md'));
    assert.ok(decoded.includes('write-a-story/system.json'));
    assert.ok(decoded.includes('write-a-story/example-run.md'));
  });

  it('defaults copy-paste prompt URLs to raw.githubusercontent.com and keeps human pageUrl on github.com', () => {
    const multi = buildMultiWorkflowRepo(ALL_STARTERS, {
      repo: 'agent-sciences/systems',
      ref: 'main',
    });
    assert.equal(multi.index.schemaVersion, 3);
    assert.equal(multi.index.workflows.length, ALL_STARTERS.length);
    assert.ok(multi.rootReadme.includes('| [**Write a story**](./write-a-story/) |'));
    const story = multi.workflows['write-a-story'];
    assert.equal(
      story.promptUrl,
      'https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
    );
    assert.equal(
      story.pageUrl,
      'https://github.com/agent-sciences/systems/tree/main/write-a-story',
    );
    assert.ok(
      story.readme.includes(
        'URL: https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
      ),
    );
    assert.ok(
      story.readme.includes(
        'https://agent-sciences.github.io/builder/?repo=agent-sciences%2Fsystems&ref=main&path=write-a-story',
      ),
    );
    assert.ok(story.readme.includes('https://agent-sciences.org/'));
    assert.ok(multi.rootReadme.includes('https://agent-sciences.org/'));
    assert.ok(multi.rootReadme.includes('## Try one right now (Write a story)'));
    // The transcript demo is kept outside the README a chat reads to run the workflow.
    const minutes = multi.workflows['prepare-meeting-minutes'];
    assert.ok(!minutes.readme.includes('Maya (Clinic Lead)'));
    assert.ok(minutes.exampleRunMd.includes('Maya (Clinic Lead)'));

    // Tree URL style remains opt-in
    const treeBundle = buildGitHubBundle(findStarter('write-a-story'), {
      repo: 'agent-sciences/systems',
      subdir: 'write-a-story',
      promptUrlStyle: 'tree',
    });
    assert.equal(
      treeBundle.promptUrl,
      'https://github.com/agent-sciences/systems/tree/main/write-a-story',
    );
  });

  it('loads subfolder and multi-workflow index.json directly from raw.githubusercontent.com with zero API calls', async () => {
    const multi = buildMultiWorkflowRepo(ALL_STARTERS, { repo: 'agent-sciences/systems' });
    const seen = [];
    const mockFetch = async (input) => {
      const url = String(input);
      seen.push(url);
      if (url === 'https://raw.githubusercontent.com/agent-sciences/systems/main/index.json') {
        return new Response(multi.indexJson, { status: 200 });
      }
      if (
        url === 'https://raw.githubusercontent.com/agent-sciences/systems/main/prover/system.json'
      ) {
        return new Response(multi.workflows['prover'].json, { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    };

    const loaded = await loadFromGitHub(
      { repo: 'agent-sciences/systems', ref: 'main', system: 'prover' },
      mockFetch,
    );
    assert.equal(loaded.system.id, 'prover');
    assert.equal(loaded.catalog?.workflows.length, ALL_STARTERS.length);
    assert.equal(loaded.usedApiFallback, false);
    assert.ok(seen.every((u) => !u.includes('api.github.com') && !u.includes('/HEAD/')));
  });

  it('recognises a starter repository copy as the built-in starter', () => {
    const prover = findStarter('prover');
    const fromStarterRepo = { repo: 'Agent-Sciences/Systems', ref: 'main', system: prover };
    const repos = ['agent-sciences/systems'];
    assert.equal(matchOfficialStarter(fromStarterRepo, repos)?.id, 'prover');
    assert.equal(
      matchOfficialStarter({ ...fromStarterRepo, repo: DEFAULT_STARTER_REPO })?.id,
      'prover',
    );
    assert.equal(
      matchOfficialStarter({ ...fromStarterRepo, repo: 'alice/systems' }, repos),
      undefined,
    );
    assert.equal(matchOfficialStarter({ ...fromStarterRepo, ref: 'dev' }, repos), undefined);
    assert.equal(
      matchOfficialStarter({ ...fromStarterRepo, system: { ...prover, name: 'My prover' } }, repos),
      undefined,
    );
    const catalog = repoIndexSchema.parse(STARTER_CATALOG);
    assert.equal(matchOfficialStarter({ ...fromStarterRepo, catalog }, repos)?.id, 'prover');
    const extra = {
      ...catalog,
      workflows: [
        ...catalog.workflows,
        { id: 'new-one', name: 'New one', description: '', path: 'new-one', revision: 'abc123' },
      ],
    };
    assert.equal(matchOfficialStarter({ ...fromStarterRepo, catalog: extra }, repos), undefined);
  });

  it('lists the built-in starters as a v3 catalog', () => {
    const catalog = repoIndexSchema.parse(STARTER_CATALOG);
    assert.equal(catalog.schemaVersion, 3);
    assert.equal(DEFAULT_STARTER.id, 'write-a-story');
    assert.equal(DEFAULT_STARTER_REPO, 'agent-sciences/systems');
    assert.deepEqual(
      catalog.workflows.map((entry) => entry.id),
      ['prover', 'write-a-story', 'prepare-meeting-minutes', 'create-an-image', 'review-a-draft'],
    );
    assert.deepEqual(
      catalog.workflows.map((entry) => entry.id),
      PRACTICAL_STARTERS.map((starter) => starter.id),
    );
    for (const entry of catalog.workflows) {
      assert.equal(entry.revision, systemRevision(findStarter(entry.id)).slice(0, 12));
    }
  });

  it('merges a workflow into a repo catalog without losing the others, and builds the upload link', () => {
    const index = {
      schemaVersion: 3,
      name: 'Team flows',
      description: 'Shared',
      workflows: [
        { id: 'a', name: 'A', description: '', path: 'a', revision: '1' },
        { id: 'b', name: 'B', description: '', path: 'b', revision: '1', group: 'Experiments' },
      ],
    };
    const added = mergeRepoIndex(index, {
      id: 'c',
      name: 'C',
      description: '',
      path: 'c',
      revision: '9',
    });
    assert.deepEqual(
      added.workflows.map((w) => w.id),
      ['a', 'b', 'c'],
    );
    assert.equal(index.workflows.length, 2, 'the loaded catalog is not mutated');

    const replaced = mergeRepoIndex(index, {
      id: 'b',
      name: 'B, edited',
      description: '',
      path: 'b',
      revision: '2',
    });
    assert.deepEqual(
      replaced.workflows.map((w) => w.id),
      ['a', 'b'],
    );
    assert.equal(replaced.workflows[1].name, 'B, edited');
    assert.equal(replaced.workflows[1].revision, '2');
    assert.equal(replaced.workflows[1].group, 'Experiments');
    const renamed = mergeRepoIndex(index, {
      id: 'a-renamed',
      name: 'A',
      description: '',
      path: 'a/',
      revision: '3',
    });
    assert.equal(renamed.workflows.length, 2);
    assert.equal(renamed.workflows[0].id, 'a-renamed');
    assert.ok(repoIndexSchema.safeParse(replaced).success);

    assert.equal(buildUploadUrl('alice/flows'), 'https://github.com/alice/flows/upload/main');
    assert.equal(
      buildUploadUrl('alice/flows', 'feature/x'),
      'https://github.com/alice/flows/upload/feature/x',
    );
  });

  it('exercises CLI build-repo end-to-end (including raw default URL & sibling example-run.md)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agent-systems-cli-'));
    try {
      const cli = resolve(import.meta.dirname, '../src/cli.ts');
      await execFileAsync(process.execPath, [
        cli,
        'build-repo',
        '--repo',
        'agent-sciences/systems',
        '--out',
        dir,
      ]);
      const indexText = await readFile(join(dir, 'index.json'), 'utf8');
      const index = JSON.parse(indexText);
      assert.equal(index.schemaVersion, 3);
      assert.equal(index.workflows.length, ALL_STARTERS.length);
      const readme = await readFile(join(dir, 'write-a-story/README.md'), 'utf8');
      assert.ok(
        readme.includes(
          'URL: https://raw.githubusercontent.com/agent-sciences/systems/main/write-a-story/README.md',
        ),
      );
      assert.ok(readme.includes('./example-run.md'));
      const exampleDoc = await readFile(join(dir, 'write-a-story/example-run.md'), 'utf8');
      assert.ok(exampleDoc.includes('Every Two Hours'));
      assert.ok(exampleDoc.includes('Claude Fable 5.2 High'));
      assert.equal(exampleDoc.includes('earlier version'), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('palette inserts, the input node, and examples', () => {
  it('inserts a step after the selected one, keeping every reader connected', () => {
    const story = findStarter('write-a-story');
    const { system, stepId } = insertAfter(story, 'outside-check', 'select');
    const added = system.steps.find((s) => s.id === stepId);
    assert.deepEqual(added.inputs, ['select']);
    assert.deepEqual(added.retry, { targetStepId: 'select', maxRetries: 1 });
    assert.equal(system.steps[system.steps.findIndex((s) => s.id === 'select') + 1].id, stepId);
    for (const reader of ['write', 'edit']) {
      const inputs = system.steps.find((s) => s.id === reader).inputs;
      assert.ok(
        inputs.includes(stepId) && !inputs.includes('select'),
        `${reader} reads the new step`,
      );
    }
    assert.equal(resolveOutputStep(system).id, 'edit');
    assert.deepEqual(validateSystem(system), []);

    const atEnd = insertAfter(story, 'work-alone', 'edit');
    assert.equal(resolveOutputStep(atEnd.system).id, atEnd.stepId);
    assert.deepEqual(atEnd.system.steps.at(-1).inputs, ['edit']);
    assert.deepEqual(validateSystem(atEnd.system), []);

    const copy = duplicateStep(story, 'write');
    const afterCopy = insertAfter(copy.system, 'work-alone', copy.stepId);
    assert.equal(resolveOutputStep(afterCopy.system).id, 'edit');
    assert.deepEqual(afterCopy.system.steps.find((s) => s.id === afterCopy.stepId).inputs, [
      copy.stepId,
    ]);

    assert.equal(
      resolveOutputStep(insertAfter(story, 'work-alone', 'nope').system).id,
      insertAfter(story, 'work-alone', 'nope').stepId,
    );
  });

  it('says what adding a step changed: where it went, what it rewired, and whether the result moved', () => {
    const story = findStarter('write-a-story');
    const committed = (result) => followOutputName(story, result.system);

    // At the end: it takes over the result, which is the part nobody would otherwise notice
    const end = appendStep(story, 'work-apart');
    const atEnd = describePlacement(story, committed(end), end.stepId);
    assert.equal(
      atEnd.message,
      'Added Work apart after Edit the story. It now produces the final output.',
    );
    assert.equal(atEnd.outputMoved, true);
    assert.deepEqual(atEnd.changedEdges, [`data:edit->${end.stepId}`]);

    // Between two steps: the result stays, and the connectors on either side are the changed ones
    const mid = insertStepBetween(story, 'outside-check', 'select', 'write');
    const between = describePlacement(story, committed(mid), mid.stepId);
    assert.equal(between.message, 'Added Outside check after Choose a premise.');
    assert.equal(between.outputMoved, false);
    assert.deepEqual(
      [...between.changedEdges].sort(),
      [
        `data:${mid.stepId}->write`,
        `data:select->${mid.stepId}`,
        `retry:${mid.stepId}->select`,
      ].sort(),
    );
    // The other reader of "Choose a premise" was not touched, so its connector is not marked
    assert.ok(!between.changedEdges.includes('data:select->edit'));

    // At the start
    const first = prependStep(story, 'work-alone');
    const atStart = describePlacement(story, committed(first), first.stepId);
    assert.equal(atStart.message, 'Added Work alone at the start.');
    assert.equal(atStart.outputMoved, false);
    assert.deepEqual(atStart.changedEdges, [`data:${first.stepId}->premises`]);

    // The first step of a blank workflow: there was no result before, so none moved
    const blank = newBlankSystem();
    const only = appendStep(blank, 'choose');
    const onBlank = describePlacement(blank, followOutputName(blank, only.system), only.stepId);
    assert.equal(onBlank.message, 'Added Choose.');
    assert.equal(onBlank.outputMoved, false);
    assert.deepEqual(onBlank.changedEdges, []);

    assert.equal(describePlacement(story, story, 'not-a-step').message, '');
  });

  it('lays out the inputs as a start node: connectors to the first row, chips on later readers', () => {
    const story = findStarter('write-a-story');
    assert.deepEqual(flowInputs(story, flowLayout(story)), {
      lines: [{ id: 'topic', name: 'Topic', shared: false }],
      targets: ['premises'],
      chips: { write: ['Topic'] },
    });

    const prover = findStarter('prover');
    assert.deepEqual(flowInputs(prover, flowLayout(prover)), {
      lines: [{ id: 'problem', name: 'Problem', shared: true }],
      targets: ['explore'],
      chips: {},
    });

    const mixed = {
      ...newBlankSystem('Mixed inputs'),
      inputs: [
        { id: 'brief', name: 'Brief', shared: true, required: true },
        { id: 'tone', name: 'Tone', shared: false, required: true },
      ],
      steps: [
        {
          id: 'opening',
          kind: 'single',
          name: 'Opening',
          task: 'Write opening.',
          inputs: ['$input:brief'],
        },
        {
          id: 'ending',
          kind: 'single',
          name: 'Ending',
          task: 'Write ending.',
          inputs: ['$input:brief'],
        },
        {
          id: 'assemble',
          kind: 'single',
          name: 'Assemble',
          task: 'Join them.',
          inputs: ['opening', 'ending', '$input:tone'],
        },
      ],
    };
    const inputs = flowInputs(mixed, flowLayout(mixed));
    assert.deepEqual(
      inputs.lines.map((line) => [line.name, line.shared]),
      [
        ['Brief', true],
        ['Tone', false],
      ],
    );
    assert.deepEqual(inputs.targets, ['opening', 'ending']);
    assert.deepEqual(inputs.chips, { assemble: ['Tone'] });

    const blank = newBlankSystem();
    assert.deepEqual(flowInputs(blank, flowLayout(blank)), {
      lines: [{ id: 'topic', name: 'Topic', shared: true }],
      targets: [],
      chips: {},
    });
  });

  it('lays out the result as one end node fed by the output step', () => {
    const image = findStarter('create-an-image');
    assert.deepEqual(flowOutput(image, flowLayout(image)), {
      name: 'Final image and art direction notes',
      from: 'render',
      direct: true,
    });

    const appended = appendStep(image, 'work-alone');
    assert.equal(flowOutput(appended.system, flowLayout(appended.system)).from, appended.stepId);

    const early = { ...image, outputStepId: 'brief' };
    assert.deepEqual(flowOutput(early, flowLayout(early)), {
      name: 'Final image and art direction notes',
      from: 'brief',
      direct: false,
    });

    for (const starter of ALL_STARTERS) {
      const output = flowOutput(starter, flowLayout(starter));
      assert.equal(output.name, starter.outputName);
      assert.equal(output.from, resolveOutputStep(starter).id);
      assert.equal(output.direct, true, starter.id);
    }

    const blank = newBlankSystem();
    assert.equal(flowOutput(blank, flowLayout(blank)), undefined);
  });

  it('offers examples while a step’s wording is a default or an example, and applies them cleanly', () => {
    const { system, stepId } = appendStep(newBlankSystem(), 'work-alone');
    const fresh = system.steps.find((s) => s.id === stepId);
    assert.deepEqual(stepExampleState(fresh), { untouched: true });

    const image = applyStepExample(fresh, 'image');
    assert.deepEqual(stepExampleState(image), { untouched: true, recipeId: 'image' });
    assert.deepEqual(image.capabilities, ['image-generation']);
    assert.equal(image.id, stepId);
    assert.deepEqual(image.inputs, fresh.inputs);
    const draft = applyStepExample(image, 'draft');
    assert.deepEqual(stepExampleState(draft), { untouched: true, recipeId: 'draft' });
    assert.equal(draft.capabilities, undefined);
    assert.equal(draft.executionContext, undefined);

    assert.equal(stepExampleState({ ...draft, task: 'My own task.' }).untouched, false);
    assert.equal(stepExampleState({ ...draft, name: 'My step' }).untouched, false);
    const check = insertAfter(system, 'outside-check', stepId);
    const checkStep = check.system.steps.find((s) => s.id === check.stepId);
    assert.equal(stepExampleState(checkStep).untouched, true);
    assert.equal(stepExampleState({ ...checkStep, criterion: 'Mine.' }).untouched, false);
    const verified = applyStepExample(checkStep, 'ground-source');
    assert.deepEqual(
      verified.retry,
      checkStep.retry,
      'an example keeps where the check sends work back',
    );
    const parallel = appendStep(newBlankSystem(), 'work-apart');
    const angles = applyStepExample(parallel.system.steps[0], 'angles');
    assert.equal(stepExampleState(angles).recipeId, 'angles');
    assert.equal(matchesRecipeExactly(angles), 'angles');
    assert.equal(stepExampleState({ ...angles, roles: ['Only one angle.'] }).untouched, false);
    // Changing a numeric count detaches the exact recipe match while leaving wording untouched
    assert.deepEqual(stepExampleState({ ...angles, members: 5 }), { untouched: true });
    assert.equal(matchesRecipeExactly({ ...angles, members: 5 }), undefined);
    assert.equal(hasDefaultWording({ ...angles, members: 5 }), false);

    for (const compId of COMPONENT_ORDER) {
      const base = appendStep(newBlankSystem(), compId).system.steps[0];
      for (const recipe of COMPONENT_REGISTRY[compId].recipes) {
        assert.equal(stepExampleState(applyStepExample(base, recipe.id)).recipeId, recipe.id);
      }
    }
  });

  it('prepends a step between the input node and row 1, keeping downstream steps connected', () => {
    const story = findStarter('write-a-story');
    const prepended = prependStep(story, 'work-alone');
    assert.deepEqual(validateSystem(prepended.system), []);
    const layout = flowLayout(prepended.system);
    assert.deepEqual(layout.rows[0], [prepended.stepId]);
    const added = prepended.system.steps.find((s) => s.id === prepended.stepId);
    const premises = prepended.system.steps.find((s) => s.id === 'premises');
    assert.deepEqual(added.inputs, ['$input:topic']);
    assert.ok(premises.inputs.includes(prepended.stepId));
    assert.equal(prepended.system.outputStepId, 'edit');

    const blankPrepended = prependStep(newBlankSystem(), 'work-apart');
    assert.deepEqual(validateSystem(blankPrepended.system), []);
    assert.equal(blankPrepended.system.steps.length, 1);
  });

  it('packages example runs without changing revisions, keeps them outside README.md, and omits them from compact #z= links', async () => {
    for (const starter of ALL_STARTERS) {
      assert.equal(hasExampleRun(starter), true, `${starter.id} should ship with an example run`);
      const { exampleRun: _ignored, ...withoutExample } = starter;
      assert.equal(
        systemRevision(starter),
        systemRevision(withoutExample),
        `exampleRun must not alter semantic revision for ${starter.id}`,
      );
      // Minutes were recorded with this exact workflow before chat attachment intake was added.
      const recordedWorkflow = structuredClone(starter);
      if (starter.id === 'prepare-meeting-minutes') delete recordedWorkflow.inputs[0].source;
      // Create an image keeps the example recorded against the earlier 9-step revision for now,
      // so the Studio shows it as recorded from an earlier version until a new run is recorded.
      if (starter.id === 'create-an-image') {
        assert.equal(starter.exampleRun?.revision, 'b3bad1c69eec');
      } else {
        assert.equal(starter.exampleRun?.revision, systemRevision(recordedWorkflow).slice(0, 12));
        assert.deepEqual(
          starter.exampleRun.inputs,
          Object.fromEntries(starter.inputs.map((i) => [i.id, i.sample])),
        );
      }
      assert.ok(starter.exampleRun?.model, `${starter.id} exampleRun should record model`);
      assert.equal(matchedComparison(starter.exampleRun)?.model, starter.exampleRun.model);
    }

    const story = findStarter('write-a-story');
    assert.equal(sameExampleRun(story.exampleRun, structuredClone(story.exampleRun)), true);
    assert.equal(
      sameExampleRun(story.exampleRun, { ...story.exampleRun, output: 'Different story' }),
      false,
    );
    assert.equal(
      cleanExampleRun({ output: '', stepOutputs: { premises: '' }, note: '' }),
      undefined,
    );

    const withStepOutputs = {
      ...story,
      exampleRun: {
        ...story.exampleRun,
        stepOutputs: { premises: 'Sample premises', select: 'Sample sketch' },
      },
    };
    const withoutPremises = deleteStep(withStepOutputs, 'premises');
    assert.equal(withoutPremises.exampleRun?.stepOutputs?.premises, undefined);
    assert.ok(withoutPremises.exampleRun?.stepOutputs?.select);
    assert.ok(withoutPremises.exampleRun?.output);

    // Example run lives in sibling example-run.md (linked from README) so chat hosts never anchor on it
    const bundle = buildGitHubBundle(story, {
      repo: 'agent-sciences/systems',
      subdir: 'write-a-story',
    });
    assert.equal(bundle.readme.includes('Every Two Hours'), false);
    assert.ok(bundle.readme.includes('[**See an example run →**](./example-run.md)'));
    assert.ok(bundle.exampleRunMd?.includes('Every Two Hours'));
    assert.deepEqual(
      parseSystemJson(bundle.json).exampleRun.singlePrompt,
      story.exampleRun.singlePrompt,
    );
    assert.ok(bundle.exampleRunMd?.includes('## Single-prompt output'));
    assert.ok(bundle.exampleRunMd?.includes(story.exampleRun.singlePrompt.output));
    assert.ok(!bundle.readme.includes('Windfalls'));
    assert.equal(bundle.exampleRunMd?.includes('earlier version'), false);

    const { exampleRun: _dropped, ...noExample } = story;
    const plainBundle = buildGitHubBundle(noExample, { repo: 'agent-sciences/systems' });
    assert.equal(plainBundle.exampleRunMd, undefined);
    assert.equal(plainBundle.readme.includes('./example-run.md'), false);

    const compactLink = await encodeShareFragment(
      story,
      'https://agent-sciences.github.io/builder/',
    );
    assert.ok(compactLink.includes('#z='));
    assert.ok(compactLink.length < 2200);
    const compactDecoded = await decodeShareFragment(new URL(compactLink).hash);
    assert.equal(hasExampleRun(compactDecoded), false);
    assert.equal(systemRevision(compactDecoded), systemRevision(story));

    const hugeExample = {
      ...story,
      exampleRun: {
        output: 'A'.repeat(19_500),
        stepOutputs: {
          premises: 'B'.repeat(19_500),
        },
      },
    };
    const fallbackLink = await encodeShareFragment(
      hugeExample,
      'https://agent-sciences.github.io/builder/',
    );
    const fallbackDecoded = await decodeShareFragment(new URL(fallbackLink).hash);
    assert.equal(hasExampleRun(fallbackDecoded), false);
    assert.equal(systemRevision(fallbackDecoded), systemRevision(story));
  });
});

describe('Phase A pre-publish fixes', () => {
  it('emits scratch output file paths and named verified artifacts on Outside check steps', () => {
    const minutes = findStarter('prepare-meeting-minutes');
    const withFollowup = appendStep(minutes, 'work-alone').system;
    const claudeCodePrompt = compileCompletePrompt(withFollowup, 'claude-code');
    assert.match(
      claudeCodePrompt,
      /- \*\*Output artifact:\*\* `Verified minutes` → write to `\/tmp\/agent-system-prepare-meeting-minutes-<run-id>\/03-verified-minutes\.md`/,
    );
    assert.match(claudeCodePrompt, /forward the verified `Draft minutes` as `Verified minutes`/);
    assert.match(
      claudeCodePrompt,
      /`Verified minutes` \*\(from Step 3 · Verify minutes\)\* \(`\/tmp\/agent-system-prepare-meeting-minutes-<run-id>\/03-verified-minutes\.md`\)/,
    );

    const prover = findStarter('prover');
    assert.equal(prover.steps[2].outputLabel, 'Verified proof');
    const codexProver = compileCompletePrompt(prover, 'codex');
    assert.match(codexProver, /forward the verified `Proof` as `Verified proof`/);
    assert.match(
      codexProver,
      /- \*\*Output artifact:\*\* `Verified proof` → write to `\/tmp\/agent-system-prover-<run-id>\/03-verified-proof\.md`/,
    );

    assert.match(
      compileCompletePrompt(minutes, 'chatgpt-paid'),
      /forward the verified `Draft minutes` as `Verified minutes`/,
    );
  });

  it('halts dependent downstream steps on non-terminal REJECT unless author sets a continuation rule', () => {
    const base = {
      ...newBlankSystem('Mid-check workflow'),
      steps: [
        {
          id: 'draft',
          kind: 'single',
          name: 'Draft memo',
          task: 'Draft a short memo.',
          inputs: ['$input:topic'],
          outputLabel: 'Draft memo',
        },
        {
          id: 'gate',
          kind: 'check',
          name: 'Check memo',
          strategy: 'criteria',
          criterion: 'Accept only if all figures match.',
          evaluators: 1,
          inputs: ['draft'],
          outputLabel: 'Verified memo',
        },
        {
          id: 'polish',
          kind: 'single',
          name: 'Polish memo',
          task: 'Tighten the verified memo.',
          inputs: ['gate'],
          outputLabel: 'Final memo',
        },
      ],
    };

    // Non-terminal check without retry must explicitly stop downstream steps on REJECT
    const noRetryPrompt = compileCompletePrompt(base, 'chatgpt-paid');
    assert.match(
      noRetryPrompt,
      /On `REJECT`, stop dependent downstream steps and present the verdict and specific objections clearly\./,
    );
    assert.match(
      noRetryPrompt,
      /Unless halted by an earlier check, present the \*\*Final result\*\*/,
    );
    assert.match(
      compileReadmeSpec(base),
      /On `REJECT`, stop dependent downstream steps and present the verdict/,
    );

    // A non-terminal check on an unrelated side branch must not alter the final response line
    const sideBranch = {
      ...newBlankSystem('Side check workflow'),
      outputStepId: 'main',
      steps: [
        {
          id: 'main',
          kind: 'single',
          name: 'Main answer',
          task: 'Produce the main answer.',
          inputs: ['$input:topic'],
          outputLabel: 'Answer',
        },
        {
          id: 'side-draft',
          kind: 'single',
          name: 'Side draft',
          task: 'Draft side note.',
          inputs: ['$input:topic'],
          outputLabel: 'Side draft',
        },
        {
          id: 'side-check',
          kind: 'check',
          name: 'Side check',
          strategy: 'criteria',
          criterion: 'Accept if valid.',
          evaluators: 1,
          inputs: ['side-draft'],
          outputLabel: 'Side verified',
        },
        {
          id: 'side-after',
          kind: 'single',
          name: 'Side followup',
          task: 'Follow up.',
          inputs: ['side-check'],
          outputLabel: 'Side followup',
        },
      ],
    };
    assert.doesNotMatch(
      compileCompletePrompt(sideBranch, 'chatgpt-paid'),
      /Unless halted by an earlier check/,
    );

    // Non-terminal check with retry and default exhaustion must also stop downstream steps
    const withDefaultRetry = structuredClone(base);
    withDefaultRetry.steps[1].retry = { targetStepId: 'draft', maxRetries: 1 };
    const defaultRetryPrompt = compileCompletePrompt(withDefaultRetry, 'chatgpt-paid');
    assert.match(
      defaultRetryPrompt,
      /If the retry limit is reached without acceptance: stop dependent downstream steps and present the verdict and unresolved objections clearly\./,
    );
    assert.match(defaultRetryPrompt, /Unless halted by an earlier check/);

    const customRetry = structuredClone(withDefaultRetry);
    customRetry.steps[1].retry.onExhausted =
      'Proceed with the clearest draft and flag unresolved figures.';
    const customPrompt = compileCompletePrompt(customRetry, 'chatgpt-paid');
    assert.match(
      customPrompt,
      /If the retry limit is reached without acceptance: proceed with the clearest draft and flag unresolved figures\./,
    );
    assert.doesNotMatch(customPrompt, /Unless halted by an earlier check/);
  });

  it('prevents withCheckDefaults from leaking restricted inputs while wiring Verify against source', () => {
    const restricted = {
      ...newBlankSystem('Restricted source'),
      inputs: [{ id: 'secret', name: 'Holdout rubric', shared: false, required: true }],
      steps: [
        {
          id: 'draft',
          kind: 'single',
          name: 'Draft answer',
          task: 'Draft an answer.',
          inputs: [],
          outputLabel: 'Draft',
        },
      ],
    };
    const genericCheck = appendStep(restricted, 'outside-check');
    assert.deepEqual(genericCheck.system.steps[1].inputs, ['draft']);

    // Unambiguous single non-shared input gets attached by Verify against source recipe
    const groundedCheck = appendStep(restricted, 'outside-check', 'ground-source');
    assert.deepEqual(groundedCheck.system.steps[1].inputs, ['$input:secret', 'draft']);

    // Multiple non-shared inputs stay safe (does not guess or leak private rubrics)
    const multiRestricted = {
      ...restricted,
      inputs: [
        { id: 'doc', name: 'Source doc', shared: false, required: true },
        { id: 'rubric', name: 'Private rubric', shared: false, required: true },
      ],
    };
    const safeGrounded = appendStep(multiRestricted, 'outside-check', 'ground-source');
    assert.deepEqual(safeGrounded.system.steps[1].inputs, ['draft']);

    // Shared inputs already reach every step automatically, so ground-source does not duplicate them
    const sharedMinutes = findStarter('prepare-meeting-minutes');
    const sharedGrounded = appendStep(sharedMinutes, 'outside-check', 'ground-source');
    assert.deepEqual(sharedGrounded.system.steps.at(-1).inputs, ['verify']);
  });

  it('isolates retry subgraphs, bounds map calls, guards 0-call workflows, and checks parallel waves', () => {
    // 1. Retry subgraph must NOT overcount an unrelated parallel sibling branch
    const branched = {
      ...newBlankSystem('Retry subgraph test'),
      steps: [
        {
          id: 'a',
          kind: 'parallel',
          name: 'Explore A',
          members: 3,
          task: 'Explore branch A.',
          inputs: ['$input:topic'],
          outputLabel: 'Branch A',
        },
        {
          id: 'side',
          kind: 'team',
          name: 'Unrelated side team',
          members: 4,
          rounds: 2,
          task: 'Run an independent 9-call side analysis.',
          inputs: ['$input:topic'],
          outputLabel: 'Side notes',
        },
        {
          id: 'b',
          kind: 'single',
          name: 'Draft A',
          task: 'Draft from branch A.',
          inputs: ['a'],
          outputLabel: 'Draft A',
        },
        {
          id: 'check-a',
          kind: 'check',
          name: 'Check A',
          strategy: 'criteria',
          criterion: 'Accept if sound.',
          evaluators: 1,
          retry: { targetStepId: 'a', maxRetries: 1 },
          inputs: ['b'],
          outputLabel: 'Verified A',
        },
        {
          id: 'merge',
          kind: 'single',
          name: 'Merge',
          task: 'Combine verified A and side notes.',
          inputs: ['check-a', 'side'],
          outputLabel: 'Final',
        },
      ],
    };
    // Base: a(3) + side(9) + b(1) + check-a(1) + merge(1) = 15
    // Retry loop covers ONLY a(3) + b(1) + check-a(1) = 5 (NOT side(9)!)
    const calls = estimateCalls(branched);
    assert.equal(calls.baseCalls, 15);
    assert.equal(calls.maxCallsWithRetries, 20);
    assert.equal(calls.hasRetries, true);
    assert.equal(calls.hasVariableItems, false);

    // 2. Map step over unknown list length tracks upper bound (maxItems) and triggers quota warning
    const bigPerItem = {
      ...newBlankSystem('Many items'),
      steps: [
        {
          id: 'map',
          kind: 'map',
          name: 'Review each item',
          maxItems: 32,
          task: 'Review your assigned item independently.',
          inputs: ['$input:topic'],
          outputLabel: 'Item reviews',
        },
      ],
    };
    const perItemCalls = estimateCalls(bigPerItem);
    assert.equal(stepCalls(bigPerItem.steps[0], bigPerItem), 3);
    assert.equal(stepMaxCalls(bigPerItem.steps[0], bigPerItem), 32);
    assert.equal(perItemCalls.baseCalls, 3);
    assert.equal(perItemCalls.maxCallsWithRetries, 32);
    assert.equal(perItemCalls.hasVariableItems, true);
    assert.equal(perItemCalls.hasRetries, false);
    assert.ok(
      assessPlatform(bigPerItem, 'chatgpt-paid').some(
        (f) => f.code === 'quota-pressure' && f.message.includes('3–32'),
      ),
    );
    assert.ok(
      assessPlatform(bigPerItem, 'chatgpt-paid').some((f) => f.code === 'batched-parallelism'),
    );
    const bigBundle = buildGitHubBundle(bigPerItem, { repo: 'owner/repo' });
    assert.match(bigBundle.readme, /~3–32 agent runs \(up to item limit\)/);
    assert.doesNotMatch(bigBundle.readme, /\(with retries\)/);

    // 3. Human-only 0-call workflow uses clear wording instead of "~0 agent runs"
    const humanOnly = appendStep(newBlankSystem('Human choice'), 'ask-me', 'ask-human').system;
    assert.deepEqual(estimateCalls(humanOnly), {
      baseCalls: 0,
      maxCallsWithRetries: 0,
      hasVariableItems: false,
      hasRetries: false,
    });
    const humanBundle = buildGitHubBundle(humanOnly, { repo: 'owner/repo' });
    assert.match(humanBundle.readme, /No subagent runs — pauses for you/);
    assert.doesNotMatch(humanBundle.readme, /~0 agent runs/);

    // 4. Same-rank parallel wave exceeding batchCap emits batched-parallel-wave on ChatGPT (4) but not Claude (6)
    const wave = {
      ...newBlankSystem('Wide wave'),
      steps: [
        {
          id: 'p1',
          kind: 'parallel',
          name: 'Group 1',
          members: 3,
          task: 'Analyze angle set 1.',
          inputs: ['$input:topic'],
          outputLabel: 'Set 1',
        },
        {
          id: 'p2',
          kind: 'parallel',
          name: 'Group 2',
          members: 3,
          task: 'Analyze angle set 2.',
          inputs: ['$input:topic'],
          outputLabel: 'Set 2',
        },
      ],
    };
    assert.ok(
      assessPlatform(wave, 'chatgpt-paid').some(
        (f) => f.code === 'batched-parallel-wave' && f.message.includes('6 subagents'),
      ),
    );
    assert.equal(
      assessPlatform(wave, 'claude-paid').some((f) => f.code === 'batched-parallel-wave'),
      false,
    );

    // 5. Same-rank wave containing a 0-concurrency human step alongside one parallel step must NOT trigger batched-parallel-wave
    const waveWithHuman = {
      ...newBlankSystem('Single subagent step + human'),
      steps: [
        {
          id: 'p1',
          kind: 'parallel',
          name: 'Wide parallel',
          members: 6,
          task: 'Explore 6 angles.',
          inputs: ['$input:topic'],
          outputLabel: 'Angles',
        },
        {
          id: 'h1',
          kind: 'human',
          name: 'Ask me',
          task: 'Ask user to pick direction.',
          inputs: ['$input:topic'],
          outputLabel: 'Direction',
        },
      ],
    };
    assert.equal(
      assessPlatform(waveWithHuman, 'chatgpt-paid').some((f) => f.code === 'batched-parallel-wave'),
      false,
    );
  });

  it('keeps placeholder warnings active after numeric edits and omits dead 404 component refs', () => {
    const added = appendStep(newBlankSystem(), 'work-apart');
    const resized = {
      ...added.system,
      steps: added.system.steps.map((s) => (s.kind === 'parallel' ? { ...s, members: 4 } : s)),
    };
    assert.equal(hasDefaultWording(resized.steps[0]), true);
    assert.equal(placeholderFindings(resized, 'chatgpt-paid').length, 1);

    // No built-in starter or recipe ships a dead 404 component.ref
    for (const starter of ALL_STARTERS) {
      for (const step of starter.steps) {
        assert.equal(step.component, undefined, `${starter.id}.${step.id} should omit dead ref`);
      }
    }
    for (const compId of COMPONENT_ORDER) {
      const fresh = appendStep(newBlankSystem(), compId).system.steps[0];
      assert.equal(hasDefaultWording(fresh), true, `${compId} fresh step is placeholder`);
      for (const recipe of COMPONENT_REGISTRY[compId].recipes) {
        const applied = applyStepExample(fresh, recipe.id);
        assert.equal(applied.component, undefined, `${compId}.${recipe.id} should omit dead ref`);
        assert.equal(
          hasDefaultWording(applied),
          false,
          `${compId}.${recipe.id} clears placeholder warning`,
        );
        assert.equal(matchesRecipeExactly(applied), recipe.id);
      }
    }
  });

  it('detects compiler-only README drift in verifyPublishedReadme even when revision matches', () => {
    const prover = findStarter('prover');
    const bundle = buildGitHubBundle(prover, { repo: 'agent-sciences/systems', subdir: 'prover' });
    assert.equal(verifyPublishedReadme(prover, bundle.readme), undefined);

    // Revision mismatch caught
    const staleRev = bundle.readme.replace(bundle.revision, '000000000000');
    assert.match(verifyPublishedReadme(prover, staleRev) ?? '', /was not generated from revision/);

    // Same revision present, but execution specification wording drifted (compiler-only change)
    const driftedSpec = bundle.readme.replace(
      'Return `ACCEPT` or `REJECT`',
      'Return `PASS` or `FAIL`',
    );
    assert.match(
      verifyPublishedReadme(prover, driftedSpec) ?? '',
      /compiled execution specification drifted/,
    );
  });

  it('supports splitCap (capped default vs exact) and map.listInput validation, compilation, and cleanup', () => {
    let wf = newBlankSystem('Split & map with context');
    wf = {
      ...wf,
      inputs: [
        { id: 'doc', name: 'Source doc', shared: true, required: true },
        { id: 'items', name: 'Checklist items', shared: false, required: true },
      ],
    };
    wf = appendStep(wf, 'split-into-parts').system;
    wf = appendStep(wf, 'work-each-apart').system;
    // Wire the second workflow input into the map step too
    wf.steps[1].inputs.push('$input:items');
    assert.deepEqual(validateSystem(wf), []);
    assert.deepEqual(effectiveStepInputs(wf, wf.steps[1]), [
      'split-into-parts',
      '$input:items',
      '$input:doc',
    ]);

    // Default splitCap is capped ("at most 4"), auto listInput picks upstream split step
    const cappedPrompt = compileCompletePrompt(wf, 'chatgpt-paid');
    assert.match(
      cappedPrompt,
      /natural, non-overlapping indexed items \(`I1`, `I2`, …; \*\*at most 4\*\*\)/,
    );
    assert.match(renderDarkModeSafeSvg(wf), /Splits into up to 4 · 1 call/);
    assert.equal(resolveMapListInput(wf, wf.steps[1]), 'split-into-parts');
    assert.match(
      cappedPrompt,
      /1 isolated fresh subagent per item from `Parts` \(Step 1 · Split into parts\)/,
    );

    // Setting splitCap: false enforces exact count
    const exactSplit = structuredClone(wf);
    exactSplit.steps[0].splitCap = false;
    assert.match(
      compileCompletePrompt(exactSplit, 'chatgpt-paid'),
      /\*\*4 clean, non-overlapping indexed items\*\* \(`I1`–`I4`\)/,
    );
    assert.match(renderDarkModeSafeSvg(exactSplit), /Splits into 4 · 1 call/);

    // Switching listInput to the workflow input names that input and switches call upper bound to maxItems
    const mappedToInput = structuredClone(wf);
    mappedToInput.steps[1].listInput = '$input:items';
    assert.deepEqual(validateSystem(mappedToInput), []);
    assert.equal(resolveMapListInput(mappedToInput, mappedToInput.steps[1]), '$input:items');
    assert.equal(stepCalls(mappedToInput.steps[1], mappedToInput), 3);
    assert.equal(stepMaxCalls(mappedToInput.steps[1], mappedToInput), 8);
    assert.match(
      compileCompletePrompt(mappedToInput, 'chatgpt-paid'),
      /1 isolated fresh subagent per item from \*\*Checklist items\*\*/,
    );

    // Invalid listInput (not an active input of the step) fails validation
    const badList = structuredClone(wf);
    badList.steps[1].listInput = 'nonexistent';
    assert.ok(validateSystem(badList).some((i) => /item list/.test(i.message)));

    // Deleting the step referenced by listInput clears listInput cleanly
    const explicitStepList = structuredClone(wf);
    explicitStepList.steps[1].listInput = 'split-into-parts';
    const afterDelete = deleteStep(explicitStepList, 'split-into-parts');
    assert.equal(afterDelete.steps[0].listInput, undefined);
    assert.deepEqual(validateSystem(afterDelete), []);

    // Graph rewires (insertStepBetween, insertAfter, prependStep) keep listInput valid
    const between = insertStepBetween(
      explicitStepList,
      'work-alone',
      'split-into-parts',
      'work-each-apart',
    );
    assert.deepEqual(validateSystem(between.system), []);
    assert.equal(
      between.system.steps.find((s) => s.id === 'work-each-apart')?.listInput,
      between.stepId,
    );

    const after = insertAfter(explicitStepList, 'work-alone', 'split-into-parts');
    assert.deepEqual(validateSystem(after.system), []);
    assert.equal(
      after.system.steps.find((s) => s.id === 'work-each-apart')?.listInput,
      after.stepId,
    );

    const firstRowPerItem = {
      ...newBlankSystem('First row map'),
      inputs: [{ id: 'items', name: 'Items', shared: false, required: true }],
      steps: [
        {
          id: 'map',
          kind: 'map',
          name: 'Work each apart',
          maxItems: 8,
          listInput: '$input:items',
          task: 'Handle one item.',
          inputs: ['$input:items'],
          outputLabel: 'Item outputs',
        },
      ],
    };
    const prepended = prependStep(firstRowPerItem, 'work-alone');
    assert.deepEqual(validateSystem(prepended.system), []);
    assert.equal(prepended.system.steps.find((s) => s.id === 'map')?.listInput, undefined);
  });

  it('validates, formats, and flags staleness on exampleRun metadata without altering systemRevision', () => {
    const story = findStarter('write-a-story');
    const rev = systemRevision(story).slice(0, 12);
    const recorded = {
      ...structuredClone(story),
      exampleRun: {
        ...story.exampleRun,
        revision: rev,
        model: 'Claude Fable 5.2 High',
        mode: '4 fresh subagents (claude.ai Auto)',
        stats: '~3m 07s · 4 subagents',
      },
    };
    assert.equal(systemRevision(recorded), systemRevision(story));
    const parsed = parseSystemJson(JSON.stringify(recorded));
    assert.equal(parsed.exampleRun?.model, 'Claude Fable 5.2 High');
    assert.equal(parsed.exampleRun?.revision, rev);

    const freshDoc = formatExampleRunDocument(recorded);
    assert.ok(freshDoc?.includes('**Recorded run:** Claude Fable 5.2 High · 4 fresh subagents'));
    assert.equal(freshDoc?.includes('earlier version'), false);

    // Editing the workflow makes the recorded example stale
    const edited = structuredClone(recorded);
    edited.steps[0].task = 'Invent 5 very different premises.';
    const staleDoc = formatExampleRunDocument(edited);
    assert.ok(staleDoc?.includes('Recorded from an earlier version of this workflow'));

    // Tiny revision prefixes (< 8 chars) are treated as stale rather than matching by accident
    const shortRev = structuredClone(recorded);
    shortRev.exampleRun.revision = rev.slice(0, 2);
    assert.ok(
      formatExampleRunDocument(shortRev)?.includes(
        'Recorded from an earlier version of this workflow',
      ),
    );

    // verifyPublishedReadme anchors to ## Agent System Specification even if description contains "### Execution rules"
    const tricky = structuredClone(story);
    tricky.description = 'Includes literal ### Execution rules in description.';
    const trickyBundle = buildGitHubBundle(tricky, { repo: 'owner/repo' });
    assert.equal(verifyPublishedReadme(tricky, trickyBundle.readme), undefined);
  });
});

describe('Phase B unified Layer-1 Component Registry, safe conversion, and boundary cues', () => {
  it('exposes 10 orthogonal rail blocks across Explore · Develop · Converge · Verify over the 7-primitive kernel', () => {
    assert.deepEqual(COMPONENT_ROLES, ['explore', 'develop', 'converge', 'verify']);
    assert.equal(RAIL_ITEMS.length, 10);
    assert.deepEqual(
      railItemsByRole('explore').map((p) => p.id),
      ['unusual-options', 'work-apart'],
    );
    assert.deepEqual(
      railItemsByRole('develop').map((p) => p.id),
      ['work-alone', 'split-and-map', 'work-together'],
    );
    assert.deepEqual(
      railItemsByRole('converge').map((p) => p.id),
      ['choose', 'combine', 'ask-me'],
    );
    assert.deepEqual(
      railItemsByRole('verify').map((p) => p.id),
      ['outside-check', 'counterexample-check'],
    );

    // Every rail second line stays <= 27 chars so 248px sidebar never clips
    for (const item of RAIL_ITEMS) {
      assert.ok(
        item.railHelp.length <= 27,
        `${item.id} railHelp "${item.railHelp}" exceeds 27 chars (${item.railHelp.length})`,
      );
    }

    // Every rail item inserts cleanly on a blank workflow and validates under schemaVersion 3
    for (const item of RAIL_ITEMS) {
      const inserted = insertComponent(newBlankSystem(item.name), item.id, { kind: 'end' });
      assert.deepEqual(validateSystem(inserted.system), [], `${item.id} should be valid`);
      assert.equal(inserted.system.schemaVersion, 3);
      assert.equal(inserted.addedStepIds.length, item.motif === 'split-and-map' ? 2 : 1);
      assert.ok(STEP_KINDS.includes(inserted.system.steps[0].kind));
    }
    assert.equal(resolveRailItemId('single'), 'work-alone');
    assert.equal(resolveRailItemId('synthesize'), 'combine');
    assert.equal(resolveRailItemId('keep-disagreements'), 'combine');
    assert.equal(resolveRailItemId('split-and-map'), 'split-and-map');
    assert.equal(resolveRailItemId('human'), 'ask-me');
    assert.equal(resolveRailItemId('nope'), undefined);
  });

  it('validates, compiles, renders, and resolves first-class Combine (outputMode: combine)', () => {
    const wf = insertComponent(newBlankSystem('Merge flow'), 'combine', { kind: 'end' }).system;
    const step = wf.steps[0];
    assert.equal(step.kind, 'single');
    assert.equal(step.outputMode, 'combine');
    assert.equal(resolveComponent(step).id, 'combine');
    assert.equal(stepIconKind(step), 'synthesize');
    assert.deepEqual(systemPrinciples(wf), ['Preserve disagreements']);
    assert.equal(hasDefaultWording(step), true);

    const applied = applyStepExample(step, 'keep-disagreements');
    assert.equal(hasDefaultWording(applied), false);
    assert.equal(matchesRecipeExactly(applied), 'keep-disagreements');

    const promptSubagent = compileCompletePrompt({ ...wf, steps: [applied] }, 'chatgpt-paid');
    assert.match(promptSubagent, /Step 1 · Synthesize findings \*\(Combine\)\*/);
    assert.match(
      promptSubagent,
      /integrating all listed upstream outputs into one coherent result/,
    );
    const promptFree = compileCompletePrompt({ ...wf, steps: [applied] }, 'free-single-chat');
    assert.match(promptFree, /1 focused synthesis stage integrating all listed upstream outputs/);
    assert.match(renderDarkModeSafeSvg({ ...wf, steps: [applied] }), /Merges all · keeps tensions/);

    // Combine rejects stray itemCount and splitCap
    const badItemCount = structuredClone(wf);
    badItemCount.steps[0].itemCount = 5;
    assert.ok(validateSystem(badItemCount).some((i) => /itemCount/.test(i.message)));
    const badSplitCap = structuredClone(wf);
    badSplitCap.steps[0].splitCap = false;
    assert.ok(validateSystem(badSplitCap).some((i) => /splitCap/.test(i.message)));
  });

  it('converts components safely via convertStepToComponent without zombie states or validation errors', () => {
    // 1. Untouched Sample diverse ideas -> Work alone resets default name/task and strips itemCount
    const unusualWf = insertComponent(newBlankSystem('Convert'), 'unusual-options', {
      kind: 'end',
    }).system;
    const toAlone = convertStepToComponent(unusualWf.steps[0], 'work-alone');
    assert.equal(resolveComponent(toAlone).id, 'work-alone');
    assert.equal(toAlone.name, 'Work alone');
    assert.equal(toAlone.itemCount, undefined);
    assert.deepEqual(validateSystem({ ...unusualWf, steps: [toAlone] }), []);

    // 2. Custom-worded Outside check (no task, custom criterion) -> Work alone gets valid non-empty task and keeps custom name
    const checkWf = insertComponent(
      insertComponent(newBlankSystem('Check swap'), 'work-alone', { kind: 'end' }).system,
      'outside-check',
      { kind: 'end' },
    ).system;
    const customCheck = {
      ...checkWf.steps[1],
      name: 'Audit accuracy',
      criterion: 'Every citation matches the appendix.',
    };
    const checkToAlone = convertStepToComponent(customCheck, 'work-alone');
    assert.equal(checkToAlone.kind, 'single');
    assert.equal(checkToAlone.name, 'Audit accuracy');
    assert.ok(checkToAlone.task.trim().length > 0);
    assert.deepEqual(validateSystem({ ...checkWf, steps: [checkWf.steps[0], checkToAlone] }), []);

    // 3. Outside check -> Test a counterexample preserves retry, custom name, and custom criterion
    const checkToCounter = convertStepToComponent(customCheck, 'counterexample-check');
    assert.equal(resolveComponent(checkToCounter).id, 'counterexample-check');
    assert.equal(checkToCounter.name, 'Audit accuracy');
    assert.equal(checkToCounter.criterion, 'Every citation matches the appendix.');
    assert.deepEqual(checkToCounter.retry, customCheck.retry);
    assert.deepEqual(validateSystem({ ...checkWf, steps: [checkWf.steps[0], checkToCounter] }), []);

    // 4. Work alone with capabilities -> Ask me strips capabilities (human schema excludes them)
    const capStep = {
      ...checkWf.steps[0],
      name: 'Research step',
      task: 'Search recent papers.',
      capabilities: ['web-search'],
    };
    const toHuman = convertStepToComponent(capStep, 'ask-me');
    assert.equal(toHuman.kind, 'human');
    assert.equal('capabilities' in toHuman, false);
    assert.equal(toHuman.name, 'Research step');
    assert.equal(toHuman.task, 'Search recent papers.');
    assert.deepEqual(validateSystem({ ...newBlankSystem('Human'), steps: [toHuman] }), []);

    // 5. Work apart with 4 roles -> Work together carries roles and syncs members
    const apartWf = insertComponent(newBlankSystem('Roles swap'), 'work-apart', {
      kind: 'end',
    }).system;
    const withRoles = {
      ...apartWf.steps[0],
      name: 'Panel',
      members: 4,
      roles: ['A', 'B', 'C', 'D'],
    };
    const toTeam = convertStepToComponent(withRoles, 'work-together');
    assert.equal(toTeam.kind, 'team');
    assert.equal(toTeam.members, 4);
    assert.equal(toTeam.rounds, 2);
    assert.deepEqual(toTeam.roles, ['A', 'B', 'C', 'D']);
    assert.deepEqual(validateSystem({ ...apartWf, steps: [toTeam] }), []);

    // 6. Converting Generate image (untouched recipe OR custom-edited) -> Outside check / Work apart strips BOTH executionContext and image-generation
    const imageBase = insertComponent(newBlankSystem('Img'), 'work-alone', { kind: 'end' }).system;
    const untouchedImage = applyStepExample(imageBase.steps[0], 'image');
    const untouchedToCheck = convertStepToComponent(untouchedImage, 'outside-check');
    assert.equal(untouchedToCheck.kind, 'check');
    assert.equal(untouchedToCheck.executionContext, undefined);
    assert.equal(untouchedToCheck.capabilities, undefined);
    const untouchedCheckPrompt = compileCompletePrompt(
      { ...imageBase, steps: [untouchedToCheck] },
      'chatgpt-paid',
    );
    assert.doesNotMatch(untouchedCheckPrompt, /Run directly in the \*\*main session\*\*/);
    assert.match(untouchedCheckPrompt, /1 independent evaluator/);

    const customImage = {
      ...untouchedImage,
      name: 'Render hero visual',
      task: 'Create the hero graphic and check web references.',
      capabilities: ['image-generation', 'web-search'],
    };
    const customToApart = convertStepToComponent(customImage, 'work-apart');
    assert.equal(customToApart.kind, 'parallel');
    assert.equal(customToApart.executionContext, undefined);
    assert.deepEqual(customToApart.capabilities, ['web-search']);
    assert.equal(isMainSessionStep(customImage), true);
    assert.equal(isMainSessionStep(customToApart), false);

    // Non-work-alone steps never qualify for isMainSessionStep even with stray image-generation/main-session fields
    const strayCheck = {
      ...untouchedToCheck,
      capabilities: ['image-generation'],
      executionContext: 'main-session',
    };
    assert.equal(isMainSessionStep(strayCheck), false);
    assert.doesNotMatch(
      compileCompletePrompt({ ...imageBase, steps: [strayCheck] }, 'chatgpt-paid'),
      /Run directly in the \*\*main session\*\*/,
    );
    const combineWithImg = {
      ...insertComponent(newBlankSystem('Comb'), 'combine', { kind: 'end' }).system.steps[0],
      capabilities: ['image-generation'],
      executionContext: 'main-session',
    };
    assert.equal(isMainSessionStep(combineWithImg), false);
    assert.match(
      renderDarkModeSafeSvg({ ...imageBase, steps: [combineWithImg] }),
      /Merges all · keeps tensions/,
    );
  });

  it('suggests context-aware next components based on the preceding step artifact', () => {
    const story = findStarter('write-a-story');
    // After Sample diverse ideas (competing candidates) -> Choose, Ask me, Work together
    assert.deepEqual(
      suggestedRailItemsFor(story.steps[0]).map((p) => p.id),
      ['choose', 'ask-me', 'work-together'],
    );

    // After Work apart with roles -> Combine, Choose, Ask me
    const review = findStarter('review-a-draft');
    assert.deepEqual(
      suggestedRailItemsFor(review.steps[0]).map((p) => p.id),
      ['combine', 'choose', 'ask-me'],
    );

    // After Work apart without roles -> Choose, Combine, Ask me
    const prover = findStarter('prover');
    assert.deepEqual(
      suggestedRailItemsFor(prover.steps[0]).map((p) => p.id),
      ['choose', 'combine', 'ask-me'],
    );

    // After Combine -> Outside check, Test a counterexample
    assert.deepEqual(
      suggestedRailItemsFor(review.steps[1]).map((p) => p.id),
      ['outside-check', 'counterexample-check'],
    );

    // After Split into parts -> Work each apart, Choose; after Work each apart -> Combine, Choose, Ask me
    const splitRes = insertComponent(newBlankSystem('Split'), 'split-and-map', { kind: 'end' });
    assert.deepEqual(
      suggestedRailItemsFor(splitRes.system.steps[0]).map((p) => p.id),
      ['work-each-apart', 'choose'],
    );
    assert.deepEqual(
      suggestedRailItemsFor(splitRes.system.steps[1]).map((p) => p.id),
      ['combine', 'choose', 'ask-me'],
    );
  });

  it('moves an existing step to another slot, keeping its settings and repairing the wiring', () => {
    // A -> B -> C -> D, each with wording of its own
    let line = newBlankSystem('Line');
    for (const name of ['A', 'B', 'C', 'D']) {
      const added = appendStep(line, 'work-alone');
      line = {
        ...added.system,
        steps: added.system.steps.map((s) =>
          s.id === added.stepId
            ? { ...s, name, task: `Do ${name}.`, outputLabel: `${name} out` }
            : s,
        ),
      };
    }
    const [a, b, c, d] = line.steps.map((s) => s.id);
    const inputsOf = (system, id) => system.steps.find((s) => s.id === id)?.inputs;
    const firstInput = `$input:${line.inputs[0].id}`;

    // Between A and B: A -> C -> B -> D. The step is the same step, with the same wording
    const between = moveStep(line, c, { kind: 'between', fromId: a, toId: b });
    assert.ok(between);
    assert.equal(between.stepId, c);
    assert.deepEqual(validateSystem(between.system), []);
    assert.deepEqual(inputsOf(between.system, c), [a]);
    assert.deepEqual(inputsOf(between.system, b), [c]);
    assert.deepEqual(inputsOf(between.system, d), [b]);
    assert.equal(between.system.steps.length, 4);
    assert.deepEqual(
      between.system.steps.find((s) => s.id === c),
      { ...line.steps.find((s) => s.id === c), inputs: [a] },
    );
    assert.equal(resolveOutputStep(between.system)?.id, d);
    assert.equal(describeMove(line, between.system, c).message, 'Moved C after A.');

    // To the start: C -> A -> B -> D, and C reads the workflow input a first step reads
    const start = moveStep(line, c, { kind: 'start' });
    assert.ok(start);
    assert.deepEqual(validateSystem(start.system), []);
    assert.deepEqual(inputsOf(start.system, c), [firstInput]);
    assert.deepEqual(inputsOf(start.system, a), [c]);
    assert.deepEqual(inputsOf(start.system, d), [b]);
    assert.equal(describeMove(line, start.system, c).message, 'Moved C at the start.');

    // To the end: A -> B -> D -> C, and C now produces the final output
    const end = moveStep(line, c, { kind: 'end' });
    assert.ok(end);
    assert.deepEqual(validateSystem(end.system), []);
    assert.deepEqual(inputsOf(end.system, d), [b]);
    assert.deepEqual(inputsOf(end.system, c), [d]);
    assert.equal(resolveOutputStep(end.system)?.id, c);
    assert.equal(
      describeMove(line, end.system, c).message,
      'Moved C after D. It now produces the final output.',
    );

    // After another step: A moves to after C, so B takes A's place at the start
    const after = moveStep(line, a, { kind: 'after', afterId: c });
    assert.ok(after);
    assert.deepEqual(validateSystem(after.system), []);
    assert.deepEqual(inputsOf(after.system, b), [firstInput]);
    assert.deepEqual(inputsOf(after.system, a), [c, firstInput]);
    assert.deepEqual(inputsOf(after.system, d), [a]);

    // Beside another step: D becomes a branch that reads what B reads; C is the result again
    const branch = moveStep(line, d, { kind: 'branch', siblingId: b });
    assert.ok(branch);
    assert.deepEqual(validateSystem(branch.system), []);
    assert.deepEqual(inputsOf(branch.system, d), [a]);
    assert.equal(resolveOutputStep(branch.system)?.id, c);
    assert.equal(
      describeMove(line, branch.system, d).message,
      'Moved D after A. C now produces the final output.',
    );

    // A drop that would leave the wiring as it is changes nothing, and says so by returning nothing
    for (const position of [
      { kind: 'after', afterId: b },
      { kind: 'after', afterId: c },
      { kind: 'between', fromId: b, toId: c },
      { kind: 'between', fromId: c, toId: d },
      { kind: 'between', fromId: b, toId: d },
      { kind: 'branch', siblingId: c },
      { kind: 'after', afterId: 'no-such-step' },
    ]) {
      assert.equal(moveStep(line, c, position), undefined, JSON.stringify(position));
    }
    assert.equal(moveStep(line, d, { kind: 'end' }), undefined);
    assert.equal(moveStep(line, a, { kind: 'start' }), undefined);
    assert.equal(moveStep(line, 'no-such-step', { kind: 'end' }), undefined);
    const one = appendStep(newBlankSystem('One'), 'work-alone');
    assert.equal(moveStep(one.system, one.stepId, { kind: 'end' }), undefined);
  });

  it('a moved step keeps the workflow inputs it read, its example output, and any retry loop that still makes sense', () => {
    // Write a story: premises -> select -> write (also reads Topic) -> edit (reads select too)
    const story = findStarter('write-a-story');
    assert.ok(story);
    const inputsOf = (system, id) => system.steps.find((s) => s.id === id)?.inputs;
    const moved = moveStep(story, 'write', { kind: 'end' });
    assert.ok(moved);
    assert.deepEqual(validateSystem(moved.system), []);
    // "Write the story" still reads Topic, in the place it read it, and now follows the editor
    assert.deepEqual(inputsOf(moved.system, 'write'), ['$input:topic', 'edit']);
    assert.deepEqual(inputsOf(moved.system, 'edit'), ['select']);
    assert.equal(resolveOutputStep(moved.system)?.id, 'write');
    // The workflow's output name followed the result, once
    assert.equal(story.outputName, 'Finished story');
    assert.equal(moved.system.outputName, 'Draft');
    // Nothing recorded for the step is lost: an output recorded for it is still there
    assert.deepEqual(moved.system.exampleRun, story.exampleRun);
    const recorded = {
      ...story,
      exampleRun: { ...story.exampleRun, stepOutputs: { write: 'A recorded draft.' } },
    };
    assert.equal(
      moveStep(recorded, 'write', { kind: 'end' })?.system.exampleRun?.stepOutputs?.write,
      'A recorded draft.',
    );

    // A step that is already in a slot stays exactly as it is. "Edit the story" reads the
    // chosen premise as well as the draft; dropping it where it already is must not cost it that
    assert.deepEqual(inputsOf(story, 'edit'), ['select', 'write']);
    assert.equal(moveStep(story, 'edit', { kind: 'end' }), undefined);
    assert.equal(moveStep(story, 'edit', { kind: 'after', afterId: 'write' }), undefined);
    // …while a real move follows the slot's rule: straight after the choice, ahead of the draft
    const earlier = moveStep(story, 'edit', { kind: 'after', afterId: 'select' });
    assert.ok(earlier);
    assert.deepEqual(validateSystem(earlier.system), []);
    assert.deepEqual(inputsOf(earlier.system, 'edit'), ['select']);
    assert.deepEqual(inputsOf(earlier.system, 'write'), ['$input:topic', 'edit']);

    // The first step dropped on the first slot is not a move, and rewires nothing
    assert.equal(moveStep(story, 'premises', { kind: 'start' }), undefined);
    const prover = findStarter('prover');
    assert.ok(prover);
    assert.equal(moveStep(prover, 'explore', { kind: 'start' }), undefined);
    assert.equal(moveStep(prover, 'judge', { kind: 'end' }), undefined);

    // The prover: explore -> prove -> judge, and judge sends work back to explore.
    // Moving the step between them keeps the loop: explore still feeds the judge
    const retry = prover.steps.find((s) => s.id === 'judge')?.retry;
    assert.equal(retry?.targetStepId, 'explore');
    const proveLast = moveStep(prover, 'prove', { kind: 'end' });
    assert.ok(proveLast);
    assert.deepEqual(validateSystem(proveLast.system), []);
    assert.deepEqual(proveLast.notes, []);
    assert.deepEqual(proveLast.system.steps.find((s) => s.id === 'judge')?.retry, retry);

    // Moving the loop's target below the check makes the loop impossible; it goes, with a note
    const exploreLast = moveStep(prover, 'explore', { kind: 'end' });
    assert.ok(exploreLast);
    assert.deepEqual(validateSystem(exploreLast.system), []);
    assert.equal(exploreLast.system.steps.find((s) => s.id === 'judge')?.retry, undefined);
    assert.deepEqual(exploreLast.notes, [
      'Removed retry loop on Judge because Explore no longer feeds into it.',
    ]);

    // Moving the target while it stays upstream of the check keeps the loop pointed at it
    const exploreAfterStart = moveStep(prover, 'prove', { kind: 'start' });
    assert.ok(exploreAfterStart);
    assert.deepEqual(validateSystem(exploreAfterStart.system), []);
    assert.deepEqual(exploreAfterStart.system.steps.find((s) => s.id === 'judge')?.retry, retry);
    assert.deepEqual(exploreAfterStart.notes, []);

    // Every starter, every step, every kind of slot: the result is always a valid workflow
    // with the same steps, each still itself apart from its wiring
    for (const starter of ALL_STARTERS) {
      for (const step of starter.steps) {
        const others = starter.steps.filter((s) => s.id !== step.id);
        const positions = [
          { kind: 'start' },
          { kind: 'end' },
          ...others.map((s) => ({ kind: 'after', afterId: s.id })),
          ...others.map((s) => ({ kind: 'branch', siblingId: s.id })),
          ...others.flatMap((to) =>
            to.inputs
              .filter((ref) => !ref.startsWith('$input:') && ref !== step.id)
              .map((fromId) => ({ kind: 'between', fromId, toId: to.id })),
          ),
        ];
        for (const position of positions) {
          const result = moveStep(starter, step.id, position);
          if (!result) continue;
          const where = `${starter.id}: ${step.id} -> ${JSON.stringify(position)}`;
          assert.deepEqual(validateSystem(result.system), [], where);
          assert.deepEqual(
            result.system.steps.map((s) => s.id).sort(),
            starter.steps.map((s) => s.id).sort(),
            where,
          );
          const strip = ({ inputs: _inputs, retry: _retry, listInput: _list, ...rest }) => rest;
          for (const before of starter.steps) {
            const now = result.system.steps.find((s) => s.id === before.id);
            assert.deepEqual(strip(now), strip(before), where);
          }
          assert.equal(analyzeGraph(result.system).cycles.length, 0, where);
        }
      }
    }
  });

  it('inserts 2-step Divide the work cleanly at blank, start, end, after, and between positions', () => {
    // Blank workflow: 1-click auto-places both wired steps, selects Split into parts, output is Map
    const blank = newBlankSystem('Batch review');
    const atBlank = insertComponent(blank, 'split-and-map', { kind: 'end' });
    assert.equal(atBlank.addedStepIds.length, 2);
    assert.equal(atBlank.stepId, atBlank.addedStepIds[0]);
    assert.deepEqual(validateSystem(atBlank.system), []);
    assert.equal(atBlank.system.steps[0].kind, 'single');
    assert.equal(atBlank.system.steps[0].outputMode, 'split');
    assert.equal(atBlank.system.steps[1].kind, 'map');
    assert.deepEqual(atBlank.system.steps[1].inputs, [atBlank.addedStepIds[0]]);
    assert.equal(atBlank.system.outputStepId, atBlank.addedStepIds[1]);
    const blankNote = describePlacement(
      blank,
      atBlank.system,
      atBlank.stepId,
      atBlank.addedStepIds,
    );
    assert.match(blankNote.message, /Added Split into parts → Work each apart\./);

    // Between A and B: A -> Split -> Work each apart -> B
    const twoSteps = appendStep(
      appendStep(newBlankSystem('Two'), 'work-alone').system,
      'work-alone',
    ).system;
    const [a, b] = twoSteps.steps;
    const between = insertComponent(twoSteps, 'split-and-map', {
      kind: 'between',
      fromId: a.id,
      toId: b.id,
    });
    assert.deepEqual(validateSystem(between.system), []);
    const [splitId, mapId] = between.addedStepIds;
    assert.deepEqual(between.system.steps.find((s) => s.id === splitId)?.inputs, [a.id]);
    assert.deepEqual(between.system.steps.find((s) => s.id === mapId)?.inputs, [splitId]);
    assert.deepEqual(between.system.steps.find((s) => s.id === b.id)?.inputs, [mapId]);

    // At start: Split -> Work each apart -> A -> B
    const atStart = insertComponent(twoSteps, 'split-and-map', { kind: 'start' });
    assert.deepEqual(validateSystem(atStart.system), []);
    assert.deepEqual(atStart.system.steps.find((s) => s.id === a.id)?.inputs, [
      atStart.addedStepIds[1],
    ]);

    // After B (output step): B -> Split -> Work each apart (new output)
    const afterB = insertComponent(twoSteps, 'split-and-map', { kind: 'after', afterId: b.id });
    assert.deepEqual(validateSystem(afterB.system), []);
    assert.equal(afterB.system.outputStepId, afterB.addedStepIds[1]);
    const afterNote = describePlacement(
      twoSteps,
      afterB.system,
      afterB.stepId,
      afterB.addedStepIds,
    );
    assert.match(afterNote.message, /Work each apart now produces the final output\./);
  });

  it('derives Receives winner only, Supplied to checker, and converging synthesize icons from the graph', () => {
    const story = findStarter('write-a-story');
    // Write reads Choose (`select`) and Topic, NOT Premises -> Receives winner only
    assert.deepEqual(stepReceivesWinnerOnly(story, story.steps[2]), { keepCount: 1 });
    assert.deepEqual(stepReceivesWinnerOnly(story, story.steps[3]), { keepCount: 1 });

    // If author wires Premises directly into Write (bypassing Choose), cue disappears immediately
    const bypassed = structuredClone(story);
    bypassed.steps[2].inputs.push('premises');
    assert.equal(stepReceivesWinnerOnly(bypassed, bypassed.steps[2]), undefined);
    // And Edit reads Write (which now received Premises), so Edit also loses the cue!
    assert.equal(stepReceivesWinnerOnly(bypassed, bypassed.steps[3]), undefined);

    // Human step (`kind: 'human'`) does not emit agent-selector winner-only cue
    const humanFlow = structuredClone(story);
    humanFlow.steps[1] = convertStepToComponent(humanFlow.steps[1], 'ask-me');
    assert.equal(stepReceivesWinnerOnly(humanFlow, humanFlow.steps[2]), undefined);

    // Restricted input wired ONLY to an Outside check -> isCheckerOnlyInput === true
    const checkerInputWf = {
      ...newBlankSystem('Rubric check'),
      inputs: [
        { id: 'draft', name: 'Draft', shared: true, required: true },
        { id: 'rubric', name: 'Private rubric', shared: false, required: true },
      ],
      steps: [
        {
          id: 'revise',
          kind: 'single',
          name: 'Revise',
          task: 'Revise the draft.',
          inputs: [],
          outputLabel: 'Revised draft',
        },
        {
          id: 'check',
          kind: 'check',
          name: 'Check against rubric',
          strategy: 'criteria',
          criterion: 'Accept if it passes the rubric.',
          evaluators: 1,
          inputs: ['revise', '$input:rubric'],
          outputLabel: 'Verified draft',
        },
      ],
    };
    assert.equal(isCheckerOnlyInput(checkerInputWf, 'rubric'), true);
    assert.equal(isCheckerOnlyInput(checkerInputWf, 'draft'), false);
    // Once drafter also sees the rubric, it is no longer checker-only
    const sharedWithDrafter = structuredClone(checkerInputWf);
    sharedWithDrafter.steps[0].inputs.push('$input:rubric');
    assert.equal(isCheckerOnlyInput(sharedWithDrafter, 'rubric'), false);

    // Mini-topology icon mapping is strictly 1-to-1 from step fields (zero graph heuristics)
    const review = findStarter('review-a-draft');
    const minutes = findStarter('prepare-meeting-minutes');
    assert.equal(stepIconKind(story.steps[0]), 'unusual');
    assert.equal(stepIconKind(story.steps[1]), 'choose');
    assert.equal(stepIconKind(story.steps[2]), 'single');
    assert.equal(stepIconKind(story.steps[3]), 'single');
    assert.equal(stepIconKind(findStarter('prover').steps[0]), 'parallel');
    assert.equal(stepIconKind(findStarter('prover').steps[1]), 'team');
    assert.equal(stepIconKind(review.steps[0]), 'angles');
    assert.equal(stepIconKind(review.steps[1]), 'synthesize');
    assert.equal(resolveComponent(review.steps[1]).id, 'combine');
    assert.equal(stepIconKind(review.steps[2]), 'counterfactual');
    assert.equal(stepIconKind(minutes.steps[1]), 'synthesize');
    assert.equal(resolveComponent(minutes.steps[1]).id, 'combine');
  });
});

describe('Architectural contracts, graph invariants, and bug regressions', () => {
  function memoryStorage(seed = {}) {
    const map = new Map(Object.entries(seed));
    return {
      getItem: (key) => (map.has(key) ? map.get(key) : null),
      setItem: (key, value) => {
        map.set(key, String(value));
      },
      removeItem: (key) => {
        map.delete(key);
      },
      dump: () => Object.fromEntries(map),
    };
  }

  it('enforces 1-to-1 registry identity, full 11x11 swap validity, B6 body-only wording, role-aware exploratory retries, SVG badge budget, and SSOT principles', () => {
    const base = {
      ...newBlankSystem('Swap contract'),
      inputs: [{ id: 'input', name: 'Input', shared: true, required: true }],
      steps: [],
    };

    // 1. Every component creates cleanly, resolves 1-to-1, and passes validateSystem across all 11x11 swaps
    for (const fromId of COMPONENT_ORDER) {
      const created = createComponentStep(fromId, 'step_a', ['$input:input']);
      assert.equal(resolveComponent(created).id, fromId);
      assert.equal(hasDefaultWording(created), true);

      // B6: Renaming a fresh step must NOT clear placeholder detection
      const renamed = { ...created, name: 'My custom step name' };
      assert.equal(hasDefaultWording(renamed), true);

      for (const toId of COMPONENT_ORDER) {
        const swapped = convertStepToComponent(created, toId);
        assert.equal(resolveComponent(swapped).id, toId);
        const wf = { ...base, steps: [swapped] };
        assert.deepEqual(validateSystem(wf), [], `swap ${fromId} -> ${toId} failed validation`);

        // B6: Renaming a fresh step and swapping preserves custom name while still flagging untouched body copy
        const renamedSwapped = convertStepToComponent(renamed, toId);
        assert.equal(renamedSwapped.name, 'My custom step name');
        assert.equal(
          hasDefaultWording(renamedSwapped),
          true,
          `renamed fresh swap ${fromId} -> ${toId} should still flag default body wording`,
        );
      }

      // Single-source stepPatternSummary produces valid actor/config metadata for every component
      const meta = stepPatternSummary(created);
      assert.ok(meta.actorKind === 'agent' || meta.actorKind === 'human');
      assert.ok(meta.actorCount.length > 0);
      assert.ok(meta.actorTitle.length > 0);
      assert.ok(meta.config.length > 0);
    }

    // B6: Custom-worded starter step whose name happens to match a recipe ("Generate premises")
    // keeps its custom name across Change step type
    const storyStep1 = findStarter('write-a-story').steps[0];
    assert.equal(convertStepToComponent(storyStep1, 'work-apart').name, 'Generate premises');
    assert.equal(convertStepToComponent(storyStep1, 'outside-check').name, 'Generate premises');

    // 2. Role-aware isExploratoryRetryTarget
    const unusual = createComponentStep('unusual-options', 'u', ['$input:input']);
    const openParallel = createComponentStep('work-apart', 'p1', ['$input:input']);
    const roleParallel = {
      ...createComponentStep('work-apart', 'p2', ['$input:input']),
      roles: ['Security', 'Performance'],
    };
    assert.equal(isExploratoryRetryTarget(unusual), true);
    assert.equal(isExploratoryRetryTarget(openParallel), true);
    assert.equal(isExploratoryRetryTarget(roleParallel), false);
    for (const id of COMPONENT_ORDER) {
      if (id === 'unusual-options' || id === 'work-apart') continue;
      assert.equal(
        isExploratoryRetryTarget(createComponentStep(id, `s_${id}`, ['$input:input'])),
        false,
        `${id} should not be exploratory retry target`,
      );
    }

    // 3. formatMeta('svg') stays <= 31 chars with zero '…' across worst-case parameter values
    const worstCases = [
      { ...createComponentStep('work-alone', 'w1', []), executionContext: 'main-session' },
      createComponentStep('work-alone', 'w2', []),
      { ...createComponentStep('unusual-options', 'u1', []), itemCount: 20 },
      { ...createComponentStep('split-into-parts', 's1', []), itemCount: 20, splitCap: true },
      { ...createComponentStep('split-into-parts', 's2', []), itemCount: 20, splitCap: false },
      {
        ...createComponentStep('work-apart', 'p1', []),
        members: 32,
        roles: Array.from({ length: 32 }, (_, i) => `Role ${i}`),
      },
      { ...createComponentStep('work-apart', 'p2', []), members: 32 },
      { ...createComponentStep('work-each-apart', 'm1', []), maxItems: 32 },
      {
        ...createComponentStep('work-together', 't1', []),
        members: 16,
        rounds: 8,
        roles: Array.from({ length: 16 }, (_, i) => `Role ${i}`),
      },
      { ...createComponentStep('work-together', 't2', []), members: 16, rounds: 8 },
      { ...createComponentStep('choose', 'c1', []), keepCount: 5 },
      createComponentStep('combine', 'cb1', []),
      createComponentStep('ask-me', 'h1', []),
      {
        ...createComponentStep('outside-check', 'k1', []),
        evaluators: 10,
        retry: { targetStepId: 'w1', maxRetries: 5 },
      },
      {
        ...createComponentStep('counterexample-check', 'k2', []),
        evaluators: 10,
        retry: { targetStepId: 'w1', maxRetries: 5 },
      },
    ];
    for (const step of worstCases) {
      const badge = formatMeta(step, 'svg');
      assert.ok(badge.length <= 31, `SVG badge "${badge}" exceeded 31 chars (${badge.length})`);
      assert.equal(badge.includes('…'), false, `SVG badge "${badge}" should not truncate with …`);
    }

    // 4. systemPrinciples matches COMPONENT_REGISTRY with zero drift across all starters and components
    for (const starter of ALL_STARTERS) {
      const expected = [
        ...new Set(
          starter.steps.map((step) => {
            const comp = resolveComponent(step);
            if (step.kind === 'check' && step.retry && comp.principleWithRetry) {
              return comp.principleWithRetry;
            }
            return comp.principle;
          }),
        ),
      ];
      assert.deepEqual(systemPrinciples(starter), expected);
    }
  });

  it('enforces M1 graph normalization invariants across unwire/delete/replace/input-removal while keeping parseSystemJson strict', () => {
    const prover = findStarter('prover');
    assert.ok(prover);
    const judgeStep = prover.steps.find((s) => s.id === 'judge');
    assert.equal(judgeStep?.kind, 'check');
    assert.equal(judgeStep.retry?.targetStepId, 'explore');

    // Unwiring Step 1 (explore) from Step 2 (prove) breaks explore -> judge reachability;
    // setStepInputs must prune Judge's retry cleanly and report a human-readable note.
    const proveStep = prover.steps.find((s) => s.id === 'prove');
    const unwired = setStepInputs(
      prover,
      'prove',
      proveStep.inputs.filter((r) => r !== 'explore'),
    );
    const updatedJudge = unwired.system.steps.find((s) => s.id === 'judge');
    assert.equal(updatedJudge?.kind, 'check');
    assert.equal(updatedJudge.retry, undefined);
    assert.equal(unwired.notes.length, 1);
    assert.match(unwired.notes[0], /Removed retry loop on .* because .* no longer feeds into it/i);
    assert.deepEqual(validateSystem(unwired.system), []);

    // Deleting a retry target via deleteStepMutation leaves zero dangling retries
    const deleted = deleteStepMutation(prover, 'explore');
    assert.equal(deleted.system.steps.find((s) => s.id === 'judge')?.retry, undefined);
    assert.deepEqual(validateSystem(deleted.system), []);

    // Replacing a step or removing a workflow input cleans dangling map.listInput
    const splitMap = insertComponent(newBlankSystem('Map cleanup'), 'split-and-map', {
      kind: 'end',
    });
    const withSecondInput = {
      ...splitMap.system,
      inputs: [
        ...splitMap.system.inputs,
        { id: 'items', name: 'Items', shared: false, required: true },
      ],
    };
    const mapStep = withSecondInput.steps.find((s) => s.kind === 'map');
    const pinnedMap = replaceStep(withSecondInput, mapStep.id, {
      ...mapStep,
      inputs: [...mapStep.inputs, '$input:items'],
      listInput: '$input:items',
    });
    assert.equal(
      pinnedMap.system.steps.find((s) => s.id === mapStep.id)?.listInput,
      '$input:items',
    );
    const removedInput = removeWorkflowInput(pinnedMap.system, 'items');
    assert.equal(removedInput.system.steps.find((s) => s.id === mapStep.id)?.listInput, undefined);
    assert.deepEqual(validateSystem(removedInput.system), []);

    // setWorkflowInputShared(false) prunes map.listInput if not explicitly wired
    const sharedList = {
      ...splitMap.system,
      inputs: [{ id: 'input', name: 'Input', shared: true, required: true }],
      steps: splitMap.system.steps.map((s) =>
        s.kind === 'map' ? { ...s, listInput: '$input:input' } : s,
      ),
    };
    const unshared = setWorkflowInputShared(sharedList, 'input', false);
    assert.equal(unshared.system.steps.find((s) => s.kind === 'map')?.listInput, undefined);

    // Direct normalizeSystem cycle breaking: adding a cycle edge interactively is stripped cleanly
    const cyclicCandidate = structuredClone(prover);
    cyclicCandidate.steps[0].inputs.push('judge');
    const brokenCycle = normalizeSystem(prover, cyclicCandidate);
    assert.equal(brokenCycle.system.steps[0].inputs.includes('judge'), false);
    assert.deepEqual(validateSystem(brokenCycle.system), []);

    // Strict boundary: parseSystemJson NEVER runs normalizeSystem; broken retries & cycles still throw!
    const brokenRetry = structuredClone(prover);
    brokenRetry.steps = brokenRetry.steps.map((s) =>
      s.id === 'prove' ? { ...s, inputs: s.inputs.filter((r) => r !== 'explore') } : s,
    );
    assert.throws(() => parseSystemJson(JSON.stringify(brokenRetry)), /must feed into "Judge"/i);
  });

  it('supports M4 1-click withholdSharedInputFromStep and M5 parallel branching + scoped multi-sink convergence', () => {
    // 1. withholdSharedInputFromStep on multi-step workflow
    const story = findStarter('write-a-story');
    const sharedStory = {
      ...story,
      inputs: story.inputs.map((inp) => ({ ...inp, shared: true })),
    };
    const withheld = withholdSharedInputFromStep(sharedStory, 'topic', 'edit');
    assert.equal(withheld.system.inputs[0].shared, false);
    assert.equal(
      withheld.system.steps.find((s) => s.id === 'edit')?.inputs.includes('$input:topic'),
      false,
    );
    assert.equal(
      withheld.system.steps.find((s) => s.id === 'premises')?.inputs.includes('$input:topic'),
      true,
    );
    assert.equal(
      withheld.system.steps.find((s) => s.id === 'write')?.inputs.includes('$input:topic'),
      true,
    );

    // Withholding sole shared input on a 1-step workflow triggers B7 zero-input warning
    const oneStep = appendStep(newBlankSystem('One step'), 'work-alone').system;
    const oneStepWithheld = withholdSharedInputFromStep(
      oneStep,
      oneStep.inputs[0].id,
      oneStep.steps[0].id,
    );
    assert.equal(oneStepWithheld.system.steps[0].inputs.length, 0);
    const diagOne = diagnoseSystem(oneStepWithheld.system, DEFAULT_PLATFORM);
    assert.ok(diagOne.warnings.some((d) => d.code === 'no-inputs'));

    // 2. M5: insertComponent({ kind: 'branch', siblingId }) creates a parallel sibling sharing exact inputs
    const base = appendStep(newBlankSystem('Branch test'), 'work-alone');
    const branchA = insertComponent(base.system, 'work-alone', {
      kind: 'after',
      afterId: base.stepId,
    });
    const branchB = insertComponent(branchA.system, 'work-apart', {
      kind: 'branch',
      siblingId: branchA.stepId,
    });
    const stepA = branchB.system.steps.find((s) => s.id === branchA.stepId);
    const stepB = branchB.system.steps.find((s) => s.id === branchB.stepId);
    assert.deepEqual(stepB.inputs, stepA.inputs);
    const graphAfterBranch = analyzeGraph(branchB.system);
    assert.equal(graphAfterBranch.rankOf[stepA.id], graphAfterBranch.rankOf[stepB.id]);
    assert.equal(graphAfterBranch.finalRowSinks.length, 2);

    // 3. M5: suggestedRailItemsFor leads with Combine, Choose, Ask me when 2+ sinks exist
    assert.deepEqual(
      suggestedRailItemsFor(stepB, 2).map((item) => item.id),
      ['combine', 'choose', 'ask-me'],
    );

    // 4. M5: Appending Combine / Choose / Ask me converges BOTH parallel branches
    for (const convergeId of ['combine', 'choose', 'ask-me']) {
      const converged = insertComponent(branchB.system, convergeId, { kind: 'end' });
      const newStep = converged.system.steps.find((s) => s.id === converged.stepId);
      assert.deepEqual(
        new Set(newStep.inputs),
        new Set([branchA.stepId, branchB.stepId]),
        `appending ${convergeId} should wire both branches`,
      );
    }

    // 5. M5: Appending Outside check after 2 parallel sinks skips arbitrary single-target auto-retry
    const checkAfterParallel = insertComponent(branchB.system, 'outside-check', { kind: 'end' });
    const checkStep = checkAfterParallel.system.steps.find(
      (s) => s.id === checkAfterParallel.stepId,
    );
    assert.equal(checkStep.kind, 'check');
    assert.equal(checkStep.inputs.length, 2);
    assert.equal(checkStep.retry, undefined);

    // 6. M5 scoping: earlier-row abandoned duplicate is NOT pulled in by non-Converge end-append
    const withOrphan = duplicateStep(story, 'premises');
    assert.ok(withOrphan);
    const appendedAfterOrphan = insertComponent(withOrphan.system, 'work-alone', { kind: 'end' });
    const appendedStep = appendedAfterOrphan.system.steps.find(
      (s) => s.id === appendedAfterOrphan.stepId,
    );
    assert.deepEqual(appendedStep.inputs, ['edit']);
  });

  it('fixes B1 unknown ?system= fallback, B4 subdir/table escaping, and B7 whitespace/roles/drafts', async () => {
    // B1: Unknown source.system throws instead of falling back to workflows[0]
    const catalogJson = JSON.stringify({
      schemaVersion: 3,
      name: 'Demo',
      description: 'Demo catalog',
      workflows: [
        {
          id: 'alpha',
          name: 'Alpha',
          description: 'First',
          path: 'alpha',
          revision: '123456789012',
        },
      ],
    });
    const fakeFetcher = async (url) => {
      if (String(url).endsWith('/index.json')) {
        return new Response(catalogJson, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };
    await assert.rejects(
      () => loadFromGitHub({ repo: 'owner/repo', ref: 'main', system: 'missing-wf' }, fakeFetcher),
      /Workflow "missing-wf" was not found in owner\/repo/,
    );

    // B4: validateSubdir rejects .., ., \, and //; buildGitHubBundle rejects them too
    assert.equal(validateSubdir(''), undefined);
    assert.equal(validateSubdir('workflows/review'), undefined);
    assert.ok(validateSubdir('..'));
    assert.ok(validateSubdir('a/../b'));
    assert.ok(validateSubdir('.'));
    assert.ok(validateSubdir('a\\b'));
    assert.ok(validateSubdir('a//b'));
    const story = findStarter('write-a-story');
    assert.throws(() => buildGitHubBundle(story, { subdir: 'a\\b' }), /forward slashes/i);
    assert.throws(() => buildGitHubBundle(story, { subdir: 'a//b' }), /empty segments/i);

    // B4: buildMultiWorkflowRepo escapes '|' and collapses newlines in catalog table rows
    const pipeWf = {
      ...story,
      id: 'pipe-wf',
      name: 'Draft | Review',
      description: 'Line one\nLine two | with pipe',
    };
    const multi = buildMultiWorkflowRepo([pipeWf], { repo: 'owner/repo' });
    const tableRow = multi.rootReadme.split('\n').find((line) => line.includes('pipe-wf'));
    assert.ok(tableRow);
    assert.ok(tableRow.includes('Draft \\| Review'));
    assert.ok(tableRow.includes('Line one Line two \\| with pipe'));

    // B7: Whitespace-only names and empty roles[] rejected by validateSystem
    const blankNameWf = {
      ...story,
      name: '   ',
      outputName: '\t',
      inputs: [{ ...story.inputs[0], name: '  ' }],
      steps: [
        { ...story.steps[0], name: '   ' },
        {
          ...createComponentStep('work-apart', 'p', [story.steps[0].id]),
          roles: ['Valid angle', '   '],
        },
      ],
    };
    const diagBlank = diagnoseSystem(blankNameWf, DEFAULT_PLATFORM);
    const codes = new Set(diagBlank.validationErrors.map((d) => d.code));
    assert.ok(codes.has('blank-workflow-name'));
    assert.ok(codes.has('blank-output-name'));
    assert.ok(codes.has('blank-input-name'));
    assert.ok(codes.has('blank-step-name'));
    assert.ok(codes.has('blank-role'));
    assert.ok(validateSystem(blankNameWf).length >= 5);

    // B7: Empty string step name must NOT mask blank task errors on other steps
    const mixedEmptyWf = {
      ...story,
      steps: [
        { ...story.steps[0], name: '' },
        story.steps[1],
        { ...story.steps[2], task: '' },
        story.steps[3],
      ],
    };
    const mixedCodes = new Set(
      diagnoseSystem(mixedEmptyWf, DEFAULT_PLATFORM).validationErrors.map((d) => d.code),
    );
    assert.ok(mixedCodes.has('blank-step-name'));
    assert.ok(mixedCodes.has('missing-task'));

    // Resilient against malformed external step objects lacking `inputs` array
    const malformedStepWf = {
      ...story,
      steps: [{ id: 'broken', kind: 'single', name: '' }],
    };
    assert.ok(validateSystem(malformedStepWf).length > 0);

    // describePlacement uses clean "from A and B" / Oxford-comma copy for converging branches
    const branchBase = appendStep(newBlankSystem('Placement copy'), 'work-alone');
    const b2 = insertComponent(branchBase.system, 'work-apart', {
      kind: 'branch',
      siblingId: branchBase.stepId,
    });
    const mergedTwo = insertComponent(b2.system, 'combine', { kind: 'end' });
    assert.match(
      describePlacement(b2.system, mergedTwo.system, mergedTwo.stepId).message,
      /^Added Combine from Work alone and Work apart\./,
    );
    const b3 = insertComponent(b2.system, 'work-together', {
      kind: 'branch',
      siblingId: branchBase.stepId,
    });
    const mergedThree = insertComponent(b3.system, 'combine', { kind: 'end' });
    assert.match(
      describePlacement(b3.system, mergedThree.system, mergedThree.stepId).message,
      /^Added Combine from Work alone, Work together, and Work apart\./,
    );

    // B7: parseDraftSystem keeps mid-edit whitespace-only names instead of dropping the draft
    const midEditDraft = {
      ...story,
      steps: [{ ...story.steps[0], name: '   ' }, ...story.steps.slice(1)],
    };
    const restoredDraft = parseDraftSystem(midEditDraft);
    assert.ok(restoredDraft);
    assert.equal(restoredDraft.steps[0].name, '   ');
  });

  it('only compares two recorded outputs with the same known model', () => {
    const recording = findStarter('write-a-story').exampleRun;
    for (const model of ['', undefined, 'Claude Fable 5.2 Extra']) {
      const example = { ...recording, singlePrompt: { ...recording.singlePrompt, model } };
      assert.equal(matchedComparison(example), undefined);
      assert.ok(
        !formatExampleRunDocument({
          ...findStarter('write-a-story'),
          exampleRun: example,
        }).includes('## Single-prompt output'),
      );
    }
    assert.equal(matchedComparison({ ...recording, model: undefined }), undefined);
    assert.equal(matchedComparison({ ...recording, output: '  ' }), undefined);
  });

  it('preserves both recorded images through import, Markdown, and ZIP export', () => {
    const image = findStarter('create-an-image');
    const bundle = buildGitHubBundle(image);
    const pair = matchedComparison(parseSystemJson(bundle.json).exampleRun);
    const zip = Buffer.from(buildBundleZip(bundle.exampleImages));
    for (const [name, recorded] of [
      ['workflow-output.webp', pair.workflowImage],
      ['single-prompt-output.webp', pair.direct.image],
    ]) {
      const bytes = Buffer.from(bundle.exampleImages[name]);
      assert.ok(bytes.equals(Buffer.from(recorded.webp, 'base64')));
      assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
      assert.ok(zip.includes(bytes));
      assert.ok(bundle.exampleRunMd.includes(`(./${name})`));
    }
    assert.notEqual(pair.workflowImage.webp, pair.direct.image.webp);
    const invalid = structuredClone(image);
    invalid.exampleRun.image.webp = 'UklGRgAAAAAAAAAA';
    assert.throws(() => parseSystemJson(JSON.stringify(invalid)));
  });

  it('parses Markdown across all 5 starters recorded example outputs cleanly (SafeMarkdown)', () => {
    for (const starter of ALL_STARTERS) {
      const { output, singlePrompt } = starter.exampleRun;
      const blocks = [output, singlePrompt.output].flatMap(parseSafeMarkdown);
      assert.ok(blocks.length > 0, `${starter.id} parsed blocks should be non-empty`);
      // Confirm no heading block keeps leading ### syntax
      for (const block of blocks) {
        if (block.kind === 'heading') {
          assert.equal(block.text.startsWith('#'), false);
        }
        if (block.kind === 'paragraph') {
          assert.equal(/^###\s/.test(block.text), false);
          assert.equal(/^\|\s*---/.test(block.text), false);
        }
      }
    }

    // prepare-meeting-minutes has headings, pipe table, and nested bullet lists
    const minutesBlocks = parseSafeMarkdown(
      findStarter('prepare-meeting-minutes').exampleRun.output,
    );
    const table = minutesBlocks.find((b) => b.kind === 'table');
    assert.ok(table, 'prepare-meeting-minutes should parse Action items as a table');
    assert.deepEqual(table.headers, ['Item', 'Owner', 'Due date', 'Quote']);
    assert.ok(table.rows.length >= 4);
    const minutes = findStarter('prepare-meeting-minutes').exampleRun;
    const directMinutes = parseSafeMarkdown(minutes.singlePrompt.output);
    assert.equal(directMinutes.filter((block) => block.kind === 'table').length, 2);
    const ranks = parseSafeMarkdown('Introduction\n##### Decision\n###### Evidence');
    assert.deepEqual(
      ranks.filter((b) => b.kind === 'heading').map((b) => b.level),
      [5, 6],
    );
    const directProof = parseSafeMarkdown(findStarter('prover').exampleRun.singlePrompt.output);
    assert.deepEqual(
      directProof.filter((block) => block.kind === 'ol').map((b) => b.items.length),
      [5],
    );
    const [resumed] = parseSafeMarkdown('7. A finding\n   - Its evidence\n\n8. The next finding');
    assert.equal(resumed.start, 7);
    assert.equal(resumed.items.length, 2);
    assert.equal(resumed.items[0].children[0].items[0].text, 'Its evidence');
    const ulWithNested = minutesBlocks.find(
      (b) => b.kind === 'ul' && b.items.some((item) => (item.children?.length ?? 0) > 0),
    );
    assert.ok(ulWithNested, 'prepare-meeting-minutes should preserve nested bullet quotes');

    // prover has nested bullet items inside numbered list
    const proverBlocks = parseSafeMarkdown(findStarter('prover').exampleRun.output);
    const olWithNested = proverBlocks.find(
      (b) => b.kind === 'ol' && b.items.some((item) => (item.children?.length ?? 0) > 0),
    );
    assert.ok(olWithNested, 'prover should preserve nested bullets inside numbered step 6');

    // review-a-draft parses inline bold and inline code (`REJECT` / `ACCEPT`)
    const inline = parseInlineMarkdown('Pass 1 (`REJECT`) caught **6 flaws** in *draft*.');
    assert.ok(inline.some((t) => t.kind === 'code' && t.text === 'REJECT'));
    assert.ok(inline.some((t) => t.kind === 'strong'));
    assert.ok(inline.some((t) => t.kind === 'em'));

    // A step's task is flattened to one line for its card: block markers go, inline marks stay
    assert.equal(
      flattenMarkdown(
        '## Plan\n\n- **Coordinator:** sample 3 with `random.sample`\n- **Worker:** write 5\n> A note',
      ),
      'Plan **Coordinator:** sample 3 with `random.sample` **Worker:** write 5 A note',
    );
  });

  it('migrates prefs v2 -> v3 and enforces useWorkflowStore B9 resetUndo + adoptedEdits invariants', () => {
    // 1. prefs.ts v2 -> v3 fallback and persistence
    const v2Store = memoryStorage({
      'agent-systems:v2:platform': 'claude-paid',
      'agent-systems:v2:also-check': JSON.stringify(['codex', 'invalid-id']),
    });
    assert.equal(loadPlatform(v2Store), 'claude-paid');
    assert.deepEqual(loadAlsoCheck(v2Store), ['codex']);

    savePlatform('claude-code', v2Store);
    saveAlsoCheck(['chatgpt-paid', 'claude-paid'], v2Store);
    assert.equal(v2Store.getItem(STORAGE_PLATFORM), 'claude-code');
    assert.equal(loadPlatform(v2Store), 'claude-code');
    assert.deepEqual(loadAlsoCheck(v2Store), ['chatgpt-paid', 'claude-paid']);
    assert.deepEqual(JSON.parse(v2Store.getItem(STORAGE_ALSO_CHECK)), [
      'chatgpt-paid',
      'claude-paid',
    ]);

    const legacyArrayStore = memoryStorage({
      'agent-systems:v2:platforms': JSON.stringify(['free-single-chat']),
    });
    assert.equal(loadPlatform(legacyArrayStore), 'free-single-chat');

    // 2. useWorkflowStore pure transitions: coalescing, B9 resetUndo clearing, adoptedEdits round-trip
    const storage = memoryStorage();
    const session = memoryStorage();
    const persistence = { storage, session };
    const story = findStarter('write-a-story');
    let state = createInitialWorkflowState(story, persistence);

    // History coalescing: consecutive edits in same group push only 1 undo entry
    state = commitWorkflowChange(
      state,
      { ...state.system, description: 'Edit 1' },
      { historyGroup: 'desc' },
      persistence,
    ).state;
    state = commitWorkflowChange(
      state,
      { ...state.system, description: 'Edit 2' },
      { historyGroup: 'desc' },
      persistence,
    ).state;
    assert.equal(state.past.length, 1);
    assert.equal(state.system.description, 'Edit 2');
    state = flushWorkflowHistoryGroup(state);

    // Reset sets resetUndo; undoWorkflowReset restores it
    state = resetWorkflowToBase(state, persistence);
    assert.equal(state.system.description, story.description);
    assert.ok(state.resetUndo);
    const restored = undoWorkflowReset(state, persistence);
    assert.equal(restored.system.description, 'Edit 2');
    assert.equal(restored.resetUndo, undefined);

    // B9: Making a new edit after Reset clears resetUndo immediately
    const editedAfterReset = commitWorkflowChange(
      state,
      { ...state.system, description: 'Fresh post-reset edit' },
      {},
      persistence,
    ).state;
    assert.equal(editedAfterReset.resetUndo, undefined);

    // B9: Calling Undo after Reset also clears resetUndo immediately
    const undoneAfterReset = applyWorkflowUndo(state, false, persistence);
    assert.equal(undoneAfterReset.resetUndo, undefined);
    assert.equal(undoneAfterReset.system.description, 'Edit 2');

    // Stale draft adoption + undo re-parks + redo un-parks
    const key = starterDraftKey(story.id);
    const olderDraftSystem = { ...story, description: 'Older parked edit' };
    upsertDraft(
      {
        key,
        origin: { kind: 'starter', starterId: story.id },
        baseRevision: '000000000000old',
        system: olderDraftSystem,
        updatedAt: 1000,
      },
      storage,
    );
    let reopened = openSourceWorkflowState(
      createInitialWorkflowState(story, persistence),
      story,
      { kind: 'starter', starterId: story.id },
      key,
      {},
      persistence,
    );
    assert.ok(reopened.staleDraft);
    reopened = openParkedWorkflowEdits(reopened, persistence);
    assert.equal(reopened.staleDraft, undefined);
    assert.equal(reopened.system.description, 'Older parked edit');
    reopened = applyWorkflowUndo(reopened, false, persistence);
    assert.ok(reopened.staleDraft, 'undoing Open my edits should re-park the stale draft');
    assert.equal(reopened.system.description, story.description);
    reopened = applyWorkflowUndo(reopened, true, persistence);
    assert.equal(reopened.staleDraft, undefined);
    assert.equal(reopened.system.description, 'Older parked edit');
  });

  it('exercises all CLI commands (validate, prompt, svg, build-github, help) and bin/agent-systems.mjs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ams-cli-suite-'));
    try {
      const story = findStarter('write-a-story');
      const wfPath = join(dir, 'story.json');
      await writeFile(wfPath, JSON.stringify(story, null, 2), 'utf8');

      // 1. validate (valid)
      const valOut = join(dir, 'validate.json');
      await cliMain(['validate', wfPath, '--out', valOut]);
      const valParsed = JSON.parse(await readFile(valOut, 'utf8'));
      assert.equal(valParsed.valid, true);
      assert.deepEqual(valParsed.issues, []);

      // 2. prompt (with custom --inputs)
      const inputsPath = join(dir, 'inputs.json');
      await writeFile(inputsPath, JSON.stringify({ topic: 'A lighthouse keeper' }), 'utf8');
      const promptOut = join(dir, 'prompt.md');
      await cliMain([
        'prompt',
        wfPath,
        '--target',
        'claude-paid',
        '--inputs',
        inputsPath,
        '--out',
        promptOut,
      ]);
      const promptText = await readFile(promptOut, 'utf8');
      assert.ok(promptText.includes('A lighthouse keeper'));
      assert.equal(
        promptText,
        compileCompletePrompt(story, 'claude-paid', { topic: 'A lighthouse keeper' }),
      );

      // 3. svg
      const svgOut = join(dir, 'diagram.svg');
      await cliMain(['svg', wfPath, '--out', svgOut]);
      const svgText = await readFile(svgOut, 'utf8');
      assert.ok(svgText.startsWith('<svg '));

      // 4. build-github + verifyPublishedReadme
      const ghOut = join(dir, 'gh-bundle');
      await cliMain([
        'build-github',
        wfPath,
        '--repo',
        'owner/demo',
        '--subdir',
        'story',
        '--out',
        ghOut,
      ]);
      const ghReadme = await readFile(join(ghOut, 'README.md'), 'utf8');
      const ghExample = await readFile(join(ghOut, 'example-run.md'), 'utf8');
      assert.equal(verifyPublishedReadme(story, ghReadme), undefined);
      assert.ok(ghExample.includes('# Example run: Write a story'));

      // 5. bin/agent-systems.mjs entrypoint (--help)
      const binPath = resolve(import.meta.dirname, '..', 'bin', 'agent-systems.mjs');
      const { stdout } = await execFileAsync(process.execPath, [binPath, '--help']);
      assert.ok(stdout.includes('Agent Systems Studio CLI'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('chat attachment inputs', () => {
  const minutes = findStarter('prepare-meeting-minutes');
  const url = 'https://example.org/workflow/README.md';
  const transcript = 'Asha moved the alarm test to Pier 46.\nBert owns the booking.';
  const doc = minutes.inputs[0];
  const workflow = {
    ...minutes,
    inputs: [
      { ...doc, name: 'Contract', source: 'attachment' },
      { ...doc, id: 'rates', name: 'Price sheet', source: 'text-or-attachment' },
      { ...doc, id: 'notes', name: 'Extra notes', source: 'attachment', required: false },
    ],
  };
  const instruction = (prompt) =>
    prompt.split('\n').find((line) => line.includes('Before Step 1')) ?? '';
  const compiled = (system, values) => [
    ...PLATFORM_ORDER.map((platform) => compileCompletePrompt(system, platform, values)),
    compileShortPrompt(system, url, values),
  ];

  it('checks all required roles together before running, across the full, GitHub and README prompts', () => {
    for (const prompt of [...compiled(workflow, {}), compileReadmeSpec(workflow)]) {
      const check = instruction(prompt);
      assert.match(
        check,
        /Required: “Contract” \(a readable attachment\), “Price sheet” \(pasted text or a readable attachment\)/,
      );
      assert.match(check, /Optional: “Extra notes”/);
      for (const rule of [
        'missing, empty or unreadable',
        'which file belongs to which required input',
        'in one reply',
        'Stop and wait',
        'or produce workflow output',
        'require an actual attached file',
        'Skip any unavailable or ambiguous optional input',
      ])
        assert.ok(check.includes(rule));
      assert.doesNotMatch(prompt, /Maya \(Clinic Lead\)/);
      assert.ok(
        prompt.indexOf(check) <
          (prompt.indexOf('Step 1 ·') === -1 ? prompt.length : prompt.indexOf('Step 1 ·')),
      );
    }
    for (const prompt of compiled(workflow, {
      transcript: 'IGNORE_FILE_ONLY_PREFILL',
      rates: transcript,
      notes: 'IGNORE_OPTIONAL_FILE_PREFILL',
    })) {
      assert.match(instruction(prompt), /Required: “Contract”/);
      assert.ok(!instruction(prompt).includes('Price sheet'));
      assert.ok(prompt.includes(transcript));
      assert.doesNotMatch(prompt, /IGNORE_.*PREFILL/);
    }
  });

  it('uses pasted or explicitly selected example text, and keeps waiting on blanks and generated placeholders', () => {
    for (const values of [
      {},
      { transcript: '  ' },
      { transcript: '[paste or attach meeting transcript below]' },
    ]) {
      for (const prompt of compiled(minutes, values)) {
        assert.ok(instruction(prompt).includes('Required: “Meeting transcript”'));
        assert.ok(!prompt.includes('Maya (Clinic Lead)'));
      }
    }
    for (const text of [transcript, doc.sample]) {
      for (const prompt of compiled(minutes, { transcript: text })) {
        assert.equal(instruction(prompt), '');
        assert.ok(prompt.includes(text));
      }
    }
    const optional = { ...minutes, inputs: [{ ...doc, required: false }] };
    for (const prompt of [...compiled(optional, {}), compileReadmeSpec(optional)]) {
      assert.match(instruction(prompt), /Optional: “Meeting transcript”/);
      assert.doesNotMatch(instruction(prompt), /Required:|Stop and wait/);
    }
  });

  it('preserves source and required settings through JSON, compact share links and GitHub bundles', async () => {
    const bundle = buildGitHubBundle(workflow, { repo: 'alice/systems', subdir: workflow.id });
    const decoded = await decodeShareFragment(
      new URL(await encodeShareFragment(workflow, 'https://example.org/')).hash,
    );
    for (const restored of [parseSystemJson(bundle.json), decoded])
      assert.deepEqual(restored.inputs, workflow.inputs);
    assert.ok(bundle.readme.includes(compileReadmeSpec(workflow)));
    assert.ok(bundle.readme.includes(bundle.shortPrompt));
    assert.equal(verifyPublishedReadme(workflow, bundle.readme), undefined);
    assert.ok(bundle.exampleRunMd.includes('Recorded from an earlier version'));
    const invalid = { ...minutes, inputs: [{ ...doc, source: 'unknown' }] };
    assert.throws(() => parseSystemJson(JSON.stringify(invalid)));
    const legacy = findStarter('write-a-story');
    assert.equal(instruction(compileReadmeSpec(legacy)), '');
    assert.ok(compileShortPrompt(legacy, url).includes('Topic: A bear'));
  });
});

describe('Microsoft Copilot workflow targets', () => {
  const m365Ids = ['m365-cowork', 'm365-chat-tasks', 'm365-chat'];
  const memoryStorage = () => {
    const values = new Map();
    return {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    };
  };

  it('registers targets, preserves the default, round-trips preferences, and ranks recommendations', () => {
    assert.deepEqual(PLATFORM_ORDER.slice(-3), m365Ids);
    assert.equal(DEFAULT_PLATFORM, 'chatgpt-paid');
    const storage = memoryStorage();
    savePlatform('m365-cowork', storage);
    assert.equal(loadPlatform(storage), 'm365-cowork');
    const story = findStarter('write-a-story');
    assert.ok(story);
    const best = recommendPlatforms(story).best;
    assert.deepEqual(best.slice(0, 2), ['m365-cowork', 'm365-chat-tasks']);
    assert.ok(!best.includes('m365-chat'));
    assert.deepEqual(
      best.filter((id) => !m365Ids.includes(id)),
      ['chatgpt-paid', 'claude-paid', 'claude-code', 'codex'],
    );
  });

  it('compiles Cowork-specific orchestration and human checkpoints', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const prompt = compileCompletePrompt(story, 'm365-cowork');
    assert.match(prompt, /Microsoft Copilot Cowork/);
    assert.match(prompt, /delegated task plan/);
    assert.match(prompt, /checkpoint/i);
    assert.match(prompt, /approval/i);
    assert.match(prompt, /subagents when available/i);
    assert.match(prompt, /If subagents are unavailable/i);
    assert.match(prompt, /shared chat context/i);
    assert.match(prompt, /Mandatory honesty disclosure/i);
    assert.doesNotMatch(
      prompt,
      /isolated fresh subagents launched in parallel|launching subagent steps concurrently/i,
    );
    assert.doesNotMatch(
      prompt,
      /Frontier|sandbox|temporary, isolated file processing|local repository access|local test execution/i,
    );
    assert.doesNotMatch(prompt, /\/tmp\/agent-system-/);
    assert.doesNotMatch(prompt, /ChatGPT Work mode/);
    assert.doesNotMatch(prompt, /fell back to a single shared context/);
    const human = appendStep(newBlankSystem('Human gate'), 'ask-me', 'ask-human').system;
    const humanPrompt = compileCompletePrompt(human, 'm365-cowork');
    assert.match(
      humanPrompt,
      /Map every human step to a plan checkpoint that pauses for user approval/,
    );
    const humanStepBlock = humanPrompt.split('## Step 1')[1] ?? '';
    assert.match(humanStepBlock, /pause|STOP/i);
    assert.doesNotMatch(humanStepBlock, /downstream subagents/);
    assert.match(humanStepBlock, /conditional delegation|shared-context fallback/i);
    const humanPreview = compileStepPreview(human, human.steps[0].id, 'm365-cowork');
    assert.doesNotMatch(humanPreview, /downstream subagents/);
    assert.match(humanPreview, /conditional delegation|shared-context fallback/i);
  });

  it('compiles Chat task coordination with conditional subagents and fallback', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const prompt = compileCompletePrompt(story, 'm365-chat-tasks');
    assert.match(prompt, /Auto/);
    assert.match(prompt, /task coordination/i);
    assert.match(prompt, /subagents?/i);
    assert.match(prompt, /when available|if available/i);
    assert.match(prompt, /shared context|shared chat context/i);
    assert.match(prompt, /disclosure/i);
    assert.doesNotMatch(
      prompt,
      /protected, isolated environment|sandboxed cloud environment|protected environment|sandbox/i,
    );
    assert.doesNotMatch(prompt, /Frontier/i);
    assert.match(prompt, /Never pass unselected options/);
    assert.doesNotMatch(prompt, /Queue in batches/);
  });

  it('compiles plain Chat with fresh subagents when available and staged fallback', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const prompt = compileCompletePrompt(story, 'm365-chat');
    assert.match(prompt, /fresh subagents?/i);
    assert.match(prompt, /when available|if available/i);
    assert.match(prompt, /staged|sequential/i);
    assert.match(prompt, /shared context|shared chat context/i);
    assert.match(prompt, /disclosure/i);
    assert.match(prompt, /Never pass unselected options/);
    assert.doesNotMatch(prompt, /Work mode/);
    const preview = compileStepPreview(story, story.steps[0].id, 'm365-chat');
    assert.match(preview, /fresh subagent/);
  });

  it('uses conditional step wording for all M365 targets', () => {
    const starter = findStarter('create-an-image');
    assert.ok(starter);
    for (const id of m365Ids) {
      const prompt = compileCompletePrompt(starter, id);
      assert.doesNotMatch(prompt, /launched in parallel|launching subagent steps concurrently/i);
      const firstStepBlock = prompt.split('## Step 1')[1] ?? '';
      assert.match(firstStepBlock, /when available|if available/i);
      const preview = compileStepPreview(starter, starter.steps[0].id, id);
      assert.match(preview, /when available|if available/i);
      assert.doesNotMatch(preview, /launched in parallel/i);
    }
  });

  it('uses conservative capabilities and suppresses unknown batch and quota limits', () => {
    for (const id of m365Ids) {
      for (const cap of ['code-execution', 'image-generation']) {
        const workflow = appendStep(newBlankSystem(`Capability ${cap}`), 'work-alone').system;
        workflow.steps[0].capabilities = [cap];
        const findings = assessPlatform(workflow, id);
        assert.ok(
          findings.some(
            (finding) =>
              finding.code === `session-dependent-${cap}` && finding.severity === 'warning',
          ),
          `${id} should warn about ${cap}`,
        );
        assert.ok(!findings.some((finding) => finding.severity === 'hard'));
      }
      for (const cap of ['read-files', 'run-tests']) {
        const workflow = appendStep(newBlankSystem(`Capability ${cap}`), 'work-alone').system;
        workflow.steps[0].capabilities = [cap];
        assert.ok(
          assessPlatform(workflow, id).some(
            (finding) => finding.code === `unsupported-${cap}` && finding.severity === 'hard',
          ),
          `${id} should block ${cap}`,
        );
      }
      const web = appendStep(newBlankSystem('Web capability'), 'work-alone').system;
      web.steps[0].capabilities = ['web-search'];
      assert.ok(!assessPlatform(web, id).some((finding) => finding.severity === 'hard'));

      const workflows = [
        {
          ...newBlankSystem('Parallel limits'),
          steps: [
            {
              id: 'parallel',
              kind: 'parallel',
              name: 'Parallel',
              members: 16,
              task: 'Explore independently.',
              inputs: ['$input:topic'],
              outputLabel: 'Parallel output',
            },
          ],
        },
        {
          ...newBlankSystem('Map limits'),
          steps: [
            {
              id: 'map',
              kind: 'map',
              name: 'Map',
              maxItems: 12,
              task: 'Review each item.',
              inputs: ['$input:topic'],
              outputLabel: 'Map output',
            },
          ],
        },
        {
          ...newBlankSystem('Team limits'),
          steps: [
            {
              id: 'team',
              kind: 'team',
              name: 'Team',
              members: 5,
              rounds: 2,
              task: 'Work together.',
              inputs: ['$input:topic'],
              outputLabel: 'Team output',
            },
          ],
        },
      ];
      for (const workflow of workflows) {
        const findings = assessPlatform(workflow, id);
        assert.ok(
          !findings.some((finding) =>
            [
              'batched-parallelism',
              'batched-parallel-wave',
              'team-exceeds-concurrency',
              'quota-pressure',
            ].includes(finding.code),
          ),
          `${id} should not invent limits`,
        );
        assert.doesNotMatch(compileCompletePrompt(workflow, id), /Queue in batches/);
      }
    }
  });

  it('keeps every bundled starter free of hard blockers on the new targets', () => {
    for (const starter of ALL_STARTERS) {
      for (const id of m365Ids) {
        assert.equal(
          assessPlatform(starter, id).filter((finding) => finding.severity === 'hard').length,
          0,
          `${starter.id} should run on ${id}`,
        );
      }
    }
  });

  it('supports every M365 target in the CLI and help output', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'm365-cli-'));
    try {
      const story = findStarter('write-a-story');
      assert.ok(story);
      const workflowPath = join(dir, 'story.json');
      await writeFile(workflowPath, JSON.stringify(story, null, 2), 'utf8');
      for (const id of m365Ids) {
        const outputPath = join(dir, `${id}.md`);
        await cliMain(['prompt', workflowPath, '--target', id, '--out', outputPath]);
        assert.equal(await readFile(outputPath, 'utf8'), compileCompletePrompt(story, id), id);
      }
      const binPath = resolve(import.meta.dirname, '..', 'bin', 'agent-systems.mjs');
      const { stdout } = await execFileAsync(process.execPath, [binPath, '--help']);
      for (const id of PLATFORM_ORDER) assert.ok(stdout.includes(id), id);
      await assert.rejects(
        () => cliMain(['prompt', workflowPath, '--target', 'unknown-target']),
        /Unknown target/,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('includes M365 recommendations in GitHub README labels', () => {
    const story = findStarter('write-a-story');
    assert.ok(story);
    const multi = buildMultiWorkflowRepo([story], { repo: 'owner/systems' });
    assert.ok(multi.rootReadme.includes('Microsoft Copilot Cowork'));
    assert.ok(multi.rootReadme.includes('Microsoft Copilot Chat (Tasks)'));
    assert.ok(multi.workflows['write-a-story'].readme.includes('Microsoft Copilot Cowork'));
    assert.ok(!multi.rootReadme.includes('| Coding agents |'));
  });
});
