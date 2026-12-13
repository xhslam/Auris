import collections, json, math, pathlib, statistics, sys
def median(values):
    return round(statistics.median(values), 2) if values else None
def p95(values):
    return round(sorted(values)[math.ceil(.95*len(values))-1], 2) if values else None
def derive(p):
    data=json.loads(p.read_text(encoding='utf-8'))
    if data.get('result')!='passed':
        raise SystemExit(f'{p}: {data.get("result")}, {data.get("error")}')
    if data['rendererErrors']:
        print(f'{p}: renderer errors: {data["rendererErrors"]}',file=sys.stderr)
    out={f"ms: {k['name']}":k["elapsedMs"] for k in data['checks']}
    samples=[x['delayMs'] for x in data.get('inputSamples',[]) if math.isfinite(x['delayMs'])]
    if samples:
        out['ms: trusted input to two frames p50']=median(samples)
        out['ms: trusted input to two frames p95']=p95(samples)
    if data.get('manualSaveSamples'):
        out['ms: Ctrl+S to read-back p50']=median(data['manualSaveSamples'])
    for phase, ps in data['memory'].items():
        for key in ['workingSetSize','privateBytes']:
            xs=[proc[key] for proc in ps if key in proc and proc[key]>0]
            if xs:
                out[f'MiB: process total {key} ({phase})']=sum(xs)/1024
    return out
for folder in map(pathlib.Path,sys.argv[1:]):
    groups={}
    for kind in ['baseline','candidate']:
        groups[kind]={p.parent.name:derive(p) for p in sorted((folder/kind).glob('trial-*/result.json'))}
    match=sorted(groups['baseline'].keys() & groups['candidate'].keys())
    if len(match)<3: raise SystemExit(f"{folder} incomplete pairs: {match}")
    keys=sorted(set.intersection(*(set(groups[k][i]) for k in groups for i in match)))
    report={}
    for key in keys:
        base=[groups['baseline'][i][key] for i in match]
        cand=[groups['candidate'][i][key] for i in match]
        report[key]={'baseline_p50':median(base),'candidate_p50':median(cand),'paired_delta_p50':median([c-b for b,c in zip(base,cand)]),'baseline_samples':base,'candidate_samples':cand}
    print(json.dumps({'folder':str(folder),'pairs':len(match),'metrics':report},ensure_ascii=False,indent=2))
