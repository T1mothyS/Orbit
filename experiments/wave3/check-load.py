"""Replay the actual smoke trace with one controlled change at a time, offline."""
import copy
import importlib.util
import json
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location('evaluation', Path(__file__).with_name('evaluate.py'))
evaluation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(evaluation)
raw = sys.stdin.buffer.read()
original = [json.loads(line) for line in raw.splitlines()]
plan, trials = evaluation.read(iter(raw.splitlines()), True)
summary = evaluation.summarize(plan, trials)
if (summary['requests'], summary['writes'], summary['evidence']) != (114, 30, 'smoke-only'):
    raise ValueError('smoke dimensions')


def stream(change):
    rows = copy.deepcopy(original)
    change(rows)
    return b'\n'.join(json.dumps(row).encode() for row in rows)


def choose(rows, stage, engine='builtin'):
    return next(row for row in rows if row['type'] == stage and engine in row.get('label', ''))


def reject(label, candidate, smoke=True, reason=None):
    try:
        evaluation.summarize(*evaluation.read(iter(candidate.splitlines()), smoke))
    except (ValueError, KeyError, StopIteration, TypeError) as error:
        if reason and (not isinstance(error, ValueError) or str(error) != reason):
            raise AssertionError(f'{label} rejected for an unrelated reason') from error
        print('rejected', label)
        return
    raise AssertionError('accepted invalid input: ' + label)


for stage in ('trial', 'recovered'):
    reject('injected timing in ' + stage, stream(lambda r: choose(r, stage).update(timing={})),
           reason='reserved timing output')
reject('incomplete', stream(lambda r: r.pop()))
reject('trailing', raw + b'\n{}')
reject('cannot promote smoke', raw, False)
reject('duplicate trace record', stream(lambda r: r.insert(1, r[1])))
reject('omitted request', stream(lambda r: choose(r, 'trial')['requests'].pop()))
reject('wrong owner', stream(lambda r: choose(r, 'trial')['requests'][0].update(id='other')))
reject('missing witness', stream(lambda r: choose(r, 'trial', 'legacy')['events'].pop(4)))
reject('unflushed', stream(lambda r: choose(r, 'trial', 'legacy')['events'].pop()))
reject('missing commit', stream(lambda r: choose(r, 'trial')['commits'].pop()))
reject('lost pinned WAL', stream(lambda r: choose(r, 'trial')['checkpoints'][2].update(after=0)))
reject('unproven raw copy', stream(lambda r: choose(r, 'trial')['snapshot'].update(mainOnlyStale=False)))
reject('wrong edit', stream(lambda r: choose(r, 'trial')['edits'][0].update(content='wrong')))
reject('wrong order', stream(lambda r: choose(r, 'trial').update(position=3)))
reject('duplicate JSON property', raw.replace(b'{"type":', b'{"type":"placeholder","type":', 1))
reject('false receipt type', stream(lambda r: choose(r, 'recovered').update(writable='false')))
reject('wrong driver', stream(lambda r: r[0].update(sqljs='other')))
reject('wrong SQLite', stream(lambda r: choose(r, 'trial', 'legacy').update(sqlite='0.0.0')))
reject('non-integer configuration', stream(lambda r: choose(r, 'trial')['storage'].update(foreign_keys=True)))
reject('wrong platform', stream(lambda r: r[0].update(platform='unknown')))
reject('bad schema hash', stream(lambda r: [row.update(schema='broken') for row in r if row['type'] == 'audit']))
reject('empty file digest', stream(lambda r: [row['files'].update({'attachments/empty': [0, '']})
                                             for row in r if row['type'] == 'audit']))
reject('non-finite resource', stream(lambda r: choose(r, 'trial')['metrics']['samples'][0].update(rss=float('nan'))))
reject('negative resource', stream(lambda r: choose(r, 'trial')['metrics']['samples'][0].update(rss=-10)))
reject('wrong baseline count', stream(lambda r: r[1]['hashes'].append(r[1]['hashes'][0])))
reject('negative rollback duration', stream(lambda r: choose(r, 'recovered', 'legacy').update(reverseMs=-1)))
reject('lost loop timing', stream(lambda r: choose(r, 'trial')['metrics']['windows'].pop('mixed')))
reject('missing interval', stream(lambda r: choose(r, 'trial')['metrics'].update(
    loop=dict(count=100, p95=12, p99=17, max=1056), stalls=[])))
reject('stale RSS time', stream(lambda r: choose(r, 'trial')['metrics']['samples'][0].update(at=1)))
reject('commit outside run', stream(lambda r: choose(r, 'trial')['commits'][0].update(at=1)))
reject('duplicate commit', stream(lambda r: choose(r, 'trial')['commits'][1].update(choose(r, 'trial')['commits'][0])))
reject('missing fsync timing', stream(lambda r: [e.update(ms=0) for e in choose(r, 'trial', 'legacy')['events']
                                               if e['key'] == 'fsyncSync']))
reject('control before snapshot', stream(lambda r: choose(r, 'trial')['control'].update(at=1)))
reject('snapshot counted as load', stream(lambda r: choose(r, 'trial')['metrics']['windows']['mixed'].update(ms=60000)))
reject('overlapping serial reads', stream(lambda r: choose(r, 'trial')['requests'][7].update(
    at=choose(r, 'trial')['requests'][6]['at'])))
reject('out-of-order warmup', stream(lambda r: choose(r, 'trial')['requests'].reverse()))
for label in ['gc', 'stalls']:
    reject('outside measurement ' + label, stream(lambda r: choose(r, 'trial')['metrics'][label].append(
        dict(at=1, ms=1220, **({'gcKind': 1} if label == 'gc' else {})))), reason='observer outside trial')
for label, properties in [('missing', {}), ('fractional', {'gcKind': 1.5}), ('boolean', {'gcKind': True})]:
    reject(label + ' GC kind', stream(lambda r: choose(r, 'trial')['metrics']['gc'].append(
        dict(at=choose(r, 'trial')['requests'][0]['at'], ms=1, **properties))), reason='unclassified GC')
reject('longer than window', stream(lambda r: choose(r, 'trial')['metrics']['windows']['mixed'].update(
    count=1, p95=1600, p99=1600, max=1600, ms=5)))
reject('premature WAL cleanup', stream(lambda r: choose(r, 'trial')['checkpoints'][0].update(before=0)))
reject('lost dispatch batch', stream(lambda r: choose(r, 'trial')['batches'].pop()))
reject('invalid dispatch boundary', stream(lambda r: choose(r, 'trial')['batches'][0].update(launched=1)))
reject('non-monotonic source', stream(lambda r: r[0].update(clock='wall')))
reject('excluded business file', stream(lambda r: choose(r, 'audit')['excluded'][0].append('attachments/omitted')))
reject('unaccounted backup', stream(lambda r: choose(r, 'audit').update(retained={'backups/unexpected': []})))
reject('unrelated account drift', stream(lambda r: [row['tables']['users'].__setitem__(1, '0' * 64) for row in r
                                                    if row['type'] == 'audit' and not row['label'].endswith('forward')]))

# Synthetic interval arithmetic, independent of the measured trial durations.
def interval(at, kind, controls):
    return dict(at=at, ms=1120, trial='only', kind=kind, windows=[], controls=controls)


periods = evaluation.second_windows([interval(10, 'snapshot', ['snapshot']), interval(20, 'heartbeat', ['snapshot']),
                                     interval(2000, 'control', ['control'])])
if len(periods) != 2 or periods[0]['kinds'] != ['heartbeat', 'snapshot'] or periods[1]['controls'] != ['control']:
    raise ValueError('distinct same-trial interruptions or overlapping observers miscounted')
sample = copy.deepcopy(trials)
trial = sample[1]
trial['metrics']['loop'].update(max=1059)
trial['metrics']['stalls'] = [dict(at=trial['held']['at'], ms=110)]
observed = evaluation.summarize(plan, sample)['observerWarnings']
if not any(w['trial'] == trial['label'] for w in observed):
    raise ValueError('missing timer disagreement warning')
if not evaluation.auxiliary_tail(490, 245.5, 2) or evaluation.auxiliary_tail(100, 1, 1):
    raise ValueError('lost small-group spike or incorrect strict inequality')

# Phase separation is based on clipped observations, independent of the
# secondary timer's polling interval. No control may become a workload pause.
fixture = copy.deepcopy(trials[1])
fixture.update(requests=[], commits=[], checkpoints=[], events=[], system=[], held=dict(at=0, ms=4000),
               snapshot=dict(at=1001, ms=1200), control=dict(at=2202, ms=1100))
fixture['metrics'].update(windows={'mixed': dict(at=800, ms=200)}, gc=[], stalls=[])
def context(kind, at, ms, **properties):
    return evaluation.correlate(fixture, dict(kind=kind, at=at, ms=ms, **properties), 10)


crossing = context('heartbeat', 996, 1205)
extra = [context('snapshot', 1001, 1200), context('control', 2202, 1100), crossing]
if evaluation.workload_seconds(extra) or crossing['scope'] != 'boundary' or crossing['windows'] or (
        crossing['workloadParts'] != [dict(at=996, ms=4, phase='mixed')]):
    raise ValueError('maintenance attributed to mixed requests')
if context('gc', 820, 150, gcKind=2)['gcKind'] != 2:
    raise ValueError('missing V8 kind')
fixture['metrics']['windows'] = {'mixed': dict(at=1000, ms=2000)}
fixture.update(snapshot=dict(at=3001, ms=10), control=dict(at=4020, ms=50))
for start, ms, expected in [(1999, 1005, 1), (2400, 1200, 0), (400, 3200, 1)]:
    event = context('heartbeat', start, ms)
    if len(evaluation.workload_seconds([event])) != expected or evaluation.auxiliary_seconds([event]):
        raise ValueError('boundary duration counted twice or gaps combined')
gaps = evaluation.auxiliary_seconds([context('gc', 0, 4100, gcKind=1)])
if [(g['at'], g['end'], g['controls']) for g in gaps] != [(0, 1000, []), (3000, 4100, ['control', 'snapshot'])]:
    raise ValueError('incorrect attribution across separate pauses')
fixture['metrics']['windows']['solo'] = dict(at=300, ms=600)
gaps = evaluation.auxiliary_seconds([context('heartbeat', 0, 4000)])
if [(g['at'], g['end'], g['controls']) for g in gaps] != [(3000, 4000, ['snapshot'])]:
    raise ValueError('did not subtract both workload windows')
fixture['metrics']['windows'] = {'mixed': dict(at=0, ms=3400)}
first = context('write', 0, 1100, phase='mixed')
second = {**first, 'trial': '10000-2-1-builtin'}
if len(evaluation.workload_seconds([first, second])) != 2 or len(evaluation.workload_seconds(
        [first, context('heartbeat', 5, 1130), context('write', 2000, 1100, phase='mixed')])) != 2:
    raise ValueError('missed distinct workload pauses')
if summary['dispersion'] != 'not-tested' or any(t['rss']['peak'] < t['processPeakKiB'] * 1024 for t in summary['trials']):
    raise ValueError('false smoke stability or understated peak')
print('accepted intact smoke', summary['requests'], summary['writes'])
