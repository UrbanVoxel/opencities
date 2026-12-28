# Bursa building converter

The input is [UrbanVoxel's Bursa archive](https://github.com/UrbanVoxel/opencities/tree/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14) and the existing Bursa scene at `94331d434a0a5775cc80c91a9082a4e25c17b0b5`. Keep that commit available locally. See [source credits](../../places/tr/bursa/SOURCES.md). The viewer only needs the normal OpenCities map files.

## Reproduce

Use Python 3.12 with NumPy 1.26.4 and Shapely 2.2.0 in a virtual environment. Run from the repository root. Replace ARCHIVE with the folder containing SHA256SUMS, edges, roads and Models.

```sh
python -m pip install numpy==1.26.4 shapely==2.2.0
python -c "from pathlib import Path; Path('.cache').mkdir(exist_ok=True)"
python -B tools/bursa/extract.py ARCHIVE .cache/mesh.jsonl
python -B tools/bursa/build.py
python -B -m unittest discover -s tools/bursa
npm run check -- places/tr/bursa
npm run prepare-data -w site
```

The extractor checks the pinned manifest and all 435 tiles, including those outside the map. It expects the translation-only, indexed layout of this particular archive. It writes one candidate per line in the cache. The builder writes scene.json, trees.bin and place.json only if each file still matches the baseline or the expected output. The diagnostic counts and sample IDs are in `.cache/results.json`. Never commit the cache.

## Reading the results

* The alignment uses the road registration for this archive. Closed vertical walls with consistent eaves define candidate footprints. The median wall span gives the facade height. Projected roof triangles above the eaves give the rise, slope directions and roof color. Each surface votes for its original linear RGB by area. The winning color is encoded as sRGB.
* The renderer uses half-metre coordinates and heights. One flat, hipped, gabled or single-slope profile approximates each roof. Complex ridges, rooftop equipment, facade trim and individual vertex shading are lost. An unsupported roof has an empty roof color and a flat fallback. The pick panel suppresses its roof classification.
* A match requires at least 55% intersection over union with a single ordinary map footprint. Keep the map outline and ID. Protect private homes listed in the city, existing models, tour stops, construction sites, stadiums and multi-section buildings. The other candidates must clear mapped buildings, water and road checks. A curb adjustment can remove at most 22% of a footprint and move a boundary at most 2.5 m. Buildings competing for the same ground are ranked by roof evidence and size.
* A local ID beginning with `m` encodes the three-digit source tile, primitive, seven-digit face and a tie breaker for neighboring rings. The `o` prefix marks a retained Overture block by its original scene index. Neither refers to an OSM object. Both are local to the pinned inputs. Only overlapping Overture blocks are displaced. An entire grouped block can disappear even when its unmatched houses have no separate outline.
* The initial run found 100,382 rings inside the city. It kept 5,316 matches and 67,261 additional buildings, including 3,321 trimmed near curbs. Of these 72,577 conversions, 17,039 have pitched roofs and 72,491 have a recovered roof color. The remaining 4,925 Overture blocks are separate from those totals. These are model counts, not a census.
