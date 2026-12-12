# Mesh STEP Forge

Turns STL meshes into STEP files you can edit in CAD, entirely in the browser.
No file is uploaded and there is no server-side code.

**Open it: https://juano2310.github.io/web-apps/apps/mesh-step-forge/**

Slicers and scanners export STL: thousands of triangles with no faces, holes or
edges to dimension. Mesh STEP Forge rebuilds boundary geometry from the mesh
and writes an AP214 STEP file in millimetres, with one body per solid, ready
for Fusion 360 or any other CAD program that imports STEP.

## What it does

- **Planar faces.** Welds the mesh, splits it into bodies and merges coplanar
  triangles into planar faces with real holes. T-junctions and doubled walls
  are repaired along the way. Each closed body becomes a
  `MANIFOLD_SOLID_BREP`.
- **Cylinders and cones.** Fans of facets are fitted with cylindrical and
  conical surfaces, so holes, bosses, fillets, tapered walls and chamfers come
  back as one surface each, with true arc edges.
- **Touching bodies.** Where parts share faces or edges (ribs on a base, a boss
  on a plate), they are separated into their own closed shells. Overlapping
  flat extrusions are merged into one prism.
- **Nothing dropped.** A body that cannot be closed is written as a surface
  body and flagged in the report. Volumes and solid counts are shown so you can
  check before importing.

## Using it

1. Drop one or more STL files (binary or ASCII) on the page, or click to choose
   them. A sample part loads on start.
2. Check the 3D view and the report: solids, faces, cylinders, cones and
   volume.
3. Click **Download STEP**. **Download OBJ** exports the cleaned mesh instead.

Options:

| Option | Effect |
| --- | --- |
| Drop fragments under (triangles) | Discards loose pieces smaller than this. |
| Rebuild broken prisms from their outline | Reconstructs flat extrusions whose mesh is damaged. |
| Recognize arcs and cylinders | Fits cylindrical and conical surfaces. Turn off to keep every facet planar. |
| Max angle per arc segment (°) | Coarsest facet step around an arc that is still recognized as a curve. Raise it for low-resolution meshes. |

## Files

The whole app is `index.html`: markup, styles and script in one page, with no
build step. It works offline once loaded; the only outside request is to
Google Fonts for IBM Plex, and system fonts are used if that is blocked.

## Third-party code

These libraries are bundled inline in `index.html`, with their notices kept:

- [polygon-clipping](https://github.com/mfogel/polygon-clipping) v0.15.7, MIT
- [splaytree](https://github.com/w8r/splay-tree) v3.1.2, MIT
- helpers from [tslib](https://github.com/microsoft/tslib), Apache-2.0

## Licence

MIT, as for the rest of the repository. See [LICENSE](../../LICENSE).
