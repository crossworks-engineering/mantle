# Paper.js in a mini app

Version: paper 0.17.0, as this memory core's app runtime serves it.
Source: the Paper.js reference (paperjs.org), its type file and its
changelog. Written for Mantle, not copied.

## Import

```tsx
import paper from 'paper';
```

A default import. The frame's import map serves the library; it is not
bundled into the app.

## In a React component

- Use it to edit line work: move a line end, split, join, crossings, snap,
  merge and cut shapes. For shapes people only drag and resize, Konva is
  simpler. For a chart, ECharts or D3.
- One `<canvas>` in a `useRef`, with `touchAction: 'none'`. In a `useEffect`:
  `paper.setup(canvas)`, and keep `paper.project`. Cleanup: `tool.remove()`
  and `project.remove()`. `paper` is one shared scope: one canvas an app.
- Rows in: a `Segments` row is `new paper.Path({ segments: [[x1, y1], [x2, y2]] })`;
  a `Shapes` row's path data is `paper.PathItem.create(d)`. `importSVG` is off.
  Drawing rows are y up and a canvas is y down: flip y once (`y0 - y`).
- A large drawing: do not make a path of every row. Draw the still part as an
  `<svg>` under the canvas (one `<path>` a layer) and give Paper.js only the
  rows in the window the person edits (`file_sql` with a box on X and Y). Up
  to about 5,000 live paths stay smooth. Put the ones that do not move in a
  group with `buffered = true`.
- Save on `onMouseUp`, never on each drag (the call budget): the changed
  rows to `host.db`. A correction lives in the app; nothing writes the
  drawing file back.
- Colours: Paper.js paints a canvas, so CSS variables do not reach it.
  Convert tokens with `token()`, and set them again when the host switches
  theme.

## App example

```tsx
import { useEffect, useRef, useState } from 'react';
import paper from 'paper';

function token(name: string): string {
  const g = document.createElement('canvas').getContext('2d')!;
  g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
  g.fillRect(0, 0, 1, 1);
  const [r, gr, b] = g.getImageData(0, 0, 1, 1).data;
  return `rgb(${r}, ${gr}, ${b})`;
}

const RUNS = [
  [
    [60, 90],
    [380, 90],
  ],
  [
    [380, 210],
    [620, 210],
  ],
  [
    [230, 30],
    [230, 260],
  ],
];

export default function App() {
  const ref = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState('Drag a line end. It snaps to another end.');
  useEffect(() => {
    paper.setup(ref.current!);
    const project = paper.project;
    const lines = new paper.Layer();
    const runs = RUNS.map(
      (segments) => new paper.Path({ segments, strokeWidth: 5, strokeCap: 'round' }),
    );
    const dots = new paper.Layer();
    const paint = () => {
      for (const run of runs) run.strokeColor = new paper.Color(token('--foreground'));
      dots.removeChildren();
      for (let i = 0; i < runs.length; i++)
        for (let j = i + 1; j < runs.length; j++)
          for (const x of runs[i].getIntersections(runs[j]))
            dots.addChild(
              new paper.Path.Circle({ center: x.point, radius: 7, fillColor: token('--chart-1') }),
            );
    };
    paint();
    const tool = new paper.Tool();
    let grabbed: paper.Segment | null = null;
    tool.onMouseDown = (e: paper.ToolEvent) => {
      const hit = lines.hitTest(e.point, { segments: true, tolerance: 16 });
      grabbed = hit && hit.type === 'segment' ? hit.segment : null;
    };
    tool.onMouseDrag = (e: paper.ToolEvent) => {
      if (!grabbed) return;
      let to = e.point;
      for (const run of runs) {
        if (run === grabbed.path) continue;
        for (const s of run.segments) if (s.point.getDistance(e.point) < 18) to = s.point;
      }
      grabbed.point = to;
      paint();
    };
    tool.onMouseUp = () => {
      if (grabbed)
        setNote(`Line end at ${Math.round(grabbed.point.x)}, ${Math.round(grabbed.point.y)}`);
      grabbed = null;
    };
    const mo = new MutationObserver(paint);
    mo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-color-theme'],
    });
    return () => {
      mo.disconnect();
      tool.remove();
      project.remove();
    };
  }, []);
  return (
    <div className="space-y-2 p-4">
      <canvas
        ref={ref}
        width={680}
        height={290}
        className="rounded-lg border bg-muted"
        style={{ touchAction: 'none' }}
      />
      <p className="text-sm text-muted-foreground">{note}</p>
    </div>
  );
}
```
