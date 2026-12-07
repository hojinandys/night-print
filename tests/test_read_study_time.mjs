import test from 'node:test';
import assert from 'node:assert/strict';
import {createObservationTransition,playbackTiming,STORY_REVEAL_DELAY_MS} from '../dist/read-study-time.mjs';

function observation(year, baseline = 2015, delta = year - baseline) {
  const cell = Object.freeze({id: 'real-cell', from: 30, to: 30 + delta, delta});
  return Object.freeze({year, baseline, cells: Object.freeze([cell])});
}

// The view uses settled for its text and exact values, and from/to/progress
// only for drawing. Assertion by reference prohibits synthetic observations.
test('measured descriptions stay on the previous observation until the drawing arrives', () => {
  const first=observation(2017), next=observation(2018), time=createObservationTransition(first);
  const start=time.start(next,{now:1000,duration:6000});
  assert.equal(start.settled,first); assert.equal(start.from,first); assert.equal(start.to,next);
  assert.equal(start.progress,0); assert.equal(start.arrived,false); assert.equal(start.transitioning,true);
  for (const now of [1000,2000,4000,6999]) {
    const frame=time.frame(now);
    assert.equal(frame.settled,first); assert.equal(frame.arrived,false);
    assert.equal(frame.from,first); assert.equal(frame.to,next);
    assert.ok(frame.progress>=0 && frame.progress<1);
  }
  const end=time.frame(7000);
  assert.equal(end.settled,next); assert.equal(end.progress,1);
  assert.equal(end.transitioning,false); assert.equal(end.arrived,true);
  assert.equal(time.frame(7001).arrived,false,'One arrival cannot refresh or announce text twice');
});

test('stopping settles to the exact target before starting another interval', () => {
  const first=observation(2017), next=observation(2018), third=observation(2019);
  const time=createObservationTransition(first);
  time.start(next,{now:100,duration:6000}); time.frame(1700);
  const stopped=time.finish();
  assert.equal(stopped.settled,next); assert.equal(stopped.progress,1); assert.equal(stopped.arrived,true);
  assert.equal(time.finish().arrived,false);
  const restarted=time.start(third,{now:1800,duration:2400});
  assert.equal(restarted.from,next); assert.equal(restarted.settled,next);
  assert.equal(time.frame(4200).settled,third);
});

test('every offered pace reserves a settled reading interval after movement', () => {
  let previousTransition=0,previousDwell=0;
  for(const intervalMs of [5000,9000,14000]) {
    const timing=playbackTiming(intervalMs);
    assert.equal(timing.intervalMs,intervalMs);
    assert.equal(timing.transitionMs+timing.dwellMs,intervalMs);
    assert.ok(timing.transitionMs>previousTransition);
    assert.ok(timing.dwellMs>previousDwell);
    assert.ok(timing.dwellMs-STORY_REVEAL_DELAY_MS>=1300,
      'Even the fastest pace leaves time to read after the map-first pause');
    assert.equal(timing.storyDelayMs,900);
    previousTransition=timing.transitionMs;previousDwell=timing.dwellMs;
  }
  assert.equal(playbackTiming().intervalMs,9000);
  for(const interval of [NaN,Infinity,-1,0,1999]) assert.throws(()=>playbackTiming(interval),RangeError);
});

test('changing speed mid-movement preserves shape progress and the settled observation', () => {
  const first=observation(2017),next=observation(2018),time=createObservationTransition(first);
  time.start(next,{now:100,duration:playbackTiming(9000).transitionMs});
  const before=time.frame(2620);
  assert.equal(before.progress,.5);
  const slower=time.retime({now:2620,duration:playbackTiming(14000).transitionMs});
  assert.equal(slower.progress,before.progress);
  assert.equal(slower.settled,first);assert.equal(slower.from,first);assert.equal(slower.to,next);
  assert.equal(slower.arrived,false);assert.equal(slower.remainingMs,3920);
  assert.equal(time.frame(2620).progress,.5);
  assert.equal(time.frame(4580).progress,.75);
  const faster=time.retime({now:4580,duration:playbackTiming(5000).transitionMs});
  assert.equal(faster.progress,.75);assert.equal(faster.remainingMs,700);
  assert.equal(time.frame(5279).settled,first);
  const arrival=time.frame(5280);
  assert.equal(arrival.settled,next);assert.equal(arrival.arrived,true);assert.equal(arrival.remainingMs,0);
  assert.equal(time.frame(5281).arrived,false);
});

test('retiming accounts for elapsed time and never revives stale or settled transitions', () => {
  const first=observation(2017),next=observation(2018),third=observation(2019);
  const time=createObservationTransition(first),started=time.start(next,{now:0,duration:1000});
  const withoutFrame=time.retime({now:500,duration:2000});
  assert.equal(withoutFrame.progress,.5);assert.equal(withoutFrame.remainingMs,1000);
  const delayed=time.retime({now:2000,duration:3000});
  assert.equal(delayed.settled,next);assert.equal(delayed.arrived,true);
  assert.equal(time.retime({now:2500,duration:3000}).arrived,false);
  time.reset(third);
  assert.equal(time.retime({now:3000,duration:5000,revision:started.revision}).ignored,true);
  assert.equal(time.snapshot().settled,third);assert.equal(time.snapshot().transitioning,false);
});

test('invalid retiming requests do not alter the in-flight observation', () => {
  const first=observation(2017),next=observation(2018),time=createObservationTransition(first);
  time.start(next,{now:0,duration:1000});time.frame(400);
  const before=time.snapshot();
  for(const duration of [NaN,Infinity,-1]) assert.throws(()=>time.retime({now:500,duration}),RangeError);
  assert.throws(()=>time.retime({now:NaN,duration:1000}),RangeError);
  assert.deepEqual(time.snapshot(),before);
  const immediate=time.retime({now:400,duration:0});
  assert.equal(immediate.settled,next);assert.equal(immediate.arrived,true);
  assert.equal(time.retime({now:500,duration:0}).arrived,false);
});

test('rapid replacement begins from an actual endpoint and invalidates an older frame token', () => {
  const first=observation(2017), next=observation(2018), third=observation(2019);
  const time=createObservationTransition(first), old=time.start(next,{now:0,duration:5000});
  time.frame(2500);
  const replacement=time.start(third,{now:2500,duration:1000});
  assert.equal(replacement.interrupted,true);
  assert.equal(replacement.from,next); assert.equal(replacement.settled,next);
  const stale=time.frame(100000,{revision:old.revision});
  assert.equal(stale.ignored,true); assert.equal(stale.settled,next); assert.equal(stale.progress,0);
  assert.equal(time.frame(3500,{revision:replacement.revision}).settled,third);
});

test('changing the baseline with the same year remains a distinct observation', () => {
  const fullCity=observation(2019,2015), casePeriod=observation(2019,2017);
  const time=createObservationTransition(fullCity);
  const start=time.start(casePeriod,{now:0,duration:1000});
  assert.equal(start.transitioning,true); assert.equal(time.frame(500).settled,fullCity);
  assert.equal(time.frame(1000).settled,casePeriod);
  assert.equal(time.snapshot().settled.baseline,2017);
});

test('a city or edition reset prevents stale completion from revealing the old target', () => {
  const seoul=observation(2022), oldTarget=observation(2023), busan=observation(2023,2015,50);
  const time=createObservationTransition(seoul), queued=time.start(oldTarget,{now:0,duration:5000});
  const reset=time.reset(busan);
  assert.equal(reset.from,busan); assert.equal(reset.to,busan); assert.equal(reset.settled,busan);
  assert.equal(reset.transitioning,false); assert.equal(reset.arrived,true);
  assert.equal(time.frame(10000,{revision:queued.revision}).ignored,true);
  assert.equal(time.finish({revision:queued.revision}).ignored,true);
  assert.equal(time.snapshot().settled,busan);
});

test('reduced motion and immediate baseline restart commit once without intermediate data', () => {
  const first=observation(2015), next=observation(2023), time=createObservationTransition(first);
  time.start(next,{now:0,duration:6000});
  const reduced=time.frame(100,{reduced:true});
  assert.equal(reduced.settled,next); assert.equal(reduced.progress,1); assert.equal(reduced.arrived,true);
  const restart=time.start(first,{now:200,duration:6000,animate:false});
  assert.equal(restart.from,next); assert.equal(restart.settled,first); assert.equal(restart.to,first);
  assert.equal(restart.transitioning,false); assert.equal(restart.arrived,true);
  assert.equal(time.frame(300).arrived,false);
});

test('zero-duration and repeated actual references do not leave a pending arrival', () => {
  const first=observation(2017), next=observation(2018), time=createObservationTransition(first);
  const end=time.start(next,{now:10,duration:0});
  assert.equal(end.settled,next); assert.equal(end.arrived,true); assert.equal(end.transitioning,false);
  const same=time.start(next,{now:20,duration:3000});
  assert.equal(same.settled,next); assert.equal(same.arrived,false); assert.equal(same.transitioning,false);
});

test('late or out-of-order frames cannot rewind a transition or invent timestamps', () => {
  const first=observation(2017), next=observation(2018), time=createObservationTransition(first);
  time.start(next,{now:100,duration:1000});
  assert.equal(time.frame(0).progress,0);
  assert.equal(time.frame(600).progress,.5);
  assert.equal(time.frame(200).progress,.5);
  const late=time.frame(100000);
  assert.equal(late.progress,1); assert.equal(late.settled,next);
  assert.equal(late.settled.year,2018);
});

test('invalid requests cannot poison the active state or mutate source values', () => {
  const first=observation(2017), next=observation(2018), time=createObservationTransition(first);
  const before=JSON.stringify([first,next]);
  time.start(next,{now:0,duration:1000});
  for(const invalid of [null,{}, {year:2018,baseline:2015.5,cells:[]},{year:2018,baseline:2015,cells:null}]) {
    assert.throws(()=>time.start(invalid,{now:0,duration:1000}));
    assert.throws(()=>time.reset(invalid));
  }
  for(const duration of [-1,NaN,Infinity]) assert.throws(()=>time.start(first,{now:0,duration}));
  assert.throws(()=>time.frame(NaN));
  assert.equal(time.snapshot().to,next); assert.equal(time.snapshot().settled,first);
  time.frame(1000);
  assert.equal(JSON.stringify([first,next]),before);
});
