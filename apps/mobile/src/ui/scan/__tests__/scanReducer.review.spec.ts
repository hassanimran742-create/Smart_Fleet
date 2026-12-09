/**
 * b1208 review (rv3, driver and shop apps): regression tests for MOB-1, MOB-2, MOB-X1 and MOB-3 on the scan loop
 * (scanReducer.ts), with a fake clock and a mocked send, the way DRV-035 drives it. They are the skeptic's probes
 * (review/probes/mobile-apps/zz-rv3-mob-scan-loop.spec.ts) with the expectations flipped, plus the calls the panel now
 * makes: `camera(on)` when its camera stops and starts again, and `hold(code)` when "Which maker?" closes.
 *
 * The camera is simulated as the panel feeds it: `loop.read(code, { entryMethod: 'QR' })` several times a second while
 * a label is in view, and nothing at all while the camera is stopped (the sheet is open, the next step is mounting).
 */
import {
  CAMERA_START_MS,
  HELD_GAP_MS,
  SAME_CODE_IGNORE_MS,
  createCameraHold,
  createScanLoop,
  pendingReads,
  type CameraHold,
  type PendingScan,
  type ScanLoop,
} from '../scanReducer';

interface Reply {
  done: number;
}

interface Sent {
  scan: PendingScan;
  resolve: (reply: Reply) => void;
  reject: (error: unknown) => void;
}

/** No answer (the API client's retryable error) and the refusal "Which maker?" answers. */
const noAnswer = { code: 'NETWORK_TIMEOUT', retryable: true };
const pickMakerRefusal = { code: 'CYLINDER_PICK_MAKER', retryable: false };

/** Lets the loop's `.then` run. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Harness {
  loop: ScanLoop<Reply>;
  sent: Sent[];
  clock: { now: number };
}

function harness(options: { clock?: { now: number }; hold?: CameraHold; prefix?: string } = {}): Harness {
  const clock = options.clock ?? { now: 100_000 };
  let ids = 0;
  const sent: Sent[] = [];
  const loop = createScanLoop<Reply>({
    send: (scan) =>
      new Promise<Reply>((resolve, reject) => {
        sent.push({ scan, resolve, reject });
      }),
    outcomeOf: () => 'recorded',
    failureOf: (error) => {
      const e = error as { code: string; retryable: boolean };
      return e.retryable ? { kind: 'notSent' } : { kind: 'refused', code: e.code };
    },
    newScanId: () => `${options.prefix ?? 'scan'}-${++ids}`,
    now: () => clock.now,
    hold: options.hold,
  });
  return { loop, sent, clock };
}

/** The camera reporting `code` every `every` ms from now until `until` (absolute ms); returns the ids it got taken. */
function cameraSees(loop: ScanLoop<Reply>, clock: { now: number }, code: string, until: number, every = 200): { at: number; id: string }[] {
  const taken: { at: number; id: string }[] = [];
  while (clock.now + every <= until) {
    clock.now += every;
    const id = loop.read(code, { entryMethod: 'QR' });
    if (id) taken.push({ at: clock.now, id });
  }
  return taken;
}

/** A camera read of the shared serial refused CYLINDER_PICK_MAKER at t0 + 500, the label in view meanwhile. */
async function askedWhichMaker(h: Harness): Promise<number> {
  const t0 = h.clock.now;
  const id = h.loop.read('240225', { entryMethod: 'QR' });
  expect(id).not.toBeNull();
  expect(h.sent[h.sent.length - 1].scan).toMatchObject({ scanId: id, code: '240225' });
  expect(h.sent[h.sent.length - 1].scan).not.toHaveProperty('makerId');
  expect(cameraSees(h.loop, h.clock, '240225', t0 + 400)).toEqual([]);
  h.clock.now = t0 + 500;
  h.sent[h.sent.length - 1].reject(pickMakerRefusal);
  await settle();
  const last = h.loop.getState().last;
  expect(last?.kind === 'refused' ? last.code : null).toBe('CYLINDER_PICK_MAKER');
  return t0;
}

describe('RV-MOB-2 "Which maker?" does not open again for the cylinder just recorded while its QR stays in view', () => {
  it('CYL-020 RV-MOB-2 control: a plain camera read that was answered stays held for as long as the label stays in view', async () => {
    const { loop, sent, clock } = harness();
    expect(loop.read('240225', { entryMethod: 'QR' })).toBe('scan-1');
    clock.now += 300;
    sent[0].resolve({ done: 1 });
    await settle();
    expect(cameraSees(loop, clock, '240225', clock.now + 6_000)).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it('CYL-020 RV-MOB-2 the deliberate re-read with the maker holds its label: in view 5 s after the tap, it is never read again without the maker (the probe, flipped)', async () => {
    const h = harness();
    const { loop, sent, clock } = h;
    const t0 = await askedWhichMaker(h);
    // "Which maker?" is open for 2 s: no camera reads at all. Then the tap re-reads the code, deliberate, with the maker.
    clock.now = t0 + 2_500;
    const tap = clock.now;
    expect(loop.read('240225', { entryMethod: 'QR', makerId: 'maker-fas', deliberate: true })).toBe('scan-2');
    expect(sent[1].scan).toMatchObject({ scanId: 'scan-2', code: '240225', makerId: 'maker-fas' });
    // The camera comes back and still sees the label; the answer (recorded) comes 400 ms after the tap.
    expect(cameraSees(loop, clock, '240225', tap + 400)).toEqual([]);
    sent[1].resolve({ done: 2 });
    await settle();
    // Five more seconds in view, well past the 2.5 s after the tap: held all along, nothing sent without the maker.
    expect(cameraSees(loop, clock, '240225', tap + 5_400)).toEqual([]);
    expect(clock.now - tap).toBeGreaterThan(SAME_CODE_IGNORE_MS + 2_000);
    expect(sent).toHaveLength(2);
    // The strip keeps the green answer: no new refusal, so no second "Which maker?".
    expect(loop.getState().last?.kind).toBe('recorded');
    // Moved away and back, the label reads again: the hold ends with the view.
    clock.now += HELD_GAP_MS + 200;
    expect(loop.read('240225', { entryMethod: 'QR' })).toBe('scan-3');
  });

  it('CYL-020 RV-MOB-2 with the panel stopping the camera for the sheet, a camera that takes 1.5 s to start again still finds the label held', async () => {
    const h = harness();
    const { loop, sent, clock } = h;
    const t0 = await askedWhichMaker(h);
    // The sheet opens: the panel stops the camera (`cameraOn` false). The driver reads the name for 3.5 s.
    loop.camera(false);
    clock.now = t0 + 4_000;
    const tap = clock.now;
    // pickMaker: the deliberate re-read, the label held, and the camera on again once the sheet has gone.
    expect(loop.read('240225', { entryMethod: 'QR', makerId: 'maker-fas', deliberate: true })).toBe('scan-2');
    loop.hold('240225');
    loop.camera(true);
    sent[1].resolve({ done: 3 });
    await settle();
    // The camera's first frame comes 1.5 s later (well past HELD_GAP_MS), then one every 200 ms for 6 s.
    clock.now = tap + 1_500;
    expect(1_500).toBeGreaterThan(HELD_GAP_MS);
    expect(loop.read('240225', { entryMethod: 'QR' })).toBeNull();
    expect(cameraSees(loop, clock, '240225', tap + 7_500)).toEqual([]);
    expect(sent).toHaveLength(2);
  });

  it('CYL-020 RV-MOB-2 the last cylinder given through "Which maker?" brings Take back: its new panel, sharing the visit\'s hold, ignores the label still in view', async () => {
    const hold = createCameraHold();
    const clock = { now: 100_000 };
    const deliver = harness({ clock, hold, prefix: 'give' });
    const t0 = await askedWhichMaker(deliver);
    deliver.loop.camera(false);
    clock.now = t0 + 2_500;
    const tap = clock.now;
    expect(deliver.loop.read('240225', { entryMethod: 'QR', makerId: 'maker-fas', deliberate: true })).toBe('give-2');
    deliver.loop.hold('240225');
    deliver.loop.camera(true);
    // Recorded: 3 of 3, so the visit moves to Take back by itself and the Deliver panel unmounts.
    clock.now = tap + 400;
    deliver.sent[1].resolve({ done: 3 });
    await settle();
    deliver.loop.dispose();
    // The Take back panel mounts with a new loop on the same hold; its camera waits for the permission, then starts.
    const takeBack = harness({ clock, hold, prefix: 'back' });
    takeBack.loop.camera(false);
    clock.now = tap + 450;
    takeBack.loop.camera(true);
    // Its first frame 1 s later, then the label stays in view for 6 s: nothing read, so no "Which maker?" and no R14.
    clock.now = tap + 1_450;
    expect(takeBack.loop.read('240225', { entryMethod: 'QR', returnState: 'EMPTY' })).toBeNull();
    expect(cameraSees(takeBack.loop, clock, '240225', tap + 7_450)).toEqual([]);
    expect(takeBack.sent).toHaveLength(0);
    // A loop with a hold of its own (each panel's, as before the fix) takes the very first frame.
    const alone = harness({ clock });
    expect(alone.loop.read('240225', { entryMethod: 'QR' })).toBe('scan-1');
  });

  it('CYL-020 RV-MOB-2 the other way: the R14 Undo of the last one given brings Deliver back, and its new panel, on the shared hold, does not hand over again the label still in view', async () => {
    const hold = createCameraHold();
    const clock = { now: 100_000 };
    // Take back: the driver reads X, the cylinder just given; the server refuses it (R14, "Given by mistake? Tap Undo").
    const takeBack = harness({ clock, hold, prefix: 'back' });
    expect(takeBack.loop.read('X-QR', { entryMethod: 'QR', returnState: 'EMPTY' })).toBe('back-1');
    clock.now += 300;
    takeBack.sent[0].reject({ code: 'SCAN_GIVEN_THIS_VISIT', retryable: false });
    await settle();
    // He reads the strip for 2 s with X in view, then taps Undo (sent by the screen, not the loop): none given, so
    // Deliver replaces Take back and the take-back panel goes.
    expect(cameraSees(takeBack.loop, clock, 'X-QR', clock.now + 2_000)).toEqual([]);
    takeBack.loop.dispose();
    // Deliver's new panel, its camera on at once: X, still in front of it, is not handed over again.
    const deliver = harness({ clock, hold, prefix: 'give' });
    deliver.loop.camera(true);
    clock.now += 700;
    expect(cameraSees(deliver.loop, clock, 'X-QR', clock.now + 5_000)).toEqual([]);
    expect(deliver.sent).toHaveLength(0);
    // Another cylinder is read at once.
    clock.now += 100;
    expect(deliver.loop.read('Y-QR', { entryMethod: 'QR' })).toBe('give-1');
  });
});

describe('RV-MOB-X1 "Not now" on "Which maker?" closes it while the label is still in view', () => {
  it('CYL-020 RV-MOB-X1 the camera comes back and asks nothing: the label is held, the red strip stays (the probe, flipped)', async () => {
    const h = harness();
    const { loop, sent, clock } = h;
    const t0 = await askedWhichMaker(h);
    loop.camera(false);
    // The sheet is open for 2 s, then "Not now": closePick holds the label, and the camera is on again.
    clock.now = t0 + 2_500;
    const notNow = clock.now;
    expect(notNow - (t0 + 400)).toBeGreaterThan(HELD_GAP_MS);
    loop.hold('240225');
    loop.camera(true);
    // The camera's frames from 200 ms after, for 6 s: none taken, nothing sent, the refusal is still the last answer.
    expect(cameraSees(loop, clock, '240225', notNow + 6_000)).toEqual([]);
    expect(sent).toHaveLength(1);
    const last = loop.getState().last;
    expect(last?.kind === 'refused' ? last.code : null).toBe('CYLINDER_PICK_MAKER');
  });

  it('CYL-020 RV-MOB-X1 the hold lasts only while that label is in view: another label is read at once, and so is the first one shown again', async () => {
    const h = harness();
    const { loop, sent, clock } = h;
    const t0 = await askedWhichMaker(h);
    loop.camera(false);
    clock.now = t0 + 2_500;
    loop.hold('240225');
    loop.camera(true);
    // The driver turns to another cylinder: read at once, and the hold on 240225 is over.
    clock.now += 300;
    expect(loop.read('AG-C0007-QR', { entryMethod: 'QR' })).toBe('scan-2');
    sent[1].resolve({ done: 1 });
    await settle();
    // Back on 240225 a moment later: read again (so "Which maker?" can be answered after all).
    clock.now += 1_000;
    expect(loop.read('240225', { entryMethod: 'QR' })).toBe('scan-3');
    expect(sent[2].scan).toMatchObject({ code: '240225' });
  });

  it('CYL-020 RV-MOB-X1 a label taken out of view while the camera was stopped reads again once the camera has had time to start', async () => {
    const h = harness();
    const { loop, clock } = h;
    const t0 = await askedWhichMaker(h);
    loop.camera(false);
    clock.now = t0 + 2_500;
    loop.hold('240225');
    loop.camera(true);
    const back = clock.now;
    // Nothing in front of the camera after the sheet; the driver shows the label again later.
    clock.now = back + CAMERA_START_MS + HELD_GAP_MS + 100;
    expect(loop.read('240225', { entryMethod: 'QR' })).toBe('scan-2');
  });

  it('CYL-020 RV-MOB-X1 the hold never holds back a tap: a typed serial and a pick still go at once', async () => {
    const h = harness();
    const { loop, clock } = h;
    const t0 = await askedWhichMaker(h);
    loop.camera(false);
    clock.now = t0 + 2_500;
    loop.hold('240225');
    loop.camera(true);
    clock.now += 100;
    expect(loop.read('240225', { entryMethod: 'TYPED' })).toBe('scan-2');
  });
});

describe('RV-MOB-3 a "Not saved" read is resent only for the same label, action and maker', () => {
  it('DRV-075 RV-MOB-3 an unsaved Undo read is not resent for a later hand-over read of the label: that read goes as itself (the probe, flipped)', async () => {
    const { loop, sent, clock } = harness();
    // Undo mode: the read of X carries intent UNDO_HANDOVER; the answer is lost.
    expect(loop.read('X-QR', { entryMethod: 'QR', intent: 'UNDO_HANDOVER' })).toBe('scan-1');
    sent[0].reject(noAnswer);
    await settle();
    // 20 s later, undo mode over, the driver reads X to hand it over: a new read, sent as a hand-over (no intent).
    clock.now += 20_000;
    expect(loop.read('X-QR', { entryMethod: 'QR' })).toBe('scan-2');
    expect(sent).toHaveLength(2);
    expect(sent[1].scan).toMatchObject({ scanId: 'scan-2', code: 'X-QR' });
    expect(sent[1].scan).not.toHaveProperty('intent');
    // The unsaved Undo stays on "Not saved" with its own id and intent, for Retry.
    expect(loop.getState().unsaved.map((scan) => [scan.scanId, scan.intent])).toEqual([['scan-1', 'UNDO_HANDOVER']]);
  });

  it('DRV-075 RV-MOB-3 an unsaved read with a maker picked is not resent for the other maker\'s cylinder with the same QR text (the probe, flipped)', async () => {
    const { loop, sent, clock } = harness();
    expect(loop.read('240225', { entryMethod: 'QR', makerId: 'maker-alp', deliberate: true })).toBe('scan-1');
    sent[0].reject(noAnswer);
    await settle();
    // The camera reads FAS 240225 (QR text "240225"): a read of its own, without ALP's maker.
    clock.now += 5_000;
    expect(loop.read('240225', { entryMethod: 'QR' })).toBe('scan-2');
    expect(sent).toHaveLength(2);
    expect(sent[1].scan.scanId).toBe('scan-2');
    expect(sent[1].scan).not.toHaveProperty('makerId');
    // The server asks which maker; FAS picked: again a read of its own.
    sent[1].reject(pickMakerRefusal);
    await settle();
    expect(loop.read('240225', { entryMethod: 'QR', makerId: 'maker-fas', deliberate: true })).toBe('scan-3');
    expect(sent[2].scan).toMatchObject({ scanId: 'scan-3', makerId: 'maker-fas' });
    sent[2].resolve({ done: 1 });
    await settle();
    // ALP picked again for its label: the same read, so it is resent with its first id (never a second move).
    expect(loop.read('240225', { entryMethod: 'QR', makerId: 'maker-alp', deliberate: true })).toBe('scan-1');
    expect(sent[3].scan).toMatchObject({ scanId: 'scan-1', makerId: 'maker-alp' });
  });

  it('DRV-075 RV-MOB-3 the other way: an unsaved hand-over is not resent for an undo-mode read of the label: the undo goes as itself, with a new scan id', async () => {
    const { loop, sent, clock } = harness();
    // A hand-over read of X gets no answer.
    expect(loop.read('X-QR', { entryMethod: 'QR' })).toBe('scan-1');
    sent[0].reject(noAnswer);
    await settle();
    // Later, in undo mode for X, the driver reads it again: an undo of its own, never the hand-over sent again.
    clock.now += 4_000;
    expect(loop.read('X-QR', { entryMethod: 'QR', intent: 'UNDO_HANDOVER' })).toBe('scan-2');
    expect(sent).toHaveLength(2);
    expect(sent[1].scan).toMatchObject({ scanId: 'scan-2', code: 'X-QR', intent: 'UNDO_HANDOVER' });
    // The hand-over stays on "Not saved" for Retry.
    expect(loop.getState().unsaved.map((scan) => [scan.scanId, scan.intent])).toEqual([['scan-1', undefined]]);
  });

  it('DRV-075 RV-MOB-3 the same label read again for the same action is still resent with its first scan id (DRV-035 step 4 holds)', async () => {
    const { loop, sent, clock } = harness();
    expect(loop.read('X-QR', { entryMethod: 'QR', intent: 'UNDO_HANDOVER' })).toBe('scan-1');
    sent[0].reject(noAnswer);
    await settle();
    clock.now += 5_000;
    expect(loop.read('X-QR', { entryMethod: 'TYPED', intent: 'UNDO_HANDOVER' })).toBe('scan-1');
    expect(sent[1].scan).toMatchObject({ scanId: 'scan-1', intent: 'UNDO_HANDOVER' });
    expect(loop.getState().unsaved).toHaveLength(1);
  });
});

describe('RV-MOB-1 the reads a step change would drop are counted, the one being sent included', () => {
  it('DRV-074 RV-MOB-1 pendingReads = "Not saved" + waiting + the one being sent, a "Not saved" read sent again counted once', async () => {
    const { loop, sent, clock } = harness();
    expect(pendingReads(loop.getState())).toBe(0);
    // A in flight: before the review the panel counted 0 here (Not saved + waiting only), so nothing asked.
    loop.read('A-QR', { entryMethod: 'QR' });
    expect(loop.getState().inFlight?.code).toBe('A-QR');
    expect(pendingReads(loop.getState())).toBe(1);
    // B typed meanwhile: waiting.
    clock.now += 100;
    loop.read('B-7', { entryMethod: 'TYPED' });
    expect(pendingReads(loop.getState())).toBe(2);
    // A saved, B in flight; then B gets no answer: "Not saved: 1".
    sent[0].resolve({ done: 1 });
    await settle();
    expect(pendingReads(loop.getState())).toBe(1);
    sent[1].reject(noAnswer);
    await settle();
    expect(loop.getState().unsaved).toHaveLength(1);
    expect(pendingReads(loop.getState())).toBe(1);
    // Retry: B is sent again and stays listed until answered: still one read.
    loop.retry();
    expect(loop.getState().inFlight?.scanId).toBe(sent[1].scan.scanId);
    expect(pendingReads(loop.getState())).toBe(1);
    sent[2].resolve({ done: 2 });
    await settle();
    expect(pendingReads(loop.getState())).toBe(0);
  });
});
