import assert from 'node:assert/strict';
import test from 'node:test';
import { ECHO_HOME, echoDockKey, echoDockLayout, nearestEchoDock, readEchoDock } from '../../frontend/components/recruitment/workspace/echoDock';

test('ECHO docks to every edge and clamps offsets from the pointer or preferences', () => {
    assert.deepEqual(nearestEchoDock(600, 20, 1200, 800), { edge: 'top', offset: 0.5 });
    assert.deepEqual(nearestEchoDock(1180, 400, 1200, 800), { edge: 'right', offset: 0.5 });
    assert.deepEqual(nearestEchoDock(600, 780, 1200, 800), { edge: 'bottom', offset: 0.5 });
    assert.deepEqual(nearestEchoDock(20, 400, 1200, 800), { edge: 'left', offset: 0.5 });
    assert.deepEqual(nearestEchoDock(0, 0, 1200, 800), { edge: 'top', offset: 0 });
    assert.deepEqual(readEchoDock({ edge: 'top', offset: Infinity }), ECHO_HOME);
    assert.deepEqual(readEchoDock({ edge: 'left', offset: 1.3 }), { edge: 'left', offset: 1 });
});

test('ECHO supports key controls and opens its popup toward the usable viewport', () => {
    const left = echoDockKey(ECHO_HOME, 'ArrowLeft', false)!;
    assert.deepEqual(left, { edge: 'left', offset: 0.5 });
    const lower = echoDockKey(left, 'ArrowDown', true)!;
    assert.deepEqual(lower, { edge: 'left', offset: 0.6 });
    assert.equal(echoDockKey(left, 'Enter', false), null);
    assert.deepEqual(echoDockLayout(left).popup.top, 'calc(100% + 12px)');
    assert.deepEqual(echoDockLayout(lower).popup.bottom, 'calc(100% + 12px)');
    assert.deepEqual(echoDockLayout({ edge: 'top', offset: 0.5 }).popup.top, 'calc(100% + 12px)');
});
