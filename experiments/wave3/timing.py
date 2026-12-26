"""Additional checks for opt-in loopback timings. All intervals use one host's monotonic clock."""
from bisect import bisect_left
from collections import Counter, defaultdict
import math


def dispatch(counts):
    n = 2
    for phase, kinds in (('warmup', ('short', 'scan', 'write')), ('solo', ('write', 'short', 'scan'))):
        for _ in range(counts[phase]):
            for kind in kinds:
                yield phase, kind, n
            n += 1
    for batch in range(counts['mixed'] // 2):
        group = [('write', n), ('short', n+1), ('scan', n), ('write', n+1), ('scan', n+1), ('short', n)]
        shift = batch % 6
        for kind, index in group[shift:] + group[:shift]:
            yield 'mixed', kind, index
        n += 2
    for n in (2, 3):
        for kind in ('stale', 'cross-write', 'cross-delete', 'cross-read'):
            yield 'negative', kind, n


def check(value, detail):
    if not value:
        raise ValueError('timeline: ' + detail)


def index(items, expected):
    identifiers = [x['seq'] for x in items]
    check(all(type(n) is int for n in identifiers) and sorted(identifiers) == list(range(1, expected + 1)),
          'missing, repeated or invalid sequence')
    return {x['seq']: x for x in items}


def clock(values):
    return (all(type(v) in (int, float) and math.isfinite(v) and v > 0 for v in values)
            and all(x <= y for x, y in zip(values, values[1:])))


def validated(t, counts):
    expected = list(dispatch(counts))
    client = index(t['requests'], len(expected))
    server = index(t['incoming'], len(expected))
    check(clock([client[i]['at'] for i in sorted(client)]), 'client dispatch order')
    check(clock([r['receivedAt'] for r in t['incoming']]), 'listener order')
    samples = t['metrics']['samples']
    first, last = samples[0]['at'], samples[-1]['at']
    native = t['engine'] != 'legacy'
    trace = t['commits'] if native else t['events']
    check(all(a['at'] + a['ms'] <= b['at'] + 1e-6 for a, b in zip(trace, trace[1:])),
          'overlapping storage work')
    width = 1 if native else 20
    writes = {}
    for seq, expected_request in enumerate(expected, 1):
        r, s = client[seq], server[seq]
        kind, n = r['kind'], r['n']
        check((r['phase'], kind, n) == expected_request, 'wrong sequence assignment')
        check(set(s) == {'seq', 'method', 'target', 'receivedAt', 'replyAt', 'finishedAt', 'status'},
              'unexpected listener fields')
        if kind in ('short', 'cross-read'):
            method, target = 'GET', 'alpha' if n % 2 == 0 else 'beta'
        elif kind == 'scan':
            method, target = 'GET', 'search'
        else:
            method, target = ('DELETE' if kind == 'cross-delete' else 'PATCH'), n
        check((s['method'], s['target'], s['status']) == (method, target, r['status']) and
              type(s['target']) is type(target) and type(s['status']) is int, 'wrong target, method or response')
        check(clock([r['at'], r['sendAt'], s['receivedAt'], s['replyAt'], r['headersAt'], r['at'] + r['ms']]),
              'invalid request boundaries')
        # The finish event can occur after the other process has received the headers.
        check(clock([s['replyAt'], s['finishedAt'], last]), 'invalid finish')
        check(first <= r['at'] and r['at'] + r['ms'] <= last, 'outside measurement')
        if r['phase'] == 'mixed':
            batch = (n - 2 - counts['warmup'] - counts['solo']) // 2
            check(t['batches'][batch]['launched'] <= r['headersAt'], 'headers before dispatch barrier')
        if kind == 'write' or (kind == 'cross-delete' and native):
            writes[seq] = width
    check(all(type(e['seq']) is int for e in trace) and Counter(e['seq'] for e in trace) == writes,
          'write attribution')
    for i in range(0, len(trace), width):
        batch = trace[i:i+width]
        seq = batch[0]['seq']
        s = server[seq]
        check(all(e['seq'] == seq for e in batch), 'split write')
        check(s['receivedAt'] <= batch[0]['at'] and batch[-1]['at'] + batch[-1]['ms'] <= s['replyAt'],
              'write outside its server interval')
    return client, server, trace


def exposure(trace, starts, start, end, exclude):
    # Filesystem operations (or native COMMIT calls) are sequential. Count only
    # observed call time, not gaps between them or the whole HTTP writer.
    i = max(0, bisect_left(starts, start) - 1)
    total = 0
    for j in range(i, bisect_left(starts, end)):
        e = trace[j]
        if e['seq'] != exclude:
            total += max(0, min(end, e['at'] + e['ms']) - max(start, e['at']))
    return total


def summarize(t, counts, distribution):
    client, server, trace = validated(t, counts)
    starts = [e['at'] for e in trace]
    written = Counter()
    for event in trace:
        written[event['seq']] += event['ms']
    groups = defaultdict(list)
    for seq, r in client.items():
        if r['phase'] not in ('solo', 'mixed'):
            continue
        s = server[seq]
        sent, received, reply = r['sendAt'], s['receivedAt'], s['replyAt']
        headers, end = r['headersAt'], r['at'] + r['ms']
        row = dict(ms=r['ms'], dispatch=sent-r['at'], toListener=received-sent,
                   handler=reply-received, toHeaders=headers-reply, parse=end-headers,
                   finishAfterReply=s['finishedAt']-reply, ownWrite=written[seq],
                   otherBefore=exposure(trace, starts, sent, received, seq),
                   otherDuring=exposure(trace, starts, received, reply, seq),
                   otherAfter=exposure(trace, starts, reply, end, seq))
        groups[r['phase'] + '-' + r['kind']].append((seq, row))
    result = {}
    for name, values in groups.items():
        values.sort(key=lambda x: (x[1]['ms'], x[0]))
        # Individual quantiles are not additive. Keep the actual P95 request
        # and the longest requests alongside the independent distributions.
        rank = math.ceil(len(values) * 0.95) - 1
        seq, p95 = values[rank]
        result[name] = dict(
            metrics={k: distribution([v[k] for _, v in values]) for k in p95},
            overlapping={k: sum(v[k] > 0 for _, v in values) for k in ('otherBefore', 'otherDuring', 'otherAfter')},
            p95=dict(seq=seq, **p95),
            slowest=[dict(seq=key, **v) for key, v in reversed(values[-5:])])
    return result
