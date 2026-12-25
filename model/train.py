"""Trains the stroke recogniser. See README.md in this folder."""
import json, sys, time
from pathlib import Path
import numpy as np
import torch
from torch import nn

RAW, OUT = Path(sys.argv[1]), Path(__file__).parent
CLASSES = ['other', 'line', 'ellipse', 'rect', 'triangle', 'diamond', 'star', 'hexagon']
SOURCES = {'line': 'line', 'circle': 'ellipse', 'square': 'rect', 'triangle': 'triangle', 'diamond': 'diamond', 'star': 'star', 'hexagon': 'hexagon'}
# Things people draw that are not one of our shapes. Only drawings made in a single stroke are used.
OTHER = ['squiggle', 'zigzag', 'cloud', 'fish', 'cat', 'flower', 'tree', 'car', 'key', 'light bulb', 'house']
POINTS, PER_CLASS = 64, 24_000
rng = np.random.default_rng(7)
torch.manual_seed(7)


def resample(p):
    """64 points, evenly spaced along the stroke. Must match src/recognise/index.ts."""
    d = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(p, axis=0).T))])
    if d[-1] < 20:
        return None
    t = np.linspace(0, d[-1], POINTS)
    return np.stack([np.interp(t, d, p[:, 0]), np.interp(t, d, p[:, 1])], 1)


def load(name, limit):
    out = []
    for line in open(RAW / f'{name}.ndjson', encoding='utf8'):
        try:
            d = json.loads(line)
        except json.JSONDecodeError:
            continue  # The last line of a partial download.
        # "recognized" means Google's own model agreed the drawing shows what was asked for.
        if d['recognized'] and len(d['drawing']) == 1:
            p = resample(np.array(d['drawing'][0], np.float32).T)
            if p is not None:
                out.append(p)
        if len(out) == limit:
            break
    return np.array(out, np.float32)


def features(p):
    """Position in a unit box plus direction of travel. p: (n, 64, 2)."""
    lo, hi = p.amin(1, keepdim=True), p.amax(1, keepdim=True)
    q = (p - (lo + hi) / 2) / (hi - lo).amax(2, keepdim=True)
    d = torch.diff(q, dim=1, append=q[:, -1:])
    d = d / d.norm(dim=2, keepdim=True).clamp_min(1e-6)
    return torch.cat([q, d], 2).transpose(1, 2)


def vary(p):
    """People start anywhere, go either way round, tilt, stretch and shake."""
    n = len(p)
    a = torch.randn(n) * 0.13
    c, s = torch.cos(a), torch.sin(a)
    p = p @ torch.stack([torch.stack([c, -s], 1), torch.stack([s, c], 1)], 1)
    p = p * torch.exp(torch.randn(n, 1, 2) * 0.28)
    p = torch.where((torch.rand(n, 1, 1) < 0.5), p.flip(1), p)
    p = torch.where((torch.rand(n, 1, 1) < 0.5), p * torch.tensor([-1.0, 1.0]), p)
    size = (p.amax(1, keepdim=True) - p.amin(1, keepdim=True)).amax(2, keepdim=True)
    return p + torch.randn_like(p) * size * 0.006


net = nn.Sequential(
    nn.Conv1d(4, 24, 5, padding=2), nn.ReLU(),
    nn.Conv1d(24, 32, 5, padding=2, stride=2), nn.ReLU(),
    nn.Conv1d(32, 48, 5, padding=2, stride=2), nn.ReLU(),
    nn.Conv1d(48, 48, 5, padding=2, stride=2), nn.ReLU(),
    nn.Flatten(), nn.Linear(48 * 8, 48), nn.ReLU(), nn.Dropout(0.2), nn.Linear(48, len(CLASSES)),
)

if __name__ == '__main__':
    X, Y = [], []
    for name, label in SOURCES.items():
        x = load(name, PER_CLASS); X.append(x); Y += [CLASSES.index(label)] * len(x); print(name, len(x))
    for name in OTHER:
        x = load(name, 4_500); X.append(x); Y += [0] * len(x); print(name, len(x))
    X, Y = torch.tensor(np.concatenate(X)), torch.tensor(Y)
    order = torch.tensor(rng.permutation(len(X))); X, Y = X[order], Y[order]
    a, b = int(len(X) * 0.8), int(len(X) * 0.9)  # train, choose the threshold, final test
    print('params', sum(p.numel() for p in net.parameters()), 'train', a, 'test', len(X) - b)
    weight = (1 / torch.bincount(Y[:a]).float()); weight = weight / weight.mean()
    loss_fn = nn.CrossEntropyLoss(weight=weight, label_smoothing=0.03)
    epochs, batch = 24, 512
    opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=1e-2)
    sched = torch.optim.lr_scheduler.OneCycleLR(opt, 3e-3, total_steps=epochs * (a // batch))
    t0 = time.time()
    for epoch in range(epochs):
        net.train(); perm = torch.randperm(a)
        for i in range(a // batch):
            j = perm[i * batch:(i + 1) * batch]
            loss = loss_fn(net(features(vary(X[j]))), Y[j])
            opt.zero_grad(); loss.backward(); opt.step(); sched.step()
        net.eval()
        with torch.no_grad():
            acc = (net(features(X[a:b])).argmax(1) == Y[a:b]).float().mean()
        print(epoch, f'loss {loss.item():.3f} val {acc:.4f} {time.time() - t0:.0f}s', flush=True)

    def report(x, y, threshold):
        with torch.no_grad():
            p = net(features(x)).softmax(1)
        conf, guess = p.max(1)
        snap = (guess > 0) & (conf >= threshold)
        shapes = y > 0
        return dict(threshold=round(threshold, 2),
                    correct_when_it_snaps=round((guess[snap] == y[snap]).float().mean().item(), 4),
                    shapes_snapped=round(snap[shapes].float().mean().item(), 4),
                    doodles_left_alone=round((~snap[~shapes]).float().mean().item(), 4),
                    accuracy=round((guess == y).float().mean().item(), 4), n=len(y))
    # The lowest threshold that is right at least 98% of the time on the validation set.
    options = [report(X[a:b], Y[a:b], t / 100) for t in range(50, 100)]
    best = next((o for o in options if o['correct_when_it_snaps'] >= 0.98), options[-1])
    test = report(X[b:], Y[b:], best['threshold'])
    print('TEST', test)
    with torch.no_grad():
        g = net(features(X[b:])).argmax(1)
    print(CLASSES); print(torch.stack([torch.bincount(g[Y[b:] == c], minlength=len(CLASSES)) for c in range(len(CLASSES))]))

    q = lambda t: [float(f'{v:.4g}') for v in t.flatten().tolist()]
    layers = [dict(w=q(m.weight), b=q(m.bias), shape=list(m.weight.shape), stride=m.stride[0] if isinstance(m, nn.Conv1d) else 0)
              for m in net if isinstance(m, (nn.Conv1d, nn.Linear))]
    dest = OUT.parent / 'src' / 'recognise'; dest.mkdir(exist_ok=True)
    (dest / 'weights.json').write_text(json.dumps(dict(classes=CLASSES, threshold=best['threshold'], layers=layers), separators=(',', ':')))
    (OUT / 'results.json').write_text(json.dumps(test, indent=2) + '\n')
    # Strokes with known answers, so the TypeScript version can be checked against this one.
    k = [int((Y[b:] == c).nonzero()[i]) for c in range(len(CLASSES)) for i in range(3)]
    with torch.no_grad():
        pr = net(features(X[b:][k])).softmax(1)
    (OUT.parent / 'test' / 'strokes.json').write_text(json.dumps([dict(points=np.round(X[b:][i].numpy(), 2).tolist(), label=CLASSES[Y[b:][i]], probs=[round(v, 4) for v in p.tolist()]) for i, p in zip(k, pr)], separators=(',', ':')))
