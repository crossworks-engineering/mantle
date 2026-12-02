# Paper.js in a canvas

Version: paper 0.17.0, as this memory core's canvas runtime pins it.
Source: the Paper.js reference (paperjs.org), its type file and its
changelog. Written for Mantle, not copied.

## Import

```js
import paper from 'paper';
```

The default export (the `paper-core` build: no PaperScript). Use Paper.js to
edit line work: move a line end, split, join, find crossings, snap, merge and
cut shapes. For shapes people only drag and resize, Konva is simpler. For a
static drawing, plain SVG is lighter.

## Core API

- `paper.setup(canvas)`: one `<canvas>`; then `paper.project`, `paper.view`.
- Paths: `new paper.Path({ segments: [[x, y], ...], strokeColor, strokeWidth })`,
  `paper.Path.Line(from, to)`, `.Rectangle({ point, size })`,
  `.Circle({ center, radius })`; `new paper.Path(d)` and
  `paper.PathItem.create(d)` take SVG path data.
- A path is `path.segments`; each has `point`, `handleIn`, `handleOut`. Move
  a vertex: `segment.point = new paper.Point(x, y)`.
- Edit: `path.splitAt(offset)` (returns the second part), `a.join(b)`,
  `path.simplify()`, `path.offset(distance)`.
- Measure: `path.length`, `a.getIntersections(b)` (each has `point`),
  `path.getNearestPoint(point)` for a snap.
- Shapes: `a.unite(b)`, `a.subtract(b)`, `a.intersect(b)`, `a.exclude(b)`;
  each returns a new item. `item.area` of a closed path.
- Pick: `paper.project.hitTest(point, { segments: true, stroke: true, fill: true, tolerance })`
  gives `{ type: 'segment' | 'stroke' | 'fill', item, segment }` or `null`.
  `layer.hitTest(...)` looks in one layer only.
- Pointer: `const tool = new paper.Tool()`; `tool.onMouseDown`, `onMouseDrag`,
  `onMouseUp` get `event.point` in drawing units. One finger works as a mouse.
- View: `paper.view.zoom`, `paper.view.center`; it redraws itself on a change.
- Text: `new paper.PointText({ point, content, fontSize, fillColor })`.
- Out and in: `paper.project.exportSVG({ asString: true })`,
  `exportJSON()`, `importJSON(json)`.

## What changed (if you know Paper.js 0.12)

- `importSVG` is off here: it needs a helper iframe the frame's sandbox does
  not give. Build paths from path data instead (above).
- 0.17 adds `path.offset()`, `path.outline()` (a stroke as a filled shape)
  and `path.dash()`.
- 0.17 adds `group.buffered = true`: a group that rarely changes is kept as
  a picture, so a drag of one item stays fast.
- 0.17 fixes boolean operations that lost areas in edge cases.
- There is no PaperScript here: write plain JavaScript and `new paper.Point`.

## In a canvas

- Colours: Paper.js paints a canvas, so CSS variables do not reach it.
  Convert theme tokens with the `token()` helper in the example.
- Size: a fixed `canvas:size` and a `<canvas>` of that size.
- A large drawing: do not load every line as a path. Draw the still part as
  inline SVG under the canvas and put only what a person edits in Paper.js.
  Up to about 5,000 live paths stay smooth; 50,000 do not.
- Touch: set `touch-action: none` on the canvas. There is no pinch.
- To keep what a viewer draws, save `exportJSON()` or your own rows with
  `mantle.data` (`canvas_library` with name `data`).
- Check it with `present_render`; dragging is for the viewer in Present.

## Example

```html
<!doctype html>
<html>
  <head>
    <title>Pipe run editor</title>
    <meta
      name="description"
      content="Drag a line end: it snaps to the end of another line, and each crossing is marked."
    />
    <meta name="canvas:size" content="1280x720" />
  </head>
  <body class="bg-background">
    <canvas
      id="c"
      width="1280"
      height="720"
      style="width: 1280px; height: 720px; touch-action: none"
    ></canvas>
    <script type="module">
      import paper from 'paper';
      function token(name) {
        const c = document.createElement('canvas').getContext('2d');
        c.fillStyle =
          getComputedStyle(document.documentElement).getPropertyValue(name).trim() || '#888';
        c.fillRect(0, 0, 1, 1);
        const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      }
      paper.setup(document.getElementById('c'));
      const ink = token('--foreground');
      new paper.PointText({
        point: [40, 64],
        content: 'Drag a line end. It snaps to another end.',
        fontSize: 30,
        fillColor: ink,
      });
      const lines = new paper.Layer();
      const runs = [
        [
          [160, 220],
          [620, 220],
        ],
        [
          [620, 440],
          [1100, 440],
        ],
        [
          [400, 130],
          [400, 620],
        ],
        [
          [860, 150],
          [860, 640],
        ],
      ].map(
        (segments) =>
          new paper.Path({ segments, strokeColor: ink, strokeWidth: 5, strokeCap: 'round' }),
      );
      const dots = new paper.Layer();
      function crossings() {
        dots.removeChildren();
        for (let i = 0; i < runs.length; i++)
          for (let j = i + 1; j < runs.length; j++)
            for (const x of runs[i].getIntersections(runs[j]))
              dots.addChild(
                new paper.Path.Circle({
                  center: x.point,
                  radius: 8,
                  fillColor: token('--chart-1'),
                }),
              );
      }
      crossings();
      const tool = new paper.Tool();
      let grabbed = null;
      tool.onMouseDown = (e) => {
        const hit = lines.hitTest(e.point, { segments: true, tolerance: 18 });
        grabbed = hit && hit.type === 'segment' ? hit.segment : null;
      };
      tool.onMouseDrag = (e) => {
        if (!grabbed) return;
        let to = e.point;
        for (const run of runs) {
          if (run === grabbed.path) continue;
          for (const s of run.segments) if (s.point.getDistance(e.point) < 22) to = s.point;
        }
        grabbed.point = to;
        crossings();
      };
      tool.onMouseUp = () => (grabbed = null);
    </script>
  </body>
</html>
```
