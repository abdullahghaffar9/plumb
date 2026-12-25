# Plumb

A shared drawing board that straightens your sketches. Draw a wobbly box and it becomes a box. Draw a line between two shapes and it becomes an arrow that follows them. Send the link and draw together.

**[Open it](https://plumb.abdullahghaffar.workers.dev)**. The front page is a real board, so you can draw straight away. No account.

The [explanation page](https://plumb.abdullahghaffar.workers.dev/how) runs three parts of the app live: the network judging your stroke as you draw it, two boards you can cut apart and join again, and a stress test.

![The front page drawing its own example, one sketch at a time](docs/front.png)

## The shape recogniser

A small neural network looks at each pen stroke and decides which of seven shapes was meant, or that it was none of them and should be left alone. I trained it on Google's [Quick, Draw!](https://github.com/googlecreativelab/quickdraw-dataset) sketches. On 17,696 drawings it had never seen:

| | |
|---|---|
| When it straightens a drawing, it picks the right shape | **98.4%** |
| Shapes it straightens | 98.9% |
| Doodles it correctly leaves alone | 97.6% |

It has 42,544 numbers in it, so there is no machine learning library in the page: it runs in about a hundred lines of plain TypeScript ([`src/recognise`](src/recognise/index.ts)), and a test checks that those lines give the same answers as PyTorch. Training is one file, [`model/train.py`](model/train.py).

When it gets one wrong, one undo gives the sketch back.

## Drawing together

- **Nobody's work is lost.** The board is a [Yjs](https://github.com/yjs/yjs) document, a structure that merges edits made at the same time. Every shape is its own map of properties, so one person can move a box while another recolours it. The end-to-end test takes one of two browsers offline, changes the same shape in both, and checks that both changes survive.
- **It works offline.** Each browser keeps a copy. On reconnecting, both sides compare what they have and send only what is missing.
- **Undo is yours alone.** It never undoes someone else's change.
- **History.** The server keeps a version every five minutes while someone is drawing. Going back is a normal edit, so it can be undone too.
- **One small server per board.** Each board is a Cloudflare Durable Object with its own SQLite database. It merges edits and writes about once a second, then goes to sleep when nobody is moving, which is how it fits in the free plan.

Drawing 5,000 shapes on screen at once takes about 6 ms a frame on my laptop (95th percentile).

## What it can't do

- Anyone with the link can edit. There are no accounts or view-only links.
- 20 people per board.
- The recogniser reads one stroke at a time and does not keep the tilt of a tilted shape.

## Run it

    npm install
    npm run build
    npx wrangler dev --port 8788     # http://127.0.0.1:8788

    npm test                 # logic, and the recogniser against PyTorch
    npm run typecheck
    npm run test:e2e         # two real browsers on one board

## Credits

Sketch data: Quick, Draw! by Google, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Pen strokes: [perfect-freehand](https://github.com/steveruizok/perfect-freehand). Built with help from Claude Code.

Made by [Abdullah Ghaffar](https://abdullahghaffar.vercel.app). [How I made it](https://abdullahghaffar.vercel.app/plumb)

MIT licence.
