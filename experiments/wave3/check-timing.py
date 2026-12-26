"""Mutate the opt-in smoke log and check the stage measurements independently."""
from copy import deepcopy
import importlib.util
import json
import math
from pathlib import Path
import sys


spec = importlib.util.spec_from_file_location('evaluation', Path(__file__).with_name('evaluate.py'))
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)
raw = sys.stdin.buffer.read()
rows = [json.loads(line) for line in raw.splitlines()]
plan, trials = evaluation.read(iter(raw.splitlines()), True, True)
result = evaluation.summarize(plan, trials)
if (result['requests'], result['writes'], result['evidence']) != (114, 30, 'smoke-only'):
    raise ValueError('wrong smoke input')


def linked(records, engine):
    return next(r for r in records if r['type'] == 'trial' and r['engine'] == engine)


def reject(label, change, detail, engine='builtin', timeline=True):
    records = deepcopy(rows)
    change(linked(records, engine))
    try:
        evaluation.read((json.dumps(row) for row in records), True, timeline)
    except ValueError as e:
        if str(e) != detail:
            raise AssertionError((label, detail, str(e))) from e
        print('rejected', label)
        return
    raise AssertionError('accepted ' + label)


reject('plain evaluator', lambda _: None, 'timeline requires --timeline', timeline=False)
reject('missing HTTP observation', lambda t: t['incoming'].pop(), 'timeline: missing, repeated or invalid sequence')
reject('duplicate HTTP sequence', lambda t: t['incoming'][1].update(seq=1), 'timeline: missing, repeated or invalid sequence')
reject('boolean client sequence', lambda t: t['requests'][0].update(seq=True), 'timeline: missing, repeated or invalid sequence')
reject('swapped client launches', lambda t: [t['requests'][i].update(seq=2-i) for i in (0,1)],
       'timeline: client dispatch order')
reject('listener order', lambda t: t['incoming'].reverse(), 'timeline: listener order')
reject('unexpected capture', lambda t: t['incoming'][0].update(headers={}), 'timeline: unexpected listener fields')
reject('mismatched reply', lambda t: t['incoming'][0].update(status=201), 'timeline: wrong target, method or response')
reject('wrong route', lambda t: t['incoming'][0].update(target='beta'), 'timeline: wrong target, method or response')
reject('wrong method', lambda t: t['incoming'][-2].update(method='PATCH'), 'timeline: wrong target, method or response')
reject('before dispatch', lambda t: t['incoming'][0].update(receivedAt=t['requests'][0]['at']-1),
       'timeline: invalid request boundaries')
reject('late dispatch', lambda t: t['requests'][0].update(sendAt=t['requests'][0]['headersAt']),
       'timeline: invalid request boundaries')
reject('unobserved response', lambda t: t['requests'][0].update(headersAt=None), 'timeline: invalid request boundaries')
reject('finish before start', lambda t: t['incoming'][0].update(finishedAt=1), 'timeline: invalid finish')
reject('finish after trial', lambda t: t['incoming'][0].update(finishedAt=1e40), 'timeline: invalid finish')
reject('commit by a reader', lambda t: t['commits'][0].update(seq=1), 'timeline: write attribution')
reject('swapped commits', lambda t: [t['commits'][i].update(seq=6-3*i) for i in (0,1)],
       'timeline: write outside its server interval', 'better')
reject('mixed persistence', lambda t: [t['events'][i].update(seq=6 if i == 0 else 3) for i in (0,20)],
       'timeline: split write', 'legacy')
reject('delete attributed to stale write', lambda t: t['commits'][-1].update(seq=t['requests'][-4]['seq']),
       'timeline: write attribution')

def late_finish(t):
    t['incoming'][0]['finishedAt'] = t['metrics']['samples'][-1]['at'] + 1


def late_barrier(t):
    mixed = [r for r in t['requests'] if r['phase'] == 'mixed'][:6]
    first_header = min(r['headersAt'] for r in mixed)
    # Ensure order even on a coarse clock. Keep the invalid continuation after
    # dispatch of the last request but before return from the synchronous map.
    batch = t['batches'][0]
    if first_header == min(r['at'] + r['ms'] for r in mixed):
        raise ValueError('need an observable JSON decode interval')
    batch['launched'] = (first_header + min(r['at'] + r['ms'] for r in mixed)) / 2


def overlap_events(t):
    left, right = t['events'][:2]
    left['ms'] = right['at'] - left['at'] + 0.001


reject('injected timing', lambda t: t.update(timing={}), 'reserved timing output')
reject('finish after worker', late_finish, 'timeline: invalid finish')
reject('impossible headers continuation', late_barrier, 'timeline: headers before dispatch barrier')
reject('double counted file work', overlap_events, 'timeline: overlapping storage work', 'legacy')

for trial, report in zip(trials, result['trials']):
    by_seq = {r['seq']: r for r in trial['requests']}
    incoming = {r['seq']: r for r in trial['incoming']}
    trace = trial['events'] or trial['commits']
    if len(report['timing']) != 6:
        raise ValueError('stage groups')
    for key, group in report['timing'].items():
        if group['metrics']['ms'] != report['latency'][key] or group['p95']['ms'] != report['latency'][key]['p95']:
            raise ValueError('wrong P95 request')
        if len(group['slowest']) != 4:
            raise ValueError('smoke sample count')
        for sample in group['slowest']:
            seq = sample['seq']
            r, s = by_seq[seq], incoming[seq]
            if r['phase'] + '-' + r['kind'] != key or sample['ms'] != r['ms']:
                raise ValueError('wrong group or client')
            if not math.isclose(sum(sample[k] for k in ('dispatch','toListener','handler','toHeaders','parse')),
                                r['ms'], abs_tol=1e-6):
                raise ValueError('partition')
            if sample['ownWrite'] != sum(e['ms'] for e in trace if e['seq'] == seq):
                raise ValueError('own storage time')
            for field, start, end in [('otherBefore',r['sendAt'],s['receivedAt']), ('otherDuring',s['receivedAt'],s['replyAt']),
                                      ('otherAfter',s['replyAt'],r['at']+r['ms'])]:
                overlap = sum(max(0, min(end,e['at']+e['ms'])-max(start,e['at'])) for e in trace if e['seq'] != seq)
                if not math.isclose(sample[field], overlap, abs_tol=1e-6):
                    raise ValueError('incorrect overlap')
print('verified all 72 measured requests, 114 observations, 30 edits')
