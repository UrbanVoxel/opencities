# Bursa

The ordinary city covers the central districts. The opening view faces Ulu Cami, with Koza Han to the east. Keep the four rows of five domes aligned to the hall, whose footprint is rotated relative to north. The courtyard mosque inside Koza Han has its own map ID. The two stops are close enough that a visitor can reach both on the same approach.

## Converting the local model

At the full 6,200 m reach, count 44,200 individual buildings separately from the 15,256 joined blocks. Keep pitched roofs individual. Joining nearby flat houses first leaves individual slots for isolated houses that would otherwise disappear. The 7,980 model blocks each have one colored section, while the other 7,276 use the original Overture block outlines. Run `node tools/bursa/check-picks.mjs` to check the selection targets after packing the scene into squares.

Some Overture groups span a road or overlap a mapped building even when the individual houses originally passed the builder's checks. Screen the joined outlines again before choosing which groups to keep. Check the five tour stops and the streets around Prestij Park on both the full and the compact version. Measure opening time with the normal speed test and again with `FIRST=1`.

This branch uses the Overture build at `94331d434a0a5775cc80c91a9082a4e25c17b0b5` as its input. Run the [converter](../../../tools/bursa/README.md) from the repository root. Rebuilding from OSM alone would omit the model sections. When updating the baseline, review changes to the center, projection, protected IDs, grouped houses and construction sites first.

Look north from Yeşil Türbe, then try `m001007129290` near FSM Boulevard and `m192009157380` in Odunluk. Check a roof and a wall from above and on foot. On an incline the viewer extends the foundation, so compare heights from the footing rather than sea level. Check Koza Han Mescidi in the courtyard separately.

## Houses

Rebuild with `npm run new -- "Bursa, Turkey" --at "40.191,29.044" --reach 6200 --extract bursa.osm.pbf` using the local Geofabrik extract. The city recipe fills gaps in OpenStreetMap with Overture outlines. The December 2026 release added 39,717 outlines, drawn as 24,938 blocks. Look north from Yeşil Türbe to compare the streets on both sides of the main road.

[OpenStreetMap way 1451372515](https://www.openstreetmap.org/way/1451372515) marks a demolished hotel. One Microsoft outline there would hide the construction site. Check the site when refreshing the map and remove its exclusion in `tr-bursa.mjs` once redevelopment is mapped.

## Landmark models

The tile has no building IDs. In the first primitive of the linked tile 38, these are the zero-based triangle ranges, excluding the end of each range.

| Model | Ranges |
| --- | --- |
| Ulu Cami | 110399–119584, 123448–124260 |
| Koza Han | 99364–108698, 121496–122826, 124709–129709, 130909–131055 |
| Koza Han Mescidi | 108698–110286, 122826–122950, 129709–130909 |

The old sections would cover the new models. Keep the inn hollow so a tap in the courtyard can find the mosque. Check the downhill doors from the north when fitting the base to the map's terrain.

Yeşil Türbe is in the first primitive of tile 43. With the same numbering as above, keep 96677–105483, 119253–120145 and 124851–125073 together. The last range includes the door and glazing. Align the entrance to the path on the north side. The lowest vertices belong to the buried foundation.
