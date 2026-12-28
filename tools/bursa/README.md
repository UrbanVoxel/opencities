# Bursa building converter

The input is [UrbanVoxel's Bursa archive](https://github.com/UrbanVoxel/opencities/tree/1764920c7b2f7f207fdeeaaafd5efc84ebd3de14) and the existing Bursa scene at `94331d434a0a5775cc80c91a9082a4e25c17b0b5`. Keep that commit available locally. See [source credits](../../places/tr/bursa/SOURCES.md). The viewer only needs the normal OpenCities map files.

## Reproduce

Use Python 3.12 in a virtual environment and Node 24. Run from the repository root. Replace ARCHIVE with the folder containing SHA256SUMS, edges, roads and Models.

```sh
python -m pip install numpy==1.26.4 shapely==2.2.0 scipy==1.13.1
python -c "from pathlib import Path; Path('.cache').mkdir(exist_ok=True)"
python -B tools/bursa/extract.py ARCHIVE .cache/mesh.jsonl
python -B tools/bursa/build.py
python -B -m unittest discover -s tools/bursa
node tools/bursa/check-picks.mjs
npm run check -- places/tr/bursa
npm run prepare-data -w site
```

The extractor checks the pinned manifest and all 435 tiles, including those outside the map. It expects the translation-only, indexed layout of this particular archive. It writes one candidate per line in the cache. The builder writes scene.json, trees.bin and place.json only if each file still matches the baseline, the original converted build at `676e605d2`, or the expected output. The diagnostic counts and sample IDs are in `.cache/results.json`. Never commit the cache.

## Staying below 44,200

The budget includes each building, each separate section, four landmark models, the stadium and a construction site. The initial map needs 15,218 of these rows. A converted house that matches a map ID replaces its existing row. The remaining 28,932 slots can hold individual modeled buildings or grouped Overture footprints.

Keep every eligible building at least 15 m tall at map precision, every eligible house within 500 m of the five tour stops, 250 m of the mapped FSM Boulevard or 350 m of the Prestij Park reference point in Odunluk. Keep one representative per occupied 150 m grid cell too. Distances use footprint centroids.

The two sets of candidates are internally screened for overlaps. A house and an overlapping block compete for the same ground. The converter scores houses by footprint, height, pitched roof and proximity to the focus areas. Large blocks get more weight than small ones. At each trial cost per row a minimum cut selects a compatible set. The cost increases until the allocation fits, breaking ties by score and input order. This is a selection heuristic. Smaller flat houses away from the focus areas may be omitted or grouped.

## Reading the results

* The alignment uses the road registration for this archive. Closed vertical walls with consistent eaves define candidate footprints. The median wall span gives the facade height. Projected roof triangles above the eaves give the rise, slope directions and roof color. Each surface votes for its original linear RGB by area. The winning color is encoded as sRGB.
* The renderer uses half-metre coordinates and heights. One flat, hipped, gabled or single-slope profile approximates each roof. Complex ridges, rooftop equipment, facade trim and individual vertex shading are lost. An unsupported roof has an empty roof color and a flat fallback. The pick panel suppresses its roof classification.
* A match requires at least 55% intersection over union with a single ordinary map footprint. Keep the map outline and ID. Protect private homes listed in the city, existing models, tour stops, construction sites, stadiums and multi-section buildings. The other candidates must clear mapped buildings, water and road checks. A curb adjustment can remove at most 22% of a footprint and move a boundary at most 2.5 m. Buildings competing for the same ground are ranked by roof evidence and size.
* A local ID beginning with `m` encodes the three-digit source tile, primitive, seven-digit face and a tie breaker for neighboring rings. The `o` prefix marks a retained Overture block by its original scene index. Neither refers to an OSM object. Each retained block has one selection target for the entire group.
* The compact build uses 30,533 conversions, including 5,316 matches to existing map buildings. It retains 15,468 pitched roofs and 30,456 roof colors. Another 3,715 selections are grouped Overture footprints. There are 44,131 buildings and blocks, or 44,150 rows under the more conservative accounting above.
