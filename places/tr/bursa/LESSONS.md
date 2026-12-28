# Bursa

The ordinary city covers the central districts. The opening view faces Ulu Cami, with Koza Han to the east. Keep the four rows of five domes aligned to the hall, whose footprint is rotated relative to north. The courtyard mosque inside Koza Han has its own map ID. The two stops are close enough that a visitor can reach both on the same approach.

## Viewing the full export

Open `/bursa?model=full` or press **435 GLB** on the Bursa map. Use the four squares for an overview, or choose a tile by number. For example, `/bursa?model=full&tile=435` opens the southern boundary. The layer shares the orbit camera. Walking, tours and building selection use the ordinary city because the exported triangles lack OpenCities building IDs and street connections.

The export has local metre coordinates and no explicit geographic origin. I fitted its road pattern to OSM road centerlines, first by matching blocks of the overhead image, then refining an affine transform against road samples. The fitted origin is approximately 40.21375736° N, 28.97249188° E. The matrix in `site/src/lib/bursa.ts` converts model X and Z to east and south, with about 1.3° of rotation and a small scale correction. Ulu Cami is in tile 38. Treat the fit as approximate, especially at the perimeter.

The overview projects the highest visible triangle at each sample and uses a low percentile of nearby heights to reduce rooftop spikes. The outer squares can contain only a sliver of ground. For these, point the camera at an actual vertex and extend the height field one cell past the edge. At close range the viewer fetches at most two files concurrently and replaces individual overview squares with original geometry.

Use each GLB's actual bounds for visibility checks. Some buildings cross the edges of their kilometre square. The index rounds bounds outwards, and the viewer adds a 32 m margin before testing them against the camera. Visible tiles get first use of the download budget. Already loaded neighbors use spare capacity so turning back does not immediately trigger another download. Zooming out to the overview releases the detailed meshes.

The standard speed command measures the ordinary city. To check the optional layer separately, run the Bursa tests below. They exercise all 435 camera targets with both source byte budgets, 65 MB and 145 MB. These budgets cover the selected GLB files. Decoded geometry, textures and the underlying city also use memory.

## Rebuilding

From the repository root, use Node 24 and the installed project dependencies. Extract the [pinned model](https://github.com/UrbanVoxel/opencities/tree/5bef542458cf55b823829f321b6bfb2d4d1646ed) to a separate directory. Preserve path case and the original bytes of `SHA256SUMS`.

```sh
node site/scripts/bursa.mjs /path/to/extracted-model --mirror
node --test site/tests/bursa.test.mjs
```

The script verifies the master file and all 435 GLBs, then generates the index, relief and overview in `site/public/share/bursa`. The optional mirror stores about 2.49 GiB in the ignored `tiles` subfolder and enables the exhaustive geometry test. Without a mirror, the viewer uses the pinned public files through the site's rewrites and verifies each download against the index. Keep the source revision in the rewrites in sync with the archive used to rebuild the index.
