# The shape recogniser

A small neural network that looks at one pen stroke and says which shape was meant, or "other", which means leave it alone.

`train.py` trains it on Google's [Quick, Draw!](https://github.com/googlecreativelab/quickdraw-dataset) sketches
(CC BY 4.0), tests it on drawings it never saw, and writes `src/recognise/weights.json`. The browser runs it with plain TypeScript.

    python model/train.py <folder with the .ndjson files>
