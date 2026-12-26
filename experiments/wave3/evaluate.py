"""Validate a complete load.mjs stdout stream. A complete report is not an engine approval."""
import hashlib
import json
import math
import re
import statistics
import sys
from collections import Counter
from datetime import datetime

ENGINES = ['legacy', 'builtin', 'better']
KINDS = ('write', 'short', 'scan')
PHASES = ('solo', 'mixed')
ABSENT_PARENT = [['daily_report_media_assets', 4141, 'daily_report_media_batches', 0]]
CHECKPOINTS = ['warm', 'hold', 'pinned', 'release']
SQLITE = {'legacy': '3.49.1', 'builtin': '3.51.3', 'better': '3.54.1'}
CLOCK_MARGIN = 2  # ms, cross-process bounds only


def check(condition, detail):
    if not condition:
        raise ValueError(detail)


def unique(pairs):
    result = dict(pairs)
    check(len(pairs) == len(result), 'duplicate property')
    return result


def number(token):
    value = float(token)
    check(math.isfinite(value), 'non-finite measurement')
    return value


def natural(value):
    return type(value) is int and value >= 0


def duration(value):
    return type(value) in (int, float) and value >= 0


def digest(value):
    return isinstance(value, str) and re.fullmatch('[0-9a-f]{64}', value)


def confirm_times(events):
    check(all(duration(r['at']) and r['at'] > 0 and duration(r['ms']) for r in events), 'invalid timestamp')


def distribution(series, pool=False):
    values = sorted(series)
    check(values and all(math.isfinite(v) and v >= 0 for v in values), 'empty or invalid sample')
    result = {f'p{p}': values[math.ceil(len(values) * p / 100) - 1] for p in ([50, 95, 99] if pool else [50, 95])}
    return dict(result, n=len(values), max=values[-1])


def confirm_requests(t, counts):
    expected = Counter()
    index = 2
    owner = lambda n: 'beta' if n % 2 else 'alpha'
    for phase in ['warmup', *PHASES]:
        for n in range(index, index + counts[phase]):
            for kind in KINDS:
                expected[phase, kind, n, owner(n), 200] += 1
        index += counts[phase]
    for n in (2, 3):
        for kind, status in [('stale', 409), ('cross-read', 403), ('cross-delete', 404), ('cross-write', 404)]:
            expected['negative', kind, n, owner(n if kind == 'stale' else n + 1), status] += 1
    actual = Counter((r['phase'], r['kind'], r['n'], r['id'], r['status']) for r in t['requests'])
    check(expected == actual, 'missing/duplicate, foreign owner, or wrong HTTP status')
    confirm_times(t['requests'] + [t['held']])
    check(all(natural(r['n']) and natural(r['status']) and 0 < r['ms'] < 120000 for r in t['requests']),
          'invalid request')
    edits = sorted(t['edits'], key=lambda e: e['id'])
    check(len(edits) == index - 2, 'edit count')
    for n, row in enumerate(edits, 2):
        check(row['id'] == f'probe-{n:06d}' and row['user'] == owner(n)
              and row['original'] == '合成记事' * 10 + f'{owner(n)} {n}'
              and row['content'] == f'updated {owner(n)} 🌱 {n}'
              and re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z', row['updated'], re.ASCII), 'unexpected edit')
        datetime.strptime(row['updated'], '%Y-%m-%dT%H:%M:%S.%fZ')
    begin, end = t['held']['at'], t['held']['at'] + t['held']['ms']
    for r in t['requests']:
        if r['phase'] == 'mixed':
            check(begin - CLOCK_MARGIN <= r['at'] < r['at'] + r['ms'] <= end + CLOCK_MARGIN, 'missing pinned reader')
        elif r['phase'] == 'negative':
            check(r['at'] >= end - CLOCK_MARGIN, 'negative during benchmark')
        else:
            check(r['at'] + r['ms'] <= begin + CLOCK_MARGIN, 'unexpected contention')
    serial = [r for r in t['requests'] if r['phase'] in ('warmup', 'solo')]
    order = []
    for n in range(2, 2 + counts['warmup'] + counts['solo']):
        kinds = ('short', 'scan', 'write') if n < 2 + counts['warmup'] else KINDS
        order.extend((n, k) for k in kinds)
    check([(r['n'], r['kind']) for r in serial] == order
          and all(a['at'] + a['ms'] <= b['at'] for a, b in zip(serial, serial[1:])), 'serial request order')
    mixed = [r for r in t['requests'] if r['phase'] == 'mixed']
    batches = t['batches']
    confirm_times(batches)
    check(len(batches) * 6 == len(mixed), 'missing dispatch group')
    previous = begin - CLOCK_MARGIN
    for i in range(0, len(mixed), 6):
        group = mixed[i:i+6]
        batch = batches[i // 6]
        first = 2 + counts['warmup'] + counts['solo'] + i // 3
        # Client-side dispatch barrier, not six simultaneous database users.
        check({r['n'] for r in group} == {first, first+1} and (batch['first'], batch['last']) == (first, first+1)
              and previous <= batch['at'] and duration(batch['launched'])
              and all(batch['at'] <= r['at'] <= batch['launched'] <= r['at'] + r['ms'] <= batch['at'] + batch['ms']
                      for r in group), 'incomplete or serialized client dispatch')
        previous = batch['at'] + batch['ms']
    check(previous <= end + CLOCK_MARGIN, 'batch after pinned reader')
    negative = [r for r in t['requests'] if r['phase'] == 'negative']
    check([(r['n'], r['kind']) for r in negative] ==
          [(n, k) for n in (2, 3) for k in ('stale', 'cross-write', 'cross-delete', 'cross-read')]
          and all(a['at'] + a['ms'] <= b['at'] for a, b in zip(negative, negative[1:])), 'negative request order')


def confirm_storage(t):
    n = len(t['edits'])
    checkpoints = t['checkpoints']
    check(t['leased'] is True and duration(t['coldMs']) and t['coldMs'] > 0
          and t['sqlite'] == SQLITE[t['engine']], 'server startup')
    confirm_times(checkpoints + t['events'] + t['commits'])
    check([c['phase'] for c in checkpoints] == CHECKPOINTS and
          all(natural(c['before']) and natural(c['after']) for c in checkpoints), 'checkpoint phases')
    warm, hold, pinned, release = checkpoints
    begin, end = t['held']['at'], t['held']['at'] + t['held']['ms']
    check(warm['at'] <= hold['at'] <= begin <= pinned['at'] <= end <= release['at'], 'checkpoint order')
    check(all(r['at'] + r['ms'] <= warm['at'] + CLOCK_MARGIN for r in t['requests'] if r['phase'] == 'warmup')
          and all(r['at'] + CLOCK_MARGIN >= release['at'] + release['ms'] for r in t['requests'] if r['phase'] == 'negative'),
          'request overlaps checkpoint')
    if t['engine'] == 'legacy':
        def publish(item):
            return [('writeFileSync', item), ('fsyncSync', item), ('renameSync', item), ('fsyncSync', 'directory')]
        pattern = publish('decision') + publish('witness')
        pattern += publish('chat') + publish('decision')
        pattern += [('unlinkSync', 'witness'), ('fsyncSync', 'directory'), ('unlinkSync', 'decision'), ('fsyncSync', 'directory')]
        check([(e['key'], e['name']) for e in t['events']] == pattern * n, 'incomplete sql.js durability trace')
        check(all(e['ms'] > 0 for e in t['events'] if e['key'] == 'fsyncSync'), 'missing fsync timing')
        check(all((natural(e['bytes']) and e['bytes'] > 0 and (e['name'] != 'witness' or e['bytes'] == 64))
                  if e['key'] == 'writeFileSync' else 'bytes' not in e for e in t['events']), 'invalid file operation')
        check(t['commits'] == [] and 'snapshot' not in t and 'control' not in t and 'storage' not in t
              and all(c['mode'] == 'not-applicable' and not c['before'] and not c['after'] for c in checkpoints),
              'unexpected WAL')
        return
    expected = dict(engine=t['engine'], sqlite=t['sqlite'], journal_mode='wal', synchronous=2, foreign_keys=1,
                    secure_delete=1, busy_timeout=50, wal_autocheckpoint=1000, busy=0, legacyPragmas=1)
    check(all(type(t['storage'][k]) is type(v) and t['storage'][k] == v for k, v in expected.items()),
          'PRAGMA, busy or runtime mismatch')
    check(t['events'] == [] and len(t['commits']) == n + 2 and all(natural(c['wal']) for c in t['commits'])
          and all(c['wal'] > 0 for c in t['commits'][:n])
          and all(not c['wal'] for c in t['commits'][n:]), 'commit count or WAL mismatch')
    seen = 0
    for i, phase in enumerate(['warmup', *PHASES]):
        seen += sum(r['kind'] == 'write' and r['phase'] == phase for r in t['requests'])
        check(checkpoints[i]['before'] == t['commits'][seen-1]['wal'], 'WAL size changed before checkpoint')
    check(pinned['before'] == pinned['after'] == release['before'], 'pinned WAL size changed')
    for c in checkpoints:
        check(all(natural(c['receipt'][key]) for key in ['busy', 'log', 'checkpointed']) and not c['receipt']['busy'],
              'unexpected checkpoint contention')
        if c['phase'] == 'pinned':
            check(c['mode'] == 'PASSIVE' and c['receipt']['log'] > c['receipt']['checkpointed'], 'unproven WAL pin')
        else:
            check(c['mode'] == 'TRUNCATE' and not c['after'] and c['receipt']['log'] == c['receipt']['checkpointed'] == 0,
                  'WAL not reclaimed')
    snap, control = t['snapshot'], t['control']
    confirm_times([snap, control])
    check(pinned['at'] + pinned['ms'] <= snap['at'] <= snap['at'] + snap['ms'] <= control['at']
          and control['at'] + control['ms'] <= end and duration(control['copyMs']) and control['copyMs'] <= control['ms']
          and duration(snap['databaseMs']) and snap['databaseMs'] <= snap['ms']
          and snap['mainOnlyStale'] is True and natural(snap['wal']) and snap['wal'] == checkpoints[2]['after'] > 0,
          'missing online WAL snapshot')


def confirm_windows(t, smoke):
    windows = t['metrics']['windows']
    check(set(windows) == set(PHASES), 'wrong benchmark windows')
    confirm_times(list(windows.values()))
    checkpoints = t['checkpoints']
    for i, phase in enumerate(PHASES):
        w = windows[phase]
        begin, end = w['at'], w['at'] + w['ms']
        check(natural(w['count']) and (smoke or w['count'] > 0), 'missing event-loop samples')
        if w['count']:
            check(all(duration(w[k]) for k in ['p95', 'p99', 'max'])
                  and 0 < w['p95'] <= w['p99'] <= w['max'] <= w['ms'] * 1.01 + 2, 'invalid loop percentiles')
        else:
            check(set(w) == {'at', 'ms', 'count'}, 'invented percentiles')
        check(checkpoints[i]['at'] + checkpoints[i]['ms'] <= begin < end <= checkpoints[i+1]['at'],
              'loop window includes a checkpoint or snapshot')
        # The request timestamps come from the child process on the same host.
        check(all(begin - CLOCK_MARGIN <= r['at'] and r['at'] + r['ms'] <= end + CLOCK_MARGIN
                  for r in t['requests'] if r['phase'] == phase), 'loop window did not cover traffic')
    writes = [r for r in t['requests'] if r['kind'] == 'write']
    foreign = [r for r in t['requests'] if r['kind'] == 'cross-delete']
    trace = t['events'] or t['commits']
    check(all(a['at'] < b['at'] and a['at'] + a['ms'] <= b['at'] + 0.01
              for a, b in zip(trace, trace[1:])), 'overlapping durability events')
    width = len(trace) // len(writes) if t['events'] else 1
    left = writes if t['events'] else writes + foreign
    # Matching earliest finishing requests first permits either owner to commit first.
    for i in range(0, len(trace), width):
        first, last = trace[i], trace[i+width-1]
        matches = [r for r in left if r['at'] - CLOCK_MARGIN <= first['at']
                   and r['at'] + r['ms'] + CLOCK_MARGIN >= last['at'] + last['ms']]
        check(matches, 'write trace outside HTTP requests')
        left.remove(min(matches, key=lambda r: r['at'] + r['ms']))
    check(not left, 'missing write trace')


def confirm_audit(row, size, edited, boot):
    tables = row['tables']
    check(row['retained'] == {} and len(row['excluded']) == 2 and all(
        isinstance(group, list) and len(set(group)) == len(group) and all(
            name == 'application.log' or re.fullmatch(r'operations/data-writer/[1-9][0-9]*\.(owner|released)', name)
            for name in group) for group in row['excluded']), 'unapproved audit exclusions')
    check(len(tables) == 88 and tables['note_items'][0] == size and row['risks'] == {}, 'table count or unsafe input')
    check(digest(row['schema']) and all(natural(n) and digest(h) for n, h in tables.values()), 'invalid table hash')
    check(natural(row['rows']) and natural(row['nonempty']) and natural(row['edited']), 'invalid counts')
    check(sum(t[0] for t in tables.values()) == row['rows'] and row['nonempty'] == sum(n > 0 for n, _ in tables.values()),
          'inconsistent row count')
    check(row['violations'] == ABSENT_PARENT and row['edited'] == edited and row['boot'] is boot, 'wrong compare mode')
    check(all(v is None if k.endswith('/') else isinstance(v, list) and len(v) == 2 and natural(v[0]) and digest(v[1])
              for k, v in row['files'].items()), 'invalid file manifest')
    check(all(any(k.startswith(folder + '/') and v for k, v in row['files'].items()) for folder in
              ['attachments', 'daily-report-media', '.orbit-secrets', 'caldav-bridge']), 'missing files')


def read(stream, smoke, timeline=False):
    def take(kind, label=None):
        obj = json.loads(next(stream), object_pairs_hook=unique, parse_constant=number, parse_float=number)
        check('timing' not in obj, 'reserved timing output')
        check(obj['type'] == kind and obj.get('label') == label, 'missing or out-of-order ' + str(label))
        return obj
    plan = take('plan')
    if timeline:
        import importlib.util
        from pathlib import Path
        check(type(plan.get('timeline')) is int and plan['timeline'] == 1, 'missing timeline plan')
        spec = importlib.util.spec_from_file_location('timing', Path(__file__).with_name('timing.py'))
        timing = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(timing)
    else:
        check('timeline' not in plan, 'timeline requires --timeline')
    counts = dict(warmup=2, solo=4, mixed=4) if smoke else dict(warmup=8, solo=80, mixed=80)
    sizes, rounds = ([1000], 1) if smoke else ([1000, 10000, 100000], 3)
    check(plan['smoke'] is smoke and plan['counts'] == counts and plan['engines'] == ENGINES and
          plan['sizes'] == sizes and plan['rounds'] == rounds and plan['concurrency'] == dict(solo=1, mixed=6), 'invalid plan')
    check(all(natural(x) for x in [*plan['counts'].values(), *plan['sizes'], plan['rounds'], *plan['concurrency'].values()]),
          'invalid plan types')
    check((plan['platform'], plan['arch']) in [('linux', 'x64'), ('darwin', 'arm64')], 'wrong environment')
    check(plan['node'] == 'v22.23.2' and plan['version'] == '13.2.0' and plan['sqljs'] == '1.14.1'
          and plan['clock'] == 'hrtime-ms',
          'unknown driver versions')
    trials = []
    for size in sizes:
        base = take('base')
        check(natural(base['size']) and base['size'] == size and len(base['hashes']) == len(set(base['hashes'])) == 4
              and all(digest(h) for h in base['hashes']) and natural(base['inputBytes']) and base['inputBytes'] > 0,
              'invalid baseline')
        pristine = None
        for i in range(rounds):
            for position in range(3):
                engine = ENGINES[(i + position) % 3]
                label = f'{size}-{i+1}-{position+1}-{engine}'
                start = take('start', label)
                forward = take('audit', label + '-forward')
                confirm_audit(forward, size, 0, False)
                identity = (forward['tables'], forward['schema'], forward['files'])
                pristine = pristine or identity
                check(identity == pristine, 'baseline drift between trials')
                t = take('trial', label)
                check(all(natural(t[k]) for k in ['size', 'round', 'position']) and
                      (t['size'], t['engine'], t['round'], t['position']) == (size, engine, i+1, position+1), 'order mismatch')
                confirm_requests(t, counts)
                confirm_storage(t)
                confirm_windows(t, smoke)
                changes = len(t['edits'])
                modified = take('audit', label + '-deltas')
                confirm_audit(modified, size, changes, True)
                check(modified['tables']['note_items'] != forward['tables']['note_items'], 'no actual modifications')
                check(all(modified['tables'][k] == v for k, v in forward['tables'].items()
                          if k not in ('schema_meta', 'note_items')), 'unrelated table modified')
                stages = [modified]
                if engine != 'legacy':
                    snapshot, reverse = take('audit', label + '-snapshot'), take('audit', label + '-reverse')
                    for step in [snapshot, reverse]:
                        confirm_audit(step, size, 0, False)
                    check(snapshot['tables'] == reverse['tables'], 'reverse drift')
                    stages += [snapshot, reverse]
                reboot = take('audit', label + '-reboot')
                confirm_audit(reboot, size, changes, True)
                check(reboot['tables'] == modified['tables'], 'post-boot drift')
                for stage in [*stages, reboot]:
                    check(stage['schema'] == forward['schema'] and stage['files'] == forward['files']
                          and stage['rows'] == forward['rows'] and stage['sqlite'] == forward['sqlite']
                          and stage['tables']['schema_meta'][0] == forward['tables']['schema_meta'][0],
                          'schema, asset or count drift')
                    check(all(stage['tables'][k] == v for k, v in modified['tables'].items() if k != 'schema_meta'),
                          'unexplained stage difference')
                recovery = take('recovered', label)
                check(all(duration(recovery[k]) and recovery[k] > 0
                          for k in ['forwardMs', 'oldReadyMs', 'rebootVerifiedMs', 'totalMs'])
                      and duration(recovery['reverseMs']) and all(natural(recovery[k]) and recovery[k] > 0
                          for k in ['beforeBytes', 'afterBytes', 'finalBytes', 'inputBytes', 'verified', 'size'])
                      and natural(recovery['snapshotBytes']) and (recovery['snapshotBytes'] > 0) == (engine != 'legacy'),
                      'invalid recovery measurements')
                check(recovery['hashes'] == base['hashes'] and recovery['inputBytes'] == base['inputBytes']
                      and recovery['writable'] is True and recovery['verified'] == changes and recovery['size'] == size
                      and recovery['engine'] == engine
                      and (recovery['reverseMs'] > 0) == (engine != 'legacy'), 'missing recovery evidence')
                check(all(start['at'] <= r['at'] and r['at'] + r['ms'] <= start['at'] + recovery['totalMs']
                          for r in t['requests']), 'clock drift')
                samples, metrics = t['metrics']['samples'], t['metrics']
                confirm_times(metrics['gc'] + metrics['stalls'])
                check(all(natural(e.get('gcKind')) for e in metrics['gc']), 'unclassified GC')
                check(all(start['at'] <= e['at'] and e['at'] + e['ms'] <= start['at'] + recovery['totalMs']
                          for e in metrics['gc'] + metrics['stalls']), 'observer outside trial')
                loop = metrics['loop']
                check(all(x['at'] <= y['at'] for x, y in zip(samples, samples[1:]))
                      and start['at'] <= samples[0]['at'] < samples[-1]['at'] <= start['at'] + recovery['totalMs']
                      and all(samples[0]['at'] <= c['at'] and c['at'] + c['ms'] <= samples[-1]['at']
                              for c in t['checkpoints']), 'resource observations out of range')
                check(loop['max'] < 500 or any(s['ms'] > 100 for s in metrics['stalls']), 'missing heartbeat stalls')
                check(natural(loop['count']) and loop['count'] > 0 and all(duration(loop[k]) for k in ['p95', 'p99', 'max'])
                      and 0 < loop['p95'] <= loop['p99'] <= loop['max']
                      and natural(metrics['maxRssKiB']) and metrics['maxRssKiB'] > 0
                      and all(natural(metrics['cpu'][k]) for k in ['user', 'system'])
                      and all(duration(s['at']) and all(natural(s[k]) for k in
                          ['rss', 'heapTotal', 'heapUsed', 'external', 'arrayBuffers']) and s['rss'] > 0 for s in samples) and
                      [s['phase'] for s in samples if s['phase'] != 'interval'] == ['start', 'warm', 'hold', 'release', 'finished'],
                      'missing resource samples')
                if plan['platform'] == 'linux':
                    system = t['system']
                    check(len(system) >= 2 and all(len(x['cpuTicks']) == 8 and len(x['psiUs']) == 2 and duration(x['at'])
                          and all(natural(y) for y in [*x['cpuTicks'], *x['psiUs'], x['rssKiB'], x['writeBytes']])
                          and x['rssKiB'] > 0 for x in system), 'missing Linux I/O samples')
                    check(all(x['at'] <= y['at'] and x['writeBytes'] <= y['writeBytes']
                              for x, y in zip(system, system[1:])) and
                          all(system[0]['at'] <= r['at'] and r['at'] + r['ms'] <= system[-1]['at'] for r in t['requests']),
                          'Linux I/O samples do not span HTTP workload')
                else:
                    check(t['system'] == [], 'unexpected Linux I/O samples')
                if timeline:
                    t['timing'] = timing.summarize(t, counts, distribution)
                else:
                    check('incoming' not in t and all(not {'seq', 'sendAt', 'headersAt'}.intersection(row)
                          for rows in ('requests', 'commits', 'events') for row in t[rows]), 'undeclared timeline')
                t['recovery'] = recovery
                trials.append(t)
    check(next(stream, None) is None, 'unexpected trailing data')
    return plan, trials


def overlap(items, start, end):
    return [x for x in items if x['at'] < end and x['at'] + x['ms'] > start]


def workload_parts(windows, start, end):
    # An observer interval may straddle a checkpoint. Never charge the whole
    # heartbeat to the last request phase, or trim away the raw heartbeat.
    parts = []
    for phase, w in windows.items():
        a, b = max(w['at'], start), min(w['at'] + w['ms'], end)
        if b > a:
            parts.append(dict(phase=phase, at=a, ms=b-a))
    return parts


def correlate(t, event, median):
    start, end = event['at'], event['at'] + event['ms']
    metrics = t['metrics']
    commits = overlap(t['commits'], start, end)
    fsyncs = overlap([e for e in t['events'] if e['key'] == 'fsyncSync'], start, end)
    sweep = overlap(metrics['gc'], start, end)
    stalls = overlap(metrics['stalls'], start, end)
    parts = workload_parts(metrics['windows'], start, end)
    windows = [p['phase'] for p in parts]
    controls = [key for key in ['snapshot', 'control'] if key in t and overlap([t[key]], start, end)]
    in_flight = overlap(t['requests'], start, end)
    if event['kind'] in ('snapshot', 'control', 'checkpoints'):
        scope = event['kind']
        parts = []
    elif 'phase' in event:
        scope = 'workload' if event['phase'] in PHASES else event['phase']
    elif parts:
        scope = 'workload' if len(parts) == 1 and parts[0]['ms'] >= event['ms'] - 0.001 else 'boundary'
    else:
        scope = 'outside'
    context = dict(trial=t['label'], **event, median=median, held=bool(overlap([t['held']], start, end)),
                   manualCheckpoints=overlap(t['checkpoints'], start, end), automaticCheckpoint='unobserved',
                   scope=scope, windows=windows if scope == 'workload' else [], workloadParts=parts,
                   controls=controls, requests=len(in_flight),
                   gcMs=sum(x['ms'] for x in sweep), longestLoopMs=max((x['ms'] for x in stalls), default=0),
                   observedBeginBusy=t.get('storage', {}).get('busy'), commitMs=sum(x['ms'] for x in commits),
                   fsyncMs=sum(x['ms'] for x in fsyncs), maxWal=max((x['wal'] for x in commits), default=0))
    if scope == 'boundary':
        context['controlParts'] = workload_parts({k: t[k] for k in controls}, start, end)
    trace = t['system']
    if trace:
        a = max((i for i, v in enumerate(trace) if v['at'] <= start), default=0)
        b = next((i for i, v in enumerate(trace) if v['at'] >= end), len(trace) - 1)
        first, last = trace[a], trace[b]
        ticks = [y - x for x, y in zip(first['cpuTicks'], last['cpuTicks'])]
        context['io'] = dict(first=a, last=b, covered=first['at'] <= start and end <= last['at'],
                             elapsed=last['at'] - first['at'], iowaitTicks=ticks[4], totalTicks=sum(ticks),
                             writeBytes=last['writeBytes'] - first['writeBytes'],
                             pressureUs=[y - x for x, y in zip(first['psiUs'], last['psiUs'])])
    return context


def second_windows(events):
    # Six clients, COMMIT, GC and a heartbeat may report the same interruption.
    # Identify distinct non-overlapping periods, including repeats in one trial.
    periods = []
    for item in sorted((x for x in events if x['ms'] >= 1000), key=lambda x: (x['trial'], x['at'])):
        end = item['at'] + item['ms']
        if not periods or periods[-1]['trial'] != item['trial'] or periods[-1]['end'] <= item['at']:
            periods.append(dict(trial=item['trial'], at=item['at'], end=end, kinds=[], windows=[], controls=[]))
        period = periods[-1]
        period['end'] = max(period['end'], end)
        for field, items in [('kinds', [item['kind']]), ('windows', item['windows']), ('controls', item['controls'])]:
            period[field] = sorted(set(period[field]) | set(items))
    return periods


def workload_seconds(events):
    observations = []
    for event in events:
        if event['scope'] == 'workload':
            observations.append(event)
        elif event['scope'] == 'boundary':
            for part in event['workloadParts']:
                observations.append({**event, **part, 'windows': [part['phase']], 'controls': []})
    return second_windows(observations)


def auxiliary_seconds(events):
    observations = []
    for event in events:
        if event['scope'] == 'workload':
            continue
        if event['scope'] != 'boundary':
            observations.append(event)
            continue
        # Keep distinct gaps separate. Neither a mixed interval nor the sum of
        # two shorter residuals can establish a one-second maintenance pause.
        cursor = event['at']
        end = cursor + event['ms']
        parts = sorted(event['workloadParts'], key=lambda p: p['at'])
        for part in [*parts, dict(at=end, ms=0)]:
            stop = part['at']
            if stop > cursor:
                controls = [c['phase'] for c in overlap(event['controlParts'], cursor, stop)]
                observations.append({**event, 'at': cursor, 'ms': stop-cursor, 'controls': controls})
            cursor = max(cursor, stop + part['ms'])
    return second_windows(observations)


def auxiliary_tail(ms, median, n):
    # Small auxiliary groups cannot supply a robust median. Retain every
    # observation above 100 ms in those groups, in addition to the fixed gate.
    return ms >= 500 or ms > 100 and (n <= 2 or ms >= 10 * median)


def summarize(plan, trials):
    rows, aggregate, tails, unstable, repeated, warnings = [], [], [], [], [], []
    for t in trials:
        metrics = t['metrics']
        samples = metrics['samples']
        # Histogram bins and the independent heartbeat timer have different
        # boundaries. Flag large disagreements without asserting equivalence.
        maximum = metrics['loop']['max']
        heartbeat = max((e['ms'] for e in metrics['stalls']), default=0)
        if maximum >= 500 and heartbeat < maximum / 2:
            warnings.append(dict(trial=t['label'], fullLoopMax=maximum, longestHeartbeat=heartbeat))
        rss = {s['phase']: s['rss'] for s in samples if s['phase'] != 'interval'}
        rss['sampledPeak'] = max([s['rss'] for s in samples] + [s['rssKiB'] * 1024 for s in t['system']])
        rss['peak'] = max(rss['sampledPeak'], metrics['maxRssKiB'] * 1024)
        observed = t['commits'] or t['events']
        measured = {}
        for phase in PHASES:
            for kind in KINDS:
                records = [r for r in t['requests'] if r['phase'] == phase and r['kind'] == kind]
                measured[phase + '-' + kind] = distribution([r['ms'] for r in records])
        rows.append(dict(**t['recovery'], **({'timing': t['timing']} if 'timing' in t else {}), sqlite=t['sqlite'], coldMs=t['coldMs'], latency=measured, rss=rss,
                         processPeakKiB=metrics['maxRssKiB'], fullLoop=metrics['loop'], windows=metrics['windows'],
                         cpu=metrics['cpu'], heldMs=t['held']['ms'], snapshot=t.get('snapshot'),
                         control=t.get('control'), checkpoints=t['checkpoints'],
                         observedBeginBusy=t.get('storage', {}).get('busy'), maxWal=max(x.get('wal', 0) for x in observed),
                         fileWriteBytes=sum(x.get('bytes', 0) for x in t['events']),
                         commitTiming=distribution([x['ms'] for x in t['commits'][:-2]]) if t['commits'] else None))
    for size in plan['sizes']:
        for engine in ENGINES:
            group = [t for t in trials if t['size'] == size and t['engine'] == engine]
            series = [r for r in rows if r['size'] == size and r['engine'] == engine]
            pool, middle = {}, {}
            for phase in PHASES:
                for kind in KINDS:
                    key = phase + '-' + kind
                    records = [(t, r) for t in group for r in t['requests'] if r['phase'] == phase and r['kind'] == kind]
                    pool[key] = distribution([r['ms'] for _, r in records], pool=True)
                    middle[key] = {}
                    for p in ('p50', 'p95'):
                        values = [r['latency'][key][p] for r in series]
                        middle[key][p] = statistics.median(values)
                        if max(values) > 2 * min(values):
                            unstable.append(dict(size=size, engine=engine, sample=key, metric=p, values=values))
                    median = pool[key]['p50']
                    for trial, event in records:
                        if event['ms'] >= 500 or event['ms'] > 100 and event['ms'] >= 10 * median:
                            tails.append(correlate(trial, event, median))
            def mid(*fields):
                def metric(item):
                    for field in fields:
                        item = item[field]
                    return item
                return statistics.median(map(metric, series))
            percentiles = ['p95', 'p99', 'max']
            loops = {p: {k: mid('windows', p, k) for k in percentiles}
                     if all(r['windows'][p]['count'] for r in series) else None for p in PHASES}
            aggregate.append(dict(size=size, engine=engine, pooled=pool, median=middle,
                                  rss={k: mid('rss', k) for k in series[0]['rss']},
                                  fullLoop={k: mid('fullLoop', k) for k in percentiles}, loops=loops,
                                  maxWal=max(r['maxWal'] for r in series),
                                  **{k: mid(k) for k in ('coldMs', 'forwardMs', 'reverseMs', 'oldReadyMs',
                                                       'rebootVerifiedMs', 'inputBytes', 'afterBytes', 'snapshotBytes')}))
    # A warm-up or negative-control stall is evidence, even though it is not a steady-state percentile.
    for t in trials:
        for phase in ['warmup', 'negative']:
            records = [r for r in t['requests'] if r['phase'] == phase]
            for event in records:
                group = [r['ms'] for r in records if r['kind'] == event['kind']]
                median = distribution(group)['p50']
                if auxiliary_tail(event['ms'], median, len(group)):
                    tails.append(correlate(t, event, median))
        event_groups = {k: t[k] for k in ['commits', 'checkpoints']}
        event_groups.update({k: [t[k]] for k in ['snapshot', 'control'] if k in t})
        event_groups.update({'heartbeat': t['metrics']['stalls'], 'gc': t['metrics']['gc'],
                             'fsync': [e for e in t['events'] if e['key'] == 'fsyncSync']})
        for key, events in event_groups.items():
            if events:
                median = 10 if key == 'heartbeat' else distribution([x['ms'] for x in events])['p50']
                for event in events:
                    if auxiliary_tail(event['ms'], median, len(events)):
                        tails.append(correlate(t, dict(event, kind=key), median))
    screens = []
    for engine in ENGINES[1:]:
        seconds = workload_seconds([x for x in tails if x['trial'].endswith('-' + engine)])
        if len(seconds) > 1:
            repeated.append(dict(engine=engine, periods=seconds))
    for size in plan['sizes']:
        reference = next(r for r in aggregate if r['engine'] == 'legacy' and r['size'] == size)
        for engine in ENGINES[1:]:
            item = next(r for r in aggregate if r['engine'] == engine and r['size'] == size)
            related = [x for x in tails if x['trial'].startswith(str(size) + '-') and x['trial'].endswith(engine)]
            seconds = workload_seconds(related)
            other = auxiliary_seconds(related)
            ratios = {key: {p: values[p] / reference['median'][key][p] for p in values}
                      for key, values in item['median'].items()}
            lag = item['loops']['mixed']
            baseline = reference['loops']['mixed']
            screens.append(dict(engine=engine, size=size, latencyRatios=ratios, coldRatio=item['coldMs'] / reference['coldMs'],
                                pooledP99Ratios={k: v['p99'] / reference['pooled'][k]['p99'] for k, v in item['pooled'].items()},
                                rssRatio=item['rss']['release'] / reference['rss']['release'],
                                mixedLoopP95Ratio=lag['p95'] / baseline['p95'] if lag and baseline else None,
                                workloadSeconds=seconds, auxiliarySeconds=other, outliers=len(related)))
    return dict(plan=plan, trials=rows, summary=aggregate, outliers=tails, unstable=unstable, screening=screens,
                repeatedSeconds=repeated, observerWarnings=warnings, evidence='smoke-only' if plan['smoke'] else
                'timeline-only' if 'timeline' in plan else 'linux-complete' if plan['platform'] == 'linux' else 'non-linux-only',
                requests=sum(len(t['requests']) for t in trials), writes=sum(len(t['edits']) for t in trials),
                decision='review-required', dispersion='not-tested' if plan['smoke'] else
                'inconclusive' if unstable else 'within-2x')


if __name__ == '__main__':
    check(sys.argv[1:] in ([], ['--smoke'], ['--timeline'], ['--smoke', '--timeline']),
          'usage: python3 -I -B evaluate.py [--smoke] [--timeline] < raw.jsonl')
    raw = sys.stdin.buffer.read()
    result = summarize(*read(iter(raw.splitlines()), '--smoke' in sys.argv, '--timeline' in sys.argv))
    result['source'] = hashlib.sha256(raw).hexdigest()
    json.dump(result, sys.stdout, allow_nan=False, separators=(',', ':'))
    print()
